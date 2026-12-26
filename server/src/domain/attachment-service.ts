/**
 * Attachment domain service (task C8, docs/03-server-api.md §11,
 * docs/02-data-model.md §3.9).
 *
 * Attachments are polymorphic (`owner_type` + `owner_id`, no SQL FK) and come in
 * two kinds:
 *   * `url` — stores a URL (`url` column populated);
 *   * `file` — stores a path in the user's OS (`file_path` populated); on MVP the
 *     binary is **not** uploaded to the server.
 *
 * `mime_type`/`file_size` are optional hints supplied by the client. The
 * `attachments` table has no `version` column, so updates are last-write-wins
 * without an `If-Match` guard (unlike thoughts/links/comments).
 */

import { createHash, randomUUID } from 'node:crypto';
import {
  closeSync,
  copyFileSync,
  existsSync,
  fstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';

import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_KINDS,
  ATTACHMENT_OWNER_TYPES,
  buildLikePattern,
  EtnError,
  FILTER_AST_VERSION,
  HIERARCHY_SUBTREE_MAX_NODES,
  parseFilterKeywords,
  TRAVERSAL_DEFAULTS,
  type Attachment,
  type AttachmentContent,
  type AttachmentContentUpdateInput,
  type AttachmentContentUpdateResult,
  type AttachmentCopyInput,
  type AttachmentCopyResult,
  type AttachmentCreateInput,
  type AttachmentFileInput,
  type AttachmentInput,
  type AttachmentKind,
  type AttachmentOwnerChangeResult,
  type AttachmentOwnerRef,
  type AttachmentOwnerRemoveResult,
  type AttachmentOwnerType,
  type AttachmentSearchQuery,
  type AttachmentUpdateInput,
  type AttachmentUsage,
  type AttachmentUsageRef,
  type FilterAst,
  type FilterAstLeaf,
  type FilterAstListItem,
  type FilterAstNode,
  type FilterAstValue,
  type FilterDiagnostic,
} from '@etn/shared';

import { DEFAULT_MAX_LENGTH, renderMarkdown } from '@etn/markdown';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeShadow, materializeShadowFromAnyLayer, materializeTombstone } from '../db/layer-write.js';
// Граница каталога вложений — в листовом модуле (без импортов домена и БД):
// та же функция нужна миграционному хешу `etn_file_sha256` в `db/network-db.ts`,
// а этот сервис импортирует базу — импорт из сервиса дал бы цикл. Реэкспорт
// сохраняет прежнюю точку импорта для экспорта/публикаций и вызывающих.
import {
  isBoundaryDirInsideDataDir,
  isPathParentInsideDir,
  resolveStoredAttachmentPathInside,
} from './attachment-path.js';
import {
  collectHierarchySubtree,
  hierarchyBudgetDetails,
  resolveHierarchyEdgeFilter,
} from './graph-traversal.js';
import { parseFilterAst } from './filter-ast.js';
import { assertFilterAstInProfile } from './filter-profile-validation.js';
import { diagnoseFilterAst, filterDiagnosticsError } from './filter-diagnostics.js';
import { buildThoughtIdSelect } from './query-service.js';
import { enforceLinkLock, enforceLock } from './lock-service.js';
import { registerWriteRollback } from './write-wrapper.js';

export { isBoundaryDirInsideDataDir, isPathParentInsideDir, resolveStoredAttachmentPathInside };

/**
 * Захват владельца вложения: мысль — `thought`, связь — сама связь и её концы
 * (f8d55c19). Публикация не имеет записи в `LockEntityType` — пропускаем.
 */
function enforceAttachmentOwnerLock(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  actorUserId: string | null,
): void {
  if (ownerType === 'publication') return;
  if (ownerType === 'link') {
    enforceLinkLock(ndb, ownerId, actorUserId);
    return;
  }
  enforceLock(ndb, 'thought', ownerId, actorUserId);
}

/**
 * Захват самого вложения и всех его живых владельцев. `extraOwners` — новые
 * владельцы операции (перенос/добавление), которых ещё нет в `attachment_owners_v`.
 */
function enforceAttachmentLocks(
  ndb: NetworkDb,
  attachmentId: string,
  actorUserId: string | null,
  extraOwners: readonly { owner_type: AttachmentOwnerType; owner_id: string }[] = [],
): void {
  enforceLock(ndb, 'attachment', attachmentId, actorUserId);
  for (const owner of listLiveOwners(ndb, attachmentId)) {
    enforceAttachmentOwnerLock(ndb, owner.owner_type as AttachmentOwnerType, owner.owner_id, actorUserId);
  }
  for (const owner of extraOwners) {
    enforceAttachmentOwnerLock(ndb, owner.owner_type, owner.owner_id, actorUserId);
  }
}

/** Raw `attachments` row shape. */
interface AttachmentRow {
  id: string;
  owner_type: string;
  owner_id: string;
  kind: string;
  url: string | null;
  file_path: string | null;
  file_size: number | null;
  mime_type: string | null;
  title: string | null;
  description: string | null;
  position: number;
  icon: string | null;
  created_at: string;
  created_by: string;
  /**
   * Id пользователя, последним правившего вложение. Колонка `updated_by`
   * добавлена миграцией 033; ISO-колонки `updated_at` у этой таблицы
   * исторически нет — клиенту показываем `created_at`/`updated_at_ms`
   * как метку свежести.
   */
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Convert a raw row into an {@link Attachment}. */
function rowToAttachment(
  row: AttachmentRow,
  owner?: { owner_type: AttachmentOwnerType; owner_id: string; position: number } | undefined,
): Attachment {
  return {
    id: row.id,
    owner_type: (owner?.owner_type ?? row.owner_type) as AttachmentOwnerType,
    owner_id: owner?.owner_id ?? row.owner_id,
    kind: row.kind as AttachmentKind,
    url: row.url,
    file_path: row.file_path,
    file_size: row.file_size,
    mime_type: row.mime_type,
    title: row.title,
    icon: row.icon,
    description: row.description,
    position: owner?.position ?? row.position,
    created_at: row.created_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/** Validate an attachment kind against the enum tuple. */
function validateKind(kind: unknown): AttachmentKind {
  if (typeof kind !== 'string' || !(ATTACHMENT_KINDS as readonly string[]).includes(kind)) {
    throw new EtnError('VALIDATION_ERROR', `invalid attachment kind: ${String(kind)}`, {
      field: 'kind',
      allowed: ATTACHMENT_KINDS,
    });
  }
  return kind as AttachmentKind;
}

/** Validate a polymorphic owner type against the enum tuple. */
function validateOwnerType(ownerType: unknown): AttachmentOwnerType {
  if (
    typeof ownerType !== 'string' ||
    !(ATTACHMENT_OWNER_TYPES as readonly string[]).includes(ownerType)
  ) {
    throw new EtnError('VALIDATION_ERROR', `invalid owner_type: ${String(ownerType)}`, {
      field: 'owner_type',
      allowed: ATTACHMENT_OWNER_TYPES,
    });
  }
  return ownerType as AttachmentOwnerType;
}

/**
 * Ensure the polymorphic owner exists. Attachments have no SQL FK, so this guard
 * prevents orphaned rows and gives the caller a precise 404.
 */
function ensureOwnerExists(ndb: NetworkDb, ownerType: AttachmentOwnerType, ownerId: string): void {
  // Reads go through the layer-resolving views (13-layers.md §4.2).
  // `publication` (0.11.1, задача f37b468d, ADR 73cfcf64) — обложка публикации:
  // публикация текущего слоя (`publications_v`).
  const table =
    ownerType === 'thought' ? 'thoughts_v' : ownerType === 'link' ? 'links_v' : 'publications_v';
  const row = ndb.prepare(`SELECT 1 FROM ${table} WHERE id = ? LIMIT 1`).get(ownerId);
  if (!row) {
    throw new EtnError('NOT_FOUND', `${ownerType} ${ownerId} not found`, {
      entity: ownerType,
      id: ownerId,
    });
  }
}

/** Coerce a string-or-null field: empty string → null. */
function nullable(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : value;
}

// ---------------------------------------------------------------------------
// Ownership (0.12.1, ADR 9f90b010 / task 7678876a)
// ---------------------------------------------------------------------------
//
// Владение вложения живёт в ветвимой таблице `attachment_owners` (одна строка
// = одна пара (вложение, объект)). Владельцев у вложения может быть много;
// владение «липкое» — снимается только явным `removeOwner`.
//
// Переходный период (dual-write): колонки `attachments.owner_type/owner_id/
// position` продолжают поддерживаться как зеркало ПЕРВИЧНОГО владельца, потому
// что их ещё читают merge-service (резервная ветка слияния), owner-cleanup,
// импорт/экспорт `.etnx` и клиентский DTO. Финальное снятие колонок —
// отдельные задачи (DTO 478f8c1f/f77382ba, owner-cleanup da59a4cf); домен уже
// читает и пишет владения ТОЛЬКО через `attachment_owners`.
//
// ВНИМАНИЕ: owner-колонки — НЕТОЧНОЕ зеркало. Их обновляет только создание
// вложения и PATCH-перенос владельца; `addOwners`/`removeOwner` их НЕ трогают.
// Для вложения с несколькими владельцами колонки указывают на одного (первого
// создателя) и после снятия его владения устаревают. Не используйте их как
// источник истины о владении — только `attachment_owners`. Учесть при снятии
// колонок (задача da59a4cf) и редизайне DTO (478f8c1f/f77382ba).

/** Raw `attachment_owners` row shape (joined/live view). */
interface OwnershipRow {
  id: string;
  attachment_id: string;
  owner_type: string;
  owner_id: string;
  position: number;
}

/** SHA-256 hex of a byte buffer (dedup key, ADR e3a35864). */
function sha256Hex(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

// ---------------------------------------------------------------------------
// Граница серверного хранения файлов вложений (ошибка 079163d8)
// ---------------------------------------------------------------------------
//
// Решение пользователя 12.12.2026 (уточнено по спеке: ADR e3a35864 v5,
// требование a5456b79 v5, сущность 19dd0b5d v8, операция 3e74e47d v2): сервер
// читает и пишет файл вложения только внутри каталога вложений сети
// (`<dataDir>/networks/<nid>/attachments/`). Внешние пути — метаданные
// локального диска клиента (перетаскивание файла) — читаются и пишутся только
// при явно включённой серверной настройке `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS`
// (по умолчанию выключена; включает администратор локальной установки).
// Хеш и дедупликация для внешних путей не считаются НИКОГДА — ни при
// выключенной, ни при включённой настройке: вложения без серверного файла
// (URL, пути ОС) хеша не имеют (ADR e3a35864). Настройка разрешает только
// чтение и запись содержимого.

/**
 * Разрешены ли внешние пути. Модульная настройка по образцу
 * `configureReaderPool`/`configureWritePool`: значение ставится один раз на
 * старте сервера (`index.ts`) из `ServerConfig`; домен `process.env` не читает.
 * По умолчанию `false` — внешние пути запрещены. Тесты настраивают и
 * сбрасывают значение явно.
 */
let allowExternalAttachmentPaths = false;

/** Настройки границы серверного хранения файлов вложений. */
export interface AttachmentPathOptions {
  /**
   * Разрешить чтение и запись содержимого файла вне каталога вложений сети.
   * На хеш и дедупликацию не влияет: внешний путь хеша не получает всегда.
   */
  allowExternalPaths?: boolean;
}

/**
 * Применить настройку границы. Вызывается на старте сервера; повторный вызов
 * с `{ allowExternalPaths: false }` возвращает значение по умолчанию.
 */
export function configureAttachmentPaths(options: AttachmentPathOptions = {}): void {
  allowExternalAttachmentPaths = options.allowExternalPaths === true;
}

/**
 * Один и тот же путь на текущей платформе: на Windows регистр букв не важен
 * (`C:\Data\x.bin` ≡ `c:\data\X.BIN`), на остальных — важен. Сравнение
 * ЛЕКСИЧЕСКОЕ (`path.resolve`, хвостовые разделители сняты): границу реального
 * пути оно не заменяет и не ослабляет — её решают
 * {@link resolveStoredAttachmentPathInside} и {@link isPathParentInsideDir}.
 * Нужно там, где путь пришёл из БД или от клиента в другом регистре: raw-выдача
 * ищет строку вложения по пути, удаление проверяет, не занят ли файл другой
 * строкой (замечание верификатора к 378341fd: точное равенство давало ложный
 * 404 при точном 200 на Windows).
 */
function samePathOnPlatform(a: string, b: string): boolean {
  const normalize = (p: string): string => {
    const resolved = path.resolve(p).replace(/[\\/]+$/, '');
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return normalize(a) === normalize(b);
}

/**
 * РЕАЛЬНЫЙ путь серверного файла вложения либо `null`: путь целиком внутри
 * каталога вложений сети (`<dirname(ndb.dbPath)>/attachments`). Каталожный
 * вариант единого правила — {@link resolveStoredAttachmentPathInside}.
 */
export function resolveServerStoredAttachmentPath(
  ndb: NetworkDb,
  filePath: string,
): string | null {
  const dir = path.join(path.dirname(ndb.dbPath), 'attachments');
  if (!isBoundaryDirInsideDataDir(dir, ndb.dataDir)) return null;
  return resolveStoredAttachmentPathInside(dir, filePath);
}

/**
 * Файл вложения считается серверным, когда его РЕАЛЬНЫЙ путь лежит внутри
 * каталога вложений сети (см. {@link resolveServerStoredAttachmentPath}).
 * Возвращает `false`, когда путь относительный, каталог или файл не
 * существует и когда реальный путь файла выходит из каталога (в том числе
 * через ссылку из каталога наружу).
 *
 * Экспортируется как единый помощник границы для задачи 0ba37e4d (маршруты
 * обмена по токену действия и выдача токена): сигнатура `(ndb, filePath)`
 * пригодна в обеих точках.
 */
export function isServerStoredAttachmentPath(ndb: NetworkDb, filePath: string): boolean {
  return resolveServerStoredAttachmentPath(ndb, filePath) !== null;
}

/**
 * Реальный родительский каталог пути лежит внутри каталога вложений сети.
 * Каталожный вариант — {@link isPathParentInsideDir}.
 */
function isPathParentInsideStoredDir(ndb: NetworkDb, filePath: string): boolean {
  const dir = path.join(path.dirname(ndb.dbPath), 'attachments');
  return isBoundaryDirInsideDataDir(dir, ndb.dataDir) && isPathParentInsideDir(dir, filePath);
}

/**
 * Файл вложения обслуживается сервером: лежит внутри каталога вложений сети
 * либо внешние пути явно разрешены настройкой. Отсутствующий файл внутри
 * каталога тоже считается серверным местом — его отсутствие обрабатывают
 * чтение и запись прежним `422`; `404` отвечает только за путь вне каталога.
 */
function attachmentFileIsServiceable(ndb: NetworkDb, filePath: string): boolean {
  if (allowExternalAttachmentPaths) return true;
  if (isServerStoredAttachmentPath(ndb, filePath)) return true;
  return !existsSync(filePath) && isPathParentInsideStoredDir(ndb, filePath);
}

/**
 * Отказ доступа к содержимому вложения, файл которого сервер не хранит.
 * Контракт отказа одинаков для чтения и записи (ошибка 079163d8): `404
 * NOT_FOUND`, `details: { field: 'file_path', reason: 'not_server_stored' }`,
 * текст без значения пути — прецедент {@link getAttachmentRawByPath}.
 */
function assertAttachmentFileServiceable(ndb: NetworkDb, filePath: string): void {
  if (attachmentFileIsServiceable(ndb, filePath)) return;
  throw new EtnError('NOT_FOUND', 'the attachment file was not found', {
    field: 'file_path',
    reason: 'not_server_stored',
  });
}

/**
 * SHA-256 файла вложения, когда сервер вправе его читать, или `null`.
 * Хешируется только файл внутри каталога вложений: внешний путь не читается и
 * хеша не получает ни при выключенной, ни при включённой настройке — вложения
 * без серверного файла хеша не имеют и дедупликации не подлежат (ADR
 * e3a35864). Потолок {@link ATTACHMENT_FILE_MAX_BYTES} действует для файла
 * внутри каталога: файл сверх потолка тоже хеша не получает
 * (`content_hash = null`, дедупликации нет).
 */
function fileContentHash(ndb: NetworkDb, filePath: string): string | null {
  if (!isServerStoredAttachmentPath(ndb, filePath)) return null;
  try {
    const stat = statSync(filePath);
    if (!stat.isFile() || stat.size > ATTACHMENT_FILE_MAX_BYTES) return null;
    return sha256Hex(readFileSync(filePath));
  } catch {
    return null;
  }
}

/**
 * Одна живая строка владения парой (вложение, объект) в текущем слое, либо
 * `undefined`. Чтение — через представление `attachment_owners_v` (13-layers.md
 * §4.2): надгробие владения скрывает его из этого слоя.
 */
function liveOwnership(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
): OwnershipRow | undefined {
  return ndb
    .prepare(
      'SELECT id, attachment_id, owner_type, owner_id, position FROM attachment_owners_v WHERE attachment_id = ? AND owner_type = ? AND owner_id = ? LIMIT 1',
    )
    .get(attachmentId, ownerType, ownerId) as OwnershipRow | undefined;
}

/**
 * Публичная проверка «вложение живо принадлежит объекту» — для валидаций
 * иконки мысли и обложки публикации (0.12.1, задача 7678876a): владелец, а не
 * колонки `attachments`.
 */
export function hasOwnership(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
): boolean {
  return liveOwnership(ndb, attachmentId, ownerType, ownerId) !== undefined;
}

/** Живые владения вложения в текущем слое, в порядке отображения. */
function listLiveOwners(ndb: NetworkDb, attachmentId: string): OwnershipRow[] {
  return ndb
    .prepare(
      'SELECT id, attachment_id, owner_type, owner_id, position FROM attachment_owners_v WHERE attachment_id = ? ORDER BY position ASC, created_at ASC, id ASC',
    )
    .all(attachmentId) as OwnershipRow[];
}

/**
 * Первичный владелец для DTO `owner_type/owner_id` (переходный период до
 * редизайна DTO, задачи 478f8c1f/f77382ba): владение с наименьшим `position`,
 * при равенстве — ранее созданное. Нет владений — `undefined` (тогда берутся
 * зеркальные колонки строки).
 */
function primaryOwnership(
  ndb: NetworkDb,
  attachmentId: string,
): { owner_type: AttachmentOwnerType; owner_id: string; position: number } | undefined {
  const row = ndb
    .prepare(
      'SELECT owner_type, owner_id, position FROM attachment_owners_v WHERE attachment_id = ? ORDER BY position ASC, created_at ASC, id ASC LIMIT 1',
    )
    .get(attachmentId) as { owner_type: string; owner_id: string; position: number } | undefined;
  if (row === undefined) return undefined;
  return { owner_type: row.owner_type as AttachmentOwnerType, owner_id: row.owner_id, position: row.position };
}

/**
 * Есть ли у вложения ХОТЬ ОДНО живое владение в РАБОЧЕМ (не служебном) слое
 * (13-layers.md §5.3). Физический файл один на все слои: он удаляется только
 * когда живых владений не осталось нигде. Служебные (резервные) слои —
 * технические копии для отката слияния — не считаются (ошибка 1d0620a8,
 * holding-layers.ts §8.2): своих живых правок в них нет. Синхронно с
 * twin-функцией merge-service.
 */
export function hasLiveOwnershipAnywhere(ndb: NetworkDb, attachmentId: string): boolean {
  // layers:physical-read — судьба файла решается по строкам всех РАБОЧИХ слоёв.
  const row = ndb
    .prepare(
      `SELECT 1 FROM attachment_owners o -- layers:physical-read
         JOIN layers l ON l.id = o.layer_id AND l.is_service = 0
        WHERE o.attachment_id = ? AND o.deleted = 0
        LIMIT 1`,
    )
    .get(attachmentId);
  return row !== undefined;
}

/** Наименьшая свободная позиция в конце списка владельца (append). */
function nextOwnerPosition(ndb: NetworkDb, ownerType: AttachmentOwnerType, ownerId: string): number {
  const row = ndb
    .prepare(
      'SELECT COALESCE(MAX(position), -1) AS m FROM attachment_owners_v WHERE owner_type = ? AND owner_id = ?',
    )
    .get(ownerType, ownerId) as { m: number };
  return row.m + 1;
}

/**
 * Таблица ветвимого объекта-владельца (`thoughts`/`links`/`publications`).
 * Один источник соответствия для записи владения и разового ремонта теней
 * (ошибка 30817bd2).
 */
export function attachmentOwnerShadowTable(
  ownerType: AttachmentOwnerType,
): 'thoughts' | 'links' | 'publications' {
  return ownerType === 'thought' ? 'thoughts' : ownerType === 'link' ? 'links' : 'publications';
}

/**
 * Материализовать тень владельца в текущем слое (§5.1) — приём тот же, что у
 * создания комментария (`touchOwnerActivity` в `comment-service.ts`). Владение
 * вложением — зависимость владельца, видимая из слоя, поэтому строка слоя
 * обязана держать и сам объект: иначе родитель не видит держателя, смена
 * концов ребра в родителе (`listLinkChildHoldingLayers`) проходит под живым
 * вложением, а merge оставляет вложение на мёртвом id (ошибка f9e2a5ec). В
 * основе — no-op: строка владельца уже лежит в текущем слое.
 *
 * Возвращает `false`, когда владельца не видно из цепочки текущего слоя
 * (удалён в предке или живёт в чужой ветке) — разовый ремонт теней
 * (ошибка 30817bd2) такие владения не материализует.
 */
export function materializeOwnerShadow(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
): boolean {
  return materializeShadow(ndb, attachmentOwnerShadowTable(ownerType), ownerId);
}

/**
 * Вставить строку владения в текущем слое. Если в этом слое УЖЕ есть строка
 * владения той же пары `(вложение, тип, объект)` — она переиспользуется:
 * живая (idempotent-путь уже отсёк этот случай выше) либо НАДГРОБНАЯ
 * (`deleted = 1`) — последняя ВОСКРЕШАЕТСЯ, а не вставляется заново. Физическая
 * строка надгробия остаётся после `removeOwner` в слое, а UNIQUE-индекс
 * `attachment_owners (attachment_id, owner_type, owner_id, layer_id)` не
 * учитывает `deleted` — прямой INSERT падал бы с `UNIQUE constraint failed`
 * (требование 9ff3accb: владение идемпотентно; сценарий «снять вложение и
 * вернуть ту же картинку»).
 */
function insertOwnership(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  position: number,
  actorUserId: string,
): string {
  // Живое владение в слое держит и тень владельца — единая точка всех записей
  // владения (`createAttachmentResult`, `reuseAttachmentRow`, `addOwners`).
  materializeOwnerShadow(ndb, ownerType, ownerId);
  // layers:physical-read — ищем и живую, и надгробную строку в целевом слое.
  const existing = ndb
    .prepare(
      `SELECT id, deleted FROM attachment_owners -- layers:physical-read
        WHERE attachment_id = ? AND owner_type = ? AND owner_id = ? AND layer_id = ? LIMIT 1`,
    )
    .get(attachmentId, ownerType, ownerId, ndb.layerId) as
    | { id: string; deleted: number }
    | undefined;
  if (existing !== undefined) {
    if (existing.deleted !== 0) {
      // Воскрешение надгробия владения (§5.2): строка слоя снова жива.
      ndb
        .prepare(
          'UPDATE attachment_owners SET deleted = 0, position = ? WHERE id = ? AND layer_id = ?',
        )
        .run(position, existing.id, ndb.layerId);
    }
    return existing.id;
  }
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO attachment_owners
         (id, layer_id, deleted, base_version, attachment_id, owner_type, owner_id,
          position, created_at, created_by)
       VALUES (?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, ndb.layerId, attachmentId, ownerType, ownerId, position, now, actorUserId);
  return id;
}

/**
 * Перенести ВИДИМЫЕ владения объекта на другой логический id в текущем слое
 * (S14, требование `b2eefbfb`, ревизия 14.12.2026: смена концов ребра —
 * надгробие старой строки и вставка под новым `id`, зависимости переезжают за
 * новым `id`).
 *
 * Источник истины о владении — `attachment_owners` (ADR 9f90b010), поэтому
 * меняется `owner_id` ТОЙ ЖЕ строки слоя: строка предка сначала
 * материализуется, новых логических строк и новых `id` нет. Legacy-зеркало
 * `attachments.owner_type/owner_id` (переходный период — его читают merge,
 * owner-cleanup, импорт/экспорт и клиентский DTO) обновляется для вложений,
 * чьё зеркало указывает на прежнего владельца: материализуется строка
 * вложения, `owner_id` зеркала переводится на новый. Файлы не трогаются —
 * вложение общее для слоёв (§5.3).
 *
 * Возвращает id вложений, чьи владения переехали (для диагностики).
 */
export function repointAttachmentOwnersInLayer(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  fromOwnerId: string,
  toOwnerId: string,
): string[] {
  const moved: string[] = [];
  const ownerships = ndb
    .prepare(
      'SELECT id, attachment_id FROM attachment_owners_v WHERE owner_type = ? AND owner_id = ?',
    )
    .all(ownerType, fromOwnerId) as Array<{ id: string; attachment_id: string }>;
  for (const ownership of ownerships) {
    materializeShadow(ndb, 'attachment_owners', ownership.id);
    ndb
      .prepare('UPDATE attachment_owners SET owner_id = ? WHERE id = ? AND layer_id = ?')
      .run(toOwnerId, ownership.id, ndb.layerId);
    moved.push(ownership.attachment_id);
  }
  const mirrored = ndb
    .prepare('SELECT id FROM attachments_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, fromOwnerId) as { id: string }[];
  for (const attachment of mirrored) {
    materializeShadow(ndb, 'attachments', attachment.id);
    ndb
      .prepare('UPDATE attachments SET owner_id = ? WHERE id = ? AND layer_id = ?')
      .run(toOwnerId, attachment.id, ndb.layerId);
  }
  return moved;
}

/** Проверить существование нескольких владельцев одного типа (422 — первый отсутствующий). */
function ensureOwnersExist(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerIds: readonly string[],
): void {
  const table =
    ownerType === 'thought' ? 'thoughts_v' : ownerType === 'link' ? 'links_v' : 'publications_v';
  const placeholders = ownerIds.map(() => '?').join(', ');
  const existing = new Set(
    (
      ndb.prepare(`SELECT id FROM ${table} WHERE id IN (${placeholders})`).all(...ownerIds) as {
        id: string;
      }[]
    ).map((r) => r.id),
  );
  for (const id of ownerIds) {
    if (!existing.has(id)) {
      throw new EtnError('VALIDATION_ERROR', `${ownerType} ${id} not found`, {
        field: 'owner_ids',
        missing: id,
      });
    }
  }
}

/** Батч-титулы владельцев для OwnerRef (мысль/публикация; у связи названия нет). */
function resolveOwnerRefs(ndb: NetworkDb, refs: readonly { owner_type: AttachmentOwnerType; owner_id: string }[]): AttachmentOwnerRef[] {
  const thoughtIds = refs.filter((r) => r.owner_type === 'thought').map((r) => r.owner_id);
  const publicationIds = refs.filter((r) => r.owner_type === 'publication').map((r) => r.owner_id);
  const thoughtTitles = resolveOwnerTitles(ndb, thoughtIds, 'thoughts_v');
  const publicationTitles = resolveOwnerTitles(ndb, publicationIds, 'publications_v');
  return refs.map((r) => ({
    owner_type: r.owner_type,
    owner_id: r.owner_id,
    title:
      r.owner_type === 'thought'
        ? (thoughtTitles.get(r.owner_id) ?? null)
        : r.owner_type === 'publication'
          ? (publicationTitles.get(r.owner_id) ?? null)
          : null,
  }));
}

/**
 * Добавить одного или нескольких владельцев существующему вложению
 * (`POST /attachments/{id}/owners` и вырождённый `POST …/copy`; 0.12.1, задачи
 * 6ba247cc/45903e1d, ADR 9f90b010).
 *
 * Идемпотентно: живое владение (вложение, объект) — no-op и попадает в
 * `skipped`. `added` — в порядке переданных `ownerIds`.
 *
 * Throws `NOT_FOUND` (404) — вложение не найдено; `VALIDATION_ERROR` (422) —
 * неверный `owner_type` или хотя бы один несуществующий владелец.
 */
export function addOwners(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerIds: readonly string[],
  actorUserId: string,
): AttachmentOwnerChangeResult {
  const ot = validateOwnerType(ownerType);
  const ids = Array.from(new Set(ownerIds));
  if (ids.length === 0) return { added: [], skipped: [] };
  return ndb.transaction(() => {
    enforceAttachmentLocks(ndb, attachmentId, actorUserId, ids.map((owner_id) => ({ owner_type: ot, owner_id })));
    getAttachmentOrThrow(ndb, attachmentId);
    ensureOwnersExist(ndb, ot, ids);
    const added: { owner_type: AttachmentOwnerType; owner_id: string }[] = [];
    const skipped: { owner_type: AttachmentOwnerType; owner_id: string }[] = [];
    for (const ownerId of ids) {
      if (liveOwnership(ndb, attachmentId, ot, ownerId) !== undefined) {
        skipped.push({ owner_type: ot, owner_id: ownerId });
        continue;
      }
      insertOwnership(
        ndb,
        attachmentId,
        ot,
        ownerId,
        nextOwnerPosition(ndb, ot, ownerId),
        actorUserId,
      );
      added.push({ owner_type: ot, owner_id: ownerId });
    }
    return { added: resolveOwnerRefs(ndb, added), skipped: resolveOwnerRefs(ndb, skipped) };
  });
}

/**
 * Снять владение пары (вложение, объект) — `DELETE /attachments/{id}/owners`
 * (0.12.1, задача 4924d61e, требование 6b524569).
 *
 * Защиты (серверная часть требования; текстовый скан — точка расширения задачи
 * 87c455db, сейчас не реализован, т.к. текстовых использований ещё нет):
 *   * `409 ATTACHMENT_OWNER_IS_ICON` — объект использует вложение как свою
 *     иконку (мысль) или обложку (публикация).
 *
 * Идемпотентность наружу: нет живого владения — `NOT_FOUND` (404). После снятия
 * последнего живого владельца ВО ВСЕХ слоях вложение и его серверный файл
 * удаляются: `attachment_deleted: true`. В слое физический файл не трогается
 * (13-layers.md §5.3) — ставится надгробие владения и (при исчезновении всех
 * владений) строки вложения.
 */
export function removeOwner(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  // Точка подтверждения предупреждения о текстах (87c455db) — пока не используется.
  _confirm = false,
  actorUserId: string | null = null,
): AttachmentOwnerRemoveResult {
  const ot = validateOwnerType(ownerType);
  return ndb.transaction(() => {
    enforceAttachmentLocks(ndb, attachmentId, actorUserId, [{ owner_type: ot, owner_id: ownerId }]);
    const current = getAttachmentOrThrow(ndb, attachmentId);
    const ownership = liveOwnership(ndb, attachmentId, ot, ownerId);
    if (ownership === undefined) {
      throw new EtnError('NOT_FOUND', `ownership of ${ownerType} ${ownerId} not found`, {
        entity: 'attachment_owner',
        attachment_id: attachmentId,
        owner_type: ownerType,
        owner_id: ownerId,
      });
    }
    // Запрет: объект сам использует вложение как свою иконку/обложку.
    if (ot === 'thought') {
      const icon = ndb
        .prepare('SELECT 1 FROM thoughts_v WHERE id = ? AND icon_attachment_id = ? LIMIT 1')
        .get(ownerId, attachmentId);
      if (icon !== undefined) {
        throw new EtnError(
          'VALIDATION_ERROR',
          "the object uses the attachment as its icon — detaching ownership is forbidden",
          { code: 'ATTACHMENT_OWNER_IS_ICON', status: 409, field: 'owner_id' },
        );
      }
    } else if (ot === 'publication') {
      const cover = ndb
        .prepare('SELECT 1 FROM publications_v WHERE id = ? AND cover_attachment_id = ? LIMIT 1')
        .get(ownerId, attachmentId);
      if (cover !== undefined) {
        throw new EtnError(
          'VALIDATION_ERROR',
          "the object uses the attachment as its cover — detaching ownership is forbidden",
          { code: 'ATTACHMENT_OWNER_IS_ICON', status: 409, field: 'owner_id' },
        );
      }
    }
    // TODO(87c455db): скан текстов комментариев объекта на `etnimg://attachment/<id>`
    // → `409 ATTACHMENT_OWNER_IN_TEXT` без confirm (точка расширения).

    if (!isBaseContext(ndb)) {
      // Слой: надгробие владения; файл не трогаем.
      materializeTombstone(ndb, 'attachment_owners', ownership.id);
      if (!hasLiveOwnershipAnywhere(ndb, attachmentId)) {
        materializeTombstone(ndb, 'attachments', attachmentId);
      }
      return { removed: true, attachment_deleted: false };
    }

    ndb.prepare('DELETE FROM attachment_owners WHERE id = ?').run(ownership.id); // layers:physical-write — базовая ветка слоёного удаления
    if (hasLiveOwnershipAnywhere(ndb, attachmentId)) {
      return { removed: true, attachment_deleted: false };
    }
    // Последнее живое владение в сети ушло — удаляем строку вложения и файл.
    // layers:physical-read — живая иконка в любом слое удерживает файл (L16).
    const iconBacksFile =
      current.kind === 'file' &&
      ndb
        .prepare(
          'SELECT 1 FROM thoughts WHERE icon_attachment_id = ? AND deleted = 0 LIMIT 1', // layers:physical-read
        )
        .get(attachmentId) !== undefined;
    ndb.prepare('DELETE FROM attachments WHERE id = ?').run(attachmentId); // layers:physical-write — базовая ветка слоёного удаления
    ndb
      .prepare('UPDATE thoughts SET icon_attachment_id = NULL WHERE icon_attachment_id = ?') // layers:physical-write — базовая ветка слоёного удаления
      .run(attachmentId);
    ndb
      .prepare('UPDATE publications SET cover_attachment_id = NULL WHERE cover_attachment_id = ?') // layers:physical-write — базовая ветка слоёного удаления
      .run(attachmentId);
    const keepFile =
      iconBacksFile ||
      (current.kind === 'file' &&
        current.file_path !== null &&
        storedFileInUse(ndb, path.resolve(current.file_path)));
    if (!keepFile) removeStoredFile(ndb, current.kind, current.file_path);
    return { removed: true, attachment_deleted: true };
  });
}


/** Return an attachment by id, or `null` when absent. */
export function getAttachment(ndb: NetworkDb, id: string): Attachment | null {
  const row = ndb.prepare('SELECT * FROM attachments_v WHERE id = ? LIMIT 1').get(id) as
    | AttachmentRow
    | undefined;
  if (row === undefined) return null;
  // Владелец в DTO берётся из владений (первичный), колонки строки — лишь
  // резерв для переходного периода (см. блок «Ownership»).
  const attachment = rowToAttachment(row, primaryOwnership(ndb, id));
  withOwnershipAggregates(ndb, [attachment]);
  return attachment;
}

/** Return an attachment or throw `NOT_FOUND` (404). */
function getAttachmentOrThrow(ndb: NetworkDb, id: string): Attachment {
  const a = getAttachment(ndb, id);
  if (!a) {
    throw new EtnError('NOT_FOUND', `attachment ${id} not found`, { entity: 'attachment', id });
  }
  return a;
}

/**
 * List attachments attached to an owner (docs/03-server-api.md §11; 0.12.1, ADR
 * `9f90b010`): вложения-владения объекта, порядок — `attachment_owners.position`
 * (у каждого владельца свой порядок), при равенстве — по времени создания.
 */
export function listAttachments(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
): Attachment[] {
  validateOwnerType(ownerType);
  const rows = ndb
    .prepare(
      `SELECT a.*, o.position AS owner_position FROM attachment_owners_v o
         JOIN attachments_v a ON a.id = o.attachment_id
        WHERE o.owner_type = ? AND o.owner_id = ?
        ORDER BY o.position ASC, a.created_at ASC`,
    )
    .all(ownerType, ownerId) as (AttachmentRow & { owner_position: number })[];
  const override = { owner_type: ownerType, owner_id: ownerId };
  const list = rows.map((row) => rowToAttachment(row, { ...override, position: row.owner_position }));
  // Список запрошен для конкретного объекта — все его строки принадлежат ему.
  for (const a of withOwnershipAggregates(ndb, list)) a.owned_by_current = true;
  return list;
}

/** Порядок групп владельцев в ответе «использование вложения». */
const OWNER_TYPE_RANK: Record<AttachmentOwnerType, number> = {
  thought: 0,
  publication: 1,
  link: 2,
};

/** Батч-резолв названий владельцев из `thoughts_v`/`publications_v`. */
function resolveOwnerTitles(
  ndb: NetworkDb,
  ids: readonly string[],
  table: 'thoughts_v' | 'publications_v',
): Map<string, string> {
  if (ids.length === 0) return new Map();
  const placeholders = ids.map(() => '?').join(', ');
  const rows = ndb
    .prepare(`SELECT id, title FROM ${table} WHERE id IN (${placeholders})`)
    .all(...ids) as { id: string; title: string }[];
  return new Map(rows.map((r) => [r.id, r.title]));
}

/**
 * Батч-агрегаты владения для DTO (0.12.1, задача 478f8c1f, сущность 109be255):
 * по списку id вложений одним запросом собирает живых владельцев каждого и
 * резолвит их названия. Возвращает `attachment_id → AttachmentOwnerRef[]`.
 */
function ownersByAttachment(
  ndb: NetworkDb,
  ids: readonly string[],
): Map<string, AttachmentOwnerRef[]> {
  const out = new Map<string, AttachmentOwnerRef[]>();
  if (ids.length === 0) return out;
  const placeholders = ids.map(() => '?').join(', ');
  const rows = ndb
    .prepare(
      `SELECT attachment_id, owner_type, owner_id FROM attachment_owners_v
        WHERE attachment_id IN (${placeholders})
        ORDER BY position ASC, created_at ASC, id ASC`,
    )
    .all(...ids) as { attachment_id: string; owner_type: string; owner_id: string }[];
  const spans: { attachment_id: string; len: number }[] = [];
  const flat: { owner_type: AttachmentOwnerType; owner_id: string }[] = [];
  for (const r of rows) {
    flat.push({ owner_type: r.owner_type as AttachmentOwnerType, owner_id: r.owner_id });
    const last = spans[spans.length - 1];
    if (last !== undefined && last.attachment_id === r.attachment_id) last.len += 1;
    else spans.push({ attachment_id: r.attachment_id, len: 1 });
  }
  // Названия владельцев резолвятся ОДНИМ батчем на весь набор, затем режутся
  // по спанам — иначе был бы запрос на вложение.
  const refs = resolveOwnerRefs(ndb, flat);
  let cursor = 0;
  for (const span of spans) {
    out.set(span.attachment_id, refs.slice(cursor, cursor + span.len));
    cursor += span.len;
  }
  return out;
}

/**
 * Дополнить вложения агрегатами владения (0.12.1, задача 478f8c1f, сущность
 * 109be255): `owners`, `owner_count` и — где есть контекст владельца —
 * `owned_by_current`. Мутирует переданные объекты и возвращает их же.
 */
function withOwnershipAggregates(ndb: NetworkDb, attachments: Attachment[]): Attachment[] {
  if (attachments.length === 0) return attachments;
  const owners = ownersByAttachment(
    ndb,
    attachments.map((a) => a.id),
  );
  for (const a of attachments) {
    const refs = owners.get(a.id) ?? [];
    a.owners = refs;
    a.owner_count = refs.length;
  }
  return attachments;
}

/**
 * Использование вложения (0.11.1, задача 46cf4bcb; 0.12.1, задача f3203ce4):
 * владельцы ЭТОГО вложения и его фактические использования — иконки мыслей,
 * обложки публикаций и (точка расширения 87c455db) вхождения в тексты.
 *
 * Источник владельцев — строки владений `attachment_owners` этого вложения
 * (дедупликация по `content_hash` гарантирует, что один файл = одна строка
 * вложения). Названия мыслей и публикаций подставляются из `*_v`; у связи
 * названия нет (`title: null`). Порядок детерминирован.
 *
 * Throws `NOT_FOUND` (404), если строка вложения не видна в текущем слое.
 */
export function listAttachmentUsage(ndb: NetworkDb, attachmentId: string): AttachmentUsage {
  const source = getAttachmentOrThrow(ndb, attachmentId);
  const refs = listLiveOwners(ndb, attachmentId).map((o) => ({
    owner_type: o.owner_type as AttachmentOwnerType,
    owner_id: o.owner_id,
  }));
  const owners: AttachmentOwnerRef[] = resolveOwnerRefs(ndb, refs).sort(
    (a, b) =>
      OWNER_TYPE_RANK[a.owner_type] - OWNER_TYPE_RANK[b.owner_type] ||
      (a.owner_id < b.owner_id ? -1 : a.owner_id > b.owner_id ? 1 : 0),
  );
  // Фактические использования: иконки мыслей и обложки публикаций, ссылающиеся
  // на это вложение. Текстовые вхождения (usage: 'text') пока не собираются —
  // точка расширения задачи 87c455db (картинки по id в комментариях).
  const usages: AttachmentUsageRef[] = [];
  const iconOwners = ndb
    .prepare('SELECT id AS owner_id, title FROM thoughts_v WHERE icon_attachment_id = ? ORDER BY id ASC')
    .all(attachmentId) as { owner_id: string; title: string }[];
  for (const row of iconOwners) {
    usages.push({ usage: 'icon', owner_type: 'thought', owner_id: row.owner_id, title: row.title });
  }
  const coverOwners = ndb
    .prepare(
      'SELECT id AS owner_id, title FROM publications_v WHERE cover_attachment_id = ? ORDER BY id ASC',
    )
    .all(attachmentId) as { owner_id: string; title: string }[];
  for (const row of coverOwners) {
    usages.push({
      usage: 'cover',
      owner_type: 'publication',
      owner_id: row.owner_id,
      title: row.title,
    });
  }
  return { attachment_id: source.id, owners, usages };
}

/**
 * Create an attachment (docs/03-server-api.md §11).
 *
 * Throws:
 *   * `VALIDATION_ERROR` (422) for an invalid kind/owner or when the required
 *     location field (`url` for `kind='url'`, `file_path` for `kind='file'`) is
 *     missing;
 *   * `NOT_FOUND` (404) if the owner does not exist.
 *
 * @param actorUserId - user creating the attachment (recorded as created_by).
 */
export function createAttachment(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentInput,
  actorUserId: string,
): Attachment {
  return createAttachmentResult(ndb, ownerType, ownerId, input, actorUserId).attachment;
}

/**
 * Create an attachment and report whether an existing one was REUSED by
 * `content_hash` (дедупликация, ADR `e3a35864`; 0.12.1, задача 7678876a).
 *
 * При совпадении SHA-256 содержимого с уже существующим файловым вложением
 * сети новая строка и копия файла НЕ создаются: текущий объект становится
 * владельцем существующего вложения (`attachment_owners`), `reused: true`.
 * Поиск ведётся по СЫРОЙ таблице `attachments` по ВСЕМ слоям — физические байты
 * не дублируются никогда.
 */
export function createAttachmentResult(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentInput,
  actorUserId: string,
): { attachment: Attachment; reused: boolean; ownership_added: boolean } {
  const ot = validateOwnerType(ownerType);
  const kind = validateKind(input.kind);
  const url = nullable(input.url ?? null);
  const filePath = nullable(input.file_path ?? null);
  if (kind === 'url') {
    if (url === null) {
      throw new EtnError('VALIDATION_ERROR', "kind='url' requires a non-empty url", {
        field: 'url',
      });
    }
  } else if (filePath === null) {
    throw new EtnError('VALIDATION_ERROR', "kind='file' requires a non-empty file_path", {
      field: 'file_path',
    });
  }

  return ndb.transaction(() => {
    enforceAttachmentOwnerLock(ndb, ot, ownerId, actorUserId);
    ensureOwnerExists(ndb, ot, ownerId);
    // Хэш — только для файла, реально читаемого сервером (загрузка/серверный
    // путь); клиентские локальные пути и URL дедупликации не подлежат.
    const hash =
      kind === 'file' && filePath !== null && isResolvableFile(filePath)
        ? fileContentHash(ndb, filePath)
        : null;
    if (hash !== null) {
      const reusedId = findReusableByHash(ndb, hash);
      if (reusedId !== null) {
        enforceLock(ndb, 'attachment', reusedId, actorUserId);
        // Переиспользование строки из ЛЮБОГО слоя (ADR e3a35864): строку и файл
        // не создаём; если строка вне цепочки текущего контекста — материализуем
        // её в текущий слой, затем пишем владение.
        const position = typeof input.position === 'number' ? Math.trunc(input.position) : nextOwnerPosition(ndb, ot, ownerId);
        const reused = reuseAttachmentRow(ndb, reusedId, ot, ownerId, position, actorUserId);
        if (reused !== null) {
          return {
            attachment: reused.attachment,
            reused: true,
            ownership_added: reused.ownership_added,
          };
        }
      }
    }
    const id = randomUUID();
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const position =
      typeof input.position === 'number' ? Math.trunc(input.position) : nextOwnerPosition(ndb, ot, ownerId);
    ndb
      .prepare(
        `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, file_path,
                                  content_hash, file_size, mime_type, title, description, position,
                                  created_at, created_by, updated_by,
                                  created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        ot,
        ownerId,
        kind,
        kind === 'url' ? url : null,
        kind === 'file' ? filePath : null,
        hash,
        input.file_size ?? null,
        nullable(input.mime_type ?? null),
        nullable(input.title ?? null),
        nullable(input.description ?? null),
        position,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
    insertOwnership(ndb, id, ot, ownerId, position, actorUserId);
    // Новая строка — владение создано вместе с ней.
    return { attachment: getAttachmentOrThrow(ndb, id), reused: false, ownership_added: true };
  });
}

/**
 * Id вложения с тем же хэшем файла, уже существующего в сети — по СЫРОЙ таблице
 * `attachments` ПО ВСЕМ слоям (ADR `e3a35864`). Переиспользуются только ЖИВЫЕ
 * строки (`deleted = 0`): надгробие в слое — «слой тоже удалил это вложение»,
 * воскрешать его нельзя (иначе повторная загрузка тех же байт дала бы
 * невидимое reused-вложение).
 *
 * Защитная проверка границы (ошибка fb21b6ba): кандидат переиспользуется,
 * только если его `file_path` — реальный файл внутри каталога вложений сети.
 * Внешний путь не участвует в дедупликации даже с оставшимся `content_hash`
 * (старая 050 на уже смигрированной БД, ручная/битая строка): иначе загрузка
 * тех же байт вернула бы `reused` со строкой, чей файл сервер не хранит.
 */
function findReusableByHash(ndb: NetworkDb, hash: string): string | null {
  // layers:physical-read — дедупликация ищет по всем слоям: байты не дублируются.
  const rows = ndb
    .prepare(
      "SELECT id, file_path FROM attachments WHERE kind = 'file' AND content_hash = ? AND deleted = 0 ORDER BY pk", // layers:physical-read
    )
    .all(hash) as Array<{ id: string; file_path: string | null }>;
  for (const row of rows) {
    if (row.file_path !== null && isServerStoredAttachmentPath(ndb, row.file_path)) {
      return row.id;
    }
  }
  return null;
}

/**
 * Переиспользовать найденную по хэшу строку вложения в текущем слое (ADR
 * `e3a35864`): если строка физически лежит ВНЕ цепочки текущего контекста,
 * материализуем её в текущий слой (тот же id, теневая копия метаданных без
 * копии байт) — иначе владение осталось бы висячим; затем добавляем владение.
 * Возвращает вложение (видимое в текущем слое) либо `null`, если материализовать
 * не удалось (нет живой сырой строки) — тогда вызывающий создаёт новую.
 */
function reuseAttachmentRow(
  ndb: NetworkDb,
  attachmentId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  position: number,
  actorUserId: string,
): { attachment: Attachment; ownership_added: boolean } | null {
  if (getAttachment(ndb, attachmentId) === null) {
    if (!materializeShadowFromAnyLayer(ndb, 'attachments', attachmentId)) return null;
  }
  let ownershipAdded = false;
  if (liveOwnership(ndb, attachmentId, ownerType, ownerId) === undefined) {
    insertOwnership(ndb, attachmentId, ownerType, ownerId, position, actorUserId);
    ownershipAdded = true;
  }
  const attachment = getAttachment(ndb, attachmentId);
  return attachment === null ? null : { attachment, ownership_added: ownershipAdded };
}

/**
 * Максимальный декодированный размер загружаемого файла вложения, 10 МиБ.
 * Объявлен в `@etn/shared`: тот же потолок читает миграционный хелпер
 * `etn_file_sha256` при обратном заполнении `attachments.content_hash`
 * (ошибка e536f35c). Реэкспорт сохраняет прежнюю точку импорта для домена,
 * маршрутов и тестов.
 */
export { ATTACHMENT_FILE_MAX_BYTES };

/** Extension by MIME type (for naming stored upload files). */
const UPLOAD_MIME_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/bmp': 'bmp',
  'image/svg+xml': 'svg',
  'text/plain': 'txt',
  'text/markdown': 'md',
  'text/html': 'html',
  'text/csv': 'csv',
  'application/json': 'json',
  'application/pdf': 'pdf',
};

/** Sanitizes a title into a safe file-name base (no path separators). */
function safeNameBase(title: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 60);
}

/**
 * Store an uploaded file and attach it (docs/03-server-api.md §11).
 *
 * The payload (base64) is decoded and written under the network's
 * `attachments/` directory — the same directory that hosts `data.db` — so the
 * stored copy lives and is backed up together with the database. The created
 * attachment is `kind='file'` with `file_path` pointing at the stored copy.
 *
 * Throws:
 *   * `VALIDATION_ERROR` (422) for a bad base64 payload, unknown/oversized
 *     content or a missing mime_type;
 *   * `NOT_FOUND` (404) if the owner does not exist.
 */
export function createAttachmentFile(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentFileInput,
  actorUserId: string,
): Attachment {
  return createAttachmentFileResult(ndb, ownerType, ownerId, input, actorUserId).attachment;
}

/**
 * {@link createAttachmentFile} с признаком переиспользования (ADR `e3a35864`):
 * если файл с тем же SHA-256 уже есть в сети, копия и строка не создаются —
 * текущий объект становится владельцем существующего вложения (`reused: true`).
 */
export function createAttachmentFileResult(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentFileInput,
  actorUserId: string,
): { attachment: Attachment; reused: boolean; ownership_added: boolean } {
  const ot = validateOwnerType(ownerType);
  const mime = input.mime_type.trim().toLowerCase();
  if (mime === '') {
    throw new EtnError('VALIDATION_ERROR', 'mime_type is required', { field: 'mime_type' });
  }
  const b64 = input.data_base64.replace(/^data:[^,]*,/, '').trim();
  if (b64 === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
    throw new EtnError('VALIDATION_ERROR', 'data_base64 must be base64 content', {
      field: 'data_base64',
    });
  }
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes <= 0 || bytes > ATTACHMENT_FILE_MAX_BYTES) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `file exceeds the ${ATTACHMENT_FILE_MAX_BYTES} byte limit (${bytes})`,
      { field: 'data_base64', limit: ATTACHMENT_FILE_MAX_BYTES },
    );
  }
  const buffer = Buffer.from(b64, 'base64');
  if (buffer.length !== bytes) {
    throw new EtnError('VALIDATION_ERROR', 'data_base64 is not valid base64', {
      field: 'data_base64',
    });
  }

  // Ensure the owner exists before touching the filesystem.
  ensureOwnerExists(ndb, ot, ownerId);
  enforceAttachmentOwnerLock(ndb, ot, ownerId, actorUserId);

  const dir = path.join(path.dirname(ndb.dbPath), 'attachments');
  if (!isBoundaryDirInsideDataDir(dir, ndb.dataDir)) {
    throw new EtnError('FORBIDDEN', 'The attachment file must be inside the server attachments directory.', {
      field: 'file_path',
      reason: 'not_server_stored',
    });
  }

  // Дедупликация по хэшу содержимого (ADR e3a35864): совпало — не пишем файл и
  // не создаём строку, лишь добавляем владение существующему вложению. Строка
  // ищется по СЫРОЙ таблице во ВСЕХ живых слоях; если она вне цепочки текущего
  // контекста — материализуется в текущий слой.
  const hash = sha256Hex(buffer);
  const reusedId = findReusableByHash(ndb, hash);
  if (reusedId !== null) {
    enforceLock(ndb, 'attachment', reusedId, actorUserId);
    const reused = ndb.transaction(() =>
      reuseAttachmentRow(ndb, reusedId, ot, ownerId, nextOwnerPosition(ndb, ot, ownerId), actorUserId),
    );
    if (reused !== null) {
      return {
        attachment: reused.attachment,
        reused: true,
        ownership_added: reused.ownership_added,
      };
    }
  }

  mkdirSync(dir, { recursive: true });
  const ext = UPLOAD_MIME_EXT[mime] ?? (mime.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/g, '');
  const stamp = new Date();
  const pad = (n: number): string => String(n).padStart(2, '0');
  const base = safeNameBase(nullable(input.title ?? null) ?? 'file');
  const name = `${base === '' ? 'file' : base}-${stamp.getFullYear()}${pad(stamp.getMonth() + 1)}${pad(stamp.getDate())}-${pad(stamp.getHours())}${pad(stamp.getMinutes())}${pad(stamp.getSeconds())}-${randomUUID().slice(0, 4)}.${ext}`;
  const filePath = path.join(dir, name);
  writeFileSync(filePath, buffer);
  // Файл — нетранзакционный эффект попытки записи: откат SQLite его не видит.
  // Если транзакция не состоялась (в том числе попытка будет повторена при
  // SQLITE_BUSY), ядро записи удалит файл — строка о нём не появится.
  registerWriteRollback(ndb, () => {
    rmSync(filePath, { force: true });
  });

  return createAttachmentResult(
    ndb,
    ot,
    ownerId,
    {
      kind: 'file',
      file_path: filePath,
      file_size: buffer.length,
      mime_type: mime,
      title: nullable(input.title ?? null),
    },
    actorUserId,
  );
}

/**
 * `true`, если путь существует и указывает на обычный файл. Каталог (и любой
 * не-файл) здесь отвергается так же, как несуществующий путь — ошибка 6a95ba12.
 */
function isResolvableFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

/**
 * Single attachment-creation entry point for the REST/MCP facades (задача
 * 75c75a2f): ordinary metadata-only creation, or an inline file upload when
 * `data_base64` carries a payload. Both branches delegate to the existing
 * domain primitives ({@link createAttachment} / {@link createAttachmentFile}),
 * so no file-writing logic lives in the facades (ADR 8c93f03a).
 *
 * Throws `VALIDATION_ERROR` (422) when `data_base64` is combined with `kind`
 * other than `'file'` or with fields that only describe a metadata attachment,
 * when a `kind='file'` `file_path` does not resolve on the server or resolves
 * to something other than a regular file — a directory included (ошибки
 * 5fcb8307/6a95ba12: файл должен быть доступен серверу; клиентский файл
 * передаётся через `data_base64`), plus every error of the underlying
 * primitive (bad base64, oversize, missing `mime_type`); `NOT_FOUND` (404)
 * when the owner does not exist.
 */
export function createAttachmentFromInput(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentCreateInput,
  actorUserId: string,
): Attachment {
  return createAttachmentFromInputResult(ndb, ownerType, ownerId, input, actorUserId).attachment;
}

/**
 * {@link createAttachmentFromInput} с признаком переиспользования (0.12.1,
 * задача f77382ba): при дедупликации файла по хэшу (ADR `e3a35864`) строка не
 * создаётся — к существующему вложению добавляется владелец, `reused: true`.
 * Фасадам это нужно, чтобы вместо `attachment.created` (ложного «создано»)
 * эмитить `attachment.owner.added` для нового владения.
 */
export function createAttachmentFromInputResult(
  ndb: NetworkDb,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  input: AttachmentCreateInput,
  actorUserId: string,
): { attachment: Attachment; reused: boolean; ownership_added: boolean } {
  const hasData =
    input.data_base64 !== undefined &&
    input.data_base64 !== null &&
    input.data_base64.trim() !== '';
  if (!hasData) {
    // Ошибка 5fcb8307: `file_path` — путь в файловой системе СЕРВЕРА. Этот
    // диспетчер обслуживает обе точки входа — внешние MCP-вызовы
    // (`etn.ops attachments.add` и `attachments[]` в `etn.thoughts.write`) и
    // REST-создание `POST …/attachments` (ошибка 93925275, 0.15.4); агент и
    // клиент работают с удалённым сервером, их локальный путь там не
    // резолвится — раньше вызов молча создавал битое вложение (`mime_type`/
    // `file_size` пусты, файл недоступен, `GET …/content` → 422). Теперь
    // нерезолвящийся путь — явная ошибка вызова; содержимое передаётся
    // `data_base64` ({@link createAttachmentFile}) или multipart-загрузкой.
    // Ошибка 6a95ba12: путь обязан указывать на обычный файл — каталог проходит
    // `existsSync`, поэтому используется `isResolvableFile` (`statSync().isFile()`).
    if (
      input.kind === 'file' &&
      typeof input.file_path === 'string' &&
      input.file_path.trim() !== '' &&
      !isResolvableFile(input.file_path)
    ) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `file_path does not point to a file on the server: ${input.file_path}`,
        {
          field: 'file_path',
          file_path: input.file_path,
          hint:
            'upload the file content (POST …/attachments/file or multipart) or pass a path readable by the server',
        },
      );
    }
    // Метаданный путь тоже дедуплицируется по хэшу читаемого сервером файла
    // (ADR e3a35864): пробрасываем `reused`/`ownership_added` наружу, иначе
    // фасад эмитил бы ложное `attachment.created` (замечание проверки f77382ba).
    return createAttachmentResult(ndb, ownerType, ownerId, input, actorUserId);
  }
  if (input.kind !== 'file') {
    throw new EtnError('VALIDATION_ERROR', "data_base64 requires kind='file'", {
      field: 'kind',
    });
  }
  const conflicts = (['url', 'file_path', 'file_size', 'position', 'description'] as const).filter(
    (field) => input[field] !== undefined && input[field] !== null,
  );
  if (conflicts.length > 0) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `data_base64 cannot be combined with ${conflicts.join('/')}`,
      { fields: conflicts },
    );
  }
  return createAttachmentFileResult(
    ndb,
    ownerType,
    ownerId,
    {
      title: input.title ?? null,
      mime_type: input.mime_type ?? '',
      data_base64: input.data_base64 as string,
    },
    actorUserId,
  );
}

/** Одна отложенная копия файла вложения: источник → назначение (абсолютные пути). */
export interface AttachmentFileCopy {
  source: string;
  dest: string;
}

/**
 * Физически скопировать файлы, отложенные планировщиком
 * ({@link AttachmentFileCopier.pendingCopies}). Best-effort: сбой отдельного
 * файла логируется и не роняет операцию (строка вложения уже создана; недостачу
 * видно в логе). Выполняется на ГЛАВНОМ потоке после коммита — тем же порядком,
 * что события и аудит: при откате транзакции файлы не создаются.
 */
export function copyAttachmentFiles(
  files: readonly AttachmentFileCopy[],
  warn?: (message: string, details?: Record<string, unknown>) => void,
): void {
  for (const { source, dest } of files) {
    try {
      mkdirSync(path.dirname(dest), { recursive: true });
      copyFileSync(source, dest);
    } catch (err) {
      warn?.("attachment: failed to copy the file to the target network", {
        source,
        dest,
        error: String(err),
      });
    }
  }
}

/**
 * Диагностический счётчик созданных {@link AttachmentFileCopier}. Повтор записи
 * создаёт планировщик заново на каждую попытку (`composeThoughtCopyOutcome`),
 * поэтому тесты повтора сверяют прирост: вынос создания из замыкания повтора
 * обязан краснить.
 */
let fileCopierConstructions = 0;

/** Сколько планировщиков `AttachmentFileCopier` создано в этом процессе. */
export function attachmentFileCopierConstructions(): number {
  return fileCopierConstructions;
}

/**
 * Планировщик физического копирования файлов вложений при **межсетевом**
 * копировании (ошибка b83a7d89 «При копировании мысли между мыслесетями
 * теряются вложения»).
 *
 * Файл-источник лежит в каталоге вложений СЕТИ-ИСТОЧНИКА; ссылка на него в
 * сети-получателе не работает — `getAttachmentRawByPath` отдаёт только файлы
 * внутри каталога ТЕКУЩЕЙ (целевой) сети, отсюда HTTP 404 «файл вложения не
 * найден». Поэтому при межсетевом копировании файл физически дублируется в
 * `<target net>/attachments/`, а копия вложения ссылается на дубль. При
 * копировании внутри одной сети файл НЕ дублируется (`file_path` переносится
 * как есть) — единственный экземпляр сохраняется.
 *
 * **Схема имён копий** (в духе импортёра `.etnx`, docs/02 §9.3 п.7, и
 * `createAttachmentFile`): `<stem>-<n><ext>`, где `n` — наименьшее целое ≥ 2,
 * при котором имени ещё нет ни среди зарезервированных в этом батче, ни в
 * каталоге целевой сети. Исходный файл остаётся «версией 1», первая копия —
 * «-2», следующая — «-3» и т.д. Схема детерминирована (зависит только от
 * состояния каталога) и не даёт столкновений.
 *
 * **Отсутствующий исходный файл** (метаданные есть, файла нет) — не ошибка:
 * {@link resolveFilePath} возвращает исходный путь без изменений (метаданные
 * как есть) и зовёт `warn`, чтобы дефект был наблюдаем в логе.
 *
 * **Транзакционность.** `resolveFilePath` только РЕЗЕРВИРУЕТ будущее имя и
 * копит пары «источник → назначение»; физическая запись идёт в {@link commit},
 * который вызывающий выполняет ПОСЛЕ успешной фиксации БД. При откате
 * транзакции файлы ещё не созданы — осиротевших файлов не остаётся, удалять
 * ничего не нужно.
 */
export class AttachmentFileCopier {
  /** sourceResolvedPath → destPath (дедуп: один файл — одна копия на батч). */
  private readonly copied = new Map<string, string>();
  /** Отложенные записи: источник → назначение. */
  private readonly pending: Array<{ source: string; dest: string }> = [];
  /** Имена, уже занятые в этом батче (проверяются до `existsSync`). */
  private readonly reserved = new Set<string>();

  constructor(
    private readonly ndb: NetworkDb,
    /** Абсолютный каталог вложений СЕТИ-ИСТОЧНИКА. */
    private readonly sourceDir: string,
    /** Приёмник нефатальных замечаний (отсутствующий файл, сбой записи). */
    private readonly warn?: (message: string, details?: Record<string, unknown>) => void,
  ) {
    fileCopierConstructions += 1;
  }

  /** Каталог вложений целевой сети (рядом с её `data.db`). */
  private targetDir(): string {
    return path.join(path.dirname(this.ndb.dbPath), 'attachments');
  }

  /**
   * Путь для копии вложения. Копируется только РЕАЛЬНЫЙ файл внутри каталога
   * вложений источника (единое правило {@link resolveStoredAttachmentPathInside}):
   * ссылка или junction из каталога наружу раскрывается и не выносит внешний
   * файл в сеть-получатель (ошибка 378341fd). Файл из каталога источника
   * ставится в очередь на копирование и получает уникальное имя в целевой
   * сети; всё прочее (клиентский локальный путь, отсутствующий файл, ссылка
   * наружу) возвращается как есть.
   */
  resolveFilePath(filePath: string): string {
    if (
      !isBoundaryDirInsideDataDir(this.sourceDir, this.ndb.dataDir) ||
      !isBoundaryDirInsideDataDir(this.targetDir(), this.ndb.dataDir)
    ) {
      this.warn?.(
        'attachment: boundary directory is outside the data directory, the copy was not created',
        { file_path: filePath },
      );
      return filePath;
    }
    const resolvedSource = path.resolve(filePath);
    const resolvedSourceDir = path.resolve(this.sourceDir);
    const cached = this.copied.get(resolvedSource);
    if (cached !== undefined) return cached;
    // Лексическая принадлежность каталогу — только для наблюдаемости (warn для
    // ссылки/отсутствующего файла ВНУТРИ каталога); решение о копировании
    // принимает realpath-помощник ниже.
    const lexicallyInside =
      resolvedSource === resolvedSourceDir ||
      resolvedSource.startsWith(resolvedSourceDir + path.sep);
    const realSource = resolveStoredAttachmentPathInside(this.sourceDir, resolvedSource);
    if (realSource === null) {
      // Ссылка наружу раскрылась за каталог либо файла в серверном месте нет:
      // не копируем. Отказ наблюдаем тем же warn, что и «не найден»;
      // клиентский внешний путь на сервере — штатно молча.
      if (lexicallyInside) {
        this.copied.set(resolvedSource, filePath);
        this.warn?.("attachment: source file not found, the copy was not created", {
          file_path: filePath,
        });
      }
      return filePath;
    }
    if (!isResolvableFile(realSource)) {
      // Кэшируем и «не найден», чтобы один и тот же файл не сыпал warn'ами
      // при нескольких строках вложений.
      this.copied.set(resolvedSource, filePath);
      this.warn?.("attachment: source file not found, the copy was not created", {
        file_path: filePath,
      });
      return filePath;
    }
    const dest = this.reserveName(path.basename(realSource));
    this.copied.set(resolvedSource, dest);
    this.pending.push({ source: realSource, dest });
    return dest;
  }

  /**
   * Является ли `existingPath` копией файла `sourcePath` в каталоге вложений
   * целевой сети по схеме имён {@link reserveName} (`<stem>-<n><ext>`, n ≥ 2)?
   * Нужна идемпотентности `reuse` при повторном межсетевом копировании
   * (ошибка 30a27728): после первого прогона `file_path` вложения указывает
   * на копию у получателя, а снапшот источника по-прежнему несёт исходный
   * путь. Исходный путь обязан быть вне каталога получателя — иначе это не
   * межсетевая копия, а разные файлы одной сети.
   */
  isCopyOf(existingPath: string, sourcePath: string): boolean {
    const existing = path.resolve(existingPath);
    if (!samePathOnPlatform(path.dirname(existing), this.targetDir())) return false;
    const source = path.resolve(sourcePath);
    if (samePathOnPlatform(path.dirname(source), this.targetDir())) return false;
    const sourceBase = path.basename(source);
    const ext = path.extname(sourceBase);
    const stem = safeNameBase(sourceBase.slice(0, sourceBase.length - ext.length)) || 'file';
    const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '');
    const existingBase = path.basename(existing);
    const prefix = `${stem}-`;
    if (!existingBase.startsWith(prefix) || !existingBase.endsWith(safeExt)) return false;
    const middle = existingBase.slice(prefix.length, existingBase.length - safeExt.length);
    if (!/^\d+$/.test(middle)) return false;
    return Number(middle) >= 2;
  }

  /**
   * Отложенные копии «источник → назначение» БЕЗ исполнения. Нужны там, где
   * планирование пути происходит в воркере, а физическая запись — на главном
   * потоке после коммита (write-пул, задача b9c70dd8): копия файла — эффект
   * после коммита, как событие или аудит.
   */
  pendingCopies(): AttachmentFileCopy[] {
    return this.pending.map(({ source, dest }) => ({ source, dest }));
  }

  /**
   * Записать все отложенные копии. Вызывать ПОСЛЕ фиксации БД. Best-effort: сбой
   * отдельного файла логируется и не роняет операцию (строка вложения уже
   * создана; недостачу видно в логе).
   */
  commit(): void {
    if (this.pending.length === 0) return;
    copyAttachmentFiles(this.pending.splice(0, this.pending.length), this.warn);
  }

  /** Наименьшее свободное имя `<stem>-<n><ext>` (n ≥ 2) в целевом каталоге. */
  private reserveName(basename: string): string {
    const targetDir = this.targetDir();
    const ext = path.extname(basename);
    const stem = safeNameBase(basename.slice(0, basename.length - ext.length)) || 'file';
    const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '');
    for (let n = 2; ; n += 1) {
      const name = `${stem}-${n}${safeExt}`;
      if (this.reserved.has(name)) continue;
      if (existsSync(path.join(targetDir, name))) continue;
      this.reserved.add(name);
      return path.join(targetDir, name);
    }
  }
}

/**
 * `POST /attachments/{id}/copy` — с приходом мульти-владения (0.12.1,
 * ADR `9f90b010`, задача 45903e1d) операция ВЫРОЖДАЕТСЯ в добавление
 * владельцев: новым целевым объектам НЕ создаются строки-копии, а у того же
 * вложения добавляются владения (`attachment_owners`). Эквивалент
 * {@link addOwners}; ответ — `added`/`skipped` владений (в порядке цели).
 *
 * Throws `NOT_FOUND` (404) — вложение не найдено; `VALIDATION_ERROR` (422) —
 * неверный тип владельца или несуществующий владелец.
 */
export function copyAttachment(
  ndb: NetworkDb,
  sourceId: string,
  input: AttachmentCopyInput,
  actorUserId: string,
): AttachmentCopyResult {
  return addOwners(ndb, sourceId, input.target_owner_type, input.target_owner_ids, actorUserId);
}

// ---------------------------------------------------------------------------
// Отбор вложений на общий AST (задача 5a007bed; требования f67c85c1 «операнды
// профиля вложений», 0095daad «профили точек применения»; ADR 0c02ab4f).
//
// У вложений до этой задачи НЕТ плоской ФИЛЬТРУЕМОЙ формы: `GET /attachments` —
// поиск по ключевым словам (`q` обязателен; каждое слово ищется в объединении
// title/description/url/file_path). Такой поиск не сводится к операндам профиля
// (объединение четырёх колонок против операнда «Имя» = `title`), поэтому
// компилятора «плоская форма → AST» НЕТ: AST — НОВАЯ точка отбора того же
// эндпоинта, а прежний `q`-поиск остаётся отдельным путём (его результаты
// неизменны). Плоские фильтры и `ast` несовместимы (XOR).
// ---------------------------------------------------------------------------

/**
 * Контекст исполнения отбора вложений. Профиль «вложения» НЕ несёт времени
 * (`withTime = false`, требование 0095daad): операндов-дат в нём нет, поэтому
 * часов и первого дня недели здесь не требуется — только контекст под-выборки
 * мыслей-владельцев (`$user`) и идентификатор запроса для диагностики.
 */
export interface AttachmentSearchOptions {
  /** Пользователь-контекст под-выборки мыслей-владельцев (видимость `$user`). */
  userId?: string;
  /** Идентификатор запроса для диагностики. */
  requestId?: string;
}

/**
 * Итог поиска вложений (ошибка b23a7104): страница + жёлтая диагностика ядра
 * отбора. `warnings` — общий конверт с хроникой и `etn.views.run`; пусто —
 * поля нет.
 */
export interface AttachmentSearchResult {
  items: Attachment[];
  total: number;
  warnings?: FilterDiagnostic[];
}

/** Плоские фильтры вложений — несовместимы с AST-телом (XOR). */
const ATTACHMENT_FLAT_FIELDS = ['q', 'kind', 'exclude_owner_type', 'exclude_owner_id'] as const;

/** Условие над alias `a` (`attachments_v`) + параметры. */
interface AttachmentClause {
  sql: string;
  args: unknown[];
}

const attachmentAstUnsupported = (message: string, requestId?: string): never => {
  throw new EtnError('VALIDATION_ERROR', message, { field: 'ast' }, requestId);
};

/** Список строк значения листа (`eq/ne` — одна, `in/not_in` — массив). */
function attachmentStringList(
  value: unknown,
  operator: string,
  field: string,
  requestId?: string,
): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value) && value.every((v) => typeof v === 'string')) return value as string[];
  throw new EtnError(
    'VALIDATION_ERROR',
    `Operand "${field}": operator "${operator}" requires a string or a list of strings.`,
    { field },
    requestId,
  );
}

/** Условие «в списке / не в списке» по выражению-колонке. */
function attachmentInClause(
  column: string,
  ids: readonly string[],
  positive: boolean,
): AttachmentClause {
  if (ids.length === 0) return { sql: positive ? '0' : '1=1', args: [] };
  return {
    sql: `${column} ${positive ? 'IN' : 'NOT IN'} (${ids.map(() => '?').join(',')})`,
    args: [...ids],
  };
}

/** Идентификаторы мыслей из под-выборки (значение операнда «владельцы»). */
function attachmentSubqueryIds(
  ndb: NetworkDb,
  query: FilterAstNode,
  opts: AttachmentSearchOptions,
): string[] {
  const sel = buildThoughtIdSelect(ndb, opts.userId ?? '', {
    sort: 'alpha',
    order: 'asc',
    limit: 1,
    offset: 0,
    ast: { version: FILTER_AST_VERSION, filter: query },
  });
  return (ndb.prepare(sel.sql).all(...sel.params) as Array<{ id: string }>).map((r) => r.id);
}

const ATTACHMENT_TITLE_COND = `unicode_lower(IFNULL(a.title, '')) LIKE ? ESCAPE '\\'`;
const ATTACHMENT_MIME_COND = `unicode_lower(IFNULL(a.mime_type, '')) LIKE ? ESCAPE '\\'`;
const ATTACHMENT_OWNER_ANY_SQL = `SELECT 1 FROM attachment_owners_v o WHERE o.attachment_id = a.id`;
const ATTACHMENT_OWNER_COUNT_SQL = `(SELECT COUNT(*) FROM attachment_owners_v o WHERE o.attachment_id = a.id)`;

/** «Найти слова» мини-синтаксисом по столбцу (include — AND, exclude — NOT). */
function attachmentMatchesClause(
  columnCond: string,
  value: FilterAstValue | undefined,
): AttachmentClause {
  const { include, exclude } = parseFilterKeywords(typeof value === 'string' ? value : '');
  const parts: string[] = [];
  const args: unknown[] = [];
  for (const word of include) {
    parts.push(columnCond);
    args.push(buildLikePattern(word.toLowerCase()));
  }
  for (const word of exclude) {
    parts.push(`NOT ${columnCond}`);
    args.push(buildLikePattern(word.toLowerCase()));
  }
  if (parts.length === 0) return { sql: '1=1', args: [] };
  return { sql: `(${parts.join(' AND ')})`, args };
}

/** «Имя/заголовок» (`title`): равно/содержит/в списке/«Найти слова». */
function attachmentNameLeaf(leaf: FilterAstLeaf, opts: AttachmentSearchOptions): AttachmentClause {
  const op = leaf.operator;
  if (op === 'matches') return attachmentMatchesClause(ATTACHMENT_TITLE_COND, leaf.value);
  if (op === 'in' || op === 'not_in') {
    const list = attachmentStringList(leaf.value, op, 'name', opts.requestId);
    return attachmentInClause('a.title', list, op === 'in');
  }
  const raw = typeof leaf.value === 'string' ? leaf.value : undefined;
  if (raw === undefined) {
    return attachmentAstUnsupported(
      `Operand "Name/title": operator "${op}" requires a string.`,
      opts.requestId,
    );
  }
  switch (op) {
    case 'eq':
      return { sql: 'a.title = ?', args: [raw] };
    case 'ne':
      return { sql: '(a.title IS NULL OR a.title <> ?)', args: [raw] };
    case 'contains':
      return { sql: ATTACHMENT_TITLE_COND, args: [buildLikePattern(raw.toLowerCase())] };
    case 'not_contains':
      return {
        sql: `NOT (${ATTACHMENT_TITLE_COND})`,
        args: [buildLikePattern(raw.toLowerCase())],
      };
    default:
      return attachmentAstUnsupported(
        `Operator "${op}" is not allowed for "Name/title".`,
        opts.requestId,
      );
  }
}

/** «Тип» (`kind` = file/url): равно/в списке. */
function attachmentKindLeaf(leaf: FilterAstLeaf, opts: AttachmentSearchOptions): AttachmentClause {
  const op = leaf.operator;
  if (op === 'in' || op === 'not_in') {
    const list = attachmentStringList(leaf.value, op, 'kind', opts.requestId);
    return attachmentInClause('a.kind', list, op === 'in');
  }
  const raw = typeof leaf.value === 'string' ? leaf.value : undefined;
  if (raw === undefined) {
    return attachmentAstUnsupported(`Operand "Type": operator "${op}" requires a string.`, opts.requestId);
  }
  if (op === 'eq') return { sql: 'a.kind = ?', args: [raw] };
  if (op === 'ne') return { sql: 'a.kind <> ?', args: [raw] }; // kind NOT NULL
  return attachmentAstUnsupported(`Operator "${op}" is not allowed for "Type".`, opts.requestId);
}

/** «MIME-подтип» (`mime_type`): равно/содержит/в списке. */
function attachmentMimeLeaf(leaf: FilterAstLeaf, opts: AttachmentSearchOptions): AttachmentClause {
  const op = leaf.operator;
  if (op === 'in' || op === 'not_in') {
    const list = attachmentStringList(leaf.value, op, 'mime_type', opts.requestId);
    return attachmentInClause('a.mime_type', list, op === 'in');
  }
  const raw = typeof leaf.value === 'string' ? leaf.value : undefined;
  if (raw === undefined) {
    return attachmentAstUnsupported(
      `Operand "MIME subtype": operator "${op}" requires a string.`,
      opts.requestId,
    );
  }
  switch (op) {
    case 'eq':
      return { sql: 'a.mime_type = ?', args: [raw] };
    case 'ne':
      return { sql: '(a.mime_type IS NULL OR a.mime_type <> ?)', args: [raw] };
    case 'contains':
      return { sql: ATTACHMENT_MIME_COND, args: [buildLikePattern(raw.toLowerCase())] };
    case 'not_contains':
      return { sql: `NOT (${ATTACHMENT_MIME_COND})`, args: [buildLikePattern(raw.toLowerCase())] };
    default:
      return attachmentAstUnsupported(
        `Operator "${op}" is not allowed for "MIME subtype".`,
        opts.requestId,
      );
  }
}

/** «Размер» (`file_size`, байты): сравнения/«между»/заполнено. */
function attachmentSizeLeaf(leaf: FilterAstLeaf, opts: AttachmentSearchOptions): AttachmentClause {
  const op = leaf.operator;
  if (op === 'is_empty') return { sql: 'a.file_size IS NULL', args: [] };
  if (op === 'not_empty') return { sql: 'a.file_size IS NOT NULL', args: [] };
  const num = (raw: unknown): number => {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    throw new EtnError(
      'VALIDATION_ERROR',
      "Operand \"Size\": a number (bytes) is expected.",
      { field: 'size' },
      opts.requestId,
    );
  };
  const between = (value: unknown): AttachmentClause => {
    if (!Array.isArray(value) || value.length !== 2) {
      attachmentAstUnsupported("\"Size\": the \"between\" operator requires two bounds.", opts.requestId);
    }
    const bounds = value as FilterAstListItem[];
    return { sql: '(a.file_size >= ? AND a.file_size <= ?)', args: [num(bounds[0]), num(bounds[1])] };
  };
  switch (op) {
    case 'eq':
      return { sql: 'a.file_size = ?', args: [num(leaf.value)] };
    case 'ne':
      return { sql: '(a.file_size IS NULL OR a.file_size <> ?)', args: [num(leaf.value)] };
    case 'gt':
      return { sql: 'a.file_size > ?', args: [num(leaf.value)] };
    case 'gte':
      return { sql: 'a.file_size >= ?', args: [num(leaf.value)] };
    case 'lt':
      return { sql: 'a.file_size < ?', args: [num(leaf.value)] };
    case 'lte':
      return { sql: 'a.file_size <= ?', args: [num(leaf.value)] };
    case 'between':
      return between(leaf.value);
    case 'not_between': {
      const inner = between(leaf.value);
      return { sql: `NOT ${inner.sql}`, args: inner.args };
    }
    default:
      return attachmentAstUnsupported(`Operator "${op}" is not allowed for "Size".`, opts.requestId);
  }
}

/** Владельцы заданного ТИПА (`owner_type`): «в списке»/«не в списке». */
function attachmentOwnerTypeClause(
  types: readonly string[],
  positive: boolean,
): AttachmentClause {
  const inList = types.length === 0 ? 'NULL' : types.map(() => '?').join(',');
  return {
    sql: `${positive ? 'EXISTS' : 'NOT EXISTS'} (SELECT 1 FROM attachment_owners_v o
      WHERE o.attachment_id = a.id AND o.owner_type IN (${inList}))`,
    args: [...types],
  };
}

/** Мысли-владельцы (owner_type = 'thought') из списка id: есть/нет. */
function attachmentThoughtOwnerClause(
  ids: readonly string[],
  positive: boolean,
): AttachmentClause {
  const inList = ids.length === 0 ? 'NULL' : ids.map(() => '?').join(',');
  return {
    sql: `${positive ? 'EXISTS' : 'NOT EXISTS'} (SELECT 1 FROM attachment_owners_v o
      WHERE o.attachment_id = a.id AND o.owner_type = 'thought' AND o.owner_id IN (${inList}))`,
    args: [...ids],
  };
}

/** Мысли-владельцы, лежащие ВНЕ списка id (для «все владельцы ∈ подвыборке»). */
function attachmentThoughtOwnerOutsideClause(ids: readonly string[]): AttachmentClause {
  const inList = ids.length === 0 ? 'NULL' : ids.map(() => '?').join(',');
  return {
    sql: `EXISTS (SELECT 1 FROM attachment_owners_v o
      WHERE o.attachment_id = a.id AND o.owner_type = 'thought' AND o.owner_id NOT IN (${inList}))`,
    args: [...ids],
  };
}

/**
 * Поддерево «в иерархии» от корней-мыслей по рёбрам режима листа
 * (требование ad129d4c, ADR 421dc47d п.10: `structural`/`all_links`/
 * `link_types` исполняются общим обходчиком с фильтром рёбер; молчаливое
 * падение в `structural` запрещено).
 */
function attachmentOwnerSubtree(
  ndb: NetworkDb,
  roots: readonly string[],
  leaf: FilterAstLeaf,
  opts: AttachmentSearchOptions,
): string[] {
  if (roots.length === 0) return [];
  const res = collectHierarchySubtree(ndb, roots, resolveHierarchyEdgeFilter(ndb, leaf), {
    maxDepth: TRAVERSAL_DEFAULTS.MAX_DEPTH,
    maxNodes: HIERARCHY_SUBTREE_MAX_NODES,
    timeoutMs: TRAVERSAL_DEFAULTS.QUERY_TIMEOUT_MS,
  });
  if (res.truncated) {
    throw new EtnError(
      'VALIDATION_ERROR',
      "The \"Owners in hierarchy\" traversal was aborted: the resource budget was exceeded; narrow the root set or the filter depth.",
      hierarchyBudgetDetails(res, 'owner'),
      opts.requestId,
    );
  }
  return res.ids;
}

/**
 * «Владельцы» (`attachment_owners`). Один операнд несёт три аспекта (требование
 * f67c85c1): наличие (`is_empty`/`not_empty`), тип владельца (`in`/`not_in` со
 * СПИСКОМ типов), мысли-владельцы (`in`/`not_in`/`all_of` со значением-
 * подвыборкой мыслей, `in_hierarchy`/`not_in_hierarchy` — по мыслям в поддереве)
 * и количество (`eq`/`ne`/`gt`/`gte`/`lt`/`lte` с числом).
 */
function attachmentOwnerLeaf(
  ndb: NetworkDb,
  leaf: FilterAstLeaf,
  opts: AttachmentSearchOptions,
): AttachmentClause {
  const op = leaf.operator;
  if (op === 'is_empty') return { sql: `NOT EXISTS (${ATTACHMENT_OWNER_ANY_SQL})`, args: [] };
  if (op === 'not_empty') return { sql: `EXISTS (${ATTACHMENT_OWNER_ANY_SQL})`, args: [] };
  const value = leaf.value;
  const isSubquery =
    typeof value === 'object' && value !== null && !Array.isArray(value) && 'query' in value;
  // Количество живых владений (значение — число).
  if (op === 'eq' || op === 'ne' || op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte') {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      return attachmentAstUnsupported(
        "\"Owners\": a comparison operator requires a number (the owner count).",
        opts.requestId,
      );
    }
    const cmp =
      op === 'eq' ? '=' : op === 'ne' ? '<>' : op === 'gt' ? '>' : op === 'gte' ? '>=' : op === 'lt' ? '<' : '<=';
    return { sql: `${ATTACHMENT_OWNER_COUNT_SQL} ${cmp} ?`, args: [value] };
  }
  if (op === 'in_hierarchy' || op === 'not_in_hierarchy') {
    const roots = attachmentStringList(value, op, 'owner', opts.requestId);
    const subtree = attachmentOwnerSubtree(ndb, roots, leaf, opts);
    const match = attachmentThoughtOwnerClause(subtree, true);
    if (op === 'in_hierarchy') return match;
    // Симметрично `not_in`: вложение без владельцев характеристикой не обладает
    // и «не в иерархии» не удовлетворяет.
    return {
      sql: `(EXISTS (${ATTACHMENT_OWNER_ANY_SQL}) AND NOT (${match.sql}))`,
      args: match.args,
    };
  }
  if (op === 'in' || op === 'not_in') {
    if (isSubquery) {
      const ids = attachmentSubqueryIds(ndb, (value as { query: FilterAstNode }).query, opts);
      const thoughtIn = attachmentThoughtOwnerClause(ids, true);
      if (op === 'in') return thoughtIn;
      // Вложение без владельцев характеристикой не обладает и «не в выборке» не
      // удовлетворяет (строгость как у «Целей» хроники): сперва хотя бы один.
      return {
        sql: `(EXISTS (${ATTACHMENT_OWNER_ANY_SQL}) AND NOT (${thoughtIn.sql}))`,
        args: thoughtIn.args,
      };
    }
    // Плоское значение — СПИСОК ТИПОВ владельца (thought|link|publication).
    const types = attachmentStringList(value, op, 'owner', opts.requestId);
    return attachmentOwnerTypeClause(types, op === 'in');
  }
  if (op === 'all_of') {
    if (!isSubquery) {
      return attachmentAstUnsupported(
        "\"Owners\": the all_of operator requires a subquery of owner thoughts.",
        opts.requestId,
      );
    }
    const ids = attachmentSubqueryIds(ndb, (value as { query: FilterAstNode }).query, opts);
    // «Все мысли-владельцы ∈ подвыборке»: владелец есть, и ни одна мысль-владелец
    // не лежит ВНЕ подвыборки. Не-мыслевые владельцы (связь/публикация) вне
    // предмета подвыборки мыслей и не учитываются. Пустая подвыборка — «нет
    // совпадений» (ни один владелец не может быть «во всех» пустого набора).
    if (ids.length === 0) return { sql: '0', args: [] };
    const outside = attachmentThoughtOwnerOutsideClause(ids);
    return {
      sql: `(EXISTS (${ATTACHMENT_OWNER_ANY_SQL}) AND NOT (${outside.sql}))`,
      args: outside.args,
    };
  }
  return attachmentAstUnsupported(`Operator "${op}" is not allowed for "Owners".`, opts.requestId);
}

/** Условие узла AST вложений над alias `a`. */
function attachmentAstNodeClause(
  ndb: NetworkDb,
  node: FilterAstNode,
  opts: AttachmentSearchOptions,
): AttachmentClause {
  if ('op' in node) {
    if (node.op === 'not') {
      const child = attachmentAstNodeClause(ndb, node.children[0]!, opts);
      return { sql: `NOT (${child.sql})`, args: child.args };
    }
    const parts = node.children.map((c) => attachmentAstNodeClause(ndb, c, opts));
    if (node.op === 'and') {
      return parts.length === 0
        ? { sql: '1=1', args: [] }
        : { sql: `(${parts.map((p) => p.sql).join(' AND ')})`, args: parts.flatMap((p) => p.args) };
    }
    return parts.length === 0
      ? { sql: '0', args: [] }
      : { sql: `(${parts.map((p) => p.sql).join(' OR ')})`, args: parts.flatMap((p) => p.args) };
  }
  switch (node.entity.kind) {
    case 'name':
      return attachmentNameLeaf(node, opts);
    case 'kind':
      return attachmentKindLeaf(node, opts);
    case 'mime_type':
      return attachmentMimeLeaf(node, opts);
    case 'owner':
      return attachmentOwnerLeaf(ndb, node, opts);
    case 'size':
      return attachmentSizeLeaf(node, opts);
    default:
      return attachmentAstUnsupported(
        `Operand "${node.entity.kind}" is not visible in the "attachments" profile.`,
        opts.requestId,
      );
  }
}

/**
 * Разобрать запрос поиска вложений (`GET /attachments` / `etn.attachments.search`)
 * в {@link AttachmentSearchQuery}. `ast` XOR плоские фильтры (требование
 * f67c85c1, задача 5a007bed); строгая форма AST — доменный `parseFilterAst`,
 * видимость операндов — по профилю «вложения» (проверяется в
 * {@link searchAttachmentsByAst}).
 */
export function parseAttachmentSearchQuery(
  raw: Record<string, unknown>,
  requestId: string,
): AttachmentSearchQuery {
  const out: AttachmentSearchQuery = {};
  const astRaw = raw['ast'];
  if (astRaw !== undefined && astRaw !== null) {
    const conflicts = ATTACHMENT_FLAT_FIELDS.filter(
      (f) => raw[f] !== undefined && raw[f] !== '',
    );
    if (conflicts.length > 0) {
      throw new EtnError(
        'VALIDATION_ERROR',
        "An AST body (`ast`) is incompatible with flat attachment filters.",
        { field: 'ast', conflicts },
        requestId,
      );
    }
    out.ast = parseFilterAst(astRaw, requestId);
  } else {
    if (raw['q'] !== undefined) out.q = raw['q'] as string;
    if (raw['kind'] !== undefined) out.kind = raw['kind'] as AttachmentKind;
    if (raw['exclude_owner_type'] !== undefined) {
      out.exclude_owner_type = raw['exclude_owner_type'] as AttachmentOwnerType;
    }
    if (raw['exclude_owner_id'] !== undefined) {
      out.exclude_owner_id = raw['exclude_owner_id'] as string;
    }
  }
  if (raw['limit'] !== undefined) out.limit = raw['limit'] as number;
  if (raw['offset'] !== undefined) out.offset = raw['offset'] as number;
  return out;
}

/**
 * Отбор вложений по AST профиля «вложения» (задача 5a007bed). Видимость
 * операндов/операторов проверяется профилем, неисполнимые условия (удалённая
 * сущность) — красной диагностикой до исполнения. Порядок — `created_at DESC`
 * (как у прежнего поиска).
 */
export function searchAttachmentsByAst(
  ndb: NetworkDb,
  ast: FilterAst,
  query: Pick<AttachmentSearchQuery, 'limit' | 'offset'> = {},
  opts: AttachmentSearchOptions = {},
): AttachmentSearchResult {
  assertFilterAstInProfile(ast, 'attachments', opts.requestId);
  const diag = diagnoseFilterAst(ndb, ast, {
    ...(opts.requestId !== undefined ? { requestId: opts.requestId } : {}),
  });
  if (diag.errors.length > 0) throw filterDiagnosticsError(diag.errors);
  const limit = typeof query.limit === 'number' ? Math.max(0, Math.min(200, Math.trunc(query.limit))) : 50;
  const offset = typeof query.offset === 'number' ? Math.max(0, Math.trunc(query.offset)) : 0;
  const clause = attachmentAstNodeClause(ndb, ast.filter, opts);
  const totalRow = ndb
    .prepare(`SELECT COUNT(*) AS n FROM attachments_v a WHERE ${clause.sql}`)
    .get(...clause.args) as { n: number };
  const rows = ndb
    .prepare(
      `SELECT a.* FROM attachments_v a WHERE ${clause.sql}
       ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...clause.args, limit, offset) as AttachmentRow[];
  return {
    items: hydrateAttachmentSearchRows(ndb, rows),
    total: totalRow.n,
    // Ошибка b23a7104: жёлтая диагностика не теряется — конверт тот же, что у
    // хроники и `etn.views.run` («пусто — поля нет»). Профиль «вложения»
    // контекста типа не несёт, поэтому список структурно пуст.
    ...(diag.warnings.length > 0 ? { warnings: diag.warnings } : {}),
  };
}

/**
 * Search attachments across the whole network by keywords (03-server-api.md §11,
 * workplan L25). `q` is required and uses the same mini-syntax as the thought
 * search (§6.10): AND of include-words, `-word` exclusion, `*` infix wildcard;
 * every include word must match somewhere in the union of `title`,
 * `description`, `url`, `file_path` (case-insensitive LIKE over the
 * `unicode_lower` runtime function — built-in `LOWER()` folds ASCII only, so
 * Cyrillic query words missed capitalised text, bug 44c27255).
 *
 * Used by the editor's «Найти существующее» dialog tab to suggest attachments
 * the user can reuse instead of uploading a fresh copy. The `exclude_owner_*`
 * pair hides rows that already belong to the active owner.
 *
 * No FTS index exists on `attachments`; the search runs as parameterised LIKE.
 * Result order is `created_at DESC` (most recent first).
 *
 * При заданном `query.ast` идёт НОВЫЙ путь — единый AST-исполнитель профиля
 * «вложения» ({@link searchAttachmentsByAst}, задача 5a007bed); плоские фильтры
 * тогда запрещены (XOR, проверяет {@link parseAttachmentSearchQuery}).
 */
export function searchAttachments(
  ndb: NetworkDb,
  query: AttachmentSearchQuery,
  opts: AttachmentSearchOptions = {},
): AttachmentSearchResult {
  if (query.ast !== undefined) return searchAttachmentsByAst(ndb, query.ast, query, opts);
  const keywords = parseFilterKeywords(query.q ?? '');
  if (keywords.include.length === 0) {
    return { items: [], total: 0 };
  }
  const limit = typeof query.limit === 'number' ? Math.max(0, Math.min(200, Math.trunc(query.limit))) : 50;
  const offset = typeof query.offset === 'number' ? Math.max(0, Math.trunc(query.offset)) : 0;

  const where: string[] = [];
  const params: unknown[] = [];
  // `unicode_lower` — рантайм-функция соединения (`db/network-db.ts`), а не
  // встроенный `LOWER()`: тот сворачивает регистр только ASCII (ошибка
  // 44c27255 — кириллический запрос не находил «Проба вложение»). Шаблон
  // запроса приводится к нижнему регистру в JS (`buildLikePattern(...)
  // .toLowerCase()`), поэтому обе стороны LIKE нормализованы одинаково.
  const fieldConcat =
    "unicode_lower(COALESCE(title, '') || '\n' || COALESCE(description, '') || '\n' || COALESCE(url, '') || '\n' || COALESCE(file_path, ''))";
  for (const word of keywords.include) {
    const pattern = buildLikePattern(word).toLowerCase();
    where.push(`${fieldConcat} LIKE ? ESCAPE '\\'`);
    params.push(pattern);
  }
  for (const word of keywords.exclude) {
    const pattern = buildLikePattern(word).toLowerCase();
    where.push(`${fieldConcat} NOT LIKE ? ESCAPE '\\'`);
    params.push(pattern);
  }
  if (query.kind !== undefined) {
    where.push('kind = ?');
    params.push(query.kind);
  }
  if (query.exclude_owner_type !== undefined && query.exclude_owner_id !== undefined) {
    // Отбор по владениям (0.12.1, ADR 9f90b010): скрыть вложения, которыми
    // УЖЕ владеет указанный объект.
    where.push(
      'NOT EXISTS (SELECT 1 FROM attachment_owners_v o WHERE o.attachment_id = attachments_v.id AND o.owner_type = ? AND o.owner_id = ?)',
    );
    params.push(query.exclude_owner_type, query.exclude_owner_id);
  }

  const whereSql = where.join(' AND ');
  const totalRow = ndb
    .prepare(`SELECT COUNT(*) AS n FROM attachments_v WHERE ${whereSql}`)
    .get(...params) as { n: number };
  const rows = ndb
    .prepare(
      `SELECT * FROM attachments_v WHERE ${whereSql}
       ORDER BY created_at DESC LIMIT ? OFFSET ?`,
    )
    .all(...params, limit, offset) as AttachmentRow[];
  const items = hydrateAttachmentSearchRows(ndb, rows);
  // При отборе `exclude_owner_*` все возвращённые вложения по построению НЕ
  // принадлежат указанному объекту — отмечаем это явно (сущность 109be255).
  if (query.exclude_owner_type !== undefined && query.exclude_owner_id !== undefined) {
    for (const a of items) a.owned_by_current = false;
  }
  return { items, total: totalRow.n };
}

/** Строки поиска → DTO вложений (первичное владение + агрегаты владельцев). */
function hydrateAttachmentSearchRows(ndb: NetworkDb, rows: AttachmentRow[]): Attachment[] {
  // Владелец в DTO — первичное владение (переходный период, блок «Ownership»).
  return withOwnershipAggregates(
    ndb,
    rows.map((row) => rowToAttachment(row, primaryOwnership(ndb, row.id))),
  );
}

/**
 * Patch an attachment (docs/03-server-api.md §11). Last-write-wins per field;
 * the row has no `version` column so there is no `If-Match` guard. The kind is
 * immutable after creation.
 *
 * Throws `NOT_FOUND` (404) or `VALIDATION_ERROR` (422) when clearing the
 * location field of the current kind.
 */
export function updateAttachment(
  ndb: NetworkDb,
  id: string,
  changes: AttachmentUpdateInput,
  actorUserId: string,
): Attachment {
  return ndb.transaction(() => {
    enforceAttachmentLocks(ndb, id, actorUserId);
    const current = getAttachmentOrThrow(ndb, id);

    const sets: string[] = [];
    const args: unknown[] = [];
    if (changes.url !== undefined) {
      const url = nullable(changes.url);
      if (current.kind === 'url' && url === null) {
        throw new EtnError('VALIDATION_ERROR', "url cannot be empty for kind='url'", {
          field: 'url',
        });
      }
      sets.push('url = ?');
      args.push(url);
    }
    if (changes.file_path !== undefined) {
      const fp = nullable(changes.file_path);
      if (current.kind === 'file' && fp === null) {
        throw new EtnError('VALIDATION_ERROR', "file_path cannot be empty for kind='file'", {
          field: 'file_path',
        });
      }
      sets.push('file_path = ?');
      args.push(fp);
    }
    if (changes.file_size !== undefined) {
      sets.push('file_size = ?');
      args.push(changes.file_size);
    }
    if (changes.mime_type !== undefined) {
      sets.push('mime_type = ?');
      args.push(nullable(changes.mime_type));
    }
    if (changes.title !== undefined) {
      sets.push('title = ?');
      args.push(nullable(changes.title));
    }
    if (changes.icon !== undefined) {
      const icon = nullable(changes.icon);
      if (icon !== null && !icon.startsWith('data:')) {
        throw new EtnError('VALIDATION_ERROR', 'icon must be a data: URL', {
          field: 'icon',
        });
      }
      sets.push('icon = ?');
      args.push(icon);
    }
    // Moving the attachment to another owner: both fields must describe the
    // target consistently; the new owner must exist (no SQL FK on the table).
    let moved = false;
    let movedType: AttachmentOwnerType = current.owner_type;
    let movedId: string = current.owner_id;
    if (changes.owner_type !== undefined || changes.owner_id !== undefined) {
      const nextType =
        changes.owner_type !== undefined
          ? validateOwnerType(changes.owner_type)
          : current.owner_type;
      const nextId =
        changes.owner_id !== undefined ? nullable(changes.owner_id) : current.owner_id;
      if (nextId === null) {
        throw new EtnError('VALIDATION_ERROR', 'owner_id cannot be empty', {
          field: 'owner_id',
        });
      }
      if (nextType !== current.owner_type || nextId !== current.owner_id) {
        ensureOwnerExists(ndb, nextType, nextId);
        sets.push('owner_type = ?', 'owner_id = ?');
        args.push(nextType, nextId);
        moved = true;
        movedType = nextType;
        movedId = nextId;
      }
    }
    if (moved) {
      enforceAttachmentOwnerLock(ndb, movedType, movedId, actorUserId);
    }
    if (changes.description !== undefined) {
      sets.push('description = ?');
      args.push(nullable(changes.description));
    }
    if (changes.position !== undefined) {
      sets.push('position = ?');
      args.push(Math.trunc(changes.position));
    }
    // Колонки авторства обновления (миграция 033, требование e6d4165e).
    // У `attachments` нет своей ISO-колонки `updated_at` — обновляем
    // `updated_by` и `updated_at_ms`, этого достаточно для вкладки «Метаданные».
    const nowMs = Date.now();
    sets.push('updated_by = ?', 'updated_at_ms = ?');
    args.push(actorUserId, nowMs);

    if (sets.length === 0) {
      return current;
    }
    // S4 (13-layers.md §5.1): first edit in a working layer materialises a
    // shadow copy (the table has no version column — the copy is verbatim);
    // the UPDATE targets the connection's layer row only.
    materializeShadow(ndb, 'attachments', id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE attachments SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);
    // An owner move orphans any thought icon backed by this attachment (L16) —
    // drop the dangling reference (in a working layer: materialise the visible
    // thoughts and null the field in their shadow rows); the icon preview
    // itself stays.
    if (moved) {
      // Перенос владельца (0.12.1): снять прежнее владение и добавить новое
      // (эквивалент addOwners + removeOwner без защиты иконки).
      const srcOwnership = liveOwnership(ndb, id, current.owner_type, current.owner_id);
      if (srcOwnership !== undefined) {
        if (isBaseContext(ndb)) {
          ndb.prepare('DELETE FROM attachment_owners WHERE id = ?').run(srcOwnership.id); // layers:physical-write — базовая ветка слоёного удаления
        } else {
          materializeTombstone(ndb, 'attachment_owners', srcOwnership.id);
        }
      }
      if (liveOwnership(ndb, id, movedType, movedId) === undefined) {
        insertOwnership(ndb, id, movedType, movedId, nextOwnerPosition(ndb, movedType, movedId), actorUserId);
      }
      const iconOwners = (
        ndb.prepare('SELECT id FROM thoughts_v WHERE icon_attachment_id = ?').all(id) as {
          id: string;
        }[]
      ).map((r) => r.id);
      for (const ownerId of iconOwners) {
        enforceLock(ndb, 'thought', ownerId, actorUserId);
        materializeShadow(ndb, 'thoughts', ownerId);
        ndb
          .prepare(
            'UPDATE thoughts SET icon_attachment_id = NULL WHERE id = ? AND layer_id = ?',
          )
          .run(ownerId, ndb.layerId);
      }
    }
    return getAttachmentOrThrow(ndb, id);
  });
}

/**
 * Best-effort removal of a server-stored upload: only `kind='file'` rows whose
 * **real** `file_path` points inside the network's `attachments/` directory
 * are deleted from disk (ошибка 378341fd: ссылка или junction из каталога
 * наружу не должна удалять внешний файл — удаляется только разрешённый
 * реальный путь). Client-local paths (drag-and-drop of OS files keeps them on
 * the user's machine) are never touched.
 */
export function removeStoredFile(
  ndb: NetworkDb,
  kind: AttachmentKind,
  filePath: string | null,
): void {
  if (kind !== 'file' || filePath === null) return;
  // Вход резолвится как прежде (in-memory сеть хранит путь относительно CWD);
  // границу решает реальный путь, а не строка.
  const real = resolveServerStoredAttachmentPath(ndb, path.resolve(filePath));
  if (real === null) return;
  try {
    rmSync(real);
  } catch {
    // File cleanup is best-effort; callers delete the row regardless.
  }
}

/**
 * True when a **live** attachment row still resolves to the same stored file.
 * Callers run this AFTER deleting the row(s) they are purging, so every row
 * left in the table is a real remaining user of the file. Tombstoned rows
 * (`deleted = 1`, 13-layers.md §5.2–§5.3) do not count: the binding is gone
 * from that layer, and a tombstone must not pin the shared file forever.
 */
export function storedFileInUse(ndb: NetworkDb, resolvedPath: string): boolean {
  // layers:physical-read — файл один на все слои (13-layers.md §5.3): его судьбу
  // решают живые привязки ВСЕХ слоёв, а не только разрешённые в текущем контексте.
  const rows = ndb
    .prepare(
      "SELECT file_path FROM attachments WHERE kind = 'file' AND file_path IS NOT NULL AND deleted = 0", // layers:physical-read
    )
    .all() as { file_path: string }[];
  return rows.some((row) => samePathOnPlatform(row.file_path, resolvedPath));
}

/**
 * Delete an attachment (docs/03-server-api.md §11). Throws `NOT_FOUND` (404).
 *
 * S4 (13-layers.md §5.3): in a working layer the deletion materialises a
 * tombstone over the binding only — the physical file is shared by all layers
 * and is never touched from a layer context. Physically (base-layer context)
 * the file goes away with the row — but only when nothing else uses it:
 * another live attachment resolving to the same file keeps it (a second
 * reference is possible via `PATCH …/file_path`), and so does a live thought
 * icon backed by this attachment (`icon_attachment_id`, Ctrl-hover reads the
 * full picture from the file). Otherwise only the row is deleted and the file
 * stays.
 */
export function deleteAttachment(
  ndb: NetworkDb,
  id: string,
  actorUserId: string | null = null,
): void {
  ndb.transaction(() => {
    enforceAttachmentLocks(ndb, id, actorUserId);
    const current = getAttachmentOrThrow(ndb, id);
    if (!isBaseContext(ndb)) {
      // A layer never deletes the shared file — tombstone the binding (§5.3).
      materializeTombstone(ndb, 'attachments', id);
      // Владения вложения тоже прячем из слоя (иначе останутся висячие).
      for (const o of listLiveOwners(ndb, id)) {
        materializeTombstone(ndb, 'attachment_owners', o.id);
      }
      return;
    }
    // Check the icon reference BEFORE it is reset below — the file must
    // outlive the row for the icon's full picture (L16). Tombstoned icon
    // references (deleted = 1) do not pin the file: the thought is invisible
    // in that layer anyway.
    // layers:physical-read — файл один на все слои (13-layers.md §5.3): живая иконка в любом слое удерживает его.
    const iconBacksFile =
      current.kind === 'file' &&
      ndb
        .prepare(
          'SELECT 1 FROM thoughts WHERE icon_attachment_id = ? AND deleted = 0 LIMIT 1', // layers:physical-read
        )
        .get(id) !== undefined;
    ndb.prepare('DELETE FROM attachment_owners WHERE attachment_id = ?').run(id); // layers:physical-write — базовая ветка слоёного удаления
    ndb.prepare('DELETE FROM attachments WHERE id = ?').run(id); // layers:physical-write — базовая ветка слоёного удаления
    // Thoughts may reference this attachment as the backing picture of their
    // icon (L16) — drop the dangling reference; the icon preview itself stays.
    ndb
      .prepare('UPDATE thoughts SET icon_attachment_id = NULL WHERE icon_attachment_id = ?') // layers:physical-write — базовая ветка слоёного удаления
      .run(id);
    ndb
      .prepare('UPDATE publications SET cover_attachment_id = NULL WHERE cover_attachment_id = ?') // layers:physical-write — базовая ветка слоёного удаления
      .run(id);
    const keepFile =
      iconBacksFile ||
      (current.kind === 'file' &&
        current.file_path !== null &&
        storedFileInUse(ndb, path.resolve(current.file_path)));
    if (!keepFile) removeStoredFile(ndb, current.kind, current.file_path);
  });
}

// ---------------------------------------------------------------------------
// Text content of file attachments (built-in viewer/editor, L7,
// docs/03-server-api.md §11)
// ---------------------------------------------------------------------------

/** Hard cap on the text returned by `GET …/content` (matches the client). */
const CONTENT_TEXT_MAX_CHARS = 200_000;

/**
 * Byte budget for the bounded read behind {@link getAttachmentContent}: a UTF-8
 * code point is at most 4 bytes and a JS string counts a surrogate pair as 2
 * code units (≤ 2 bytes each), so {@link CONTENT_TEXT_MAX_CHARS} characters
 * always fit within 4× that many bytes. Reading this prefix is enough to know
 * both the returned text and whether the file is longer (ошибка 0dbe5d72).
 */
const CONTENT_TEXT_MAX_BYTES = CONTENT_TEXT_MAX_CHARS * 4;

/**
 * Read at most `maxBytes` bytes from the start of `filePath` and decode them as
 * UTF-8 — a bounded read that never loads more than `maxBytes` into memory
 * (ошибка 0dbe5d72). A multi-byte sequence split at the byte cap decodes to
 * U+FFFD at the very tail, always beyond the caller's character cap, so the
 * returned prefix has no replacement characters. Throws on I/O failure.
 */
function readUtf8Prefix(filePath: string, maxBytes: number): string {
  const fd = openSync(filePath, 'r');
  try {
    const toRead = Math.min(fstatSync(fd).size, maxBytes);
    const buf = Buffer.allocUnsafe(toRead);
    let read = 0;
    while (read < toRead) {
      const n = readSync(fd, buf, read, toRead - read, read);
      if (n === 0) break;
      read += n;
    }
    return buf.toString('utf8', 0, read);
  } finally {
    closeSync(fd);
  }
}

/**
 * True when the attachment is a `kind='file'` whose content is text-like:
 * `text/*` mime or a `.txt`/`.md`/`.markdown` path. Mirrors the client-side
 * `isViewableText` check (attachments.ts).
 */
function isTextLikeFile(a: Attachment): boolean {
  if (a.kind !== 'file' || a.file_path === null) return false;
  if ((a.mime_type ?? '').startsWith('text/')) return true;
  return /\.(txt|md|markdown)$/i.test(a.file_path);
}

/** True for markdown files (server-rendered `html` in the content response). */
function isMarkdownFile(a: Attachment): boolean {
  const mime = (a.mime_type ?? '').toLowerCase();
  if (mime === 'text/markdown' || mime === 'text/md') return true;
  return /\.(md|markdown)$/i.test(a.file_path ?? '');
}

/**
 * Read the content of a text-like attachment (docs/03-server-api.md §11):
 * the text (truncated at {@link CONTENT_TEXT_MAX_CHARS}) and, for markdown
 * files, the server-rendered html. Non-text attachments return `text: null`.
 *
 * The backing file is read as a bounded UTF-8 prefix
 * ({@link CONTENT_TEXT_MAX_BYTES} bytes, ≤ {@link CONTENT_TEXT_MAX_CHARS}
 * characters) rather than whole — a multi-hundred-MB `.log`/`.txt` no longer
 * spikes memory just to be truncated (ошибка 0dbe5d72). Response contract
 * (`text`/`html`/`truncated`) is unchanged.
 *
 * The backing file is read only when the server stores it (ошибка 079163d8):
 * a path outside the network's `attachments/` directory — unless external paths
 * are enabled by the server setting — is refused with the same `NOT_FOUND`
 * contract as {@link getAttachmentRawByPath}; the file is not touched.
 *
 * Throws `NOT_FOUND` (404) for a missing attachment and for a file the server
 * does not store; `VALIDATION_ERROR` (422) when the backing file cannot be read.
 */
export function getAttachmentContent(ndb: NetworkDb, id: string): AttachmentContent {
  const a = getAttachmentOrThrow(ndb, id);
  if (!isTextLikeFile(a)) {
    return { mime_type: a.mime_type, text: null, html: null, truncated: false };
  }
  assertAttachmentFileServiceable(ndb, a.file_path!);
  let raw: string;
  try {
    raw = readUtf8Prefix(a.file_path!, CONTENT_TEXT_MAX_BYTES);
  } catch {
    throw new EtnError('VALIDATION_ERROR', "the attachment file is not readable", {
      field: 'file_path',
    });
  }
  const truncated = raw.length > CONTENT_TEXT_MAX_CHARS;
  const text = truncated ? raw.slice(0, CONTENT_TEXT_MAX_CHARS) : raw;
  const html = isMarkdownFile(a) ? renderMarkdown(text) : null;
  return { mime_type: a.mime_type, text, html, truncated };
}

/**
 * A server-stored attachment file resolved for streaming (remote clients).
 * `filename` is the base name of the stored copy; `mime_type` falls back to
 * `application/octet-stream` when the row carries no hint. The bytes are
 * **not** read here — the route pipes {@link filePath} with `createReadStream`
 * (ошибка 24d75c96: больше нет чтения файла целиком в память), and
 * {@link size} feeds `content-length`.
 */
export interface AttachmentRawFile {
  mime_type: string;
  filename: string;
  /** Absolute path of the stored file — streamed by the route. */
  filePath: string;
  /** Size in bytes from `stat` — used for `content-length`. */
  size: number;
}

/**
 * Resolve a server-stored attachment file by its absolute `file_path` (the
 * path the `etnimg:` scheme of a remote client resolves to) for streaming.
 *
 * Only files whose **real** path lies inside the network's `attachments/`
 * directory are served (ошибка 378341fd, остаток границы 079163d8): the path
 * resolves through {@link resolveServerStoredAttachmentPath}, so a symlink or
 * junction inside the directory leading outside is refused, and the stream
 * reads the resolved REAL path, not the original link. The
 * `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` setting never widens the stream: it
 * permits content reads/writes only, raw bytes are always server-stored.
 *
 * Throws `NOT_FOUND` (404) when the path is relative, outside the
 * stored-files directory (including via a link) or no `kind='file'`
 * attachment resolves to the path; `VALIDATION_ERROR` (422) when the backing
 * file is missing or its size cannot be read — the missing file inside the
 * directory keeps the existing `422` contract.
 */
export function getAttachmentRawByPath(ndb: NetworkDb, filePath: string): AttachmentRawFile {
  const resolved = path.resolve(filePath);
  // Не серверное место (относительный путь, внешний путь, ссылка наружу) —
  // 404 ДО запроса к БД. Отсутствующий файл ВНУТРИ каталога — по-прежнему
  // серверное место: сверка со строкой вложения и прежний 422 ниже.
  const real = resolveServerStoredAttachmentPath(ndb, filePath);
  const missingInServerPlace =
    real === null && !existsSync(filePath) && isPathParentInsideStoredDir(ndb, filePath);
  if (real === null && !missingInServerPlace) {
    throw new EtnError('NOT_FOUND', "the attachment file was not found", { field: 'path' });
  }
  const rows = ndb
    .prepare("SELECT mime_type, file_path FROM attachments_v WHERE kind = 'file' AND file_path IS NOT NULL")
    .all() as { mime_type: string | null; file_path: string }[];
  const row = rows.find((r) => samePathOnPlatform(r.file_path, resolved));
  if (row === undefined) {
    throw new EtnError('NOT_FOUND', "the attachment file was not found", { field: 'path' });
  }
  if (real === null) {
    throw new EtnError('VALIDATION_ERROR', "the attachment file is not readable", {
      field: 'path',
    });
  }
  let size: number;
  try {
    size = statSync(real).size;
  } catch {
    throw new EtnError('VALIDATION_ERROR', "the attachment file is not readable", {
      field: 'path',
    });
  }
  return {
    mime_type: row.mime_type ?? 'application/octet-stream',
    filename: path.basename(resolved),
    filePath: real,
    size,
  };
}

/**
 * Серверная копия файла вложения ПО ИДЕНТИФИКАТОРУ вложения (0.17.2, задача
 * 0ba37e4d, операция `1f0f3d55`): стабильный адрес
 * `GET /networks/{nid}/attachments/{id}/raw` для готовой команды
 * `attachments.download` (задача df30be9e).
 *
 * Отдаётся только серверная копия внутри каталога вложений сети: путь
 * разрешается через {@link resolveServerStoredAttachmentPath}, поэтому путь
 * вне каталога (путь ОС клиента), ссылка наружу и потерянная копия — `404
 * NOT_FOUND` с `details.reason = "no_file"` без раскрытия пути. Настройка
 * `ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS` поток не расширяет (ошибка 079163d8):
 * она разрешает только чтение/запись `…/content`. Вложения нет в слое —
 * `details.reason = "not_found"` (различать причины безопасно: само
 * существование вложения видно через `attachments.list`).
 *
 * Байты не читаются: маршрут отдаёт {@link AttachmentRawFile.filePath}
 * потоком (`createReadStream`), `size` — из `stat`.
 */
export function getAttachmentRawById(ndb: NetworkDb, id: string): AttachmentRawFile {
  const attachment = getAttachment(ndb, id);
  if (attachment === null) {
    throw new EtnError('NOT_FOUND', 'the attachment was not found', {
      entity: 'attachment',
      id,
      reason: 'not_found',
    });
  }
  const filePath = attachment.file_path;
  if (attachment.kind !== 'file' || filePath === null) {
    throw new EtnError('NOT_FOUND', 'the attachment file was not found', {
      field: 'file_path',
      reason: 'no_file',
    });
  }
  const real = resolveServerStoredAttachmentPath(ndb, filePath);
  if (real === null) {
    throw new EtnError('NOT_FOUND', 'the attachment file was not found', {
      field: 'file_path',
      reason: 'no_file',
    });
  }
  let size: number;
  try {
    size = statSync(real).size;
  } catch {
    throw new EtnError('NOT_FOUND', 'the attachment file was not found', {
      field: 'file_path',
      reason: 'no_file',
    });
  }
  const title = attachment.title?.trim() ?? '';
  return {
    mime_type: attachment.mime_type ?? 'application/octet-stream',
    filename: title !== '' ? title : path.basename(real),
    filePath: real,
    size,
  };
}

/**
 * Подготовленная замена файла вложения (аудит 12.12.2026, задача d8252cfa):
 * новые байты лежат во временном файле рядом с целевым, прежние — в резервной
 * копии, целевой файл до {@link commit} не тронут.
 *
 * Порядок использования внутри транзакции: подготовить замену → выполнить
 * изменения БД (`materializeShadow` + `UPDATE`) → {@link commit} (подмена
 * файла) → вернуться из транзакции. Успешный коммит БД и подмена файла
 * происходят вместе; при исключении транзакция откатывается, а
 * {@link dispose} `restore: true` возвращает прежние байты и убирает
 * временные файлы.
 */
interface StagedFileReplacement {
  /** Подменить целевой файл новыми байтами (атомарный `rename` поверх). */
  commit(): void;
  /**
   * Убрать временные файлы. `restore: true` — транзакция не состоялась:
   * вернуть прежние байты, если подмена уже произошла.
   */
  dispose(restore: boolean): void;
}

/**
 * Разложить новую версию файла по временным файлам в каталоге цели: `.tmp` с
 * новыми байтами и `.bak` с прежними (копией). Ничего не меняет в целевом
 * файле — подмену делает {@link StagedFileReplacement.commit}.
 *
 * Временные файлы — в том же каталоге, что и цель: `rename` не работает между
 * томами. На Windows `fs.renameSync` заменяет существующий файл (`MoveFileEx`
 * с `MOVEFILE_REPLACE_EXISTING`); если файл заперт другим процессом, `rename`
 * падает — цель при этом не тронута, транзакция откатится.
 *
 * Сбой подготовки — `VALIDATION_ERROR` (422) `field: 'file_path'`, как у
 * прежней прямой записи; временные файлы удаляются.
 */
function stageFileReplacement(targetPath: string, buffer: Buffer): StagedFileReplacement {
  const dir = path.dirname(targetPath);
  const token = randomUUID();
  const tempPath = path.join(dir, `.etn-attachment-${token}.tmp`);
  const backupPath = path.join(dir, `.etn-attachment-${token}.bak`);
  const drop = (filePath: string): void => {
    try {
      rmSync(filePath, { force: true });
    } catch {
      // Уборка временного файла не должна подменять исходную ошибку.
    }
  };
  const writeFailed = (): EtnError =>
    new EtnError('VALIDATION_ERROR', "failed to write the attachment file", {
      field: 'file_path',
    });

  try {
    writeFileSync(tempPath, buffer);
  } catch {
    drop(tempPath);
    throw writeFailed();
  }
  let replaced = false;
  try {
    // Прежние байты сохраняются копией: целевой файл остаётся на месте и
    // читается, пока транзакция не завершилась.
    copyFileSync(targetPath, backupPath);
  } catch {
    drop(tempPath);
    drop(backupPath);
    throw writeFailed();
  }

  return {
    commit(): void {
      try {
        renameSync(tempPath, targetPath);
      } catch {
        drop(tempPath);
        drop(backupPath);
        throw writeFailed();
      }
      replaced = true;
    },
    dispose(restore: boolean): void {
      if (restore && replaced) {
        try {
          // Возврат прежних байтов — тоже подменой, а не записью поверх.
          renameSync(backupPath, targetPath);
        } catch {
          try {
            copyFileSync(backupPath, targetPath);
          } catch {
            // Файл вернуть не удалось — резервную копию НЕ удаляем: старые
            // байты остаются на диске для ручного восстановления.
            drop(tempPath);
            return;
          }
        }
      }
      drop(tempPath);
      drop(backupPath);
    },
  };
}

/**
 * Overwrite the file of a text-like attachment (docs/03-server-api.md §11).
 * Decodes `data_base64` (≤10 MiB), writes it to `file_path` and refreshes
 * `file_size`/`mime_type` in the row. Last-write-wins (no version column).
 *
 * The file is written only when the server stores it (ошибка 079163d8): a path
 * outside the network's `attachments/` directory — unless external paths are
 * enabled by the server setting — is refused BEFORE decoding and writing, with
 * the same `NOT_FOUND` contract as {@link getAttachmentContent}; the file and
 * the row are left untouched. The bytes go to the RESOLVED real path
 * ({@link resolveServerStoredAttachmentPath}) rather than the stored link, so a
 * symlink/junction inside the directory cannot redirect the write; an external
 * path enabled by the setting keeps being written by its absolute path.
 *
 * The target file must already exist and be a regular file (аудит 12.12.2026,
 * остаток K2 ошибки 079163d8): a missing file inside the directory keeps the
 * pre-existing `VALIDATION_ERROR` (422) of the read side instead of being
 * created by the write; the row, events and journal stay untouched.
 *
 * The file and the row are replaced atomically (задача d8252cfa): the new bytes
 * are staged in a temporary file in the same directory, the row is updated
 * inside the transaction, and then the target file is replaced by `rename`
 * still inside the transaction. On any exception the transaction rolls back,
 * `dispose(true)` restores the previous bytes and removes temporary files; a
 * commit failure after the rename is compensated the same way.
 *
 * Throws `NOT_FOUND` (404), `VALIDATION_ERROR` (422) for a non-text
 * attachment, a missing/non-regular file, a bad payload, an unwritable file or
 * a markdown body longer than the renderer limit (checked before the file/row
 * are touched, error 9f2e94b0).
 */
export function updateAttachmentContent(
  ndb: NetworkDb,
  id: string,
  input: AttachmentContentUpdateInput,
  actorUserId: string | null = null,
): AttachmentContentUpdateResult {
  // Стадия замены видна внешнему catch: коммит транзакции выполняется ПОСЛЕ
  // возврата колбэка, и его сбой должен вернуть прежние байты.
  let staging: StagedFileReplacement | undefined;
  try {
    const result = ndb.transaction(() => {
      enforceAttachmentLocks(ndb, id, actorUserId);
      const current = getAttachmentOrThrow(ndb, id);
      if (!isTextLikeFile(current)) {
        throw new EtnError(
          'VALIDATION_ERROR',
          "content is available only for text attachments",
          { field: 'id' },
        );
      }
      assertAttachmentFileServiceable(ndb, current.file_path!);

      // K2 (аудит 12.12.2026): отсутствующий файл внутри каталога — 422 и для
      // чтения, и для записи; без проверки `writeFileSync` создал бы файл.
      // Проверка идёт после границы и ДО декодирования/записи; путь — тот же
      // РАЗРЕШЁННЫЙ, по которому пойдёт запись.
      const targetPath =
        resolveServerStoredAttachmentPath(ndb, current.file_path!) ??
        path.resolve(current.file_path!);
      if (!isResolvableFile(targetPath)) {
        throw new EtnError('VALIDATION_ERROR', "the attachment file is not readable", {
          field: 'file_path',
        });
      }

      const b64 = input.data_base64.replace(/^data:[^,]*,/, '').trim();
      if (b64 === '' || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) {
        throw new EtnError('VALIDATION_ERROR', 'data_base64 must be base64 content', {
          field: 'data_base64',
        });
      }
      const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
      const bytes = Math.floor((b64.length * 3) / 4) - padding;
      if (bytes < 0 || bytes > ATTACHMENT_FILE_MAX_BYTES) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `file exceeds the ${ATTACHMENT_FILE_MAX_BYTES} byte limit (${bytes})`,
          { field: 'data_base64', limit: ATTACHMENT_FILE_MAX_BYTES },
        );
      }
      const buffer = Buffer.from(b64, 'base64');
      if (buffer.length !== bytes) {
        throw new EtnError('VALIDATION_ERROR', 'data_base64 is not valid base64', {
          field: 'data_base64',
        });
      }

      const nextMime =
        input.mime_type !== undefined && input.mime_type.trim() !== ''
          ? input.mime_type.trim().toLowerCase()
          : current.mime_type;
      const text = buffer.toString('utf8');
      const markdown = isMarkdownFile({ ...current, mime_type: nextMime });
      // Лимит рендера проверяется ДО `renderMarkdown` (ошибка 9f2e94b0, тот же
      // класс, что уже исправленный 2764d7bb): единый рендерер отвергает источник
      // длиннее DEFAULT_MAX_LENGTH обычным `Error`, который глобальный обработчик
      // мапит в 500 INTERNAL. Это клиентская ошибка ввода, а не внутренняя.
      // Граница включительна: ровно DEFAULT_MAX_LENGTH символов допустимо.
      if (markdown && text.length > DEFAULT_MAX_LENGTH) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `the attachment content exceeds the render limit (${text.length} > ${DEFAULT_MAX_LENGTH} characters).`,
          { field: 'data_base64', limit: DEFAULT_MAX_LENGTH },
        );
      }
      // Рендер — тоже до записи: любой его сбой не должен оставлять
      // перезаписанный файл при откатанной транзакции (рассогласование файла и БД).
      const html = markdown ? renderMarkdown(text) : null;

      staging = stageFileReplacement(targetPath, buffer);

      // Запись контента — это правка вложения: обновляем `updated_by` и
      // `updated_at_ms` (требование e6d4165e; ISO-колонки `updated_at` у
      // `attachments` исторически нет). Актор — создатель вложения; смена
      // владельца файла идёт отдельным PATCH и имеет своего актора через REST/MCP.
      const nowMs = Date.now();
      materializeShadow(ndb, 'attachments', id);
      ndb
        .prepare(
          'UPDATE attachments SET file_size = ?, mime_type = ?, updated_by = ?, updated_at_ms = ? WHERE id = ? AND layer_id = ?',
        )
        .run(buffer.length, nextMime, current.updated_by || current.created_by, nowMs, id, ndb.layerId);

      // Подмена файла — после успешных изменений БД, но ДО коммита: откат
      // транзакции компенсируется возвратом прежних байтов во внешнем catch.
      staging.commit();
      return { html };
    });
    staging?.dispose(false);
    return result;
  } catch (err) {
    staging?.dispose(true);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// URL enrichment (title + favicon), workplan L1
// ---------------------------------------------------------------------------

/** Fetch timeout for page/icon requests. */
const ENRICH_TIMEOUT_MS = 4000;
/** Max bytes of HTML read for title/favicon extraction. */
const ENRICH_HTML_MAX_BYTES = 512 * 1024;
/** Max favicon bytes stored as a `data:` URL. */
const FAVICON_MAX_BYTES = 64 * 1024;

/** Extract `<title>` text from an HTML document (null when absent/empty). */
export function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (match === null || match[1] === undefined) return null;
  const decoded = match[1]
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return decoded === '' ? null : decoded.slice(0, 300);
}

/**
 * Resolve the favicon URL declared by `link rel=…icon…` elements, falling back
 * to `/favicon.ico` at the site root. Returns an absolute URL or null.
 */
export function extractFaviconUrl(html: string, baseUrl: string): string | null {
  const attr = (tag: string, name: string): string => {
    const m = new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i').exec(tag);
    return (m?.[2] ?? m?.[3] ?? m?.[4] ?? '').trim();
  };
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    const rel = attr(tag, 'rel').toLowerCase();
    const relOk = rel
      .split(/\s+/)
      .some((r) => r === 'icon' || r === 'shortcut' || r === 'apple-touch-icon');
    if (!relOk) continue;
    const href = attr(tag, 'href');
    if (href === '') continue;
    try {
      return new URL(href, baseUrl).toString();
    } catch {
      // malformed href — try the next link tag
    }
  }
  try {
    return new URL('/favicon.ico', baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * Best-effort enrichment of a URL attachment (03-server-api.md §11): fetch the
 * page, fill the missing `title` from `<title>` and store the site favicon as
 * a `data:` URL in `icon`. Network failures are silently ignored — the
 * attachment stays as created.
 */
export async function enrichUrlAttachment(
  ndb: NetworkDb,
  attachment: Attachment,
  fetchImpl: typeof fetch = fetch,
): Promise<Attachment> {
  if (attachment.kind !== 'url' || attachment.url === null) return attachment;
  const changes: { title?: string; icon?: string | null } = {};
  try {
    const res = await fetchImpl(attachment.url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(ENRICH_TIMEOUT_MS),
      headers: { 'user-agent': 'ETN-attachment-enricher' },
    });
    if (res.ok && (res.headers.get('content-type') ?? '').includes('text/html')) {
      const html = (await res.text()).slice(0, ENRICH_HTML_MAX_BYTES);
      if (attachment.title === null) {
        const title = extractHtmlTitle(html);
        if (title !== null) changes.title = title;
      }
      const iconUrl = extractFaviconUrl(html, attachment.url);
      if (iconUrl !== null) {
        const icon = await fetchFavicon(fetchImpl, iconUrl);
        if (icon !== null) changes.icon = icon;
      }
    }
  } catch {
    return attachment;
  }
  if (changes.title === undefined && changes.icon === undefined) return attachment;
  try {
    // URL enrichment is triggered by the same user who created the attachment;
    // attribute the auto-update to them so the timeline shows the moment.
    return updateAttachment(ndb, attachment.id, changes, attachment.created_by);
  } catch {
    return attachment;
  }
}

/** Fetch a favicon and encode it as a `data:` URL (null when unusable). */
async function fetchFavicon(fetchImpl: typeof fetch, url: string): Promise<string | null> {
  try {
    const res = await fetchImpl(url, {
      redirect: 'follow',
      signal: AbortSignal.timeout(ENRICH_TIMEOUT_MS),
      headers: { 'user-agent': 'ETN-attachment-enricher' },
    });
    if (!res.ok) return null;
    const mime = (res.headers.get('content-type') ?? '').split(';')[0]!.trim();
    if (!mime.startsWith('image/')) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0 || buf.length > FAVICON_MAX_BYTES) return null;
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    return null;
  }
}
