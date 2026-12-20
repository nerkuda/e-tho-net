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
 * синтетике.
 *
 * Реестр запретов удержан базовой линией `BANNED_TOKENS_BASELINE`: снятие
 * любой отдельной записи из `BANNED_TOKENS` (с возвратом идентификатора в код)
 * и добавление записи без базовой линии — красный. Дополнительная узкая
 * область `mass`/«+N» (поле `mass:`, счётчик `+${…}`, литерал `'+N'`) —
 * `MINI_GRAPH_SCOPED_FILES` (модель, вкладка, коалесцер и их тесты). Вне
 * области: `mini-graph.ts` (историческое упоминание чипа в комментарии) и
 * `client/scripts` (исторические сценарии); классы чипа и его токены держит
 * общий `BANNED_TOKENS`.
 *
 * Одновременное удаление кейса и его строки базовой линии (как и записи
 * `BANNED_TOKENS` вместе с `BANNED_TOKENS_BASELINE`, или линий `walk(...)`
 * вместе с `EXPECTED_SCAN_FILES`) краснит якорь скелета и тексты `it`; снятие
 * только одной стороны ловит строгая сверка.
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
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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
 * Базовая линия реестра banned-идентификаторов: полный список, который нельзя
 * сокращать. Снятие одной записи из `BANNED_TOKENS` с возвратом идентификатора
 * в код краснит сторож — иначе возвращённый предел выпадает из проверки.
 * Новая запрещённая механика добавляется в оба списка одним изменением.
 */
export const BANNED_TOKENS_BASELINE = [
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
 * Область запрета `mass`/«+N»: файлы мини-графа и их тесты. Поле `mass:`
 * (объект/тип) и выражение счёта чипа (`+${…}`) здесь не возвращаются.
 * `mini-graph.ts` в область не входит: в его комментарии осталось
 * историческое упоминание чипа «+N», а классы и токены чипа держит общий
 * `BANNED_TOKENS`.
 */
export const MINI_GRAPH_SCOPED_FILES = [
  'src/renderer/editor/mini-graph-model.ts',
  'src/renderer/editor/graph-tab.ts',
  'src/renderer/editor/graph-reload-coalescer.ts',
  'tests/editor-mini-graph-model.test.ts',
  'tests/editor-mini-graph.test.ts',
] as const;

/** Узкие запреты области мини-графа: имя для отчёта и регулярка. */
export const MINI_GRAPH_BANNED_PATTERNS: ReadonlyArray<{
  name: string;
  pattern: RegExp;
}> = [
  // Поле `mass` в объекте/типе (`mass:`, `mass?:`) — старое поле плана.
  { name: 'mass-field', pattern: /\bmass\s*\??\s*:/ },
  // Счётчик чипа: `+${hidden}` (в том числе с пробелом после плюса).
  { name: 'mass-chip-template', pattern: /\+\s*\$\{/ },
  // Литеральный текст чипа «+N» в кавычках.
  { name: 'mass-chip-literal', pattern: /(['"`])\+N\1/ },
];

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

/**
 * Проверка реестра: базовая линия и текущий `BANNED_TOKENS` совпадают. Снятая
 * отдельная запись (даже если идентификатор вернулся в код) и новая запись без
 * базовой линии — красный. Снятие записи и её строки базовой линии краснит
 * якорь скелета и тексты `it`; одна сторона — строгой сверкой.
 */
export function bannedRegistryViolations(
  baseline: readonly string[],
  tokens: readonly string[],
): string[] {
  const problems: string[] = [];
  if (baseline.length === 0) {
    problems.push('BANNED_TOKENS_BASELINE пуст — реестр запретов не удержан');
  }
  if (tokens.length === 0) {
    problems.push('BANNED_TOKENS пуст — запрещать нечего');
  }
  const tokenSet = new Set(tokens);
  const baselineSet = new Set(baseline);
  for (const token of baseline) {
    if (!tokenSet.has(token)) problems.push(`из BANNED_TOKENS снята запись: ${token}`);
  }
  for (const token of tokens) {
    if (!baselineSet.has(token)) {
      problems.push(`BANNED_TOKENS содержит запись без базовой линии: ${token}`);
    }
  }
  return problems;
}

/**
 * Узкий детектор области мини-графа: поле `mass:` и текст счёта чипа
 * (`+${…}`/`'+N'`). Проверяется на синтетике; область — только файлы
 * мини-графа и их тесты, поэтому историческое упоминание «+N» в
 * `mini-graph.ts` ложных срабатываний не даёт.
 */
export function miniGraphScopedViolations(
  sources: readonly SourceFile[],
): LimitViolation[] {
  const scoped = new Set<string>(MINI_GRAPH_SCOPED_FILES);
  const violations: LimitViolation[] = [];
  for (const source of sources) {
    if (!scoped.has(source.file)) continue;
    for (const { name, pattern } of MINI_GRAPH_BANNED_PATTERNS) {
      if (pattern.test(source.text)) violations.push({ file: source.file, token: name });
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

/** Кейс реестра: базовая линия и текущий список, ожидание — красный/чисто. */
interface RegistryCase {
  name: string;
  baseline: readonly string[];
  tokens: readonly string[];
  red: boolean;
}

const REGISTRY_CASES: readonly RegistryCase[] = [
  {
    name: 'coherent-registry',
    baseline: BANNED_TOKENS_BASELINE,
    tokens: BANNED_TOKENS,
    red: false,
  },
  { name: 'empty-baseline', baseline: [], tokens: BANNED_TOKENS, red: true },
  { name: 'empty-tokens', baseline: BANNED_TOKENS_BASELINE, tokens: [], red: true },
  {
    name: 'missing-entry',
    baseline: BANNED_TOKENS_BASELINE,
    tokens: BANNED_TOKENS.filter((token) => token !== 'PERIPHERY_CAP'),
    red: true,
  },
  {
    name: 'extra-entry',
    baseline: BANNED_TOKENS_BASELINE,
    tokens: [...BANNED_TOKENS, 'NEW_LIMIT'],
    red: true,
  },
];

const REGISTRY_CASE_NAMES = [
  'coherent-registry',
  'empty-baseline',
  'empty-tokens',
  'missing-entry',
  'extra-entry',
] as const;

/** Кейс узкой области: файл мини-графа и текст с ожиданием. */
interface ScopedCase {
  name: string;
  source: SourceFile;
  red: boolean;
}

const SCOPED_CASES: readonly ScopedCase[] = [
  {
    name: 'clean-scoped-file',
    source: { file: MINI_GRAPH_SCOPED_FILES[1], text: 'const groups = model.groups;' },
    red: false,
  },
  {
    name: 'mass-field',
    source: { file: MINI_GRAPH_SCOPED_FILES[1], text: 'const opts = { mass: true };' },
    red: true,
  },
  {
    name: 'mass-chip-template',
    source: { file: MINI_GRAPH_SCOPED_FILES[0], text: 'chip.textContent = `+${hidden}`;' },
    red: true,
  },
  {
    name: 'mass-chip-literal',
    source: { file: MINI_GRAPH_SCOPED_FILES[3], text: "chip.textContent = '+N';" },
    red: true,
  },
  {
    name: 'outside-scope',
    source: { file: 'src/renderer/editor/mini-graph.ts', text: 'const mass = 1;' },
    red: false,
  },
];

const SCOPED_CASE_NAMES = [
  'clean-scoped-file',
  'mass-field',
  'mass-chip-template',
  'mass-chip-literal',
  'outside-scope',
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

  it('реестр запретов: каждая запись базовой линии на месте, снятие любой — красный', () => {
    assert.deepEqual(
      REGISTRY_CASES.map((testCase) => testCase.name),
      [...REGISTRY_CASE_NAMES],
      'таблица реестра разошлась с базовой линией',
    );
    for (const testCase of REGISTRY_CASES) {
      const problems = bannedRegistryViolations(testCase.baseline, testCase.tokens);
      if (testCase.red) {
        assert.notDeepEqual(problems, [], `${testCase.name}: расхождение реестра должно краснить`);
      } else {
        assert.deepEqual(problems, [], `${testCase.name}: согласованный реестр должен быть чистым`);
      }
    }
    // Снятие КАЖДОЙ записи с возвратом идентификатора в код: сторож обязан
    // покраснеть на отсутствии записи, а не полагаться на детектор, который
    // проверяет только оставшиеся токены.
    for (const token of BANNED_TOKENS_BASELINE) {
      const remaining = BANNED_TOKENS_BASELINE.filter((entry) => entry !== token);
      assert.equal(
        remaining.length,
        BANNED_TOKENS_BASELINE.length - 1,
        `базовая линия должна содержать ${token} ровно один раз`,
      );
      const problems = bannedRegistryViolations(BANNED_TOKENS_BASELINE, remaining);
      assert.ok(
        problems.some((problem) => problem.includes(token)),
        `снятая запись ${token} не покраснила реестр`,
      );
    }
  });

  it('узкая область mass/«+N»: поле и счётчик чипа краснеют, посторонний файл — нет', () => {
    assert.deepEqual(
      SCOPED_CASES.map((testCase) => testCase.name),
      [...SCOPED_CASE_NAMES],
      'таблица узкой области разошлась с базовой линией',
    );
    for (const testCase of SCOPED_CASES) {
      const violations = miniGraphScopedViolations([testCase.source]);
      if (testCase.red) {
        assert.notDeepEqual(
          violations,
          [],
          `${testCase.name}: запрещённый mass/«+N» в области мини-графа должен краснить`,
        );
        assert.equal(violations.length, 1, `${testCase.name}: одно нарушение на строку`);
      } else {
        assert.deepEqual(violations, [], `${testCase.name}: ложное срабатывание`);
      }
    }
    // Фактические файлы области: возвращённое поле `mass:` или счётчик чипа
    // краснят сторож. Тесты сами не содержат запрещённых конструкций.
    assert.deepEqual(
      miniGraphScopedViolations(clientSources()),
      [],
      'в области мини-графа вернулись mass-поле или текст чипа «+N»',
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
const SELF_SOURCE_SKELETON_HASH = 'adcdce77745ae20a';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'детектор краснеет на каждом banned-идентификаторе', hash: '21a8dcda68da8446' },
  { name: 'в client/src и client/tests нет остатков удалённой механики', hash: '5e6fbb7ee3f5abf4' },
  { name: 'самопроверка сторожа: пустой обход, пустой список и пропавший корень — красный', hash: 'e1dfaf70b19a019b' },
  { name: 'реестр запретов: каждая запись базовой линии на месте, снятие любой — красный', hash: '9164ecced0e7c966' },
  { name: 'узкая область mass/«+N»: поле и счётчик чипа краснеют, посторонний файл — нет', hash: 'a6b5785d8b128988' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '3d4f2e8016c13baa' },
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
      path.resolve(SELF),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF указывает не на сам файл сторожа',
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
