/**
 * Thought entity and focus-related types.
 *
 * Field names mirror docs/02-data-model.md §3.1, §3.10 and the REST contract in
 * docs/03-server-api.md §6. SQLite 0/1 INTEGER columns surface as `boolean`.
 * Internal-only columns (`title_norm`, `created_by`/`updated_by` on some
 * responses) are omitted or marked optional.
 */

import type { EtnErrorCode } from '../errors.js';
import type { FocusDir, IconKind, LinkStyle, SortKind, SortOrder } from '../enums.js';
import type { HoldingLayerRef } from './trash.js';
import type { ThoughtViewScope } from './thought-type-view.js';
import type { CommentOwnerKind } from './comment.js';
import type { TaskRef, TaskSubjectState } from './task.js';
import type { ReminderKind } from './reminder.js';

/** A thought entity (02-data-model.md §3.1, 03-server-api.md §6.1). */
export interface Thought {
  id: string;
  title: string;
  type_id: string | null;
  icon: string | null;
  icon_kind: IconKind;
  /**
   * Id of the attachment (image file of this thought) whose full picture
   * Ctrl-hover shows over the icon; the icon itself stays a self-contained
   * preview (workplan L16). `null` — the icon has no backing attachment.
   */
  icon_attachment_id: string | null;
  /**
   * HEX-цвет (`#rrggbb`) символа иконки. Помечено `?` ради клиентских
   * фикстур и лёгких проекций (прецедент `updated_by?`); сервер всегда
   * заполняет. `null`/отсутствие — прежнее поведение (`currentColor`).
   */
  icon_color?: string | null;
  active: boolean;
  /** Protected thoughts (HOME) cannot be deleted. */
  is_protected: boolean;
  /** Root thought of the network (HOME). */
  is_root: boolean;
  /** In the trash, awaiting physical deletion (02-data-model.md §3.1.2). */
  marked_for_deletion: boolean;
  /** ISO-8601 moment of the mark; `null` when not marked. */
  marked_for_deletion_at: string | null;
  /** user_id that set the mark; `null` when not marked. */
  marked_for_deletion_by: string | null;
  fg_color: string | null;
  bg_color: string | null;
  /**
   * Font-style flags. `null` means "inherit from the thought's type" (see
   * 02-data-model.md §3.1.1); `true`/`false` is an explicit manual value.
   */
  font_bold: boolean | null;
  font_italic: boolean | null;
  font_underline: boolean | null;
  font_strike: boolean | null;
  /** Synonyms (from `thought_synonyms`), included on single-thought reads. */
  synonyms: string[];
  version: number;
  /** ISO-8601 UTC. */
  created_at: string;
  updated_at: string;
  /** Author id of the thought. Omitted on lightweight responses. */
  created_by?: string;
  /** User id of the last edit. Omitted on lightweight responses. */
  updated_by?: string;
  /**
   * Unix-миллисекунды момента `created_at` (02-data-model.md §3.1,
   * требование e6d4165e «колонки авторства»). Сортировка по ним дешевле
   * парсинга ISO; на UI наружу показываются секунды. Omitted on lightweight
   * responses — выставлен вместе с {@link created_by}.
   */
  created_at_ms?: number;
  /** Unix-миллисекунды `updated_at`; парные правила с {@link created_at_ms}. */
  updated_at_ms?: number;
}

/** Direction for an inline link created together with a thought (03-server-api.md §6.3). */
export interface ThoughtCreateLink {
  /**
   * Role of `target_thought_id` for the NEW thought: `parent` — the new
   * thought is attached UNDER `target_thought_id` (target becomes the link
   * source/its parent); `child` — the new thought becomes the parent
   * (the link source) of `target_thought_id`. Unified with the MCP tool
   * `etn.thoughts.create`'s `link.direction` — both use the same semantics,
   * no translation at any boundary.
   */
  direction: 'parent' | 'child';
  target_thought_id: string;
  type_id?: string | null;
}

/**
 * Permanent comment seeded at thought creation (`POST /thoughts`, 0.12.1,
 * задача aa79c82d). The server writes the thought and its permanent comment in
 * a single transaction; `body_html` is pre-rendered by `@etn/markdown`.
 * Takes precedence over the type's `comment_template_md`.
 */
export interface ThoughtCreateComment {
  body_md: string;
}

/** Input accepted by `POST /thoughts` (03-server-api.md §6.3). */
export interface ThoughtCreateInput {
  title: string;
  synonyms?: string[];
  type_id?: string | null;
  icon?: string | null;
  icon_kind?: IconKind;
  /** Цвет символа иконки (HEX `#rrggbb` или `null`) — см. {@link Thought.icon_color}. */
  icon_color?: string | null;
  active?: boolean;
  fg_color?: string | null;
  bg_color?: string | null;
  font_bold?: boolean;
  font_italic?: boolean;
  font_underline?: boolean;
  font_strike?: boolean;
  create_link?: ThoughtCreateLink;
  /**
   * Родитель новой мысли (ошибка d9ba9e68, 0.15.4): сокращённая запись
   * `create_link { direction: "parent", target_thought_id: parent_id }` —
   * нетипизированное (структурное) ребро «родитель → новая мысль» создаётся в
   * той же транзакции. Не сочетается с `create_link` (конфликт —
   * `VALIDATION_ERROR`).
   */
  parent_id?: string;
  /** Permanent comment created atomically with the thought (0.12.1). */
  comment?: ThoughtCreateComment;
  /**
   * Дата правки истории (0.18.1, задача a9928f79; ADR
   * 5f1e4ad0-885c-4a32-90f7-76cda4a50bce): необязательный ISO-инстанс или
   * YYYY-MM-DD; отсутствует — дата сервера. Созданная мысль и её рёбра
   * получают created_at этой даты.
   */
  edit_date?: string;
}

/** Input accepted by `PATCH /thoughts/{id}` (03-server-api.md §6.4). Also used
 *  as the `changes` payload of `thought.updated` real-time events. */
export interface ThoughtUpdateInput {
  title?: string;
  synonyms?: string[];
  type_id?: string | null;
  icon?: string | null;
  icon_kind?: IconKind;
  /** Цвет символа иконки (HEX `#rrggbb` или `null`); `null` сбрасывает на наследование. */
  icon_color?: string | null;
  /** Attachment shown by Ctrl-hover over the icon; `null` clears the link (L16). */
  icon_attachment_id?: string | null;
  active?: boolean;
  /** «Поместить в корзину» / «Вернуть из корзины» (03-server-api.md §6.4). */
  marked_for_deletion?: boolean;
  /**
   * Перемещение мысли в иерархии (ошибка d9ba9e68, 0.15.4): после правки у
   * мысли остаётся ровно один структурный родитель — `parent_id`. Прежние
   * нетипизированные входящие рёбра снимаются, типизированные связи не
   * затрагиваются. `parent_id`, равный id самой мысли, — `VALIDATION_ERROR`,
   * несуществующий — `NOT_FOUND`.
   */
  parent_id?: string;
  fg_color?: string | null;
  bg_color?: string | null;
  /**
   * `null` clears the manual setting (the field is inherited from the type);
   * `true`/`false` sets an explicit manual value (02-data-model.md §3.1.1).
   */
  font_bold?: boolean | null;
  font_italic?: boolean | null;
  font_underline?: boolean | null;
  font_strike?: boolean | null;
  /**
   * Дата правки истории из таймлапса (0.18.1, задача a9928f79; ADR
   * 5f1e4ad0-885c-4a32-90f7-76cda4a50bce): датирует content_changed_at
   * (включая визуальные поля) и/или actuality_changed_at; отсутствует —
   * дата сервера.
   */
  edit_date?: string;
  /**
   * Ручная дата создания (волна 24б, ошибка a1b2ea26, требование 233d7c63):
   * переопределяет `created_at`/`created_at_ms`; формат — полный ISO-инстанс
   * с явным поясом или голая дата `YYYY-MM-DD`; не в будущем. Явная ручная
   * дата перекрывает автоподстановку `edit_date`.
   */
  created_at?: string;
  /**
   * Ручная дата изменения (волна 24б, ошибка a1b2ea26, требование 233d7c63):
   * `updated_at`/`updated_at_ms` и даты истории (`content_changed_at`,
   * `actuality_changed_at`) = выбранному значению; не в будущем и не раньше
   * даты создания. Следующая обычная правка снова ставит `updated_at = now`.
   */
  updated_at?: string;
}

/** Operators accepted by `POST /thoughts/batch` (03-server-api.md §6.6). */
export type ThoughtBatchOp =
  | 'set_type'
  | 'clear_type'
  | 'set_active'
  | 'set_inactive'
  | 'delete'
  | 'trash'
  | 'purge'
  | 'link_to_focus'
  | 'unlink_from_focus'
  // Bulk link operations of the structures filter commands (L22, §6.6):
  // anchors come in `parent_ids`/`child_ids`, new links are untyped and
  // existing pairs are left untouched.
  | 'link_parents'
  | 'link_children'
  | 'set_only_parents'
  | 'unlink_parents'
  | 'unlink_children';

/** Arguments for {@link ThoughtBatchInput}. */
export interface ThoughtBatchArgs {
  type_id?: string | null;
  active?: boolean;
  focus_thought_id?: string;
  link_type_id?: string | null;
  direction?: 'parent' | 'child';
  /** Anchor thought ids for `link_parents`/`set_only_parents`/`unlink_parents`. */
  parent_ids?: string[];
  /** Anchor thought ids for `link_children`/`unlink_children`. */
  child_ids?: string[];
}

/** Input accepted by `POST /thoughts/batch` (03-server-api.md §6.6). */
export interface ThoughtBatchInput {
  ids: string[];
  op: ThoughtBatchOp;
  args?: ThoughtBatchArgs;
  /** Дата правки истории для всех операций батча (0.18.1, задача a9928f79). */
  edit_date?: string;
}

/** Result of `POST /thoughts/batch` (03-server-api.md §6.6). */
export interface ThoughtBatchResult {
  affected: number;
  failures: ThoughtBatchFailure[];
}

/** Per-id failure inside a {@link ThoughtBatchResult}. */
export interface ThoughtBatchFailure {
  id: string;
  code: EtnErrorCode;
  /**
   * Английский диагностический текст отказа (ADR daab6ac4 §4). Клиент его не
   * показывает и не разбирает: пользовательский текст строится по `code` и
   * машиночитаемым {@link details}.
   */
  message: string;
  /**
   * Машиночитаемые детали отказа — `EtnError.details` доменной операции
   * (`details.reason`, `details.field`, …). Позволяют клиенту уточнить текст
   * по коду, не разбирая `message`.
   */
  details?: unknown;
}

/**
 * Lightweight thought metadata returned by `POST /thoughts/resolve`
 * (03-server-api.md §6.9). Used for focus history, mentions, etc.
 */
export interface ThoughtRef {
  id: string;
  title: string;
  type_id: string | null;
  icon: string | null;
  icon_kind: IconKind;
  /** Backing attachment of the icon for Ctrl-hover zoom (L16); `null` — none. */
  icon_attachment_id: string | null;
  /** HEX-цвет символа иконки или `null` (см. {@link Thought.icon_color}). */
  icon_color?: string | null;
  active: boolean;
  /** In the trash, awaiting physical deletion (S13, 02-data-model.md §3.1.2). */
  marked_for_deletion: boolean;
  fg_color: string | null;
  bg_color: string | null;
  /** Manual (`true`/`false`) or `null` = inherit from the type (§3.1.1). */
  font_bold: boolean | null;
  font_italic: boolean | null;
  font_underline: boolean | null;
  font_strike: boolean | null;
}

/**
 * One group of the usage response: thoughts referencing the target thought
 * through one link-property / stored property value (03-server-api.md §9.1).
 */
export interface ThoughtUsageGroup {
  property_id: string;
  /** Property name (registry `properties.name`). */
  key: string;
  thoughts: ThoughtRef[];
}

/** Response of `GET /thoughts/{id}/usage` (03-server-api.md §9.1). */
export interface ThoughtUsage {
  /** Total number of referencing values across all groups. */
  total: number;
  groups: ThoughtUsageGroup[];
  /**
   * Layers holding a changed (non-tombstone) shadow row of this thought
   * (13-layers.md §5.1). Empty until layers land in version 0.5.2 (S2).
   */
  holding_layers: HoldingLayerRef[];
}

/** Per-user view mark, drives the "viewed" sort (02-data-model.md §3.10.2). */
export interface ThoughtView {
  user_id: string;
  thought_id: string;
  /** ISO-8601 UTC. */
  last_viewed_at: string;
}

/** Per-user focus-zone sort selection (02-data-model.md §3.10.3). */
export interface UserFocusPreferences {
  user_id: string;
  focus_thought_id: string;
  dir: FocusDir;
  sort: SortKind;
  sort_order: SortOrder;
  updated_at: string;
}

/** A single row of `user_focus_order` — a manual position (02-data-model.md §3.10.4). */
export interface UserFocusOrderEntry {
  user_id: string;
  focus_thought_id: string;
  /** Manual order is only stored for parents/children, never siblings. */
  dir: Exclude<FocusDir, 'siblings'>;
  thought_id: string;
  position: number;
  updated_at: string;
}

/** Input for `PUT /thoughts/{fid}/focus-preferences` (03-server-api.md §6.8). */
export interface FocusPreferencesInput {
  dir: FocusDir;
  sort: SortKind;
  order: SortOrder;
}

/** Input for `POST /thoughts/{fid}/focus-order` (03-server-api.md §6.8). */
export interface FocusOrderInput {
  dir: Exclude<FocusDir, 'siblings'>;
  ordered_ids: string[];
}

/** A neighbour returned inside a focus response (03-server-api.md §6.2). */
export interface FocusNeighbor {
  id: string;
  title: string;
  type_id: string | null;
  icon: string | null;
  /** HEX-цвет символа иконки соседа или `null` (задача 4105bd6a). */
  icon_color?: string | null;
  active: boolean;
  /** Id of the link connecting the focused thought to this neighbour. */
  link_id: string;
  link_type_id: string | null;
  link_active: boolean;
  /**
   * `true`, когда ребро `link_id` помечено на удаление (корзина, S13).
   * Помеченное ребро остаётся физически живым и по-прежнему попадает в
   * выборки соседей — прятать его нельзя (симметрия с помеченной мыслью),
   * но клиент обязан показать его помеченным, а не обычным (ошибка
   * 355319d4). Источник — `links.marked_for_deletion`.
   */
  link_marked_for_deletion: boolean;
  /** Whether the neighbour has ANY incoming link (drives the top ellipse fill). */
  has_incoming: boolean;
  /** Whether the neighbour has ANY outgoing link (drives the bottom ellipse fill). */
  has_outgoing: boolean;
  /**
   * Linear row-major position of this neighbour in the zone when the user's
   * sort is `manual` (docs/02-data-model.md §3.10.4): `0` for the first
   * thought, `1` for the second, etc. `null` when the active sort is not
   * `manual` or when the thought has no entry in `user_focus_order`
   * (e.g. it was just added to a `manual`-sorted zone and has not yet
   * been positioned by an explicit reorder — it then falls to the tail
   * of the row-major list, §11-settings-and-state.md §3.2).
   */
  manual_position: number | null;
  /**
   * 0.7.2 (requirement 8ab42ea8) — `true`, когда у связи `link_id` есть
   * хотя бы одно заполненное значение свойства. `false`, если нет ни
   * одного. REST не выставляет эти флаги; MCP `etn.thoughts.neighbors`
   * выставляет всегда (по умолчанию `false`).
   */
  has_properties?: boolean;
  /**
   * 0.7.2 (requirement 8ab42ea8) — `true`, когда у связи `link_id` есть
   * постоянный или хотя бы один хронологический комментарий. REST не
   * выставляет; MCP `etn.thoughts.neighbors` выставляет всегда.
   */
  has_comment?: boolean;
  /**
   * 0.7.2 — направление ребра от точки зрения фокуса. `"in"` — ребро
   * входит в фокус (сосед является `source`); `"out"` — ребро выходит из
   * фокуса (сосед является `target`). Присутствует только когда MCP-фасад
   * отдаёт оба направления одним вызовом (`etn.thoughts.neighbors` с
   * `dir: "both"`). Для `parents` всегда `"in"`, для `children` всегда
   * `"out"`, для `siblings` поле опускается (нет «направления»).
   */
  direction?: 'in' | 'out';
}

/**
 * 0.7.2 — ребро подграфа в ответе `etn.thoughts.subgraph`. Совпадает с
 * минимальной формой, которую возвращает domain `subgraph()` (task N6),
 * плюс два булевых признака наполнения связи (requirement 8ab42ea8).
 * REST-чтение подграфа (когда появится) и старые клиенты эти поля не
 * получают — они опциональные и приходят только из MCP-фасада.
 */
export interface SubgraphEdge {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string | null;
  /**
   * `true` — ребро помечено на удаление (корзина, S13). Ребро остаётся
   * видимым в подграфе, флаг говорит агенту и клиенту, что оно в корзине
   * (ошибка 355319d4). Источник — `links.marked_for_deletion`.
   */
  link_marked_for_deletion: boolean;
  /** 0.7.2 — у связи есть хотя бы одно заполненное значение свойства. */
  has_properties?: boolean;
  /** 0.7.2 — у связи есть постоянный или хронологический комментарий. */
  has_comment?: boolean;
}

/**
 * A link among the visible thoughts of a focus response (03-server-api.md §6.2).
 * Unlike {@link FocusNeighbor} (which only carries the link to the focus), this
 * lists every active link between any two visible thoughts — including
 * neighbour↔neighbour — so the canvas can draw all visible links.
 */
export interface FocusEdge {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string | null;
  /**
   * `true` — ребро помечено на удаление (корзина, S13). Линия такого ребра
   * рисуется помеченной (приглушение + пунктир + метка корзины), но НЕ
   * исчезает: помеченная сущность обязана быть видна с явным признаком
   * (ошибка 355319d4). Источник — `links.marked_for_deletion`.
   */
  link_marked_for_deletion: boolean;
  /** Per-link override of the type's colour; `null` = inherit from the type. */
  color: string | null;
  /** Per-link override of the type's dash style; `null` = inherit. */
  style: LinkStyle | null;
  /** Per-link override of the type's width; `null` = inherit. */
  width: number | null;
}

/** Response of `POST /thoughts/{id}/focus` (03-server-api.md §6.2). */
export interface FocusResponse {
  /** The focused thought (full entity). */
  focused: Thought;
  /** Sources of links pointing at the focused thought. */
  parents: FocusNeighbor[];
  /** Targets of links originating at the focused thought. */
  children: FocusNeighbor[];
  /** Thoughts sharing a parent with the focused thought. */
  siblings: FocusNeighbor[];
  /** Every active link among the visible thoughts (focus + parents + children + siblings). */
  edges: FocusEdge[];
  /** Per-zone sort currently applied for this user (siblings is not orderable
   *  to `manual`, but still carries an alpha/created/viewed preference). The
   *  full `{ sort, order }` is returned so the UI can mark the active entry
   *  in the zone context menu (08-ui-spec.md §2.7). */
  sorts: {
    parents: { sort: SortKind; order: SortOrder };
    children: { sort: SortKind; order: SortOrder };
    siblings: { sort: SortKind; order: SortOrder };
  };
}

/**
 * One row of `etn.thoughts.get.meta.link_stats` (0.7.2) — link counts for a
 * single link type in one direction. `direction: "in"` — the link points AT
 * this thought (`target_id = thoughtId`); `direction: "out"` — the link
 * originates FROM this thought (`source_id = thoughtId`). Counted over active,
 * NON-trashed links only (`active = 1 AND marked_for_deletion = 0`) — a link
 * marked for deletion is not a live connection (ошибка 355319d4).
 * `link_type_id` is `null` for the untyped-edges group.
 */
export interface LinkStatEntry {
  /** Registry link type id, or `null` for the untyped-edges group. */
  link_type_id: string | null;
  /** `"in"` — link points at the thought; `"out"` — link originates from it. */
  direction: 'in' | 'out';
  /** Live (active, not trashed) link count for `(link_type_id, direction)`. */
  count: number;
  /**
   * Имя типа связи по направлению ребра (0.8.3): `source → target` —
   * `name_forward`, `target → source` — `name_reverse`. Стоит рядом с
   * `link_type_id`, чтобы агенту не приходилось лезть в справочник за
   * расшифровкой голого id. `null` для нетипизированного ребра
   * (`link_type_id: null`) и для удалённого/неизвестного типа.
   */
  name_forward: string | null;
  /** Обратное имя типа связи по направлению ребра (см. {@link name_forward}). */
  name_reverse: string | null;
}

/**
 * The `link_stats` block of `etn.thoughts.get.meta` (0.7.2, 0.8.3):
 * per-direction link counters keyed by link type, each counter carrying the
 * link type's two names inline (0.8.3). Lets an agent read the influence
 * profile of a thought in one MCP call without iterating
 * `etn.thoughts.neighbors` or looking ids up in a separate catalogue.
 */
export interface LinkStats {
  /** Counters grouped by link type and direction. */
  stats: LinkStatEntry[];
}

/**
 * Одна строка задачи в блоке «Открытые дела» карточки мысли (0.16.1, задача
 * f34066e1, операция 22f1ea95): адрес строки, её текст и даты. Полный набор
 * полей строки — `TaskDTO`; карточка отдаёт только то, по чему агент решает
 * «закрыть/перенести» и адресует действие `etn.ops { action: "tasks.*" }`.
 */
export interface ThoughtOpenTaskItem extends TaskRef {
  /** Снапшот строки без маркера задачи. */
  text: string;
  /** Срок (последняя date-ссылка строки) либо `null`. */
  due: string | null;
  /** Первая date-ссылка строки либо `null`. */
  period_from: string | null;
  /** Последняя date-ссылка строки либо `null`. */
  period_to: string | null;
  /** Владелец комментария-источника строки — адрес «Открыть источник». */
  owner_type: CommentOwnerKind;
  owner_id: string;
  /** Худшее состояние владельца и субъектов строки (см. `TaskSubjectState`). */
  subject_state: TaskSubjectState;
}

/**
 * Блок «Открытые дела» карточки мысли (0.16.1, задача f34066e1, операция
 * 22f1ea95): незакрытые задачи, где мысль — субъект строки (`[[#uuid]]`).
 *
 * Бюджет: `items` — не больше {@link THOUGHT_META_TASKS_LIMIT} записей,
 * `total` считает все подходящие строки. `truncated: true` — в карточке не всё,
 * остальное агент добирает `etn.ops { action: "tasks.list", params: { thought_id,
 * scope: "open" } }`.
 */
export interface ThoughtOpenTasksMeta {
  /** Всего незакрытых задач субъекта (без учёта лимита карточки). */
  total: number;
  /** Сколько записей реально в `items`. */
  shown: number;
  /** `true` — подходящих строк больше, чем в `items`. */
  truncated: boolean;
  items: ThoughtOpenTaskItem[];
}

/**
 * Одно напоминание запросившего в `meta.reminders` карточки мысли (0.16.1,
 * задача f34066e1, операция 22f1ea95). Напоминания персональны: в блоке только
 * напоминания владельца ключа о субъекте карточки.
 */
export interface ThoughtReminderItem {
  id: string;
  kind: ReminderKind;
  /** Ближайшее видимое вхождение (ленивое вычисление) либо `null`. */
  next_at: string | null;
  /** Состояние субъекта напоминания: `inactive` — неактуальная мысль. */
  subject_state: 'active' | 'inactive';
}

/**
 * Блок `meta.reminders` карточки мысли (0.16.1, задача f34066e1, операция
 * 22f1ea95): напоминания запросившего о субъекте. Бюджет — не больше
 * {@link THOUGHT_META_REMINDERS_LIMIT} записей, полный список —
 * `etn.ops { action: "reminders.list" }`.
 */
export interface ThoughtRemindersMeta {
  /** Всего видимых напоминаний субъекта у запросившего. */
  total: number;
  /** Сколько записей реально в `items`. */
  shown: number;
  /** `true` — подходящих напоминаний больше, чем в `items`. */
  truncated: boolean;
  items: ThoughtReminderItem[];
}

/** «Сигналы полноты» мысли для MCP-чтения (task N2, docs/05-mcp-server.md
 * §3): счётчики соседних сущностей и превью постоянного комментария. */
export interface ThoughtMeta {
  /** Активные связи, входящие в мысль. */
  parents_count: number;
  /** Активные связи, исходящие из мысли. */
  children_count: number;
  /** Вложения мысли (url + file). */
  attachments_count: number;
  /** Хронологические комментарии мысли. */
  chrono_count: number;
  /**
   * Сколько ссылок через свойства-связи с `blocks_target_deletion` (плюс
   * legacy-значения) БЛОКИРУЮТ удаление этой мысли — «количество блокировок
   * удаления» (задача cfc55b01). Поле blocking-only: НЕ путать с «Использованием»
   * (`etn.thoughts.usage`, где после c0a2a2e6 видны ВСЕ рёбра свойств-связей) и
   * с `link_stats` (все активные связи по типам).
   */
  deletion_blocks: number;
  /**
   * Постоянный комментарий (ровно один на мысль) с обрезкой больших
   * текстов: `body_md` — первые {@link COMMENT_PREVIEW_CHARS}
   * символов; `chars_total` — полная длина, `truncated` — обрезан ли текст.
   * `null`, когда постоянного комментария нет.
   */
  permanent: PermanentCommentPreview | null;
  /**
   * Профиль влияния мысли (0.7.2, 0.8.3): счётчики активных связей по
   * `(link_type_id, direction)`, каждый с обоими именами типа связи. Отвечает
   * на «от чего зависит / на что влияет» одним вызовом, без обхода соседей и
   * без обращения к справочнику типов.
   */
  link_stats: LinkStats;
  /**
   * Эффективный набор отборов для мысли (задача c1fa71d4, 0.7.3, операция
   * cb8d8e43): имя, описание и тип-владелец каждого доступного отбора.
   * `definition` намеренно опущен — агенту нужен смысл, а не внутренности.
   * Пустой массив — у типа мысли нет отборов. Порядок — от корня к типу
   * мысли, внутри уровня по `position` (требование eaca1253).
   */
  views: ThoughtMetaView[];
  /**
   * «Открытые дела» (0.16.1, задача f34066e1, операция 22f1ea95) — только по
   * флагу `include_task_meta` (по умолчанию блок отсутствует: карточка не
   * платит за задачи, если агент их не спрашивал).
   */
  open_tasks?: ThoughtOpenTasksMeta;
  /**
   * Напоминания запросившего о субъекте — только по флагу
   * `include_task_meta` (см. {@link ThoughtRemindersMeta}).
   */
  reminders?: ThoughtRemindersMeta;
}

/**
 * Одна запись `meta.views` в карточках мысли (задача c1fa71d4, операция
 * cb8d8e43). Агент видит, какие отборы доступны мысли этого типа, и дёргает
 * `etn.views.run { view_name }` — без поиска id и знания о цепочке типов.
 */
export interface ThoughtMetaView {
  /** Id отбора (для отладки и прямой адресации при исполнении). */
  id: string;
  /** Видимое имя — используется как `view_name` в `etn.views.run`. */
  name: string;
  /** Нормализованное имя (`trim + lowercase`) — фактический ключ сравнения. */
  name_key: string;
  /** Описание отбора; `null`, если его нет. */
  description: string | null;
  /** Id типа мысли или мысли-владельца, на котором отбор определён. */
  defined_on: string;
  /** Владелец отбора: тип мысли или сама мысль (внетиповой, 0.14.1). */
  scope: ThoughtViewScope;
  /** `true` — отбор унаследован от типа-предка. */
  inherited: boolean;
  /** `true` — отбор открывается сам при переводе мысли в фокус. */
  is_default: boolean;
  /**
   * Собственная пометка «по умолчанию» строки владельца — без учёта
   * наследования и перекрытия внетиповым дефолтом мысли. Агент, решающий,
   * что произойдёт при переносе, обязан смотреть сюда: сервер снимает пометку
   * по собственной, а эффективный {@link is_default} бывает занулён
   * перекрытием (0.14.1).
   */
  own_default: boolean;
}

/** Превью постоянного комментария (task N2). */
export interface PermanentCommentPreview {
  /** Id комментария — адрес для `etn.comments.get` (полный текст). */
  id: string;
  /** Первые 2000 символов markdown-текста. */
  body_md: string;
  /** Сколько символов возвращено в `body_md`. */
  chars_returned: number;
  /** Полная длина тела комментария. */
  chars_total: number;
  /** True, когда текст обрезан (`chars_total > chars_returned`). */
  truncated: boolean;
  /** Для permanent совпадает с `created_at` (02-data-model.md §3.8). */
  valid_from: string;
  created_at: string;
  updated_at: string;
}

/**
 * Полный (без обрезки) постоянный комментарий — форма, которую MCP-фасад
 * `etn.thoughts.get` возвращает в `meta.permanent` (задача 3ea09a54
 * «Условная обрезка текстов в ответах MCP»): единственный случай, когда
 * постоянный комментарий мысли отдаётся целиком без метаданных `chars_*`/
 * `truncated`. В остальных местах (subgraph, structure, списки) —
 * {@link PermanentCommentPreview} по требованию «выборка сущностей →
 * превью».
 */
export interface PermanentCommentFull {
  /** Id комментария. */
  id: string;
  /** Полный markdown-текст без обрезки. */
  body_md: string;
  /** Для permanent совпадает с `created_at` (02-data-model.md §3.8). */
  valid_from: string;
  created_at: string;
  updated_at: string;
}

/**
 * Сигналы полноты мысли с полнотекстовым постоянным комментарием
 * (задача 3ea09a54) — форма `meta` для MCP-фасада `etn.thoughts.get`,
 * запрошенного через `fullPermanent: true`. В остальных местах
 * {@link ThoughtMeta.permanent} остаётся в preview-форме.
 */
export interface ThoughtMetaFull {
  parents_count: number;
  children_count: number;
  attachments_count: number;
  chrono_count: number;
  /**
   * Сколько ссылок через свойства-связи с `blocks_target_deletion` (плюс
   * legacy-значения) БЛОКИРУЮТ удаление этой мысли — «количество блокировок
   * удаления» (задача cfc55b01). Поле blocking-only: НЕ путать с «Использованием»
   * (`etn.thoughts.usage`, где после c0a2a2e6 видны ВСЕ рёбра свойств-связей) и
   * с `link_stats` (все активные связи по типам).
   */
  deletion_blocks: number;
  /** Полный текст постоянного комментария; `null`, когда его нет. */
  permanent: PermanentCommentFull | null;
  /**
   * Профиль влияния мысли (0.7.2, 0.8.3) — то же, что и
   * {@link ThoughtMeta.link_stats}: счётчики активных связей по
   * `(link_type_id, direction)`, каждый с именами типа связи. Формат общий у
   * обеих проекций meta — это семантика, а не оформление.
   */
  link_stats: LinkStats;
  /**
   * Эффективный набор отборов для мысли (задача c1fa71d4, 0.7.3, операция
   * cb8d8e43). Содержимое идентично {@link ThoughtMeta.views}.
   */
  views: ThoughtMetaView[];
  /** См. {@link ThoughtMeta.open_tasks}: только по флагу `include_task_meta`. */
  open_tasks?: ThoughtOpenTasksMeta;
  /** См. {@link ThoughtMeta.reminders}: только по флагу `include_task_meta`. */
  reminders?: ThoughtRemindersMeta;
}

/**
 * Запись `meta.views` компактной карточки мысли (0.17.2, требование 533ab1d9):
 * служебные поля строки отбора (`name_key`, `description`) в компактную
 * карточку не входят — имя уже видно в `name`, а описание отбора не нужно для
 * выбора `view_name`.
 */
export type ThoughtMetaCompactView = Omit<ThoughtMetaView, 'name_key' | 'description'>;

/**
 * Компактная форма `meta` карточки мысли MCP (0.17.2, требования 533ab1d9 и
 * 17ae1e97): счётчики направлений вместо `parents_count`/`children_count`,
 * без `link_stats` (профиль влияния остаётся в `view: "full"`) и без служебных
 * полей строк отборов. Остальные сигналы полноты (`attachments_count`,
 * `chrono_count`, `deletion_blocks`, `permanent`, `views`, блоки
 * `include_task_meta`) — те же, что у {@link ThoughtMeta}.
 */
export interface ThoughtMetaCompact {
  /** Живые рёбра, входящие в мысль (все типы, включая нетипизированные). */
  incoming_count: number;
  /** Живые рёбра, исходящие из мысли (все типы). */
  outgoing_count: number;
  /** Вложения мысли (url + file). */
  attachments_count: number;
  /** Хронологические комментарии мысли. */
  chrono_count: number;
  /** Сколько ссылок БЛОКИРУЮТ удаление мысли (см. {@link ThoughtMeta.deletion_blocks}). */
  deletion_blocks: number;
  /** Постоянный комментарий: полный текст в `get`, `null` — в `resolve`. */
  permanent: PermanentCommentPreview | PermanentCommentFull | null;
  /** Эффективный набор отборов без служебных полей строки. */
  views: ThoughtMetaCompactView[];
  /** См. {@link ThoughtMeta.open_tasks}: только по флагу `include_task_meta`. */
  open_tasks?: ThoughtOpenTasksMeta;
  /** См. {@link ThoughtMeta.reminders}: только по флагу `include_task_meta`. */
  reminders?: ThoughtRemindersMeta;
}

/**
 * Полнотекстовый постоянный комментарий мысли — форма, которую возвращает
 * `etn.thoughts.resolve` в `comment_preview` (задача 6d45ab37, P1-паритет MCP↔REST):
 * единственный случай пакетного чтения, когда постоянный комментарий мысли
 * отдаётся целиком без метаданных `chars_*`/`truncated`. В отличие от
 * `etn.thoughts.get.meta.permanent` (задача 3ea09a54), здесь форма одна —
 * `resolve` не выбирает между preview/full: единственный заход агента по
 * списку id должен вернуть полный текст, чтобы агенту не приходилось
 * отдельно ходить в `etn.comments.get` для каждой карточки.
 */
export interface PermanentCommentFullText {
  /** Id комментария. */
  id: string;
  /** Полный markdown-текст без обрезки. */
  body_md: string;
  /** Для permanent совпадает с `created_at` (02-data-model.md §3.8). */
  valid_from: string;
  created_at: string;
  updated_at: string;
}

/**
 * Превью постоянного комментария в форме `etn.thoughts.resolve` — то же, что
 * {@link PermanentCommentPreview}, но без `chars_*`/`truncated`: либо
 * полный текст (см. {@link PermanentCommentFullText}), либо `null`.
 *
 * Формальное наличие двух близких типов — следствие задачи 3ea09a54
 * «Условная обрезка текстов в ответах MCP»: preview-форма для выборок
 * сущностей, full-форма для одиночных точек входа. `resolve` ближе ко
 * второму — поэтому здесь `body_md` либо полный, либо отсутствует.
 */
export type ResolveCommentPreview = PermanentCommentFullText | null;

/**
 * «Карточка мысли» — единица ответа `etn.thoughts.resolve` (задача 6d45ab37,
 * P1-паритет MCP↔REST, спека 85b94925). Пакетное чтение по списку id
 * возвращает массив таких карточек с теми же полями, что и `etn.thoughts.get`,
 * плюс полнотекстовый постоянный комментарий в `comment_preview`.
 *
 * Семантически совпадает с плоской формой `etn.thoughts.get`: id/title/
 * synonyms/type/properties/meta/comment_preview, без обёрток. Тип, свойства
 * и meta берутся в той же форме, что и у `get` (`view` влияет только на
 * поля самой мысли — id/title/synonyms/... — и `type`, но не на `properties`
 * и `meta`).
 */
export interface ThoughtCard {
  /** Все поля {@link Thought} в выбранной проекции (`compact`/`full`). */
  id: string;
  title: string;
  type_id: string | null;
  icon: string | null;
  icon_kind: IconKind;
  icon_attachment_id: string | null;
  icon_color?: string | null;
  active: boolean;
  marked_for_deletion: boolean;
  fg_color: string | null;
  bg_color: string | null;
  font_bold: boolean | null;
  font_italic: boolean | null;
  font_underline: boolean | null;
  font_strike: boolean | null;
  synonyms: string[];
  version: number;
  /** ISO-8601 UTC. */
  created_at: string;
  updated_at: string;
  /**
   * Тип мысли в каталожной форме (см. {@link ThoughtTypeRef} в `./mcp.ts`):
   * id, name, AI-facing description. `null`, когда тип не назначен.
   */
  type: import('./mcp.js').ThoughtTypeRef | null;
  /** Свойства мысли в форме `etn.thoughts.get` (пометка `outside_type`
   *  для значений вне L21-цепочки; свойства-связи — счётчиком `count`,
   *  0.8.1). */
  properties: (
    | import('./thought-type.js').ResolvedPropertyValue
    | import('./thought-type.js').ResolvedLinkProperty
  )[];
  /**
   * «Сигналы полноты» (см. {@link ThoughtMeta}). В карточке resolve
   * `meta.permanent` всегда `null` (ошибка 29def270): текст постоянного
   * комментария едет ровно один раз, в `comment_preview`.
   */
  meta: ThoughtMeta;
  /** Полнотекстовый постоянный комментарий либо `null`. */
  comment_preview: ResolveCommentPreview;
}

/**
 * Результат `etn.thoughts.resolve` (задача 6d45ab37, спека 85b94925):
 * карточки найденных мыслей в порядке первого появления в запросе
 * (дубли в `thought_ids` схлопываются) плюс список id, которых в сети
 * нет. `missing[]` сохраняет порядок первого появления в запросе.
 */
export interface ResolveResult {
  /** Найденные мысли; порядок — по первому появлению id в `thought_ids`. */
  items: ThoughtCard[];
  /** Не найденные в сети id (порядок — по первому появлению в запросе). */
  missing: string[];
}
