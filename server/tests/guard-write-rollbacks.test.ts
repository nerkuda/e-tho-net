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
 * Границы (записаны; методы, динамический импорт/require, реэкспорт и вызов через переменную фикстурами не упражнены):
 *   - граф не видит вызовы методов (`obj.save()`), динамический импорт/require,
 *     реэкспорт и алиасы через default/namespace импорты проекта, вызовы через
 *     переменную; эффект в таком скрытом вызове сторож не поймает;
 *   - эффект вложенной стрелочной функции приписывается охватывающей
 *     верхнеуровневой функции (метка «вне функции» не ставится); модульная
 *     константа-функция (`const f = (...) => ...` или `function (...)`) —
 *     самостоятельная верхнеуровневая функция с именем константы; эффект в
 *     методе класса или в выражении уровня модуля (в том числе в константе,
 *     которая не функция) — «вне верхнеуровневой функции», нарушение;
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
 *     якорный блок.
 *
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3, задача `249a3b87`).
 * Логика извлечена в чистые функции над картой «модуль → исходник»:
 * `resolveRelativeModule`, `parseModule`, `collectModuleEffectSites`,
 * `reachableWritePath`, `guardViolations`. Таблица `FIXTURE_CASES` держит
 * «должно краснить» и «должно быть чисто» с ТОЧНЫМИ перечнями нарушений
 * (`deepEqual`, без `.some(v => v.includes(...))`: лишнее нарушение при снятой
 * ранней ветке валит кейс, а не маскируется); каждая фикстура — один
 * `assert.deepEqual` с именем в линии `FIXTURE_CASE_BASELINE`. Новые кейсы
 * закрывают дыры аудита: «точка входа в отсутствующем модуле» (адресно ловит
 * и снятый push «модуль не найден», и снятый ранний return после проверки
 * точек входа), «эффект в верхнеуровневой константе не-функции» (адресно
 * ловит снятую проверку вида `moduleFunctionName`: константа с вызовом
 * эффекта — не функция, эффект вне верхнеуровневой функции) и «пустая линия
 * эффектов останавливает проверку точек входа» (адресно ловит снятый ранний
 * return после пустых линий: без него к сообщению о пустой линии добавилось
 * бы «точка входа … не найдена»). Таблица
 * `SELF_CHECK_CASES` держит кейсы помощников на `deepEqual`: `caseLineViolations`
 * (пустая линия, обе стороны сверки, согласовано), `assertionCountViolations`
 * (ноль/одна проверка, no-op тело кейса), `positiveCheckViolations`,
 * `resolveRelativeModule` (`.js` → `.ts`, без расширения, `.ts`,
 * `../`, нормализация). Каждый кейс — ровно одна проверка; счётчик
 * `selfCheckAssertions` (Proxy над `assert`) ловит пустое тело кейса. Позитивы-мета
 * `GUARD_POSITIVE_CHECKS` проверяют по собственному тексту файла исполнение
 * счётчика, циклов, линий, реального `it` и якорных `it`; их состав сверяется
 * с линией `GUARD_POSITIVE_BASELINE` и каноном `GUARD_POSITIVE_REQUIRED`.
 * Прямая проверка реальных файлов читает каждый файл независимо
 * (`fs.readFileSync`) и сверяет с общим чтением `SERVER_SOURCES`.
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
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Удаление якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 * якорных `it` при целых константах — НЕ граница: краснят логические `it`
 * «линии включения по данным и самопроверка не пусты» и «позитивы сторожа:
 * проверки реально исполняются в файле» (позитив-мета «якорь: прямой/взаимный
 * it якорей удерживается»).
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  2. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  3. Ветка `reachable.size === 0` в `guardViolations` («граф пути записи пуст —
 *     точки входа выродились») защитная и после проверки roots логически
 *     недостижима: при непустых `roots` и найденном модуле и функции каждого
 *     корня `reachableWritePath` добавляет каждый корень в множество (размер ≥
 *     `roots.length` ≥ 1). Снятие этой ветки ловит только якорный блок; фикстуры
 *     без подмены `parseModule`/`reachableWritePath` для неё не существует.
 *  4. Согласованное снятие кейса из `FIXTURE_CASES` вместе с его строкой
 *     `FIXTURE_CASE_BASELINE` (как и из `SELF_CHECK_CASES` ↔ `SELF_CHECK_BASELINE`,
 *     и согласованное снятие позитива вместе со строками
 *     `GUARD_POSITIVE_BASELINE` и `GUARD_POSITIVE_REQUIRED`) логически неотличимо
 *     от «так и было» — ловится только якорным блоком.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';
import {
  listSourceFiles,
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

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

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
  /** Именованный импорт `node:fs`: локальное имя → импортированное имя; фильтр эффектов — в effectCallName. */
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

// ---------------------------------------------------------------------------
// Фикстуры самопроверки: синтетические модули и вердикт чистой функции.
// ---------------------------------------------------------------------------

/** Исходник модуля фикстуры. */
function fixtureModule(lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

/** Фикстурный кейс: вход вердикта и точный ожидаемый перечень нарушений. */
interface GuardFixtureCase {
  name: string;
  input: GuardInput;
  expected: readonly string[];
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
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return ndb.transaction(() => {',
      '    writeFileSync("/tmp/a", "a");',
      '    return null;',
      '  });',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:4 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект во вложенной стрелочной функции с откатом охватывающей',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return ndb.transaction(() => {',
      '    writeFileSync("/tmp/a", "a");',
      '    registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '    return null;',
      '  });',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'эффект в методе класса в модуле пути записи',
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
    expected: [
      'domain/write-ops.ts:7 — нетранзакционный эффект (writeFileSync) вне верхнеуровневой функции пути записи',
    ],
  },
  {
    name: 'эффект в модульной стрелке-константе без отката',
    input: fixtureInput([
      'export const saveSnapshot = (ndb: NetworkDb) => {',
      '  writeFileSync("/tmp/a", "a");',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:3 saveSnapshot — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект в модульной стрелке-константе с откатом',
    input: fixtureInput([
      'export const saveSnapshot = (ndb: NetworkDb) => {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'эффект в модульной функции-выражении с откатом',
    input: fixtureInput([
      'export const saveSnapshot = function (ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '};',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return saveSnapshot(ndb);',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'эффект в достижимой функции без отката',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:3 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект в достижимой функции с откатом',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  writeFileSync("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'эффект в вызванной функции без отката',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return helper(ndb);',
      '}',
      'function helper(ndb: NetworkDb) {',
      '  copyFileSync("/tmp/a", "/tmp/b");',
      '  return null;',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:6 helper — нетранзакционный эффект (copyFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект в вызванной функции с откатом',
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
    expected: [],
  },
  {
    name: 'эффект за относительным импортом без отката',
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
    expected: [
      'domain/file-effect.ts:2 saveArchive — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект за относительным импортом с откатом',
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
    expected: [],
  },
  {
    name: 'эффект за относительным импортом с алиасом без отката',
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
    expected: [
      'domain/file-effect.ts:2 saveArchive — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект за относительным импортом с алиасом и откатом',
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
    expected: [],
  },
  {
    name: 'эффект через пространство fs без отката',
    input: fixtureInput([
      'import * as fs from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  fs.writeFileSync("/tmp/a", "a");',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:4 composeThoughtsWrite — нетранзакционный эффект (fs.writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект через default-импорт fs без отката',
    input: fixtureInput([
      'import fs from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  fs.createWriteStream("/tmp/a");',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:4 composeThoughtsWrite — нетранзакционный эффект (fs.createWriteStream) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект через именованный алиас node:fs без отката',
    input: fixtureInput([
      'import { writeFileSync as saveBytes } from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  saveBytes("/tmp/a", "a");',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:4 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект через именованный алиас node:fs с откатом',
    input: fixtureInput([
      'import { writeFileSync as saveBytes } from "node:fs";',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  saveBytes("/tmp/a", "a");',
      '  registerWriteRollback(ndb, () => rmSync("/tmp/a"));',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'эффект вне верхнеуровневой функции в модуле пути записи',
    input: fixtureInput([
      'writeFileSync("/tmp/top", "top");',
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return null;',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:2 — нетранзакционный эффект (writeFileSync) вне верхнеуровневой функции пути записи',
    ],
  },
  {
    name: 'эффект в модуле вне пути записи',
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
    expected: [],
  },
  {
    name: 'откат в соседней функции не покрывает эффект достижимой',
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
    expected: [
      'domain/write-ops.ts:3 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект в функции с объектным типом возврата',
    input: fixtureInput([
      'export function composeThoughtsWrite(',
      '  ndb: NetworkDb,',
      '): { link_removals?: string[] } {',
      '  writeFileSync("/tmp/a", "a");',
      '  return {};',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:5 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
    ],
  },
  {
    name: 'эффект удаления правилом не считается',
    input: fixtureInput([
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  rmSync("/tmp/a");',
      '  return null;',
      '}',
    ]),
    expected: [],
  },
  {
    name: 'известный сайт вне пути записи',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '  return null;', '}'],
      {},
      { roots: [{ module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' }] },
    ),
    expected: [
      'известный сайт эффекта domain/attachment-service.ts::createAttachmentFileResult вне пути записи — граф выродился (потеряны импорты или разрешение модулей)',
    ],
  },
  {
    name: 'точка входа не найдена',
    input: fixtureInput(['export function composeOther(ndb: NetworkDb) {', '}']),
    expected: ['точка входа domain/write-ops.ts::composeThoughtsWrite не найдена'],
  },
  {
    name: 'линия точек входа пуста',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'],
      {},
      { roots: [] },
    ),
    expected: ['линия точек входа пути записи пуста — правило нечего проверять'],
  },
  {
    name: 'линия эффектов пуста',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'],
      {},
      { effectCalls: [] },
    ),
    expected: ['линия нетранзакционных эффектов пуста — правило нечего искать'],
  },
  {
    name: 'линия известных сайтов пуста',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'],
      {},
      { knownSites: [] },
    ),
    expected: ['линия известных сайтов эффекта пуста — вакуумный гейт снят'],
  },
  {
    name: 'известный сайт исчез',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'],
      {},
      { knownSites: [{ module: 'domain/gone.ts', name: 'createAttachmentFileResult' }] },
    ),
    expected: [
      'известный сайт эффекта domain/gone.ts::createAttachmentFileResult исчез — граф или парсер выродился',
    ],
  },
  {
    name: 'известный сайт потерял откат',
    input: fixtureInput(
      [
        'export function composeThoughtsWrite(ndb: NetworkDb) {',
        '  writeFileSync("/tmp/a", "a");',
        '}',
      ],
      {},
      { knownSites: [{ module: 'domain/write-ops.ts', name: 'composeThoughtsWrite' }] },
    ),
    expected: [
      'domain/write-ops.ts:3 composeThoughtsWrite — нетранзакционный эффект (writeFileSync) без registerWriteRollback',
      'известный сайт эффекта domain/write-ops.ts::composeThoughtsWrite потерял registerWriteRollback',
    ],
  },
  {
    name: 'точка входа в отсутствующем модуле',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '  return null;', '}'],
      {},
      { roots: [{ module: 'domain/absent.ts', name: 'composeThoughtsWrite' }] },
    ),
    expected: ['точка входа domain/absent.ts не найдена'],
  },
  {
    name: 'эффект в верхнеуровневой константе не-функции',
    input: fixtureInput([
      'import { writeFileSync } from "node:fs";',
      "const FACTORY = writeFileSync('/tmp/a', 'a');",
      'export function composeThoughtsWrite(ndb: NetworkDb) {',
      '  return FACTORY;',
      '}',
    ]),
    expected: [
      'domain/write-ops.ts:3 — нетранзакционный эффект (writeFileSync) вне верхнеуровневой функции пути записи',
    ],
  },
  {
    name: 'пустая линия эффектов останавливает проверку точек входа',
    input: fixtureInput(
      ['export function composeThoughtsWrite(ndb: NetworkDb) {', '}'],
      {},
      {
        effectCalls: [],
        roots: [{ module: 'domain/absent.ts', name: 'composeThoughtsWrite' }],
      },
    ),
    expected: ['линия нетранзакционных эффектов пуста — правило нечего искать'],
  },
];

/**
 * Снимок фикстурных кейсов: перечень только растёт (снятие строки краснит).
 * Литерал, а не производная от таблицы: производная молча следовала бы за
 * правкой кейсов, литерал делает одностороннее снятие кейса красным.
 * Одновременное удаление кейса и его строки краснит якорный блок (граница 4).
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
  'точка входа в отсутствующем модуле',
  'эффект в верхнеуровневой константе не-функции',
  'пустая линия эффектов останавливает проверку точек входа',
];

/** Кейсы помощников и разрешения импорта: каждый — один точный `deepEqual`/`equal`. */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixture', [], [{ name: 'a' }]), [
        'линия fixture пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixture', [], []), [
        'линия fixture пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(caseLineViolations('fixture', ['a', 'b'], [{ name: 'a' }]), [
        'b: кейс линии fixture снят',
      ]),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixture', ['a'], [{ name: 'a' }, { name: 'b' }]),
        ['b: кейса нет в линии fixture'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('fixture', ['a'], [{ name: 'a' }]), []),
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
    name: 'разрешение импорта: .js → .ts',
    run: () =>
      assert.equal(
        resolveRelativeModule('domain/write-ops.ts', './attachment-service.js'),
        'domain/attachment-service.ts',
      ),
  },
  {
    name: 'разрешение импорта: без расширения',
    run: () =>
      assert.equal(
        resolveRelativeModule('domain/write-ops.ts', './attachment-service'),
        'domain/attachment-service.ts',
      ),
  },
  {
    name: 'разрешение импорта: .ts остаётся',
    run: () =>
      assert.equal(
        resolveRelativeModule('domain/write-ops.ts', './attachment-service.ts'),
        'domain/attachment-service.ts',
      ),
  },
  {
    name: 'разрешение импорта: ../ из вложенного модуля',
    run: () =>
      assert.equal(
        resolveRelativeModule('domain/sub/deep.ts', '../file-effect.js'),
        'domain/file-effect.ts',
      ),
  },
  {
    name: 'разрешение импорта: нормализация ./sub/..',
    run: () =>
      assert.equal(
        resolveRelativeModule('domain/write-ops.ts', './sub/../file-effect.js'),
        'domain/file-effect.ts',
      ),
  },
];

/** Линия имён кейсов помощников и разрешения импорта (двусторонне). */
const SELF_CHECK_BASELINE: readonly string[] = [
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
  'разрешение импорта: .js → .ts',
  'разрешение импорта: без расширения',
  'разрешение импорта: .ts остаётся',
  'разрешение импорта: ../ из вложенного модуля',
  'разрешение импорта: нормализация ./sub/..',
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
    name: 'самопроверка фикстур: it удерживается',
    pattern:
      /it\(\s*'самопроверка: фикстурные кейсы вердикта',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const testCase of FIXTURE_CASES\)[\s\S]*?caseLineViolations\(\s*'FIXTURE_CASE_BASELINE',\s*FIXTURE_CASE_BASELINE,\s*FIXTURE_CASES,?\s*\)/,
    reason: 'it фикстурных кейсов вердикта снят или его цикл/сверка изменены',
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
      /function assertNonEmptyLines\(\): void \{[\s\S]*?WRITE_PATH_ROOTS\.length > 0[\s\S]*?FS_CREATION_CALLS\.length > 0[\s\S]*?KNOWN_EFFECT_SITES\.length > 0[\s\S]*?FIXTURE_CASES\.length > 0[\s\S]*?FIXTURE_CASE_BASELINE\.length > 0[\s\S]*?assert\.deepEqual\(\s*caseLineViolations\('FIXTURE_CASE_BASELINE', FIXTURE_CASE_BASELINE, FIXTURE_CASES\),\s*\[\],\s*'линия фикстурных кейсов разошлась с таблицей',?\s*\);[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_REQUIRED\.length > 0[\s\S]*?assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_REQUIRED',\s*GUARD_POSITIVE_REQUIRED,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'состав позитивов сторожа разошёлся с каноном',?\s*\);[\s\S]*?\n\}/,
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
      /it\(\s*'все нетранзакционные эффекты пути записи регистрируют откат',\s*\(\)\s*=>\s*\{[\s\S]*?const files = listSourceFiles\(SERVER_SRC_ROOT, \{ extensions: \['\.ts'\] \}\);\s*assert\.ok\(files\.length > 50,[\s\S]*?const direct = fs\.readFileSync\(file, 'utf8'\);\s*assert\.equal\(SERVER_SOURCES\.get\(rel\), direct, `общее чтение \$\{rel\} разошлось с независимым`\);\s*directModules\.set\(rel, direct\);[\s\S]*?guardViolations\(\{\s*modules: directModules,/,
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
 * снятие всех трёх строк — граница 4 в шапке файла.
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
  'самопроверка фикстур: it удерживается',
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
  'самопроверка фикстур: it удерживается',
  'позитивы сторожа: it удерживается',
  'якорь: первый it самопроверки удерживается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: вызов assertNonEmptyLines из первого it',
  'якорь: реальные исходники сканируются независимо',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
];

function assertNonEmptyLines(): void {
  assert.ok(WRITE_PATH_ROOTS.length > 0, 'линия WRITE_PATH_ROOTS пуста');
  assert.ok(FS_CREATION_CALLS.length > 0, 'линия FS_CREATION_CALLS пуста');
  assert.ok(KNOWN_EFFECT_SITES.length > 0, 'линия KNOWN_EFFECT_SITES пуста');
  assert.ok(FIXTURE_CASES.length > 0, 'таблица FIXTURE_CASES пуста');
  assert.ok(FIXTURE_CASE_BASELINE.length > 0, 'линия FIXTURE_CASE_BASELINE пуста');
  assert.deepEqual(
    caseLineViolations('FIXTURE_CASE_BASELINE', FIXTURE_CASE_BASELINE, FIXTURE_CASES),
    [],
    'линия фикстурных кейсов разошлась с таблицей',
  );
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

/** Прочитать исходники всего дерева `server/src` (общее чтение). */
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

/** Общее чтение реальных исходников сервера (с ним сверяется независимое). */
const SERVER_SOURCES = readServerSources(SERVER_SRC_ROOT);

describe('guard: нетранзакционный эффект пути записи обязан регистрировать откат', () => {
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

  it('самопроверка: фикстурные кейсы вердикта', () => {
    for (const testCase of FIXTURE_CASES) {
      const before = selfCheckAssertions;
      try {
        assert.deepEqual(
          guardViolations(testCase.input),
          testCase.expected,
          `кейс «${testCase.name}»: вердикт разошёлся с точным перечнем`,
        );
      } catch (error) {
        assert.fail(`кейс самопроверки «${testCase.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(
        testCase.name,
        before,
        selfCheckAssertions,
      );
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
    const lineFound = caseLineViolations(
      'FIXTURE_CASE_BASELINE',
      FIXTURE_CASE_BASELINE,
      FIXTURE_CASES,
    );
    assert.deepEqual(
      lineFound,
      [],
      `линия фикстурных кейсов разошлась с таблицей:\n${lineFound.join('\n')}`,
    );
  });

  it('все нетранзакционные эффекты пути записи регистрируют откат', () => {
    const files = listSourceFiles(SERVER_SRC_ROOT, { extensions: ['.ts'] });
    assert.ok(files.length > 50, `исходники server/src не разобраны: ${files.length}`);
    const directModules = new Map<string, string>();
    for (const file of files) {
      const rel = path.relative(SERVER_SRC_ROOT, file).replace(/\\/g, '/');
      const direct = fs.readFileSync(file, 'utf8');
      assert.equal(SERVER_SOURCES.get(rel), direct, `общее чтение ${rel} разошлось с независимым`);
      directModules.set(rel, direct);
    }
    assert.equal(
      directModules.size,
      SERVER_SOURCES.size,
      'состав файлов server/src разошёлся с общим чтением',
    );
    const violations = guardViolations({
      modules: directModules,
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
const SELF_SOURCE_SKELETON_HASH = 'ad29854806240c8b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'd5a971ffc3fa7cf3' },
  { name: 'самопроверка логики сторожа', hash: '291cbbfa1b97f813' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'самопроверка: фикстурные кейсы вердикта', hash: 'f24af7e245b23857' },
  { name: 'все нетранзакционные эффекты пути записи регистрируют откат', hash: '72e31bbaaa47b9a5' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: 'd4d6814c2015527a' },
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
