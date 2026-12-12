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
 * Граница: конверт, собранный в переменной (`const text = 'ETN error …';
 * throw new Error(text)`), и `Promise.reject('ETN error …')` сторожем не
 * видны — на них правило опирается на ревью, а не на этот прогон. Само
 * правило и фикстуры «должно краснить / должно быть чисто» удерживаются
 * таблицей ниже.
 *
 * Правило действует вместе со сторожем (AGENTS.md §2 п.5, стандарт f36a5207).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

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
 * Линии включения по данным: эти файлы обязаны попасть в обход. Пустая
 * строка списка или переименованный файл — красный прогон: молча сузившийся
 * обход не должен выглядеть «чисто».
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

describe('guard: MCP — конверт ошибок только через EtnError (f886ab0e)', () => {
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
    const report = files.flatMap((file) =>
      findEnvelopeViolations(file, fs.readFileSync(file, 'utf8')),
    ).map((v) => `  • ${relativeToRepo(v.file)}:${v.line} — ${v.argument}`);
    assert.deepEqual(
      report,
      [],
      'Самодельный конверт `new Error(\'ETN error [CODE]…\')` превращается в ' +
        '`Unexpected error: …` и теряет details (ошибка db23eb57).\n' +
        `Бросайте \`EtnError(code, message, details)\`:\n${report.join('\n')}`,
    );
  });
});
