/**
 * Сторож: текст внутренней ошибки не уходит на провод (ошибка d25cdc0b,
 * класс 64f01b78; образец — `guard-write-pool`/`guard-reader-pool` после
 * 9cf5a6b9 и линии включения по данным `guard-mcp-error-envelope`).
 *
 * Контракт (решение заказчика 16.12.2026 по 9cf5a6b9): `INTERNAL` на проводе —
 * общий понятный текст каталога кодов, без текста внутренней ошибки; текст
 * исключения (ОС, SQL, имена слоёв, стек) пишется только в журнал сервера;
 * машинные поля (`code`, `request_id`, `details`) сохраняются. Для MCP —
 * конверт `ETN error [INTERNAL]` с общим текстом, а не `Unexpected error:
 * <текст>` без кода.
 *
 * Сторож краснит:
 *   1. `new EtnError('INTERNAL', …)` с текстом исключения в аргументах после
 *      кода (`.message`, `String(err)`, тернарник `err instanceof Error`),
 *      в любом файле `server/src` — класс, а не два места. Разбор — AST:
 *      регулярка рвалась на `;` внутри шаблона (`failed; ${err.message}`);
 *   2. `Unexpected error` в `server/src` — снятый MCP-префикс, отдававший
 *      агенту сырой текст внутреннего сбоя.
 *
 * Граница правила: сообщение, собранное в переменной
 * (`const text = err.message; throw new EtnError('INTERNAL', text)`), AST не
 * видит — на нём правило опирается на ревью. AST не видит и комментариев:
 * упоминание конструкции в пояснении нарушения не считается.
 *
 * Самопроверка (процедура «Самопроверка сторожа», уроки 0c5e4522/e0604ba5).
 * Четыре линии включения по данным — `REQUIRED_FILES`, `FIXTURE_CASES`,
 * `POSITIVE_CHECKS`, `LINE_CHECK_CASES` — у каждой свой литеральный реестр:
 * снятие любой фикстуры, записи реестра, файла из обхода или позитивной
 * проверки краснит прогон. Sentinel-кейсы `LINE_CHECK_CASES` держат ветки
 * `lineViolations`/`positiveCheckViolations` и сами линии: имя кейса зашито
 * отдельно от линии и реестра. Одновременное удаление всех записей линии, её
 * реестра и sentinel-кейсов краснит якорь скелета и тексты `it`; от правки с
 * пересчётом хешей (граница 2) держит ревью.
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

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

import {
  assertGuardClean,
  collectViolations,
  listSourceFiles,
  type GuardRule,
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Имена, по которым узнаётся текст пойманного исключения (`String(err)`). */
const EXCEPTION_IDENTIFIERS: ReadonlySet<string> = new Set(['err', 'e', 'error', 'cause']);

/** Одно нарушение правила 1 в исходнике. */
export interface InternalMessageViolation {
  /** 1-based строка `new EtnError(...)`. */
  line: number;
  /** Текст аргумента с текстом исключения — для сообщения об ошибке. */
  argument: string;
}

/** Аргумент несёт текст пойманного исключения: `.message`, `String(err)`, `instanceof Error`. */
function carriesExceptionText(node: ts.Node): boolean {
  let found = false;
  const visit = (current: ts.Node): void => {
    if (found) return;
    if (ts.isPropertyAccessExpression(current) && current.name.text === 'message') {
      found = true;
      return;
    }
    if (
      ts.isCallExpression(current) &&
      ts.isIdentifier(current.expression) &&
      current.expression.text === 'String' &&
      current.arguments.some(
        (arg) => ts.isIdentifier(arg) && EXCEPTION_IDENTIFIERS.has(arg.text),
      )
    ) {
      found = true;
      return;
    }
    if (
      ts.isBinaryExpression(current) &&
      current.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword
    ) {
      found = true;
      return;
    }
    ts.forEachChild(current, visit);
  };
  visit(node);
  return found;
}

/**
 * Нарушения правила 1 в одном исходнике (AST). Чистая функция — фикстуры
 * проверяют её напрямую. Окно — не текст до `;`, а сам конструктор: шаблон
 * `failed; ${err.message}` нарушением остаётся (замечание приёмки).
 */
export function findInternalMessageViolations(
  fileName: string,
  source: string,
): InternalMessageViolation[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: InternalMessageViolation[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'EtnError'
    ) {
      const [codeArg, ...rest] = node.arguments ?? [];
      if (
        codeArg !== undefined &&
        ts.isStringLiteralLike(codeArg) &&
        codeArg.text === 'INTERNAL'
      ) {
        const offending = rest.find((arg) => carriesExceptionText(arg));
        if (offending !== undefined) {
          violations.push({
            line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
            argument: offending.getText(sf),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/**
 * Правило 2 — текстовый запрет: снятый MCP-префикс в `server/src`. Правило 1
 * живёт в AST-функции выше; вместе они — данные для фикстур и обхода дерева.
 */
const RULES: GuardRule[] = [
  {
    name: 'no-unexpected-error-on-wire',
    description:
      'Текст MCP-отказа не отдаётся как `Unexpected error: …`: неожиданный сбой ' +
      'вне домена — конверт `ETN error [INTERNAL]` с общим текстом и кодом ' +
      '(ошибка d25cdc0b).',
    pattern: /Unexpected error/,
    stripComments: true,
  },
];

/** Места-источники ошибки d25cdc0b: оба обязаны быть в обходе сторожа. */
const REQUIRED_FILES: readonly string[] = ['routes/networks.ts', 'mcp/context.ts'];

/**
 * Снимок обязательных файлов: линия {@link REQUIRED_FILES} сверяется с ним
 * целиком, поэтому снятие записи с одной стороны краснит прогон.
 */
const REQUIRED_FILES_REGISTRY: readonly string[] = ['routes/networks.ts', 'mcp/context.ts'];

/** Фикстура самопроверки: исходник и ожидаемое число нарушений обоих правил. */
interface FixtureCase {
  name: string;
  source: string;
  expected: number;
}

/** Дофиксовые формы обоих мест — красные; чистые формы соседних кодов — зелёные. */
const FIXTURE_CASES: readonly FixtureCase[] = [
  {
    name: 'до фикса, networks.ts: сообщение INTERNAL — `(err as Error).message`',
    source: "throw new EtnError('INTERNAL', (err as Error).message, undefined, req.id);\n",
    expected: 1,
  },
  {
    name: 'до фикса, воркер: шаблон с `err.message`',
    source:
      "throw new EtnError('INTERNAL', `write worker failed: ${err.message}`, { resultUnknown: true });\n",
    expected: 1,
  },
  {
    name: 'до фикса: `;` в тексте шаблона не рвёт окно правила',
    source: "throw new EtnError('INTERNAL', `failed; ${err.message}`);\n",
    expected: 1,
  },
  {
    name: 'до фикса: `String(err)` в сообщении INTERNAL',
    source: "throw new EtnError('INTERNAL', String(err));\n",
    expected: 1,
  },
  {
    name: 'до фикса: тернарник `err instanceof Error ? err.message : String(err)`',
    source:
      "throw new EtnError('INTERNAL', err instanceof Error ? err.message : String(err));\n",
    expected: 1,
  },
  {
    name: 'до фикса: текст исключения в details, не в message',
    source: "throw new EtnError('INTERNAL', 'x', { cause: err.message });\n",
    expected: 1,
  },
  {
    name: 'многострочный конструктор с текстом исключения',
    source:
      "throw new EtnError(\n  'INTERNAL',\n  `reader worker failed: ${err.message}`,\n  { code: 'INTERNAL' },\n);\n",
    expected: 1,
  },
  {
    name: 'до фикса, MCP: `Unexpected error: ${err.message}`',
    source: 'return err instanceof Error ? `Unexpected error: ${err.message}` : other;\n',
    expected: 1,
  },
  {
    name: 'до фикса, MCP: `Unexpected error: ` + String(err)',
    source: "return 'Unexpected error: ' + String(err);\n",
    expected: 1,
  },
  {
    name: 'после фикса: общий текст INTERNAL',
    source: "throw new EtnError('INTERNAL', 'Internal server error', undefined, req.id);\n",
    expected: 0,
  },
  {
    name: 'чисто: внутренний id в сообщении INTERNAL — не текст исключения',
    source:
      "throw new EtnError('INTERNAL', `reminder ${row.id} has corrupted exceptions.`, { entity: 'reminder', id: row.id });\n",
    expected: 0,
  },
  {
    name: 'чисто: клиентская ошибка с текстом проверки (`VALIDATION_ERROR`)',
    source: "throw new EtnError('VALIDATION_ERROR', err.message, { field: 'title' });\n",
    expected: 0,
  },
  {
    name: 'чисто: плоский ответ воркера с общим текстом',
    source:
      "return { ok: false, error: { code: 'INTERNAL', message: 'Internal server error' } };\n",
    expected: 0,
  },
  {
    name: 'чисто: текст исключения пишется в журнал, не в сообщение',
    source:
      "logger.error({ err }, 'network create failed unexpectedly');\nthrow new EtnError('INTERNAL', 'Internal server error');\n",
    expected: 0,
  },
  {
    name: 'чисто: упоминание в комментарии — не текст на проводе',
    source: '// Не отдавать как Unexpected error: текст исключения — в журнал.\nconst ok = 1;\n',
    expected: 0,
  },
  {
    name: 'граница правила: сообщение собрано в переменной — AST не видит',
    source: "const message = err.message;\nthrow new EtnError('INTERNAL', message);\n",
    expected: 0,
  },
];

/**
 * Реестр фикстурных кейсов: таблица `FIXTURE_CASES` и реестр правятся вместе.
 * Снятие кейса из таблицы (реестр жив) и снятие записи реестра (кейс жив)
 * краснят — сверка линий с `exact` в тесте.
 */
const FIXTURE_CASE_REGISTRY: readonly string[] = [
  'до фикса, networks.ts: сообщение INTERNAL — `(err as Error).message`',
  'до фикса, воркер: шаблон с `err.message`',
  'до фикса: `;` в тексте шаблона не рвёт окно правила',
  'до фикса: `String(err)` в сообщении INTERNAL',
  'до фикса: тернарник `err instanceof Error ? err.message : String(err)`',
  'до фикса: текст исключения в details, не в message',
  'многострочный конструктор с текстом исключения',
  'до фикса, MCP: `Unexpected error: ${err.message}`',
  'до фикса, MCP: `Unexpected error: ` + String(err)',
  'после фикса: общий текст INTERNAL',
  'чисто: внутренний id в сообщении INTERNAL — не текст исключения',
  'чисто: клиентская ошибка с текстом проверки (`VALIDATION_ERROR`)',
  'чисто: плоский ответ воркера с общим текстом',
  'чисто: текст исключения пишется в журнал, не в сообщение',
  'чисто: упоминание в комментарии — не текст на проводе',
  'граница правила: сообщение собрано в переменной — AST не видит',
];

/** Позитивная проверка состояния кода после фикса: файл+шаблон либо порог обхода. */
interface PositiveCheck {
  /** Имя — запись линии `POSITIVE_CHECKS`, входит в реестр. */
  name: string;
  /** Файл относительно `server/src`; `null` — проверка обхода дерева. */
  file: string | null;
  /** Что обязано найтись в файле (для `file !== null`). */
  pattern?: RegExp;
  /** Минимум файлов в обходе (для `file === null`). */
  minFiles?: number;
  /** Почему проверка существует — в сообщении об ошибке. */
  reason: string;
}

/**
 * Позитивные проверки: снятие любой краснит по реестру — положительная
 * линия не должна исчезать молча (замечание приёмки: четыре `assert.match`
 * и порог обхода снимались без красного). Выбор stderr для журнала
 * MCP-границы удержан отдельной проверкой: в stdio stdout занят кадрами
 * протокола, `createLogger` вернул бы запись туда.
 */
const POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'маршрут создания сети: общий текст INTERNAL',
    file: 'routes/networks.ts',
    pattern: /new EtnError\(\s*'INTERNAL'\s*,\s*'Internal server error'/,
    reason: 'неожиданный сбой создания сети обязан отдавать общий текст INTERNAL',
  },
  {
    name: 'маршрут создания сети: текст сбоя в журнал',
    file: 'routes/networks.ts',
    pattern: /appLogger\.error\(/,
    reason: 'текст исключения обязан писаться в журнал сервера',
  },
  {
    name: 'MCP-контекст: конверт с кодом INTERNAL и общим текстом',
    file: 'mcp/context.ts',
    pattern: /'ETN error \[INTERNAL\]: Internal server error'/,
    reason: 'не-EtnError обязан отдаваться конвертом с машиночитаемым кодом INTERNAL',
  },
  {
    name: 'MCP-контекст: текст сбоя в журнал',
    file: 'mcp/context.ts',
    pattern: /logger\.error\(\{ err \}/,
    reason: 'текст исключения обязан писаться в журнал сервера',
  },
  {
    name: 'MCP-контекст: журнал MCP-границы в stderr',
    file: 'mcp/context.ts',
    pattern: /createStderrLogger\(\)/,
    reason:
      'в stdio stdout занят кадрами протокола: журнал MCP-границы обязан идти ' +
      'в stderr (createStderrLogger), а не в общий логгер',
  },
  {
    name: 'обход server/src не меньше порога файлов',
    file: null,
    minFiles: 100,
    reason: 'молча сузившийся обход не должен выглядеть «чисто»',
  },
];

/** Реестр позитивных проверок: линия и реестр правятся вместе. */
const POSITIVE_CHECK_REGISTRY: readonly string[] = [
  'маршрут создания сети: общий текст INTERNAL',
  'маршрут создания сети: текст сбоя в журнал',
  'MCP-контекст: конверт с кодом INTERNAL и общим текстом',
  'MCP-контекст: текст сбоя в журнал',
  'MCP-контекст: журнал MCP-границы в stderr',
  'обход server/src не меньше порога файлов',
];

/**
 * Sentinel-имена позитивных проверок: зашиты отдельно от линии и реестра,
 * поэтому связка «запись выведена из линии + снята из реестра» краснит кейс
 * этой проверки. Список литеральный: вывод из `POSITIVE_CHECKS` сделал бы
 * самопроверку вакуумной.
 */
const POSITIVE_CHECK_SENTINELS: readonly string[] = [
  'маршрут создания сети: общий текст INTERNAL',
  'MCP-контекст: журнал MCP-границы в stderr',
  'обход server/src не меньше порога файлов',
];

/** Sentinel-имена обязательных файлов: держат линию `REQUIRED_FILES`. */
const REQUIRED_FILE_SENTINELS: readonly string[] = ['routes/networks.ts', 'mcp/context.ts'];

/** Sentinel-имена фикстур (грязная и чистая ветки): держат линию `FIXTURE_CASES`. */
const FIXTURE_SENTINELS: readonly string[] = [
  'до фикса, воркер: шаблон с `err.message`',
  'после фикса: общий текст INTERNAL',
];

/**
 * Нарушения линии включения по данным: пустая линия, снятая запись реестра,
 * при `exact` — и запись линии вне реестра. Чистая функция — кейсы
 * `LINE_CHECK_CASES` проверяют её напрямую. Образец — `guard-mcp-error-envelope`.
 */
function lineViolations(
  lineName: string,
  line: readonly string[],
  registry: readonly string[],
  options: { exact?: boolean } = {},
): string[] {
  const violations: string[] = [];
  if (line.length === 0) {
    violations.push(`${lineName}: линия пуста — обход не сокращается до нуля`);
  }
  const present = new Set(line);
  for (const entry of registry) {
    if (!present.has(entry)) {
      violations.push(`${lineName}: ${entry} — запись реестра снята из линии`);
    }
  }
  if (options.exact === true) {
    const required = new Set(registry);
    for (const entry of line) {
      if (!required.has(entry)) {
        violations.push(`${lineName}: ${entry} — запись линии отсутствует в реестре`);
      }
    }
  }
  return violations;
}

/**
 * Нарушения позитивных проверок: файл выпал из обхода, шаблон не найден,
 * порог обхода не достигнут, проверка вакуумна. Чистая функция — кейсы
 * `LINE_CHECK_CASES` проверяют её напрямую.
 */
function positiveCheckViolations(
  checks: readonly PositiveCheck[],
  scanned: readonly string[],
  read: (rel: string) => string,
): string[] {
  const violations: string[] = [];
  for (const check of checks) {
    if (check.file === null) {
      const floor = check.minFiles ?? 0;
      if (floor <= 0) {
        violations.push(`  • ${check.name}: порог обхода не задан — проверка вакуумна`);
      } else if (scanned.length < floor) {
        violations.push(`  • ${check.name}: обход ${scanned.length} файлов меньше порога ${floor}`);
      }
      continue;
    }
    if (check.pattern === undefined) {
      violations.push(`  • ${check.name}: шаблон не задан — проверка вакуумна`);
      continue;
    }
    if (!scanned.includes(check.file)) {
      violations.push(`  • ${check.name}: файл ${check.file} не попал в обход`);
      continue;
    }
    if (!check.pattern.test(read(check.file))) {
      violations.push(`  • ${check.name}: ${check.reason}`);
    }
  }
  return violations;
}

/** Фикстурный кейс самопроверки функций линий. */
interface LineCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/**
 * Самопроверка `lineViolations`/`positiveCheckViolations` и sentinel-кейсы
 * настоящих линий. Каждая запись — со своим именем в `LINE_CHECK_REGISTRY`.
 * Sentinel-кейсы строятся литеральными списками `REQUIRED_FILE_SENTINELS`
 * и `POSITIVE_CHECK_SENTINELS`: снятие файла из `REQUIRED_FILES` или
 * проверки из `POSITIVE_CHECKS` даёт красный кейс на месте.
 */
const LINE_CHECK_CASES: readonly LineCheckCase[] = [
  {
    name: 'линия: пустая без реестра — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия: запись реестра снята из линии — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a'], ['fixture-a', 'fixture-b'], {
      exact: true,
    }),
  },
  {
    name: 'линия: надмножество реестра при exact — красное',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a', 'fixture-b'], ['fixture-a'], {
      exact: true,
    }),
  },
  {
    name: 'линия: дополнительная запись без exact допустима',
    expected: 'clean',
    violations: lineViolations('fixtureLine', ['fixture-a', 'fixture-b'], ['fixture-a']),
  },
  {
    name: 'REQUIRED_FILES: пустая линия — красная',
    expected: 'red',
    violations: lineViolations('REQUIRED_FILES', [], REQUIRED_FILES_REGISTRY, { exact: true }),
  },
  ...REQUIRED_FILE_SENTINELS.map(
    (file): LineCheckCase => ({
      name: `REQUIRED_FILES: снята запись ${file}`,
      expected: 'red',
      violations: lineViolations(
        'REQUIRED_FILES',
        REQUIRED_FILES.filter((entry) => entry !== file),
        REQUIRED_FILES_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'REQUIRED_FILES: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations('REQUIRED_FILES', REQUIRED_FILES, REQUIRED_FILES_REGISTRY, {
      exact: true,
    }),
  },
  {
    name: 'FIXTURE_CASES: пустая линия — красная',
    expected: 'red',
    violations: lineViolations('FIXTURE_CASES', [], FIXTURE_CASE_REGISTRY, { exact: true }),
  },
  ...FIXTURE_SENTINELS.map(
    (fixtureName): LineCheckCase => ({
      name: `FIXTURE_CASES: снят кейс «${fixtureName}»`,
      expected: 'red',
      violations: lineViolations(
        'FIXTURE_CASES',
        FIXTURE_CASES.map((testCase) => testCase.name).filter((name) => name !== fixtureName),
        FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'FIXTURE_CASES: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'FIXTURE_CASES',
      FIXTURE_CASES.map((testCase) => testCase.name),
      FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'POSITIVE_CHECKS: пустая линия — красная',
    expected: 'red',
    violations: lineViolations('POSITIVE_CHECKS', [], POSITIVE_CHECK_REGISTRY, { exact: true }),
  },
  ...POSITIVE_CHECK_SENTINELS.map(
    (name): LineCheckCase => ({
      name: `POSITIVE_CHECKS: снята проверка «${name}»`,
      expected: 'red',
      violations: lineViolations(
        'POSITIVE_CHECKS',
        POSITIVE_CHECKS.map((check) => check.name).filter((entry) => entry !== name),
        POSITIVE_CHECK_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'POSITIVE_CHECKS: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'POSITIVE_CHECKS',
      POSITIVE_CHECKS.map((check) => check.name),
      POSITIVE_CHECK_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'positiveCheckViolations: файл выпал из обхода — красный',
    expected: 'red',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: 'a.ts', pattern: /x/, reason: 'r' }],
      ['b.ts'],
      () => 'x',
    ),
  },
  {
    name: 'positiveCheckViolations: шаблон не найден — красный',
    expected: 'red',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: 'a.ts', pattern: /x/, reason: 'r' }],
      ['a.ts'],
      () => 'y',
    ),
  },
  {
    name: 'positiveCheckViolations: порог обхода не достигнут — красный',
    expected: 'red',
    violations: positiveCheckViolations([{ name: 'fixture', file: null, minFiles: 100, reason: 'r' }], [], () => ''),
  },
  {
    name: 'positiveCheckViolations: всё на месте — чисто',
    expected: 'clean',
    violations: positiveCheckViolations(
      [
        { name: 'fixture-file', file: 'a.ts', pattern: /x/, reason: 'r' },
        { name: 'fixture-floor', file: null, minFiles: 1, reason: 'r' },
      ],
      ['a.ts'],
      () => 'x',
    ),
  },
];

/**
 * Реестр кейсов самопроверки: таблица `LINE_CHECK_CASES` и реестр правятся
 * вместе; снятие строки любой стороны краснит. Литерал, а не `map` по
 * таблице: вывод реестра из таблицы сделал бы снятие кейса незаметным для
 * самого правила.
 */
const LINE_CHECK_REGISTRY: readonly string[] = [
  'линия: пустая без реестра — красная',
  'линия: запись реестра снята из линии — красная',
  'линия: надмножество реестра при exact — красное',
  'линия: дополнительная запись без exact допустима',
  'REQUIRED_FILES: пустая линия — красная',
  'REQUIRED_FILES: снята запись routes/networks.ts',
  'REQUIRED_FILES: снята запись mcp/context.ts',
  'REQUIRED_FILES: линия согласована с реестром',
  'FIXTURE_CASES: пустая линия — красная',
  'FIXTURE_CASES: снят кейс «до фикса, воркер: шаблон с `err.message`»',
  'FIXTURE_CASES: снят кейс «после фикса: общий текст INTERNAL»',
  'FIXTURE_CASES: линия согласована с реестром',
  'POSITIVE_CHECKS: пустая линия — красная',
  'POSITIVE_CHECKS: снята проверка «маршрут создания сети: общий текст INTERNAL»',
  'POSITIVE_CHECKS: снята проверка «MCP-контекст: журнал MCP-границы в stderr»',
  'POSITIVE_CHECKS: снята проверка «обход server/src не меньше порога файлов»',
  'POSITIVE_CHECKS: линия согласована с реестром',
  'positiveCheckViolations: файл выпал из обхода — красный',
  'positiveCheckViolations: шаблон не найден — красный',
  'positiveCheckViolations: порог обхода не достигнут — красный',
  'positiveCheckViolations: всё на месте — чисто',
];

/** Нарушения обоих правил в одном исходнике-фикстуре. */
function violationsOnFixture(source: string): number {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-internal-error-'));
  try {
    fs.writeFileSync(path.join(dir, 'fixture.ts'), source, 'utf8');
    return findInternalMessageViolations('fixture.ts', source).length + collectViolations(dir, RULES).length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('guard: текст внутренней ошибки не уходит на провод (d25cdc0b)', () => {
  it('линии включения по данным не пусты, не сужены и задают реальные проверки', () => {
    const scanned = listSourceFiles(SERVER_SRC_ROOT).map((file) =>
      path.relative(SERVER_SRC_ROOT, file).split(path.sep).join('/'),
    );
    const read = (rel: string): string =>
      fs.readFileSync(path.join(SERVER_SRC_ROOT, ...rel.split('/')), 'utf8');
    const found = [
      ...lineViolations('REQUIRED_FILES', REQUIRED_FILES, REQUIRED_FILES_REGISTRY, {
        exact: true,
      }),
      ...lineViolations(
        'FIXTURE_CASES',
        FIXTURE_CASES.map((testCase) => testCase.name),
        FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'POSITIVE_CHECKS',
        POSITIVE_CHECKS.map((check) => check.name),
        POSITIVE_CHECK_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'LINE_CHECK_CASES',
        LINE_CHECK_CASES.map((testCase) => testCase.name),
        LINE_CHECK_REGISTRY,
        { exact: true },
      ),
      ...positiveCheckViolations(POSITIVE_CHECKS, scanned, read),
    ];
    assert.deepEqual(
      found,
      [],
      'Линии включения сторожа сузились или проверка кода перестала выполняться: ' +
        `снятая запись ослабляет сторож молча.\n${found.join('\n')}`,
    );
  });

  it('самопроверка: функции линий краснят пустоту, снятые записи и выпавшие файлы', () => {
    const failures: string[] = [];
    for (const testCase of LINE_CHECK_CASES) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`  • ${testCase.name}: ожидали красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(
          `  • ${testCase.name}: ожидали чисто, получили ${JSON.stringify(testCase.violations)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `самопроверка функций линий:\n${failures.join('\n')}`);
  });

  it('фикстуры: правило краснит дофиксовые формы и не трогает чистые', () => {
    const failures: string[] = [];
    for (const testCase of FIXTURE_CASES) {
      // Линия включения по данным: пустая фикстура не должна выглядеть чистой.
      assert.ok(testCase.name.trim().length > 0, 'фикстура без имени');
      assert.ok(testCase.source.trim().length > 0, `фикстура «${testCase.name}» пуста`);
      const found = violationsOnFixture(testCase.source);
      if (found !== testCase.expected) {
        failures.push(`  • ${testCase.name}: ожидали ${testCase.expected}, получили ${found}`);
      }
    }
    assert.deepEqual(failures, [], `фикстуры сторожа:\n${failures.join('\n')}`);
  });

  it('в server/src нет текста исключения в INTERNAL и `Unexpected error` на проводе', () => {
    const report = listSourceFiles(SERVER_SRC_ROOT)
      .flatMap((file) =>
        findInternalMessageViolations(file, fs.readFileSync(file, 'utf8')).map(
          (violation) =>
            `  • ${path.relative(SERVER_SRC_ROOT, file).split(path.sep).join('/')}:${violation.line} — ${violation.argument}`,
        ),
      );
    assert.deepEqual(
      report,
      [],
      'Сообщение/`details` INTERNAL несёт текст исключения: на провод уходит общий ' +
        'текст каталога кодов, текст исключения — в журнал (ошибка d25cdc0b).\n' +
        report.join('\n'),
    );
    assertGuardClean(SERVER_SRC_ROOT, RULES);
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
const SELF_SOURCE_SKELETON_HASH = '6ddbd9347e7d628b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным не пусты, не сужены и задают реальные проверки', hash: 'c3c9e59419016d42' },
  { name: 'самопроверка: функции линий краснят пустоту, снятые записи и выпавшие файлы', hash: 'e42ab2159257db36' },
  { name: 'фикстуры: правило краснит дофиксовые формы и не трогает чистые', hash: '0bb75ff6fca187e5' },
  { name: 'в server/src нет текста исключения в INTERNAL и `Unexpected error` на проводе', hash: '4238e83b5ae6de1e' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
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
