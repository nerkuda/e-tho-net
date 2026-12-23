/**
 * Сторож: сообщения серверных поверхностей — английские (ADR `daab6ac4`,
 * задача `4f6c972a`).
 *
 * Норма ADR: REST `error.message`, коды/`details`, тексты WebSocket-событий и
 * причин закрытия, вывод CLI, ошибки обновления и служебные сообщения
 * логгера — всегда английские. Язык сервера/сети/пользователя на серверные
 * тексты не влияет: перевод пользовательского текста — забота клиента по
 * `code`/`details.reason`. Русские комментарии в коде и русские ДАННЫЕ
 * (заголовок базового слоя «Основа», Markdown-экспорт, подписи трансклюзий,
 * описания MCP-инструментов — отдельная задача `720b71e5`) под правило не
 * попадают.
 *
 * Запрет, который можно нарушить кодом, действует только вместе со сторожем
 * (AGENTS.md §2 п.5). Сторож сканирует `server/src` и `shared/src` (общие
 * константы — тоже серверная поверхность) и краснеет на кириллице в
 * местах, которые становятся текстом для пользователя:
 *
 *   1. аргумент-сообщение `new EtnError(...)` и любого `new *Error(...)`;
 *   2. литеральные значения свойств `msg`/`message` (контракты, диагностики,
 *      предупреждения);
 *   3. литеральные аргументы вызова логгера (`logger.info/warn/error/...`);
 *   4. литеральное сообщение хелпера `fail(...)` (движок AST-фильтров) и
 *      `refuse(...)` (ожидаемый отказ инструмента БД);
 *   5. причина закрытия WebSocket (`socket.close(code, reason)`);
 *   6. экспортируемые константы с именем `*_MESSAGE`/`*_WARNING`/`*_TEXT`/
 *      `*_REASON`;
 *   7. любые литералы в `server/src/cli.ts` — это целиком пользовательский
 *      вывод CLI;
 *   8. литеральные аргументы `console.log/info/warn/error/debug(...)` —
 *      прямой вывод CLI и `etn-db-tool` установщика (в обход логгера).
 *
 * Литерал склеивается из конкатенации `+`, шаблонных фрагментов и
 * тернарников, а идентификатор резолвится в константу того же файла — иначе
 * сообщение, собранное из кусков, прошло бы мимо.
 *
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3, задача `249a3b87`).
 * Логика сканера — чистые функции `literalText`, `collectConstStrings`,
 * `check`, `scanSource`, `report`, `scanRootsViolations`; таблица
 * `SELF_CHECK_CASES` держит «должно краснить» и «должно быть чисто» с точными
 * перечнями нарушений (`deepEqual`) для каждой ветки детектора: литерал,
 * шаблонный фрагмент, конкатенация, скобки, тернарник, идентификатор-константа,
 * сбор констант, фильтр кириллицы, push нарушения, все восемь правил (включая
 * оба свойства `msg`/`message`, оба вида `close`, четыре суффикса констант и
 * три вида литералов CLI). Каждый кейс — ровно одна проверка; пустое тело
 * кейса ловит счётчик проверок `selfCheckAssertions` и его фикстурные кейсы.
 * Имена кейсов сверяются с линией `SELF_CHECK_BASELINE` двусторонне
 * (`caseLineViolations`, каждая сторона — отдельный кейс), строки
 * `GUARD_POSITIVE_CHECKS` — с линией `GUARD_POSITIVE_BASELINE` и каноном
 * `GUARD_POSITIVE_REQUIRED`; позитивы-мета проверяют по собственному тексту
 * сторожа, что счётчик, цикл самопроверки, линии и все `it` реально
 * исполняются. Прямая проверка реальных файлов читает каждый файл независимо
 * (`fs.readFileSync`) и сверяет чтение с общим (`readSource`).
 *
 * Якорный блок `self-source-anchors` (пересчёт — `npm run guard:anchors -- <явный
 * путь файла>`, проверка без записи — `npm run guard:anchors:check -- server`,
 * свежесть стережёт `guard-anchors-fresh.test.ts`): `SELF_SOURCE_SKELETON_HASH`
 * + `selfSourceSkeletonViolations` держат весь код, фикстуры и чтения
 * источников вне `it`, `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` —
 * полный текст каждого `it`; пара взаимных якорных `it` ловит снятие каждого
 * из них и подмену собственного чтения, `SELF_FILE` + `fs.statSync`-сверка —
 * подмену файла копией-фикстурой.
 * Удаление якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 * якорных `it` при целых константах — НЕ граница: краснят логические `it`
 * «линии включения по данным и самопроверка не пусты» и «позитивы сторожа:
 * проверки реально исполняются в файле» (позитив-мета «якорь: прямой/взаимный
 * it якорей удерживается»).
 * Границы самопроверки (точный список):
 *  1. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  2. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  3. Согласованное снятие кейса из `SELF_CHECK_CASES` вместе с его строкой
 *     `SELF_CHECK_BASELINE` (как и согласованное снятие позитива вместе со
 *     строками `GUARD_POSITIVE_BASELINE` и `GUARD_POSITIVE_REQUIRED`) логически
 *     неотличимо от «так и было» — ловится только якорным блоком.
 *  4. Сканер видит только статический литеральный текст в перечисленных
 *     конструкциях: сообщение, переданное переменной/функцией/через шаблон с
 *     выражением, даёт текст без значения выражений (`русское ${x}` → `русское`),
 *     а не-литеральные аргументы не проверяются.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

/** Корни сканирования: сервер и общие константы. */
const SCAN_ROOTS: readonly string[] = ['server/src', 'shared/src'];

/** Канон корней сканирования: пропавший корень — красный. */
const REQUIRED_SCAN_ROOTS: readonly string[] = ['server/src', 'shared/src'];

const CLI_FILE = 'server/src/cli.ts';
const SYNTHETIC_FILE = 'server/src/synthetic.ts';

/** Кириллица (основной блок + дополнение). */
const CYRILLIC = /[\u0400-\u04FF]/;

/** Свойства, значение которых уходит пользователю как текст сообщения. */
const MESSAGE_PROPERTIES = new Set(['msg', 'message']);

/** Вызов логгера: `logger.info(...)`, `this.logger?.warn(...)`, `log?.error(...)`. */
const LOGGER_CALL =
  /(?:^|\.)(?:logger|log|fileLog)(?:\?)?\.(?:trace|debug|info|warn|error|fatal)$/;

/** Имя экспортируемой константы-сообщения. */
const MESSAGE_CONSTANT = /(?:MESSAGE|WARNING|TEXT|REASON)$/;

interface Violation {
  rule: string;
  file: string;
  line: number;
  text: string;
}

/** Все `.ts`-файлы под каталогом (без `node_modules`/`dist`). */
function listSourceFiles(dir: string): string[] {
  const result: string[] = [];
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const abs = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== 'dist') stack.push(abs);
      } else if (entry.isFile() && entry.name.endsWith('.ts')) {
        result.push(abs);
      }
    }
  }
  return result.sort();
}

/** Склеенный литеральный текст выражения; `undefined` — не литерал. */
function literalText(
  node: ts.Expression | undefined,
  constStrings: ReadonlyMap<string, string>,
): string | null {
  if (node === undefined) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) text += span.literal.text;
    return text;
  }
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left, constStrings);
    const right = literalText(node.right, constStrings);
    if (left === null && right === null) return null;
    return (left ?? '') + (right ?? '');
  }
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression, constStrings);
  if (ts.isConditionalExpression(node)) {
    const whenTrue = literalText(node.whenTrue, constStrings);
    const whenFalse = literalText(node.whenFalse, constStrings);
    if (whenTrue === null && whenFalse === null) return null;
    return (whenTrue ?? '') + (whenFalse ?? '');
  }
  if (ts.isIdentifier(node)) return constStrings.get(node.text) ?? null;
  return null;
}

/** Константы файла: имя → литеральный текст (для сообщений из кусков). */
function collectConstStrings(source: ts.SourceFile): Map<string, string> {
  const result = new Map<string, string>();
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const text = literalText(node.initializer, result);
      if (text !== null) result.set(node.name.text, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

/** Проверить один литерал и записать нарушение. */
function check(
  violations: Violation[],
  rule: string,
  rel: string,
  source: ts.SourceFile,
  node: ts.Node,
  text: string | null,
): void {
  if (text === null || !CYRILLIC.test(text)) return;
  const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
  violations.push({
    rule,
    file: rel,
    line: line + 1,
    text: text.replace(/\s+/g, ' ').trim().slice(0, 160),
  });
}

/** Просканировать один исходник (вынесено ради самопроверки и фикстур). */
function scanSource(rel: string, text: string): Violation[] {
  const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true);
  const constStrings = collectConstStrings(source);
  const violations: Violation[] = [];
  const isCli = rel === CLI_FILE;

  const visit = (node: ts.Node): void => {
    // (1) Сообщение конструктора ошибки: `new EtnError(code, message)` или
    // `new *Error(message)` — текст попадает в REST/WS/CLI/лог.
    if (ts.isNewExpression(node)) {
      const className = node.expression.getText(source);
      if (className.endsWith('Error')) {
        for (const arg of node.arguments ?? []) {
          check(violations, 'error-message', rel, source, arg, literalText(arg, constStrings));
        }
      }
    }

    // (2) Свойство `msg`/`message` — контракт, диагностика, предупреждение.
    if (ts.isPropertyAssignment(node) && MESSAGE_PROPERTIES.has(node.name.getText(source))) {
      check(
        violations,
        'msg-property',
        rel,
        source,
        node,
        literalText(node.initializer, constStrings),
      );
    }

    // (3) Логгер: текст — последний аргумент.
    if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(source);
      if (LOGGER_CALL.test(callee)) {
        const last = node.arguments[node.arguments.length - 1];
        check(violations, 'logger-message', rel, source, node, literalText(last, constStrings));
      }
      // (4) `fail(message, details)` — общий отказ движка AST-фильтров.
      if (callee === 'fail') {
        check(
          violations,
          'fail-message',
          rel,
          source,
          node,
          literalText(node.arguments[0], constStrings),
        );
      }
      // (8) `refuse(message)` — ожидаемый отказ инструмента БД (db-backup).
      if (callee === 'refuse') {
        check(
          violations,
          'refuse-message',
          rel,
          source,
          node,
          literalText(node.arguments[0], constStrings),
        );
      }
      // (9) Прямой вывод консоли: CLI и etn-db-tool установщика.
      if (/^console\.(?:log|info|warn|error|debug)$/.test(callee)) {
        for (const arg of node.arguments) {
          check(violations, 'console-message', rel, source, arg, literalText(arg, constStrings));
        }
      }
      // (5) Причина закрытия WebSocket: `socket.close(code, reason)`.
      if (callee.endsWith('.close') || callee === 'close') {
        check(
          violations,
          'close-reason',
          rel,
          source,
          node,
          literalText(node.arguments[1], constStrings),
        );
      }
    }

    // (6) Экспортируемая константа-сообщение.
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      MESSAGE_CONSTANT.test(node.name.text) &&
      (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0
    ) {
      check(
        violations,
        'message-constant',
        rel,
        source,
        node,
        literalText(node.initializer, constStrings),
      );
    }

    // (7) CLI: любой литерал — пользовательский вывод.
    if (
      isCli &&
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateExpression(node))
    ) {
      check(violations, 'cli-text', rel, source, node, literalText(node, constStrings));
    }

    ts.forEachChild(node, visit);
  };
  visit(source);
  return violations;
}

/** Ошибка-сообщение для падения сторожа. */
function report(violations: Violation[]): string {
  return (
    'Сообщения серверных поверхностей обязаны быть английскими (ADR daab6ac4):\n' +
    violations
      .map((v) => `  • ${v.file}:${v.line} [${v.rule}] — ${v.text}`)
      .join('\n')
  );
}

/** Общее чтение файла дерева относительно корня репозитория. */
function readSource(rel: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
}

/** Линия корней сканирования: пустая линия и пропавший корень — нарушение. */
function scanRootsViolations(roots: readonly string[]): string[] {
  if (roots.length === 0) return ['линия SCAN_ROOTS пуста — сканировать нечего'];
  return REQUIRED_SCAN_ROOTS.filter((root) => !roots.includes(root)).map(
    (root) => `SCAN_ROOTS: корень ${root} не сканируется`,
  );
}

/* ------------------------------------------------------------------ *
 * Самопроверка: чистые функции, фикстурные кейсы и помощники линий.
 * ------------------------------------------------------------------ */

/** Двусторонняя сверка «таблица кейсов ↔ линия имён» с изолированными сторонами. */
function caseLineViolations(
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

/** Счётчик выполненных проверок: ноль проверок — нарушение. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Позитив-мета: шаблон обязан присутствовать в тексте файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Нарушения позитивов-мета: шаблон не найден в тексте файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/** Кейс самопроверки: именованный запуск ровно одной проверки. */
interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Просканировать синтетический серверный файл. */
function scanSynthetic(text: string): Violation[] {
  return scanSource(SYNTHETIC_FILE, text);
}

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  // --- детектор: literalText и константы ---
  {
    name: 'error-message: русское сообщение EtnError — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic("throw new EtnError('VALIDATION_ERROR', 'русское сообщение');\n"),
        [
          {
            rule: 'error-message',
            file: SYNTHETIC_FILE,
            line: 1,
            text: 'русское сообщение',
          },
        ],
      ),
  },
  {
    name: 'error-message: английское сообщение — чисто',
    run: () =>
      assert.deepEqual(
        scanSynthetic("throw new EtnError('VALIDATION_ERROR', 'english message');\n"),
        [],
      ),
  },
  {
    name: 'error-message: сообщение не литерал — чисто',
    run: () =>
      assert.deepEqual(
        scanSynthetic("throw new EtnError('VALIDATION_ERROR', details.message);\n"),
        [],
      ),
  },
  {
    name: 'error-message: класс не *Error — чисто',
    run: () => assert.deepEqual(scanSynthetic("new Widget('русское сообщение');\n"), []),
  },
  {
    name: 'error-message: шаблонная строка — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic("throw new EtnError('VALIDATION_ERROR', `русское ${x}`);\n"),
        [{ rule: 'error-message', file: SYNTHETIC_FILE, line: 1, text: 'русское' }],
      ),
  },
  {
    name: 'error-message: выражение в скобках — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic("throw new EtnError('VALIDATION_ERROR', ('русское сообщение'));\n"),
        [
          {
            rule: 'error-message',
            file: SYNTHETIC_FILE,
            line: 1,
            text: 'русское сообщение',
          },
        ],
      ),
  },
  {
    name: 'error-message: тернарник — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic(
          "throw new EtnError('VALIDATION_ERROR', ok ? 'русское сообщение' : 'english');\n",
        ),
        [
          {
            rule: 'error-message',
            file: SYNTHETIC_FILE,
            line: 1,
            text: 'русское сообщениеenglish',
          },
        ],
      ),
  },
  {
    name: 'logger-message: конкатенация и константа — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic(
          [
            "const PROBLEM = 'русская причина';",
            "logger.warn({ id: 1 }, 'prefix: ' + PROBLEM);",
            '',
          ].join('\n'),
        ),
        [{ rule: 'logger-message', file: SYNTHETIC_FILE, line: 2, text: 'prefix: русская причина' }],
      ),
  },
  {
    name: 'logger-message: this.logger?.info — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("this.logger?.info('русская причина');\n"), [
        { rule: 'logger-message', file: SYNTHETIC_FILE, line: 1, text: 'русская причина' },
      ]),
  },
  // --- детектор: правила ---
  {
    name: 'msg-property: свойство msg — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("const info = { msg: 'русское предупреждение' };\n"), [
        { rule: 'msg-property', file: SYNTHETIC_FILE, line: 1, text: 'русское предупреждение' },
      ]),
  },
  {
    name: 'msg-property: свойство message — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("const info = { message: 'русское предупреждение' };\n"), [
        { rule: 'msg-property', file: SYNTHETIC_FILE, line: 1, text: 'русское предупреждение' },
      ]),
  },
  {
    name: 'msg-property: чужое свойство — чисто',
    run: () =>
      assert.deepEqual(scanSynthetic("const info = { text: 'русское предупреждение' };\n"), []),
  },
  {
    name: 'fail-message: русский отказ fail(...) — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("fail('русский отказ', details);\n"), [
        { rule: 'fail-message', file: SYNTHETIC_FILE, line: 1, text: 'русский отказ' },
      ]),
  },
  {
    name: 'refuse-message: русский отказ refuse(...) — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("refuse('русская причина отказа');\n"), [
        { rule: 'refuse-message', file: SYNTHETIC_FILE, line: 1, text: 'русская причина отказа' },
      ]),
  },
  {
    name: 'console-message: все методы console — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic(
          [
            "console.log('русская ошибка 1');",
            "console.info('русская ошибка 2');",
            "console.warn('русская ошибка 3');",
            "console.error('русская ошибка 4');",
            "console.debug('русская ошибка 5');",
            '',
          ].join('\n'),
        ),
        [
          { rule: 'console-message', file: SYNTHETIC_FILE, line: 1, text: 'русская ошибка 1' },
          { rule: 'console-message', file: SYNTHETIC_FILE, line: 2, text: 'русская ошибка 2' },
          { rule: 'console-message', file: SYNTHETIC_FILE, line: 3, text: 'русская ошибка 3' },
          { rule: 'console-message', file: SYNTHETIC_FILE, line: 4, text: 'русская ошибка 4' },
          { rule: 'console-message', file: SYNTHETIC_FILE, line: 5, text: 'русская ошибка 5' },
        ],
      ),
  },
  {
    name: 'close-reason: socket.close с причиной — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("socket.close(1000, 'русская причина');\n"), [
        { rule: 'close-reason', file: SYNTHETIC_FILE, line: 1, text: 'русская причина' },
      ]),
  },
  {
    name: 'close-reason: вызов close по имени — красный',
    run: () =>
      assert.deepEqual(scanSynthetic("close(1000, 'русская причина');\n"), [
        { rule: 'close-reason', file: SYNTHETIC_FILE, line: 1, text: 'русская причина' },
      ]),
  },
  {
    name: 'close-reason: без причины — чисто',
    run: () => assert.deepEqual(scanSynthetic('socket.close(1000);\n'), []),
  },
  {
    name: 'message-constant: все суффиксы экспортируемых констант — красный',
    run: () =>
      assert.deepEqual(
        scanSynthetic(
          [
            "export const A_MESSAGE = 'русское сообщение';",
            "export const B_WARNING = 'русское предупреждение';",
            "export const C_TEXT = 'русский текст';",
            "export const D_REASON = 'русская причина';",
            '',
          ].join('\n'),
        ),
        [
          { rule: 'message-constant', file: SYNTHETIC_FILE, line: 1, text: 'русское сообщение' },
          { rule: 'message-constant', file: SYNTHETIC_FILE, line: 2, text: 'русское предупреждение' },
          { rule: 'message-constant', file: SYNTHETIC_FILE, line: 3, text: 'русский текст' },
          { rule: 'message-constant', file: SYNTHETIC_FILE, line: 4, text: 'русская причина' },
        ],
      ),
  },
  {
    name: 'message-constant: не-экспорт и чужой суффикс — чисто',
    run: () =>
      assert.deepEqual(
        scanSynthetic(
          [
            "const A_MESSAGE = 'русское сообщение';",
            "export const B_NOTE = 'русское сообщение';",
            '',
          ].join('\n'),
        ),
        [],
      ),
  },
  {
    name: 'cli-text: все виды литералов в cli.ts — красный',
    run: () =>
      assert.deepEqual(
        scanSource(
          CLI_FILE,
          ['print(\'русский вывод\');', 'print(`русский вывод ${x}`);', 'print(`русский`);', ''].join(
            '\n',
          ),
        ),
        [
          { rule: 'cli-text', file: CLI_FILE, line: 1, text: 'русский вывод' },
          { rule: 'cli-text', file: CLI_FILE, line: 2, text: 'русский вывод' },
          { rule: 'cli-text', file: CLI_FILE, line: 3, text: 'русский' },
        ],
      ),
  },
  {
    name: 'cli-text: не-cli файл — чисто',
    run: () => assert.deepEqual(scanSynthetic("print('русский вывод');\n"), []),
  },
  {
    name: 'отчёт: строка нарушения с правилом и строкой',
    run: () =>
      assert.equal(
        report([
          { rule: 'error-message', file: 'server/src/a.ts', line: 2, text: 'русское' },
        ]),
        'Сообщения серверных поверхностей обязаны быть английскими (ADR daab6ac4):\n' +
          '  • server/src/a.ts:2 [error-message] — русское',
      ),
  },
  // --- помощники самопроверки ---
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations(
          'fixtureLine',
          ['fixture-a'],
          [{ name: 'fixture-a' }, { name: 'fixture-b' }],
        ),
        ['fixture-b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]),
        [],
      ),
  },
  {
    name: 'позитив-мета: шаблон найден — чисто',
    run: () => assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'needle'), []),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'other'), [
        'fixture: шаблон не найден',
      ]),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('fixture', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'счётчик проверок: тело кейса — no-op — красный',
    run: () => {
      const noopCase = { name: 'fixture-noop', run: (): void => {} };
      const before = selfCheckAssertions;
      noopCase.run();
      assert.deepEqual(assertionCountViolations(noopCase.name, before, selfCheckAssertions), [
        'кейс самопроверки «fixture-noop» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'корни сканирования: линия пуста — красная',
    run: () =>
      assert.deepEqual(scanRootsViolations([]), [
        'линия SCAN_ROOTS пуста — сканировать нечего',
      ]),
  },
  {
    name: 'корни сканирования: корень не сканируется — красный',
    run: () =>
      assert.deepEqual(scanRootsViolations(['server/src']), [
        'SCAN_ROOTS: корень shared/src не сканируется',
      ]),
  },
  {
    name: 'корни сканирования: линия согласована — чисто',
    run: () =>
      assert.deepEqual(scanRootsViolations(['server/src', 'shared/src']), []),
  },
];

/**
 * Линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорный блок.
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'error-message: русское сообщение EtnError — красный',
  'error-message: английское сообщение — чисто',
  'error-message: сообщение не литерал — чисто',
  'error-message: класс не *Error — чисто',
  'error-message: шаблонная строка — красный',
  'error-message: выражение в скобках — красный',
  'error-message: тернарник — красный',
  'logger-message: конкатенация и константа — красный',
  'logger-message: this.logger?.info — красный',
  'msg-property: свойство msg — красный',
  'msg-property: свойство message — красный',
  'msg-property: чужое свойство — чисто',
  'fail-message: русский отказ fail(...) — красный',
  'refuse-message: русский отказ refuse(...) — красный',
  'console-message: все методы console — красный',
  'close-reason: socket.close с причиной — красный',
  'close-reason: вызов close по имени — красный',
  'close-reason: без причины — чисто',
  'message-constant: все суффиксы экспортируемых констант — красный',
  'message-constant: не-экспорт и чужой суффикс — чисто',
  'cli-text: все виды литералов в cli.ts — красный',
  'cli-text: не-cli файл — чисто',
  'отчёт: строка нарушения с правилом и строкой',
  'линия кейсов: пустая линия',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'корни сканирования: линия пуста — красная',
  'корни сканирования: корень не сканируется — красный',
  'корни сканирования: линия согласована — чисто',
];

/** Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном. */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions = 0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert, \{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'самопроверка логики: it удерживается',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of SELF_CHECK_CASES\)/,
    reason: 'it самопроверки логики сторожа снят или его цикл изменён',
  },
  {
    name: 'линия имён кейсов: it удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{[\s\S]*?caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерт изменён',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'якорь: первый it самопроверки удерживается',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)[\s\S]*?assertNonEmptyLines\(\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{[\s\S]*?SCAN_ROOTS\.length > 0[\s\S]*?assert\.deepEqual\(\s*scanRootsViolations\(SCAN_ROOTS\),\s*\[\],\s*'корни сканирования разошлись с каноном',?\s*\);[\s\S]*?REQUIRED_SCAN_ROOTS\.length > 0[\s\S]*?MESSAGE_PROPERTIES\.size > 0[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_REQUIRED\.length > 0[\s\S]*?assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_REQUIRED',\s*GUARD_POSITIVE_REQUIRED,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'состав позитивов сторожа разошёлся с каноном',?\s*\);[\s\S]*?\n\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: вызов assertNonEmptyLines из первого it',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'якорь: реальные исходники сканируются независимо',
    pattern:
      /it\(\s*'в server\/src и shared\/src нет кириллицы в сообщениях пользователю',\s*\(\)\s*=>\s*\{[\s\S]*?const direct = fs\.readFileSync\(abs, 'utf8'\);\s*assert\.equal\(readSource\(rel\), direct, `общее чтение \$\{rel\} разошлось с независимым`\);\s*violations\.push\(\.\.\.scanSource\(rel, direct\)\);[\s\S]*?assert\.deepEqual\(violations, \[\], report\(violations\)\);/,
    reason: 'it сканирования реальных исходников снят или его независимое чтение изменено',
  },
  {
    name: 'якорь: прямой it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(прямой\)'/,
    reason: 'прямой якорный it снят',
  },
  {
    name: 'якорь: взаимный it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(взаимный\)'/,
    reason: 'взаимный якорный it снят',
  },
];

/**
 * Канон состава позитивов: согласованное снятие позитива и его строки
 * `GUARD_POSITIVE_BASELINE` ловится сверкой канона с `GUARD_POSITIVE_CHECKS`;
 * снятие всех трёх строк — граница 3 в шапке файла.
 */
const GUARD_POSITIVE_REQUIRED: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'самопроверка логики: it удерживается',
  'линия имён кейсов: it удерживается',
  'позитивы сторожа: it удерживается',
  'якорь: первый it самопроверки удерживается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: вызов assertNonEmptyLines из первого it',
  'якорь: реальные исходники сканируются независимо',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'самопроверка логики: it удерживается',
  'линия имён кейсов: it удерживается',
  'позитивы сторожа: it удерживается',
  'якорь: первый it самопроверки удерживается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: вызов assertNonEmptyLines из первого it',
  'якорь: реальные исходники сканируются независимо',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
];

function assertNonEmptyLines(): void {
  assert.ok(SCAN_ROOTS.length > 0, 'линия SCAN_ROOTS пуста');
  assert.deepEqual(scanRootsViolations(SCAN_ROOTS), [], 'корни сканирования разошлись с каноном');
  assert.ok(REQUIRED_SCAN_ROOTS.length > 0, 'линия REQUIRED_SCAN_ROOTS пуста');
  assert.ok(MESSAGE_PROPERTIES.size > 0, 'линия MESSAGE_PROPERTIES пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_REQUIRED.length > 0, 'линия GUARD_POSITIVE_REQUIRED пуста');
  assert.deepEqual(
    caseLineViolations(
      'GUARD_POSITIVE_REQUIRED',
      GUARD_POSITIVE_REQUIRED,
      GUARD_POSITIVE_CHECKS,
    ),
    [],
    'состав позитивов сторожа разошёлся с каноном',
  );
}

describe('guard: сообщения серверных поверхностей — английские (ADR daab6ac4)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations(
        'GUARD_POSITIVE_BASELINE',
        GUARD_POSITIVE_BASELINE,
        GUARD_POSITIVE_CHECKS,
      ),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assertNonEmptyLines();
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(
        probe.name,
        before,
        selfCheckAssertions,
      );
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
  });

  it('в server/src и shared/src нет кириллицы в сообщениях пользователю', () => {
    const violations: Violation[] = [];
    let files = 0;
    for (const root of SCAN_ROOTS) {
      for (const abs of listSourceFiles(path.join(REPO_ROOT, root))) {
        const rel = path.relative(REPO_ROOT, abs).split(path.sep).join('/');
        const direct = fs.readFileSync(abs, 'utf8');
        assert.equal(readSource(rel), direct, `общее чтение ${rel} разошлось с независимым`);
        violations.push(...scanSource(rel, direct));
        files += 1;
      }
    }
    assert.ok(files > 50, `исходники server/src и shared/src не разобраны: ${files}`);
    assert.deepEqual(violations, [], report(violations));
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations(
        'GUARD_POSITIVE_BASELINE',
        GUARD_POSITIVE_BASELINE,
        GUARD_POSITIVE_CHECKS,
      ),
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
const SELF_SOURCE_SKELETON_HASH = 'a8913555d3d91f68';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'd5a971ffc3fa7cf3' },
  { name: 'самопроверка логики сторожа', hash: '291cbbfa1b97f813' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'в server/src и shared/src нет кириллицы в сообщениях пользователю', hash: '474656ccbd69d3d9' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: 'd4d6814c2015527a' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: 'd894d6d162e42688' },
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
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
