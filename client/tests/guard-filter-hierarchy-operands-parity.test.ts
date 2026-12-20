/**
 * Сторож паритета состава операндов иерархии клиент↔сервер (задача
 * `a4a7f137-4702-42c5-ba72-a0551b4f1e43`; требование ad129d4c, ADR 421dc47d).
 *
 * ## Что удерживает
 *
 * 1. **Единый источник состава.** `FILTER_AST_HIERARCHY_OPERANDS` в
 *    `shared/src/types/filter-ast.ts` — единственный список операндов, у
 *    которых исполним иерархический обход. Клиентская применимость
 *    (`filterAstHierarchyModeApplies`) и серверный `HIERARCHY_MODE_OPERANDS`
 *    (`server/src/domain/filter-ast.ts`) обязаны выводиться из него; сервер
 *    не вправе заводить локальный литерал списка.
 * 2. **Канон состава.** `HIERARCHY_OPERANDS_CANON` — независимый литерал
 *    ожидаемого набора (требование ad129d4c): правка `shared` в одиночку
 *    краснит сторож, даже если сервер унаследовал бы то же изменение.
 * 3. **Поведение клиентской точки правды.** `filterAstHierarchyModeApplies`
 *    проверяется по ВСЕМ видам операндов `FILTER_AST_ENTITY_KINDS` и всем
 *    операторам `FILTER_AST_OPERATORS`: режим применим только к канону и
 *    только с `in_hierarchy`/`not_in_hierarchy`.
 * 4. **Самопроверка по стандарту `f36a5207`.** Логика — извлечённые чистые
 *    функции; на каждую — таблица фикстурных кейсов «должно краснить»/«должно
 *    быть чисто», каждый кейс — одна проверка. Двусторонняя сверка «таблица ↔
 *    линия имён» (`caseLineViolations`) сама удержана фикстурой «пустая линия
 *    — красный» и изолированными сторонами (`CASE_LINE_CASES`); реестр канона
 *    удержан парой `CANON`/`CANON_BASELINE`. Счётчик выполненных проверок
 *    (обёртка `assert` через Proxy) требует от кейса ровно одну проверку, а от
 *    таблицы — ожидаемое число (`casePerformedViolations`/
 *    `tableChecksViolations`, фикстуры `COUNTER_CASES`: ноль, две, ровно одна,
 *    расхождение числа таблицы). Снятие вызовов проверок, no-op тела
 *    помощников, замена Proxy на обычный `assert`, снятие проверок пустой
 *    линии и основных ассертов `it` краснят прогон: проводка удержана
 *    позитивами-мета `GUARD_POSITIVE_CHECKS` по собственному тексту файла
 *    (`positiveCheckViolations`, фикстуры `POSITIVE_SELF_CHECK_CASES`) с
 *    взаимным якорем в первом и последнем `it`.
 *
 * ## Что НЕ удерживает (границы)
 *
 * - Серверный исходник проверяется статически: декларация
 *   `HIERARCHY_MODE_OPERANDS` и импорт `FILTER_AST_HIERARCHY_OPERANDS` из
 *   `@etn/shared`. Реальный разбор формы сервера (`parseFilterAst`) этим
 *   сторожем не исполняется; изменение поведения парсера (например, лишнее
 *   условие отказа вне списка) — не дрейф состава и проверяется серверными
 *   тестами.
 * - Базовые линии кейсов и позитивов: одновременное удаление кейса из таблицы
 *   и строки из её линии имён (`*_CASE_NAMES`), как и записи из
 *   `GUARD_POSITIVE_CHECKS` и строки `GUARD_POSITIVE_BASELINE`, краснит якорь
 *   скелета и тексты `it`. Канон удержан дополнительно: удаление записи из
 *   `HIERARCHY_OPERANDS_CANON` вместе со строкой
 *   `HIERARCHY_OPERANDS_CANON_BASELINE` краснит сторож, так как канон
 *   дополнительно сверяется с `FILTER_AST_HIERARCHY_OPERANDS` из shared.
 * - Сторож потребителей и профилей `link_types` — отдельный
 *   `server/tests/guard-filter-hierarchy-consumers.test.ts` (задача
 *   `7f86f4b0`): здесь только состав операндов, его не дублируем и не
 *   трогаем.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test` (и корневой
 * `npm test`).
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  FILTER_AST_ENTITY_KINDS,
  FILTER_AST_HIERARCHY_OPERANDS,
  FILTER_AST_OPERATORS,
  filterAstHierarchyModeApplies,
  type FilterAstEntityKind,
  type FilterAstOperator,
} from '@etn/shared';

import { stripSourceComments, selfSourceAnchorHash, selfSourceAnchorsViolations, selfSourceSkeletonHash, selfSourceSkeletonViolations } from './guard-helpers.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_FILTER_AST = path.join(REPO_ROOT, 'server', 'src', 'domain', 'filter-ast.ts');
const SHARED_OPERAND_NAME = 'FILTER_AST_HIERARCHY_OPERANDS';
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-filter-hierarchy-operands-parity.test.ts');

/**
 * Счётчик выполненных проверок (образец — `guard-client-ipc-live-routes.test.ts`).
 * Снятый ассерт в цикле самопроверки при живом имени кейса не двигает
 * счётчик — тест обязан покраснеть.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

/**
 * Нарушения проверки «кейс самопроверки выполнил ровно одну проверку».
 * Чистая функция: фикстурные кейсы `COUNTER_CASES` держат ноль, одну и две
 * проверки, а `assertCasePerformed` вызывает её из тела.
 */
export function casePerformedViolations(label: string, performed: number): string[] {
  if (performed === 1) return [];
  return [
    `${label}: кейс самопроверки выполнил проверок ${performed}, ожидалась ровно 1 (ассерт снят или продублирован?)`,
  ];
}

/**
 * Нарушения проверки «таблица выполнила ожидаемое число проверок». Чистая
 * функция: фикстурные кейсы `COUNTER_CASES` держат совпадение и расхождение.
 */
export function tableChecksViolations(
  table: string,
  performed: number,
  expected: number,
): string[] {
  if (performed === expected) return [];
  return [`${table}: выполнено проверок ${performed}, ожидалось ${expected}`];
}

/**
 * Кейс самопроверки обязан выполнить ровно одну проверку: если ассерт ветки
 * заменён на `void`/пустой блок, счётчик не сдвинулся — красный.
 */
function assertCasePerformed(before: number, label: string): void {
  const violations = casePerformedViolations(label, selfCheckAssertions - before);
  nodeAssert.deepEqual(violations, [], violations.join('\n'));
}

/** Таблица самопроверки обязана выполнить ожидаемое число проверок. */
function assertTableChecks(performed: number, expected: number, table: string): void {
  const violations = tableChecksViolations(table, performed, expected);
  nodeAssert.deepEqual(violations, [], violations.join('\n'));
}

/**
 * Двусторонняя сверка «таблица кейсов ↔ линия имён»: пустая линия, строка
 * линии без кейса и кейс без строки линии — нарушение. Чистая функция;
 * фикстурные кейсы `CASE_LINE_CASES` держат пустую линию и обе стороны.
 */
export function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Позитив-мета: шаблон обязан встречаться в тексте сторожа ожидаемое число раз. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  expected: number;
  reason: string;
}

/**
 * Нарушения позитивов-мета по переданному тексту файла сторожа. Чистая
 * функция; фикстурные кейсы `POSITIVE_SELF_CHECK_CASES` держат «найдено,
 * не найдено, лишнее совпадение».
 */
export function positiveCheckViolations(
  checks: readonly PositiveCheck[],
  source: string,
): string[] {
  const violations: string[] = [];
  for (const check of checks) {
    const global = new RegExp(check.pattern.source, `${check.pattern.flags.replace(/g/g, '')}g`);
    const matches = [...source.matchAll(global)].length;
    if (matches !== check.expected) {
      violations.push(
        `${check.name}: ${check.reason} (совпадений ${matches}, ожидалось ${check.expected})`,
      );
    }
  }
  return violations;
}

/** Канон состава операндов иерархии (требование ad129d4c, ADR 421dc47d). */
export const HIERARCHY_OPERANDS_CANON = [
  'id',
  'parents',
  'children',
  'property',
  'targets',
  'owner',
] as const;

/**
 * Базовая линия канона: полный список, который нельзя сокращать. Снятие
 * записи из канона с возвратом/удалением операнда в shared краснит сторож;
 * новый операнд добавляется в обе линии одним изменением.
 */
export const HIERARCHY_OPERANDS_CANON_BASELINE = [
  'id',
  'parents',
  'children',
  'property',
  'targets',
  'owner',
] as const;

/** Форма серверной декларации `HIERARCHY_MODE_OPERANDS`. */
export type ServerOperandsDecl =
  | { kind: 'reference'; name: string }
  | { kind: 'literal'; operands: string[] }
  | { kind: 'missing' }
  | { kind: 'unsupported'; expression: string };

/** Результат статического разбора серверного исходника. */
export interface ServerDeclarationAnalysis {
  decl: ServerOperandsDecl;
  sharedImports: string[];
}

/** Разбор списка строковых литералов вида `['id', 'owner']`. */
function parseStringList(expression: string): string[] | null {
  const trimmed = expression.trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1);
  const operands: string[] = [];
  const literal = /(['"])([^'"]*)\1/g;
  let match: RegExpExecArray | null;
  while ((match = literal.exec(inner)) !== null) {
    operands.push(match[2] ?? '');
  }
  const leftovers = inner.replace(/(['"])([^'"]*)\1/g, '').replace(/[,\s]/g, '');
  if (leftovers !== '') return null;
  return operands;
}

/**
 * Извлечь форму декларации `const HIERARCHY_MODE_OPERANDS … = new Set(…)` из
 * исходника (комментарии вычитаются). Чистая функция для самопроверки.
 */
export function parseServerHierarchyOperands(source: string): ServerOperandsDecl {
  const clean = stripSourceComments(source);
  const declaration =
    /const\s+HIERARCHY_MODE_OPERANDS\b[^=]*=\s*new\s+Set\s*(?:<[^>]*>)?\s*\(\s*([\s\S]*?)\s*\)\s*;/.exec(
      clean,
    );
  if (declaration === null) return { kind: 'missing' };
  const expression = (declaration[1] ?? '').trim().replace(/,\s*$/, '');
  if (/^[A-Za-z_$][\w$]*$/.test(expression)) {
    return { kind: 'reference', name: expression };
  }
  const operands = parseStringList(expression);
  if (operands === null) return { kind: 'unsupported', expression };
  return { kind: 'literal', operands };
}

/**
 * Имена значений, импортированных из `@etn/shared` (type-only импорты
 * пропускаются; алиас учитывается по локальному имени).
 */
export function extractSharedImportNames(source: string): string[] {
  const clean = stripSourceComments(source);
  const names = new Set<string>();
  const importPattern = /import\s+(type\s+)?\{([\s\S]*?)\}\s+from\s+['"]@etn\/shared['"]\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = importPattern.exec(clean)) !== null) {
    if (match[1] !== undefined) continue;
    for (const raw of (match[2] ?? '').split(',')) {
      const entry = raw.trim();
      if (entry === '' || /^type\s+/.test(entry)) continue;
      const parts = entry.split(/\s+as\s+/);
      const local = (parts[parts.length - 1] ?? '').trim();
      if (local !== '') names.add(local);
    }
  }
  return [...names].sort();
}

/** Статический разбор серверного исходника: декларация + импорты shared. */
export function analyzeServerHierarchySource(source: string): ServerDeclarationAnalysis {
  return {
    decl: parseServerHierarchyOperands(source),
    sharedImports: extractSharedImportNames(source),
  };
}

/** Проверка реестра канона: базовая линия и канон совпадают, обе непусты. */
export function registryViolations(
  baseline: readonly string[],
  canon: readonly string[],
): string[] {
  const problems: string[] = [];
  if (baseline.length === 0) {
    problems.push('HIERARCHY_OPERANDS_CANON_BASELINE пуст — реестр канона не удержан');
  }
  if (canon.length === 0) {
    problems.push('HIERARCHY_OPERANDS_CANON пуст — паритет операндов не удержан');
  }
  const baselineSet = new Set(baseline);
  const canonSet = new Set(canon);
  for (const entry of baseline) {
    if (!canonSet.has(entry)) problems.push(`из HIERARCHY_OPERANDS_CANON снята запись: ${entry}`);
  }
  for (const entry of canon) {
    if (!baselineSet.has(entry)) {
      problems.push(`HIERARCHY_OPERANDS_CANON содержит запись без базовой линии: ${entry}`);
    }
  }
  return problems;
}

/**
 * Паритет: shared `FILTER_AST_HIERARCHY_OPERANDS` = канон, серверная
 * декларация — ссылка на импортированный из `@etn/shared` символ (не
 * локальный литерал). Нарушения перечисляются списком; пустой список — чисто.
 */
export function hierarchyOperandParityViolations(
  sharedOperands: readonly string[],
  canon: readonly string[],
  analysis: ServerDeclarationAnalysis,
): string[] {
  const problems: string[] = [];
  if (sharedOperands.length === 0) {
    problems.push('FILTER_AST_HIERARCHY_OPERANDS пуст — паритет операндов не удержан');
  }
  if (canon.length === 0) {
    problems.push('HIERARCHY_OPERANDS_CANON пуст — паритет операндов не удержан');
  }
  const sharedSet = new Set(sharedOperands);
  const canonSet = new Set(canon);
  for (const operand of canonSet) {
    if (!sharedSet.has(operand)) {
      problems.push(`в FILTER_AST_HIERARCHY_OPERANDS нет операнда канона: ${operand}`);
    }
  }
  for (const operand of sharedSet) {
    if (!canonSet.has(operand)) {
      problems.push(`FILTER_AST_HIERARCHY_OPERANDS содержит операнд вне канона: ${operand}`);
    }
  }
  const { decl, sharedImports } = analysis;
  if (decl.kind === 'missing') {
    problems.push('сервер: не найдена декларация HIERARCHY_MODE_OPERANDS');
  } else if (decl.kind === 'unsupported') {
    problems.push(`сервер: неподдерживаемая форма HIERARCHY_MODE_OPERANDS: ${decl.expression}`);
  } else if (decl.kind === 'literal') {
    problems.push(
      'сервер: HIERARCHY_MODE_OPERANDS задан литералом — обязан импортировать FILTER_AST_HIERARCHY_OPERANDS из @etn/shared',
    );
    const serverSet = new Set(decl.operands);
    for (const operand of sharedSet) {
      if (!serverSet.has(operand)) problems.push(`сервер: в списке нет операнда shared: ${operand}`);
    }
    for (const operand of serverSet) {
      if (!sharedSet.has(operand)) problems.push(`сервер: лишний операнд вне shared: ${operand}`);
    }
  } else if (decl.name !== SHARED_OPERAND_NAME) {
    problems.push(
      `сервер: HIERARCHY_MODE_OPERANDS строится из ${decl.name}, а не из ${SHARED_OPERAND_NAME}`,
    );
  } else if (!sharedImports.includes(SHARED_OPERAND_NAME)) {
    problems.push(`сервер: ${SHARED_OPERAND_NAME} не импортирован из @etn/shared`);
  }
  return problems;
}

/**
 * Поведение клиентской точки правды `filterAstHierarchyModeApplies`: для
 * каждого вида операнда и оператора истинно ровно тогда, когда оператор
 * иерархический и операнд входит в набор shared.
 */
export function applicabilityViolations(
  sharedOperands: readonly string[],
  allKinds: readonly string[],
  allOperators: readonly string[],
  applies: (kind: string, operator: string) => boolean,
): string[] {
  const problems: string[] = [];
  if (sharedOperands.length === 0) {
    problems.push('набор операндов пуст — применимость не проверить');
  }
  if (allKinds.length === 0) {
    problems.push('список видов операндов пуст — применимость не проверить');
  }
  if (allOperators.length === 0) {
    problems.push('список операторов пуст — применимость не проверить');
  }
  const hierarchyOperators = new Set(['in_hierarchy', 'not_in_hierarchy']);
  const operands = new Set(sharedOperands);
  for (const kind of allKinds) {
    for (const operator of allOperators) {
      const expected = hierarchyOperators.has(operator) && operands.has(kind);
      const actual = applies(kind, operator);
      if (actual !== expected) {
        problems.push(
          `${kind}/${operator}: filterAstHierarchyModeApplies=${String(actual)}, ожидалось ${String(expected)}`,
        );
      }
    }
  }
  return problems;
}

/** Кейс самопроверки разбора серверной декларации. */
interface ParseServerCase {
  name: string;
  source: string;
  expected: ServerOperandsDecl;
}

const PARSE_SERVER_CASES: readonly ParseServerCase[] = [
  {
    name: 'reference-from-shared',
    source: [
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';",
      "const HIERARCHY_MODE_OPERANDS: ReadonlySet<FilterAstEntity['kind']> = new Set(",
      '  FILTER_AST_HIERARCHY_OPERANDS,',
      ');',
    ].join('\n'),
    expected: { kind: 'reference', name: SHARED_OPERAND_NAME },
  },
  {
    name: 'literal-list',
    source: "const HIERARCHY_MODE_OPERANDS = new Set(['id', 'owner']);",
    expected: { kind: 'literal', operands: ['id', 'owner'] },
  },
  {
    name: 'missing',
    source: 'const OTHER = 1;',
    expected: { kind: 'missing' },
  },
  {
    name: 'commented-out-is-missing',
    source: "// const HIERARCHY_MODE_OPERANDS = new Set(['id']);",
    expected: { kind: 'missing' },
  },
  {
    name: 'unsupported-expression',
    source: 'const HIERARCHY_MODE_OPERANDS = new Set([...BASE]);',
    expected: { kind: 'unsupported', expression: '[...BASE]' },
  },
];

const PARSE_SERVER_CASE_NAMES = [
  'reference-from-shared',
  'literal-list',
  'missing',
  'commented-out-is-missing',
  'unsupported-expression',
] as const;

/** Кейс самопроверки импортов из `@etn/shared`. */
interface ImportCase {
  name: string;
  source: string;
  expected: string[];
}

const IMPORT_CASES: readonly ImportCase[] = [
  {
    name: 'mixed-value-and-type',
    source: "import { FILTER_AST_HIERARCHY_OPERANDS, type FilterAst } from '@etn/shared';",
    expected: [SHARED_OPERAND_NAME],
  },
  {
    name: 'type-only-ignored',
    source: "import type { FilterAst } from '@etn/shared';",
    expected: [],
  },
  {
    name: 'alias-keeps-local-name',
    source: "import { FILTER_AST_HIERARCHY_OPERANDS as OPS } from '@etn/shared';",
    expected: ['OPS'],
  },
  {
    name: 'other-module-ignored',
    source: "import { FILTER_AST_HIERARCHY_OPERANDS } from './local.js';",
    expected: [],
  },
];

const IMPORT_CASE_NAMES = [
  'mixed-value-and-type',
  'type-only-ignored',
  'alias-keeps-local-name',
  'other-module-ignored',
] as const;

/** Кейс самопроверки паритета: вход и ожидание «красный/чисто». */
interface ParityCase {
  name: string;
  sharedOperands: readonly string[];
  canon: readonly string[];
  source: string;
  red: boolean;
}

const PARITY_CASES: readonly ParityCase[] = [
  {
    name: 'clean-reference',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);",
    red: false,
  },
  {
    name: 'empty-shared',
    sharedOperands: [],
    canon: HIERARCHY_OPERANDS_CANON,
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);",
    red: true,
  },
  {
    name: 'empty-canon',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: [],
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);",
    red: true,
  },
  {
    name: 'shared-lost-operand',
    sharedOperands: HIERARCHY_OPERANDS_CANON.filter((operand) => operand !== 'owner'),
    canon: HIERARCHY_OPERANDS_CANON,
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);",
    red: true,
  },
  {
    name: 'shared-extra-operand',
    sharedOperands: [...HIERARCHY_OPERANDS_CANON, 'type'],
    canon: HIERARCHY_OPERANDS_CANON,
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);",
    red: true,
  },
  {
    name: 'server-local-literal',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source: "const HIERARCHY_MODE_OPERANDS = new Set(['id', 'parents', 'children', 'property', 'targets', 'owner']);",
    red: true,
  },
  {
    name: 'server-literal-drift',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source: "const HIERARCHY_MODE_OPERANDS = new Set(['id', 'type']);",
    red: true,
  },
  {
    name: 'server-reference-not-imported',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source: 'const HIERARCHY_MODE_OPERANDS = new Set(FILTER_AST_HIERARCHY_OPERANDS);',
    red: true,
  },
  {
    name: 'server-other-reference',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source:
      "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';\nconst HIERARCHY_MODE_OPERANDS = new Set(OTHER_OPERANDS);",
    red: true,
  },
  {
    name: 'server-declaration-missing',
    sharedOperands: HIERARCHY_OPERANDS_CANON,
    canon: HIERARCHY_OPERANDS_CANON,
    source: "import { FILTER_AST_HIERARCHY_OPERANDS } from '@etn/shared';",
    red: true,
  },
];

const PARITY_CASE_NAMES = [
  'clean-reference',
  'empty-shared',
  'empty-canon',
  'shared-lost-operand',
  'shared-extra-operand',
  'server-local-literal',
  'server-literal-drift',
  'server-reference-not-imported',
  'server-other-reference',
  'server-declaration-missing',
] as const;

/** Кейс самопроверки поведения клиентской применимости. */
interface ApplicabilityCase {
  name: string;
  sharedOperands: readonly string[];
  kinds: readonly string[];
  operators: readonly string[];
  truePairs: readonly string[];
  red: boolean;
}

const APPLICABILITY_CASES: readonly ApplicabilityCase[] = [
  {
    name: 'clean',
    sharedOperands: ['parents'],
    kinds: ['parents', 'type'],
    operators: ['in_hierarchy', 'not_in_hierarchy', 'eq'],
    truePairs: ['parents:in_hierarchy', 'parents:not_in_hierarchy'],
    red: false,
  },
  {
    name: 'missing-true',
    sharedOperands: ['parents', 'owner'],
    kinds: ['parents', 'owner'],
    operators: ['in_hierarchy'],
    truePairs: ['parents:in_hierarchy'],
    red: true,
  },
  {
    name: 'extra-true',
    sharedOperands: ['parents'],
    kinds: ['parents', 'type'],
    operators: ['in_hierarchy', 'not_in_hierarchy'],
    truePairs: ['parents:in_hierarchy', 'parents:not_in_hierarchy', 'type:in_hierarchy'],
    red: true,
  },
  {
    name: 'non-hierarchy-operator-true',
    sharedOperands: ['parents'],
    kinds: ['parents'],
    operators: ['in_hierarchy', 'eq'],
    truePairs: ['parents:in_hierarchy', 'parents:eq'],
    red: true,
  },
  {
    name: 'empty-shared',
    sharedOperands: [],
    kinds: ['parents'],
    operators: ['in_hierarchy'],
    truePairs: [],
    red: true,
  },
  {
    name: 'empty-kinds',
    sharedOperands: ['parents'],
    kinds: [],
    operators: ['in_hierarchy'],
    truePairs: [],
    red: true,
  },
  {
    name: 'empty-operators',
    sharedOperands: ['parents'],
    kinds: ['parents'],
    operators: [],
    truePairs: [],
    red: true,
  },
];

const APPLICABILITY_CASE_NAMES = [
  'clean',
  'missing-true',
  'extra-true',
  'non-hierarchy-operator-true',
  'empty-shared',
  'empty-kinds',
  'empty-operators',
] as const;

/** Кейс реестра канона: базовая линия и канон. */
interface RegistryCase {
  name: string;
  baseline: readonly string[];
  canon: readonly string[];
  red: boolean;
}

const REGISTRY_CASES: readonly RegistryCase[] = [
  {
    name: 'coherent-registry',
    baseline: HIERARCHY_OPERANDS_CANON_BASELINE,
    canon: HIERARCHY_OPERANDS_CANON,
    red: false,
  },
  { name: 'empty-baseline', baseline: [], canon: HIERARCHY_OPERANDS_CANON, red: true },
  { name: 'empty-canon', baseline: HIERARCHY_OPERANDS_CANON_BASELINE, canon: [], red: true },
  {
    name: 'missing-entry',
    baseline: HIERARCHY_OPERANDS_CANON_BASELINE,
    canon: HIERARCHY_OPERANDS_CANON.filter((operand) => operand !== 'owner'),
    red: true,
  },
  {
    name: 'extra-entry',
    baseline: HIERARCHY_OPERANDS_CANON_BASELINE,
    canon: [...HIERARCHY_OPERANDS_CANON, 'type'],
    red: true,
  },
];

const REGISTRY_CASE_NAMES = [
  'coherent-registry',
  'empty-baseline',
  'empty-canon',
  'missing-entry',
  'extra-entry',
] as const;

/** Кейс самопроверки двусторонней сверки «таблица ↔ линия имён». */
interface CaseLineCase {
  name: string;
  lineName: string;
  line: readonly string[];
  cases: readonly { name: string }[];
  red: boolean;
}

const CASE_LINE_CASES: readonly CaseLineCase[] = [
  {
    name: 'линия кейсов: пустая линия — красный',
    lineName: 'fixtureLine',
    line: [],
    cases: [{ name: 'fixture-a' }],
    red: true,
  },
  {
    name: 'линия кейсов: пустая линия без кейсов — красный',
    lineName: 'fixtureLine',
    line: [],
    cases: [],
    red: true,
  },
  {
    name: 'линия кейсов: строка линии без кейса — красный',
    lineName: 'fixtureLine',
    line: ['fixture-a', 'fixture-b'],
    cases: [{ name: 'fixture-a' }],
    red: true,
  },
  {
    name: 'линия кейсов: кейс без строки линии — красный',
    lineName: 'fixtureLine',
    line: ['fixture-a'],
    cases: [{ name: 'fixture-a' }, { name: 'fixture-b' }],
    red: true,
  },
  {
    name: 'линия кейсов: согласована — чисто',
    lineName: 'fixtureLine',
    line: ['fixture-a'],
    cases: [{ name: 'fixture-a' }],
    red: false,
  },
];

const CASE_LINE_CASE_NAMES = [
  'линия кейсов: пустая линия — красный',
  'линия кейсов: пустая линия без кейсов — красный',
  'линия кейсов: строка линии без кейса — красный',
  'линия кейсов: кейс без строки линии — красный',
  'линия кейсов: согласована — чисто',
] as const;

/** Кейс самопроверки счётчика выполненных проверок. */
interface CounterCase {
  name: string;
  evaluate: () => string[];
  red: boolean;
}

const COUNTER_CASES: readonly CounterCase[] = [
  {
    name: 'счётчик кейса: ноль проверок — красный',
    evaluate: () => casePerformedViolations('fixture-case', 0),
    red: true,
  },
  {
    name: 'счётчик кейса: две проверки — красный',
    evaluate: () => casePerformedViolations('fixture-case', 2),
    red: true,
  },
  {
    name: 'счётчик кейса: ровно одна проверка — чисто',
    evaluate: () => casePerformedViolations('fixture-case', 1),
    red: false,
  },
  {
    name: 'счётчик таблицы: ожидаемое число не совпало — красный',
    evaluate: () => tableChecksViolations('fixture-table', 1, 2),
    red: true,
  },
  {
    name: 'счётчик таблицы: выполнено больше ожидаемого — красный',
    evaluate: () => tableChecksViolations('fixture-table', 3, 2),
    red: true,
  },
  {
    name: 'счётчик таблицы: число совпало — чисто',
    evaluate: () => tableChecksViolations('fixture-table', 2, 2),
    red: false,
  },
];

const COUNTER_CASE_NAMES = [
  'счётчик кейса: ноль проверок — красный',
  'счётчик кейса: две проверки — красный',
  'счётчик кейса: ровно одна проверка — чисто',
  'счётчик таблицы: ожидаемое число не совпало — красный',
  'счётчик таблицы: выполнено больше ожидаемого — красный',
  'счётчик таблицы: число совпало — чисто',
] as const;

/** Позитив-мета для фикстуры positiveCheckViolations. */
const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  expected: 1,
  reason: 'шаблон не найден',
};

/** Кейс самопроверки позитивов-мета. */
interface PositiveSelfCheckCase {
  name: string;
  checks: readonly PositiveCheck[];
  source: string;
  red: boolean;
}

const POSITIVE_SELF_CHECK_CASES: readonly PositiveSelfCheckCase[] = [
  {
    name: 'позитив-мета: шаблон найден нужное число раз — чисто',
    checks: [POSITIVE_FIXTURE_CHECK],
    source: 'needle',
    red: false,
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    checks: [POSITIVE_FIXTURE_CHECK],
    source: 'other',
    red: true,
  },
  {
    name: 'позитив-мета: шаблон встречается лишний раз — красный',
    checks: [POSITIVE_FIXTURE_CHECK],
    source: 'needle needle',
    red: true,
  },
];

const POSITIVE_SELF_CHECK_CASE_NAMES = [
  'позитив-мета: шаблон найден нужное число раз — чисто',
  'позитив-мета: шаблон не найден — красный',
  'позитив-мета: шаблон встречается лишний раз — красный',
] as const;

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE` с ожидаемым числом совпадений. Снятие счётчика, Proxy,
 * вызова помощника, проверки линии или основного ассерта краснит прогон;
 * первый и последний `it` взаимно привязаны к этому списку.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    expected: 1,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    expected: 1,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    expected: 1,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'assertCasePerformed: тело вызывает чистую функцию и проверяет',
    pattern:
      /function assertCasePerformed\(before: number, label: string\): void \{\s*const violations = casePerformedViolations\(label, selfCheckAssertions - before\);\s*nodeAssert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);\s*\}/,
    expected: 1,
    reason: 'тело assertCasePerformed перестало проверять число выполненных проверок',
  },
  {
    name: 'assertTableChecks: тело вызывает чистую функцию и проверяет',
    pattern:
      /function assertTableChecks\(performed: number, expected: number, table: string\): void \{\s*const violations = tableChecksViolations\(table, performed, expected\);\s*nodeAssert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);\s*\}/,
    expected: 1,
    reason: 'тело assertTableChecks перестало проверять число проверок таблицы',
  },
  {
    name: 'assertCasePerformed: вызовы в циклах таблиц (8)',
    pattern: /^[ \t]*assertCasePerformed\(caseBefore, testCase\.name\);/gm,
    expected: 8,
    reason: 'вызов assertCasePerformed в цикле таблицы снят или изменён',
  },
  {
    name: 'assertCasePerformed: вызовы в основных it (4)',
    pattern: /^[ \t]*assertCasePerformed\(before, '/gm,
    expected: 4,
    reason: 'вызов assertCasePerformed в основном it снят или изменён',
  },
  {
    name: 'assertTableChecks: вызовы в таблицах (20)',
    pattern: /^[ \t]*assertTableChecks\(/gm,
    expected: 20,
    reason: 'вызов assertTableChecks в таблице снят или изменён',
  },
  {
    name: 'caseLineViolations: сверка линии перед каждой таблицей (8)',
    pattern: /assert\.deepEqual\(\s*caseLineViolations\(\s*'[A-Z_]+_CASE_NAMES',/g,
    expected: 8,
    reason: 'сверка таблицы с линией имён или проверка пустой линии снята',
  },
  {
    name: 'основной it 1: канон равен базовой линии',
    pattern:
      /assert\.deepEqual\(\s*registryViolations\(HIERARCHY_OPERANDS_CANON_BASELINE, HIERARCHY_OPERANDS_CANON\),/,
    expected: 1,
    reason: 'ассерт реестра канона снят или изменён',
  },
  {
    name: 'основной it 2: shared равен канону',
    pattern: /assert\.deepEqual\(\s*\[\.\.\.FILTER_AST_HIERARCHY_OPERANDS\]\.sort\(\),/,
    expected: 1,
    reason: 'ассерт паритета shared и канона снят или изменён',
  },
  {
    name: 'основной it 3: клиентская применимость проверена',
    pattern: /assert\.deepEqual\(\s*applicabilityViolations\(\s*FILTER_AST_HIERARCHY_OPERANDS,/,
    expected: 1,
    reason: 'ассерт клиентской применимости снят или изменён',
  },
  {
    name: 'основной it 4: серверный паритет проверен',
    pattern: /assert\.deepEqual\(\s*problems,\s*\[\],\s*`серверный HIERARCHY_MODE_OPERANDS/,
    expected: 1,
    reason: 'ассерт серверного паритета снят или изменён',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);/,
    expected: 1,
    reason: 'якорная сверка позитивов-мета в первом it снята или изменена',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    expected: 1,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
];

const GUARD_POSITIVE_BASELINE = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'assertCasePerformed: тело вызывает чистую функцию и проверяет',
  'assertTableChecks: тело вызывает чистую функцию и проверяет',
  'assertCasePerformed: вызовы в циклах таблиц (8)',
  'assertCasePerformed: вызовы в основных it (4)',
  'assertTableChecks: вызовы в таблицах (20)',
  'caseLineViolations: сверка линии перед каждой таблицей (8)',
  'основной it 1: канон равен базовой линии',
  'основной it 2: shared равен канону',
  'основной it 3: клиентская применимость проверена',
  'основной it 4: серверный паритет проверен',
  'позитивы сторожа: якорь в первом it на месте',
  'позитивы сторожа: it удерживается',
];

describe('сторож: паритет состава операндов иерархии клиент↔сервер (a4a7f137)', () => {
  it('линии включения и позитивы-мета: якорь', () => {
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
  });

  it('канон состава операндов иерархии совпадает с базовой линией', () => {
    const before = selfCheckAssertions;
    assert.deepEqual(
      registryViolations(HIERARCHY_OPERANDS_CANON_BASELINE, HIERARCHY_OPERANDS_CANON),
      [],
      'канон и его базовая линия разошлись',
    );
    assertCasePerformed(before, 'канон состава операндов иерархии');
  });

  it('shared FILTER_AST_HIERARCHY_OPERANDS совпадает с каноном', () => {
    const before = selfCheckAssertions;
    assert.deepEqual(
      [...FILTER_AST_HIERARCHY_OPERANDS].sort(),
      [...HIERARCHY_OPERANDS_CANON].sort(),
      'FILTER_AST_HIERARCHY_OPERANDS разошёлся с каноном ad129d4c',
    );
    assertCasePerformed(before, 'shared FILTER_AST_HIERARCHY_OPERANDS');
  });

  it('клиентская применимость режима иерархии совпадает с составом shared', () => {
    const before = selfCheckAssertions;
    assert.deepEqual(
      applicabilityViolations(
        FILTER_AST_HIERARCHY_OPERANDS,
        FILTER_AST_ENTITY_KINDS,
        FILTER_AST_OPERATORS,
        (kind, operator) =>
          filterAstHierarchyModeApplies(kind as FilterAstEntityKind, operator as FilterAstOperator),
      ),
      [],
      'клиентская применимость режима разошлась с составом FILTER_AST_HIERARCHY_OPERANDS',
    );
    assertCasePerformed(before, 'клиентская применимость режима иерархии');
  });

  it('сервер строит HIERARCHY_MODE_OPERANDS из импорта shared, не локальной копией', () => {
    const before = selfCheckAssertions;
    const source = fs.readFileSync(SERVER_FILTER_AST, 'utf8');
    const problems = hierarchyOperandParityViolations(
      FILTER_AST_HIERARCHY_OPERANDS,
      HIERARCHY_OPERANDS_CANON,
      analyzeServerHierarchySource(source),
    );
    assert.deepEqual(
      problems,
      [],
      `серверный HIERARCHY_MODE_OPERANDS разошёлся с shared FILTER_AST_HIERARCHY_OPERANDS:\n${problems.join('\n')}`,
    );
    assertCasePerformed(before, 'серверный HIERARCHY_MODE_OPERANDS');
  });

  it('самопроверка parseServerHierarchyOperands: таблица разбора', () => {
    assert.deepEqual(
      caseLineViolations('PARSE_SERVER_CASE_NAMES', PARSE_SERVER_CASE_NAMES, PARSE_SERVER_CASES),
      [],
      'таблица PARSE_SERVER_CASES разошлась с линией имён PARSE_SERVER_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    for (const testCase of PARSE_SERVER_CASES) {
      const caseBefore = selfCheckAssertions;
      assert.deepEqual(
        parseServerHierarchyOperands(testCase.source),
        testCase.expected,
        `${testCase.name}: разбор серверной декларации`,
      );
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      PARSE_SERVER_CASE_NAMES.length,
      'PARSE_SERVER_CASES',
    );
  });

  it('самопроверка extractSharedImportNames: таблица импортов', () => {
    assert.deepEqual(
      caseLineViolations('IMPORT_CASE_NAMES', IMPORT_CASE_NAMES, IMPORT_CASES),
      [],
      'таблица IMPORT_CASES разошлась с линией имён IMPORT_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    for (const testCase of IMPORT_CASES) {
      const caseBefore = selfCheckAssertions;
      assert.deepEqual(
        extractSharedImportNames(testCase.source),
        [...testCase.expected].sort(),
        `${testCase.name}: разбор импортов @etn/shared`,
      );
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      IMPORT_CASE_NAMES.length,
      'IMPORT_CASES',
    );
  });

  it('самопроверка hierarchyOperandParityViolations: чистые и красные кейсы', () => {
    assert.deepEqual(
      caseLineViolations('PARITY_CASE_NAMES', PARITY_CASE_NAMES, PARITY_CASES),
      [],
      'таблица PARITY_CASES разошлась с линией имён PARITY_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of PARITY_CASES) {
      const problems = hierarchyOperandParityViolations(
        testCase.sharedOperands,
        testCase.canon,
        analyzeServerHierarchySource(testCase.source),
      );
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(
          problems,
          [],
          `${testCase.name}: нарушение паритета обязано краснить сторож`,
        );
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованный вход должен быть чистым`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      PARITY_CASE_NAMES.length,
      'PARITY_CASES',
    );
    const redCases = PARITY_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'PARITY_CASES (красная ветка)');
    assertTableChecks(cleanPerformed, PARITY_CASES.length - redCases, 'PARITY_CASES (зелёная ветка)');
  });

  it('самопроверка applicabilityViolations: чистые и красные кейсы', () => {
    assert.deepEqual(
      caseLineViolations('APPLICABILITY_CASE_NAMES', APPLICABILITY_CASE_NAMES, APPLICABILITY_CASES),
      [],
      'таблица APPLICABILITY_CASES разошлась с линией имён APPLICABILITY_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of APPLICABILITY_CASES) {
      const applies = (kind: string, operator: string): boolean =>
        testCase.truePairs.includes(`${kind}:${operator}`);
      const problems = applicabilityViolations(
        testCase.sharedOperands,
        testCase.kinds,
        testCase.operators,
        applies,
      );
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(
          problems,
          [],
          `${testCase.name}: расхождение применимости обязано краснить сторож`,
        );
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованная применимость чиста`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      APPLICABILITY_CASE_NAMES.length,
      'APPLICABILITY_CASES',
    );
    const redCases = APPLICABILITY_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'APPLICABILITY_CASES (красная ветка)');
    assertTableChecks(
      cleanPerformed,
      APPLICABILITY_CASES.length - redCases,
      'APPLICABILITY_CASES (зелёная ветка)',
    );
  });

  it('самопроверка registryViolations: реестр канона удержан мутациями', () => {
    assert.deepEqual(
      caseLineViolations('REGISTRY_CASE_NAMES', REGISTRY_CASE_NAMES, REGISTRY_CASES),
      [],
      'таблица REGISTRY_CASES разошлась с линией имён REGISTRY_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of REGISTRY_CASES) {
      const problems = registryViolations(testCase.baseline, testCase.canon);
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(problems, [], `${testCase.name}: нарушение реестра обязано краснить`);
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованный реестр чист`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      REGISTRY_CASE_NAMES.length,
      'REGISTRY_CASES',
    );
    const redCases = REGISTRY_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'REGISTRY_CASES (красная ветка)');
    assertTableChecks(cleanPerformed, REGISTRY_CASES.length - redCases, 'REGISTRY_CASES (зелёная ветка)');
  });

  it('самопроверка caseLineViolations: пустая линия и обе стороны сверки', () => {
    assert.deepEqual(
      caseLineViolations('CASE_LINE_CASE_NAMES', CASE_LINE_CASE_NAMES, CASE_LINE_CASES),
      [],
      'таблица CASE_LINE_CASES разошлась с линией имён CASE_LINE_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of CASE_LINE_CASES) {
      const problems = caseLineViolations(testCase.lineName, testCase.line, testCase.cases);
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(problems, [], `${testCase.name}: нарушение линии обязано краснить`);
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованная линия чиста`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      CASE_LINE_CASE_NAMES.length,
      'CASE_LINE_CASES',
    );
    const redCases = CASE_LINE_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'CASE_LINE_CASES (красная ветка)');
    assertTableChecks(
      cleanPerformed,
      CASE_LINE_CASES.length - redCases,
      'CASE_LINE_CASES (зелёная ветка)',
    );
  });

  it('самопроверка счётчика проверок: ноль, две, ровно одна и число таблицы', () => {
    assert.deepEqual(
      caseLineViolations('COUNTER_CASE_NAMES', COUNTER_CASE_NAMES, COUNTER_CASES),
      [],
      'таблица COUNTER_CASES разошлась с линией имён COUNTER_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of COUNTER_CASES) {
      const problems = testCase.evaluate();
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(problems, [], `${testCase.name}: нарушение счётчика обязано краснить`);
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованный счётчик чист`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      COUNTER_CASE_NAMES.length,
      'COUNTER_CASES',
    );
    const redCases = COUNTER_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'COUNTER_CASES (красная ветка)');
    assertTableChecks(
      cleanPerformed,
      COUNTER_CASES.length - redCases,
      'COUNTER_CASES (зелёная ветка)',
    );
  });

  it('самопроверка positiveCheckViolations: найден, не найден, лишнее совпадение', () => {
    assert.deepEqual(
      caseLineViolations(
        'POSITIVE_SELF_CHECK_CASE_NAMES',
        POSITIVE_SELF_CHECK_CASE_NAMES,
        POSITIVE_SELF_CHECK_CASES,
      ),
      [],
      'таблица POSITIVE_SELF_CHECK_CASES разошлась с линией имён POSITIVE_SELF_CHECK_CASE_NAMES',
    );
    const checksBefore = selfCheckAssertions;
    let redPerformed = 0;
    let cleanPerformed = 0;
    for (const testCase of POSITIVE_SELF_CHECK_CASES) {
      const problems = positiveCheckViolations(testCase.checks, testCase.source);
      const caseBefore = selfCheckAssertions;
      if (testCase.red) {
        assert.notDeepEqual(
          problems,
          [],
          `${testCase.name}: нарушение позитив-мета обязано краснить`,
        );
        redPerformed += selfCheckAssertions - caseBefore;
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованные позитив-мета чисты`);
        cleanPerformed += selfCheckAssertions - caseBefore;
      }
      assertCasePerformed(caseBefore, testCase.name);
    }
    assertTableChecks(
      selfCheckAssertions - checksBefore,
      POSITIVE_SELF_CHECK_CASE_NAMES.length,
      'POSITIVE_SELF_CHECK_CASES',
    );
    const redCases = POSITIVE_SELF_CHECK_CASES.filter((testCase) => testCase.red).length;
    assertTableChecks(redPerformed, redCases, 'POSITIVE_SELF_CHECK_CASES (красная ветка)');
    assertTableChecks(
      cleanPerformed,
      POSITIVE_SELF_CHECK_CASES.length - redCases,
      'POSITIVE_SELF_CHECK_CASES (зелёная ветка)',
    );
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '06d165b28762cbf4';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения и позитивы-мета: якорь', hash: '66a56b80e7fdc4f7' },
  { name: 'канон состава операндов иерархии совпадает с базовой линией', hash: '9a007dda71e8b60a' },
  { name: 'shared FILTER_AST_HIERARCHY_OPERANDS совпадает с каноном', hash: '35c89eac94b600d1' },
  { name: 'клиентская применимость режима иерархии совпадает с составом shared', hash: '082e87cc453f24d6' },
  { name: 'сервер строит HIERARCHY_MODE_OPERANDS из импорта shared, не локальной копией', hash: '3b4c41826d18adfd' },
  { name: 'самопроверка parseServerHierarchyOperands: таблица разбора', hash: '72269cbf3810237b' },
  { name: 'самопроверка extractSharedImportNames: таблица импортов', hash: '929f3518a802cdfc' },
  { name: 'самопроверка hierarchyOperandParityViolations: чистые и красные кейсы', hash: 'fb64d0e22edd2cb6' },
  { name: 'самопроверка applicabilityViolations: чистые и красные кейсы', hash: 'bbe37e7eb92b313c' },
  { name: 'самопроверка registryViolations: реестр канона удержан мутациями', hash: '1cdca25e8dfa1110' },
  { name: 'самопроверка caseLineViolations: пустая линия и обе стороны сверки', hash: '8dca579e13b0aa6b' },
  { name: 'самопроверка счётчика проверок: ноль, две, ровно одна и число таблицы', hash: 'c6a64dadde46e83c' },
  { name: 'самопроверка positiveCheckViolations: найден, не найден, лишнее совпадение', hash: 'eba0b5370a3f3900' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '1a86b2fbee27c9ac' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
