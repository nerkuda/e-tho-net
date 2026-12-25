/**
 * ETN shared enumerations.
 *
 * All enums are declared as `as const` tuples together with a derived union
 * type, so the runtime values (used for validation on the server) and the
 * type-level unions can never drift apart. This file intentionally contains no
 * runtime logic — only value/type pairs.
 *
 * Source of truth: docs/02-data-model.md, docs/03-server-api.md,
 * docs/04-realtime.md, docs/11-settings-and-state.md.
 */

/** Roles a user may hold within a network (02-data-model.md §2.4). */
export const NETWORK_ROLES = ['owner', 'member'] as const;
export type NetworkRole = (typeof NETWORK_ROLES)[number];

/** Value types accepted by a {@link PropertyDefinition} (02-data-model.md §3.4).
 *  `url` (a web address or a file link) is stored in `value_text` like `text`.
 *  `link` (0.8.1) — свойство-связь: значение вычисляется из рёбер `links` и в
 *  `property_values` не хранится (ADR «свойство-связь — проекция ребра»).
 *  `thought_ref` (0.8.1) — legacy: упразднён ADR «вид значения thought_ref
 *  упраздняется», миграция 040 перевела все унаследованные свойства-ссылки в
 *  свойства-связи с материализацией рёбер. Запись свойства с этим видом
 *  значения отвергается рантайм-guard'ом (PROPERTY_VALUE_TYPES_WRITABLE);
 *  маркер оставлен в типах, чтобы юнит-тесты, упражняющие value-handling и
 *  резолв `value_thought_ref` (на изолированных тестовых БД), продолжали
 *  компилироваться и зеленели без каскадной переделки. Удаление маркера —
 *  задача a469f1b9 «Пересмотр правил сети и описаний типов после запуска
 *  модели связей».
 *  `cross_network_ref` (0.8.3, задача 7849008a, ADR ae8346d0) — кросс-сетевая
 *  ссылка: значение адресует мысль ДРУГОЙ сети по `n:<network_id>#<thought_id>`,
 *  хранится в `property_values.value_text` как скаляр; снапшот имени — в
 *  служебной неветвимой таблице `property_value_cross_refs`. Ссылка на
 *  собственную сеть запрещена, голый id без сети адресом не является.
 *  `publication` (0.11.1, задача f37b468d, требование 9ce84a2b) — ссылка на
 *  публикацию ТЕКУЩЕЙ сети: значение адресует `publications.id`, хранится в
 *  `property_values.value_text` как скаляр (single) или JSON-массив id
 *  (multiple) — по образцу `cross_network_ref`, отдельной колонки не вводим
 *  (прецедент ADR ae8346d0). Живое значение блокирует физическое удаление
 *  публикации (`countPublicationRefUsages`). */
export const PROPERTY_VALUE_TYPES = [
  'text',
  'date',
  'number',
  'bool',
  'url',
  'link',
  'thought_ref',
  'cross_network_ref',
  'publication',
] as const;
export type PropertyValueType = (typeof PROPERTY_VALUE_TYPES)[number];

/** Направление свойства-связи от владельца (0.8.1): `out` — владелец является
 *  источником ребра (свойство читается прямым именем `name_forward`), `in` —
 *  владелец является целью (обратным именем `name_reverse`). */
export const LINK_PROPERTY_DIRECTIONS = ['out', 'in'] as const;
export type LinkPropertyDirection = (typeof LINK_PROPERTY_DIRECTIONS)[number];

/** Сторона привязки свойства-связи (0.8.1, задача e1fbf304; требования
 *  b9562306 «Свойство-связь одно на тип связи; сторона задана привязкой»,
 *  115e44fa «Привязка со стороны назначения равноправна с привязкой
 *  источника»). Живёт в колонке `type_properties.side`: `source` — привязка
 *  к типу-источнику ребра (направление `out`), `target` — к типу-назначения
 *  (направление `in`). Для скалярных и структурных свойств-связей
 *  («Родители» / «Потомки») сторона `null` — направление у них атрибут
 *  реестровой строки `config.direction`, а не привязки. */
export const LINK_PROPERTY_SIDES = ['source', 'target'] as const;
export type LinkPropertySide = (typeof LINK_PROPERTY_SIDES)[number];

/** Kinds of comments an entity may own (02-data-model.md §3.8). */
export const COMMENT_KINDS = ['permanent', 'chronological'] as const;
export type CommentKind = (typeof COMMENT_KINDS)[number];

/** Kinds of attachments an entity may own (02-data-model.md §3.9). */
export const ATTACHMENT_KINDS = ['url', 'file'] as const;
export type AttachmentKind = (typeof ATTACHMENT_KINDS)[number];

/**
 * How a thought/type icon is represented (02-data-model.md §3.1).
 *
 * `icon` — значок иконочной библиотеки Lucide: поле `icon` хранит kebab-имя
 * из каталога {@link ICON_LIBRARY_NAMES} (ADR 2b655b29).
 */
export const ICON_KINDS = ['emoji', 'image', 'icon'] as const;
export type IconKind = (typeof ICON_KINDS)[number];

/** Visual style of a link line (02-data-model.md §3.7). */
export const LINK_STYLES = ['solid', 'dashed', 'dotted'] as const;
export type LinkStyle = (typeof LINK_STYLES)[number];

/** audit_log.category values (02-data-model.md §2.6, 06-auth.md §8). */
export const AUDIT_CATEGORIES = [
  'auth',
  'user',
  'network',
  'membership',
  'data',
  'system',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

/**
 * Scopes for full-text search.
 *
 * NOTE: 03-server-api.md §12 lists `scope=thoughts|links|chronology|all` while
 * 05-mcp-server.md §4.1 and the A4 task spec use the more granular
 * `names|texts|links|chronology|all`. The granular form is used here as the
 * single shared contract; the REST layer maps the legacy `thoughts` value.
 */
export const SEARCH_SCOPES = ['names', 'texts', 'links', 'chronology', 'all'] as const;
export type SearchScope = (typeof SEARCH_SCOPES)[number];

/** Concrete search result groups (`SearchScope` without the `all` aggregate). */
export const SEARCH_GROUPS = ['names', 'texts', 'links', 'chronology'] as const;
export type SearchGroup = (typeof SEARCH_GROUPS)[number];

/**
 * How a duplicate candidate matched the query, in descending priority order
 * (`GET /thoughts/duplicates`, задача 120385ba).
 */
export const DUPLICATE_MATCH_KINDS = ['title', 'synonym', 'partial'] as const;
export type DuplicateMatchKind = (typeof DUPLICATE_MATCH_KINDS)[number];

/** Направление зоны фокуса на карте мыслей (02-data-model.md §3.10.3).
 *  `both` — расширение только MCP (0.7.2): одно чтение отдаёт и входящих, и
 *  исходящих соседей, у каждой записи своё `direction: "in"|"out"`. REST
 *  принимает только исходную тройку parents/children/siblings — иное значение
 *  отвергает контракт (422 VALIDATION_ERROR, ошибка 791f14a9). Домен `both` не
 *  поддерживает: `getNeighbors` / `buildNeighborsQuery` неизвестное значение
 *  относят к ветке `siblings`, поэтому `both` обрабатывает фасад — разводит
 *  его на parents/children и читает направления по отдельности. */
export const FOCUS_DIRS = ['parents', 'children', 'siblings', 'both'] as const;
export type FocusDir = (typeof FOCUS_DIRS)[number];

/** Sort strategies for a focus zone (02-data-model.md §3.10.3). */
export const SORT_KINDS = ['manual', 'alpha', 'created', 'viewed'] as const;
export type SortKind = (typeof SORT_KINDS)[number];

/** Sort order (02-data-model.md §3.10.3). */
export const SORT_ORDERS = ['asc', 'desc'] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

/**
 * Sort kinds available to the structures query (03-server-api.md §6.10).
 * `manual` has no global meaning outside a focus zone, so it is not
 * accepted; `updated` («по дате изменения», `thoughts.updated_at`)
 * добавлен в 0.8.2 (ошибка 4dd14aa3).
 */
export const STRUCTURE_SORTS = ['alpha', 'created', 'viewed', 'updated'] as const;
export type StructureSort = (typeof STRUCTURE_SORTS)[number];

/**
 * Канон операторов ПЛОСКОГО условия по свойству (задача 40c76144,
 * требование 00eb824b). Единственный источник: из него берутся wire-enum
 * REST `properties[].op` ({@link STRUCTURE_PROPERTY_OPS}), zod-контракт
 * `etn.thoughts.query { properties[].operator }` и справка `etn.guide` —
 * паритет держит сторож `server/tests/guard-flat-property-operators.test.ts`.
 *
 * Enum описывает ФОРМУ входа, а не применимость к природе свойства:
 * допустимость по `value_type` проверяет исполнитель — гейт
 * `OPS_BY_VALUE_TYPE` (`server/src/domain/query-service.ts`), таблица
 * требования 00eb824b. Так одинаково невалидная пара «оператор × тип»
 * даёт `VALIDATION_ERROR` на обоих фасадах.
 *
 * `is_empty` / `not_empty` — наличие значения: `is_empty` — значения нет
 * (нет строки в `property_values` с непустой колонкой; у свойства-связи —
 * нет живого ребра `links_v`), `not_empty` — есть. `value` для пары не
 * требуется (переданное любой формы игнорируется). Для `bool`
 * пара запрещена — тот же смысл дают `eq true` / `eq false` (требование
 * 9bdddad6).
 *
 * `in` / `not_in` принимают непустой массив значений (OR внутри списка);
 * пустой массив — `VALIDATION_ERROR` (не молчаливое «нечего исключать»).
 *
 * `any_of` / `all_of` / `none_of` (задача 7849008a, требование 586ebe81) —
 * операторы для наборов значений (multiple-свойства и кросс-сетевые ссылки):
 * `any_of` — значение содержит хотя бы один из перечисленных элементов;
 * `all_of` — значение содержит все перечисленные; `none_of` — значение не
 * содержит ни одного. Семантика пересечения множеств, без учёта порядка и
 * дубликатов.
 */
export const FLAT_PROPERTY_OPS = [
  'eq',
  'ne',
  'contains',
  'gt',
  'gte',
  'lt',
  'lte',
  'in',
  'not_in',
  'is_empty',
  'not_empty',
  'any_of',
  'all_of',
  'none_of',
] as const;
export type FlatPropertyOp = (typeof FLAT_PROPERTY_OPS)[number];

/**
 * Форма `value` оператора `contains` (ошибка 9420a34c): только строка.
 * Массив, объект, `null` и число отвергаются `VALIDATION_ERROR` с одинаковыми
 * кодом и `details` на обоих фасадах — MCP `etn.thoughts.query` (refine
 * контракта `server/src/contracts.ts`) и REST `POST /thoughts/query`
 * (`parsePropertyCondition`, `server/src/domain/structure-service.ts`).
 * Движок (`query-service.ts`) повторяет проверку второй линией.
 *
 * До исправления массив молча stringify-ился (`String(['al','pha'])` →
 * `"al,pha"`), и отбор давал пустой результат; `['alpha']` проходил случайно.
 * Presence-операторы (`is_empty`/`not_empty`) правило не затрагивает: они
 * по-прежнему игнорируют `value` любой формы.
 */
export const FLAT_PROPERTY_CONTAINS_VALUE_MESSAGE =
  "For the contains operation, value must be a string.";
/** Детали ошибки формы `value` у `contains` — одни для MCP и REST. */
export const FLAT_PROPERTY_CONTAINS_VALUE_DETAILS = {
  field: 'value',
  operator: 'contains',
  expected: 'string',
} as const;

/**
 * Wire-enum `op` плоского условия REST `POST /thoughts/query`
 * (03-server-api.md §6.10) — ровно {@link FLAT_PROPERTY_OPS}. История:
 * до 0.14.1 здесь не было `gte`/`lte`, из-за чего REST отвергал сравнения,
 * разрешённые спекой 00eb824b для number/date (ошибка 40c76144).
 */
export const STRUCTURE_PROPERTY_OPS = FLAT_PROPERTY_OPS;
export type StructurePropertyOp = FlatPropertyOp;

/**
 * Where the structures `keywords` mini-syntax searches (03-server-api.md
 * §6.10): thought title, synonyms, the permanent comment and/or the thought's
 * diary records (chronological comments). An absent or empty `keyword_scope`
 * defaults to `['title', 'synonyms']` — the original behaviour before the
 * comment scope existed.
 *
 * `diary` (0.13.1, ошибка 2bc251de, требование 0882f8d5 «Найти слова») —
 * дневниковые записи мысли: мысль соответствует, если её хронологическая запись
 * содержит слова (тело или заголовок записи). Области объединяются по ИЛИ;
 * ни одной отмеченной области в листе AST — условие отключено.
 */
export const STRUCTURE_KEYWORD_SCOPES = ['title', 'synonyms', 'comment', 'diary'] as const;
export type StructureKeywordScope = (typeof STRUCTURE_KEYWORD_SCOPES)[number];

/**
 * Формат тела записи в строке хроники (`POST /chronicle/query`,
 * `etn.chronicle.query`; ошибки 50a94510, 35e1319a): `md` — только `body_md`,
 * `html` — только `body_html`, `both` — оба поля. MCP-инструмент допускает
 * `md`/`html` (дефолт `md` — агенту нужен markdown), REST — все три (дефолт
 * `html` — ровно прежний состав ответа: клиент читает `body_html`). Один
 * закрытый словарь для контракта MCP и доменного парсера тела запроса.
 */
export const CHRONICLE_BODY_FORMATS = ['md', 'html', 'both'] as const;
export type ChronicleBodyFormat = (typeof CHRONICLE_BODY_FORMATS)[number];

/**
 * Форматы тела, предлагаемые агенту (`etn.chronicle.query`, ошибка 50a94510):
 * агент выбирает ОДНО представление, `both` — только REST-совместимость.
 */
export const MCP_CHRONICLE_BODY_FORMATS = ['md', 'html'] as const;
export type McpChronicleBodyFormat = (typeof MCP_CHRONICLE_BODY_FORMATS)[number];

/** Who receives a real-time event (04-realtime.md §3, 11-settings-and-state.md §4). */
export const REALTIME_AUDIENCES = ['network', 'user'] as const;
export type RealtimeAudience = (typeof REALTIME_AUDIENCES)[number];

/** Polymorphic owner of a {@link PropertyValue} (02-data-model.md §3.5). */
export const PROPERTY_OWNER_TYPES = ['thought', 'link'] as const;
export type PropertyOwnerType = (typeof PROPERTY_OWNER_TYPES)[number];

/** Polymorphic owner of a {@link Comment} (02-data-model.md §3.8). */
export const COMMENT_OWNER_TYPES = ['thought', 'link'] as const;
export type CommentOwnerType = (typeof COMMENT_OWNER_TYPES)[number];

/**
 * Which workspace view a named saved filter belongs to (03-server-api.md §18).
 * `events` (0.13.3, задача c0c7b834) — личные отборы ленты «События»:
 * определение — AST профиля `events` без сортировки.
 * `timelapse` (0.18.1, задача 9a50e758) — личные именованные отборы мыслей
 * таймлапса: определение — AST профиля `thoughts` без сортировки.
 */
export const SAVED_FILTER_VIEWS = ['structures', 'chronicle', 'events', 'timelapse'] as const;
export type SavedFilterView = (typeof SAVED_FILTER_VIEWS)[number];

/**
 * How link targets of a chronicle row are matched against the selected
 * thoughts (03-server-api.md §20): `sources` — the thought is link.source,
 * `targets` — link.target, `both` — either endpoint.
 */
export const CHRONICLE_LINK_SCOPES = ['sources', 'targets', 'both'] as const;
export type ChronicleLinkScope = (typeof CHRONICLE_LINK_SCOPES)[number];

/** Polymorphic owner of an {@link Attachment} (02-data-model.md §3.9).
 *  `publication` (0.11.1, задача f37b468d, ADR 73cfcf64) — обложка публикации:
 *  строка-вложение с тем же физическим файлом, что и исходное вложение мысли;
 *  модель «один владелец на строку» не меняется. */
export const ATTACHMENT_OWNER_TYPES = ['thought', 'link', 'publication'] as const;
export type AttachmentOwnerType = (typeof ATTACHMENT_OWNER_TYPES)[number];

/** Polymorphic owner of a {@link PropertyDefinition} — always a type (02-data-model.md §3.4). */
export const TYPE_OWNER_TYPES = ['thought_type', 'link_type'] as const;
export type TypeOwnerType = (typeof TYPE_OWNER_TYPES)[number];

/** Polymorphic owner of an embedding row, reserved for future use (02-data-model.md §3.12). */
export const EMBEDDING_OWNER_TYPES = ['thought', 'link', 'comment'] as const;
export type EmbeddingOwnerType = (typeof EMBEDDING_OWNER_TYPES)[number];

/** Presence state reported over real-time. Optional for MVP (04-realtime.md §4.7). */
export const PRESENCE_STATES = ['joined', 'left', 'focus_changed'] as const;
export type PresenceState = (typeof PRESENCE_STATES)[number];

/** Lifecycle status of an asynchronous export job (03-server-api.md §14). */
export const JOB_STATUSES = ['pending', 'running', 'done', 'failed'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

/** Output formats accepted by the export endpoint (03-server-api.md §14, phase P). */
export const EXPORT_FORMATS = ['markdown', 'pdf', 'html', 'etnx'] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/**
 * Response projection for MCP read tools (task O12, docs/05-mcp-server.md
 * §4.1). `compact` drops purely visual and service fields the agent never
 * consumes (text/background colours, font-style flags, icon attachment
 * id, link-style overrides) — the token saving is most visible on
 * `etn.thoughts.subgraph` responses with hundreds of nodes. `full` is the
 * legacy response shape; it is the safe fallback for callers that do not
 * yet know about the projection.
 */
export const MCP_VIEW_MODES = ['compact', 'full'] as const;
export type McpViewMode = (typeof MCP_VIEW_MODES)[number];
