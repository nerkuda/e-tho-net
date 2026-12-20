/**
 * Сторож write-пула (задача 57068081, ADR ca3a9218, требование 661cd818).
 *
 * Запрет, который можно нарушить кодом, действует только вместе со сторожем
 * (AGENTS.md §2 п.5). В этой паре файлов легко «сломать» три инварианта:
 *
 *   1. **Воркер не мигрирует и не открывает БД сам через `openNetworkDb`** —
 *      спека требует контекста задачи и только его (требование cfba5ddf):
 *      `openNetworkDb` применяет миграции и чистит `object_locks` — это зона
 *      главного потока.
 *   2. **Воркер записи — не читатель и не мигрирующий владелец схемы**:
 *      соединение обязано быть ПИШУЩИМ (не `readonly`) и получать единый
 *      профиль прагм с общим набором SQL-функций (признак того, что соединение
 *      открыто «как в главном потоке»).
 *   3. **Пул не публикует события и не пишет журнал/аудит** — это половина
 *      WriteFx главного потока (ADR 162d8e7a, требование ba987ab2): пул —
 *      транспорт «задача → воркер → ответ» и не знает домена.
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
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertGuardClean,
  collectViolations,
  type GuardRule,
  type GuardViolation,
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const WORKER_FILE = 'db/write-worker.ts';
const POOL_FILE = 'db/write-pool.ts';

/** Файл — один из файлов write-пула. */
const inWritePool = (rel: string): boolean => rel === WORKER_FILE || rel === POOL_FILE;

/** Прочитать файл исходников как текст. */
function readSource(rel: string): string {
  return fs.readFileSync(path.join(SERVER_SRC_ROOT, rel), 'utf8');
}

/**
 * Границы блоков `{…}` (по смещениям в тексте), открытых маркером: нужны,
 * чтобы отличить легальный канал сырого текста от провода.
 */
function braceBlockRanges(content: string, marker: RegExp): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  const re = new RegExp(marker.source, 'g');
  for (let match = re.exec(content); match !== null; match = re.exec(content)) {
    const open = content.indexOf('{', match.index);
    if (open < 0) continue;
    let depth = 0;
    for (let i = open; i < content.length; i += 1) {
      if (content[i] === '{') depth += 1;
      else if (content[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          ranges.push([open, i]);
          break;
        }
      }
    }
  }
  return ranges;
}

/**
 * Строка — в легальном канале сырого текста: диагностический `internal_error`
 * (уходит в журнал) или ветка доменной ошибки `if (err instanceof EtnError)`
 * (её текст — клиентский по определению).
 */
function inDiagnosticChannel(content: string, lineNo: number): boolean {
  const lineStart = content
    .split('\n')
    .slice(0, lineNo - 1)
    .reduce((sum, line) => sum + line.length + 1, 0);
  const ranges = [
    ...braceBlockRanges(content, /internal_error\s*:\s*\{/),
    ...braceBlockRanges(content, /if\s*\(\s*err instanceof EtnError\s*\)\s*\{/),
  ];
  return ranges.some(([open, close]) => lineStart >= open && lineStart <= close);
}

/**
 * Правила класса 9cf5a6b9 — общие для проверки дерева и для самопроверки:
 * обе мутации, которые снимала приёмка (`String(err)` в пуле, `String(err)` в
 * плоском ответе воркера), обязаны краснить эти правила.
 */
const INTERNAL_TEXT_RULES: GuardRule[] = [
  {
    name: 'no-internal-error-text-in-internal-message',
    description:
      'Сообщение INTERNAL не несёт текст внутренней ошибки (`err.message` / `String(err)` / ' +
      '`internal_error`): на провод уходит общий текст, текст ошибки — в журнал (ошибка 9cf5a6b9).',
    // Второй аргумент сканируется до его закрывающей `)`: `;` в тексте шаблона
    // больше не рвёт окно (замечание приёмки), вложенный вызов `f(x)` допустим.
    filePattern:
      /new EtnError\(\s*'INTERNAL'\s*,(?:[^()]|\([^()]*\))*?(?:String\(\s*err\b|err\.message\b|err\s+instanceof\s+Error|internal_error)/,
    include: inWritePool,
    stripComments: true,
  },
  {
    name: 'worker-failure-message-is-general',
    description:
      'Плоский ответ воркера о неожиданном сбое несёт общий текст: `err.message`/`String(err)` ' +
      'допустимы только в диагностическом `internal_error` и в ветке доменной ошибки ' +
      '(ошибка 9cf5a6b9).',
    pattern:
      /(?:message\s*:\s*(?:String\(\s*err\b|err\.message\b|err\s+instanceof\s+Error)|err\s+instanceof\s+Error\s*\?\s*err\.message)/,
    include: (rel) => rel === WORKER_FILE,
    stripComments: true,
    allow: (rel, line, lineNo, content) => inDiagnosticChannel(content, lineNo),
  },
];

/** Прогнать правила класса по мутированной копии исходника (фикстура). */
function scanMutation(fixture: { file: string; from: string; to: string }): GuardViolation[] {
  const content = readSource(fixture.file);
  assert.ok(
    content.includes(fixture.from),
    `фикстура самопроверки устарела: «${fixture.from}» нет в ${fixture.file}`,
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'guard-9cf5a6b9-'));
  try {
    const target = path.join(root, fixture.file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content.replace(fixture.from, fixture.to));
    return collectViolations(root, INTERNAL_TEXT_RULES);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** Фикстура самопроверки: мутация реального исходника и её имя в реестре. */
interface FixtureCase {
  name: string;
  file: string;
  from: string;
  to: string;
}

/**
 * Дофиксовые формы обоих мест и форма с `;` в шаблоне (замечание приёмки:
 * `[^;]` в окне правила пропускал её). Линия сверяется с реестром целиком,
 * поэтому снятие кейса краснит прогон.
 */
const FIXTURE_CASES: readonly FixtureCase[] = [
  {
    name: 'пул: String(err) в сообщении INTERNAL',
    file: POOL_FILE,
    from: "new EtnError('INTERNAL', 'Internal server error', { resultUnknown: true })",
    to: "new EtnError('INTERNAL', String(err), { resultUnknown: true })",
  },
  {
    name: 'пул: шаблон с `;` до err.message',
    file: POOL_FILE,
    from: "new EtnError('INTERNAL', 'Internal server error', { resultUnknown: true })",
    to: "new EtnError('INTERNAL', `failed; ${err.message}`, { resultUnknown: true })",
  },
  {
    name: 'воркер: String(err) в плоском ответе',
    file: WORKER_FILE,
    from: "error: { code, message: 'Internal server error' },",
    to: 'error: { code, message: String(err) },',
  },
  {
    name: 'воркер: тернарник err.message/String(err)',
    file: WORKER_FILE,
    from: "error: { code, message: 'Internal server error' },",
    to: 'error: { code, message: err instanceof Error ? err.message : String(err) },',
  },
];

/** Реестр фикстур: линия и реестр правятся вместе (сверка с `exact`). */
const FIXTURE_CASE_REGISTRY: readonly string[] = [
  'пул: String(err) в сообщении INTERNAL',
  'пул: шаблон с `;` до err.message',
  'воркер: String(err) в плоском ответе',
  'воркер: тернарник err.message/String(err)',
];

/** Sentinel-имена фикстур: зашиты отдельно от линии и реестра. */
const FIXTURE_SENTINELS: readonly string[] = [
  'пул: String(err) в сообщении INTERNAL',
  'воркер: тернарник err.message/String(err)',
];

/** Позитивная проверка: `file === null` — сам файл сторожа. */
interface PositiveCheck {
  name: string;
  file: string | null;
  pattern: RegExp;
  reason: string;
}

/**
 * Позитивы самопроверки: исполнение clean-check, проверка результата фикстур,
 * stdio-логгер пула записи (`cli.ts`). Нейтрализация любой краснит прогон —
 * на это и были замечания приёмки.
 */
const POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'дерево проверяется правилами класса',
    file: null,
    pattern: /assertGuardClean\(SERVER_SRC_ROOT, INTERNAL_TEXT_RULES\)/,
    reason: 'clean-check нейтрализован: правило класса по дереву не исполняется',
  },
  {
    name: 'фикстуры проверяют нарушения',
    file: null,
    pattern: /assert\.ok\(\s*violations\.length > 0/,
    reason: 'проверка результата фикстуры снята: мутация проходит молча',
  },
  {
    name: 'stdio-пул записи получает stderr-логгер',
    file: 'cli.ts',
    pattern: /configureWritePool\(\{[^}]*logger:\s*stdioLog/,
    reason: 'без logger сбой воркера уйдёт в stdout stdio — канал протокола (9cf5a6b9)',
  },
  {
    name: 'кейсы самопроверки исполняются',
    file: null,
    pattern: /for \(const testCase of LINE_CHECK_CASES\)/,
    reason: 'таблица кейсов самопроверки не исполняется — пустота не краснит',
  },
];

/** Реестр позитивов: линия и реестр правятся вместе. */
const POSITIVE_CHECK_REGISTRY: readonly string[] = [
  'дерево проверяется правилами класса',
  'фикстуры проверяют нарушения',
  'stdio-пул записи получает stderr-логгер',
  'кейсы самопроверки исполняются',
];

/** Sentinel-имена позитивов: связка «выведено из линии и реестра» краснит кейс. */
const POSITIVE_CHECK_SENTINELS: readonly string[] = [
  'дерево проверяется правилами класса',
  'фикстуры проверяют нарушения',
  'stdio-пул записи получает stderr-логгер',
];

/**
 * Нарушения линии включения по данным: пустая линия, снятая запись реестра,
 * при `exact` — и запись линии вне реестра. Чистая функция — кейсы
 * `LINE_CHECK_CASES` проверяют её напрямую. Образец — `guard-internal-error-text`.
 */
function lineViolations(
  lineName: string,
  line: readonly string[],
  registry: readonly string[],
  options: { exact?: boolean } = {},
): string[] {
  const violations: string[] = [];
  if (line.length === 0) {
    violations.push(`${lineName}: линия пуста — обход не сокращается до нуля`);
  }
  const present = new Set(line);
  for (const entry of registry) {
    if (!present.has(entry)) {
      violations.push(`${lineName}: ${entry} — запись реестра снята из линии`);
    }
  }
  if (options.exact === true) {
    const required = new Set(registry);
    for (const entry of line) {
      if (!required.has(entry)) {
        violations.push(`${lineName}: ${entry} — запись линии отсутствует в реестре`);
      }
    }
  }
  return violations;
}

/** Сам сторож: позитивы-«мета» проверяют его собственный текст. */
const SELF_FILE = fileURLToPath(import.meta.url);

/** Нарушения позитивов: шаблон не найден в файле (или сам сторож не читается). */
function positiveCheckViolations(
  checks: readonly PositiveCheck[],
  read: (rel: string | null) => string,
): string[] {
  const violations: string[] = [];
  for (const check of checks) {
    if (!check.pattern.test(read(check.file))) {
      violations.push(`  • ${check.name}: ${check.reason}`);
    }
  }
  return violations;
}

/** Кейс самопроверки функций линий. */
interface LineCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/** Кейсы функций линий и sentinel-кейсы настоящих линий (образец d25cdc0b). */
const LINE_CHECK_CASES: readonly LineCheckCase[] = [
  {
    name: 'линия: пустая — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия: запись реестра снята — красная',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a'], ['fixture-a', 'fixture-b'], {
      exact: true,
    }),
  },
  {
    name: 'линия: надмножество при exact — красное',
    expected: 'red',
    violations: lineViolations('fixtureLine', ['fixture-a', 'fixture-b'], ['fixture-a'], {
      exact: true,
    }),
  },
  ...FIXTURE_SENTINELS.map(
    (fixtureName): LineCheckCase => ({
      name: `FIXTURE_CASES: снят кейс «${fixtureName}»`,
      expected: 'red',
      violations: lineViolations(
        'FIXTURE_CASES',
        FIXTURE_CASES.map((testCase) => testCase.name).filter((name) => name !== fixtureName),
        FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
    }),
  ),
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
  ...POSITIVE_CHECK_SENTINELS.map(
    (checkName): LineCheckCase => ({
      name: `POSITIVE_CHECKS: снята проверка «${checkName}»`,
      expected: 'red',
      violations: lineViolations(
        'POSITIVE_CHECKS',
        POSITIVE_CHECKS.map((check) => check.name).filter((name) => name !== checkName),
        POSITIVE_CHECK_REGISTRY,
        { exact: true },
      ),
    }),
  ),
  {
    name: 'POSITIVE_CHECKS: линия согласована с реестром',
    expected: 'clean',
    violations: lineViolations(
      'POSITIVE_CHECKS',
      POSITIVE_CHECKS.map((check) => check.name),
      POSITIVE_CHECK_REGISTRY,
      { exact: true },
    ),
  },
  {
    name: 'positiveCheckViolations: шаблон не найден — красный',
    expected: 'red',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: null, pattern: /x/, reason: 'r' }],
      () => 'y',
    ),
  },
  {
    name: 'positiveCheckViolations: всё на месте — чисто',
    expected: 'clean',
    violations: positiveCheckViolations(
      [{ name: 'fixture', file: null, pattern: /x/, reason: 'r' }],
      () => 'x',
    ),
  },
];

/** Реестр кейсов самопроверки: литерал, снятие записи любой стороны краснит. */
const LINE_CHECK_REGISTRY: readonly string[] = [
  'линия: пустая — красная',
  'линия: запись реестра снята — красная',
  'линия: надмножество при exact — красное',
  'FIXTURE_CASES: снят кейс «пул: String(err) в сообщении INTERNAL»',
  'FIXTURE_CASES: снят кейс «воркер: тернарник err.message/String(err)»',
  'FIXTURE_CASES: линия согласована с реестром',
  'POSITIVE_CHECKS: снята проверка «дерево проверяется правилами класса»',
  'POSITIVE_CHECKS: снята проверка «фикстуры проверяют нарушения»',
  'POSITIVE_CHECKS: снята проверка «stdio-пул записи получает stderr-логгер»',
  'POSITIVE_CHECKS: линия согласована с реестром',
  'positiveCheckViolations: шаблон не найден — красный',
  'positiveCheckViolations: всё на месте — чисто',
];

describe('guard: write-пул — контекст задачи, writer-соединение, никакой FX', () => {
  it('воркер не применяет миграции и не открывает сеть через openNetworkDb', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'write-worker-does-not-open-network-db',
        description:
          'Воркер открывает своё соединение сам; `openNetworkDb` применяет миграции ' +
          'и чистит object_locks — это зона главного потока (требование cfba5ddf).',
        pattern: /openNetworkDb\(/,
        include: (rel) => rel === WORKER_FILE,
      },
      {
        name: 'write-worker-does-not-run-migrations',
        description: 'Миграции схемы исполняет только главный поток (ADR ca3a9218).',
        pattern: /runMigrations|applyMigrations|registerMigrationHelpers/,
        include: (rel) => rel === WORKER_FILE,
      },
      {
        name: 'write-worker-is-not-readonly',
        description:
          'Соединение воркера записи — ПИШУЩЕЕ: `readonly: true` превратил бы ' +
          'write-пул во второго читателя.',
        pattern: /readonly\s*:\s*true/,
        include: (rel) => rel === WORKER_FILE,
      },
    ]);
  });

  it('пул и воркер не публикуют события и не пишут журнал/аудит', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'no-realtime-emit-in-write-pool',
        description:
          'Публикация real-time событий и аудит — половина WriteFx главного потока ' +
          '(ADR 162d8e7a, требование ba987ab2); пул — только транспорт.',
        pattern: /emitDomainEvent|\.emit\(|recordActivity|recordAuditLog|applyActivityEntry/,
        include: inWritePool,
      },
      {
        name: 'no-run-write-in-write-pool',
        description:
          'Обёртку записи `runWrite` исполняет главный поток: на границе потока нет ' +
          'замыкания `fn`, а пул диспетчеризует плоские op (ADR ca3a9218).',
        pattern: /runWrite\(/,
        include: inWritePool,
      },
    ]);
  });

  it('пул не тянет домен записи и не ходит в SQL сам', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'write-pool-imports-no-domain-services',
        description:
          'Пул диспетчеризует плоские задачи и не знает домена: доменные вызовы ' +
          'исполняет воркер по имени op (исключение — проверка типа контекста).',
        filePattern: /from\s+'\.\.\/domain\//,
        include: (rel) => rel === POOL_FILE,
      },
      {
        name: 'write-pool-has-no-sql',
        description: 'Пул не работает с SQL — соединение открывает воркер.',
        pattern: /\.(?:prepare|exec)\(/,
        include: (rel) => rel === POOL_FILE,
      },
    ]);
  });

  it('переведённый op идёт в пул: главный поток не исполняет батч сам', () => {
    /** Строка — комментарий (упоминание вызова в пояснении не является вызовом). */
    const inComment = (line: string): boolean => /^\s*(?:\/\/|\*|\/\*)/.test(line);
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'no-direct-write-thoughts-outside-pool',
        description:
          'Батч-запись мыслей (`etn.thoughts.write`) идёт через write-пул: доменная ' +
          'функция вызывается только из композиции op, а её исполняет воркер или ' +
          'синхронный путь фасада (задача c8920d04, ADR ca3a9218). Прямой вызов из ' +
          'фасада (MCP/REST) вернул бы запись в главный поток в обход пула.',
        pattern: /writeThoughts\(/,
        allow: (rel, line) =>
          inComment(line) ||
          rel === 'domain/thought-write-service.ts' ||
          rel === 'domain/write-ops.ts',
      },
      {
        name: 'no-direct-create-thought-outside-pool',
        description:
          'REST-создание мысли (`POST /thoughts`) исполняется в write-пуле через фасад ' +
          '`runThoughtCreate`: доменная функция `createThought` вызывается только из ' +
          'композиции op (`domain/write-ops.ts`) и из домена. Прямой вызов из роута вернул ' +
          'бы массовую запись GUI-клиента в главный поток в обход пула (задача c744e05c).',
        pattern: /createThought\(/,
        allow: (rel, line) =>
          inComment(line) || rel.startsWith('domain/'),
      },
      {
        name: 'no-direct-run-write-task-outside-facade',
        description:
          'Выбор «пул или главный поток» — единственная точка фасада ' +
          '(`domain/heavy-write.ts`): фасады транспортов не диспетчеризуют задачи сами.',
        pattern: /runWriteTask\(/,
        allow: (rel, line) =>
          inComment(line) || rel === 'db/write-pool.ts' || rel === 'domain/heavy-write.ts',
      },
      {
        name: 'no-direct-thoughts-batch-outside-pool',
        description:
          'Батчевая операция REST-пути `POST /thoughts/batch` идёт через write-пул ' +
          '(фасад `runThoughtsBatch`): композиция исхода — `domain/write-ops.ts` ' +
          '(`composeThoughtBatch`), доменные батч-функции вызываются только из неё. ' +
          'Прямой вызов из роута вернул бы массовую запись в главный поток в обход ' +
          'пула (задача b9c70dd8).',
        pattern: /applyBulkThoughtOp\(|composeThoughtBatch\(/,
        // Фасады транспортов: REST-роуты и MCP-инструменты обязаны звать
        // фасад `runThoughtsBatch`, а не композицию/домен напрямую (задача
        // dba7fabc перевела MCP `bulk_update` на пул).
        include: (rel) => rel.startsWith('routes/') || rel.startsWith('mcp/tools/'),
        allow: (rel, line) => inComment(line),
      },
      {
        name: 'no-direct-copy-batch-outside-pool',
        description:
          'Пакетное копирование REST-пути `POST /thoughts/copy-batch` идёт через ' +
          'write-пул (фасад `runThoughtsCopy`): `copyThoughtsBatch` и планировщик ' +
          'файлов вызываются только из `domain/write-ops.ts`. Прямой вызов из роута ' +
          'вернул бы пакетное создание в главный поток в обход пула (задача b9c70dd8).',
        pattern: /copyThoughtsBatch\(|makeCopyFileCopier\(|composeThoughtCopyOutcome\(/,
        // Фасады транспортов: домен (в т.ч. copy_subtree) и write-ops —
        // легальные места вызова.
        include: (rel) => rel.startsWith('routes/') || rel.startsWith('mcp/tools/'),
        allow: (rel, line) => inComment(line),
      },
    ]);
  });

  it('батч-пути роутов идут через фасады write-пула, а не напрямую', () => {
    // Маршруты батчей обязаны звать фасады `domain/heavy-write.ts`: только они
    // решают «пул или главный поток» (задача b9c70dd8).
    const routes = readSource('routes/thoughts.ts');
    for (const needle of ['runThoughtsBatch(', 'runThoughtsCopy(']) {
      assert.ok(
        routes.includes(needle),
        `роут обязан вызывать фасад «${needle}»: иначе батч исполняется в главном ` +
          'потоке в обход write-пула.',
      );
    }
  });

  it('MCP bulk_update идёт через фасад write-пула, а не напрямую', () => {
    // Обязательство-комплемент запрету выше: MCP-тул обязан звать
    // `runThoughtsBatch` — только фасад решает «пул или главный поток»
    // (задача dba7fabc, ADR ca3a9218).
    const tools = readSource('mcp/tools/thoughts-write.ts');
    assert.ok(
      tools.includes('runThoughtsBatch('),
      'MCP `etn.thoughts.bulk_update` обязан вызывать фасад «runThoughtsBatch(»: ' +
        'иначе батч исполняется в главном потоке в обход write-пула.',
    );
  });

  it('воркер переиспользует точку соединения: прагмы и SQL-функции на месте', () => {
    const source = readSource(WORKER_FILE);
    for (const needle of [
      'applyConnectionPragmas',
      'registerQueryFunctions',
      'new NetworkDb(',
      'foreign_keys = ON',
      'useLayer(context.layerId)',
    ]) {
      assert.ok(
        source.includes(needle),
        `воркер обязан переиспользовать «${needle}»: иначе соединение воркера ` +
          'разойдётся с главным (профиль прагм, SQL-функции, контекст слоя).',
      );
    }
  });

  it('текст внутренней ошибки не попадает в сообщение на проводе (9cf5a6b9)', () => {
    // Неожиданный сбой записи (не-EtnError: текст SQLite, имена слоёв, стек) —
    // это INTERNAL: клиент получает общий текст каталога кодов, а текст ошибки
    // пишется только в журнал (пул логирует `internal_error` воркера). Падение
    // воркера поведением не воспроизвести, поэтому правило держит сторож по
    // исходникам.
    assertGuardClean(SERVER_SRC_ROOT, INTERNAL_TEXT_RULES);
  });

  it('линии самопроверки не пусты и согласованы с реестрами (9cf5a6b9)', () => {
    const found = [
      ...lineViolations(
        'FIXTURE_CASES',
        FIXTURE_CASES.map((testCase) => testCase.name),
        FIXTURE_CASE_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'POSITIVE_CHECKS',
        POSITIVE_CHECKS.map((check) => check.name),
        POSITIVE_CHECK_REGISTRY,
        { exact: true },
      ),
      ...lineViolations(
        'LINE_CHECK_CASES',
        LINE_CHECK_CASES.map((testCase) => testCase.name),
        LINE_CHECK_REGISTRY,
        { exact: true },
      ),
      ...positiveCheckViolations(POSITIVE_CHECKS, (rel) =>
        rel === null ? fs.readFileSync(SELF_FILE, 'utf8') : readSource(rel),
      ),
    ];
    assert.deepEqual(found, [], `самопроверка 9cf5a6b9 не удержана:\n${found.join('\n')}`);
  });

  it('самопроверка: функции линий краснят пустоту и снятые записи (9cf5a6b9)', () => {
    const failures: string[] = [];
    for (const testCase of LINE_CHECK_CASES) {
      const red = testCase.violations.length !== 0;
      if (red !== (testCase.expected === 'red')) {
        failures.push(
          `${testCase.name}: ожидалось «${testCase.expected}», нарушений ${testCase.violations.length}`,
        );
      }
    }
    assert.deepEqual(failures, [], `кейсы самопроверки не держат поведение:\n${failures.join('\n')}`);
  });

  it('сторож краснеет на дофиксовых мутациях (самопроверка 9cf5a6b9)', () => {
    for (const testCase of FIXTURE_CASES) {
      const violations = scanMutation(testCase);
      assert.ok(
        violations.length > 0,
        `сторож не поймал мутацию «${testCase.name}» в ${testCase.file}`,
      );
    }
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
const SELF_SOURCE_SKELETON_HASH = 'cb3acd23f0e6095b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'воркер не применяет миграции и не открывает сеть через openNetworkDb', hash: 'ee1de710e493eca3' },
  { name: 'пул и воркер не публикуют события и не пишут журнал/аудит', hash: 'cedc87c3e876cd07' },
  { name: 'пул не тянет домен записи и не ходит в SQL сам', hash: '39dbd2098fb5d7ca' },
  { name: 'переведённый op идёт в пул: главный поток не исполняет батч сам', hash: '0ae604b9401e09e3' },
  { name: 'батч-пути роутов идут через фасады write-пула, а не напрямую', hash: '21549ce43848e6c4' },
  { name: 'MCP bulk_update идёт через фасад write-пула, а не напрямую', hash: '97616c72f90c4fd1' },
  { name: 'воркер переиспользует точку соединения: прагмы и SQL-функции на месте', hash: '33d99b5091c93b20' },
  { name: 'текст внутренней ошибки не попадает в сообщение на проводе (9cf5a6b9)', hash: 'ed5ff752cae0a179' },
  { name: 'линии самопроверки не пусты и согласованы с реестрами (9cf5a6b9)', hash: '7c4383145a019e50' },
  { name: 'самопроверка: функции линий краснят пустоту и снятые записи (9cf5a6b9)', hash: 'be65f56a46849ee3' },
  { name: 'сторож краснеет на дофиксовых мутациях (самопроверка 9cf5a6b9)', hash: '169227abb0f77046' },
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
