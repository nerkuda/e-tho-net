/**
 * Network (мыслесеть) registry and membership types.
 *
 * Field names mirror docs/02-data-model.md §2.3–2.4 and the REST contract in
 * docs/03-server-api.md §5. Booleans represent semantic 0/1 INTEGER columns.
 */

import type { NetworkRole } from '../enums.js';
import type { TypeRoles } from '../constants.js';

/**
 * Free-form markdown fields curated by the owner to make a network
 * self-describing for AI agents (task O5, docs/02-data-model.md §2.3,
 * docs/05-mcp-server.md §3):
 *
 * - `description` — 1–2 paragraph summary of the network's purpose.
 * - `when_to_use` — when to route a request to this network (per-use-case
 *   hints, often pointing at `conventions` / `examples` / `structure`).
 * - `conventions` — writing rules: chronicle format, active-flag usage,
 *   naming, links to types/templates.
 * - `examples` — worked good/bad records.
 *
 * Rendered on the server through `@etn/markdown`; the UI uses the same live
 * preview widget as for thought comments.
 */
export interface NetworkSelfDescription {
  description: string | null;
  when_to_use: string | null;
  conventions: string | null;
  examples: string | null;
}

/** Registry row of a network (02-data-model.md §2.3). */
export interface Network extends NetworkSelfDescription {
  id: string;
  display_name: string;
  owner_id: string;
  /**
   * Per-network type-role dictionary (task ba024a45 / 0.7.2, ADR 46d17a91).
   * Each entry maps a {@link KnownTypeRole} role to the id of a thought type
   * in `networks/<id>/data.db` that fills that role. `null` means the role
   * is unset; an absent key is treated the same as `null` at read time.
   *
   * The 0.7.2 contract recognises two roles:
   *  * `table_of_contents` — the type whose active thoughts form the network's
   *    table of contents (`etn.networks.structure` returns their rows).
   *    Replaces the legacy `node_section_type_id` column.
   *  * `instructions` — the type whose active thoughts are exposed as
   *    step-by-step instructions for AI agents (`etn.instructions`).
   *
   * Cross-DB references — no SQL FK is possible. A stale id is tolerated but
   * the referenced type becomes un-deletable while any network points at it
   * (the deletion guard checks both roles).
   */
  type_roles: TypeRoles;
  /**
   * Первый день недели сети (ISO: 1 = понедельник … 7 = воскресенье) —
   * настройка сети, общая для календарных виджетов и календарных токенов
   * отбора (`$weekStart`/`$weekEnd`), требование 1b77decd / версия 0.13.1.
   * При создании сети берётся из настроек ОС сервера
   * ({@link defaultFirstDayOfWeek}), для ранее созданных сетей — понедельник.
   */
  first_day_of_week: number;
  /**
   * Язык сети (ADR daab6ac4 §2, задача f99f0542): `null` — «использовать язык
   * сервера», строка — конкретный тег BCP-47, зафиксированный за сетью и не
   * меняющийся при смене языка сервера. Меняет владелец сети.
   */
  language: string | null;
  created_at: string;
  updated_at: string;
}

/** Input for `POST /networks` (03-server-api.md §5.2). */
export interface CreateNetworkInput {
  display_name: string;
  description?: string | null;
  /**
   * Initial type-role dictionary. On creation `type_roles` is usually empty
   * — the network has no thought types yet; the owner fills it later via
   * `PATCH /networks/{id}`. Optional: omitting the field (or passing `{}`)
   * is equivalent.
   */
  type_roles?: TypeRoles;
}

/**
 * Input for `PATCH /networks/{id}` (03-server-api.md §5.3, task O5).
 *
 * Markdown fields are null-clearable: pass `null` (or `''`) to wipe.
 *
 * `type_roles` semantics (task ba024a45):
 *  * `undefined` — the field is absent; existing roles are preserved.
 *  * `{}` — every role is cleared (the network stops advertising structure
 *    and instructions).
 *  * `{ 'table_of_contents': '<id>' | null, 'instructions': '<id>' | null, … }`
 *    — partial merge: only the listed keys change, the rest stay as-is.
 *  * An unknown key — `VALIDATION_ERROR` (rejected at the route layer).
 */
export interface UpdateNetworkInput {
  display_name?: string;
  description?: string | null;
  when_to_use?: string | null;
  conventions?: string | null;
  examples?: string | null;
  type_roles?: TypeRoles;
  /**
   * Первый день недели сети (ISO 1=пн … 7=вс). `undefined` — сохранить
   * текущий; вне диапазона 1..7 — `VALIDATION_ERROR`. См. {@link Network}.
   */
  first_day_of_week?: number;
  /**
   * Язык сети (ADR daab6ac4 §2): `undefined` — сохранить текущий; `null` —
   * «использовать язык сервера»; строка — конкретный тег BCP-47 (канонизируется
   * сервером). Некорректный тег — `VALIDATION_ERROR`. Меняет владелец сети
   * (или администратор сервера).
   */
  language?: string | null;
  /**
   * HOME сети — мысль-вход, на которую ставятся системные признаки
   * `is_root`/`is_protected` (требование 7de2f3e0, задача 1013b281, 0.17.2):
   * `undefined` — не менять; id — назначить HOME этой сети. Прежняя HOME
   * теряет оба признака, новая получает их в одной транзакции; в сети всегда
   * ровно одна HOME. Мысль обязана существовать в основе сети, быть активной
   * и не помеченной на удаление — иначе `NOT_FOUND`/`VALIDATION_ERROR`.
   * Повторное назначение той же мысли — no-op. `null` не принимается: сеть без
   * HOME — аномалия, а не настройка. Меняет владелец сети (или администратор).
   */
  home_thought_id?: string;
}

/**
 * Первый день недели по настройкам ОС/локали сервера (ISO 1=пн … 7=вс).
 * Используется как значение по умолчанию при создании сети (требование
 * «Первый день недели — настройка сети» 1b77decd). Локаль берётся из
 * `Intl`; если движок не отдаёт `weekInfo` (нет данных о локали), возвращается
 * понедельник (1) — конвенция ISO 8601 и историческое поведение ETN.
 */
export function defaultFirstDayOfWeek(locale?: string): number {
  try {
    const resolved = locale ?? Intl.DateTimeFormat().resolvedOptions().locale;
    const info = (new Intl.Locale(resolved) as { weekInfo?: { firstDay?: number } }).weekInfo;
    const first = info?.firstDay;
    if (typeof first === 'number' && first >= 1 && first <= 7) return first;
  } catch {
    // Игнорируем: недоступная локаль не должна ломать создание сети.
  }
  return 1;
}

/** Membership row (02-data-model.md §2.4). */
export interface NetworkMember {
  network_id: string;
  user_id: string;
  role: NetworkRole;
  added_at: string;
  /** User id of the member who performed the add. */
  added_by: string;
  /**
   * Display fields joined from `users` by `GET /networks/{id}/members`
   * (сервер отдаёт их с самого начала, тип отставал). Необязательны: старые
   * ответы и тестовые фикстуры могут их не нести. Нужны клиенту для показа
   * имён участников (держатель захвата, списки авторства) не-администратору,
   * у которого нет доступа к `GET /admin/users`.
   */
  username?: string;
  display_name?: string | null;
}

/** Lightweight user reference used inside list responses. */
export interface UserRef {
  id: string;
  display_name: string | null;
}

/**
 * Item of `GET /networks` (03-server-api.md §5.1, task O5).
 *
 * `description` and `when_to_use` are returned in full — they are the two
 * short fields an agent reads when picking which network to use. `conventions`
 * and `examples` are intentionally NOT included here to keep the list
 * compact when many networks are visible; fetch them per-network on demand.
 */
export interface NetworkListItem {
  id: string;
  display_name: string;
  owner: UserRef;
  role: NetworkRole;
  members_count: number;
  /** Last focus thought id recorded by this client (L4), or null. */
  my_focus_thought_id: string | null;
  /** Free-form purpose (1–2 paragraphs). Always returned. */
  description: string | null;
  /** Routing hints: when to reach for this network. Always returned. */
  when_to_use: string | null;
  /**
   * True when the network declares a `table_of_contents` role — i.e. it has
   * a machine-readable structure (use `etn.networks.structure` to read it).
   * Derived: `Boolean(type_roles.table_of_contents)`.
   */
  has_structure: boolean;
  /**
   * Первый день недели сети (ISO 1=пн … 7=вс) — настройка, управляющая
   * семантикой `$weekStart`/`$weekEnd` в отборах (задача 8eaeba9a, 0.13.1).
   * То же значение, что у `GET /networks/:id` (`networkDto`), — единый источник.
   */
  first_day_of_week: number;
  /**
   * Язык сети (ADR daab6ac4 §2): `null` — «использовать язык сервера», иначе
   * конкретный тег. То же значение, что у `GET /networks/:id`, — единый
   * источник для списка сетей и управления сетью.
   */
  language: string | null;
}

/** Input for `POST /networks/{id}/members` (03-server-api.md §5.3). */
export interface AddMemberInput {
  user_id: string;
}

/** Input for `PATCH /networks/{id}/members/{uid}` — ownership transfer (03-server-api.md §5.3). */
export interface UpdateMemberInput {
  role: NetworkRole;
}

/**
 * Минимальная карточка сети в кросс-сетевых ответах (задача eb1a3f43,
 * требование c98d5d19 «Веерный режим поиска и выборки: network_ids»):
 * `id` + `display_name`. Агент резолвит расширенные поля
 * (`description`/`when_to_use`/…) через `etn.networks.list`.
 */
export interface NetworkRef {
  id: string;
  display_name: string;
}

/**
 * Справочник сетей в кросс-сетевом ответе: одна запись на каждую сеть, в
 * которой вызывающему ключу доступны результаты. Сети, к которым нет
 * доступа, не попадают ни в выдачу, ни в справочник. Агент видит
 * `id`/`display_name` без обращения к `etn.networks.list`.
 */
export type NetworksCatalog = NetworkRef[];
