/**
 * Сторож снятых пределов наглядности мини-графа (T1 тех.проекта 32e63179,
 * задача 608c9f2f; ADR «Пределы наглядности мини-графа сняты; все связи
 * рисуются» bc1c3a2f).
 *
 * Правило: в клиенте больше нет `PERIPHERY_CAP` (обрезал соседей) и
 * `MASS_LINK_THRESHOLD` (сворачивал пары в чип «+N»), а вместе с ними —
 * плана массовых рёбер, чипа и его метки корзины. Ограничитель наглядности
 * теперь шарики по свойствам; скрывать связи снова нельзя.
 *
 * Граница сторожа: сканируются `client/src` (`.ts`/`.css`) и `client/tests`
 * (`.ts`); сам файл сторожа исключён из сканирования, потому что по
 * построению содержит banned-идентификаторы (он учитывается в проверке
 * покрытия через `includeSelf`). `client/scripts` в сторож не входит: там
 * лежат исторические GUI-сценарии и сид-скрипты, которые ещё упоминают
 * снятые пределы и классы чипа, — они остаются историей и не переписываются
 * (решение оркестратора круга 2).
 *
 * Самопроверка по стандарту `f36a5207`: обход обязан быть непустым и
 * содержать ожидаемые файлы из обоих корней (`client/src` и `client/tests`);
 * `BANNED_TOKENS` обязан быть непустым. Каждая линия включения удержана
 * фикстурой «линия пуста — красный», детектор проверяется на чистой и грязной
 * синтетике. Граница самопроверки: кейс и его строка базовой линии — данные
 * одного файла, поэтому одновременное удаление пары неотличимо от «так и
 * было»; снятие только одной стороны краснит. По той же причине удаление
 * обеих линий `walk(...)` вместе с их строками `EXPECTED_SCAN_FILES`
 * неотличимо от исходного состояния — это записанная цена статического
 * сторожа.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const SRC_ROOT = path.join(CLIENT_ROOT, 'src');
const TESTS_ROOT = path.join(CLIENT_ROOT, 'tests');
const SELF = path.resolve(fileURLToPath(import.meta.url));

/** Идентификаторы удалённой механики пределов. */
export const BANNED_TOKENS = [
  'PERIPHERY_CAP',
  'MASS_LINK_THRESHOLD',
  'planGraphEdges',
  'massChipTooltip',
  'massByNeighbour',
  'massChips',
  'MASS_TRASH_OFFSET_Y',
  'mini-graph-mass-chip',
  'mini-graph-mass-trash',
] as const;

/**
 * Файлы, которые обход обязан содержать: по одному из каждого корня.
 * Снятие линии `walk(SRC_ROOT…)` или `walk(TESTS_ROOT…)` краснит покрытие.
 */
export const EXPECTED_SCAN_FILES = [
  'src/renderer/editor/mini-graph.ts',
  'tests/guard-mini-graph-limits.test.ts',
] as const;

/** Исходник для детектора: путь относительно `client` и текст файла. */
export interface SourceFile {
  file: string;
  text: string;
}

/** Нарушение: файл (относительно client) и найденный идентификатор. */
export interface LimitViolation {
  file: string;
  token: string;
}

/**
 * Детектор: ищет banned-идентификаторы в переданных исходниках. Проверяется
 * отдельно на чистой и грязной фикстурах (ниже), чтобы сторож не был
 * «зелёным по построению».
 */
export function miniGraphLimitViolations(sources: readonly SourceFile[]): LimitViolation[] {
  const violations: LimitViolation[] = [];
  for (const source of sources) {
    for (const token of BANNED_TOKENS) {
      if (source.text.includes(token)) violations.push({ file: source.file, token });
    }
  }
  return violations;
}

/** Вход самопроверки: фактические исходники, banned-список и ожидаемые файлы. */
export interface ScanCoverage {
  sources: readonly SourceFile[];
  tokens: readonly string[];
  expectedFiles: readonly string[];
}

/**
 * Самопроверка линий включения: пустой обход, пустой banned-список, пустой
 * список ожидаемых файлов и пропавший ожидаемый файл — красный. Возвращает
 * перечень проблем; пустой список — сторож действительно что-то проверил.
 */
export function scanCoverageViolations(coverage: ScanCoverage): string[] {
  const problems: string[] = [];
  if (coverage.tokens.length === 0) {
    problems.push('BANNED_TOKENS пуст — запрещать нечего, сторож не держит правило');
  }
  if (coverage.expectedFiles.length === 0) {
    problems.push('EXPECTED_SCAN_FILES пуст — линия включения файлов не удержана');
  }
  if (coverage.sources.length === 0) {
    problems.push('обход исходников пуст — сторож ничего не просканировал');
  }
  const files = new Set(coverage.sources.map((source) => source.file));
  for (const expected of coverage.expectedFiles) {
    if (!files.has(expected)) problems.push(`обход не содержит ожидаемый файл: ${expected}`);
  }
  return problems;
}

/**
 * Все исходники клиента, которые обязан покрывать сторож. `includeSelf`
 * нужен только проверке покрытия: сам сторож содержит banned-идентификаторы
 * в списке и фикстурах, поэтому детектор его не сканирует.
 */
function clientSources(options: { includeSelf?: boolean } = {}): SourceFile[] {
  const includeSelf = options.includeSelf === true;
  const out: SourceFile[] = [];
  const walk = (dir: string, extensions: readonly string[]): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, extensions);
        continue;
      }
      if (!includeSelf && path.resolve(full) === SELF) continue;
      if (!extensions.some((extension) => full.endsWith(extension))) continue;
      out.push({
        file: path.relative(CLIENT_ROOT, full).replace(/\\/g, '/'),
        text: fs.readFileSync(full, 'utf8'),
      });
    }
  };
  walk(SRC_ROOT, ['.ts', '.css']);
  walk(TESTS_ROOT, ['.ts']);
  return out;
}

/** Кейс самопроверки: вход и ожидание «красный/чисто». */
interface SelfCheckCase extends ScanCoverage {
  name: string;
  red: boolean;
}

const FIXTURE_SRC: SourceFile = { file: EXPECTED_SCAN_FILES[0], text: 'const edges = model.lines;' };
const FIXTURE_TEST: SourceFile = { file: EXPECTED_SCAN_FILES[1], text: 'clean;' };

/**
 * Таблица самопроверки: каждое «должно краснить» и «должно быть чисто» на
 * линии включения. Строки — базовая линия: снятый кейс краснит тест.
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'clean-coverage',
    sources: [FIXTURE_SRC, FIXTURE_TEST],
    tokens: BANNED_TOKENS,
    expectedFiles: EXPECTED_SCAN_FILES,
    red: false,
  },
  {
    name: 'empty-scan',
    sources: [],
    tokens: BANNED_TOKENS,
    expectedFiles: EXPECTED_SCAN_FILES,
    red: true,
  },
  {
    name: 'empty-tokens',
    sources: [FIXTURE_SRC, FIXTURE_TEST],
    tokens: [],
    expectedFiles: EXPECTED_SCAN_FILES,
    red: true,
  },
  {
    name: 'empty-expected-files',
    sources: [FIXTURE_SRC, FIXTURE_TEST],
    tokens: BANNED_TOKENS,
    expectedFiles: [],
    red: true,
  },
  {
    name: 'missing-src-file',
    sources: [FIXTURE_TEST],
    tokens: BANNED_TOKENS,
    expectedFiles: EXPECTED_SCAN_FILES,
    red: true,
  },
  {
    name: 'missing-tests-file',
    sources: [FIXTURE_SRC],
    tokens: BANNED_TOKENS,
    expectedFiles: EXPECTED_SCAN_FILES,
    red: true,
  },
];

/** Базовая линия кейсов самопроверки: сокращать её нельзя. */
const SELF_CHECK_CASE_NAMES = [
  'clean-coverage',
  'empty-scan',
  'empty-tokens',
  'empty-expected-files',
  'missing-src-file',
  'missing-tests-file',
] as const;

describe('сторож: пределы наглядности мини-графа сняты (T1, 608c9f2f)', () => {
  it('детектор краснеет на каждом banned-идентификаторе', () => {
    assert.deepEqual(
      miniGraphLimitViolations([{ file: 'probe/clean.ts', text: 'const edges = model.lines;' }]),
      [],
    );
    for (const token of BANNED_TOKENS) {
      const violations = miniGraphLimitViolations([
        { file: 'probe/dirty.ts', text: `const probe = '${token}';` },
      ]);
      assert.equal(violations.length, 1, `${token} must be detected`);
      assert.deepEqual(violations[0], { file: 'probe/dirty.ts', token });
    }
    // Сторож видит нарушение в ЛЮБОМ из переданных файлов, не только в первом.
    const many = miniGraphLimitViolations([
      { file: 'a.ts', text: 'clean' },
      { file: 'b.css', text: '.mini-graph-mass-chip { color: red; }' },
    ]);
    assert.deepEqual(many, [{ file: 'b.css', token: 'mini-graph-mass-chip' }]);
  });

  it('в client/src и client/tests нет остатков удалённой механики', () => {
    assert.deepEqual(
      miniGraphLimitViolations(clientSources()),
      [],
      'вернувшийся предел наглядности или чип «+N» — красный сторож',
    );
  });

  it('самопроверка сторожа: пустой обход, пустой список и пропавший корень — красный', () => {
    // Таблица удерживает каждую линию включения: непустоту обхода,
    // непустоту BANNED_TOKENS и EXPECTED_SCAN_FILES, наличие файла из
    // каждого корня. Снятие строки таблицы или строки базовой линии краснит.
    assert.deepEqual(
      SELF_CHECK_CASES.map((testCase) => testCase.name),
      [...SELF_CHECK_CASE_NAMES],
      'таблица самопроверки разошлась с базовой линией',
    );
    for (const testCase of SELF_CHECK_CASES) {
      const problems = scanCoverageViolations(testCase);
      if (testCase.red) {
        assert.notDeepEqual(
          problems,
          [],
          `${testCase.name}: нарушение линии включения должно краснить`,
        );
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованный вход должен быть чистым`);
      }
    }
    // Фактический обход: непуст, содержит файлы из обоих корней, banned-список
    // непуст. Мутация «убрать walk(...)» / «опустошить список» краснит здесь.
    assert.deepEqual(
      scanCoverageViolations({
        sources: clientSources({ includeSelf: true }),
        tokens: BANNED_TOKENS,
        expectedFiles: EXPECTED_SCAN_FILES,
      }),
      [],
      'обход или banned-список сторожа перестал удерживаться',
    );
  });
});
