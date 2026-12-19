/**
 * `etn.ontology.*` MCP tools (задача cc9ca65e, версия 0.7.2).
 *
 * Управление онтологией сети (типы мыслей, типы связей, реестр свойств,
 * привязки свойств к типам) из MCP одной транзакцией. Два инструмента:
 *
 *   * `etn.ontology.write` — идемпотентный upsert пакетами
 *     `thought_types[]` / `link_types[]` / `properties[]` / `type_properties[]`.
 *     Поддерживает локальные `ref` для адресации внутри батча
 *     (`parent_ref`, `type_ref`, `property_ref`).
 *   * `etn.ontology.delete` — деструктивное удаление одной сущности;
 *     без `force` отвергается на используемых элементах со счётчиками в
 *     `details`.
 *
 * Имена инструментов и аннотации (`MCP_TOOL_NAMES` / `MCP_TOOL_ANNOTATIONS`)
 * живут в `./mcp.ts`; здесь только payload-типы.
 */

import type { IconKind, LinkPropertySide, LinkStyle, PropertyValueType, TypeOwnerType } from '../enums.js';
import type { PropertyConfig } from './thought-type.js';

// ===========================================================================
// `etn.ontology.write`
// ===========================================================================

/**
 * Один элемент `thought_types[]` в `etn.ontology.write` (задача cc9ca65e).
 *
 * Upsert по `id` XOR `name`:
 *   * `id` задан → патч существующего типа;
 *   * `name` задан и не совпадает ни с одним типом → создание;
 *   * `name` совпало с несколькими типами → `VALIDATION_ERROR` с
 *     `details.candidates`;
 *   * ни `id`, ни `name` не заданы → `VALIDATION_ERROR`.
 *
 * `parent` / `parent_ref` — XOR. `parent_ref` действует только внутри
 * батча и адресует другой элемент `thought_types[]` по его `ref`.
 */
export interface OntologyWriteThoughtType {
  /** Локальное имя в пределах батча (аналог `ref` в `etn.thoughts.write`).
   *  Должно быть уникальным внутри `thought_types[]`. Используется другими
   *  элементами через `parent_ref`. */
  ref?: string;
  /** Существующий id типа для патча. XOR с `name` (см. описание). */
  id?: string | null;
  /** Имя типа. Создание при отсутствии совпадений, патч при одном совпадении. */
  name?: string;
  /** Родительский тип по id. `null` — прикрепить прямо под корень. */
  parent?: string | null;
  /** Роковое имя родительского типа из этого же батча. */
  parent_ref?: string | null;
  description?: string | null;
  icon?: string | null;
  icon_kind?: IconKind;
  /** Цвет символа иконки типа (HEX `#rrggbb` или `null`, задача 4105bd6a). */
  icon_color?: string | null;
  fg_color?: string | null;
  bg_color?: string | null;
  font_bold?: boolean | null;
  font_italic?: boolean | null;
  font_underline?: boolean | null;
  font_strike?: boolean | null;
  /** Шаблон постоянного комментария мысли (см. {@link ThoughtType.comment_template_md}). */
  comment_template_md?: string | null;
}

/**
 * Один элемент `link_types[]` в `etn.ontology.write`.
 *
 * Upsert по `id` XOR `(name_forward, name_reverse)`. Пара имён уникальна
 * по сети (L21). Смена `name_forward` / `name_reverse` требует явного
 * patch-режима (т.е. задан `id`); при создании оба имени обязательны.
 *
 * Правило display-имён (0.17.2, требование e85464fc): НОВОЕ совпадение любой
 * стороны пары с display-именем другого живущего свойства-связи сети —
 * `DUPLICATE` с `details.conflict_property_id` и `details.field`
 * (`link_types[i]`); батч откатывается целиком. Исторические совпадения не
 * блокируют правку других полей и переименование в свободное имя.
 */
export interface OntologyWriteLinkType {
  /** Локальное имя в пределах батча. */
  ref?: string;
  id?: string | null;
  name_forward?: string;
  name_reverse?: string;
  parent?: string | null;
  parent_ref?: string | null;
  color?: string | null;
  style?: LinkStyle | null;
  width?: number | null;
  description?: string | null;
}

/**
 * Один элемент `properties[]` в `etn.ontology.write` — свойство реестра
 * (network-wide). Upsert по `id` XOR `name`. Смена `value_type` использует
 * ту же доменную функцию конверсии, что `PATCH /properties/{id}`; ответ
 * несёт `converted_values` / `dropped_values` по этому свойству.
 *
 * Для `value_type="link"` (0.8.1, требование 09f692ff) пара имён
 * `name_forward`/`name_reverse` запускает автоматическое создание
 * связанного типа связи; `parent_link_type_id` и поля `link_color`/
 * `link_style`/`link_width` задают оформление. Для скалярных и
 * структурных свойств эти поля игнорируются.
 *
 * Правило display-имён (0.17.2, требование e85464fc): НОВОЕ совпадение любой
 * стороны пары с display-именем другого живущего свойства-связи сети —
 * `DUPLICATE` с `details.conflict_property_id` и `details.field`
 * (`properties[i]`); батч откатывается целиком.
 */
export interface OntologyWriteProperty {
  /** Локальное имя в пределах батча. Используется элементами
   *  `type_properties[]` через `property_ref`. */
  ref?: string;
  id?: string | null;
  name?: string;
  value_type?: PropertyValueType;
  config?: PropertyConfig | null;
  description?: string | null;
  /** Пара имён нового типа связи (0.8.1): при `value_type="link"` сервер
   *  создаёт link_type автоматически. Для скаляров игнорируется. */
  name_forward?: string;
  name_reverse?: string;
  /** Идентификатор родительского типа связи (опционально). */
  parent_link_type_id?: string | null;
  /** Цвет линии нового типа связи. */
  link_color?: string | null;
  /** Стиль линии нового типа связи. */
  link_style?: LinkStyle | null;
  /** Толщина линии нового типа связи (1..20). */
  link_width?: number | null;
}

/**
 * Один элемент `type_properties[]` — подключение свойства к типу
 * (привязка). Свойство и подключение — разные сущности; инструмент
 * фиксирует это разделение (одна запись в `properties[]`, другая в
 * `type_properties[]`).
 *
 * `type` / `type_ref` — XOR. `property` / `property_ref` — XOR.
 */
export interface OntologyWriteTypeProperty {
  /** Вид владельца привязки: `thought_type` или `link_type`. */
  owner: TypeOwnerType;
  /** Имя типа-владельца (case-insensitive). */
  type?: string;
  /** Локальное имя типа из этого же батча (`thought_types[].ref` или
   *  `link_types[].ref`). */
  type_ref?: string;
  /** Имя свойства из реестра. */
  property?: string;
  /** Локальное имя свойства из этого же батча (`properties[].ref`). */
  property_ref?: string;
  required?: boolean;
  /** Позиция в списке свойств типа; по умолчанию — после текущего максимума. */
  position?: number;
  /** Дефолт этой привязки (0.8.2, ADR «дефолт свойства живёт на привязке»):
   *  пишется строкой `type_property_overrides` для типа-владельца и при
   *  создании мысли перекрывает общее значение стороны привязки. Значение —
   *  строка/число/булево, `null` — сброс дефолта на привязке; поле не
   *  передано — дефолт не трогается. Для свойства-связи значение
   *  нормализуется по стороне привязки (`side`): сторона источников — набор
   *  целей, сторона назначений — набор источников (массив id мыслей). */
  default_value?: unknown;
  /** Сторона привязки для свойства-связи (0.8.1, задача e1fbf304): `source`
   *  для типа-источника ребра, `target` для типа-назначения. Не задано —
   *  выводится из `config.direction` существующей строки. Для скалярных и
   *  структурных свойств поле игнорируется. */
  side?: LinkPropertySide | null;
}

/**
 * Один элемент `type_views[]` в `etn.ontology.write` (задача c1fa71d4, 0.7.3,
 * ADR 5c44f6a7 «Отборы правятся инструментами онтологии»). Создание,
 * правка и удаление отборов типов идут той же транзакцией, что и сами
 * типы, — без отдельного семейства `etn.views.*` на запись.
 *
 * Действие `action`:
 *   * `create` — `thought_type_id` (или `thought_type_ref` из этого же
 *     батча) + `name` обязательны; `definition` обязателен. Upsert:
 *     если у указанного типа уже есть отбор с тем же `name_key`, обновит
 *     его (как `update`).
 *   * `update` — требуется `id` существующего отбора (или `ref_for_update`,
 *     если был создан в этом же батче под `ref`); меняются только
 *     переданные поля.
 *   * `delete` — требуется `id` существующего отбора (или `ref_for_update`
 *     из этого же батча). В этом случае остальные поля игнорируются.
 *
 * `thought_type` / `thought_type_ref` — XOR. `definition` обязан быть
 * валидной JSON-строкой того же формата, что и `saved_filters.definition`
 * (требование 141c2576, 7263e565, eaca1253, 3697eb65 — те же, что и для
 * REST `POST /thought-types/{id}/views`).
 */
export interface OntologyWriteTypeView {
  /** Локальное имя в пределах батча. Используется для адресации из этого
   *  же батча через `ref_for_update` других элементов `type_views[]`. */
  ref?: string;
  /** Действие: создание (upsert), правка или удаление. */
  action: 'create' | 'update' | 'delete';
  /** Id существующего отбора для `update` / `delete`. */
  id?: string;
  /** Локальный `ref` другого элемента `type_views[]` из этого же батча,
   *  адресующий только что созданный/обновлённый отбор. */
  ref_for_update?: string;
  /** Id существующего типа-владельца (XOR с `thought_type_ref`). */
  thought_type?: string;
  /** Локальный `ref` типа из `thought_types[]` этого же батча (XOR с
   *  `thought_type`). */
  thought_type_ref?: string;
  /** Видимое имя (1..200 символов, trim+lowercase для сравнения). */
  name?: string;
  /** Описание отбора (≤1000 символов). `null` снимает описание. */
  description?: string | null;
  /** JSON-строка определения отбора (`SavedFilterDefinition`). */
  definition?: string;
  /** Позиция в списке отборов типа. */
  position?: number;
  /** `true` — отбор открывается сам при переводе мысли в фокус. */
  is_default?: boolean;
}

/** Действие, выполненное над одним элементом `thought_types[]`. */
export type OntologyWriteThoughtTypeAction = 'created' | 'updated' | 'unchanged';

/** Действие, выполненное над одним элементом `link_types[]`. */
export type OntologyWriteLinkTypeAction = 'created' | 'updated' | 'unchanged';

/** Действие, выполненное над одним элементом `properties[]` (плюс счётчики
 *  конверсии `value_type`, если менялся тип). */
export type OntologyWritePropertyAction = 'created' | 'updated' | 'unchanged';

/** Действие, выполненное над одним элементом `type_properties[]`. */
export type OntologyWriteTypePropertyAction = 'created' | 'updated' | 'unchanged';

/** Действие, выполненное над одним элементом `type_views[]`. */
export type OntologyWriteTypeViewAction = 'created' | 'updated' | 'deleted' | 'unchanged';

/** Результат одного элемента `thought_types[]`. */
export interface OntologyWriteThoughtTypeResult {
  /** Локальный `ref` из запроса (для диагностики). */
  ref: string | null;
  /** Resolved id типа (после create или patch). */
  id: string;
  version: number;
  action: OntologyWriteThoughtTypeAction;
}

/** Результат одного элемента `link_types[]`. */
export interface OntologyWriteLinkTypeResult {
  ref: string | null;
  id: string;
  version: number;
  action: OntologyWriteLinkTypeAction;
  /**
   * Id парного свойства-связи реестра (`value_type = 'link'`,
   * `config.link_type_id = id`), ошибка 117a999a. Создание типа секцией
   * `link_types[]` создаёт свойство автоматически; `null` — у типа свойства
   * нет (голый тип, созданный до исправления и ещё не вылеченный миграцией).
   */
  property_id: string | null;
}

/** Результат одного элемента `properties[]`. */
export interface OntologyWritePropertyResult {
  ref: string | null;
  id: string;
  version: number;
  action: OntologyWritePropertyAction;
  /** Число конвертированных значений при смене `value_type`. `0`, если тип
   *  не менялся или у свойства нет сохранённых значений. */
  converted_values: number;
  /** Число сброшенных значений при смене `value_type`. */
  dropped_values: number;
}

/** Результат одного элемента `type_properties[]`. */
export interface OntologyWriteTypePropertyResult {
  /** `(owner_type, owner_id, property_id)` — natural key привязки. */
  owner: TypeOwnerType;
  /** `type_ref` из запроса или `null`, если тип был адресован по `type`. */
  type_ref: string | null;
  /** `property_ref` из запроса или `null`, если свойство было адресован
   *  по `property`. */
  property_ref: string | null;
  /** Resolved id типа-владельца. */
  type_id: string;
  /** Resolved id свойства. */
  property_id: string;
  /** Id созданной/обновлённой привязки (`type_properties.id`). */
  id: string;
  version: number;
  action: OntologyWriteTypePropertyAction;
}

/**
 * Результат одного элемента `type_views[]` (задача c1fa71d4, 0.7.3).
 * `id` и `version` возвращаются для созданных/обновлённых/удалённых; для
 * `unchanged` (повторный upsert с теми же аргументами) совпадают с БД.
 */
export interface OntologyWriteTypeViewResult {
  /** `ref` из запроса или `null`, если адресация шла по `id`. */
  ref: string | null;
  /** Id отбора в `thought_type_views` (после create/update или до delete). */
  id: string;
  /** Resolved id типа-владельца. */
  thought_type_id: string;
  version: number;
  action: OntologyWriteTypeViewAction;
}

/** Параметры `etn.ontology.write`. */
export interface OntologyWriteParams {
  network_id: string;
  thought_types?: OntologyWriteThoughtType[];
  link_types?: OntologyWriteLinkType[];
  properties?: OntologyWriteProperty[];
  type_properties?: OntologyWriteTypeProperty[];
  /**
   * Отборы типов мыслей (задача c1fa71d4, 0.7.3). Upsert/delete в одной
   * транзакции с типами и свойствами. Локальные `ref` действуют внутри
   * батча; `thought_type_ref` позволяет привязать отбор к типу,
   * создаваемому в этом же батче.
   */
  type_views?: OntologyWriteTypeView[];
}

/** Результат `etn.ontology.write`. */
export interface OntologyWriteResult {
  thought_types: OntologyWriteThoughtTypeResult[];
  link_types: OntologyWriteLinkTypeResult[];
  properties: OntologyWritePropertyResult[];
  type_properties: OntologyWriteTypePropertyResult[];
  type_views: OntologyWriteTypeViewResult[];
  /** Слой сессии, в котором материализовался батч. */
  layer: { id: string; title: string };
  request_id?: string;
}

// ===========================================================================
// `etn.ontology.delete`
// ===========================================================================

/** Вид удаляемой сущности в `etn.ontology.delete`. */
export type OntologyDeleteKind =
  | 'thought_type'
  | 'link_type'
  | 'property'
  | 'type_property'
  // `type_view` (задача c1fa71d4, 0.7.3) — отбор типа мысли. Без `force`
  // удаляется безусловно (отбор не имеет входящих зависимостей кроме
  // владеющего типа, который остаётся). Удаление типа с `force` каскадно
  // удаляет и его отборы.
  | 'type_view';

/** Параметры `etn.ontology.delete`. Без `force` используемый элемент
 *  отвергается со счётчиками в `details`. С `force` — каскад по правилам:
 *
 *   * `thought_type` — удаляет тип ВМЕСТЕ СО ВСЕМ ПОДДЕРЕВОМ дочерних типов
 *     (дети раньше родителя, ошибка d4802371; без `force` тип с потомками
 *     отвергается, `details.children`), обнуляет `type_id` мыслей всех типов
 *     поддерева и каскадит `type_properties` каждого из них;
 *   * `link_type` — рёбра типа НЕ удаляются: у них обнуляется `type_id`, и
 *     они становятся структурными («Родители/Потомки», требование 09f692ff);
 *     удаляются привязки и парное свойство-связь. Число живых рёбер,
 *     потерявших тип, — `affected_counts.links_becoming_structural`;
 *   * `property` — каскад на `property_values` и `type_properties` этого
 *     свойства; для свойства-связи — тем же путём, что REST
 *     `DELETE /properties/:id`: удаляется и парный тип связи, рёбра теряют
 *     `type_id` и становятся структурными (требование 09f692ff), число живых —
 *     `affected_counts.links_becoming_structural`. В рабочем слое удаление
 *     слоевое: видимые привязки и значения получают надгробия, физические
 *     строки основы не меняются (ошибка 81184542);
 *   * `type_property` — удаляется только строка привязки.
 *
 *  Элемент, занятый в `type_roles` сети, отвергается даже с `force` —
 *  сначала снять роль через `etn.networks.write`. Для `thought_type` роль
 *  проверяется у ВСЕХ типов поддерева, а не только у запрошенного (ошибка
 *  d4802371). */
export interface OntologyDeleteParams {
  network_id: string;
  kind: OntologyDeleteKind;
  id: string;
  force?: boolean;
}

/** Счётчики влияния удаления, по виду сущности.
 *
 *  Это счётчики использования элемента на момент вызова (читаются по `*_v`,
 *  т.е. в контексте действующего слоя), а не отчёт об эффекте удаления: в
 *  рабочем слое они описывают видимое, а не физически удалённое — строки основы
 *  остаются на месте (ошибка 81184542). */
export interface OntologyDeleteAffectedCounts {
  /** Для `thought_type` — число мыслей этого типа и всех его потомков
   *  (видимых в слое; ошибка d4802371). После удаления с `force` их `type_id`
   *  обнуляется, мысли не удаляются. */
  thoughts_count?: number;
  /** Для `link_type` — ВСЕ рёбра типа, включая неактивные и помеченные на
   *  удаление (без фильтров; `links_v` рабочего слоя). Не путать с
   *  `links_becoming_structural`: это разные величины и разные фильтры. */
  links_count?: number;
  /** Для `property` — число сброшенных `property_values`. */
  property_values_count?: number;
  /** Число привязок `type_properties`, удалённых каскадом. */
  type_properties_count?: number;
  /** Для `thought_type` (с `force=true`) — число отборов, удалённых
   *  каскадом вместе с типом и его потомками (задача c1fa71d4, 0.7.3;
   *  поддерево — ошибка d4802371). */
  type_views_count?: number;
  /** Для `thought_type` — число ПОТОМКОВ типа (всё поддерево без самого
   *  типа, ошибка d4802371). Именно столько типов удалит `force` вместе с
   *  запрошенным; у листа — `0`. */
  children_count?: number;
  /** Для `thought_type` — полное число типов, которые уносит каскад `force`,
   *  включая запрошенный (ошибка d4802371): у листа — `1`. */
  cascade_types_count?: number;
  /** Для `link_type` — число ЖИВЫХ рёбер, потерявших `type_id` и ставших
   *  структурными (ошибка 3537f1c2): та же семантика и те же фильтры, что у
   *  REST `DELETE /properties/:id` (`active = 1 AND marked_for_deletion = 0`).
   *  Отдаётся ВСЕГДА для `kind: "link_type"`, включая `0` (не `null`, не
   *  отсутствует). Для `kind: "property"` — то же число, если это
   *  свойство-связь: вместе с ним удаляется и парный тип связи (ошибка
   *  937b4d81). Для скалярных свойств и остальных `kind` поля нет. */
  links_becoming_structural?: number;
}

/** Результат `etn.ontology.delete`. */
export interface OntologyDeleteResult {
  deleted: true;
  /** Счётчики влияния по правилам каскада. */
  affected_counts: OntologyDeleteAffectedCounts;
  request_id?: string;
}
