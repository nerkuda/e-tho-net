/**
 * Сторож сигнала активности владельца через фасад (ошибка 90d40f50, круг 1;
 * стандарт f36a5207-3f09-4534-a959-f4d5698d9a8f).
 *
 * Правило: локальная запись, меняющая активность владельца (`updated_at`/
 * `updated_by` на сервере), обязана эмитить сигнал активности владельца через
 * фасад `renderer/lib/etn.ts` — иначе открытая вкладка «Метаданные» держит
 * прежние «кем и когда изменено» (остаток класса 7064b22b).
 *
 * Что проверяется:
 *  1. Методы мостовых неймспейсов `comments`, `tasks`, `properties`
 *     (`client/src/preload/index.ts`) классифицированы: каждый — в
 *     `ACTIVITY_METHODS`, `READ_ONLY_METHODS` или `EXEMPT_ACTIVITY_METHODS`.
 *     Новый метод моста без классификации — красный.
 *  2. Для каждого метода из `ACTIVITY_METHODS` фасад `lib/etn.ts` содержит
 *     обёртку, которая после успешного вызова зовёт эмиттер
 *     (`emitCommentActivity`/`emitOwnerActivity`/`signalOwnerActivityChanged`).
 *  3. Единственное исключение — `comments.remove` (возвращает void): явный
 *     эмит `signalOwnerActivityChanged` по `fresh.targets` обязан быть в
 *     `screens/chronicle/chronicle.ts` (`removeRecord`). Аргументы сигнала
 *     проверяет поведенческий тест `editor-flicker-inplace.test.ts`.
 *  4. В `src/renderer` прямой доступ к `window.etn`/`globalThis.etn` запрещён
 *     вне `lib/etn.ts`: иначе запись обходит фасад и класс открывается заново.
 *
 * Вне правила: `thoughts.update`/`links.update` возвращают DTO и применяются
 * reflect-путём; точечные правки canvas/selection вне объёма 90d40f50.
 *
 * Самопроверка (стандарт f36a5207). Логика — чистые функции
 * `extractNamespaceMethods`, `extractFunctionBlock`, `facadeMethodBody`,
 * `bridgeClassificationViolations`, `facadeWrapperViolations`,
 * `exemptEmitterViolations`, `directBridgeViolations`, `emptyLineViolations`,
 * `caseLineViolations`, `assertionCountViolations`, `positiveCheckViolations`.
 * Таблица `SELF_CHECK_CASES` держит «должно краснить» и «должно быть чисто»
 * на каждую ветку детекторов адресной фикстурой; счётчик `selfCheckAssertions`
 * (Proxy над `assert`) требует проверку на кейс и удерживает собственный
 * фикстурный якорь «нулевое число проверок — красный». Линии включения по
 * данным (`BRIDGE_NAMESPACES`, `ACTIVITY_METHODS`, `READ_ONLY_METHODS`,
 * `EXEMPT_ACTIVITY_METHODS`, `SELF_CHECK_CASES`, `SELF_CHECK_BASELINE`,
 * `GUARD_POSITIVE_BASELINE`) проверяются на пустоту каждая своей проверкой;
 * `SELF_CHECK_BASELINE` и `GUARD_POSITIVE_BASELINE` двусторонне сверяются с
 * таблицами (`caseLineViolations`), стороны сверки — отдельные кейсы. Позитивы
 * реальных источников читают файлы независимо и сверяются с общим чтением.
 * Взаимный якорь `it` — `GUARD_POSITIVE_CHECKS` + повторная сверка позитивов
 * в первом `it`. Якорный блок `self-source-anchors` пересчитывается
 * генератором `npm run guard:anchors -- <явный путь>`.
 *
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors --
 * <пакет>`, проверка без записи — `npm run guard:anchors:check -- <пакет>`;
 * свежесть якорей стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или
 *     обоих якорных `it` при целых константах ловится проверкой свежести
 *     якорей (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` —
 *     также `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check --
 *     <пакет>`), а в сторожах с позитивами-мета «якорь: … удерживается» — ещё
 *     и самим сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только этот сторож: правило проверяет структуру исходников (обёртка и
 *     вызов эмиттера), а не достижимость вызова и значения аргументов; их
 *     удерживают поведенческие тесты `editor-flicker-inplace.test.ts`.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  listSourceFiles,
  selfSourceAnchorSuite,
  stripSourceComments,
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

const SELF_FILE = path.join(import.meta.dirname, 'guard-owner-activity-facade.test.ts');
const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');
const PRELOAD_TS = path.join(CLIENT_ROOT, 'src', 'preload', 'index.ts');
const ETN_TS = path.join(RENDERER_ROOT, 'lib', 'etn.ts');
const CHRONICLE_TS = path.join(RENDERER_ROOT, 'screens', 'chronicle', 'chronicle.ts');

/** Общее чтение реальных источников (независимое чтение — внутри `it`). */
function readSource(file: string): string {
  return fs.readFileSync(file, 'utf8');
}

const SHARED_PRELOAD = readSource(PRELOAD_TS);
const SHARED_ETN = readSource(ETN_TS);
const SHARED_CHRONICLE = readSource(CHRONICLE_TS);
const RENDERER_SOURCES: ReadonlyArray<{ file: string; content: string }> = listSourceFiles(
  RENDERER_ROOT,
).map((abs) => ({
  file: path.relative(RENDERER_ROOT, abs).replace(/\\/g, '/'),
  content: readSource(abs),
}));

/* ------------------------------------------------------------------ *
 * Линии включения по данным.
 * ------------------------------------------------------------------ */

/** Неймспейсы моста, запись которых двигает активность владельца. */
const BRIDGE_NAMESPACES: readonly string[] = ['comments', 'tasks', 'properties'];

/** Методы моста, меняющие активность владельца (фасад обязан эмитить сигнал). */
const ACTIVITY_METHODS: Readonly<Record<string, readonly string[]>> = {
  comments: ['create', 'createMulti', 'update', 'addTarget', 'removeTarget'],
  tasks: ['patch'],
  properties: ['set', 'remove'],
};

/** Методы моста, не меняющие активность владельца. */
const READ_ONLY_METHODS: Readonly<Record<string, readonly string[]>> = {
  comments: ['list', 'get'],
  tasks: ['list'],
  properties: ['get', 'reorder', 'crossResolve'],
};

/**
 * Методы с явным эмитом вне фасада. `comments.remove` возвращает void —
 * сигнал шлёт `removeRecord` экрана хроники по `fresh.targets`.
 */
const EXEMPT_ACTIVITY_METHODS: readonly string[] = ['comments.remove'];

/** Файл фасада — единственное разрешённое место прямого доступа к мосту. */
const ALLOWED_BRIDGE_FILES: readonly string[] = ['lib/etn.ts'];

/* ------------------------------------------------------------------ *
 * Чистые детекторы.
 * ------------------------------------------------------------------ */

/**
 * Методы неймспейса из объекта `buildApi` в preload (`    comments: { ... },`).
 * `null` — блок неймспейса не найден.
 */
function extractNamespaceMethods(source: string, namespace: string): string[] | null {
  const blockRe = new RegExp(`^ {4}${namespace}: \\{([\\s\\S]*?)^ {4}\\},`, 'm');
  const match = blockRe.exec(source);
  if (match === null) return null;
  const methods: string[] = [];
  for (const line of match[1]!.split('\n')) {
    const method = /^ {6}([A-Za-z_$][\w$]*):\s/.exec(line);
    if (method !== null) methods.push(method[1]!);
  }
  return methods;
}

/**
 * Тело функции (от объявления до парной закрывающей скобки) по имени.
 * `null` — функция в исходнике не найдена.
 */
function extractFunctionBlock(source: string, name: string): string | null {
  const re = new RegExp(`(?:export\\s+)?(?:async\\s+)?function\\s+${name}\\s*\\(`);
  const match = re.exec(source);
  if (match === null) return null;
  const braceStart = source.indexOf('{', match.index + match[0].length);
  if (braceStart < 0) return null;
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(match.index, i + 1);
    }
  }
  return null;
}

/** Тело переопределённого метода фасада (`    method: (...) => ...`) или `null`. */
function facadeMethodBody(functionBlock: string, method: string): string | null {
  const re = new RegExp(`^ {4}${method}: \\(`, 'm');
  const match = re.exec(functionBlock);
  if (match === null) return null;
  const after = functionBlock.slice(match.index + match[0].length);
  const next = /^ {4}[A-Za-z_$][\w$]*: \(/m.exec(after);
  return next === null ? after : after.slice(0, next.index);
}

/**
 * Классификация методов моста: все методы неймспейсов должны быть в одной из
 * трёх линий, а каждая строка линий — существовать в мосту.
 */
function bridgeClassificationViolations(
  preloadSource: string,
  namespaces: readonly string[],
  activity: Readonly<Record<string, readonly string[]>>,
  readOnly: Readonly<Record<string, readonly string[]>>,
  exempt: readonly string[],
): string[] {
  const violations: string[] = [];
  const exemptSet = new Set(exempt);
  for (const namespace of namespaces) {
    const methods = extractNamespaceMethods(preloadSource, namespace);
    if (methods === null) {
      violations.push(`preload: не найден блок методов неймспейса ${namespace}`);
      continue;
    }
    const activitySet = new Set(activity[namespace] ?? []);
    const readOnlySet = new Set(readOnly[namespace] ?? []);
    const actual = new Set(methods);
    for (const method of methods) {
      const key = `${namespace}.${method}`;
      if (!activitySet.has(method) && !readOnlySet.has(method) && !exemptSet.has(key)) {
        violations.push(`${key}: метод моста не классифицирован (activity/read-only/exempt)`);
      }
    }
    const classified = [
      ...activitySet,
      ...readOnlySet,
      ...[...exemptSet]
        .filter((key) => key.startsWith(`${namespace}.`))
        .map((key) => key.slice(namespace.length + 1)),
    ];
    for (const method of classified) {
      if (!actual.has(method)) {
        violations.push(`${namespace}.${method}: классификация устарела — метода нет в preload`);
      }
    }
  }
  return violations;
}

/** Обёртки активности в фасаде: функция неймспейса, метод и вызов эмиттера. */
function facadeWrapperViolations(
  facadeSource: string,
  activity: Readonly<Record<string, readonly string[]>>,
): string[] {
  const violations: string[] = [];
  const emitterRe = /\b(?:emitCommentActivity|emitOwnerActivity|signalOwnerActivityChanged)\s*\(/;
  for (const [namespace, methods] of Object.entries(activity)) {
    const block = extractFunctionBlock(facadeSource, `${namespace}Facade`);
    if (block === null) {
      violations.push(`lib/etn.ts: не найдена функция ${namespace}Facade`);
      continue;
    }
    for (const method of methods) {
      const body = facadeMethodBody(block, method);
      if (body === null) {
        violations.push(`lib/etn.ts: ${namespace}Facade не оборачивает ${namespace}.${method}`);
        continue;
      }
      if (!emitterRe.test(body)) {
        violations.push(
          `lib/etn.ts: обёртка ${namespace}Facade.${method} не эмитит активность владельца`,
        );
      }
    }
  }
  return violations;
}

/** Явный эмит для исключений `comments.remove` в `chronicle.ts removeRecord`. */
function exemptEmitterViolations(
  chronicleSource: string,
  exemptions: readonly string[],
): string[] {
  const violations: string[] = [];
  for (const key of exemptions) {
    if (key !== 'comments.remove') {
      violations.push(`${key}: исключение без известного явного эмита`);
      continue;
    }
    const block = extractFunctionBlock(chronicleSource, 'removeRecord');
    if (block === null) {
      violations.push('chronicle.ts: не найден removeRecord для исключения comments.remove');
      continue;
    }
    if (!/signalOwnerActivityChanged\s*\(/.test(block)) {
      violations.push('chronicle.ts: removeRecord не шлёт сигнал активности владельца');
    }
    if (!/fresh\.targets/.test(block)) {
      violations.push('chronicle.ts: removeRecord не перечисляет цели по fresh.targets');
    }
  }
  return violations;
}

const DIRECT_BRIDGE_PATTERN =
  /\b(?:window|globalThis)\s*(?:\.\s*etn\b|\[\s*['"]etn['"]\s*\])/;

/** Прямой доступ к мосту вне фасада: нарушение на каждую совпавшую строку. */
function directBridgeViolations(
  files: ReadonlyArray<{ file: string; content: string }>,
  allowed: readonly string[],
): string[] {
  const violations: string[] = [];
  const allowedSet = new Set(allowed);
  for (const { file, content } of files) {
    if (allowedSet.has(file)) continue;
    const lines = stripSourceComments(content).split('\n');
    lines.forEach((line, index) => {
      if (DIRECT_BRIDGE_PATTERN.test(line)) {
        violations.push(`${file}:${index + 1}: прямой доступ к window.etn в обход lib/etn.ts`);
      }
    });
  }
  return violations;
}

/** Линия включения по данным пуста — красный. */
function emptyLineViolations(lineName: string, length: number): string[] {
  if (length > 0) return [];
  return [`линия ${lineName} пуста — перечень не сокращается до нуля`];
}

/** Двусторонняя сверка линии имён с таблицей кейсов (стороны — разные кейсы). */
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

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/* ------------------------------------------------------------------ *
 * Фикстуры самопроверки.
 * ------------------------------------------------------------------ */

/** Собрать блоки неймспейсов preload в форме `buildApi`. */
function preloadFixture(namespaces: Readonly<Record<string, readonly string[]>>): string {
  return Object.entries(namespaces)
    .map(
      ([namespace, methods]) =>
        `    ${namespace}: {\n` +
        methods
          .map((method) => `      ${method}: () => invoke('${namespace}.${method}'),`)
          .join('\n') +
        '\n    },',
    )
    .join('\n');
}

const FIXTURE_NAMESPACES: readonly string[] = ['comments', 'tasks'];
const FIXTURE_ACTIVITY = { comments: ['update'], tasks: ['patch'] } as const;
const FIXTURE_READ_ONLY = { comments: ['get'], tasks: ['list'] } as const;
const FIXTURE_EXEMPT: readonly string[] = ['comments.remove'];

const FIXTURE_PRELOAD_CLEAN = preloadFixture({
  comments: ['get', 'update', 'remove'],
  tasks: ['list', 'patch'],
});
const FIXTURE_PRELOAD_UNKNOWN = preloadFixture({
  comments: ['get', 'update', 'remove', 'archive'],
  tasks: ['list', 'patch'],
});
const FIXTURE_PRELOAD_STALE = preloadFixture({
  comments: ['get', 'remove'],
  tasks: ['list', 'patch'],
});
const FIXTURE_PRELOAD_NO_NAMESPACE = preloadFixture({
  comments: ['get', 'update', 'remove'],
});

const FIXTURE_FACADE_CLEAN = [
  'function commentsFacade(bridge: any) {',
  '  return {',
  '    ...base,',
  '    update: (id: string) =>',
  '      base.update(id).then((comment: any) => {',
  '        emitCommentActivity(comment);',
  '        return comment;',
  '      }),',
  '  };',
  '}',
].join('\n');
const FIXTURE_FACADE_NO_FUNCTION = 'const noFacade = 1;';
const FIXTURE_FACADE_NO_WRAPPER = [
  'function commentsFacade(bridge: any) {',
  '  return {',
  '    ...base,',
  '  };',
  '}',
].join('\n');
const FIXTURE_FACADE_NO_EMITTER = [
  'function commentsFacade(bridge: any) {',
  '  return {',
  '    ...base,',
  '    update: (id: string) => base.update(id),',
  '  };',
  '}',
].join('\n');
const FIXTURE_FACADE_SECOND_EMITTER = [
  'function commentsFacade(bridge: any) {',
  '  return {',
  '    ...base,',
  '    update: (id: string) => base.update(id),',
  '    create: (input: any) =>',
  '      base.create(input).then((comment: any) => {',
  '        emitCommentActivity(comment);',
  '        return comment;',
  '      }),',
  '  };',
  '}',
].join('\n');

const FIXTURE_CHRONICLE_CLEAN = [
  'export async function removeRecord(id: string): Promise<void> {',
  '  await etn.comments.remove(NET, id, 1);',
  '  for (const target of fresh.targets) {',
  '    signalOwnerActivityChanged(target.owner_type, target.owner_id);',
  '  }',
  '}',
].join('\n');
const FIXTURE_CHRONICLE_NO_FUNCTION = 'export const noRemoveRecord = 1;';
const FIXTURE_CHRONICLE_NO_SIGNAL = [
  'export async function removeRecord(id: string): Promise<void> {',
  '  for (const target of fresh.targets) {',
  '    void target;',
  '  }',
  '}',
].join('\n');
const FIXTURE_CHRONICLE_NO_TARGETS = [
  'export async function removeRecord(id: string): Promise<void> {',
  '  for (const target of items) {',
  '    signalOwnerActivityChanged(target.owner_type, target.owner_id);',
  '  }',
  '}',
].join('\n');

interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Таблица самопроверки: «должно краснить» / «должно быть чисто» по веткам. */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'извлечение методов моста: блок найден',
    run: () =>
      assert.deepEqual(extractNamespaceMethods(FIXTURE_PRELOAD_CLEAN, 'comments'), [
        'get',
        'update',
        'remove',
      ]),
  },
  {
    name: 'извлечение методов моста: блока нет',
    run: () =>
      assert.deepEqual(extractNamespaceMethods(FIXTURE_PRELOAD_CLEAN, 'missing'), null),
  },
  {
    name: 'классификация моста: чистый набор',
    run: () =>
      assert.deepEqual(
        bridgeClassificationViolations(
          FIXTURE_PRELOAD_CLEAN,
          FIXTURE_NAMESPACES,
          FIXTURE_ACTIVITY,
          FIXTURE_READ_ONLY,
          FIXTURE_EXEMPT,
        ),
        [],
      ),
  },
  {
    name: 'классификация моста: новый метод не классифицирован',
    run: () =>
      assert.deepEqual(
        bridgeClassificationViolations(
          FIXTURE_PRELOAD_UNKNOWN,
          FIXTURE_NAMESPACES,
          FIXTURE_ACTIVITY,
          FIXTURE_READ_ONLY,
          FIXTURE_EXEMPT,
        ),
        ['comments.archive: метод моста не классифицирован (activity/read-only/exempt)'],
      ),
  },
  {
    name: 'классификация моста: классификация устарела',
    run: () =>
      assert.deepEqual(
        bridgeClassificationViolations(
          FIXTURE_PRELOAD_STALE,
          FIXTURE_NAMESPACES,
          FIXTURE_ACTIVITY,
          FIXTURE_READ_ONLY,
          FIXTURE_EXEMPT,
        ),
        ['comments.update: классификация устарела — метода нет в preload'],
      ),
  },
  {
    name: 'классификация моста: нет блока неймспейса',
    run: () =>
      assert.deepEqual(
        bridgeClassificationViolations(
          FIXTURE_PRELOAD_NO_NAMESPACE,
          FIXTURE_NAMESPACES,
          FIXTURE_ACTIVITY,
          FIXTURE_READ_ONLY,
          FIXTURE_EXEMPT,
        ),
        ['preload: не найден блок методов неймспейса tasks'],
      ),
  },
  {
    name: 'фасад: чистые обёртки эмитят активность',
    run: () =>
      assert.deepEqual(facadeWrapperViolations(FIXTURE_FACADE_CLEAN, { comments: ['update'] }), []),
  },
  {
    name: 'фасад: нет функции неймспейса',
    run: () =>
      assert.deepEqual(facadeWrapperViolations(FIXTURE_FACADE_NO_FUNCTION, { comments: ['update'] }), [
        'lib/etn.ts: не найдена функция commentsFacade',
      ]),
  },
  {
    name: 'фасад: метод не обёрнут',
    run: () =>
      assert.deepEqual(facadeWrapperViolations(FIXTURE_FACADE_NO_WRAPPER, { comments: ['update'] }), [
        'lib/etn.ts: commentsFacade не оборачивает comments.update',
      ]),
  },
  {
    name: 'фасад: обёртка без эмиттера',
    run: () =>
      assert.deepEqual(facadeWrapperViolations(FIXTURE_FACADE_NO_EMITTER, { comments: ['update'] }), [
        'lib/etn.ts: обёртка commentsFacade.update не эмитит активность владельца',
      ]),
  },
  {
    name: 'фасад: первый метод без эмиттера не маскируется вторым',
    run: () =>
      assert.deepEqual(
        facadeWrapperViolations(FIXTURE_FACADE_SECOND_EMITTER, { comments: ['update', 'create'] }),
        ['lib/etn.ts: обёртка commentsFacade.update не эмитит активность владельца'],
      ),
  },
  {
    name: 'исключение: removeRecord шлёт сигнал по fresh.targets',
    run: () =>
      assert.deepEqual(exemptEmitterViolations(FIXTURE_CHRONICLE_CLEAN, ['comments.remove']), []),
  },
  {
    name: 'исключение: неизвестное исключение',
    run: () =>
      assert.deepEqual(
        exemptEmitterViolations(FIXTURE_CHRONICLE_CLEAN, ['comments.archive']),
        ['comments.archive: исключение без известного явного эмита'],
      ),
  },
  {
    name: 'исключение: нет removeRecord',
    run: () =>
      assert.deepEqual(
        exemptEmitterViolations(FIXTURE_CHRONICLE_NO_FUNCTION, ['comments.remove']),
        ['chronicle.ts: не найден removeRecord для исключения comments.remove'],
      ),
  },
  {
    name: 'исключение: removeRecord без сигнала',
    run: () =>
      assert.deepEqual(
        exemptEmitterViolations(FIXTURE_CHRONICLE_NO_SIGNAL, ['comments.remove']),
        ['chronicle.ts: removeRecord не шлёт сигнал активности владельца'],
      ),
  },
  {
    name: 'исключение: removeRecord без fresh.targets',
    run: () =>
      assert.deepEqual(
        exemptEmitterViolations(FIXTURE_CHRONICLE_NO_TARGETS, ['comments.remove']),
        ['chronicle.ts: removeRecord не перечисляет цели по fresh.targets'],
      ),
  },
  {
    name: 'прямой доступ: window.etn вне lib/etn.ts — красный',
    run: () =>
      assert.deepEqual(
        directBridgeViolations(
          [{ file: 'editor/x.ts', content: "const x = window.etn.comments.update('n', 'id');\n" }],
          ALLOWED_BRIDGE_FILES,
        ),
        ['editor/x.ts:1: прямой доступ к window.etn в обход lib/etn.ts'],
      ),
  },
  {
    name: 'прямой доступ: упоминание в комментарии — чисто',
    run: () =>
      assert.deepEqual(
        directBridgeViolations(
          [{ file: 'editor/x.ts', content: '// window.etn.comments.update\nconst x = 1;\n' }],
          ALLOWED_BRIDGE_FILES,
        ),
        [],
      ),
  },
  {
    name: 'прямой доступ: lib/etn.ts разрешён',
    run: () =>
      assert.deepEqual(
        directBridgeViolations(
          [{ file: 'lib/etn.ts', content: 'const bridge = window.etn;\n' }],
          ALLOWED_BRIDGE_FILES,
        ),
        [],
      ),
  },
  {
    name: "прямой доступ: window['etn'] — красный",
    run: () =>
      assert.deepEqual(
        directBridgeViolations(
          [{ file: 'screens/y.ts', content: "const x = globalThis['etn'].tasks.patch;\n" }],
          ALLOWED_BRIDGE_FILES,
        ),
        ['screens/y.ts:1: прямой доступ к window.etn в обход lib/etn.ts'],
      ),
  },
  {
    name: 'линия: пустая — красный',
    run: () =>
      assert.deepEqual(emptyLineViolations('fixtureLine', 0), [
        'линия fixtureLine пуста — перечень не сокращается до нуля',
      ]),
  },
  {
    name: 'линия: не пуста — чисто',
    run: () => assert.deepEqual(emptyLineViolations('fixtureLine', 2), []),
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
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
    name: 'позитив-мета: шаблон найден — чисто',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'fixture', pattern: /token/, reason: 'шаблон не найден' }],
          'here token here',
        ),
        [],
      ),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'fixture', pattern: /token/, reason: 'шаблон не найден' }],
          'nothing',
        ),
        ['fixture: шаблон не найден'],
      ),
  },
];

/** Базовая линия имён кейсов самопроверки (двусторонняя сверка с таблицей). */
const SELF_CHECK_BASELINE: readonly string[] = [
  'извлечение методов моста: блок найден',
  'извлечение методов моста: блока нет',
  'классификация моста: чистый набор',
  'классификация моста: новый метод не классифицирован',
  'классификация моста: классификация устарела',
  'классификация моста: нет блока неймспейса',
  'фасад: чистые обёртки эмитят активность',
  'фасад: нет функции неймспейса',
  'фасад: метод не обёрнут',
  'фасад: обёртка без эмиттера',
  'фасад: первый метод без эмиттера не маскируется вторым',
  'исключение: removeRecord шлёт сигнал по fresh.targets',
  'исключение: неизвестное исключение',
  'исключение: нет removeRecord',
  'исключение: removeRecord без сигнала',
  'исключение: removeRecord без fresh.targets',
  'прямой доступ: window.etn вне lib/etn.ts — красный',
  'прямой доступ: упоминание в комментарии — чисто',
  'прямой доступ: lib/etn.ts разрешён',
  "прямой доступ: window['etn'] — красный",
  'линия: пустая — красный',
  'линия: не пуста — чисто',
  'линия кейсов: пустая линия',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки, проверок
 * пустоты линий или самого `it` (либо его якоря в первом `it`) краснит прогон.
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
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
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
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);\s*\}\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: BRIDGE_NAMESPACES проверяется',
    pattern: /emptyLineViolations\('BRIDGE_NAMESPACES', BRIDGE_NAMESPACES\.length\)/,
    reason: 'проверка пустоты линии BRIDGE_NAMESPACES снята',
  },
  {
    name: 'линии включения: ACTIVITY_METHODS проверяется',
    pattern: /emptyLineViolations\('ACTIVITY_METHODS', Object\.values\(ACTIVITY_METHODS\)\.flat\(\)\.length\)/,
    reason: 'проверка пустоты линии ACTIVITY_METHODS снята',
  },
  {
    name: 'линии включения: READ_ONLY_METHODS проверяется',
    pattern: /emptyLineViolations\('READ_ONLY_METHODS', Object\.values\(READ_ONLY_METHODS\)\.flat\(\)\.length\)/,
    reason: 'проверка пустоты линии READ_ONLY_METHODS снята',
  },
  {
    name: 'линии включения: EXEMPT_ACTIVITY_METHODS проверяется',
    pattern: /emptyLineViolations\('EXEMPT_ACTIVITY_METHODS', EXEMPT_ACTIVITY_METHODS\.length\)/,
    reason: 'проверка пустоты линии EXEMPT_ACTIVITY_METHODS снята',
  },
  {
    name: 'линии включения: SELF_CHECK_CASES проверяется',
    pattern: /emptyLineViolations\('SELF_CHECK_CASES', SELF_CHECK_CASES\.length\)/,
    reason: 'проверка пустоты таблицы SELF_CHECK_CASES снята',
  },
  {
    name: 'линии включения: SELF_CHECK_BASELINE проверяется',
    pattern: /emptyLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE\.length\)/,
    reason: 'проверка пустоты линии SELF_CHECK_BASELINE снята',
  },
  {
    name: 'линии включения: GUARD_POSITIVE_BASELINE проверяется',
    pattern: /emptyLineViolations\('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE\.length\)/,
    reason: 'проверка пустоты линии GUARD_POSITIVE_BASELINE снята',
  },
  {
    name: 'линии включения: вызов assertNonEmptyLines в первом it',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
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
  'линии включения: BRIDGE_NAMESPACES проверяется',
  'линии включения: ACTIVITY_METHODS проверяется',
  'линии включения: READ_ONLY_METHODS проверяется',
  'линии включения: EXEMPT_ACTIVITY_METHODS проверяется',
  'линии включения: SELF_CHECK_CASES проверяется',
  'линии включения: SELF_CHECK_BASELINE проверяется',
  'линии включения: GUARD_POSITIVE_BASELINE проверяется',
  'линии включения: вызов assertNonEmptyLines в первом it',
  'якорь: линия имён кейсов самопроверки удерживается',
];

/** Каждая линия включения по данным проверяется на пустоту своей проверкой. */
function assertNonEmptyLines(): void {
  assert.deepEqual(
    emptyLineViolations('BRIDGE_NAMESPACES', BRIDGE_NAMESPACES.length),
    [],
    'якорь: линия BRIDGE_NAMESPACES пуста',
  );
  assert.deepEqual(
    emptyLineViolations('ACTIVITY_METHODS', Object.values(ACTIVITY_METHODS).flat().length),
    [],
    'якорь: линия ACTIVITY_METHODS пуста',
  );
  assert.deepEqual(
    emptyLineViolations('READ_ONLY_METHODS', Object.values(READ_ONLY_METHODS).flat().length),
    [],
    'якорь: линия READ_ONLY_METHODS пуста',
  );
  assert.deepEqual(
    emptyLineViolations('EXEMPT_ACTIVITY_METHODS', EXEMPT_ACTIVITY_METHODS.length),
    [],
    'якорь: линия EXEMPT_ACTIVITY_METHODS пуста',
  );
  assert.deepEqual(
    emptyLineViolations('SELF_CHECK_CASES', SELF_CHECK_CASES.length),
    [],
    'якорь: таблица SELF_CHECK_CASES пуста',
  );
  assert.deepEqual(
    emptyLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE.length),
    [],
    'якорь: линия SELF_CHECK_BASELINE пуста',
  );
  assert.deepEqual(
    emptyLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE.length),
    [],
    'якорь: линия GUARD_POSITIVE_BASELINE пуста',
  );
}

describe('guard: локальная запись эмитит активность владельца через фасад (90d40f50)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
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

  it('мост preload: методы comments/tasks/properties классифицированы', () => {
    const direct = fs.readFileSync(PRELOAD_TS, 'utf8');
    assert.equal(SHARED_PRELOAD, direct, 'общее чтение preload совпадает с независимым');
    assert.deepEqual(
      bridgeClassificationViolations(
        direct,
        BRIDGE_NAMESPACES,
        ACTIVITY_METHODS,
        READ_ONLY_METHODS,
        EXEMPT_ACTIVITY_METHODS,
      ),
      [],
      'метод моста без классификации или устаревшая классификация',
    );
  });

  it('фасад lib/etn.ts: каждая запись активности эмитит сигнал владельца', () => {
    const direct = fs.readFileSync(ETN_TS, 'utf8');
    assert.equal(SHARED_ETN, direct, 'общее чтение фасада совпадает с независимым');
    assert.deepEqual(
      facadeWrapperViolations(direct, ACTIVITY_METHODS),
      [],
      'запись активности без эмиттера в фасаде',
    );
  });

  it('исключение comments.remove: явный сигнал в chronicle.removeRecord', () => {
    const direct = fs.readFileSync(CHRONICLE_TS, 'utf8');
    assert.equal(SHARED_CHRONICLE, direct, 'общее чтение chronicle.ts совпадает с независимым');
    assert.deepEqual(
      exemptEmitterViolations(direct, EXEMPT_ACTIVITY_METHODS),
      [],
      'исключение comments.remove без явного сигнала активности',
    );
  });

  it('прямой доступ к window.etn вне lib/etn.ts запрещён', () => {
    const direct = listSourceFiles(RENDERER_ROOT).map((abs) => ({
      file: path.relative(RENDERER_ROOT, abs).replace(/\\/g, '/'),
      content: fs.readFileSync(abs, 'utf8'),
    }));
    assert.deepEqual(
      RENDERER_SOURCES,
      direct,
      'общее чтение дерева рендерера совпадает с независимым',
    );
    assert.deepEqual(
      directBridgeViolations(direct, ALLOWED_BRIDGE_FILES),
      [],
      'запись в обход фасада lib/etn.ts открывает класс 90d40f50 заново',
    );
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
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
const SELF_SOURCE_SKELETON_HASH = '411bd5e6fae39f42';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'мост preload: методы comments/tasks/properties классифицированы', hash: '9029342512e76d5a' },
  { name: 'фасад lib/etn.ts: каждая запись активности эмитит сигнал владельца', hash: '5d747173e51ea6b1' },
  { name: 'исключение comments.remove: явный сигнал в chronicle.removeRecord', hash: '9be3d932c4570a23' },
  { name: 'прямой доступ к window.etn вне lib/etn.ts запрещён', hash: '565cc325de3fb7d1' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
];

/* self-source-anchors:end */

selfSourceAnchorSuite(
  import.meta.url,
  'guard-owner-activity-facade.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
