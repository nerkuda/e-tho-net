/**
 * Comment domain service (task C7, docs/03-server-api.md §10,
 * docs/02-data-model.md §3.8).
 *
 * Comments are polymorphic: they attach to thoughts or links. A chronological
 * comment may be attached to **several** owners at once (L20): the m2m table
 * `comment_targets` holds the full set, while `comments.owner_type/owner_id`
 * keep the primary (first) attachment. Two kinds exist:
 *   * `permanent` — at most **one** per owner (enforced by the partial unique
 *     index `idx_comments_permanent_one`) and always exactly one target;
 *     `valid_from = created_at`, `valid_to = NULL`. Уникальность — ПО ЦЕПОЧКЕ
 *     слоёв: логический id выводится детерминированно от владельца
 *     (`db/comment-permanent-id.ts`, ошибка 46b93145), поэтому слой и основа
 *     сходятся в один id, а не заводят по строке.
 *   * `chronological` — unrestricted count; carries `valid_from`/`valid_to`
 *     (always full UTC instants; `valid_to` is never empty — unset equals
 *     `valid_from`, 0.10.1) and 1..N targets. Detaching the last target
 *     re-attaches the comment to the network HOME thought.
 *
 * The server renders and caches `body_html` from `body_md` via the safe
 * {@link renderMarkdown} renderer. Mutating calls accept an optional
 * `expectedVersion` for the `If-Match` optimistic-concurrency contract.
 */

import { randomUUID } from 'node:crypto';

import {
  CHRONO_PREVIEW_MAX_ENTRIES,
  COMMENT_KINDS,
  COMMENT_OWNER_TYPES,
  COMMENT_PREVIEW_CHARS,
  COMMENT_TARGETS_MAX,
  EtnError,
  type Comment,
  type CommentInput,
  type CommentKind,
  type CommentOwnerType,
  type CommentTarget,
  type CommentUpdateInput,
  type CommentsPreview,
  type MutationWarning,
  type PermanentCommentFull,
  type PermanentCommentPreview,
} from '@etn/shared';

import {
  activeEditDate,
  ownerHistoryMoment,
  resolveEditDate,
  withEditDate,
} from './history-date.js';

import { DEFAULT_MAX_LENGTH, renderMarkdown } from '@etn/markdown';

import { applySectionOps, type EditOp } from './markdown-sections.js';
import { queryTargets } from './comment-targets.js';
import { normaliseInstant } from './dates.js';
import { enforceLock } from './lock-service.js';
import { getHomeThoughtId } from './network-structure-service.js';
import type { BodyExpander } from './transclusion-service.js';
import { transclusionLossWarning } from './transclusion-service.js';
import type { NetworkDb } from '../db/network-db.js';
import { permanentCommentId } from '../db/comment-permanent-id.js';
import {
  deleteRowLayered,
  isBaseContext,
  materializeShadow,
  materializeTombstone,
} from '../db/layer-write.js';
import { queueTaskReparse } from './task-projection.js';

/** Raw `comments` row shape (dates as strings, no booleans). */
interface CommentRow {
  id: string;
  owner_type: string;
  owner_id: string;
  kind: string;
  title: string | null;
  body_md: string;
  body_html: string;
  valid_from: string;
  valid_to: string | null;
  use_time: number;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  created_at_ms: number;
  updated_at_ms: number;
}

/** Convert a raw row into a {@link Comment} (targets are attached separately). */
function rowToComment(row: CommentRow, targets: CommentTarget[] = []): Comment {
  return {
    id: row.id,
    owner_type: row.owner_type as CommentOwnerType,
    owner_id: row.owner_id,
    targets: orderTargets(row, targets),
    kind: row.kind as CommentKind,
    title: row.title,
    body_md: row.body_md,
    body_html: row.body_html,
    valid_from: row.valid_from,
    valid_to: row.valid_to,
    use_time: row.use_time === 1,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
    created_at_ms: row.created_at_ms,
    updated_at_ms: row.updated_at_ms,
  };
}

/** Stable targets order: the primary owner first, then the rest as stored. */
function orderTargets(row: { owner_type: string; owner_id: string }, targets: CommentTarget[]): CommentTarget[] {
  const primary = targets.filter((t) => t.owner_type === row.owner_type && t.owner_id === row.owner_id);
  const rest = targets.filter((t) => t.owner_type !== row.owner_type || t.owner_id !== row.owner_id);
  return [...primary, ...rest];
}

/**
 * Load the m2m targets of the given comments in one query, grouped by comment
 * id. Строки целей читает общий SQL-слой резолвера (0.15.4, задача 6af1be50);
 * комментарий без строк целей падает на первичного владельца — у comments-API
 * держится инвариант «at least one target» (у хроники подстановки нет,
 * ADR db88d819).
 */
function loadTargets(
  ndb: NetworkDb,
  rows: Array<{ id: string; owner_type: string; owner_id: string }>,
): Map<string, CommentTarget[]> {
  const map = queryTargets(
    ndb,
    rows.map((r) => r.id),
  );
  for (const r of rows) {
    if (!map.has(r.id)) {
      map.set(r.id, [{ owner_type: r.owner_type as CommentOwnerType, owner_id: r.owner_id }]);
    }
  }
  return map;
}

/** Validate a comment kind against the enum tuple. */
function validateKind(kind: unknown): CommentKind {
  if (typeof kind !== 'string' || !(COMMENT_KINDS as readonly string[]).includes(kind)) {
    throw new EtnError('VALIDATION_ERROR', `invalid comment kind: ${String(kind)}`, {
      field: 'kind',
      allowed: COMMENT_KINDS,
    });
  }
  return kind as CommentKind;
}

/** Validate a polymorphic owner type against the enum tuple. */
function validateOwnerType(ownerType: unknown): CommentOwnerType {
  if (
    typeof ownerType !== 'string' ||
    !(COMMENT_OWNER_TYPES as readonly string[]).includes(ownerType)
  ) {
    throw new EtnError('VALIDATION_ERROR', `invalid owner_type: ${String(ownerType)}`, {
      field: 'owner_type',
      allowed: COMMENT_OWNER_TYPES,
    });
  }
  return ownerType as CommentOwnerType;
}

/**
 * Хронологическая запись принадлежит только мыслям: у ребра остаётся лишь
 * постоянный комментарий (ADR 45f3d9a4, решение заказчика 16.12.2026,
 * ошибка 4fecb0c6). Запрет стоит на общем доменном входе создания, поэтому
 * его получают оба фасада — REST (`POST /links/:id/comments`,
 * `POST /comments`, `POST /comments/:id/targets`) и MCP. Отказ — до записи
 * строк: `VALIDATION_ERROR` в терминах владельца (`details.reason` —
 * машиночитаемая причина для клиента). Уже созданные записи не удаляются:
 * чтение, правка, отвязка и перенос слоями легаси-строк работают. Импорт
 * `.etnx` этим запретом пока не закрыт: записи с первичным владельцем-связью
 * пропускаются (`import-service.ts:2449-2459`), а записи с целью-мыслью и
 * целью-связью переносятся с привязкой к связи (`:2469-2470`) — остаток
 * класса заведён ошибкой 80cb9639-c5f1-4493-b678-4845af2cab24 (0.17.3,
 * вместе с переделкой импорта).
 */
function assertChronologyHasNoLinkOwners(
  kind: CommentKind,
  targets: readonly CommentTarget[],
): void {
  if (kind !== 'chronological') return;
  const linkTarget = targets.find((t) => t.owner_type === 'link');
  if (linkTarget === undefined) return;
  throw new EtnError(
    'VALIDATION_ERROR',
    'a link has no chronology: a chronological entry can belong only to thoughts',
    {
      field: 'targets',
      reason: 'link_chronology_not_supported',
      owner_type: 'link',
      owner_id: linkTarget.owner_id,
    },
  );
}

/**
 * Лимит рендера тела комментария (ошибка 2764d7bb, требование 99055dba):
 * единый рендерер `@etn/markdown` отвергает источник длиннее
 * {@link DEFAULT_MAX_LENGTH} обычным `Error`, который глобальный обработчик
 * превращал в `500 INTERNAL`. Проверяем длину ДО рендера и отвечаем
 * `422 VALIDATION_ERROR` с `details.field` — это клиентская ошибка ввода, а не
 * внутренняя. Граница включительна: ровно {@link DEFAULT_MAX_LENGTH} символов
 * допустимо, отвергается только превышение.
 *
 * @param bodyMd - тело в формате Markdown.
 * @param field - путь поля тела в исходном запросе для `details.field`
 *   (`body_md` для `POST /comments`, `comment.body_md` для `POST /thoughts`).
 */
function assertBodyWithinRenderLimit(bodyMd: string, field: string): void {
  if (bodyMd.length > DEFAULT_MAX_LENGTH) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `body_md exceeds the render limit (${bodyMd.length} > ${DEFAULT_MAX_LENGTH} characters).`,
      { field, limit: DEFAULT_MAX_LENGTH },
    );
  }
}

/**
 * Опции создания комментария.
 */
export interface CreateCommentOptions {
  /**
   * Путь поля тела в исходном запросе для `details.field` при превышении лимита
   * рендера (ошибка 2764d7bb). По умолчанию `body_md`.
   */
  bodyField?: string;
}

/**
 * Object-lock enforcement for comment writes (ошибка 68be6829, требование
 * `647fa34a`, ADR `fdb1a271`). Комментарий — часть содержимого своего
 * владельца, поэтому запись в комментарий (создание/правка/удаление) обязана
 * подчиняться тому же захвату, что и правка самой мысли: пока владелец-мысль
 * захвачен другим участником, сервер отвечает `409 LOCKED`. Ранее `enforceLock`
 * вызывался только в `thought-service` — правка комментария захваченной мысли
 * проходила мимо блокировки, из-за чего запись блока трансклюзии в источник не
 * отклонялась.
 *
 * Проверяются все цели комментария (`comment_targets`, L20): блокировка любой
 * из них запрещает запись. Ребро-владелец (инлайн-комментарий связи) тоже
 * проверяется — тип сущности берётся из цели. Если передан `commentId`,
 * проверяется и захват самого комментария (`entity_type = 'comment'`):
 * требование f8d55c19 называет постоянный/хроно-комментарий объектом захвата
 * (остаток 4ba7e788, п.6) — захват комментария другим участником обязан
 * возвращать `LOCKED` до сверки версии, как и захват его владельца.
 * `actorUserId = null` пропускает проверку (системные операции), как и в
 * {@link enforceLock}.
 */
export function enforceCommentLocks(
  ndb: NetworkDb,
  targets: readonly CommentTarget[],
  actorUserId: string | null,
  commentId?: string,
): void {
  if (commentId !== undefined) {
    enforceLock(ndb, 'comment', commentId, actorUserId);
  }
  for (const t of targets) {
    enforceLock(ndb, t.owner_type, t.owner_id, actorUserId);
  }
}

/**
 * Ensure the polymorphic owner exists. Comments have no SQL FK, so this guard
 * prevents orphaned comments and gives the caller a precise 404. Reads through
 * the layer-resolving views (13-layers.md §4.2): an owner tombstoned in the
 * connection's layer is a valid 404 for a layer-scoped comment.
 */
function ensureOwnerExists(ndb: NetworkDb, ownerType: CommentOwnerType, ownerId: string): void {
  const table = ownerType === 'thought' ? 'thoughts_v' : 'links_v';
  const row = ndb.prepare(`SELECT 1 FROM ${table} WHERE id = ? LIMIT 1`).get(ownerId);
  if (!row) {
    throw new EtnError('NOT_FOUND', `${ownerType} ${ownerId} not found`, {
      entity: ownerType,
      id: ownerId,
    });
  }
}

/**
 * Сдвинуть «последнюю активность» владельца при изменении его комментариев
 * (ошибка 228df7a4): добавление/правка/удаление комментария меняет хронологию
 * владельца, поэтому `updated_at`/`updated_at_ms`/`updated_by` обязаны
 * обновиться — иначе фильтры и сортировки по `updated_at` не видят свежую
 * запись, а карточка выглядит «не обновлявшейся».
 *
 * `version` НЕ трогаем: ревизия содержимого владельца (для optimistic
 * concurrency, требование c9cd976b) от активности комментариев не меняется —
 * правка комментария роняет свою версию сама. Это осознанное отличие от
 * `touchOwner` в `property-service.ts`, где правка значения приравнена к правке
 * владельца требованием e6d4165e (там версия растёт).
 *
 * Открывает теневую копию владельца в текущем слое (S4) и обновляет только
 * строку этого слоя — как остальные доменные записи.
 *
 * Поля истории таймлапса (`content_changed_at`/`actuality_changed_at`, ADR
 * b1a6fe13) НЕ трогает: активность от хронологической записи — не правка
 * содержимого и не смена актуальности.
 */
function touchOwnerActivity(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  actorUserId: string,
): void {
  const table = ownerType === 'thought' ? 'thoughts' : 'links';
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  materializeShadow(ndb, table, ownerId);
  ndb
    .prepare(
      `UPDATE ${table} SET updated_at = ?, updated_by = ?, updated_at_ms = ? WHERE id = ? AND layer_id = ?`,
    )
    .run(now, actorUserId, nowMs, ownerId, ndb.layerId);
}

/**
 * Постоянный комментарий — содержимое владельца: создание/правка/удаление
 * сдвигает `content_changed_at` вместе с активностью (ADR b1a6fe13, задача
 * db54196a). Хронологические записи идут мимо — через `touchOwnerActivity`.
 */
function touchOwnerContent(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  actorUserId: string,
): void {
  const table = ownerType === 'thought' ? 'thoughts' : 'links';
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const hist = ownerHistoryMoment(ndb, table, ownerId, { nowMs, now });
  materializeShadow(ndb, table, ownerId);
  ndb
    .prepare(
      `UPDATE ${table} SET updated_at = ?, updated_by = ?, updated_at_ms = ?, content_changed_at = ?
       WHERE id = ? AND layer_id = ?`,
    )
    .run(now, actorUserId, nowMs, hist.now, ownerId, ndb.layerId);
}

/** Return a comment by id, or `null` when absent. */
export function getComment(ndb: NetworkDb, id: string): Comment | null {
  const row = ndb.prepare('SELECT * FROM comments_v WHERE id = ? LIMIT 1').get(id) as
    CommentRow | undefined;
  if (row === undefined) return null;
  const targets = loadTargets(ndb, [row]).get(id) ?? [];
  return rowToComment(row, targets);
}

/** Return a comment or throw `NOT_FOUND` (404). */
function getCommentOrThrow(ndb: NetworkDb, id: string): Comment {
  const comment = getComment(ndb, id);
  if (!comment) {
    throw new EtnError('NOT_FOUND', `comment ${id} not found`, { entity: 'comment', id });
  }
  return comment;
}

/**
 * Строка `comments_v` вместе с глубиной её слоя в цепочке соединения —
 * ключ порядка для {@link compareCommentRows}.
 */
interface CommentListRow extends CommentRow {
  /** `layer_chain.depth` слоя строки (0 = текущий слой, растёт к основе). */
  layer_depth: number;
}

/**
 * Порядок `listComments`: постоянный комментарий первым; среди нескольких
 * видимых постоянных побеждает строка БЛИЖАЙШЕГО слоя цепочки, затем
 * `valid_from` и `created_at`.
 *
 * Держится в памяти намеренно (ошибка 46bda0e8): `ORDER BY` по представлению
 * `comments_v` с коррелированным подзапросом глубины заставлял планировщик
 * строить temp B-tree и, главное, вместе с прежним OR-предикатом уводил
 * выборку на скан всех комментариев слоя. Набор строк владельца — единицы-
 * десятки, сортировка в JS бесплатна.
 */
function compareCommentRows(a: CommentListRow, b: CommentListRow): number {
  const permanentRank = (row: CommentListRow): number => (row.kind === 'permanent' ? 0 : 1);
  if (permanentRank(a) !== permanentRank(b)) return permanentRank(a) - permanentRank(b);
  if (a.kind === 'permanent' && b.kind === 'permanent' && a.layer_depth !== b.layer_depth) {
    return a.layer_depth - b.layer_depth;
  }
  // ISO-8601-строки сравниваются побайтово так же, как SQLite (`BINARY`).
  if (a.valid_from !== b.valid_from) return a.valid_from < b.valid_from ? -1 : 1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? -1 : 1;
  return 0;
}

/**
 * List comments attached to an owner (docs/03-server-api.md §10) — the primary
 * `owner_type/owner_id` pair plus every m2m attachment in `comment_targets`
 * (L20). The permanent comment (if any) sorts first, then chronological
 * comments ordered by `valid_from` ascending (см. {@link compareCommentRows}).
 *
 * Среди нескольких видимых постоянных комментариев владельца побеждает
 * строка БЛИЖАЙШЕГО слоя цепочки (ошибка ec9918b3): у легаси-данных, где
 * слой и основа завели каждая свою случайную строку, `comments_v` отдаёт два
 * победителя, и прежний порядок (`valid_from`/`created_at`) выбирал
 * произвольную редакцию — «витрины», читающие `listComments(...).find(permanent)`,
 * могли показать устаревший текст. Тот же детерминированный выбор, что в
 * {@link getPermanentRow}.
 *
 * **Две выборки вместо одного OR-предиката (ошибка 46bda0e8).** `listComments`
 * читается клиентом на каждую видимую строку холста/дерева (индикаторы
 * комментариев/вложений), поэтому его стоимость обязана зависеть только от
 * числа комментариев владельца. Предикат
 * `owner = ? OR EXISTS (SELECT … FROM comment_targets_v)` не даёт планировщику
 * OR-оптимизации через temp-представление: план вырождался в
 * `SEARCH t USING INDEX idx_comments_layer (layer_id=?)` — перебор ВСЕХ
 * комментариев видимого слоя (и это на каждую строку экрана). Две отдельные
 * выборки идут индексами `idx_comments_owner`/`idx_comments_chrono` и
 * `idx_comment_targets_owner`; дубли (комментарий, у которого владелец — и
 * первичный, и m2m-цель) схлопываются по `id`. Тест-сторож плана —
 * `comment-service.test.ts` («listComments читает только комментарии
 * владельца»).
 */
export function listComments(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
): Comment[] {
  validateOwnerType(ownerType);
  // Глубина слоя нужна только порядку постоянного комментария
  // (`compareCommentRows`) — берётся по первичному ключу temp-цепочки и только
  // для постоянных строк: CASE не даёт SQLite вычислять подзапрос на каждой
  // хроно-записи (у владельца хроники бывает сотня).
  const depth = `CASE WHEN c.kind = 'permanent'
      THEN (SELECT lc.depth FROM layer_chain lc WHERE lc.layer_id = c.layer_id)
      ELSE 0 END`;
  const byOwner = ndb
    .prepare(
      `SELECT c.*, ${depth} AS layer_depth
       FROM comments_v c
       WHERE c.owner_type = ? AND c.owner_id = ?`,
    )
    .all(ownerType, ownerId) as CommentListRow[];
  const byTarget = ndb
    .prepare(
      `SELECT c.*, ${depth} AS layer_depth
       FROM comment_targets_v ct
       JOIN comments_v c ON c.id = ct.comment_id
       WHERE ct.owner_type = ? AND ct.owner_id = ?`,
    )
    .all(ownerType, ownerId) as CommentListRow[];

  const byId = new Map<string, CommentListRow>();
  for (const row of byOwner) byId.set(row.id, row);
  for (const row of byTarget) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  const rows = [...byId.values()].sort(compareCommentRows);
  const targets = loadTargets(ndb, rows);
  return rows.map((row) => rowToComment(row, targets.get(row.id) ?? []));
}

/** Строка-победитель постоянного комментария владельца (без метаданных обрезки). */
interface PermanentCommentRow {
  id: string;
  body_md: string;
  valid_from: string;
  created_at: string;
  updated_at: string;
}

/**
 * Детерминированно выбрать видимый постоянный комментарий владельца
 * (ошибка a7d3ef19, 0.12.1).
 *
 * Частичный уникальный индекс `idx_comments_permanent_one` обеспечивает
 * единственность постоянного комментария лишь В ПРЕДЕЛАХ ОДНОГО слоя
 * (`owner_type, owner_id, layer_id`). Уникальности по цепочке слоёв нет:
 * если слой завёл свой постоянный комментарий (новый логический `id`), пока
 * в основе появлялся комментарий того же владельца, в контексте слоя
 * `comments_v` отдаёт ДВЕ строки-победителя (по одной на логический `id`).
 * Прежний `LIMIT 1` без `ORDER BY` выбирал произвольную из них — «витрины»
 * (`etn.instructions`, `meta.permanent`, `comment_preview`) могли показать
 * чужую редакцию комментария.
 *
 * Порядок — по семантике слоёв ETN (13-layers.md §4.1): побеждает строка из
 * БЛИЖАЙШЕГО слоя цепочки (`layer_chain.depth` минимальна), то есть та, что
 * действительно видима из текущего контекста. Табличка `layer_chain` —
 * per-connection temp-объект (db/layer-chain.ts), доступный тому же соединению.
 * Дополнительные ключи (`updated_at`/`version`/`id`) страхуют от неоднозначности
 * на равной глубине и дают стабильный порядок. Тот же приём, что в
 * `property-service.resolveVisiblePropertyValueId` (ошибка 49d1f5e8), — для
 * естественного ключа, которым у постоянного комментария является владелец.
 */
function getPermanentRow(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
): PermanentCommentRow | undefined {
  return ndb
    .prepare(
      `SELECT c.id, c.body_md, c.valid_from, c.created_at, c.updated_at
       FROM comments_v c
       JOIN layer_chain lc ON lc.layer_id = c.layer_id
       WHERE c.owner_type = ? AND c.owner_id = ? AND c.kind = 'permanent'
       ORDER BY lc.depth ASC, c.updated_at DESC, c.version DESC, c.id ASC
       LIMIT 1`,
    )
    .get(ownerType, ownerId) as PermanentCommentRow | undefined;
}

/**
 * Превью постоянного комментария (tasks N2/N5): `body_md` — первые
 * {@link COMMENT_PREVIEW_CHARS} символов с метаданными обрезки; `null`, когда
 * постоянного комментария нет. Строка-победитель выбирается
 * {@link getPermanentRow} (детерминированно — видимая версия).
 */
export function getPermanentPreview(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  previewChars: number = COMMENT_PREVIEW_CHARS,
  bodyTransform?: BodyExpander,
): PermanentCommentPreview | null {
  validateOwnerType(ownerType);
  const row = getPermanentRow(ndb, ownerType, ownerId);
  if (row === undefined) {
    return null;
  }
  // Трансформация — над ПОЛНЫМ телом, до обрезки превью: иначе развёрнутая
  // трансклюзия разошлась бы с `chars_total`/`truncated` и пробила бы бюджет
  // превью. Транспорт-агностично: REST не передаёт `bodyTransform`.
  const body = bodyTransform === undefined ? row.body_md : bodyTransform(row.body_md);
  const chars_total = body.length;
  const chars_returned = Math.min(chars_total, previewChars);
  return {
    id: row.id,
    body_md: body.slice(0, chars_returned),
    chars_returned,
    chars_total,
    truncated: chars_total > chars_returned,
    valid_from: row.valid_from,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Полный (без обрезки) постоянный комментарий — задача 3ea09a54
 * «Условная обрезка текстов в ответах MCP». Возвращается из
 * `etn.thoughts.get` в `meta.permanent` — единственный случай, когда
 * постоянный комментарий отдаётся целиком без метаданных `chars_*`/
 * `truncated`. Тот же выбор строки, что в {@link getPermanentPreview}
 * ({@link getPermanentRow}), без усечения тела.
 */
export function getPermanentFull(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  bodyTransform?: BodyExpander,
): PermanentCommentFull | null {
  validateOwnerType(ownerType);
  const row = getPermanentRow(ndb, ownerType, ownerId);
  if (row === undefined) {
    return null;
  }
  return {
    id: row.id,
    body_md: bodyTransform === undefined ? row.body_md : bodyTransform(row.body_md),
    valid_from: row.valid_from,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

/**
 * Полностью материализованный ВИДИМЫЙ постоянный комментарий владельца
 * (ошибка ec9918b3) — строка ближайшего слоя цепочки, выбранная
 * {@link getPermanentRow}, в форме {@link Comment} (со `version`, `targets`,
 * `valid_from`/`valid_to`). `null`, когда постоянного комментария нет.
 *
 * Логическая идентичность постоянного комментария — его владелец
 * (`db/comment-permanent-id.ts`), а не суррогатный `id`. У легаси-данных
 * слой и основа могли завести каждая свою строку с РАЗНЫМИ случайными id
 * (до фикса 46b93145) — тогда «витрины» (`etn.instructions`, `meta.permanent`)
 * и по-id чтение (`etn.comments.get { comment_id }`) обязаны сойтись на одной
 * видимой редакции. Возврат именно этой формы позволяет читающим фасадам
 * (MCP/REST) отдать её без второго «сырого» чтения по id.
 */
export function getPermanentComment(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
): Comment | null {
  validateOwnerType(ownerType);
  const row = getPermanentRow(ndb, ownerType, ownerId);
  if (row === undefined) {
    return null;
  }
  return getComment(ndb, row.id);
}

/**
 * Видимый комментарий по id для ЧИТАЮЩИХ фасадов (ошибка ec9918b3). Для
 * хронологической записи идентичность — сам `id`, поэтому возвращается строка
 * как есть. Для постоянного комментария идентичность — владелец: если по
 * запрошенному id видна лишь устаревшая легаси-строка (другой логический ряд
 * того же владельца), отдаётся видимая редакция владельца
 * ({@link getPermanentComment}). Пишущие пути (`updateComment`/`editComment`/
 * `deleteComment`/targets) по-прежнему работают с точным id через
 * {@link getComment} — правка не должна молча уезжать на «чужую» строку.
 */
export function getVisibleComment(ndb: NetworkDb, id: string): Comment | null {
  const comment = getComment(ndb, id);
  if (comment === null || comment.kind !== 'permanent') {
    return comment;
  }
  return getPermanentComment(ndb, comment.owner_type, comment.owner_id) ?? comment;
}

/**
 * Строка хронологического превью — проекция `comments_v` для
 * {@link getCommentsPreview}.
 */
interface ChronoPreviewRow {
  id: string;
  title: string | null;
  body_md: string;
  valid_from: string;
  valid_to: string | null;
  created_by: string;
  created_at: string;
}

/**
 * Порядок хронологического превью: последние записи первыми — `valid_from`
 * DESC, затем `created_at` DESC (docs/03-server-api.md §10); `id` — финальный
 * тай-брейк, чтобы порядок был детерминирован при равных метках (прежний
 * SQL оставлял его планировщику).
 *
 * Держится в памяти намеренно (ошибка cda15fb3): `ORDER BY` + `LIMIT` по
 * представлению `comments_v` вместе с OR-предикатом уводили выборку на скан
 * всех комментариев сети; набор строк владельца — единицы-десятки.
 */
function compareChronoPreviewRows(a: ChronoPreviewRow, b: ChronoPreviewRow): number {
  // ISO-8601-строки сравниваются побайтово так же, как SQLite (`BINARY`).
  if (a.valid_from !== b.valid_from) return a.valid_from < b.valid_from ? 1 : -1;
  if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Хронологические записи, видимые владельцу, — две индексируемые выборки
 * (ошибка cda15fb3). Предикат `owner = ? OR EXISTS (SELECT … FROM
 * comment_targets_v)` не даёт планировщику OR-оптимизации через
 * temp-представление: план вырождался в `SCAN t` — перебор ВСЕХ комментариев
 * видимого слоя на каждый вызов превью (и на COUNT, и на страницу). Тот же
 * класс, что `listComments` (46bda0e8): выборки идут индексами
 * `idx_comments_owner`/`idx_comments_chrono` и `idx_comment_targets_owner`,
 * дубли (комментарий, у которого владелец — и первичный, и m2m-цель)
 * схлопываются по `id`, порядок — {@link compareChronoPreviewRows}.
 */
function loadChronoPreviewRows(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
): ChronoPreviewRow[] {
  const columns = 'c.id, c.title, c.body_md, c.valid_from, c.valid_to, c.created_by, c.created_at';
  const byOwner = ndb
    .prepare(
      `SELECT ${columns} FROM comments_v c
       WHERE c.kind = 'chronological' AND c.owner_type = ? AND c.owner_id = ?`,
    )
    .all(ownerType, ownerId) as ChronoPreviewRow[];
  const byTarget = ndb
    .prepare(
      `SELECT ${columns}
       FROM comment_targets_v ct
       JOIN comments_v c ON c.id = ct.comment_id
       WHERE c.kind = 'chronological' AND ct.owner_type = ? AND ct.owner_id = ?`,
    )
    .all(ownerType, ownerId) as ChronoPreviewRow[];

  const byId = new Map<string, ChronoPreviewRow>();
  for (const row of byOwner) byId.set(row.id, row);
  for (const row of byTarget) {
    if (!byId.has(row.id)) byId.set(row.id, row);
  }
  return [...byId.values()].sort(compareChronoPreviewRows);
}

/**
 * Превью комментариев владельца (task N5, MCP `etn.thoughts.subgraph` с
 * `include_comments`): постоянный — через {@link getPermanentPreview};
 * хронология — последние {@link CHRONO_PREVIEW_MAX_ENTRIES} записей (по
 * `valid_from` DESC, затем `created_at` DESC), каждая с телом не длиннее
 * {@link COMMENT_PREVIEW_CHARS} и метаданными обрезки. Уровень списка несёт
 * `total`/`returned`/`truncated` — агент видит, что записей больше и полные
 * доступны отдельным запросом.
 *
 * Стоимость зависит только от числа комментариев владельца, не сети
 * ({@link loadChronoPreviewRows}, ошибка cda15fb3).
 *
 * Пределы превью настраиваются `previewChars` — обзорные перечни (subgraph)
 * ужимают постоянный комментарий сильнее (600 символов), сохраняя хронологию
 * в {@link COMMENT_PREVIEW_CHARS}.
 */
export function getCommentsPreview(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  previewChars: { permanent?: number; chronological?: number } = {},
  bodyTransform?: BodyExpander,
): CommentsPreview {
  validateOwnerType(ownerType);
  const permanentChars = previewChars.permanent ?? COMMENT_PREVIEW_CHARS;
  const chronoChars = previewChars.chronological ?? COMMENT_PREVIEW_CHARS;
  const permanent = getPermanentPreview(ndb, ownerType, ownerId, permanentChars, bodyTransform);
  const rows = loadChronoPreviewRows(ndb, ownerType, ownerId);
  const total = rows.length;
  const entries = rows.slice(0, CHRONO_PREVIEW_MAX_ENTRIES).map((row) => {
    const body = bodyTransform === undefined ? row.body_md : bodyTransform(row.body_md);
    const chars_total = body.length;
    const chars_returned = Math.min(chars_total, chronoChars);
    return {
      id: row.id,
      title: row.title,
      valid_from: row.valid_from,
      valid_to: row.valid_to,
      created_by: row.created_by,
      created_at: row.created_at,
      body_md: body.slice(0, chars_returned),
      chars_returned,
      chars_total,
      truncated: chars_total > chars_returned,
    };
  });
  return {
    permanent,
    chronological: {
      entries,
      total,
      returned: entries.length,
      truncated: entries.length < total,
    },
  };
}

/**
 * Create a comment attached to a single owner (docs/03-server-api.md §10).
 * Backwards-compatible wrapper over {@link createCommentWithTargets} (L20).
 *
 * @param actorUserId - user creating the comment (recorded as created_by/updated_by).
 */
export function createComment(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  input: CommentInput,
  actorUserId: string,
  options: CreateCommentOptions = {},
): Comment {
  return createCommentWithTargets(
    ndb,
    [{ owner_type: ownerType, owner_id: ownerId }],
    input,
    actorUserId,
    options,
  );
}

/**
 * Create a comment attached to one or more owners at once (L20,
 * docs/03-server-api.md §10). The first target becomes the primary
 * `owner_type/owner_id`; all targets (including the primary) are written to
 * `comment_targets`. Duplicate targets are collapsed. A `permanent` comment
 * must have exactly one target.
 *
 * Throws:
 *   * `VALIDATION_ERROR` (422) for an invalid kind or targets — a comment needs
 *     at least one target; у хронологической записи допустимы пустые
 *     `title`/`body_md`, у постоянного комментария — тоже (ошибка 00f1d0e6:
 *     пустое тело допустимо у обоих видов; требование 26f0aa52, модель
 *     немедленного создания);
 *   * `NOT_FOUND` (404) if any target owner does not exist;
 *   * `DUPLICATE` (409) on a second `permanent` comment for the same owner.
 *
 * For `kind = 'permanent'` the `valid_from`/`valid_to` inputs are ignored
 * (`valid_from` becomes `created_at`, `valid_to` is `NULL`). For chronological
 * comments `valid_from` defaults to now, `valid_to` defaults to `valid_from`
 * (0.10.1: `valid_to` у хронологической обязателен). Входные даты принимаются
 * как полный UTC-инстанс или «голая дата» (= сутки UTC) и нормализуются
 * {@link normaliseInstant}; date-only в хранилище не попадает.
 */
export function createCommentWithTargets(
  ndb: NetworkDb,
  rawTargets: CommentTarget[],
  input: CommentInput,
  actorUserId: string,
  options: CreateCommentOptions = {},
): Comment {
  const kind = validateKind(input.kind);
  // Dedup targets preserving order; validate owner types and ids.
  const seen = new Set<string>();
  const targets: CommentTarget[] = [];
  for (const t of rawTargets) {
    const ot = validateOwnerType(t.owner_type);
    if (typeof t.owner_id !== 'string' || t.owner_id === '') {
      throw new EtnError('VALIDATION_ERROR', 'owner_id must be a non-empty string', {
        field: 'targets',
      });
    }
    const key = `${ot}|${t.owner_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ owner_type: ot, owner_id: t.owner_id });
  }
  if (targets.length === 0) {
    throw new EtnError('VALIDATION_ERROR', 'at least one target is required', {
      field: 'targets',
    });
  }
  // Хроника — только у мыслей (ADR 45f3d9a4): любая цель-связь в
  // хронологической записи даёт ребру запись в его комментариях.
  assertChronologyHasNoLinkOwners(kind, targets);
  if (kind === 'permanent' && targets.length > 1) {
    throw new EtnError('VALIDATION_ERROR', 'a permanent comment has exactly one owner', {
      field: 'targets',
    });
  }
  // Содержание записи (требование 26f0aa52, модель немедленного создания
  // 2026-10-09; пустое тело допустимо у ОБОИХ видов — ошибка 00f1d0e6,
  // ожидание заказчика 2026-10-13). Хронологическая запись валидна уже при
  // наличии хотя бы одной привязки (`targets.length === 0` → 422 выше); у
  // постоянного комментария пустые `title`/`body_md` тоже допустимы — очистка
  // текста не ошибка, запись сохраняется пустой. Согласованность create/update
  // сохранена: оба пути принимают пустое тело одинаково.
  const bodyMd = input.body_md ?? '';
  // Лимит рендера проверяется ДО `renderMarkdown` (ошибка 2764d7bb): иначе
  // единый рендерер бросил бы обычный `Error` и запрос ушёл бы в 500.
  assertBodyWithinRenderLimit(bodyMd, options.bodyField ?? 'body_md');
  const bodyHtml = renderMarkdown(bodyMd);

  const write = (): Comment => ndb.transaction(() => {
    for (const t of targets) {
      ensureOwnerExists(ndb, t.owner_type, t.owner_id);
    }
    // Лимит целей — ПОСЛЕ существования (ошибка 1035abe7, единый порядок
    // 51a1f579): несуществующая цель важнее превышения лимита — NOT_FOUND.
    if (targets.length > COMMENT_TARGETS_MAX) {
      throw new EtnError('VALIDATION_ERROR', `at most ${COMMENT_TARGETS_MAX} targets are allowed`, {
        field: 'targets',
        max: COMMENT_TARGETS_MAX,
      });
    }
    // Захват владельца запрещает запись комментария (ошибка 68be6829).
    enforceCommentLocks(ndb, targets, actorUserId);

    const primary = targets[0];
    if (primary === undefined) {
      throw new EtnError('VALIDATION_ERROR', 'at least one target is required', {
        field: 'targets',
      });
    }
    if (kind === 'permanent') {
      // Enforce the "one permanent per owner" invariant ahead of the unique
      // index so we can raise the canonical DUPLICATE error explicitly.
      // Проверка идёт по `comments_v` (видимые строки цепочки слоёв): из
      // контекста, где постоянный комментарий владельца уже виден, вторая
      // попытка отвергается. Из контекста, который строку не видит
      // (основа при строке в дочернем слое), запись не блокируется, но
      // сходится с ней в ОДИН логический id (см. `id` ниже) — кросс-слойная
      // уникальность постоянного комментария (ошибка 46b93145).
      const existing = ndb
        .prepare(
          `SELECT 1 FROM comments_v
           WHERE owner_type = ? AND owner_id = ? AND kind = 'permanent' LIMIT 1`,
        )
        .get(primary.owner_type, primary.owner_id);
      if (existing) {
        throw new EtnError('DUPLICATE', 'a permanent comment already exists for this owner', {
          owner_type: primary.owner_type,
          owner_id: primary.owner_id,
        });
      }
    }

    // Постоянный комментарий уникален ПО ЦЕПОЧКЕ слоёв (ошибка 46b93145):
    // его логический id детерминирован от владельца, поэтому независимая
    // «первая запись» из основы при уже заведённой одноимённой строке в
    // невидимом дочернем слое сходится с ней в ОДИН id — «ближайший слой
    // побеждает» отдаёт ровно один видимый постоянный комментарий, а не два
    // (см. db/comment-permanent-id.ts). Хронологическая запись сохраняет
    // случайный id: её идентичность — не владелец.
    const id = kind === 'permanent' ? permanentCommentId(primary.owner_type, primary.owner_id) : randomUUID();
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const title = input.title === undefined ? null : input.title;
    // Permanent comments ignore the validity window (docs/02-data-model.md §3.8).
    // Хронологическая запись с датой правки истории (ADR 5f1e4ad0): начало —
    // дата позиции ползунка, явный конец сохраняется; точечная запись (явный
    // valid_to равен явному valid_from) сдвигается целиком, дефолтный конец
    // равен началу. Собственные created_at/updated_at записи — момент сервера.
    const editDate = activeEditDate(ndb);
    const explicitFrom = normaliseInstant(input.valid_from, 'valid_from', 'start');
    const explicitTo = normaliseInstant(input.valid_to, 'valid_to', 'end');
    let validFrom: string;
    let validTo: string | null;
    if (kind === 'permanent') {
      validFrom = now;
      validTo = null;
    } else if (editDate !== undefined) {
      validFrom = editDate;
      validTo =
        explicitTo !== null && explicitFrom !== null && explicitTo === explicitFrom
          ? editDate
          : (explicitTo ?? editDate);
    } else {
      validFrom = explicitFrom ?? now;
      validTo = explicitTo ?? validFrom;
    }
    // Флаг «учитывать время» — на формат дат не влияет; по умолчанию выключен.
    const useTime = input.use_time === true ? 1 : 0;

    ndb
      .prepare(
        `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                               valid_from, valid_to, use_time, version,
                               created_at, updated_at, created_by, updated_by,
                               created_at_ms, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        ndb.layerId,
        primary.owner_type,
        primary.owner_id,
        kind,
        title,
        bodyMd,
        bodyHtml,
        validFrom,
        validTo,
        useTime,
        now,
        now,
        actorUserId,
        actorUserId,
        nowMs,
        nowMs,
      );
    const insertTarget = ndb.prepare(
      'INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, ?, ?, ?)',
    );
    for (const t of targets) {
      insertTarget.run(id, t.owner_type, t.owner_id, ndb.layerId);
    }
    // Комментарий появился у владельца — двигаем его «последнюю активность»
    // (ошибка 228df7a4); постоянный комментарий — ещё и содержимое владельца
    // (ADR b1a6fe13).
    for (const t of targets) {
      if (kind === 'permanent') touchOwnerContent(ndb, t.owner_type, t.owner_id, actorUserId);
      else touchOwnerActivity(ndb, t.owner_type, t.owner_id, actorUserId);
    }
    // Проекция задач (0.16.1): тело нового комментария могло принести строки
    // `- [ ]`; пере-парс — после коммита обёртки записи.
    queueTaskReparse(ndb, id);
    return getCommentOrThrow(ndb, id);
  });
  if (input.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(input.edit_date), write);
}

/** Вход общего upsert постоянного комментария владельца. */
export interface PermanentCommentUpsertInput {
  /** Тело в Markdown; пустое тело допустимо (требование 26f0aa52). */
  body_md: string;
  /**
   * Заголовок: `undefined` — не менять (у правки) / `null` (у создания);
   * GUI комментария ребра заголовок не показывает, но у мысли он есть.
   */
  title?: string | null;
}

/** Опции {@link upsertPermanentComment}. */
export interface UpsertPermanentCommentOptions {
  /**
   * Коллектор предупреждений записи (требование 822a9149): перезапись тела,
   * теряющая живые трансклюзии, добавляет сюда `TRANSCLUSION_LOST`; запись
   * применяется.
   */
  warnings?: MutationWarning[];
  /** Путь поля тела для `details.field` при превышении лимита рендера. */
  bodyField?: string;
  /**
   * Оптимистичная блокировка комментария (задача 35f01958). Не совпало с
   * текущей версией — `VERSION_CONFLICT`; при отсутствии комментария
   * `details.comment_id`/`details.current` равны `null`, и комментарий НЕ
   * создаётся (необязательный `body_md` создавал бы пустой комментарий от
   * вызова с одним адресом). Метаданные адреса (`link_id`) добавляет фасад.
   * Захват владельца проверяется РАНЬШЕ версии (паритет с `updateComment`):
   * захваченный объект даёт `LOCKED` независимо от `expectedVersion`.
   */
  expectedVersion?: number;
}

/** Итог {@link upsertPermanentComment}: комментарий и факт записи. */
export interface UpsertPermanentCommentResult {
  comment: Comment;
  action: 'created' | 'updated';
}

/**
 * Создать или обновить ВИДИМЫЙ постоянный комментарий владельца — один
 * доменный помощник для всех путей «пиши `body_md` ребра/мысли» (задача
 * 35f01958: `etn.ops links.comment`, восстановление ребра с `comment` в
 * `createLink`).
 *
 * Поиск идёт ПО ВЛАДЕЛЬЦУ ({@link getPermanentComment}), а не по
 * вычисленному `permanentCommentId`: после `links.invert` в рабочем слое
 * комментарий переехал на `new_link_id`, сохранив свой `id` от прежнего
 * владельца (требование b2eefbfb, ревизия 14.12.2026). Расчётный UUIDv5 от
 * нового владельца дал бы `DUPLICATE` либо второй логический ряд — вместо
 * этого повторный вызов обновляет ТОТ ЖЕ комментарий.
 *
 * Одна транзакция вызывающего: поиск → `updateComment` (версия растёт,
 * `body_html` перерендеривается, предупреждения собираются) либо
 * `createComment` (`kind: 'permanent'`, пустое тело допустимо).
 */
export function upsertPermanentComment(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  ownerId: string,
  input: PermanentCommentUpsertInput,
  actorUserId: string,
  options: UpsertPermanentCommentOptions = {},
): UpsertPermanentCommentResult {
  validateOwnerType(ownerType);
  const existing = getPermanentComment(ndb, ownerType, ownerId);
  // Захват владельца — ДО проверки `expectedVersion` (решение независимой
  // проверки 14.12.2026, паритет с `updateComment`: locks → version). Иначе
  // ребро, захваченное другим участником, при несовпавшей версии отвечало
  // `VERSION_CONFLICT`, тогда как `etn.comments.update` в тех же условиях —
  // `LOCKED`; запрет записи в захваченный объект важнее устаревшей версии.
  // Путь создания (`createComment`) и путь правки (`updateComment`) сверяют
  // захват повторно внутри своих транзакций — здесь проверка нужна ровно ради
  // порядка относительно версии.
  enforceCommentLocks(
    ndb,
    [{ owner_type: ownerType, owner_id: ownerId }],
    actorUserId,
    existing?.id,
  );
  if (options.expectedVersion !== undefined) {
    const current = existing === null ? null : existing.version;
    if (current !== options.expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        comment_id: existing === null ? null : existing.id,
        expected: options.expectedVersion,
        current,
      });
    }
  }
  if (existing !== null) {
    const updated = updateComment(
      ndb,
      existing.id,
      {
        ...(input.title === undefined ? {} : { title: input.title }),
        body_md: input.body_md,
      },
      undefined,
      actorUserId,
      {
        ...(options.warnings === undefined ? {} : { warnings: options.warnings }),
        ...(options.bodyField === undefined ? {} : { bodyField: options.bodyField }),
      },
    );
    return { comment: updated, action: 'updated' };
  }
  const created = createComment(
    ndb,
    ownerType,
    ownerId,
    {
      kind: 'permanent',
      title: input.title ?? null,
      body_md: input.body_md,
    },
    actorUserId,
    options.bodyField === undefined ? {} : { bodyField: options.bodyField },
  );
  return { comment: created, action: 'created' };
}

/**
 * Options of {@link updateComment}.
 */
export interface UpdateCommentOptions {
  /**
   * Коллектор предупреждений записи (требование `822a9149`). Если правка
   * `body_md` теряет существовавшие ранее живые трансклюзии, домен добавляет
   * сюда `TRANSCLUSION_LOST`-предупреждение; сама запись при этом применяется.
   * Так все пути записи комментария (REST PATCH, `etn.comments.update/edit`,
   * комментарий батча `etn.thoughts.write`) получают проверку из одного места,
   * не меняя тип возврата {@link Comment}.
   */
  warnings?: MutationWarning[];
  /**
   * Путь поля тела в исходном запросе для `details.field` при превышении лимита
   * рендера (ошибка 2764d7bb). По умолчанию `body_md`.
   */
  bodyField?: string;
}

/**
 * Вход правки комментария с заменой набора целей (0.17.3, ошибка 8e34b02f).
 * `targets` — полный новый набор владельцев-мыслей (id мыслей): первый элемент
 * становится первичным, дубли схлопываются, `[]` возвращает запись в HOME.
 * Расширение живёт в домене, а не в общем `CommentUpdateInput`: REST
 * `PATCH /comments/:id` цели не принимает, поле есть только у MCP-контракта
 * `etn.comments.update`.
 */
export interface CommentUpdateInputWithTargets extends CommentUpdateInput {
  targets?: string[];
}

/**
 * Нормализовать новый набор целей хронологической записи (ошибка 8e34b02f):
 * только мысли, дубли схлопываются с сохранением первого вхождения, пустой
 * набор — возврат в HOME. Лимит {@link COMMENT_TARGETS_MAX} проверяется
 * вызывающим ПОСЛЕ существования целей (51a1f579, единый порядок с
 * `addCommentTarget`/REST-маршрутом целей).
 */
function normaliseTargetReplace(
  ndb: NetworkDb,
  kind: CommentKind,
  raw: readonly string[],
): CommentTarget[] {
  if (kind !== 'chronological') {
    throw new EtnError('VALIDATION_ERROR', 'a permanent comment has exactly one owner', {
      field: 'targets',
    });
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const id of raw) {
    if (typeof id !== 'string' || id === '') {
      throw new EtnError('VALIDATION_ERROR', 'targets must be non-empty thought ids', {
        field: 'targets',
      });
    }
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length === 0) {
    const homeId = getHomeThoughtId(ndb);
    if (homeId === null) {
      throw new EtnError('INTERNAL', 'network has no HOME thought', {});
    }
    return [{ owner_type: 'thought', owner_id: homeId }];
  }
  return ids.map((id) => ({ owner_type: 'thought' as const, owner_id: id }));
}

/**
 * Patch a comment (docs/03-server-api.md §10). Last-write-wins per field;
 * `body_html` is re-rendered whenever `body_md` changes. `version` is bumped
 * on every successful update.
 *
 * `options.warnings` — коллектор предупреждений записи (требование
 * `822a9149`): правка, теряющая живые трансклюзии, добавляет туда
 * `TRANSCLUSION_LOST`, но всё равно применяется.
 *
 * Содержание (требование 26f0aa52, модель немедленного создания; ошибка
 * 00f1d0e6): пустые `title`/`body_md` допустимы у ОБОИХ видов — хронологическую
 * запись и постоянный комментарий можно опустошить, запись сохраняется пустой.
 * Прежняя защита «постоянный комментарий не пуст» (граница 154df95d) снята
 * ожиданием заказчика 2026-10-13: пустой комментарий допустим везде.
 *
 * `changes.targets` (0.17.3, ошибка 8e34b02f) заменяет набор владельцев
 * хронологической записи в той же транзакции и с тем же ростом версии +1, что
 * и текстовые поля: дубли схлопываются, первый элемент — первичный, `[]` —
 * возврат в HOME, цели — только существующие мысли (не больше
 * {@link COMMENT_TARGETS_MAX}); прежние легаси-привязки к связям снимаются.
 * Захваты проверяются на комментарий, все текущие и новые цели и HOME — до
 * сверки версии. Постоянный комментарий `targets` отвергает
 * (`VALIDATION_ERROR`, `field: targets`).
 *
 * Throws `NOT_FOUND` (404) или `VERSION_CONFLICT` (409).
 */
export function updateComment(
  ndb: NetworkDb,
  id: string,
  changes: CommentUpdateInputWithTargets,
  expectedVersion: number | undefined,
  actorUserId: string,
  options: UpdateCommentOptions = {},
): Comment {
  const write = (): Comment => ndb.transaction(() => {
    const current = getCommentOrThrow(ndb, id);
    // Захват владельца запрещает правку его комментария (ошибка 68be6829;
    // требование 647fa34a/ADR fdb1a271 для записи блока трансклюзии в источник).
    // Захват самого комментария (`entity_type = 'comment'`) — тоже (f8d55c19).
    enforceCommentLocks(ndb, current.targets, actorUserId, id);
    // Замена набора целей: форма (вид, дубли, HOME) → существование новых
    // целей → лимит → захват новых целей и HOME → и только потом сверка версии
    // (канон «валидация формы → захват → версия», addCommentTarget, 4ba7e788).
    // Существование — раньше лимита (51a1f579): при полном наборе и
    // несуществующем владельце REST-маршрут добавления цели отвечает
    // NOT_FOUND; MCP `changes.targets` приведён к тому же коду (спека
    // cb6718dd порядок проверок не задаёт — NOT_FOUND как отсутствующая сущность).
    let targetReplace: CommentTarget[] | null = null;
    if (changes.targets !== undefined) {
      targetReplace = normaliseTargetReplace(ndb, current.kind, changes.targets);
      for (const t of targetReplace) {
        ensureOwnerExists(ndb, t.owner_type, t.owner_id);
      }
      if (targetReplace.length > COMMENT_TARGETS_MAX) {
        throw new EtnError(
          'VALIDATION_ERROR',
          `at most ${COMMENT_TARGETS_MAX} targets are allowed`,
          { field: 'targets', max: COMMENT_TARGETS_MAX },
        );
      }
      for (const t of targetReplace) {
        enforceLock(ndb, t.owner_type, t.owner_id, actorUserId);
      }
    }
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    // Проверка потери живых трансклюзий (требование 822a9149) — ДО применения
    // правки: предупреждение собирается из «старого → нового» тела, но саму
    // запись не отменяет.
    if (changes.body_md !== undefined && options.warnings !== undefined) {
      const warning = transclusionLossWarning(current.body_md, changes.body_md);
      if (warning !== null) options.warnings.push(warning);
    }

    const sets: string[] = [];
    const args: unknown[] = [];
    if (changes.title !== undefined) {
      sets.push('title = ?');
      args.push(changes.title);
    }
    if (changes.body_md !== undefined) {
      // Пустое тело допустимо у ОБОИХ видов (ошибка 00f1d0e6, ожидание
      // заказчика 2026-10-13): очистка комментария/записи — обычная правка, не
      // ошибка. Согласованность create/update: оба пути принимают пустое тело.
      sets.push('body_md = ?', 'body_html = ?');
      // Лимит рендера проверяется ДО `renderMarkdown` (ошибка 2764d7bb).
      assertBodyWithinRenderLimit(changes.body_md, options.bodyField ?? 'body_md');
      args.push(changes.body_md, renderMarkdown(changes.body_md));
    }
    // Хронологическую запись разрешено опустошить до пустых title/body, пока у
    // неё есть хотя бы одна привязка (требование 26f0aa52, модель немедленного
    // создания): согласованность create/update. Удаление последней привязки —
    // отдельная операция (`removeCommentTarget` переводит запись на HOME).
    if (current.kind === 'chronological') {
      // Эффективное начало: правка `valid_from` либо текущее значение.
      const nextFrom =
        changes.valid_from === undefined
          ? current.valid_from
          : (normaliseInstant(changes.valid_from, 'valid_from', 'start') ?? new Date().toISOString());
      if (changes.valid_from !== undefined) {
        sets.push('valid_from = ?');
        args.push(nextFrom);
      }
      if (changes.valid_to !== undefined) {
        sets.push('valid_to = ?');
        // Пустое окончание у хронологической = её началу (0.10.1, ADR 994d076a).
        args.push(normaliseInstant(changes.valid_to, 'valid_to', 'end') ?? nextFrom);
      } else if (changes.valid_from !== undefined && current.valid_to === null) {
        // Наследная открытая запись: правка начала обязана закрыть интервал.
        sets.push('valid_to = ?');
        args.push(nextFrom);
      }
    }
    // Флаг «учитывать время» хранится на записи любого рода; на даты не влияет.
    if (changes.use_time !== undefined) {
      sets.push('use_time = ?');
      args.push(changes.use_time ? 1 : 0);
    }

    // Замена набора целей (0.17.3, ошибка 8e34b02f): снятие отсутствующих
    // целей — слой-осознанно (tombstone в слое), добавление — в слой соединения
    // с оживлением надгробия своей строки слоя; первичный владелец — первый
    // элемент нового набора (переезжает вместе с `comments.owner_*`).
    if (targetReplace !== null) {
      const oldRows = ndb
        .prepare('SELECT id, owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?')
        .all(id) as Array<{ id: string; owner_type: string; owner_id: string }>;
      const oldKeys = new Set(oldRows.map((row) => `${row.owner_type}|${row.owner_id}`));
      const nextKeys = new Set(targetReplace.map((t) => `${t.owner_type}|${t.owner_id}`));
      for (const row of oldRows) {
        if (!nextKeys.has(`${row.owner_type}|${row.owner_id}`)) {
          deleteRowLayered(ndb, 'comment_targets', row.id);
        }
      }
      for (const t of targetReplace) {
        if (oldKeys.has(`${t.owner_type}|${t.owner_id}`)) continue;
        ndb
          .prepare(
            `INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id)
             VALUES (?, ?, ?, ?)
             ON CONFLICT (comment_id, owner_type, owner_id, layer_id) DO UPDATE SET deleted = 0`,
          )
          .run(id, t.owner_type, t.owner_id, ndb.layerId);
      }
      const primary = targetReplace[0];
      if (primary === undefined) {
        throw new EtnError('INTERNAL', 'comment has no replacement targets', {});
      }
      sets.push('owner_type = ?', 'owner_id = ?');
      args.push(primary.owner_type, primary.owner_id);
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    sets.push('version = ?', 'updated_at = ?', 'updated_by = ?', 'updated_at_ms = ?');
    args.push(current.version + 1, now, actorUserId, nowMs);
    // S4 (13-layers.md §5.1): first edit in a working layer materialises a
    // shadow copy; the UPDATE targets the connection's layer row only.
    materializeShadow(ndb, 'comments', id);
    args.push(id, ndb.layerId);
    ndb
      .prepare(`UPDATE comments SET ${sets.join(', ')} WHERE id = ? AND layer_id = ?`)
      .run(...args);
    // Правка комментария — активность и у его владельцев (ошибка 228df7a4).
    // При замене набора целей — все прежние и все новые владельцы (включая
    // HOME при возврате пустым набором), без дублей.
    const touchedOwners = new Map<string, CommentTarget>();
    const markTouchedOwner = (t: CommentTarget): void => {
      touchedOwners.set(`${t.owner_type}|${t.owner_id}`, t);
    };
    for (const t of current.targets) markTouchedOwner(t);
    if (targetReplace !== null) {
      for (const t of targetReplace) markTouchedOwner(t);
    }
    for (const t of touchedOwners.values()) {
      if (current.kind === 'permanent') touchOwnerContent(ndb, t.owner_type, t.owner_id, actorUserId);
      else touchOwnerActivity(ndb, t.owner_type, t.owner_id, actorUserId);
    }
    // Проекция задач (0.16.1): строки `- [ ]` могли появиться, исчезнуть или
    // сменить состояние чекбокса.
    queueTaskReparse(ndb, id);
    return getCommentOrThrow(ndb, id);
  });
  if (changes.edit_date === undefined) return write();
  return withEditDate(ndb, resolveEditDate(changes.edit_date), write);
}

/** Результат {@link editComment}: новые секции, длина и свежая версия. */
export interface EditCommentResult {
  id: string;
  version: number;
  /**
   * Вид комментария (правкой не меняется) — чтобы эмиттеры `comment.updated`
   * заполняли payload без повторного чтения строки (блокер приёмки b02ef1cf).
   */
  kind: CommentKind;
  /** Список заголовков секций после правки (виртуальная первая строка — для текста без `#`). */
  sections: string[];
  /** Полная длина нового тела в символах. */
  chars_total: number;
  /** Итоговое тело после применения всех ops — для передачи в события и журналы. */
  body_md: string;
  /**
   * Предупреждения записи (требование `822a9149`): если правка потеряла живые
   * трансклюзии — `TRANSCLUSION_LOST` со списком источников. Пусто, когда
   * потерь нет.
   */
  warnings: MutationWarning[];
}

/**
 * Частичная правка комментария ops-ами одной транзакцией (задача d28abe04,
 * версия 0.7.2, спека 154df95d). Поддерживает `append`, `prepend`,
 * `replace_section`, `delete_section`. Применяется к **любому** комментарию
 * — постоянному и хронологическому, на мысли и на связи. Не создаёт и не
 * удаляет сам комментарий: отсутствующий — `NOT_FOUND`, удаление единственной
 * секции оставляет пустое тело.
 *
 * Контракт:
 *   * `ops` применяются последовательно в порядке массива; ошибка любой op
 *     откатывает весь вызов (предыдущие op не применяются — общая транзакция);
 *   * `expected_version` проверяется ДО применения любой op, а не после каждой,
 *     но ПОСЛЕ захвата владельца (паритет с `updateComment`: locks → version);
 *   * итоговое тело нормализуется по `\n` (не более двух подряд);
 *   * повторяющиеся заголовки одного уровня дают `VALIDATION_ERROR`;
 *   * неизвестный заголовок даёт `NOT_FOUND` со списком доступных в `details.sections`.
 */
export function editComment(
  ndb: NetworkDb,
  id: string,
  ops: EditOp[],
  expectedVersion: number | undefined,
  actorUserId: string,
): EditCommentResult {
  if (!Array.isArray(ops) || ops.length === 0) {
    throw new EtnError('VALIDATION_ERROR', 'ops must be a non-empty array', {
      field: 'ops',
    });
  }
  return ndb.transaction(() => {
    const current = getCommentOrThrow(ndb, id);
    // Захват владельца — ДО проверки `expectedVersion` (канон `updateComment`:
    // locks → version). Иначе `etn.comments.edit` на захваченном объекте с
    // устаревшей версией отвечал бы `VERSION_CONFLICT`, тогда как
    // `etn.comments.update` в тех же условиях — `LOCKED` (решение проверки
    // 14.12.2026). `updateComment` ниже сверит захват повторно.
    enforceCommentLocks(ndb, current.targets, actorUserId, id);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    const result = applySectionOps(current.body_md, ops);
    // Коллектор предупреждений: секционная правка тоже может потерять живые
    // трансклюзии (требование 822a9149) — напр. `replace_section`/`delete_section`.
    const warnings: MutationWarning[] = [];
    const updated = updateComment(
      ndb,
      id,
      { body_md: result.body },
      undefined,
      actorUserId,
      { warnings },
    );
    return {
      id: updated.id,
      version: updated.version,
      kind: updated.kind,
      sections: result.sections,
      chars_total: result.body.length,
      body_md: result.body,
      warnings,
    };
  });
}

/**
 * Delete a comment (docs/03-server-api.md §10) together with its m2m targets.
 *
 * S4 (13-layers.md §5.2): in a working layer the deletion materialises
 * tombstones for the comment and its visible targets instead of deleting
 * physically; the base rows stay intact.
 *
 * Throws `NOT_FOUND` (404) or `VERSION_CONFLICT` (409).
 */
export function deleteComment(
  ndb: NetworkDb,
  id: string,
  expectedVersion: number | undefined,
  actorUserId: string,
): void {
  ndb.transaction(() => {
    const current = getCommentOrThrow(ndb, id);
    // Захват владельца запрещает удаление его комментария (ошибка 68be6829);
    // захват самого комментария — тоже (f8d55c19).
    enforceCommentLocks(ndb, current.targets, actorUserId, id);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        id,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (!isBaseContext(ndb)) {
      const targetIds = (
        ndb.prepare('SELECT id FROM comment_targets_v WHERE comment_id = ?').all(id) as {
          id: string;
        }[]
      ).map((r) => r.id);
      for (const targetId of targetIds) materializeTombstone(ndb, 'comment_targets', targetId);
      materializeTombstone(ndb, 'comments', id);
    } else {
      ndb.prepare('DELETE FROM comment_targets WHERE comment_id = ?').run(id); // layers:physical-write — базовая ветка слоёного удаления
      ndb.prepare('DELETE FROM comments WHERE id = ?').run(id); // layers:physical-write — базовая ветка слоёного удаления
    }
    // Удаление комментария — тоже активность владельцев (ошибка 228df7a4);
    // удаление постоянного комментария — ещё и правка содержимого (ADR b1a6fe13).
    for (const t of current.targets) {
      if (current.kind === 'permanent') touchOwnerContent(ndb, t.owner_type, t.owner_id, actorUserId);
      else touchOwnerActivity(ndb, t.owner_type, t.owner_id, actorUserId);
    }
    // Проекция задач (0.16.1): удалённый комментарий в текущем слое невидим —
    // строки слоя убираются пере-парсом.
    queueTaskReparse(ndb, id);
  });
}

/**
 * Attach an existing chronological comment to one more owner (L20,
 * docs/03-server-api.md §10). The primary owner does not change.
 *
 * Throws `NOT_FOUND` (404, comment or owner), `VERSION_CONFLICT` (409),
 * `VALIDATION_ERROR` (422, permanent comment, invalid owner type или живой
 * набор уже достиг {@link COMMENT_TARGETS_MAX}) или `DUPLICATE` (409, already
 * attached).
 */
export function addCommentTarget(
  ndb: NetworkDb,
  commentId: string,
  ownerType: CommentOwnerType,
  ownerId: string,
  expectedVersion: number | undefined,
  actorUserId: string,
): Comment {
  const ot = validateOwnerType(ownerType);
  return ndb.transaction(() => {
    const current = getCommentOrThrow(ndb, commentId);
    // Смена привязок комментария — тоже запись в захваченного владельца
    // (ошибка 68be6829, требование 647fa34a).
    enforceCommentLocks(ndb, current.targets, actorUserId, commentId);
    // Порядок «валидация формы → захват → версия» (остаток 4ba7e788, блокер А):
    // вид комментария, запрет хроники на связи (ADR 45f3d9a4) и существование
    // цели — до захвата. Хроника на захваченной связи по-прежнему отвергается
    // 422 `link_chronology_not_supported`, а не 409 LOCKED: форма операции
    // важнее захвата (как в `createCommentWithTargets`, где запрет ADR стоит
    // до транзакции и проверок владельцев).
    if (current.kind !== 'chronological') {
      throw new EtnError('VALIDATION_ERROR', 'a permanent comment has exactly one owner', {
        field: 'targets',
      });
    }
    // Хроника не привязывается к связи (ADR 45f3d9a4, ошибка 4fecb0c6):
    // запись мысли не должна появляться в комментариях ребра.
    assertChronologyHasNoLinkOwners(current.kind, [{ owner_type: ot, owner_id: ownerId }]);
    ensureOwnerExists(ndb, ot, ownerId);
    // Дубль проверяется полем раньше лимита (ошибка 54791704): повторное
    // добавление уже привязанной цели при полном наборе — 409 DUPLICATE, а не
    // 422. Само отклонение дубля остаётся на прежнем месте — после захвата и
    // версии (порядок 4ba7e788 не меняется).
    const duplicate = ndb
      .prepare(
        'SELECT 1 FROM comment_targets_v WHERE comment_id = ? AND owner_type = ? AND owner_id = ? LIMIT 1',
      )
      .get(commentId, ot, ownerId);
    // Лимит целей хронологической записи (операция 80acb4cf: 1..100; ошибка
    // 54791704): живой набор считается в слое через `current.targets`
    // (`comment_targets_v`), снятые в рабочем слое цели не учитываются.
    // Проверка формы — до захвата новой цели и версии; только для новой цели.
    if (duplicate === undefined && current.targets.length >= COMMENT_TARGETS_MAX) {
      throw new EtnError('VALIDATION_ERROR', `at most ${COMMENT_TARGETS_MAX} targets are allowed`, {
        field: 'targets',
        max: COMMENT_TARGETS_MAX,
      });
    }
    // Захват новой цели-владельца запрещает привязку (f8d55c19 «…и связей с
    // захваченной мыслью»): владелец — часть изменения комментария; проверка
    // до сверки версии, до INSERT и до `touchOwnerActivity` (остаток 4ba7e788,
    // блокер А — при чужом захвате и устаревшем If-Match отвечает LOCKED).
    enforceLock(ndb, ot, ownerId, actorUserId);
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        id: commentId,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (duplicate !== undefined) {
      throw new EtnError('DUPLICATE', 'the comment is already attached to this owner', {
        owner_type: ot,
        owner_id: ownerId,
      });
    }
    ndb
      .prepare(
        'INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, ?, ?, ?)',
      )
      .run(commentId, ot, ownerId, ndb.layerId);
    bumpVersion(ndb, commentId, current.version, actorUserId);
    // Новый владелец получил хроно-запись — двигаем его активность.
    touchOwnerActivity(ndb, ot, ownerId, actorUserId);
    return getCommentOrThrow(ndb, commentId);
  });
}

/**
 * Detach a chronological comment from one owner (L20, docs/03-server-api.md
 * §10). When the primary owner is detached, the primary moves to another
 * remaining target (the FTS triggers rebuild the index row). Detaching the
 * **last** target re-attaches the comment to the network HOME thought, so a
 * chronological comment is never left ownerless.
 *
 * Throws `NOT_FOUND` (404, comment or target), `VERSION_CONFLICT` (409) or
 * `VALIDATION_ERROR` (422, permanent comment).
 */
export function removeCommentTarget(
  ndb: NetworkDb,
  commentId: string,
  ownerType: CommentOwnerType,
  ownerId: string,
  expectedVersion: number | undefined,
  actorUserId: string,
): Comment {
  const ot = validateOwnerType(ownerType);
  return ndb.transaction(() => {
    const current = getCommentOrThrow(ndb, commentId);
    // Смена привязок комментария — тоже запись в захваченного владельца
    // (ошибка 68be6829, требование 647fa34a).
    enforceCommentLocks(ndb, current.targets, actorUserId, commentId);
    if (current.kind !== 'chronological') {
      throw new EtnError('VALIDATION_ERROR', 'a permanent comment has exactly one owner', {
        field: 'targets',
      });
    }
    // S4: the target rows resolved in this layer's chain go first — physically
    // in the base, as tombstones in a working layer (13-layers.md §5.2).
    const targetRows = ndb
      .prepare(
        'SELECT id FROM comment_targets_v WHERE comment_id = ? AND owner_type = ? AND owner_id = ?',
      )
      .all(commentId, ot, ownerId) as { id: string }[];
    // Остаток целей считаем ДО удаления строк (после отвязки строки цели в
    // представлении слоя уже не видно): пустой остаток — переезд на HOME.
    const restRows = ndb
      .prepare(
        `SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?
         ORDER BY owner_type ASC, owner_id ASC`,
      )
      .all(commentId) as Array<{ owner_type: string; owner_id: string }>;
    let rest: CommentTarget[] = restRows
      .filter((r) => !(r.owner_type === ot && r.owner_id === ownerId))
      .map((r) => ({
        owner_type: r.owner_type as CommentOwnerType,
        owner_id: r.owner_id,
      }));
    // Последняя цель переезжает на HOME — запись в HOME-мысль (двигается её
    // активность): HOME вычисляется и его захват проверяется до сверки версии
    // и до первой записи (остаток 4ba7e788, блокер В — порядок «захват →
    // версия»); ниже `homeId` переиспользуется для INSERT `comment_targets`.
    let homeId: string | null = null;
    if (targetRows.length > 0 && rest.length === 0) {
      const resolvedHomeId = getHomeThoughtId(ndb);
      if (resolvedHomeId === null) {
        throw new EtnError('INTERNAL', 'network has no HOME thought', {});
      }
      enforceLock(ndb, 'thought', resolvedHomeId, actorUserId);
      homeId = resolvedHomeId;
    }
    if (expectedVersion !== undefined && current.version !== expectedVersion) {
      throw new EtnError('VERSION_CONFLICT', 'comment version mismatch', {
        entity: 'comment',
        id: commentId,
        expected: expectedVersion,
        current: current.version,
      });
    }
    if (targetRows.length === 0) {
      throw new EtnError('NOT_FOUND', 'the comment is not attached to this owner', {
        owner_type: ot,
        owner_id: ownerId,
      });
    }
    for (const row of targetRows) {
      deleteRowLayered(ndb, 'comment_targets', row.id);
    }

    // Запоминаем, что комментарий при откреплении последней цели переехал на
    // HOME: у HOME хроно-запись появилась, её активность тоже надо сдвинуть.
    let reattachedToHome: CommentTarget | null = null;
    if (rest.length === 0) {
      // Last target detached — fall back to the protected HOME thought
      // (задача 31d66cd6: переиспользуем помощник, а не повторяем запрос —
      // «в норме один `is_root`, при аномалии — детерминированный по id»).
      if (homeId === null) {
        throw new EtnError('INTERNAL', 'network has no HOME thought', {});
      }
      ndb
        .prepare(
          'INSERT INTO comment_targets (comment_id, owner_type, owner_id, layer_id) VALUES (?, ?, ?, ?)',
        )
        .run(commentId, 'thought', homeId, ndb.layerId);
      rest = [{ owner_type: 'thought', owner_id: homeId }];
      reattachedToHome = rest[0]!;
    }

    const wasPrimary = current.owner_type === ot && current.owner_id === ownerId;
    const nextPrimary = rest[0];
    if (nextPrimary === undefined) {
      throw new EtnError('INTERNAL', 'comment has no remaining targets', {});
    }
    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    if (wasPrimary) {
      // S4: the primary move is an edit of the comment row — materialise the
      // shadow copy first, then update the connection's layer row only.
      materializeShadow(ndb, 'comments', commentId);
      ndb
        .prepare(
          `UPDATE comments SET owner_type = ?, owner_id = ?, version = ?, updated_at = ?, updated_by = ?, updated_at_ms = ?
           WHERE id = ? AND layer_id = ?`,
        )
        .run(
          nextPrimary.owner_type,
          nextPrimary.owner_id,
          current.version + 1,
          now,
          actorUserId,
          nowMs,
          commentId,
          ndb.layerId,
        );
      // Переезд основной привязки двигает ревизию, но не текст: пере-парс
      // нужен, чтобы parsed_revision строк проекции догнал новую ревизию
      // (иначе клиент покажет «Обновить» без причины).
      queueTaskReparse(ndb, commentId);
    } else {
      bumpVersion(ndb, commentId, current.version, actorUserId);
    }
    // Отсоединённый владелец потерял хроно-запись, а при откреплении последней
    // цели её получил HOME — двигаем активность обоих (ошибка 228df7a4).
    touchOwnerActivity(ndb, ot, ownerId, actorUserId);
    if (reattachedToHome !== null) {
      touchOwnerActivity(ndb, reattachedToHome.owner_type, reattachedToHome.owner_id, actorUserId);
    }
    return getCommentOrThrow(ndb, commentId);
  });
}

/** Bump `version`/`updated_at`/`updated_by` of a comment (its layer row). */
function bumpVersion(ndb: NetworkDb, commentId: string, currentVersion: number, actorUserId: string): void {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  materializeShadow(ndb, 'comments', commentId);
  ndb
    .prepare(
      'UPDATE comments SET version = ?, updated_at = ?, updated_by = ?, updated_at_ms = ? WHERE id = ? AND layer_id = ?',
    )
    .run(currentVersion + 1, now, actorUserId, nowMs, commentId, ndb.layerId);
  // Ревизия ушла вперёд, текст — нет (смена привязок/владельца): проекция задач
  // должна догнать ревизию, иначе parsed_revision строк отстаёт и клиент
  // показывает «Обновить» без причины.
  queueTaskReparse(ndb, commentId);
}


/**
 * Перенести ВИДИМЫЕ привязки владельца на другой логический id в текущем слое
 * (S14, требование `b2eefbfb`, ревизия 14.12.2026: смена концов ребра —
 * надгробие старой строки и вставка под новым `id`, зависимости переезжают за
 * новым `id`).
 *
 * Переносится ТОТ ЖЕ логический ряд: `id` комментария и `comment_id` привязок
 * сохраняются, у строки слоя меняется только `owner_id`; копирования строк нет.
 * Строка предка сначала материализуется в текущий слой ({@link materializeShadow}),
 * затем правится только строка слоя. Переносятся все привязки владельца —
 * первичные (`comments.owner_id`) и вторичные (`comment_targets`), поэтому
 * хронологическая запись, привязанная к нескольким владельцам, не теряет ребро.
 *
 * `version` растёт (правка владельца — правка записи), `body_html` не
 * перерендеривается (тело не менялось), FTS обновляет триггер по `rowid`.
 * Проекция задач ставится в очередь пере-парса: строки адресуют владельца
 * (оба конца ребра), и их надо пересобрать по новому адресу.
 *
 * Захват переносимых комментариев проверяет вызывающий до первой записи
 * (`enforceOwnerRepointLocks` в `owner-cleanup.ts`, f8d55c19): перенос меняет
 * владельца комментария и его привязок, чужой захват любого из них — `LOCKED`
 * с держателем (остаток 4ba7e788, блокер Б). Функция сама захват не проверяет —
 * выборки ниже нужны только для переноса.
 *
 * Возвращает id перенесённых комментариев (для пере-парса/диагностики).
 */
export function repointOwnerCommentsInLayer(
  ndb: NetworkDb,
  ownerType: CommentOwnerType,
  fromOwnerId: string,
  toOwnerId: string,
  actorUserId: string,
): string[] {
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  const moved: string[] = [];
  const comments = ndb
    .prepare('SELECT id FROM comments_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, fromOwnerId) as { id: string }[];
  const targets = ndb
    .prepare('SELECT id FROM comment_targets_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, fromOwnerId) as { id: string }[];
  for (const comment of comments) {
    materializeShadow(ndb, 'comments', comment.id);
    ndb
      .prepare(
        `UPDATE comments SET owner_id = ?, version = version + 1, updated_at = ?, updated_by = ?, updated_at_ms = ?
          WHERE id = ? AND layer_id = ?`,
      )
      .run(toOwnerId, now, actorUserId, nowMs, comment.id, ndb.layerId);
    queueTaskReparse(ndb, comment.id);
    moved.push(comment.id);
  }
  // Вторичные привязки чужих комментариев (L20) — тот же владелец в m2m.
  for (const target of targets) {
    materializeShadow(ndb, 'comment_targets', target.id);
    ndb
      .prepare('UPDATE comment_targets SET owner_id = ? WHERE id = ? AND layer_id = ?')
      .run(toOwnerId, target.id, ndb.layerId);
  }
  return moved;
}
