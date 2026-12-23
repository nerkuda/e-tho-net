/**
 * Реестр редких операций MCP — данные для `etn.guide` и диспетчера `etn.ops`
 * (задача 86ef2ff4, версия 0.8.3; ADR «Прогрессивное раскрытие MCP вместо
 * роста описаний инструментов» b2eebf8b; ADR «Поглощённые MCP-инструменты
 * снимаются одним мажором, без сосуществования» 8358eea9).
 *
 * Каждая запись — одна поглощённая операция: имя действия, та же схема входа,
 * что была у снятого инструмента (валидация `params` в `etn.ops` идёт по ней
 * — семантика ошибок не меняется), признаки `destructive` (нужен `confirm`)
 * и `readOnly`, плюс лаконичные тексты «когда нужно» (реестр гайда),
 * эффектов и кодов ошибок (инструкция по `topic`).
 *
 * Данные — в коде (не внешний файл): обновляются вместе с операцией, не
 * расходятся с ней и не грузятся при отсутствии вызова (цель прогрессивного
 * раскрытия — не платить описаниями в префилле каждой сессии).
 */

import { z } from 'zod';

import { writeBatchHowToText } from '../how-to.js';
import { ACTIVITY_LIMIT_DEFAULT, ACTIVITY_LIMIT_MAX } from '../../domain/activity-service.js';
import {
  PUBLICATION_ASSEMBLY_PAGE_SIZE,
  PUBLICATION_CANDIDATES_MAX_LIMIT,
  PUBLICATION_USAGE_MAX_LIMIT,
} from '../../domain/publication-assembly-service.js';
import { PUBLICATION_EXPORT_BATCH_MAX } from '../../domain/publication-export-service.js';
import type { OperationContract } from '../../contracts.js';
import {
  ActivityRollup,
  ActivityTruncate,
  AttachmentsAdd,
  AttachmentsCopy,
  AttachmentsDownload,
  AttachmentsList,
  AttachmentsRead,
  AttachmentsRemoveOwner,
  AttachmentsSearch,
  AttachmentsUpdate,
  AttachmentsUpload,
  AttachmentsUsage,
  ChangesList,
  CommentsDelete,
  ExportSubgraph,
  ImportDryRun,
  ImportSubgraph,
  LayersCreate,
  LayersDelete,
  LayersDiff,
  LayersDiffDoc,
  LayersConflicts,
  LayersDiscard,
  LayersMerge,
  LayersResetOverride,
  LayersUpdate,
  LinksComment,
  LinksDelete,
  LinksInvert,
  LinksRestore,
  LocksAcquire,
  LocksClear,
  LocksList,
  LocksRelease,
  McpPublicationAccept,
  McpPublicationAssembly,
  McpPublicationCandidates,
  McpPublicationCreate,
  McpPublicationDelete,
  McpPublicationDeletionCheck,
  McpPublicationExclusions,
  McpPublicationExport,
  McpPublicationExportBatch,
  McpPublicationGet,
  McpPublicationList,
  McpPublicationOrder,
  McpPublicationRebuild,
  McpPublicationRestore,
  McpPublicationTrash,
  McpPublicationUpdate,
  McpPublicationUsage,
  McpReminderCreate,
  McpReminderDismiss,
  McpReminderList,
  McpReminderRemove,
  McpReminderSnooze,
  McpReminderUpdate,
  McpShelfAssign,
  McpShelfCreate,
  McpShelfDelete,
  McpShelfDeletionCheck,
  McpShelfList,
  McpShelfRestore,
  McpShelfTrash,
  McpShelfUpdate,
  McpTaskCancel,
  McpTaskCancelAll,
  McpTaskList,
  McpTaskMove,
  McpTaskMoveAll,
  McpTaskToggle,
  MembersList,
  MetricsReads,
  MetricsTools,
  NetworksDelete,
  NetworksList,
  NetworksWrite,
  OntologyDelete,
  PropertiesRemove,
  PropertiesResolve,
  ThoughtsBacklinks,
  ThoughtsCopySubtree,
  ThoughtsDelete,
  ThoughtsDeletionCheck,
  ThoughtsMentions,
  ThoughtsMentionsScan,
  ThoughtsPath,
  ThoughtsTrash,
  ThoughtsUsageClear,
  TrashList,
  TrashPurge,
} from '../../contracts.js';

/** Один параметр действия в инструкции гайда. */
export interface OpParamDoc {
  name: string;
  required?: boolean;
  desc: string;
}

/**
 * Аргумент, при котором действие, помеченное `readOnly`, фактически пишет в БД
 * или на диск (ошибка df2d971f; наличие параметра — ошибка 7fe66e8e). Примеры:
 * `thoughts.mentions_scan` с `create_links: true` (базовый режим читает, режим
 * создания связей изменяет) и `export.subgraph` с `destination` (без него —
 * архив в ответе, с ним — запись `.etnx` на ФС). Диспетчер `etn.ops` считает
 * такой вызов изменяющим и применяет к нему гейт обслуживания, как к
 * действиям с `readOnly: false`.
 */
export type MutatingParamRule =
  | {
      /** Имя параметра в `params` действия. */
      param: string;
      /** Значение параметра, включающее мутацию (строгое равенство). */
      equals: string | number | boolean;
      present?: undefined;
    }
  | {
      /** Имя параметра в `params` действия. */
      param: string;
      /** Параметр присутствует в `params` (значение не `undefined`) — мутация. */
      present: true;
      equals?: undefined;
    };

/**
 * Запись реестра редких операций. `tool` — имя снятого инструмента (совпадает
 * с именем операции в `audit_log` и в реестре аннотаций: аудит-след и события
 * операции переносятся без изменений). `action` — короткое имя для `etn.ops`.
 */
export interface OpEntry {
  /** Короткое имя действия, например `locks.acquire`. */
  action: string;
  /** Полное имя снятого инструмента, например `etn.locks.acquire`. */
  tool: string;
  /** Группа реестра (для упорядочивания в реестре гайда). */
  group: string;
  /** Одна строка реестра: когда операция нужна. */
  when: string;
  /** Состав `params` для инструкции по `topic`. */
  params: readonly OpParamDoc[];
  /** Деструктивна: без `confirm: true` на верхнем уровне — VALIDATION_ERROR. */
  destructive: boolean;
  /** Read-only: не тратит write-бюджет, не пишет audit_log на содержательную правку. */
  readOnly: boolean;
  /**
   * Условная мутируемость (ошибка df2d971f): аргументы, при которых действие
   * с `readOnly: true` пишет в БД. Пусто/отсутствует — чтение при любых
   * аргументах; непустой список — диспетчер проверяет его ДО исполнения и
   * блокирует вызов при обслуживании сервера. Живёт в реестре (а не в
   * обработчике), чтобы гейт, гайд и сторож паритета читали один источник.
   */
  mutatingParams?: readonly MutatingParamRule[];
  /** Эффекты операции (инструкция по `topic`). */
  effects: string;
  /** Коды ошибок операции (инструкция по `topic`). */
  errors: string;
  /** Схема `params` (та же, что была у снятого инструмента). */
  paramsContract: OperationContract;
  /**
   * Действие введено сразу как действие `etn.ops` и никогда не было отдельным
   * инструментом (ревизия 14.12.2026): инструкция по `topic` не печатает для
   * него строку «Removed from the permanent set» — она утверждала бы
   * несуществующее прошлое (касается `links.invert` и `links.comment`).
   */
  introducedInOps?: boolean;
  /**
   * Действие доступно ещё и постоянным инструментом с тем же именем (0.17.2,
   * задача 20c704a7): реестр и инструкция по `topic` называют инструмент
   * предпочтительным, а действие — сохранённым для обратной совместимости;
   * строки «Removed from the permanent set»/«Call only via etn.ops» не
   * печатаются — инструмент жив.
   */
  permanentTool?: boolean;
}

/**
 * Убрать из схемы контракта поле `confirm`: у поглощённых `networks.delete` и
 * `import.subgraph` подтверждение переехало на верхний уровень `etn.ops`, в
 * `params` его быть не должно. Иначе повторное требование `confirm` внутри
 * `params` конфликтовало бы с top-level гейтом.
 */
function withoutConfirm(contract: OperationContract): OperationContract {
  return {
    name: contract.name,
    // Все три схемы — `z.object(...).strict()` (или strict из defineContract).
    schema: (contract.schema as z.ZodObject).omit({ confirm: true }),
    rest: contract.rest,
  } as OperationContract;
}

const NETWORKS_DELETE = withoutConfirm(NetworksDelete);
const IMPORT_SUBGRAPH = withoutConfirm(ImportSubgraph);

/** Полный реестр редких операций в порядке групп. */
export const OPS_ACTIONS: readonly OpEntry[] = [
  // ---- locks ---------------------------------------------------------------
  {
    action: 'locks.acquire',
    tool: 'etn.locks.acquire',
    group: 'locks',
    when: 'lock an object (thought/link) for editing; repeating for yourself extends the lock',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'entity_type', required: true, desc: 'object type, e.g. `thought`' },
      { name: 'entity_id', required: true, desc: 'object id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'creates/extends the lock, event `edit.acquired`, an audit_log row.',
    errors: "`LOCKED` (someone else's lock, `details.holder`), `VALIDATION_ERROR`.",
    paramsContract: LocksAcquire,
  },
  {
    action: 'locks.release',
    tool: 'etn.locks.release',
    group: 'locks',
    when: 'release your own lock by `lock_id`',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'lock_id', required: true, desc: 'lock id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'removes the lock, event `edit.released`.',
    errors: "`FORBIDDEN` (someone else's), `LOCK_NOT_FOUND`.",
    paramsContract: LocksRelease,
  },
  {
    action: 'locks.clear',
    tool: 'etn.locks.clear',
    group: 'locks',
    when: 'release ALL locks of a member (any member can)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'user_id', required: true, desc: 'member id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'releases locks, events `edit.cleared`.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: LocksClear,
  },
  {
    action: 'locks.list',
    tool: 'etn.locks.list',
    group: 'locks',
    when: 'active locks of the network (filtered by user_id/client_id)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'user_id', desc: 'filter by member (one)' },
      { name: 'client_id', desc: 'filter by client (one)' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: LocksList,
  },

  // ---- attachments ---------------------------------------------------------
  {
    action: 'attachments.add',
    tool: 'etn.attachments.add',
    group: 'attachments',
    when: 'attach a URL, a file path or file data (`mime_type`+`data_base64`, inline cap 512 KiB — larger files via `attachments.upload`) to a thought/link/publication; server-copy bytes are hash-deduped, a `file_path` outside the network attachment directory is a server-machine path (not copied, hashed or deduped)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'owner_type', required: true, desc: '`thought` | `link` | `publication`' },
      { name: 'owner_id', required: true, desc: 'owner id' },
      {
        name: 'kind',
        required: true,
        desc: '`url` (then `url`) | `file` (then `file_path` OR `mime_type`+`data_base64`)',
      },
      { name: 'url', desc: 'URL for kind=url' },
      { name: 'file_path', desc: 'file path for kind=file (the server machine; an unresolvable path — `VALIDATION_ERROR`; for a file from the client machine pass `data_base64`)' },
      { name: 'mime_type', desc: 'MIME type of the file data — required together with `data_base64`' },
      {
        name: 'data_base64',
        desc: 'file content in base64 (kind=file): the server stores a copy in the network attachment directory, the row `file_path` points at it. MCP inline cap — 512 KiB decoded (the server limit is 10 MiB): larger files go through `attachments.upload`. Not combined with `url`/`file_path`/`description`',
      },
      { name: 'title', desc: 'caption' },
      { name: 'description', desc: 'description' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'creates the attachment and ownership (event `attachment.created`) or reuses an existing one, then adds an owner to it. Two kinds of file attachments: a server copy (`data_base64`, or a file already inside the network attachment directory) is stored there (next to the DB; parity with REST `POST /attachments/file`) and is hashed and deduplicated — a file with the same bytes is reused (hash dedup, ADR `e3a35864`); a `file_path` outside the network attachment directory is a path on the server machine — the second kind: the server does not copy, hash or deduplicate it (`content_hash = null`, `reused = false`), a repeat adds a new row whatever the flag. The CONTENT of such an external path is read and written only with `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` (off by default; only a local desktop installation enables it — server and files under one OS user): this action accepts the path (a reference row), while the content routes answer `404` with `details.reason = "not_server_stored"` while the flag is off. Inline data is meant for small files (≤512 KiB); binaries of any size travel by the command of `attachments.upload`, never through an MCP response.',
    errors:
      '`VALIDATION_ERROR` (including invalid/empty base64, exceeding the 10 MiB server limit, missing `mime_type`, `data_base64` outside `kind=file`, a `file_path` that does not resolve on the server), `NOT_FOUND`. The documented MCP inline cap is 512 KiB — above it use `attachments.upload`. Without the flag the content routes answer `404` with `details.reason = "not_server_stored"`; this action and the guide never promise reading or writing such a path.',
    paramsContract: AttachmentsAdd,
  },
  {
    action: 'attachments.list',
    tool: 'etn.attachments.list',
    group: 'attachments',
    when: 'attachments of a thought/link/publication: metadata without the server `file_path`; `downloadable` — a server-stored copy exists',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'owner_type', required: true, desc: '`thought` | `link` | `publication`' },
      { name: 'owner_id', required: true, desc: 'owner id' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Returns `data` — one row per attachment: `id`, `kind`, `url`, `title`, `description`, `mime_type`, `file_size`, `downloadable` (a file with a copy inside the network attachment directory), and `meta.total`. The server path is never exposed; URL attachments are not downloadable.',
    errors: '`VALIDATION_ERROR` (unknown `owner_type`).',
    introducedInOps: true,
    paramsContract: AttachmentsList,
  },
  {
    action: 'attachments.read',
    tool: 'etn.attachments.read',
    group: 'attachments',
    when: 'read a text attachment in pages of ≤10 000 code points (`offset`/`limit`); non-text or no server copy — `text: null` + a download hint',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'attachment id' },
      { name: 'offset', desc: 'start position in code points (default 0)' },
      { name: 'limit', desc: 'page size in code points, at most 10 000 (default 10 000)' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Reads only the server-stored copy inside the network attachment directory. Returns `text`, `mime_type`, `offset`, `limit`, `truncated` (more text follows), `source_truncated` (the core cut the source at 200 000 characters) and `next_offset` (`null` on the last page). A non-text file, a URL attachment or an external path gives `text: null` with `hint`; no file bytes are returned.',
    errors: '`VALIDATION_ERROR` (`limit` over 10 000), `NOT_FOUND`.',
    introducedInOps: true,
    paramsContract: AttachmentsRead,
  },
  {
    action: 'attachments.download',
    tool: 'etn.attachments.download',
    group: 'attachments',
    when: 'a ready POSIX-shell `curl` command: download a file by a short-lived action token (3 uses, 10 minutes); no bytes or API key in the response',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'attachment id' },
      { name: 'file_name', desc: 'output file name (basename only; default — the stored copy name)' },
    ],
    destructive: false,
    // Выпуск токена — запись в системную БД и аудит: не readOnly (MCP spec:
    // readOnlyHint обещает «не изменять окружение»), паритет с upload.
    readOnly: false,
    effects:
      'issues a download token through the core and returns `command` (one POSIX-shell line for Git Bash/WSL), `method: "GET"`, `url`, `headers` (the token), `expires_at`, `uses_left: 3`, `file` (`name`/`mime_type`/`size`) and `hint`. The address comes only from `ETN_PUBLIC_BASE_URL`; the command needs no environment variables.',
    errors:
      '`VALIDATION_ERROR` (control characters, an empty `file_name`), `NOT_FOUND` (a URL attachment or no server copy, `details.reason = "no_file"`), `INTERNAL` (`ETN_PUBLIC_BASE_URL` is not set, `details.setting`), `RATE_LIMITED` (50 active tokens of the key).',
    introducedInOps: true,
    paramsContract: AttachmentsDownload,
  },
  {
    action: 'attachments.upload',
    tool: 'etn.attachments.upload',
    group: 'attachments',
    when: 'a ready multipart `curl` command: upload `local_file` from the agent machine (the server never reads the path) by a short-lived token (1 use)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'owner_type', required: true, desc: '`thought` | `link` | `publication`' },
      { name: 'owner_id', required: true, desc: 'owner id' },
      { name: 'local_file', desc: 'path on the agent machine; the server does not read it; omitted — the command carries `<LOCAL_FILE>`' },
      { name: 'title', desc: 'caption of the created attachment (`--form-string`)' },
      { name: 'description', desc: 'description of the created attachment (`--form-string`)' },
      { name: 'mime_type', desc: 'strict MIME token `type/subtype`, sent as `;type=`; parameters (`;charset=…`) are rejected' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'issues an upload token through the core and returns `command` (one POSIX-shell line for Git Bash/WSL), `method: "POST"`, `url`, `headers` (the token), `expires_at`, `uses_left: 1`, `target` (`owner_type`/`owner_id`) and `hint`. Execution gives `201` with the attachment card; no file bytes and no API key in the response.',
    errors:
      '`VALIDATION_ERROR` (control characters, a MIME type that is not a strict token), `FORBIDDEN` (a read-only key, `details.reason = "read_only_key"`), `NOT_FOUND` (owner not found), `INTERNAL` (`ETN_PUBLIC_BASE_URL` is not set, `details.setting`), `RATE_LIMITED` (50 active tokens of the key).',
    introducedInOps: true,
    paramsContract: AttachmentsUpload,
  },
  {
    action: 'attachments.copy',
    tool: 'etn.attachments.copy',
    group: 'attachments',
    when: 'add owners of an existing attachment to SEVERAL objects (the file is not duplicated); degenerate form of adding owners',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'source attachment id' },
      { name: 'target_owner_type', required: true, desc: '`thought` | `link` | `publication`' },
      { name: 'target_owner_ids', required: true, desc: 'array of owner ids' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'adds ownerships to the same attachment row (no new rows, 0.12.1, ADR `9f90b010`); already owning ones go to `skipped`.',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: AttachmentsCopy,
  },
  {
    action: 'attachments.search',
    tool: 'etn.attachments.search',
    group: 'attachments',
    when:
      'find attachments by keywords (title/description/url/file_path) OR select them by an AST body of the "attachments" profile (name/type/MIME/owners/size; XOR with flat filters)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'q', desc: 'search mini-syntax: words, `-word`, `*`; incompatible with `ast`' },
      { name: 'ast', desc: 'filter body of the "attachments" profile (`version`+`filter`); XOR with `q`/`kind`/`exclude_owner_*`' },
      { name: 'kind', desc: '`url` | `file`' },
      { name: 'exclude_owner_type', desc: 'hide owners of this type' },
      { name: 'exclude_owner_id', desc: 'hide a specific owner' },
      { name: 'limit', desc: '≤ 200' },
      { name: 'offset', desc: 'offset' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Two paths (XOR): keywords `q` (union of title/description/url/file_path) OR an `ast` body — operands of the "attachments" profile (the sets mirror the `ATTACHMENT_OPERATOR_SETS` registry; parity is held by `guard-guide-filter-operators.test.ts`):\n' +
      '- `name` — `eq/ne/contains/not_contains/in/not_in/matches` (title; `matches` — "has the words");\n' +
      '- `kind` — `eq/ne/in/not_in` (file/url);\n' +
      '- `mime_type` — `eq/ne/contains/not_contains/in/not_in` (MIME subtype);\n' +
      '- `owner` — `in/not_in/all_of/in_hierarchy/not_in_hierarchy/eq/ne/gt/gte/lt/lte/is_empty/not_empty` (owners: filled/not filled; in the type list; sub-selection by owner thoughts `in`/`not_in`/`all_of`; "in the hierarchy" over owner thoughts using the leaf `mode`/`link_types` — the same three modes as the thought view, `etn.guide { topic: "thoughts.query" }` → "Hierarchy modes"; count);\n' +
      '- `size` — `eq/ne/gt/gte/lt/lte/between/not_between/is_empty/not_empty` (bytes: comparisons/"between"/filled).\n' +
      'AST grammar — `etn.guide { topic: "thoughts.query" }`; result order — `created_at DESC`.',
    errors:
      '`VALIDATION_ERROR` (including XOR `ast` with flat filters and an operand outside the "attachments" profile), red diagnostic (deleted entity).',
    paramsContract: AttachmentsSearch,
  },
  {
    action: 'attachments.usage',
    tool: 'etn.attachments.usage',
    group: 'attachments',
    when: 'find out who holds the attachment and where it is used — owners (thoughts, links, publications) and usages (icons/covers/texts)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'attachment row id' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Returns the owners of THIS attachment (`owners`: `{ owner_type, owner_id, title }`, for a link `title` is null) and its usages (`usages`: `{ usage: "icon"|"cover"|"text", owner_type, owner_id, title }`; `text` — extension point 87c455db).',
    errors: '`NOT_FOUND`.',
    paramsContract: AttachmentsUsage,
  },
  {
    action: 'attachments.update',
    tool: 'etn.attachments.update',
    group: 'attachments',
    when: 'edit attachment METADATA (title/description/icon; last-write-wins), `kind` and the owner are immutable',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'attachment id' },
      { name: 'title', desc: 'new caption (rename)' },
      { name: 'description', desc: 'new description' },
      { name: 'icon', desc: 'preview icon as a `data:` URL (null — clear)' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'updates metadata (title/description/icon), event `attachment.updated`; owners are managed by `attachments.add`/`attachments.copy`/`attachments.removeOwner`.',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: AttachmentsUpdate,
  },
  {
    action: 'attachments.removeOwner',
    tool: 'etn.attachments.removeOwner',
    group: 'attachments',
    when: 'remove ONE ownership of the (attachment, object) pair — "delete attachment" on the "Attachments" tab; the last live owner deletes the attachment',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'attachment_id', required: true, desc: 'attachment id' },
      { name: 'owner_type', required: true, desc: '`thought` | `link` | `publication`' },
      { name: 'owner_id', required: true, desc: 'owner id' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'removes the ownership (tombstone in a layer / deletion in the base); when the last live owner in ALL layers is removed, the attachment and its file are deleted (owner-cleanup), event `attachment.deleted`. Guard `ATTACHMENT_OWNER_IS_ICON` (409) — forbidden if the object itself uses the attachment as an icon/cover.',
    errors:
      '`VALIDATION_ERROR` (including `409 ATTACHMENT_OWNER_IS_ICON`), `NOT_FOUND` (no ownership or attachment).',
    paramsContract: AttachmentsRemoveOwner,
  },

  // ---- activity ------------------------------------------------------------
  {
    action: 'activity.rollup',
    tool: 'etn.activity.rollup',
    group: 'activity',
    when: 'roll the activity log up to `until_ms` (for live entities the extreme entries remain)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'until_ms', required: true, desc: 'boundary in ms' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'IRREVERSIBLY deletes excess log rows in one transaction; returns `{ removed, kept }`.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ActivityRollup,
  },
  {
    action: 'activity.truncate',
    tool: 'etn.activity.truncate',
    group: 'activity',
    when: 'hard-truncate the activity log up to `until_ms` (including creation/deletion entries)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'until_ms', required: true, desc: 'boundary in ms' },
    ],
    destructive: true,
    readOnly: false,
    effects: 'IRREVERSIBLY deletes all rows with `occurred_at_ms <= until_ms`; returns `{ removed }`.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ActivityTruncate,
  },

  // ---- layers --------------------------------------------------------------
  {
    action: 'layers.create',
    tool: 'etn.layers.create',
    group: 'layers',
    when: 'create a layer under a parent (by default — the session layer); does not switch the session',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'title', required: true, desc: 'layer name' },
      { name: 'parent_id', desc: 'parent (by default — the session layer)' },
      { name: 'comment', desc: 'why the layer' },
      { name: 'git_branch', desc: 'branch name' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'creates the layer; journal row `layer.created`.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: LayersCreate,
  },
  {
    action: 'layers.update',
    tool: 'etn.layers.update',
    group: 'layers',
    when: 'rename a layer and/or change its comment',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
      { name: 'title', desc: 'new name (immutable for the base layer)' },
      { name: 'comment', desc: 'new comment' },
      { name: 'expected_version', desc: 'optimistic lock' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'updates the layer; journal row `layer.updated`.',
    errors: '`VALIDATION_ERROR` (nothing to change), `VERSION_CONFLICT`.',
    paramsContract: LayersUpdate,
  },
  {
    action: 'layers.delete',
    tool: 'etn.layers.delete',
    group: 'layers',
    when: 'delete a layer together with its descendant subtree; the base layer cannot be deleted',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
      { name: 'cascade', desc: 'descendant count from `layers.list` (cascade confirmation)' },
    ],
    destructive: true,
    readOnly: false,
    effects: 'physically removes shadows and tombstones of the subtree, auto-cleans the basket.',
    errors: '`VALIDATION_ERROR`, `409` on a `cascade` mismatch, `422` on live descendants.',
    paramsContract: LayersDelete,
  },
  {
    action: 'layers.diff',
    tool: 'etn.layers.diff',
    group: 'layers',
    when: 'structural difference of the layer from its parent (links: added/removed/type changed/reparented), paginated and by section',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
      {
        name: 'sections',
        desc:
          'subset of sections: `links.added`/`links.removed`/`links.type_changed`/' +
          '`links.reorder_collapsed`/`links.reparented`/`overridden.thought_ids`/' +
          '`overridden.link_ids` (by default — all; unknown section → VALIDATION_ERROR)',
      },
      {
        name: 'limit',
        desc: 'page size in items, 1…1000 (default 200); the byte budget may return fewer',
      },
      { name: 'cursor', desc: '`next_cursor` of the previous page (opaque keyset: section + id)' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. The response is ALWAYS paginated: `counts` — totals across all sections, ' +
      '`links`/`overridden` — only the requested sections with a page of items, ' +
      '`truncated: true` + `reason: "has_more"` + `next_cursor` when something remains. Each page ' +
      'is guaranteed to fit the MCP budget (~48 KB against `maxModelBytes = 50000`), ' +
      'the transport does not cut it. A call without parameters — the first page (default limit).',
    errors: '`VALIDATION_ERROR` (unknown section, invalid/foreign cursor), `NOT_FOUND`.',
    paramsContract: LayersDiff,
  },
  {
    action: 'layers.diff_doc',
    tool: 'etn.layers.diff_doc',
    group: 'layers',
    when: 'substantive difference of the layer — two markdown documents for a line-by-line comparison (small layers, point audits)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. NOT sectioned and NOT paginated: the whole difference is returned as one ' +
      'markdown block (`layer_doc` + `target_doc`). Landmarks: a layer with ~1142 overridden rows ' +
      'gave ~17.5 MB of markdown — unreadable for a model. Purpose — small layers and point audits; ' +
      'for big layers use the paginated `layers.diff` (sections + cursor).',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: LayersDiffDoc,
  },
  {
    action: 'layers.merge',
    tool: 'etn.layers.merge',
    group: 'layers',
    when: 'merge the layer into its parent — fully, as a closed subset of `tables` or with one thought `thought_id`',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
      { name: 'tables', desc: '`{ branchable_table: [id…] }` for a partial merge' },
      {
        name: 'thought_id',
        desc: 'merge one thought: the server itself assembles the closed subset of its rows (the thought itself, synonyms, properties, comments, attachments, its edges)',
      },
      {
        name: 'mode',
        desc: 'with `thought_id`: `overwrite` (default — the layer version wins) | `combine` (the permanent comment is combined with the base, conflict markers)',
      },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'applies the layer changes to the parent; on a conflict — reject entirely (except a thought merge: `base_version` mismatches on its rows are cleared — the chosen "layer version wins" variant); creates a reserve layer.',
    errors:
      '`VALIDATION_ERROR` (`conflicts` — including `reason: "base_row_missing"` for a layer shadow based on a row the parent no longer has; `missing_closure`), `NOT_FOUND`.',
    paramsContract: LayersMerge,
  },
  {
    action: 'layers.discard',
    tool: 'etn.layers.discard',
    group: 'layers',
    when: '"Discard changes": remove all edits of one thought from the layer (the thought returns to the base state)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer id' },
      { name: 'thought_id', required: true, desc: 'the thought whose layer edits are discarded' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'physically deletes the rows of the thought from the layer (the thought itself, synonyms, property values, comments with targets, ' +
      'attachments and its edges); the base is not touched. The thought returns to the base state; one created only ' +
      'in the layer — disappears. Journal row `layer.updated`, `thought`/`link`/`comment`/`attachment` `deleted` rows for entities the discard removed ' +
      '(no live row left; for an attachment — also no live ownership left), an audit entry.',
    errors: '`VALIDATION_ERROR` (base/service layer, no thought changes), `NOT_FOUND`.',
    paramsContract: LayersDiscard,
  },
  {
    action: 'layers.conflicts',
    tool: 'etn.layers.conflicts',
    group: 'layers',
    when:
      'upcoming merge conflicts of the layer: rows whose base_version lags behind the base or whose base row the base no longer has (read-only preview)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only: the layer rows that would make the merge reject entirely (§8.1), ' +
      'with the "was in the base / became in the layer" difference (§8.5). No writes; a trial merge is not needed. ' +
      'The same report is served by REST `GET /networks/{networkId}/layers/{layerId}/conflicts` (both paths read one domain).',
    errors: '`VALIDATION_ERROR` (base/service layer), `NOT_FOUND`.',
    paramsContract: LayersConflicts,
  },
  {
    action: 'layers.reset_override',
    tool: 'etn.layers.reset_override',
    group: 'layers',
    when:
      'reset the overlap of selected layer rows: rebind base_version to the current base so the merge passes; for a row based on a base row that no longer exists this is the explicit way to re-create it (the row becomes a new insert)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'layer_id', required: true, desc: 'layer' },
      {
        name: 'tables',
        required: true,
        desc: '`{ branchable_table: [id…] }` — specific layer rows (not the whole layer)',
      },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'for the selected shadow rows `base_version` becomes the current version of the same row in the ancestor; ' +
      'the layer content is preserved, the base is not changed. The lagging shadow version is raised to the base version ' +
      'so the merge does not roll back numbering. Journal row `layer.updated`, an audit entry.',
    errors:
      '`VALIDATION_ERROR` (the row is not in the layer — `details.unknown`, an empty set, base/service layer), `NOT_FOUND`.',
    paramsContract: LayersResetOverride,
  },

  // ---- thoughts ------------------------------------------------------------
  {
    action: 'thoughts.path',
    tool: 'etn.thoughts.path',
    group: 'thoughts',
    when: 'shortest path between two thoughts over undirected parent/child edges',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'from_id', required: true, desc: 'start' },
      { name: 'to_id', required: true, desc: 'end' },
      { name: 'max_depth', desc: 'depth limit (by default TRAVERSAL_DEFAULTS.MAX_DEPTH, ≤ 100)' },
      { name: 'link_filter', desc: '`{ type_ids?, include_structural? }`' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ThoughtsPath,
  },
  {
    action: 'thoughts.mentions',
    tool: 'etn.thoughts.mentions',
    group: 'thoughts',
    when: 'where the thought is mentioned by name/synonym in comment texts (FTS)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ThoughtsMentions,
  },
  {
    action: 'thoughts.backlinks',
    tool: 'etn.thoughts.backlinks',
    group: 'thoughts',
    when:
      'explicit ID references to the thought in comment texts: `[[#<id>]]`, `[[n:<net>#<id>]]` and' +
      ' the transclusion of its comment (`!` prefix, optional section anchor — the same' +
      ' reference; error 0afd8419)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ThoughtsBacklinks,
  },
  {
    action: 'thoughts.mentions_scan',
    tool: 'etn.thoughts.mentions_scan',
    group: 'thoughts',
    when: 'scan text for mentions; with `create_links: true` creates links',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'text', desc: 'text to scan (XOR with `source`)' },
      { name: 'source', desc: '`{ comment_id }` or `{ thought_id }` — take the text from there (XOR with `text`)' },
      { name: 'case_sensitive', desc: 'case sensitivity' },
      { name: 'use_synonyms', desc: 'consider synonyms' },
      { name: 'use_wildcards', desc: '`*` infix' },
      { name: 'min_confidence', desc: 'confidence threshold 0..1' },
      { name: 'create_links', desc: 'bulk mode: auto-create edges for the found mentions (requires `link_type` and `source_thought_id`)' },
      { name: 'link_type', desc: 'link type of the auto-created edges (bulk mode)' },
      { name: 'link_direction', desc: 'technical bulk direction of the auto-created edges (`out` | `in`): one direction for the whole batch, not a per-thought linking choice' },
      { name: 'source_thought_id', desc: 'source thought of the auto-created edges' },
    ],
    destructive: false,
    readOnly: true,
    mutatingParams: [{ param: 'create_links', equals: true }],
    effects:
      'without `create_links` — a read; with `create_links: true` — creates links (write budget, audit row) and is counted as MUTATING: blocked by `SERVER_UPDATING` during server maintenance (bug df2d971f). The REST twin `POST /mentions/scan` has no such mode (only a mention search in the submitted texts), so the REST read allowlist does not depend on this mode.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ThoughtsMentionsScan,
  },
  {
    action: 'thoughts.copy_subtree',
    tool: 'etn.thoughts.copy_subtree',
    group: 'thoughts',
    when: 'copy a subgraph between networks (BFS snapshot, ≤ 50 nodes)',
    params: [
      { name: 'source_network_id', required: true, desc: 'source network' },
      { name: 'target_network_id', required: true, desc: 'target network (it needs the ontology for the types)' },
      { name: 'root_thought_ids', required: true, desc: 'copy roots' },
      { name: 'max_depth', desc: '≤ 20, default 5' },
      { name: 'include', desc: 'parts: `thought`/`links`/`properties`/`comments`/`attachments`' },
      { name: 'duplicate_policy', desc: '`fail` | `reuse` | `skip` | `create_always`' },
      { name: 'id_remap', desc: 'return id mapping maps (default true)' },
      { name: 'target_parent_thought_id', desc: 'where to hang the roots (by default — no parent)' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'materializes the subgraph in the target network in one transaction; events of the created thoughts/links; ' +
      'parts that could not be carried over are returned in `warnings` instead of being lost silently: ' +
      '`PROPERTY_NOT_COPIED` (property values, e.g. a `cross_network_ref` whose target is unavailable or points ' +
      'to the target network itself), `PERMANENT_COMMENT_NOT_COPIED` (a thought/link permanent comment), ' +
      '`ATTACHMENT_NOT_COPIED` (a thought/link attachment), `LINK_NOT_COPIED` (a link not created on `reuse`).',
    errors: '`VALIDATION_ERROR` (duplicates/missing ontology/HOME as a root).',
    paramsContract: ThoughtsCopySubtree,
  },
  {
    action: 'thoughts.delete',
    tool: 'etn.thoughts.delete',
    group: 'thoughts',
    when: 'physically delete a thought (the block check first)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
      { name: 'expected_version', desc: 'optimistic lock' },
    ],
    destructive: true,
    readOnly: false,
    effects: 'cascades the deletion of links/comments/attachments/property values; event `thought.deleted`.',
    errors: '`VALIDATION_ERROR` (blocked), `NOT_FOUND`, `PROTECTED_ENTITY` (HOME — a protected thought, `is_protected`).',
    paramsContract: ThoughtsDelete,
  },
  {
    action: 'thoughts.deletion_check',
    tool: 'etn.thoughts.deletion_check',
    group: 'thoughts',
    when: 'what blocks a physical deletion of thoughts (use in properties, layers, future orphans)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_ids', required: true, desc: 'array of thoughts (≤ 200)' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: ThoughtsDeletionCheck,
  },
  {
    action: 'usage_clear',
    tool: 'etn.thoughts.usage_clear',
    group: 'thoughts',
    when:
      'clear the "used in properties" deletion block: mark the edges of BLOCKING link properties ' +
      '(`blocks_target_deletion`) referencing the thought for deletion; non-blocking references stay',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'marks the BLOCKING usage edges for deletion (non-blocking link-property references are not touched: ' +
      'the usage view lists all edges, the clear removes only blocking ones); a live duplicate triple is removed ' +
      'as a whole and still counts as ONE cleared reference; returns `{ cleared }`. The removal is smart ' +
      '(0.14.1, ADR a967d865): in the base and for an edge created in the current layer it is physical and ' +
      'irreversible (the edge vanishes together with its comments, attachments and property values); an edge of ' +
      'the base/ancestor in a working layer goes to the basket and can be restored with `links.restore`. Because ' +
      'the operation changes other thoughts and its physical branch is irreversible, it is destructive and requires ' +
      '`confirm: true`.',
    errors:
      '`VALIDATION_ERROR` — `confirm: true` is missing (destructive action); `NOT_FOUND`.',
    paramsContract: ThoughtsUsageClear,
  },
  {
    action: 'thoughts.trash',
    tool: 'etn.thoughts.trash',
    group: 'thoughts',
    when: 'put the thought in the basket (`trashed: true`) or restore it (`trashed: false`); does not check blocks',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
      { name: 'trashed', required: true, desc: '`true` — to the basket, `false` — restore' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'a reversible operation: changes only the `marked_for_deletion` flag, events `thought.updated`, journal `trashed`/`restored`.',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: ThoughtsTrash,
  },
  {
    action: 'links.delete',
    tool: 'etn.links.delete',
    group: 'links',
    when: 'delete one edge (or its whole live duplicate triple) by `link_id` with smart deletion by layers: the address names one edge, and if the same triple is alive in several layers, the duplicate is removed as a whole; this action addresses exactly ONE edge id — a thought-pair edge is removed by clearing the link property value (`properties_remove`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'link_id', required: true, desc: 'link id' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'Smart deletion (0.14.1, ADR a967d865): in the base and for an edge created in the current layer — a physical deletion (`link.deleted`, irreversible: the edge disappears together with its comments, attachments and property values, there is no basket); for an edge from the base/ancestor in a layer — a basket mark (`link.updated`, `marked_for_deletion: true`), reversible by `links.restore`. A physical deletion happens only when no other layer holds a live shadow of the edge — a child-layer edit of a layer-created edge keeps it from being deleted (0.16.2, bug 97b64a69). A live duplicate triple (the same triple alive in several layers, bug 374c9776) is removed as a whole — the fresh layer row physically, the base/ancestor row to the layer basket — with one event and one journal row per row removed; rows already in the basket are not alive — they are neither counted nor re-marked. The physical branch is irreversible, so the action is destructive and requires `confirm: true`. The edge endpoints are not touched. Returns `{ link_id, action }` — `deleted` | `trashed` | `noop` (idempotent, the action of the requested row first).',
    errors:
      '`VALIDATION_ERROR` — `confirm: true` is missing (destructive action); the edge is held by a live shadow in a layer (base context — any working layer; a layer — its child layers) and cannot be deleted physically, the holders are in `details.blocking.layers`; a duplicate triple cannot be collapsed inside one layer (live rows in several layers above, or the triple slot in the current layer already taken by a row of this layer — a live duplicate or a basket row), the rows are in `details.links` (bugs 374c9776, a9615f9b). A missing or already marked edge — an idempotent no-op (`action: "noop"`).',
    paramsContract: LinksDelete,
  },
  {
    action: 'links.restore',
    tool: 'etn.links.restore',
    group: 'links',
    when: 'restore a link from the basket (`trashed: false`) — the counterpart of `links.delete` for an edge of the base/ancestor marked in a layer',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'link_id', required: true, desc: 'link id' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'a reversible operation: clears the `marked_for_deletion` flag on the link, event `link.updated`, journal `restored` ' +
      '(parity with REST `PATCH /links/{id}` with `marked_for_deletion: false`). Works the same for the base and a layer, ' +
      'including edges marked by the smart deletion of a link property. An already-live link is a no-op: no version bump, ' +
      'event or journal entry (like `properties.add` for a live edge).',
    errors:
      '`VALIDATION_ERROR` — restoring a base/ancestor row while the triple slot in the current layer is already taken by a live row of this layer (a live duplicate triple, bug a9615f9b; the rows are in `details.links`) — settle the duplicate first (`links.delete` removes it as a whole) or restore from another layer; `NOT_FOUND`.',
    paramsContract: LinksRestore,
  },
  {
    action: 'links.invert',
    tool: 'etn.links.invert',
    group: 'links',
    when: 'swap the ends of one edge or of a list (`link_id` XOR `link_ids`, up to 200) — a role filled from the wrong side',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'link_id', required: true, desc: 'link id — XOR with `link_ids`' },
      { name: 'link_ids', desc: 'up to 200 link ids — XOR with `link_id`' },
      {
        name: 'expected_version',
        desc: 'optimistic concurrency; only together with a single `link_id`',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'swaps `source_id`/`target_id`, returning `items[]` in request order: `link_id` (requested), `new_link_id` (factual), `source_id`/`target_id` (after the call), `version`, `action: "repointed"`. In the base the event is `link.updated` and the id stays; in a working layer the row is re-pointed per S14 (`1f1200a1`) — a NEW id, events `link.deleted` (old) + `link.created` (new), and the dependants move with it (`b2eefbfb`): the permanent and chronological comments keep their ids, `comment_targets`, attachments (with the legacy owner mirror) and property values change only their owner; the old id is dead. One transaction per call: an error of any item rolls the whole batch back; one write-budget slot and one `audit_log` row per call (the action name above; `targetId` is the first item). `new_link_id === link_id` means the base. Repeating the call in the base inverts the edge back; in a layer the old id is already dead. Mutual A→B and B→A edges in one batch: the first element that would collide is rejected as a duplicate and the whole batch is unchanged.',
    errors:
      '`VALIDATION_ERROR` — neither or both of `link_id`/`link_ids`, a duplicate id in `link_ids` (`details.duplicate_ids`), `expected_version` together with `link_ids`, a self-loop, or a basket row occupying the resulting triple slot of the current layer (`details.links`); a live shadow of the old edge in a child working layer rejects the re-point with `details.status: 409` and `details.holding_layers` (nothing changes). `DUPLICATE` (409) — a live visible duplicate of the resulting triple, `details.existing_link_id`. `NOT_FOUND` — the edge does not exist or is not visible in the current layer. `VERSION_CONFLICT` — `expected_version` does not match. Element errors carry `details.link_id`.',
    paramsContract: LinksInvert,
    introducedInOps: true,
  },
  {
    action: 'links.comment',
    tool: 'etn.links.comment',
    group: 'links',
    when: 'write or replace the PERMANENT comment of ONE edge by `link_id` (why this link), one comment per edge — a repeat updates it; read back via `etn.comments.get { comment_id }`',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'link_id', required: true, desc: 'link id (from a property write response)' },
      {
        name: 'body_md',
        required: true,
        desc: 'markdown body; an empty body is allowed and clears the text',
      },
      {
        name: 'expected_version',
        desc: 'optimistic concurrency of the comment; without a comment — VERSION_CONFLICT with `details.current: null`',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'creates or updates the SINGLE permanent comment of the edge; the row is looked up by its owner, so after an inversion in a layer the comment is found by `new_link_id` and a repeat updates the SAME `comment_id`. Returns `{ link_id, comment_id, version, action: "created" | "updated", warnings?, request_id }` + the `layer` echo; `version` is post-increment; `warnings` is present only when non-empty (`TRANSCLUSION_LOST` with the lost sources — the write is still applied). One write-budget slot and one transaction: event `comment.created` (`{ comment }`) / `comment.updated` (id/owner/kind/changes/version), one journal row (`kind: "comment"`), one `audit_log` row (action `links.comment`, `targetType: "link"`, `targetId` = link_id). `body_html` is re-rendered, the task projection re-parses inside the update, FTS is updated by a trigger; `link.updated` is NOT published and the thought comments are untouched.',
    errors:
      '`NOT_FOUND` — no such edge (`details.link_id`). `VALIDATION_ERROR` — the edge is in the basket (`details.reason: "link_in_trash"`, `details.link_id`; nothing is written, no event/journal/audit), or `body_md` is over the render limit (`details.field`/`details.limit`, `details.link_id`). `VERSION_CONFLICT` — `expected_version` does not match (`details.link_id`, `details.comment_id`, `details.current`; `current: null` and no comment is created when there is none). `LOCKED` — the edge is locked by another member (`details.holder`; no `link_id`).',
    paramsContract: LinksComment,
    introducedInOps: true,
  },
  {
    action: 'properties.resolve',
    tool: 'etn.properties.resolve',
    group: 'properties',
    when: 'explicit resolution of `cross_network_ref` link property values: open the target networks and refresh the name snapshots',
    params: [
      { name: 'network_id', required: true, desc: 'network owning the property' },
      { name: 'owner_type', required: true, desc: '`thought` | `link`' },
      { name: 'owner_id', required: true, desc: 'property owner id' },
      { name: 'key', required: true, desc: 'property key of the `cross_network_ref` kind' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'a service read with a snapshot refresh; if the target/network is gone → the value is marked `unresolved` (the old name is kept). Returns `values`. No write budget and no audit row.',
    errors: '`VALIDATION_ERROR` (the property is not `cross_network_ref`), `NOT_FOUND`.',
    paramsContract: PropertiesResolve,
  },
  {
    action: 'ontology.delete',
    tool: 'etn.ontology.delete',
    group: 'ontology',
    when: 'delete one ontology entity (`thought_type` / `link_type` / `property` / `type_property` / `type_view`); without `force` a used element is rejected with counters, and a `thought_type` with child types is rejected as well',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'kind', required: true, desc: '`thought_type` | `link_type` | `property` | `type_property` | `type_view`' },
      { name: 'id', required: true, desc: 'entity id' },
      { name: 'force', desc: 'cascade deletion of a used element; for `thought_type` — together with the whole subtree of child types' },
    ],
    destructive: true,
    readOnly: false,
    effects: 'with `force` — cascade by the rules (`thought_type` deletes itself plus every descendant, children before the parent, and emits `thought-type.deleted` for each of them / nulling `type_id` of thoughts of every deleted type / detaching links of the type — the edges are NOT deleted, they lose `type_id` and become structural, `affected_counts.links_becoming_structural` counts the live ones / `property_values` / bindings / cascade of type views); deleting a link property removes its paired link type the same way as REST `DELETE /properties/:id` (edges lose `type_id`, the live count is in `affected_counts.links_becoming_structural`); an element in `type_roles` is rejected even with `force` (`thought_type`: any type of the subtree is checked); `affected_counts` of a thought type aggregate the whole subtree and tell its size (`children_count`, `cascade_types_count`). In a working layer the deletion is layered: visible values and bindings get tombstones, base rows stay physically intact, so `affected_counts` are usage counters taken at call time (via `*_v`), not a report of the deletion effect. One write budget + one audit_log row.',
    errors: '`VALIDATION_ERROR` (a used element without `force`, a `thought_type` with child types without `force`, a role in `type_roles`), `NOT_FOUND`.',
    paramsContract: OntologyDelete,
  },

  // ---- trash ---------------------------------------------------------------
  {
    action: 'trash.list',
    tool: 'etn.trash.list',
    group: 'trash',
    when: 'the network basket: thoughts and links marked for deletion with a block check',
    params: [{ name: 'network_id', required: true, desc: 'network' }],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: TrashList,
  },
  {
    action: 'trash.purge',
    tool: 'etn.trash.purge',
    group: 'trash',
    when: 'empty the basket: physically delete everything that is not blocked',
    params: [{ name: 'network_id', required: true, desc: 'network' }],
    destructive: true,
    readOnly: false,
    effects: 'physically deletes the unblocked ones in one transaction; returns `{ purged, skipped }`.',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: TrashPurge,
  },

  // ---- export / import -----------------------------------------------------
  {
    action: 'export.subgraph',
    tool: 'etn.export.subgraph',
    group: 'export',
    when: 'export a subgraph as Markdown/HTML/`.etnx` (response or file)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'seed_ids', required: true, desc: 'traversal seeds (≤ 50)' },
      { name: 'radius', required: true, desc: 'subgraph traversal radius from the seeds (0 — seeds only)' },
      { name: 'format', desc: '`markdown` (default) | `html` | `etnx`' },
      { name: 'etnx_options', desc: 'for `etnx`: `{ include_types?, include_attachments?, include_chronology?, include_subtree?, subtree_depth? (1..20) }`' },
      { name: 'destination', desc: 'only for `format: "etnx"`: `{ kind: "etnx_file", path, overwrite? }` — the server writes the archive to a real path inside the server export directory `<dataDir>/exports` (symlinks and `..` cannot escape it; an external path needs `ETN_ALLOW_EXTERNAL_EXPORT_PATHS`, off by default) and returns `{ path, size, counts }` instead of `content_b64`; an existing file — only with `overwrite: true`' },
    ],
    destructive: false,
    readOnly: true,
    // Круг 1 (2026-12-19, решение оркестратора, вариант B): без `destination` —
    // чтение (архив в `content_b64`), с `destination` — запись `.etnx` на ФС,
    // поэтому вызов с `destination` изменяющий для гейта обслуживания.
    mutatingParams: [{ param: 'destination', present: true }],
    effects:
      'read-only without `destination`: `format: etnx` returns a base64 archive in `content_b64` — the diskless alternative for agents (`markdown`/`html` return text in the response); mutating with `destination`: writes the `.etnx` archive only inside `<dataDir>/exports` (symlinks and `..` cannot escape it; an outside path is `FORBIDDEN` unless `ETN_ALLOW_EXTERNAL_EXPORT_PATHS` is enabled), returns `{ path, size, counts }` (thoughts/links/attachments/types), and is blocked during server maintenance (SERVER_UPDATING) as any mutating call. The subgraph is exported from the seeds: "the whole network" is emulated by the HOME seed with `include_subtree: true` and `subtree_depth` (up to 20) — `radius` is then secondary.',
    errors:
      '`VALIDATION_ERROR`, `FORBIDDEN` (`destination.path` outside the export directory, `details.field = "destination.path"`, `details.reason = "outside_export_dir"`), `INTERNAL`.',
    paramsContract: ExportSubgraph,
  },
  {
    action: 'import.dry_run',
    tool: 'etn.import.dry_run',
    group: 'import',
    when: 'preview of an `.etnx` import: the plan, conflicts and warnings without side effects',
    params: [
      { name: 'network_id', required: true, desc: 'target network' },
      { name: 'source', required: true, desc: '`{ kind: "etnx_file", path }` (the path must be inside the server import directory `<dataDir>/imports`; an external path needs `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`, off by default) or `{ kind: "etnx_base64", content_base64 }`' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only (manifest validation + the same dry-run plan as REST preview, rolled back); no writes. `etnx_file` reads only a real file inside `<dataDir>/imports` (symlinks and `..` cannot escape it); an outside path is `FORBIDDEN` with `details.reason = "outside_import_dir"` unless `ETN_ALLOW_EXTERNAL_IMPORT_PATHS` is enabled. Returns `{ ok: true, manifest_version, source_network_name, plan, conflicts, warnings }`. Single merge policy: `plan.rejected` is always `false`; `plan` has `{ rejected, thoughts, links, comments, attachments, thought_types, link_types, properties, type_properties, publications, shelves }` with counts matching the actual import. Each conflict: `{ kind: "duplicate_id" | "duplicate_title", id, title, existing_id, reason }`; `warnings` is always an array of `{ code, entity_type?, entity_id?, details? }` (no free text).',
    errors:
      '`VALIDATION_ERROR`, `NOT_FOUND` (`etnx_file` missing inside the import directory, `details.path`), `FORBIDDEN` (`etnx_file` outside the import directory, `details.field = "source.path"`, `details.reason = "outside_import_dir"`).',
    paramsContract: ImportDryRun,
  },
  {
    action: 'import.subgraph',
    tool: 'etn.import.subgraph',
    group: 'import',
    when: 'apply `.etnx` to a network in one transaction under the single merge policy',
    params: [
      { name: 'network_id', required: true, desc: 'target network' },
      { name: 'source', required: true, desc: '`{ kind: "etnx_file", path }` (the path must be inside the server import directory `<dataDir>/imports`; an external path needs `ETN_ALLOW_EXTERNAL_IMPORT_PATHS`, off by default) or `{ kind: "etnx_base64", content_base64 }`' },
      { name: 'parent_thought_id', desc: 'where to hang the roots (by default — HOME)' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'materializes thoughts/links/comments/attachments under the single merge policy (Q16; `duplicate_id`/`duplicate_title` conflicts are merged, not rejected). `imported` repeats the full `ImportSummary` (including `warnings` and `manifest_version`) plus `updated_thought_ids`, `updated_link_ids`, `created_attachment_ids`, `updated_attachment_ids`; top level is `{ imported, conflicts, manifest_version, layer, request_id }` (`conflicts` is empty on success). `etnx_file` reads only a real file inside `<dataDir>/imports` (symlinks and `..` cannot escape it); an outside path is `FORBIDDEN` with `details.reason = "outside_import_dir"` unless `ETN_ALLOW_EXTERNAL_IMPORT_PATHS` is enabled.',
    errors:
      '`VALIDATION_ERROR`, `NOT_FOUND` (`etnx_file` missing inside the import directory, `details.path`), `FORBIDDEN` (`etnx_file` outside the import directory, `details.field = "source.path"`, `details.reason = "outside_import_dir"`).',
    paramsContract: IMPORT_SUBGRAPH,
  },

  // ---- metrics -------------------------------------------------------------
  {
    action: 'metrics.reads',
    tool: 'etn.metrics.reads',
    group: 'metrics',
    when: 'thought read counters: `top` (popular) or `cold` (never read)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'kind', desc: '`top` (default) | `cold`' },
      { name: 'since', desc: 'for `cold`: not read since this ISO date' },
      { name: 'limit', desc: '≤ 200' },
      { name: 'include_inactive', desc: 'include inactive ones' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`NOT_FOUND`, `FORBIDDEN`.',
    paramsContract: MetricsReads,
  },
  {
    action: 'metrics.tools',
    tool: 'etn.metrics.tools',
    group: 'metrics',
    when: 'MCP tool call telemetry (frequency and errors) — the basis for the roster revision',
    params: [
      { name: 'network_id', desc: 'limit to a network' },
      { name: 'from_ms', desc: 'lower bound of `last_call_at`' },
      { name: 'to_ms', desc: 'upper bound' },
      { name: 'group_by', desc: '`tool` (default) | `tool+network` | `tool+key`' },
      { name: 'limit', desc: '≤ 200' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`FORBIDDEN`.',
    paramsContract: MetricsTools,
  },

  // ---- networks / members / changes ---------------------------------------
  {
    action: 'networks.list',
    tool: 'etn.networks.list',
    group: 'networks',
    when: 'networks available to the key user: role, member count, `description`/`when_to_use` (two lines), `has_structure`, `first_day_of_week`',
    params: [],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '—',
    paramsContract: NetworksList,
    // 0.17.2 (задача 20c704a7): инструмент возвращён в постоянный набор;
    // действие сохранено для обратной совместимости и даёт тот же список.
    permanentTool: true,
  },
  {
    action: 'networks.write',
    tool: 'etn.networks.write',
    group: 'networks',
    when: 'create a network (without `network_id`) or change one (owner/admin; `home_thought_id` assigns HOME)',
    params: [
      { name: 'network_id', desc: 'absent — creation; present — edit' },
      { name: 'display_name', desc: 'name (required on creation)' },
      {
        name: 'description',
        desc:
          'description — at most 600 Unicode code points on create and on a changed value of an ' +
          'update; longer → `VALIDATION_ERROR` with `details: { field, value }`',
      },
      {
        name: 'when_to_use',
        desc:
          'when to use the network — at most 600 Unicode code points, the same limit and error as ' +
          '`description`; on creation the field is rejected (`VALIDATION_ERROR`, ' +
          '`details.field = when_to_use`): create the network first and set the field with an update',
      },
      { name: 'conventions', desc: 'network rules' },
      { name: 'examples', desc: 'examples' },
      { name: 'type_roles', desc: 'type role map (`null` removes the role)' },
      { name: 'first_day_of_week', desc: 'network first day of week, ISO 1=Mon…7=Sun' },
      {
        name: 'home_thought_id',
        desc: 'HOME thought — sets `is_root`/`is_protected` on it, clears the previous HOME (existing network only; base-layer thought, active, not trashed)',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'creates/patches the network; event `network.updated` on the changed fields (`home_thought_id` — only when the HOME thought changed).',
    errors:
      '`VALIDATION_ERROR` — `description`/`when_to_use` longer than 600 Unicode code points ' +
      '(`details: { field, value }`), `when_to_use` on creation (`details.field = when_to_use`; ' +
      'set the field with an update), unknown roles/types, unusable `home_thought_id`; ' +
      '`FORBIDDEN`, `NOT_FOUND`.',
    paramsContract: NetworksWrite,
  },
  {
    action: 'networks.delete',
    tool: 'etn.networks.delete',
    group: 'networks',
    when: 'delete a network and its `data.db` (admin only)',
    params: [{ name: 'network_id', required: true, desc: 'network' }],
    destructive: true,
    readOnly: false,
    effects: 'deletes the network; event `network.deleted`.',
    errors: '`FORBIDDEN` (not an admin), `NOT_FOUND`.',
    paramsContract: NETWORKS_DELETE,
  },
  {
    action: 'members.list',
    tool: 'etn.members.list',
    group: 'networks',
    when: 'network members (user_id, display_name, role, joined_at)',
    params: [{ name: 'network_id', required: true, desc: 'network' }],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes.',
    errors: '`FORBIDDEN`.',
    paramsContract: MembersList,
  },
  {
    action: 'changes.list',
    tool: 'etn.changes.list',
    group: 'changes',
    when: 'network event delta for an agent with its own cache (`seq > since_seq`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'since_seq', required: true, desc: 'the last applied sequence' },
      { name: 'limit', desc: 'default 1000' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read taking the session layer into account; `truncated: true` — a full resync is needed.',
    errors: '`NOT_FOUND`, `FORBIDDEN`.',
    paramsContract: ChangesList,
  },

  // ---- comments / properties ----------------------------------------------
  {
    action: 'comments.delete',
    tool: 'etn.comments.delete',
    group: 'comments',
    when: 'delete a comment (permanent or chronological) with its targets',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'comment_id', required: true, desc: 'comment id' },
      { name: 'expected_version', desc: 'optimistic lock' },
    ],
    destructive: true,
    readOnly: false,
    effects: 'deletes the comment and its targets, event `comment.deleted`.',
    errors: '`NOT_FOUND`, `VERSION_CONFLICT`.',
    paramsContract: CommentsDelete,
  },
  {
    action: 'properties.remove',
    tool: 'etn.properties.remove',
    group: 'properties',
    when: 'remove a property value: one target of a link property when `value` is given, or the whole value when `value` is omitted (a scalar row disappears; a link property loses all targets); idempotent no-op when nothing is stored',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'owner_type', required: true, desc: '`thought` | `link`' },
      { name: 'owner_id', required: true, desc: 'property owner id' },
      { name: 'key', required: true, desc: 'property key' },
      {
        name: 'value',
        desc: 'target id of a link property; omit to delete the value as a whole (scalar row or every target of a link property)',
      },
      {
        name: 'side',
        desc: '`source` | `target` — a technical address used only when one display name belongs to DIFFERENT network properties; it is not the way to choose the edge direction and is rejected with an unambiguous name (`details.field: "side"`)',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'Without `value`: the stored value is deleted as a whole — `property-value.deleted`; for a link property every target is removed by the same smart-deletion rule, and a symmetric property is cleared in FULL — both counter directions, no `side` required (requirement 876a59ac); nothing stored — idempotent no-op (`deleted: false`), no event. With `value` (link property only): smart deletion (0.14.1, ADR a967d865): in the base and for an edge created in the current layer — a physical deletion (`link.deleted`); for an edge from the base/ancestor in a layer — a basket mark (`link.updated`, `marked_for_deletion: true`). A symmetric link property has no side: BOTH counter edges between the pair are removed (requirement 876a59ac) and yield one `removed` record — the owner\'s outgoing edge if it was live, otherwise the incoming one. Physical deletion of a layer row is refused while a live child-layer shadow holds it — 422 with `details.blocking.layers` (0.16.2, error 97b64a69). A live triple duplicated across layers (0.16.2, error 374c9776) is removed as a whole — the fresh layer row physically, the base/ancestor row to the layer basket — with one event per row. When the triple slot of the layer is held by a live row of this layer, only the holder itself can be removed; a request for another row of the triple is refused with 422 (bugs 374c9776, a9615f9b). An already marked edge — no-op without an event. Returns `{ link_id }` (idempotent).',
    errors:
      'Without `value`: `VALIDATION_ERROR` — unknown property for a thought owner, `side` with a non-link property, or `side` with an unambiguous name (side is only a technical address of a display-name collision of DIFFERENT properties — omit it); a display-name collision of different properties without `side` (`details.field: "side"`, `allowed: ["source", "target"]`). With `value`: `VALIDATION_ERROR` — unknown property, a property not of the `link` kind, `side` with an unambiguous name (`details.field: "side"`), a display-name collision of different properties without `side`; a physical deletion held by a live child-layer shadow (`details.blocking.layers`); a duplicate triple that cannot be collapsed inside one layer (`details.links`: the slot is held by a live row of this layer — delete the duplicate wholly or merge/discard the extra layer; or by a basket row — empty the basket of the layer). A missing edge to the target — an idempotent no-op (`link_id: null`, `action: null`).',
    paramsContract: PropertiesRemove,
  },

  // ---- reminders (0.16.1, задача b47f1fd2; операции ae19b1bf/500d1b3d) -----
  {
    action: 'reminders.list',
    tool: 'etn.reminders.list',
    group: 'reminders',
    when: "the caller's reminders on a period with repeats expanded into occurrences (`next_at`, snooze/dismiss included)",
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'from', desc: 'period start (ISO-8601 UTC; default - now)' },
      { name: 'to', desc: 'period end (default `from + horizon_days`)' },
      { name: 'horizon_days', desc: 'expansion ceiling in days (default 366, max 3660)' },
      { name: 'subject_type', desc: '`thought` | `publication`' },
      { name: 'subject_id', desc: 'only the reminders of this subject' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Returns `{ reminders[], from, to }`; each reminder carries `next_at`, `kind`, ' +
      '`schedule`, `anchor_at`, `exceptions` and `subject_state`, plus `occurrences[]` ' +
      "(`{ occurrence_at, status: active|snoozed, until }`) when a period is requested. Only the caller's own " +
      'reminders; a subject marked for deletion or unavailable in the session layer is hidden, an inactive subject ' +
      'is hidden unless the network setting `show_inactive` is on. `next_at` is advanced lazily from `anchor_at` ' +
      'and never points into the past.',
    errors:
      '`VALIDATION_ERROR` - a bad instant, `to` earlier than `from`, `horizon_days` out of range.',
    paramsContract: McpReminderList,
  },
  {
    action: 'reminders.create',
    tool: 'etn.reminders.create',
    group: 'reminders',
    when: 'create a personal reminder about a thought or a publication: once, every N days/months or a calendar rule',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'subject_type', required: true, desc: '`thought` | `publication`' },
      { name: 'subject_id', required: true, desc: 'subject id' },
      {
        name: 'kind',
        required: true,
        desc: '`one` | `period` | `rule` (must match `schedule.type`)',
      },
      {
        name: 'schedule',
        required: true,
        desc:
          'closed repeat grammar (interval ranges and edge behavior - `etn.guide { topic: "reminders" }`): ' +
          '`{type:"once"}`; `{type:"weekdays",days:[1..7],every_weeks?}`; ' +
          '`{type:"every_days",every,skip_weekends?}`; ' +
          '`{type:"weekday_of_month",weekday,nth:1..5|"last",every_months?}`; ' +
          '`{type:"day_of_month",day,every_months}`; `{type:"yearly",month,day,every_years?}`; ' +
          '`{type:"last_day_of_month",every_months}`',
      },
      {
        name: 'anchor_at',
        required: true,
        desc: 'reference occurrence (ISO-8601 UTC; its time of day is inherited)',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'the server normalizes `anchor_at` to the first occurrence of the series, computes `next_at` and stores the ' +
      "card; `reminders.changed` (audience=user) refreshes the owner's clients. Returns the reminder card.",
    errors:
      '`VALIDATION_ERROR` - invalid repeat grammar or `kind`/`schedule.type` mismatch (HTTP 400 on REST); ' +
      '`NOT_FOUND` - subject missing or marked for deletion; `FORBIDDEN` - read-only key.',
    paramsContract: McpReminderCreate,
  },
  {
    action: 'reminders.update',
    tool: 'etn.reminders.update',
    group: 'reminders',
    when: 'change the series of a reminder (kind / schedule / anchor); exceptions are reset and `next_at` is recomputed',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'reminder_id', required: true, desc: 'reminder id' },
      { name: 'kind', desc: 'new `kind` (must match the resulting `schedule.type`)' },
      { name: 'schedule', desc: 'new repeat schedule (closed grammar - see the `reminders` topic)' },
      { name: 'anchor_at', desc: 'new reference occurrence (ISO-8601 UTC)' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'kind, schedule and anchor are replaced together; the exceptions map is reset and `next_at` recomputed from ' +
      'the new anchor; `reminders.changed`. Returns the updated card.',
    errors:
      '`VALIDATION_ERROR` - nothing to change, invalid grammar, `kind` mismatch; `NOT_FOUND` - the reminder is gone; ' +
      "`FORBIDDEN` - another user's reminder.",
    paramsContract: McpReminderUpdate,
  },
  {
    action: 'reminders.dismiss',
    tool: 'etn.reminders.dismiss',
    group: 'reminders',
    when: 'hide the CURRENT occurrence of a reminder until the next one on the schedule (the series is untouched)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'reminder_id', required: true, desc: 'reminder id' },
      {
        name: 'occurrence_at',
        desc: 'the occurrence instant of the series (ISO-8601 UTC); omitted - the nearest active occurrence',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'writes `{kind:"dismiss"}` into `exceptions` at the occurrence moment (never touches `schedule`), recomputes ' +
      '`next_at` and emits `reminders.changed` with `occurrence_at`. For `kind: one` this ends the single occurrence. ' +
      'Returns the card; the dismissed moment does not hide an occurrence that starts at exactly the same instant ' +
      '(strict comparison).',
    errors:
      '`VALIDATION_ERROR` - no active occurrence to process (HTTP 409 on REST); `NOT_FOUND` - the reminder is gone; ' +
      "`FORBIDDEN` - another user's reminder.",
    paramsContract: McpReminderDismiss,
  },
  {
    action: 'reminders.snooze',
    tool: 'etn.reminders.snooze',
    group: 'reminders',
    when: 'defer the CURRENT occurrence of a reminder to `until` (only this occurrence; the series keeps its schedule)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'reminder_id', required: true, desc: 'reminder id' },
      {
        name: 'until',
        required: true,
        desc: 'new showing moment (ISO-8601 UTC, must be in the future)',
      },
      {
        name: 'occurrence_at',
        desc: 'the occurrence instant of the series (ISO-8601 UTC); omitted - the nearest active occurrence',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'writes `{kind:"snooze", until}` into `exceptions` at the occurrence moment, recomputes `next_at` (it becomes ' +
      'the nearest visible showing) and emits `reminders.changed` with `occurrence_at`. `schedule` is untouched.',
    errors:
      '`VALIDATION_ERROR` - `until` not in the future or no active occurrence (HTTP 409 on REST); `NOT_FOUND` - the ' +
      "reminder is gone; `FORBIDDEN` - another user's reminder.",
    paramsContract: McpReminderSnooze,
  },
  {
    action: 'reminders.remove',
    tool: 'etn.reminders.remove',
    group: 'reminders',
    when: "delete one of the caller's reminders (the series disappears from lists and indicators)",
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'reminder_id', required: true, desc: 'reminder id' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'marks the per-user row `removed` (it leaves every listing, indicator and badge) and emits ' +
      '`reminders.changed` (`action: removed`). Returns `{ id }`.',
    errors: "`NOT_FOUND` - the reminder is gone; `FORBIDDEN` - another user's reminder.",
    paramsContract: McpReminderRemove,
  },

  // ---- tasks (0.16.1, задача f34066e1; операция 22f1ea95) ------------------
  {
    action: 'tasks.list',
    tool: 'etn.tasks.list',
    group: 'tasks',
    when: 'the network tasks from the materialized projection: status/period scope, thought/comment filter, keyset page, COUNT by flag (overdue needs the client today)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      {
        name: 'scope',
        desc: '`open` | `done` | `overdue` | `undated` (default — all rows); `overdue`/`undated` are cross-section and ignore `from`/`to`',
      },
      { name: 'from', desc: 'period start — `YYYY-MM-DD` or a UTC instant (its UTC date is taken)' },
      { name: 'to', desc: 'period end (same forms as `from`)' },
      {
        name: 'thought_id',
        desc: 'only rows addressed to this thought — its `[[#uuid]]` ID reference in the row or the owner of a permanent comment (a thought, or either end of a link)',
      },
      { name: 'comment_id', desc: 'only rows sourced from this comment' },
      {
        name: 'today',
        desc: "the client's day boundary (`YYYY-MM-DD` or a UTC instant); REQUIRED for `scope: overdue`",
      },
      { name: 'cursor', desc: 'keyset cursor of the next page (from the previous response)' },
      { name: 'limit', desc: 'page size (1..200, default 50)' },
      { name: 'count', desc: '`true` — also return `total` (a COUNT query)' },
      {
        name: 'include_nested',
        desc: '`true` - also read the lines of nested checklists of a row (`parent_task`/`subtask`); default `false`',
      },
      {
        name: 'show_trash',
        desc: "`false` - hide the recycle bin content: rows of records owned by trashed entities and rows addressed to a trashed thought; omitted - the caller's `show_trash` preference (default `true`)",
      },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Response `{ items[], subjects[], cursor, total?, max_revision }` (parity with REST `GET /tasks`). ' +
      'A row is addressed by `{ comment_id, line_no }` (line number of `body_md`, 0-based) and carries `text`, ' +
      '`due`/`period_from`/`period_to` (`YYYY-MM-DD`), `auto_period` (the period comes from the record, not from ' +
      'the line), `done`, `subject_thoughts`, `subject_state`, ' +
      '`parent_task`/`subtask`, `revision`/`parsed_revision` and the source owner (`owner_type`/`owner_id`/`kind`). ' +
      "`subjects[]` is the display canon (`ThoughtRef`: title, icon, colors, font style, `active`, " +
      "`marked_for_deletion`) of the rows' subject thoughts, read from `thoughts_v` in one pass; a subject absent " +
      'from it is unavailable. ' +
      'Rows of permanent comments of entities marked for deletion are hidden; `show_trash: false` also hides ' +
      'rows of records owned by trashed entities and rows addressed to a trashed thought. `max_revision` is the network ' +
      'projection marker (the client compares it and shows "Refresh").',
    errors:
      '`VALIDATION_ERROR` - a bad date, an invalid keyset cursor; `BAD_REQUEST` - `scope: overdue` without `today` ' +
      '(the server does not guess the client day).',
    paramsContract: McpTaskList,
  },
  {
    action: 'tasks.toggle',
    tool: 'etn.tasks.toggle',
    group: 'tasks',
    when: 'close or reopen ONE task line: the checkbox `- [ ]` ↔ `- [x]` (`done` omitted — invert the current state)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'comment_id', required: true, desc: 'source comment of the line' },
      { name: 'line_no', required: true, desc: 'line number of `body_md`, 0-based (the content line with the marker)' },
      {
        name: 'expected_revision',
        required: true,
        desc: 'the comment revision the caller saw; a mismatch - `VERSION_CONFLICT` (409)',
      },
      { name: 'done', desc: 'desired state; omitted — invert' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'rewrites the source `body_md` and writes ONE new comment revision (the task projection is re-created by the ' +
      'comment write hook), emits `comment.updated` and returns `{ results[], revisions: [{ id, version }] }`. ' +
      'A row-level failure does not abort the call: `results[].ok: false` with `not_a_task` (no task marker), ' +
      '`line_not_found` or `comment_not_found`.',
    errors:
      '`VERSION_CONFLICT` - `expected_revision` differs from the current comment revision (HTTP 409); ' +
      '`VALIDATION_ERROR`; `FORBIDDEN` - read-only key.',
    paramsContract: McpTaskToggle,
  },
  {
    action: 'tasks.move',
    tool: 'etn.tasks.move',
    group: 'tasks',
    when: 'shift ALL date links of ONE task line by days or months (the 31st falls back to the last day of the target month, the period is kept); a row of a chronological record without dates gets an explicit date link appended instead (auto period)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'comment_id', required: true, desc: 'source comment of the line' },
      { name: 'line_no', required: true, desc: 'line number of `body_md`, 0-based' },
      {
        name: 'expected_revision',
        required: true,
        desc: 'the comment revision the caller saw; a mismatch - `VERSION_CONFLICT` (409)',
      },
      { name: 'days', desc: 'shift in days (exactly one of `days`/`months`, non-zero)' },
      { name: 'months', desc: 'shift in months' },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'one new revision of the source comment, `comment.updated`, `{ results[], revisions: [{ id, version }] }`. ' +
      'Only calendar date links `[[YYYY-MM-DD]]` move (inline code and non-date targets stay); a line without date ' +
      'links gets `results[].ok: false, error: "undated"` — unless it is a row of a chronological record: its auto ' +
      'period gives the anchor (the end of the record period) and an explicit `[[date]]` is appended, so the task ' +
      'gets pinned.',
    errors:
      '`VALIDATION_ERROR` - both or neither of `days`/`months`, a zero/non-integer shift; `VERSION_CONFLICT` (409); ' +
      '`FORBIDDEN` - read-only key.',
    paramsContract: McpTaskMove,
  },
  {
    action: 'tasks.cancel',
    tool: 'etn.tasks.cancel',
    group: 'tasks',
    when: 'turn ONE task line into a plain line (`- [ ] text` → `- text`; a checklist item) — the text stays, the marker goes',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'comment_id', required: true, desc: 'source comment of the line' },
      { name: 'line_no', required: true, desc: 'line number of `body_md`, 0-based' },
      {
        name: 'expected_revision',
        required: true,
        desc: 'the comment revision the caller saw; a mismatch - `VERSION_CONFLICT` (409)',
      },
    ],
    destructive: false,
    readOnly: false,
    effects:
      'one new revision of the source comment, `comment.updated`, `{ results[], revisions: [{ id, version }] }`. ' +
      'A line without a task marker gives `results[].ok: false, error: "not_a_task"`.',
    errors: '`VERSION_CONFLICT` (409); `VALIDATION_ERROR`; `FORBIDDEN` - read-only key.',
    paramsContract: McpTaskCancel,
  },
  {
    action: 'tasks.cancelAll',
    tool: 'etn.tasks.cancelAll',
    group: 'tasks',
    when: 'mass cancel: remove the task marker from EVERY open task matching the filter (their nested checklist subtasks go with them)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      {
        name: 'filter',
        required: true,
        desc:
          'row filter: `scope` (`open` | `overdue` | `undated` | `done`, default `open`), `from`/`to`, `thought_id`, ' +
          '`comment_id`, `today` (required for `overdue`) — the same filter as the mass `PATCH /tasks`',
      },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'destructive — `etn.ops` requires `confirm: true`. Closed (done) rows are history text and are not touched ' +
      'unless `scope: done` is asked; each changed source comment gets one new revision and a `comment.updated` ' +
      'event; response `{ results[], revisions: [{ id, version }] }` (per-row `ok`/`error`). Undo is the caller ' +
      'saving the previous body (REST parity).',
    errors:
      '`VALIDATION_ERROR` - bad filter/date; `BAD_REQUEST` - `scope: overdue` without `today`; `FORBIDDEN` - ' +
      'read-only key.',
    paramsContract: McpTaskCancelAll,
  },
  {
    action: 'tasks.moveAll',
    tool: 'etn.tasks.moveAll',
    group: 'tasks',
    when: 'mass move: ONE shift applied to ALL date links of every open task matching the filter (rows without dates are skipped with `undated`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      {
        name: 'filter',
        required: true,
        desc:
          'row filter: `scope` (default `open`), `from`/`to`, `thought_id`, `comment_id`, `today` (required for `overdue`)',
      },
      { name: 'days', desc: 'shift in days (exactly one of `days`/`months`, non-zero)' },
      { name: 'months', desc: 'shift in months' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'destructive — `etn.ops` requires `confirm: true`. One shift over all selected rows, one new revision per ' +
      'changed source comment, `comment.updated`; response `{ results[], revisions: [{ id, version }] }` with ' +
      'per-row `undated` for rows without date links (a row of a chronological record without dates gets a pinned ' +
      'explicit date instead — its auto period gives the anchor).',
    errors:
      '`VALIDATION_ERROR` - both/neither shift, a bad filter; `BAD_REQUEST` - `scope: overdue` without `today`; ' +
      '`FORBIDDEN` - read-only key.',
    paramsContract: McpTaskMoveAll,
  },

  // ---- publications (0.11.1, задача 094653b6; карточки cab597a8/f236bb22/
  //      a610c091) -----------------------------------------------------------
  {
    action: 'publications.list',
    tool: 'etn.publications.list',
    group: 'publications',
    when: 'list of the network publications with filters (`q`, `shelf`, `active`, `sort`, `include_trashed`) and pagination',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'q', desc: 'search by title/summary' },
      { name: 'shelf', desc: 'only the membership of this shelf (id)' },
      { name: 'active', desc: '`true` | `false` | `any` (default `true`)' },
      { name: 'sort', desc: '`manual` | `title` | `date` | `author`' },
      { name: 'include_trashed', desc: 'include ones marked to the basket' },
      { name: 'limit', desc: 'page size' },
      { name: 'offset', desc: 'offset' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes. Response `{ data[], meta { total, offset, limit } }` (parity with REST `GET /publications`).',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: McpPublicationList,
  },
  {
    action: 'publications.get',
    tool: 'etn.publications.get',
    group: 'publications',
    when: 'card of one publication with full metadata (author/created/editor/updated/`assembly_date`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes. Response `{ data }` (parity with REST `GET /publications/{id}`).',
    errors: '`NOT_FOUND` (no publication).',
    paramsContract: McpPublicationGet,
  },
  {
    action: 'publications.assembly',
    tool: 'etn.publications.assembly',
    group: 'publications',
    when: 'live publication document: title, section tree with prefaces/texts, exclusions, warnings — paginated by ROOT sections',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'page', desc: `page number, 1-based (the page size — ${PUBLICATION_ASSEMBLY_PAGE_SIZE} root sections)` },
      { name: 'include_excluded', desc: 'keep excluded sections with a mark (editor mode)' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes. `meta { page, per_page, total_roots, has_more }` (parity with REST `GET /publications/{id}/assembly`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationAssembly,
  },
  {
    action: 'publications.candidates',
    tool: 'etn.publications.candidates',
    group: 'publications',
    when: 'new publication candidates: thoughts under the title recipe that entered the selection AFTER the accepted state (temporal semantics)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'limit', desc: `page (≤ ${PUBLICATION_CANDIDATES_MAX_LIMIT})` },
      { name: 'offset', desc: 'offset' },
      { name: 'include_excluded', desc: 'include excluded ones (with a mark)' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. `items[]` carry `breadcrumbs` — the section path in the assembled tree (parity with REST `GET /publications/{id}/candidates`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationCandidates,
  },
  {
    action: 'publications.usage',
    tool: 'etn.publications.usage',
    group: 'publications',
    when: 'where the thought is used in publications: the `section`/`text`/`direct` role, breadcrumbs, anchor, page',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'thought_id', required: true, desc: 'thought' },
      { name: 'limit', desc: `page (≤ ${PUBLICATION_USAGE_MAX_LIMIT})` },
      { name: 'offset', desc: 'offset' },
      { name: 'publication_limit', desc: 'limit on the number of scanned publications' },
    ],
    destructive: false,
    readOnly: true,
    effects: 'read-only, no writes (parity with REST `GET /thoughts/{id}/publications`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationUsage,
  },
  {
    action: 'publications.deletionCheck',
    tool: 'etn.publications.deletionCheck',
    group: 'publications',
    when: 'what blocks a physical deletion of the publication — a pre-check before `publications.delete` (without deletion)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. `{ data: { blocked, blocking { properties, layers } } }` — the same check that `publications.delete` runs (parity with REST `GET /publications/{id}/deletion-check`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationDeletionCheck,
  },
  {
    action: 'publications.export',
    tool: 'etn.publications.export',
    group: 'publications',
    when: 'export one publication to `md`/`html`: without `with_assets` — the file text (`content`), with `with_assets: true` — a zip artifact (`artifact`, base64)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'format', required: true, desc: '`md` | `html`' },
      { name: 'with_assets', desc: 'embed attachments available to the server into the zip (`artifact` instead of `content`)' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes: the same assembly and determinism as the REST export. Without `with_assets` → `content` (the agent saves the file itself); with `with_assets` → `artifact` (base64 zip, `assets/` directory, `files`, `warnings`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationExport,
  },
  {
    action: 'publications.export_batch',
    tool: 'etn.publications.export_batch',
    group: 'publications',
    when: 'batch export of several publications into one zip artifact (base64), a `<slug>/` subdirectory per publication',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'ids', desc: `publication ids (≤ ${PUBLICATION_EXPORT_BATCH_MAX})` },
      { name: 'active_only', desc: 'all active instead of `ids`' },
      { name: 'format', required: true, desc: '`md` | `html`' },
      { name: 'with_assets', desc: 'copy attachments available to the server' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. Always `artifact` (base64 zip) + `report`; a failure of one publication — `status: "error"` in the report, the archive is not dropped (parity with REST `POST /publications/export-batch`).',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: McpPublicationExportBatch,
  },
  {
    action: 'publications.create',
    tool: 'etn.publications.create',
    group: 'publications',
    when: 'create a publication (`title` is required; recipes, cover, numbering — optional)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'title', required: true, desc: 'title (H1)' },
      { name: 'subtitle', desc: 'subtitle' },
      { name: 'summary_md', desc: 'summary (markdown WITHOUT headings)' },
      { name: 'authorship', desc: 'author by default — the creator' },
      { name: 'cover_attachment_id', desc: 'cover attachment (XOR with `cover_url`)' },
      { name: 'cover_url', desc: 'cover URL (XOR with `cover_attachment_id`)' },
      { name: 'title_recipe', desc: 'section title recipe: the flat "Thought structures" format OR an AST body (`version`+`filter`)' },
      { name: 'section_hierarchy', desc: 'section tree hierarchy: `{mode:"structural"|"all_links"}` or `{mode:"link_types",link_types:{type_ids,include_untyped}|{all:true}}` (the same object as the AST leaf `mode`/`link_types`; an empty set → `VALIDATION_ERROR`); omitted/NULL — structural links' },
      { name: 'text_sources', desc: 'link property ids — sources of section texts' },
      { name: 'extra_properties', desc: 'link property ids of the "additional materials" block' },
      { name: 'numbering_from', desc: 'from which level to number' },
      { name: 'numbering_to', desc: 'up to which level to number' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'creates the publication; event `publication.updated`, journal `created` (parity with REST `POST /publications`).',
    errors: '`VALIDATION_ERROR` (no `title`, cover conflict `cover_conflict`, headings in the summary).',
    paramsContract: McpPublicationCreate,
  },
  {
    action: 'publications.update',
    tool: 'etn.publications.update',
    group: 'publications',
    when: 'configure the publication (last-write-wins per field: title, summary, authorship, cover, recipes, numbering, `active`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'title', desc: 'new title' },
      { name: 'subtitle', desc: 'new subtitle' },
      { name: 'summary_md', desc: 'new summary (without headings)' },
      { name: 'authorship', desc: 'authorship' },
      { name: 'cover_attachment_id', desc: 'cover attachment (XOR with `cover_url`)' },
      { name: 'cover_url', desc: 'cover URL (XOR with `cover_attachment_id`)' },
      { name: 'title_recipe', desc: 'title recipe: the flat format OR an AST body (`version`+`filter`)' },
      { name: 'section_hierarchy', desc: 'section tree hierarchy (`{mode:"structural"|"all_links"}` or `{mode:"link_types",link_types:…}`, the same object as the AST leaf; an empty set → `VALIDATION_ERROR`); `null` — structural links' },
      { name: 'text_sources', desc: 'text sources' },
      { name: 'extra_properties', desc: 'additional materials' },
      { name: 'numbering_from', desc: 'from which level to number' },
      { name: 'numbering_to', desc: 'up to which level to number' },
      { name: 'active', desc: 'actuality' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'patches the settings; event `publication.updated`, journal `updated`. `assembly_date` is changed only by `rebuild`.',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: McpPublicationUpdate,
  },
  {
    action: 'publications.order',
    tool: 'etn.publications.order',
    group: 'publications',
    when: 'set the local order of publication nodes (batch `{ node_key, position }`; `node_key` — the id of the root thought or of the containing edge)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'items', required: true, desc: 'array of `{ node_key, position }` (batch; one real-time event)' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; one `publication.order.reordered` event per batch, journal `updated` (parity with REST `PUT /publications/{id}/order`).',
    errors: '`VALIDATION_ERROR` (`items.<i>.node_key`/`position`), `NOT_FOUND`.',
    paramsContract: McpPublicationOrder,
  },
  {
    action: 'publications.accept',
    tool: 'etn.publications.accept',
    group: 'publications',
    when: '"place" one candidate: removes it from the accepted state and puts the node at the END of the local order',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'thought_id', required: true, desc: 'candidate thought' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; returns the updated order `{ items }`, event `publication.order.reordered`, journal `updated` (parity with REST accept).',
    errors: '`VALIDATION_ERROR` (not a candidate), `NOT_FOUND`.',
    paramsContract: McpPublicationAccept,
  },
  {
    action: 'publications.exclusions',
    tool: 'etn.publications.exclusions',
    group: 'publications',
    when: 'add (`excluded: true`, default) or remove (`false`) a thought exclusion; applies to all occurrences',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'thought_id', required: true, desc: 'thought' },
      { name: 'excluded', desc: '`true` (default) — exclude, `false` — restore' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; returns the full `exclusions` list, event `publication.exclusions.changed`, journal `updated`. Cancelling an exclusion is not a data deletion.',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: McpPublicationExclusions,
  },
  {
    action: 'publications.rebuild',
    tool: 'etn.publications.rebuild',
    group: 'publications',
    when: 'explicit rebuild: set `assembly_date` to the current time and remove dead `publication_order` rows',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'changes only `assembly_date` and dead order rows; event `publication.rebuilt`, journal `updated` (parity with REST `POST /publications/{id}/rebuild`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationRebuild,
  },
  {
    action: 'publications.trash',
    tool: 'etn.publications.trash',
    group: 'publications',
    when: 'mark the publication for deletion (the lifecycle of an inactive thought; there is no physical deletion)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'reversible (`publications.restore`); event `publication.trashed`, journal `trashed` (parity with REST `POST /publications/{id}/trash`).',
    errors: '`VALIDATION_ERROR` (blocking layers), `NOT_FOUND`.',
    paramsContract: McpPublicationTrash,
  },
  {
    action: 'publications.restore',
    tool: 'etn.publications.restore',
    group: 'publications',
    when: 'restore the publication from the basket',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; event `publication.restored`, journal `restored` (parity with REST `POST /publications/{id}/restore`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpPublicationRestore,
  },
  {
    action: 'publications.delete',
    tool: 'etn.publications.delete',
    group: 'publications',
    when: 'physically delete (purge) the publication — IRREVERSIBLE; only in the base and without live blocks',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'publication_id', required: true, desc: 'publication id' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'physically deletes the publication row; event `publication.purged`, journal `deleted`. Pre-check — `publications.deletionCheck`; usually `publications.trash` first.',
    errors:
      '`VALIDATION_ERROR`/`422` (working layer, live values of the "Publication" property, unmarked changes in live layers), `NOT_FOUND`.',
    paramsContract: McpPublicationDelete,
  },

  // ---- shelves (0.11.1, задача 094653b6; карточка cab597a8) ----------------
  {
    action: 'shelves.list',
    tool: 'etn.shelves.list',
    group: 'shelves',
    when: 'network shelves with their membership; read without side effects',
    params: [{ name: 'network_id', required: true, desc: 'network' }],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes (bug df2d971f: the default "Shelf" is NO LONGER created on read). The default shelf exists on a new network from creation (`POST /networks` seeds it in the base) and is created explicitly — `shelves.create` or REST `POST /shelves`. Shelves marked to the basket are hidden (parity with REST `GET /shelves`).',
    errors: '`VALIDATION_ERROR`.',
    paramsContract: McpShelfList,
  },
  {
    action: 'shelves.deletionCheck',
    tool: 'etn.shelves.deletionCheck',
    group: 'shelves',
    when: 'what blocks a physical deletion of a shelf — a pre-check before `shelves.delete` (without deletion)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
    ],
    destructive: false,
    readOnly: true,
    effects:
      'read-only, no writes. `{ data: { blocked (layer only), blocking { items } (cascade size, for reference) } }` (parity with REST `GET /shelves/{id}/deletion-check`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpShelfDeletionCheck,
  },
  {
    action: 'shelves.create',
    tool: 'etn.shelves.create',
    group: 'shelves',
    when: 'create a shelf (the name is unique among live ones)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'title', required: true, desc: 'shelf name' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'creates a shelf with an empty membership; event `shelf.updated`, journal `created` (parity with REST `POST /shelves`).',
    errors: '`VALIDATION_ERROR` (`shelf_title_taken` — the name is taken).',
    paramsContract: McpShelfCreate,
  },
  {
    action: 'shelves.update',
    tool: 'etn.shelves.update',
    group: 'shelves',
    when: 'rename a shelf and/or change its position in the list',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
      { name: 'title', desc: 'new name (unique among live ones)' },
      { name: 'position', desc: 'position in the shelf list' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'patches the shelf; event `shelf.updated`, journal `updated` (parity with REST `PATCH /shelves/{id}`).',
    errors: '`VALIDATION_ERROR` (name taken), `NOT_FOUND`.',
    paramsContract: McpShelfUpdate,
  },
  {
    action: 'shelves.delete',
    tool: 'etn.shelves.delete',
    group: 'shelves',
    when: 'physically delete (purge) the shelf — IRREVERSIBLE; only in the base, the membership goes in cascade, publications stay live',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
    ],
    destructive: true,
    readOnly: false,
    effects:
      'physically deletes the shelf and its membership (items rows); publications are not deleted (a shelf is a playlist). Event `shelf.deleted`, journal `deleted`.',
    errors: '`VALIDATION_ERROR` (not the base), `NOT_FOUND`.',
    paramsContract: McpShelfDelete,
  },
  {
    action: 'shelves.trash',
    tool: 'etn.shelves.trash',
    group: 'shelves',
    when: 'mark the shelf for deletion (hidden from `shelves.list`, purge — only in the base)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'reversible (`shelves.restore`); event `shelf.updated`, journal `trashed` (parity with REST `POST /shelves/{id}/trash`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpShelfTrash,
  },
  {
    action: 'shelves.restore',
    tool: 'etn.shelves.restore',
    group: 'shelves',
    when: 'restore the shelf from the basket',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; event `shelf.updated`, journal `restored` (parity with REST `POST /shelves/{id}/restore`).',
    errors: '`NOT_FOUND`.',
    paramsContract: McpShelfRestore,
  },
  {
    action: 'shelves.assign',
    tool: 'etn.shelves.assign',
    group: 'shelves',
    when: 'put the publication on the shelf (`assigned: true`, default) or remove it (`false`)',
    params: [
      { name: 'network_id', required: true, desc: 'network' },
      { name: 'shelf_id', required: true, desc: 'shelf id' },
      { name: 'publication_id', required: true, desc: 'publication id' },
      { name: 'position', desc: 'position in the membership (without it — to the end)' },
      { name: 'assigned', desc: '`true` (default) — add, `false` — remove' },
    ],
    destructive: false,
    readOnly: false,
    effects: 'idempotent; returns the shelf with its membership `{ items }`, event `shelf.updated`, journal `updated` (parity with REST item-add/item-remove).',
    errors: '`VALIDATION_ERROR`, `NOT_FOUND`.',
    paramsContract: McpShelfAssign,
  },
];

/** Быстрый индекс реестра по короткому имени действия. */
export const OPS_ACTIONS_BY_NAME: ReadonlyMap<string, OpEntry> = new Map(
  OPS_ACTIONS.map((entry) => [entry.action, entry]),
);

/** Индекс по полному имени снятого инструмента — для аудита и аннотаций. */
export const OPS_ACTIONS_BY_TOOL: ReadonlyMap<string, OpEntry> = new Map(
  OPS_ACTIONS.map((entry) => [entry.tool, entry]),
);

/** Все короткие имена действий (для ошибок и реестра гайда). */
export const OPS_ACTION_NAMES: readonly string[] = OPS_ACTIONS.map((e) => e.action);

/**
 * Пишет ли вызов действия при данных аргументах (ошибка df2d971f; наличие
 * параметра — 7fe66e8e).
 *
 * Единственный источник решения «изменяющее/читающее» для диспетчера
 * `etn.ops`: действие с `readOnly: false` изменяет всегда; действие с
 * `readOnly: true` — только когда аргументы совпали с `mutatingParams`
 * (например, `thoughts.mentions_scan` с `create_links: true` или
 * `export.subgraph` с `destination`). Сравнение равенства строгое — до
 * валидации `params` значения имеют исходный JSON-тип, а неверный тип
 * отклонит контракт; правило `present` срабатывает на само наличие параметра.
 */
export function isMutatingOpCall(
  entry: OpEntry,
  params: Readonly<Record<string, unknown>>,
): boolean {
  if (!entry.readOnly) return true;
  return (entry.mutatingParams ?? []).some((rule) =>
    rule.present === true ? params[rule.param] !== undefined : params[rule.param] === rule.equals,
  );
}

// ---------------------------------------------------------------------------
// Темы гайда для частых операций (0.8.3, задача 2bf09236; ADR b2eebf8b)
// ---------------------------------------------------------------------------

/**
 * Дополнительная тема справочника `etn.guide`. Держит либо подробности ЧАСТОЙ
 * операции, снятые из `description` инструмента (таблицы, семантику фильтров,
 * примеры, исторические экскурсы), либо устройство системы целиком — тема
 * `model`: витрина `tools/list` остаётся короткой, а деталь читается по
 * `topic` без бюджета префилла. В реестре гайда каждая тема — одна строка,
 * поэтому реестр обязан оставаться ≤ 20 КБ (0.11.1, задача 094653b6: кап поднят
 * с 10 КБ под перенос 25 публикационных/полочных действий; 0.17.3, задача
 * 37ef3206: 16 384 → 20 480 Б, пересмотр ADR b2eebf8b от 2026-12-20).
 */
export interface GuideTopic {
  /**
   * Имя темы. У темы частой операции совпадает с именем инструмента, чьи детали
   * она держит; исключение — тема `model`: это не инструмент, а устройство
   * системы, поэтому совпадения с именем инструмента у неё нет и быть не должно
   * (инвариант «тема = имя инструмента» действует только на темы операций).
   */
  topic: string;
  /** Одна строка реестра: какие детали здесь лежат. */
  when: string;
  /** Полный текст темы (markdown), отдаётся по `etn.guide { topic }`. */
  body_md: string;
}

/** Имя темы модели — единственной темы, не привязанной к инструменту. */
export const MODEL_TOPIC = 'model';

/** Темы справочника: устройство системы (`model`) и детали частых операций. */
export const GUIDE_TOPICS: readonly GuideTopic[] = [
  {
    topic: MODEL_TOPIC,
    when: 'the ETN model: server and networks, layers and session, thought and its parts, states, type, properties and links, views, ontology and type roles, comments, other entities, reading and writing',
    body_md: [
      '# model — the ETN model',
      '',
      '## Server and networks',
      '',
      'One server installation serves many networks; a network is an isolated knowledge base with its',
      'own database, members and self-description. The system database keeps the network registry,',
      'users, keys and server preferences; the data of a network lives in its own database. Every call',
      'runs in one network and checks the membership of the API key.',
      '',
      '## Layers and session',
      '',
      'A row is copied into a layer on edit (copy-on-write): there is a base layer and a chain of',
      'layers, and on read the nearest layer of the chain wins. All reads and writes run in the session',
      'layer of the API key; the key has exactly one session layer. A write returns the layer echo;',
      'switching the layer is a separate operation with a full resync.',
      '',
      'A new layer is created only on an explicit request from the user or from the network; otherwise',
      'work happens in the session layer. Creation is only',
      '`etn.ops { action: "layers.create" }`; `etn.layers.list` and `etn.layers.select` read and select',
      'a layer. Merging and deleting a layer rebuild visibility; a row of the base layer is never',
      'physically deleted inside a layer — a tombstone is written instead.',
      '',
      '## Thought and its parts',
      '',
      'A thought is a unit of knowledge: id, title, synonyms, type, property values, a permanent',
      'comment, chronological comments, attachments and links. The permanent comment is the content of',
      'the thought (markdown), one per thought; chronological comments are a dated journal.',
      '',
      'A thought is addressed by a full UUID or an unambiguous hex prefix of at least 4 characters;',
      '`etn.thoughts.resolve` accepts a full UUID and an unambiguous hex prefix of 4–32 characters, and',
      'an unresolvable or ambiguous value goes into `missing[]`.',
      '',
      'HOME is a system thought (the `is_root` flag); normally there is one. The `home` field of the',
      '`etn.networks.structure` response is always present: no HOME — `home: null`; HOME without a',
      'comment — `home.body_md: null`. A thought has an author and an editor.',
      '',
      'Structural edges are untyped: `parents` (incoming) are thoughts the edge comes from,',
      '`children` (outgoing) are thoughts the edge goes to.',
      '',
      '## States',
      '',
      'Three different mechanisms: inactivity (`active = 0`), marked for deletion and a layer tombstone',
      '(`deleted` inside a layer). There is no basket as a store: the trash list is a selection of',
      'marked rows among the visible ones. Physical deletion is blocked by links through properties and',
      'by shadow rows changed in other layers. The deletion cascade removes own links, comments,',
      'values, synonyms, attachments and per-user state; children are not deleted. The basket is not a',
      'mandatory stage: in the base layer deletion is physical (with blocking checks), in a layer it is',
      'a tombstone.',
      '',
      'Default visibility: `etn.thoughts.query`, `etn.thoughts.search` and `etn.thoughts.neighbors`',
      'hide inactive thoughts and links by default and show them on an explicit flag;',
      '`etn.thoughts.subgraph` never returns an inactive thought, seeds included (an inactive seed gives',
      '`nodes: []`), the walk does not pass through an inactive node (an active node behind it is not',
      'reached) and an edge incident to a hidden node is dropped. Rows marked for deletion are',
      'not taken by default selections, while graph reads show them with a flag. A link to an inactive',
      'thought on write is allowed — the activity of the target is not checked. The usage showcase',
      '(`etn.thoughts.usage`) has its own `active` and `trashed` selections set by the tool contract.',
      '',
      '## Type as the carrier of filling rules',
      '',
      'A type is a node of a hierarchy (up to four levels; a root thought type is not assigned). A type',
      'defines the filling rules: a set of properties with required flags, a default value, order and',
      'the binding side, inherited from its parents. A type defines named selections (type views) and a',
      'visual style inherited by the thought. A type is a hint, not a restriction: any property of the',
      'registry may be filled in any thought, and a value outside the type is visible as out-of-type',
      '(`outside_type`). A type is addressed by id or name; the catalogue is `etn.types.list`, one type',
      'is `etn.types.get`.',
      '',
      '## Properties and links',
      '',
      'A property is an entry of the network registry: a forward and a reverse name, a value kind and',
      'settings (multiple values, allowed target types, order). A link property is a projection of an',
      'edge: filling the property creates the edge, the direction comes from the definition, the mirror',
      'property fills itself. A link is a property: direction and side are not specified on write, the',
      'value is addressed in the thought where you stand.',
      '',
      'Any property of the registry may be filled in any thought; the set of allowed target types is a',
      'hint of the picker and the server does not check it (0.17.2). Filtering of values on apply —',
      'checking that the target exists and skipping inapplicable targets — remains. In MCP write paths',
      '`side` is a technical address only when one display name belongs to different properties; an',
      'unambiguous name needs no `side`, and `side` never chooses the edge direction.',
      '',
      'An edge has an id and may carry a comment and properties. In MCP the values of a link property',
      'are ADDED by default; removal is the explicit `properties_remove`, replacement of the set is the',
      'explicit `properties_replace`; the `set`/`add` modes are not separate write modes. A live',
      'duplicate of the triple source + target + type is not an error: add is idempotent, and a trashed',
      'triple is restored by add. The `link.created` event fires for a created and for a restored edge',
      '(`created || restored`). A symmetric property is read from both sides as one property.',
      '',
      '## Views',
      '',
      'A view is a named condition with a criterion tree; it is type (on a type) or out-of-type (on a',
      'thought). The effective set is the type views plus the out-of-type ones; a name conflict is',
      'resolved by the out-of-type view. Views fork by layers and close on their own thought or type.',
      'Execution is relative to a thought; the result is a page with a total and a continuation flag,',
      'and an unresolvable token gives an empty page with an explanation. The grammar of a view is in',
      'the `thoughts.query` topic of the guide.',
      '',
      '## Ontology and type roles',
      '',
      'The ontology of a network is the thought and link types, the property registry, the property',
      'bindings to types and the type views; it is edited by one batch, `etn.ontology.write`. Service',
      'types are addressed by the roles of the `type_roles` dictionary: `table_of_contents` (the table',
      'of contents of the network) and `type_roles.instructions` (the guidance showcase). A missing role key',
      'keeps the value, `null` clears it, an unknown role is rejected; the value is an existing type of',
      'this network. HOME is a system thought (`is_root`), not a type role. With no role set the',
      'network answers `has_structure: false` and an empty guidance showcase, without an error.',
      '',
      '## Comments',
      '',
      'A permanent comment is one per owner and is the content of the thought; chronological comments',
      'are a journal with `valid_from` and `valid_to`. Comments exist on thoughts, edges and other',
      'entities; the binding to the owner is invariant. The body is markdown; transclusions expand on',
      'an MCP read with boundary markers. The full text is read by the separate tool',
      '`etn.comments.get`.',
      '',
      '## Other entities',
      '',
      'Attachments are files and links bound to thoughts, edges and publications. Tasks are a',
      'computable model on thoughts; reminders are user records. Publications and shelves are assembly',
      'documents and library shelves. The activity log is the change history of a network; server',
      'preferences are user settings in a network. The .etnx format is an archive for transferring',
      'thoughts.',
      '',
      '## Reading and writing',
      '',
      'MCP tools are facades of the same domain operations as REST: parity by network data. Reading',
      'runs in the session layer; a write is one transaction per batch, one write budget, one audit and',
      'journal row. Responses are compact and full (`view`); lists are designed without service fields',
      'and repetitions. Heavy texts are truncated conditionally with a flag; a subgraph is bounded by',
      '`max_nodes` and `max_chars`. Destructive operations are not part of composite write tools — a',
      'separate call with `confirm`. Types and properties in filters are addressed by names; an unknown',
      'name gives `NOT_FOUND`, ambiguity gives `VALIDATION_ERROR` with candidates. An error carries a',
      'code and `details`; `warnings` signal an incomplete card.',
    ].join('\n'),
  },
  {
    topic: 'ontology.write',
    when: 'section details of the batch, value_type conversion, the link property ↔ link_type lifecycle (including the auto-created pair for link_types[]), display-name collision rules, parent change',
    body_md: [
      '# ontology.write — ontology batch write',
      '',
      'Idempotent upsert of the network ontology in one transaction. Five sections:',
      '`thought_types[]` / `link_types[]` / `properties[]` / `type_properties[]` / `type_views[]`.',
      'A repeated call with the same arguments does not change the state (`action: unchanged` for',
      'each item). Local `ref`s (`parent_ref` for types,',
      '`type_ref`/`property_ref` for bindings, `thought_type_ref`/`ref_for_update` for views)',
      'work only inside the batch. A `parent_ref` cycle → `VALIDATION_ERROR`.',
      '',
      '## Addressing and creating items',
      '`id` XOR `name` (`name_forward`/`name_reverse` for link types) — but they are not equivalent:',
      '`id` addresses ONLY an existing item (a patch); for a non-existent id — `NOT_FOUND`',
      '(`details.field = "<section>[i].id"`). A new item is created by name/a name pair, and its id',
      'is generated by the server — you cannot set the id of a new item (inside one batch a new item',
      'is addressed via `ref`). A `name` matching an existing one gives a patch.',
      '`parent` — the id of an existing parent type (a name in `parent` does not resolve →',
      '`NOT_FOUND`, `details.field = "<section>[i].parent"`) or `null`/`""` — attach the type',
      'under the root; a parent from this same batch — `parent_ref`. On an existing type an omitted',
      '`parent` (the key is not set) leaves the parent unchanged. `type`/`property` in',
      '`type_properties[]` are resolved by NAME',
      '(`type_ref`/`property_ref` — a `ref` from the batch).',
      '',
      '## Properties and `value_type`',
      'A `value_type` change uses the same domain conversion as `PATCH /properties/{id}`;',
      'the response carries `converted_values`/`dropped_values`. Link property ↔ link_type — one',
      'lifecycle: `properties[]` with `value_type="link"` and a `name_forward`/`name_reverse` pair',
      'creates the linked link_type automatically. The reverse direction is automatic too: creating',
      'a link type in `link_types[]` creates its paired link property in the same transaction (the',
      'property name is `name_forward`; its id comes back as `property_id`). A clash with an',
      'existing property name (a tombstone of the layer counts), or a second link property for a',
      'type that already has one, is `DUPLICATE`; the whole batch is rolled back. A NEW collision of a',
      'link-property display name (`name_forward`/`name_reverse`, any side of the pair; a structural',
      'property uses its stored `name`) with the display name of another live link property is `DUPLICATE`',
      'too (`details.conflict_property_id` and `details.field = "link_types[i]" | "properties[i]"`); the',
      'whole batch is rolled back. The same check runs when a patch moves an existing pair onto another',
      '`config.link_type_id` (structural → pair included): the target type must not own a live pair, and',
      'both sides of its type are checked. Structural properties are checked on creation and rename.',
      'Existing (historical) collisions are left as is: they do not block edits of other fields and do not',
      'prevent renaming to a free name. The rule covers link properties only; scalar names keep their own',
      '`name_key` uniqueness. The auto-created',
      'property carries no type bindings — attach it with `type_properties[]` (a `property` name',
      'resolves inside the same batch, since bindings are resolved after all sections are written).',
      'Renaming a link type here renames its paired property and sends a separate',
      '`property-registry.updated` for it (pair id + `changes.name`); only an actual rename',
      'does; an idempotent rewrite of the same name is silent. A name clash is `DUPLICATE`.',
      'An explicit `parent_link_type_id` also works on a patch of an',
      'EXISTING link property: it changes `parent_id` of the linked link_type (with the guard',
      '`reparent_blocked_by_layer`), `null` — attach under the root link type, an omitted parent',
      'key does not touch the parent (semantics as for a type `parent`). Ignored for structural properties.',
      '`type_properties[].side` — `source`/`target`,',
      'the technical binding side of a link property (an ontology design choice, not a per-thought',
      'linking address). `type_properties[].default_value` — the binding default: a scalar,',
      '`null` (reset) or an array of thought ids; written to the `type_property_overrides` row respecting the side.',
      '',
      '## Type views (`type_views[]`)',
      '`action: create|update|delete`, `thought_type` XOR `thought_type_ref`; for update/delete —',
      '`id` XOR `ref_for_update`. Domain name validation (uniqueness within the type),',
      'tokens and `is_default` — as in `POST /thought-types/{id}/views`.',
      '',
      '## Changing a type parent',
      'For a thought or link type a `parent`/`parent_ref` change is applied immediately, there is no',
      'interaction. An explicitly set `parent` (the id of an existing type, `null` or `""` — under the root) works',
      'on a patch of an existing type too, not only on creation; a ROOT type has no parent —',
      'an explicit `parent`/`parent_ref` on it is rejected with `VALIDATION_ERROR` "a root type has no',
      'parent" (parity with REST, bug 1eb2a430).',
      'If in ANY live (non-base) layer there are thoughts (for thought-types) or links',
      '(for link-types) with a type from the set {the changed one + descendants + old/new parent} —',
      'a `422` refusal with `details.kind = "reparent_blocked_by_layer"` and a list of layers. For thought',
      'types without live layers the writes are applied without interactive confirmation.',
      '',
      '## Budget and events',
      'One write budget + one `audit_log` row for the WHOLE call; real-time events — one per',
      'changed entity (`thought-type.*`, `link-type.*`, `property-registry.*`,',
      '`property-definition.*`). Unknown top-level keys (a section outside the listed ones)',
      'are rejected with `VALIDATION_ERROR` (`details.fields`) rather than ignored.',
    ].join('\n'),
  },
  {
    topic: 'thoughts.query',
    when: 'filter and operator reference, in_subtree_of descent (all active links by default), link property semantics, date ranges, link_filter, AST body grammar of a view (AND/OR/NOT groups, operands, operators, values, tokens, sub-selections, hierarchy modes, presence of incoming/outgoing links and edge states, sorting, diagnostics)',
    body_md: [
      '# thoughts.query — filter reference',
      '',
      'Structural thought query without a text query; filters combine with AND.',
      'To combine conditions by OR (for example, the statuses of several work kinds in ONE view) or to state',
      '"the thought has NO link of a type", pass the `ast` body — an `or` group / the `link_type` operand with',
      '`not_in` (both below); the flat form has no such combinator.',
      '',
      '| Filter | What it does |',
      '|---|---|',
      '| `in_subtree_of` (+`max_depth`) | directed descendants over ALL active links by default (source → target: typed edges AND untyped structural ones); for the structural subtree pass `link_filter { include_structural: true }`; each hit carries `depth` |',
      '| `type_id[]` / `type[]` | filter by type; names resolve case-insensitively (`NOT_FOUND`, `VALIDATION_ERROR` with `details.candidates` on ambiguity) |',
      '| `active` / `trashed` | `true`/`false`/`any`; `trashed` defaults to `false` |',
      '| `keywords` | mini-syntax over title and synonyms: words are mandatory, `*` — an infix wildcard, `-word` — an exclusion; a word WITHOUT `*` also matches a word of a `*`-synonym on word boundaries (`design*` finds "designing", query words are independent) |',
      '| `properties[]` | `property_id` (or the `property` name) + operator + value; a link property also takes `direction: out/in`; a name resolves by the pair (forward — source, reverse — target), a symmetric name without `direction` reads BOTH sides; `direction` is mandatory only when one name names DIFFERENT properties (`VALIDATION_ERROR` with `details.candidates`); the condition must address a property |',
      '| `created_*` / `updated_*` | ISO-8601 ranges |',
      '| `author_id` / `editor_id` | creator / last editor |',
      '| `link_filter` | `{ type_ids?, include_structural? }` limits the edges of the `in_subtree_of` descent: `type_ids` — those link types with their descendants, `include_structural: true` — untyped/structural edges (alone — structural descent only); a FACADE pre-narrowing — compatible with `ast` (applied over the tree, requirement 3482a399) |',
      '',
      '## Property operators',
      'The flat form is the canon of 14 operators `eq/ne/contains/gt/gte/lt/lte/in/not_in/is_empty/not_empty/any_of/all_of/none_of`',
      '(in REST `properties[].op` — the same set; parity is held by the `guard-flat-property-operators` guard). Applicability by the nature',
      'of the property — the table of requirement 00eb824b / the engine gate `OPS_BY_VALUE_TYPE`; an invalid pair',
      '"operator × `value_type`" — `VALIDATION_ERROR`, a condition never drops silently.',
      '',
      '`in`/`not_in` — a non-empty array of values (an empty array — `VALIDATION_ERROR`).',
      '`contains` — a string ONLY: an array/object/`null`/number — `VALIDATION_ERROR` with `details',
      '{field:"value",operator:"contains",expected:"string"}` (an array of strings used to be silently',
      'stringified into `"al,pha"` and gave an empty selection — bug 9420a34c).',
      '`is_empty`/`not_empty` — value presence: `value` is NOT needed (a passed one of any shape is ignored);',
      '`is_empty` — there is no value (no `property_values` row with a non-empty column; for a link property —',
      'no live `links_v` edge, rather than an empty value string), `not_empty` — there is one. For `bool`',
      '`false` is a VALUE (a row with `value_bool` 0): `is_empty` means "no mark at all" while `eq false` means',
      '"the mark is explicitly false" — different selections (task 2dd47944). For the "Type" operand presence exists',
      'ONLY in AST (`type: is_empty/not_empty`); the flat form has no type one (decision 40c76144).',
      'Known discrepancy (outside the DoD of 40c76144): for multiple `url`/`cross_network_ref`/',
      "`publication` the `'[]'` string is treated by the flat form as a value (it looks at the string),",
      'by AST — as an empty set (it counts elements).',
      '',
      'An unresolvable property reference (a non-existent `property_id` or a name not from the registry) — `NOT_FOUND` with the field',
      '(the same convention as for type name resolution: a non-existent name/`id` of a registry entity →',
      '`NOT_FOUND`, ambiguity → `VALIDATION_ERROR` with `details.candidates`). Malformed input —',
      'a condition without a property address or with both `property_id` and `property` — `VALIDATION_ERROR`;',
      'an unknown condition field (e.g. `key`) is rejected with an explicit `VALIDATION_ERROR`, not cut out silently.',
      'A view NEVER expands to the whole network because of an unresolved condition: a saved recipe with',
      'a reference to a deleted property matches an empty set. `value_type` selects the column: number →',
      '`value_number`, bool → `value_bool`, the rest — text ones.',
      '',
      'A link property (`value_type: "link"`) is translated into an edge query, not a value query:',
      '`eq`/`ne` with a string — a link to a specific target (a thought id), with a boolean — a link of that type',
      'exists/does not exist regardless of the target. The side is read by the name pair: `name_forward` — the',
      'source side, `name_reverse` — the target side; a symmetric name (`name_forward == name_reverse`) without',
      '`direction` reads BOTH sides (a union of targets; negative operators require the absence on both sides).',
      'An explicit `direction: "out"|"in"` (flat condition and AST leaf alike) picks the named side and changes',
      'nothing in the registry — a read form; it is mandatory only when the same name belongs to DIFFERENT',
      'properties (`VALIDATION_ERROR` with `details.candidates`).',
      '',
      '`any_of`/`all_of`/`none_of` — for sets (a link property and multiple scalar',
      'properties `config.multiple` — `text` and `url`): `value` — a non-empty array of ids/strings;',
      'the intersection is non-empty / the set contains all listed / there is no intersection. For a',
      'multiple `text` and a multiple `url` (both stored as a JSON array of strings since 0.17.3,',
      'bug 328189e2) `in`/`not_in`/`any_of`/`all_of`/`none_of` match ELEMENT BY ELEMENT; a legacy',
      'scalar of a multiple `text` is ONE value, a single property — an exact comparison by the stored string.',
      '',
      '## Response',
      'Carries the `thought_types` reference plus optional `resolved_types`/`resolved_properties` echoes',
      'for inputs given by name. Each `resolved_properties[]` item — `{ input, id, name, side, other_name }`:',
      '`input` — the name from the request, `name` — the name of the USED side, `side` — `source`/`target`',
      '(`null` — the side is not defined: a symmetric name without `direction` or a scalar property),',
      '`other_name` — the second name of the pair (`null` for a scalar and a symmetric property). In a',
      'cross-network fan-out the echo comes from the FIRST network; the name itself is resolved in the',
      'registry of EACH network.',
      '',
      '## Filter body (AST), 0.13.1',
      '',
      'Instead of flat criteria you can pass `ast` — a condition tree (the entity "View model',
      '(AST) and its wire format"). It is executed by the SAME engine as REST and the UI: the same',
      'view gives the same result (requirement "One AST executor…"). `ast` is INCOMPATIBLE',
      'with the old criteria (passing both → `VALIDATION_ERROR`); pagination',
      '(`limit`/`offset`/`count`/`cursor`), `sort`/`order` and the facade `link_filter` (pre-narrowing',
      'over the tree) — separate from the criteria and compatible with `ast`.',
      '',
      'The wire format root — `{ "version": 1, "filter": <node>, "sort": [{ "key", "order" }]? }`;',
      'the tree root field name — `filter`, the version wrapper — `version` (mandatory, = 1).',
      'An unknown field at ANY level (root, group, leaf, operand, value, `labels`) →',
      '`VALIDATION_ERROR` with the list of extra keys in `details.fields` — no silent ignore.',
      '',
      '### Nodes',
      '- Group: `{ "op": "and" | "or" | "not", "children": [ <nodes> ] }`. `not` — exactly one',
      '  child; `and`/`or` — zero or more (an empty `and` — true, an empty `or` — false; a group of',
      '  one child is equivalent to it). Nesting depth is unlimited.',
      '- Leaf: `{ "entity": <operand>, "operator": <code>, "value": <value>?, "mode"?: ... }`.',
      '  `labels` — optional caption snapshots (`{ entity, value, values }`; `values` —',
      '  a `{ [id]: name }` map for several reference values) for diagnostic',
      '  messages; they do not affect execution.',
      '',
      '### Operands (`entity.kind`) and allowed operators',
      'The operator set depends on the left operand type; an invalid operator → `VALIDATION_ERROR`',
      '(`details.field = "<path>.operator"`). The lists below mirror the thought profile registry',
      '(`shared/src/filter-profiles.ts`, `THOUGHT_OPERATOR_SETS`/`PROPERTY_OPERATOR_SETS`); parity',
      'is held by the `guard-guide-filter-operators.test.ts` guard.',
      '',
      '- `id` — `eq/ne/in/not_in/in_hierarchy/not_in_hierarchy` (identity: a thought id or a sub-selection; `in_hierarchy`/`not_in_hierarchy` — the selected thoughts and their descendants over the edges of the leaf `mode`);',
      '- `type` — `eq/ne/in/not_in/in_hierarchy/not_in_hierarchy/is_empty/not_empty/has/not_has/any_of/none_of` (`eq/ne/in/not_in/any_of/none_of` — an EXACT type match by id; `in_hierarchy`/`not_in_hierarchy` — the type and its subtypes; `is_empty`/`not_empty` — the thought has NO/ANY type (`type_id IS NULL`/`NOT NULL`), a value is not required; `has`/`not_has` — the value is ids/names of properties: the effective properties of the type; `any_of`/`none_of` — a list of types: "any of"/"none of" (a thought has one type, the set is identical to `in`/`not_in`), `all_of` is not applicable to a type);',
      '- `link_type` — `eq/ne/in/not_in/in_hierarchy/not_in_hierarchy/is_empty/not_empty` (`eq/ne/in/not_in` — an EXACT link type; `in_hierarchy`/`not_in_hierarchy` — the link type and the `link_types` subtypes; `mode` is not applicable; `not_in` is also the NEGATIVE link filter — "the thought has NO live incident link of the type" (for example, scenarios without task coverage, task 2dd47944); `is_empty`/`not_empty` — there are no/are typed incident links; the single operand of the link type filter and `link_filter`, task f7da04d6);',
      '- `property` — addressing by `property_id` or `property`; a name resolves by the pair (forward — source, reverse — target), a symmetric name without `direction` reads BOTH sides; the optional `direction`: `out`/`in` is a technical side selector that OVERRIDES the side of a symmetric property name (a read form — it never chooses a linking side) and is mandatory only when the same name belongs to DIFFERENT properties (`VALIDATION_ERROR` with `details.candidates`); the operator set — by the nature of the property (`value_type`), bullets below;',
      '- `property: text` — `contains/not_contains/eq/ne/gt/gte/lt/lte/between/not_between/in/not_in/any_of/all_of/none_of/is_empty/not_empty`;',
      '- `property: url` — `contains/not_contains/eq/ne/gt/gte/lt/lte/between/not_between/in/not_in/any_of/all_of/none_of/is_empty/not_empty`;',
      '- `property: date` — `eq/ne/gt/gte/lt/lte/between/not_between/is_empty/not_empty`;',
      '- `property: number` — `eq/ne/gt/gte/lt/lte/between/not_between/is_empty/not_empty`;',
      '- `property: bool` — `eq/ne/is_empty/not_empty` (`false` is a value: `is_empty` is "no value at all", `eq false` — "the value is false", task 2dd47944);',
      '- `property: link` — `eq/ne/in/not_in/any_of/all_of/none_of/in_hierarchy/not_in_hierarchy/gt/gte/lt/lte/between/not_between/is_empty/not_empty`;',
      '- `property: thought_ref` — `eq/ne/in/not_in/any_of/all_of/none_of/is_empty/not_empty`;',
      '- `property: cross_network_ref` — `eq/ne/any_of/all_of/none_of/is_empty/not_empty` (`is_empty`/`not_empty` — the address is not set/is set; bug 0e976df4);',
      '- `property: publication` — `eq/ne/any_of/all_of/none_of/is_empty/not_empty` (`is_empty`/`not_empty` — the publication reference is not set/is set);',
      '- `parents` — `eq/ne/in/not_in/is_empty/not_empty/gt/gte/lt/lte/between/not_between/in_hierarchy/not_in_hierarchy/any_of/all_of/none_of` (`in`/`not_in` — ids; numbers — the count; `any_of`/`all_of`/`none_of` — a sub-selection);',
      '- `children` — `eq/ne/in/not_in/is_empty/not_empty/gt/gte/lt/lte/between/not_between/in_hierarchy/not_in_hierarchy/any_of/all_of/none_of` (the set is the same as for `parents`);',
      '- `incoming_links` — `is_empty/not_empty` (there is at least one edge where the thought is the `target`; ANY types are counted, including structural `type_id IS NULL`; the edge state — `states`, see below);',
      '- `outgoing_links` — `is_empty/not_empty` (edges where the thought is the `source`; the other conditions are the same);',
      '- `attachments` — `eq/ne/is_empty/not_empty/gt/gte/lt/lte/between/not_between` (numbers — the attachment count);',
      '- `chronology` — `eq/ne/is_empty/not_empty/gt/gte/lt/lte/between/not_between` (numbers — the entry count);',
      '- `comment` — `eq/ne/is_empty/not_empty` (boolean — present/absent);',
      '- `tasks` — `eq/ne/is_empty/not_empty` (whether the thought has OPEN subject tasks — unchecked task rows of the projection whose subject link points at this thought; `is_empty`/`not_empty` — none/any, a value is not required; `eq`/`ne` — a boolean value; a row counts only while its source comment is visible in the current layer context);',
      '- `reminders` — `eq/ne/is_empty/not_empty` (whether the REQUESTING user has an active reminder on the thought — per-user scope, the caller\'s reminders only; reminders removed by the owner do not count);',
      '- `reminder_at` — `eq/ne/gt/gte/lt/lte/between/not_between` (the NEAREST `next_at` of the requesting user\'s active reminders on the thought; bounds — ISO-8601 strings or calendar tokens; equality with a "bare date" — its whole day; a reminder without occurrences (`next_at` is NULL) matches no comparison — the absence of a date is expressed by the `reminders` operand);',
      '- `active` — `eq/ne` (boolean);',
      '- `trashed` — `eq/ne` (boolean);',
      '- `keywords` — `matches` (the value is a mini-syntax string; `scope` — `title`/`synonyms`/`comment`/`diary`, an empty `scope` = the condition is disabled; `diary` — diary entries of the thought, 0.13.1; in `synonyms` a word without `*` also matches a word of a `*`-synonym on word boundaries, query words are independent);',
      '- `author` — `eq/ne/in/not_in/is_empty/not_empty`;',
      '- `editor` — `eq/ne/in/not_in/is_empty/not_empty`;',
      '- `created_at` — `eq/ne/gt/gte/lt/lte/between/not_between` (bounds — ISO-8601 strings/tokens);',
      '- `updated_at` — `eq/ne/gt/gte/lt/lte/between/not_between` (bounds — ISO-8601 strings/tokens);',
      '- `properties` — `has/not_has/is_empty/not_empty` (the value is ids/names of properties; the actual set of the thought = the effective ones along the type chain + individually set ones);',
      '',
      'Negative reference operators (`ne`/`not_in`/`none_of`) do NOT include thoughts without a value:',
      'SQL `NOT (type_id IN …)` with a NULL `type_id` does not yield true. This is deliberate behavior',
      '(customer decision 2026-10-25, bug a6866689): "no value" is expressed by a separate condition',
      '`is_empty` ("not filled") and `not_empty` ("filled") — "a value exists (any)". An empty',
      'list of `not_in` — "nothing to exclude": any thought passes. A sub-selection by "Type" follows',
      'the same LEAF semantics (thoughts without a type do not pass), i.e. `not_in` of a leaf and `not_in`',
      'of a sub-selection behave identically. The same NULL semantics apply to `has`/`not_has` by "Type": a thought',
      'without a type falls into NEITHER of them ("no type — no type properties either"); the absence of a type',
      'is expressed by an explicit "not filled" (`is_empty`).',
      '',
      'The `targets` operand — a reserve (still `unsupported`).',
      '',
      'For a multiple `text`/`url` (`config.multiple`) the operators `in`/`not_in`/`any_of`/`all_of`/',
      '`none_of` match ELEMENT BY ELEMENT, a single property — an exact comparison. A numeric operator',
      '(`gt`/`lt`/`between`/…) or a numeric value for a `link`/multiple property means',
      '"the count" of values, and `is_empty`/`not_empty` — "count = 0 / > 0". Link property:',
      '`eq`/`ne` with a string — a link to a specific target; with a boolean — presence/absence of a live edge',
      'of that type; works in both directions along the property (the technical `direction` selector picks the side).',
      '',
      '### Edge states (`states` of `incoming_links`/`outgoing_links`)',
      '- `states` — an optional array of states of the EDGE itself: `active` ("active"), `inactive`',
      '  ("inactive"), `trashed` ("in the basket"), `not_trashed` ("not in the basket"). An absent field',
      '  or an empty array — ALL states; an unknown value — `VALIDATION_ERROR`',
      '  (`details.field = "<path>.states"`). The `value` field is not required for these operands; a passed',
      '  `value` — `VALIDATION_ERROR`.',
      '- Two independent pairs combined with AND: (`active` | `inactive`) AND (`trashed` |',
      '  `not_trashed`). An empty pair does not restrict (equivalent to both values of the pair); all',
      '  four values = all states.',
      '- The flags relate ONLY to the edge: the actuality and basket state of the thought on the other end are not',
      '  taken into account.',
      '- Differences from neighboring operands: `parents`/`children` count only active and not marked',
      '  for deletion STRUCTURAL edges (`type_id IS NULL`); `link_type` + `is_empty`/`not_empty` —',
      '  only typed and only active; the new operands include inactive edges and links of any type',
      '  by default. The flat `has_incoming`/`has_outgoing` of the flat',
      '  form (`shared/src/types/structure.ts`) — active parents/children, these are not them.',
      '',
      '### Values (`value`)',
      '- A scalar — a string/number/boolean; a list of values (for `in`/`any_of`/`all_of`/`none_of` and',
      '  for the two bounds of `between`/`not_between`) — list elements may be LITERALS or',
      '  TOKENS: `[{ "token": "$monthStart" }, { "token": "$monthEnd" }]` — each "between" bound',
      '  is given by a value or a token (requirement 84b52caa);',
      '- A token — `{ "token": "$today+7d" }` (see below). A single scalar token in `between`',
      '  is treated as coinciding bounds (equivalent to `eq`);',
      '- A sub-selection — `{ "query": <node>, "operator": "in" | "not_in" | "all_in" }`, `query` —',
      '  a full AST sub-tree. The leaf operator must be CONSISTENT with the quantifier:',
      '  `in`↔`in`, `not_in`↔`not_in`, `all_in`↔`all_of`. Relevant left operands — `property`',
      '  (only `link`), `parents`/`children`, `type`; on others — `unsupported`. The depth and width',
      '  of sub-selections are limited by resource guards: exhaustion → `VALIDATION_ERROR`',
      '  (`details.reason = "subquery_depth" | "subquery_budget"`), not silent truncation.',
      '',
      '### Tokens (a closed space, only the server resolves them)',
      '- In all profiles: `$today`, `$weekStart`/`$weekEnd`, `$monthStart`/`$monthEnd`,',
      '  `$yearStart`/`$yearEnd`.',
      '- Only in a profile with time: `$now`, `$hourStart`/`$hourEnd`.',
      '- Arithmetic `±N` with units `d`/`w`/`mo`/`y` — everywhere; `h`/`mi` — only with time;',
      '  a week = 7 days, month/year are calendar ones (overflow → the last day of the month:',
      '  `31.01+1mo` → `28/29.02`).',
      '- `$weekStart`/`$weekEnd` respect the network first day of week (the `first_day_of_week` setting).',
      '- `$thought.*` (a thought property/field) resolves only in a thought context (a type view under',
      '  focus); in a network selection there is no thought context — the token is unresolvable.',
      '- An unresolvable token is not lost silently: the page is empty, explanations are in `unresolved`',
      '  (`{ token, reason }`), the requirement "an unresolvable token → an empty result".',
      '',
      '### Hierarchy modes (`mode` + `link_types`)',
      'For `in_hierarchy`/`not_in_hierarchy` on the `id`, `parents`, `children` and `property` (a `link`',
      'property) operands, the chronicle `targets` and the attachment `owner`: the leaf `mode` chooses the',
      'edges of the subtree.',
      '- `mode: "structural"` (default) — traversal over LIVE UNTYPED (structural) edges;',
      '- `mode: "all_links"` — any live link is considered a parent one;',
      '- `mode: "link_types"` — the edges of a chosen set, given by the `link_types` object:',
      '  - `{ "all": true }` — all live edges, including structural (equivalent to `all_links`);',
      '  - `{ "type_ids": ["…"], "include_untyped": true|false }` — the chosen link types WITH their',
      '    subtypes (expanded at execution, a new subtype needs no re-saving) plus, with',
      '    `include_untyped`, untyped edges. Either field may be omitted (`type_ids` alone = typed only;',
      '    `include_untyped: true` alone = structural only, equivalent to `structural`); an EMPTY set',
      '    (no types and `include_untyped` false) → `VALIDATION_ERROR`.',
      '  `all` is incompatible with a set; `link_types` is allowed ONLY with `mode: "link_types"` and is',
      '  mandatory there; `mode: "link_types"` is rejected with `VALIDATION_ERROR` (the field is reported) on',
      '  the `type`/`link_type` operands and together with a non-hierarchy operator — no silent ignore.',
      'All modes: the roots themselves + descendants up to depth 20, deduplication of visited',
      '(graph cycles); the direction is fixed — the edge source is the parent, the target is the',
      'descendant (as in `all_links`); a sub-selection as the source of the roots obeys the leaf mode.',
      'Exceeding the traversal budget → `VALIDATION_ERROR` (`details.reason =',
      '"hierarchy_budget"`). For the "Type"/"Link type" operands `link_types` is not applicable (they have',
      'their own type hierarchy); `structural`/`all_links` stay accepted there and do not affect the result',
      '(the type hierarchy is used).',
      '',
      '**Where it works (one vocabulary everywhere).** The GUI condition editor offers the same three',
      'modes wherever the profile offers `in_hierarchy`/`not_in_hierarchy` — "Structures", "Search", the',
      'type filter dialog, out-of-type thought views, saved filters, the publication title recipe, the',
      'chronicle "Targets" and the attachment "Owners"; a publication has a separate "Section hierarchy"',
      'setting with the SAME object (`section_hierarchy`, see the `publications` topic). MCP and REST are at',
      'parity with the GUI: `etn.thoughts.query` and `etn.thoughts.search` (an `ast` body), `etn.views.run`,',
      '`etn.chronicle.query` (`targets`); the rare operations are `etn.ops { action: "attachments.search" }`',
      '(`owner`) and `etn.ops { action: "publications.create" }`/`"publications.update"` (`section_hierarchy`).',
      'Not applicable by nature (and therefore not promised): the activity log (`events` profile — its',
      'operands are event fields, there is no thought hierarchy), the map link-type filter (an edge DISPLAY',
      'filter, not a thought selection), manual map selections (an explicit id set), `.etnx` (carries data,',
      'not selection definitions; only the publication `section_hierarchy` column is transferred),',
      '`etn.thoughts.subgraph`/`neighbors` and list tools (their own `link_filter`/projections).',
      '',
      '### The "chronicle" profile (diary entries)',
      '`POST /chronicle/query` and `etn.chronicle.query` accept an `ast` body of the `chronicle` profile —',
      'EITHER `ast` OR flat criteria (XOR). The operator sets mirror the registry of the',
      '`chronicle` profile (`CHRONICLE_OPERATOR_SETS`); parity is held by the `guard-guide-filter-operators.test.ts` guard.',
      '',
      '- `record_time` — `eq/ne/gt/gte/lt/lte/between/not_between` (intersection with the entry interval `[valid_from, valid_to]`; bounds — dates or tokens; equality with a "bare date" — intersection with its WHOLE DAY);',
      '- `record_title` — `eq/ne/contains/not_contains/matches` (`matches` — "Find words", path B of the live search string; it is not offered in the condition string menu);',
      '- `record_body` — `eq/ne/contains/not_contains/matches` (the same operators as for the title);',
      '- `record_author` — `eq/ne/in/not_in`;',
      '- `record_editor` — `eq/ne/in/not_in`;',
      '- `record_tasks` — `eq/ne/is_empty/not_empty` (the entry HAS task lines: `task_rows.is_task = 1` of its `body_md`; a nested checklist item is `is_task = 0` and does not count — `eq true`/`not_empty` = "has tasks", `eq false`/`is_empty` = "no tasks");',
      '- `targets` — `in/not_in/all_of/in_hierarchy/not_in_hierarchy/is_empty/not_empty` (a LIST of target thoughts or a sub-selection of THOUGHTS (the `thoughts` profile); `in_hierarchy`/`not_in_hierarchy` — the selected targets and their descendants over the edges of the leaf `mode` (`mode`/`link_types` work here too); `is_empty`/`not_empty` — an explicit selection of entries without targets / with targets): an entry passes if it is attached to a target thought OR to a link whose end ∈ the set ("at least one target" — `in`; `all_of` — "all targets"; an entry without targets does not pass). The flat `link_scope != "both"` and `link_type_ids` are not expressible in AST — an explicit refusal (`VALIDATION_ERROR`), not a silent substitution with `both`.',
      '',
      '### Sorting',
      'A separate root field (not a node): `"sort": [{ "key": "title", "order": "asc" }]` — multi-level,',
      'the direction is set for EACH key (requirement 3e47f52a); the order is extended with a unique `id`',
      '(compatible with keyset pagination). Keys — `title`/`created_at`/`updated_at` and network properties (by',
      '`property_id` or name). For boolean keys false precedes true; empty property values — at',
      'the end. `ast.sort` cannot be set together with the tool `sort`/`order` fields (two sources',
      'of order → `VALIDATION_ERROR`); an unknown key — also `VALIDATION_ERROR`.',
      '',
      '### Diagnostics',
      '- Unknown fields / a wrong version / an inconsistent sub-selection operator → `VALIDATION_ERROR`',
      '  (with the field indicated).',
      '- An unresolvable token → an empty page + `unresolved` (the condition is not lost silently).',
      '- A non-existent `property_id`/property name (including one deleted from the registry) → `NOT_FOUND` on',
      '  addressing; the name snapshot — in `labels` (the diagnostic message). Inside a saved recipe',
      '  a broken property reference matches an EMPTY set and does NOT expand the selection to the whole network.',
      '',
      '### Examples',
      'Type, property and link-type names and their values are network data: they are not localized (ADR daab6ac4 §6). The examples use property names and option values registered in the ETN network, so they stay copy-pasteable there; the prose is English.',
      'A group (the "Thought structures" scenario):',
      '```json',
      '{ "version": 1, "filter": { "op": "and", "children": [',
      '  { "op": "or", "children": [',
      '    { "op": "and", "children": [',
      '      { "entity": { "kind": "type" }, "operator": "eq", "value": "<id типа Задача>" },',
      '      { "entity": { "kind": "property", "property": "Статус задачи разработки" }, "operator": "eq", "value": "согласуется" } ] },',
      '    { "op": "and", "children": [',
      '      { "entity": { "kind": "type" }, "operator": "eq", "value": "<id типа Ошибка>" },',
      '      { "entity": { "kind": "property", "property": "Статус ошибки" }, "operator": "in", "value": ["зарегистрирована", "анализируется"] } ] } ] },',
      '  { "entity": { "kind": "parents" }, "operator": "in", "value": ["<id версии>"] },',
      '  { "entity": { "kind": "active" }, "operator": "eq", "value": true } ] } }',
      '```',
      'Calendar token bounds (created this month):',
      '```json',
      '{ "version": 1, "filter": { "entity": { "kind": "created_at" }, "operator": "between",',
      '  "value": [{ "token": "$monthStart" }, { "token": "$monthEnd" }] } }',
      '```',
      'A sub-selection (thoughts whose parent is a version with a given property):',
      '```json',
      '{ "version": 1, "filter": { "entity": { "kind": "parents" }, "operator": "in",',
      '  "value": { "query": { "entity": { "kind": "property", "property": "Опубликована" },',
      '  "operator": "eq", "value": true }, "operator": "in" } } }',
      '```',
      'The "in hierarchy" over a set of link types (the section parts under a book — the chosen',
      'link type plus untyped structural edges):',
      '```json',
      '{ "version": 1, "filter": { "entity": { "kind": "parents" }, "operator": "in_hierarchy",',
      '  "value": ["<id книги>"], "mode": "link_types",',
      '  "link_types": { "type_ids": ["<id типа Входит в книгу>"], "include_untyped": true } } }',
      '```',
      'All live edges, typed and structural (the same as `mode: "all_links"`):',
      '```json',
      '{ "version": 1, "filter": { "entity": { "kind": "parents" }, "operator": "in_hierarchy",',
      '  "value": ["<id книги>"], "mode": "link_types", "link_types": { "all": true } } }',
      '```',
    ].join('\n'),
  },
  {
    // Ошибка 5f08daee-5bb6-45c5-a7ed-53eda44c3c38: постоянный инструмент
    // `etn.activity.list` остался без темы в реестре гайда — группа `activity`
    // знала только `rollup`/`truncate`. Тема добавлена; правило «у каждой
    // операции набора MCP либо полное описание в tools/list, либо тема в
    // etn.guide» держит сторож `guard-mcp-guide-coverage.test.ts`.
    // Ошибка 71f547c1: списки операторов операндов события в этой теме обещали
    // шире реестра (`action` — eq/ne/contains/…), чем принимает профиль
    // `EVENT_OPERATOR_SETS`; приведены к реестру, паритет стережёт
    // `guard-guide-filter-operators.test.ts`.
    topic: 'activity.list',
    when: 'network activity log: filters from_ms/to_ms/user_id/entity_type/entity_id, pagination limit/offset, sorting occurred_at_ms DESC',
    body_md: [
      '# activity.list — activity log stream',
      '',
      'A read-only stream of mutating network operations: one row per member operation —',
      'creation, update, deletion, basket/restore of a thought, link, type, property,',
      'comment, attachment or layer. `entity_title` — a name snapshot at the event time;',
      'capture operations `edit.*` (locks) are not written to the log.',
      '',
      '## Filters (combined with AND)',
      '',
      '| Filter | What it does |',
      '|---|---|',
      '| `from_ms` / `to_ms` | an inclusive `occurred_at_ms` range (`>=` / `<=`) |',
      '| `user_id` | only operations of the specified member |',
      '| `entity_type` | entity type, e.g. `thought`, `link`, `comment`, `attachment`, `layer` |',
      '| `entity_id` | the id of a specific entity (paired with `entity_type`) |',
      '',
      'An empty string in `user_id`/`entity_type`/`entity_id` imposes no filter.',
      '',
      '## AST body of the "events" profile (task 2b230e8e)',
      '',
      'Instead of flat filters you can pass `ast` — a filter body of the `events` profile (the same',
      'grammar as the thought view: `etn.guide { topic: "thoughts.query" }`). `ast` XOR',
      'flat filters (both at once — `VALIDATION_ERROR`). Event record operands (the operator sets',
      'mirror the registry of the `events` profile, `shared/src/filter-profiles.ts`;',
      'the `guard-guide-filter-operators.test.ts` guard):',
      '- `occurred_at` — `eq/ne/gt/gte/lt/lte/between/not_between` (equal/not equal, comparisons and "between"); a "bare date" in equality and in the inclusive upper bound (`lte`, the upper "between") — the WHOLE DAY of the event (the end of the UTC day), so `eq d` ≡ `between [d, d]` ≡ `lte d` for an event of that day, while `lt d` uses the start of the day as the bound; the value — milliseconds, a date or a time token (`$now`, `$hourStart`, `$today`, `±N h/d/w/mo/y`);',
      '- `action` — `in/not_in` (the action type: created/updated/deleted/…, a multi-value enumeration);',
      '- `entity_type` — `in/not_in` (the entity kind, a multi-value enumeration);',
      '- `entity_title` — `contains/not_contains` (word search in the entity title snapshot);',
      '- `entity_id` — `eq/ne` (a specific id) OR `in/not_in/all_of` with a sub-selection of THOUGHTS as the value (`{ "query": <node>, "operator": "in" | "not_in" | "all_in" }`) — "by entity equals OR by a thought sub-selection";',
      '- `user` — `eq/ne/in/not_in` (the event author).',
      '',
      'The hierarchy parameters `mode`/`link_types` do NOT apply to the `events` profile: its operands are',
      'event fields, and there is no thought hierarchy to walk (the mode and the list of places it works —',
      '`etn.guide { topic: "thoughts.query" }`, "Hierarchy modes").',
      '',
      '## Pagination and sorting',
      '',
      `- \`limit\` — the page size, 1…${ACTIVITY_LIMIT_MAX} (default ${ACTIVITY_LIMIT_DEFAULT});`,
      '  values outside the range are clamped to the bounds.',
      '- `offset` — the offset from the start of the selection (default 0).',
      '- Sorting — `occurred_at_ms DESC`, on a tie — `id DESC` (newest first).',
      '',
      '## Response',
      '',
      '`data[]` — the selection rows, `meta { total, offset, limit }`, where `total` — the number of rows',
      'under the filter BEFORE pagination (for paging). Parity with REST `GET /activity`.',
    ].join('\n'),
  },
  {
    // Ошибка f15f389e (круг 1): семантика `text` в replace_section и
    // распознавание секций не влезают в бюджет `tools/list` — детали в теме.
    topic: 'comments.edit',
    when: 'sectional comment editing: section addressing, the heading in `text` and the intro block, byte-equality boundaries and normalizations, ops, error codes',
    body_md: [
      '# comments.edit — edit a comment by parts',
      '',
      'Sectional editing of one comment (permanent or chronological, on a thought or',
      'a link) in one transaction: `ops` are applied sequentially in array order, an error of',
      'any rolls back the whole call. Addressing — `comment_id` XOR `thought_id` (the permanent',
      'comment of a thought). `expected_version` is checked BEFORE the ops are applied; a mismatch —',
      '`VERSION_CONFLICT`. Response: `{ id, version, sections[], chars_total }`.',
      '',
      '## Sections and addressing',
      '',
      '- `section` — the markdown heading text WITHOUT hashes (`Behavior`, not `## Behavior`);',
      '  pass it exactly as `etn.comments.get` prints it, including inline code in backticks.',
      '  With hashes — `NOT_FOUND`.',
      '- Headings are recognized by markdown-it — exactly what is rendered as top-level `<h1>`…`<h6>`:',
      '  ATX `#`…`######` (0–3 leading spaces; closing hashes `## X ##` give the name',
      '  `X`) and setext (a text line underlined with `===`/`---`).',
      '- Reassembly (`replace_section`/`delete_section`) changes the body bytes only by the rules',
      '  listed under "Byte equality: what is normalized" below.',
      '  Section separators are NOT invented: an empty line between a body and the next heading',
      '  exists only if the body itself has it (bug b57a2267).',
      '- Leading empty (blank/whitespace) lines of the document are kept — neither dropped nor',
      '  invented — except for the global blank-run collapse below; their line endings follow the',
      '  document style like the whole body, so in a mixed document a leading `\\n` line is printed',
      '  as `\\r\\n`: `"\\n## A\\r\\nbody\\r\\n"` + `replace_section` of A with `"body\\r\\n"` →',
      '  `"\\r\\n## A\\r\\nbody\\r\\n"` (bug b57a2267, rounds 2–5). A document starting with empty',
      '  lines still starts with them after `replace_section`/`delete_section` of other sections.',
      '  While the document has a real section they are NOT addressable and are absent from',
      '  `sections[]`; after the only section is deleted, a whitespace-only residue becomes an',
      '  empty-named virtual section (`sections[]: [""]`, addressable via `section: " "`)',
      '  (bug b57a2267, rounds 2–5). The trailing empty lines are the last section\'s body.',
      '- Code blocks do not give sections in any container: fenced (` ``` ` / `~~~`, including',
      '  ones opened in a list item or a quote) and indented (4+ spaces). A heading inside',
      '  a list/quote belongs to the container and is not a document section.',
      '- Text without a single heading — one virtual section: its name is the first non-empty line',
      '  (trimmed to 255 characters in `sections[]`; BOTH the trimmed name and the full line are',
      '  accepted as an address — bug 1d0504aa; the text itself is not changed on edit).',
      '- A non-empty intro paragraph before the first heading — also a virtual section (bug a39046d9):',
      '  it is visible in `sections[]`, addressable, and editing other sections does not touch it.',
      '- A repeat of a heading of the same level in the resulting body — `VALIDATION_ERROR` (checked after',
      '  each op).',
      '',
      '## replace_section: what is replaced',
      '',
      'Only the BODY of the addressed section is replaced; its heading and level are preserved.',
      'In the source the body is everything after the heading line, including empty lines right',
      'after the heading AND the empty line before the next heading (if any). `text` becomes the',
      'new body: it is kept unchanged EXCEPT for the normalizations listed under "Byte equality" —',
      'a leading empty line is kept, a trailing empty line is kept, and with no trailing empty',
      'line the next heading follows immediately (bug b57a2267). Therefore a byte-compared',
      'artifact (generator output) round-trips only when `text` is the exact body: read it from',
      'the comment including the trailing empty line of the section and pass it unchanged.',
      '`## Heading` + empty line + table survives a replacement with the same text byte for byte,',
      'while a section without an empty line between its body and the next heading does not gain',
      'one (bug dff59afa).',
      'Leading empty lines of the DOCUMENT belong to no real section: they survive a',
      '`replace_section`/`delete_section` of a real section, except for the normalizations',
      'listed under "Byte equality" — in particular their line endings follow the document',
      'style (bug b57a2267, rounds 2–5). The intro paragraph before the first heading (virtual',
      'section) includes the empty lines around it — replacing it replaces them too, and `text`',
      'defines the new body (kept unchanged except for the same normalizations).',
      'A heading at the start of `text` is optional (bug f15f389e):',
      '',
      '- the same text as the addressed heading (the level is ignored) — an echo; the line',
      '  is dropped, the heading is not doubled (`### X` on `## X` is allowed);',
      '- a heading of a lower level — an allowed subsection at the start of the body;',
      '- a heading of the same or a higher level with DIFFERENT text — `VALIDATION_ERROR`:',
      '  renaming/replacing a section is not supported; the heading must be changed by a separate edit.',
      '',
      '## append / prepend / delete_section',
      '',
      '- `append` / `prepend` add text to the body as a whole; between blocks — exactly one empty',
      '  line, whatever leading/trailing empty lines the body or `text` have. `prepend` inserts',
      '  before the document through that single separator and absorbs the leading',
      '  empty lines of the document — lines holding nothing but a line terminator: endings are',
      '  normalized before the join, so a leading `\\r\\n` line (or a bare-`\\r` one) is absorbed',
      '  exactly like a `\\n` one — `"\\r\\n## A\\r\\nbody\\r\\n"` + prepend `"intro"` →',
      '  `"intro\\r\\n\\r\\n## A\\r\\nbody\\r\\n"`; a whitespace-only line (spaces/tabs) is not empty',
      '  and stays: `"\\t\\n## A\\nbody\\n"` + prepend `"intro"` → `"intro\\n\\n\\t\\n## A\\nbody\\n"`',
      '  (bug b57a2267, rounds 2–4).',
      '- `delete_section` deletes the section: the heading and the body up to the next heading. Deleting',
      '  the only section leaves an empty body; one trailing empty line at the end of the document is',
      '  dropped, so `""` remains for one leading blank line, `"\\n"` for two and `"\\n\\n"` for three,',
      '  `"\\r"` for two leading CR lines; a whitespace-only leading line is not empty and stays `"  "`.',
      '  The comment record is preserved; the remaining text is kept unchanged except for the',
      '  normalizations listed under "Byte equality".',
      '- Sections are flat: `### Sub` is a separate section, so `text` of its parent must stop',
      '  before it. Passing the subsection again duplicates the heading — `VALIDATION_ERROR`.',
      '',
      '## Byte equality: what is normalized',
      '',
      'A replacement with the exact body text is byte-identical only for canonical formatting.',
      'The rules below change bytes of the WHOLE resulting body (bug b57a2267); everything outside',
      'them is preserved unchanged. Every "kept unchanged"/"survives" claim in this topic means',
      '"except for this list":',
      '',
      '- runs of two or more empty lines collapse to one blank line (`\\n{3,}` → `\\n\\n`) GLOBALLY,',
      '  including fenced and indented code blocks — the save contract of `editComment`;',
      '- every section heading is reprinted in canonical form by the reassembling ops',
      '  (`replace_section`/`delete_section`): ATX `#…` + space + text, with leading 0–3 spaces',
      '  and closing hashes dropped; a single-line setext → ATX (`Title` above `---` becomes',
      '  `## Title`); a multi-line setext stays setext with the underline `=`/`-` repeated',
      '  max(3, longest heading line) times; `append`/`prepend` do not reassemble the body, so',
      '  heading forms (setext included) are left as they are (bug b57a2267);',
      '- line endings: the whole body is recoded to the document style — a CRLF document stays',
      '  CRLF, a bare-CR document stays CR, otherwise LF; a mixed document goes to its PREDOMINANT',
      '  style (the majority of lines; on a tie CRLF > CR > LF), so the smaller part is recoded;',
      '  inserted `text` is always recoded to the document style — CRLF/CR in `text` never',
      '  introduces mixed endings (bug b57a2267, rounds 2–3);',
      '- leading empty lines of the document are neither dropped nor invented (only the blank-run',
      '  collapse applies): they survive `replace_section`/`delete_section` of a real section, are',
      '  printed in the document style (a leading `\\n` line of a CRLF-dominant mixed document is',
      '  printed as `\\r\\n`), and are not addressable while a real section exists (after deleting',
      '  the only section a whitespace-only residue is an empty-named virtual section); trailing',
      '  empty lines belong to the last section\'s body (bug b57a2267, rounds 2–5);',
      '- section separators are neither invented nor removed: blocks are joined with one `\\n`, and',
      '  an empty line before the next heading is printed only if it is in the body/`text`;',
      '- `append`/`prepend` join their block to the body through exactly one empty line (see above);',
      '- `replace_section` drops an echoing heading in `text` — not only at its start but also',
      '  after an intro paragraph: the first top-level heading after the leading empty lines is',
      '  compared with the addressed heading (same text, level ignored) and, on a match, its',
      '  heading lines are removed; intro text before it is kept and the heading is printed once,',
      '  in canonical form;',
      '- `delete_section` reassembles the rest line-wise and does not re-terminate it: deleting the',
      '  only section leaves `""`, and a residue of leading empty lines loses the final line break —',
      '  `""` for one such line, `"\\n"` for two, `"\\n\\n"` for three, `"\\r"` for two CR ones;',
      '- a virtual section heading (first non-empty line / intro paragraph) is addressing only —',
      '  no `#` is added and the text is not changed by addressing it.',
      '',
      '## Errors',
      '',
      '`NOT_FOUND` — no comment or section (`details.sections` — the available headings);',
      '`VALIDATION_ERROR` — a repeat of same-level headings, a foreign heading in `text` of',
      '`replace_section`; `VERSION_CONFLICT` — `expected_version` mismatch.',
    ].join('\n'),
  },
  {
    // Ошибка 11f14a81: строгая семантика дедупликации вынесена из описания
    // инструмента в гайд — бюджет `tools/list` почти исчерпан.
    topic: 'find_duplicates',
    when: 'semantics of `etn.thoughts.find_duplicates`: dedupe (default) and search modes, a wildcard synonym as a wordform, partial from the title start, the type rule, the write gate and `on_duplicate`',
    body_md: [
      '# find_duplicates — duplicate search before creating a thought',
      '',
      'One implementation for MCP and REST (`GET /thoughts/duplicates`); two modes.',
      '',
      '## dedupe — default (MCP and REST)',
      '',
      '- **Exact match** of the normalized title (`matched_on: "title"`) or a',
      '  literal synonym (`matched_on: "synonym"`, the `matched_synonym` field).',
      '- **Wildcard synonym** (a stored `*` pattern) is compared with the WHOLE input: the words',
      '  of the pattern — consecutively and in order. `*` — the variable part of the wordform:',
      '  it absorbs 0…3 characters of a word and does not cross a hyphen/space/punctuation.',
      '  `Design*` → "Designing" yes, "Designated" yes (3 characters), "Designation"',
      '  no (6); `Head*` → "Heading" yes; `Gazprom*` does',
      '  not match "Gazprom-Autoleasing". Not a stemmer: derivatives longer than 3 characters',
      '  are not considered a wordform. The match is visible as `matched_on: "synonym"` + `matched_synonym`.',
      '- **Partial** — a weak tier: the input words must START the title or a literal',
      '  synonym with a sequence of whole words in order (a hyphen and punctuation are',
      '  separators). A word from the middle/end of a foreign title or a compound synonym',
      '  is not considered a duplicate; `*`-synonyms are patterns, not text for partial.',
      '- `-` — not an exclusion in `dedupe`: `-Vladimir` searches for "Vladimir"; `-word` — in `search`.',
      '- **Thought type:** a partial candidate of a foreign type is dropped when the type is already set',
      '  by a strong (title/synonym) candidate; the `etn.thoughts.write` gate passes the new thought type',
      '  explicitly. Exact matches of a foreign type stay in the results (for information).',
      '  The `type_ids` filter (REST) still narrows all tiers.',
      '- The response is backward compatible: `matched_on` ∈ `title` | `synonym` | `partial`, the other',
      '  candidate fields are the same.',
      '',
      '## search — `mode=search` (live client search)',
      '',
      'The former 0.4.5 behavior: implicit `*` around each input word, substring',
      'candidates, fragments inside consecutive words in typing order, `-word`',
      'exclusions. Used by the add dialog and thought pickers;',
      'do not use it for MCP deduplication.',
      '',
      '## Write gate and `on_duplicate`',
      '',
      '`etn.thoughts.write` blocks creation only by an exact match of the title or a',
      'literal synonym with the same type (`findBlockingDuplicate`); partial and',
      'wildcard matches are returned in `duplicate_candidates` and do not block (0.10.3,',
      'task bf9f46bd). Therefore `on_duplicate: reuse/update` without `thought_id` does not',
      'pick up a false partial/wildcard candidate and does not spoil a foreign thought',
      '(trap fe29e2f5).',
    ].join('\n'),
  },
  {
    // Ошибка e05d4688-8180-41c6-bcd9-733d088c8981: описание `etn.thoughts.write`
    // ссылается на «etn.how_to_write_batch», но темы в реестре гайда не было —
    // `etn.guide { topic: "how_to_write_batch" }` падал VALIDATION_ERROR. Текст
    // общий с одноимённым промптом (`how-to.ts`), чтобы не расходились.
    topic: 'how_to_write_batch',
    when: 'step-by-step batch write instruction for `etn.thoughts.write`: sections, `ref` in link property values, ADD/`properties_remove`/`properties_replace`, `on_duplicate`, limits, migration from the absorbed tools',
    body_md: writeBatchHowToText('<network_id>'),
  },
  {
    // 0.16.1 (задача b47f1fd2): обзорная тема семейства `reminders.*`.
    // Действия — в общем реестре, их `params`/эффекты/коды — по `topic`
    // `reminders.<action>`; здесь — модель, грамматика, `next_at`, исключения и
    // видимость, общие для всего семейства.
    topic: 'reminders',
    when: 'reminders overview: personal reminders on a thought/publication, the closed repeat grammar and `kind`, anchor normalization, lazy `next_at`, exceptions (snooze/dismiss), period expansion and subject visibility',
    body_md: [
      '# reminders — personal reminders',
      '',
      'A reminder is a personal (per-user) notification about a thought or a publication:',
      'when to show it and how the repeat behaves. Rows live in the per-user `reminders` table of the',
      'network database and are NOT branched by layers: the owner sees the same series in any layer',
      'context, and the row is invisible to other users (another user reaches it — `FORBIDDEN`).',
      'All 6 actions are available via `etn.ops` (`reminders.*`); the `params` shape, effects and',
      'error codes of an action — `etn.guide { topic: "reminders.<action>" }`.',
      '',
      '## Repeat grammar (closed)',
      '`schedule` is an object with a `type` and NO extra keys; an unknown type or a stray key is',
      '`VALIDATION_ERROR` (HTTP 400 on REST). A series has no end (no `until`/`count`).',
      '',
      '| `schedule.type` | shape | `kind` |',
      '|---|---|---|',
      '| `once` | `{}` | `one` |',
      '| `weekdays` | `{ days: [1..7], every_weeks: 1..520 }` (ISO, 1 = Mon; default `1` = every week) | `rule` |',
      '| `every_days` | `{ every: 1..3650, skip_weekends: boolean }` (default `false`) | `period` |',
      '| `weekday_of_month` | `{ weekday: 1..7, nth: 1..5 or "last", every_months: 1..120 }` (default `1`) | `rule` |',
      '| `day_of_month` | `{ day: 1..31, every_months: 1..120 }` (required) | `period` |',
      '| `yearly` | `{ month: 1..12, day: 1..31, every_years: 1..100 }` (default `1`; `day` must exist in the month) | `rule` |',
      '| `last_day_of_month` | `{ every_months: 1..120 }` (required) | `period` |',
      '',
      'Interval fields are OPTIONAL and default to `1` (every week/month/year); a value outside',
      'its range, or a key outside the row shape, is `VALIDATION_ERROR`.',
      '',
      '`kind` is a coarse view of the same series and MUST match `schedule.type` — a mismatch is',
      '`VALIDATION_ERROR` (`details.field = "kind"`, HTTP 400 on REST).',
      '',
      '## Anchor and `next_at`',
      '- `anchor_at` is a reference instant. The server NORMALIZES it to the FIRST occurrence of the',
      '  series on or after the requested moment and stores that value. The time of day of the anchor',
      '  is inherited by every occurrence of the series.',
      '- Edges are SKIPPED, not clamped: `day_of_month` 31 fires only in a month that HAS a 31st (a',
      '  short month is skipped - the series continues in the next suitable month); `yearly` 29.02',
      '  fires only in leap years (non-leap years are skipped). An absent N-th weekday of a month',
      '  (a 5th Thursday) skips that occurrence and the series continues. `last_day_of_month` is the',
      '  explicit "last day" kind. `every_days` with `skip_weekends: true` moves a Sat/Sun occurrence',
      '  to the next Monday (the time of day is kept). `once` keeps the anchor as given. A series that',
      '  can never produce an occurrence is rejected at write time with `VALIDATION_ERROR` (HTTP 400,',
      '  `details.issue = "no-occurrence"`).',
      '- `next_at` is the moment of the nearest visible SHOWING (for a snoozed occurrence — its `until`)',
      '  and never points into the past: it is recomputed lazily from `anchor_at` plus the exceptions on',
      '  every read. Reads do NOT write to the database; `next_at` in the row is updated by writes only.',
      '',
      '## Occurrences and exceptions',
      '- `exceptions` is a map "occurrence instant → `{kind:"snooze", until}` | `{kind:"dismiss"}`"',
      '  stored in UTC. An exception addresses the OCCURRENCE instant, not the showing moment: snoozing',
      '  an already deferred occurrence rewrites the same record.',
      '- The comparison is STRICT: an occurrence is hidden only when `until` is strictly later than the',
      '  occurrence instant; an occurrence that lands exactly on `until` stays visible.',
      '- `reminders.snooze`/`reminders.dismiss` touch only the CURRENT occurrence — `schedule` and the',
      '  series are untouched. `reminders.update` replaces the series (`kind`/`schedule`/`anchor_at`',
      '  together), RESETS `exceptions` and recomputes `next_at`.',
      '- `reminders.dismiss` of `kind: one` ends its single occurrence (`next_at: null`); the row stays',
      '  `active`. `reminders.remove` is a soft delete: the row becomes `removed` and leaves every',
      '  listing, indicator and badge.',
      '',
      '## Period expansion (`reminders.list`)',
      '- `from` (default — now) and `to` (default — `from + horizon_days`) ask for an explicit period:',
      '  each series is expanded into `occurrences[]` (`{ occurrence_at, status: active|snoozed, until }`),',
      '  and a snoozed occurrence appears in the period that contains its `until`.',
      '- `horizon_days` (default 366, max 3660) is a hard ceiling: the requested period is clipped to it,',
      '  not rejected; the actual window is echoed in `from`/`to` of the answer.',
      '- Without `from`/`to` there is no expansion and `occurrences` is absent; every reminder still',
      '  carries the lazy `next_at`.',
      '- The list holds the caller rows only, ordered by `next_at` (rows without occurrences — last).',
      '',
      '## Subject visibility',
      '- A subject marked for deletion (or absent in the session layer — no live row in',
      '  `thoughts_v`/`publications_v`) hides the reminder: it is not listed and never fires, but it is',
      '  NOT deleted automatically. `reminders.create` on such a subject — `NOT_FOUND`.',
      '- An inactive subject follows the network setting "show inactive": with the setting on the',
      '  reminder is returned with `subject_state: "inactive"`, with it off the reminder is hidden.',
      '',
      '## Events',
      'Every write emits `reminders.changed` (audience = `user`) with `action`',
      '`created|updated|snoozed|dismissed|removed`; occurrence actions also carry `occurrence_at`.',
      '',
      '## In a thought card',
      '`etn.thoughts.get` / `etn.thoughts.resolve` with `include_task_meta: true` add the',
      "caller's reminders about the subject as `meta.reminders` (`total`, `shown`, `truncated`;",
      'items `{ id, kind, next_at, subject_state }`) — at most 10, the full list is',
      '`reminders.list`. The flag is OFF by default; visibility is the same — another user',
      'never sees the row.',
    ].join('\n'),
  },
  {
    // 0.16.1 (задача f34066e1): обзорная тема семейства `tasks.*`. Действия —
    // в общем реестре, их `params`/эффекты/коды — по `topic` `tasks.<action>`;
    // здесь — модель строки, адресация, ревизия, даты и массовые команды.
    topic: 'tasks',
    when: 'tasks overview: a task is a checkbox line of a comment, row addressing (`comment_id`+`line_no`), `expected_revision`/409, date links and move, toggle/cancel and the mass actions, `meta.open_tasks` in a thought card',
    body_md: [
      '# tasks — tasks and checklists',
      '',
      'A task is a LINE of a comment `body_md` carrying a checkbox: `- [ ] text` (open) or',
      '`- [x] text` (done). The text is the source of truth: rows of the projection',
      '(`task_rows` / `task_row_dates` / `task_row_subjects`) are re-created by the comment',
      'write hook. Dates are calendar links `[[YYYY-MM-DD[ HH:MM]]]`: the first is',
      '`period_from`, the last is `due`; a link with an impossible date is not a task date.',
      'All 6 actions are available via `etn.ops` (`tasks.*`); the `params` shape, effects and',
      'error codes of an action — `etn.guide { topic: "tasks.<action>" }`.',
      '',
      '## Addressing',
      '- `comment_id` + `line_no` — the line CONTAINING the marker; `line_no` is 0-based',
      "  (`body_md.split('\\n')`). A row that is not a task gives",
      '  `results[].ok: false, error: "not_a_task"`; there is no task id of its own.',
      '- `expected_revision` — the comment revision the caller saw (`revision` of a',
      '  `tasks.list` row, or `version` of `etn.comments.get`). REQUIRED for',
      '  `tasks.toggle` / `tasks.move` / `tasks.cancel`: a mismatch is `VERSION_CONFLICT`',
      '  (409) and NOTHING is written — re-read the row and retry. There is no',
      '  last-write-wins on task lines.',
      '',
      '## Reading (`tasks.list`)',
      '- `scope` selects the base: `open` (not done), `done`, `overdue` (open with `due`',
      "  earlier than the client's `today`), `undated` (open without date links AND without a",
      '  record period); default — all rows. `from`/`to` intersect the task period.',
      '  `thought_id` keeps rows whose subject is this thought (`[[#uuid]]` ID links and the',
      '  owner of a permanent comment); `comment_id` — rows sourced from one comment.',
      '- `auto_period: true` — the row has no date links and takes the period of its',
      '  chronological record (`valid_from..valid_to`, `due` = the end of that period). Such a',
      '  row never lands in `undated`, and `undate` is not applicable to it: the period would',
      '  be restored by re-parsing. `set_due` / `move` pin an explicit `[[date]]`.',
      '- `overdue` / `undated` are CROSS-SECTION: they ignore `from`/`to`, and `overdue`',
      "  REQUIRES `today` (the client's day boundary — the server never guesses the",
      '  timezone). A period view plus the cross-section is two calls (or both scopes).',
      '- Pagination is a keyset `cursor` (order `due` → `period_from` → id); `total` only',
      '  with `count: true`. `max_revision` is the network projection marker: a different',
      '  value means the projection moved and the page is worth re-reading.',
      '- A row of a permanent comment of an entity marked for deletion is hidden;',
      '  `subject_state: "inactive"` tells that the source owner or a subject is inactive.',
      '',
      '## Writing one line',
      '- `tasks.toggle` — the checkbox only (`done` omitted inverts). `tasks.move` — one',
      '  shift of ALL date links of the line (`days` XOR `months`; the 31st of a short',
      '  month falls back to its last day, the period is kept). `tasks.cancel` —',
      '  `- [ ] text` → `- text`: the line becomes a checklist item, the text stays.',
      '- A row of a chronological record WITHOUT date links has an auto period: `move` counts',
      '  from the end of the record period and APPENDS an explicit `[[date]]` — the task gets',
      '  pinned. «Make undated» (`undate` of `PATCH /tasks`) is not exposed here and answers',
      '  `BAD_REQUEST` for such rows.',
      '- Each write returns one new revision per changed source comment',
      '  (`revisions: [{ id, version }]`) and emits `comment.updated` with the full new',
      '  `body_md`. Use the returned `version` as `expected_revision` of the next action.',
      '',
      '## Mass actions',
      '- `tasks.cancelAll` / `tasks.moveAll` work over `filter` (same fields as',
      '  `tasks.list`; `scope` defaults to `open`). Both are DESTRUCTIVE in `etn.ops`',
      '  terms: `confirm: true` is required at the top level.',
      '- Done rows are history text: they are not touched unless `scope: done` is asked.',
      '  `cancelAll` also removes the marker from nested checklist subtasks of the selected',
      '  tasks; `moveAll` skips rows without date links (`error: "undated"` per row).',
      '- The answer is per-row `results[]` plus `revisions[]`: a failed row does not abort',
      '  the command.',
      '',
      '## In a thought card',
      '`etn.thoughts.get` / `etn.thoughts.resolve` with `include_task_meta: true` add',
      '`meta.open_tasks` — open tasks where the thought is a subject (`total`, `shown`,',
      '`truncated`, `items` with the row address, text and dates). The flag is OFF by',
      'default (a card does not pay for tasks); the block is capped at 10 rows, the rest is',
      'reached via `tasks.list { thought_id, scope: "open" }`. Filtering THOUGHTS by tasks',
      '— the `tasks` / `tasks.overdue` leaves of `etn.thoughts.query`.',
    ].join('\n'),
  },
  {
    topic: 'publications',
    when: 'publications overview: model and recipes, `node_key`/order, candidates and the accepted state (`accept`), exclusions, export modes (content/artifact), lifecycle, layers and the deletion check (`deletionCheck`)',
    body_md: [
      '# publications — publications',
      '',
      'A publication is a live network document: section headings and texts are assembled from thoughts by',
      'recipes; content is not duplicated (editing text in a publication edits the thought itself).',
      'All 17 actions are available via `etn.ops` (`publications.*`), their shape and error codes —',
      'in the topics `etn.guide { topic: "publications.<action>" }`. Shelves are a separate family',
      '(`shelves.*`, the overview — topic `shelves`).',
      '',
      '## Model',
      '- **Title:** `title` (H1), `subtitle`, `authorship` (by default — the creator; overridden by',
      '  text), `summary_md` (markdown WITHOUT headings), cover (`cover_attachment_id` XOR',
      '  `cover_url`; an attachment row of a publication shares the file with the source thought), `assembly_date`',
      '  (a stored ISO date; changed ONLY by `rebuild`, not by read or export).',
      '- **Title recipe** `title_recipe` — selects thoughts into sections; two forms: the old "flat"',
      '  one (the "Thought structures" format) or an **AST body** (`version` + `filter`, thought operands, including',
      '  AND/OR groups; the "publications" point profile). Both are executed by the single AST executor: the flat',
      '  one is compiled by the core with the same compiler as the search panel (the result does not change); the AST form',
      '  is validated on write (an invisible operand/a deleted entity → `VALIDATION_ERROR`).',
      '  AST recipe tokens are expanded by the "publications" point context on EVERY assembly:',
      '  calendar ones (`$today`, `$weekStart`/`$weekEnd`, `$monthStart`/`$monthEnd`…) — from the assembly',
      '  clock and the network "first day of week" setting; time units (`$now`, `$hourStart`, `h`/`mi`)',
      '  are unavailable to a profile without time — such an assembly is empty with an explanation in `warnings`.',
      '  The selected thoughts form a section tree by their hierarchy. The **text recipe** `text_sources` —',
      '  a list of link property ids: the comments of their targets become the section text (the order — as in',
      '  the recipe). `extra_properties` — the "additional materials" block (it does not intersect with',
      '  `text_sources`). An empty text recipe is allowed — the section consists of a single preface.',
      '- **Section hierarchy** `section_hierarchy` — which links build the section tree:',
      '  `null`/`{ mode: "structural" }` (default) — untyped structural links; `{ mode: "all_links" }` — any',
      '  live links; `{ mode: "link_types", link_types: { type_ids, include_untyped } }` or',
      '  `{ mode: "link_types", link_types: { all: true } }` — the selected link types (subtypes are expanded',
      '  at assembly) plus optionally untyped links.',
      '  The form is validated on write (a deleted link type → `VALIDATION_ERROR` with',
      '  `reason: "filter_entity_deleted"`); at assembly missing types are skipped with the warning',
      '  `section_hierarchy_type_missing: <ids>`, an empty effective set gives `section_hierarchy_empty` and a',
      '  tree without parent edges (no silent fallback to structural links).',
      '- **Numbering** `numbering_from`/`numbering_to` — the range of levels that are numbered;',
      '  `numbering_from` is not greater than `numbering_to`.',
      '- **Lifecycle** as for thoughts: `active` (an inactive one is hidden from the default list,',
      '  available with `active: "false"`/`"any"`), the basket (`trash`/`restore`) and physical deletion',
      '  (`delete`, purge). Purge — only in the base and is blocked by live values of properties of the',
      '  "Publication" type and by unmarked changes in live layers; in a working layer — only `trash`.',
      '  A pre-check of blocks without deletion — `deletionCheck`',
      '  (REST `GET /publications/{id}/deletion-check`); for a shelf — `shelves.deletionCheck`.',
      '',
      '## Section hierarchy setting',
      '`section_hierarchy` takes the SAME object as the AST leaf `mode`/`link_types` (see',
      '`etn.guide { topic: "thoughts.query" }`, "Hierarchy modes"); an empty set is rejected on write.',
      'Examples for `publications.create`/`update`:',
      '```json',
      '{ "mode": "link_types",',
      '  "link_types": { "type_ids": ["<id типа Входит в книгу>"], "include_untyped": true } }',
      '```',
      '```json',
      '{ "mode": "link_types", "link_types": { "all": true } }',
      '```',
      '```json',
      '{ "mode": "all_links" }',
      '```',
      '',
      '## Assembly and order',
      '- `assembly` is paginated by ROOT sections: `page` (1-based), the page size',
      `  ${PUBLICATION_ASSEMBLY_PAGE_SIZE} root sections — large documents are read page by page.`,
      '  Meta: `page`, `per_page`, `total_roots`, `has_more`. `include_excluded` keeps',
      '  excluded sections with a mark (editor mode).',
      '- **`node_key`** — the key of the local node order in `order`: for a root section — the id of its',
      '  thought, for a nested one — the id of the parent occurrence edge. The same key is returned by `assembly`,',
      '  so the agent reorders sections of any level without knowing the edges. The batch `{ node_key, position }`',
      '  is idempotent, one real-time event per batch.',
      '- **Candidates** (`candidates`) — thoughts under the title recipe that entered the selection LATER than the accepted',
      '  state of the publication (temporal semantics, task e754527d); they carry `breadcrumbs` — the path in the tree.',
      '  The accepted state is fixed by creation, order saving and the **`accept`** action (it clears one',
      '  candidate and puts it at the end of the order). Page — up to',
      `  ${PUBLICATION_CANDIDATES_MAX_LIMIT}; **usage** (\`usage\`) — where the thought is used: the role`,
      `  \`section\`/\`text\`/\`direct\`, breadcrumbs, anchor, page (up to ${PUBLICATION_USAGE_MAX_LIMIT}).`,
      '- **Exclusions** (`exclusions`): an excluded thought is visible in the editor with a mark, hidden in',
      '  reading and export, and does not enter the assembly; it applies to all occurrences. `excluded: false`',
      '  returns the thought. A cancellation is not a data deletion.',
      '',
      '## Export',
      '- `export` assembles the document with the same domain as `assembly` (the preview and the file do not diverge) and',
      '  deterministically (a repeated export without database changes is byte-identical). The format —',
      '  `md` or `html`.',
      '  - without `with_assets` → **`content`**: the file text (assets are not embedded); the agent saves',
      '    it to disk itself.',
      '  - with `with_assets: true` → **`artifact`**: a base64 zip with the document and an `assets/` directory',
      '    (image attachments available to the server); unavailable ones — as a list in `warnings`.',
      '- `export_batch` — a batch (`ids` ≤ ' + PUBLICATION_EXPORT_BATCH_MAX + ' or `active_only: true`)',
      '  into one zip: a `<slug>/` subdirectory per publication (on a name collision — the `-<shortid>` suffix).',
      '  A failure of one publication — a `status: "error"` record in `report`, the archive is not dropped.',
      '  Always returns `artifact` (base64).',
      '',
      '## Shelves',
      'Shelves are a separate family `shelves.*` (the overview — topic `shelves`; the action list and',
      'error codes — `etn.guide { topic: "shelves.<action>" }`).',
    ].join('\n'),
  },
  {
    topic: 'shelves',
    when: 'shelves overview: a named group of publications with manual order (a playlist), CRUD, membership (`assign`), basket and the deletion check',
    body_md: [
      '# shelves — shelves',
      '',
      'A shelf is a named group of publications with manual order, shared by network members',
      '(like a playlist); publications do not depend on the membership — deleting a shelf does not touch them.',
      'All 8 actions are available via `etn.ops` (`shelves.*`), their shape and error codes — in the topics',
      '`etn.guide { topic: "shelves.<action>" }`.',
      '',
      '## Membership',
      '- `shelves.create` — a new shelf; the name is unique among live ones (`shelf_title_taken`).',
      '- `shelves.update` — renaming and/or the position in the list.',
      '- `shelves.assign` — `assigned: true` (default) puts the publication at the end of the membership',
      '  (or at `position`); `false` — removes it. Idempotent.',
      '- `shelves.list` — shelves with their membership; a pure read without side writes (bug',
      '  df2d971f). The default "Shelf" is seeded when the network is created and is created explicitly',
      '  (`shelves.create` / REST `POST /shelves`). Ones marked to the basket are hidden.',
      '',
      '## Lifecycle',
      '- `shelves.trash`/`shelves.restore` — a reversible mark/restore.',
      '- `shelves.delete` — physical deletion (purge) only in the base; the membership goes in cascade,',
      '  publications stay live. The pre-check — `shelves.deletionCheck`.',
    ].join('\n'),
  },
  {
    topic: 'types.list',
    when: 'type catalogue and property showcase details: scope properties rows, max_chars semantics for catalogues vs the final MCP text, has_more/next_offset, the get record fields',
    body_md: [
      '# types.list / types.get — catalogues and the property showcase',
      '',
      '## Catalogue parameters and records',
      '- `keywords` — §6.10 over type names (thoughts — `name`; links — both sides) BEFORE',
      '  `limit`/`offset`.',
      '- Catalogue record: hierarchy (`parent_id`/`is_root`), AI description, effective properties',
      '  (`key`, `value_type`, `required`, `config`, `default_value`, `property_id`), `views[]`; texts',
      '  with expanded transclusions.',
      '- `compact: true` — only `id`, names, `parent_id`, `is_root`, `usage_count` (with `in_subtree_of`).',
      '- `limit`/`offset` (1..500 / ≥0) paginate each catalogue separately;',
      '  `in_subtree_of`(+`max_depth`) — subtree types.',
      '',
      '## `max_chars` semantics',
      '- Type catalogues (no `scope` / `thoughts` / `links` / `all`): a soft cap on the',
      '  COMPACT JSON payload BEFORE `meta` and pretty-printing (legacy semantics, 0.7.4).',
      '  `meta.original_chars`/`final_chars` are compact-JSON lengths — the actual MCP text',
      '  (pretty JSON, `runTool`) is larger.',
      '- Property showcase (`scope: "properties"`, 0.17.2): the cap applies to the FINAL MCP',
      '  text — `JSON.stringify(payload, null, 2)` INCLUDING `meta`. `meta.final_chars`',
      '  equals that text length. The shrinker first shortens `description` to 200 chars,',
      '  then drops rows from the tail (`reason: max_chars_preview` / `max_chars_items`).',
      '',
      '## Pagination',
      '- `has_more: true` — a tail is undelivered: a page (`limit`/`offset`) or `max_chars`.',
      '- `next_offset: null` — everything filtered was returned; `has_more: true` with the',
      '  same `next_offset` — the page did not fit `max_chars`; raise the budget or narrow',
      '  the scope.',
      '',
      '## `etn.types.get` record',
      'The catalogue record has the `etn.types.list` shape: transclusions expanded in',
      '`description`/`comment_template_md`, sanitized `icon`, effective properties, `views[]`,',
      '`structural_properties_note` — without `usage_count` (no subtree). With',
      '`scope: "properties"` the result is the flat property card',
      '(`id`, `name`, `value_type`, `name_forward`, `name_reverse`, `symmetric`, `description`, `config`).',
    ].join('\n'),
  },
];

/** Индекс тем гайда по имени. */
export const GUIDE_TOPICS_BY_NAME: ReadonlyMap<string, GuideTopic> = new Map(
  GUIDE_TOPICS.map((t) => [t.topic, t]),
);

/** Все имена тем гайда (для ошибок и реестра). */
export const GUIDE_TOPIC_NAMES: readonly string[] = GUIDE_TOPICS.map((t) => t.topic);
