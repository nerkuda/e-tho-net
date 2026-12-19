/**
 * Сторож нетранзакционных эффектов пути записи (задача 4bbccf12, класс
 * f620a296, стандарт «Правило без теста-сторожа не считается введённым»).
 *
 * Правило. Нетранзакционный эффект (создание файла), который исполняется в
 * пути записи, обязан зарегистрировать откат
 * (`registerWriteRollback` из `domain/write-wrapper.ts`): откат SQLite файл не
 * видит, поэтому без регистрации провалившаяся транзакция или повтор при
 * `SQLITE_BUSY` оставляет файл-сироту без строки. Сегодня единственный такой
 * эффект в пути записи — `createAttachmentFileResult`
 * (`domain/attachment-service.ts`), и он откат регистрирует.
 *
 * Что считается путём записи. Функции, достижимые по статическому графу
 * вызовов от четырёх композиций `domain/write-ops.ts` (`composeThoughtsWrite`,
 * `composeThoughtCreate`, `composeThoughtBatch`, `composeThoughtCopyOutcome`):
 * это запись, исполняемая внутри `runWriteCore`/writer-задачи через фасад
 * `domain/heavy-write.ts`. Граф строится по голым идентификаторам: локальные
 * верхнеуровневые функции модуля — объявления и константы-функции
 * (`const f = (...) => ...`, `const f = function (...) {...}`) — и имена,
 * импортированные статическим относительным импортом
 * (`import { x } from './m.js'`, в том числе `as`).
 *
 * Что считается эффектом. Создание файлов: запись байтов (`writeFileSync`,
 * `appendFileSync`, `writeFile`, `appendFile`), копия (`copyFileSync`,
 * `copyFile`), поток (`createWriteStream`) и появление нового имени
 * (`renameSync`) — прямым именем, именованным импортом из `node:fs` (в том
 * числе под алиасом `as`) и через пространство/дефолт `node:fs`
 * (`import * as fs`, `import fs`). Каталоги не покрываются: `mkdirSync` в
 * список не входит — пустой каталог после отката безвреден; `symlinkSync`
 * тоже не покрыт (в пути записи не используется). Удаление
 * (`rmSync`/`unlinkSync`) правилом НЕ покрывается: откат не восстановит
 * удалённые байты, у уборки файла своя семантика (`removeStoredFile`,
 * best-effort) — это отдельный класс, не «сирота без строки».
 *
 * Границы (записаны и удержаны фикстурами):
 *   - граф не видит вызовы методов (`obj.save()`), динамический импорт/require,
 *     реэкспорт и алиасы через default/namespace импорты проекта, вызовы через
 *     переменную; эффект в таком скрытом вызове сторож не поймает;
 *   - эффект вложенной стрелочной функции приписывается охватывающей
 *     верхнеуровневой функции (метка «вне функции» не ставится); модульная
 *     константа-функция (`const f = (...) => ...` или `function (...)`) —
 *     самостоятельная верхнеуровневая функция с именем константы; эффект в
 *     методе класса или в выражении уровня модуля — «вне верхнеуровневой
 *     функции», нарушение;
 *   - проверяется наличие вызова `registerWriteRollback(` в той же
 *     верхнеуровневой функции, а не смысл undo-колбэка: что откат действительно
 *     убирает созданное, держат поведенческие тесты `write-busy-retry` и
 *     `write-rollback-savepoint`;
 *   - транзакции, открытые роутами напрямую (например,
 *     `updateAttachmentContent`), импорт/экспорт/бэкап/CLI/bootstrap/файлы
 *     пользователя в определение «путь записи» не входят: у подмены файла
 *     вложения своя компенсация (`stageFileReplacement` + `dispose`), у копий
 *     после коммита — фасад (`copyAttachmentFiles`), у уборки — best-effort.
 *     Импорт вне графа по своей природе: `applyManifest`
 *     (`domain/import-service.ts`) пишет распакованные файлы вложений внутри
 *     своей транзакции, а откат держит локальным списком этой попытки
 *     (`writtenAttachmentFiles` → `discardWrittenAttachmentFiles` в `catch`):
 *     `registerWriteRollback` там no-op — импорт не идёт через `runWriteCore`.
 *     Эту уборку сторож не проверяет, её держит `import-attachments.test.ts`
 *     (ошибка 2371b07d);
 *   - allowlist-а нет. Эффект, который обязан исполняться ПОСЛЕ коммита, живёт
 *     в фасаде (`heavy-write.ts`) вне графа композиций, а не внутри достижимой
 *     функции с исключением из правила;
 *   - линия `FIXTURE_CASE_BASELINE` ловит одностороннее снятие кейса (кейс
 *     убрали, строку линии оставили); одновременное удаление кейса и его
 *     строки (например, «эффект в методе класса в модуле пути записи») краснит
 *     якорь скелета и тексты `it`.
 *
 * Самопроверка. Логика извлечена в чистые функции над картой «модуль →
 * исходник»: `resolveRelativeModule`, `parseModule`, `collectModuleEffectSites`,
 * `reachableWritePath`, `guardViolations`. Фикстуры — таблицей: позитивы
 * (эффект без отката, в том числе через пространство `fs`, в вызванной функции
 * и за относительным импортом, в том числе под алиасом `as`), негативы
 * (эффект с откатом, эффект вне пути записи) и записанные границы; у каждой
 * линии по данным (`WRITE_PATH_ROOTS`, `FS_CREATION_CALLS`,
 * `KNOWN_EFFECT_SITES`, таблица фикстур) — проверка
 * «линия пуста — красный», а у `resolveRelativeModule` — таблица разрешения
 * `.js`-спецификатора, расширения и нормализации пути. Вакуумный гейт
 * известного сайта держит и достижимость: сайт обязан быть в графе.
 * Мутации, которые обязаны краснить: снятие `registerWriteRollback` в
 * `createAttachmentFileResult`, новый `writeFileSync` в достижимой функции,
 * вырождение списка точек входа или парсера графа (исчезновение известного
 * сайта эффекта, отказ следовать импортам, отказ переводить `.js` в `.ts`).
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Удаление якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах — зелёный.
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

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Одна ссылка «модуль → верхнеуровневая функция». */
interface FunctionRef {
  module: string;
  name: string;
}

/**
 * Точки входа пути записи: композиции записи `domain/write-ops.ts`, которые
 * фасад `domain/heavy-write.ts` исполняет внутри `runWriteCore` (пул или
 * синхронный путь). Список — данные линии: пуст или цель не найдена — красный.
 */
const WRITE_PATH_ROOTS: readonly FunctionRef[] = [
  { module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' },
  { module: 'domain/write-ops.ts', name: 'composeThoughtCreate' },
  { module: 'domain/write-ops.ts', name: 'composeThoughtBatch' },
  { module: 'domain/write-ops.ts', name: 'composeThoughtCopyOutcome' },
];

/**
 * Нетранзакционные эффекты класса «создание»: байты и новые пути. Сверка — по
 * точному имени вызова, не по подстроке (`writeFileSync` ≠ `writeFile`).
 */
const FS_CREATION_CALLS: readonly string[] = [
  'writeFileSync',
  'appendFileSync',
  'writeFile',
  'appendFile',
  'copyFileSync',
  'copyFile',
  'createWriteStream',
  'renameSync',
];

/**
 * Известный сайт эффекта в пути записи: обязан остаться в графе достижимых и с
 * откатом. Вакуумный гейт правила: если граф/парсер выродился (перестал
 * следовать импортам, потерял `.js` → `.ts`), сайт выпадет из достижимых —
 * красный.
 */
const KNOWN_EFFECT_SITES: readonly FunctionRef[] = [
  { module: 'domain/attachment-service.ts', name: 'createAttachmentFileResult' },
];

/** Имя регистратора отката в ядре записи. */
const ROLLBACK_REGISTRATION = 'registerWriteRollback';

/** Импортированные имена модуля: локальное имя → модуль и имя в нём. */
interface ImportBinding {
  module: string;
  imported: string;
}

/** Статическая карта модуля: импорты, fs-пространства, функции. */
interface ModuleFacts {
  /** Статические относительные импорты проекта. */
  imports: Map<string, ImportBinding>;
  /** Локальные имена, за которыми стоит `node:fs` (default/namespace). */
  fsNamespaces: Set<string>;
  /** Имена `node:fs` из именованного импорта: локальное имя → имя эффекта. */
  fsAliases: Map<string, string>;
  /** Верхнеуровневые функции модуля: объявления и константы-функции. */
  functions: Map<string, ts.Node>;
  source: ts.SourceFile;
}

/** Найденный нетранзакционный эффект модуля. */
interface EffectSite {
  /** Верхнеуровневая функция; `null` — эффект вне функции. */
  owner: string | null;
  /** Число строки (с 1). */
  line: number;
  /** Имена вызовов эффекта (в форме `fs.writeFileSync` при пространстве). */
  effects: string[];
}

/** Вход чистого вердикта сторожа. */
interface GuardInput {
  /** Исходники модулей: путь относительно `server/src` → текст. */
  modules: ReadonlyMap<string, string>;
  /** Точки входа пути записи. */
  roots: readonly FunctionRef[];
  /** Имена нетранзакционных эффектов класса «создание». */
  effectCalls: readonly string[];
  /** Известные сайты эффектов, обязанные существовать с откатом. */
  knownSites: readonly FunctionRef[];
}

/** Разрешить относительный импорт `.js`-спецификатора в `.ts`-модуль. */
function resolveRelativeModule(fromModule: string, specifier: string): string {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromModule), specifier));
  if (base.endsWith('.js')) return `${base.slice(0, -3)}.ts`;
  if (base.endsWith('.ts')) return base;
  return `${base}.ts`;
}

/** Разобрать модуль: импорты, fs-пространства и верхнеуровневые функции. */
function parseModule(module: string, sourceText: string): ModuleFacts {
  const source = ts.createSourceFile(
    module,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const imports = new Map<string, ImportBinding>();
  const fsNamespaces = new Set<string>();
  const fsAliases = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const specifier = statement.moduleSpecifier;
    if (!ts.isStringLiteral(specifier)) continue;
    const clause = statement.importClause;
    const bindings = clause?.namedBindings;
    if (specifier.text.startsWith('.')) {
      const target = resolveRelativeModule(module, specifier.text);
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          imports.set(element.name.text, {
            module: target,
            imported: (element.propertyName ?? element.name).text,
          });
        }
      }
    }
    if (specifier.text === 'node:fs' || specifier.text === 'fs') {
      if (clause?.name !== undefined) fsNamespaces.add(clause.name.text);
      if (bindings !== undefined && ts.isNamespaceImport(bindings)) {
        fsNamespaces.add(bindings.name.text);
      }
      if (bindings !== undefined && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          fsAliases.set(element.name.text, (element.propertyName ?? element.name).text);
        }
      }
    }
  }
  const functions = new Map<string, ts.Node>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name !== undefined) {
      functions.set(statement.name.text, statement);
      continue;
    }
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        const name = moduleFunctionName(declaration);
        if (name !== null) functions.set(name, declaration.initializer!);
      }
    }
  }
  return { imports, fsNamespaces, fsAliases, functions, source };
}

/**
 * Имя модульной константы-функции (`const f = (...) => ...` или
 * `const f = function (...) {...}`); `null` — объявление не такого вида.
 */
function moduleFunctionName(declaration: ts.VariableDeclaration): string | null {
  if (!ts.isIdentifier(declaration.name)) return null;
  const initializer = declaration.initializer;
  if (initializer === undefined) return null;
  if (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer)) return null;
  const list = declaration.parent;
  if (!ts.isVariableDeclarationList(list)) return null;
  const statement = list.parent;
  if (!ts.isVariableStatement(statement) || !ts.isSourceFile(statement.parent)) return null;
  return declaration.name.text;
}

/** Имя нетранзакционного эффекта в вызове; `null` — не эффект. */
function effectCallName(
  facts: ModuleFacts,
  call: ts.CallExpression,
  effectCalls: readonly string[],
): string | null {
  const expression = call.expression;
  if (ts.isIdentifier(expression)) {
    if (effectCalls.includes(expression.text)) {
      return expression.text;
    }
    // Именованный импорт `node:fs`, в том числе под алиасом: локальное имя
    // узнаётся по имени эффекта, объявленному в импорте.
    const importedFromFs = facts.fsAliases.get(expression.text);
    if (importedFromFs !== undefined && effectCalls.includes(importedFromFs)) {
      return importedFromFs;
    }
  }
  if (
    ts.isPropertyAccessExpression(expression) &&
    ts.isIdentifier(expression.expression) &&
    facts.fsNamespaces.has(expression.expression.text) &&
    effectCalls.includes(expression.name.text)
  ) {
    return `${expression.expression.text}.${expression.name.text}`;
  }
  return null;
}

/** Верхнеуровневая функция, охватывающая узел; `null` — вне функции модуля. */
function topLevelOwner(node: ts.Node): string | null {
  let current: ts.Node | undefined = node;
  while (current !== undefined) {
    if (
      ts.isFunctionDeclaration(current) &&
      current.parent !== undefined &&
      ts.isSourceFile(current.parent) &&
      current.name !== undefined
    ) {
      return current.name.text;
    }
    if (ts.isVariableDeclaration(current)) {
      const name = moduleFunctionName(current);
      if (name !== null) return name;
    }
    current = current.parent;
  }
  return null;
}

/** Все нетранзакционные эффекты модуля с их верхнеуровневым владельцем. */
function collectModuleEffectSites(
  facts: ModuleFacts,
  effectCalls: readonly string[],
): EffectSite[] {
  const byOwner = new Map<string | null, EffectSite>();
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const effect = effectCallName(facts, node, effectCalls);
      if (effect !== null) {
        const owner = topLevelOwner(node);
        const existing = byOwner.get(owner);
        const line = facts.source.getLineAndCharacterOfPosition(node.getStart(facts.source)).line + 1;
        if (existing === undefined) {
          byOwner.set(owner, { owner, line, effects: [effect] });
        } else if (!existing.effects.includes(effect)) {
          existing.effects.push(effect);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(facts.source);
  return [...byOwner.values()];
}

/** Голые идентификаторы, вызываемые в теле функции. */
function calledIdentifiers(fn: ts.Node): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      names.push(node.expression.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return names;
}

/** Регистрирует ли функция откат (вызов `registerWriteRollback(`). */
function registersRollback(fn: ts.Node): boolean {
  let found = false;
  const visit = (node: ts.Node): void => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === ROLLBACK_REGISTRATION
    ) {
      found = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(fn);
  return found;
}

/** Достижимые от точек входа функции пути записи (ключ `модуль::функция`). */
function reachableWritePath(
  parsed: ReadonlyMap<string, ModuleFacts>,
  roots: readonly FunctionRef[],
): Set<string> {
  const reachable = new Set<string>();
  const stack: FunctionRef[] = [...roots];
  while (stack.length > 0) {
    const ref = stack.pop()!;
    const key = `${ref.module}::${ref.name}`;
    if (reachable.has(key)) continue;
    const facts = parsed.get(ref.module);
    const fn = facts?.functions.get(ref.name);
    if (facts === undefined || fn === undefined) continue;
    reachable.add(key);
    for (const called of calledIdentifiers(fn)) {
      const local = facts.functions.get(called);
      if (local !== undefined) {
        stack.push({ module: ref.module, name: called });
        continue;
      }
      const imported = facts.imports.get(called);
      if (imported !== undefined) {
        stack.push({ module: imported.module, name: imported.imported });
      }
    }
  }
  return reachable;
}

/**
 * Вердикт сторожа: список нарушений (пусто — чисто). Чистая функция над
 * исходниками: так её проверяют фикстуры, не завися от текущего дерева.
 */
function guardViolations(input: GuardInput): string[] {
  const violations: string[] = [];
  if (input.roots.length === 0) {
    violations.push('линия точек входа пути записи пуста — правило нечего проверять');
  }
  if (input.effectCalls.length === 0) {
    violations.push('линия нетранзакционных эффектов пуста — правило нечего искать');
  }
  if (input.knownSites.length === 0) {
    violations.push('линия известных сайтов эффекта пуста — вакуумный гейт снят');
  }
  if (violations.length > 0) return violations;

  const parsed = new Map<string, ModuleFacts>();
  for (const [module, sourceText] of input.modules) {
    parsed.set(module, parseModule(module, sourceText));
  }

  for (const root of input.roots) {
    const facts = parsed.get(root.module);
    if (facts === undefined) {
      violations.push(`точка входа ${root.module} не найдена`);
    } else if (!facts.functions.has(root.name)) {
      violations.push(`точка входа ${root.module}::${root.name} не найдена`);
    }
  }
  if (violations.length > 0) return violations;

  const reachable = reachableWritePath(parsed, input.roots);
  if (reachable.size === 0) {
    violations.push('граф пути записи пуст — точки входа выродились');
    return violations;
  }

  // Модули, в которых живёт хотя бы одна достижимая функция, — часть пути
  // записи: эффект вне верхнеуровневой функции там тоже нарушение.
  const writePathModules = new Set([...reachable].map((key) => key.split('::')[0]!));

  for (const module of writePathModules) {
    const facts = parsed.get(module);
    if (facts === undefined) continue;
    for (const site of collectModuleEffectSites(facts, input.effectCalls)) {
      if (site.owner === null) {
        violations.push(
          `${module}:${site.line} — нетранзакционный эффект (${site.effects.join(', ')}) ` +
            'вне верхнеуровневой функции пути записи',
        );
        continue;
      }
      if (!reachable.has(`${module}::${site.owner}`)) continue;
      const fn = facts.functions.get(site.owner);
      if (fn === undefined || registersRollback(fn)) continue;
      violations.push(
        `${module}:${site.line} ${site.owner} — нетранзакционный эффект ` +
          `(${site.effects.join(', ')}) без ${ROLLBACK_REGISTRATION}`,
      );
    }
  }

  for (const known of input.knownSites) {
    const facts = parsed.get(known.module);
    const fn = facts?.functions.get(known.name);
    const sites = facts === undefined ? [] : collectModuleEffectSites(facts, input.effectCalls);
    const site = sites.find((candidate) => candidate.owner === known.name);
    if (facts === undefined || fn === undefined || site === undefined) {
      violations.push(
        `известный сайт эффекта ${known.module}::${known.name} исчез — граф или парсер выродился`,
      );
      continue;
    }
    if (!reachable.has(`${known.module}::${known.name}`)) {
      violations.push(
        `известный сайт эффекта ${known.module}::${known.name} вне пути записи — ` +
          'граф выродился (потеряны импорты или разрешение модулей)',
      );
      continue;
    }
    if (!registersRollback(fn)) {
      violations.push(
        `известный сайт эффекта ${known.module}::${known.name} потерял ${ROLLBACK_REGISTRATION}`,
      );
    }
  }
  return violations;
}

/**
 * Линия фикстурных кейсов: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя: линия — снимок таблицы кейсов, поэтому её
 * строка не сокращается молча, а новый кейс заводится вместе со строкой линии.
 */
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
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

// ---------------------------------------------------------------------------
// Фикстуры самопроверки: синтетические модули и вердикт чистой функции.
// ---------------------------------------------------------------------------

/** Исходник модуля фикстуры. */
function fixtureModule(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

/** Фикстурный кейс: вход вердикта и ожидаемый результат. */
interface GuardFixtureCase {
  name: string;
  expected: 'red' | 'clean';
  input: GuardInput;
  /** Фрагменты, обязанные быть в нарушениях (проверка причины, не факта). */
  expectIncludes?: readonly string[];
}

/** Базовый вход фикстуры: точки входа и модуль пути записи с известным сайтом. */
function fixtureInput(
  rootSource: readonly string[],
  extraModules: Record<string, readonly string[]> = {},
  overrides: Partial<Omit<GuardInput, 'modules'>> = {},
): GuardInput {
  const modules = new Map<string, string>();
  // Известный сайт подключён относительным импортом `.js` и достижим от
  // отдельной точки входа: так каждая фикстура держит разрешение модулей,
  // следование импортам и гейт достижимости известного сайта.
  modules.set(
    'domain/write-ops.ts',
    fixtureModule([
      'import { createAttachmentFileResult } from "./attachment-service.js";',
      ...rootSource,
      'export function composeKnownSiteEntry(ndb: NetworkDb) {',
      '  return createAttachmentFileResult(ndb);',
      '}',
    ]),
  );
  // Известный сайт эффекта (образац production-кода): обязан существовать с
  // откатом в любой фикстуре — иначе вакуумный гейт краснел бы на каждой.
  modules.set(
    'domain/attachment-service.ts',
    fixtureModule([
      'export function createAttachmentFileResult(ndb: NetworkDb): void {',
      '  writeFileSync("/tmp/known", "x");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/known"));',
      '}',
    ]),
  );
  for (const [module, lines] of Object.entries(extraModules)) {
    modules.set(module, fixtureModule(lines));
  }
  return {
    modules,
    roots: [
      { module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' },
      { module: 'domain/write-ops.ts', name: 'composeKnownSiteEntry' },
    ],
    effectCalls: FS_CREATION_CALLS,
    knownSites: [{ module: 'domain/attachment-service.ts', name: 'createAttachmentFileResult' }],
    ...overrides,
  };
}

const FIXTURE_CASES: readonly GuardFixtureCase[] = [
  {
    name: 'эффект во вложенной стрелочной функции без отката',
    expected: 'red',
    expectIncludes: ['writeFileSync'],
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return ndb.transaction(() => {',
      '    writeFileSync("/tmp/a", "a");',
      '    return null;',
      '  });',
      '}',
    ]),
  },
  {
    name: 'эффект во вложенной стрелочной функции с откатом охватывающей',
    expected: 'clean',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return ndb.transaction(() => {',
      '    writeFileSync("/tmp/a", "a");',
      '    registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '    return null;',
      '  });',
      '}',
    ]),
  },
  {
    name: 'эффект в методе класса в модуле пути записи',
    expected: 'red',
    expectIncludes: ['вне верхнеуровневой функции'],
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return null;',
      '}',
      'export class Archive {',
      '  save(): void {',
      '    writeFileSync("/tmp/a", "a");',
      '  }',
      '}',
    ]),
  },
  {
    name: 'эффект в модульной стрелке-константе без отката',
    expected: 'red',
    expectIncludes: ['saveSnapshot', 'без registerWriteRollback'],
    input: fixtureInput([
      'export const saveSnapshot = (ndb: NetworkDb) => {',
      '  writeFileSync("/tmp/a", "a");',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
  },
  {
    name: 'эффект в модульной стрелке-константе с откатом',
    expected: 'clean',
    input: fixtureInput([
      'export const saveSnapshot = (ndb: NetworkDb) => {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
  },
  {
    name: 'эффект в модульной функции-выражении с откатом',
    expected: 'clean',
    input: fixtureInput([
      'export const saveSnapshot = function (ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
  },
  {
    name: 'эффект в достижимой функции без отката',
    expected: 'red',
    expectIncludes: ['без registerWriteRollback'],
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '}',
    ]),
  },
  {
    name: 'эффект в достижимой функции с откатом',
    expected: 'clean',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '}',
    ]),
  },
  {
    name: 'эффект в вызванной функции без отката',
    expected: 'red',
    expectIncludes: ['domain/write-ops.ts:', 'helper'],
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return helper(ndb);',
      '}',
      'function helper(ndb: NetworkDb) {',
      '  copyFileSync("/tmp/a", "/tmp/b");',
      '  return null;',
      '}',
    ]),
  },
  {
    name: 'эффект в вызванной функции с откатом',
    expected: 'clean',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return helper(ndb);',
      '}',
      'function helper(ndb: NetworkDb) {',
      '  copyFileSync("/tmp/a", "/tmp/b");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/b"));',
      '  return null;',
      '}',
    ]),
  },
  {
    name: 'эффект за относительным импортом без отката',
    expected: 'red',
    expectIncludes: ['domain/file-effect.ts:', 'saveArchive'],
    input: fixtureInput(
      [
        'import { saveArchive } from "./file-effect.js";',
        'export function composeThoughtsWrite(ndb: NetworkDb) {',
        '  return saveArchive(ndb);',
        '}',
      ],
      {
        'domain/file-effect.ts': [
          'export function saveArchive(ndb: NetworkDb) {',
          '  writeFileSync("/tmp/a", "a");',
          '}',
        ],
      },
    ),
  },
  {
    name: 'эффект за относительным импортом с откатом',
    expected: 'clean',
    input: fixtureInput(
      [
        'import { saveArchive } from "./file-effect.js";',
        'export function composeThoughtsWrite(ndb: NetworkDb) {',
        '  return saveArchive(ndb);',
        '}',
      ],
      {
        'domain/file-effect.ts': [
          'export function saveArchive(ndb: NetworkDb) {',
          '  writeFileSync("/tmp/a", "a");',
          '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
          '}',
        ],
      },
    ),
  },
  {
    name: 'эффект за относительным импортом с алиасом без отката',
    expected: 'red',
    expectIncludes: ['domain/file-effect.ts:', 'saveArchive'],
    input: fixtureInput(
      [
        'import { saveArchive as saveArchiveAlias } from "./file-effect.js";',
        'export function composeThoughtsWrite(ndb: NetworkDb) {',
        '  return saveArchiveAlias(ndb);',
        '}',
      ],
      {
        'domain/file-effect.ts': [
          'export function saveArchive(ndb: NetworkDb) {',
          '  writeFileSync("/tmp/a", "a");',
          '}',
        ],
      },
    ),
  },
  {
    name: 'эффект за относительным импортом с алиасом и откатом',
    expected: 'clean',
    input: fixtureInput(
      [
        'import { saveArchive as saveArchiveAlias } from "./file-effect.js";',
        'export function composeThoughtsWrite(ndb: NetworkDb) {',
        '  return saveArchiveAlias(ndb);',
        '}',
      ],
      {
        'domain/file-effect.ts': [
          'export function saveArchive(ndb: NetworkDb) {',
          '  writeFileSync("/tmp/a", "a");',
          '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
          '}',
        ],
      },
    ),
  },
  {
    name: 'эффект через пространство fs без отката',
    expected: 'red',
    expectIncludes: ['fs.writeFileSync'],
    input: fixtureInput([
      'import * as fs from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  fs.writeFileSync("/tmp/a", "a");',
      '}',
    ]),
  },
  {
    name: 'эффект через default-импорт fs без отката',
    expected: 'red',
    expectIncludes: ['fs.createWriteStream'],
    input: fixtureInput([
      'import fs from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  fs.createWriteStream("/tmp/a");',
      '}',
    ]),
  },
  {
    name: 'эффект через именованный алиас node:fs без отката',
    expected: 'red',
    expectIncludes: ['writeFileSync'],
    input: fixtureInput([
      'import { writeFileSync as saveBytes } from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  saveBytes("/tmp/a", "a");',
      '}',
    ]),
  },
  {
    name: 'эффект через именованный алиас node:fs с откатом',
    expected: 'clean',
    input: fixtureInput([
      'import { writeFileSync as saveBytes } from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  saveBytes("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '}',
    ]),
  },
  {
    name: 'эффект вне верхнеуровневой функции в модуле пути записи',
    expected: 'red',
    expectIncludes: ['вне верхнеуровневой функции'],
    input: fixtureInput([
      'writeFileSync("/tmp/top", "top");',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return null;',
      '}',
    ]),
  },
  {
    name: 'эффект в модуле вне пути записи',
    expected: 'clean',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '  return null;', '}'],
      {
        'domain/unrelated.ts': [
          'export function exportArchive(target: string) {',
          '  writeFileSync(target, "zip");',
          '}',
        ],
      },
    ),
  },
  {
    name: 'откат в соседней функции не покрывает эффект достижимой',
    expected: 'red',
    expectIncludes: ['без registerWriteRollback'],
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '}',
      'function saveSnapshot(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/b", "b");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/b"));',
      '}',
      'export function composeThoughtCreate(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
  },
  {
    name: 'эффект в функции с объектным типом возврата',
    expected: 'red',
    expectIncludes: ['writeFileSync'],
    input: fixtureInput([
      'export function composeThoughtsWrite(',
      '  ndb: NetworkDb,',
      '): { link_removals?: string[] } {',
      '  writeFileSync("/tmp/a", "a");',
      '  return {};',
      '}',
    ]),
  },
  {
    name: 'эффект удаления правилом не считается',
    expected: 'clean',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  rmSync("/tmp/a");',
      '  return null;',
      '}',
    ]),
  },
  {
    name: 'известный сайт вне пути записи',
    expected: 'red',
    expectIncludes: ['вне пути записи'],
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '  return null;', '}'],
      {},
      { roots: [{ module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' }] },
    ),
  },
  {
    name: 'точка входа не найдена',
    expected: 'red',
    expectIncludes: ['не найдена'],
    input: fixtureInput(['export function composeOther(ndb: NetworkDb) {', '}']),
  },
  {
    name: 'линия точек входа пуста',
    expected: 'red',
    expectIncludes: ['линия точек входа пути записи пуста'],
    input: fixtureInput(['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'], {}, { roots: [] }),
  },
  {
    name: 'линия эффектов пуста',
    expected: 'red',
    expectIncludes: ['линия нетранзакционных эффектов пуста'],
    input: fixtureInput(['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'], {}, {
      effectCalls: [],
    }),
  },
  {
    name: 'линия известных сайтов пуста',
    expected: 'red',
    expectIncludes: ['линия известных сайтов эффекта пуста'],
    input: fixtureInput(['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'], {}, {
      knownSites: [],
    }),
  },
  {
    name: 'известный сайт исчез',
    expected: 'red',
    expectIncludes: ['исчез'],
    input: fixtureInput(['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'], {}, {
      knownSites: [{ module: 'domain/gone.ts', name: 'createAttachmentFileResult' }],
    }),
  },
  {
    name: 'известный сайт потерял откат',
    expected: 'red',
    expectIncludes: ['потерял registerWriteRollback'],
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '  writeFileSync("/tmp/a", "a");', '}'],
      {},
      { knownSites: [{ module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' }] },
    ),
  },
];

/**
 * Снимок фикстурных кейсов: перечень только растёт (снятие строки краснит).
 * Литерал, а не производная от таблицы: производная молча следовала бы за
 * правкой кейсов, литерал делает одностороннее снятие кейса красным.
 * Одновременное удаление кейса (например, «эффект в методе класса в модуле
 * пути записи») и его строки краснит якорь скелета и тексты `it`.
 */
const FIXTURE_CASE_BASELINE: readonly string[] = [
  'эффект во вложенной стрелочной функции без отката',
  'эффект во вложенной стрелочной функции с откатом охватывающей',
  'эффект в методе класса в модуле пути записи',
  'эффект в модульной стрелке-константе без отката',
  'эффект в модульной стрелке-константе с откатом',
  'эффект в модульной функции-выражении с откатом',
  'эффект в достижимой функции без отката',
  'эффект в достижимой функции с откатом',
  'эффект в вызванной функции без отката',
  'эффект в вызванной функции с откатом',
  'эффект за относительным импортом без отката',
  'эффект за относительным импортом с откатом',
  'эффект за относительным импортом с алиасом без отката',
  'эффект за относительным импортом с алиасом и откатом',
  'эффект через пространство fs без отката',
  'эффект через default-импорт fs без отката',
  'эффект через именованный алиас node:fs без отката',
  'эффект через именованный алиас node:fs с откатом',
  'эффект вне верхнеуровневой функции в модуле пути записи',
  'эффект в модуле вне пути записи',
  'откат в соседней функции не покрывает эффект достижимой',
  'эффект в функции с объектным типом возврата',
  'эффект удаления правилом не считается',
  'известный сайт вне пути записи',
  'точка входа не найдена',
  'линия точек входа пуста',
  'линия эффектов пуста',
  'линия известных сайтов пуста',
  'известный сайт исчез',
  'известный сайт потерял откат',
];

/** Прочитать исходники всего дерева `server/src`. */
function readServerSources(root: string): Map<string, string> {
  const modules = new Map<string, string>();
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(absolute);
        continue;
      }
      if (!entry.isFile() || !entry.name.endsWith('.ts')) continue;
      const relative = path.relative(root, absolute).replace(/\\/g, '/');
      modules.set(relative, fs.readFileSync(absolute, 'utf8'));
    }
  }
  return modules;
}

describe('guard: нетранзакционный эффект пути записи обязан регистрировать откат', () => {
  it('все нетранзакционные эффекты пути записи регистрируют откат', () => {
    const violations = guardViolations({
      modules: readServerSources(SERVER_SRC_ROOT),
      roots: WRITE_PATH_ROOTS,
      effectCalls: FS_CREATION_CALLS,
      knownSites: KNOWN_EFFECT_SITES,
    });
    assert.deepEqual(
      violations,
      [],
      'Файл, созданный в пути записи, — нетранзакционный эффект: зарегистрируйте ' +
        'откат через registerWriteRollback (ядро записи удалит его при откате и повторе), ' +
        'либо перенесите эффект в фасад после коммита:\n' +
        violations.join('\n'),
    );
  });

  it('линии по данным не пусты (пустая линия — красный)', () => {
    const emptyLines: string[] = [];
    if (WRITE_PATH_ROOTS.length === 0) emptyLines.push('WRITE_PATH_ROOTS');
    if (FS_CREATION_CALLS.length === 0) emptyLines.push('FS_CREATION_CALLS');
    if (KNOWN_EFFECT_SITES.length === 0) emptyLines.push('KNOWN_EFFECT_SITES');
    if (FIXTURE_CASE_BASELINE.length === 0) emptyLines.push('FIXTURE_CASE_BASELINE');
    assert.deepEqual(emptyLines, [], `линии данных выродились: ${emptyLines.join(', ')}`);
  });

  it('разрешение относительного импорта: `.js` → `.ts`, расширение и нормализация', () => {
    const cases: ReadonlyArray<{ from: string; specifier: string; expected: string }> = [
      {
        from: 'domain/write-ops.ts',
        specifier: './attachment-service.js',
        expected: 'domain/attachment-service.ts',
      },
      {
        from: 'domain/write-ops.ts',
        specifier: './attachment-service',
        expected: 'domain/attachment-service.ts',
      },
      {
        from: 'domain/write-ops.ts',
        specifier: './attachment-service.ts',
        expected: 'domain/attachment-service.ts',
      },
      {
        from: 'domain/sub/deep.ts',
        specifier: '../file-effect.js',
        expected: 'domain/file-effect.ts',
      },
      {
        from: 'domain/write-ops.ts',
        specifier: './sub/../file-effect.js',
        expected: 'domain/file-effect.ts',
      },
    ];
    assert.notEqual(cases.length, 0, 'таблица разрешения импорта пуста');
    const failures = cases
      .filter((fixture) => resolveRelativeModule(fixture.from, fixture.specifier) !== fixture.expected)
      .map(
        (fixture) =>
          `${fixture.from} + ${fixture.specifier}: ожидалось ${fixture.expected}, ` +
          `получено ${resolveRelativeModule(fixture.from, fixture.specifier)}`,
      );
    assert.deepEqual(failures, [], `разрешение импорта разошлось с логикой:\n${failures.join('\n')}`);
  });

  it('самопроверка: фикстурные кейсы вердикта', () => {
    const failures: string[] = [];
    for (const testCase of FIXTURE_CASES) {
      const violations = guardViolations(testCase.input);
      if (testCase.expected === 'red' && violations.length === 0) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
        continue;
      }
      if (testCase.expected === 'clean' && violations.length > 0) {
        failures.push(
          `кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(violations)}`,
        );
        continue;
      }
      for (const fragment of testCase.expectIncludes ?? []) {
        if (!violations.some((violation) => violation.includes(fragment))) {
          failures.push(
            `кейс «${testCase.name}»: в нарушениях нет «${fragment}» — ${JSON.stringify(violations)}`,
          );
        }
      }
    }
    assert.deepEqual(failures, [], `самопроверка разошлась с логикой:\n${failures.join('\n')}`);
    assert.deepEqual(
      caseLineViolations('FIXTURE_CASE_BASELINE', FIXTURE_CASE_BASELINE, FIXTURE_CASES),
      [],
      'линия фикстурных кейсов разошлась с таблицей',
    );
  });

  it('помощник линии фикстур: пустота и обе стороны сверки краснят', () => {
    const cases: Array<{ name: string; expected: 'red' | 'clean'; violations: string[] }> = [
      { name: 'пустая линия', expected: 'red', violations: caseLineViolations('fixture', [], [{ name: 'a' }]) },
      {
        name: 'снятый кейс линии',
        expected: 'red',
        violations: caseLineViolations('fixture', ['a', 'b'], [{ name: 'a' }]),
      },
      {
        name: 'кейс вне линии',
        expected: 'red',
        violations: caseLineViolations('fixture', ['a'], [{ name: 'a' }, { name: 'b' }]),
      },
      {
        name: 'линия согласована',
        expected: 'clean',
        violations: caseLineViolations('fixture', ['a'], [{ name: 'a' }]),
      },
    ];
    const failures: string[] = [];
    for (const testCase of cases) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(
          `кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `помощник линии разошёлся с логикой:\n${failures.join('\n')}`);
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
const SELF_SOURCE_SKELETON_HASH = '8c5670fff408012b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'все нетранзакционные эффекты пути записи регистрируют откат', hash: 'e58370fb20e01b52' },
  { name: 'линии по данным не пусты (пустая линия — красный)', hash: '11d9f063c199f75d' },
  { name: 'разрешение относительного импорта: `.js` → `.ts`, расширение и нормализация', hash: 'cd37cb28eaae2058' },
  { name: 'самопроверка: фикстурные кейсы вердикта', hash: '5872e62413674df5' },
  { name: 'помощник линии фикстур: пустота и обе стороны сверки краснят', hash: '9d6391e007938de5' },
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
