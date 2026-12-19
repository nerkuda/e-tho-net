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
 *    быть чисто»; у каждой линии включения и базовой линии кейсов — проверка
 *    «линия пуста — красный» и сверка состава таблицы с базовой линией;
 *    реестр канона удержан парой `CANON`/`CANON_BASELINE`. Счётчик
 *    выполненных проверок (обёртка `assert` через Proxy) требует от каждой
 *    таблицы ожидаемое число проверок: снятый ассерт ветки при живом имени
 *    кейса краснит тест.
 *
 * ## Что НЕ удерживает (границы)
 *
 * - Серверный исходник проверяется статически: декларация
 *   `HIERARCHY_MODE_OPERANDS` и импорт `FILTER_AST_HIERARCHY_OPERANDS` из
 *   `@etn/shared`. Реальный разбор формы сервера (`parseFilterAst`) этим
 *   сторожем не исполняется; изменение поведения парсера (например, лишнее
 *   условие отказа вне списка) — не дрейф состава и проверяется серверными
 *   тестами.
 * - Граница базовых линий таблиц кейсов: одновременное удаление кейса из
 *   таблицы и соответствующей строки из её линии имён (`*_CASE_NAMES`)
 *   неотличимо от «так и было» — обе стороны данные одного файла. Канон
 *   этой границей не покрыт: удаление записи из `HIERARCHY_OPERANDS_CANON`
 *   вместе со строкой `HIERARCHY_OPERANDS_CANON_BASELINE` краснит сторож,
 *   так как канон дополнительно сверяется с `FILTER_AST_HIERARCHY_OPERANDS`
 *   из shared.
 * - Сторож потребителей и профилей `link_types` — отдельный
 *   `server/tests/guard-filter-hierarchy-consumers.test.ts` (задача
 *   `7f86f4b0`): здесь только состав операндов, его не дублируем и не
 *   трогаем.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test` (и корневой
 * `npm test`).
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  FILTER_AST_ENTITY_KINDS,
  FILTER_AST_HIERARCHY_OPERANDS,
  FILTER_AST_OPERATORS,
  filterAstHierarchyModeApplies,
  type FilterAstEntityKind,
  type FilterAstOperator,
} from '@etn/shared';

import { stripSourceComments } from './guard-helpers.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SERVER_FILTER_AST = path.join(REPO_ROOT, 'server', 'src', 'domain', 'filter-ast.ts');
const SHARED_OPERAND_NAME = 'FILTER_AST_HIERARCHY_OPERANDS';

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
 * Кейс самопроверки обязан выполнить ровно одну проверку: если ассерт ветки
 * заменён на `void`/пустой блок, счётчик не сдвинулся — красный.
 */
function assertCasePerformed(before: number, label: string): void {
  nodeAssert.equal(
    selfCheckAssertions - before,
    1,
    `${label}: кейс самопроверки не выполнил проверку (ассерт снят?)`,
  );
}

/** Таблица самопроверки обязана выполнить ожидаемое число проверок. */
function assertTableChecks(performed: number, expected: number, table: string): void {
  nodeAssert.equal(
    performed,
    expected,
    `${table}: выполнено проверок ${performed}, ожидалось ${expected}`,
  );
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

describe('сторож: паритет состава операндов иерархии клиент↔сервер (a4a7f137)', () => {
  it('канон состава операндов иерархии совпадает с базовой линией', () => {
    assert.deepEqual(
      registryViolations(HIERARCHY_OPERANDS_CANON_BASELINE, HIERARCHY_OPERANDS_CANON),
      [],
      'канон и его базовая линия разошлись',
    );
  });

  it('shared FILTER_AST_HIERARCHY_OPERANDS и клиентская применимость = канон', () => {
    assert.deepEqual(
      [...FILTER_AST_HIERARCHY_OPERANDS].sort(),
      [...HIERARCHY_OPERANDS_CANON].sort(),
      'FILTER_AST_HIERARCHY_OPERANDS разошёлся с каноном ad129d4c',
    );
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
  });

  it('сервер строит HIERARCHY_MODE_OPERANDS из импорта shared, не локальной копией', () => {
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
  });

  it('самопроверка parseServerHierarchyOperands: таблица разбора', () => {
    assert.deepEqual(
      PARSE_SERVER_CASES.map((testCase) => testCase.name),
      [...PARSE_SERVER_CASE_NAMES],
      'таблица PARSE_SERVER_CASES разошлась с базовой линией',
    );
    assert.ok(PARSE_SERVER_CASE_NAMES.length > 0, 'линия имён PARSE_SERVER_CASE_NAMES пуста');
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
      IMPORT_CASES.map((testCase) => testCase.name),
      [...IMPORT_CASE_NAMES],
      'таблица IMPORT_CASES разошлась с базовой линией',
    );
    assert.ok(IMPORT_CASE_NAMES.length > 0, 'линия имён IMPORT_CASE_NAMES пуста');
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
      PARITY_CASES.map((testCase) => testCase.name),
      [...PARITY_CASE_NAMES],
      'таблица PARITY_CASES разошлась с базовой линией',
    );
    assert.ok(PARITY_CASE_NAMES.length > 0, 'линия имён PARITY_CASE_NAMES пуста');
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
      APPLICABILITY_CASES.map((testCase) => testCase.name),
      [...APPLICABILITY_CASE_NAMES],
      'таблица APPLICABILITY_CASES разошлась с базовой линией',
    );
    assert.ok(APPLICABILITY_CASE_NAMES.length > 0, 'линия имён APPLICABILITY_CASE_NAMES пуста');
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
      REGISTRY_CASES.map((testCase) => testCase.name),
      [...REGISTRY_CASE_NAMES],
      'таблица REGISTRY_CASES разошлась с базовой линией',
    );
    assert.ok(REGISTRY_CASE_NAMES.length > 0, 'линия имён REGISTRY_CASE_NAMES пуста');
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
});
