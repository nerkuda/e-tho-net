/**
 * Операции записи, переведённые в write-пул (задача c8920d04, ADR ca3a9218,
 * тех.проект 0df7ccd6).
 *
 * Модуль — «половина воркера» и общий исход записи: композиция результата
 * (что именно изменилось) и раскладка его по двум транспортам WriteFx:
 *
 *   * журнал активности (`data.db` сети) — пишет ядро обёртки
 *     {@link runWriteCore} после коммита, в соединении того, кто исполнял
 *     транзакцию (в воркере — его собственное соединение);
 *   * публикация real-time событий и строка аудита (`_system.db`) — половина
 *     ГЛАВНОГО потока (ADR 162d8e7a, ADR ca3a9218): событие уходит строго после
 *     коммита. Поэтому {@link composeThoughtsWrite} возвращает события наружу
 *     плоским списком, а не публикует их; выбор «пул или главный поток» и
 *     фан-аут делает фасад — {@link import('./heavy-write.js').runThoughtsWrite}.
 *     Модуль намеренно НЕ знает про пул: его импортирует и воркер (исполнитель),
 *     и фасад (диспетчер).
 *
 * **Этапность.** Переведены: батч-запись мыслей (`etn.thoughts.write`,
 * {@link composeThoughtsWrite}), единичное создание REST-пути `POST /thoughts`
 * ({@link composeThoughtCreate}, задача c744e05c) и батчевые REST-пути —
 * {@link composeThoughtBatch} (`POST /thoughts/batch`) и
 * {@link composeThoughtCopyOutcome} (`POST /thoughts/copy-batch`, задача
 * b9c70dd8). Непереведённые пути записи (единичные мутации REST/MCP) идут как
 * раньше — синхронно через `runWrite`. Кросс-сетевой резолв
 * `cross_network_ref` воркер не умеет (он открывает чужую сеть и потому
 * применяет миграции) — такие батчи записи мыслей остаются синхронными
 * (`poolable: false`), см. {@link thoughtsBatchNeedsMainThread}.
 */

import {
  EtnError,
  isCrossNetworkAddress,
  type Comment,
  type Link,
  type McpThoughtWriteParams,
  type PropertyValueType,
  type PropertyValueValue,
  type Thought,
  type ThoughtBatchFailure,
  type ThoughtBatchResult,
  type ThoughtCopyInput,
  type ThoughtCopyResult,
  type ThoughtCreateInput,
} from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';

import type {
  WriteThoughtBatchPayload,
  WriteThoughtCopyPayload,
  WriteThoughtPayload,
  WriteThoughtsPayload,
} from '../contracts.js';
import type { NetworkDb } from '../db/network-db.js';
import {
  type AttachmentFileCopy,
  type AttachmentFileCopier,
  getAttachment,
} from './attachment-service.js';
import { getComment, listComments } from './comment-service.js';
import type { CrossNetworkAccessContext } from './cross-network-ref-service.js';
import { createLink, deleteLink, findLinksBetween, getLink } from './link-service.js';
import { linkUpdatedData, thoughtUpdatedData } from '../realtime/updated-event.js';
import { getNetworkPropertyByName } from './property-service.js';
import {
  applyBulkThoughtOp,
  BULK_THOUGHT_OPS,
  type BulkThoughtOp,
} from './thought-bulk-service.js';
import {
  copyThoughtsBatch,
  makeCopyFileCopier,
  normaliseCopyPropertyValue,
} from './thought-copy-service.js';
import { createThought, deleteThought, getThought, getThoughtOrThrow } from './thought-service.js';
import { withInputEditDate } from './history-date.js';
import { writeThoughts, type ThoughtWriteResult } from './thought-write-service.js';
import {
  deletedAttachmentActivityEntries,
  rethrowIfWriteBusy,
  runWriteCore,
  runWriteWithBusyRetry,
  type AnyWriteEvent,
  type WriteActivityEntry,
  type WriteOutcome,
} from './write-wrapper.js';
import type { DeletedAttachmentSnapshot } from './owner-cleanup.js';

/** Контракт задачи write-пула. */
export type {
  WriteTask,
  WriteTaskContext,
  WriteThoughtBatchPayload,
  WriteThoughtCopyPayload,
  WriteThoughtPayload,
  WriteThoughtsPayload,
} from '../contracts.js';

/**
 * Исход задачи `write.thoughts`, который возвращает write-воркер: результат
 * записи и события, собранные ВНУТРИ транзакции. События пересекают границу
 * потока только вместе с успешным ответом, поэтому «событие раньше коммита»
 * невозможно; публикует их главный поток — фасад
 * ({@link import('./heavy-write.js').runThoughtsWrite}).
 */
export interface ThoughtsWriteOutcome {
  result: ThoughtWriteResult;
  events: readonly AnyWriteEvent[];
}

/**
 * Исход задачи `write.thought` (единичное создание мысли REST-путём) — зеркало
 * {@link ThoughtsWriteOutcome}: результат записи и события, собранные ВНУТРИ
 * транзакции. Публикует их главный поток по факту ответа воркера.
 */
export interface ThoughtCreateOutcome {
  result: Thought;
  events: readonly AnyWriteEvent[];
}

/**
 * Композиция единичного создания мысли — ровно то, что делал REST-роут
 * `POST /thoughts` до переноса (задача c744e05c). Порядок событий и записей
 * журнала сохранён дословно, чтобы ответ и real-time-эффекты не изменились:
 *
 *   1. `thought.created` на созданную мысль (+ строка журнала);
 *   2. `comment.created`, ЕСЛИ в теле запроса был явный `comment` (шаблон типа
 *      `comment_template_md` исторически события не порождал — поведение
 *      сохранено);
 *   3. `link.created` на рёбра link-дефолтов типа (ошибка 8655842b) и на связь
 *      `create_link`.
 *
 * Всё исполняется в одной транзакции вызывающего (`runWriteCore`): сбой связи
 * `create_link` откатывает и мысль, и её постоянный комментарий.
 */
export function composeThoughtCreate(
  ndb: NetworkDb,
  payload: WriteThoughtPayload,
): WriteOutcome<Thought> {
  const input: ThoughtCreateInput = payload.input;
  // Рёбра link-дефолтов типа при создании мысли — в события (ошибка 8655842b):
  // иначе они появлялись без `link.created`.
  const defaultLinkIds: string[] = [];
  const created = createThought(ndb, input, payload.actorUserId, defaultLinkIds);
  const events: AnyWriteEvent[] = [{ type: 'thought.created', data: { thought: created } }];
  const activity: WriteActivityEntry[] = [
    { kind: 'thought', action: 'created', thought: created },
  ];
  // Постоянный комментарий из тела запроса (0.12.1, задача aa79c82d): создан
  // доменом в этой же транзакции — публикуем событие и запись журнала, как это
  // делает REST-роут комментариев. Без этого подписчики не увидели бы
  // комментарий в реальном времени (ср. ошибка 8655842b для link-дефолтов).
  if (input.comment !== undefined) {
    const createdComment = listComments(ndb, 'thought', created.id).find(
      (c) => c.kind === 'permanent',
    );
    if (createdComment !== undefined) {
      events.push({ type: 'comment.created', data: { comment: createdComment } });
      activity.push({ kind: 'comment', action: 'created', comment: createdComment });
    }
  }
  for (const linkId of defaultLinkIds) {
    const link = getLink(ndb, linkId);
    if (link !== null) {
      events.push({ type: 'link.created', data: { link } });
      activity.push({ kind: 'link', action: 'created', link });
    }
  }
  if (input.create_link) {
    // Mirrors createLinkForNewThought's source/target calc (thought-service.ts):
    // parent: target sources a link to the new thought; child: the new thought
    // sources a link to target.
    const link = findLinksBetween(
      ndb,
      input.create_link.direction === 'parent'
        ? input.create_link.target_thought_id
        : created.id,
      input.create_link.direction === 'parent'
        ? created.id
        : input.create_link.target_thought_id,
      input.create_link.type_id,
    )[0];
    if (link) {
      events.push({ type: 'link.created', data: { link } });
      activity.push({ kind: 'link', action: 'created', link });
    }
  }
  if (input.parent_id !== undefined) {
    // `parent_id` (ошибка d9ba9e68, 0.15.4) — то же нетипизированное ребро
    // «родитель → новая мысль», что и `create_link` с `direction="parent"`.
    const link = findLinksBetween(ndb, input.parent_id, created.id, null)[0];
    if (link) {
      events.push({ type: 'link.created', data: { link } });
      activity.push({ kind: 'link', action: 'created', link });
    }
  }
  return { result: created, events, activity };
}

/** Событие `link.created` в форме, которую принимает `AnyWriteEvent`. */
type LinkCreatedEvent = Extract<AnyWriteEvent, { type: 'link.created' }>;

/**
 * Отложенный `link.created` из `item.properties[*].added[]`: снимок и версия
 * уточняются после разбора всех шагов батча (0.17.3, ошибка ac768a1f).
 */
interface PendingPropertyLinkCreate {
  linkId: string;
  event: LinkCreatedEvent;
  activity: { kind: 'link'; action: 'created'; link: Link };
}

/**
 * Проставить событиям `link.created` снимок и версию своего шага.
 *
 * В батче одна связь может переходить несколько раз (корзина → восстановление
 * → корзина → восстановление). `item.properties[*].added[]` не несёт версию
 * шага, а `getLink` после всего батча возвращает итоговую строку, поэтому
 * восстановление получало бы версию последнего шага. Живые снимки шагов
 * восстанавливаются из `link_removals` (снимок ДО каждого снятия — это
 * состояние после предыдущего восстановления) и итоговой живой строки.
 */
function assignPropertyLinkCreatedSnapshots(
  ndb: NetworkDb,
  written: ThoughtWriteResult,
  pending: readonly PendingPropertyLinkCreate[],
): void {
  if (pending.length === 0) return;
  const removals = written.link_removals ?? [];
  const byLink = new Map<string, PendingPropertyLinkCreate[]>();
  for (const slot of pending) {
    const list = byLink.get(slot.linkId);
    if (list === undefined) byLink.set(slot.linkId, [slot]);
    else list.push(slot);
  }
  for (const [linkId, slots] of byLink) {
    const finalLink = getLink(ndb, linkId);
    const liveByVersion = new Map<number, Link>();
    for (const removal of removals) {
      if (removal.link_id !== linkId) continue;
      // Снимок снятия — состояние ДО операции; корзинная строка снятий не
      // даёт (removeLinkTargets пропускает уже помеченные), но проверяем явно.
      if (removal.link.marked_for_deletion) continue;
      liveByVersion.set(removal.link.version, removal.link);
    }
    if (finalLink !== null && !finalLink.marked_for_deletion) {
      liveByVersion.set(finalLink.version, finalLink);
    }
    const liveSnapshots = [...liveByVersion.values()].sort(
      (a, b) => a.version - b.version,
    );
    // Начальное живое состояние (если связь была живой до батча) — не
    // результат шага этого батча. K слотов создания/восстановления получают
    // последние K живых снимков в порядке версий.
    const excess = Math.max(0, liveSnapshots.length - slots.length);
    const selected = liveSnapshots.slice(excess);
    for (const [index, slot] of slots.entries()) {
      const snapshot = selected[index] ?? finalLink ?? slot.event.data.link;
      slot.event.data.link = snapshot;
      slot.activity.link = snapshot;
    }
  }
}

/** Ключ версионируемой сущности события; `null` — событие версии не несёт. */
function eventEntityVersionKey(
  event: AnyWriteEvent,
): { entity: string; version: number } | null {
  const data = event.data as unknown as Record<string, unknown>;
  const asKey = (
    entityType: string,
    id: unknown,
    version: unknown,
  ): { entity: string; version: number } | null =>
    typeof id === 'string' && typeof version === 'number'
      ? { entity: `${entityType}:${id}`, version }
      : null;
  const nested = (entityType: string, key: string): { entity: string; version: number } | null => {
    const entity = data[key];
    if (typeof entity !== 'object' || entity === null) return null;
    const record = entity as Record<string, unknown>;
    return asKey(entityType, record.id, record.version);
  };
  switch (event.type) {
    case 'thought.created':
      return nested('thought', 'thought');
    case 'thought.updated':
      return asKey('thought', data.id, data.version);
    case 'link.created':
      return nested('link', 'link');
    case 'link.updated':
      return asKey('link', data.id, data.version);
    case 'comment.created':
      return nested('comment', 'comment');
    case 'comment.updated':
      return asKey('comment', data.id, data.version);
    default:
      return null;
  }
}

/** Постоянный комментарий элемента батча `etn.thoughts.write`. */
type WriteCommentInput = NonNullable<McpThoughtWriteParams['thoughts'][number]['comment']>;

/**
 * Снимок комментария для события `comment.created` своей версии (0.17.3,
 * ошибка ac768a1f): тело, заголовок и HTML — из создающего элемента, а не из
 * итоговой строки после всего пакета; в момент создания штампы правки равны
 * штампам создания (`updated_*` = `created_*`).
 */
function createdCommentSnapshot(
  final: Comment,
  stepVersion: number,
  input: WriteCommentInput | undefined,
): Comment {
  const bodyMd = input?.body_md ?? final.body_md;
  return {
    ...final,
    version: stepVersion,
    title: input === undefined ? final.title : (input.title ?? null),
    body_md: bodyMd,
    body_html: renderMarkdown(bodyMd),
    updated_at: final.created_at,
    updated_at_ms: final.created_at_ms,
    updated_by: final.created_by,
  };
}

/**
 * Реальное изменение шага обновления комментария для `comment.updated`
 * (0.17.3, ошибка ac768a1f). Домен (`upsertPermanentComment` →
 * `updateComment`) всегда пишет `body_md` и `body_html` и пишет `title`,
 * когда он задан в элементе; `changes` обязаны нести значения своего шага,
 * а не заглушку.
 */
function commentStepChanges(input: WriteCommentInput | undefined): Partial<Comment> {
  if (input === undefined) return {};
  return {
    ...(input.title !== undefined ? { title: input.title } : {}),
    body_md: input.body_md,
    body_html: renderMarkdown(input.body_md),
  };
}

/** Снимок комментария шага обновления для журнала активности. */
function updatedCommentSnapshot(
  final: Comment,
  stepVersion: number,
  input: WriteCommentInput | undefined,
): Comment {
  if (input === undefined) return { ...final, version: stepVersion };
  return {
    ...final,
    version: stepVersion,
    ...(input.title !== undefined ? { title: input.title } : {}),
    body_md: input.body_md,
    body_html: renderMarkdown(input.body_md),
  };
}

/**
 * Упорядочить события одной сущности по возрастанию `version` (0.17.3, ошибка
 * ac768a1f): события разных сущностей остаются на своих местах, меняются
 * только позиции событий одной сущности.
 */
function sortEventsByEntityVersion(events: AnyWriteEvent[]): void {
  const groups = new Map<
    string,
    Array<{ event: AnyWriteEvent; index: number; version: number }>
  >();
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index]!;
    const key = eventEntityVersionKey(event);
    if (key === null) continue;
    const group = groups.get(key.entity);
    if (group === undefined) {
      groups.set(key.entity, [{ event, index, version: key.version }]);
    } else {
      group.push({ event, index, version: key.version });
    }
  }
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort((a, b) => a.version - b.version || a.index - b.index);
    const changed = sorted.some((entry, i) => entry.event !== group[i]!.event);
    if (!changed) continue;
    const positions = group.map((entry) => entry.index);
    for (let i = 0; i < positions.length; i += 1) {
      events[positions[i]!] = sorted[i]!.event;
    }
  }
}

/**
 * Исход батч-записи мыслей: результат + события + журнал (аудит — фасада).
 * `events` собираются ВНУТРИ транзакции из результата записи, поэтому событие
 * о невыполненной записи уйти не может (требование 7f526da1); журнал пишет
 * ядро обёртки после коммита.
 */
export function composeThoughtsWrite(
  ndb: NetworkDb,
  payload: WriteThoughtsPayload,
  crossNetworkAccess?: CrossNetworkAccessContext,
): WriteOutcome<ThoughtWriteResult> {
  // Кросс-сетевой контекст (задача 7849008a, спека п.6): `properties` элемента
  // может нести адрес вида `cross_network_ref` — его запись делает живой резолв
  // цели в чужой сети, как в REST-роуте.
  const written = writeThoughts(
    ndb,
    payload.input,
    payload.actorUserId,
    crossNetworkAccess,
  );

  // Real-time events — one per actually-affected entity (per task spec); журнал
  // — из результата записи. Собираем исход здесь, исполняет обёртка после
  // коммита.
  const events: AnyWriteEvent[] = [];
  const activity: WriteActivityEntry[] = [];
  const pendingPropertyLinkCreates: PendingPropertyLinkCreate[] = [];
  for (const [index, item] of written.items.entries()) {
    // `reused` пропускает ТОЛЬКО событие самой мысли: вложенные блоки
    // (`comment`/`chronicle`/`links`/`properties`/`attachments`) записаны и
    // обязаны дать события и журнал (ошибка d3da79e0).
    if (item.thought_action !== 'reused') {
      // Содержимое и штампы события — своего шага (0.17.3, ошибка d2b7bde8):
      // итоговая строка после всего пакета уже несёт последнюю правку, поэтому
      // снимок берётся на конец этого элемента (создание — состояние создающего
      // элемента, обновление — штампы своего шага); версия — своя у элемента
      // (ошибка 046cd76a).
      const stepThought = {
        ...(written.thought_snapshots?.[index] ?? getThoughtOrThrow(ndb, item.id)),
        version: item.version,
      };
      if (item.thought_action === 'created') {
        events.push({
          type: 'thought.created',
          data: { thought: stepThought },
        });
        activity.push({ kind: 'thought', action: 'created', thought: stepThought });
      } else {
        // 'updated' — also covers the 'set_active' scenario: a batch item that
        // only sets `active: false` (HOME is rejected, see domain service) lands
        // here as a normal `thought.updated`. `changes` — фактический diff
        // запрошенных полей (0.17.2, ошибка e5d44812): контракт события —
        // «только изменённые поля» (спека d819137a), как у REST
        // `PATCH /thoughts/{id}`. Пустой объект — запись без фактической
        // правки полей (например, повтор того же значения).
        events.push({
          type: 'thought.updated',
          data: thoughtUpdatedData(stepThought, written.thought_changes?.[index] ?? {}),
        });
        activity.push({ kind: 'thought', action: 'updated', thought: stepThought });
      }
    }
    // Значения скалярных свойств элемента (0.17.2, ошибка e5d44812):
    // подписчики и `changes.list` обязаны видеть ту же пару
    // `property-value.set`/`.deleted`, что у REST `PUT/DELETE
    // …/properties/{key}`. Очистка (`null`; пустой набор домен приводит к
    // `null`) адресуется `deleted`: строка `property_values` остаётся пустой
    // (известная семантика записи null), но для потребителей значение снято.
    const scalarValues = (written.property_values?.[index] ?? []).filter(
      (value) => value.value_type !== 'link',
    );
    for (const value of scalarValues) {
      if (value.value === null) {
        events.push({
          type: 'property-value.deleted',
          data: {
            owner_type: 'thought',
            owner_id: item.id,
            property_id: value.property_id,
          },
        });
      } else {
        events.push({
          type: 'property-value.set',
          data: {
            owner_type: 'thought',
            owner_id: item.id,
            property_id: value.property_id,
            value: value.value,
          },
        });
      }
    }
    // Строка журнала владельца — как у REST-маршрута значения свойства
    // (требование b0c7a57c: смена значения свойства — операция владельца).
    // Одна на элемент; если у элемента уже есть собственная строка мысли
    // (created/updated), она и есть эта запись — дубль не пишем.
    if (scalarValues.length > 0 && item.thought_action === 'reused') {
      const thought = getThoughtOrThrow(ndb, item.id);
      activity.push({ kind: 'owner', entityType: 'thought', entity: thought });
    }
    if (item.comment !== undefined) {
      // Содержимое события — своего шага (0.17.3, ошибка ac768a1f): итоговая
      // строка комментария после всего пакета уже несёт последнюю правку,
      // поэтому тело/заголовок/HTML берутся из элемента этого шага.
      const stepInput = payload.input.thoughts[index]?.comment;
      if (item.comment.action === 'created') {
        const c = getComment(ndb, item.comment.id);
        if (c !== null) {
          const comment = createdCommentSnapshot(c, item.comment.version, stepInput);
          events.push({ type: 'comment.created', data: { comment } });
          activity.push({ kind: 'comment', action: 'created', comment });
        }
      } else {
        // Строка комментария после записи батча существует; событие и
        // активность эмитим только по ней (иначе `kind`/`owner_id`
        // неизвестны). `kind` нужен подписчикам документа публикации.
        const c = getComment(ndb, item.comment.id);
        if (c !== null) {
          events.push({
            type: 'comment.updated',
            data: {
              id: c.id,
              owner_id: c.owner_id,
              owner_type: c.owner_type,
              kind: c.kind,
              version: item.comment.version,
              changes: commentStepChanges(stepInput),
            },
          });
          activity.push({
            kind: 'comment',
            action: 'updated',
            comment: updatedCommentSnapshot(c, item.comment.version, stepInput),
          });
        }
      }
    }
    if (item.chronicle !== undefined) {
      for (const entry of item.chronicle) {
        const c = getComment(ndb, entry.id);
        if (c !== null) {
          events.push({ type: 'comment.created', data: { comment: c } });
          activity.push({ kind: 'comment', action: 'created', comment: c });
        }
      }
    }
    if (item.links !== undefined) {
      for (const link of item.links) {
        const l = getLink(ndb, link.id);
        if (l !== null) {
          events.push({ type: 'link.created', data: { link: l } });
          activity.push({ kind: 'link', action: 'created', link: l });
        }
      }
    }
    // Рёбра, созданные/восстановленные записью свойства-связи в `properties`
    // (канон `068a4bca`: `link.created` при `created || restored`), —
    // публикуем так же, как для `links[]` и `etn.properties.add` (ошибка
    // 1b719d76): без этого подписчики и журнал `changes.list` не видели новых
    // рёбер. Живое ребро (оба флага false) записи не порождает.
    if (item.properties !== undefined) {
      for (const pv of Object.values(item.properties)) {
        if (pv.added === undefined) continue;
        for (const added of pv.added) {
          if (!added.created && !added.restored) continue;
          const l = getLink(ndb, added.link_id);
          if (l !== null) {
            const event: LinkCreatedEvent = { type: 'link.created', data: { link: l } };
            const activityEntry: { kind: 'link'; action: 'created'; link: Link } = {
              kind: 'link',
              action: 'created',
              link: l,
            };
            events.push(event);
            activity.push(activityEntry);
            pendingPropertyLinkCreates.push({
              linkId: added.link_id,
              event,
              activity: activityEntry,
            });
          }
        }
      }
    }
    if (item.attachments !== undefined) {
      const outcomes = written.attachment_outcomes?.[index];
      for (let attIndex = 0; attIndex < item.attachments.length; attIndex += 1) {
        const att = item.attachments[attIndex]!;
        const a = getAttachment(ndb, att.id);
        if (a === null) continue;
        const outcome = outcomes?.[attIndex];
        // Новое вложение — `attachment.created` и строка `created`; reuse
        // существующей строки (ADR e3a35864) — не создание: с новым владением
        // `attachment.owner.added` и строка `updated`, без нового владения
        // (полный no-op) — ни события, ни записи (ошибка 75db9781).
        if (outcome === undefined || !outcome.reused) {
          events.push({ type: 'attachment.created', data: { attachment: a } });
          activity.push({ kind: 'attachment', action: 'created', attachment: a });
          continue;
        }
        if (outcome.ownership_added) {
          events.push({
            type: 'attachment.owner.added',
            data: { attachment_id: a.id, owner_type: 'thought', owner_id: item.id },
          });
          activity.push({ kind: 'attachment', action: 'updated', attachment: a });
        }
      }
    }
    // Рёбра, материализованные link-дефолтами типа при создании мысли, —
    // публикуем `link.created` так же, как для `links[]` и set-записи свойств
    // (ошибка 8655842b): без этого подписчики и журнал `changes.list` не видели
    // новых рёбер.
    if (item.default_link_ids !== undefined) {
      for (const linkId of item.default_link_ids) {
        const l = getLink(ndb, linkId);
        if (l !== null) {
          events.push({ type: 'link.created', data: { link: l } });
          activity.push({ kind: 'link', action: 'created', link: l });
        }
      }
    }
  }

  // Умное удаление целей свойств-связей set-записью (0.14.1, задача 58b598d5):
  // физическое удаление — `link.deleted`, пометка корзины — `link.updated`.
  // Уже помеченное ребро в список не попадает (no-op без события).
  for (const removal of written.link_removals ?? []) {
    if (removal.action === 'deleted') {
      events.push({ type: 'link.deleted', data: { id: removal.link_id } });
      activity.push({ kind: 'link', action: 'deleted', link: removal.link });
      continue;
    }
    // Версия и штампы — своего шага снятия (0.17.3, ошибки 046cd76a,
    // ac768a1f): если следующий элемент батча уже восстановил эту связь,
    // итоговая строка ушла вперёд. Время/автор шага корзины — из UPDATE
    // снятия (`step_stamp`), снимок ДО снятия (`removal.link`) — в журнал.
    const stamp = removal.step_stamp;
    if (stamp !== undefined) {
      events.push({
        type: 'link.updated',
        data: linkUpdatedData(
          {
            id: removal.link_id,
            version: removal.version_after,
            updated_at: stamp.updated_at,
            updated_at_ms: stamp.updated_at_ms,
            updated_by: stamp.updated_by,
          },
          { marked_for_deletion: true },
        ),
      });
      activity.push({ kind: 'link', action: 'trashed', link: removal.link });
      continue;
    }
    const link = getLink(ndb, removal.link_id);
    if (link !== null) {
      events.push({
        type: 'link.updated',
        data: linkUpdatedData(
          { ...link, version: removal.version_after },
          { marked_for_deletion: true },
        ),
      });
      activity.push({ kind: 'link', action: 'trashed', link });
    }
  }

  // Вложения связей, физически удалённых set-записью, — отдельная строка
  // журнала `attachment/deleted` на каждое (ошибка c997ddc7), без дублей.
  activity.push(
    ...deletedAttachmentActivityEntries(
      (written.link_removals ?? []).flatMap((removal) => removal.deleted_attachments),
    ),
  );

  // Снимок/версия восстановленного ребра — по его шагу, а не по итоговой
  // строке; затем события каждой сущности выстраиваются по возрастанию версии
  // (0.17.3, ошибка ac768a1f).
  assignPropertyLinkCreatedSnapshots(ndb, written, pendingPropertyLinkCreates);
  sortEventsByEntityVersion(events);

  return { result: written, events, activity };
}

/**
 * Исход задачи `write.thought.batch` (батчевая операция `POST /thoughts/batch`,
 * задача b9c70dd8) — зеркало {@link ThoughtsWriteOutcome}: результат записи и
 * события, собранные ВНУТРИ транзакции. Публикует их главный поток по факту
 * ответа воркера (событие уходит строго после коммита).
 */
export interface ThoughtBatchOutcome {
  result: ThoughtBatchResult;
  events: readonly AnyWriteEvent[];
}

/**
 * Композиция батчевой операции — ровно то, что делал REST-роут
 * `POST /thoughts/batch` до переноса (задача b9c70dd8). Общие групповые операции
 * (`BULK_THOUGHT_OPS`) исполняет доменный сервис {@link applyBulkThoughtOp};
 * локальные (`delete`/`purge`/`link_to_focus`/`unlink_from_focus`) собраны здесь
 * дословно из прежнего роута: ошибки отдельных id копятся в `failures`, событие
 * и строка журнала — из результата записи (требование 7f526da1).
 *
 * Порядок и состав событий/журнала сохранён, чтобы ответ и real-time-эффекты не
 * изменились; всё исполняется в одной транзакции вызывающего (`runWriteCore`).
 * `SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT` от любого элемента — инфраструктурная
 * ошибка, а не отказ id: батч прерывается целиком и повторяется внешней
 * попыткой (`runWriteWithBusyRetry`, ошибка 9e7bab27).
 */
export function composeThoughtBatch(
  ndb: NetworkDb,
  payload: WriteThoughtBatchPayload,
): WriteOutcome<ThoughtBatchResult> {
  return withInputEditDate(ndb, payload.edit_date, () => composeThoughtBatchWrite(ndb, payload));
}

function composeThoughtBatchWrite(
  ndb: NetworkDb,
  payload: WriteThoughtBatchPayload,
): WriteOutcome<ThoughtBatchResult> {
  if ((BULK_THOUGHT_OPS as readonly string[]).includes(payload.op)) {
    return applyBulkThoughtOp(
      ndb,
      payload.actorUserId,
      payload.ids,
      payload.op as BulkThoughtOp,
      payload.bulk ?? {},
    );
  }

  const failures: ThoughtBatchFailure[] = [];
  const events: AnyWriteEvent[] = [];
  const activity: WriteActivityEntry[] = [];
  const deletedAttachmentSnapshots: DeletedAttachmentSnapshot[] = [];
  let affected = 0;
  const focus = payload.focus;
  for (const id of payload.ids) {
    try {
      switch (payload.op) {
        case 'delete':
        case 'purge': {
          // S13: `delete` — алиас `purge`; оба физически удаляют с одной и той же
          // блокирующей проверкой (deleteThought отказывает при ссылке из свойства).
          // actorUserId — для object-lock enforcement (задача 2031df5e).
          const existing = getThought(ndb, id);
          const deletedAttachments = deleteThought(ndb, id, undefined, payload.actorUserId);
          events.push({ type: 'thought.deleted', data: { id } });
          if (existing) {
            activity.push({ kind: 'thought', action: 'deleted', thought: existing });
          }
          for (const attachment of deletedAttachments) {
            activity.push({ kind: 'attachment', action: 'deleted', attachment });
          }
          break;
        }
        case 'link_to_focus': {
          const [sourceId, targetId] =
            focus!.direction === 'parent'
              ? [id, focus!.focus_thought_id]
              : [focus!.focus_thought_id, id];
          const link = createLink(
            ndb,
            { source_id: sourceId, target_id: targetId, type_id: focus!.link_type_id },
            payload.actorUserId,
          );
          events.push({ type: 'link.created', data: { link } });
          activity.push({ kind: 'link', action: 'created', link });
          break;
        }
        case 'unlink_from_focus': {
          const [sourceId, targetId] =
            focus!.direction === 'parent'
              ? [id, focus!.focus_thought_id]
              : [focus!.focus_thought_id, id];
          const found = findLinksBetween(ndb, sourceId, targetId, focus!.find_link_type_id);
          if (found.length === 0) {
            throw new EtnError('NOT_FOUND', `No link between ${sourceId} and ${targetId}.`);
          }
          for (const link of found) {
            deletedAttachmentSnapshots.push(
              ...deleteLink(ndb, link.id, undefined, payload.actorUserId),
            );
            events.push({ type: 'link.deleted', data: { id: link.id } });
            activity.push({ kind: 'link', action: 'deleted', link });
          }
          break;
        }
      }
      affected += 1;
    } catch (err) {
      // `SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT` — преходящая конкуренция за
      // блокировку записи, а не отказ отдельного id (ошибка 9e7bab27): батч
      // прерывается целиком, чтобы внешняя попытка повторила его
      // (`runWriteWithBusyRetry`, задача f620a296). Иначе первая же запись под
      // чужим писателем молча деградировала бы в `INTERNAL` по каждому id
      // (грабли bea23155).
      rethrowIfWriteBusy(err);
      if (err instanceof EtnError) {
        failures.push({ id, code: err.code, message: err.message, details: err.details });
      } else {
        failures.push({ id, code: 'INTERNAL', message: 'internal error' });
      }
    }
  }
  // Вложения связей, снятых локальными операциями (`unlink_from_focus`),
  // журналируются отдельными `attachment/deleted` (ошибка c997ddc7).
  activity.push(...deletedAttachmentActivityEntries(deletedAttachmentSnapshots));
  return { result: { affected, failures }, events, activity };
}

/** Нефатальное замечание воркера, которое логирует главный поток (наблюдаемость). */
export interface AttachmentCopyWarning {
  message: string;
  details?: Record<string, unknown>;
}

/**
 * Исход задачи `write.thought.copy` (`POST /thoughts/copy-batch`, задача
 * b9c70dd8): результат записи, события и ПЛАН физического копирования файлов.
 * Файлы пересекают границу потока плоским списком «источник → назначение»:
 * имена копий планирует воркер (они зависят от состояния каталога-получателя), а
 * физически копирует ГЛАВНЫЙ поток после коммита — тем же порядком, что события
 * и аудит (ADR ca3a9218). `warnings` — нефатальные замечания планировщика
 * (исходный файл не найден), их тоже логирует главный поток.
 */
export interface ThoughtCopyOutcome {
  result: ThoughtCopyResult;
  events: readonly AnyWriteEvent[];
  files: readonly AttachmentFileCopy[];
  warnings: readonly AttachmentCopyWarning[];
}

/**
 * Композиция пакетного копирования — ровно то, что делал REST-роут
 * `POST /thoughts/copy-batch` до переноса (задача b9c70dd8): доменный
 * {@link copyThoughtsBatch} + событие `thought.created`/`link.created` и строка
 * журнала на каждую созданную сущность. Планировщик копирования файлов
 * (`copier`) передаётся снаружи: воркер и синхронный путь строят его по одним и
 * тем же фактам ({@link composeThoughtCopyOutcome}).
 */
export function composeThoughtCopy(
  ndb: NetworkDb,
  payload: WriteThoughtCopyPayload,
  copier: AttachmentFileCopier | null,
  crossNetworkAccess?: CrossNetworkAccessContext,
): WriteOutcome<ThoughtCopyResult> {
  const copied = copyThoughtsBatch(ndb, payload.input, payload.actorUserId, {
    fileCopier: copier,
    crossNetworkAccess,
  });
  const events: AnyWriteEvent[] = [];
  const activity: WriteActivityEntry[] = [];
  // Real-time: `thought.created` на каждую новую мысль и `link.created` на каждую
  // новую связь (включая link-дефолты типа) — клиенты обновляются без опроса.
  for (const thought of copied.created_thoughts) {
    events.push({ type: 'thought.created', data: { thought } });
    activity.push({ kind: 'thought', action: 'created', thought });
  }
  for (const link of copied.created_links) {
    events.push({ type: 'link.created', data: { link } });
    activity.push({ kind: 'link', action: 'created', link });
  }
  // Вложения, РЕАЛЬНО созданные копированием (мысли и связи): `attachment.created`
  // и одна строка журнала `created` на вложение (ошибка 497b4bb0, требование
  // b0c7a57c). Хэш-reuse существующей строки в `created_attachment_ids` не
  // входит — ложного `created` по переиспользованному вложению нет.
  const attachmentsById = new Map(copied.created_attachments.map((a) => [a.id, a]));
  for (const id of copied.created_attachment_ids) {
    const attachment = attachmentsById.get(id);
    if (attachment === undefined) continue;
    events.push({ type: 'attachment.created', data: { attachment } });
    activity.push({ kind: 'attachment', action: 'created', attachment });
  }
  return { result: copied, events, activity };
}

/**
 * Исполнить задачу `write.thought.copy` целиком на СВОЁМ соединении: построить
 * планировщик копирования по плоским фактам, провести запись через ядро обёртки
 * (`runWriteCore` — транзакция + журнал) и вернуть исход с планом файлов.
 * Одна и та же функция обслуживает воркер и синхронный путь фасада (требование
 * 3d9d017f: результат не зависит от места исполнения).
 *
 * Повтор при `SQLITE_BUSY` оборачивает попытку ЦЕЛИКОМ — включая планировщик:
 * прерванная транзакция откачена, а имена копий и `warnings` следующей попытки
 * не должны наследовать состояние неудавшейся (копировальщик создаётся заново).
 */
export function composeThoughtCopyOutcome(
  ndb: NetworkDb,
  payload: WriteThoughtCopyPayload,
  crossNetworkAccess?: CrossNetworkAccessContext,
): ThoughtCopyOutcome {
  return runWriteWithBusyRetry(ndb, () => {
    const warnings: AttachmentCopyWarning[] = [];
    const copier = makeCopyFileCopier(
      ndb,
      payload.input,
      payload.sourceAttachmentsDir ?? undefined,
      (message, details) => warnings.push({ message, details }),
    );
    const outcome = runWriteCore(
      ndb,
      { networkId: ndb.networkId, userId: payload.actorUserId, layerId: ndb.layerId },
      () => composeThoughtCopy(ndb, payload, copier, crossNetworkAccess),
    );
    return {
      result: outcome.result,
      events: outcome.events ?? [],
      files: copier?.pendingCopies() ?? [],
      warnings,
    };
  });
}

/**
 * Несёт ли батч кросс-сетевые адреса значений свойств (`n:<network>#<thought>`).
 *
 * Резолв чужой сети — это открытие её БД, а значит миграции; воркеру это
 * запрещено (ADR ca3a9218, «Кросс-сетевой резолв»). Поэтому батч с адресами
 * обязан остаться в главном потоке. Проверка намеренно ШИРОКАЯ (по форме
 * строки, а не по виду свойства): значение свойства `text`, случайно похожее на
 * адрес, тоже уведёт батч в синхронный путь — это безопасная сторона ошибки,
 * результат записи от места исполнения не зависит.
 */
export function thoughtsBatchNeedsMainThread(input: McpThoughtWriteParams): boolean {
  const scalarIsAddress = (value: unknown): boolean => {
    if (typeof value === 'string') return isCrossNetworkAddress(value);
    if (Array.isArray(value)) {
      return value.some((v) => typeof v === 'string' && isCrossNetworkAddress(v));
    }
    return false;
  };
  const valuesAreAddress = (properties: unknown): boolean => {
    if (properties === null || typeof properties !== 'object') return false;
    return Object.values(properties as Record<string, unknown>).some(scalarIsAddress);
  };
  for (const item of input.thoughts) {
    if (valuesAreAddress(item.properties)) return true;
    // Явная замена значения (в т.ч. скаляра) тоже может нести кросс-сетевой
    // адрес — батч обязан остаться в главном потоке (задача 7849008a).
    if (valuesAreAddress(item.properties_replace)) return true;
    for (const link of item.links ?? []) {
      if (valuesAreAddress(link.properties)) return true;
    }
  }
  return false;
}

/**
 * Несёт ли снапшот копирования кросс-сетевые адреса значений свойств
 * (`n:<network>#<thought>`), в т.ч. в клиентской DTO-форме
 * `CrossNetworkRefValue[]` и в JSON-строке массива адресов серверного
 * снапшота: к свойству-получателю применяется то же правило нормализации, что
 * и при записи ({@link normaliseCopyPropertyValue} — только для вида
 * `cross_network_ref`, по реестру целевой сети `ndb`). Тот же барьер, что у
 * {@link thoughtsBatchNeedsMainThread}: резолв цели открывает чужую сеть, чего
 * воркер write-пула делать не умеет (ADR ca3a9218). Таким задачам — только
 * синхронный путь главного потока с `CrossNetworkAccessContext` (ошибка
 * 24d1293a). Распознавание адреса после нормализации остаётся широким по форме
 * (текст, буквально равный адресу, тоже уведёт батч в синхронный путь —
 * безопасная сторона ошибки), но JSON-строка массива адресов разворачивается
 * только у свойства `cross_network_ref`: буквальный JSON-массив адресов в
 * `text`-свойстве — не адрес и остаётся в пуле (результат записи от места
 * исполнения не зависит).
 */
export function copyBatchNeedsMainThread(ndb: NetworkDb, input: ThoughtCopyInput): boolean {
  const scalarIsAddress = (value: unknown, valueType: PropertyValueType | null): boolean => {
    const normalised = normaliseCopyPropertyValue(value as PropertyValueValue, valueType);
    if (typeof normalised === 'string') return isCrossNetworkAddress(normalised);
    if (Array.isArray(normalised)) {
      return normalised.some((v) => typeof v === 'string' && isCrossNetworkAddress(v));
    }
    return false;
  };
  for (const item of input.thoughts) {
    const properties: unknown = item.properties;
    if (properties === null || typeof properties !== 'object') continue;
    for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
      const valueType = getNetworkPropertyByName(ndb, key)?.value_type ?? null;
      if (scalarIsAddress(value, valueType)) return true;
    }
  }
  return false;
}
