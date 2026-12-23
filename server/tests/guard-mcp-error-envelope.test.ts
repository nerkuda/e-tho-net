/**
 * Сторож: конверт ошибок MCP — только `EtnError` (задача f886ab0e, аудит
 * 12.12.2026, ошибка db23eb57).
 *
 * Правило: в `server/src/mcp/**` агентская ошибка бросается `EtnError(code,
 * message, details)`; самодельный `new Error('ETN error [CODE]: …')`
 * запрещён. `etnErrorText` (`src/mcp/context.ts`) распознаёт только
 * `EtnError`, поэтому самодельный конверт превращается в
 * `Unexpected error: ETN error [CODE]: …`: двойной префикс, потерянные
 * `details`, сломанный машиночитаемый код. Проводную сторону держит
 * `server/tests/mcp-error-envelope.test.ts`.
 *
 * Что проверяется статически: первый аргумент `new Error(...)` — строковый
 * литерал или шаблон, начинающийся с `ETN error [`. Комментарии и строки,
 * не переданные в конструктор, правилом не считаются (AST, не регулярка по
 * тексту файла).
 *
 * Граница правила: конверт, собранный в переменной (`const text = 'ETN error
 * …'; throw new Error(text)`), и `Promise.reject('ETN error …')` сторожем не
 * видны — на них правило опирается на ревью, а не на этот прогон.
 *
 * Самопроверка. Логика — чистые функции; фикстуры «должно краснить / должно
 * быть чисто» — таблицей. У каждой линии включения по данным
 * (`REQUIRED_SCANNED_FILES`, `FIXTURE_CASES`) есть независимый реестр
 * (`REQUIRED_SCANNED_REGISTRY`, `FIXTURE_CASE_REGISTRY`): пустая линия и
 * снятая запись линии краснят прогон, поэтому молча сузившийся обход не
 * выглядит «чисто». Сама линия кейсов самопроверки удерживается собственной
 * записью `LINE_CHECK_REGISTRY`.
 *
 * Линии и реестры (`REQUIRED_SCANNED_FILES`, `LINE_CHECK_REGISTRY`) удержаны
 * якорем скелета и текстами `it`: одновременное удаление строки линии и
 * соответствующей строки данных краснит прогон. Sentinel-кейсы
 * `LINE_CHECK_CASES` на каждый файл `REQUIRED_SCANNED_FILES` и кейс «литерал
 * ETN error в new Error — красный» держат правило по существу; связку «линия
 * выведена из реестра + запись снята из реестра» ловит sentinel-кейс снятого
 * файла.
 *
 * Правило действует вместе со сторожем (AGENTS.md §2 п.5, стандарт f36a5207).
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

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
/** Корень агентской поверхности MCP — вся она под правилом. */
const MCP_ROOT = path.join(REPO_ROOT, 'server', 'src', 'mcp');

/** Начало самодельного конверта (пробелы после `ETN`/`error` допустимы). */
const ENVELOPE_PREFIX = /^\s*ETN error\s*\[/;

export interface EnvelopeViolation {
  file: string;
  /** 1-based строка `new Error(...)`. */
  line: number;
  /** Начало строкового аргумента — для сообщения об ошибке. */
  argument: string;
}

/** Текст строкового литерала/шаблона; `null` — аргумент не строковый. */
function stringHead(node: ts.Node): string | null {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  if (ts.isParenthesizedExpression(node)) return stringHead(node.expression);
  return null;
}

/**
 * Нарушения в одном исходнике: `new Error(...)` с литеральным конвертом
 * `ETN error [CODE]`. Чистая функция — фикстуры ниже проверяют её напрямую.
 */
export function findEnvelopeViolations(fileName: string, source: string): EnvelopeViolation[] {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const violations: EnvelopeViolation[] = [];
  const visit = (node: ts.Node): void => {
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'Error'
    ) {
      const first = node.arguments?.[0];
      const head = first === undefined ? null : stringHead(first);
      if (head !== null && ENVELOPE_PREFIX.test(head)) {
        violations.push({
          file: fileName,
          line: sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1,
          argument: head.trim(),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

/** Все `.ts`-файлы агентской поверхности MCP (рекурсивно, отсортированы). */
export function listMcpSources(rootDir: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full);
    }
  };
  walk(rootDir);
  return out.sort();
}

/** Путь относительно корня репозитория — в сообщениях и сверке обхода. */
export function relativeToRepo(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

/**
 * Нарушения линии включения по данным:
 * - линия пуста — красный: молча сузившийся обход не должен выглядеть чисто;
 * - запись реестра снята из линии — красный: реестр хранит обязательные
 *   записи независимо от линии;
 * - при `exact` ещё и запись линии, которой нет в реестре, — красный: линия
 *   и реестр правятся вместе, снятие любой стороны различимо.
 *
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

/**
 * Реестр файлов, в которых аудит 12.12.2026 нашёл самодельные конверты
 * (15 точек, ошибка db23eb57). Причина — часть записи: файл остаётся в
 * обходе, пока причина не снята. Реестр и линия правятся вместе.
 */
export const REQUIRED_SCANNED_REGISTRY: ReadonlyArray<{ file: string; reason: string }> = [
  { file: 'server/src/mcp/tools/comments.ts', reason: '4 самодельных конверта (f886ab0e)' },
  { file: 'server/src/mcp/tools/ops.ts', reason: '6 самодельных конвертов (f886ab0e)' },
  { file: 'server/src/mcp/resources.ts', reason: '5 самодельных конвертов (f886ab0e)' },
];

/**
 * Линия включения по данным: эти файлы обязаны попасть в обход. Пустая
 * строка списка или переименованный файл — красный прогон: молча сузившийся
 * обход не должен выглядеть «чисто». Литерал, а не `map` по реестру: вывод
 * линии из реестра сделал бы снятие записи реестра незаметным для самого
 * правила.
 */
export const REQUIRED_SCANNED_FILES: readonly string[] = [
  'server/src/mcp/tools/comments.ts',
  'server/src/mcp/tools/ops.ts',
  'server/src/mcp/resources.ts',
];

/**
 * Фикстуры правила: `expected` — сколько нарушений обязано найтись.
 * Кейс «должно быть чисто» непустотой исходника защищён отдельной проверкой
 * (пустая строка фикстуры иначе совпала бы с нулём нарушений).
 */
export const FIXTURE_CASES: ReadonlyArray<{
  name: string;
  source: string;
  expected: number;
}> = [
  {
    name: 'официальный EtnError — чисто',
    source: "throw new EtnError('NOT_FOUND', 'x', { id });",
    expected: 0,
  },
  {
    name: 'литерал ETN error в new Error — красный',
    source: "throw new Error('ETN error [NOT_FOUND]: x');",
    expected: 1,
  },
  {
    name: 'шаблон ETN error с подстановкой — красный',
    source: 'throw new Error(`ETN error [NOT_FOUND]: ${id} not found`);',
    expected: 1,
  },
  {
    name: 'конверт в скобках — красный',
    source: "throw new Error(('ETN error [VALIDATION_ERROR]: x'));",
    expected: 1,
  },
  {
    name: 'обычный Error без конверта — чисто',
    source: "throw new Error('boom');",
    expected: 0,
  },
  {
    name: 'строка конверта не в new Error — чисто',
    source: "const message = 'ETN error [NOT_FOUND]: x';",
    expected: 0,
  },
  {
    name: 'упоминание паттерна в комментарии — чисто',
    source: "// throw new Error('ETN error [NOT_FOUND]: x')\nconst a = 1;",
    expected: 0,
  },
  {
    name: 'ETN error не в начале строки — не конверт',
    source: "throw new Error('prefix: ETN error [NOT_FOUND]: x');",
    expected: 0,
  },
];

/**
 * Реестр фикстурных кейсов правила: таблица `FIXTURE_CASES` и реестр
 * правятся вместе. Снятие кейса из таблицы (реестр жив) и снятие записи
 * реестра (кейс жив) краснят — см. `lineViolations` с `exact`.
 */
export const FIXTURE_CASE_REGISTRY: readonly string[] = [
  'официальный EtnError — чисто',
  'литерал ETN error в new Error — красный',
  'шаблон ETN error с подстановкой — красный',
  'конверт в скобках — красный',
  'обычный Error без конверта — чисто',
  'строка конверта не в new Error — чисто',
  'упоминание паттерна в комментарии — чисто',
  'ETN error не в начале строки — не конверт',
];

/** Фикстурный кейс самопроверки функции линий. */
interface LineCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/**
 * Sentinel-файлы линии `REQUIRED_SCANNED_FILES`: имя зашито отдельно от линии
 * и реестра, поэтому связка «линия выведена из реестра + запись снята из
 * реестра» краснит кейс этого файла. Список литеральный: вывод из
 * `REQUIRED_SCANNED_FILES` или реестра сделал бы проверку вакуумной.
 */
const SCANNED_FILE_SENTINELS: readonly string[] = [
  'server/src/mcp/tools/comments.ts',
  'server/src/mcp/tools/ops.ts',
  'server/src/mcp/resources.ts',
];

/**
 * Самопроверка `lineViolations`: каждый кейс — строка таблицы со своим
 * именем. Ветки различимы отдельными кейсами: пустота, запись реестра,
 * снятая из линии, и запись линии вне реестра при `exact`. Для ветки
 * `exact` линия — надмножество реестра: иначе расхождение ловит первый цикл
 * и снятие ветки остаётся зелёным. Sentinel-кейсы на каждый файл
 * `REQUIRED_SCANNED_FILES` и кейс «литерал…» держат настоящие линии.
 */
const LINE_CHECK_CASES: LineCheckCase[] = [
  {
    name: 'REQUIRED_SCANNED_FILES: пустая линия',
    expected: 'red',
    violations: lineViolations(
      'REQUIRED_SCANNED_FILES',
      [],
      REQUIRED_SCANNED_REGISTRY.map((entry) => entry.file),
      { exact: true },
    ),
  },
  ...SCANNED_FILE_SENTINELS.map((file): LineCheckCase => ({
    name: `REQUIRED_SCANNED_FILES: снята запись ${file}`,
    expected: 'red',
    violations: lineViolations(
      'REQUIRED_SCANNED_FILES',
      REQUIRED_SCANNED_FILES.filter((entry) => entry !== file),
      REQUIRED_SCANNED_REGISTRY.map((entry) => entry.file),
      { exact: true },
    ),
  })),
  {
    name: 'REQUIRED_SCANNED_FILES: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'REQUIRED_SCANNED_FILES',
      REQUIRED_SCANNED_FILES,
      REQUIRED_SCANNED_REGISTRY.map((entry) => entry.file),
      { exact: true },
    ),
  },
  {
    name: 'FIXTURE_CASES: пустая линия',
    expected: 'red',
    violations: lineViolations('FIXTURE_CASES', [], FIXTURE_CASE_REGISTRY, { exact: true }),
  },
  {
    name: 'FIXTURE_CASES: снят кейс «литерал ETN error в new Error — красный»',
    expected: 'red',
    violations: lineViolations(
      'FIXTURE_CASES',
      FIXTURE_CASES.map((testCase) => testCase.name).filter(
        (name) => name !== 'литерал ETN error в new Error — красный',
      ),
      FIXTURE_CASE_REGISTRY,
      { exact: true },
    ),
  },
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
 * Реестр кейсов самопроверки: таблица `LINE_CHECK_CASES` и реестр правятся
 * вместе; снятие строки любой стороны краснит. Граница — одновременное
 * удаление строки кейса и строки реестра: обе структуры данные одного файла.
 */
const LINE_CHECK_REGISTRY: readonly string[] = [
  'REQUIRED_SCANNED_FILES: пустая линия',
  'REQUIRED_SCANNED_FILES: снята запись server/src/mcp/tools/comments.ts',
  'REQUIRED_SCANNED_FILES: снята запись server/src/mcp/tools/ops.ts',
  'REQUIRED_SCANNED_FILES: снята запись server/src/mcp/resources.ts',
  'REQUIRED_SCANNED_FILES: линия согласована с реестром',
  'FIXTURE_CASES: пустая линия',
  'FIXTURE_CASES: снят кейс «литерал ETN error в new Error — красный»',
  'FIXTURE_CASES: линия согласована с реестром',
  'линия: пустая без реестра',
  'линия: запись реестра снята из линии',
  'линия: надмножество реестра при exact — красный',
  'линия: дополнительная запись допустима без exact',
];

describe('guard: MCP — конверт ошибок только через EtnError (f886ab0e)', () => {
  it('линии включения по данным не пусты и не сужены', () => {
    const found = [
      ...lineViolations(
        'REQUIRED_SCANNED_FILES',
        REQUIRED_SCANNED_FILES,
        REQUIRED_SCANNED_REGISTRY.map((entry) => entry.file),
        { exact: true },
      ),
      ...lineViolations(
        'FIXTURE_CASES',
        FIXTURE_CASES.map((testCase) => testCase.name),
        FIXTURE_CASE_REGISTRY,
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

  it('фикстуры: правило краснит самодельный конверт и не трогает чистые формы', () => {
    const failures: string[] = [];
    for (const testCase of FIXTURE_CASES) {
      // Линия включения по данным: пустая фикстура не должна выглядеть чистой.
      assert.ok(testCase.name.trim().length > 0, 'фикстура без имени');
      assert.ok(testCase.source.trim().length > 0, `фикстура «${testCase.name}» пуста`);
      const found = findEnvelopeViolations('fixture.ts', testCase.source).length;
      if (found !== testCase.expected) {
        failures.push(`  • ${testCase.name}: ожидали ${testCase.expected}, получили ${found}`);
      }
    }
    assert.deepEqual(failures, [], `фикстуры сторожа:\n${failures.join('\n')}`);
  });

  it('в server/src/mcp нет самодельных конвертов ETN error', () => {
    assert.ok(fs.existsSync(MCP_ROOT), `нет каталога ${MCP_ROOT}`);
    const files = listMcpSources(MCP_ROOT);
    assert.ok(files.length >= 20, `обход MCP подозрительно мал: ${files.length} файлов`);
    const scanned = files.map(relativeToRepo);
    for (const required of REQUIRED_SCANNED_FILES) {
      // Линия включения по данным: пустая строка списка — красный, а не «все файлы подходят».
      assert.match(required, /^server\/src\/mcp\/.+\.ts$/, `битая линия списка: ${required}`);
      assert.ok(
        scanned.includes(required),
        `файл ${required} не попал в обход сторожа (обход: ${scanned.length} файлов)`,
      );
    }
    const report = files
      .flatMap((file) => findEnvelopeViolations(file, fs.readFileSync(file, 'utf8')))
      .map((v) => `  • ${relativeToRepo(v.file)}:${v.line} — ${v.argument}`);
    assert.deepEqual(
      report,
      [],
      "Самодельный конверт `new Error('ETN error [CODE]…')` превращается в " +
        '`Unexpected error: …` и теряет details (ошибка db23eb57).\n' +
        `Бросайте \`EtnError(code, message, details)\`:\n${report.join('\n')}`,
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
const SELF_SOURCE_SKELETON_HASH = '07d96409bf6662fe';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным не пусты и не сужены', hash: '27315fdf2e290d34' },
  { name: 'самопроверка: функция линий краснит пустоту и снятые записи', hash: '32cc8f7663950a41' },
  { name: 'фикстуры: правило краснит самодельный конверт и не трогает чистые формы', hash: '8bc44cd0f7dcd4c7' },
  { name: 'в server/src/mcp нет самодельных конвертов ETN error', hash: '59eb8d7fe6ab2bbf' },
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
