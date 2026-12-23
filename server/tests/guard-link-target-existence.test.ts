/**
 * Сторож: запись значения свойства-связи проверяет СУЩЕСТВОВАНИЕ цели, но НЕ
 * её тип (ошибка 55853d6e; ревизия карточки 12.12.2026).
 *
 * Класс дефекта: на общем доменном пути записи (REST `PUT …/properties/{key}`,
 * MCP `etn.thoughts.write` / `etn.properties.add`, реестр и применение
 * дефолта) исчезает проверка существования цели — создаётся ребро к
 * несуществующей мысли. Обратный класс: возвращается отказ по типу цели
 * (`allowed_opposite_type_ids` / legacy `config.allowed_target_type_ids`),
 * которого нет в контракте 0.17.2: набор привязок — подсказка пикера GUI,
 * а не ограничение записи.
 *
 * Четыре прямые точки проверки существования (DoD ревизии 12.12.2026):
 *   * `setLinkPropertyTargets` (set-запись, REST и MCP);
 *   * `addLinkPropertyTarget` (add-запись, REST и MCP);
 *   * `normalizeLinkDefaultValue` (путь записи дефолта в реестр :609);
 *   * `filterApplicableLinkDefaultTargets` (применение дефолта — молчаливый
 *     пропуск неприменимой цели).
 *
 * Что проверяется статически: в top-level функции `property-service.ts` есть
 * настоящий вызов `assertLinkTargetExists(`; в файле нет идентификаторов
 * `validateLinkTargetType` / `allowedOppositeTypeIdsForValidation` и
 * строкового отказа `does not accept a value of this type`. Разбор — AST
 * TypeScript, поэтому закомментированный вызов вызовом не считается;
 * `export async function` распознаётся как объявление функции.
 *
 * Граница статической проверки. AST видит прямой вызов в теле функции,
 * включая вложенные стрелки/callback (фильтр применения держит вызов в
 * `ids.filter(...)`). Не видны: вызов через переменную/член объекта
 * (`fn(...)`, `obj.assertLinkTargetExists(...)`), вызов, собранный из строки,
 * и вызов в отдельном хелпере, который функция не вызывает. Сторож
 * удерживает наличие вызова, а не его исполнимость; поведение четырёх точек
 * проверяют `link-property-write-service.test.ts` и
 * `property-freedom-0.14.1.test.ts`.
 *
 * Самопроверка (стандарт f36a5207). Логика — извлечённые чистые функции
 * `callViolations` / `forbiddenViolations` / `lineViolations`; фикстуры
 * «должно краснить / должно быть чисто» — таблицами `CALL_FIXTURE_CASES`,
 * `FORBIDDEN_FIXTURE_CASES`. У каждой линии включения по данным
 * (`REQUIRED_CHECKS`, `CALL_FIXTURE_CASES`, `FORBIDDEN_FIXTURE_CASES`) есть
 * независимый реестр: пустая линия и снятая запись реестра краснят прогон.
 * Одновременное удаление строки линии и строки реестра краснит якорь скелета
 * и тексты `it`; sentinel-кейсы `LINE_CHECK_CASES` на снятие записи держат это
 * правило по существу (пока живы сами кейсы и их строка в
 * `LINE_CHECK_REGISTRY`).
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

const PROPERTY_SERVICE_SOURCE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'domain',
  'property-service.ts',
);

/** Имя проверки существования, обязательной в четырёх точках. */
const EXISTENCE_CHECK = 'assertLinkTargetExists';

/**
 * Реестр обязательных точек: причина — часть записи. Реестр и линия
 * `REQUIRED_CHECKS` правятся вместе.
 */
export const REQUIRED_CHECKS_REGISTRY: ReadonlyArray<{ function: string; reason: string }> = [
  { function: 'setLinkPropertyTargets', reason: 'set-запись значения свойства-связи (REST и MCP)' },
  { function: 'addLinkPropertyTarget', reason: 'add-запись одной цели (REST и MCP)' },
  {
    function: 'normalizeLinkDefaultValue',
    reason: 'путь записи дефолта в реестр (:609)',
  },
  {
    function: 'filterApplicableLinkDefaultTargets',
    reason: 'применение дефолта — молчаливый пропуск неприменимой цели (:1176)',
  },
];

/**
 * Линия включения по данным: эти функции обязаны содержать проверку. Литерал,
 * а не `map` по реестру: вывод линии из реестра сделал бы снятие записи
 * реестра незаметным для самого правила.
 */
export const REQUIRED_CHECKS: readonly string[] = [
  'setLinkPropertyTargets',
  'addLinkPropertyTarget',
  'normalizeLinkDefaultValue',
  'filterApplicableLinkDefaultTargets',
];

/** Идентификаторы, которых в `property-service.ts` быть не должно. */
export const FORBIDDEN_IDENTIFIERS: readonly string[] = [
  'validateLinkTargetType',
  'allowedOppositeTypeIdsForValidation',
];

/** Строковые тексты отказа по типу цели, которых быть не должно. */
export const FORBIDDEN_LITERALS: readonly string[] = [
  'does not accept a value of this type',
];

/** Разбор исходника для чистых функций и фикстур. */
function createSourceFile(source: string, fileName = 'fixture.ts'): ts.SourceFile {
  return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Top-level объявление функции по имени (`export`/`async` — его модификаторы). */
function topLevelFunction(sf: ts.SourceFile, name: string): ts.FunctionDeclaration | null {
  for (const statement of sf.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name?.text === name) return statement;
  }
  return null;
}

/** Есть ли в поддереве настоящий вызов `callName(...)` (комментарии AST не видит). */
function containsCall(node: ts.Node, callName: string): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (found) return;
    if (
      ts.isCallExpression(child) &&
      ts.isIdentifier(child.expression) &&
      child.expression.text === callName
    ) {
      found = true;
      return;
    }
    ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/**
 * Нарушения «в функции нет проверки существования»: функции нет, у неё нет
 * тела или в теле нет настоящего вызова. Чистая функция — фикстуры
 * `CALL_FIXTURE_CASES` проверяют её напрямую.
 */
export function callViolations(
  source: string,
  functionName: string,
  callName: string,
): string[] {
  const sf = createSourceFile(source);
  const fn = topLevelFunction(sf, functionName);
  if (fn === null) return [`${functionName}: функция не найдена`];
  if (fn.body === undefined) return [`${functionName}: у функции нет тела`];
  return containsCall(fn.body, callName) ? [] : [`${functionName}: нет вызова ${callName}(`];
}

/**
 * Нарушения «проверка типа цели вернулась»: запрещённый идентификатор или
 * строковый/шаблонный текст отказа. Комментарии AST не видит; граница
 * (вызов через переменную/член объекта) — в шапке файла.
 */
export function forbiddenViolations(
  source: string,
  identifiers: readonly string[],
  literals: readonly string[],
): string[] {
  const sf = createSourceFile(source);
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && identifiers.includes(node.text)) {
      violations.push(`${node.text}: запрещённый идентификатор проверки типа цели`);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = node.getText(sf);
      for (const literal of literals) {
        if (text.includes(literal)) {
          violations.push(`строковый отказ по типу цели: «${text.slice(0, 100)}»`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/**
 * Нарушения линии включения по данным:
 * - линия пуста — красный: молча сузившийся обход не должен выглядеть чисто;
 * - запись реестра снята из линии — красный: реестр хранит обязательные
 *   записи независимо от линии;
 * - при `exact` ещё и запись линии, которой нет в реестре, — красный.
 * Чистая функция — кейсы `LINE_CHECK_CASES` проверяют её напрямую.
 */
export function lineViolations(
  lineName: string,
  line: readonly string[],
  registry: readonly string[],
  options: { exact?: boolean } = {},
): string[] {
  const violations: string[] = [];
  if (line.length === 0) {
    violations.push(`линия ${lineName} пуста — обход не сокращается до нуля`);
  }
  const present = new Set(line);
  for (const entry of registry) {
    if (!present.has(entry)) {
      violations.push(`${entry}: запись реестра снята из линии ${lineName}`);
    }
  }
  if (options.exact === true) {
    const required = new Set(registry);
    for (const entry of line) {
      if (!required.has(entry)) {
        violations.push(`${entry}: запись линии ${lineName} отсутствует в реестре`);
      }
    }
  }
  return violations;
}

/** Фикстурный кейс статической проверки вызова. */
interface CallFixtureCase {
  name: string;
  source: string;
  functionName: string;
  expected: 'red' | 'clean';
}

/**
 * Фикстуры `callViolations`. Отдельные кейсы держат ветки: настоящий вызов,
 * комментарий, чужая функция, вызов из строки, `export async function`.
 * Кейс «должно быть чисто» непустотой исходника защищён отдельной проверкой.
 */
export const CALL_FIXTURE_CASES: readonly CallFixtureCase[] = [
  {
    name: 'прямой вызов в теле — чисто',
    source: 'function checked() { assertLinkTargetExists(ndb, prop, id); }',
    functionName: 'checked',
    expected: 'clean',
  },
  {
    name: 'вызов в for-of — чисто',
    source: 'function checked() { for (const id of ids) assertLinkTargetExists(ndb, prop, id); }',
    functionName: 'checked',
    expected: 'clean',
  },
  {
    name: 'вызов в callback фильтра — чисто',
    source:
      'function checked() { return ids.filter((id) => { assertLinkTargetExists(ndb, prop, id); return true; }); }',
    functionName: 'checked',
    expected: 'clean',
  },
  {
    name: 'export async function: вызов в теле — чисто',
    source: 'export async function checked() { assertLinkTargetExists(ndb, prop, id); }',
    functionName: 'checked',
    expected: 'clean',
  },
  {
    name: 'вызов закомментирован — красный',
    source: 'function checked() { // assertLinkTargetExists(ndb, prop, id);\n}',
    functionName: 'checked',
    expected: 'red',
  },
  {
    name: 'блочный комментарий с вызовом — красный',
    source: 'function checked() { /* assertLinkTargetExists(ndb, prop, id); */ }',
    functionName: 'checked',
    expected: 'red',
  },
  {
    name: 'вызов в другой функции — красный',
    source:
      'function checked() {}\nfunction other() { assertLinkTargetExists(ndb, prop, id); }',
    functionName: 'checked',
    expected: 'red',
  },
  {
    name: 'вызов собран из строки — красный',
    source: "function checked() { const call = 'assertLinkTargetExists(ndb, prop, id)'; }",
    functionName: 'checked',
    expected: 'red',
  },
  {
    name: 'функция не найдена — красный',
    source: 'function other() { assertLinkTargetExists(ndb, prop, id); }',
    functionName: 'checked',
    expected: 'red',
  },
];

/** Реестр фикстур вызова: правится вместе с таблицей (ловушка снятия — `lineViolations`). */
export const CALL_FIXTURE_CASE_REGISTRY: readonly string[] = [
  'прямой вызов в теле — чисто',
  'вызов в for-of — чисто',
  'вызов в callback фильтра — чисто',
  'export async function: вызов в теле — чисто',
  'вызов закомментирован — красный',
  'блочный комментарий с вызовом — красный',
  'вызов в другой функции — красный',
  'вызов собран из строки — красный',
  'функция не найдена — красный',
];

/** Фикстурный кейс запрета проверки типа цели. */
interface ForbiddenFixtureCase {
  name: string;
  source: string;
  expected: 'red' | 'clean';
}

/** Фикстуры `forbiddenViolations`: идентификатор, текст отказа, комментарии. */
export const FORBIDDEN_FIXTURE_CASES: readonly ForbiddenFixtureCase[] = [
  {
    name: 'чистый вызов существования — чисто',
    source: 'function f() { assertLinkTargetExists(ndb, prop, id); }',
    expected: 'clean',
  },
  {
    name: 'вызов проверки типа — красный',
    source: 'function f() { validateLinkTargetType(ndb, prop, id); }',
    expected: 'red',
  },
  {
    name: 'идентификатор в комментарии — чисто',
    source: '// validateLinkTargetType(ndb, prop, id);\nconst a = 1;',
    expected: 'clean',
  },
  {
    name: 'текст отказа по типу — красный',
    source: "throw new Error('property \"x\" does not accept a value of this type');",
    expected: 'red',
  },
  {
    name: 'текст отказа в шаблоне — красный',
    source: 'throw new Error(`property "${prop.name}" does not accept a value of this type`);',
    expected: 'red',
  },
  {
    name: 'текст отказа в комментарии — чисто',
    source: '// does not accept a value of this type\nconst a = 1;',
    expected: 'clean',
  },
  {
    name: 'отбор типов для валидации — красный',
    source: 'function f() { return allowedOppositeTypeIdsForValidation(ndb, prop.id, side); }',
    expected: 'red',
  },
];

/** Реестр фикстур запрета: правится вместе с таблицей. */
export const FORBIDDEN_FIXTURE_CASE_REGISTRY: readonly string[] = [
  'чистый вызов существования — чисто',
  'вызов проверки типа — красный',
  'идентификатор в комментарии — чисто',
  'текст отказа по типу — красный',
  'текст отказа в шаблоне — красный',
  'текст отказа в комментарии — чисто',
  'отбор типов для валидации — красный',
];

/**
 * Sentinel-имена снятой записи: зашиты отдельно от линий и реестров, поэтому
 * связка «линия выведена из реестра + запись снята из реестра» краснит кейс.
 */
const REQUIRED_CHECK_SENTINELS: readonly string[] = [
  'setLinkPropertyTargets',
  'addLinkPropertyTarget',
  'normalizeLinkDefaultValue',
  'filterApplicableLinkDefaultTargets',
];

/** Самопроверка функции линий. */
interface LineCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

const LINE_CHECK_CASES: LineCheckCase[] = [
  {
    name: 'REQUIRED_CHECKS: пустая линия',
    expected: 'red',
    violations: lineViolations(
      'REQUIRED_CHECKS',
      [],
      REQUIRED_CHECKS_REGISTRY.map((entry) => entry.function),
      { exact: true },
    ),
  },
  ...REQUIRED_CHECK_SENTINELS.map((name): LineCheckCase => ({
    name: `REQUIRED_CHECKS: снята запись ${name}`,
    expected: 'red',
    violations: lineViolations(
      'REQUIRED_CHECKS',
      REQUIRED_CHECKS.filter((entry) => entry !== name),
      REQUIRED_CHECKS_REGISTRY.map((entry) => entry.function),
      { exact: true },
    ),
  })),
  {
    name: 'REQUIRED_CHECKS: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'REQUIRED_CHECKS',
      REQUIRED_CHECKS,
      REQUIRED_CHECKS_REGISTRY.map((entry) => entry.function),
      { exact: true },
    ),
  },
  {
    name: 'CALL_FIXTURE_CASES: пустая линия',
    expected: 'red',
    violations: lineViolations('CALL_FIXTURE_CASES', [], CALL_FIXTURE_CASE_REGISTRY, {
      exact: true,
    }),
  },
  {
    name: 'CALL_FIXTURE_CASES: снят кейс «вызов закомментирован — красный»',
    expected: 'red',
    violations: lineViolations(
      'CALL_FIXTURE_CASES',
      CALL_FIXTURE_CASES.map((testCase) => testCase.name).filter(
        (name) => name !== 'вызов закомментирован — красный',
      ),
      CALL_FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'CALL_FIXTURE_CASES: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'CALL_FIXTURE_CASES',
      CALL_FIXTURE_CASES.map((testCase) => testCase.name),
      CALL_FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'FORBIDDEN_FIXTURE_CASES: пустая линия',
    expected: 'red',
    violations: lineViolations('FORBIDDEN_FIXTURE_CASES', [], FORBIDDEN_FIXTURE_CASE_REGISTRY, {
      exact: true,
    }),
  },
  {
    name: 'FORBIDDEN_FIXTURE_CASES: снят кейс «вызов проверки типа — красный»',
    expected: 'red',
    violations: lineViolations(
      'FORBIDDEN_FIXTURE_CASES',
      FORBIDDEN_FIXTURE_CASES.map((testCase) => testCase.name).filter(
        (name) => name !== 'вызов проверки типа — красный',
      ),
      FORBIDDEN_FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'FORBIDDEN_FIXTURE_CASES: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'FORBIDDEN_FIXTURE_CASES',
      FORBIDDEN_FIXTURE_CASES.map((testCase) => testCase.name),
      FORBIDDEN_FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'линия: пустая без реестра',
    expected: 'red',
    violations: lineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия: запись реестра снята из линии',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a.ts'], ['fixture-a.ts', 'fixture-b.ts'], {
      exact: true,
    }),
  },
  {
    name: 'линия: надмножество реестра при exact — красный',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a.ts', 'fixture-b.ts'], ['fixture-a.ts'], {
      exact: true,
    }),
  },
  {
    name: 'линия: дополнительная запись допустима без exact',
    expected: 'clean',
    violations: lineViolations('fixtureLine', ['fixture-a.ts', 'fixture-b.ts'], ['fixture-a.ts']),
  },
];

/**
 * Реестр кейсов самопроверки — ЛИТЕРАЛ, а не вывод из `LINE_CHECK_CASES`:
 * иначе снятие кейса и его строки реестра было бы незаметно самому правилу;
 * одновременное удаление строки кейса и строки реестра краснит якорь скелета
 * и тексты `it`.
 */
const LINE_CHECK_REGISTRY: readonly string[] = [
  'REQUIRED_CHECKS: пустая линия',
  'REQUIRED_CHECKS: снята запись setLinkPropertyTargets',
  'REQUIRED_CHECKS: снята запись addLinkPropertyTarget',
  'REQUIRED_CHECKS: снята запись normalizeLinkDefaultValue',
  'REQUIRED_CHECKS: снята запись filterApplicableLinkDefaultTargets',
  'REQUIRED_CHECKS: линия согласована с реестром',
  'CALL_FIXTURE_CASES: пустая линия',
  'CALL_FIXTURE_CASES: снят кейс «вызов закомментирован — красный»',
  'CALL_FIXTURE_CASES: линия согласована с реестром',
  'FORBIDDEN_FIXTURE_CASES: пустая линия',
  'FORBIDDEN_FIXTURE_CASES: снят кейс «вызов проверки типа — красный»',
  'FORBIDDEN_FIXTURE_CASES: линия согласована с реестром',
  'линия: пустая без реестра',
  'линия: запись реестра снята из линии',
  'линия: надмножество реестра при exact — красный',
  'линия: дополнительная запись допустима без exact',
];

describe('guard: запись свойства-связи проверяет существование, а не тип цели (55853d6e)', () => {
  it('линии включения по данным не пусты и не сужены', () => {
    const found = [
      ...lineViolations(
        'REQUIRED_CHECKS',
        REQUIRED_CHECKS,
        REQUIRED_CHECKS_REGISTRY.map((entry) => entry.function),
        { exact: true },
      ),
      ...lineViolations(
        'CALL_FIXTURE_CASES',
        CALL_FIXTURE_CASES.map((testCase) => testCase.name),
        CALL_FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'FORBIDDEN_FIXTURE_CASES',
        FORBIDDEN_FIXTURE_CASES.map((testCase) => testCase.name),
        FORBIDDEN_FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'LINE_CHECK_CASES',
        LINE_CHECK_CASES.map((testCase) => testCase.name),
        LINE_CHECK_REGISTRY,
        { exact: true },
      ),
    ];
    assert.deepEqual(
      found,
      [],
      'Линии включения сторожа сузились: пустая линия или снятая запись ' +
        `ослабляет проверку молча.\n${found.join('\n')}`,
    );
  });

  it('самопроверка: функция линий краснит пустоту и снятые записи', () => {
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
    assert.deepEqual(failures, [], `самопроверка функции линий:\n${failures.join('\n')}`);
  });

  it('фикстуры: закомментированный вызов и чужая функция краснят', () => {
    const failures: string[] = [];
    for (const testCase of CALL_FIXTURE_CASES) {
      assert.ok(testCase.name.trim().length > 0, 'фикстура без имени');
      assert.ok(testCase.source.trim().length > 0, `фикстура «${testCase.name}» пуста`);
      const red =
        callViolations(testCase.source, testCase.functionName, EXISTENCE_CHECK).length > 0;
      if ((testCase.expected === 'red') !== red) {
        failures.push(`  • ${testCase.name}: ожидали ${testCase.expected}, получили ${red ? 'red' : 'clean'}`);
      }
    }
    assert.deepEqual(failures, [], `фикстуры вызова:\n${failures.join('\n')}`);
  });

  it('фикстуры: вызов проверки типа и текст отказа краснят', () => {
    const failures: string[] = [];
    for (const testCase of FORBIDDEN_FIXTURE_CASES) {
      assert.ok(testCase.name.trim().length > 0, 'фикстура без имени');
      assert.ok(testCase.source.trim().length > 0, `фикстура «${testCase.name}» пуста`);
      const red =
        forbiddenViolations(testCase.source, FORBIDDEN_IDENTIFIERS, FORBIDDEN_LITERALS).length > 0;
      if ((testCase.expected === 'red') !== red) {
        failures.push(`  • ${testCase.name}: ожидали ${testCase.expected}, получили ${red ? 'red' : 'clean'}`);
      }
    }
    assert.deepEqual(failures, [], `фикстуры запрета:\n${failures.join('\n')}`);
  });

  it('property-service.ts: существование на четырёх точках, проверка типа снята', () => {
    assert.ok(fs.existsSync(PROPERTY_SERVICE_SOURCE), `нет файла ${PROPERTY_SERVICE_SOURCE}`);
    const source = fs.readFileSync(PROPERTY_SERVICE_SOURCE, 'utf8');
    assert.ok(source.length > 50_000, `исходник property-service.ts подозрительно мал: ${source.length}`);

    const found = [
      ...REQUIRED_CHECKS.flatMap((functionName) =>
        callViolations(source, functionName, EXISTENCE_CHECK),
      ),
      ...forbiddenViolations(source, FORBIDDEN_IDENTIFIERS, FORBIDDEN_LITERALS),
    ];
    assert.deepEqual(
      found,
      [],
      'Запись свойства-связи обязана проверять существование цели и не отвергать её по типу ' +
        `(ошибка 55853d6e):\n${found.join('\n')}`,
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
const SELF_SOURCE_SKELETON_HASH = 'c4665cd83b281ebd';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным не пусты и не сужены', hash: '03b77c5495c0f3bd' },
  { name: 'самопроверка: функция линий краснит пустоту и снятые записи', hash: '32cc8f7663950a41' },
  { name: 'фикстуры: закомментированный вызов и чужая функция краснят', hash: '027cef967b0e6830' },
  { name: 'фикстуры: вызов проверки типа и текст отказа краснят', hash: '85d6d3ac92c83521' },
  { name: 'property-service.ts: существование на четырёх точках, проверка типа снята', hash: 'fac38240c8117371' },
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
