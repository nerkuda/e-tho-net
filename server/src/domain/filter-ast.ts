/**
 * Валидация формы AST отбора (задача 9c156b8c; требование «Группы AST: И, ИЛИ,
 * НЕ — без ограничения глубины» ad6b3095 и сущность «Модель отбора (AST) и её
 * wire-формат» 489c394f).
 *
 * Валидатор строгий: на каждом уровне (корень, группа, лист, операнд, значение,
 * снапшоты подписей, ключ сортировки) неизвестные поля отклоняются явно —
 * `VALIDATION_ERROR` с перечнем лишних ключей. Принцип «не игнорировать молча»
 * (как у `parsePropertyCondition`, ошибка f4580fff): лишний ключ незаметно менял
 * бы намерение пользователя.
 *
 * Валидируется ТОЛЬКО форма дерева. Семантика оператора по типу операнда
 * (какие операторы допустимы для свойства/типа/предиката) проверяется доменным
 * исполнителем (`query-service.ts`) — там же, где данные о свойствах сети.
 */

import {
  EtnError,
  FILTER_AST_GROUP_OPS,
  FILTER_AST_HIERARCHY_MODES,
  FILTER_AST_HIERARCHY_OPERANDS,
  FILTER_AST_OPERATORS,
  FILTER_AST_VERSION,
  FILTER_LINK_EDGE_STATES,
  STRUCTURE_KEYWORD_SCOPES,
  type FilterAst,
  type FilterAstEntity,
  type FilterAstGroup,
  type FilterAstGroupOp,
  type FilterAstHierarchyMode,
  type FilterAstLabels,
  type FilterAstLeaf,
  type FilterAstLinkTypes,
  type FilterAstListItem,
  type FilterAstNode,
  type FilterAstOperator,
  type FilterAstScalar,
  type FilterAstSortKey,
  type FilterAstTokenValue,
  type FilterAstValue,
  type FilterLinkEdgeState,
  type PublicationSectionHierarchy,
  type StructureKeywordScope,
} from '@etn/shared';

/** Допустимые ключи корня wire-формата отбора. */
const ROOT_KEYS = ['version', 'filter', 'sort'] as const;
/** Допустимые ключи группы. */
const GROUP_KEYS = ['op', 'children'] as const;
/** Допустимые ключи условия-листа. */
const LEAF_KEYS = ['entity', 'operator', 'value', 'labels', 'mode', 'link_types', 'service'] as const;
/** Допустимые ключи набора типов связей режима `link_types`. */
const LINK_TYPES_KEYS = ['all', 'type_ids', 'include_untyped'] as const;
/** Допустимые ключи снапшотов подписей. */
const LABELS_KEYS = ['entity', 'value', 'values'] as const;
/** Допустимые ключи ключа сортировки. */
const SORT_KEY_KEYS = ['key', 'order'] as const;
/** Допустимые ключи токена. */
const TOKEN_KEYS = ['token'] as const;
/** Допустимые ключи под-выборки. */
const SUBQUERY_KEYS = ['query', 'operator'] as const;

/** Операторы под-выборки как значения. */
const SUBQUERY_OPERATORS = ['in', 'not_in', 'all_in'] as const;

/**
 * Операнды, у которых иерархический обход исполним (требование ad129d4c, ADR
 * 421dc47d): «Мысль», «Родители», «Потомки», свойство-связь, а также «Цели»
 * хроники и «Владельцы» вложений. Режим `link_types` на прочих операндах
 * молча игнорировался бы — поэтому отвергается формой. Единый источник
 * состава — `FILTER_AST_HIERARCHY_OPERANDS` из `@etn/shared` (та же точка
 * правды у клиентского `filterAstHierarchyModeApplies`); локальной копии нет
 * (задача a4a7f137).
 */
const HIERARCHY_MODE_OPERANDS: ReadonlySet<FilterAstEntity['kind']> = new Set(
  FILTER_AST_HIERARCHY_OPERANDS,
);

/** Операторы, исполняющие иерархический обход. */
const HIERARCHY_LEAF_OPERATORS: ReadonlySet<FilterAstOperator> = new Set([
  'in_hierarchy',
  'not_in_hierarchy',
]);

/**
 * Операнды-предикаты наличия: значение не требуется, а переданное `value` —
 * `VALIDATION_ERROR` (требование 60db9614: не молчаливый игнор).
 */
const NO_VALUE_OPERAND_KINDS: ReadonlySet<FilterAstEntity['kind']> = new Set([
  'incoming_links',
  'outgoing_links',
]);

/**
 * Согласованные операторы листа для квантификатора под-выборки (`value.operator`):
 * семантику задаёт только `value.operator`, поэтому внешний `leaf.operator`
 * обязан ему соответствовать (иначе молча игнорировался бы). `all_in` (наборный
 * квантификатор «каждое») соответствует листовому `all_of`.
 *
 * Иерархические операторы (`in_hierarchy`/`not_in_hierarchy`) — частный случай
 * «в (выборке)»/«не в (выборке)»: под-выборка даёт НАБОР КОРНЕЙ, а исполнение
 * обходит их поддерево и проверяет вхождение (ошибка f4e99090 п.4, требование
 * 485ff29e — иерархический случай).
 */
const SUBQUERY_LEAF_OPERATOR: Record<(typeof SUBQUERY_OPERATORS)[number], readonly FilterAstOperator[]> = {
  in: ['in', 'in_hierarchy'],
  not_in: ['not_in', 'not_in_hierarchy'],
  all_in: ['all_of'],
};

/** Виды операндов и допустимые ключи их объектов (дискриминант — `kind`). */
const ENTITY_KEYS: Record<FilterAstEntity['kind'], readonly string[]> = {
  id: ['kind'],
  type: ['kind'],
  property: ['kind', 'property_id', 'property', 'direction'],
  link_type: ['kind'],
  parents: ['kind'],
  children: ['kind'],
  incoming_links: ['kind', 'states'],
  outgoing_links: ['kind', 'states'],
  attachments: ['kind'],
  chronology: ['kind'],
  comment: ['kind'],
  // Задачи и напоминания мысли (0.16.1, задача 4cfc6257): предикаты наличия
  // и датовый операнд «Дата напоминания» — без дополнительных ключей операнда.
  tasks: ['kind'],
  reminders: ['kind'],
  reminder_at: ['kind'],
  targets: ['kind'],
  active: ['kind'],
  trashed: ['kind'],
  keywords: ['kind', 'scope'],
  author: ['kind'],
  editor: ['kind'],
  created_at: ['kind'],
  updated_at: ['kind'],
  properties: ['kind'],
  // Профиль «хроника» (задача 4752b065): характеристики записи дневника.
  record_time: ['kind'],
  record_title: ['kind'],
  record_body: ['kind'],
  record_author: ['kind'],
  record_editor: ['kind'],
  // «Есть задачи» в записи (уточнение 2026-11-19, п.8): предикат наличия.
  record_tasks: ['kind'],
  // Профиль «события» (задача 2b230e8e): характеристики записи журнала активности.
  occurred_at: ['kind'],
  action: ['kind'],
  entity_type: ['kind'],
  entity_title: ['kind'],
  entity_id: ['kind'],
  user: ['kind'],
  // Профиль «вложения» (задача 5a007bed): видимые характеристики вложения.
  name: ['kind'],
  kind: ['kind'],
  mime_type: ['kind'],
  owner: ['kind'],
  size: ['kind'],
};

function fail(message: string, details: Record<string, unknown>, requestId?: string): never {
  throw new EtnError('VALIDATION_ERROR', message, details, requestId);
}

/** Проверить, что объект-запись несёт только перечисленные ключи. */
function assertExactKeys(
  obj: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  requestId?: string,
): void {
  const unknown = Object.keys(obj).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    fail(
      `${path}: unknown fields: ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}.`,
      { field: path, fields: unknown },
      requestId,
    );
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScalar(value: unknown): value is FilterAstScalar {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/**
 * Разобрать и провалидировать форму дерева отбора из недоверенного значения
 * (тело REST/MCP или сохранённый JSON `definition`). Возвращает типизированный
 * {@link FilterAst}; на любой форме, отличной от ожидаемой, — `VALIDATION_ERROR`.
 */
export function parseFilterAst(input: unknown, requestId?: string): FilterAst {
  if (!isPlainObject(input)) {
    fail("The view must be an object.", { field: 'filter' }, requestId);
  }
  assertExactKeys(input, ROOT_KEYS, "View", requestId);

  if (typeof input['version'] !== 'number' || input['version'] !== FILTER_AST_VERSION) {
    fail(
      `Unsupported filter form version: ${FILTER_AST_VERSION} is expected.`,
      { field: 'version', expected: FILTER_AST_VERSION },
      requestId,
    );
  }
  if (!('filter' in input)) {
    fail("The view must carry a condition tree in the filter field.", { field: 'filter' }, requestId);
  }
  const node = parseFilterAstNode(input['filter'], 'filter', requestId);

  const out: FilterAst = { version: FILTER_AST_VERSION, filter: node };
  if (input['sort'] !== undefined) {
    out.sort = parseFilterAstSort(input['sort'], requestId);
  }
  return out;
}

/** Разобрать один узел дерева (группу или условие-лист). */
export function parseFilterAstNode(
  input: unknown,
  path: string,
  requestId?: string,
): FilterAstNode {
  if (!isPlainObject(input)) {
    fail(`${path}: a view node must be an object.`, { field: path }, requestId);
  }
  if ('op' in input) return parseGroup(input, path, requestId);
  if ('entity' in input) return parseLeaf(input, path, requestId);
  fail(
    `${path}: a view node must be a group (op field) or a condition (entity field).`,
    { field: path },
    requestId,
  );
}

function parseGroup(input: Record<string, unknown>, path: string, requestId?: string): FilterAstGroup {
  assertExactKeys(input, GROUP_KEYS, path, requestId);
  const op = input['op'];
  if (typeof op !== 'string' || !(FILTER_AST_GROUP_OPS as readonly string[]).includes(op)) {
    fail(`${path}.op: invalid group operator.`, {
      field: `${path}.op`,
      allowed: FILTER_AST_GROUP_OPS,
    }, requestId);
  }
  const rawChildren = input['children'];
  if (!Array.isArray(rawChildren)) {
    fail(`${path}.children: an array of nodes is expected.`, { field: `${path}.children` }, requestId);
  }
  // `not` — ровно один ребёнок; `and`/`or` — ноль и более (пустая группа
  // нейтральна, сценарий 82187004; группа из одного условия эквивалентна ему).
  if (op === 'not' && rawChildren.length !== 1) {
    fail(`${path}: the "not" group must contain exactly one child node.`, {
      field: `${path}.children`,
      count: rawChildren.length,
    }, requestId);
  }
  const children = rawChildren.map((child, i) =>
    parseFilterAstNode(child, `${path}.children[${i}]`, requestId),
  );
  return { op: op as FilterAstGroupOp, children };
}

function parseLeaf(input: Record<string, unknown>, path: string, requestId?: string): FilterAstLeaf {
  assertExactKeys(input, LEAF_KEYS, path, requestId);
  const entity = parseEntity(input['entity'], `${path}.entity`, requestId);
  const operator = input['operator'];
  if (typeof operator !== 'string' || !(FILTER_AST_OPERATORS as readonly string[]).includes(operator)) {
    fail(`${path}.operator: invalid condition operator.`, {
      field: `${path}.operator`,
      allowed: FILTER_AST_OPERATORS,
    }, requestId);
  }
  const leaf: FilterAstLeaf = { entity, operator: operator as FilterAstOperator };
  // Предикаты наличия связей значения не несут: `value` при них — явная ошибка,
  // иначе форма молча принимала бы бессмысленное поле (требование 60db9614).
  if (NO_VALUE_OPERAND_KINDS.has(entity.kind) && input['value'] !== undefined) {
    fail(`${path}: operand "${entity.kind}" does not accept a value.`, {
      field: `${path}.value`,
    }, requestId);
  }
  if (input['value'] !== undefined) {
    leaf.value = parseValue(input['value'], `${path}.value`, requestId);
    // Значение-под-выборка: внешний оператор листа обязан быть согласован с
    // квантификатором `value.operator` — семантику задаёт он, внешний молча
    // игнорироваться не должен (задача 8914ac36, замечание верификатора).
    const value = leaf.value;
    if (typeof value === 'object' && value !== null && !Array.isArray(value) && 'query' in value) {
      const allowed = SUBQUERY_LEAF_OPERATOR[value.operator];
      if (!allowed.includes(leaf.operator)) {
        fail(
          `${path}: condition operator "${leaf.operator}" is not compatible with subquery operator "${value.operator}"; allowed: ${allowed.join(', ')}.`,
          { field: `${path}.operator`, operator: leaf.operator, subquery_operator: value.operator },
          requestId,
        );
      }
    }
    // «Между»/«не между»: список-значение — ровно две границы (каждая —
    // литерал или токен, требование 84b52caa). Одиночный скаляр/токен
    // допустим — трактуется как обе совпавшие границы (эквивалент равенства).
    if (
      (leaf.operator === 'between' || leaf.operator === 'not_between') &&
      Array.isArray(value) &&
      value.length !== 2
    ) {
      fail(`${path}.value: the "between" operator requires exactly two bounds.`, {
        field: `${path}.value`,
        count: value.length,
      }, requestId);
    }
  }
  if (input['labels'] !== undefined) {
    leaf.labels = parseLabels(input['labels'], `${path}.labels`, requestId);
  }
  parseLeafHierarchy(input, leaf, path, requestId);
  // Служебная метка листа (ошибка 9ddc488e): «впечён местом применения, не
  // пользователем». Единственное допустимое значение — `true`; `false`/иное —
  // ошибка формы, а не молчаливый игнор. Семантику метки решает место
  // применения (редактор отбора снимает её при переоткрытии); исполнение
  // отбора учитывает помеченный лист как обычное условие.
  if (input['service'] !== undefined) {
    if (input['service'] !== true) {
      fail(`${path}.service: the leaf service flag allows only true.`, {
        field: `${path}.service`,
        value: input['service'],
      }, requestId);
    }
    leaf.service = true;
  }
  return leaf;
}

/**
 * Разобрать параметры иерархического обхода листа: `mode` и `link_types`
 * (требование ad129d4c, ADR 421dc47d п.1/п.5):
 *
 *   * `mode` — один из `FILTER_AST_HIERARCHY_MODES`; отсутствие — `structural`;
 *   * `link_types` — ТОЛЬКО при `mode: "link_types"` (при других режимах поле
 *     запрещено, а при новом — обязательно); форма нормализуется
 *     {@link parseHierarchyLinkTypes};
 *   * новый режим исполним только у операндов иерархического обхода
 *     (`HIERARCHY_MODE_OPERANDS`) и только с `in_hierarchy`/`not_in_hierarchy`:
 *     у «Типа»/«Типа связи» и у чужих операторов он отвергается, а не
 *     игнорируется молча (прежние режимы там по-прежнему игнорируются).
 */
function parseLeafHierarchy(
  input: Record<string, unknown>,
  leaf: FilterAstLeaf,
  path: string,
  requestId?: string,
): void {
  let mode: FilterAstHierarchyMode | undefined;
  if (input['mode'] !== undefined) {
    const raw = input['mode'];
    if (typeof raw !== 'string' || !(FILTER_AST_HIERARCHY_MODES as readonly string[]).includes(raw)) {
      fail(`${path}.mode: invalid "in hierarchy" traversal mode.`, {
        field: `${path}.mode`,
        allowed: FILTER_AST_HIERARCHY_MODES,
      }, requestId);
    }
    mode = raw as FilterAstHierarchyMode;
    leaf.mode = mode;
  }
  const rawLinkTypes = input['link_types'];
  if (mode !== 'link_types') {
    if (rawLinkTypes !== undefined) {
      fail(
        `${path}.link_types: the "link types" set is allowed only with mode "link_types".`,
        { field: `${path}.link_types`, mode: mode ?? 'structural' },
        requestId,
      );
    }
    return;
  }
  // Новый режим: проверки применимости — до формы набора, чтобы «mode у Типа»
  // и «mode у неиерархического оператора» давали ошибку с полем `mode`.
  if (!HIERARCHY_MODE_OPERANDS.has(leaf.entity.kind)) {
    fail(
      `${path}.mode: the "link types" hierarchy mode is not applicable to the "${leaf.entity.kind}" operand.`,
      { field: `${path}.mode`, operand: leaf.entity.kind },
      requestId,
    );
  }
  if (!HIERARCHY_LEAF_OPERATORS.has(leaf.operator)) {
    fail(
      `${path}.mode: the "link types" hierarchy mode requires the "in_hierarchy"/"not_in_hierarchy" operator.`,
      { field: `${path}.mode`, operator: leaf.operator },
      requestId,
    );
  }
  if (rawLinkTypes === undefined) {
    fail(
      `${path}.link_types: the "link types" set is required for mode "link_types".`,
      { field: `${path}.link_types` },
      requestId,
    );
  }
  leaf.link_types = parseHierarchyLinkTypes(rawLinkTypes, `${path}.link_types`, requestId);
}

/**
 * Разобрать и нормализовать набор типов связей режима `link_types`
 * (требование ad129d4c, ADR 421dc47d п.1). Единая серверная функция формы:
 * её же переиспользует валидация настройки иерархии публикации
 * (`section_hierarchy`), чтобы второго словаря не было.
 *
 * Принимаемые wire-формы: `{ all: true }` — все живые рёбра; `{ type_ids,
 * include_untyped }` — набор, где `type_ids` и `include_untyped` необязательны
 * по отдельности, но вместе обязаны дать непустой набор (типы и/или
 * нетипизированные рёбра). Нормализованный результат — ровно одна из двух
 * форм {@link FilterAstLinkTypes}: `{ all: true }` либо
 * `{ type_ids, include_untyped }`. `all` вместе с набором, пустой набор и
 * неизвестные ключи — `VALIDATION_ERROR` (не молчаливый игнор).
 */
export function parseHierarchyLinkTypes(
  input: unknown,
  path: string,
  requestId?: string,
): FilterAstLinkTypes {
  if (!isPlainObject(input)) {
    fail(`${path}: the "link types" set must be an object.`, { field: path }, requestId);
  }
  assertExactKeys(input, LINK_TYPES_KEYS, path, requestId);
  const all = input['all'];
  if (all !== undefined) {
    if (all !== true) {
      fail(`${path}.all: only true is allowed (a set of link types is a separate form).`, {
        field: `${path}.all`,
        value: all,
      }, requestId);
    }
    // Поле ошибки — конфликтующий ключ (`include_untyped` при его наличии),
    // а не первый проверяемый: иначе `{all:true, include_untyped:true}`
    // указывает на `type_ids`, которого в форме нет (замечание приёмки).
    if (input['type_ids'] !== undefined) {
      fail(
        `${path}: "all" is incompatible with "type_ids"/"include_untyped".`,
        { field: `${path}.type_ids` },
        requestId,
      );
    }
    if (input['include_untyped'] !== undefined) {
      fail(
        `${path}: "all" is incompatible with "type_ids"/"include_untyped".`,
        { field: `${path}.include_untyped` },
        requestId,
      );
    }
    return { all: true };
  }
  const rawIds = input['type_ids'];
  let typeIds: string[] = [];
  if (rawIds !== undefined) {
    if (!Array.isArray(rawIds)) {
      fail(`${path}.type_ids: an array of link type ids is expected.`, {
        field: `${path}.type_ids`,
      }, requestId);
    }
    for (let i = 0; i < rawIds.length; i += 1) {
      const id = rawIds[i];
      if (typeof id !== 'string' || id === '') {
        fail(`${path}.type_ids[${i}]: a non-empty link type id is expected.`, {
          field: `${path}.type_ids[${i}]`,
        }, requestId);
      }
    }
    typeIds = [...new Set(rawIds as string[])];
  }
  const rawIncludeUntyped = input['include_untyped'];
  let includeUntyped = false;
  if (rawIncludeUntyped !== undefined) {
    if (typeof rawIncludeUntyped !== 'boolean') {
      fail(`${path}.include_untyped: a boolean is expected.`, {
        field: `${path}.include_untyped`,
      }, requestId);
    }
    includeUntyped = rawIncludeUntyped;
  }
  if (typeIds.length === 0 && !includeUntyped) {
    fail(
      `${path}: the link type set is empty — choose at least one link type or "untyped links".`,
      { field: path },
      requestId,
    );
  }
  return { type_ids: typeIds, include_untyped: includeUntyped };
}

/**
 * Разобрать и нормализовать настройку «Иерархия разделов» публикации
 * (0.17.2, задача dea01588; ADR 82f99976 — настройка документа; ADR 421dc47d
 * п.2 — форма словаря общая с листом AST). Единая серверная функция формы:
 *
 *   * `null`/`undefined` — настройки нет (NULL в колонке — структурные связи);
 *   * `{ mode: "structural" }` / `{ mode: "all_links" }`;
 *   * `{ mode: "link_types", link_types: <набор> }` — набор нормализуется
 *     {@link parseHierarchyLinkTypes} (та же форма, что у листа AST).
 *
 * `link_types` при других режимах и без режима `link_types` запрещён;
 * неизвестный режим и лишние ключи — `VALIDATION_ERROR` с полем, а не
 * молчаливый игнор. Путь в ошибках — `section_hierarchy…`.
 */
export function parseHierarchySetting(
  input: unknown,
  path: string,
  requestId?: string,
): PublicationSectionHierarchy | null {
  if (input === null || input === undefined) return null;
  if (!isPlainObject(input)) {
    fail(`${path}: the section hierarchy setting must be an object or null.`, {
      field: path,
    }, requestId);
  }
  assertExactKeys(input, ['mode', 'link_types'], path, requestId);
  const rawMode = input['mode'];
  if (
    typeof rawMode !== 'string' ||
    !(FILTER_AST_HIERARCHY_MODES as readonly string[]).includes(rawMode)
  ) {
    fail(`${path}.mode: invalid section hierarchy mode.`, {
      field: `${path}.mode`,
      allowed: FILTER_AST_HIERARCHY_MODES,
    }, requestId);
  }
  const mode = rawMode as FilterAstHierarchyMode;
  const rawLinkTypes = input['link_types'];
  if (mode !== 'link_types') {
    if (rawLinkTypes !== undefined) {
      fail(
        `${path}.link_types: the "link types" set is allowed only with mode "link_types".`,
        { field: `${path}.link_types`, mode },
        requestId,
      );
    }
    return { mode };
  }
  if (rawLinkTypes === undefined) {
    fail(`${path}.link_types: the "link types" set is required for mode "link_types".`, {
      field: `${path}.link_types`,
    }, requestId);
  }
  return {
    mode,
    link_types: parseHierarchyLinkTypes(rawLinkTypes, `${path}.link_types`, requestId),
  };
}

function parseEntity(input: unknown, path: string, requestId?: string): FilterAstEntity {
  if (!isPlainObject(input)) {
    fail(`${path}: the operand must be an object.`, { field: path }, requestId);
  }
  const kind = input['kind'];
  // Только СОБСТВЕННЫЕ ключи справочника: `in` пропускал унаследованные от
  // Object.prototype имена (`toString`, `constructor`, `__proto__`, …), после
  // чего `ENTITY_KEYS[kind]` давал функцию вместо массива и валидация падала
  // TypeError вместо VALIDATION_ERROR.
  if (typeof kind !== 'string' || !Object.hasOwn(ENTITY_KEYS, kind)) {
    fail(`${path}.kind: unknown operand.`, {
      field: `${path}.kind`,
      allowed: Object.keys(ENTITY_KEYS),
    }, requestId);
  }
  const allowed = ENTITY_KEYS[kind as FilterAstEntity['kind']]!;
  assertExactKeys(input, allowed, path, requestId);

  switch (kind) {
    case 'property': {
      const propertyId = input['property_id'];
      const property = input['property'];
      if (propertyId === undefined && property === undefined) {
        fail(`${path}: the "property" operand must provide property_id or property.`, {
          field: path,
        }, requestId);
      }
      if (propertyId !== undefined && (typeof propertyId !== 'string' || propertyId === '')) {
        fail(`${path}.property_id: a non-empty string is expected.`, { field: `${path}.property_id` }, requestId);
      }
      if (property !== undefined && (typeof property !== 'string' || property === '')) {
        fail(`${path}.property: a non-empty string is expected.`, { field: `${path}.property` }, requestId);
      }
      const direction = input['direction'];
      if (direction !== undefined && direction !== 'out' && direction !== 'in') {
        fail(`${path}.direction: "out" or "in" is expected.`, { field: `${path}.direction` }, requestId);
      }
      return {
        kind: 'property',
        property_id: propertyId as string | undefined,
        property: property as string | undefined,
        direction: direction as 'out' | 'in' | undefined,
      };
    }
    case 'keywords': {
      const scope = input['scope'];
      if (scope !== undefined) {
        if (
          !Array.isArray(scope) ||
          scope.some(
            (v) => typeof v !== 'string' || !(STRUCTURE_KEYWORD_SCOPES as readonly string[]).includes(v),
          )
        ) {
          fail(`${path}.scope: an array of search scopes is expected.`, {
            field: `${path}.scope`,
            allowed: STRUCTURE_KEYWORD_SCOPES,
          }, requestId);
        }
        return { kind: 'keywords', scope: [...new Set(scope as StructureKeywordScope[])] };
      }
      return { kind: 'keywords' };
    }
    case 'incoming_links':
    case 'outgoing_links': {
      // Необязательный `states` — массив состояний РЕБРА. Отсутствие/пустой
      // массив = все состояния (wire-дефолт); неизвестное значение — ошибка.
      const states = input['states'];
      if (states === undefined) return { kind };
      if (
        !Array.isArray(states) ||
        states.some(
          (v) => typeof v !== 'string' || !(FILTER_LINK_EDGE_STATES as readonly string[]).includes(v),
        )
      ) {
        fail(`${path}.states: an array of edge states is expected.`, {
          field: `${path}.states`,
          allowed: FILTER_LINK_EDGE_STATES,
        }, requestId);
      }
      const unique = [...new Set(states as FilterLinkEdgeState[])];
      // Пустой массив нормализуется в ОТСУТСТВИЕ поля: обе формы означают «все
      // состояния», лишний ключ в сохранённом AST не нужен.
      return unique.length === 0 ? { kind } : { kind, states: unique };
    }
    default:
      return { kind } as FilterAstEntity;
  }
}

/** Разобрать и провалидировать значение-токен `{ token: "…" }`. */
function parseTokenValue(input: Record<string, unknown>, path: string, requestId?: string): FilterAstTokenValue {
  assertExactKeys(input, TOKEN_KEYS, path, requestId);
  const token = input['token'];
  if (typeof token !== 'string' || token.trim() === '') {
    fail(`${path}.token: a non-empty token string is expected.`, { field: `${path}.token` }, requestId);
  }
  return { token };
}

function parseValue(input: unknown, path: string, requestId?: string): FilterAstValue {
  if (Array.isArray(input)) {
    // Список значений: каждый элемент — литерал ИЛИ токен. Токены в списке
    // нужны оператору «между», где каждая граница может быть токеном
    // (требование 84b52caa: `[{token:"$weekStart-1d"},{token:"$today"}]`).
    const out: FilterAstListItem[] = [];
    for (let i = 0; i < input.length; i += 1) {
      const el = input[i];
      if (isScalar(el)) {
        out.push(el);
        continue;
      }
      if (isPlainObject(el) && 'token' in el) {
        out.push(parseTokenValue(el, `${path}[${i}]`, requestId));
        continue;
      }
      fail(`${path}[${i}]: a list item must be a scalar or a token.`, {
        field: `${path}[${i}]`,
      }, requestId);
    }
    return out;
  }
  if (isScalar(input)) return input;
  if (isPlainObject(input)) {
    if ('token' in input) {
      return parseTokenValue(input, path, requestId);
    }
    if ('query' in input) {
      assertExactKeys(input, SUBQUERY_KEYS, path, requestId);
      const op = input['operator'];
      if (typeof op !== 'string' || !(SUBQUERY_OPERATORS as readonly string[]).includes(op)) {
        fail(`${path}.operator: invalid subquery operator.`, {
          field: `${path}.operator`,
          allowed: SUBQUERY_OPERATORS,
        }, requestId);
      }
      return {
        query: parseFilterAstNode(input['query'], `${path}.query`, requestId),
        operator: op as 'in' | 'not_in' | 'all_in',
      };
    }
  }
  fail(`${path}: the value must be a scalar, a list, a token or a subquery.`, {
    field: path,
  }, requestId);
}

function parseLabels(input: unknown, path: string, requestId?: string): FilterAstLabels {
  if (!isPlainObject(input)) {
    fail(`${path}: label snapshots must be an object.`, { field: path }, requestId);
  }
  assertExactKeys(input, LABELS_KEYS, path, requestId);
  const out: FilterAstLabels = {};
  for (const key of ['entity', 'value'] as const) {
    const value = input[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      fail(`${path}.${key}: a label must be a string.`, { field: `${path}.${key}` }, requestId);
    }
    out[key] = value;
  }
  const values = input['values'];
  if (values !== undefined) {
    out.values = parseLabelMap(values, `${path}.values`, requestId);
  }
  return out;
}

/** Карта подписей значений по id (`labels.values`): объект непустых строк. */
function parseLabelMap(input: unknown, path: string, requestId?: string): Record<string, string> {
  if (!isPlainObject(input)) {
    fail(`${path}: the value-label map must be an object.`, { field: path }, requestId);
  }
  const out: Record<string, string> = {};
  for (const [id, name] of Object.entries(input)) {
    if (typeof name !== 'string') {
      fail(`${path}.${id}: a value label must be a string.`, {
        field: `${path}.${id}`,
      }, requestId);
    }
    out[id] = name;
  }
  return out;
}

function parseFilterAstSort(input: unknown, requestId?: string): FilterAstSortKey[] {
  if (!Array.isArray(input)) {
    fail("sort: an array of sort keys is expected.", { field: 'sort' }, requestId);
  }
  return input.map((raw, i) => {
    const path = `sort[${i}]`;
    if (!isPlainObject(raw)) {
      fail(`${path}: a sort key must be an object.`, { field: path }, requestId);
    }
    assertExactKeys(raw, SORT_KEY_KEYS, path, requestId);
    const key = raw['key'];
    if (typeof key !== 'string' || key === '') {
      fail(`${path}.key: a non-empty string is expected.`, { field: `${path}.key` }, requestId);
    }
    const order = raw['order'];
    if (order !== 'asc' && order !== 'desc') {
      fail(`${path}.order: "asc" or "desc" is expected.`, { field: `${path}.order` }, requestId);
    }
    return { key, order };
  });
}
