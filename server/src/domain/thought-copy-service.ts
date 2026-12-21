/**
 * Bulk "copy / paste" of thoughts across networks (workplan L26).
 *
 * {@link copyThoughtsBatch} materialises the snapshot the client captured
 * (see `shared/src/types/thought-copy.ts`) under a chosen parent thought in
 * the destination network. The whole run is wrapped in a single transaction
 * so a partial failure never leaves the network with half-created rows.
 *
 * Resolution rules:
 *  - thought type: by id → by name (catching NOT_FOUND) → null;
 *  - link type: by id → by `name_forward` → by `name_reverse` → null;
 *  - значения свойств проходят как есть (клиент обязан отправлять значения
 *    под типы целевой сети); ссылки — рёбра в снапшоте `links`, их типы
 *    резолвятся правилом выше (0.8.1, thought_ref упразднён миграцией 040).
 *
 * The client is responsible for rewriting wiki-links in permanent comments
 * (`[[#<id>]]` → `[[n:<source_network_id>#<id>]]`) when the source and
 * destination networks differ. The server stores the body verbatim.
 *
 * On top of the inter-thought links in the snapshot the server also creates
 * plain untyped parent-links from `parent_thought_id` to every newly
 * created thought — the spec requires the pasted thoughts to be children of
 * the destination cloud.
 */

import { randomUUID } from 'node:crypto';

import {
  type Attachment,
  EtnError,
  formatCrossNetworkAddress,
  type IconKind,
  isCrossNetworkAddress,
  type Link,
  type LinkStyle,
  type PropertyValueType,
  type PropertyValueValue,
  type Thought,
  type ThoughtCopyAttachment,
  type ThoughtCopyInput,
  type ThoughtCopyItem,
  type ThoughtCopyLink,
  type ThoughtCopyLinkAddress,
  type ThoughtCopyResult,
  type ThoughtCopySnapshot,
  type ThoughtCopyWarning,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { AttachmentFileCopier, createAttachmentResult } from './attachment-service.js';
import { createComment } from './comment-service.js';
import type { CrossNetworkAccessContext } from './cross-network-ref-service.js';
import { createLink } from './link-service.js';
import { resolveLinkTypeIdByName } from './link-type-service.js';
import { getNetworkPropertyByName, setPropertyValue } from './property-service.js';
import { resolveThoughtTypeIdByName } from './thought-type-service.js';
import { createThought, getThoughtOrThrow } from './thought-service.js';

// ---------------------------------------------------------------------------
// Resolvers (id → name → null)
// ---------------------------------------------------------------------------

/**
 * Resolve a thought type for a snapshot by id, then by name. Returns `null`
 * when neither matches. The root type is silently ignored — the spec says
 * "очищается", and the root would be rejected by `createThought` anyway
 * (L21). Returns `null` when the snapshot has neither id nor name.
 */
function resolveThoughtTypeId(ndb: NetworkDb, snap: ThoughtCopySnapshot): string | null {
  if (snap.type.id !== null && snap.type.id !== '') {
    const row = ndb.prepare('SELECT id, is_root FROM thought_types_v WHERE id = ?').get(snap.type.id) as
      | { id: string; is_root: number }
      | undefined;
    if (row !== undefined && row.is_root !== 1) return row.id;
  }
  if (snap.type.name !== null && snap.type.name.trim() !== '') {
    try {
      return resolveThoughtTypeIdByName(ndb, snap.type.name);
    } catch (err) {
      if (err instanceof EtnError && err.code === 'NOT_FOUND') return null;
      throw err;
    }
  }
  return null;
}

/**
 * Resolve a link type for a snapshot: by id, then by `name_forward`, then
 * by `name_reverse`. Ambiguity or absence degrades to `null` rather than
 * failing the whole paste.
 *
 * Экспортируется, чтобы `copy_subtree` при `duplicate_policy=reuse`
 * докопировал отсутствующие связи тех же переиспользованных мыслей тем же
 * правилом резолва (одна каноническая реализация, без дубля).
 */
export function resolveCopyLinkTypeId(
  ndb: NetworkDb,
  snap: ThoughtCopyLink['type'],
): string | null {
  if (snap.id !== null && snap.id !== '') {
    const row = ndb.prepare('SELECT id, is_root FROM link_types_v WHERE id = ?').get(snap.id) as
      | { id: string; is_root: number }
      | undefined;
    if (row !== undefined && row.is_root !== 1) return row.id;
  }
  return resolveByNames(ndb, snap.name_forward, snap.name_reverse);
}

/** Try forward name, then reverse; swallow NOT_FOUND and ambiguity. */
function resolveByNames(
  ndb: NetworkDb,
  nameForward: string | null,
  nameReverse: string | null,
): string | null {
  for (const candidate of [nameForward, nameReverse]) {
    if (candidate === null || candidate.trim() === '') continue;
    try {
      return resolveLinkTypeIdByName(ndb, candidate);
    } catch (err) {
      if (!(err instanceof EtnError)) throw err;
      if (err.code !== 'NOT_FOUND' && err.code !== 'VALIDATION_ERROR') throw err;
    }
  }
  return null;
}

/**
 * Развернуть JSON-строку массива кросс-сетевых адресов из `value_text`
 * серверного снапшота (`copySubtree`) в массив адресов. Строка разворачивается,
 * только если целиком является непустым JSON-массивом валидных адресов
 * `n:<network_id>#<thought_id>`; любой прочий текст остаётся как есть. Один
 * адрес возвращается строкой: массив у одиночного свойства запись отвергает.
 */
function expandCrossNetworkAddressList(value: string): PropertyValueValue {
  if (!value.startsWith('[')) return value;
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value;
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return value;
  if (!parsed.every((item) => typeof item === 'string' && isCrossNetworkAddress(item))) {
    return value;
  }
  return parsed.length === 1 ? (parsed[0] as string) : (parsed as string[]);
}

/**
 * Значение свойства из снапшота копирования → форма для записи.
 *
 * Нормализация применяется ТОЛЬКО к свойству-получателю вида
 * `cross_network_ref`: у остальных видов значение копируется как есть (обычное
 * `text`-свойство с буквальным JSON-массивом адресов не должно менять
 * представление или терять значение — ошибка 24d1293a, круг 2).
 *
 * Клиентский снапшот несёт значение `cross_network_ref` в DTO-форме
 * `CrossNetworkRefValue[]` (как его отдаёт чтение свойств), а серверный снапшот
 * `copySubtree` — сырой `value_text`: строку адреса или JSON-массив адресов
 * (`config.multiple`). Запись принимает адреса-строки
 * `n:<network_id>#<thought_id>` (для многозначного — их массив): без свёртки и
 * разворачивания значение отвергалось бы `VALIDATION_ERROR` даже с кросс-сетевым
 * контекстом (ошибка 24d1293a). Массив объектов с валидными
 * `network_id`/`thought_id` сворачивается в адреса, JSON-строка массива
 * адресов разворачивается в массив (один адрес — строкой: массив у одиночного
 * свойства запись отвергает); прочие значения возвращаются как есть.
 */
export function normaliseCopyPropertyValue(
  value: PropertyValueValue,
  valueType: PropertyValueType | null | undefined,
): PropertyValueValue {
  if (valueType !== 'cross_network_ref') return value;
  if (typeof value === 'string') return expandCrossNetworkAddressList(value);
  if (!Array.isArray(value) || value.length === 0) return value;
  const addresses: string[] = [];
  for (const item of value as unknown[]) {
    if (item === null || typeof item !== 'object') return value;
    const ref = item as { network_id?: unknown; thought_id?: unknown };
    if (typeof ref.network_id !== 'string' || typeof ref.thought_id !== 'string') return value;
    try {
      addresses.push(formatCrossNetworkAddress(ref.network_id, ref.thought_id));
    } catch {
      return value;
    }
  }
  return addresses.length === 1 ? addresses[0]! : addresses;
}

/**
 * Write a map of property values to a newly created thought. Values are
 * passed through verbatim — the property service rejects anything that does
 * not fit the destination type's `value_type`. Каждый ключ пишется своей
 * транзакцией (`setPropertyValue`): непереносимое значение (например,
 * `cross_network_ref` без кросс-сетевого контекста) не откатывает остальные
 * свойства мысли — оно возвращается в списке пропущенных ключей и попадает в
 * `warnings` результата копирования (ошибка 24d1293a). Значения
 * свойств-связей сюда не попадают: ссылки — рёбра снапшота, они копируются
 * механикой рёбер с резолвом типа связи (0.8.1, миграция 040 упразднила
 * `thought_ref`).
 */
function resolveProperties(
  ndb: NetworkDb,
  thoughtId: string,
  raw: Record<string, PropertyValueValue>,
  actorUserId: string,
  crossNetworkAccess: CrossNetworkAccessContext | undefined,
): string[] {
  const missed: string[] = [];
  for (const [key, value] of Object.entries(raw)) {
    try {
      const targetType = getNetworkPropertyByName(ndb, key)?.value_type ?? null;
      setPropertyValue(
        ndb,
        'thought',
        thoughtId,
        key,
        normaliseCopyPropertyValue(value, targetType),
        actorUserId,
        crossNetworkAccess,
      );
    } catch (err) {
      // Значение, которое целевая сеть не принимает, не должно ронять копию
      // и терять остальные свойства мысли: пропуск уходит в warnings.
      if (!(err instanceof EtnError)) throw err;
      missed.push(key);
    }
  }
  return missed;
}

/**
 * Предупреждение «значения свойств не перенесены» (ошибка 24d1293a). Одна
 * форма текста на все copy-пути (REST, MCP `copy_subtree`, домен).
 */
export function propertyNotCopiedWarning(
  thoughtId: string,
  sourceThoughtId: string | null,
  properties: string[],
): ThoughtCopyWarning {
  return {
    code: 'PROPERTY_NOT_COPIED',
    part: 'property',
    owner_type: 'thought',
    thought_id: thoughtId,
    source_thought_id: sourceThoughtId,
    properties,
    message: `Failed to copy property values: ${properties.join(', ')}.`,
  };
}

/** Предупреждение: постоянный комментарий мысли/связи не перенесён (e1b5daa0). */
export function permanentCommentNotCopiedWarning(
  ownerType: 'thought' | 'link',
  thoughtId: string,
  sourceThoughtId: string | null,
  link?: { link_id?: string | null; link?: ThoughtCopyLinkAddress },
): ThoughtCopyWarning {
  return {
    code: 'PERMANENT_COMMENT_NOT_COPIED',
    part: 'permanent_comment',
    owner_type: ownerType,
    thought_id: thoughtId,
    source_thought_id: sourceThoughtId,
    properties: [],
    ...(link ?? {}),
  };
}

/** Предупреждение: вложение мысли/связи не перенесено (e1b5daa0). */
export function attachmentNotCopiedWarning(
  ownerType: 'thought' | 'link',
  thoughtId: string,
  sourceThoughtId: string | null,
  attachmentIndex: number,
  link?: { link_id?: string | null; link?: ThoughtCopyLinkAddress },
): ThoughtCopyWarning {
  return {
    code: 'ATTACHMENT_NOT_COPIED',
    part: 'attachment',
    owner_type: ownerType,
    thought_id: thoughtId,
    source_thought_id: sourceThoughtId,
    properties: [],
    attachment_index: attachmentIndex,
    ...(link ?? {}),
  };
}

/** Предупреждение: связь не создана при `reuse` (e1b5daa0). */
export function linkNotCopiedWarning(
  thoughtId: string,
  sourceThoughtId: string | null,
  link: ThoughtCopyLinkAddress,
): ThoughtCopyWarning {
  return {
    code: 'LINK_NOT_COPIED',
    part: 'link',
    owner_type: 'link',
    thought_id: thoughtId,
    source_thought_id: sourceThoughtId,
    properties: [],
    link,
  };
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Options of {@link copyThoughtsBatch}.
 */
export interface CopyBatchOptions {
  /**
   * Планировщик физического копирования файлов при **межсетевом** копировании
   * ({@link AttachmentFileCopier}, ошибка b83a7d89). Задан — `kind='file'`
   * вложения получают уникальные копии в целевой сети; вызывающий обязан
   * вызвать `fileCopier.commit()` ПОСЛЕ фиксации БД. Не задан — пути вложений
   * переносятся как есть (внутрисетевое копирование, единственный файл шарится).
   */
  fileCopier?: AttachmentFileCopier | null;
  /**
   * Кросс-сетевой контекст записи значений `cross_network_ref` (ошибка
   * 24d1293a, требование 717ca2cb). С ним значение переносится как есть
   * (живой резолв цели в чужой сети + снапшот имени). Без него такое значение
   * не записывается, но НЕ теряется молча — попадает в `warnings` результата.
   * Воркер write-пула контекст не получает: копия с кросс-сетевыми адресами
   * исполняется в главном потоке (`copyBatchNeedsMainThread`).
   */
  crossNetworkAccess?: CrossNetworkAccessContext;
}

/**
 * Собрать планировщик копирования файлов для операции копирования: `null`,
 * когда копирование внутри одной сети (`input.source_network_id` совпадает с
 * целевой) или каталог вложений источника неизвестен. Единая точка принятия
 * решения «межсетевое ли копирование» — по `source_network_id`, без эвристик.
 */
export function makeCopyFileCopier(
  ndb: NetworkDb,
  input: ThoughtCopyInput,
  sourceAttachmentsDir: string | undefined,
  warn?: (message: string, details?: Record<string, unknown>) => void,
): AttachmentFileCopier | null {
  if (sourceAttachmentsDir === undefined) return null;
  if (input.source_network_id === ndb.networkId) return null;
  return new AttachmentFileCopier(ndb, sourceAttachmentsDir, warn);
}

/**
 * Materialise a clipboard snapshot inside `ndb`. Throws on the parent-thought
 * validation only — individual thought failures (type unmappable, attachment
 * failure) degrade silently per the spec (the field is cleared, the rest of
 * the batch keeps going).
 */
export function copyThoughtsBatch(
  ndb: NetworkDb,
  input: ThoughtCopyInput,
  actorUserId: string,
  options: CopyBatchOptions = {},
): ThoughtCopyResult {
  // Если parent_thought_id задан, проверяем его существование up-front —
  // каждая новая мысль получает parent-link к нему и мы хотим точный 404,
  // если целевая "облако" была удалена между кликом меню и прилётом запроса.
  // Пустая строка — корневые мысли остаются без входящей связи (round-trip
  // copy_subtree не должен автоматически подвешивать к HOME).
  if (input.parent_thought_id !== '') {
    getThoughtOrThrow(ndb, input.parent_thought_id);
  }

  // Межсетевое копирование определяется строго по сети-источнику снапшота
  // (см. makeCopyFileCopier). Файлы вложений копируются физически только в этом
  // случае; внутри сети единственный экземпляр файла шарится между строками.
  const copier = options.fileCopier ?? null;

  return ndb.transaction(() => {
    const thoughtIdMap: Record<string, string> = {};
    const linkIdMap: Record<string, string> = {};
    const createdThoughts: Thought[] = [];
    const createdLinks: Link[] = [];
    const createdAttachments: Attachment[] = [];
    // id только РЕАЛЬНО созданных вложений (`!reused`): `created_attachments`
    // сохраняет контракт ответа и включает переиспользованное по хэшу строку,
    // но журнал/события `attachment.created` строятся по этому списку (497b4bb0).
    const createdAttachmentIds: string[] = [];
    /** Нефатальные предупреждения: значения свойств, которые не перенеслись
     *  (ошибка 24d1293a). Молчаливая потеря данных недопустима. */
    const warnings: ThoughtCopyWarning[] = [];
    /** Рёбра link-дефолтов типа у скопированных мыслей (ошибка 8655842b) —
     *  добавляются в `created_links` готовой формой в самом конце. */
    const defaultLinkIds: string[] = [];

    // A copied thought must keep its parent-link only when its parent also
    // belongs to the selection (else the link would dangle); on the paste
    // path this same condition is reused to decide who gets a new
    // parent-link to the destination cloud. Any thought that's the target
    // of at least one copied inter-thought link is "internal" to the
    // copied subgraph and will already have its hierarchy preserved
    // through the copied links — attaching it to the paste target would
    // create a second parent (and visually a duplicate child row in the
    // children zone). The remaining thoughts — those that no copied link
    // points to — are the roots of the subgraph and get exactly one new
    // parent-link to the paste target.
    const hasIncomingCopiedLink = new Set<string>();
    for (const link of input.links) {
      hasIncomingCopiedLink.add(link.target_id);
    }

    for (const item of input.thoughts) {
      const created = createOneThought(
        ndb,
        item,
        actorUserId,
        createdAttachments,
        createdAttachmentIds,
        copier,
        options.crossNetworkAccess,
      );
      if (created === null) continue;
      const { sourceId, thought, missedProperties, commentFailed, failedAttachmentIndices } = created;
      const sourceRef = sourceId === '' ? null : sourceId;
      thoughtIdMap[sourceId] = thought.id;
      createdThoughts.push(thought);
      if (missedProperties.length > 0) {
        warnings.push(propertyNotCopiedWarning(thought.id, sourceRef, missedProperties));
      }
      if (commentFailed) {
        warnings.push(permanentCommentNotCopiedWarning('thought', thought.id, sourceRef));
      }
      for (const attachmentIndex of failedAttachmentIndices) {
        warnings.push(attachmentNotCopiedWarning('thought', thought.id, sourceRef, attachmentIndex));
      }
      // Рёбра link-дефолтов типа — в общий список созданных связей, чтобы по
      // ним ушёл `link.created` (ошибка 8655842b). Идентичность рёбер здесь не
      // нужна: `link_id_map` заполняется только по `input.links` ниже.
      defaultLinkIds.push(...created.defaultLinkIds);

      // Skip the parent-link for internal thoughts (they already have a
      // copied parent) and for the trivial self-loop case where the paste
      // target is one of the copied thoughts.
      const isInternal = sourceId !== '' && hasIncomingCopiedLink.has(sourceId);
      if (isInternal) continue;
      if (input.parent_thought_id === '' || input.parent_thought_id === thought.id) continue;
      const parentLink = createLink(
        ndb,
        { source_id: input.parent_thought_id, target_id: thought.id, type_id: null },
        actorUserId,
      );
      createdLinks.push(parentLink);
    }

    for (const link of input.links) {
      const newLink = createOneLink(
        ndb,
        link,
        thoughtIdMap,
        actorUserId,
        createdAttachments,
        createdAttachmentIds,
        copier,
      );
      if (newLink === null) continue;
      const { link: createdLink, commentFailed, failedAttachmentIndices } = newLink;
      linkIdMap[linkIdentity(link)] = createdLink.id;
      createdLinks.push(createdLink);
      const sourceRef = link.source_id === '' ? null : link.source_id;
      const linkAddress = {
        source_id: createdLink.source_id,
        target_id: createdLink.target_id,
        type_id: createdLink.type_id,
      };
      if (commentFailed) {
        warnings.push(
          permanentCommentNotCopiedWarning('link', createdLink.source_id, sourceRef, {
            link_id: createdLink.id,
            link: linkAddress,
          }),
        );
      }
      for (const attachmentIndex of failedAttachmentIndices) {
        warnings.push(
          attachmentNotCopiedWarning('link', createdLink.source_id, sourceRef, attachmentIndex, {
            link_id: createdLink.id,
            link: linkAddress,
          }),
        );
      }
    }

    // Re-read the freshly created links so the result carries the canonical
    // `version`/`updated_at` values (the realtime layer broadcasts them
    // as-is). Рёбра link-дефолтов типа добавляются сюда же (ошибка 8655842b).
    const finalLinks = [
      ...createdLinks.map((l) => reReadLink(ndb, l.id)),
      ...defaultLinkIds.map((id) => reReadLink(ndb, id)),
    ];

    return {
      thought_id_map: thoughtIdMap,
      link_id_map: linkIdMap,
      created_thoughts: createdThoughts,
      created_links: finalLinks,
      created_attachments: createdAttachments,
      created_attachment_ids: createdAttachmentIds,
      warnings,
    } satisfies ThoughtCopyResult;
  });
}

// ---------------------------------------------------------------------------
// Per-thought / per-link helpers
// ---------------------------------------------------------------------------

/** Stable identity of a link snapshot for the client-side id_map. */
export function linkIdentity(link: ThoughtCopyLink): string {
  return `${link.source_id}:${link.target_id}:${link.type.id ?? ''}`;
}

/**
 * Materialise one thought snapshot. Returns `null` when nothing usable
 * could be created (e.g. the title is empty after validation); the caller
 * continues with the next snapshot.
 *
 * Degradation policy:
 *  - empty title → skip the whole thought (a card with no name is useless);
 *  - unmapped type → type_id becomes null (the thought is created without a
 *    type, the visual style is the root-type default);
 *  - icon of kind 'image' with a non-data/http(s) URL → icon cleared (image
 *    icons must be `data:` or `http(s):`, see `parseIconKind` in routes).
 */
function createOneThought(
  ndb: NetworkDb,
  item: ThoughtCopyItem,
  actorUserId: string,
  createdAttachments: Attachment[],
  createdAttachmentIds: string[],
  copier: AttachmentFileCopier | null,
  crossNetworkAccess: CrossNetworkAccessContext | undefined,
): {
  sourceId: string;
  thought: Thought;
  defaultLinkIds: string[];
  missedProperties: string[];
  commentFailed: boolean;
  failedAttachmentIndices: number[];
} | null {
  const snap = item.thought;
  const trimmedTitle = snap.title.trim();
  if (trimmedTitle === '') return null;

  const typeId = resolveThoughtTypeId(ndb, snap);
  const { icon, iconKind } = normaliseIcon(snap.icon, snap.icon_kind);

  // Рёбра link-дефолтов типа копируемой мысли (ошибка 8655842b) — возвращаем
  // наверх, чтобы они попали в `created_links` и по ним ушёл `link.created`.
  const defaultLinkIds: string[] = [];
  const thought = createThought(
    ndb,
    {
      title: trimmedTitle,
      ...(snap.synonyms.length > 0 ? { synonyms: snap.synonyms } : {}),
      type_id: typeId,
      icon,
      icon_kind: iconKind,
      icon_color: snap.icon_color,
      active: snap.active,
      fg_color: snap.fg_color,
      bg_color: snap.bg_color,
      ...(snap.font_bold !== null ? { font_bold: snap.font_bold } : {}),
      ...(snap.font_italic !== null ? { font_italic: snap.font_italic } : {}),
      ...(snap.font_underline !== null ? { font_underline: snap.font_underline } : {}),
      ...(snap.font_strike !== null ? { font_strike: snap.font_strike } : {}),
    },
    actorUserId,
    defaultLinkIds,
  );

  let commentFailed = false;
  if (item.permanent_comment !== undefined && item.permanent_comment !== null) {
    const pc = item.permanent_comment;
    try {
      createComment(
        ndb,
        'thought',
        thought.id,
        {
          kind: 'permanent',
          title: pc.title ?? null,
          body_md: pc.body_md,
        },
        actorUserId,
      );
    } catch (err) {
      // Сбой комментария не должен ронять остаток батча, но и теряться молча
      // не должен: вызывающий получит предупреждение (ошибка e1b5daa0).
      if (!(err instanceof EtnError)) throw err;
      commentFailed = true;
    }
  }

  let missedProperties: string[] = [];
  if (item.properties !== undefined && Object.keys(item.properties).length > 0) {
    missedProperties = resolveProperties(
      ndb,
      thought.id,
      item.properties,
      actorUserId,
      crossNetworkAccess,
    );
  }

  const failedAttachmentIndices: number[] = [];
  if (item.attachments !== undefined && item.attachments.length > 0) {
    for (let attachmentIndex = 0; attachmentIndex < item.attachments.length; attachmentIndex += 1) {
      const a = item.attachments[attachmentIndex]!;
      try {
        const created = createAttachmentResult(
          ndb,
          'thought',
          thought.id,
          {
            kind: a.kind,
            url: a.url ?? null,
            file_path: resolveCopyFilePath(a, copier),
            file_size: a.file_size ?? null,
            mime_type: a.mime_type ?? null,
            title: a.title ?? null,
            description: a.description ?? null,
          },
          actorUserId,
        );
        createdAttachments.push(created.attachment);
        if (!created.reused) createdAttachmentIds.push(created.attachment.id);
      } catch (err) {
        // Битое вложение пропускаем, но фиксируем для предупреждения (e1b5daa0).
        if (!(err instanceof EtnError)) throw err;
        failedAttachmentIndices.push(attachmentIndex);
      }
    }
  }

  return {
    sourceId: snapshotSourceId(item),
    thought,
    defaultLinkIds,
    missedProperties,
    commentFailed,
    failedAttachmentIndices,
  };
}

/** Read the original thought id the client tagged this snapshot with. */
function snapshotSourceId(item: ThoughtCopyItem): string {
  return typeof item.source_id === 'string' ? item.source_id : '';
}

/**
 * Image-icon policy: must be a `data:` URL or `http(s):` URL (see
 * `parseIconKind` in routes). When the icon fails the check we drop it and
 * fall back to a plain thought without an icon (`icon=null`,
 * `icon_kind='emoji'`).
 *
 * Виды `emoji` и `icon` переносятся без изменений (`icon` вида `icon` —
 * уже провалидированное имя каталога Lucide, задача 610a440e).
 */
function normaliseIcon(
  icon: string | null,
  iconKind: IconKind,
): { icon: string | null; iconKind: IconKind } {
  if (iconKind !== 'image') return { icon, iconKind };
  if (icon === null || icon === '') return { icon: null, iconKind: 'emoji' };
  if (icon.startsWith('data:') || icon.startsWith('http://') || icon.startsWith('https://')) {
    return { icon, iconKind: 'image' };
  }
  return { icon: null, iconKind: 'emoji' };
}

/**
 * Re-create a link snapshot. Both endpoints must map through
 * `thoughtIdMap`; if either endpoint was skipped (no matching snapshot) or
 * unmapped, the link is skipped too. Self-loops are pre-checked to keep
 * the failure silent.
 */
function createOneLink(
  ndb: NetworkDb,
  link: ThoughtCopyLink,
  thoughtIdMap: Record<string, string>,
  actorUserId: string,
  createdAttachments: Attachment[],
  createdAttachmentIds: string[],
  copier: AttachmentFileCopier | null,
): {
  link: Link;
  commentFailed: boolean;
  failedAttachmentIndices: number[];
} | null {
  const sourceId = thoughtIdMap[link.source_id];
  const targetId = thoughtIdMap[link.target_id];
  if (sourceId === undefined || targetId === undefined) return null;
  if (sourceId === targetId) return null;
  const typeId = resolveCopyLinkTypeId(ndb, link.type);
  const created = createLink(
    ndb,
    {
      source_id: sourceId,
      target_id: targetId,
      type_id: typeId,
      color: link.color,
      style: link.style,
      width: link.width,
      active: link.active,
    },
    actorUserId,
  );

  let commentFailed = false;
  if (link.permanent_comment !== undefined && link.permanent_comment !== null) {
    try {
      createComment(
        ndb,
        'link',
        created.id,
        {
          kind: 'permanent',
          title: link.permanent_comment.title ?? null,
          body_md: link.permanent_comment.body_md,
        },
        actorUserId,
      );
    } catch (err) {
      if (!(err instanceof EtnError)) throw err;
      commentFailed = true;
    }
  }
  const failedAttachmentIndices: number[] = [];
  if (link.attachments !== undefined && link.attachments.length > 0) {
    for (let attachmentIndex = 0; attachmentIndex < link.attachments.length; attachmentIndex += 1) {
      const a = link.attachments[attachmentIndex]!;
      try {
        const att = createAttachmentResult(
          ndb,
          'link',
          created.id,
          {
            kind: a.kind,
            url: a.url ?? null,
            file_path: resolveCopyFilePath(a, copier),
            file_size: a.file_size ?? null,
            mime_type: a.mime_type ?? null,
            title: a.title ?? null,
            description: a.description ?? null,
          },
          actorUserId,
        );
        createdAttachments.push(att.attachment);
        if (!att.reused) createdAttachmentIds.push(att.attachment.id);
      } catch (err) {
        if (!(err instanceof EtnError)) throw err;
        failedAttachmentIndices.push(attachmentIndex);
      }
    }
  }
  return { link: created, commentFailed, failedAttachmentIndices };
}

/**
 * `file_path` для копии вложения. При межсетевом копировании (`copier` задан)
 * файл `kind='file'` из каталога сети-источника ставится в очередь на
 * физическое копирование в сеть-получатель и получает уникальное имя; иначе
 * путь переносится как есть. `kind='url'` файлового пути не имеет.
 */
function resolveCopyFilePath(
  a: ThoughtCopyAttachment,
  copier: AttachmentFileCopier | null,
): string | null {
  const filePath = a.file_path ?? null;
  if (filePath === null || copier === null || a.kind !== 'file') return filePath;
  return copier.resolveFilePath(filePath);
}

/** Re-read a freshly created link so its `version`/`updated_at` are exact. */
function reReadLink(ndb: NetworkDb, id: string): Link {
  const row = ndb.prepare('SELECT * FROM links_v WHERE id = ? LIMIT 1').get(id) as
    | {
        id: string;
        source_id: string;
        target_id: string;
        type_id: string | null;
        color: string | null;
        style: string | null;
        width: number | null;
        active: number;
        marked_for_deletion: number;
        marked_for_deletion_at: string | null;
        marked_for_deletion_by: string | null;
        version: number;
        created_at: string;
        updated_at: string;
        created_by: string;
        updated_by: string;
      }
    | undefined;
  if (row === undefined) {
    throw new EtnError('INTERNAL', 'created link vanished mid-transaction', { id });
  }
  return {
    id: row.id,
    source_id: row.source_id,
    target_id: row.target_id,
    type_id: row.type_id,
    color: row.color,
    style: row.style as LinkStyle | null,
    width: row.width,
    active: row.active === 1,
    marked_for_deletion: row.marked_for_deletion === 1,
    marked_for_deletion_at: row.marked_for_deletion_at,
    marked_for_deletion_by: row.marked_for_deletion_by,
    version: row.version,
    created_at: row.created_at,
    updated_at: row.updated_at,
    created_by: row.created_by,
    updated_by: row.updated_by,
  };
}

// Touch the randomUUID import so it stays when the rest of the file evolves.
void randomUUID;
