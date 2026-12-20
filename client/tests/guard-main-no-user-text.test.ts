/**
 * Сторож границы процессов: main и preload не собирают пользовательский текст
 * (ошибка e0c0ef0c, требование 0e5ff1c6 «Реализация: граница процессов»).
 *
 * Решение «в1»: язык интерфейса и словарь живут в рендерере, а main/preload
 * отдают коды и параметры. Сторож сканирует `client/src/main` и
 * `client/src/preload` и краснеет на нарушениях пяти правил:
 *
 *   1. runtime-импорт кода рендерера в main/preload (`import`, `export … from`,
 *      `import = require`, `require()`, динамический `import()`); `import type`
 *      и type-only спецификаторы разрешены — это типы, не исполняемый код;
 *   2. кириллический литерал в main/preload без технического маркера с
 *      обоснованием `// i18n: technical — <обоснование>`; маркер принимается в
 *      строке литерала или на соседней строке (одна до, одна после), пустое
 *      обоснование — нарушение; комментарии и регулярки — не литералы;
 *   3. строковый литерал в `title` или `filters[].name` вызова
 *      `show*Dialog(...)` в main/preload — подписи приходят параметрами
 *      `DialogLabels` из рендерера (объект опций разрешается по ближайшей
 *      переменной с тем же именем);
 *   4. поля пользовательского текста в контракте и результатах IPC
 *      (`client/src/main/ipc/**`): `error`/`reason`/`message` со строковым
 *      типом (кроме технического `IpcErrorEnvelope.error.message`) или с
 *      литеральным значением в объектном литерале без технического маркера, и
 *      методы `EtnApi`, возвращающие `Promise<string>`, кроме разрешённых
 *      идентификаторов (`ALLOWED_PROMISE_STRING_METHODS` — `draftSave`
 *      возвращает id черновика, не текст);
 *   5. `new Error(<литерал>)` в main/preload без `code`/`details` и без
 *      технического маркера; исключение — `Object.assign(new Error(…), { code
 *      или details })`, `new EtnError` и нелитеральные аргументы.
 *
 * Самопроверка (стандарт `f36a5207`). Логика — извлечённые чистые функции;
 * таблица `SELF_CHECK_CASES` держит «должно краснить» и «должно быть чисто»
 * для каждого правила и помощников; каждый кейс — ровно одна проверка, имена
 * сверяются с линией `SELF_CHECK_BASELINE` двусторонне
 * (`caseLineViolations`). Счётчик проверок `selfCheckAssertions` ловит
 * пустой `run()`; его правило и цикл удержаны фикстурными кейсами и
 * позитивами-мета `GUARD_POSITIVE_CHECKS` (взаимный якорь в первом и последнем
 * `it`). Линии включения по данным (`SCAN_ROOTS`,
 * `ALLOWED_PROMISE_STRING_METHODS`, `DIRECT_REAL_FILES`) проверяются на
 * непустоту и существование; пустая линия — красный.
 *
 * Независимое чтение. Прямые проверки контракта и горячих файлов
 * (`DIRECT_REAL_FILES`) читают файлы заново через `fs.readFileSync` и
 * сверяются с общим сканированием; подмена общего списка фикстурой не
 * скрывает реальное нарушение.
 *
 * Граница. Сторож статический: он не заменяет `typecheck` и не вычисляет
 * значения выражений. `title`/`filters[].name` в диалогах ловятся только у
 * объектного литерала и идентификатора опций с найденным инициализатором;
 * присваивание без объявления, функция-обёртка и спред литерала не
 * отслеживаются. Маркер `// i18n: technical — …` проверяется по близости строки,
 * а не по принадлежности AST-узлу. `new Error` ловится только для глобального
 * `Error` с литеральным первым аргументом; `Object.assign` с `code`/`details`
 * распознаётся у непосредственного вызова. Правило 4 смотрит только файлы
 * `client/src/main/ipc/**`: технические диагностики вне IPC (например,
 * `etnimg.ts` и заголовок окна в `index.ts`) к результатам IPC не относятся и
 * им не сканируются; вложенное `error.message` конверта `IpcErrorEnvelope` —
 * технический текст `Error`, не пользовательский. Одновременное удаление строки
 * линии и строки кейса краснит якорь скелета и тексты `it`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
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

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const CONTRACT_TS = path.join(REPO_ROOT, 'client', 'src', 'main', 'ipc', 'contract.ts');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-main-no-user-text.test.ts');

/** Корни исходников main/preload, которые сканирует сторож (от корня репозитория). */
const SCAN_ROOTS: readonly string[] = ['client/src/main', 'client/src/preload'];

/**
 * Методы `EtnApi`, чей `Promise<string>` — идентификатор, а не пользовательский
 * текст (`ui.draftSave` возвращает id черновика, H19). Линия включения по
 * данным: пустая линия или запись вне EtnApi — красный.
 */
const ALLOWED_PROMISE_STRING_METHODS: readonly string[] = ['draftSave'];

/**
 * Горячие файлы для независимого прямого чтения: изменения в них важнее всего
 * для границы процессов. Линия включения по данным: пустая линия — красный.
 */
const DIRECT_REAL_FILES: readonly string[] = [
  'client/src/main/ipc/contract.ts',
  'client/src/main/ipc/handlers.ts',
  'client/src/main/ipc/register.ts',
  'client/src/main/ipc/open-target.ts',
  'client/src/main/client-update.ts',
  'client/src/main/net/rest-client.ts',
  'client/src/main/net/ws-client.ts',
  'client/src/main/compatibility.ts',
  'client/src/main/server-maintenance.ts',
  'client/src/main/safe-storage.ts',
  'client/src/main/db/migrator.ts',
  'client/src/preload/index.ts',
  'client/src/preload/ipc-error.ts',
];

/** Кириллица (основной блок + дополнение). */
const CYRILLIC_RE = /[\u0400-\u04FF]/;

/** Технический маркер с непустым обоснованием. */
const TECHNICAL_MARKER_RE = /\/\/\s*i18n:\s*technical\s+[—–-]\s+\S/;

/** Префикс пути рендерера (относительно корня репозитория, posix-разделители). */
const RENDERER_PREFIX = 'client/src/renderer';

/* ------------------------------------------------------------------ *
 * Чистые функции разбора (TS AST).
 * ------------------------------------------------------------------ */

function sourceFile(relFile: string, text: string): ts.SourceFile {
  return ts.createSourceFile(relFile, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function lineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1;
}

function endLineOf(sf: ts.SourceFile, node: ts.Node): number {
  return sf.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
}

/** Есть ли маркер с обоснованием в строке литерала или на соседней строке. */
function hasTechnicalMarker(text: string, startLine: number, endLine: number): boolean {
  const lines = text.split(/\r?\n/);
  const from = Math.max(1, startLine - 1);
  const to = Math.min(lines.length, endLine + 1);
  for (let line = from; line <= to; line += 1) {
    if (TECHNICAL_MARKER_RE.test(lines[line - 1] ?? '')) return true;
  }
  return false;
}

/**
 * Склеенный литеральный текст выражения (`string`, шаблон, конкатенация `+`);
 * `null` — выражение не литерал (или шаблон без статического текста).
 */
function literalText(node: ts.Expression | undefined): string | null {
  if (node === undefined) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    let text = node.head.text;
    for (const span of node.templateSpans) text += span.literal.text;
    return text === '' ? null : text;
  }
  if (ts.isParenthesizedExpression(node)) return literalText(node.expression);
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = literalText(node.left);
    const right = literalText(node.right);
    if (left === null && right === null) return null;
    return (left ?? '') + (right ?? '');
  }
  return null;
}

/** Имя свойства объектного литерала (Identifier/StringLiteral/NumericLiteral). */
function propertyName(prop: ts.PropertyAssignment): string {
  const name = prop.name;
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text;
  }
  return name.getText();
}

/* ------------------------------------------------------------------ *
 * Правило 1: runtime-импорт кода рендерера в main/preload.
 * ------------------------------------------------------------------ */

function rendererImportViolations(relFile: string, text: string): string[] {
  const file = relFile.replace(/\\/g, '/');
  const sf = sourceFile(file, text);
  const out: string[] = [];

  const isRenderer = (specifier: string): boolean => {
    if (!specifier.startsWith('.')) return false;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), specifier));
    return resolved === RENDERER_PREFIX || resolved.startsWith(`${RENDERER_PREFIX}/`);
  };

  const push = (node: ts.Node, specifier: string, kind: string): void => {
    out.push(`строка ${lineOf(sf, node)}: runtime-${kind} рендерера ${specifier}`);
  };

  const importIsTypeOnly = (decl: ts.ImportDeclaration): boolean => {
    const clause = decl.importClause;
    if (clause === undefined) return false;
    if (clause.isTypeOnly) return true;
    if (clause.name !== undefined) return false;
    const bindings = clause.namedBindings;
    if (bindings === undefined) return false;
    if (ts.isNamespaceImport(bindings)) return false;
    return bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
  };

  const exportIsTypeOnly = (decl: ts.ExportDeclaration): boolean => {
    if (decl.isTypeOnly) return true;
    if (decl.exportClause !== undefined && ts.isNamedExports(decl.exportClause)) {
      return (
        decl.exportClause.elements.length > 0 &&
        decl.exportClause.elements.every((el) => el.isTypeOnly)
      );
    }
    return false;
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      if (!importIsTypeOnly(node) && isRenderer(node.moduleSpecifier.text)) {
        push(node, node.moduleSpecifier.text, 'импорт');
      }
    }
    if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      if (!exportIsTypeOnly(node) && isRenderer(node.moduleSpecifier.text)) {
        push(node, node.moduleSpecifier.text, 'реэкспорт');
      }
    }
    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      const expr = node.moduleReference.expression;
      if (ts.isStringLiteral(expr) && isRenderer(expr.text)) {
        push(node, expr.text, 'импорт require');
      }
    }
    if (ts.isCallExpression(node)) {
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      if (isRequire || isDynamicImport) {
        const arg = node.arguments[0];
        if (arg !== undefined && ts.isStringLiteral(arg) && isRenderer(arg.text)) {
          push(node, arg.text, isDynamicImport ? 'динамический импорт' : 'require');
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

/* ------------------------------------------------------------------ *
 * Правило 2: кириллические литералы без технического маркера.
 * ------------------------------------------------------------------ */

function cyrillicLiteralViolations(relFile: string, text: string): string[] {
  const sf = sourceFile(relFile, text);
  const out: string[] = [];

  const check = (node: ts.Node, literal: string): void => {
    if (!CYRILLIC_RE.test(literal)) return;
    const start = lineOf(sf, node);
    const end = endLineOf(sf, node);
    if (hasTechnicalMarker(text, start, end)) return;
    const sample = literal.replace(/\s+/g, ' ').trim().slice(0, 80);
    out.push(`строка ${start}: кириллический литерал без технического маркера: «${sample}»`);
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
    ) {
      check(node, node.text);
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

/* ------------------------------------------------------------------ *
 * Правило 3: литеральные подписи в dialog.show*Dialog.
 * ------------------------------------------------------------------ */

function dialogLabelViolations(relFile: string, text: string): string[] {
  const sf = sourceFile(relFile, text);
  const out: string[] = [];

  const declarations: ts.VariableDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer !== undefined
    ) {
      declarations.push(node);
    }
    ts.forEachChild(node, collect);
  };
  collect(sf);

  const resolveIdentifier = (
    expr: ts.Expression,
    beforePos: number,
    seen: Set<ts.Node>,
  ): ts.Expression => {
    if (!ts.isIdentifier(expr) || seen.has(expr)) return expr;
    seen.add(expr);
    let best: ts.VariableDeclaration | undefined;
    for (const decl of declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === expr.text && decl.getStart(sf) < beforePos) {
        if (best === undefined || decl.getStart(sf) > best.getStart(sf)) best = decl;
      }
    }
    if (best?.initializer === undefined) return expr;
    return resolveIdentifier(best.initializer, beforePos, seen);
  };

  const report = (node: ts.Node, kind: string, callName: string): void => {
    out.push(`строка ${lineOf(sf, node)}: литеральный ${kind} в диалоге ${callName}`);
  };

  const inspectFilters = (expr: ts.Expression, callName: string, pos: number): void => {
    const resolved = resolveIdentifier(expr, pos, new Set());
    if (!ts.isArrayLiteralExpression(resolved)) return;
    for (const element of resolved.elements) {
      if (!ts.isObjectLiteralExpression(element)) continue;
      for (const prop of element.properties) {
        if (!ts.isPropertyAssignment(prop)) continue;
        if (propertyName(prop) !== 'name') continue;
        const literal = literalText(prop.initializer);
        if (literal !== null) report(prop, 'имя фильтра', callName);
      }
    }
  };

  const inspectOptions = (expr: ts.Expression, callName: string, pos: number): void => {
    const resolved = resolveIdentifier(expr, pos, new Set());
    if (!ts.isObjectLiteralExpression(resolved)) return;
    for (const prop of resolved.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const name = propertyName(prop);
      if (name === 'title') {
        const literal = literalText(prop.initializer);
        if (literal !== null) report(prop, 'title', callName);
      }
      if (name === 'filters') inspectFilters(prop.initializer, callName, pos);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const calleeName = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : ts.isIdentifier(node.expression)
          ? node.expression.text
          : '';
      if (/^show\w*Dialog$/.test(calleeName)) {
        for (const arg of node.arguments) inspectOptions(arg, calleeName, node.getStart(sf));
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

/* ------------------------------------------------------------------ *
 * Правило 4: поля пользовательского текста в контракте и результатах IPC.
 * ------------------------------------------------------------------ */

/**
 * Имена полей пользовательского текста в контракте и результатах IPC.
 * Линия включения по данным: пустая линия — красный (`dataLineViolations`).
 */
const USER_TEXT_RESULT_FIELDS: readonly string[] = ['error', 'reason', 'message'];

/** Префикс путей файлов IPC, результаты которых проверяет правило 4. */
const IPC_RESULT_PREFIX = 'client/src/main/ipc/';

function typeContainsString(type: ts.TypeNode | undefined): boolean {
  if (type === undefined) return false;
  if (type.kind === ts.SyntaxKind.StringKeyword) return true;
  if (ts.isUnionTypeNode(type)) return type.types.some((member) => typeContainsString(member));
  return false;
}

/** `message` вложен в `error`-объект конверта ошибки IPC — технический текст Error. */
function isTechnicalErrorMessage(node: ts.PropertySignature): boolean {
  if (!(ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) return false;
  if (node.name.text !== 'message') return false;
  let current: ts.Node | undefined = node.parent;
  while (current !== undefined) {
    if (
      ts.isPropertySignature(current) &&
      (ts.isIdentifier(current.name) || ts.isStringLiteral(current.name)) &&
      current.name.text === 'error'
    ) {
      return true;
    }
    current = current.parent;
  }
  return false;
}

function contractTextFieldViolations(relFile: string, text: string): string[] {
  const sf = sourceFile(relFile, text);
  const out: string[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isPropertySignature(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      USER_TEXT_RESULT_FIELDS.includes(node.name.text) &&
      typeContainsString(node.type) &&
      !isTechnicalErrorMessage(node)
    ) {
      out.push(
        `строка ${lineOf(sf, node)}: поле ${node.name.text}: string — пользовательский текст в контракте IPC`,
      );
    }
    if (
      ts.isPropertyAssignment(node) &&
      (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
      USER_TEXT_RESULT_FIELDS.includes(node.name.text)
    ) {
      const literal = literalText(node.initializer);
      if (literal !== null && literal.trim() !== '') {
        const start = lineOf(sf, node);
        const end = endLineOf(sf, node);
        if (!hasTechnicalMarker(text, start, end)) {
          out.push(
            `строка ${start}: литерал в поле ${node.name.text} — пользовательский текст в результате IPC без технического маркера: «${literal.replace(/\s+/g, ' ').trim().slice(0, 80)}»`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

function isExactPromiseOfString(type: ts.TypeNode | undefined): boolean {
  if (type === undefined || !ts.isTypeReferenceNode(type)) return false;
  const name = ts.isIdentifier(type.typeName) ? type.typeName.text : type.typeName.getText();
  if (name !== 'Promise') return false;
  if (type.typeArguments === undefined || type.typeArguments.length !== 1) return false;
  return type.typeArguments[0]!.kind === ts.SyntaxKind.StringKeyword;
}

interface PromiseStringMethod {
  name: string;
  line: number;
}

function promiseStringMethods(sf: ts.SourceFile): PromiseStringMethod[] {
  const entries: PromiseStringMethod[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isInterfaceDeclaration(node) && node.name.text === 'EtnApi') {
      const walk = (child: ts.Node): void => {
        if (
          ts.isMethodSignature(child) &&
          (ts.isIdentifier(child.name) || ts.isStringLiteral(child.name)) &&
          isExactPromiseOfString(child.type)
        ) {
          entries.push({ name: child.name.text, line: lineOf(sf, child) });
        } else if (
          ts.isPropertySignature(child) &&
          child.type !== undefined &&
          ts.isFunctionTypeNode(child.type) &&
          isExactPromiseOfString(child.type.type)
        ) {
          entries.push({ name: child.name.getText(sf), line: lineOf(sf, child) });
        }
        ts.forEachChild(child, walk);
      };
      walk(node);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return entries;
}

/** Методы `EtnApi`, возвращающие точный `Promise<string>`. */
function promiseStringMethodNames(relFile: string, text: string): string[] {
  const sf = sourceFile(relFile, text);
  return promiseStringMethods(sf).map((entry) => entry.name);
}

function contractPromiseStringViolations(
  relFile: string,
  text: string,
  allowed: readonly string[],
): string[] {
  const sf = sourceFile(relFile, text);
  const allowedSet = new Set(allowed);
  return promiseStringMethods(sf)
    .filter((entry) => !allowedSet.has(entry.name))
    .map(
      (entry) =>
        `строка ${entry.line}: метод ${entry.name} возвращает Promise<string> — пользовательский текст должен собирать рендерер`,
    );
}

/** Разрешённые методы не потерялись: каждая запись есть в EtnApi. */
function allowedMethodViolations(allowed: readonly string[], methods: readonly string[]): string[] {
  const known = new Set(methods);
  return allowed
    .filter((name) => !known.has(name))
    .map((name) => `${name}: разрешённый метод Promise<string> не найден в EtnApi`);
}

/* ------------------------------------------------------------------ *
 * Правило 5: new Error(<литерал>) без code/details и маркера.
 * ------------------------------------------------------------------ */

function hasCodeOrDetails(node: ts.Node, sf: ts.SourceFile): boolean {
  let current: ts.Node = node;
  while (current.parent !== undefined && ts.isParenthesizedExpression(current.parent)) {
    current = current.parent;
  }
  const parent = current.parent;
  if (parent === undefined || !ts.isCallExpression(parent)) return false;
  if (!/(?:^|\.)Object\.assign$/.test(parent.expression.getText(sf))) return false;
  for (let index = 1; index < parent.arguments.length; index += 1) {
    const arg = parent.arguments[index]!;
    if (!ts.isObjectLiteralExpression(arg)) continue;
    for (const prop of arg.properties) {
      if (!ts.isPropertyAssignment(prop)) continue;
      const name = propertyName(prop);
      if (name === 'code' || name === 'details') return true;
    }
  }
  return false;
}

function newErrorLiteralViolations(relFile: string, text: string): string[] {
  const sf = sourceFile(relFile, text);
  const out: string[] = [];

  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Error'
    ) {
      const literal = literalText(node.arguments?.[0]);
      if (literal !== null && literal.trim() !== '') {
        const start = lineOf(sf, node);
        const end = endLineOf(sf, node);
        if (!hasTechnicalMarker(text, start, end) && !hasCodeOrDetails(node, sf)) {
          out.push(
            `строка ${start}: new Error(«${literal.replace(/\s+/g, ' ').trim().slice(0, 80)}») без code/details и технического маркера`,
          );
        }
      }
    }
    ts.forEachChild(node, visit);
  };

  visit(sf);
  return out;
}

/* ------------------------------------------------------------------ *
 * Линии включения и самопроверка.
 * ------------------------------------------------------------------ */

function lineNonEmptyViolations(lineName: string, values: readonly string[]): string[] {
  return values.length === 0 ? [`линия ${lineName} пуста — перечень не сокращается до нуля`] : [];
}

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'runtime import из renderer — красный',
    run: () =>
      assert.deepEqual(
        rendererImportViolations('client/src/main/ipc/x.ts', "import { errText } from '../../renderer/lib/dom.js';\n"),
        ['строка 1: runtime-импорт рендерера ../../renderer/lib/dom.js'],
      ),
  },
  {
    name: 'import type из renderer — чисто',
    run: () =>
      assert.deepEqual(
        rendererImportViolations('client/src/main/ipc/x.ts', "import type { OpenResult } from '../../renderer/lib/dom.js';\n"),
        [],
      ),
  },
  {
    name: 'named type-only import из renderer — чисто',
    run: () =>
      assert.deepEqual(
        rendererImportViolations(
          'client/src/main/ipc/x.ts',
          "import { type OpenErrorCode, type DialogLabels } from '../../renderer/lib/dom.js';\n",
        ),
        [],
      ),
  },
  {
    name: 'динамический import renderer — красный',
    run: () =>
      assert.deepEqual(
        rendererImportViolations(
          'client/src/main/ipc/x.ts',
          "const m = await import('../../renderer/lib/dom.js');\n",
        ),
        ['строка 1: runtime-динамический импорт рендерера ../../renderer/lib/dom.js'],
      ),
  },
  {
    name: 'require renderer — красный',
    run: () =>
      assert.deepEqual(
        rendererImportViolations(
          'client/src/main/ipc/x.ts',
          "const m = require('../../renderer/lib/dom.js');\n",
        ),
        ['строка 1: runtime-require рендерера ../../renderer/lib/dom.js'],
      ),
  },
  {
    name: 'обычный импорт main — чисто',
    run: () =>
      assert.deepEqual(
        rendererImportViolations(
          'client/src/main/ipc/x.ts',
          "import { openPathShell } from './open-target.js';\n",
        ),
        [],
      ),
  },
  {
    name: 'кириллический литерал без маркера — красный',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations('client/src/main/x.ts', "export const x = 'русский текст';\n"),
        ['строка 1: кириллический литерал без технического маркера: «русский текст»'],
      ),
  },
  {
    name: 'кириллический литерал с маркером в той же строке — чисто',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations(
          'client/src/main/x.ts',
          "export const x = 'русский текст'; // i18n: technical — диагностика\n",
        ),
        [],
      ),
  },
  {
    name: 'кириллический литерал с маркером без обоснования — красный',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations(
          'client/src/main/x.ts',
          "export const x = 'русский текст'; // i18n: technical —\n",
        ),
        ['строка 1: кириллический литерал без технического маркера: «русский текст»'],
      ),
  },
  {
    name: 'кириллический комментарий — не литерал, чисто',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations('client/src/main/x.ts', '// русский комментарий\nexport const x = 1;\n'),
        [],
      ),
  },
  {
    name: 'многострочный шаблон с маркером в конце — чисто',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations(
          'client/src/main/x.ts',
          'export const x = `русский\nтекст`; // i18n: technical — диагностика\n',
        ),
        [],
      ),
  },
  {
    name: 'английский литерал — чисто',
    run: () =>
      assert.deepEqual(
        cyrillicLiteralViolations('client/src/main/x.ts', "export const x = 'diagnostic only';\n"),
        [],
      ),
  },
  {
    name: 'литеральный title в showSaveDialog — красный',
    run: () =>
      assert.deepEqual(
        dialogLabelViolations(
          'client/src/main/ipc/x.ts',
          "dialog.showSaveDialog({ title: 'Save PDF' });\n",
        ),
        ['строка 1: литеральный title в диалоге showSaveDialog'],
      ),
  },
  {
    name: 'литеральное имя фильтра в showOpenDialog — красный',
    run: () =>
      assert.deepEqual(
        dialogLabelViolations(
          'client/src/main/ipc/x.ts',
          "dialog.showOpenDialog({ filters: [{ name: 'Archives', extensions: ['zip'] }] });\n",
        ),
        ['строка 1: литеральный имя фильтра в диалоге showOpenDialog'],
      ),
  },
  {
    name: 'подписи из DialogLabels — чисто',
    run: () =>
      assert.deepEqual(
        dialogLabelViolations(
          'client/src/main/ipc/x.ts',
          'const opts = { title: labels.title, filters: labels.filterName ? [{ name: labels.filterName, extensions: [\'pdf\'] }] : [] };\ndialog.showSaveDialog(win, opts);\n',
        ),
        [],
      ),
  },
  {
    name: 'литералы в opts-переменной showSaveDialog — красный',
    run: () =>
      assert.deepEqual(
        dialogLabelViolations(
          'client/src/main/ipc/x.ts',
          "const opts = { title: 'Save' };\ndialog.showSaveDialog(win, opts);\n",
        ),
        ['строка 1: литеральный title в диалоге showSaveDialog'],
      ),
  },
  {
    name: 'поле error: string в контракте — красный',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/contract.ts',
          'export interface X {\n  error: string;\n}\n',
        ),
        ['строка 2: поле error: string — пользовательский текст в контракте IPC'],
      ),
  },
  {
    name: 'поле reason: string в контракте — красный',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/contract.ts',
          'export interface X {\n  reason: string | null;\n}\n',
        ),
        ['строка 2: поле reason: string — пользовательский текст в контракте IPC'],
      ),
  },
  {
    name: 'поле reason-union и error-объект — чисто',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/contract.ts',
          "export interface X { reason: 'unauthorized' | 'not-found'; error: { code: string }; }\n",
        ),
        [],
      ),
  },
  {
    name: 'комментарий с error: string — не поле, чисто',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations('client/src/main/ipc/contract.ts', '// error: string\nexport const x = 1;\n'),
        [],
      ),
  },
  {
    name: 'поле message: string в контракте — красный',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/contract.ts',
          'export interface X {\n  message: string;\n}\n',
        ),
        ['строка 2: поле message: string — пользовательский текст в контракте IPC'],
      ),
  },
  {
    name: 'литерал в поле message результата IPC — красный',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/open-target.ts',
          "export function f() {\n  return { kind: 'refused', code: 'empty_target', message: 'Please enter a link' };\n}\n",
        ),
        ['строка 2: литерал в поле message — пользовательский текст в результате IPC без технического маркера: «Please enter a link»'],
      ),
  },
  {
    name: 'message в конверте error — техническое поле, чисто',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/contract.ts',
          'export interface IpcErrorEnvelope { error: { name: string; message: string }; }\n',
        ),
        [],
      ),
  },
  {
    name: 'литерал в поле message с техническим маркером — чисто',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/x.ts',
          "export function f() {\n  return { message: 'bad etnimg url' }; // i18n: technical — HTTP-диагностика\n}\n",
        ),
        [],
      ),
  },
  {
    name: 'технические поля результата IPC — чисто',
    run: () =>
      assert.deepEqual(
        contractTextFieldViolations(
          'client/src/main/ipc/x.ts',
          "export function f() {\n  return { status: 'error', code: 'empty_path' };\n}\n",
        ),
        [],
      ),
  },
  {
    name: 'Promise<string> у разрешённого draftSave — чисто',
    run: () =>
      assert.deepEqual(
        contractPromiseStringViolations(
          'client/src/main/ipc/contract.ts',
          'export interface EtnApi { ui: { draftSave(input: { id: string }): Promise<string>; }; }\n',
          ['draftSave'],
        ),
        [],
      ),
  },
  {
    name: 'Promise<string> у нового метода — красный',
    run: () =>
      assert.deepEqual(
        contractPromiseStringViolations(
          'client/src/main/ipc/contract.ts',
          'export interface EtnApi { ui: { draftList(): Promise<string>; }; }\n',
          ['draftSave'],
        ),
        ['строка 1: метод draftList возвращает Promise<string> — пользовательский текст должен собирать рендерер'],
      ),
  },
  {
    name: 'Promise<string | null> — не точный текст, чисто',
    run: () =>
      assert.deepEqual(
        contractPromiseStringViolations(
          'client/src/main/ipc/contract.ts',
          'export interface EtnApi { ui: { getState(): Promise<string | null>; }; }\n',
          ['draftSave'],
        ),
        [],
      ),
  },
  {
    name: 'new Error(<литерал>) без маркера — красный',
    run: () =>
      assert.deepEqual(
        newErrorLiteralViolations('client/src/main/x.ts', "export function f(): void { throw new Error('user text'); }\n"),
        ['строка 1: new Error(«user text») без code/details и технического маркера'],
      ),
  },
  {
    name: 'new Error(<литерал>) с маркером — чисто',
    run: () =>
      assert.deepEqual(
        newErrorLiteralViolations(
          'client/src/main/x.ts',
          "export function f(): void { throw new Error('user text'); } // i18n: technical — диагностика\n",
        ),
        [],
      ),
  },
  {
    name: 'new Error(<литерал>) в Object.assign с code — чисто',
    run: () =>
      assert.deepEqual(
        newErrorLiteralViolations(
          'client/src/main/x.ts',
          "export const e = Object.assign(new Error('user text'), { code: 'E' });\n",
        ),
        [],
      ),
  },
  {
    name: 'new EtnError(<литерал>) — не new Error, чисто',
    run: () =>
      assert.deepEqual(
        newErrorLiteralViolations('client/src/main/x.ts', "export const e = new EtnError('INTERNAL', 'x');\n"),
        [],
      ),
  },
  {
    name: 'new Error(переменная) — не литерал, чисто',
    run: () =>
      assert.deepEqual(
        newErrorLiteralViolations('client/src/main/x.ts', "export function f(): void { const m = 'x'; throw new Error(m); }\n"),
        [],
      ),
  },
  {
    name: 'линия данных: пустая — красный',
    run: () =>
      assert.deepEqual(lineNonEmptyViolations('fixtureLine', []), [
        'линия fixtureLine пуста — перечень не сокращается до нуля',
      ]),
  },
  {
    name: 'линия данных: непустая — чисто',
    run: () => assert.deepEqual(lineNonEmptyViolations('fixtureLine', ['a']), []),
  },
  {
    name: 'разрешённые методы: запись вне EtnApi — красный',
    run: () =>
      assert.deepEqual(allowedMethodViolations(['draftSave'], []), [
        'draftSave: разрешённый метод Promise<string> не найден в EtnApi',
      ]),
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
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'runtime import из renderer — красный',
  'import type из renderer — чисто',
  'named type-only import из renderer — чисто',
  'динамический import renderer — красный',
  'require renderer — красный',
  'обычный импорт main — чисто',
  'кириллический литерал без маркера — красный',
  'кириллический литерал с маркером в той же строке — чисто',
  'кириллический литерал с маркером без обоснования — красный',
  'кириллический комментарий — не литерал, чисто',
  'многострочный шаблон с маркером в конце — чисто',
  'английский литерал — чисто',
  'литеральный title в showSaveDialog — красный',
  'литеральное имя фильтра в showOpenDialog — красный',
  'подписи из DialogLabels — чисто',
  'литералы в opts-переменной showSaveDialog — красный',
  'поле error: string в контракте — красный',
  'поле reason: string в контракте — красный',
  'поле reason-union и error-объект — чисто',
  'комментарий с error: string — не поле, чисто',
  'поле message: string в контракте — красный',
  'литерал в поле message результата IPC — красный',
  'message в конверте error — техническое поле, чисто',
  'литерал в поле message с техническим маркером — чисто',
  'технические поля результата IPC — чисто',
  'Promise<string> у разрешённого draftSave — чисто',
  'Promise<string> у нового метода — красный',
  'Promise<string | null> — не точный текст, чисто',
  'new Error(<литерал>) без маркера — красный',
  'new Error(<литерал>) с маркером — чисто',
  'new Error(<литерал>) в Object.assign с code — чисто',
  'new EtnError(<литерал>) — не new Error, чисто',
  'new Error(переменная) — не литерал, чисто',
  'линия данных: пустая — красный',
  'линия данных: непустая — чисто',
  'разрешённые методы: запись вне EtnApi — красный',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

/** Линия кейсов: пустая линия, снятый кейс и кейс вне линии — красный. */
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

/** Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Нарушения линий включения по данным. */
function dataLineViolations(): string[] {
  return [
    ...lineNonEmptyViolations('SCAN_ROOTS', SCAN_ROOTS),
    ...lineNonEmptyViolations('ALLOWED_PROMISE_STRING_METHODS', ALLOWED_PROMISE_STRING_METHODS),
    ...lineNonEmptyViolations('DIRECT_REAL_FILES', DIRECT_REAL_FILES),
    ...lineNonEmptyViolations('USER_TEXT_RESULT_FIELDS', USER_TEXT_RESULT_FIELDS),
    ...lineNonEmptyViolations('SELF_CHECK_CASES', SELF_CHECK_CASES.map((c) => c.name)),
    ...lineNonEmptyViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE),
    ...lineNonEmptyViolations('GUARD_POSITIVE_CHECKS', GUARD_POSITIVE_CHECKS.map((c) => c.name)),
    ...lineNonEmptyViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE),
  ];
}

/** Линии включения по данным не пусты, корни и файлы существуют. */
function assertNonEmptyLines(): void {
  const violations = dataLineViolations();
  assert.deepEqual(violations, [], violations.join('\n'));
  for (const rel of SCAN_ROOTS) {
    assert.ok(fs.statSync(path.join(REPO_ROOT, rel)).isDirectory(), `корень сканирования ${rel} не найден`);
  }
  for (const rel of DIRECT_REAL_FILES) {
    assert.ok(fs.statSync(path.join(REPO_ROOT, rel)).isFile(), `файл прямого чтения ${rel} не найден`);
  }
}

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки или
 * самого `it` (либо его якоря в первом `it`) краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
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
      /const assertionViolations = assertionCountViolations\(probe\.name, before, selfCheckAssertions\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.deepEqual\(\s*caseLineViolations\('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /assert\.deepEqual\(\s*caseLineViolations\('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);/,
    reason: 'якорная сверка позитивов-мета в первом it снята или изменена',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
];

/* ------------------------------------------------------------------ *
 * Сканирование реальных файлов.
 * ------------------------------------------------------------------ */

function listSourceFiles(): string[] {
  const result: string[] = [];
  const walk = (relDir: string): void => {
    const absDir = path.join(REPO_ROOT, relDir);
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      const rel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) walk(rel);
      else if (entry.isFile() && entry.name.endsWith('.ts')) result.push(rel);
    }
  };
  for (const root of SCAN_ROOTS) walk(root);
  return result.sort();
}

const SOURCE_FILES: readonly string[] = listSourceFiles();

function readSource(relFile: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relFile), 'utf8');
}

describe('сторож: main и preload не собирают пользовательский текст (e0c0ef0c)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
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
      const assertionViolations = assertionCountViolations(probe.name, before, selfCheckAssertions);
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

  it('main и preload не импортируют рендерер во время исполнения', () => {
    const violations = SOURCE_FILES.flatMap((rel) => rendererImportViolations(rel, readSource(rel)));
    assert.deepEqual(violations, [], violations.join('\n'));
    // Независимое прямое чтение горячих файлов — не через общий список.
    for (const rel of DIRECT_REAL_FILES) {
      const direct = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const directViolations = rendererImportViolations(rel, direct);
      assert.deepEqual(directViolations, [], `${rel}: ${directViolations.join('\n')}`);
    }
  });

  it('в main и preload нет кириллических литералов без технического маркера', () => {
    const violations = SOURCE_FILES.flatMap((rel) =>
      cyrillicLiteralViolations(rel, readSource(rel)),
    );
    assert.deepEqual(violations, [], violations.join('\n'));
    for (const rel of DIRECT_REAL_FILES) {
      const direct = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const directViolations = cyrillicLiteralViolations(rel, direct);
      assert.deepEqual(directViolations, [], `${rel}: ${directViolations.join('\n')}`);
    }
  });

  it('нативные диалоги main получают подписи параметрами, не литералами', () => {
    const violations = SOURCE_FILES.flatMap((rel) => dialogLabelViolations(rel, readSource(rel)));
    assert.deepEqual(violations, [], violations.join('\n'));
    for (const rel of DIRECT_REAL_FILES) {
      const direct = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const directViolations = dialogLabelViolations(rel, direct);
      assert.deepEqual(directViolations, [], `${rel}: ${directViolations.join('\n')}`);
    }
  });

  it('контракт и результаты IPC не содержат строковых полей пользовательского текста', () => {
    const ipcFiles = SOURCE_FILES.filter((rel) => rel.startsWith(IPC_RESULT_PREFIX));
    assert.ok(
      ipcFiles.includes('client/src/main/ipc/contract.ts'),
      'в списке файлов IPC нет contract.ts — линия включения пуста',
    );
    const commonViolations = ipcFiles.flatMap((rel) =>
      contractTextFieldViolations(rel, readSource(rel)),
    );
    assert.deepEqual(commonViolations, [], commonViolations.join('\n'));
    // Независимое прямое чтение файлов IPC — не через общий список.
    for (const rel of ipcFiles) {
      const direct = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const directViolations = contractTextFieldViolations(rel, direct);
      assert.deepEqual(directViolations, [], `${rel}: ${directViolations.join('\n')}`);
    }
  });

  it('контракт IPC: Promise<string> только у разрешённых методов-идентификаторов', () => {
    const direct = fs.readFileSync(CONTRACT_TS, 'utf8');
    const directViolations = contractPromiseStringViolations(
      'client/src/main/ipc/contract.ts',
      direct,
      ALLOWED_PROMISE_STRING_METHODS,
    );
    assert.deepEqual(directViolations, [], directViolations.join('\n'));
    const methods = promiseStringMethodNames('client/src/main/ipc/contract.ts', direct);
    const stale = allowedMethodViolations(ALLOWED_PROMISE_STRING_METHODS, methods);
    assert.deepEqual(stale, [], stale.join('\n'));
    const common = contractPromiseStringViolations(
      'client/src/main/ipc/contract.ts',
      readSource('client/src/main/ipc/contract.ts'),
      ALLOWED_PROMISE_STRING_METHODS,
    );
    assert.deepEqual(common, directViolations);
  });

  it('main и preload не бросают new Error(<литерал>) без code/details и маркера', () => {
    const violations = SOURCE_FILES.flatMap((rel) =>
      newErrorLiteralViolations(rel, readSource(rel)),
    );
    assert.deepEqual(violations, [], violations.join('\n'));
    for (const rel of DIRECT_REAL_FILES) {
      const direct = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const directViolations = newErrorLiteralViolations(rel, direct);
      assert.deepEqual(directViolations, [], `${rel}: ${directViolations.join('\n')}`);
    }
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
const SELF_SOURCE_SKELETON_HASH = '69e20f9a06a2fa21';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'b2774fea5bbb85d9' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'main и preload не импортируют рендерер во время исполнения', hash: 'b127b4b16f3b5f15' },
  { name: 'в main и preload нет кириллических литералов без технического маркера', hash: 'ea88d0cb939459cc' },
  { name: 'нативные диалоги main получают подписи параметрами, не литералами', hash: 'addef3985a94d371' },
  { name: 'контракт и результаты IPC не содержат строковых полей пользовательского текста', hash: '7e6a1a4f587e130d' },
  { name: 'контракт IPC: Promise<string> только у разрешённых методов-идентификаторов', hash: '7808713cefb1c988' },
  { name: 'main и preload не бросают new Error(<литерал>) без code/details и маркера', hash: 'c6f33d0f20b3c1c8' },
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
