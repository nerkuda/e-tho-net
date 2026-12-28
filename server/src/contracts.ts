/**
 * Единые контракты входа операций сервера (задача c9d5f21e, веха 8 версии 0.8.2).
 *
 * До вехи 8 вход описывался дважды: ручные парсеры в `routes/*` (~31 функция
 * над `req.params`/`query`/`body`/`headers`) и zod-схемы в `mcp/tools/*`
 * (~70 схем). Ошибки валидации у фасадов различались: REST кидал
 * `EtnError('VALIDATION_ERROR', …)`, MCP получал английский текст SDK.
 *
 * Теперь каждая операция описывает контракт входа **один раз** — единой
 * zod-схемой (логический вход: все поля плоским объектом, имена snake_case,
 * как в MCP) плюс REST-картой `rest`, отвечающей только на вопрос «откуда
 * взять поле в HTTP-запросе». Из контракта генерируются:
 *
 *   - `inputSchema` MCP-инструмента (та же zod-схема, что рекламируется в
 *     `tools/list` и проверяется SDK);
 *   - REST-парсер `parseRest(contract, req)` — достаёт поля из
 *     params/query/body/headers, коэрсит и валидирует той же схемой;
 *   - каноническое сообщение ошибки — ОДНО на поле для обоих фасадов, так
 *     что одинаковый невалидный вход даёт одинаковый код `VALIDATION_ERROR`
 *     и одинаковый текст сообщения в REST и в MCP (MCP оборачивает его в
 *     стандартный префикс `ETN error [CODE]: …`).
 *
 * Канонические сообщения наследуют русский wire-стиль REST-слоя
 * (docs/03-server-api.md §2): `«{key} обязателен.»`, `«{key} должен быть
 * строкой.»` и т.п. — REST-поведение не меняется, MCP приводится к нему.
 *
 * **Место.** Общий модуль вне фасадов: контракт не принадлежит ни `routes/`,
 * ни `mcp/` (фасады не зависят друг от друга — сторож `guard-server-layers`),
 * а домен контрактов входа не знает (он доверяет вызывающим, ADR 8c93f03a).
 */

import type { FastifyRequest } from 'fastify';
import { z, type ZodType } from 'zod';

import {
  ATTACHMENT_KINDS,
  ATTACHMENT_OWNER_TYPES,
  AUDIT_CATEGORIES,
  COMMENT_KINDS,
  COMMENT_OWNER_TYPES,
  EXPORT_FORMATS,
  EtnError,
  ETNX_SUBTREE_DEPTH_MAX,
  FLAT_PROPERTY_CONTAINS_VALUE_DETAILS,
  FLAT_PROPERTY_CONTAINS_VALUE_MESSAGE,
  FLAT_PROPERTY_OPS,
  SORT_KINDS,
  STRUCTURE_KEYWORD_SCOPES,
  STRUCTURE_SORTS,
  STRUCTURES_QUERY_MAX_LIMIT,
  SORT_ORDERS,
  FOCUS_DIRS,
  ICON_KINDS,
  LAYER_DIFF_MAX_LIMIT,
  LAYER_DIFF_SECTIONS,
  LAYER_THOUGHT_MERGE_MODES,
  LINK_PROPERTY_SIDES,
  LINK_STYLES,
  MCP_CHRONICLE_BODY_FORMATS,
  MCP_MAX_THOUGHTS_PER_WRITE,
  MCP_VIEW_MODES,
  parseLinkTypeFilterValue,
  THOUGHT_RESOLVE_MAX_IDS,
  PROPERTY_OWNER_TYPES,
  PROPERTY_VALUE_TYPES,
  PUBLICATION_ACTIVE_FILTERS,
  PUBLICATION_EXPORT_FORMATS,
  PUBLICATION_SORTS,
  REMINDER_KINDS,
  REMINDER_MAX_HORIZON_DAYS,
  REMINDER_SUBJECT_TYPES,
  REALTIME_DEFAULTS,
  SAVED_FILTER_VIEWS,
  SEARCH_SCOPES,
  TASK_MASS_ACTIONS,
  TASK_OPS,
  TASK_SCOPES,
  TRAVERSAL_DEFAULTS,
  TYPES_LIST_SCOPES,
  TYPE_OWNER_TYPES,
  type EtnErrorCode,
  type CommentOwnerType,
  type DuplicateSearchMode,
  type FocusDir,
  type FocusNeighbor,
  type LinkTypeFilterInput,
  type McpThoughtWriteParams,
  type SearchRequest,
  type StructureDirectionFlags,
  type SubgraphEdge,
  type ThoughtBatchOp,
  type ThoughtCopyInput,
  type ThoughtCreateInput,
  type ThoughtRef,
} from '@etn/shared';
import { ACTIVITY_LIMIT_MAX } from './domain/activity-service.js';
import {
  ICON_COLOR_MESSAGE,
  LIBRARY_ICON_MESSAGE,
  iconColorValid,
  libraryIconValid,
} from './domain/icon-view.js';
import {
  numberingRangeInvalid,
  recipeOverlap,
  summaryHasMarkdownHeadings,
} from './domain/publication-validation.js';
import { validateLayerColors } from './domain/layer-service.js';
import { TASKS_MAX_LIMIT } from './domain/task-service.js';
import type { TraversalBounds, TraverseDirection } from './domain/graph-traversal.js';
import type {
  AstTokenContext,
  QueryStats,
  ThoughtQueryOptions,
  ThoughtQueryRequest,
} from './domain/query-service.js';
import type { NeighborOptions } from './domain/thought-service.js';
import type { TaskListOptions } from './domain/task-service.js';

// ---------------------------------------------------------------------------
// Общие zod-куски (до вехи 8 — `mcp/tools/shared.ts`)
// ---------------------------------------------------------------------------

export const NetworkId = z.string().min(1);
export const ThoughtId = z.string().min(1);
export const LinkId = z.string().min(1);
export const LayerId = z.string().min(1);
export const ExpectedVersion = z.number().int().min(1).optional();

/** Проекция ответа read-инструментов (задача O12, docs/05-mcp-server.md §4.1). */
export const View = z
  .enum(MCP_VIEW_MODES)
  .optional()
  .describe(
    "Response projection: 'compact' (default, drops visual/service fields) or 'full' (legacy shape).",
  );

/** Фильтр обхода по типам связей (задача c965ad03, требование bed23c25). */
export const LinkFilter = z
  .object({
    type_ids: z.array(z.string().min(1)).optional(),
    include_structural: z.boolean().optional(),
  })
  .optional();

/** Error text shared by every `type_id`/`type` pair (task O4). */
export const TYPE_ID_TYPE_CONFLICT = 'provide at most one of type_id or type';

/** Error text shared by every `property_id`/`property` pair (задача d5ab1630). */
export const PROPERTY_ID_PROPERTY_CONFLICT = 'provide at most one of property_id or property';

// ---------------------------------------------------------------------------
// REST-источники и спецификация поля
// ---------------------------------------------------------------------------

/** Откуда REST берёт значение поля и как его коэрсит. */
export type RestSource =
  | { kind: 'param'; name?: string }
  | { kind: 'query'; name?: string; coerce?: 'int' | 'bool'; min?: number; repeatable?: boolean }
  | { kind: 'body'; name?: string }
  | { kind: 'header'; name?: string; int?: true };

/**
 * REST-спецификация одного поля. Ключи карты `rest` могут и не входить в
 * zod-схему (у REST бывают свои поля) — тогда тип задаётся `t` здесь.
 */
export interface RestFieldSpec {
  /** Источник; по умолчанию — тело запроса. */
  from?: RestSource;
  /** zod-тип поля, если его нет в общей схеме (REST-only поле). */
  t?: ZodType;
  /** Обязательно в REST (для полей вне общей схемы). */
  req?: boolean;
  /** Каноническое сообщение; шаблоны: {key}, {min}, {max}. Одно сообщение
   *  обслуживает и «поле обязательно», и «значение недопустимо» — формулируй
   *  так, чтобы оно читалось в обоих случаях (пример: `dir must be …`). */
  msg?: string;
  /** Кастомный разбор сырого значения (до zod-проверки); бросает EtnError сам. */
  parse?: (raw: unknown, requestId: string) => unknown;
  /** Дополнительная проверка после zod: вернуть текст ошибки или null. */
  check?: (value: unknown, all: Record<string, unknown>) => string | null;
}

/** Контракт входа операции: одна zod-схема + REST-карта источников. */
export interface OperationContract<S extends z.ZodObject = z.ZodObject> {
  /** Имя операции (имя MCP-инструмента или условное имя REST-операции). */
  name: string;
  /** Единая zod-схема входа (для MCP — inputSchema; для REST — типы полей). */
  schema: S;
  /** Только REST: откуда брать каждое поле HTTP-запроса. */
  rest: Partial<Record<string, RestFieldSpec>>;
}

/** Реестр контрактов по имени инструмента (для канонических ошибок MCP и
 *  для сторожа `guard-mcp-contracts-strict.test.ts`). */
export const contractsByName = new Map<string, OperationContract>();

/** Объявить контракт операции и зарегистрировать его по имени.
 *
 * Схема MCP-контракта (имя с префиксом `etn.`) автоматически делается
 * `.strict()` (задача c245e7de, после ea4581c5): неизвестный ключ
 * верхнего уровня обязан отвергаться `VALIDATION_ERROR` с `details.fields`,
 * а не молча отбрасываться. Раньше каждую точку регистрации MCP-инструмента
 * приходилось оборачивать вручную (`z.object({...}).strict()`), что легко
 * забыть — теперь гарантия идёт из контракта.
 *
 * REST-контракты (имя с префиксом `rest:`) НЕ делаются strict: их схема
 * объединяется с rest-картой, где бывают поля вне общей схемы (например,
 * `create_link` у мыслей или `colors` у слоёв) — strict на схеме дал бы ложные
 * 422 на легитимные REST-вызовы. Строгость REST держит парсер: неизвестный
 * ключ тела отвергает {@link assertKnownBodyFields} в {@link parseRest}
 * (ошибка 244859b9) — с `details.fields`/`details.allowed`, как у тел мыслей.
 *
 * ZodEffects (схема с `.refine()`) не имеет метода `.strict()`, поэтому для
 * неё нужно заранее ставить `.strict()` ДО `.refine()` (см. `*Fields` ниже —
 * все они так и устроены). Идемпотентность `.strict()` для повторных
 * применений — поведение zod 4. */
export function defineContract<S extends z.ZodObject>(
  name: string,
  schema: S,
  rest: OperationContract<S>['rest'],
): OperationContract<S> {
  const isMcp = name.startsWith('etn.');
  const strictSchema =
    isMcp && schema instanceof z.ZodObject ? (schema.strict() as unknown as S) : schema;
  const contract: OperationContract<S> = { name, schema: strictSchema, rest };
  contractsByName.set(name, contract);
  return contract;
}

/** Контракт MCP-инструмента по имени (или undefined). */
export function contractFor(name: string): OperationContract | undefined {
  return contractsByName.get(name);
}

// ---------------------------------------------------------------------------
// Канонические сообщения
// ---------------------------------------------------------------------------

/** Подстановка шаблонов `{key}`, `{min}`, `{max}`. */
export function template(text: string, vars: Record<string, string | number | bigint>): string {
  return text.replace(/\{(\w+)\}/g, (m, name: string) =>
    Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m,
  );
}

/** Минимальный срез zod-issue (zod v4 `$ZodIssue` — размеченное объединение). */
export interface ZodIssueLike {
  code: string;
  path?: Array<string | number | symbol>;
  origin?: string;
  expected?: unknown;
  received?: unknown;
  type?: string;
  minimum?: number | bigint;
  maximum?: number | bigint;
  values?: unknown[];
  keys?: unknown[];
  errors?: Array<Array<ZodIssueLike>>;
  /** Значения дискриминатора discriminated union при неизвестном значении
   *  во входе (zod 4: `invalid_union` с пустым `errors`). */
  options?: unknown[];
  /** Формы значения ветвей union, в который спустился {@link firstIssue}:
   *  нужны сообщению «не подошла ни одна форма» (в zod-issue их нет). */
  unionForms?: string[];
  /** Допустимые значения литералов ВСЕХ ветвей union на относительном пути
   *  выбранной ветви (ошибка d4d04c3b): issue ветви знает только свой литерал
   *  (`ImportSourceSchema`: `etnx_file` / `etnx_base64` на пути `kind`). */
  unionAllowed?: unknown[];
  /** Issue ветви относится к самому значению union (относительный путь пуст):
   *  сообщение строится по всем формам, а не по одной ветви. */
  unionValue?: boolean;
  /** Произвольные детали custom-issue (zod 4 `ctx.addIssue({ params })`).
   *  Переносятся в `details` ошибки — так MCP и REST отвечают одинаково. */
  params?: Record<string, unknown>;
  message: string;
}

/** Путь issue без symbol-сегментов (zod 4 допускает symbol в пути). */
function issuePathOf(issue: ZodIssueLike): Array<string | number> {
  return (issue.path ?? []).filter(
    (p): p is string | number => typeof p === 'string' || typeof p === 'number',
  );
}

/** Развернуть обёртку схемы (optional/nullable/default/readonly/catch) для
 *  навигации по пути issue. `pipe`/`transform` не разворачиваются: выход
 *  преобразования не адресует исходное значение. */
function unwrapSchemaForPath(schema: z.ZodType): z.ZodType {
  let cur = schema;
  for (let i = 0; i < 20; i += 1) {
    if (
      cur instanceof z.ZodOptional ||
      cur instanceof z.ZodNullable ||
      cur instanceof z.ZodDefault ||
      cur instanceof z.ZodReadonly ||
      cur instanceof z.ZodCatch ||
      cur instanceof z.ZodNonOptional
    ) {
      cur = cur.unwrap() as z.ZodType;
      continue;
    }
    break;
  }
  return cur;
}

/**
 * Схема по абсолютному пути issue: поле объекта, элемент массива, значение
 * record; обёртки разворачиваются. Нужна диагностике union (ошибка d4d04c3b):
 * в zod-issue нет ни литералов других ветвей, ни типа элементов ветви-массива.
 */
function schemaAtPath(
  schema: z.ZodType,
  path: Array<string | number>,
): z.ZodType | undefined {
  let cur: z.ZodType | undefined = schema;
  for (const part of path) {
    if (cur === undefined) return undefined;
    cur = unwrapSchemaForPath(cur);
    if (cur instanceof z.ZodObject) {
      if (typeof part !== 'string') return undefined;
      cur = cur.shape[part] as z.ZodType | undefined;
    } else if (cur instanceof z.ZodArray) {
      if (typeof part !== 'number') return undefined;
      cur = cur.element as z.ZodType;
    } else if (cur instanceof z.ZodRecord) {
      cur = cur.valueType as z.ZodType;
    } else {
      return undefined;
    }
  }
  return cur === undefined ? undefined : unwrapSchemaForPath(cur);
}

/** Ветви union-схемы (для литералов и форм ветвей); не union — undefined. */
function unionOptionsOf(schema: z.ZodType | undefined): z.ZodType[] | undefined {
  if (schema === undefined) return undefined;
  const unwrapped = unwrapSchemaForPath(schema);
  if (unwrapped instanceof z.ZodUnion || unwrapped instanceof z.ZodDiscriminatedUnion) {
    return unwrapped.options as z.ZodType[];
  }
  return undefined;
}

/** Относительный путь ветви, на котором она провалила литерал. Пустой путь —
 *  провал самого значения union, дискриминатором он не является. */
function literalPathKey(issue: ZodIssueLike): string | undefined {
  if (issue.code !== 'invalid_value') return undefined;
  const path = issuePathOf(issue);
  return path.length === 0 ? undefined : path.map(String).join('.');
}

/**
 * Ветвь union, чей литерал дискриминатора совпал с входом (ошибка bda0be1a):
 * при равной глубине провала сообщение первой ветви может называть литерал,
 * который на самом деле допустим (`source: { kind: 'etnx_base64' }` без
 * `content_base64` давал `Invalid source.kind.`, хотя `kind` — верный).
 * Совпадение видно по issue: совпавшая ветвь на общем литеральном пути issue
 * не даёт, а остальные падают там с `invalid_value`. Путь считается
 * дискриминатором, только если литерал объявлен минимум в двух ветвях-кандидатах
 * (по схемам): одиночный литерал одной ветви — не дискриминатор. Совпало
 * несколько ветвей или путей — выбор неоднозначен, поведение прежнее.
 */
function literalMatchedBranch(
  candidates: Array<{ index: number; issue: ZodIssueLike }>,
  branches: Array<Array<ZodIssueLike>>,
  options: z.ZodType[],
): number | undefined {
  const literalPaths = new Map<string, Array<string | number>>();
  for (const candidate of candidates) {
    for (const issue of branches[candidate.index] ?? []) {
      const key = literalPathKey(issue);
      if (key !== undefined && !literalPaths.has(key)) {
        literalPaths.set(key, issuePathOf(issue));
      }
    }
  }
  let matched: number | undefined;
  for (const [key, path] of literalPaths) {
    let declaresLiteral = 0;
    for (const candidate of candidates) {
      const option = options[candidate.index];
      if (option === undefined) continue;
      const at = schemaAtPath(option, path);
      if (at instanceof z.ZodLiteral || at instanceof z.ZodEnum) declaresLiteral += 1;
    }
    if (declaresLiteral < 2) continue;
    const failed = candidates.filter((candidate) =>
      (branches[candidate.index] ?? []).some((issue) => literalPathKey(issue) === key),
    );
    // Литерал не совпал ни с одной ветвью (нет значения/неизвестное значение) —
    // прежнее поведение: сообщение по первой ветви с перечнем `allowed`.
    if (failed.length === candidates.length) continue;
    const survived = candidates.filter((candidate) => !failed.includes(candidate));
    if (survived.length !== 1) return undefined;
    if (matched !== undefined && matched !== survived[0]!.index) return undefined;
    matched = survived[0]!.index;
  }
  return matched;
}

/**
 * Ветвь union, по которой строится сообщение: первый issue САМОЙ ГЛУБОКОЙ
 * ветви. В zod 4 пути issue ветвей относительны значению union, поэтому ветвь,
 * прошедшая глубже, даёт более точный адрес и сообщение (`synonyms: [1]` —
 * ветвь массива с путём `0`, а не ветвь строки с пустым путём). При равной
 * глубине побеждает ветвь, чей литерал дискриминатора совпал с входом
 * (ошибка bda0be1a); неоднозначно — первая ветвь (поведение прежних версий).
 */
function unionBranchIssue(
  issue: ZodIssueLike,
  options?: z.ZodType[],
): { issue: ZodIssueLike; index: number } | undefined {
  const branches = issue.errors ?? [];
  const candidates: Array<{ index: number; issue: ZodIssueLike }> = [];
  let bestDepth = -1;
  for (let index = 0; index < branches.length; index += 1) {
    const first = branches[index]?.[0];
    if (first === undefined) continue;
    const depth = issuePathOf(first).length;
    if (depth > bestDepth) {
      candidates.length = 0;
      bestDepth = depth;
    }
    if (depth === bestDepth) candidates.push({ index, issue: first });
  }
  const first = candidates[0];
  if (first === undefined) return undefined;
  let picked = first;
  if (candidates.length > 1 && options !== undefined) {
    const matched = literalMatchedBranch(candidates, branches, options);
    const candidate =
      matched === undefined ? undefined : candidates.find((item) => item.index === matched);
    if (candidate !== undefined) picked = candidate;
  }
  return { issue: picked.issue, index: picked.index };
}

/** Форма одного значения по issue ветви (`a string`, `a number`, …). */
function scalarForm(issue: ZodIssueLike): string | null {
  if (issue.code === 'invalid_type') {
    switch (issue.expected) {
      case 'string':
        return 'a string';
      case 'int':
        return 'an integer';
      case 'number':
        return 'a number';
      case 'boolean':
        return 'a boolean';
      case 'object':
        return 'an object';
      case 'null':
        return 'null';
      case 'array':
        return 'an array';
      default:
        return null;
    }
  }
  if (issue.code === 'too_small' && issue.origin === 'string') return 'a string';
  return null;
}

/** Множественная форма элемента: `a number` → `an array of numbers`. */
function arrayForm(elementForm: string | null): string | null {
  switch (elementForm) {
    case 'a string':
      return 'an array of strings';
    case 'a number':
      return 'an array of numbers';
    case 'an integer':
      return 'an array of integers';
    case 'a boolean':
      return 'an array of booleans';
    case 'an object':
      return 'an array of objects';
    case 'null':
      return 'an array of nulls';
    case 'an array':
      return 'an array of arrays';
    default:
      return null;
  }
}

/** Форма значения по схеме (публичный API zod): нужна ветви-массиву — в её
 *  issue типа элементов нет (`expected: 'array'` говорит только о контейнере). */
function schemaValueForm(schema: z.ZodType | undefined): string | null {
  if (schema === undefined) return null;
  const cur = unwrapSchemaForPath(schema);
  if (cur instanceof z.ZodString) return 'a string';
  if (cur instanceof z.ZodNumber) return 'a number';
  if (cur instanceof z.ZodBoolean) return 'a boolean';
  if (cur instanceof z.ZodObject) return 'an object';
  if (cur instanceof z.ZodNull) return 'null';
  if (cur instanceof z.ZodArray) return arrayForm(schemaValueForm(cur.element as z.ZodType));
  if (cur instanceof z.ZodLiteral) {
    const values = [...cur.values];
    return values.length === 0 ? null : values.map((value) => JSON.stringify(value)).join(' or ');
  }
  return null;
}

/**
 * Человекочитаемая форма значения ветви union (`a string`, `an object`, …).
 * Ветвь-массив описывается типом ЭЛЕМЕНТОВ (ошибка d4d04c3b): по issue элемента
 * при провале на элементе, по схеме ветви — когда не подошёл сам контейнер
 * (`expected: 'array'` тип элементов не называет). Скалярные случаи — общий
 * switch {@link scalarForm}: своя копия здесь дублировала его и расходилась
 * при правках. Тип элементов неизвестен (схема не резолвится) — прежняя
 * формулировка `an array of strings`.
 */
function branchForm(issue: ZodIssueLike, schema?: z.ZodType): string | null {
  const path = issuePathOf(issue);
  // Ветвь провалилась на своём поле: значение — объект, а если относительный
  // путь начинается с индекса — массив.
  if (path.length > 0) {
    if (typeof path[0] !== 'number') return 'an object';
    if (path.length > 1) {
      return typeof path[1] === 'number' ? 'an array of arrays' : 'an array of objects';
    }
    return arrayForm(scalarForm(issue)) ?? 'an array of strings';
  }
  const form = scalarForm(issue);
  if (form === null) {
    if (issue.code === 'invalid_value') {
      const values = issue.values ?? [];
      return values.length === 0
        ? null
        : values.map((value) => JSON.stringify(value)).join(' or ');
    }
    return null;
  }
  if (form !== 'an array') return form;
  // Ветвь-массив: issue контейнера типа элементов не называет — берём схему.
  const cur = schema === undefined ? undefined : unwrapSchemaForPath(schema);
  const element = cur instanceof z.ZodArray ? (cur.element as z.ZodType) : undefined;
  return arrayForm(schemaValueForm(element)) ?? 'an array of strings';
}

/** Формы значения, которые принимает union, — по первому issue каждой ветви.
 *  Нужны сообщению «не подошла ни одна форма»: в самом zod-issue их нет.
 *  `options` — схемы ветвей (порядок `errors` совпадает с порядком union):
 *  они уточняют тип элементов ветви-массива (ошибка d4d04c3b). */
function unionFormsOf(issue: ZodIssueLike, options?: z.ZodType[]): string[] | undefined {
  const forms: string[] = [];
  const branches = issue.errors ?? [];
  for (let index = 0; index < branches.length; index += 1) {
    const first = branches[index]?.[0];
    const form = first === undefined ? null : branchForm(first, options?.[index]);
    if (form !== null && !forms.includes(form)) forms.push(form);
  }
  return forms.length === 0 ? undefined : forms;
}

/**
 * Допустимые значения литералов union на относительном пути выбранной ветви
 * (ошибка d4d04c3b). Литерал `kind` есть в обеих ветвях `ImportSourceSchema`,
 * а issue выбранной ветви знает только свой — поэтому перечень собирается по
 * СХЕМАМ всех ветвей: литерал разрешается по тому же относительному пути и
 * там, где issue ветви ушёл на другое поле (`{ kind: 'etnx_base64' }` —
 * ветвь base64 не ругается на `kind`, но значение допустимо). Схемы ветвей
 * недоступны (union в экзотической обёртке) — запасной путь по issue ветвей
 * с тем же относительным путём. Дубли не повторяются.
 */
function unionAllowedOf(
  issue: ZodIssueLike,
  branch: ZodIssueLike,
  options: z.ZodType[] | undefined,
): unknown[] | undefined {
  if (branch.code !== 'invalid_value') return undefined;
  const path = issuePathOf(branch);
  const values: unknown[] = [];
  const add = (value: unknown): void => {
    if (!values.includes(value)) values.push(value);
  };
  let fromSchema = false;
  for (const option of options ?? []) {
    const at = schemaAtPath(option, path);
    if (at instanceof z.ZodLiteral) {
      for (const value of at.values) add(value);
      fromSchema = true;
    } else if (at instanceof z.ZodEnum) {
      for (const value of at.options) add(value);
      fromSchema = true;
    }
  }
  if (!fromSchema) {
    const target = path.map(String).join('.');
    for (const other of issue.errors ?? []) {
      for (const candidate of other) {
        if (
          candidate.code !== 'invalid_value' ||
          !Array.isArray(candidate.values) ||
          issuePathOf(candidate).map(String).join('.') !== target
        ) {
          continue;
        }
        for (const value of candidate.values ?? []) add(value);
      }
    }
  }
  return values.length === 0 ? undefined : values;
}

/** Тип фактически полученного значения по пути issue (для сообщения отказа). */
function receivedTypeAt(input: unknown, path: Array<string | number>): string | null {
  let cur: unknown = input;
  for (const part of path) {
    if (cur === null || typeof cur !== 'object') return null;
    if (Array.isArray(cur)) {
      if (typeof part !== 'number' || part < 0 || part >= cur.length) return null;
      cur = cur[part];
    } else {
      cur = (cur as Record<string, unknown>)[String(part)];
    }
    if (cur === undefined) return null;
  }
  if (cur === null) return 'null';
  if (Array.isArray(cur)) return 'array';
  return typeof cur;
}

/** Перечень форм без повторных артиклей: «a string, number or null». */
function joinForms(forms: string[]): string {
  const strip = (form: string): string => form.replace(/^(?:a|an) /, '');
  const first = forms[0]!;
  if (forms.length === 1) return first;
  const middle = forms.slice(1, -1).map(strip);
  const last = forms[forms.length - 1]!;
  return `${[first, ...middle].join(', ')} or ${last}`;
}

/**
 * Первый «полезный» issue zod-ошибки: для union — issue ветви с ПРИБАВЛЕННЫМ
 * путём самого union. В zod 4 пути issue ветвей относительны значению union,
 * и без сложения ошибка теряла адрес (`details.field = ""`, ошибка 4cc50cf8).
 * Для discriminated union с неизвестным дискриминатором zod 4 отдаёт
 * `invalid_union` с пустым `errors`: спуск невозможен, возвращается сам issue
 * (его путь адресует дискриминатор) — а не бесконечный цикл.
 *
 * `schema` — схема, которой проверялся вход: по пути union-issue она даёт
 * схемы ветвей (литералы для `details.allowed` и типы элементов массивов,
 * ошибка d4d04c3b). Схема не найдена — диагностика остаётся по issue.
 */
function firstIssue(error: z.ZodError, schema?: z.ZodType): ZodIssueLike {
  let issue = error.issues[0] as unknown as ZodIssueLike | undefined;
  let prefix: Array<string | number> = [];
  let unionForms: string[] | undefined;
  let unionAllowed: unknown[] | undefined;
  let unionValue = false;
  let cursor: z.ZodType | undefined = schema;
  while (issue !== undefined && issue.code === 'invalid_union') {
    const unionSchema =
      cursor === undefined ? undefined : schemaAtPath(cursor, issuePathOf(issue));
    const options = unionOptionsOf(unionSchema);
    // Схемы ветвей нужны выбору ветви при равной глубине (ошибка bda0be1a):
    // литерал дискриминатора резолвится в ветвях по общему относительному пути.
    const picked = unionBranchIssue(issue, options);
    if (picked === undefined) break;
    prefix = [...prefix, ...issuePathOf(issue)];
    unionForms = unionFormsOf(issue, options) ?? unionForms;
    unionAllowed = unionAllowedOf(issue, picked.issue, options) ?? unionAllowed;
    unionValue = issuePathOf(picked.issue).length === 0;
    cursor = options?.[picked.index];
    issue = picked.issue;
  }
  if (issue === undefined) return error.issues[0] as unknown as ZodIssueLike;
  if (prefix.length === 0 && unionForms === undefined && unionAllowed === undefined) {
    return issue;
  }
  const withAddress: ZodIssueLike = { ...issue, path: [...prefix, ...issuePathOf(issue)] };
  if (unionForms !== undefined) {
    withAddress.unionForms = unionForms;
    // Сообщение по всем формам уместно, только когда не подошло само значение
    // (тип/литерал); провал во внутреннем поле ветви оставляет её сообщение.
    withAddress.unionValue =
      unionValue && (issue.code === 'invalid_type' || issue.code === 'invalid_value');
  }
  if (unionAllowed !== undefined) withAddress.unionAllowed = unionAllowed;
  return withAddress;
}

/**
 * Отсутствует ли значение по пути issue во входе. zod 4 больше не кладёт в
 * issue признак `received` (в zod 3 отсутствие поля давало
 * `received === 'undefined'`), поэтому «обязательное поле не передано»
 * отличаем от «передан неверный тип» по сырому входу: `undefined` на любом
 * шаге пути означает, что поля нет. `input === undefined` (вызывающий не
 * передал вход) — не считаем отсутствием, поведение прежнее.
 */
function isAbsentIn(input: unknown, path: unknown): boolean {
  if (input === undefined) return false;
  const parts = Array.isArray(path)
    ? path.filter((p): p is string | number => typeof p === 'string' || typeof p === 'number')
    : [];
  if (parts.length === 0) return false;
  let cur: unknown = input;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object') return true;
    if (Array.isArray(cur)) {
      if (typeof part !== 'number' || part < 0 || part >= cur.length) return true;
      cur = cur[part];
    } else {
      const obj = cur as Record<string, unknown>;
      if (obj[String(part)] === undefined) return true;
      cur = obj[String(part)];
    }
  }
  return false;
}

/** Поле, к которому относится issue: путь ошибки (для вложенных — `a.b.0`),
 *  для пустого пути (union/enum) — ключ карты rest. */
function issueKey(fallback: string, issue: ZodIssueLike): string {
  const parts = issue.path?.filter(
    (p): p is string | number => typeof p === 'string' || typeof p === 'number',
  );
  if (parts !== undefined && parts.length > 0) {
    return parts.map(String).join('.');
  }
  return fallback;
}

/**
 * Ключ поля для пошаговой валидации REST-парсера. Путь zod-ошибки относителен
 * значения поля, поэтому при вложенной ошибке к нему добавляется имя верхнего
 * REST-ключа (`items` + `0.node_key` → `items.0.node_key`) — тот же полный
 * путь, что zod даёт MCP при разборе всего входа. Для скалярного поля путь
 * пуст, и ключ остаётся верхним.
 */
function restFieldIssueKey(key: string, issue: ZodIssueLike): string {
  const parts = issue.path?.filter(
    (p): p is string | number => typeof p === 'string' || typeof p === 'number',
  );
  return parts !== undefined && parts.length > 0 ? `${key}.${parts.map(String).join('.')}` : key;
}

/** Детали ошибки REST: `{ field }`, для enum — с `allowed`, для
 *  unrecognized_keys — `fields` + `allowed` (допустимые ключи). */
function issueDetails(
  key: string,
  issue: ZodIssueLike,
  allowedKeys?: string[],
): Record<string, unknown> {
  const details: Record<string, unknown> = { field: key };
  if (issue.code === 'invalid_value' && issue.values !== undefined) {
    // `unionAllowed` — литералы всех ветвей на этом относительном пути
    // (ошибка d4d04c3b); без него — значения выбранной ветви, как раньше.
    details.allowed = issue.unionAllowed ?? issue.values;
  }
  // Discriminated union с неизвестным значением (zod 4 кладёт допустимые
  // значения дискриминатора в `options`, а ветви — пустые): тот же машинный
  // перечень `allowed`, что у `invalid_value`, плюс адрес дискриминатора.
  if (issue.code === 'invalid_union' && Array.isArray(issue.options)) {
    details.allowed = issue.options;
  }
  if (issue.code === 'unrecognized_keys' && Array.isArray(issue.keys)) {
    details.fields = issue.keys;
    if (allowedKeys !== undefined) details.allowed = allowedKeys;
    delete details.field;
  }
  return details;
}

/**
 * Каноническое сообщение ошибки поля. Совпадает у обоих фасадов; по умолчанию
 * — русский wire-стиль REST-слоя, переопределяется `spec.msg` (шаблон
 * подставляется с ключом объявленного поля `specKey`, путь ошибки — для
 * значений по умолчанию и деталей). `input` — исходное значение/объект,
 * проверенный zod-схемой: по нему отличаем «обязательное поле отсутствует»
 * («{key} обязателен.», как в REST) от «передан неверный тип».
 */
export function messageForIssue(
  specKey: string,
  pathKey: string,
  spec: RestFieldSpec | undefined,
  field: ZodType | undefined,
  issue: ZodIssueLike,
  input?: unknown,
): string {
  const vars: Record<string, string | number | bigint> = { key: pathKey };
  // Ключ подстановки в сообщение обязан совпадать у REST и MCP. Путь zod-ошибки
  // REST относителен значению поля, поэтому непустой путь (даже длиной 1, как у
  // record-поля: `tables` + `t1`) — это вложенная ошибка, и берём полный путь
  // `pathKey` (`tables.t1`), как его видит MCP при разборе всего входа; только
  // пустой путь (ошибка на самом поле) остаётся верхним REST-ключом `specKey`.
  const keyVars: Record<string, string | number | bigint> =
    Array.isArray(issue.path) && issue.path.length > 0 ? vars : { key: specKey };
  if (issue.code === 'custom') {
    return issue.message;
  }
  // Отказ значения самого union-поля (ошибка 4cc50cf8): issue ветви не знает
  // о других формах, поэтому сообщение строится по формам ВСЕХ ветвей и
  // называет фактически полученный тип. Для отсутствующего значения остаётся
  // прежний «{key} is required.» — адрес теперь есть, и `isAbsentIn` работает.
  if (
    issue.unionValue === true &&
    issue.unionForms !== undefined &&
    !isAbsentIn(input, issue.path)
  ) {
    const received = receivedTypeAt(input, issuePathOf(issue));
    const suffix = received === null ? '' : ` (received ${received})`;
    return template('{key} must be ' + joinForms(issue.unionForms) + suffix + '.', keyVars);
  }
  if (issue.code === 'invalid_type') {
    if (isAbsentIn(input, issue.path)) {
      return template(spec?.msg ?? '{key} is required.', keyVars);
    }
    const nulls = field !== undefined && field.safeParse(null).success;
    const suffix = nulls ? ' or null' : '';
    switch (issue.expected) {
      case 'string':
        return template(spec?.msg ?? `{key} must be a string${suffix}.`, keyVars);
      case 'int':
      case 'number':
        return template(spec?.msg ?? `{key} must be an integer${suffix}.`, keyVars);
      case 'boolean':
        return template(spec?.msg ?? `{key} must be a boolean${suffix}.`, keyVars);
      case 'array':
        return template(spec?.msg ?? '{key} must be an array of strings.', keyVars);
      case 'object':
        return template(spec?.msg ?? '{key} must be an object.', keyVars);
      default:
        return template(spec?.msg ?? 'Invalid {key}.', keyVars);
    }
  }
  if (issue.code === 'too_small') {
    if (issue.origin === 'string') {
      return template(spec?.msg ?? '{key} is required.', keyVars);
    }
    if (issue.origin === 'array') {
      return template(spec?.msg ?? '{key} must be a non-empty array.', keyVars);
    }
    return template(spec?.msg ?? '{key} must be an integer not less than {min}.', {
      ...vars,
      min: issue.minimum ?? 0,
    });
  }
  if (issue.code === 'too_big') {
    if (issue.origin === 'array') {
      return template(spec?.msg ?? '{key} must contain at most {max} items.', {
        ...vars,
        max: issue.maximum ?? 0,
      });
    }
    return template(spec?.msg ?? '{key} must be an integer not greater than {max}.', {
      ...vars,
      max: issue.maximum ?? 0,
    });
  }
  if (issue.code === 'invalid_value') {
    return template(spec?.msg ?? 'Invalid {key}.', keyVars);
  }
  if (issue.code === 'unrecognized_keys') {
    const keys = Array.isArray(issue.keys) ? issue.keys.map(String).join(', ') : '';
    return template(spec?.msg ?? 'Unknown fields: {keys}.', { ...keyVars, keys });
  }
  return template(spec?.msg ?? 'Invalid {key}.', keyVars);
}

/** `EtnError` канонической ошибки поля с деталями и requestId. */
function fieldError(
  requestId: string,
  key: string,
  message: string,
  details: Record<string, unknown>,
): EtnError {
  return new EtnError('VALIDATION_ERROR', message, details, requestId);
}

// ---------------------------------------------------------------------------
// REST-парсер
// ---------------------------------------------------------------------------

/** Проверка, что тело запроса — JSON-объект (BAD_REQUEST, как раньше). */
function bodyObject(body: unknown, requestId: string): Record<string, unknown> {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new EtnError('BAD_REQUEST', 'Request body must be a JSON object.', undefined, requestId);
  }
  return body as Record<string, unknown>;
}

/**
 * Разобрать REST-запрос по контракту: достаёт каждое поле из объявленного
 * источника, коэрсит, валидирует zod-типом из общей схемы (или `t` из карты)
 * и бросает каноническую `VALIDATION_ERROR`. Возвращает проверенный плоский
 * вход с именами полей схемы.
 */
export function parseRest<S extends z.ZodObject>(
  contract: OperationContract<S>,
  req: FastifyRequest,
): z.infer<S> & Record<string, unknown> {
  const requestId = req.id;
  const out: Record<string, unknown> = {};
  let body: Record<string, unknown> | undefined;
  const restEntries = Object.entries(contract.rest) as [string, RestFieldSpec][];
  const hasBodyFields = restEntries.some(([, spec]) => (spec.from?.kind ?? 'body') === 'body');

  // Тело читается заранее, если контракт объявляет в нём хотя бы одно поле:
  // неизвестный ключ — каноническая 422 с `details.fields` (что пришло) и
  // `details.allowed` (что допустимо), а не молчаливое отбрасывание (ошибка
  // 244859b9, требование 40efde41). Механика общая для всех REST-тел — та же,
  // что у тел мыслей после d9ba9e68, но без ручного вызова в каждом роуте.
  if (hasBodyFields) {
    body = bodyObject(req.body ?? {}, requestId);
    assertKnownBodyFields(contract, body, requestId);
  }

  for (const [key, spec] of restEntries) {
    const from = spec.from ?? { kind: 'body' };
    let raw: unknown;
    if (from.kind === 'body') {
      if (body === undefined) body = bodyObject(req.body ?? {}, requestId);
      raw = body[from.name ?? key];
    } else if (from.kind === 'param') {
      raw = (req.params as Record<string, unknown>)[from.name ?? key];
    } else if (from.kind === 'query') {
      raw = (req.query as Record<string, unknown>)[from.name ?? key];
    } else {
      raw = req.headers[(from.name ?? key).toLowerCase()];
    }

    const shape = contract.schema.shape as Record<string, ZodType>;
    const field: ZodType | undefined = shape[key] ?? spec.t;
    // Обязательность: явный `req` или поле ОБЩЕЙ схемы без optional().
    // Поля, заданные только в REST-карте (`t`), по умолчанию необязательны.
    const schemaRequired = field !== undefined && shape[key] !== undefined && !field.isOptional();

    if (raw === undefined) {
      if (from.kind === 'query' && from.repeatable === true) {
        out[key] = [];
        continue;
      }
      const required = spec.req ?? schemaRequired;
      if (required) {
        throw fieldError(requestId, key, template(spec.msg ?? '{key} is required.', { key }), {
          field: from.kind === 'header' ? (from.name ?? key) : key,
        });
      }
      continue;
    }

    let value: unknown = raw;
    if (spec.parse !== undefined) {
      value = spec.parse(raw, requestId);
    } else if (from.kind === 'query') {
      const first = Array.isArray(raw) ? raw[0] : raw;
      if (from.coerce === 'int') {
        const parsed =
          typeof first === 'string' && first !== '' ? Number.parseInt(first, 10) : Number.NaN;
        const min = from.min ?? 0;
        if (!Number.isFinite(parsed) || parsed < min) {
          throw fieldError(
            requestId,
            key,
            template(spec.msg ?? '{key} must be an integer not less than {min}.', { key, min }),
            { field: key },
          );
        }
        value = parsed;
      } else if (from.coerce === 'bool') {
        if (first === 'true' || first === '1') value = true;
        else if (first === 'false' || first === '0') value = false;
        else {
          throw fieldError(
            requestId,
            key,
            template(spec.msg ?? 'Parameter {key} must be a boolean (true/false).', { key }),
            { field: key },
          );
        }
      } else if (from.repeatable === true) {
        value =
          typeof raw === 'string'
            ? raw.length > 0
              ? [raw]
              : []
            : Array.isArray(raw)
              ? raw.filter((item): item is string => typeof item === 'string' && item.length > 0)
              : [];
      }
    } else if (from.kind === 'header' && from.int === true) {
      const first = Array.isArray(raw) ? raw[0] : raw;
      const trimmed = typeof first === 'string' ? first.trim() : '';
      if (!/^\d+$/.test(trimmed)) {
        throw fieldError(
          requestId,
          key,
          template(spec.msg ?? 'If-Match header must contain an integer version.', { key }),
          { field: from.name ?? key },
        );
      }
      value = Number.parseInt(trimmed, 10);
    }

    if (field !== undefined) {
      const res = field.safeParse(value);
      if (!res.success) {
        const issue = firstIssue(res.error, field);
        const fieldKey = restFieldIssueKey(key, issue);
        // Путь zod-ошибки REST относителен значению поля: при вложенной ошибке
        // (`fieldKey !== key`) заблуждение не о самом поле, а о его элементе —
        // сообщение и тип строятся по полному пути и объявленной спецификации
        // ЭТОГО пути, а не верхнего ключа (`contract.rest` объявляет только
        // верхние ключи, так что для вложенного пути spec/field не находятся —
        // ровно как у MCP). Иначе (ошибка на самом поле) — его spec и тип.
        const nested = fieldKey !== key;
        const issueSpec = nested ? contract.rest[fieldKey] : spec;
        const issueField = nested ? undefined : field;
        throw fieldError(
          requestId,
          fieldKey,
          messageForIssue(key, fieldKey, issueSpec, issueField, issue, value),
          issueDetails(fieldKey, issue),
        );
      }
      value = res.data;
    }

    if (spec.check !== undefined) {
      const message = spec.check(value, out);
      if (message !== null) {
        throw fieldError(requestId, key, template(message, { key }), { field: key });
      }
    }
    out[key] = value;
  }

  // Кросс-полевые refine общей схемы (XOR type_id/type и т.п.) — применяются
  // и к REST: то же сообщение, что в MCP. MCP-контракты теперь `.strict()`
  // (задача c245e7de), но REST-карта может объявлять поля вне общей схемы
  // (`colors` у слоёв, `create_link` у мыслей, `ordered_ids` у pins). Чтобы
  // strict не ругался на легитимные REST-only поля и одновременно отвергал
  // лишние ключи в body (тест 0.4.3 «REST thoughts/query rejects unknown body
  // keys with 422»), парсим схемой объединение body+out, но исключаем из
  // него поля, объявленные ТОЛЬКО в rest-карте: они легитимны для REST,
  // уже провалидированы поштучно в цикле выше и попадут в `out`.
  const restOnlyFields = new Set<string>(
    Object.keys(contract.rest).filter((k) => !(k in contract.schema.shape)),
  );
  const rawMerged = body === undefined ? out : { ...body, ...out };
  const merged: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawMerged)) {
    if (restOnlyFields.has(k)) continue;
    merged[k] = v;
  }
  const res = contract.schema.safeParse(merged);
  if (!res.success) {
    const issue = firstIssue(res.error, contract.schema);
    if (issue.code === 'custom') {
      // Симметрично MCP: `params` custom-issue уходят в `details`.
      throw new EtnError('VALIDATION_ERROR', issue.message, issue.params, requestId);
    }
    const fieldKey = issueKey('', issue);
    const spec = contract.rest[fieldKey];
    const allowedKeys = [
      ...Object.keys(contract.schema.shape),
      ...Object.keys(contract.rest),
    ].filter((k, i, arr) => arr.indexOf(k) === i);
    throw fieldError(
      requestId,
      fieldKey,
      messageForIssue(fieldKey, fieldKey, spec, undefined, issue, merged),
      issueDetails(fieldKey, issue, allowedKeys),
    );
  }
  // Возвращается `out`, а не `res.data`: схема отбрасывает неизвестные поля,
  // а в REST-карте бывают поля вне схемы (например, `colors` у слоёв).
  return out as z.infer<S> & Record<string, unknown>;
}

/**
 * Каноническая ошибка валидации для MCP: та же схема, то же сообщение, что
 * дал бы REST на том же входе. Используется перехватчиком `tools/call`
 * (mcp/server.ts) — SDK-текст ошибки схемы заменяется единым.
 */
export function mcpValidationError(contract: OperationContract, args: unknown): EtnError | null {
  const res = contract.schema.safeParse(args);
  if (res.success) {
    return null;
  }
  const issue = firstIssue(res.error, contract.schema);
  if (issue.code === 'custom') {
    // `params` custom-issue (zod 4) — машинные детали правила; их же отдаёт
    // REST-парсер в `details` (например, форма `value` у `contains`,
    // ошибка 9420a34c). Без переноса MCP терял бы `details`, и паритет
    // фасадов ломался бы на тексте, а не на контракте.
    return new EtnError('VALIDATION_ERROR', issue.message, issue.params);
  }
  const fieldKey = issueKey('', issue);
  const spec = contract.rest[fieldKey];
  const shape = contract.schema.shape as Record<string, ZodType>;
  return new EtnError(
    'VALIDATION_ERROR',
    messageForIssue(fieldKey, fieldKey, spec, shape[fieldKey], issue, args),
    issueDetails(fieldKey, issue),
  );
}

// ===========================================================================
// Область: слои (13-layers.md §2–10; REST — routes/layers.ts, MCP — tools/layers.ts)
// ===========================================================================

/** REST `GET /networks/:networkId/layers` = MCP `etn.layers.list`. */
export const LayersList = defineContract(
  'etn.layers.list',
  z.object({
    network_id: NetworkId,
    include_service: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    include_service: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/** Общие поля чтения диффа (REST `/layers/:layerId/diff[/doc]` = MCP `etn.layers.diff[_doc]`). */
const LayersDiffFields = z.object({
  network_id: NetworkId,
  layer_id: LayerId,
});
/**
 * Структурный дифф слоя (задача ddb67ddc): к общим полям добавлены выбор
 * секций и keyset-пагинация. В MCP вызов без параметров отдаёт первую страницу
 * (дефолтный лимит) + counts по всем секциям. В REST отсутствие ВСЕХ трёх
 * полей сохраняет прежний полный отчёт — текущий клиент не ломается.
 */
export const LayersDiff = defineContract(
  'etn.layers.diff',
  LayersDiffFields.extend({
    sections: z.array(z.enum(LAYER_DIFF_SECTIONS)).optional(),
    limit: z.number().int().min(1).max(LAYER_DIFF_MAX_LIMIT).optional(),
    cursor: z.string().min(1).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    // `repeatable` — `?sections=links.removed&sections=links.added`; без
    // параметра парсер кладёт `[]` («все секции»).
    sections: { from: { kind: 'query', repeatable: true } },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    cursor: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw !== '' ? raw : undefined),
    },
  },
);
export const LayersDiffDoc = defineContract('etn.layers.diff_doc', LayersDiffFields, {
  network_id: { from: { kind: 'param', name: 'networkId' } },
  layer_id: { from: { kind: 'param', name: 'layerId' } },
});

/**
 * По-мысленный текстовый дифф слоя против родителя (задача 52c776f1):
 * `GET /networks/:networkId/layers/:layerId/diff/thought/:thoughtId`.
 * Сервер читает одну мысль в обоих контекстах и отдаёт пары «основа/слой»
 * в готовом для построчного диффа виде (REST-only; MCP-паритет не нужен —
 * сценарий обслуживает GUI-диалог).
 */
export const LayersDiffThought = defineContract(
  'etn.layers.diff_thought',
  LayersDiffFields.extend({ thought_id: ThoughtId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    thought_id: { from: { kind: 'param', name: 'thoughtId' } },
  },
);

/** REST `POST /networks/:networkId/layers` = MCP `etn.layers.create`. */
export const LayersCreate = defineContract(
  'etn.layers.create',
  z.object({
    network_id: NetworkId,
    title: z.string().min(1),
    parent_id: LayerId.optional(),
    comment: z.string().nullable().optional(),
    git_branch: z.string().nullable().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    title: { from: { kind: 'body' }, msg: 'title is required.' },
    parent_id: { from: { kind: 'body' } },
    comment: { from: { kind: 'body' } },
    git_branch: { from: { kind: 'body' } },
    // REST-only: цвета нового слоя (0.6.4, §2.2a) — проверяет домен.
    colors: { from: { kind: 'body' }, parse: (raw) => validateLayerColors(raw ?? null) },
  },
);

/** REST `PATCH /networks/:networkId/layers/:layerId` = MCP `etn.layers.update`. */
export const LayersUpdate = defineContract(
  'etn.layers.update',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
    title: z.string().min(1).optional(),
    comment: z.string().nullable().optional(),
    expected_version: ExpectedVersion,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    title: { from: { kind: 'body' } },
    comment: { from: { kind: 'body' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    // REST-only: полная замена набора цветов (null → дефолт темы).
    colors: { from: { kind: 'body' }, parse: (raw) => validateLayerColors(raw) },
  },
);

/** REST `DELETE /networks/:networkId/layers/:layerId` = MCP `etn.layers.delete`. */
export const LayersDelete = defineContract(
  'etn.layers.delete',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
    cascade: z.number().int().min(0).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    cascade: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

/** REST `POST /networks/:networkId/layers/:layerId/select` = MCP `etn.layers.select`. */
export const LayersSelect = defineContract(
  'etn.layers.select',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
  },
);

/** REST `POST /networks/:networkId/layers/:layerId/merge` = MCP `etn.layers.merge`. */
export const LayersMerge = defineContract(
  'etn.layers.merge',
  z
    .object({
      network_id: NetworkId,
      layer_id: LayerId,
      tables: z.record(z.string(), z.array(z.string().min(1))).optional(),
      // Задача f5c363a3: слияние ОДНОЙ мысли — сервер сам собирает замкнутое
      // подмножество её строк; `mode` выбирает, что делать с конфликтом.
      thought_id: ThoughtId.optional(),
      mode: z.enum(LAYER_THOUGHT_MERGE_MODES).optional(),
    })
    .refine((v) => v.mode === undefined || v.thought_id !== undefined, {
      message: 'merge mode is set only together with thought_id.',
      path: ['mode'],
    })
    .refine((v) => v.thought_id === undefined || v.tables === undefined, {
      message: 'thought_id and tables are mutually exclusive: either a thought or a set of rows.',
      path: ['thought_id'],
    }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    tables: { from: { kind: 'body' }, msg: 'tables must be an object { table: [id, …] }.' },
    thought_id: { from: { kind: 'body' } },
    mode: { from: { kind: 'body' } },
  },
);

/**
 * REST `POST /networks/:networkId/layers/:layerId/discard` = MCP
 * `etn.layers.discard` (задача f5c363a3, вариант «Отказаться от изменений»).
 *
 * Физически удаляет из слоя ВСЕ строки одной мысли (мысль, синонимы, значения
 * свойств, комментарии с целями, вложения и её рёбра). Основа не затрагивается;
 * мысль возвращается к состоянию основы, созданная только в слое — исчезает.
 * Деструктивно, поэтому в GUI требует подтверждения.
 */
export const LayersDiscard = defineContract(
  'etn.layers.discard',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
    thought_id: ThoughtId,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
    thought_id: { from: { kind: 'body' } },
  },
);

/**
 * `etn.layers.conflicts` (задача 7cc34cf4, 13-layers.md §8.5) — MCP-действие и
 * REST `GET /networks/:networkId/layers/:layerId/conflicts` (задача aef43f72).
 *
 * Read-only предпросмотр будущего отказа слияния: строки слоя, чей
 * `base_version` отстал от текущей версии той же строки в предке. Пробное
 * слияние для этой проверки не годится — слой без конфликтов слился бы рано.
 * Оба пути читают один домен (`listPendingMergeConflicts`) и отвечают одним
 * отчётом `LayerPendingConflictsReport`; побочных записей нет.
 */
export const LayersConflicts = defineContract(
  'etn.layers.conflicts',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    layer_id: { from: { kind: 'param', name: 'layerId' } },
  },
);

/**
 * MCP `etn.layers.reset_override` (задача 7cc34cf4, 13-layers.md §8.5).
 *
 * Сброс перекрытия выбранных строк слоя: `base_version` теневой строки
 * переставляется на текущую версию строки в предке; содержимое слоя
 * сохраняется, основа не меняется. Деструктивно по смыслу (теряется сигнал
 * «основа менялась»), поэтому требует `confirm: true` на верхнем уровне
 * `etn.ops`. Адресует конкретные строки, не слой целиком. MCP-only.
 */
export const LayersResetOverride = defineContract(
  'etn.layers.reset_override',
  z.object({
    network_id: NetworkId,
    layer_id: LayerId,
    tables: z.record(z.string(), z.array(z.string().min(1)).min(1)),
  }),
  {
    tables: { from: { kind: 'body' }, msg: 'tables must be an object { table: [id, …] }.' },
  },
);

// ===========================================================================
// Область: мысли — чтение (tools/thoughts-read.ts; REST-аналоги ниже по файлу)
// ===========================================================================

/**
 * AST-тело отбора (0.13.1, задача cb78315b; сущность «Модель отбора (AST) и её
 * wire-формат» 489c394f). Wire-формат `{ version, filter, sort? }` исполняется
 * единым движком (требование 76e30d9a). Строгую проверку формы (неизвестные
 * поля на любом уровне, версия, согласованность оператора листа и под-выборки)
 * делает доменный `parseFilterAst` — здесь схема лишь фиксирует «объект» и
 * рекламирует форму в `tools/list`, чтобы не дублировать разбор и держать одну
 * каноническую диагностику `VALIDATION_ERROR` для REST и MCP.
 */
const FilterAstBody = z
  .record(z.string(), z.unknown())
  .describe('AST view body; grammar — etn.guide { topic: "thoughts.query" }.');

/**
 * Плоские МЫСЛЕВЫЕ параметры точки поиска, несовместимые с `ast`
 * (требование b91336e7, ADR 7581ac14, задача d5e8ddc1): мыслевые настройки
 * идут ЛИБО деревом `ast`, ЛИБО плоскими полями. Корпусные (`q`, `scope`,
 * `link_type_id`, `author_id`, `editor_id`) с `ast` совместимы всегда и сюда
 * не входят.
 */
const SEARCH_AST_EXCLUSIVE_PARAMS = [
  'type_id',
  'type',
  'show_inactive',
  'trashed',
  'in_subtree_of',
  'in',
  'from_thought_id',
] as const;

const SearchFields = z
  .object({
    // Сеть обязательна, но в форме XOR: либо одна (`network_id`), либо веер
    // (`network_ids`). JSON Schema не умеет «хотя бы одно из двух required» —
    // обязательность выражена описанием каждого поля (ошибка 99f27451:
    // раньше она была видна только в рантайме).
    network_id: NetworkId.optional().describe(
      'Single network. Provide either `network_id` or `network_ids` — one is required.',
    ),
    network_ids: z
      .array(NetworkId)
      .optional()
      .describe(
        'Fan-out over networks. Provide either `network_ids` or `network_id` — one is required.',
      ),
    /**
     * AST-условие мыслевых настроек отбора (профиль `thoughts`): подкорень,
     * типы мыслей, «показывать неактуальные», «корзина» (требование b91336e7,
     * ADR 7581ac14, задача d5e8ddc1). Валидируется профилем `thoughts` и
     * исполняется единым движком отбора; корпусные параметры совместимы всегда.
     */
    ast: FilterAstBody.optional(),
    query: z.string().min(1),
    scope: z.enum(SEARCH_SCOPES).optional(),
    in_subtree_of: ThoughtId.optional(),
    type_id: ThoughtId.nullable().optional(),
    type: z.string().min(1).optional(),
    author_id: z.string().optional(),
    editor_id: z.string().optional(),
    // Мысль-фокус карты — контекст разрешения токенов `$thought*` в `ast`
    // (задача 2220340b, паритет с REST `RestSearchQuery.focus_thought_id`).
    // КОРПОРАТИВНЫЙ к мыслевым настройкам: НЕ входит в XOR-список
    // `SEARCH_AST_EXCLUSIVE_PARAMS` — совместим с `ast` и с плоскими
    // параметрами, как в REST.
    focus_thought_id: ThoughtId.optional(),
    show_inactive: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  })
  // `.strict()` (ошибка c245e7de, после ea4581c5): неизвестный ключ верхнего
  // уровня → VALIDATION_ERROR. До `.refine()` — порядок обязателен в zod 4.
  .strict()
  .refine((v) => v.type_id === undefined || v.type === undefined, {
    message: TYPE_ID_TYPE_CONFLICT,
  })
  // Задача d5e8ddc1, требование b91336e7: `ast` XOR плоские МЫСЛЕВЫЕ параметры.
  // Корпусные (`query`, `scope`, `author_id`, `editor_id`) с `ast` допустимы.
  // `type_id === null` трактуется как «не указан» (nullable-форма MCP).
  .refine(
    (v) =>
      v.ast === undefined ||
      ((v.type_id === undefined || v.type_id === null) &&
        v.type === undefined &&
        v.show_inactive === undefined &&
        v.in_subtree_of === undefined),
    {
      message: `The ast field is incompatible with flat thought parameters (${SEARCH_AST_EXCLUSIVE_PARAMS.join(
        ', ',
      )}): provide either ast or flat parameters.`,
    },
  )
  // Задача eb1a3f43, требование c98d5d19: веерный режим — `network_ids`
  // рядом с `network_id`, но XOR: либо одна сеть, либо список. Парсер
  // repeatable создаёт `network_ids: []` при отсутствии параметра в query —
  // пустой массив трактуется как «не указан».
  .refine((v) => v.network_id === undefined || (v.network_ids?.length ?? 0) === 0, {
    message: 'Provide either network_id or network_ids, not both.',
  })
  .refine((v) => v.network_id !== undefined || (v.network_ids?.length ?? 0) > 0, {
    message: 'network_id or network_ids is required.',
  });
export const ThoughtsSearch = defineContract('etn.thoughts.search', SearchFields, {});

/** Допустимые поля одного условия отбора по свойству (контракт `etn.thoughts.query`). */
const QUERY_PROPERTY_CONDITION_KEYS = ['property_id', 'property', 'direction', 'operator', 'value'] as const;

/**
 * Строгая форма `value` для операторов, которым значение НУЖНО (всё, кроме
 * пары наличия) — по ней идёт refine ниже.
 */
const QUERY_PROPERTY_VALUE = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string().min(1)).min(1),
]);

/**
 * Полная форма `value` для `inputSchema` (стандарт 75f38020 §2: схема —
 * контракт вызова, ради бюджета не урезается; замечание верификатора круга 3
 * по ошибке 40c76144). Помимо значений сравнений принимает presence-формы
 * `null`, объект и любой массив: `is_empty`/`not_empty` значение игнорируют
 * (паритет с REST), и схема не должна отвергать шумовой `value` до refine.
 * Для сравнений допустимость проверяет {@link QUERY_PROPERTY_VALUE}.
 */
const QUERY_PROPERTY_VALUE_SCHEMA = z
  .union([z.string(), z.number(), z.boolean(), z.array(z.unknown()), z.object({}), z.null()])
  .describe('presence ignores it');

const QueryPropertyFields = z
  .object({
    property_id: z.string().min(1).optional(),
    property: z.string().min(1).optional(),
    // Техническая сторона свойства-связи (требование 39e75e8f): `out` —
    // владелец источник ребра, `in` — цель. Без неё имя разрешается по паре
    // имён (прямое — источник, обратное — цель); симметричное имя — обе
    // стороны. Нужен только при совпадении имён РАЗНЫХ свойств.
    direction: z.enum(['out', 'in']).optional().describe(
      'Link-property side: out — source, in — target. Omitted: name pair; symmetric — both sides.',
    ),
    // Канон плоской формы — один источник `FLAT_PROPERTY_OPS` (задача
    // 40c76144, требование 00eb824b): состав операторов совпадает с REST
    // `STRUCTURE_PROPERTY_OPS`, паритет держит сторож
    // `guard-flat-property-operators.test.ts`. Применимость оператора к
    // природе свойства проверяет движок (`OPS_BY_VALUE_TYPE`) — одинаково
    // для MCP и REST.
    operator: z.enum(FLAT_PROPERTY_OPS),
    // Форма `value` описана схемой (QUERY_PROPERTY_VALUE_SCHEMA): читаемый
    // union + presence-формы. Для пары наличия (`is_empty`/`not_empty`)
    // значение НЕ НУЖНО, и любая переданная форма — включая `null` и объект —
    // молча игнорируется (REST-разбор `parsePropertyCondition` ведёт себя так
    // же). Строгая форма для остальных операторов проверяется отдельным
    // refine ниже — контракт не ослаблен, но и presence не отвергается из-за
    // шумового `value`.
    value: QUERY_PROPERTY_VALUE_SCHEMA.optional(),
  })
  // `.passthrough()` до refine (ошибка f4580fff, 0.12.1): zod по умолчанию
  // ВЫРЕЗАЕТ неизвестные ключи ещё до проверок, поэтому refine по `Object.keys`
  // на обычном объекте их не увидел бы (проверял бы уже очищенное значение).
  // passthrough сохраняет лишние ключи в разобранном значении — следующий
  // refine отвергает условие с полем вне контракта (в т.ч. `key`). `.strict()`
  // не ставим: он добавляет `additionalProperties: false` в `inputSchema` и
  // раздувает бюджет `tools/list` (сторож `mcp-telemetry`), а passthrough
  // решает задачу тем же refine.
  .passthrough()
  .refine((v) => v.property_id === undefined || v.property === undefined, {
    message: PROPERTY_ID_PROPERTY_CONFLICT,
  })
  // Неизвестное поле условия (напр. `key` вместо `property`) — явная
  // `VALIDATION_ERROR`, а не молчаливое вырезание (ошибка f4580fff, 0.12.1).
  // Принцип «не игнорировать молча»: даже при валидном адресе лишнее поле
  // отвергается, а не теряется. Поля `key` контрактом не предусмотрено.
  .refine(
    (v) =>
      Object.keys(v).every((k) => (QUERY_PROPERTY_CONDITION_KEYS as readonly string[]).includes(k)),
    {
      error: (iss) => {
        const unknown = Object.keys((iss.input ?? {}) as Record<string, unknown>).filter(
          (k) => !(QUERY_PROPERTY_CONDITION_KEYS as readonly string[]).includes(k),
        );
        return (
          `Property condition contains unknown fields: ${unknown.join(', ')}. ` +
          `Allowed: ${QUERY_PROPERTY_CONDITION_KEYS.join(', ')}.`
        );
      },
    },
  )
  // Условие обязано адресовать свойство: `property_id` или имя `property`
  // (ошибки 090d0242/4f17cb73, 0.12.1). Иначе условие теряло бы адрес и
  // молча выпадало из отбора, расширяя его до всей сети — теперь это явная
  // `VALIDATION_ERROR`.
  .refine((v) => v.property_id !== undefined || v.property !== undefined, {
    message: 'Provide property_id or property in the property condition.',
  })
  // `contains` принимает ТОЛЬКО строку (ошибка 9420a34c): массив молча
  // stringify-ился (`String(['al','pha'])` → `"al,pha"`) и отбор давал пустой
  // результат, а `['alpha']` проходил случайно. Число/объект/`null` — та же
  // явная ошибка. Проверка стоит ДО refine «value обязателен», чтобы и
  // отсутствующее значение получало общий с REST текст. Детали (`params`)
  // переносятся в `details` в {@link mcpValidationError} — MCP и REST отвечают
  // одинаково. Presence-пару правило не затрагивает: её `value` игнорируется.
  .superRefine((v, ctx) => {
    if (v.operator !== 'contains' || typeof v.value === 'string') return;
    ctx.addIssue({
      code: 'custom',
      path: ['value'],
      message: FLAT_PROPERTY_CONTAINS_VALUE_MESSAGE,
      params: { ...FLAT_PROPERTY_CONTAINS_VALUE_DETAILS },
    });
  })
  // Значение обязательно для всех операторов, кроме пары наличия (задача
  // 40c76144): `is_empty`/`not_empty` решают по строке значения, `value` им
  // не нужен (переданное игнорируется). Без этого refine отсутствие значения
  // у сравнения давало бы ошибку позже и с менее понятным текстом.
  .refine((v) => v.operator === 'is_empty' || v.operator === 'not_empty' || v.value !== undefined, {
    message: 'Provide the property condition value (except for is_empty/not_empty operators).',
  })
  // Форма значения для сравнений — прежний контракт (скаляр или непустой
  // массив строк). Presence сюда не входит: `is_empty`/`not_empty` принимают
  // `value` любой формы (включая `null`/объект) и игнорируют его — паритет с
  // REST-разбором, где для пары наличия значение тоже не читается.
  .refine(
    (v) =>
      v.operator === 'is_empty' ||
      v.operator === 'not_empty' ||
      QUERY_PROPERTY_VALUE.safeParse(v.value).success,
    {
      message: 'value must be a string, number, boolean or a non-empty array of strings.',
    },
  );
/**
 * Старые критерии выборки, с которыми `ast` несовместим (требование 91983c20,
 * задача cb78315b): отбор выражается ЛИБО деревом `ast`, ЛИБО плоскими полями,
 * но не обоими сразу — одновременная передача молча теряла бы часть намерения.
 * `sort`/`order`/`limit`/`offset`/`count`/`cursor` сюда НЕ входят: это страница
 * (пагинация и сортировка), а не критерии.
 *
 * `link_filter` тоже НЕ входит (задача c5381a2d): это ФАСАДНОЕ пред-сужение,
 * применяемое ПОВЕРХ критериев AST (требование 3482a399) — движок связку
 * «`ast` + `link_filter`» поддерживает, и REST `POST /thoughts/query` её
 * допускает. Паритет MCP↔REST.
 */
const LEGACY_QUERY_CRITERIA = [
  'in_subtree_of',
  'max_depth',
  'type_id',
  'type',
  'active',
  'trashed',
  'keywords',
  'properties',
  'created_after',
  'created_before',
  'updated_after',
  'updated_before',
  'author_id',
  'editor_id',
] as const;

const QueryFields = z
  .object({
    // XOR сети — как в `SearchFields`: обязательность несёт описание полей
    // (JSON Schema не выражает «хотя бы одно из двух required», ошибка 99f27451).
    network_id: NetworkId.optional().describe(
      'Single network. Provide either `network_id` or `network_ids` — one is required.',
    ),
    network_ids: z
      .array(NetworkId)
      .optional()
      .describe(
        'Fan-out over networks. Provide either `network_ids` or `network_id` — one is required.',
      ),
    ast: FilterAstBody.optional(),
    in_subtree_of: ThoughtId.optional(),
    max_depth: z.number().int().min(1).max(TRAVERSAL_DEFAULTS.MAX_DEPTH).optional(),
    type_id: z.array(z.string().min(1)).optional(),
    type: z.array(z.string().min(1)).optional(),
    active: z.enum(['true', 'false', 'any']).optional(),
    trashed: z.enum(['true', 'false', 'any']).optional(),
    keywords: z.string().min(1).optional(),
    properties: z.array(QueryPropertyFields).optional(),
    created_after: z.string().min(1).optional(),
    created_before: z.string().min(1).optional(),
    updated_after: z.string().min(1).optional(),
    updated_before: z.string().min(1).optional(),
    author_id: z.string().optional(),
    editor_id: z.string().optional(),
    link_filter: LinkFilter,
    sort: z.enum(['title', 'created_at', 'updated_at']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
    // Требование 5adebf61: COUNT только по явному флагу (по умолчанию total=null).
    count: z.boolean().optional(),
    // Требование 3f2fdc41: keyset-курсор продолжения страницы.
    cursor: z.string().min(1).optional(),
  })
  // `.strict()` (ошибка c245e7de, после ea4581c5): до `.refine()`.
  .strict()
  .refine((v) => v.type_id === undefined || v.type === undefined, {
    message: TYPE_ID_TYPE_CONFLICT,
  })
  // Задача cb78315b (требование 91983c20): `ast` XOR старые критерии —
  // смешение молча теряло бы часть намерения. Страница (sort/order/limit/
  // offset/count/cursor) и фасадный `link_filter` (пред-сужение поверх AST,
  // задача c5381a2d) допустимы и с `ast`.
  .refine((v) => v.ast === undefined || LEGACY_QUERY_CRITERIA.every((k) => v[k] === undefined), {
    message:
      `The ast body is incompatible with legacy criteria (${LEGACY_QUERY_CRITERIA.join(', ')}): ` +
      'provide either ast or flat criteria.',
  })
  // Задача eb1a3f43, требование c98d5d19: XOR для network_id/network_ids.
  // Парсер repeatable создаёт `network_ids: []` при отсутствии параметра в
  // query — пустой массив трактуется как «не указан».
  .refine((v) => v.network_id === undefined || (v.network_ids?.length ?? 0) === 0, {
    message: 'Provide either network_id or network_ids, not both.',
  })
  .refine((v) => v.network_id !== undefined || (v.network_ids?.length ?? 0) > 0, {
    message: 'network_id or network_ids is required.',
  });
export const ThoughtsQuery = defineContract('etn.thoughts.query', QueryFields, {});

export const ThoughtsGet = defineContract(
  'etn.thoughts.get',
  z.object({
    network_id: NetworkId,
    thought_id: ThoughtId,
    view: View,
    /**
     * «Открытые дела» и напоминания запросившего о мысли (0.16.1, задача
     * f34066e1, операция 22f1ea95). По умолчанию ВЫКЛ: карточка не платит за
     * задачи, если агент их не спрашивал (бюджет — сторож
     * `guard-mcp-list-projection`).
     */
    include_task_meta: z.boolean().optional(),
  }),
  {},
);

export const ThoughtsResolve = defineContract(
  'etn.thoughts.resolve',
  z.object({
    network_id: NetworkId,
    thought_ids: z.array(ThoughtId).min(1).max(THOUGHT_RESOLVE_MAX_IDS),
    view: View,
    /**
     * Тот же блок «Открытые дела» + напоминания на каждую карточку (0.16.1,
     * задача f34066e1, операция 22f1ea95). По умолчанию ВЫКЛ — пакет из 100
     * карточек не должен молча раздуваться задачами.
     */
    include_task_meta: z.boolean().optional(),
  }),
  {},
);

const NeighborsFields = z.object({
  network_id: NetworkId,
  thought_id: ThoughtId,
  dir: z.enum(FOCUS_DIRS),
  depth: z.number().int().min(1).max(TRAVERSAL_DEFAULTS.MAX_DEPTH).optional(),
  link_filter: LinkFilter,
  show_inactive: z.boolean().optional(),
  view: View,
});
export const ThoughtsNeighbors = defineContract('etn.thoughts.neighbors', NeighborsFields, {});

export const ThoughtsSubgraph = defineContract(
  'etn.thoughts.subgraph',
  z.object({
    network_id: NetworkId,
    seed_ids: z.array(ThoughtId).min(1).max(50),
    radius: z.number().int().min(0).max(TRAVERSAL_DEFAULTS.MAX_DEPTH),
    max_nodes: z.number().int().min(1).optional(),
    max_chars: z.number().int().min(1).optional(),
    include_comments: z.boolean().optional(),
    link_filter: LinkFilter,
    view: View,
  }),
  {},
);

export const ThoughtsPath = defineContract(
  'etn.thoughts.path',
  z.object({
    network_id: NetworkId,
    from_id: ThoughtId,
    to_id: ThoughtId,
    max_depth: z.number().int().min(1).max(100).optional(),
    link_filter: LinkFilter,
  }),
  {},
);

export const ThoughtsMentions = defineContract(
  'etn.thoughts.mentions',
  z.object({ network_id: NetworkId, thought_id: ThoughtId }),
  {},
);

export const ThoughtsBacklinks = defineContract(
  'etn.thoughts.backlinks',
  z.object({ network_id: NetworkId, thought_id: ThoughtId }),
  {},
);

/**
 * Витрина значений одного свойства-связи (0.17.2, задача efb6feea; карточка
 * операции 8d542aba). `property` обязателен: одна витрина — одно свойство;
 * имя любой стороны пары адресует свою сторону, `property_id` — каноническую
 * (привязка у типа якоря, иначе `config.direction`). Отборы AND:
 * `value_ids`, `type_id` XOR `type` (с подчинёнными), `keywords` по названию,
 * `active`/`trashed` — по РЕБРУ (умолчания витрины `true`/`false`).
 * Параметр `view` снят: строка витрины всегда одна и та же.
 */
export const ThoughtsUsage = defineContract(
  'etn.thoughts.usage',
  z
    .object({
      network_id: NetworkId,
      thought_id: ThoughtId,
      property: z
        .string()
        .min(1)
        .describe(
          'Link property: a name of either side of the pair or its `property_id` (canonical side: the ' +
            'anchor type binding, else `config.direction`). Scalar and structural properties are ' +
            'rejected; an unknown name is NOT_FOUND; a name of several different properties is ' +
            'VALIDATION_ERROR with `details.candidates`.',
        ),
      value_ids: z.array(ThoughtId).min(1).max(200).optional(),
      type_id: z.array(z.string().min(1)).optional(),
      type: z.array(z.string().min(1)).optional(),
      keywords: z.string().min(1).optional(),
      active: z.enum(['true', 'false', 'any']).optional(),
      trashed: z.enum(['true', 'false', 'any']).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .strict()
    .refine((v) => v.type_id === undefined || v.type === undefined, {
      message: TYPE_ID_TYPE_CONFLICT,
    }),
  {},
);

export const ThoughtsDeletionCheck = defineContract(
  'etn.thoughts.deletion_check',
  z.object({ network_id: NetworkId, thought_ids: z.array(ThoughtId).min(1).max(200) }),
  {},
);

export const ThoughtsFindDuplicates = defineContract(
  'etn.thoughts.find_duplicates',
  z
    .object({
      // XOR сети — как в `SearchFields`/`QueryFields`: обязательность несёт
      // описание полей (ошибка 99f27451).
      network_id: NetworkId.optional().describe(
        'Single network. Provide either `network_id` or `network_ids` — one is required.',
      ),
      network_ids: z
        .array(NetworkId)
        .optional()
        .describe(
          'Fan-out over networks. Provide either `network_ids` or `network_id` — one is required.',
        ),
      title: z.string().min(1),
      synonyms: z.array(z.string().min(1)).optional(),
    })
    .strict()
    // Задача eb1a3f43, требование c98d5d19: XOR для network_id/network_ids.
    // Парсер repeatable создаёт `network_ids: []` при отсутствии параметра в
    // query — пустой массив трактуется как «не указан».
    .refine((v) => v.network_id === undefined || (v.network_ids?.length ?? 0) === 0, {
      message: 'Provide either network_id or network_ids, not both.',
    })
    .refine((v) => v.network_id !== undefined || (v.network_ids?.length ?? 0) > 0, {
      message: 'network_id or network_ids is required.',
    }),
  {},
);

// ===========================================================================
// Область: мысли — запись (tools/thoughts-write.ts)
// ===========================================================================

const BULK_UPDATE_OPS = [
  'set_type',
  'clear_type',
  'set_active',
  'set_inactive',
  'trash',
] as const;

const BulkUpdateArgs = z
  .object({
    type: z.string().min(1).optional(),
    type_id: z.string().min(1).nullable().optional(),
  })
  // `.strict()` (ошибка ea4581c5): ключ, положенный не в тот уровень
  // (`type` в корне вызова вместо `args`), отвергается, а не молча теряется.
  // Семейство `link_*` снято с MCP в 0.17.2 (задача b6c867d4): массовая
  // перецепка остаётся в REST `POST /thoughts/batch` и панели «Структуры».
  .strict()
  .refine((v) => v.type === undefined || v.type_id === undefined, {
    message: TYPE_ID_TYPE_CONFLICT,
  })
  .refine((v) => Object.keys(v).length > 0, { message: 'args must not be empty when provided' })
  .optional();
export const BULK_UPDATE_OP_VALUES = BULK_UPDATE_OPS;
export const ThoughtsBulkUpdate = defineContract(
  'etn.thoughts.bulk_update',
  z
    .object({
      network_id: NetworkId,
      ids: z.array(ThoughtId).min(1),
      op: z.enum(BULK_UPDATE_OPS),
      args: BulkUpdateArgs,
    })
    .strict(),
  {},
);

export const ThoughtsDelete = defineContract(
  'etn.thoughts.delete',
  z.object({ network_id: NetworkId, thought_id: ThoughtId, expected_version: ExpectedVersion }),
  {},
);

export const ThoughtsTrash = defineContract(
  'etn.thoughts.trash',
  z.object({ network_id: NetworkId, thought_id: ThoughtId, trashed: z.boolean() }),
  {},
);

export const LinksDelete = defineContract(
  'etn.links.delete',
  z.object({ network_id: NetworkId, link_id: LinkId }),
  {},
);

export const LinksRestore = defineContract(
  'etn.links.restore',
  z.object({ network_id: NetworkId, link_id: LinkId }),
  {},
);

/** Потолок пачки `links.invert` (контракт действия, ревизия 14.12.2026). */
const LINKS_INVERT_MAX = 200;

/**
 * `etn.ops { action: "links.invert" }` — инверсия одного ребра или списка
 * (требование 67259981, ревизия 14.12.2026): `link_id` XOR `link_ids[]`,
 * `expected_version` — только с одиночным `link_id`; повтор id в списке и
 * пустой список отвергаются. XOR-правила проверяет обработчик: схема — плоский
 * объект без union (грабля 5498e16c), а XOR-ошибка — уровня контракта, без
 * `details.link_id`.
 */
export const LinksInvert = defineContract(
  'etn.links.invert',
  z.object({
    network_id: NetworkId,
    link_id: LinkId.optional(),
    link_ids: z.array(LinkId).min(1).max(LINKS_INVERT_MAX).optional(),
    expected_version: ExpectedVersion,
  }),
  {},
);

/**
 * `etn.ops { action: "links.comment" }` — постоянный комментарий ребра по
 * `link_id` (задача 35f01958, требование e6839620, ревизия 14.12.2026):
 * «зачем эта связь» пишется отдельным шагом после заполнения свойства.
 *
 * `body_md` обязателен, но пустое тело допустимо (требование 26f0aa52:
 * очистка текста — обычная правка, не ошибка). `title` в контракт не входит:
 * GUI комментария ребра заголовок не показывает. `expected_version` —
 * оптимистичная блокировка комментария; при отсутствии комментария —
 * `VERSION_CONFLICT` с `details.current: null`, комментарий не создаётся.
 */
export const LinksComment = defineContract(
  'etn.links.comment',
  z.object({
    network_id: NetworkId,
    link_id: LinkId,
    body_md: z.string(),
    expected_version: ExpectedVersion,
  }),
  {},
);

// ===========================================================================
// Область: свойства (tools/properties.ts)
// ================================================================
export const PropertyValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string().min(1)),
  z.null(),
]);

export const PropertiesAdd = defineContract(
  'etn.properties.add',
  z.object({
    network_id: NetworkId,
    /**
     * Только мысль: у владельца-ребра свойства-связи не заполняются —
     * `VALIDATION_ERROR` (ревизия карточки 14.12.2026, задача 74e94948).
     * Сужение — в схеме инструмента; общий `PROPERTY_OWNER_TYPES` не меняется.
     */
    owner_type: z.literal('thought'),
    owner_id: z.string().min(1),
    key: z.string().min(1),
    value: z.string().min(1),
    /**
     * Технический адрес стороны ТОЛЬКО при совпадении display-имён РАЗНЫХ
     * свойств сети (требование ce82641f, задача 74e94948): без адреса нельзя
     * выбрать свойство. Направление ребра `side` не выбирает: для
     * несимметричного свойства его задаёт имя/привязка, для симметричного —
     * семантика пары (живое встречное ребро — no-op). У однозначного имени
     * `VALIDATION_ERROR` с `details.field = "side"`.
     */
    side: z.enum(LINK_PROPERTY_SIDES).optional(),
  }),
  {},
);

export const PropertiesRemove = defineContract(
  'etn.properties.remove',
  z.object({
    network_id: NetworkId,
    owner_type: z.enum(PROPERTY_OWNER_TYPES),
    owner_id: z.string().min(1),
    key: z.string().min(1),
    /**
     * Цель свойства-связи. Не задана — значение свойства удаляется ЦЕЛИКОМ
     * (задача 82d13d13, ошибка 61bc6eb9): строка скалярного значения; у
     * свойства-связи — все цели. Семантика совпадает с REST
     * `DELETE …/properties/:key` (`deletePropertyValue`).
     */
    value: z.string().min(1).optional(),
    /**
     * Технический адрес стороны ТОЛЬКО при совпадении display-имён РАЗНЫХ
     * свойств сети (требование ce82641f, задача 74e94948). Направление ребра
     * `side` не выбирает; у симметричного свойства стороны нет — снимаются оба
     * встречных ребра (требование 876a59ac). У однозначного имени —
     * `VALIDATION_ERROR` с `details.field = "side"`.
     */
    side: z.enum(LINK_PROPERTY_SIDES).optional(),
  }),
  {},
);

/**
 * Явный резолв значений свойства вида `cross_network_ref` (задача 7849008a,
 * спека 46df7a8d). Для каждого видимого значения открывает целевую сеть и
 * обновляет снапшот имени. Возвращает массив DTO
 * {@link CrossNetworkRefValue} со статусами. Служебная операция — без
 * write-бюджета и audit-записи как содержательной правки (требование
 * c104a0fc). Применим ТОЛЬКО к свойствам вида `cross_network_ref`; иначе
 * `VALIDATION_ERROR`.
 */
export const PropertiesResolve = defineContract(
  'etn.properties.resolve',
  z.object({
    network_id: NetworkId,
    owner_type: z.enum(PROPERTY_OWNER_TYPES),
    owner_id: z.string().min(1),
    key: z.string().min(1),
  }),
  {},
);

export const ThoughtsUsageClear = defineContract(
  'etn.thoughts.usage_clear',
  z.object({ network_id: NetworkId, thought_id: ThoughtId }),
  {},
);

// ===========================================================================
// Область: комментарии (tools/comments.ts)
// ===========================================================================

const GetCommentFields = z
  .object({
    network_id: NetworkId,
    comment_id: z.string().min(1).optional(),
    thought_id: ThoughtId.optional(),
  })
  // `.strict()` (ошибка c245e7de, после ea4581c5): до `.refine()`.
  .strict()
  .refine((a) => (a.comment_id === undefined) !== (a.thought_id === undefined), {
    message: 'provide exactly one of comment_id or thought_id',
  });
export const CommentsGet = defineContract('etn.comments.get', GetCommentFields, {});

const CommentChangesFields = z
  .object({
    title: z.string().nullable().optional(),
    // Непустоту `body_md` проверяет домен по виду комментария (ошибка 00115e7b):
    // у хронологической пустое тело допустимо, пока есть заголовок/привязка.
    body_md: z.string().optional(),
    valid_from: z.string().min(1).optional(),
    valid_to: z.string().nullable().optional(),
    use_time: z.boolean().optional(),
    // 0.17.3 (ошибка 8e34b02f): полный новый набор владельцев хронологической
    // записи — id мыслей; первый элемент становится первичным, `[]` возвращает
    // запись в HOME. `targets` — поле `changes`: одна цель тоже допустима.
    targets: z.array(z.string().min(1)).optional(),
  })
  // `.strict()` (ошибка c245e7de): неизвестный ключ внутри `changes` —
  // ошибка валидации, а не молчаливое отбрасывание; до `.refine()`.
  .strict()
  .refine((c) => Object.keys(c).length > 0, { message: 'changes must not be empty' });
export const CommentsUpdate = defineContract(
  'etn.comments.update',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    changes: CommentChangesFields,
    expected_version: ExpectedVersion,
  }),
  {},
);

const EditOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('append'), text: z.string().min(1) }),
  z.object({ op: z.literal('prepend'), text: z.string().min(1) }),
  z.object({
    op: z.literal('replace_section'),
    section: z.string().min(1),
    text: z.string().min(1),
  }),
  z.object({ op: z.literal('delete_section'), section: z.string().min(1) }),
]);
const EditCommentFields = z
  .object({
    network_id: NetworkId,
    comment_id: z.string().min(1).optional(),
    thought_id: ThoughtId.optional(),
    expected_version: ExpectedVersion,
    ops: z.array(EditOpSchema).min(1),
  })
  // `.strict()` (ошибка c245e7de, после ea4581c5): до `.refine()`.
  .strict()
  .refine((a) => (a.comment_id === undefined) !== (a.thought_id === undefined), {
    message: 'provide exactly one of comment_id or thought_id',
  });
export const CommentsEdit = defineContract('etn.comments.edit', EditCommentFields, {});

export const CommentsDelete = defineContract(
  'etn.comments.delete',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    expected_version: ExpectedVersion,
  }),
  {},
);

// ===========================================================================
// Область: вложения (tools/attachments.ts)
// ===========================================================================

export const AttachmentsAdd = defineContract(
  'etn.attachments.add',
  z.object({
    network_id: NetworkId,
    owner_type: z.enum(ATTACHMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
    kind: z.enum(ATTACHMENT_KINDS),
    url: z.string().min(1).nullable().optional(),
    file_path: z.string().min(1).nullable().optional(),
    // Загрузка данных файла (задача 75c75a2f, паритет с REST
    // `POST …/attachments/file`): с `data_base64` сервер сохраняет копию под
    // каталогом вложений сети, `file_path` строки указывает на неё. Требует
    // `kind='file'`; сочетание с `url`/`file_path`/`description` отвергает
    // домен (`createAttachmentFromInput`).
    mime_type: z.string().min(1).nullable().optional(),
    data_base64: z.string().min(1).nullable().optional(),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
  }),
  {},
);

export const AttachmentsCopy = defineContract(
  'etn.attachments.copy',
  z.object({
    network_id: NetworkId,
    attachment_id: z.string().min(1),
    target_owner_type: z.enum(ATTACHMENT_OWNER_TYPES),
    target_owner_ids: z.array(z.string().min(1)).min(1),
  }),
  {},
);

export const AttachmentsSearch = defineContract(
  'etn.attachments.search',
  z.object({
    network_id: NetworkId,
    // `ast` XOR плоские фильтры (задача 5a007bed, требование f67c85c1): тело
    // отбора профиля «вложения» (name/kind/mime_type/owner/size). При `ast`
    // плоские `q`/`kind`/`exclude_owner_*` запрещены — разбирает доменный
    // `parseAttachmentSearchQuery`; поэтому `q` здесь необязателен.
    ast: FilterAstBody.optional(),
    q: z.string().min(1).optional(),
    kind: z.enum(ATTACHMENT_KINDS).optional(),
    exclude_owner_type: z.enum(ATTACHMENT_OWNER_TYPES).optional(),
    exclude_owner_id: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {},
);

/**
 * MCP `etn.attachments.update` (0.12.1, задача 478f8c1f, операция `0b23a32a`):
 * правка МЕТАДАННЫХ вложения — только `title`/`description`/`icon`. Смена
 * владельца и правка местоположения отсюда убраны: владельцами управляют
 * `attachments.add`/`attachments.copy`/`attachments.removeOwner`.
 */
export const AttachmentsUpdate = defineContract(
  'etn.attachments.update',
  z.object({
    network_id: NetworkId,
    attachment_id: z.string().min(1),
    title: z.string().nullable().optional(),
    description: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
  }),
  {},
);

/**
 * MCP `etn.attachments.removeOwner` (0.12.1, задача 4924d61e, операция
 * `4924d61e`): снять ОДНО владение пары (вложение, объект). Деструктивное
 * действие — требует верхнеуровневый `confirm: true` у `etn.ops` (как прочие
 * destructive). Защита `ATTACHMENT_OWNER_IS_ICON` реализована; текстовое
 * предупреждение (`ATTACHMENT_OWNER_IN_TEXT`) — точка расширения (87c455db).
 */
export const AttachmentsRemoveOwner = defineContract(
  'etn.attachments.removeOwner',
  z.object({
    network_id: NetworkId,
    attachment_id: z.string().min(1),
    owner_type: z.enum(ATTACHMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
  }),
  {},
);

/**
 * `etn.attachments.usage` — использование вложения (0.11.1, задача 46cf4bcb;
 * паритет REST `GET /attachments/{id}/usage`). Владельцы (мысли, связи,
 * публикации), которые держат тот же физический носитель.
 */
export const AttachmentsUsage = defineContract(
  'etn.attachments.usage',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {},
);

// `etn.attachments.delete` снят с публичного фасада (0.12.1, задача 478f8c1f,
// операция 28ecc295): полное удаление вложения выполняет owner-cleanup
// автоматически, когда снят последний живой владелец во всех слоях. Снятие
// ОДНОГО владения — `etn.attachments.removeOwner`.

/**
 * MCP `etn.attachments.list` (0.17.2, задача df30be9e): вложения объекта
 * (мысль/связь/публикация) с метаданными и БЕЗ серверного `file_path`;
 * `downloadable` истинно только при серверной копии в каталоге вложений сети.
 * Паритет REST `GET …/{owner}/{id}/attachments`, но проекция уже.
 */
export const AttachmentsList = defineContract(
  'etn.attachments.list',
  z.object({
    network_id: NetworkId,
    owner_type: z.enum(ATTACHMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
  }),
  {},
);

/**
 * MCP `etn.attachments.read` (0.17.2, задача df30be9e): текст вложения
 * страницами — знак страницы = кодовая точка Unicode, страница ≤ 10 000
 * знаков (потолок держит контракт и обработчик). Читается только серверная
 * копия; нетекстовое вложение и внешний путь — `text: null` и подсказка.
 */
export const ATTACHMENT_TEXT_PAGE_MAX = 10_000;

export const AttachmentsRead = defineContract(
  'etn.attachments.read',
  z.object({
    network_id: NetworkId,
    attachment_id: z.string().min(1),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(ATTACHMENT_TEXT_PAGE_MAX).optional(),
  }),
  {},
);

/**
 * MCP `etn.attachments.download` (0.17.2, задача df30be9e): выпуск токена
 * действия через ядро и готовая POSIX-shell команда `curl`. `file_name` —
 * только базовое имя (каталоги срезаются), управляющие символы запрещены:
 * команда обязана оставаться одной строкой.
 */
export const AttachmentsDownload = defineContract(
  'etn.attachments.download',
  z.object({
    network_id: NetworkId,
    attachment_id: z.string().min(1),
    file_name: z.string().min(1).optional(),
  }),
  {},
);

/**
 * MCP `etn.attachments.upload` (0.17.2, задача df30be9e): команда
 * multipart-загрузки. `local_file` — путь на машине АГЕНТА, сервер его не
 * читает, а только подставляет в команду (без него — `<LOCAL_FILE>`);
 * `title`/`description` уходят `--form-string`, `mime_type` — `;type=`.
 */
export const AttachmentsUpload = defineContract(
  'etn.attachments.upload',
  z.object({
    network_id: NetworkId,
    owner_type: z.enum(ATTACHMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
    local_file: z.string().min(1).optional(),
    title: z.string().optional(),
    description: z.string().optional(),
    mime_type: z.string().min(1).optional(),
  }),
  {},
);

// ===========================================================================
// Область: сети (tools/networks.ts)
// ===========================================================================

/**
 * REST `GET /networks/:networkId/statistics` — сводка по мыслесети
 * (задача c69b078d, 0.9.1). Только чтение, MCP-пары нет.
 */
export const NetworksStatistics = defineContract(
  'etn.networks.statistics',
  z.object({ network_id: NetworkId }),
  { network_id: { from: { kind: 'param', name: 'networkId' } } },
);

export const NetworksStructure = defineContract(
  'etn.networks.structure',
  z.object({
    network_id: NetworkId,
    include_examples: z.boolean().optional(),
  }),
  {},
);

/**
 * `etn.networks.list` — сети, доступные пользователю ключа (0.17.2, задача
 * 20c704a7). Параметров нет вообще: доступ определяется ключом. Пустая схема
 * остаётся strict — лишний ключ отвергается `VALIDATION_ERROR`, а не теряется
 * молча (задача c245e7de).
 */
export const NetworksList = defineContract('etn.networks.list', z.object({}), {});

/**
 * `etn.networks.write` — создать сеть (без `network_id`) или изменить её.
 *
 * Длина `description`/`when_to_use` — доменная проверка (не длиннее 600
 * знаков Unicode, требование `2da0e70e`; code points, не UTF-16, поэтому
 * `Zod .max(600)` здесь не ставится). При создании проверяется только
 * `description`; переданный `when_to_use` отклоняется `VALIDATION_ERROR` с
 * `details.field = when_to_use` — поле задаётся обновлением.
 */
export const NetworksWrite = defineContract(
  'etn.networks.write',
  z
    .object({
      network_id: NetworkId.optional(),
      display_name: z.string().min(1).optional(),
      description: z.string().nullable().optional(),
      when_to_use: z.string().nullable().optional(),
      conventions: z.string().nullable().optional(),
      examples: z.string().nullable().optional(),
      type_roles: z.record(z.string(), z.string().nullable()).optional(),
      first_day_of_week: z.number().int().min(1).max(7).optional(),
      // HOME сети (требование 7de2f3e0, задача 1013b281, 0.17.2): только
      // правка существующей сети; `null` не принимается — сеть без HOME
      // аномальна (доменная проверка → `VALIDATION_ERROR`).
      home_thought_id: NetworkId.optional(),
    })
    .strict(),
  {},
);

export const NetworksDelete = defineContract(
  'etn.networks.delete',
  z.object({ network_id: NetworkId, confirm: z.literal(true) }).strict(),
  {},
);

// ===========================================================================
// Область: онтология (tools/ontology.ts)
// ===========================================================================

const OntologyWriteThoughtTypeFields = z
  .object({
    ref: z.string().min(1).optional(),
    id: z.string().min(1).nullable().optional(),
    name: z.string().min(1).optional(),
    // Пустая строка трактуется как `null` — прикрепить под корневой тип
    // (паритет с REST `PATCH /thought-types`, где `parse: '' → null`),
    // ошибка 1eb2a430.
    parent: z.string().nullable().optional(),
    parent_ref: z.string().min(1).nullable().optional(),
    description: z.string().nullable().optional(),
    icon: z.string().nullable().optional(),
    icon_kind: z.enum(ICON_KINDS).optional(),
    icon_color: z.string().nullable().optional(),
    fg_color: z.string().nullable().optional(),
    bg_color: z.string().nullable().optional(),
    font_bold: z.boolean().nullable().optional(),
    font_italic: z.boolean().nullable().optional(),
    font_underline: z.boolean().nullable().optional(),
    font_strike: z.boolean().nullable().optional(),
    comment_template_md: z.string().nullable().optional(),
  })
  .strict()
  // Вид иконки `icon`: имя обязано быть в каталоге Lucide (задача 610a440e).
  .refine(libraryIconValid, { message: LIBRARY_ICON_MESSAGE, path: ['icon'] })
  // Цвет символа иконки: пусто или HEX `#rrggbb` (задача 4105bd6a).
  .refine(iconColorValid, { message: ICON_COLOR_MESSAGE, path: ['icon_color'] });
const OntologyWriteLinkTypeFields = z
  .object({
    ref: z.string().min(1).optional(),
    id: z.string().min(1).nullable().optional(),
    name_forward: z.string().min(1).optional(),
    name_reverse: z.string().min(1).optional(),
    // Пустая строка трактуется как `null` — под корневой тип связи
    // (паритет с REST `PATCH /link-types`, ошибка 1eb2a430).
    parent: z.string().nullable().optional(),
    parent_ref: z.string().min(1).nullable().optional(),
    color: z.string().nullable().optional(),
    style: z.enum(['solid', 'dashed', 'dotted']).nullable().optional(),
    width: z.number().int().min(1).max(20).nullable().optional(),
    description: z.string().nullable().optional(),
  })
  .strict();
const OntologyWritePropertyFields = z
  .object({
    ref: z.string().min(1).optional(),
    id: z.string().min(1).nullable().optional(),
    name: z.string().min(1).optional(),
    value_type: z.enum(PROPERTY_VALUE_TYPES).optional(),
    config: z.record(z.string(), z.unknown()).nullable().optional(),
    description: z.string().nullable().optional(),
    name_forward: z.string().min(1).optional(),
    name_reverse: z.string().min(1).optional(),
    parent_link_type_id: z.string().min(1).nullable().optional(),
    link_color: z.string().nullable().optional(),
    link_style: z.enum(['solid', 'dashed', 'dotted']).nullable().optional(),
    link_width: z.number().int().min(1).max(20).nullable().optional(),
  })
  .strict();
const OntologyWriteTypePropertyFields = z
  .object({
    owner: z.enum(TYPE_OWNER_TYPES),
    type: z.string().min(1).optional(),
    type_ref: z.string().min(1).optional(),
    property: z.string().min(1).optional(),
    property_ref: z.string().min(1).optional(),
    required: z.boolean().optional(),
    position: z.number().int().min(0).optional(),
    // Дефолт привязки (0.8.2, ADR «дефолт свойства живёт на привязке»):
    // скаляр (строка/число/булево), null (сброс) либо массив id мыслей у
    // свойства-связи — нормализация по стороне привязки в домене.
    default_value: z.unknown().optional(),
    side: z.enum(['source', 'target']).nullable().optional(),
  })
  .strict();
const OntologyWriteTypeViewFields = z
  .object({
    ref: z.string().min(1).optional(),
    action: z.enum(['create', 'update', 'delete']),
    id: z.string().min(1).optional(),
    ref_for_update: z.string().min(1).optional(),
    thought_type: z.string().min(1).optional(),
    thought_type_ref: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    definition: z.string().min(1).optional(),
    position: z.number().int().min(0).optional(),
    is_default: z.boolean().optional(),
  })
  .strict();
export const OntologyWrite = defineContract(
  'etn.ontology.write',
  z
    .object({
      network_id: NetworkId,
      thought_types: z.array(OntologyWriteThoughtTypeFields).optional(),
      link_types: z.array(OntologyWriteLinkTypeFields).optional(),
      properties: z.array(OntologyWritePropertyFields).optional(),
      type_properties: z.array(OntologyWriteTypePropertyFields).optional(),
      type_views: z.array(OntologyWriteTypeViewFields).optional(),
    })
    // `.strict()` (ошибка ea4581c5): лишний ключ верхнего уровня — `VALIDATION_ERROR`
    // с полем, а не тихий успех с потерянной секцией батча.
    .strict(),
  {},
);

/**
 * `etn.ontology.delete` — удаление одной сущности онтологии (задача cc9ca65e,
 * 0.7.2). В 0.8.3 инструмент снят из постоянного набора (задача d379e091) и
 * исполняется действием `ontology.delete` через `etn.ops` с обязательным
 * ВЕРХНЕУРОВНЕВЫМ `confirm: true`; здесь `params`-схема без `confirm`.
 * Схема перенесена сюда из `tools/ontology.ts`, чтобы реестр `ops-catalog`
 * валидировал `params` той же схемой (семантика ошибок не меняется).
 */
export const OntologyDelete = defineContract(
  'etn.ontology.delete',
  z.object({
    network_id: NetworkId,
    // `type_view` (задача c1fa71d4, 0.7.3) — отбор типа мысли.
    kind: z.enum(['thought_type', 'link_type', 'property', 'type_property', 'type_view']),
    id: z.string().min(1),
    force: z.boolean().optional(),
  }),
  {},
);

// ===========================================================================
// Область: перенос и импорт (tools/transfer.ts)
// ===========================================================================

export const ThoughtsCopySubtree = defineContract(
  'etn.thoughts.copy_subtree',
  z.object({
    source_network_id: NetworkId,
    target_network_id: NetworkId,
    root_thought_ids: z.array(ThoughtId).min(1).max(MCP_MAX_THOUGHTS_PER_WRITE),
    max_depth: z.number().int().min(0).max(20).optional(),
    include: z
      .array(z.enum(['thought', 'links', 'properties', 'comments', 'attachments']))
      .optional(),
    duplicate_policy: z.enum(['fail', 'reuse', 'skip', 'create_always']).optional(),
    id_remap: z.boolean().optional(),
    target_parent_thought_id: ThoughtId.optional(),
  }),
  {},
);

const MentionsScanFields = z
  .object({
    network_id: NetworkId,
    text: z.string().min(1).optional(),
    source: z
      .object({
        comment_id: z.string().min(1).optional(),
        thought_id: z.string().min(1).optional(),
      })
      .optional(),
    case_sensitive: z.boolean().optional(),
    use_synonyms: z.boolean().optional(),
    use_wildcards: z.boolean().optional(),
    min_confidence: z.number().min(0).max(1).optional(),
    create_links: z.boolean().optional(),
    link_type: z.string().min(1).optional(),
    link_direction: z.enum(['out', 'in']).optional(),
    source_thought_id: ThoughtId.optional(),
  })
  // `.strict()` (ошибка c245e7de, после ea4581c5): до `.refine()`.
  .strict()
  .refine((v) => (v.text !== undefined) !== (v.source !== undefined), {
    message: 'provide exactly one of `text` or `source`',
  });
export const ThoughtsMentionsScan = defineContract(
  'etn.thoughts.mentions_scan',
  MentionsScanFields,
  {},
);

const ImportSourceSchema = z.union([
  z.object({ kind: z.literal('etnx_file'), path: z.string().min(1) }),
  z.object({ kind: z.literal('etnx_base64'), content_base64: z.string().min(1) }),
]);
export const ImportDryRun = defineContract(
  'etn.import.dry_run',
  z.object({
    network_id: NetworkId,
    source: ImportSourceSchema,
  }),
  {},
);

export const ImportSubgraph = defineContract(
  'etn.import.subgraph',
  z.object({
    network_id: NetworkId,
    source: ImportSourceSchema,
    confirm: z.literal(true),
    parent_thought_id: ThoughtId.optional(),
  }),
  {},
);

// ===========================================================================
// Область: типы, отборы, активность, метрики, инструкции, экспорт,
// события, хроника, захваты, корзина, участники
// ===========================================================================

export const TypesList = defineContract(
  'etn.types.list',
  z
    .object({
      network_id: NetworkId,
      in_subtree_of: ThoughtId.optional(),
      max_depth: z.number().int().min(1).max(TRAVERSAL_DEFAULTS.MAX_DEPTH).optional(),
      scope: z.enum(TYPES_LIST_SCOPES).optional(),
      limit: z.number().int().min(1).max(500).optional(),
      offset: z.number().int().min(0).optional(),
      max_chars: z.number().int().min(1000).optional(),
      // Задача 17ff4619 (0.15.1): фильтр по именам типов до пагинации — агент
      // не выкачивает каталог ради одного имени.
      keywords: z.string().min(1).optional(),
      // Задача 17ff4619 (0.15.1): только идентификационные поля записи.
      compact: z.boolean().optional(),
    })
    // `.strict()` до `.refine()` (сторож guard-mcp-contracts-strict).
    .strict()
    // 0.17.2 (задача 1b8c9b7e, требование 8e9a7114): витрина свойств —
    // отдельный режим реестра, поддерево описывает ТИПЫ, не свойства.
    // Передача `in_subtree_of`/`max_depth` вместе со `scope: "properties"` —
    // ошибка валидации, а не молчаливое игнорирование.
    .refine(
      (v) => v.scope !== 'properties' || (v.in_subtree_of === undefined && v.max_depth === undefined),
      {
        message:
          '`in_subtree_of`/`max_depth` apply to type catalogues only, not to `scope: "properties"`.',
        params: { fields: ['in_subtree_of', 'max_depth'] },
      },
    ),
  {},
);

/**
 * `etn.types.get` (задача 17ff4619, 0.15.1, элемент спеки — «etn.types.get»):
 * точечное чтение ОДНОГО типа по `id` XOR `name`. До инструмента агент
 * выкачивал весь каталог и повторял вызов, не находя нужный тип в обрезанном
 * ответе.
 *
 * `scope` ограничивает каталог поиска; резолв имени — тот же, что у `type` в
 * `etn.thoughts.write`: мысли по `name_key`, связи по `name_forward` ИЛИ
 * `name_reverse` (case-insensitive). Несколько совпадений В ОДНОМ каталоге →
 * `VALIDATION_ERROR` с `details.candidates`; в разных каталогах при `scope:
 * "all"` — не неоднозначность, возвращаются оба.
 */
export const TypesGet = defineContract(
  'etn.types.get',
  z
    .object({
      network_id: NetworkId,
      id: z.string().min(1).optional(),
      name: z.string().min(1).optional(),
      scope: z.enum(TYPES_LIST_SCOPES).optional(),
    })
    // `.strict()` до `.refine()` (сторож guard-mcp-contracts-strict).
    .strict()
    .refine((v) => (v.id === undefined) !== (v.name === undefined), {
      message: 'Provide exactly one: id (type identifier) or name (type name).',
    }),
  {},
);

export const ViewsRun = defineContract(
  'etn.views.run',
  z
    .object({
      network_id: NetworkId,
      thought_id: ThoughtId,
      // Задача cb78315b (требование a50c7872): инструмент принимает ЛИБО
      // сохранённый отбор по имени/id, ЛИБО готовое AST-тело — ровно одно.
      view_name: z.string().min(1).optional(),
      ast: FilterAstBody.optional(),
      limit: z.number().int().min(1).optional(),
      offset: z.number().int().min(0).optional(),
      order: z.enum(['asc', 'desc']).optional(),
    })
    // `.strict()` до `.refine()` (сторож guard-mcp-contracts-strict).
    .strict()
    .refine((v) => (v.view_name === undefined) !== (v.ast === undefined), {
      message: 'Provide exactly one: view_name (saved view) or ast (filter body).',
    }),
  {},
);

/**
 * `etn.custom_views.write` (0.14.1, задача 769fde88; операция 97d1a0d3, ADR
 * 2a758041): батч-запись ВНЕТИПОВЫХ отборов одной мысли. Владелец — мысль,
 * поэтому инструмент отдельный от `etn.ontology.write` (реестр сети) и
 * `etn.thoughts.write` (единицы знания).
 *
 * Элемент — явный дискриминатор `action`:
 *   * `create` — `ref?` (локальная ссылка батча), `name`, `description?`,
 *     `definition` (JSON-строка, как в REST), `position?`, `is_default?`,
 *     `on_duplicate?` (`fail|reuse|update`);
 *   * `update` — `id` (полный id живого отбора ЭТОЙ мысли) XOR `ref`,
 *     `expected_version?`, частичный патч (`name?`/`description?`/
 *     `definition?`/`position?`/`is_default?`);
 *   * `delete` — `id` XOR `ref`, БЕЗ `expected_version` (осознанная асимметрия
 *     с REST If-Match, спека операции).
 *
 * XOR `id`/`ref` и непустота патча проверяются доменом (в zod-схеме это
 * `superRefine` на элементе, а `discriminatedUnion` принимает только объекты);
 * неизвестный ключ элемента отвергает `.strict()` и каноническая валидация
 * MCP с `VALIDATION_ERROR`.
 */
const CustomViewsWriteCreateFields = z
  .object({
    action: z.literal('create'),
    ref: z.string().min(1).optional(),
    name: z.string().min(1),
    description: z.string().nullable().optional(),
    definition: z.string().min(1),
    position: z.number().int().min(0).optional(),
    is_default: z.boolean().optional(),
    on_duplicate: z.enum(['fail', 'reuse', 'update']).optional(),
  })
  .strict();
const CustomViewsWriteUpdateFields = z
  .object({
    action: z.literal('update'),
    id: z.string().min(1).optional(),
    ref: z.string().min(1).optional(),
    expected_version: z.number().int().min(1).optional(),
    name: z.string().min(1).optional(),
    description: z.string().nullable().optional(),
    definition: z.string().min(1).optional(),
    position: z.number().int().min(0).optional(),
    is_default: z.boolean().optional(),
  })
  .strict();
const CustomViewsWriteDeleteFields = z
  .object({
    action: z.literal('delete'),
    id: z.string().min(1).optional(),
    ref: z.string().min(1).optional(),
  })
  .strict();
const CustomViewsWriteItemFields = z.discriminatedUnion('action', [
  CustomViewsWriteCreateFields,
  CustomViewsWriteUpdateFields,
  CustomViewsWriteDeleteFields,
]);
export const CustomViewsWrite = defineContract(
  'etn.custom_views.write',
  z
    .object({
      network_id: NetworkId,
      // Единственный владелец вызова: все элементы адресуют отборы этой мысли.
      thought_id: ThoughtId,
      views: z.array(CustomViewsWriteItemFields).min(1).max(MCP_MAX_THOUGHTS_PER_WRITE),
    })
    .strict(),
  {},
);

export const ActivityList = defineContract(
  'etn.activity.list',
  z.object({
    network_id: NetworkId,
    // AST-тело профиля «события» (задача 2b230e8e, требование 3c91f418):
    // операнды occurred_at/action/entity_type/entity_id/user; XOR с плоскими
    // фильтрами — разбирает доменный `parseActivityListQuery`.
    ast: FilterAstBody.optional(),
    from_ms: z.number().int().nonnegative().optional(),
    to_ms: z.number().int().nonnegative().optional(),
    user_id: z.string().min(1).optional(),
    entity_type: z.string().min(1).optional(),
    entity_id: z.string().min(1).optional(),
    limit: z.number().int().positive().max(ACTIVITY_LIMIT_MAX).optional(),
    offset: z.number().int().nonnegative().optional(),
  }),
  {},
);

export const ActivityRollup = defineContract(
  'etn.activity.rollup',
  z.object({ network_id: NetworkId, until_ms: z.number().int().nonnegative() }),
  {},
);

export const ActivityTruncate = defineContract(
  'etn.activity.truncate',
  z.object({ network_id: NetworkId, until_ms: z.number().int().nonnegative() }),
  {},
);

export const MetricsReads = defineContract(
  'etn.metrics.reads',
  z.object({
    network_id: NetworkId,
    kind: z.enum(['top', 'cold']).optional(),
    since: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(200).optional(),
    include_inactive: z.boolean().optional(),
  }),
  {},
);

export const MetricsTools = defineContract(
  'etn.metrics.tools',
  z.object({
    network_id: NetworkId.optional(),
    from_ms: z.number().int().nonnegative().optional(),
    to_ms: z.number().int().nonnegative().optional(),
    group_by: z.enum(['tool', 'tool+network', 'tool+key']).optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
  {},
);

/**
 * `instruction_ids` фактически передан и непуст. REST-парсер repeatable-массива
 * кладёт `[]` при отсутствии параметра — пустой список считается отсутствующим
 * (задача 649c55e2). Общий предикат взаимоисключений MCP и REST.
 */
function instructionIdsPresent(v: { instruction_ids?: string[] | undefined }): boolean {
  return Array.isArray(v.instruction_ids) && v.instruction_ids.length > 0;
}

export const Instructions = defineContract(
  'etn.instructions',
  z
    .object({
      network_id: NetworkId,
      instruction_id: z.string().min(1).optional(),
      instruction_ids: z.array(ThoughtId).min(1).max(50).optional(),
      keywords: z.string().min(1).optional(),
      scope: z.enum(['roots', 'all']).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .strict()
    .refine((v) => v.instruction_id === undefined || v.keywords === undefined, {
      message: 'instruction_id and keywords are mutually exclusive',
    })
    .refine((v) => v.instruction_id === undefined || !instructionIdsPresent(v), {
      message: 'instruction_id and instruction_ids are mutually exclusive',
    })
    .refine((v) => !instructionIdsPresent(v) || v.keywords === undefined, {
      message: 'instruction_ids and keywords are mutually exclusive',
    })
    .refine(
      (v) =>
        v.scope === undefined ||
        (v.keywords === undefined && v.instruction_id === undefined && !instructionIdsPresent(v)),
      {
        message:
          'scope applies only to the list mode without keywords, instruction_id and instruction_ids',
      },
    )
    .refine(
      (v) =>
        (v.instruction_id === undefined && !instructionIdsPresent(v)) ||
        (v.limit === undefined && v.offset === undefined),
      {
        message: 'limit/offset apply only to list modes, not to instruction_id/instruction_ids',
      },
    ),
  {},
);

export const ExportSubgraph = defineContract(
  'etn.export.subgraph',
  z.object({
    network_id: NetworkId,
    seed_ids: z.array(ThoughtId).min(1).max(50),
    radius: z.number().int().min(0).max(TRAVERSAL_DEFAULTS.MAX_DEPTH),
    format: z.enum(EXPORT_FORMATS).optional(),
    etnx_options: z
      .object({
        include_types: z.boolean().optional(),
        include_attachments: z.boolean().optional(),
        include_chronology: z.boolean().optional(),
        include_subtree: z.boolean().optional(),
        subtree_depth: z.number().int().min(1).max(20).optional(),
      })
      .optional(),
    // Файловый вывод `.etnx` (задача 99c16033, 0.12.2) — симметрично
    // `import.subgraph.source`. При наличии `destination` сервер пишет архив
    // по абсолютному пути (FS сервера) и возвращает `{ path, size, counts }`
    // вместо base64. Применим только к `format: "etnx"`.
    destination: z
      .object({
        kind: z.literal('etnx_file'),
        path: z.string().min(1),
        overwrite: z.boolean().optional(),
      })
      .optional(),
  }),
  {},
);

export const ChangesList = defineContract(
  'etn.changes.list',
  z.object({
    network_id: NetworkId,
    since_seq: z.number().int().min(0),
    limit: z.number().int().min(1).max(REALTIME_DEFAULTS.EVENT_LOG_MAX_ROWS).optional(),
  }),
  {},
);

export const ChronicleQuery = defineContract(
  'etn.chronicle.query',
  z.object({
    network_id: NetworkId,
    keywords: z.string().optional(),
    // Область поиска ключевых слов (0.10.1, задача 46057359): `comment`
    // покрывает постоянные комментарии мыслей И текст/заголовок самих записей;
    // выключенная область `comment` (в т.ч. `['title','synonyms']`) отключает
    // путь по тексту записи. Паритет с REST-телом (`parseChronicleQueryBody`).
    keyword_scope: z.array(z.enum(STRUCTURE_KEYWORD_SCOPES)).optional(),
    thought_ids: z.array(ThoughtId).optional(),
    include_subtree: z.boolean().optional(),
    type: z.string().min(1).optional(),
    type_id: z.array(ThoughtId).optional(),
    link_type: z.string().min(1).optional(),
    link_type_id: z.array(ThoughtId).optional(),
    link_scope: z.enum(['sources', 'targets', 'both']).optional(),
    date_from: z.string().min(1).optional(),
    date_to: z.string().min(1).optional(),
    // Критерии целей записи (0.10.1): набор полей «Структур»
    // (05-mcp-server.md §4.1), разбирается доменным `parseStructureFilter`.
    // Компактная форма — свободный объект: tools/list держит бюджет размера
    // (сторож mcp-telemetry), а состав полей валидируется в домене.
    targets: z.record(z.string(), z.unknown()).optional(),
    // AST-тело отбора профиля «хроника» (задача 4752b065, требование 0c83819c):
    // операнды записи (`record_*`) и «Цели» (`targets`). XOR с плоскими
    // критериями — разбирает доменный `parseChronicleQueryBody`.
    ast: FilterAstBody.optional(),
    // Формат тела записи в строке (0.15.1, ошибки 50a94510, 35e1319a): агенту
    // по умолчанию нужен markdown, HTML — по явному запросу. `both` агенту не
    // предлагается: это значение только для REST (там дефолт `html` — прежний
    // состав ответа); дефолт `md` подставляет фасад.
    body: z.enum(MCP_CHRONICLE_BODY_FORMATS).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    limit: z.number().int().min(1).max(100).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {},
);

export const LocksAcquire = defineContract(
  'etn.locks.acquire',
  z.object({
    network_id: NetworkId,
    entity_type: z.string().min(1),
    entity_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    entity_type: {
      from: { kind: 'body' },
      msg: '{key} is required and must be a non-empty string.',
    },
    entity_id: { from: { kind: 'body' }, msg: '{key} is required and must be a non-empty string.' },
  },
);

export const LocksRelease = defineContract(
  'etn.locks.release',
  z.object({ network_id: NetworkId, lock_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    lock_id: { from: { kind: 'param', name: 'lockId' } },
  },
);

export const LocksClear = defineContract(
  'etn.locks.clear',
  z.object({ network_id: NetworkId, user_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    user_id: { from: { kind: 'body' }, msg: '{key} is required and must be a non-empty string.' },
  },
);

export const LocksList = defineContract(
  'etn.locks.list',
  z.object({
    network_id: NetworkId,
    user_id: z.string().min(1).nullable().optional(),
    client_id: z.string().min(1).nullable().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    user_id: {
      from: { kind: 'query' },
      parse: (raw: unknown, requestId: string) => {
        if (Array.isArray(raw) && raw.length > 1) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'user_id and client_id take exactly one value.',
            { field: 'user_id|client_id' },
            requestId,
          );
        }
        return Array.isArray(raw) ? raw[0] : raw;
      },
    },
    client_id: {
      from: { kind: 'query' },
      parse: (raw: unknown, requestId: string) => {
        if (Array.isArray(raw) && raw.length > 1) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'user_id and client_id take exactly one value.',
            { field: 'user_id|client_id' },
            requestId,
          );
        }
        return Array.isArray(raw) ? raw[0] : raw;
      },
    },
  },
);
export const TrashList = defineContract('etn.trash.list', z.object({ network_id: NetworkId }), {});
export const TrashPurge = defineContract(
  'etn.trash.purge',
  z.object({ network_id: NetworkId }),
  {},
);
export const MembersList = defineContract(
  'etn.members.list',
  z.object({ network_id: NetworkId }),
  {},
);

// ===========================================================================
// Область: прогрессивное раскрытие — etn.guide + etn.ops (задача 86ef2ff4,
// версия 0.8.3). Редкие операции, снятые из постоянного набора инструментов
// (ADR «Погрессивное раскрытие MCP…» b2eebf8b; ADR «Поглощённые инструменты
// снимаются одним мажором…» 8358eea9). Контракты плоские объекты без union —
// грабля 5498e16c (MCP-SDK публикует пустую схему для union inputSchema).
//
// Поглощённые операции сохраняют СВОИ контракты выше в этом реестре: они
// служат схемами `params` для диспетчера `etn.ops` и схемами REST-парсинга
// (у слоёв/захватов REST-маршруты живы). Прежняя инварианта «все `etn.*`
// контракты = ровно витрина `tools/list`» больше не действует: часть из них
// исполняется только через `etn.ops` (см. `mcp/tools/ops-catalog.ts`).
// ===========================================================================

/** `etn.guide` — read-only витрина редких операций: без params — реестр
 *  «действие → когда нужно», с `topic` — полная инструкция вызова. */
export const Guide = defineContract(
  'etn.guide',
  z.object({ topic: z.string().min(1).optional() }),
  {},
);

/** `etn.ops` — исполнитель редких операций: `action` + плоский `params` +
 *  `confirm: true` для деструктивных. Валидация `params` — внутри, по
 *  схеме действия из реестра `etn.guide` (та же, что у поглощённого
 *  инструмента). */
export const Ops = defineContract(
  'etn.ops',
  z.object({
    action: z.string().min(1),
    params: z.record(z.string(), z.unknown()).optional(),
    confirm: z.boolean().optional(),
  }),
  {},
);

// ===========================================================================
// REST-контракты (маршруты без общей с MCP формы входа; имя «rest:…» —
// в реестр MCP они не попадают, используются только parseRest)
// ===========================================================================

const singleQueryValue = (raw: unknown, requestId: string): unknown => {
  if (Array.isArray(raw) && raw.length > 1) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'user_id, entity_type and entity_id take exactly one value.',
      { field: 'user_id|entity_type|entity_id' },
      requestId,
    );
  }
  return Array.isArray(raw) ? raw[0] : raw;
};

/** GET /networks/:id/activity — лента журнала. */
export const RestActivityList = defineContract(
  'rest:activity.list',
  z.object({
    network_id: NetworkId,
    // AST-тело профиля «события» в query-параметре (JSON-объект, задача
    // 2b230e8e): XOR с плоскими фильтрами.
    ast: z.record(z.string(), z.unknown()).optional(),
    from_ms: z.number().int().min(0).optional(),
    to_ms: z.number().int().min(0).optional(),
    user_id: z.string().min(1).optional(),
    entity_type: z.string().min(1).optional(),
    entity_id: z.string().min(1).optional(),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ast: { from: { kind: 'query' }, parse: parseRestAstQueryParam },
    from_ms: { from: { kind: 'query', coerce: 'int', min: 0 } },
    to_ms: { from: { kind: 'query', coerce: 'int', min: 0 } },
    user_id: { from: { kind: 'query' }, parse: singleQueryValue },
    entity_type: { from: { kind: 'query' }, parse: singleQueryValue },
    entity_id: { from: { kind: 'query' }, parse: singleQueryValue },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

/**
 * GET /networks/:id/chronicle/day-links — «связи дня» диапазона календарных
 * дней (0.16.1, требование 1fb1047d).
 */
export const RestChronicleDayLinks = defineContract(
  'rest:chronicle.day-links',
  z.object({
    network_id: NetworkId,
    // Календарные дни клиента: сутки наблюдателя считает он (требование
    // fcdcd75f), сервер только читает проекцию по INDEX(date).
    from: z.string().min(1),
    to: z.string().min(1).optional(),
    /**
     * Показывать содержимое корзины (0.16.1, пачка 11): не задано — per-user
     * настройка `show_trash` (по умолчанию да).
     */
    show_trash: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    from: { from: { kind: 'query' }, parse: singleQueryValue },
    to: { from: { kind: 'query' }, parse: singleQueryValue },
    show_trash: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/**
 * GET /networks/:id/chronicle/calendar-markers — маркеры дней календаря месяца
 * (0.16.1, требование ab9d627b, задача d793fd69): записи, задачи/напоминания,
 * датовые факты и date-ссылки, просрочка. Дни месяца и «сегодня» — клиента
 * (требование fcdcd75f); сервер отдаёт индексные чтения проекций одним ответом.
 */
export const RestChronicleCalendarMarkers = defineContract(
  'rest:chronicle.calendar-markers',
  z.object({
    network_id: NetworkId,
    // Первый и последний день отображаемого месяца (локальные сутки клиента).
    from: z.string().min(1),
    to: z.string().min(1),
    // «Сегодня» клиента — граница просрочки (due < today).
    today: z.string().min(1),
    /** Показывать содержимое корзины (пачка 11; не задано — per-user `show_trash`). */
    show_trash: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    from: { from: { kind: 'query' }, parse: singleQueryValue },
    to: { from: { kind: 'query' }, parse: singleQueryValue },
    today: { from: { kind: 'query' }, parse: singleQueryValue },
    show_trash: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/** POST /networks/:id/activity/rollup|truncate — { until_ms }. */
const activityUntil = {
  network_id: { from: { kind: 'param', name: 'networkId' } },
  until_ms: {
    from: { kind: 'body' },
    msg: 'until_ms is required and must be a non-negative integer.',
    check: (v: unknown) =>
      typeof v === 'number' && v < 0 ? 'until_ms must be a non-negative integer.' : null,
  },
} as const;
export const RestActivityRollup = defineContract(
  'rest:activity.rollup',
  z.object({ network_id: NetworkId, until_ms: z.number().int() }),
  activityUntil,
);
export const RestActivityTruncate = defineContract(
  'rest:activity.truncate',
  z.object({ network_id: NetworkId, until_ms: z.number().int() }),
  activityUntil,
);

/** GET /networks/:id/trash — список корзины. */
export const RestTrashList = defineContract(
  'rest:trash.list',
  z.object({ network_id: NetworkId }),
  { network_id: { from: { kind: 'param', name: 'networkId' } } },
);

/**
 * POST /networks/:id/trash/purge — очистка (опционально targeted `ids`).
 * С 0.11.1 (задача c59ce742) корзина охватывает и публикации/полки, поэтому
 * `ids` принимает id строк любого вида — см. `listTrash`.
 */
export const RestTrashPurge = defineContract(
  'rest:trash.purge',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ids: { from: { kind: 'body' }, t: z.array(z.string().min(1)) },
  },
);

/** GET /networks/:id/instructions — витрина инструкций (паритет с
 *  etn.instructions; сообщения — канонические, как у MCP-инструмента). */
export const RestInstructions = defineContract(
  'rest:instructions',
  z
    .object({
      network_id: NetworkId,
      instruction_id: z.string().min(1).optional(),
      instruction_ids: z.array(z.string().min(1)).max(50).optional(),
      keywords: z.string().min(1).optional(),
      scope: z.enum(['roots', 'all']).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .refine((v) => v.instruction_id === undefined || v.keywords === undefined, {
      message: 'instruction_id and keywords are mutually exclusive',
    })
    .refine((v) => v.instruction_id === undefined || !instructionIdsPresent(v), {
      message: 'instruction_id and instruction_ids are mutually exclusive',
    })
    .refine((v) => !instructionIdsPresent(v) || v.keywords === undefined, {
      message: 'instruction_ids and keywords are mutually exclusive',
    })
    .refine(
      (v) =>
        v.scope === undefined ||
        (v.keywords === undefined && v.instruction_id === undefined && !instructionIdsPresent(v)),
      {
        message:
          'scope applies only to the list mode without keywords, instruction_id and instruction_ids',
      },
    )
    .refine(
      (v) =>
        (v.instruction_id === undefined && !instructionIdsPresent(v)) ||
        (v.limit === undefined && v.offset === undefined),
      {
        message: 'limit/offset apply only to list modes, not to instruction_id/instruction_ids',
      },
    ),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    instruction_id: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw !== '' ? raw : undefined),
    },
    // `repeatable: true` — `?instruction_ids=a&instruction_ids=b`; при отсутствии
    // параметра парсер кладёт `[]`, который предикаты считают «не передан».
    instruction_ids: {
      from: { kind: 'query', repeatable: true },
      t: z.array(z.string().min(1)).optional(),
    },
    keywords: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw !== '' ? raw : undefined),
    },
    scope: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw !== '' ? raw : undefined),
    },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

/** GET …/properties — список значений (REST). */
export const RestPropertyList = defineContract(
  'rest:properties.list',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** PUT …/properties/:key — upsert значения (REST-сообщения прежние). */
export const RestPropertyPut = defineContract(
  'rest:properties.put',
  z.object({
    network_id: NetworkId,
    owner_id: z.string().min(1),
    key: z.string().min(1),
    /** Адрес стороны свойства-связи (0.14.1, спека 906a29c9). */
    side: z.enum(LINK_PROPERTY_SIDES).optional(),
    /** Дата правки истории (ADR 5f1e4ad0). */
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    key: {
      from: { kind: 'param' },
      check: (v: unknown) =>
        typeof v === 'string' && v.trim() === '' ? 'The property key must not be empty.' : null,
    },
    value: {
      from: { kind: 'body' },
      t: PropertyValueSchema,
      req: true,
      msg: 'The value field is required.',
    },
    side: { from: { kind: 'body' } },
    edit_date: { from: { kind: 'body' } },
  },
);

/** DELETE …/properties/:key — удаление значения; `?side=` адресует сторону связи. */
export const RestPropertyDelete = defineContract(
  'rest:properties.delete',
  z.object({
    network_id: NetworkId,
    owner_id: z.string().min(1),
    key: z.string().min(1),
    side: z.enum(LINK_PROPERTY_SIDES).optional(),
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    key: { from: { kind: 'param' } },
    side: { from: { kind: 'query' } },
    edit_date: { from: { kind: 'query' } },
  },
);

/**
 * PUT …/thoughts/{id}/properties/order — полный набор порядка внетиповых
 * свойств (0.14.1, задача 3948af62; контракт 27ed2b39). Тело
 * `{ items: [{ property_id, side?, position }] }`; отсутствующие строки
 * удаляются, позиции нормализуются в `0..n-1`. `side` обязателен только когда
 * у владельца живы обе стороны одного типа связи; сервер выводит и сверяет
 * сторону из живых рёбер.
 */
export const RestThoughtPropertiesOrder = defineContract(
  'rest:thoughts.properties.order',
  z.object({
    network_id: NetworkId,
    owner_id: z.string().min(1),
    items: z.array(
      z
        .object({
          property_id: z.string().min(1),
          side: z.enum(LINK_PROPERTY_SIDES).optional(),
          position: z.number().min(0),
        })
        .strict(),
    ),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    items: { from: { kind: 'body' } },
  },
);

/**
 * POST …/properties/:key/cross-resolve — явный резолв значений вида
 * «кросс-сетевая ссылка» (задача 7849008a, требование 95511443,
 * спека операции 737ed900). Тело пустое; ответ — массив обновлённых
 * снапшотов с признаком `resolved`/`unresolved`. Служебная запись,
 * без write-бюджета и audit-записи как содержательной правки
 * (требование c104a0fc).
 */
export const RestPropertyCrossResolve = defineContract(
  'rest:properties.cross-resolve',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1), key: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    key: { from: { kind: 'param' } },
  },
);

/** GET /networks/:id/pins — список закрепов. */
export const RestPinsGet = defineContract('rest:pins.get', z.object({ network_id: NetworkId }), {
  network_id: { from: { kind: 'param', name: 'networkId' } },
});

/** PUT /networks/:id/pins — замена списка (≤20 — домен). */
export const RestPinsPut = defineContract('rest:pins.put', z.object({ network_id: NetworkId }), {
  network_id: { from: { kind: 'param', name: 'networkId' } },
  ordered_ids: {
    from: { kind: 'body' },
    t: z.array(z.string().min(1)),
    req: true,
    msg: 'ordered_ids is required.',
  },
});

/** GET /admin/audit — журнал аудита (админ). */
export const RestAuditQuery = defineContract(
  'rest:audit.query',
  z.object({
    actor: z.string().min(1).optional(),
    network: z.string().min(1).optional(),
    category: z.enum(AUDIT_CATEGORIES).optional(),
    from: z.string().min(1).optional(),
    to: z.string().min(1).optional(),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {
    actor: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined),
    },
    network: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined),
    },
    category: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined),
      msg: 'Invalid category.',
    },
    from: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined),
    },
    to: {
      from: { kind: 'query' },
      parse: (raw) => (typeof raw === 'string' && raw.length > 0 ? raw : undefined),
    },
    limit: {
      from: { kind: 'query', coerce: 'int', min: 1 },
      msg: 'limit must be a positive integer.',
    },
    offset: {
      from: { kind: 'query', coerce: 'int', min: 0 },
      msg: 'offset must be a non-negative integer.',
    },
  },
);

// ---------------------------------------------------------------------------
// Комментарии (REST — routes/comments.ts; формы входа шире MCP-инструментов)
// ---------------------------------------------------------------------------

const commentFieldsRest = {
  kind: {
    from: { kind: 'body' },
    msg: 'kind is required (permanent|chronological).',
  },
  // `body_md` больше не «обязателен и непуст» на уровне контракта (ошибка
  // 00115e7b): у хронологической записи содержание может держаться на
  // заголовке или привязке вне HOME (требование 26f0aa52). Полную проверку
  // содержания по виду комментария делает домен `comment-service`.
  body_md: { from: { kind: 'body' } },
  title: { from: { kind: 'body' } },
  valid_from: { from: { kind: 'body' } },
  valid_to: { from: { kind: 'body' } },
  use_time: { from: { kind: 'body' } },
  edit_date: { from: { kind: 'body' } },
} as const;

/** GET …/comments — список комментариев владельца. */
export const RestCommentListOwner = defineContract(
  'rest:comments.list-owner',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** POST …/comments — создание на владельце. */
export const RestCommentCreateOwner = defineContract(
  'rest:comments.create-owner',
  z.object({
    network_id: NetworkId,
    owner_id: z.string().min(1),
    kind: z.enum(COMMENT_KINDS),
    body_md: z.string().optional(),
    title: z.string().nullable().optional(),
    valid_from: z.string().optional(),
    valid_to: z.string().nullable().optional(),
    use_time: z.boolean().optional(),
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    ...commentFieldsRest,
  },
);

/** POST /networks/:id/comments — создание с несколькими владельцами (L20). */
export const RestCommentCreateTargets = defineContract(
  'rest:comments.create-targets',
  z.object({
    network_id: NetworkId,
    kind: z.enum(COMMENT_KINDS),
    body_md: z.string().optional(),
    title: z.string().nullable().optional(),
    valid_from: z.string().optional(),
    valid_to: z.string().nullable().optional(),
    use_time: z.boolean().optional(),
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ...commentFieldsRest,
    targets: {
      from: { kind: 'body' },
      // Поле REST-only (нет в общей схеме), поэтому без явного `req` его
      // отсутствие в теле молча пропускается `parseRest` и `parse` не
      // вызывается — `undefined` уходил в домен и давал 500 (ошибка 13a2706f).
      // Явная обязательность даёт тот же 422 с `details.field=targets`, что и
      // `targets: []`; сообщение совпадает с веткой `parse`.
      req: true,
      msg: 'targets is required: an array of { owner_type, owner_id } (one or more).',
      parse: (raw: unknown, requestId: string) => {
        if (!Array.isArray(raw) || raw.length === 0) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'targets is required: an array of { owner_type, owner_id } (one or more).',
            { field: 'targets' },
            requestId,
          );
        }
        const targets: Array<{ owner_type: string; owner_id: string }> = [];
        for (const item of raw) {
          if (typeof item !== 'object' || item === null) {
            throw new EtnError(
              'VALIDATION_ERROR',
              'each targets item must be an object { owner_type, owner_id }.',
              { field: 'targets' },
              requestId,
            );
          }
          const rec = item as Record<string, unknown>;
          const ownerType = rec['owner_type'];
          const ownerId = rec['owner_id'];
          if (
            typeof ownerType !== 'string' ||
            !(COMMENT_OWNER_TYPES as readonly string[]).includes(ownerType) ||
            typeof ownerId !== 'string' ||
            ownerId === ''
          ) {
            throw new EtnError(
              'VALIDATION_ERROR',
              'each targets item must be { owner_type: thought|link, owner_id: non-empty string }.',
              { field: 'targets' },
              requestId,
            );
          }
          targets.push({ owner_type: ownerType, owner_id: ownerId });
        }
        return targets;
      },
    },
  },
);

/** GET/DELETE /networks/:id/comments/:id — чтение/удаление. */
export const RestCommentById = defineContract(
  'rest:comments.by-id',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    expected_version: z.number().int().min(1).optional(),
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    comment_id: { from: { kind: 'param', name: 'id' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    edit_date: { from: { kind: 'query' } },
  },
);

/** PATCH /networks/:id/comments/:id — правка. */
export const RestCommentUpdate = defineContract(
  'rest:comments.update',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    expected_version: z.number().int().min(1).optional(),
    title: z.string().nullable().optional(),
    body_md: z.string().optional(),
    valid_from: z.string().optional(),
    valid_to: z.string().nullable().optional(),
    use_time: z.boolean().optional(),
    edit_date: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    comment_id: { from: { kind: 'param', name: 'id' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    title: { from: { kind: 'body' } },
    body_md: { from: { kind: 'body' } },
    valid_from: { from: { kind: 'body' } },
    valid_to: { from: { kind: 'body' } },
    // Флаг «учитывать время» обязан читаться из тела: без записи в REST-карте
    // `parseRest` его не вернёт, и PATCH молча терял бы флаг (ошибка f45fac74,
    // итерация приёмки №11 0.10.1). Создание (`commentFieldsRest`) флаг уже чтит.
    use_time: { from: { kind: 'body' } },
    edit_date: { from: { kind: 'body' } },
  },
);

/** POST /networks/:id/comments/:id/targets — ещё один владелец. */
export const RestCommentAddTarget = defineContract(
  'rest:comments.add-target',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    expected_version: z.number().int().min(1).optional(),
    owner_type: z.enum(COMMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    comment_id: { from: { kind: 'param', name: 'id' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    owner_type: {
      from: { kind: 'body' },
      msg: 'owner_type (thought|link) and owner_id are required.',
    },
    owner_id: {
      from: { kind: 'body' },
      msg: 'owner_type (thought|link) and owner_id are required.',
    },
  },
);

/** DELETE /networks/:id/comments/:id/targets/:ownerType/:ownerId — отвязка. */
export const RestCommentDetachTarget = defineContract(
  'rest:comments.detach-target',
  z.object({
    network_id: NetworkId,
    comment_id: z.string().min(1),
    expected_version: z.number().int().min(1).optional(),
    owner_type: z.enum(COMMENT_OWNER_TYPES),
    owner_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    comment_id: { from: { kind: 'param', name: 'id' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    owner_type: { from: { kind: 'param', name: 'ownerType' } },
    owner_id: { from: { kind: 'param', name: 'ownerId' } },
  },
);

// ---------------------------------------------------------------------------
// Вложения (REST — routes/attachments.ts)
// ---------------------------------------------------------------------------

/** Конечное число → Math.trunc (как optionalIntField прежнего роута). */
const truncInt = (v: unknown): unknown => {
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new EtnError('VALIDATION_ERROR', 'value must be a number.', { field: 'file_size' });
  }
  return Math.trunc(v);
};

/**
 * Целое из QUERY-строки (`limit`, `offset`): значение приходит СТРОКОЙ, поэтому
 * сначала приводится к числу, затем усекается. Тело запроса несёт числа как
 * есть — там работает {@link truncInt}. Поле ошибки — имя query-параметра
 * (жалоба точно указывает, какой параметр некорректен).
 */
const queryInt =
  (field: string) =>
  (v: unknown): unknown => {
    const first = Array.isArray(v) ? v[0] : v;
    const n = typeof first === 'string' && first.trim() !== '' ? Number(first) : first;
    if (typeof n !== 'number' || !Number.isFinite(n)) {
      throw new EtnError('VALIDATION_ERROR', 'value must be a number.', { field });
    }
    return Math.trunc(n);
  };

export const RestAttachmentListOwner = defineContract(
  'rest:attachments.list-owner',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
  },
);

export const RestAttachmentCreate = defineContract(
  'rest:attachments.create',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    kind: {
      from: { kind: 'body' },
      t: z.enum(ATTACHMENT_KINDS),
      req: true,
      msg: 'kind is required (url|file).',
    },
    url: { from: { kind: 'body' }, t: z.string().nullable() },
    file_path: { from: { kind: 'body' }, t: z.string().nullable() },
    file_size: {
      from: { kind: 'body' },
      t: z.number().int(),
      parse: truncInt,
      msg: 'file_size must be a number.',
    },
    mime_type: { from: { kind: 'body' }, t: z.string().nullable() },
    title: { from: { kind: 'body' }, t: z.string().nullable() },
    description: { from: { kind: 'body' }, t: z.string().nullable() },
    position: {
      from: { kind: 'body' },
      t: z.number().int(),
      parse: truncInt,
      msg: 'position must be a number.',
    },
  },
);

export const RestAttachmentFileCreate = defineContract(
  'rest:attachments.create-file',
  z.object({ network_id: NetworkId, owner_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    owner_id: { from: { kind: 'param', name: 'id' } },
    mime_type: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'mime_type is required.',
    },
    data_base64: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'data_base64 is required.',
    },
    title: { from: { kind: 'body' }, t: z.string().nullable() },
  },
);

export const RestAttachmentSearch = defineContract(
  'rest:attachments.search',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    // AST-тело профиля «вложения» в query-параметре (JSON-объект, задача
    // 5a007bed): XOR с плоскими фильтрами (`q`/`kind`/`exclude_owner_*`).
    ast: { from: { kind: 'query' }, parse: parseRestAstQueryParam },
    q: { from: { kind: 'query' }, t: z.string().optional() },
    exclude_owner_type: {
      from: { kind: 'query' },
      t: z.enum(ATTACHMENT_OWNER_TYPES).optional(),
      msg: 'exclude_owner_type must be thought|link|publication.',
    },
    exclude_owner_id: {
      from: { kind: 'query' },
      t: z.string().optional(),
      msg: 'exclude_owner_id must be a string.',
    },
    kind: {
      from: { kind: 'query' },
      t: z.enum(ATTACHMENT_KINDS).optional(),
      msg: 'kind must be url|file.',
    },
    limit: {
      from: { kind: 'query' },
      t: z.number().int().optional(),
      parse: queryInt('limit'),
      msg: 'limit must be a number.',
    },
    offset: {
      from: { kind: 'query' },
      t: z.number().int().optional(),
      parse: queryInt('offset'),
      msg: 'offset must be a number.',
    },
  },
);

export const RestAttachmentRaw = defineContract(
  'rest:attachments.raw',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    path: { from: { kind: 'query' }, t: z.string().min(1), req: true, msg: 'path is required.' },
  },
);

export const RestAttachmentCopy = defineContract(
  'rest:attachments.copy',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
    target_owner_type: {
      from: { kind: 'body' },
      t: z.enum(ATTACHMENT_OWNER_TYPES),
      req: true,
      msg: 'target_owner_type must be thought|link|publication.',
    },
    target_owner_ids: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (!Array.isArray(raw)) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'target_owner_ids must be an array of strings.',
            { field: 'target_owner_ids' },
            requestId,
          );
        }
        return raw.map((v) => {
          if (typeof v !== 'string' || v === '') {
            throw new EtnError(
              'VALIDATION_ERROR',
              'target_owner_ids contains a non-string or an empty string.',
              { field: 'target_owner_ids' },
              requestId,
            );
          }
          return v;
        });
      },
      req: true,
    },
  },
);

export const RestAttachmentById = defineContract(
  'rest:attachments.by-id',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
  },
);

/**
 * `GET /attachments/{id}/usage` — использование вложения (0.11.1, задача
 * 46cf4bcb): владельцы (мысли, связи, публикации), которые держат этот
 * носитель. Нужно «облачкам» в диалоге выбора обложки публикации.
 */
export const RestAttachmentUsage = defineContract(
  'rest:attachments.usage',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
  },
);

/**
 * REST `PATCH /attachments/{id}` (0.12.1, задача 478f8c1f, операция
 * `28ecc295`): правка МЕТАДАННЫХ вложения — только `title`/`description`/`icon`.
 * Смена владельца отсюда убрана (владельцами управляют `POST`/`DELETE
 * /attachments/{id}/owners`), как и правка `url`/`file_path` местоположения.
 */
export const RestAttachmentUpdate = defineContract(
  'rest:attachments.update',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
    title: { from: { kind: 'body' }, t: z.string().nullable() },
    description: { from: { kind: 'body' }, t: z.string().nullable() },
    icon: { from: { kind: 'body' }, t: z.string().nullable() },
  },
);

/**
 * REST `POST /attachments/{id}/owners` (0.12.1, задача 6ba247cc, операция
 * `6ba247cc`): добавить одного или нескольких владельцев существующему
 * вложению. Идемпотентно — уже владеющие попадают в `skipped`.
 */
export const RestAttachmentOwnersAdd = defineContract(
  'rest:attachments.owners-add',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
    owner_type: {
      from: { kind: 'body' },
      t: z.enum(ATTACHMENT_OWNER_TYPES),
      req: true,
      msg: 'owner_type must be thought|link|publication.',
    },
    owner_ids: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (!Array.isArray(raw)) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'owner_ids must be a non-empty array of strings.',
            { field: 'owner_ids' },
            requestId,
          );
        }
        const ids = raw.map((v) => {
          if (typeof v !== 'string' || v === '') {
            throw new EtnError(
              'VALIDATION_ERROR',
              'owner_ids contains a non-string or an empty string.',
              { field: 'owner_ids' },
              requestId,
            );
          }
          return v;
        });
        if (ids.length === 0) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'owner_ids must be a non-empty array of strings.',
            { field: 'owner_ids' },
            requestId,
          );
        }
        return ids;
      },
      req: true,
    },
  },
);

/**
 * REST `DELETE /attachments/{id}/owners` (0.12.1, задача 4924d61e, операция
 * `4924d61e`): снять ОДНО владение пары (вложение, объект). Защиты 409
 * (`ATTACHMENT_OWNER_IS_ICON` — запрет; `ATTACHMENT_OWNER_IN_TEXT` —
 * предупреждение, повтор с `confirm: true`). Ответ —
 * `{ removed, attachment_deleted }`.
 */
export const RestAttachmentOwnerRemove = defineContract(
  'rest:attachments.owner-remove',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
    owner_type: {
      from: { kind: 'body' },
      t: z.enum(ATTACHMENT_OWNER_TYPES),
      req: true,
      msg: 'owner_type must be thought|link|publication.',
    },
    owner_id: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'owner_id is required.',
    },
    confirm: { from: { kind: 'body' }, t: z.boolean(), msg: 'confirm must be a boolean.' },
  },
);

export const RestAttachmentContentPut = defineContract(
  'rest:attachments.content-put',
  z.object({ network_id: NetworkId, attachment_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    attachment_id: { from: { kind: 'param', name: 'id' } },
    data_base64: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'data_base64 is required.',
    },
    mime_type: { from: { kind: 'body' }, t: z.string().optional() },
  },
);

// ---------------------------------------------------------------------------
// Сети и участники (REST — routes/networks.ts)
// ---------------------------------------------------------------------------

/**
 * POST /networks — создание сети.
 *
 * `description` проходит доменную проверку длины (не длиннее 600 знаков
 * Unicode, требование `2da0e70e`; code points, не UTF-16 — `Zod .max` здесь
 * намеренно не используется). `when_to_use` этот канал не принимает: при
 * создании он не сохраняется, молчаливое отбрасывание допустимо для REST
 * (MCP-канал отклоняет переданное поле `VALIDATION_ERROR`).
 *
 * `type_roles` принимает и `null` (задача `9ea7fe0b`): `null` — очистка роли,
 * она действительна в любом канале; непустые id проверяет домен
 * (`NetworkServiceImpl.createNetwork`) по тем же правилам, что при правке сети.
 */
export const RestNetworkCreate = defineContract(
  'rest:networks.create',
  z.object({
    display_name: z.string().min(1),
    description: z.string().nullable().optional(),
  }),
  {
    display_name: {
      from: { kind: 'body' },
      msg: 'display_name is required and must not be empty.',
      check: (v: unknown) =>
        typeof v === 'string' && v.trim() === ''
          ? 'display_name is required and must not be empty.'
          : null,
    },
    description: {
      from: { kind: 'body' },
      parse: (raw: unknown) => (typeof raw === 'string' ? raw || null : null),
    },
    type_roles: {
      from: { kind: 'body' },
      t: z.record(z.string(), z.string().nullable()).optional(),
    },
  },
);

/** GET/PATCH /networks/:id — параметры пути. */
export const RestNetworkById = defineContract(
  'rest:networks.by-id',
  z.object({ network_id: NetworkId }),
  { network_id: { from: { kind: 'param', name: 'networkId' } } },
);

/** POST /networks/:id/members — добавление участника. */
export const RestNetworkMemberAdd = defineContract(
  'rest:networks.member-add',
  z.object({ network_id: NetworkId, user_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    user_id: { from: { kind: 'body' }, msg: 'user_id is required.' },
  },
);

/** DELETE/PATCH /networks/:id/members/:uid — параметры пути. */
export const RestNetworkMemberById = defineContract(
  'rest:networks.member-by-id',
  z.object({ network_id: NetworkId, uid: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    uid: { from: { kind: 'param' } },
  },
);

/** PATCH /networks/:id/members/:uid — передача владения. */
export const RestNetworkMemberPatch = defineContract(
  'rest:networks.member-patch',
  z.object({ network_id: NetworkId, uid: z.string().min(1), role: z.enum(['owner']) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    uid: { from: { kind: 'param' } },
    role: { from: { kind: 'body' }, msg: 'Only ownership transfer is supported (role: "owner").' },
  },
);

/** PUT /networks/:id/preferences/:key — параметры пути (key проверяет роут). */
export const RestNetworkPreferenceKey = defineContract(
  'rest:networks.preference-key',
  z.object({ network_id: NetworkId, key: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    key: { from: { kind: 'param' } },
  },
);

// ---------------------------------------------------------------------------
// Серверные настройки пользователя вне сети (REST — routes/me.ts)
// ---------------------------------------------------------------------------

/** PUT /users/me/settings/:key — имя настройки из пути (ADR 3a829d25). */
export const RestUserSettingKey = defineContract(
  'rest:users.me.setting-key',
  z.object({ key: z.string().min(1) }),
  {
    key: { from: { kind: 'param' } },
  },
);

/**
 * PUT /users/me/wallpaper — JSON-ветка загрузки фоновой картинки (0.16.1,
 * задача 8e007e63, операция 31ef478a). Стандарт 02c164ed: хендлер читает из
 * `parseRest` только объявленные поля. Структуру `meta` проверяет домен
 * (422 с details) — контракт объявляет лишь её наличие и JSON-форму;
 * `mime_type` необязателен: при отсутствии тип берётся из магических байтов.
 * Multipart-ветка читается потоком частей (как у вложений) — это не JSON-тело.
 */
export const RestUserWallpaperUpload = defineContract(
  'rest:users.me.wallpaper.upload',
  z.object({
    data_base64: z.string(),
    meta: z.unknown(),
    mime_type: z.string().min(1).optional(),
  }),
  {
    data_base64: { from: { kind: 'body' } },
    meta: { from: { kind: 'body' }, t: z.unknown(), req: true, msg: 'meta is required.' },
    mime_type: { from: { kind: 'body' } },
  },
);

/** Формат идентификатора сети в query операции картинки (uuid). */
const WALLPAPER_NETWORK_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Query-параметр ВСЕХ методов `/users/me/wallpaper*` (0.16.1, задача 5db41abf;
 * ревизия операции 31ef478a 2026-11-13): картинка — своя на пару
 * «пользователь × сеть», поэтому `network_id` обязателен и проверяется по
 * формату uuid. Участие пользователя в сети проверяет сам роут (403).
 */
export const RestUserWallpaperQuery = defineContract(
  'rest:users.me.wallpaper.query',
  z.object({ network_id: NetworkId }),
  {
    network_id: {
      from: { kind: 'query' },
      msg: 'network_id is required.',
      check: (value) =>
        typeof value === 'string' && WALLPAPER_NETWORK_ID_RE.test(value)
          ? null
          : 'network_id must be a UUID.',
    },
  },
);

// ---------------------------------------------------------------------------
// Языковые настройки (REST — routes/language.ts; ADR daab6ac4, задача f99f0542)
// ---------------------------------------------------------------------------

/** PUT /admin/settings/language — язык сервера по умолчанию (админ). */
export const RestAdminLanguageSetting = defineContract(
  'rest:admin.settings.language',
  z.object({ language: z.string().min(1) }),
  {
    language: {
      from: { kind: 'body' },
      req: true,
      msg: 'language is required.',
    },
  },
);

// ---------------------------------------------------------------------------
// Связи (REST — routes/links.ts) и импорт (routes/import.ts)
// ---------------------------------------------------------------------------

export const RestLinkGet = defineContract(
  'rest:links.get',
  z.object({ network_id: NetworkId, link_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    link_id: { from: { kind: 'param', name: 'id' } },
    at_layer_id: { from: { kind: 'query' }, t: z.string().min(1).optional() },
  },
);

export const RestLinkPatch = defineContract(
  'rest:links.patch',
  z.object({
    network_id: NetworkId,
    link_id: z.string().min(1),
    expected_version: z.number().int().min(1).optional(),
    edit_date: z.string().optional(),
    // Ручные даты метаданных связи (волна 24б, a1b2ea26).
    created_at: z.string().optional(),
    updated_at: z.string().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    link_id: { from: { kind: 'param', name: 'id' } },
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
    source_id: {
      from: { kind: 'body' },
      t: z.string().optional(),
      msg: 'source_id and target_id change together.',
    },
    target_id: {
      from: { kind: 'body' },
      t: z.string().optional(),
      msg: 'source_id and target_id change together.',
    },
    type_id: { from: { kind: 'body' }, t: z.string().nullable().optional() },
    color: { from: { kind: 'body' }, t: z.string().nullable().optional() },
    style: {
      from: { kind: 'body' },
      t: z.enum(LINK_STYLES).nullable().optional(),
      msg: 'Invalid link style.',
    },
    width: { from: { kind: 'body' }, t: z.number().int().nullable().optional() },
    active: { from: { kind: 'body' }, t: z.boolean().optional() },
    marked_for_deletion: { from: { kind: 'body' }, t: z.boolean().optional() },
    edit_date: { from: { kind: 'body' }, t: z.string().optional() },
    created_at: { from: { kind: 'body' }, t: z.string().optional() },
    updated_at: { from: { kind: 'body' }, t: z.string().optional() },
  },
);

export const RestLinkDeletionCheck = defineContract(
  'rest:links.deletion-check',
  z.object({ network_id: NetworkId, link_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    link_id: { from: { kind: 'param', name: 'id' } },
  },
);

export const RestLinkDeletionCheckBatch = defineContract(
  'rest:links.deletion-check-batch',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ids: {
      from: { kind: 'body' },
      t: z.array(z.string().min(1)).min(1),
      req: true,
      msg: 'ids is required (a non-empty array of strings).',
    },
  },
);

export const RestLinksByThought = defineContract(
  'rest:links.by-thought',
  z.object({ network_id: NetworkId, thought_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    thought_id: { from: { kind: 'param', name: 'id' } },
    group: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown) =>
        typeof v === 'string' && v !== 'type' ? 'Only group=type is supported.' : null,
    },
    show_inactive: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
    show_trash: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
  },
);

/** POST /networks/:id/import/preview — { archive_b64 }. */
export const RestImportPreview = defineContract(
  'rest:import.preview',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    archive_b64: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'The archive_b64 field is required and must be a non-empty string.',
    },
  },
);

/** POST /networks/:id/import/commit — { archive_b64, parent_thought_id, etnx }. */
export const RestImportCommit = defineContract(
  'rest:import.commit',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    archive_b64: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'The archive_b64 field is required and must be a non-empty string.',
    },
    parent_thought_id: {
      from: { kind: 'body' },
      t: z.string().min(1),
      req: true,
      msg: 'The parent_thought_id field is required and must be a UUID.',
    },
    etnx: {
      from: { kind: 'body' },
      parse: (raw: unknown) => {
        if (raw === undefined) return undefined;
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          throw new EtnError('VALIDATION_ERROR', 'The etnx field must be an object.', {
            field: 'etnx',
          });
        }
        const obj = raw as Record<string, unknown>;
        const slices: Record<string, boolean> = {};
        for (const key of ['include_types', 'include_attachments', 'include_chronology'] as const) {
          if (obj[key] !== undefined) {
            if (typeof obj[key] !== 'boolean') {
              throw new EtnError('VALIDATION_ERROR', `etnx.${key} must be a boolean.`, {
                field: `etnx.${key}`,
              });
            }
            slices[key] = obj[key] as boolean;
          }
        }
        return slices;
      },
    },
  },
);

// ---------------------------------------------------------------------------
// Поиск, экспорт, упоминания (REST — routes/search.ts)
// ---------------------------------------------------------------------------

export const RestSearchQuery = defineContract(
  'rest:search.query',
  z
    .object({
      // Задача eb1a3f43, требование c98d5d19: `network_id` из URL-path
      // (`/networks/:networkId/search`) не валидируется zod-схемой, чтобы
      // XOR-refine не отвергал кросс-сетевой запрос с `network_ids`. Роут
      // берёт сеть из `req.params.networkId` и при наличии `network_ids`
      // дополняет ею веер.
      // Задача eb1a3f43: веерный режим — `network_ids` опционален.
      network_ids: z.array(NetworkId).optional(),
      // AST-условие мыслевых настроек (профиль `thoughts`) в query-параметре
      // (JSON-объект, задача d5e8ddc1): XOR с плоскими мыслевыми параметрами.
      ast: z.record(z.string(), z.unknown()).optional(),
      q: z.string().min(1),
      scope: z.string().optional(),
      in: z.string().optional(),
      from_thought_id: z.string().min(1).optional(),
      type_id: z.array(z.string().min(1)).optional(),
      link_type_id: z.array(z.string().min(1)).optional(),
      show_inactive: z.boolean().optional(),
      trashed: z.boolean().optional(),
      author_id: z.string().optional(),
      editor_id: z.string().optional(),
      // Мысль-фокус карты — контекст разрешения токенов `$thought*` в `ast`
      // (задача 4b1cc3d4). Корпусный по сосуществованию с `ast`: в XOR
      // плоских МЫСЛЕВЫХ параметров не входит (см. refine ниже).
      focus_thought_id: z.string().min(1).optional(),
      limit: z.number().int().min(1).optional(),
      offset: z.number().int().min(0).optional(),
    })
    // Задача d5e8ddc1, требование b91336e7: `ast` XOR плоские МЫСЛЕВЫЕ
    // параметры. В REST `type_id` — repeatable: при отсутствии параметра
    // парсер кладёт `[]`, поэтому проверяем длину, а не наличие ключа.
    // Корпусные (`q`, `scope`, `link_type_id`, `author_id`, `editor_id`) с
    // `ast` совместимы всегда.
    .refine(
      (v) =>
        v.ast === undefined ||
        ((v.type_id?.length ?? 0) === 0 &&
          v.show_inactive === undefined &&
          v.trashed === undefined &&
          v.in === undefined &&
          v.from_thought_id === undefined),
      {
        message: `The ast field is incompatible with flat thought parameters (${SEARCH_AST_EXCLUSIVE_PARAMS.join(
          ', ',
        )}): provide either ast or flat parameters.`,
      },
    ),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    // `repeatable: true` парсера: при отсутствии параметра в строке запроса
    // парсер кладёт `[]`; `.min(1)` здесь ломает одиночную сеть. Длину
    // проверяет роут (`input.network_ids.length > 0`).
    network_ids: { from: { kind: 'query', repeatable: true }, t: z.array(NetworkId).optional() },
    // AST-тело в query-параметре — та же форма, что у одноимённого поля тела
    // `etn.thoughts.query` (задача d5e8ddc1); строгую форму проверяет доменный
    // `parseFilterAst` позднее (в роуте), здесь — только JSON-декодирование.
    ast: { from: { kind: 'query' }, parse: parseRestAstQueryParam },
    q: {
      from: { kind: 'query' },
      parse: (raw: unknown) => {
        const first = Array.isArray(raw) ? raw[0] : raw;
        return typeof first === 'string' && first.trim() !== '' ? first : undefined;
      },
      msg: 'The q parameter is required and must not be empty.',
    },
    scope: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown) =>
        typeof v === 'string' &&
        !['names', 'texts', 'links', 'chronology', 'all', 'thoughts'].includes(v)
          ? 'Invalid scope.'
          : null,
    },
    in: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown) =>
        typeof v === 'string' && v !== 'subtree' ? 'in must equal "subtree".' : null,
    },
    from_thought_id: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown, all: Record<string, unknown>) =>
        v === undefined && all['in'] === 'subtree'
          ? 'from_thought_id is required when in=subtree.'
          : null,
    },
    type_id: {
      from: { kind: 'query', repeatable: true },
      t: z.array(z.string().min(1)).optional(),
    },
    link_type_id: {
      from: { kind: 'query', repeatable: true },
      t: z.array(z.string().min(1)).optional(),
    },
    show_inactive: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
    trashed: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
    author_id: { from: { kind: 'query' }, t: z.string().optional() },
    editor_id: { from: { kind: 'query' }, t: z.string().optional() },
    // Мысль-фокус карты: query-параметр `focus_thought_id` (задача 4b1cc3d4),
    // совместим с `ast` — контекст токенов `$thought*`, а не критерий отбора.
    focus_thought_id: { from: { kind: 'query' }, t: z.string().optional() },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

export const RestMentionsScan = defineContract(
  'rest:mentions.scan',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    texts: {
      from: { kind: 'body' },
      t: z.array(z.string()).min(1),
      req: true,
      msg: 'texts is required (an array of strings).',
      check: (v: unknown) => {
        const arr = v as string[];
        if (arr.length > 50) return 'texts must not contain more than 50 items.';
        const total = arr.reduce((sum, t) => sum + t.length, 0);
        if (total > 20000) return 'Total length of texts must not exceed 20000 characters.';
        return null;
      },
    },
    show_inactive: { from: { kind: 'body' }, t: z.boolean().optional() },
    exclude_thought_id: { from: { kind: 'body' }, t: z.string().optional() },
  },
);

/**
 * `GET /networks/:networkId/thoughts/duplicates` — контракт для веерного режима
 * (задача eb1a3f43, требование c98d5d19). `network_ids` задаёт дополнительные
 * сети для fan-out; `:networkId` интерпретируется как одна из сетей веера.
 * XOR проверяется в роуте (см. `routes/thoughts.ts`).
 */
export const RestThoughtDuplicates = defineContract(
  'rest:thoughts.duplicates',
  z.object({
    // `network_id` из URL-path (`/networks/:networkId/thoughts/duplicates`)
    // не валидируется zod-схемой: кросс-сетевой запрос всегда несёт и path,
    // и `network_ids`. Роут читает networkId из path и дополняет веер.
    network_ids: z.array(NetworkId).optional(),
    title: z.string().min(1),
    // Repeatable: ?synonyms=a&synonyms=b или ?synonyms=a,b — оба варианта
    // принимаются (роут склеивает).
    synonyms: z.array(z.string().min(1)).optional(),
    type_ids: z.array(z.string().min(1)).optional(),
    // Семантика сопоставления (ошибка 11f14a81): `dedupe` по умолчанию,
    // `search` — живой поиск диалога/пикеров.
    mode: z.enum(['dedupe', 'search']).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    // `repeatable: true` парсера: при отсутствии параметра в строке запроса
    // парсер кладёт `[]`; `.min(1)` здесь ломает одиночную сеть. Длину
    // проверяет роут (`input.network_ids.length > 0`).
    network_ids: { from: { kind: 'query', repeatable: true }, t: z.array(NetworkId).optional() },
    title: { from: { kind: 'query' }, req: true, msg: 'title is required.' },
    synonyms: {
      from: { kind: 'query', repeatable: true },
      t: z.array(z.string().min(1)).optional(),
    },
    type_ids: {
      from: { kind: 'query', repeatable: true },
      t: z.array(z.string().min(1)).optional(),
    },
    mode: { from: { kind: 'query' }, t: z.enum(['dedupe', 'search']).optional() },
  },
);

export const RestExport = defineContract('rest:export.start', z.object({ network_id: NetworkId }), {
  network_id: { from: { kind: 'param', name: 'networkId' } },
  thought_ids: {
    from: { kind: 'body' },
    t: z.array(z.string().min(1)).min(1),
    req: true,
    msg: 'thought_ids is required (a non-empty array of strings).',
  },
  format: {
    from: { kind: 'body' },
    t: z.enum(EXPORT_FORMATS),
    req: true,
    msg: 'Invalid format.',
  },
  etnx: {
    from: { kind: 'body' },
    parse: (raw: unknown, requestId: string) => {
      if (raw === undefined) return undefined;
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new EtnError(
          'VALIDATION_ERROR',
          'The etnx field must be an object.',
          { field: 'etnx' },
          requestId,
        );
      }
      const obj = raw as Record<string, unknown>;
      const opts: Record<string, unknown> = {};
      for (const key of [
        'include_types',
        'include_attachments',
        'include_chronology',
        'include_subtree',
      ] as const) {
        if (obj[key] !== undefined) {
          if (typeof obj[key] !== 'boolean') {
            throw new EtnError(
              'VALIDATION_ERROR',
              `etnx.${key} must be a boolean.`,
              { field: `etnx.${key}` },
              requestId,
            );
          }
          opts[key] = obj[key] as boolean;
        }
      }
      if (obj['subtree_depth'] !== undefined) {
        if (typeof obj['subtree_depth'] !== 'number' || !Number.isInteger(obj['subtree_depth'])) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'etnx.subtree_depth must be an integer.',
            { field: 'etnx.subtree_depth' },
            requestId,
          );
        }
        const depth = obj['subtree_depth'] as number;
        if (depth < 1 || depth > ETNX_SUBTREE_DEPTH_MAX) {
          throw new EtnError(
            'VALIDATION_ERROR',
            `etnx.subtree_depth must be in the range 1..${ETNX_SUBTREE_DEPTH_MAX}.`,
            { field: 'etnx.subtree_depth', min: 1, max: ETNX_SUBTREE_DEPTH_MAX },
            requestId,
          );
        }
        opts.subtree_depth = depth;
      }
      return opts;
    },
  },
});

export const RestJobById = defineContract(
  'rest:jobs.by-id',
  z.object({ job_id: z.string().min(1) }),
  { job_id: { from: { kind: 'param', name: 'jobId' } } },
);

// ---------------------------------------------------------------------------
// REST-тела (делегаты ручных парсеров роутов; общая форма — как у MCP)
// ---------------------------------------------------------------------------

/** Разобрать ТОЛЬКО тело запроса по контракту (делегат старых parseXBody). */
export function parseBody<S extends z.ZodObject>(
  contract: OperationContract<S>,
  body: unknown,
  requestId: string,
): z.infer<S> & Record<string, unknown> {
  return parseRest(contract, {
    id: requestId,
    params: {},
    query: {},
    headers: {},
    body,
  } as unknown as FastifyRequest);
}

/**
 * Отклонить неизвестные поля тела запроса (`VALIDATION_ERROR` 422 с
 * `details.fields` — что пришло, `details.allowed` — что допустимо) вместо
 * молчаливого отбрасывания (ошибка d9ba9e68, 0.15.4; та же диагностика, что у
 * требования 40efde41 для тел отбора).
 *
 * Вызывается из {@link parseRest} для КАЖДОГО REST-тела, у которого контракт
 * объявляет хотя бы одно поле (ошибка 244859b9): так строгость получают все
 * роуты сразу — комментарии, вложения, batch-копирование и прочие, — а не
 * только те, где вызов поставили руками. `allowed` строится по rest-карте,
 * поэтому подсказка включает и REST-only поля (их нет в общей zod-схеме).
 *
 * Проверяются только тела-объекты: тип тела (`null`/массив) отклонит
 * {@link parseRest} собственной ошибкой.
 */
export function assertKnownBodyFields(
  contract: OperationContract<z.ZodObject>,
  body: unknown,
  requestId: string,
): void {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return;
  const restSpecs = contract.rest as Record<string, RestFieldSpec>;
  // Объявленные поля операции: у тела ключ берётся из `from.name` (если задан),
  // у полей из пути/query/header — имя поля операции. Присланное в теле
  // объявленное поле не «неизвестно»: значение всё равно берётся из своего
  // источника (путь/заголовок), а лишний дубль в теле исторически принимался —
  // так клиенты и присылают `network_id` вместе с `:networkId` в URL.
  const declaredFields = Object.entries(restSpecs).flatMap(([key, spec]) => {
    const from = spec.from ?? { kind: 'body' as const };
    return from.kind === 'body' ? [from.name ?? key] : [key];
  });
  // Поля общей схемы, которых нет в rest-карте, REST тоже читает из тела —
  // напрямую, доменным парсером по сырому body (например, плоские критерии и
  // `ast` у `POST /thoughts/query`). Считать их неизвестными нельзя.
  const schemaOnlyFields = Object.keys(contract.schema.shape).filter((key) => !(key in restSpecs));
  const allowed = [...new Set([...declaredFields, ...schemaOnlyFields])];
  const unknown = Object.keys(body).filter((key) => !allowed.includes(key));
  if (unknown.length > 0) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `Unknown fields: ${unknown.join(', ')}. Allowed: ${allowed.join(', ')}.`,
      { fields: unknown, allowed },
      requestId,
    );
  }
}

/** Непустой массив непустых строк (parseAnchorIds прежних роутов). */
export const AnchorIdsSchema = z.array(z.string().min(1)).min(1);

/** Максимальный размер inline-иконки (256 КиБ, 08-ui-spec.md §6.8). */
export const ICON_MAX_BYTES = 256 * 1024;

/** Проверка image-иконки (data:image URL в лимите) — канонические сообщения. */
export function assertImageIcon(icon: string | null | undefined, requestId?: string): void {
  if (icon === undefined || icon === null || icon === '') return;
  if (/^https?:\/\//i.test(icon)) return;
  const match = /^data:image\/[a-zA-Z0-9.+-]+;base64,(.+)$/i.exec(icon);
  if (match === null) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'icon must be a data:image URL or an http(s) URL.',
      { field: 'icon' },
      requestId,
    );
  }
  const b64 = match[1] ?? '';
  const padding = b64.endsWith('==') ? 2 : b64.endsWith('=') ? 1 : 0;
  const bytes = Math.floor((b64.length * 3) / 4) - padding;
  if (bytes > ICON_MAX_BYTES) {
    throw new EtnError(
      'VALIDATION_ERROR',
      `Icon file is too large (${bytes} bytes; limit ${ICON_MAX_BYTES}).`,
      { field: 'icon', limit: ICON_MAX_BYTES },
      requestId,
    );
  }
}

/** Тело POST /thoughts. */
export const RestThoughtCreateBody = defineContract(
  'rest:thoughts.create-body',
  z
    .object({
      title: z.string().min(1),
      synonyms: z.union([z.string(), z.array(z.string())]).optional(),
      type_id: z.string().nullable().optional(),
      icon: z.string().nullable().optional(),
      icon_kind: z.enum(ICON_KINDS).optional(),
      icon_color: z.string().nullable().optional(),
      active: z.boolean().optional(),
      fg_color: z.string().nullable().optional(),
      bg_color: z.string().nullable().optional(),
      font_bold: z.boolean().optional(),
      font_italic: z.boolean().optional(),
      font_underline: z.boolean().optional(),
      font_strike: z.boolean().optional(),
      // Родитель новой мысли (ошибка d9ba9e68, 0.15.4) — сокращённая запись
      // ребра `create_link { direction: "parent" }`.
      parent_id: z.string().min(1).optional(),
      // Дата правки истории из таймлапса (ADR 5f1e4ad0).
      edit_date: z.string().optional(),
    })
    // Вид иконки `icon`: имя обязано быть в каталоге Lucide (задача 610a440e).
    .refine(libraryIconValid, { message: LIBRARY_ICON_MESSAGE, path: ['icon'] })
    .refine(iconColorValid, { message: ICON_COLOR_MESSAGE, path: ['icon_color'] }),
  {
    title: { from: { kind: 'body' }, msg: 'title is required and must not be empty.' },
    synonyms: { from: { kind: 'body' } },
    type_id: { from: { kind: 'body' } },
    icon: { from: { kind: 'body' } },
    icon_kind: { from: { kind: 'body' } },
    icon_color: { from: { kind: 'body' } },
    active: { from: { kind: 'body' } },
    fg_color: { from: { kind: 'body' } },
    bg_color: { from: { kind: 'body' } },
    font_bold: { from: { kind: 'body' } },
    font_italic: { from: { kind: 'body' } },
    font_underline: { from: { kind: 'body' } },
    font_strike: { from: { kind: 'body' } },
    parent_id: { from: { kind: 'body' } },
    edit_date: { from: { kind: 'body' } },
    create_link: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (raw === undefined) return undefined;
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'create_link must be an object.',
            { field: 'create_link' },
            requestId,
          );
        }
        const cl = raw as Record<string, unknown>;
        const direction = cl['direction'];
        if (direction !== 'parent' && direction !== 'child') {
          throw new EtnError(
            'VALIDATION_ERROR',
            'create_link.direction must be "parent" or "child".',
            { field: 'create_link.direction' },
            requestId,
          );
        }
        const targetThoughtId = cl['target_thought_id'];
        if (typeof targetThoughtId !== 'string' || targetThoughtId === '') {
          throw new EtnError(
            'VALIDATION_ERROR',
            'create_link.target_thought_id is required.',
            { field: 'create_link.target_thought_id' },
            requestId,
          );
        }
        return {
          direction,
          target_thought_id: targetThoughtId,
          type_id: typeof cl['type_id'] === 'string' ? cl['type_id'] : null,
        };
      },
    },
    // Постоянный комментарий, создаваемый вместе с мыслью (0.12.1, задача
    // aa79c82d): `comment { body_md }`. Один запрос — одна транзакция,
    // разбирается наравне с `create_link` (поле вне общей zod-схемы).
    comment: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (raw === undefined) return undefined;
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'comment must be an object.',
            { field: 'comment' },
            requestId,
          );
        }
        const c = raw as Record<string, unknown>;
        const bodyMd = c['body_md'];
        // Пустое тело допустимо (ошибка 00f1d0e6: пустой комментарий — не
        // ошибка); поле обязано быть строкой — иначе непонятна природа значения.
        if (typeof bodyMd !== 'string') {
          throw new EtnError(
            'VALIDATION_ERROR',
            'comment.body_md is required and must be a string.',
            { field: 'comment.body_md' },
            requestId,
          );
        }
        return { body_md: bodyMd };
      },
    },
  },
);

/** Тело PATCH /thoughts/:id. */
export const RestThoughtUpdateBody = defineContract(
  'rest:thoughts.update-body',
  z
    .object({
      title: z.string().min(1).optional(),
      synonyms: z.union([z.string(), z.array(z.string())]).optional(),
      type_id: z.string().nullable().optional(),
      icon: z.string().nullable().optional(),
      icon_kind: z.enum(ICON_KINDS).optional(),
      icon_color: z.string().nullable().optional(),
      icon_attachment_id: z.string().nullable().optional(),
      active: z.boolean().optional(),
      marked_for_deletion: z.boolean().optional(),
      fg_color: z.string().nullable().optional(),
      bg_color: z.string().nullable().optional(),
      font_bold: z.boolean().nullable().optional(),
      font_italic: z.boolean().nullable().optional(),
      font_underline: z.boolean().nullable().optional(),
      font_strike: z.boolean().nullable().optional(),
      // Перемещение в иерархии (ошибка d9ba9e68, 0.15.4): после правки у
      // мысли ровно один структурный родитель — этот.
      parent_id: z.string().min(1).optional(),
      // Дата правки истории из таймлапса (ADR 5f1e4ad0).
      edit_date: z.string().optional(),
      // Ручные даты метаданных (волна 24б, a1b2ea26): переопределяют
      // created_at/updated_at (формат и не-будущее — в домене).
      created_at: z.string().optional(),
      updated_at: z.string().optional(),
    })
    // Вид иконки `icon`: имя обязано быть в каталоге Lucide (задача 610a440e).
    .refine(libraryIconValid, { message: LIBRARY_ICON_MESSAGE, path: ['icon'] })
    .refine(iconColorValid, { message: ICON_COLOR_MESSAGE, path: ['icon_color'] }),
  {
    title: { from: { kind: 'body' } },
    synonyms: { from: { kind: 'body' } },
    type_id: { from: { kind: 'body' } },
    icon: { from: { kind: 'body' } },
    icon_kind: { from: { kind: 'body' } },
    icon_color: { from: { kind: 'body' } },
    icon_attachment_id: { from: { kind: 'body' } },
    active: { from: { kind: 'body' } },
    marked_for_deletion: { from: { kind: 'body' } },
    fg_color: { from: { kind: 'body' } },
    bg_color: { from: { kind: 'body' } },
    font_bold: { from: { kind: 'body' } },
    font_italic: { from: { kind: 'body' } },
    font_underline: { from: { kind: 'body' } },
    font_strike: { from: { kind: 'body' } },
    parent_id: { from: { kind: 'body' } },
    edit_date: { from: { kind: 'body' } },
    created_at: { from: { kind: 'body' } },
    updated_at: { from: { kind: 'body' } },
  },
);

/** Тело POST /thoughts/copy-batch. */
export const RestThoughtCopyBody = defineContract(
  'rest:thoughts.copy-body',
  z.object({
    source_network_id: z.string().min(1),
    parent_thought_id: z.string().min(1),
  }),
  {
    source_network_id: {
      from: { kind: 'body' },
      msg: 'source_network_id is required and must not be empty.',
    },
    parent_thought_id: {
      from: { kind: 'body' },
      msg: 'parent_thought_id is required and must not be empty.',
    },
    thoughts: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (!Array.isArray(raw) || raw.length === 0) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'thoughts must be a non-empty array of thought snapshots.',
            { field: 'thoughts' },
            requestId,
          );
        }
        const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
        return raw.map((it, idx) => {
          if (typeof it !== 'object' || it === null || Array.isArray(it)) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `thoughts[${idx}] must be an object.`,
              { field: `thoughts[${idx}]` },
              requestId,
            );
          }
          const item = it as Record<string, unknown>;
          if (
            item['source_id'] !== undefined &&
            item['source_id'] !== null &&
            item['source_id'] !== '' &&
            (typeof item['source_id'] !== 'string' || !UUID_RE.test(item['source_id'] as string))
          ) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `thoughts[${idx}].source_id must be a UUID string.`,
              { field: `thoughts[${idx}].source_id` },
              requestId,
            );
          }
          return item;
        });
      },
      req: true,
    },
    links: {
      from: { kind: 'body' },
      parse: (raw: unknown, requestId: string) => {
        if (raw === undefined) return undefined;
        if (!Array.isArray(raw)) {
          throw new EtnError(
            'VALIDATION_ERROR',
            'links must be an array.',
            { field: 'links' },
            requestId,
          );
        }
        return raw.map((it, idx) => {
          if (typeof it !== 'object' || it === null || Array.isArray(it)) {
            throw new EtnError(
              'VALIDATION_ERROR',
              `links[${idx}] must be an object.`,
              { field: `links[${idx}]` },
              requestId,
            );
          }
          return it;
        });
      },
    },
  },
);

/** Общий контракт заголовка If-Match (expected_version). */
export const RestIfMatch = defineContract(
  'rest:if-match',
  z.object({ expected_version: z.number().int().min(1).optional() }),
  {
    expected_version: {
      from: { kind: 'header', name: 'If-Match', int: true },
      msg: 'If-Match header must contain an integer version.',
    },
  },
);

/**
 * Тело focus-переопределения (show_inactive / show_trash / link_filter).
 *
 * `link_filter` в общей схеме не описан и разбирается доменным
 * `parseLinkTypeFilter` по сырому body (задача c965ad03); в rest-карту он
 * внесён, чтобы строгость парсера (ошибка 244859b9) не считала легитимное поле
 * неизвестным.
 */
export const RestFocusBody = defineContract(
  'rest:thoughts.focus-body',
  z.object({ show_inactive: z.boolean().optional(), show_trash: z.boolean().optional() }),
  {
    show_inactive: { from: { kind: 'body' } },
    show_trash: { from: { kind: 'body' } },
    link_filter: { from: { kind: 'body' } },
  },
);

/** Тело { ids: string[] } для пакетных операций. */
export const RestIdsBody = defineContract('rest:ids-body', z.object({}), {
  ids: {
    from: { kind: 'body' },
    t: z.array(z.string().min(1)).min(1),
    req: true,
    msg: 'ids is required (a non-empty array of strings).',
  },
});

/**
 * Направления REST-маршрута соседей (ошибка 791f14a9): только три значения,
 * которые обещает сообщение контракта. `both` — расширение MCP (оба
 * направления одним списком), REST его не поддерживает; домен неизвестное
 * значение молча трактует как `siblings`, поэтому отказывает контракт.
 */
const REST_NEIGHBOR_DIRS = ['parents', 'children', 'siblings'] as const;

/** Query GET /networks/:id/thoughts/:id/neighbors (`dir` — только три значения, ошибка 791f14a9). */
export const RestNeighborsQuery = defineContract(
  'rest:thoughts.neighbors-query',
  z.object({
    network_id: NetworkId,
    dir: z.enum(REST_NEIGHBOR_DIRS),
    sort: z.string().optional(),
    order: z.string().optional(),
    type_id: z.string().optional(),
    show_inactive: z.boolean().optional(),
    show_trash: z.boolean().optional(),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    dir: {
      from: { kind: 'query' },
      msg: 'dir must be parents|children|siblings.',
      // Ошибка 791f14a9: `both` — расширение MCP, REST его не поддерживает;
      // неизвестное значение отвергает enum до домена (канонические 422).
    },
    sort: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown) =>
        typeof v === 'string' && !(SORT_KINDS as readonly string[]).includes(v)
          ? 'Invalid sort.'
          : null,
    },
    order: {
      from: { kind: 'query' },
      t: z.string().optional(),
      check: (v: unknown) =>
        typeof v === 'string' && !(SORT_ORDERS as readonly string[]).includes(v)
          ? 'Invalid order.'
          : null,
    },
    type_id: { from: { kind: 'query' }, t: z.string().optional() },
    show_inactive: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
    show_trash: { from: { kind: 'query', coerce: 'bool' }, t: z.boolean().optional() },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

/** Тело resolve (ids может быть пустым, но не больше `THOUGHT_RESOLVE_MAX_IDS`). */
export const RestResolveIdsBody = defineContract('rest:thoughts.resolve-body', z.object({}), {
  ids: {
    from: { kind: 'body' },
    t: z.array(z.string()).max(THOUGHT_RESOLVE_MAX_IDS),
    req: true,
    msg: `ids must be an array of strings (up to ${THOUGHT_RESOLVE_MAX_IDS} items).`,
  },
});

export const RestFocusPrefsBody = defineContract(
  'rest:thoughts.focus-prefs-body',
  z.object({ dir: z.string().min(1), sort: z.string().min(1), order: z.string().min(1) }),
  {
    dir: { from: { kind: 'body' }, msg: 'dir, sort and order are required.' },
    sort: { from: { kind: 'body' }, msg: 'dir, sort and order are required.' },
    order: { from: { kind: 'body' }, msg: 'dir, sort and order are required.' },
  },
);

export const RestFocusOrderBody = defineContract(
  'rest:thoughts.focus-order-body',
  z.object({ dir: z.string().min(1) }),
  {
    dir: { from: { kind: 'body' }, msg: 'dir and ordered_ids are required.' },
    ordered_ids: {
      from: { kind: 'body' },
      t: z.array(z.string().min(1)).min(1),
      req: true,
      msg: 'dir and ordered_ids are required.',
    },
  },
);

// ---------------------------------------------------------------------------
// Хвост вехи 8 (приёмка c9d5f21e): типы, отборы, свойства, структуры, админ
// ---------------------------------------------------------------------------

/** CSV-список query-параметра → массив id (parseExcludeIds прежнего роута). */
export function csvToList(value: unknown): string[] {
  if (typeof value !== 'string' || value === '') return [];
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** PATCH /admin/networks/:id/members/:uid — принудительная роль. */
export const RestAdminMemberRole = defineContract(
  'rest:admin.member-role',
  z.object({
    id: z.string().min(1),
    uid: z.string().min(1),
    role: z.enum(['owner', 'member']),
  }),
  {
    id: { from: { kind: 'param' } },
    uid: { from: { kind: 'param' } },
    role: { from: { kind: 'body' }, msg: 'role must be owner or member.' },
  },
);

/** DELETE /networks/:id/thought-types/:tid — ?force. */
export const RestForceQuery = defineContract(
  'rest:types.force-query',
  z.object({ force: z.boolean().optional() }),
  { force: { from: { kind: 'query', coerce: 'bool' } } },
);

/** { ordered_ids: string[] } — переупорядочивание привязок. */
export const RestOrderedIdsBody = defineContract('rest:ordered-ids-body', z.object({}), {
  ordered_ids: {
    from: { kind: 'body' },
    t: z.array(z.string()),
    req: true,
    msg: 'ordered_ids is required (an array of strings).',
  },
});

/** { description: string|null } — override описания привязки. */
export const RestDescriptionOverrideBody = defineContract(
  'rest:description-override-body',
  z.object({ description: z.string().nullable() }),
  {
    description: {
      from: { kind: 'body' },
      msg: 'description is required (text or null).',
    },
  },
);

/** Тело POST /thought-types (сообщения — канон схемы, как у MCP ontology). */
export const RestThoughtTypeCreateBody = defineContract(
  'rest:thought-types.create-body',
  z
    .object({
      name: z.string().min(1),
      parent_id: z.string().nullable().optional(),
      icon: z.string().nullable().optional(),
      icon_kind: z.enum(ICON_KINDS).optional(),
      icon_color: z.string().nullable().optional(),
      fg_color: z.string().nullable().optional(),
      bg_color: z.string().nullable().optional(),
      font_bold: z.boolean().nullable().optional(),
      font_italic: z.boolean().nullable().optional(),
      font_underline: z.boolean().nullable().optional(),
      font_strike: z.boolean().nullable().optional(),
      description: z.string().nullable().optional(),
      comment_template_md: z.string().nullable().optional(),
    })
    // Вид иконки `icon`: имя обязано быть в каталоге Lucide (задача 610a440e).
    .refine(libraryIconValid, { message: LIBRARY_ICON_MESSAGE, path: ['icon'] })
    .refine(iconColorValid, { message: ICON_COLOR_MESSAGE, path: ['icon_color'] }),
  {
    name: { from: { kind: 'body' }, msg: 'name is required and must not be empty.' },
    parent_id: {
      from: { kind: 'body' },
      parse: (raw: unknown) => (raw === '' ? null : raw),
    },
    icon: { from: { kind: 'body' } },
    icon_kind: { from: { kind: 'body' } },
    icon_color: { from: { kind: 'body' } },
    fg_color: { from: { kind: 'body' } },
    bg_color: { from: { kind: 'body' } },
    font_bold: { from: { kind: 'body' } },
    font_italic: { from: { kind: 'body' } },
    font_underline: { from: { kind: 'body' } },
    font_strike: { from: { kind: 'body' } },
    description: { from: { kind: 'body' } },
    comment_template_md: { from: { kind: 'body' } },
  },
);

/** Тело PATCH /thought-types/:id. */
export const RestThoughtTypeUpdateBody = defineContract(
  'rest:thought-types.update-body',
  z
    .object({
      name: z.string().min(1).optional(),
      parent_id: z.string().nullable().optional(),
      icon: z.string().nullable().optional(),
      icon_kind: z.enum(ICON_KINDS).optional(),
      icon_color: z.string().nullable().optional(),
      fg_color: z.string().nullable().optional(),
      bg_color: z.string().nullable().optional(),
      font_bold: z.boolean().nullable().optional(),
      font_italic: z.boolean().nullable().optional(),
      font_underline: z.boolean().nullable().optional(),
      font_strike: z.boolean().nullable().optional(),
      description: z.string().nullable().optional(),
      comment_template_md: z.string().nullable().optional(),
      // 0.8.2, задача 8ea1ab6a: флаг подтверждения смены parent_id. Первый
      // PATCH с реальной сменой у используемого типа возвращает 422 с details
      // { kind: 'reparent_impact', thoughts_count, requires_confirmation: true };
      // повторный PATCH с `confirmed: true` выполняет правку. Без `parent_id`
      // флаг игнорируется.
      confirmed: z.boolean().optional(),
    })
    // Вид иконки `icon`: имя обязано быть в каталоге Lucide (задача 610a440e).
    .refine(libraryIconValid, { message: LIBRARY_ICON_MESSAGE, path: ['icon'] })
    .refine(iconColorValid, { message: ICON_COLOR_MESSAGE, path: ['icon_color'] }),
  {
    name: { from: { kind: 'body' } },
    parent_id: { from: { kind: 'body' }, parse: (raw: unknown) => (raw === '' ? null : raw) },
    icon: { from: { kind: 'body' } },
    icon_kind: { from: { kind: 'body' } },
    icon_color: { from: { kind: 'body' } },
    fg_color: { from: { kind: 'body' } },
    bg_color: { from: { kind: 'body' } },
    font_bold: { from: { kind: 'body' } },
    font_italic: { from: { kind: 'body' } },
    font_underline: { from: { kind: 'body' } },
    font_strike: { from: { kind: 'body' } },
    description: { from: { kind: 'body' } },
    comment_template_md: { from: { kind: 'body' } },
    confirmed: { from: { kind: 'body' } },
  },
);

/** Тело PATCH /link-types/:id (имена не меняются — только свойство-связь). */
export const RestLinkTypeUpdateBody = defineContract(
  'rest:link-types.update-body',
  z.object({
    parent_id: z.string().nullable().optional(),
    color: z.string().nullable().optional(),
    style: z.enum(LINK_STYLES).nullable().optional(),
    width: z.number().nullable().optional(),
  }),
  {
    parent_id: { from: { kind: 'body' }, parse: (raw: unknown) => (raw === '' ? null : raw) },
    color: { from: { kind: 'body' } },
    style: { from: { kind: 'body' } },
    width: { from: { kind: 'body' } },
    name_forward: {
      from: { kind: 'body' },
      t: z.string().optional(),
      check: () =>
        'PATCH /link-types/{id} does not change names — edit the link property (PATCH /networks/{nid}/properties/{id}).',
    },
    name_reverse: {
      from: { kind: 'body' },
      t: z.string().optional(),
      check: () =>
        'PATCH /link-types/{id} does not change names — edit the link property (PATCH /networks/{nid}/properties/{id}).',
    },
  },
);

/** Тело POST …/types/:id/properties — двухформенная привязка (attach/create). */
export const RestAttachBody = defineContract('rest:types.attach-body', z.object({}), {
  // Явный селектор формы (ошибка 0033ea14): `@etn/shared` типизирует тело
  // как размеченное объединение `AttachPropertyInput` с полем `mode`, и
  // клиент шлёт его на проводе. Сервер выводит форму из состава полей, но
  // обязан принимать объявленное поле и сверять его с формой — иначе
  // строгая проверка неизвестных полей (0.15.4) роняет всё подключение
  // свойства-связи с `422 Unknown fields: mode`.
  mode: {
    from: { kind: 'body' },
    t: z.enum(['attach', 'create']).optional(),
    msg: 'mode must be one of: attach, create.',
  },
  required: { from: { kind: 'body' }, t: z.boolean().optional() },
  position: {
    from: { kind: 'body' },
    t: z.number().int().optional(),
    parse: (raw: unknown) =>
      typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : undefined,
  },
  side: {
    from: { kind: 'body' },
    t: z.enum(['source', 'target']).nullable().optional(),
    msg: 'side must be one of: source, target or null.',
  },
  property_id: {
    from: { kind: 'body' },
    t: z.string().optional(),
    check: (v: unknown) =>
      v !== undefined && (typeof v !== 'string' || v.trim() === '')
        ? 'property_id must be a non-empty string.'
        : null,
  },
  key: { from: { kind: 'body' }, t: z.string().optional() },
  value_type: { from: { kind: 'body' }, t: z.enum(PROPERTY_VALUE_TYPES).optional() },
  config: { from: { kind: 'body' }, t: z.unknown().optional() },
  description: { from: { kind: 'body' }, t: z.string().nullable().optional() },
});

/** Тело PATCH …/types/{id}/properties/{propertyId} — роль привязки в типе. */
export const RestTypePropertyUpdateBody = defineContract(
  'rest:types.type-property-update-body',
  z.object({}),
  {
    required: { from: { kind: 'body' }, t: z.boolean().optional() },
    position: {
      from: { kind: 'body' },
      t: z.number().int().optional(),
      parse: (raw: unknown) =>
        typeof raw === 'number' && Number.isFinite(raw) ? Math.trunc(raw) : undefined,
    },
    side: {
      from: { kind: 'body' },
      t: z.enum(['source', 'target']).nullable().optional(),
      msg: 'side must be one of: source, target or null.',
    },
    allowed_target_type_ids: {
      from: { kind: 'body' },
      t: z.array(z.string().min(1)).nullable().optional(),
      msg: 'allowed_target_type_ids must be an array of ids or null.',
    },
    allowed_source_type_ids: {
      from: { kind: 'body' },
      t: z.array(z.string().min(1)).nullable().optional(),
      msg: 'allowed_source_type_ids must be an array of ids or null.',
    },
  },
);

/** Тело POST /thought-types/{id}/views (лишние ключи — strict-схема). */
export const RestViewCreateBody = defineContract(
  'rest:views.create-body',
  z
    .object({
      name: z.string().min(1),
      description: z.string().nullable().optional(),
      definition: z.string().min(1),
      position: z.number().int().min(0).optional(),
      is_default: z.boolean().optional(),
    })
    .strict(),
  {
    name: { from: { kind: 'body' }, msg: 'name is required and must not be empty.' },
    description: { from: { kind: 'body' } },
    definition: { from: { kind: 'body' }, msg: 'definition is required.' },
    position: { from: { kind: 'body' } },
    is_default: { from: { kind: 'body' } },
  },
);

/** Тело PATCH /thought-types/{id}/views/{viewId}. */
export const RestViewUpdateBody = defineContract(
  'rest:views.update-body',
  z
    .object({
      name: z.string().min(1).optional(),
      description: z.string().nullable().optional(),
      definition: z.string().min(1).optional(),
      position: z.number().int().min(0).optional(),
      is_default: z.boolean().optional(),
    })
    .strict(),
  {
    name: { from: { kind: 'body' }, msg: 'name must not be empty.' },
    description: { from: { kind: 'body' } },
    definition: { from: { kind: 'body' }, msg: 'definition must not be empty.' },
    position: { from: { kind: 'body' } },
    is_default: { from: { kind: 'body' } },
  },
);

/**
 * Тело POST /thought-types/{id}/views/{viewId}/move-to-thought — адрес мысли,
 * которой достанется отбор (0.14.1, операция 85414fbd). Полный id или
 * однозначный префикс (как всюду в REST); резолвит домен через `getThought`.
 */
export const RestViewMoveToThoughtBody = defineContract(
  'rest:views.move-to-thought-body',
  z
    .object({
      target_thought_id: z.string().min(1),
    })
    .strict(),
  {
    target_thought_id: {
      from: { kind: 'body' },
      msg: 'target_thought_id is required — the recipient thought id.',
    },
  },
);

/**
 * Тело POST /thoughts/{id}/views/{view}/run — переопределения сортировки.
 * `.strict()` (задача 0e7e89f5): прежде схема не была строгой и ошибочно
 * присланное `ast` молча срезалось zod-ом — вызов «успешно» исполнял
 * сохранённый отбор вместо ad-hoc тела. Ad-hoc — отдельный маршрут.
 */
export const RestViewRunBody = defineContract(
  'rest:views.run-body',
  z
    .object({
      sort: z.enum(STRUCTURE_SORTS).optional(),
      order: z.enum(SORT_ORDERS).optional(),
      limit: z.number().int().min(1).max(STRUCTURES_QUERY_MAX_LIMIT).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .strict(),
  {
    sort: { from: { kind: 'body' }, msg: 'Invalid sort.' },
    order: { from: { kind: 'body' }, msg: 'Invalid order.' },
    limit: { from: { kind: 'body' } },
    offset: { from: { kind: 'body' } },
  },
);

/**
 * Тело POST /thoughts/{id}/views/run — ad-hoc AST-прогон относительно мысли
 * (задача 0e7e89f5). Паритет с MCP `etn.views.run { ast }`: `ast` обязателен,
 * `sort`/`order`/`limit`/`offset` — корпусные переопределения страницы.
 * `ast.sort` и `sort`/`order` одновременно — `VALIDATION_ERROR` (конвенция
 * cb78315b «оставьте один источник»). Потолок `limit` — 200 (паритет с
 * MCP-ветками `etn.views.run`). Строгая схема: неизвестные поля отвергаются.
 */
export const RestViewRunAstBody = defineContract(
  'rest:views.run-ast-body',
  z
    .object({
      ast: FilterAstBody,
      sort: z.enum(STRUCTURE_SORTS).optional(),
      order: z.enum(SORT_ORDERS).optional(),
      limit: z.number().int().min(1).max(200).optional(),
      offset: z.number().int().min(0).optional(),
    })
    .strict(),
  {
    ast: { from: { kind: 'body' }, msg: 'ast is required — an ad-hoc filter body.' },
    sort: { from: { kind: 'body' }, msg: 'Invalid sort.' },
    order: { from: { kind: 'body' }, msg: 'Invalid order.' },
    limit: { from: { kind: 'body' } },
    offset: { from: { kind: 'body' } },
  },
);

/**
 * Разбор query-параметра `link_filter` у `GET /thoughts/:id/hierarchy`
 * (ошибка db504c1a): значение — JSON-объект `{ type_ids?, include_structural? }`,
 * та же форма, что у одноимённого поля тела `POST /thoughts/query`, и та же
 * валидация (`parseLinkTypeFilterValue`). Так фильтр обхода доезжает до
 * раскрытия ветви дерева и раскрытая ветвь не расходится с отбором.
 */
function parseRestLinkFilter(raw: unknown, requestId: string): LinkTypeFilterInput | undefined {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string' || first === '') return undefined;
  let decoded: unknown;
  try {
    decoded = JSON.parse(first);
  } catch {
    throw new EtnError(
      'VALIDATION_ERROR',
      'link_filter must be a JSON object { type_ids?: string[], include_structural?: boolean }.',
      { field: 'link_filter' },
      requestId,
    );
  }
  return parseLinkTypeFilterValue(decoded, requestId);
}

/**
 * Разбор query-параметра `ast` (JSON-объект тела отбора) в GET-путях —
 * `GET /activity` (задача 2b230e8e) и `GET /attachments` (задача 5a007bed).
 * Значение — та же форма, что у MCP-поля `ast` (`version` + `filter`). Строгую
 * форму проверяет доменный `parseFilterAst` позднее; здесь только
 * JSON-декодирование строки запроса.
 */
function parseRestAstQueryParam(raw: unknown, requestId: string): unknown {
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (typeof first !== 'string' || first === '') return undefined;
  try {
    return JSON.parse(first);
  } catch {
    throw new EtnError(
      'VALIDATION_ERROR',
      'ast must be a JSON filter body object (version + filter).',
      { field: 'ast' },
      requestId,
    );
  }
}

/** GET /networks/:id/thoughts/:id/hierarchy — dir/show_inactive/show_trash/offset/link_filter. */
export const RestHierarchyQuery = defineContract(
  'rest:structures.hierarchy-query',
  z.object({
    network_id: NetworkId,
    thought_id: z.string().min(1),
    dir: z.enum(['parents', 'children']),
    show_inactive: z.boolean().optional(),
    show_trash: z.boolean().optional(),
    offset: z.number().int().min(0).optional(),
    link_filter: LinkFilter,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    thought_id: { from: { kind: 'param', name: 'id' } },
    dir: { from: { kind: 'query' }, msg: 'dir must be parents or children.' },
    show_inactive: { from: { kind: 'query', coerce: 'bool' } },
    show_trash: { from: { kind: 'query', coerce: 'bool' } },
    offset: {
      from: { kind: 'query' },
      parse: (raw: unknown) => {
        const first = Array.isArray(raw) ? raw[0] : raw;
        if (typeof first === 'string' && first !== '' && Number.isInteger(Number(first))) {
          return Math.max(0, Number(first));
        }
        return undefined;
      },
    },
    link_filter: {
      from: { kind: 'query' },
      parse: parseRestLinkFilter,
      msg: 'link_filter must be a JSON object { type_ids?: string[], include_structural?: boolean }.',
    },
  },
);

/** Тело POST /thoughts/edges — { ids, show_inactive, show_trash, link_filter } (+ network_id из params). */
export const RestEdgesBody = defineContract(
  'rest:structures.edges-body',
  z.object({
    network_id: NetworkId,
    ids: z.array(z.string()).min(1),
    show_inactive: z.boolean().optional(),
    show_trash: z.boolean().optional(),
    link_filter: LinkFilter,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ids: { from: { kind: 'body' }, msg: 'ids must be an array of strings.' },
    show_inactive: { from: { kind: 'body' } },
    show_trash: { from: { kind: 'body' } },
    link_filter: { from: { kind: 'body' } },
  },
);

/** Тело POST /saved-filters — { view?, name, definition }. */
export const RestSavedFilterCreateBody = defineContract(
  'rest:structures.saved-filter-create-body',
  z.object({
    // `view` необязателен: по спецификации (операция API `/saved-filters`)
    // значение по умолчанию — `structures`. Обязательность расходилась с
    // чтением (GET `view?`) и отбивала запись клиенту без явного вида.
    view: z.enum(SAVED_FILTER_VIEWS).optional(),
    name: z.string().min(1),
  }),
  {
    view: { from: { kind: 'body' }, msg: 'Invalid view.' },
    name: { from: { kind: 'body' }, msg: 'name is required.' },
    definition: {
      from: { kind: 'body' },
      t: z.object({}).catchall(z.unknown()),
      req: true,
      msg: 'definition is required.',
    },
  },
);

/** Тело PATCH /saved-filters/:fid. */
export const RestSavedFilterPatchBody = defineContract(
  'rest:structures.saved-filter-patch-body',
  z.object({
    view: z.enum(SAVED_FILTER_VIEWS).optional(),
    name: z.string().min(1).optional(),
  }),
  {
    view: { from: { kind: 'body' }, msg: 'Invalid view.' },
    name: { from: { kind: 'body' }, msg: 'name is required.' },
    definition: {
      from: { kind: 'body' },
      t: z.object({}).catchall(z.unknown()),
      msg: 'definition must be an object.',
    },
  },
);

/** GET /saved-filters — ?view. */
export const RestSavedFilterViewQuery = defineContract(
  'rest:structures.saved-filter-view-query',
  z.object({ view: z.enum(SAVED_FILTER_VIEWS).optional() }),
  {
    view: {
      from: { kind: 'query' },
      msg: 'Invalid view.',
      parse: (raw: unknown) => (raw === undefined || raw === null || raw === '' ? undefined : raw),
    },
  },
);

/** Обёртка тела POST /thoughts/query (фильтр парсит parseStructureFilter из
 *  shared — делегат в роуте). */
export const RestStructureQueryBody = defineContract(
  'rest:structures.query-body',
  z
    .object({
      keywords: z.unknown().optional(),
      keyword_scope: z.unknown().optional(),
      parent_ids: z.unknown().optional(),
      type_ids: z.unknown().optional(),
      link_type_ids: z.unknown().optional(),
      link_filter: z.unknown().optional(),
      show_inactive: z.unknown().optional(),
      has_properties: z.unknown().optional(),
      has_comment: z.unknown().optional(),
      has_attachments: z.unknown().optional(),
      has_chronology: z.unknown().optional(),
      active: z.unknown().optional(),
      trashed: z.unknown().optional(),
      properties: z.unknown().optional(),
      created_by: z.unknown().optional(),
      updated_by: z.unknown().optional(),
      created_after: z.unknown().optional(),
      created_before: z.unknown().optional(),
      updated_after: z.unknown().optional(),
      updated_before: z.unknown().optional(),
      // Требование 91983c20 (тех.проект «Ядро AST и операторы»): тело-отбор AST
      // (сущность 489c394f) — дерево условий вместо плоских критериев. Форму
      // разбирает доменный parseFilterAst (роут); при `ast` плоские критерии
      // запрещены (валидируется в роуте). Неизвестные поля по-прежнему
      // отклоняются (`.strict()`).
      ast: z.unknown().optional(),
      sort: z.enum(STRUCTURE_SORTS).optional(),
      order: z.enum(SORT_ORDERS).optional(),
      ids_only: z.boolean().optional(),
      limit: z.number().int().optional(),
      offset: z.number().int().optional(),
      // Требование 5adebf61: COUNT только по явному флагу; требование
      // 3f2fdc41: keyset-курсор продолжения страницы.
      count: z.boolean().optional(),
      cursor: z.string().min(1).optional(),
      // Задача eb1a3f43, требование c98d5d19: веерный режим — массив
      // дополнительных сетей для fan-out. Опциональный — если передан,
      // `:networkId` в пути интерпретируется как одна из сетей, а не как
      // единственная. Взаимоисключающе с `:networkId` (валидируется в роуте).
      network_ids: z.array(NetworkId).optional(),
    })
    .strict(),
  {
    sort: { from: { kind: 'body' }, msg: 'Invalid sort.' },
    order: { from: { kind: 'body' }, msg: 'Invalid order.' },
    // REST-only поле (в общей схеме отсутствует): переопределение видимости
    // помеченных на удаление для `meta.directions` (ошибка 331ffb94) — тем же
    // путём, что `show_trash` у фокуса/иерархии/рёбер (задача 77923b49).
    show_trash: {
      from: { kind: 'body' },
      t: z.boolean().optional(),
      msg: 'show_trash must be a boolean.',
    },
    ids_only: { from: { kind: 'body' } },
    limit: { from: { kind: 'body' } },
    offset: { from: { kind: 'body' } },
    count: { from: { kind: 'body' } },
    cursor: { from: { kind: 'body' } },
    network_ids: { from: { kind: 'body' }, t: z.array(NetworkId).min(1).optional() },
  },
);

/** Тело POST /properties (справочник) — full-форма с link-полями (0.8.1). */
export const RestPropertyCreateBody = defineContract(
  'rest:properties-registry.create-body',
  z.strictObject({
    name: z.string().min(1),
    value_type: z.enum(PROPERTY_VALUE_TYPES),
    config: z.unknown().optional(),
    description: z.string().nullable().optional(),
    name_forward: z.string().optional(),
    name_reverse: z.string().optional(),
    parent_link_type_id: z.string().nullable().optional(),
    link_color: z.string().nullable().optional(),
    link_style: z.enum(LINK_STYLES).nullable().optional(),
    link_width: z.number().nullable().optional(),
  }),
  {
    name: { from: { kind: 'body' }, msg: 'name is required and must not be empty.' },
    value_type: {
      from: { kind: 'body' },
      msg: 'value_type is required and must be one of the supported values.',
      check: (v: unknown, all: Record<string, unknown>) => {
        const linkFields = [
          'name_forward',
          'name_reverse',
          'parent_link_type_id',
          'link_color',
          'link_style',
          'link_width',
        ].some((k) => all[k] !== undefined);
        return linkFields && v !== 'link'
          ? 'name_forward/name_reverse/parent_link_type_id/link_color/link_style/link_width apply only to value_type="link".'
          : null;
      },
    },
    config: { from: { kind: 'body' } },
    description: { from: { kind: 'body' } },
    name_forward: {
      from: { kind: 'body' },
      msg: 'name_forward must be a non-empty string.',
      check: (v: unknown) =>
        typeof v === 'string' && v.trim() === ''
          ? 'name_forward must be a non-empty string.'
          : null,
    },
    name_reverse: {
      from: { kind: 'body' },
      msg: 'name_reverse must be a non-empty string.',
      check: (v: unknown) =>
        typeof v === 'string' && v.trim() === ''
          ? 'name_reverse must be a non-empty string.'
          : null,
    },
    parent_link_type_id: { from: { kind: 'body' } },
    link_color: { from: { kind: 'body' } },
    link_style: { from: { kind: 'body' }, msg: 'Invalid link_style.' },
    link_width: { from: { kind: 'body' }, msg: 'link_width must be a number or null.' },
  },
);

/** Тело PATCH /properties/{id} (справочник). */
export const RestPropertyUpdateBody = defineContract(
  'rest:properties-registry.update-body',
  z.strictObject({
    name: z.string().min(1).optional(),
    value_type: z.enum(PROPERTY_VALUE_TYPES).optional(),
    config: z.unknown().optional(),
    description: z.string().nullable().optional(),
    name_forward: z.string().min(1).optional(),
    name_reverse: z.string().min(1).optional(),
    link_color: z.string().nullable().optional(),
    link_style: z.enum(LINK_STYLES).nullable().optional(),
    link_width: z.number().nullable().optional(),
  }),
  {
    name: { from: { kind: 'body' }, msg: 'name must be a non-empty string.' },
    value_type: {
      from: { kind: 'body' },
      msg: 'value_type must be one of the supported values.',
    },
    config: { from: { kind: 'body' } },
    description: { from: { kind: 'body' } },
    name_forward: { from: { kind: 'body' }, msg: 'name_forward must be a non-empty string.' },
    name_reverse: { from: { kind: 'body' }, msg: 'name_reverse must be a non-empty string.' },
    link_color: { from: { kind: 'body' }, msg: 'link_color must be a string or null.' },
    link_style: { from: { kind: 'body' }, msg: 'Invalid link_style.' },
    link_width: { from: { kind: 'body' }, msg: 'link_width must be a number or null.' },
  },
);

// ---------------------------------------------------------------------------
// Контракт reader-пула (ADR bec191e6, тех.проект e29c0f00 этап 2)
// ---------------------------------------------------------------------------

/**
 * DTO запроса/ответа reader-воркера (ADR bec191e6 «Тяжёлые чтения выполняются
 * в пуле reader-соединений worker_threads»).
 *
 * Воркер не знает о состоянии сессии: всё, что ему нужно для чтения, приходит
 * {@link ReaderTaskContext} — файл БД, сеть, слой и версия схемы. «Версия
 * схемы» (`PRAGMA schema_version` соединения главного потока) — маркер
 * инвалидации: сменилась — воркер переоткрывает своё соединение. Смена слоя
 * едет в {@link ReaderTaskContext.layerId} и перестраивает temp-цепочку слоя
 * на соединении воркера.
 *
 * Ответ — плоский structured-clone DTO: `Map`/функции/классы не пересекают
 * границу потока, поэтому `depths` передаётся массивом пар.
 */
export interface ReaderTaskContext {
  /** Абсолютный путь к `data.db` сети (воркер открывает своё read-only соединение). */
  dbPath: string;
  /**
   * Каталог данных сервера (`<dataDir>`) — тот же контракт контекста, что у
   * write-воркера (ошибка 75d37f9b): от него `NetworkDb` воркера строит
   * границы вложений/импорта/экспорта. Без него `NetworkDb` молча берёт
   * каталог `dbPath` и сужает границы до каталога сети.
   */
  dataDir: string;
  /** Логический id сети — диагностика/лог. */
  networkId: string;
  /** Контекст слоя: `*_v` резолвятся по цепочке предков этого слоя. */
  layerId: string;
  /** `PRAGMA schema_version` — инвалидация соединений воркера при смене схемы. */
  schemaVersion: number;
}

/** Имена операций, исполняемых reader-воркером. Только чтение. */
export type ReaderOp =
  | 'thoughts.query'
  | 'thoughts.queryIds'
  | 'thoughts.resolve'
  | 'thoughts.resolveCards'
  | 'thoughts.neighbors'
  | 'thoughts.findDuplicates'
  | 'search.query'
  | 'graph.subgraph'
  | 'graph.traverse'
  | 'comments.list'
  | 'comments.visible'
  | 'comments.presented'
  | 'comments.permanentPresented'
  | 'comments.previewBatch'
  | 'tasks.list'
  | 'timelapse.history'
  | 'db.ping';

/** Payload `thoughts.query` / `thoughts.queryIds`. */
export interface ReaderThoughtsQueryPayload {
  userId: string;
  request: ThoughtQueryRequest;
  options: ThoughtQueryOptions;
}

/** Payload `search.query`. */
export interface ReaderSearchPayload {
  request: SearchRequest;
  showInactiveDefault: boolean;
  /**
   * Контекст разрешения календарных токенов `request.ast` (задача 56a143ff):
   * плоский сериализуемый объект, переживает structured clone до воркера.
   */
  tokenContext?: AstTokenContext;
}

/** Payload `graph.subgraph` — радиус-ограниченный подграф вокруг семян. */
export interface ReaderSubgraphPayload {
  seedIds: string[];
  radius: number;
  bounds: TraversalBounds;
}

/** Результат `graph.subgraph`. */
export interface ReaderSubgraphResult {
  nodes: string[];
  edges: SubgraphEdge[];
  truncated: boolean;
}

/** Payload `thoughts.resolve` / `thoughts.resolveCards` — батч по id. */
export interface ReaderResolvePayload {
  ids: string[];
  /**
   * `true` — внутренний resolve уже собранного обхода без контрактного кап
   * `THOUGHT_RESOLVE_MAX_IDS` (ошибка 251a5c8b: BFS `neighbors` до `maxNodes`).
   * Публичные `POST /thoughts/resolve` и `etn.thoughts.resolve` флаг не ставят.
   */
  uncapped?: boolean;
}

/**
 * Payload `thoughts.neighbors`: страница соседей одного направления плюс
 * честный `total` (тот же WHERE без LIMIT/OFFSET). Одна задача вместо двух
 * (`getNeighbors` + `countNeighbors`) — паритет REST и MCP.
 */
export interface ReaderNeighborsPayload {
  thoughtId: string;
  dir: FocusDir;
  opts: NeighborOptions;
  limit?: number;
  offset?: number;
}

/** Результат `thoughts.neighbors`. */
export interface ReaderNeighborsResult {
  neighbors: FocusNeighbor[];
  total: number;
}

/** Payload `graph.traverse` — ограниченный BFS-обход. */
export interface ReaderTraversePayload {
  seedIds: string[];
  direction: TraverseDirection;
  bounds: TraversalBounds;
}

/** Результат `graph.traverse` (совпадает с доменным `TraversalResult`). */
export interface ReaderTraverseResult {
  ids: string[];
  truncated: boolean;
  reason?: 'max_depth' | 'max_nodes';
}

/** Payload `thoughts.findDuplicates` — кандидаты дублей по заголовку/синонимам. */
export interface ReaderFindDuplicatesPayload {
  title: string;
  synonyms: string[];
  typeIds: string[];
  /** Режим сопоставления (ошибка 11f14a81); по умолчанию `dedupe`. */
  mode?: DuplicateSearchMode;
  /** Тип предлагаемой мысли — отсекает partial чужого типа в `dedupe`. */
  typeId?: string | null;
}

/** Payload `comments.list` — комментарии владельца. */
export interface ReaderCommentsListPayload {
  ownerType: CommentOwnerType;
  ownerId: string;
}

/** Payload `comments.visible` — видимая редакция комментария по id. */
export interface ReaderCommentByIdPayload {
  commentId: string;
}

/** Payload `comments.permanentPresented` — постоянный комментарий владельца. */
export interface ReaderPermanentCommentPayload {
  ownerType: CommentOwnerType;
  ownerId: string;
}

/**
 * Payload `comments.previewBatch` — превью комментариев для набора владельцев
 * (подграф с `include_comments`): один воркер-обход вместо цикла GET в
 * главном потоке.
 */
export interface ReaderCommentsPreviewPayload {
  ownerType: CommentOwnerType;
  ownerIds: string[];
  previewChars: { permanent?: number; chronological?: number };
  /**
   * Разворачивать трансклюзии в телах (MCP-фасад подграфа). Воркер создаёт
   * собственный expander на всю пачку.
   */
  expandTransclusions: boolean;
}

/**
 * Контекст задачи `db.ping` (задача 0178253c, `/health`): проверка БД не
 * привязана ни к сети, ни к слою — нужен только файл. Соединение открывается
 * воркером `readonly: true`; контекст слоя (`connectionFor`) не применяется.
 */
export interface ReaderDbPingContext {
  /** Абсолютный путь к проверяемому файлу SQLite. */
  dbPath: string;
}

/** Payload `db.ping` — пустой: путь БД приходит в контексте задачи. */
export type ReaderDbPingPayload = Record<string, never>;

/** Результат `db.ping` — версия схемы прочитанной БД (доказательство чтения). */
export interface ReaderDbPingResult {
  schema_version: number;
}

/**
 * Payload `tasks.list` — выборка задач из материализованной проекции
 * (операция e6d65f51). Плоский объект: переживает structured clone до воркера.
 */
export interface ReaderTasksListPayload {
  options: TaskListOptions;
}

/**
 * Payload `timelapse.history` — пустой: снимок метаданных истории строится по
 * всему соединению и контексту слоя задачи (операция 31f2bcdc, задача 3ebe4827).
 */
export type ReaderTimelapseHistoryPayload = Record<string, never>;

/**
 * Результат `timelapse.history` — готовая JSON-строка снимка (доменный
 * `TimelapseHistory`). Сериализация идёт в рабочем потоке, чтобы не занимать
 * главный event loop на десятках мегабайт снимка.
 */
export interface ReaderTimelapseHistoryResult {
  json: string;
}

/**
 * Payload `timelapse.diary` — пустой: дневниковые подписи таймлапса строятся
 * по всему соединению и контексту слоя задачи (волна 19, задача bf964f1d;
 * эндпоинт `GET /networks/:id/timelapse-diary`).
 */
export type ReaderTimelapseDiaryPayload = Record<string, never>;

/**
 * Результат `timelapse.diary` — готовая JSON-строка массива
 * `TimelapseDiaryLabel[]`. Сериализация идёт в рабочем потоке, чтобы не
 * занимать главный event loop на тысячах записей.
 */
export interface ReaderTimelapseDiaryResult {
  json: string;
}

/** Одна задача reader-пула (op + payload, общий контекст). */
export type ReaderTask =
  | ({ context: ReaderTaskContext } & (
      | { op: 'thoughts.query'; payload: ReaderThoughtsQueryPayload }
      | { op: 'thoughts.queryIds'; payload: ReaderThoughtsQueryPayload }
      | { op: 'thoughts.resolve'; payload: ReaderResolvePayload }
      | { op: 'thoughts.resolveCards'; payload: ReaderResolvePayload }
      | { op: 'thoughts.neighbors'; payload: ReaderNeighborsPayload }
      | { op: 'thoughts.findDuplicates'; payload: ReaderFindDuplicatesPayload }
      | { op: 'search.query'; payload: ReaderSearchPayload }
      | { op: 'graph.subgraph'; payload: ReaderSubgraphPayload }
      | { op: 'graph.traverse'; payload: ReaderTraversePayload }
      | { op: 'comments.list'; payload: ReaderCommentsListPayload }
      | { op: 'comments.visible'; payload: ReaderCommentByIdPayload }
      | { op: 'comments.presented'; payload: ReaderCommentByIdPayload }
      | { op: 'comments.permanentPresented'; payload: ReaderPermanentCommentPayload }
      | { op: 'comments.previewBatch'; payload: ReaderCommentsPreviewPayload }
      | { op: 'tasks.list'; payload: ReaderTasksListPayload }
      | { op: 'timelapse.history'; payload: ReaderTimelapseHistoryPayload }
      | { op: 'timelapse.diary'; payload: ReaderTimelapseDiaryPayload }
    ))
  | { context: ReaderDbPingContext; op: 'db.ping'; payload: ReaderDbPingPayload };

/** `depths` в плоском виде (Map не переживает structured clone). */
export interface ReaderDepthsEntry {
  id: string;
  depth: number;
}

/** Сериализованный неразрешимый токен AST (доменный `TokenIssue`). */
export interface ReaderTokenIssue {
  path: string;
  token: string;
  reason: string;
  message: string;
}

/** Сериализованный результат `thoughts.query` (плоский `ThoughtQueryResult`). */
export interface ReaderThoughtsQueryResult {
  items: ThoughtRef[];
  /** `null` — COUNT не запрашивался явным флагом (требование 5adebf61). */
  total: number | null;
  has_more: boolean;
  next_cursor: string | null;
  directions: StructureDirectionFlags;
  depths: ReaderDepthsEntry[] | null;
  truncated: boolean;
  reason: 'max_nodes' | null;
  /** Неразрешимые токены AST (требование b7fdab20); непусто — результат пуст. */
  unresolved?: ReaderTokenIssue[];
  /** Статистика исполнения (только при `collectStats`, требование 0f34a5ff). */
  stats?: QueryStats;
}

/** Результат `thoughts.queryIds`. */
export interface ReaderThoughtsQueryIdsResult {
  ids: string[];
  total: number | null;
  has_more: boolean;
  next_cursor: string | null;
  /** Неразрешимые токены AST (требование b7fdab20); непусто — `ids` пуст. */
  unresolved?: ReaderTokenIssue[];
  /** Статистика исполнения (только при `collectStats`, требование 0f34a5ff). */
  stats?: QueryStats;
}

/** Успешный ответ воркера. `result` конкретизируется по `op` на стороне пула. */
export interface ReaderTaskOk {
  ok: true;
  result: unknown;
}

/** Ответ воркера с ошибкой: доменная ошибка сериализуется в плоский вид. */
export interface ReaderTaskFail {
  ok: false;
  error: { code: EtnErrorCode; message: string; details?: unknown };
  /**
   * Диагностика НЕОЖИДАННОГО сбоя (не-EtnError) для журнала главного потока:
   * сырой текст и стек. Через границу потока едет этим полем, на провод НЕ
   * попадает — пул пишет его своим логгером и отклоняет задачу общим текстом
   * каталога кодов (ошибка 9cf5a6b9).
   */
  internal_error?: { message: string; stack?: string };
}

/** Ответ reader-воркера. */
export type ReaderTaskResponse = ReaderTaskOk | ReaderTaskFail;

// ---------------------------------------------------------------------------
// Контракт write-пула (ADR ca3a9218, тех.проект 0df7ccd6, задача 57068081)
// ---------------------------------------------------------------------------

/**
 * Контекст задачи write-пула: всё, что нужно воркеру, чтобы открыть СВОЁ
 * writer-соединение и исполнить запись без знаний о сессии.
 *
 * Отличия от {@link ReaderTaskContext} принципиальные и по существу:
 *
 *   * соединение воркера — ПИШУЩЕЕ (не `readonly`), открывается тем же профилем
 *     прагм и тем же набором SQL-функций, что и главное соединение, но БЕЗ
 *     миграций и без чистки `object_locks` (`openNetworkDb` в воркере запрещён —
 *     сторож `guard-write-pool.test.ts`);
 *   * `schemaVersion` — маркер инвалидации: сменилась (миграция главного
 *     потока) — соединение воркера переоткрывается, следующая задача едет по
 *     новой схеме (сценарий 75627b29);
 *   * `layerId` переустанавливается на соединении каждой задачей (`useLayer`):
 *     видимость `*_v` в записи — слоя задачи, а не прошлой (сценарий 83bf13f1).
 */
export interface WriteTaskContext {
  /** Абсолютный путь к `data.db` сети (воркер открывает своё writer-соединение). */
  dbPath: string;
  /**
   * Каталог данных сервера (`<dataDir>`): от него воркер строит границы
   * вложений/импорта/экспорта (`NetworkDb.dataDir`, ошибка 75d37f9b). Без этого
   * поля `NetworkDb` молча берёт каталог `dbPath`, и межсетевое копирование
   * считает каталог вложений сети-источника внешним (регресс write-пула).
   */
  dataDir: string;
  /** Логический id сети — ключ sticky-привязки в диспетчере пула. */
  networkId: string;
  /** Контекст слоя: `*_v` резолвятся по цепочке предков этого слоя. */
  layerId: string;
  /** `PRAGMA schema_version` — инвалидация соединений воркера при смене схемы. */
  schemaVersion: number;
  /**
   * Плоские факты кросс-сетевого доступа (`CrossNetworkAccessContext` содержит
   * `Logger` и `Set` — через границу потока не проходят). Пока не используется:
   * кросс-сетевой резолв в воркере — этап переноса соответствующих операций
   * (ADR ca3a9218, «Кросс-сетевой резолв»). Фасад опознаёт такие батчи по форме
   * адреса в значениях свойств (`thoughtsBatchNeedsMainThread`) и оставляет их в
   * главном потоке через `poolable: false` (см. `runWriteTask`); воркер такую
   * задачу отвергает — защита от тихой поломки.
   */
  crossNetworkAccess?: WriteCrossNetworkFacts;
}

/** Сериализуемая часть контекста кросс-сетевого доступа. */
export interface WriteCrossNetworkFacts {
  dataDir: string;
  userId: string;
  clientId: string;
  currentNetworkId: string;
  accessibleNetworkIds: string[];
}

/**
 * Имена операций, исполняемых write-воркером. Этап 1 переноса — батч-запись
 * мыслей (`write.thoughts`); REST-путь создания мысли GUI-клиента — единичная
 * запись `write.thought` (задача c744e05c); батчевые REST-пути `POST /thoughts/batch`
 * (`write.thought.batch`) и `POST /thoughts/copy-batch` (`write.thought.copy`) —
 * задача b9c70dd8.
 */
export type WriteOp =
  'write.thoughts' | 'write.thought' | 'write.thought.batch' | 'write.thought.copy';

/** Payload `write.thoughts` — тот же вход, что у `writeThoughts` в домене. */
export interface WriteThoughtsPayload {
  /** Батч `etn.thoughts.write` (мысли + комментарии + свойства + связи). */
  input: McpThoughtWriteParams;
  /** Актор записи: авторство строк и журнала. */
  actorUserId: string;
}

/**
 * Payload `write.thought` — единичное создание мысли REST-путём `POST /thoughts`
 * (задача c744e05c): тот же вход, что у `createThought` в домене, плюс актор.
 * Тело сериализуемо (плоские строки/числа/булевы и вложенные `create_link`/
 * `comment`) — через границу потока структурное клонирование проходит без потерь.
 */
export interface WriteThoughtPayload {
  /** Вход создания мысли (`ThoughtCreateInput`), уже разобранный REST-контрактом. */
  input: ThoughtCreateInput;
  /** Актор записи: авторство строк и журнала. */
  actorUserId: string;
}

/**
 * Нормализованные аргументы общей групповой операции батча (подмножество
 * `ThoughtBatchArgs`): резолв имён и валидация уже выполнены фасадом (роутом),
 * воркеру остаётся только применить операцию. Плоский структурно-клонируемый DTO.
 */
export interface WriteThoughtBatchBulkArgs {
  type_id?: string | null;
  parent_ids?: string[];
  child_ids?: string[];
  link_type_id?: string | null;
}

/**
 * Нормализованные аргументы локальных операций батча
 * (`link_to_focus`/`unlink_from_focus`). `delete`/`purge` аргументов не имеют.
 */
export interface WriteThoughtBatchFocusArgs {
  direction: 'parent' | 'child';
  focus_thought_id: string;
  /** Тип создаваемой связи (`null` — нетипизированная). */
  link_type_id: string | null;
  /**
   * Тип искомой связи при отвязке: `undefined` — любой тип, `null` — только
   * нетипизированные (семантика `findLinksBetween`).
   */
  find_link_type_id?: string | null;
}

/**
 * Payload `write.thought.batch` — батчевая операция REST-пути
 * `POST /thoughts/batch` (задача b9c70dd8): нормализованные фасадом ids/op/args.
 * Композиция исхода — `composeThoughtBatch` в `domain/write-ops.ts`.
 */
export interface WriteThoughtBatchPayload {
  actorUserId: string;
  ids: string[];
  op: ThoughtBatchOp;
  /** Аргументы общей групповой операции (op ∈ `BULK_THOUGHT_OPS`). */
  bulk?: WriteThoughtBatchBulkArgs;
  /** Аргументы локальной операции связи с фокусом. */
  focus?: WriteThoughtBatchFocusArgs;
  /** Дата правки истории (ADR 5f1e4ad0): датирует операции батча. */
  edit_date?: string;
}

/**
 * Payload `write.thought.copy` — пакетное создание мыслей REST-пути
 * `POST /thoughts/copy-batch` (задача b9c70dd8). Кросс-сетевой источник здесь —
 * только КАТАЛОГ ВЛОЖЕНИЙ (`sourceAttachmentsDir`): чужая БД не открывается,
 * `cross_network_ref` не резолвится, потому задача всегда допускает воркер.
 * Физическое копирование файлов планируется в воркере (имена копий зависят от
 * состояния каталога-получателя) и исполняется ГЛАВНЫМ потоком после коммита
 * (см. `composeThoughtCopyOutcome`).
 */
export interface WriteThoughtCopyPayload {
  input: ThoughtCopyInput;
  actorUserId: string;
  /** Абсолютный каталог вложений сети-источника; `null` — внутрисетевое копирование. */
  sourceAttachmentsDir: string | null;
}

/**
 * Одна задача write-пула: контекст + op + payload. Замыкания через границу
 * потока не передаются (ADR ca3a9218), поэтому op назван строкой, а данные —
 * плоский structured-clone DTO. Размеченное объединение по `op`: воркер
 * выбирает композицию по имени операции и типизирует payload сужением.
 */
export type WriteTask = { context: WriteTaskContext } & (
  | { op: 'write.thoughts'; payload: WriteThoughtsPayload }
  | { op: 'write.thought'; payload: WriteThoughtPayload }
  | { op: 'write.thought.batch'; payload: WriteThoughtBatchPayload }
  | { op: 'write.thought.copy'; payload: WriteThoughtCopyPayload }
);

/**
 * Успешный ответ write-воркера: `result` конкретизируется по `op`. Для
 * `write.thoughts` это исход задачи (`ThoughtsWriteOutcome` из
 * `domain/write-ops.ts`): `{ result, events }` — события собраны внутри
 * транзакции и публикуются главным потоком после коммита (ADR ca3a9218).
 */
export interface WriteTaskOk {
  ok: true;
  result: unknown;
}

/** Ответ воркера с ошибкой: доменная ошибка сериализуется в плоский вид. */
export interface WriteTaskFail {
  ok: false;
  error: { code: EtnErrorCode; message: string; details?: unknown };
  /**
   * Диагностика НЕОЖИДАННОГО сбоя (не-EtnError) для журнала главного потока:
   * сырой текст и стек. Через границу потока едет этим полем, на провод НЕ
   * попадает — пул пишет его своим логгером и отклоняет задачу общим текстом
   * каталога кодов (ошибка 9cf5a6b9).
   */
  internal_error?: { message: string; stack?: string };
}

/** Ответ write-воркера. */
export type WriteTaskResponse = WriteTaskOk | WriteTaskFail;

// ---------------------------------------------------------------------------
// Публикации (0.11.1, задача 8178e007; карточка CRUD 5af247e4)
// ---------------------------------------------------------------------------

/**
 * Объект рецепта заголовков — тот же формат, что `saved_filters.definition`
 * (отбор «Структур мыслей»). Домен и сборка разбирают его своими парсерами,
 * контракт проверяет только «объект или null».
 */
const PublicationTitleRecipe = z.record(z.string(), z.unknown()).nullable().optional();

/**
 * Настройка иерархии разделов публикации (0.17.2, задача dea01588) — как
 * рецепт: контракт проверяет только «объект или null», а форму и живые типы
 * валидирует домен единой функцией (`parseHierarchySetting`,
 * `parseHierarchyLinkTypes`; ADR 421dc47d п.2).
 */
const PublicationSectionHierarchy = z.record(z.string(), z.unknown()).nullable().optional();

/** Резюме публикации (markdown без заголовков — проверяется refine). */
const PublicationSummary = z.string().nullable().optional();

/** Общие поля тела публикации (создание и патч). */
const PublicationBodyShape = {
  title: z.string().min(1),
  subtitle: z.string().nullable().optional(),
  summary_md: PublicationSummary,
  authorship: z.string().nullable().optional(),
  cover_attachment_id: z.string().min(1).nullable().optional(),
  cover_url: z.string().min(1).nullable().optional(),
  title_recipe: PublicationTitleRecipe,
  section_hierarchy: PublicationSectionHierarchy,
  text_sources: z.array(z.string().min(1)).optional(),
  extra_properties: z.array(z.string().min(1)).optional(),
  numbering_from: z.number().int().nullable().optional(),
  numbering_to: z.number().int().nullable().optional(),
};

/**
 * Межполевые правила публикации (единый источник — domain/publication-validation).
 * Вызывается из `.superRefine` обеих схем.
 */
function refinePublicationFields(
  value: {
    summary_md?: string | null;
    cover_attachment_id?: string | null;
    cover_url?: string | null;
    text_sources?: string[];
    extra_properties?: string[];
    numbering_from?: number | null;
    numbering_to?: number | null;
  },
  ctx: z.RefinementCtx,
): void {
  if (value.summary_md != null && summaryHasMarkdownHeadings(value.summary_md)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['summary_md'],
      message: 'the summary must not contain headings (markdown without headings)',
      params: { code: 'summary_headings_forbidden' },
    });
  }
  if (value.cover_attachment_id != null && value.cover_url != null) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['cover_attachment_id'],
      message: 'only one cover source: an attachment or a URL',
      params: { code: 'cover_conflict' },
    });
  }
  const overlap = recipeOverlap(value.text_sources ?? [], value.extra_properties ?? []);
  if (overlap.length > 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['text_sources'],
      message: 'text and "additional materials" properties overlap',
      params: { code: 'recipe_overlap' },
    });
  }
  if (numberingRangeInvalid(value.numbering_from ?? null, value.numbering_to ?? null)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['numbering_from'],
      message: 'numbering_from must not be greater than numbering_to',
      params: { code: 'numbering_range' },
    });
  }
}

/** Вход создания публикации (POST /publications). */
export const PublicationCreateFields = z
  .object(PublicationBodyShape)
  .strict()
  .superRefine(refinePublicationFields);
export type PublicationCreateFields = z.infer<typeof PublicationCreateFields>;

/** Вход патча публикации (PATCH /publications/{id}): все поля необязательны. */
export const PublicationUpdateFields = z
  .object({
    ...PublicationBodyShape,
    title: z.string().min(1).optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .superRefine(refinePublicationFields);
export type PublicationUpdateFields = z.infer<typeof PublicationUpdateFields>;

/** Параметры списка публикаций (GET /publications). */
export const PublicationListFields = z
  .object({
    q: z.string().optional(),
    shelf: z.string().min(1).optional(),
    active: z.enum(PUBLICATION_ACTIVE_FILTERS).optional(),
    sort: z.enum(PUBLICATION_SORTS).optional(),
    include_trashed: z.boolean().optional(),
    limit: z.number().int().min(0).max(200).optional(),
    offset: z.number().int().min(0).optional(),
  })
  .strict();
export type PublicationListFields = z.infer<typeof PublicationListFields>;

/** Батч перестановок порядка (PUT /publications/{id}/order). */
export const PublicationOrderFields = z
  .object({
    items: z.array(z.object({ node_key: z.string().min(1), position: z.number() }).strict()).min(1),
  })
  .strict();
export type PublicationOrderFields = z.infer<typeof PublicationOrderFields>;

/** Исключения мысли (POST/DELETE /publications/{id}/exclusions). */
export const PublicationExclusionFields = z.object({ thought_id: z.string().min(1) }).strict();
export type PublicationExclusionFields = z.infer<typeof PublicationExclusionFields>;

/** Вход создания/правки полки. */
export const ShelfFields = z
  .object({
    title: z.string().min(1).optional(),
    position: z.number().optional(),
  })
  .strict();
export type ShelfFields = z.infer<typeof ShelfFields>;

/** Элемент состава полки (POST/DELETE /shelves/{id}/items). */
export const ShelfItemFields = z
  .object({
    publication_id: z.string().min(1),
    position: z.number().optional(),
  })
  .strict();
export type ShelfItemFields = z.infer<typeof ShelfItemFields>;

// ---------------------------------------------------------------------------
// REST-контракты публикаций и полок (0.11.1, задача c59ce742; операции
// 5af247e4 CRUD, 200b87be жизненный цикл, 19d80dd2 сборка, f6b242fe порядок,
// 109061e0 исключения, f9a20c3f пересборка/кандидаты, f49c6420 использование,
// c80951ea полки)
//
// Поля схем объявлены ЛИТЕРАЛЬНО (не спредом *Fields): сторож
// guard-rest-contracts сверяет объявленность по тексту блока контракта, а
// `parseRest` читает только поля REST-карты. Межполевые правила публикации
// (резюме без заголовков, единственный источник обложки, непересечение
// рецептов, диапазон нумерации) проверяет домен (`publication-service`)
// штатными `VALIDATION_ERROR` с теми же кодами — дублировать refine здесь
// не нужно.
// ---------------------------------------------------------------------------

/** Общие REST-источники полей тела публикации. */
const publicationRestMap = {
  title: { from: { kind: 'body' } },
  subtitle: { from: { kind: 'body' } },
  summary_md: { from: { kind: 'body' } },
  authorship: { from: { kind: 'body' } },
  cover_attachment_id: { from: { kind: 'body' } },
  cover_url: { from: { kind: 'body' } },
  title_recipe: { from: { kind: 'body' } },
  section_hierarchy: { from: { kind: 'body' } },
  text_sources: { from: { kind: 'body' } },
  extra_properties: { from: { kind: 'body' } },
  numbering_from: { from: { kind: 'body' } },
  numbering_to: { from: { kind: 'body' } },
} as const;

/** POST /networks/:id/publications — создание. */
export const RestPublicationCreate = defineContract(
  'rest:publications.create',
  z.object({
    network_id: NetworkId,
    title: z.string().min(1),
    subtitle: z.string().nullable().optional(),
    summary_md: z.string().nullable().optional(),
    authorship: z.string().nullable().optional(),
    cover_attachment_id: z.string().min(1).nullable().optional(),
    cover_url: z.string().min(1).nullable().optional(),
    title_recipe: z.record(z.string(), z.unknown()).nullable().optional(),
    section_hierarchy: z.record(z.string(), z.unknown()).nullable().optional(),
    text_sources: z.array(z.string().min(1)).optional(),
    extra_properties: z.array(z.string().min(1)).optional(),
    numbering_from: z.number().int().nullable().optional(),
    numbering_to: z.number().int().nullable().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ...publicationRestMap,
  },
);

/** GET /networks/:id/publications — список. */
export const RestPublicationList = defineContract(
  'rest:publications.list',
  z.object({
    network_id: NetworkId,
    q: z.string().optional(),
    shelf: z.string().min(1).optional(),
    active: z.enum(PUBLICATION_ACTIVE_FILTERS).optional(),
    sort: z.enum(PUBLICATION_SORTS).optional(),
    include_trashed: z.boolean().optional(),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    q: { from: { kind: 'query' }, parse: singleQueryValue },
    shelf: { from: { kind: 'query' }, parse: singleQueryValue },
    active: { from: { kind: 'query' }, parse: singleQueryValue },
    sort: { from: { kind: 'query' }, parse: singleQueryValue },
    include_trashed: { from: { kind: 'query', coerce: 'bool' } },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

/** GET /networks/:id/publications/{id} — карточка. */
export const RestPublicationById = defineContract(
  'rest:publications.by-id',
  z.object({ network_id: NetworkId, publication_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
  },
);

/**
 * GET /networks/:id/publications/{id}/deletion-check — блокировки физического
 * удаления публикации (аналог `deletion-check` мысли, 03-server-api.md §6.5a).
 * Диалог удаления публикации решает по нему, доступно ли «Удалить совсем»
 * (задача 00160da1).
 */
export const RestPublicationDeletionCheck = defineContract(
  'rest:publications.deletion-check',
  z.object({ network_id: NetworkId, publication_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** PATCH /networks/:id/publications/{id} — правка настроек. */
export const RestPublicationUpdate = defineContract(
  'rest:publications.update',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    title: z.string().min(1).optional(),
    subtitle: z.string().nullable().optional(),
    summary_md: z.string().nullable().optional(),
    authorship: z.string().nullable().optional(),
    cover_attachment_id: z.string().min(1).nullable().optional(),
    cover_url: z.string().min(1).nullable().optional(),
    title_recipe: z.record(z.string(), z.unknown()).nullable().optional(),
    section_hierarchy: z.record(z.string(), z.unknown()).nullable().optional(),
    text_sources: z.array(z.string().min(1)).optional(),
    extra_properties: z.array(z.string().min(1)).optional(),
    numbering_from: z.number().int().nullable().optional(),
    numbering_to: z.number().int().nullable().optional(),
    active: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    ...publicationRestMap,
    active: { from: { kind: 'body' } },
  },
);

/**
 * PUT /networks/:id/publications/{id}/order — батч локального порядка.
 * Метод PUT (карточка f6b242fe): повторная отправка того же батча
 * идемпотентна, тело `{ items: [{ node_key, position }] }`.
 */
export const RestPublicationOrder = defineContract(
  'rest:publications.order',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    items: z.array(z.object({ node_key: z.string().min(1), position: z.number() }).strict()).min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    items: { from: { kind: 'body' } },
  },
);

/** POST /networks/:id/publications/{id}/exclusions — исключить мысль. */
export const RestPublicationExclusionAdd = defineContract(
  'rest:publications.exclusion-add',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    thought_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    thought_id: { from: { kind: 'body' }, msg: 'thought_id is required.' },
  },
);

/** DELETE /networks/:id/publications/{id}/exclusions?thought_id= — снять. */
export const RestPublicationExclusionRemove = defineContract(
  'rest:publications.exclusion-remove',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    thought_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    thought_id: {
      from: { kind: 'query' },
      parse: singleQueryValue,
      msg: 'thought_id is required.',
    },
  },
);

/** POST /networks/:id/publications/{id}/rebuild — пересборка. */
export const RestPublicationRebuild = defineContract(
  'rest:publications.rebuild',
  z.object({ network_id: NetworkId, publication_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** GET /networks/:id/publications/{id}/assembly — сборка документа. */
export const RestPublicationAssembly = defineContract(
  'rest:publications.assembly',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    page: z.number().int().min(1).optional(),
    include_excluded: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    page: { from: { kind: 'query', coerce: 'int', min: 1 } },
    include_excluded: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/** POST /networks/:id/publications/{id}/export — экспорт документа (операция 1f161c74). */
export const RestPublicationExport = defineContract(
  'rest:publications.export',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    format: z.enum(PUBLICATION_EXPORT_FORMATS),
    with_assets: z.boolean().optional(),
    /** false — один `<slug>.md` без вложений (только markdown); см. задачу 3335ed37. */
    archive: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    format: { from: { kind: 'body' }, msg: 'Invalid format (expected md|html).' },
    with_assets: { from: { kind: 'body' } },
    archive: { from: { kind: 'body' } },
  },
);

/** POST /networks/:id/publications/export-batch — пакетный экспорт (операция 074d7a97). */
export const RestPublicationExportBatch = defineContract(
  'rest:publications.export-batch',
  z.object({
    network_id: NetworkId,
    ids: z.array(z.string().min(1)).optional(),
    active_only: z.boolean().optional(),
    format: z.enum(PUBLICATION_EXPORT_FORMATS),
    with_assets: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ids: { from: { kind: 'body' } },
    active_only: { from: { kind: 'body' } },
    format: { from: { kind: 'body' }, msg: 'Invalid format (expected md|html).' },
    with_assets: { from: { kind: 'body' } },
  },
);

/** GET /networks/:id/publications/{id}/candidates — новые кандидаты. */
export const RestPublicationCandidates = defineContract(
  'rest:publications.candidates',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
    include_excluded: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
    include_excluded: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/**
 * POST /networks/:id/publications/{id}/candidates/accept — «расставить»
 * кандидата из плашки (задача e754527d; элемент интерфейса 43ec961f): гасит
 * его индивидуально и фиксирует позицию в конец порядка.
 */
export const RestPublicationCandidateAccept = defineContract(
  'rest:publications.candidate-accept',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    thought_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    publication_id: { from: { kind: 'param', name: 'id' } },
    thought_id: { from: { kind: 'body' }, msg: 'thought_id is required.' },
  },
);

/** GET /networks/:id/thoughts/{id}/publications — использование мысли. */
export const RestPublicationUsage = defineContract(
  'rest:publications.usage',
  z.object({
    network_id: NetworkId,
    thought_id: z.string().min(1),
    limit: z.number().int().min(1).optional(),
    offset: z.number().int().min(0).optional(),
    publication_limit: z.number().int().min(0).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    thought_id: { from: { kind: 'param', name: 'id' } },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    offset: { from: { kind: 'query', coerce: 'int', min: 0 } },
    publication_limit: { from: { kind: 'query', coerce: 'int', min: 0 } },
  },
);

// --- Полки библиотеки публикаций (операция c80951ea) -----------------------

/** POST /networks/:id/shelves — создать полку. */
export const RestShelfCreate = defineContract(
  'rest:shelves.create',
  z.object({ network_id: NetworkId, title: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    title: { from: { kind: 'body' }, msg: 'Shelf title is required.' },
  },
);

/** GET /networks/:id/shelves — список полок с составом. */
export const RestShelfList = defineContract(
  'rest:shelves.list',
  z.object({ network_id: NetworkId }),
  { network_id: { from: { kind: 'param', name: 'networkId' } } },
);

/** PATCH /networks/:id/shelves/{id} — переименование/порядок. */
export const RestShelfUpdate = defineContract(
  'rest:shelves.update',
  z.object({
    network_id: NetworkId,
    shelf_id: z.string().min(1),
    title: z.string().min(1).optional(),
    position: z.number().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
    title: { from: { kind: 'body' } },
    position: { from: { kind: 'body' } },
  },
);

/** DELETE /networks/:id/shelves/{id} — удалить полку (purge). */
export const RestShelfDelete = defineContract(
  'rest:shelves.delete',
  z.object({ network_id: NetworkId, shelf_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
  },
);

/**
 * GET /networks/:id/shelves/{id}/deletion-check — блокировки физического удаления
 * полки (только контекст слоя; состав сносится каскадом). Диалог удаления полки
 * решает по нему, доступно ли «Удалить совсем» (задача 00160da1).
 */
export const RestShelfDeletionCheck = defineContract(
  'rest:shelves.deletion-check',
  z.object({ network_id: NetworkId, shelf_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** POST /networks/:id/shelves/{id}/trash — пометить полку на удаление. */
export const RestShelfTrash = defineContract(
  'rest:shelves.trash',
  z.object({ network_id: NetworkId, shelf_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** POST /networks/:id/shelves/{id}/restore — снять пометку. */
export const RestShelfRestore = defineContract(
  'rest:shelves.restore',
  z.object({ network_id: NetworkId, shelf_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** POST /networks/:id/shelves/{id}/items — положить публикацию. */
export const RestShelfItemAdd = defineContract(
  'rest:shelves.item-add',
  z.object({
    network_id: NetworkId,
    shelf_id: z.string().min(1),
    publication_id: z.string().min(1),
    position: z.number().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
    publication_id: { from: { kind: 'body' }, msg: 'publication_id is required.' },
    position: { from: { kind: 'body' } },
  },
);

/** DELETE /networks/:id/shelves/{id}/items?publication_id= — убрать. */
export const RestShelfItemRemove = defineContract(
  'rest:shelves.item-remove',
  z.object({
    network_id: NetworkId,
    shelf_id: z.string().min(1),
    publication_id: z.string().min(1),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    shelf_id: { from: { kind: 'param', name: 'id' } },
    publication_id: {
      from: { kind: 'query' },
      parse: singleQueryValue,
      msg: 'publication_id is required.',
    },
  },
);

// ---------------------------------------------------------------------------
// MCP-контракты публикаций и полок (0.11.1, задача 8f6857f8; карточки
// cab597a8 управление, f236bb22 чтение, a610c091 экспорт)
//
// Один контракт на инструмент; вход — та же zod-схема и REST-карта, что у
// соответствующей REST-операции, поэтому валидация и канонические сообщения
// ошибок совпадают с REST (требование «валидация и ошибки идентичны REST»).
// `defineContract` делает MCP-схему `.strict()` (задача c245e7de) — агент
// получает `VALIDATION_ERROR` на опечатку в ключе.
// ---------------------------------------------------------------------------

/** MCP `etn.publications.create` = REST `POST /publications`. */
export const McpPublicationCreate = defineContract(
  'etn.publications.create',
  RestPublicationCreate.schema,
  RestPublicationCreate.rest,
);

/** MCP `etn.publications.list` = REST `GET /publications`. */
export const McpPublicationList = defineContract(
  'etn.publications.list',
  RestPublicationList.schema,
  RestPublicationList.rest,
);

/** MCP `etn.publications.get` = REST `GET /publications/{id}`. */
export const McpPublicationGet = defineContract(
  'etn.publications.get',
  RestPublicationById.schema,
  RestPublicationById.rest,
);

/** MCP `etn.publications.update` = REST `PATCH /publications/{id}`. */
export const McpPublicationUpdate = defineContract(
  'etn.publications.update',
  RestPublicationUpdate.schema,
  RestPublicationUpdate.rest,
);

/** MCP `etn.publications.order` = REST `PUT /publications/{id}/order`. */
export const McpPublicationOrder = defineContract(
  'etn.publications.order',
  RestPublicationOrder.schema,
  RestPublicationOrder.rest,
);

/**
 * MCP `etn.publications.exclusions` — один инструмент на добавление и снятие
 * исключения (карточка cab597a8 «добавить/снять исключение»). `excluded`
 * (по умолчанию `true`) выбирает ветку; REST-пары exclusion-add/remove
 * остаются двумя операциями.
 */
export const McpPublicationExclusions = defineContract(
  'etn.publications.exclusions',
  z.object({
    network_id: NetworkId,
    publication_id: z.string().min(1),
    thought_id: z.string().min(1),
    excluded: z.boolean().optional(),
  }),
  {},
);

/** MCP `etn.publications.rebuild` = REST `POST /publications/{id}/rebuild`. */
export const McpPublicationRebuild = defineContract(
  'etn.publications.rebuild',
  RestPublicationRebuild.schema,
  RestPublicationRebuild.rest,
);

/** MCP `etn.publications.trash` = REST `POST /publications/{id}/trash`. */
export const McpPublicationTrash = defineContract(
  'etn.publications.trash',
  RestPublicationById.schema,
  RestPublicationById.rest,
);

/** MCP `etn.publications.restore` = REST `POST /publications/{id}/restore`. */
export const McpPublicationRestore = defineContract(
  'etn.publications.restore',
  RestPublicationById.schema,
  RestPublicationById.rest,
);

/** MCP `etn.publications.delete` = REST `DELETE /publications/{id}` (purge). */
export const McpPublicationDelete = defineContract(
  'etn.publications.delete',
  RestPublicationById.schema,
  RestPublicationById.rest,
);

/** MCP `etn.publications.assembly` = REST `GET /publications/{id}/assembly`. */
export const McpPublicationAssembly = defineContract(
  'etn.publications.assembly',
  RestPublicationAssembly.schema,
  RestPublicationAssembly.rest,
);

/** MCP `etn.publications.candidates` = REST `GET /publications/{id}/candidates`. */
export const McpPublicationCandidates = defineContract(
  'etn.publications.candidates',
  RestPublicationCandidates.schema,
  RestPublicationCandidates.rest,
);

/** MCP `etn.publications.accept` = REST `POST /publications/{id}/candidates/accept`. */
export const McpPublicationAccept = defineContract(
  'etn.publications.accept',
  RestPublicationCandidateAccept.schema,
  RestPublicationCandidateAccept.rest,
);

/** MCP `etn.publications.usage` = REST `GET /thoughts/{id}/publications`. */
export const McpPublicationUsage = defineContract(
  'etn.publications.usage',
  RestPublicationUsage.schema,
  RestPublicationUsage.rest,
);

/**
 * MCP `etn.publications.deletionCheck` = REST
 * `GET /publications/{id}/deletion-check` (0.11.1, задача 00160da1) — блокировки
 * физического удаления публикации для диалога удаления (паритет REST/MCP).
 */
export const McpPublicationDeletionCheck = defineContract(
  'etn.publications.deletionCheck',
  RestPublicationDeletionCheck.schema,
  RestPublicationDeletionCheck.rest,
);

/**
 * MCP `etn.publications.export` = REST `POST /publications/{id}/export`.
 * Режим «файл/архив» MCP не нужен: там `with_assets` уже выбирает между
 * текстом документа (`content`) и zip-артефактом, поэтому `archive` снят.
 */
export const McpPublicationExport = defineContract(
  'etn.publications.export',
  RestPublicationExport.schema.omit({ archive: true }),
  RestPublicationExport.rest,
);

/** MCP `etn.publications.export_batch` = REST `POST /publications/export-batch`. */
export const McpPublicationExportBatch = defineContract(
  'etn.publications.export_batch',
  RestPublicationExportBatch.schema,
  RestPublicationExportBatch.rest,
);

/** MCP `etn.shelves.list` = REST `GET /shelves`. */
export const McpShelfList = defineContract(
  'etn.shelves.list',
  RestShelfList.schema,
  RestShelfList.rest,
);

/**
 * MCP `etn.shelves.deletionCheck` = REST `GET /shelves/{id}/deletion-check`
 * (0.11.1, задача 00160da1) — блокировки физического удаления полки (только
 * контекст слоя) для диалога удаления (паритет REST/MCP).
 */
export const McpShelfDeletionCheck = defineContract(
  'etn.shelves.deletionCheck',
  RestShelfDeletionCheck.schema,
  RestShelfDeletionCheck.rest,
);

/** MCP `etn.shelves.create` = REST `POST /shelves`. */
export const McpShelfCreate = defineContract(
  'etn.shelves.create',
  RestShelfCreate.schema,
  RestShelfCreate.rest,
);

/** MCP `etn.shelves.update` = REST `PATCH /shelves/{id}`. */
export const McpShelfUpdate = defineContract(
  'etn.shelves.update',
  RestShelfUpdate.schema,
  RestShelfUpdate.rest,
);

/** MCP `etn.shelves.delete` = REST `DELETE /shelves/{id}` (purge, состав каскадом). */
export const McpShelfDelete = defineContract(
  'etn.shelves.delete',
  RestShelfDelete.schema,
  RestShelfDelete.rest,
);

/** MCP `etn.shelves.trash` = REST `POST /shelves/{id}/trash`. */
export const McpShelfTrash = defineContract(
  'etn.shelves.trash',
  RestShelfTrash.schema,
  RestShelfTrash.rest,
);

/** MCP `etn.shelves.restore` = REST `POST /shelves/{id}/restore`. */
export const McpShelfRestore = defineContract(
  'etn.shelves.restore',
  RestShelfRestore.schema,
  RestShelfRestore.rest,
);

/**
 * MCP `etn.shelves.assign` — доложить/убрать публикацию в составе полки
 * (карточка cab597a8 «полки и состав»). `assigned` (по умолчанию `true`)
 * выбирает ветку; REST-пара item-add/item-remove остаётся двумя операциями.
 */
export const McpShelfAssign = defineContract(
  'etn.shelves.assign',
  z.object({
    network_id: NetworkId,
    shelf_id: z.string().min(1),
    publication_id: z.string().min(1),
    position: z.number().optional(),
    assigned: z.boolean().optional(),
  }),
  {},
);

// ---------------------------------------------------------------------------
// Напоминания (0.16.1, задача b47f1fd2; операции ae19b1bf / 500d1b3d)
// ---------------------------------------------------------------------------
//
// Напоминание — сервисная per-user сущность сети (`reminders`), НЕ мысль и НЕ
// связь. Время сервера — только UTC-инстансы: «сегодня» и границы суток считает
// клиент (требование fcdcd75f). Грамматика повтора закрыта (bbca8f7d): состав
// ключей расписания и семантические диапазоны проверяет домен (400, операция
// ae19b1bf), здесь — структура для `tools/list` и REST-карты.

/** ISO-8601 инстанс (UTC) — единица времени напоминаний. */
const ReminderInstant = z
  .string()
  .refine((value) => Number.isFinite(Date.parse(value)), 'must be an ISO-8601 instant.');

/**
 * Закрытая грамматика повтора: вид серии и её параметры.
 *
 * Схема принимает объект ЦЕЛИКОМ, не перечисляя виды: грамматику (состав
 * ключей, диапазоны, неизвестный `type`) владеет домен (`validateSchedule`) и
 * отвергает её `VALIDATION_ERROR` с HTTP 400, как требует операция ae19b1bf.
 * Перечисление `z.discriminatedUnion` отвергало бы неизвестный `type` ошибкой
 * zod (422) — «невалидная грамматика» получала бы два разных статуса.
 */
const ReminderScheduleSchema = z.looseObject({});

/** POST /networks/:id/reminders — создать напоминание о мысли/публикации. */
export const RestReminderCreate = defineContract(
  'rest:reminders.create',
  z.object({
    network_id: NetworkId,
    subject_type: z.enum(REMINDER_SUBJECT_TYPES),
    subject_id: z.string().min(1),
    kind: z.enum(REMINDER_KINDS),
    schedule: ReminderScheduleSchema,
    anchor_at: ReminderInstant,
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    subject_type: { from: { kind: 'body' }, req: true, msg: 'subject_type is required.' },
    subject_id: { from: { kind: 'body' }, req: true, msg: 'subject_id is required.' },
    kind: { from: { kind: 'body' }, req: true, msg: 'kind is required (one|period|rule).' },
    schedule: { from: { kind: 'body' }, req: true, msg: 'schedule is required.' },
    anchor_at: { from: { kind: 'body' }, req: true, msg: 'anchor_at is required.' },
  },
);

/** GET /networks/:id/reminders — список владельца с раскрытием повторов. */
export const RestReminderList = defineContract(
  'rest:reminders.list',
  z.object({
    network_id: NetworkId,
    from: ReminderInstant.optional(),
    to: ReminderInstant.optional(),
    horizon_days: z.number().int().min(1).max(REMINDER_MAX_HORIZON_DAYS).optional(),
    subject_type: z.enum(REMINDER_SUBJECT_TYPES).optional(),
    subject_id: z.string().min(1).optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    from: { from: { kind: 'query' }, parse: singleQueryValue },
    to: { from: { kind: 'query' }, parse: singleQueryValue },
    horizon_days: { from: { kind: 'query', coerce: 'int', min: 1 } },
    subject_type: { from: { kind: 'query' }, parse: singleQueryValue },
    subject_id: { from: { kind: 'query' }, parse: singleQueryValue },
  },
);

/** PATCH /networks/:id/reminders/{id} — изменить kind/schedule/anchor серии. */
export const RestReminderUpdate = defineContract(
  'rest:reminders.update',
  z.object({
    network_id: NetworkId,
    reminder_id: z.string().min(1),
    kind: z.enum(REMINDER_KINDS).optional(),
    schedule: ReminderScheduleSchema.optional(),
    anchor_at: ReminderInstant.optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    reminder_id: { from: { kind: 'param', name: 'id' } },
    kind: { from: { kind: 'body' } },
    schedule: { from: { kind: 'body' } },
    anchor_at: { from: { kind: 'body' } },
  },
);

/** DELETE /networks/:id/reminders/{id} — удалить напоминание владельца. */
export const RestReminderDelete = defineContract(
  'rest:reminders.delete',
  z.object({ network_id: NetworkId, reminder_id: z.string().min(1) }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    reminder_id: { from: { kind: 'param', name: 'id' } },
  },
);

/** POST /networks/:id/reminders/{id}/snooze — отложить текущее вхождение. */
export const RestReminderSnooze = defineContract(
  'rest:reminders.snooze',
  z.object({
    network_id: NetworkId,
    reminder_id: z.string().min(1),
    until: ReminderInstant,
    /**
     * Адрес КОНКРЕТНОГО вхождения серии (UTC-инстанс). Панель показывает
     * несколько вхождений одного напоминания и передаёт показанное; без поля
     * сервер берёт ближайшее необработанное вхождение (не раньше текущих
     * UTC-суток) — см. операцию 500d1b3d.
     */
    occurrence_at: ReminderInstant.optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    reminder_id: { from: { kind: 'param', name: 'id' } },
    until: { from: { kind: 'body' }, req: true, msg: 'until is required.' },
    occurrence_at: { from: { kind: 'body' } },
  },
);

/** POST /networks/:id/reminders/{id}/dismiss — убрать текущее вхождение. */
export const RestReminderDismiss = defineContract(
  'rest:reminders.dismiss',
  z.object({
    network_id: NetworkId,
    reminder_id: z.string().min(1),
    /** Адрес конкретного вхождения серии (см. RestReminderSnooze). */
    occurrence_at: ReminderInstant.optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    reminder_id: { from: { kind: 'param', name: 'id' } },
    occurrence_at: { from: { kind: 'body' } },
  },
);

// MCP-двойники (операция 22f1ea95): действия `reminders.*` исполнителя etn.ops
// повторяют REST-контракты, собственных MCP-инструментов не появляется.

/** MCP `etn.reminders.create` = REST `POST /reminders`. */
export const McpReminderCreate = defineContract(
  'etn.reminders.create',
  RestReminderCreate.schema,
  RestReminderCreate.rest,
);

/** MCP `etn.reminders.list` = REST `GET /reminders`. */
export const McpReminderList = defineContract(
  'etn.reminders.list',
  RestReminderList.schema,
  RestReminderList.rest,
);

/** MCP `etn.reminders.update` = REST `PATCH /reminders/{id}`. */
export const McpReminderUpdate = defineContract(
  'etn.reminders.update',
  RestReminderUpdate.schema,
  RestReminderUpdate.rest,
);

/** MCP `etn.reminders.remove` = REST `DELETE /reminders/{id}`. */
export const McpReminderRemove = defineContract(
  'etn.reminders.remove',
  RestReminderDelete.schema,
  RestReminderDelete.rest,
);

/** MCP `etn.reminders.snooze` = REST `POST /reminders/{id}/snooze`. */
export const McpReminderSnooze = defineContract(
  'etn.reminders.snooze',
  RestReminderSnooze.schema,
  RestReminderSnooze.rest,
);

/** MCP `etn.reminders.dismiss` = REST `POST /reminders/{id}/dismiss`. */
export const McpReminderDismiss = defineContract(
  'etn.reminders.dismiss',
  RestReminderDismiss.schema,
  RestReminderDismiss.rest,
);

// ---------------------------------------------------------------------------
// Задачи (0.16.1, задача 632eca85): операции e6d65f51 / de4cee18
// ---------------------------------------------------------------------------
//
// Задача — строка `- [ ]` в body_md комментария; текст — источник истины,
// проекция `task_rows` пере-создаётся хук записи. Собственных MCP-контрактов у
// 0.16.1 нет: действия `tasks.*` исполнителя etn.ops — задача 11 версии.

/**
 * Одна операция PATCH /tasks над строкой задачи.
 *
 * `line_no` — номер строки body_md С НУЛЯ (операция de4cee18), строка
 * содержимого пункта: там стоит маркер. `date` — цель операции `set_due`
 * (ошибка 3f9ea2ee): срок строки встаёт на выбранную дату, строка без дат
 * получает новую date-ссылку (календарный день `YYYY-MM-DD`).
 */
const TaskOpSchema = z.object({
  comment_id: z.string().min(1),
  line_no: z.number().int().min(0),
  action: z.enum(TASK_OPS),
  done: z.boolean().optional(),
  days: z.number().int().optional(),
  months: z.number().int().optional(),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  expected_revision: z.number().int().min(1).optional(),
});

/**
 * GET /networks/:networkId/tasks — выборка задач из материализованной проекции
 * (операция e6d65f51): scope + период + thought_id/comment_id + keyset + count.
 */
export const RestTaskList = defineContract(
  'rest:tasks.list',
  z.object({
    network_id: NetworkId,
    scope: z.enum(TASK_SCOPES).optional(),
    from: z.string().min(1).optional(),
    to: z.string().min(1).optional(),
    thought_id: ThoughtId.optional(),
    comment_id: z.string().min(1).optional(),
    today: z.string().min(1).optional(),
    cursor: z.string().min(1).optional(),
    limit: z.number().int().min(1).max(TASKS_MAX_LIMIT).optional(),
    count: z.boolean().optional(),
    /** Дополнить страницу вложенными не-задачными строками её задач (ТЗ F). */
    include_nested: z.boolean().optional(),
    /**
     * Показывать содержимое корзины (0.16.1, пачка 11): `false` — строки
     * записей помеченных сущностей и строки, адресованные помеченной мысли, не
     * отдаются. Не задано — per-user настройка `show_trash` (по умолчанию да).
     */
    show_trash: z.boolean().optional(),
  }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    scope: { from: { kind: 'query' }, parse: singleQueryValue },
    from: { from: { kind: 'query' }, parse: singleQueryValue },
    to: { from: { kind: 'query' }, parse: singleQueryValue },
    thought_id: { from: { kind: 'query' }, parse: singleQueryValue },
    comment_id: { from: { kind: 'query' }, parse: singleQueryValue },
    today: { from: { kind: 'query' }, parse: singleQueryValue },
    cursor: { from: { kind: 'query' }, parse: singleQueryValue },
    limit: { from: { kind: 'query', coerce: 'int', min: 1 } },
    count: { from: { kind: 'query', coerce: 'bool' } },
    include_nested: { from: { kind: 'query', coerce: 'bool' } },
    show_trash: { from: { kind: 'query', coerce: 'bool' } },
  },
);

/**
 * PATCH /networks/:networkId/tasks — правка строк задач (операция de4cee18):
 * либо `ops` (toggle/move/cancel), либо массовая команда `action`
 * (cancel-all/move-all) по фильтру.
 */
export const RestTaskPatch = defineContract(
  'rest:tasks.patch',
  z
    .object({
      network_id: NetworkId,
      ops: z.array(TaskOpSchema).min(1).optional(),
      action: z.enum(TASK_MASS_ACTIONS).optional(),
      filter: z
        .object({
          scope: z.enum(TASK_SCOPES).optional(),
          from: z.string().min(1).optional(),
          to: z.string().min(1).optional(),
          thought_id: ThoughtId.optional(),
          comment_id: z.string().min(1).optional(),
          today: z.string().min(1).optional(),
        })
        .optional(),
      days: z.number().int().optional(),
      months: z.number().int().optional(),
    })
    .refine((v) => (v.ops === undefined) !== (v.action === undefined), {
      message: 'provide either ops or action.',
      path: ['ops'],
    })
    .refine((v) => v.action === undefined || v.filter !== undefined, {
      message: 'a mass action requires filter.',
      path: ['filter'],
    })
    .refine((v) => v.action !== 'move-all' || (v.days === undefined) !== (v.months === undefined), {
      message: 'move-all requires exactly one of days or months.',
      path: ['days'],
    })
    .refine((v) => v.action !== 'cancel-all' || (v.days === undefined && v.months === undefined), {
      message: 'cancel-all does not take a shift.',
      path: ['days'],
    })
    .refine((v) => v.action !== 'undate-all' || (v.days === undefined && v.months === undefined), {
      message: 'undate-all does not take a shift.',
      path: ['days'],
    })
    .refine(
      (v) =>
        (v.ops ?? []).every((op) =>
          op.action === 'set_due'
            ? op.date !== undefined && op.days === undefined && op.months === undefined
            : op.date === undefined,
        ),
      {
        message: 'set_due takes date (without days/months); other ops do not take date.',
        path: ['ops'],
      },
    ),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
    ops: { from: { kind: 'body' } },
    action: { from: { kind: 'body' } },
    filter: { from: { kind: 'body' } },
    days: { from: { kind: 'body' } },
    months: { from: { kind: 'body' } },
  },
);

/**
 * GET /networks/:networkId/timelapse-history — снимок метаданных истории
 * таймлапса (операция 31f2bcdc, задача 3ebe4827): параметров, кроме сети, нет;
 * слой берётся из контекста сессии запроса.
 */
export const RestTimelapseHistory = defineContract(
  'rest:timelapse-history.get',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
  },
);

/**
 * GET /networks/:networkId/timelapse-diary — дневниковые подписи таймлапса
 * (0.18.1, волна 19, задача bf964f1d; требование b7227b2b «Полоса
 * дневниковых записей таймлапса»): параметров, кроме сети, нет; слой берётся
 * из контекста сессии запроса.
 */
export const RestTimelapseDiary = defineContract(
  'rest:timelapse-diary.get',
  z.object({ network_id: NetworkId }),
  {
    network_id: { from: { kind: 'param', name: 'networkId' } },
  },
);

// MCP-двойники (операция 22f1ea95): действия `tasks.*` исполнителя etn.ops
// повторяют REST-контракты (GET/PATCH /tasks), собственных MCP-инструментов не
// появляется. Одно действие REST-батча — одно действие `etn.ops`: адресация
// строки `comment_id` + `line_no` и `expected_revision` у одиночных правок
// совпадают с PATCH /tasks, массовые команды — с массовыми того же PATCH.

/** MCP `etn.tasks.list` = REST `GET /tasks` (фильтры, keyset-курсор, COUNT по флагу). */
export const McpTaskList = defineContract('etn.tasks.list', RestTaskList.schema, RestTaskList.rest);

/**
 * Адрес строки задачи для одиночных действий (PATCH /tasks): `line_no` — номер
 * строки `body_md` С НУЛЯ, `expected_revision` — ревизия комментария, которую
 * видел агент. Расхождение ревизии — `VERSION_CONFLICT` (409), а не тихая
 * правка чужой версии текста.
 */
const TaskLineActionFields = {
  network_id: NetworkId,
  comment_id: z.string().min(1),
  line_no: z.number().int().min(0),
  expected_revision: z.number().int().min(1),
};

/** MCP `etn.tasks.toggle` — чекбокс строки (`done` не задан — инверсия). */
export const McpTaskToggle = defineContract(
  'etn.tasks.toggle',
  z.object({
    ...TaskLineActionFields,
    done: z.boolean().optional(),
  }),
  {},
);

/** MCP `etn.tasks.move` — единый сдвиг ВСЕХ date-ссылок строки (дни XOR месяцы). */
export const McpTaskMove = defineContract(
  'etn.tasks.move',
  z
    .object({
      ...TaskLineActionFields,
      days: z.number().int().optional(),
      months: z.number().int().optional(),
    })
    .refine((v) => (v.days === undefined) !== (v.months === undefined), {
      message: 'move requires exactly one of days or months.',
      path: ['days'],
    }),
  {},
);

/** MCP `etn.tasks.cancel` — снять маркер задачи (`- [ ] текст` → `- текст`). */
export const McpTaskCancel = defineContract(
  'etn.tasks.cancel',
  z.object({ ...TaskLineActionFields }),
  {},
);

/** Фильтр массовой команды tasks.* — тот же, что у PATCH /tasks (`filter`). */
const TaskMassFilterSchema = z.object({
  scope: z.enum(TASK_SCOPES).optional(),
  from: z.string().min(1).optional(),
  to: z.string().min(1).optional(),
  thought_id: ThoughtId.optional(),
  comment_id: z.string().min(1).optional(),
  today: z.string().min(1).optional(),
});

/**
 * MCP `etn.tasks.cancelAll` — массовая отмена задач по фильтру. Деструктивное
 * действие реестра: `etn.ops` требует `confirm: true` (образец массовых
 * PATCH /tasks; undo и подтверждение на стороне клиента).
 */
export const McpTaskCancelAll = defineContract(
  'etn.tasks.cancelAll',
  z.object({
    network_id: NetworkId,
    filter: TaskMassFilterSchema,
  }),
  {},
);

/** MCP `etn.tasks.moveAll` — массовый перенос задач по фильтру (дни XOR месяцы). */
export const McpTaskMoveAll = defineContract(
  'etn.tasks.moveAll',
  z
    .object({
      network_id: NetworkId,
      filter: TaskMassFilterSchema,
      days: z.number().int().optional(),
      months: z.number().int().optional(),
    })
    .refine((v) => (v.days === undefined) !== (v.months === undefined), {
      message: 'moveAll requires exactly one of days or months.',
      path: ['days'],
    }),
  {},
);
