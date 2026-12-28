/**
 * Real-time (WebSocket) event types.
 *
 * Covers the event envelope, the full catalogue of event names with their
 * `data` payloads, the `audience` routing map, and client/server control
 * frames. Mirrors docs/04-realtime.md §3–§6 and §4.8, and the L3 additions in
 * docs/11-settings-and-state.md §4.4.
 */

import type {
  CommentKind,
  CommentOwnerType,
  AttachmentOwnerType,
  FocusDir,
  LinkPropertySide,
  NetworkRole,
  PropertyOwnerType,
  RealtimeAudience,
  SortKind,
  SortOrder,
} from '../enums.js';

import type { Link, LinkUpdateInput } from './link.js';
import type { LanguageSource } from '../language.js';
import type { LinkType } from './link-type.js';
import type { Comment } from './comment.js';
import type { Attachment } from './attachment.js';
import type { ChronicleSavedFilter } from './chronicle.js';
import type { ActivitySavedFilter } from './activity.js';
import type { TimelapseSavedFilter } from './timelapse.js';
import type { Thought, ThoughtUpdateInput } from './thought.js';
import type {
  NetworkProperty,
  NetworkPropertyUpdateInput,
  PropertyDefinition,
  PropertyValueValue,
  ThoughtType,
} from './thought-type.js';
import type { SavedFilter } from './structure.js';
import type { LayerMergeReport } from './layer.js';
import type {
  EffectiveThoughtCustomView,
  EffectiveThoughtTypeView,
  ThoughtCustomViewUpdateInput,
  ThoughtTypeViewUpdateInput,
} from './thought-type-view.js';
import type { Publication, PublicationOrderItem, Shelf } from './publication.js';
import type { Reminder } from './reminder.js';

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

/**
 * Actor of a real-time event (04-realtime.md §3). `client_id` is an installation
 * tag (per-client `last_seq`, session-layer resolution); since B1 it plays no
 * part in delivery — the author receives its own events (broadcast-to-all).
 */
export interface RealtimeActor {
  user_id: string;
  client_id: string;
}

/** Optional metadata of an event (04-realtime.md §3). */
export interface RealtimeMeta {
  version?: number;
  /** Matches the `Client-Request-Id` of the originating request. */
  request_id?: string;
}

// ---------------------------------------------------------------------------
// Event-name catalogue
// ---------------------------------------------------------------------------

/** All real-time event type names (04-realtime.md §4.1–4.8). */
export const REALTIME_EVENT_TYPES = [
  // thoughts (§4.1)
  'thought.created',
  'thought.updated',
  'thought.deleted',
  'thought.reordered',
  // порядок внетиповых свойств мысли (0.14.1, задача 3948af62)
  'thought.properties.reordered',
  // links (§4.2)
  'link.created',
  'link.updated',
  'link.deleted',
  // types & property definitions (§4.3)
  'thought-type.created',
  'thought-type.updated',
  'thought-type.deleted',
  'link-type.created',
  'link-type.updated',
  'link-type.deleted',
  'property-definition.created',
  'property-definition.updated',
  'property-definition.deleted',
  // property registry (0.6.5 — §4.3)
  'property-registry.created',
  'property-registry.updated',
  'property-registry.deleted',
  // comments & attachments (§4.4)
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'attachment.created',
  'attachment.updated',
  'attachment.deleted',
  // ownership of a shared attachment (0.12.1, задача f77382ba)
  'attachment.owner.added',
  'attachment.owner.removed',
  // property values (§4.5)
  'property-value.set',
  'property-value.deleted',
  // membership & network (§4.6)
  'network.updated',
  'network.deleted',
  'member.added',
  'member.removed',
  'member.role_changed',
  // presence — optional for MVP (§4.7)
  'presence.joined',
  'presence.left',
  'presence.focus_changed',
  // L3 user-scoped, audience=user (§4.8)
  'user-preference.updated',
  'user-focus-preferences.updated',
  'user-focus-order.updated',
  'thought-view.updated',
  'saved-filter.created',
  'saved-filter.updated',
  'saved-filter.deleted',
  'pinned-thoughts.updated',
  // напоминания (0.16.1, задача b47f1fd2, операция ae19b1bf) — per-user,
  // доставляется владельцу (audience=user)
  'reminders.changed',
  // change layers (§4.9, task S8)
  'layer.merged',
  // object locks (task 2031df5e — захват объекта при редактировании)
  'edit.acquired',
  'edit.released',
  'edit.cleared',
  // thought-type views (task 65de7eaa — отборы типов мыслей)
  'thought-type-view.created',
  'thought-type-view.updated',
  'thought-type-view.deleted',
  'thought-type-view.run',
  // thought-custom views (0.14.1, операция 5d447380 — внетиповые отборы мысли).
  // Имя семейства — с `custom`: `thought-view.updated` занят метками просмотра.
  'thought-custom-view.created',
  'thought-custom-view.updated',
  'thought-custom-view.deleted',
  'thought-custom-view.run',
  // publications & shelves (0.11.1, задача c59ce742; каталог 67b8748e).
  // Отдельного `publication.created` каталог не объявляет: создание
  // публикации клиент узнаёт тем же `publication.updated` (список/карточка
  // перечитываются), а «одно действие = одно событие» соблюдено.
  'publication.updated',
  'publication.order.reordered',
  'publication.exclusions.changed',
  'publication.rebuilt',
  'publication.trashed',
  'publication.restored',
  'publication.purged',
  'shelf.updated',
  'shelf.deleted',
] as const;
export type RealtimeEventType = (typeof REALTIME_EVENT_TYPES)[number];

// ---------------------------------------------------------------------------
// Event data payloads
// ---------------------------------------------------------------------------

// thoughts
export interface ThoughtCreatedData {
  thought: Thought;
  /** Present when the thought was created together with a link. */
  link?: Link;
}
export interface ThoughtUpdatedData {
  id: string;
  changes: ThoughtUpdateInput;
  version: number;
  /**
   * Момент последней правки (ISO-8601 UTC) из записанной строки — те же
   * значения, что в DTO мысли. сервер 0.17.3+ заполняет всегда; отсутствие —
   * сервер прежней версии или фикстура.
   */
  updated_at?: string;
  /** Unix-миллисекунды `updated_at`. сервер 0.17.3+ заполняет всегда; отсутствие — сервер прежней версии или фикстура. */
  updated_at_ms?: number;
  /** Автор последней правки (id пользователя). сервер 0.17.3+ заполняет всегда; отсутствие — сервер прежней версии или фикстура. */
  updated_by?: string;
}
export interface ThoughtDeletedData {
  id: string;
}
export interface ThoughtReorderedData {
  owner_thought_id: string;
  dir: FocusDir;
  ordered_ids: string[];
}

// links
export interface LinkCreatedData {
  link: Link;
}
export interface LinkUpdatedData {
  id: string;
  changes: LinkUpdateInput;
  version: number;
  /**
   * Момент последней правки (ISO-8601 UTC) из записанной строки — те же
   * значения, что в DTO связи. сервер 0.17.3+ заполняет всегда; отсутствие —
   * сервер прежней версии или фикстура.
   */
  updated_at?: string;
  /** Unix-миллисекунды `updated_at`. сервер 0.17.3+ заполняет всегда; отсутствие — сервер прежней версии или фикстура. */
  updated_at_ms?: number;
  /** Автор последней правки (id пользователя). сервер 0.17.3+ заполняет всегда; отсутствие — сервер прежней версии или фикстура. */
  updated_by?: string;
}
export interface LinkDeletedData {
  id: string;
}

/**
 * Штампы `created_at_ms`/`updated_at_ms` из ручных дат события обновления
 * (волна 24б, ошибка a1b2ea26, требование 233d7c63).
 *
 * Сервер кладёт в `changes` события `thought.updated`/`link.updated` ISO-даты
 * `created_at`/`updated_at`, но не их `_ms`-пару для `created_at`. Live-
 * обработчики клиента (роутер, main-апплир, редактор) хранят DTO с `_ms`-
 * полями и обязаны обновлять их вместе с ISO, иначе вкладка «Метаданные»
 * покажет старую дату. Возвращаются только присутствующие валидные пары.
 */
export function dateChangeStamps(changes: {
  created_at?: unknown;
  updated_at?: unknown;
}): { created_at_ms?: number; updated_at_ms?: number } {
  const out: { created_at_ms?: number; updated_at_ms?: number } = {};
  if (typeof changes.created_at === 'string') {
    const ms = Date.parse(changes.created_at);
    if (Number.isFinite(ms)) out.created_at_ms = ms;
  }
  if (typeof changes.updated_at === 'string') {
    const ms = Date.parse(changes.updated_at);
    if (Number.isFinite(ms)) out.updated_at_ms = ms;
  }
  return out;
}

// types
export interface ThoughtTypeCreatedData {
  type: ThoughtType;
}
export interface ThoughtTypeUpdatedData {
  id: string;
  changes: Partial<ThoughtType>;
  version: number;
}
export interface ThoughtTypeDeletedData {
  id: string;
}
export interface LinkTypeCreatedData {
  type: LinkType;
}
export interface LinkTypeUpdatedData {
  id: string;
  changes: Partial<LinkType>;
  version: number;
}
export interface LinkTypeDeletedData {
  id: string;
}

// property definitions
export interface PropertyDefinitionCreatedData {
  definition: PropertyDefinition;
}
export interface PropertyDefinitionUpdatedData {
  id: string;
  changes: Partial<PropertyDefinition>;
}
export interface PropertyDefinitionDeletedData {
  id: string;
}

// property registry (0.6.5) — events on `properties` (the registry), not on
// `type_properties` (which has `property-definition.*` above).
export interface PropertyRegistryCreatedData {
  property: NetworkProperty;
}
export interface PropertyRegistryUpdatedData {
  id: string;
  changes: NetworkPropertyUpdateInput;
  /**
   * Migration footprint when the `value_type` changed: how many stored values
   * were rewritten to the new column (`converted`) and how many were dropped
   * because they had no representation in the target type. Both are zero for
   * any change that does not touch `value_type`.
   */
  converted?: number;
  dropped?: number;
}
export interface PropertyRegistryDeletedData {
  id: string;
}

// comments & attachments
export interface CommentCreatedData {
  comment: Comment;
}
export interface CommentUpdatedData {
  id: string;
  /**
   * Владелец комментария — нужен подписчикам для точечной адресации (напр.
   * обновление блока открытого документа публикации без перечитывания сборки,
   * замечание 6 приёмки b02ef1cf). Для `permanent`-комментария это владелец
   * мысли/связи.
   */
  owner_id: string;
  /**
   * Вид владельца (`thought`/`link`). Правка комментария — это активность
   * ВЛАДЕЛЬЦА: домен двигает его `updated_at` (ошибка 228df7a4, приравнивание —
   * требование e6d4165e), поэтому подписчики гасят ключи данных владельца-МЫСЛИ
   * (окрестность фокуса, страница отбора «Структур» — ошибка 04344707). Без
   * поля клиент не знал, чей владелец затронут, и дата изменения мысли не
   * перечитывалась (ср. `CommentDeletedData`, где `owner_type` есть).
   */
  owner_type: CommentOwnerType;
  /**
   * Вид комментария — постоянный или хронологический. Блок открытого документа
   * публикации образует ТОЛЬКО постоянный комментарий мысли; без этого поля
   * клиент не мог отличить правку хроно-комментария от постоянного и подменял
   * текст блока (блокер приёмки b02ef1cf). Вид при правке не меняется.
   */
  kind: CommentKind;
  changes: Partial<Comment>;
  version: number;
}
export interface CommentDeletedData {
  owner_type: CommentOwnerType;
  owner_id: string;
  id: string;
}
export interface AttachmentCreatedData {
  attachment: Attachment;
}
export interface AttachmentUpdatedData {
  id: string;
  changes: Partial<Attachment>;
}
export interface AttachmentDeletedData {
  id: string;
}
/**
 * Нагрузка событий владений вложения (0.12.1, задача f77382ba, сущность
 * `109be255`): `attachment.owner.added` / `attachment.owner.removed` несут пару
 * (вложение, объект), к которой добавилось/ушло владение. Полный снимок
 * вложения НЕ прикладывается: подписчики перечитывают список по владельцу
 * (ключ `attachments:@<owner_type>:@<owner_id>`) и его счётчики-индикаторы.
 */
export interface AttachmentOwnerChangedData {
  attachment_id: string;
  owner_type: AttachmentOwnerType;
  owner_id: string;
}

// property values
export interface PropertyValueSetData {
  owner_type: PropertyOwnerType;
  owner_id: string;
  property_id: string;
  value: PropertyValueValue;
}
export interface PropertyValueDeletedData {
  owner_type: PropertyOwnerType;
  owner_id: string;
  property_id: string;
}

/**
 * Один элемент нормализованного набора порядка внетиповых свойств мысли
 * (0.14.1, задача 3948af62; контракт 27ed2b39). `side` в событии ВСЕГДА
 * присутствует: сервер вычислил сторону из живых рёбер; у скаляра — `null`.
 */
export interface ThoughtPropertiesReorderedItem {
  property_id: string;
  side: LinkPropertySide | null;
  position: number;
}

/** `thought.properties.reordered` — полный набор порядка свойств мысли. */
export interface ThoughtPropertiesReorderedData {
  thought_id: string;
  items: ThoughtPropertiesReorderedItem[];
}

// network & membership
export interface NetworkUpdatedData {
  display_name?: string;
  description?: string | null;
  /**
   * Новая HOME сети (задача 1013b281, 0.17.2): приходит только когда
   * назначение реально сменило мысль-вход. Признаки `is_root`/`is_protected`
   * живут в базе данных сети, а не в реестре сетей, поэтому поле — отдельная
   * часть события, а не поле карточки `GET /networks/{id}`; клиент,
   * кеширующий HOME, по нему сбрасывает кеш.
   */
  home_thought_id?: string;
}
export interface NetworkDeletedData {
  id: string;
}
export interface MemberAddedData {
  user_id: string;
  role: NetworkRole;
  added_by: string;
}
export interface MemberRemovedData {
  user_id: string;
}
export interface MemberRoleChangedData {
  user_id: string;
  role: NetworkRole;
}

// presence (optional for MVP)
export interface PresenceJoinedData {
  user_id: string;
  display_name: string | null;
  focus_thought_id: string | null;
}
export interface PresenceLeftData {
  user_id: string;
}
export interface PresenceFocusChangedData {
  user_id: string;
  focus_thought_id: string | null;
}

// L3 user-scoped (audience = user)
export interface UserPreferenceUpdatedData {
  key: string;
  value: unknown;
}
export interface UserFocusPreferencesUpdatedData {
  focus_thought_id: string;
  dir: FocusDir;
  sort: SortKind;
  sort_order: SortOrder;
}
export interface UserFocusOrderUpdatedData {
  focus_thought_id: string;
  dir: FocusDir;
  ordered_ids: string[];
}
export interface ThoughtViewUpdatedData {
  thought_id: string;
  last_viewed_at: string;
}
export interface SavedFilterCreatedData {
  filter: SavedFilter | ChronicleSavedFilter | ActivitySavedFilter | TimelapseSavedFilter;
}
export interface SavedFilterUpdatedData {
  filter: SavedFilter | ChronicleSavedFilter | ActivitySavedFilter | TimelapseSavedFilter;
}
export interface SavedFilterDeletedData {
  id: string;
}
export interface PinnedThoughtsUpdatedData {
  ordered_ids: string[];
}

/**
 * `reminders.changed` (0.16.1, задача b47f1fd2, операция ae19b1bf): одно
 * изменение напоминаний владельца. Клиент перерисовывает флаг в карточке,
 * индикатор в облачке и бейдж «сегодня». `reminder` отсутствует у `removed`
 * (строки больше нет в выдаче), у остальных действий — полная карточка после
 * изменения вместе с пересчитанным `next_at`.
 */
export interface RemindersChangedData {
  action: 'created' | 'updated' | 'snoozed' | 'dismissed' | 'removed';
  reminder_id: string;
  reminder?: Reminder;
  /** Вид вхождения, к которому относится действие (только snooze/dismiss). */
  occurrence_at?: string;
}

/**
 * `layer.merged` (task S8, 04-realtime.md §4.9/§11.4): the single event a
 * successful layer merge emits — the full merge report plus both layers'
 * identities. Recipients must fully re-sync their visible state.
 */
export interface LayerMergedData extends LayerMergeReport {
  /** The merged (now emptied) layer. */
  layer: { id: string; title: string };
  /** The merge target — the parent the rows moved into. */
  target_layer: { id: string; title: string };
}

/**
 * `edit.acquired` (task 2031df5e — мягкий серверный захват): участник
 * начал редактирование объекта и теперь держит блокировку записи.
 * Получатели обновляют индикацию захвата (значок 🔒 на объекте, блокировка
 * полей редактора). Holder может быть null в WebSocket-less сценариях
 * (REST/MCP без Client-Id).
 */
export interface EditAcquiredData {
  entity_type: string;
  entity_id: string;
  /** Уникальный id захвата (для идемпотентности клиента). */
  lock_id: string;
  user_id: string;
  /** `Client-Id` запроса, поставившего захват, или null если REST/MCP без WS. */
  client_id: string | null;
  acquired_at_ms: number;
}

/**
 * `edit.released` — нормальное снятие захвата владельцем (закрытие редактора,
 * сохранение, отмена). Не вызывается при сбросах (см. `edit.cleared`).
 */
export interface EditReleasedData {
  entity_type: string;
  entity_id: string;
  lock_id: string;
  user_id: string;
  client_id: string | null;
}

/**
 * `edit.cleared` — сброс захвата сервером: старт сервера, разрыв WebSocket
 * подключения или ручная команда. Каждый сброшенный захват — отдельное событие
 * с тем же `user_id` и соответствующим `reason`.
 */
export interface EditClearedData {
  entity_type: string;
  entity_id: string;
  lock_id: string;
  user_id: string;
  client_id: string | null;
  reason: 'server_start' | 'ws_disconnect' | 'manual';
}

// thought-type views (задача 65de7eaa) — CRUD-операции и `run` мыслесети.
// `EffectiveThoughtTypeView` — то, что мыслесеть уже отдаёт в MCP
// `etn.views.run`: собственный `ThoughtTypeView` + `defined_on` + `inherited`.
// Используем этот тип и в `created`/`updated`, чтобы клиент не делал лишний
// GET и не угадывал «свой/унаследованный».
export interface ThoughtTypeViewCreatedData {
  thought_type_id: string;
  view: EffectiveThoughtTypeView;
}
export interface ThoughtTypeViewUpdatedData {
  thought_type_id: string;
  view_id: string;
  changes: ThoughtTypeViewUpdateInput;
  version: number;
  view: EffectiveThoughtTypeView;
}
export interface ThoughtTypeViewDeletedData {
  thought_type_id: string;
  view_id: string;
  /**
   * Полная карточка удалённого отбора — снапшот ДО удаления (0.14.1, ошибка
   * 69aa355c; симметрия с `thought-custom-view.deleted`, контракт c643fd7b).
   * Клиенту не нужен GET, чтобы показать имя/позицию/дефолт снятого чипа и
   * пересчитать соседей. `view_id` оставлен для адресации ветвимой строки в
   * слоевой видимости (`layer-visibility.ts`).
   *
   * Необязательна для батч-удаления `etn.ontology.write`, где адресация идёт
   * через `ref_for_update` и карточки до удаления нет; клиент в этом случае
   * перечитывает список по `view_id` (перед удалением по батчу он уже получил
   * `created`/`updated` с полной карточкой).
   */
  view?: EffectiveThoughtTypeView;
  /**
   * Причина удаления: `'moved'` — отбор перенесён новому владельцу
   * (операция 85414fbd, `move-to-thought`). Клиент отличает перенос от
   * удаления и не сбрасывает активный чип зря.
   */
  reason?: 'moved';
  /** Id нового владельца (для `reason: 'moved'` — мысль-получатель). */
  moved_to?: string;
}
/**
 * `thought-type-view.run` — успешное исполнение отбора относительно мысли
 * (как REST `POST /thoughts/{id}/views/{view}/run`, так и MCP `etn.views.run`).
 * Полезен клиенту, чтобы пометить счётчик «обновлено в N мс» рядом с
 * кнопкой отбора, не вытягивая весь список заново.
 */
export interface ThoughtTypeViewRunData {
  thought_id: string;
  view_id: string;
  view_name: string;
  /** Количество мыслей в странице (0 при непустом `unresolved`). */
  result_count: number;
  /** Непустой, если хоть один токен не разрешился (требование b7fdab20). */
  unresolved: Array<{ token: string; reason: string; message: string }>;
}

// thought-custom views (0.14.1, операция 5d447380) — внетиповые отборы мысли.
// Payload — полная карточка отбора (включая `definition`), как у типовых:
// клиент не делает лишний GET, чтобы узнать имя/позицию/дефолт перекрытия.
export interface ThoughtCustomViewCreatedData {
  thought_id: string;
  view: EffectiveThoughtCustomView;
}
export interface ThoughtCustomViewUpdatedData {
  thought_id: string;
  view_id: string;
  changes: ThoughtCustomViewUpdateInput;
  version: number;
  view: EffectiveThoughtCustomView;
}
export interface ThoughtCustomViewDeletedData {
  thought_id: string;
  view_id: string;
  /**
   * Полная карточка удалённого отбора (контракт 5d447380: как у `created`
   * и `updated`) — клиенту не нужен GET, чтобы показать имя/позицию/дефолт
   * снятого чипа и пересчитать соседей. `view_id` оставлен для адресации
   * ветвимой строки в слоевой видимости (`layer-visibility.ts`).
   */
  view: EffectiveThoughtCustomView;
  /**
   * Причина удаления: `'moved'` — отбор перенесён новому владельцу
   * (операция 85414fbd, `move-to-type`). Клиент отличает перенос от удаления
   * и не сбрасывает активный чип зря.
   */
  reason?: 'moved';
  /** Id нового владельца (для `reason: 'moved'` — тип-получатель). */
  moved_to?: string;
}
/**
 * `thought-custom-view.run` — исполнение внетипового отбора через REST.
 * MCP `etn.views.run` остаётся read-only и событий не пишет. Клиент событие
 * игнорирует (как `thought-type-view.run`).
 */
export interface ThoughtCustomViewRunData {
  thought_id: string;
  view_id: string;
  view_name: string;
  result_count: number;
  unresolved: Array<{ token: string; reason: string; message: string }>;
}

// publications & shelves (0.11.1, задача c59ce742; каталог 67b8748e).
// Гранулярность каталога — одно действие = одно событие (не по узлу).

/** `publication.updated` — создание/правка настроек или титула. */
export interface PublicationUpdatedData {
  id: string;
  /**
   * Изменённые поля при правке; при создании — ПОЛНЫЙ созданный DTO
   * (не тело запроса): клиентский кэш кладёт патч как частичную запись, когда
   * полного снимка ещё нет, поэтому тело создания оставляло бы публикацию без
   * неуказанных полей (`text_sources`/`extra_properties`) — прецедент
   * `thought.created` ({ thought: created }), ошибка 4efb01bb.
   */
  changes: Partial<Publication>;
  version: number;
}

/** `publication.order.reordered` — батч перестановок локального порядка. */
export interface PublicationOrderReorderedData {
  publication_id: string;
  /** Новые позиции батча (порядок применения незначим). */
  items: PublicationOrderItem[];
}

/** `publication.exclusions.changed` — мысль исключена/возвращена. */
export interface PublicationExclusionsChangedData {
  publication_id: string;
  thought_id: string;
  /** `true` — исключена, `false` — исключение снято. */
  excluded: boolean;
}

/** `publication.rebuilt` — явная пересборка (обновлена дата сборки). */
export interface PublicationRebuiltData {
  publication_id: string;
  assembly_date: string;
}

/** `publication.trashed`/`.restored`/`.purged` — корзина и удаление. */
export interface PublicationRemovedData {
  id: string;
}

/** `shelf.updated` — создание/переименование/порядок/состав полки. */
export interface ShelfUpdatedData {
  shelf: Shelf;
}

/** `shelf.deleted` — полка удалена (состав удалён, публикации целы). */
export interface ShelfDeletedData {
  id: string;
}

/**
 * Maps each {@link RealtimeEventType} to its `data` payload type.
 * Used by {@link RealtimeEvent} and {@link AnyRealtimeEvent}.
 */
export interface RealtimeEventMap {
  'thought.created': ThoughtCreatedData;
  'thought.updated': ThoughtUpdatedData;
  'thought.deleted': ThoughtDeletedData;
  'thought.reordered': ThoughtReorderedData;
  'thought.properties.reordered': ThoughtPropertiesReorderedData;
  'link.created': LinkCreatedData;
  'link.updated': LinkUpdatedData;
  'link.deleted': LinkDeletedData;
  'thought-type.created': ThoughtTypeCreatedData;
  'thought-type.updated': ThoughtTypeUpdatedData;
  'thought-type.deleted': ThoughtTypeDeletedData;
  'link-type.created': LinkTypeCreatedData;
  'link-type.updated': LinkTypeUpdatedData;
  'link-type.deleted': LinkTypeDeletedData;
  'property-definition.created': PropertyDefinitionCreatedData;
  'property-definition.updated': PropertyDefinitionUpdatedData;
  'property-definition.deleted': PropertyDefinitionDeletedData;
  'property-registry.created': PropertyRegistryCreatedData;
  'property-registry.updated': PropertyRegistryUpdatedData;
  'property-registry.deleted': PropertyRegistryDeletedData;
  'comment.created': CommentCreatedData;
  'comment.updated': CommentUpdatedData;
  'comment.deleted': CommentDeletedData;
  'attachment.created': AttachmentCreatedData;
  'attachment.updated': AttachmentUpdatedData;
  'attachment.deleted': AttachmentDeletedData;
  'attachment.owner.added': AttachmentOwnerChangedData;
  'attachment.owner.removed': AttachmentOwnerChangedData;
  'property-value.set': PropertyValueSetData;
  'property-value.deleted': PropertyValueDeletedData;
  'network.updated': NetworkUpdatedData;
  'network.deleted': NetworkDeletedData;
  'member.added': MemberAddedData;
  'member.removed': MemberRemovedData;
  'member.role_changed': MemberRoleChangedData;
  'presence.joined': PresenceJoinedData;
  'presence.left': PresenceLeftData;
  'presence.focus_changed': PresenceFocusChangedData;
  'user-preference.updated': UserPreferenceUpdatedData;
  'user-focus-preferences.updated': UserFocusPreferencesUpdatedData;
  'user-focus-order.updated': UserFocusOrderUpdatedData;
  'thought-view.updated': ThoughtViewUpdatedData;
  'saved-filter.created': SavedFilterCreatedData;
  'saved-filter.updated': SavedFilterUpdatedData;
  'saved-filter.deleted': SavedFilterDeletedData;
  'pinned-thoughts.updated': PinnedThoughtsUpdatedData;
  'reminders.changed': RemindersChangedData;
  'layer.merged': LayerMergedData;
  'edit.acquired': EditAcquiredData;
  'edit.released': EditReleasedData;
  'edit.cleared': EditClearedData;
  'thought-type-view.created': ThoughtTypeViewCreatedData;
  'thought-type-view.updated': ThoughtTypeViewUpdatedData;
  'thought-type-view.deleted': ThoughtTypeViewDeletedData;
  'thought-type-view.run': ThoughtTypeViewRunData;
  'thought-custom-view.created': ThoughtCustomViewCreatedData;
  'thought-custom-view.updated': ThoughtCustomViewUpdatedData;
  'thought-custom-view.deleted': ThoughtCustomViewDeletedData;
  'thought-custom-view.run': ThoughtCustomViewRunData;
  'publication.updated': PublicationUpdatedData;
  'publication.order.reordered': PublicationOrderReorderedData;
  'publication.exclusions.changed': PublicationExclusionsChangedData;
  'publication.rebuilt': PublicationRebuiltData;
  'publication.trashed': PublicationRemovedData;
  'publication.restored': PublicationRemovedData;
  'publication.purged': PublicationRemovedData;
  'shelf.updated': ShelfUpdatedData;
  'shelf.deleted': ShelfDeletedData;
}

/** Strongly-typed event envelope for a specific event name. */
export interface RealtimeEvent<E extends RealtimeEventType = RealtimeEventType> {
  type: E;
  /** Monotonic per-network sequence number. */
  seq: number;
  /** ISO-8601 UTC. */
  ts: string;
  actor: RealtimeActor;
  network_id: string;
  audience: RealtimeAudience;
  data: RealtimeEventMap[E];
  /**
   * The change-layer the underlying write materialised in (task S9,
   * docs/13-layers.md §12). `BASE_LAYER_ID` for writes in the base and for
   * non-branchable events (network/membership/presence/user-scoped settings,
   * 13-layers.md §3) — those are layer-independent, the field is still
   * populated for a uniform envelope shape. The WebSocket gateway and
   * `etn.changes.list` use it to compute per-subscriber visibility: a
   * subscriber in layer `L` sees an event with `layer_id = EL` only when `EL`
   * is on `L`'s ancestor chain **and** `L` has not materialised a nearer row
   * for the same logical id (13-layers.md §4.1) — see
   * `server/src/realtime/layer-visibility.ts`.
   */
  layer_id: string;
  meta?: RealtimeMeta;
}

/**
 * Discriminated union of all event envelopes, for `switch (event.type)` style
 * handling on the client.
 */
export type AnyRealtimeEvent = {
  [E in RealtimeEventType]: RealtimeEvent<E>;
}[RealtimeEventType];

/**
 * Audience each event type is delivered to (04-realtime.md §4, §4.8;
 * 11-settings-and-state.md §4.2). Used by the WebSocket gateway (E4) to route
 * events without per-call branching.
 */
export const REALTIME_EVENT_AUDIENCE = {
  'thought.created': 'network',
  'thought.updated': 'network',
  'thought.deleted': 'network',
  'thought.reordered': 'user',
  'thought.properties.reordered': 'network',
  'link.created': 'network',
  'link.updated': 'network',
  'link.deleted': 'network',
  'thought-type.created': 'network',
  'thought-type.updated': 'network',
  'thought-type.deleted': 'network',
  'link-type.created': 'network',
  'link-type.updated': 'network',
  'link-type.deleted': 'network',
  'property-definition.created': 'network',
  'property-definition.updated': 'network',
  'property-definition.deleted': 'network',
  'property-registry.created': 'network',
  'property-registry.updated': 'network',
  'property-registry.deleted': 'network',
  'comment.created': 'network',
  'comment.updated': 'network',
  'comment.deleted': 'network',
  'attachment.created': 'network',
  'attachment.updated': 'network',
  'attachment.deleted': 'network',
  'attachment.owner.added': 'network',
  'attachment.owner.removed': 'network',
  'property-value.set': 'network',
  'property-value.deleted': 'network',
  'network.updated': 'network',
  'network.deleted': 'network',
  'member.added': 'network',
  'member.removed': 'network',
  'member.role_changed': 'network',
  'presence.joined': 'network',
  'presence.left': 'network',
  'presence.focus_changed': 'network',
  'user-preference.updated': 'user',
  'user-focus-preferences.updated': 'user',
  'user-focus-order.updated': 'user',
  'thought-view.updated': 'user',
  'saved-filter.created': 'user',
  'saved-filter.updated': 'user',
  'saved-filter.deleted': 'user',
  'pinned-thoughts.updated': 'user',
  'reminders.changed': 'user',
  'layer.merged': 'network',
  'edit.acquired': 'network',
  'edit.released': 'network',
  'edit.cleared': 'network',
  'thought-type-view.created': 'network',
  'thought-type-view.updated': 'network',
  'thought-type-view.deleted': 'network',
  'thought-type-view.run': 'network',
  'thought-custom-view.created': 'network',
  'thought-custom-view.updated': 'network',
  'thought-custom-view.deleted': 'network',
  'thought-custom-view.run': 'network',
  'publication.updated': 'network',
  'publication.order.reordered': 'network',
  'publication.exclusions.changed': 'network',
  'publication.rebuilt': 'network',
  'publication.trashed': 'network',
  'publication.restored': 'network',
  'publication.purged': 'network',
  'shelf.updated': 'network',
  'shelf.deleted': 'network',
} as const satisfies Record<RealtimeEventType, RealtimeAudience>;

// ---------------------------------------------------------------------------
// Control frames (client → server, server → client)
// ---------------------------------------------------------------------------

/** Messages a client may send over the WebSocket connection. */
export type RealtimeClientMessage =
  { type: 'hello'; client_id: string } | { type: 'resume'; last_seq: number } | { type: 'ping' };

/**
 * Кадр планового обслуживания сервера (задача 2f599b67, требование 9636b1cc).
 *
 * Сервер рассылает его всем активным сокетам перед остановкой на обновление и
 * сразу после кадра закрывает соединение кодом {@link REALTIME_CLOSE_CODES}
 * `SERVICE_RESTART` (1012) с причиной `server updating`. Клиент показывает
 * «сервер обновляется» и переподключается не раньше `retry_after` секунд.
 * Кадр не заменяет проверку версии: после переподключения клиент заново
 * запрашивает `GET /version`.
 */
export interface RealtimeMaintenanceFrame {
  type: 'maintenance';
  reason: 'server-updating';
  /** Рекомендуемая пауза до повтора, целые секунды (минимум 30). */
  retry_after: number;
  /** Версия, до которой обновляется сервер; `null` — неизвестна. */
  target_version: string | null;
}

/**
 * Non-event frames the server may send to a client. `layer.switched` and
 * `layer.deleted` (task S9, docs/13-layers.md §7.1, §2.4, §12) are per-session
 * pushes — sent only to the connections of the exact `(user_id, client_id)`
 * whose session layer just changed server-side, not broadcast by `audience`
 * like catalogue events — because neither `network` (every participant) nor
 * `user` (every client of that user) matches "this one client session"
 * (04-realtime.md §11). Both carry no `seq`/`network_id`, so they are
 * intentionally invisible to the generic `RealtimeEvent` parser: an older
 * client that does not know about layers safely ignores them (falls through
 * the "unknown, but not a valid event envelope either" branch).
 */
export type RealtimeServerControlMessage =
  | { type: 'ping' }
  | { type: 'pong' }
  | { type: 'resume.stale'; last_seq: number }
  | { type: 'layer.switched'; layer: { id: string; title: string } }
  | { type: 'layer.deleted'; layer: { id: string; title: string } }
  | RealtimeReadyFrame
  | RealtimeLanguageFrame
  | RealtimeMaintenanceFrame;

/**
 * Кадр готовности сокета (ADR daab6ac4 §3, задача f99f0542): сервер сообщает
 * эффективный язык пары «пользователь × сеть» сразу после успешного
 * подключения — тот же резолвинг, что у REST. Клиент применяет пару
 * `{ language, source }` и не собирает цепочку наследования сам.
 *
 * `seq`/`network_id` в кадре нет — это служебный кадр, а не событие
 * каталога; старый клиент, не знающий его, безопасно игнорирует.
 */
export interface RealtimeReadyFrame {
  type: 'ready';
  /** Конкретный тег BCP-47 (канонический вид). */
  language: string;
  source: LanguageSource;
}

/**
 * Событие смены языка (ADR daab6ac4 §3, задача f99f0542): уходит затронутым
 * сокетам при смене языка сети или сервера — только если их эффективный язык
 * реально изменился. Своя смена «языка приложения» пользователя событием не
 * рассылается (MVP: остальные устройства пользователя получают её при
 * следующем старте/входе — задача faba9ff4).
 */
export interface RealtimeLanguageFrame {
  type: 'settings.language';
  /** Конкретный тег BCP-47 (канонический вид). */
  language: string;
  source: LanguageSource;
}

/**
 * WebSocket close codes used by the gateway (04-realtime.md §2).
 *
 * `SERVICE_RESTART` — плановое обслуживание сервера (задача 2f599b67): сокет
 * закрывается после кадра `maintenance`, чтобы клиент отличил обновление от
 * сетевого обрыва (1006) и штатного завершения (1001 `server shutdown`).
 */
export const REALTIME_CLOSE_CODES = {
  UNAUTHORIZED: 4401,
  NOT_FOUND: 4404,
  SERVICE_RESTART: 1012,
} as const satisfies Record<string, number>;
export type RealtimeCloseCode = (typeof REALTIME_CLOSE_CODES)[keyof typeof REALTIME_CLOSE_CODES];
