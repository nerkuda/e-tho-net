/**
 * Structured thought query (`etn.thoughts.query`, task N1, docs/05-mcp-server.md
 * §4.1). A criteria-based list — unlike `SearchRequest` there is no mandatory
 * text query: filters combine with AND, and the result carries the subtree
 * depth of every hit.
 */

import type { FlatPropertyOp, LinkPropertyDirection } from '../enums.js';
import type { LinkTypeFilterInput } from './link.js';
import type { NetworksCatalog } from './network.js';
import type { CrossNetworkTruncationReason } from './search.js';

/** Актуальность мысли в выборке: `'true'` — только активные, `'false'` —
 * только неактивные, `'any'` — без фильтра. */
export type ThoughtQueryActive = 'true' | 'false' | 'any';

/** Пометка на удаление в выборке (S13): `'true'` — только помеченные,
 * `'false'` (default) — только непомеченные, `'any'` — без фильтра. */
export type ThoughtQueryTrashed = 'true' | 'false' | 'any';

/**
 * Оператор условия по значению свойства — канон плоской формы
 * ({@link FlatPropertyOp}, задача 40c76144): `in`/`not_in`/`is_empty`/
 * `not_empty` добавлены к MCP-плоской форме для паритета с REST и AST.
 *
 * `any_of`/`all_of`/`none_of` (задача 20effcbd, 0.8.1) — операторы для
 * наборов значений: свойство-связь (`value_type: 'link'`, набор целей рёбер)
 * и обычные множественные свойства (`config.multiple` — `url`).
 * `value` для них — непустой массив id/строк (см. {@link PropertyQueryCondition.value}):
 *   * `any_of` — набор пересекается с перечисленными значениями (хотя бы одно);
 *   * `all_of` — набор содержит все перечисленные значения;
 *   * `none_of` — набор не содержит ни одного из перечисленных.
 */
export type PropertyQueryOperator = FlatPropertyOp;

/**
 * Техническая сторона свойства-связи в плоском условии отбора (требование
 * 39e75e8f): `out` — владелец является источником ребра, `in` — целью.
 *
 * `both` — ВНУТРЕННИЙ результат резолва имени: симметричное имя свойства без
 * `direction` адресует обе стороны (union целей), а не одну. Wire-схема MCP
 * принимает только `out`/`in`; значение `both` в запрос агента не входит.
 */
export type PropertyQueryConditionDirection = LinkPropertyDirection | 'both';

/** Одно условие по значению свойства мысли (AND-группа). */
export interface PropertyQueryCondition {
  /** Registry `property_id` (0.6.5 — справочник `properties`). Один и тот же
   *  id адресует свойство на любых типах владельца, у которых оно подключено.
   *  Взаимоисключающе с `property` (задача d5ab1630 — именованная адресация
   *  в фильтрах MCP). */
  property_id?: string;
  /** Имя свойства из реестра (0.6.5). MCP-фасад резолвит в `property_id` —
   *  `NOT_FOUND` если такого имени нет (ошибки 090d0242/f4580fff, 0.12.1: код
   *  выровнен по конвенции резолва имён реестровых сущностей — как у `type`
   *  и `resolvePropertyIdByName`; ранее асимметрично `VALIDATION_ERROR`),
   *  `VALIDATION_ERROR` с `details.candidates` при неоднозначности
   *  (теоретически невозможно — ключ уникален в пределах сети).
   *  Взаимоисключающе с `property_id`. Условие обязано задать `property_id`
   *  или `property`; иначе — `VALIDATION_ERROR` (не молчаливый сброс). */
  property?: string;
  /**
   * Техническая сторона свойства-связи (`out`/`in`). Без неё имя разрешается
   * по паре имён: прямое имя — сторона источника, обратное — назначения;
   * симметричное имя — обе стороны. `direction` обязателен только при
   * совпадении имён РАЗНЫХ свойств; ошибка `VALIDATION_ERROR` с
   * `details.candidates` — только тогда.
   */
  direction?: PropertyQueryConditionDirection;
  operator: PropertyQueryOperator;
  /**
   * Значение для сравнения. Колонка хранения (`value_text` / `value_date` /
   * `value_number` / `value_bool`) выбирается по
   * `value_type` адресуемого свойства, а не по runtime-типу значения —
   * подробности см. в `query-service.ts`.
   *
   * Для свойства-связи (`value_type: 'link'`, задача 20effcbd): `eq`/`ne` со
   * строкой — id конкретной цели («связь с конкретной целью»); `eq`/`ne` с
   * boolean — наличие/отсутствие живого ребра этого типа независимо от цели
   * («связь такого типа есть либо отсутствует»). Для `any_of`/`all_of`/`none_of`
   * (свойство-связь и `config.multiple` `url`) — непустой массив
   * id/строк.
   *
   * Необязательно для `is_empty`/`not_empty` (наличие значения, задача
   * 40c76144): переданное значение движок игнорирует. Для остальных
   * операторов обязательно; отсутствие — `VALIDATION_ERROR` на границе
   * контракта (MCP) либо при исполнении (REST).
   */
  value?: string | number | boolean | string[];
}

/** Сортировка результата. */
export type ThoughtQuerySort = 'title' | 'created_at' | 'updated_at';

/** Направление сортировки. */
export type ThoughtQueryOrder = 'asc' | 'desc';

/** Параметры структурной выборки мыслей. */
export interface ThoughtQueryRequest {
  /** Ограничить выборку подчинёнными этой мысли (направленный обход вниз). */
  in_subtree_of?: string;
  /** Максимальная глубина обхода (по умолчанию TRAVERSAL_DEFAULTS.MAX_DEPTH). */
  max_depth?: number;
  /** Фильтр по типам мыслей — registry `type_id`. Взаимоисключающе с `type`
   *  (задача d5ab1630 — именованная адресация в фильтрах MCP). */
  type_id?: string[];
  /** Фильтр по типам мыслей — имена типов. MCP-фасад резолвит каждый элемент
   *  в `type_id` через реестр (case-insensitive, `name_key`); `NOT_FOUND`,
   *  `VALIDATION_ERROR` с `details.candidates` при неоднозначности. Семанически
   *  эквивалентно `type_id` (запрос по-прежнему захватывает поддерево
   *  адресованного типа через L21). Взаимоисключающе с `type_id`. */
  type?: string[];
  /** Актуальность (по умолчанию `'true'` — только активные). */
  active?: ThoughtQueryActive;
  /**
   * Пометка на удаление (S13): `'true'` — только помеченные, `'false'`
   * (default) — только непомеченные, `'any'` — без фильтра. Независим от `active`.
   */
  trashed?: ThoughtQueryTrashed;
  /** Необязательный текстовый фильтр по названию и синонимам (LIKE). */
  keywords?: string;
  /** Условия по значениям свойств (AND). */
  properties?: PropertyQueryCondition[];
  /** ISO-8601: только мысли, созданные не раньше этого момента. */
  created_after?: string;
  /** ISO-8601: только мысли, созданные не позже этого момента. */
  created_before?: string;
  /** ISO-8601: только мысли, изменённые не раньше этого момента. */
  updated_after?: string;
  /** ISO-8601: только мысли, изменённые не позже этого момента. */
  updated_before?: string;
  /**
   * Автор мысли — id пользователя, создавшего строку (`created_by`;
   * задача 59119797 «Фильтры Автор/Редактор»). Отсутствует/пустая строка —
   * фильтр не применяется.
   */
  author_id?: string;
  /**
   * Последний редактор мысли — id пользователя (`updated_by`).
   * Отсутствует/пустая строка — фильтр не применяется.
   */
  editor_id?: string;
  /**
   * Фильтр обхода по типам связей (задача c965ad03, 0.8.1): ограничивает
   * рёбра, по которым `in_subtree_of` спускается вниз. Задан — типы
   * раскрываются с потомками, нетипизированные связи участвуют только при
   * `include_structural: true`; не задан — обход по всем рёбрам, как раньше.
   */
  link_filter?: LinkTypeFilterInput;
  /** Сортировка (по умолчанию `title`). */
  sort?: ThoughtQuerySort;
  /** Направление (по умолчанию `asc`). */
  order?: ThoughtQueryOrder;
  /** Лимит (по умолчанию 50, максимум 200). */
  limit?: number;
  /** Смещение (по умолчанию 0). */
  offset?: number;
  /**
   * Явно запросить полное число совпадений (`total`) — требование 5adebf61.
   * По умолчанию COUNT не выполняется: `total` = `null`, а наличие хвоста
   * сообщает `has_more`.
   */
  count?: boolean;
  /**
   * Keyset-курсор следующей страницы (требование 3f2fdc41, ADR 5f6cb775) —
   * берётся из `next_cursor` предыдущего ответа. Передан — страница читается
   * по ключу сортировки (`ORDER BY` + уникальный `id`), `offset` игнорируется.
   * Курсор обязан соответствовать `sort`/`order` запроса, иначе
   * `VALIDATION_ERROR`.
   */
  cursor?: string;
}

/**
 * Неразрешимый токен AST-условия одиночной сети: где нашли (`path`), что нашли
 * (`token`), почему не разрешилось (`reason`) и пояснение (`message`). Единая
 * форма диагностики точки поиска и структурной выборки (требование b7fdab20:
 * непусто — условие не раскрылось, результат пуст; адрес `path` подсвечивает
 * строку редактора).
 *
 * Веерный ответ несёт сокращённый вид с сетью — {@link CrossNetworkTokenIssue}
 * (у каждой сети свой контекст токенов, пояснение не агрегируется). Замкнутое
 * множество кодов `reason` живёт в домене (`thought-type-view-tokens`), в
 * контракт едет строкой — как у веерного вида.
 */
export interface TokenIssue {
  /** JSON-путь до значения условия в `definition` (адрес строки редактора). */
  path: string;
  token: string;
  reason: string;
  /** Человекочитаемое пояснение (его показывает редактор отбора). */
  message: string;
}

/**
 * Неразрешимый токен веерной (кросс-сетевой) выборки: тот же смысл, что у
 * одиночного `unresolved` ({@link TokenIssue}), но с указанием сети — у каждой
 * сети свой контекст (первый день недели, реестр).
 */
export interface CrossNetworkTokenIssue {
  /** Сеть, в контексте которой токен не разрешился. */
  network_id: string;
  token: string;
  reason: string;
}

/** Одна мысль в результате выборки. */
export interface ThoughtQueryHit {
  id: string;
  /** Id сети-владельца мысли. Присутствует только в кросс-сетевом ответе
   *  (задача eb1a3f43); для одиночной сети сеть известна из контекста. */
  network_id?: string;
  title: string;
  type_id: string | null;
  active: boolean;
  /** Глубина от `in_subtree_of` (0 — сам корень); `null` без поддерева. */
  depth: number | null;
}

/** Ответ структурной выборки. */
export interface ThoughtQueryResponse {
  /**
   * Полное число совпадений; `null`, когда COUNT не запрошен явным флагом
   * (`count: false` по умолчанию, требование 5adebf61). Наличие хвоста в этом
   * случае сообщает {@link has_more}.
   */
  total: number | null;
  hits: ThoughtQueryHit[];
  /** true — за текущей страницей есть ещё строки. */
  has_more: boolean;
  /** Keyset-курсор следующей страницы; `null` — страниц больше нет. */
  next_cursor: string | null;
  /** True, когда обход поддерева остановился по лимиту узлов. */
  truncated: boolean;
  /**
   * Причина обрезки: превышение лимита узлов (`max_nodes`) или потолок
   * суммарной веерной выдачи (`cross_network_max_hits`, задача 29bc5673).
   */
  reason: 'max_nodes' | CrossNetworkTruncationReason | null;
  /**
   * Справочник сетей кросс-сетевой выдачи (см. {@link SearchResponse.networks}).
   * Присутствует только в веерном режиме; для одиночной сети — `undefined`.
   */
  networks?: NetworksCatalog;
  /**
   * Неразрешимые токены веерной выборки, агрегированные по сетям (требование
   * b7fdab20): пусто/отсутствует — всё разрешилось. Та же семантика, что у
   * `unresolved` одиночной выборки, но с `network_id`.
   */
  unresolved?: CrossNetworkTokenIssue[];
}
