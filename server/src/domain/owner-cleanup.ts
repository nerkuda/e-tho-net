/**
 * Cascade cleanup of polymorphic dependants — and, since S2, of every table
 * that used to reach a deleted thought through an SQL FK — when their owner
 * disappears (docs/03-server-api.md §6.5, §7.1, §10.1, §11;
 * docs/02-data-model.md §3.5, §3.8, §3.9, §3.10, §3.13).
 *
 * `comments`, `attachments` and `property_values` reference their owner as a
 * polymorphic `(owner_type, owner_id)` pair **without an SQL FK**, so neither
 * SQLite cascades nor a plain `DELETE` of the owner touches them. They must be
 * purged explicitly, in the same transaction, or they stay behind as orphans:
 *
 *   * `DELETE /links/{id}` used to leave the link's attachments and property
 *     values behind (comments were fixed in L20);
 *   * `DELETE /thoughts/{id}` cascades the incident `links` rows silently, so
 *     the comments/attachments/property values owned by those links need the
 *     same treatment as the thought's own ones.
 *
 * Additionally, since S2 removed the SQL FKs from `links`,
 * `thought_synonyms` and the per-user tables to `thoughts` (the logical id is
 * no longer unique, docs/13-layers.md §3), the former FK cascades of a thought
 * deletion run explicitly here as well ({@link purgeThoughtDeletionDependants}).
 *
 * Since S4 there are two flavours of the same cascade:
 *
 *   * **physical** (`purge*`, base-layer context) — the former behaviour: rows
 *     of every layer are deleted outright together with the owner;
 *   * **tombstone** (`tombstone*`, a non-base layer context,
 *     docs/13-layers.md §5.2) — deletion in a layer materialises tombstones for
 *     every *visible* dependent row in that layer: incident links (both ends),
 *     comments, attachments, property values, synonyms and comment targets.
 *     Children are NOT deleted — the cascade hits link rows, not child
 *     thoughts. Server-stored attachment files are never touched here (§5.3).
 *
 * **Attachments are multi-owned since 0.12.1** (ADR 9f90b010): ownership lives
 * in the branchable `attachment_owners` table (one row per (attachment, object)),
 * `attachments.owner_type/owner_id` are a merely approximate mirror that is
 * never trusted here. Deleting an owner therefore removes only ITS ownership
 * rows; the attachment row and its server file go away solely when the last
 * live ownership disappears *anywhere* (working layers only — service/reserve
 * layers do not count, `hasLiveOwnershipAnywhere`, error 1d0620a8). Attachments
 * owned by other objects — and their files — are left untouched.
 *
 * Server-stored attachment files (`networks/<nid>/attachments/`) are removed
 * from disk as well; client-local file paths are never touched.
 */

import { type AttachmentKind } from '@etn/shared';

import path from 'node:path';

import type { NetworkDb } from '../db/network-db.js';
import { isBaseContext, materializeShadow, materializeTombstone } from '../db/layer-write.js';
import { enforceLocks } from './lock-service.js';
import { deleteTaskProjectionOfComments, queueTaskReparse } from './task-projection.js';
import {
  hasLiveOwnershipAnywhere,
  removeStoredFile,
  repointAttachmentOwnersInLayer,
  storedFileInUse,
} from './attachment-service.js';
import { repointOwnerCommentsInLayer } from './comment-service.js';

/** Polymorphic owner of comments/attachments/property values. */
type OwnerType = 'thought' | 'link';

/**
 * Owner type whose attachment ownerships are purged by
 * {@link purgeOwnerAttachments}. Wider than {@link OwnerType}: publications own
 * attachments (covers) although they do not keep comments/property values in
 * the very same tables.
 */
export type AttachmentPurgeOwnerType = 'thought' | 'link' | 'publication';

/**
 * Снимок вложения, которое каскад скрыл в слое или физически удалил в основе.
 * Возвращается вызывающему, чтобы фасад записал `attachment`/`deleted` в
 * журнал активности (требование `b0c7a57c`) с описанием на момент операции.
 */
export interface DeletedAttachmentSnapshot {
  id: string;
  title: string | null;
  url: string | null;
  file_path: string | null;
}

/** Снимок видимого в текущем слое вложения — до надгробия его строки. */
function readLayerAttachmentSnapshot(
  ndb: NetworkDb,
  attachmentId: string,
): DeletedAttachmentSnapshot | null {
  const row = ndb
    .prepare('SELECT id, title, url, file_path FROM attachments_v WHERE id = ? LIMIT 1')
    .get(attachmentId) as DeletedAttachmentSnapshot | undefined;
  return row ?? null;
}

/**
 * SQLite's bind-parameter cap is far above this; chunking keeps the `IN (…)`
 * lists bounded regardless of how many owners (e.g. incident links of a hub
 * thought) are passed in.
 */
const OWNER_CHUNK_SIZE = 500;

/** Порция `IN (…)` при сборе id дочерних объектов для проверки захвата. */
const LOCK_ID_CHUNK_SIZE = 400;

/** Дочерние объекты владельцев, которые затронет каскад удаления. */
interface CascadeLockTargets {
  commentIds: Set<string>;
  attachmentIds: Set<string>;
}

/**
 * Собрать комментарии и вложения владельцев, которые изменит или удалит
 * каскад: в основе — по физическим таблицам (физический каскад выметает
 * строки всех слоёв), в рабочем слое — по `*_v` (надгробия ставятся лишь
 * видимым в слое строкам). Комментарии-цели (`comment_targets`) включаются:
 * отвязка от удаляемого владельца — тоже изменение комментария.
 */
function collectOwnerDependantsForLocks(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: readonly string[],
  targets: CascadeLockTargets,
): void {
  const base = isBaseContext(ndb);
  for (let i = 0; i < ownerIds.length; i += LOCK_ID_CHUNK_SIZE) {
    const chunk = ownerIds.slice(i, i + LOCK_ID_CHUNK_SIZE);
    if (chunk.length === 0) continue;
    const owners = chunk.map(() => '?').join(', ');
    if (base) {
      const comments = ndb
        .prepare(
          `SELECT id FROM comments WHERE owner_type = ? AND owner_id IN (${owners})`, // layers:physical-read — физический каскад удаляет строки всех слоёв
        )
        .all(ownerType, ...chunk) as { id: string }[];
      for (const row of comments) targets.commentIds.add(row.id);
      const commentTargets = ndb
        .prepare(
          `SELECT DISTINCT comment_id FROM comment_targets WHERE owner_type = ? AND owner_id IN (${owners})`, // layers:physical-read — физический каскад удаляет строки всех слоёв
        )
        .all(ownerType, ...chunk) as { comment_id: string }[];
      for (const row of commentTargets) targets.commentIds.add(row.comment_id);
      const attachments = ndb
        .prepare(
          `SELECT DISTINCT attachment_id FROM attachment_owners -- layers:physical-read
            WHERE owner_type = ? AND owner_id IN (${owners})`,
        )
        .all(ownerType, ...chunk) as { attachment_id: string }[];
      for (const row of attachments) targets.attachmentIds.add(row.attachment_id);
    } else {
      const comments = ndb
        .prepare(`SELECT id FROM comments_v WHERE owner_type = ? AND owner_id IN (${owners})`)
        .all(ownerType, ...chunk) as { id: string }[];
      for (const row of comments) targets.commentIds.add(row.id);
      const commentTargets = ndb
        .prepare(
          `SELECT DISTINCT comment_id FROM comment_targets_v WHERE owner_type = ? AND owner_id IN (${owners})`,
        )
        .all(ownerType, ...chunk) as { comment_id: string }[];
      for (const row of commentTargets) targets.commentIds.add(row.comment_id);
      const attachments = ndb
        .prepare(
          `SELECT DISTINCT attachment_id FROM attachment_owners_v WHERE owner_type = ? AND owner_id IN (${owners})`,
        )
        .all(ownerType, ...chunk) as { attachment_id: string }[];
      for (const row of attachments) targets.attachmentIds.add(row.attachment_id);
    }
  }
}

/**
 * Захват дочерних объектов каскада удаления владельцев (требование f8d55c19):
 * комментариев и вложений, которые каскад изменит или удалит (остаток
 * 4ba7e788, п.7 — F2). Собирает затрагиваемые строки до изменения и проверяет
 * захват массово (`enforceLocks`, порциями); чужой захват — `LOCKED` с
 * держателем до каскада. `actorUserId = null` пропускает проверку (системные
 * операции).
 */
export function enforceOwnerDependantsLocks(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: readonly string[],
  actorUserId: string | null,
): void {
  if (actorUserId === null || ownerIds.length === 0) return;
  const targets: CascadeLockTargets = { commentIds: new Set(), attachmentIds: new Set() };
  collectOwnerDependantsForLocks(ndb, ownerType, ownerIds, targets);
  enforceLocks(ndb, 'comment', [...targets.commentIds], actorUserId);
  enforceLocks(ndb, 'attachment', [...targets.attachmentIds], actorUserId);
}

/**
 * Захват дочерних объектов каскада удаления мысли (требование f8d55c19):
 * инцидентные связи (F1), их концы и зависимые строки мысли и связей
 * (комментарии, вложения). Вызывается до сверки версии и до каскада; чужой
 * захват — `LOCKED` с держателем, ничего не изменено. В основе собирает
 * физические строки всех слоёв, в рабочем слое — видимые (`links_v` и `*_v`).
 */
export function enforceThoughtDeletionCascadeLocks(
  ndb: NetworkDb,
  thoughtId: string,
  actorUserId: string | null,
): void {
  if (actorUserId === null) return;
  const links = (
    isBaseContext(ndb)
      ? ndb
          .prepare(
            'SELECT id, source_id, target_id FROM links WHERE source_id = ? OR target_id = ?', // layers:physical-read — физический каскад удаляет связи всех слоёв
          )
          .all(thoughtId, thoughtId)
      : ndb
          .prepare('SELECT id, source_id, target_id FROM links_v WHERE source_id = ? OR target_id = ?')
          .all(thoughtId, thoughtId)
  ) as { id: string; source_id: string; target_id: string }[];
  const linkIds = links.map((row) => row.id);
  // Удаляемые связи и их концы (связь с захваченной мыслью — f8d55c19).
  enforceLocks(ndb, 'link', linkIds, actorUserId);
  enforceLocks(
    ndb,
    'thought',
    [thoughtId, ...links.flatMap((row) => [row.source_id, row.target_id])],
    actorUserId,
  );
  // Зависимые строки мысли и её инцидентных связей.
  enforceOwnerDependantsLocks(ndb, 'thought', [thoughtId], actorUserId);
  if (linkIds.length > 0) {
    enforceOwnerDependantsLocks(ndb, 'link', linkIds, actorUserId);
  }
}

/**
 * Purge every polymorphic dependant of the given owners: comments primarily
 * owned by them (together with all their m2m targets), target rows pointing at
 * them (secondary attachments are detached, L20 §10.1), attachments (rows,
 * dangling `icon_attachment_id` references and server-stored files) and
 * property values. No-op for an empty list.
 */
export function purgeOwnerDependants(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  const deletedAttachments: DeletedAttachmentSnapshot[] = [];
  for (let i = 0; i < ownerIds.length; i += OWNER_CHUNK_SIZE) {
    deletedAttachments.push(
      ...purgeChunk(ndb, ownerType, ownerIds.slice(i, i + OWNER_CHUNK_SIZE)),
    );
  }
  return deletedAttachments;
}

/**
 * Purge everything removed together with a thought deletion: the thought's
 * polymorphic dependants **and** those of its incident links, then — since S2,
 * when the SQL FKs to `thoughts` were dropped — the former FK cascades
 * themselves: the incident `links` rows, the thought's synonyms and the
 * per-user state pointing at it (views, focus preferences/order, pins, read
 * metrics).
 */
export function purgeThoughtDeletionDependants(
  ndb: NetworkDb,
  thoughtId: string,
): DeletedAttachmentSnapshot[] {
  const deletedAttachments = new Map<string, DeletedAttachmentSnapshot>();
  // layers:physical-read — физический каскад удаляет строки ВО ВСЕХ слоях, поэтому и собирает инцидентные связи по физической таблице (13-layers.md §3.1.2).
  const linkIds = (
    ndb
      .prepare('SELECT id FROM links WHERE source_id = ? OR target_id = ?') // layers:physical-read
      .all(thoughtId, thoughtId) as { id: string }[]
  ).map((row) => row.id);
  for (const snapshot of purgeOwnerDependants(ndb, 'link', linkIds)) {
    deletedAttachments.set(snapshot.id, snapshot);
  }
  for (const snapshot of purgeOwnerDependants(ndb, 'thought', [thoughtId])) {
    deletedAttachments.set(snapshot.id, snapshot);
  }

  // Former FK cascades (docs/13-layers.md §3): `thoughts.id` is no longer a
  // unique parent key, so these tables have no SQL FK any more and the app
  // owns the cleanup.
  ndb.prepare('DELETE FROM links WHERE source_id = ? OR target_id = ?').run(thoughtId, thoughtId); // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  ndb.prepare('DELETE FROM thought_synonyms WHERE thought_id = ?').run(thoughtId); // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  // Пер-мысленный порядок внетиповых свойств (0.14.1, задача 3948af62):
  // строки — содержательное знание мысли и живут ровно столько же, сколько она.
  ndb.prepare('DELETE FROM thought_property_order WHERE thought_id = ?').run(thoughtId); // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  // Внетиповые отборы мысли (0.14.1, задача a28d444b): собственные отборы
  // мысли исчезают вместе с ней (в отличие от thought_views — меток ниже).
  ndb.prepare('DELETE FROM thought_custom_views WHERE thought_id = ?').run(thoughtId); // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  ndb.prepare('DELETE FROM thought_views WHERE thought_id = ?').run(thoughtId);
  ndb.prepare('DELETE FROM user_focus_preferences WHERE focus_thought_id = ?').run(thoughtId);
  ndb
    .prepare('DELETE FROM user_focus_order WHERE focus_thought_id = ? OR thought_id = ?')
    .run(thoughtId, thoughtId);
  ndb.prepare('DELETE FROM user_pinned_thoughts WHERE thought_id = ?').run(thoughtId);
  ndb.prepare('DELETE FROM thought_read_metrics WHERE thought_id = ?').run(thoughtId);
  return [...deletedAttachments.values()];
}

// ---------------------------------------------------------------------------
// Tombstone cascade (a layer context, 13-layers.md §5.2)
// ---------------------------------------------------------------------------

/**
 * Надгробия на все видимые зависимые строки владельцев в текущем слое:
 * комментарии (вместе с их привязками `comment_targets`), вторичные привязки
 * комментариев к владельцу, вложения (только строки — физический файл общий
 * для всех слоёв, §5.3) и значения свойств. Для владельца-мысли — ещё и её
 * видимые синонимы. No-op для пустого списка; чтения — только через
 * представления `*_v` (надгробие нужно ставить лишь строкам, которые слой
 * сейчас показывает).
 */
export function tombstoneOwnerDependants(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  const hiddenAttachments: DeletedAttachmentSnapshot[] = [];
  for (let i = 0; i < ownerIds.length; i += OWNER_CHUNK_SIZE) {
    hiddenAttachments.push(
      ...tombstoneChunk(ndb, ownerType, ownerIds.slice(i, i + OWNER_CHUNK_SIZE)),
    );
  }
  return hiddenAttachments;
}

/** Single-chunk tombstone sweep; `ownerIds` must be non-empty and ≤ OWNER_CHUNK_SIZE. */
function tombstoneChunk(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  if (ownerIds.length === 0) return [];
  const owners = ownerIds.map(() => '?').join(', ');

  // Комментарии, где владелец — первичный: надгробие самому комментарию и
  // всем его видимым привязкам (m2m).
  const commentIds = (
    ndb
      .prepare(`SELECT id FROM comments_v WHERE owner_type = ? AND owner_id IN (${owners})`)
      .all(ownerType, ...ownerIds) as { id: string }[]
  ).map((r) => r.id);
  for (const commentId of commentIds) {
    const targetIds = (
      ndb.prepare('SELECT id FROM comment_targets_v WHERE comment_id = ?').all(commentId) as {
        id: string;
      }[]
    ).map((r) => r.id);
    for (const targetId of targetIds) materializeTombstone(ndb, 'comment_targets', targetId);
    materializeTombstone(ndb, 'comments', commentId);
    // Проекция задач (0.16.1): комментарий пропал из текущего слоя — строки
    // слоя уберёт пере-парс после коммита (события thoughts.delete и др.).
    queueTaskReparse(ndb, commentId);
  }

  // Вторичные привязки чужих комментариев к этому владельцу — отвязываются
  // (надгробие на строку привязки, L20 §10.1).
  const secondaryIds = (
    ndb
      .prepare(`SELECT id FROM comment_targets_v WHERE owner_type = ? AND owner_id IN (${owners})`)
      .all(ownerType, ...ownerIds) as { id: string }[]
  ).map((r) => r.id);
  for (const targetId of secondaryIds) materializeTombstone(ndb, 'comment_targets', targetId);

  // Вложения: надгробим только ВЛАДЕНИЯ владельца в этом слое — вложение может
  // принадлежать и другим объектам (ADR 9f90b010). Видимую строку вложения
  // прячем, лишь когда живых владений не осталось ни в одном рабочем слое.
  // Физический файл один на все слои, из слоя не трогается (§5.3).
  const ownedAttachments = ndb
    .prepare(
      `SELECT id, attachment_id FROM attachment_owners_v WHERE owner_type = ? AND owner_id IN (${owners})`,
    )
    .all(ownerType, ...ownerIds) as { id: string; attachment_id: string }[];
  const affectedAttachmentIds = new Set<string>();
  for (const ownership of ownedAttachments) {
    materializeTombstone(ndb, 'attachment_owners', ownership.id);
    affectedAttachmentIds.add(ownership.attachment_id);
  }
  const hiddenAttachments: DeletedAttachmentSnapshot[] = [];
  for (const attachmentId of affectedAttachmentIds) {
    // Вложение теряет видимость в этом слое, лишь когда живых владений не
    // осталось ни в одном рабочем слое (hasLiveOwnershipAnywhere, как в
    // removeOwner): цепочная attachment_owners_v не видит владельца в
    // сиблинг-слое и ошибочно скрывала живое вложение (ошибка 0eb0e466).
    // Файл общий для всех слоёв — из слоя не трогается (§5.3).
    if (!hasLiveOwnershipAnywhere(ndb, attachmentId)) {
      const snapshot = readLayerAttachmentSnapshot(ndb, attachmentId);
      if (snapshot !== null) hiddenAttachments.push(snapshot);
      materializeTombstone(ndb, 'attachments', attachmentId);
    }
  }

  // Значения свойств владельца (и его связей — вызывающий код передаёт их id
  // отдельным вызовом с ownerType='link').
  const valueIds = (
    ndb
      .prepare(`SELECT id FROM property_values_v WHERE owner_type = ? AND owner_id IN (${owners})`)
      .all(ownerType, ...ownerIds) as { id: string }[]
  ).map((r) => r.id);
  for (const valueId of valueIds) materializeTombstone(ndb, 'property_values', valueId);

  // Синонимы есть только у мыслей.
  if (ownerType === 'thought') {
    const synonymIds = (
      ndb
        .prepare(`SELECT id FROM thought_synonyms_v WHERE thought_id IN (${owners})`)
        .all(...ownerIds) as { id: string }[]
    ).map((r) => r.id);
    for (const synonymId of synonymIds) materializeTombstone(ndb, 'thought_synonyms', synonymId);

    // Порядок внетиповых свойств (0.14.1, задача 3948af62): надгробие ставится
    // видимым в этом слое строкам — ровно как значениям и синонимам.
    const orderIds = (
      ndb
        .prepare(`SELECT id FROM thought_property_order_v WHERE thought_id IN (${owners})`)
        .all(...ownerIds) as { id: string }[]
    ).map((r) => r.id);
    for (const orderId of orderIds) materializeTombstone(ndb, 'thought_property_order', orderId);

    // Внетиповые отборы мысли (0.14.1, задача a28d444b): надгробие видимым в
    // слое строкам — по образцу порядка свойств. Строки других слоёв не трогаем.
    const customViewIds = (
      ndb
        .prepare(`SELECT id FROM thought_custom_views_v WHERE thought_id IN (${owners})`)
        .all(...ownerIds) as { id: string }[]
    ).map((r) => r.id);
    for (const viewId of customViewIds) materializeTombstone(ndb, 'thought_custom_views', viewId);
  }
  return hiddenAttachments;
}

/**
 * Собрать видимые в текущем слое зависимости владельца, которые перенесёт
 * {@link repointOwnerDependantsInLayer}: комментарии (первичные `comments_v` +
 * вторичные привязки `comment_targets_v`) и вложения (владения
 * `attachment_owners_v` + legacy-зеркало `attachments_v`) — те же строки, что
 * перенесут `repointOwnerCommentsInLayer` и `repointAttachmentOwnersInLayer`.
 */
function collectOwnerRepointLockIds(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerId: string,
): { commentIds: string[]; attachmentIds: string[] } {
  const comments = ndb
    .prepare('SELECT id FROM comments_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, ownerId) as { id: string }[];
  const targets = ndb
    .prepare('SELECT comment_id FROM comment_targets_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, ownerId) as { comment_id: string }[];
  const ownerships = ndb
    .prepare(
      'SELECT DISTINCT attachment_id FROM attachment_owners_v WHERE owner_type = ? AND owner_id = ?',
    )
    .all(ownerType, ownerId) as { attachment_id: string }[];
  const mirrored = ndb
    .prepare('SELECT id FROM attachments_v WHERE owner_type = ? AND owner_id = ?')
    .all(ownerType, ownerId) as { id: string }[];
  return {
    commentIds: [
      ...new Set([...comments.map((row) => row.id), ...targets.map((row) => row.comment_id)]),
    ],
    attachmentIds: [
      ...new Set([...ownerships.map((row) => row.attachment_id), ...mirrored.map((row) => row.id)]),
    ],
  };
}

/**
 * Захват переносимых зависимостей владельца (f8d55c19, остаток 4ba7e788,
 * блокер Б): смена владельца комментария, его привязки или вложения — запись
 * в объект, чужой захват любого из них — `LOCKED` с держателем. Вызывается
 * вызывающим до первой записи — `updateLink` вызывает его до сверки версии и
 * до `repointLinkInLayer` (порядок «захват → версия»). `actorUserId = null`
 * пропускает проверку (системные операции).
 */
export function enforceOwnerRepointLocks(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerId: string,
  actorUserId: string | null,
): void {
  if (actorUserId === null) return;
  const { commentIds, attachmentIds } = collectOwnerRepointLockIds(ndb, ownerType, ownerId);
  enforceLocks(ndb, 'comment', commentIds, actorUserId);
  enforceLocks(ndb, 'attachment', attachmentIds, actorUserId);
}

/**
 * Перенос зависимостей владельца на другой логический id в ТЕКУЩЕМ слое —
 * операция-сестра {@link tombstoneOwnerDependants} (S14: смена концов ребра в
 * рабочем слое — надгробие старой строки и вставка под новым `id`, требование
 * `1f1200a1`; зависимости переезжают за новым `id`, требование `b2eefbfb`,
 * ревизия 14.12.2026).
 *
 * Переносятся ВСЕ видимые зависимости: комментарии (постоянный и
 * хронологические) вместе с их привязками `comment_targets`, владения
 * вложениями (`attachment_owners` + legacy-зеркало `attachments`) и значения
 * свойств (`property_values`). Копирования строк нет: строка предка
 * материализуется в текущий слой, затем у неё меняется только `owner_id` —
 * `id` зависимостей сохраняются (исключение детерминированного id постоянного
 * комментария — `db/comment-permanent-id.ts`).
 *
 * Вызывать ДО надгробия владельца: чтения идут представлениями слоя, где
 * владелец ещё видим. Остаток после переноса надгробится вызывающим
 * ({@link tombstoneOwnerDependants}) — страховка от сирот, перенесённое он уже
 * не видит.
 *
 * Захват переносимых дочерних объектов (комментариев, их привязок и вложений)
 * проверяет вызывающий до первой записи (`enforceOwnerRepointLocks`, f8d55c19,
 * остаток 4ba7e788, блокер Б): `updateLink` вызывает его до сверки версии и до
 * `repointLinkInLayer`. Функция сама захват не проверяет — как и каскадные
 * помощники (`purge*`/`tombstone*`), она выполняет перенос по уже проверенному
 * захвату. Собираются те же видимые строки, что перенесут
 * `repointOwnerCommentsInLayer` (комментарии `comments_v` + их привязки
 * `comment_targets_v`) и `repointAttachmentOwnersInLayer` (владения
 * `attachment_owners_v` + legacy-зеркало `attachments_v`). Значения свойств
 * (`property_values`) отдельного вида захвата не имеют — они часть
 * владельца-связи, чей захват уже проверен `enforceLinkLock` в `updateLink`.
 */
export function repointOwnerDependantsInLayer(
  ndb: NetworkDb,
  ownerType: OwnerType,
  fromOwnerId: string,
  toOwnerId: string,
  actorUserId: string,
): void {
  repointOwnerCommentsInLayer(ndb, ownerType, fromOwnerId, toOwnerId, actorUserId);
  repointAttachmentOwnersInLayer(ndb, ownerType, fromOwnerId, toOwnerId);
  // Значения свойств: id строки переезжает вместе с владельцем (то же
  // соглашение, что у детерминированного id — миграция 036); `updated_at`
  // отражает правку владельца.
  const now = new Date().toISOString();
  const valueIds = (
    ndb
      .prepare('SELECT id FROM property_values_v WHERE owner_type = ? AND owner_id = ?')
      .all(ownerType, fromOwnerId) as { id: string }[]
  ).map((row) => row.id);
  for (const valueId of valueIds) {
    materializeShadow(ndb, 'property_values', valueId);
    ndb
      .prepare(
        'UPDATE property_values SET owner_id = ?, updated_at = ? WHERE id = ? AND layer_id = ?',
      )
      .run(toOwnerId, now, valueId, ndb.layerId);
  }
}

/**
 * Надгробия на всё поддерево зависимых строк мысли в текущем слое
 * (13-layers.md §5.2): сама мысль, её видимые связи (с обеих сторон) вместе с
 * их зависимыми строками, комментарии, вложения, значения свойств и синонимы.
 * Дети не удаляются — каскад бьёт по строкам связей, а не по дочерним мыслям:
 * ребёнок остаётся, но теряет эту связь.
 */
export function tombstoneThoughtDeletionDependants(
  ndb: NetworkDb,
  thoughtId: string,
): DeletedAttachmentSnapshot[] {
  const hiddenAttachments = new Map<string, DeletedAttachmentSnapshot>();
  // Сначала зависимые строки инцидентных связей, затем сами связи, затем
  // зависимые строки самой мысли и она сама.
  const linkIds = (
    ndb
      .prepare('SELECT id FROM links_v WHERE source_id = ? OR target_id = ?')
      .all(thoughtId, thoughtId) as { id: string }[]
  ).map((r) => r.id);
  for (const snapshot of tombstoneOwnerDependants(ndb, 'link', linkIds)) {
    hiddenAttachments.set(snapshot.id, snapshot);
  }
  for (const linkId of linkIds) materializeTombstone(ndb, 'links', linkId);
  for (const snapshot of tombstoneOwnerDependants(ndb, 'thought', [thoughtId])) {
    hiddenAttachments.set(snapshot.id, snapshot);
  }
  materializeTombstone(ndb, 'thoughts', thoughtId);
  return [...hiddenAttachments.values()];
}

/** Single-chunk purge; `ownerIds` must be non-empty and ≤ OWNER_CHUNK_SIZE. */
function purgeChunk(
  ndb: NetworkDb,
  ownerType: OwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  if (ownerIds.length === 0) return [];
  const owners = ownerIds.map(() => '?').join(', ');

  // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  // Comments where an owner is the primary owner are deleted with all their
  // m2m targets; target rows pointing at the owner are detached (L20 §10.1).
  // layers:physical-read — суб-SELECT перечисляет логические id по ВСЕМ слоям:
  // физический DELETE ниже выметает строки каждого слоя, включая надгробия.
  const commentIds = (
    ndb
      .prepare(
        `SELECT id FROM comments WHERE owner_type = ? AND owner_id IN (${owners})`, // layers:physical-read
      )
      .all(ownerType, ...ownerIds) as { id: string }[]
  ).map((row) => row.id);
  // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  ndb
    .prepare(
      `DELETE FROM comment_targets WHERE comment_id IN
         (SELECT id FROM comments WHERE owner_type = ? AND owner_id IN (${owners}))`, // layers:physical-read
    )
    .run(ownerType, ...ownerIds);
  ndb
    .prepare(`DELETE FROM comments WHERE owner_type = ? AND owner_id IN (${owners})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(ownerType, ...ownerIds);
  ndb
    .prepare(`DELETE FROM comment_targets WHERE owner_type = ? AND owner_id IN (${owners})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(ownerType, ...ownerIds);

  // Проекция задач (0.16.1): строки навсегда удалённых комментариев не должны
  // жить в материализованной проекции (все слои — `comment_id` исчез).
  deleteTaskProjectionOfComments(ndb, commentIds);

  // Вложения: снимаем только ВЛАДЕНИЯ владельца (строки `attachment_owners`);
  // вложение и файл уходят по исчезновению последнего живого владельца (ADR
  // 9f90b010). Чужие владения и их файлы не трогаются.
  const deletedAttachments = purgeOwnerAttachmentsChunk(ndb, ownerType, ownerIds);

  ndb
    .prepare(`DELETE FROM property_values WHERE owner_type = ? AND owner_id IN (${owners})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(ownerType, ...ownerIds);
  return deletedAttachments;
}

// ---------------------------------------------------------------------------
// Multi-owned attachments (ADR 9f90b010): ownership-scoped purge
// ---------------------------------------------------------------------------

/**
 * Снять владения вложениями удаляемых объектов и убрать вложения, оставшиеся
 * без живых владельцев. Единственный источник истины о владении — строки
 * `attachment_owners`; owner-колонки `attachments` не читаются (постоянно
 * неактуальное зеркало, см. предупреждение в attachment-service).
 *
 * Используется физическим каскадом мыслей/связей и физическим удалением
 * публикации (в основе, `is_base_context`). No-op для пустого списка.
 */
export function purgeOwnerAttachments(
  ndb: NetworkDb,
  ownerType: AttachmentPurgeOwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  const deletedAttachments: DeletedAttachmentSnapshot[] = [];
  for (let i = 0; i < ownerIds.length; i += OWNER_CHUNK_SIZE) {
    deletedAttachments.push(
      ...purgeOwnerAttachmentsChunk(ndb, ownerType, ownerIds.slice(i, i + OWNER_CHUNK_SIZE)),
    );
  }
  return deletedAttachments;
}

/** Single-chunk ownership purge; `ownerIds` non-empty and ≤ OWNER_CHUNK_SIZE. */
function purgeOwnerAttachmentsChunk(
  ndb: NetworkDb,
  ownerType: AttachmentPurgeOwnerType,
  ownerIds: string[],
): DeletedAttachmentSnapshot[] {
  if (ownerIds.length === 0) return [];
  const owners = ownerIds.map(() => '?').join(', ');

  // Вложения, которыми владел удаляемый объект, — по СЫРОЙ таблице, во ВСЕХ
  // слоях: физический каскад выметает строки каждого слоя.
  const attachmentIds = (
    ndb
      .prepare(
        `SELECT DISTINCT attachment_id FROM attachment_owners -- layers:physical-read
          WHERE owner_type = ? AND owner_id IN (${owners})`,
      )
      .all(ownerType, ...ownerIds) as { attachment_id: string }[]
  ).map((r) => r.attachment_id);

  // Снимаем ТОЛЬКО владения удаляемого объекта.
  ndb
    .prepare(`DELETE FROM attachment_owners WHERE owner_type = ? AND owner_id IN (${owners})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(ownerType, ...ownerIds);

  if (attachmentIds.length === 0) return [];

  // Вложение и файл уходят, только если не осталось ни одного живого владения
  // во всех рабочих слоях (служебные слои не считаются).
  const orphanIds = attachmentIds.filter((id) => !hasLiveOwnershipAnywhere(ndb, id));
  if (orphanIds.length === 0) return [];
  return removeOrphanAttachments(ndb, orphanIds);
}

/**
 * Физически удалить осиротевшие вложения (живых владений нет) вместе с их
 * серверными файлами и почистить висячие ссылки-иконки/обложки. Строки всех
 * слоёв: вложение — общий ресурс сети. Возвращает снимки удалённых строк
 * (до удаления) для журнала активности.
 */
function removeOrphanAttachments(
  ndb: NetworkDb,
  attachmentIds: string[],
): DeletedAttachmentSnapshot[] {
  const ids = attachmentIds.map(() => '?').join(', ');
  const rows = ndb
    .prepare(
      `SELECT DISTINCT id, kind, file_path, title, url FROM attachments -- layers:physical-read
        WHERE id IN (${ids})`,
    )
    .all(...attachmentIds) as {
      id: string;
      kind: AttachmentKind;
      file_path: string | null;
      title: string | null;
      url: string | null;
    }[];
  const rawSnapshots = new Map<string, DeletedAttachmentSnapshot>();
  for (const row of rows) {
    if (!rawSnapshots.has(row.id)) {
      rawSnapshots.set(row.id, {
        id: row.id,
        title: row.title,
        url: row.url,
        file_path: row.file_path,
      });
    }
  }
  const deletedAttachments: DeletedAttachmentSnapshot[] = [];
  for (const id of attachmentIds) {
    const snapshot = readLayerAttachmentSnapshot(ndb, id) ?? rawSnapshots.get(id);
    if (snapshot !== undefined) deletedAttachments.push(snapshot);
  }

  // Строки владений, оставшиеся в служебных слоях, тоже убираем — иначе они
  // ссылались бы на удалённое вложение.
  ndb.prepare(`DELETE FROM attachment_owners WHERE attachment_id IN (${ids})`).run(...attachmentIds); // layers:physical-write — физический каскад-вычистка владельца во всех слоях
  ndb.prepare(`DELETE FROM attachments WHERE id IN (${ids})`).run(...attachmentIds); // layers:physical-write — физический каскад-вычистка владельца во всех слоях

  // Висячих ссылок-иконок (L16) и обложек публикаций не оставляем.
  ndb
    .prepare(`UPDATE thoughts SET icon_attachment_id = NULL WHERE icon_attachment_id IN (${ids})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(...attachmentIds);
  ndb
    .prepare(`UPDATE publications SET cover_attachment_id = NULL WHERE cover_attachment_id IN (${ids})`) // layers:physical-write — физический каскад-вычистка владельца во всех слоях
    .run(...attachmentIds);

  for (const row of rows) {
    // Тот же серверный файл может ещё использоваться другой живой строкой
    // (вторая ссылка через `PATCH …/file_path`) — тогда файл сохраняем.
    if (
      row.kind === 'file' &&
      row.file_path !== null &&
      storedFileInUse(ndb, path.resolve(row.file_path))
    ) {
      continue;
    }
    removeStoredFile(ndb, row.kind, row.file_path);
  }
  return deletedAttachments;
}
