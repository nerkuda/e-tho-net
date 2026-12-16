/**
 * Сторож: текст внутренней ошибки не уходит на провод (ошибка d25cdc0b,
 * класс 64f01b78; образец — `guard-write-pool`/`guard-reader-pool` после
 * 9cf5a6b9).
 *
 * Контракт (решение заказчика 16.12.2026 по 9cf5a6b9): `INTERNAL` на проводе —
 * общий понятный текст каталога кодов, без текста внутренней ошибки; текст
 * исключения (ОС, SQL, имена слоёв, стек) пишется только в журнал сервера;
 * машинные поля (`code`, `request_id`, `details`) сохраняются. Для MCP —
 * конверт `ETN error [INTERNAL]` с общим текстом, а не `Unexpected error:
 * <текст>` без кода.
 *
 * Сторож краснит:
 *   1. `new EtnError('INTERNAL', …)` с текстом исключения (`.message`,
 *      `String(err)`, тернарник `err instanceof Error`), в любом файле
 *      `server/src` — класс, а не два места;
 *   2. `Unexpected error` в `server/src` — снятый MCP-префикс, отдававший
 *      агенту сырой текст внутреннего сбоя.
 *
 * Граница правила: сообщение, собранное в переменной
 * (`const text = err.message; throw new EtnError('INTERNAL', text)`), и
 * `details` с текстом ошибки сквозной регуляркой не видны — на них правило
 * опирается на ревью. Сторож читает код без комментариев (`stripComments`):
 * упоминание конструкции в пояснении нарушения не считается.
 *
 * Самопроверка. Фикстуры «должно краснить / должно быть чисто» — таблицей
 * (дофиксовые формы обоих мест и чистые формы соседних кодов); обход обязан
 * включать оба файла-источника ошибки, а в каждом на месте общий текст
 * (положительная проверка) — молча сузившийся обход не выглядит «чисто».
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertGuardClean,
  collectViolations,
  listSourceFiles,
  type GuardRule,
} from './guard-helpers.js';

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Места-источники ошибки d25cdc0b: оба обязаны быть в обходе сторожа. */
const REQUIRED_FILES = ['routes/networks.ts', 'mcp/context.ts'];

/**
 * Снимок обязательных файлов: линия {@link REQUIRED_FILES} сверяется с ним
 * целиком, поэтому снятие записи с одной стороны краснит прогон (образец
 * линии включения по данным — `guard-mcp-error-envelope`). Одновременное
 * снятие обеих записей статически неотличимо от «так и было» — эту границу
 * держит ревью.
 */
const REQUIRED_FILES_REGISTRY: readonly string[] = ['routes/networks.ts', 'mcp/context.ts'];

/**
 * Правила класса. Вынесены в данные: их же прогоняет самопроверка на
 * фикстурах, поэтому ослабление правила краснит и её.
 */
const RULES: GuardRule[] = [
  {
    name: 'no-internal-error-text-in-internal-message',
    description:
      'Сообщение INTERNAL не несёт текст исключения (`.message`, `String(err)`, ' +
      '`instanceof Error`): на провод уходит общий текст каталога кодов, текст ' +
      'исключения — в журнал сервера (ошибка d25cdc0b).',
    filePattern:
      /new EtnError\(\s*['"]INTERNAL['"]\s*,[^;]*?(?:\.message\b|String\(\s*(?:err|e|error|cause)\b|instanceof\s+Error)/,
    stripComments: true,
  },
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

/** Фикстура самопроверки: исходник и ожидаемое число нарушений. */
interface FixtureCase {
  name: string;
  source: string;
  expected: number;
}

/** Дофиксовые формы обоих мест — красные; чистые формы соседних кодов — зелёные. */
const FIXTURE_CASES: FixtureCase[] = [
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
    name: 'граница правила: сообщение собрано в переменной — не видно регуляркой',
    source:
      "const message = err.message;\nthrow new EtnError('INTERNAL', message);\n",
    expected: 0,
  },
];

/** Нарушения правил класса в одном файле-фикстуре (временный каталог). */
function violationsOnFixture(source: string): number {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-internal-error-'));
  try {
    fs.writeFileSync(path.join(dir, 'fixture.ts'), source, 'utf8');
    return collectViolations(dir, RULES).length;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe('guard: текст внутренней ошибки не уходит на провод (d25cdc0b)', () => {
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

  it('обход не вакуумный: оба места-источника под правилом и несут общий текст', () => {
    const files = listSourceFiles(SERVER_SRC_ROOT).map((file) =>
      path.relative(SERVER_SRC_ROOT, file).split(path.sep).join('/'),
    );
    assert.ok(files.length > 100, `обход server/src подозрительно мал: ${files.length} файлов`);
    assert.deepEqual(
      [...REQUIRED_FILES].sort(),
      [...REQUIRED_FILES_REGISTRY].sort(),
      'линия обхода разошлась с реестром обязательных файлов',
    );
    for (const rel of REQUIRED_FILES) {
      // Линия включения по данным: выпавший из обхода файл — красный, а не «чисто».
      assert.match(rel, /^[\w-]+\/[\w-]+\.ts$/, `битая линия списка: ${rel}`);
      assert.ok(files.includes(rel), `файл ${rel} не попал в обход сторожа`);
    }
    const networks = fs.readFileSync(path.join(SERVER_SRC_ROOT, 'routes/networks.ts'), 'utf8');
    assert.match(
      networks,
      /new EtnError\(\s*'INTERNAL'\s*,\s*'Internal server error'/,
      'маршрут создания сети обязан отдавать общий текст INTERNAL',
    );
    assert.match(
      networks,
      /appLogger\.error\(/,
      'маршрут создания сети обязан писать текст сбоя в журнал сервера',
    );
    const context = fs.readFileSync(path.join(SERVER_SRC_ROOT, 'mcp/context.ts'), 'utf8');
    assert.match(
      context,
      /'ETN error \[INTERNAL\]: Internal server error'/,
      'MCP-контекст обязан отдавать общий текст с машиночитаемым кодом INTERNAL',
    );
    assert.match(
      context,
      /logger\.error\(\{ err \}/,
      'MCP-контекст обязан писать текст сбоя в журнал сервера',
    );
  });

  it('в server/src нет текста исключения в сообщении INTERNAL и на MCP-проводе', () => {
    assertGuardClean(SERVER_SRC_ROOT, RULES);
  });
});
