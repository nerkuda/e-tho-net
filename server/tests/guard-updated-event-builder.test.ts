/**
 * Сторож: payload событий `thought.updated` и `link.updated` собирается только
 * общим сборщиком (0.17.3, ошибка 046cd76a; стандарт «Правило без теста-сторожа
 * не считается введённым»).
 *
 * Решение заказчика по 046cd76a: `thought.updated` и `link.updated` несут
 * `updated_at`, `updated_at_ms`, `updated_by` из записанной строки. Чтобы
 * поля не начали собирать вручную в обход общего модуля, каждое место
 * `server/src` (все `.ts`) с литеральным `type: 'thought.updated'` обязано иметь
 * `data` прямым вызовом `thoughtUpdatedData(...)`, а с литеральным
 * `type: 'link.updated'` — `linkUpdatedData(...)`. Единственное исключение —
 * сам модуль сборщика `realtime/updated-event.ts` (в нём живут реализации).
 * Тип `type: '...updated' as const` снимается до строкового литерала.
 *
 * Граница. Сторож статический и смотрит объектные литералы с прямым
 * свойством `type`; тип события, переданный переменной/помощником, и `data`,
 * собранная в промежуточной переменной, не прослеживаются (последняя
 * отвергается как не прямой вызов сборщика). Контракт значений и поведения
 * держат `updated-event-fields.test.ts`, `mcp-write-scalar-events.test.ts`,
 * `mcp-bulk-update-pooled.test.ts` и `realtime-gateway.test.ts`.
 *
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations`
 * держат полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` +
 * `selfSourceSkeletonViolations` — весь код, фикстуры и чтения источников вне
 * `it`; подмена чтения/источника, no-op помощника, снятие `it`/ассерта —
 * красный (скелет помнит и число `it`); пара взаимных якорных `it` ловит
 * снятие каждого из них и подмену собственного чтения.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <путь>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть
 * якорей стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие обоих якорных `it` при целых константах: сам сторож зелёный
 *     (5/5), но `guard-anchors-fresh` красный («объявлено 7 it, в файле 5») —
 *     полный `npm test` красный. Снятие всего якорного блока
 *     (`self-source-anchors:start`…`end`): `guard-anchors-fresh` и
 *     `guard:anchors:check -- server` зелёные (файл без маркера в перечень не
 *     попадает), но `guard:anchors:check -- <путь этого файла>` выходит с
 *     кодом 1 («нет блока якорей»).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Сторож не прослеживает событие через переменную/помощник и data через
 *     промежуточную переменную; объект с `type` не в списке двух событий
 *     пропускается.
 *  5. Как и пара «кейс + строка линии» (`SELF_CHECK_CASES` ↔
 *     `SELF_CHECK_BASELINE`), согласованное снятие позитива из
 *     `GUARD_POSITIVE_CHECKS` вместе с его строкой `GUARD_POSITIVE_BASELINE`
 *     и строкой канона `GUARD_POSITIVE_REQUIRED` логически неотличимо от
 *     «так и было» — ловится только якорным блоком.
 */

import assertNode from 'node:assert/strict';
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
const assert: typeof assertNode = new Proxy(assertNode, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

const SERVER_SRC_ROOT = path.resolve(import.meta.dirname, '..', 'src');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-updated-event-builder.test.ts');

/**
 * Правила событий: литерал типа → обязательный сборщик data. Линия
 * включения по данным: пустой реестр и пропавшее правило краснят
 * самопроверку (`builderRegistryViolations`).
 */
const UPDATED_EVENT_BUILDERS: Readonly<Record<string, string>> = {
  'thought.updated': 'thoughtUpdatedData',
  'link.updated': 'linkUpdatedData',
};

/**
 * Единственный модуль-исключение — реализация общего сборщика. Точное
 * сравнение пути (не суффикс): копия рядом с оригиналом не освобождается.
 */
const EXEMPT_MODULES: readonly string[] = ['realtime/updated-event.ts'];

/**
 * Снять обёртку `as const`/`as T` с выражения: в эмиттерах тип события и
 * результат сборщика часто пишутся с `as const`.
 */
function unwrapAsExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (ts.isAsExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** Текст строкового литерала типа события или `null`, если это не литерал. */
function stringLiteralValue(expression: ts.Expression): string | null {
  const current = unwrapAsExpression(expression);
  return ts.isStringLiteral(current) ? current.text : null;
}

/** Имя свойства объектного литерала (`type`, `'type'`, `data`). */
function propertyNameText(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name)) return name.text;
  return null;
}

/** `data` — прямой вызов ожидаемого сборщика (`thoughtUpdatedData(...)`). */
function isBuilderCall(expression: ts.Expression, builder: string): boolean {
  const current = unwrapAsExpression(expression);
  return (
    ts.isCallExpression(current) &&
    ts.isIdentifier(current.expression) &&
    current.expression.text === builder
  );
}

/**
 * Чистый детектор: текст исходника → список нарушений. Каждое место с
 * литеральным `type: 'thought.updated' | 'link.updated'` обязано иметь
 * прямое свойство `data` с вызовом своего сборщика; остальные события и
 * модуль-исключение не проверяются.
 */
function updatedEventPayloadViolations(source: string, relPath = 'fixture.ts'): string[] {
  if (EXEMPT_MODULES.includes(relPath)) return [];
  const sourceFile = ts.createSourceFile(
    relPath,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const violations: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isObjectLiteralExpression(node)) {
      const typeProperty = node.properties.find(
        (property): property is ts.PropertyAssignment =>
          ts.isPropertyAssignment(property) && propertyNameText(property.name) === 'type',
      );
      if (typeProperty !== undefined) {
        const eventType = stringLiteralValue(typeProperty.initializer);
        if (
          eventType !== null &&
          Object.prototype.hasOwnProperty.call(UPDATED_EVENT_BUILDERS, eventType)
        ) {
          const builder = UPDATED_EVENT_BUILDERS[eventType]!;
          const line = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
          const dataProperty = node.properties.find(
            (property): property is ts.PropertyAssignment =>
              ts.isPropertyAssignment(property) && propertyNameText(property.name) === 'data',
          );
          if (dataProperty === undefined) {
            violations.push(
              `${relPath}:${line}: ${eventType} — нет поля data (ожидается ${builder}())`,
            );
          } else if (!isBuilderCall(dataProperty.initializer, builder)) {
            violations.push(
              `${relPath}:${line}: ${eventType} — data не собирается через ${builder}()`,
            );
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return violations;
}

/** Независимая проверка реестра правил: пустая линия, пропавшее правило и чужой сборщик — красные. */
function builderRegistryViolations(registry: Readonly<Record<string, string>>): string[] {
  if (Object.keys(registry).length === 0) {
    return ['UPDATED_EVENT_BUILDERS: линия правил пуста'];
  }
  const violations: string[] = [];
  for (const [eventType, expectedBuilder] of [
    ['thought.updated', 'thoughtUpdatedData'],
    ['link.updated', 'linkUpdatedData'],
  ] as const) {
    if (registry[eventType] !== expectedBuilder) {
      violations.push(
        `UPDATED_EVENT_BUILDERS: ${eventType} — ожидается ${expectedBuilder}`,
      );
    }
  }
  return violations;
}

/** Линия исключений: пустая линия и лишний модуль — красные. */
function exemptModulesViolations(exempt: readonly string[]): string[] {
  if (exempt.length === 0) {
    return ['EXEMPT_MODULES: линия исключений пуста'];
  }
  if (exempt.length !== 1 || exempt[0] !== 'realtime/updated-event.ts') {
    return ['EXEMPT_MODULES: допустим только модуль сборщика realtime/updated-event.ts'];
  }
  return [];
}

/** Двусторонняя сверка «таблица кейсов ↔ линия имён» с изолированными сторонами. */
function caseLineViolations(
  lineName: string,
  line: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  const violations: string[] = [];
  if (line.length === 0) {
    violations.push(`${lineName}: линия пуста — перечень не сокращается до нуля`);
  }
  const lineNames = new Set(line);
  for (const testCase of cases) {
    if (!lineNames.has(testCase.name)) {
      violations.push(`${lineName}: ${testCase.name} — кейс вне линии`);
    }
  }
  const caseNames = new Set(cases.map((testCase) => testCase.name));
  for (const name of line) {
    if (!caseNames.has(name)) {
      violations.push(`${lineName}: ${name} — строка линии без кейса`);
    }
  }
  return violations;
}

/** Кейс самопроверки обязан выполнить хотя бы одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  return after > before
    ? []
    : [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Позитив-проверка ключевого кода в собственном файле сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Нарушения позитивов: шаблон не найден в тексте файла сторожа. */
function positiveCheckViolations(
  checks: readonly PositiveCheck[],
  source: string,
): string[] {
  const violations: string[] = [];
  for (const check of checks) {
    if (!check.pattern.test(source)) {
      violations.push(`  • ${check.name}: ${check.reason}`);
    }
  }
  return violations;
}

/** Кейс самопроверки: именованный запуск ровно одной проверки. */
interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Общее чтение реального исходника сервера (с ним сверяется независимое). */
function readSource(rel: string): string {
  return fs.readFileSync(path.join(SERVER_SRC_ROOT, rel), 'utf8');
}

const VALID_THOUGHT_FIXTURE =
  "const event = { type: 'thought.updated', data: thoughtUpdatedData(updated, changes) };";

const VALID_LINK_FIXTURE =
  "const event = { type: 'link.updated' as const, data: linkUpdatedData(link, { marked_for_deletion: true }) };";

const COMMENT_FIXTURE = [
  "// { type: 'thought.updated', data: { id: 'x' } }",
  "const hint = \"{ type: 'link.updated', data: { id: 'y' } }\";",
  VALID_THOUGHT_FIXTURE,
].join('\n');

const MANUAL_THOUGHT_WITH_FIELDS_FIXTURE =
  "const event = { type: 'thought.updated', data: { id: updated.id, changes, version: updated.version, updated_at: updated.updated_at, updated_at_ms: updated.updated_at_ms, updated_by: updated.updated_by } };";

const MANUAL_LINK_WITH_FIELDS_FIXTURE =
  "const event = { type: 'link.updated', data: { id: link.id, changes: { marked_for_deletion: true }, version: link.version, updated_at: link.updated_at, updated_at_ms: link.updated_at_ms, updated_by: link.updated_by } };";

const MANUAL_LINK_AS_CONST_FIXTURE =
  "const event = { type: 'link.updated' as const, data: { id: link.id } };";

const STRING_KEY_MANUAL_FIXTURE =
  "const event = { \"type\": \"thought.updated\", \"data\": { id: 'x' } };";

/**
 * Таблица самопроверки: чистые кейсы «должно быть чисто» и «должно краснить»
 * для каждой ветки детектора и помощников линий. Имена сверяются с линией
 * `SELF_CHECK_BASELINE` двусторонне (снятие кейса и лишняя строка — красные).
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'детектор: thought.updated через thoughtUpdatedData — чисто',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(VALID_THOUGHT_FIXTURE), []);
    },
  },
  {
    name: 'детектор: link.updated через linkUpdatedData с as const — чисто',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(VALID_LINK_FIXTURE), []);
    },
  },
  {
    name: 'детектор: упоминание события только в комментарии и строке — чисто',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(COMMENT_FIXTURE), []);
    },
  },
  {
    name: 'детектор: другое событие с ручной data — чисто',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations(
          "const event = { type: 'thought.created', data: { thought } };",
        ),
        [],
      );
    },
  },
  {
    name: 'детектор: модуль сборщика в исключении — чисто',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations(
          "const event = { type: 'thought.updated', data: { id: 'x' } };",
          'realtime/updated-event.ts',
        ),
        [],
      );
    },
  },
  {
    name: 'детектор: thought.updated с ручной data и полями (M4) — красный',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(MANUAL_THOUGHT_WITH_FIELDS_FIXTURE), [
        'fixture.ts:1: thought.updated — data не собирается через thoughtUpdatedData()',
      ]);
    },
  },
  {
    name: 'детектор: link.updated с ручной data и полями — красный',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(MANUAL_LINK_WITH_FIELDS_FIXTURE), [
        'fixture.ts:1: link.updated — data не собирается через linkUpdatedData()',
      ]);
    },
  },
  {
    name: 'детектор: link.updated as const с ручной data — красный',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(MANUAL_LINK_AS_CONST_FIXTURE), [
        'fixture.ts:1: link.updated — data не собирается через linkUpdatedData()',
      ]);
    },
  },
  {
    name: 'детектор: строковые ключи type и data с ручной data — красный',
    run: () => {
      assert.deepEqual(updatedEventPayloadViolations(STRING_KEY_MANUAL_FIXTURE), [
        'fixture.ts:1: thought.updated — data не собирается через thoughtUpdatedData()',
      ]);
    },
  },
  {
    name: 'детектор: thought.updated без поля data — красный',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations("const event = { type: 'thought.updated' };"),
        ['fixture.ts:1: thought.updated — нет поля data (ожидается thoughtUpdatedData())'],
      );
    },
  },
  {
    name: 'детектор: link.updated с data-переменной вместо вызова — красный',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations(
          "const data = linkUpdatedData(link, changes); const event = { type: 'link.updated', data };",
        ),
        ['fixture.ts:1: link.updated — нет поля data (ожидается linkUpdatedData())'],
      );
    },
  },
  {
    name: 'детектор: thought.updated с чужим сборщиком — красный',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations(
          "const event = { type: 'thought.updated', data: linkUpdatedData(updated, changes) };",
        ),
        ['fixture.ts:1: thought.updated — data не собирается через thoughtUpdatedData()'],
      );
    },
  },
  {
    name: 'детектор: копия пути модуля-исключения не освобождена — красный',
    run: () => {
      assert.deepEqual(
        updatedEventPayloadViolations(
          "const event = { type: 'thought.updated', data: { id: 'x' } };",
          'realtime/updated-event.ts.copy',
        ),
        [
          'realtime/updated-event.ts.copy:1: thought.updated — data не собирается через thoughtUpdatedData()',
        ],
      );
    },
  },
  {
    name: 'реестр сборщиков: пустой — красный',
    run: () => {
      assert.deepEqual(builderRegistryViolations({}), [
        'UPDATED_EVENT_BUILDERS: линия правил пуста',
      ]);
    },
  },
  {
    name: 'реестр сборщиков: нет link.updated — красный',
    run: () => {
      assert.deepEqual(
        builderRegistryViolations({ 'thought.updated': 'thoughtUpdatedData' }),
        ['UPDATED_EVENT_BUILDERS: link.updated — ожидается linkUpdatedData'],
      );
    },
  },
  {
    name: 'реестр сборщиков: нет thought.updated — красный',
    run: () => {
      assert.deepEqual(
        builderRegistryViolations({ 'link.updated': 'linkUpdatedData' }),
        ['UPDATED_EVENT_BUILDERS: thought.updated — ожидается thoughtUpdatedData'],
      );
    },
  },
  {
    name: 'реестр сборщиков: чужой сборщик в правиле — красный',
    run: () => {
      assert.deepEqual(
        builderRegistryViolations({
          'thought.updated': 'linkUpdatedData',
          'link.updated': 'linkUpdatedData',
        }),
        ['UPDATED_EVENT_BUILDERS: thought.updated — ожидается thoughtUpdatedData'],
      );
    },
  },
  {
    name: 'реестр сборщиков: полный — чисто',
    run: () => {
      assert.deepEqual(builderRegistryViolations(UPDATED_EVENT_BUILDERS), []);
    },
  },
  {
    name: 'исключения сборщика: пустая линия — красная',
    run: () => {
      assert.deepEqual(exemptModulesViolations([]), ['EXEMPT_MODULES: линия исключений пуста']);
    },
  },
  {
    name: 'исключения сборщика: лишний модуль — красный',
    run: () => {
      assert.deepEqual(
        exemptModulesViolations(['realtime/updated-event.ts', 'routes/thoughts.ts']),
        ['EXEMPT_MODULES: допустим только модуль сборщика realtime/updated-event.ts'],
      );
    },
  },
  {
    name: 'исключения сборщика: только модуль сборщика — чисто',
    run: () => {
      assert.deepEqual(exemptModulesViolations(['realtime/updated-event.ts']), []);
    },
  },
  {
    name: 'линия имён: пустая линия — красная',
    run: () => {
      assert.deepEqual(caseLineViolations('fixture', [], []), [
        'fixture: линия пуста — перечень не сокращается до нуля',
      ]);
    },
  },
  {
    name: 'линия имён: строка линии без кейса — красная',
    run: () => {
      assert.deepEqual(caseLineViolations('fixture', ['ghost'], []), [
        'fixture: ghost — строка линии без кейса',
      ]);
    },
  },
  {
    name: 'линия имён: кейс без строки — красный',
    run: () => {
      assert.deepEqual(caseLineViolations('fixture', ['a'], [{ name: 'a' }, { name: 'b' }]), [
        'fixture: b — кейс вне линии',
      ]);
    },
  },
  {
    name: 'линия имён: согласовано — чисто',
    run: () => {
      assert.deepEqual(caseLineViolations('fixture', ['a'], [{ name: 'a' }]), []);
    },
  },
  {
    name: 'позитив-проверка: шаблон не найден — красный',
    run: () => {
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'fixture', pattern: /x/, reason: 'r' }],
          'y',
        ),
        ['  • fixture: r'],
      );
    },
  },
  {
    name: 'позитив-проверка: шаблон найден — чисто',
    run: () => {
      assert.deepEqual(
        positiveCheckViolations(
          [{ name: 'fixture', pattern: /x/, reason: 'r' }],
          'x',
        ),
        [],
      );
    },
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () => {
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]);
    },
  },
  {
    name: 'счётчик проверок: одна проверка — чисто',
    run: () => {
      assert.deepEqual(assertionCountViolations('fixture', 1, 2), []);
    },
  },
];

/** Линия имён кейсов самопроверки: правки таблицы и линии — вместе. */
const SELF_CHECK_BASELINE: readonly string[] = [
  'детектор: thought.updated через thoughtUpdatedData — чисто',
  'детектор: link.updated через linkUpdatedData с as const — чисто',
  'детектор: упоминание события только в комментарии и строке — чисто',
  'детектор: другое событие с ручной data — чисто',
  'детектор: модуль сборщика в исключении — чисто',
  'детектор: thought.updated с ручной data и полями (M4) — красный',
  'детектор: link.updated с ручной data и полями — красный',
  'детектор: link.updated as const с ручной data — красный',
  'детектор: строковые ключи type и data с ручной data — красный',
  'детектор: thought.updated без поля data — красный',
  'детектор: link.updated с data-переменной вместо вызова — красный',
  'детектор: thought.updated с чужим сборщиком — красный',
  'детектор: копия пути модуля-исключения не освобождена — красный',
  'реестр сборщиков: пустой — красный',
  'реестр сборщиков: нет link.updated — красный',
  'реестр сборщиков: нет thought.updated — красный',
  'реестр сборщиков: чужой сборщик в правиле — красный',
  'реестр сборщиков: полный — чисто',
  'исключения сборщика: пустая линия — красная',
  'исключения сборщика: лишний модуль — красный',
  'исключения сборщика: только модуль сборщика — чисто',
  'линия имён: пустая линия — красная',
  'линия имён: строка линии без кейса — красная',
  'линия имён: кейс без строки — красный',
  'линия имён: согласовано — чисто',
  'позитив-проверка: шаблон не найден — красный',
  'позитив-проверка: шаблон найден — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: одна проверка — чисто',
];

/**
 * Позитивы-«мета»: проверяют по собственному тексту сторожа, что ключевые
 * проверки и якорные `it` реально исполняются в файле. Снятие любого
 * позитива или `it` краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок снят или не инкрементируется',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it позитивов сторожа снят или его ассерты изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);\s*\}\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{\s*assert\.ok\(EXEMPT_MODULES\.length > 0, 'линия EXEMPT_MODULES пуста'\);\s*assert\.deepEqual\(\s*exemptModulesViolations\(EXEMPT_MODULES\),\s*\[\],\s*'линия исключений нарушена',?\s*\);\s*assert\.ok\(\s*Object\.keys\(UPDATED_EVENT_BUILDERS\)\.length > 0,\s*'линия UPDATED_EVENT_BUILDERS пуста',?\s*\);\s*assert\.deepEqual\(\s*builderRegistryViolations\(UPDATED_EVENT_BUILDERS\),\s*\[\],\s*'реестр сборщиков неполон',?\s*\);\s*assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);\s*assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);\s*assert\.ok\(GUARD_POSITIVE_CHECKS\.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста'\);\s*assert\.ok\(\s*GUARD_POSITIVE_BASELINE\.length > 0,\s*'линия GUARD_POSITIVE_BASELINE пуста',?\s*\);\s*assert\.ok\(\s*GUARD_POSITIVE_REQUIRED\.length > 0,\s*'линия GUARD_POSITIVE_REQUIRED пуста',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_REQUIRED',\s*GUARD_POSITIVE_REQUIRED,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'состав позитивов сторожа разошёлся с каноном',?\s*\);\s*\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: самопроверка таблицы кейсов исполняется',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{\s*for \(const testCase of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*testCase\.run\(\);\s*\} catch \(error\) \{\s*assert\.fail\(`кейс самопроверки «\$\{testCase\.name\}»: \$\{\(error as Error\)\.message\}`\);\s*\}\s*const violations = assertionCountViolations\(testCase\.name, before, selfCheckAssertions\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);\s*\}\s*\}\);/,
    reason: 'it исполнения таблицы кейсов самопроверки снят или изменён',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
  {
    name: 'якорь: реальные исходники сканируются независимо',
    pattern:
      /it\(\s*'реальные эмиттеры: data обновлений собирается через общий сборщик',\s*\(\)\s*=>\s*\{\s*const files = listSourceFiles\(SERVER_SRC_ROOT, \{ extensions: \['\.ts'\] \}\);\s*assert\.ok\(files\.length > 50, `исходники server\/src не разобраны: \$\{files\.length\}`\);\s*const violations: string\[\] = \[\];\s*for \(const file of files\) \{\s*const rel = path\.relative\(SERVER_SRC_ROOT, file\)\.replace\(\/\\\\\/g, '\/'\);\s*const direct = fs\.readFileSync\(file, 'utf8'\);\s*assert\.equal\(readSource\(rel\), direct, `общее чтение \$\{rel\} разошлось с независимым`\);\s*violations\.push\(\.\.\.updatedEventPayloadViolations\(direct, rel\)\);\s*\}\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);\s*\}\);/,
    reason: 'it сканирования реальных исходников снят или его ассерты изменены',
  },
  {
    name: 'якорь: пустота линий проверяется вызовом',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
];

/**
 * Канон состава позитивов (круг 2, замечание S15): согласованное снятие
 * позитива и его строки `GUARD_POSITIVE_BASELINE` ловится сверкой канона с
 * `GUARD_POSITIVE_CHECKS`; снятие всех трёх строк — граница 5 в шапке.
 */
const GUARD_POSITIVE_REQUIRED: readonly string[] = [
  'счётчик проверок: Proxy считает вызовы',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: самопроверка таблицы кейсов исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: реальные исходники сканируются независимо',
  'якорь: пустота линий проверяется вызовом',
];

/** Линия имён позитивов: таблица и линия правятся вместе (двусторонне). */
const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: Proxy считает вызовы',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: самопроверка таблицы кейсов исполняется',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: реальные исходники сканируются независимо',
  'якорь: пустота линий проверяется вызовом',
];

function assertNonEmptyLines(): void {
  assert.ok(EXEMPT_MODULES.length > 0, 'линия EXEMPT_MODULES пуста');
  assert.deepEqual(
    exemptModulesViolations(EXEMPT_MODULES),
    [],
    'линия исключений нарушена',
  );
  assert.ok(
    Object.keys(UPDATED_EVENT_BUILDERS).length > 0,
    'линия UPDATED_EVENT_BUILDERS пуста',
  );
  assert.deepEqual(
    builderRegistryViolations(UPDATED_EVENT_BUILDERS),
    [],
    'реестр сборщиков неполон',
  );
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(
    GUARD_POSITIVE_BASELINE.length > 0,
    'линия GUARD_POSITIVE_BASELINE пуста',
  );
  assert.ok(
    GUARD_POSITIVE_REQUIRED.length > 0,
    'линия GUARD_POSITIVE_REQUIRED пуста',
  );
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

describe('сторож: события update собираются общим сборщиком (046cd76a)', () => {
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
    for (const testCase of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        testCase.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${testCase.name}»: ${(error as Error).message}`);
      }
      const violations = assertionCountViolations(testCase.name, before, selfCheckAssertions);
      assert.deepEqual(violations, [], violations.join('\n'));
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

  it('реальные эмиттеры: data обновлений собирается через общий сборщик', () => {
    const files = listSourceFiles(SERVER_SRC_ROOT, { extensions: ['.ts'] });
    assert.ok(files.length > 50, `исходники server/src не разобраны: ${files.length}`);
    const violations: string[] = [];
    for (const file of files) {
      const rel = path.relative(SERVER_SRC_ROOT, file).replace(/\\/g, '/');
      const direct = fs.readFileSync(file, 'utf8');
      assert.equal(readSource(rel), direct, `общее чтение ${rel} разошлось с независимым`);
      violations.push(...updatedEventPayloadViolations(direct, rel));
    }
    assert.deepEqual(violations, [], violations.join('\n'));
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
 * пара взаимных якорных `it` ловит снятие каждого из них; границы
 * самопроверки — точный список 1–5 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <путь файла>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'c7584c21a782e5ab';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '25f6224a17a6f211' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'реальные эмиттеры: data обновлений собирается через общий сборщик', hash: '35b803fb98d73b51' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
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
