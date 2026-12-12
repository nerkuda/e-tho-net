/**
 * Сторож: content-функции вложений и хеш обязаны проходить через единый
 * помощник границы серверного хранения (ошибка 079163d8, решение пользователя
 * 12.12.2026; стандарт «Правило без теста-сторожа не считается введённым»).
 *
 * Правило: сервер читает и пишет файл вложения только внутри каталога
 * `<dataDir>/networks/<nid>/attachments`; внешние пути запрещены по умолчанию
 * и разрешаются лишь серверной настройкой. Хеш и дедупликация внешних путей не
 * считаются никогда — настройка разрешает только чтение и запись содержимого.
 * Код, трогающий файл, обязан вызывать помощник границы:
 *   `getAttachmentContent` / `updateAttachmentContent` →
 *   `assertAttachmentFileServiceable` → `attachmentFileIsServiceable` →
 *   `isServerStoredAttachmentPath`; `fileContentHash` →
 *   `isServerStoredAttachmentPath` напрямую (без учёта настройки).
 *
 * Проводка: `server/src/index.ts` обязан передать
 * `config.allowExternalAttachmentPaths` в `configureAttachmentPaths` — иначе
 * настройка из конфига не доходит до домена (линия
 * {@link WIRING_SELF_CHECK_BASELINE}).
 *
 * Линии включения: {@link BOUNDARY_CALLERS} и {@link BOUNDARY_HELPER_CHAIN} —
 * реестры «функция → обязательный вызов»; опустошение линии и снятие записи из
 * реестра краснят тест, добавление записи линию не требует (рост разрешён).
 * Линия кейсов самопроверки {@link SELF_CHECK_BASELINE} строгая: кейс без
 * строки линии и строка линии без кейса краснят.
 *
 * Граница сторожа: он видит только текст `server/src/domain/attachment-service.ts`
 * и `server/src/index.ts` (проводка) и наличие вызова по имени. Вызов из
 * другого файла, обход вида `void assertAttachmentFileServiceable;` и вызов в
 * теле недостижимой ветки статически неотличимы — поведение держит
 * `server/tests/routes-attachment-content-boundary.test.ts` (контракт 404,
 * файл и метаданные прежние, junction, потолок хеша, внешний путь без хеша).
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SERVICE_SRC_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'domain',
  'attachment-service.ts',
);

/** Точка старта сервера: здесь настройка из конфига передаётся в домен. */
const INDEX_SRC_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'index.ts',
);

/**
 * Функции, трогающие файл вложения, и обязательный вызов помощника в их теле.
 * Снятие или опустошение линии — красный; новая функция того же класса
 * добавляется строкой вместе с вызовом.
 */
const BOUNDARY_CALLERS: Record<string, string> = {
  getAttachmentContent: 'assertAttachmentFileServiceable',
  updateAttachmentContent: 'assertAttachmentFileServiceable',
  // Хеш — строго по реальному пути файла: настройка внешних путей на него не
  // влияет (ADR e3a35864).
  fileContentHash: 'isServerStoredAttachmentPath',
};

/** Цепочка внутренних помощников до единственного экспортируемого помощника. */
const BOUNDARY_HELPER_CHAIN: Record<string, string> = {
  assertAttachmentFileServiceable: 'attachmentFileIsServiceable',
  attachmentFileIsServiceable: 'isServerStoredAttachmentPath',
};

/** Снимок реестра вызывающих на момент введения сторожа (только растёт). */
const BOUNDARY_CALLERS_LINE = [
  'getAttachmentContent',
  'updateAttachmentContent',
  'fileContentHash',
];

/** Снимок цепочки помощников на момент введения сторожа (только растёт). */
const BOUNDARY_HELPER_CHAIN_LINE = [
  'assertAttachmentFileServiceable',
  'attachmentFileIsServiceable',
];

/**
 * Снимок таблицы самопроверки. Линия строгая: снятый кейс и кейс вне линии —
 * красный (логика сторожа и её доказательства живут в одном файле).
 */
const SELF_CHECK_BASELINE = [
  'чисто: каждый вызов на месте',
  'красный: в теле нет обязательного вызова',
  'красный: вызов упомянут только в комментарии',
  'красный: вызов упомянут только в блочном комментарии',
  'красный: функции нет в исходнике',
  'красный: цепочка помощников оборвана',
];

/** Тело функции верхнего уровня по её имени либо `null`, если объявления нет. */
function extractFunctionBody(source: string, name: string): string | null {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  if (start === -1) return null;
  const lineStart = source.lastIndexOf('\n', start) + 1;
  // Объявление верхнего уровня: `function`, `export function` или `export async function`.
  if (!/^(?:export\s+)?(?:async\s+)?$/.test(source.slice(lineStart, start))) return null;
  const end = source.indexOf('\n}', start);
  if (end === -1) return null;
  return source.slice(start, end + 2);
}

/** Убрать комментарии (строчные и блочные): упоминание в комментарии вызовом не считается. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Функции реестра, в чьём теле нет обязательного вызова (или которых нет). */
function missingBoundaryCalls(
  source: string,
  registry: Readonly<Record<string, string>>,
): string[] {
  const violations: string[] = [];
  for (const [fn, required] of Object.entries(registry)) {
    const body = extractFunctionBody(source, fn);
    if (body === null) {
      violations.push(`${fn}: функция не найдена в исходнике`);
      continue;
    }
    const call = new RegExp(`\\b${required}\\s*\\(`);
    if (!call.test(stripComments(body))) {
      violations.push(`${fn}: нет обязательного вызова ${required}(`);
    }
  }
  return violations;
}

/**
 * Линия реестра: пустая линия — красный, запись линии, снятая из реестра, —
 * красный. Новая запись реестра строки линии не требует.
 */
function registryGrowthViolations(
  lineName: string,
  line: readonly string[],
  registry: Readonly<Record<string, string>>,
): string[] {
  if (line.length === 0) {
    return [`линия ${lineName} пуста — реестр не сокращается до нуля`];
  }
  return line
    .filter((fn) => !(fn in registry))
    .map((fn) => `${fn}: строка линии ${lineName} снята из реестра`);
}

/** Линия кейсов самопроверки: строгая сверка таблицы кейсов со снимком. */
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

/** Один фикстурный кейс: исходник, реестр и ожидаемый вердикт. */
interface SelfCheckCase {
  name: string;
  source: string;
  registry: Record<string, string>;
  violations: number;
}

const CLEAN_FIXTURE = [
  'function helperA(x: string): void {',
  '  boundary(x);',
  '}',
  'export function helperB(x: string): void {',
  '  helperA(x);',
  '}',
].join('\n');

const NO_CALL_FIXTURE = [
  'export function helperB(x: string): void {',
  '  return;',
  '}',
].join('\n');

const COMMENT_ONLY_FIXTURE = [
  'export function helperB(x: string): void {',
  '  // helperA(x);',
  '  return;',
  '}',
].join('\n');

const BLOCK_COMMENT_ONLY_FIXTURE = [
  'export function helperB(x: string): void {',
  '  /* helperA(x); */',
  '  return;',
  '}',
].join('\n');

const BROKEN_CHAIN_FIXTURE = [
  'function helperA(x: string): void {',
  '  return;',
  '}',
  'export function helperB(x: string): void {',
  '  helperA(x);',
  '}',
].join('\n');

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'чисто: каждый вызов на месте',
    source: CLEAN_FIXTURE,
    registry: { helperB: 'helperA', helperA: 'boundary' },
    violations: 0,
  },
  {
    name: 'красный: в теле нет обязательного вызова',
    source: NO_CALL_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в комментарии',
    source: COMMENT_ONLY_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в блочном комментарии',
    source: BLOCK_COMMENT_ONLY_FIXTURE,
    registry: { helperB: 'helperA' },
    violations: 1,
  },
  {
    name: 'красный: функции нет в исходнике',
    source: CLEAN_FIXTURE,
    registry: { ghost: 'boundary' },
    violations: 1,
  },
  {
    name: 'красный: цепочка помощников оборвана',
    source: BROKEN_CHAIN_FIXTURE,
    registry: { helperA: 'boundary' },
    violations: 1,
  },
];

function serviceSource(): string {
  return fs.readFileSync(SERVICE_SRC_PATH, 'utf8');
}

/**
 * Снимок таблицы самопроверки проводки настройки. Строгая, как и
 * {@link SELF_CHECK_BASELINE}.
 */
const WIRING_SELF_CHECK_BASELINE = [
  'чисто: значение конфига передано в домен',
  'красный: вызова configureAttachmentPaths нет',
  'красный: в домен передано не значение конфига',
];

/** Фикстурный кейс проводки настройки: исходник и ожидаемое число нарушений. */
interface WiringSelfCheckCase {
  name: string;
  source: string;
  violations: number;
}

const WIRING_CLEAN_FIXTURE = [
  'export async function startServer(env) {',
  '  const config = loadConfig(env);',
  '  configureAttachmentPaths({ allowExternalPaths: config.allowExternalAttachmentPaths });',
  '}',
].join('\n');

const WIRING_NO_CALL_FIXTURE = [
  'export async function startServer(env) {',
  '  const config = loadConfig(env);',
  '}',
].join('\n');

const WIRING_LITERAL_FIXTURE = [
  'export async function startServer(env) {',
  '  configureAttachmentPaths({ allowExternalPaths: true });',
  '}',
].join('\n');

const WIRING_SELF_CHECK_CASES: readonly WiringSelfCheckCase[] = [
  {
    name: 'чисто: значение конфига передано в домен',
    source: WIRING_CLEAN_FIXTURE,
    violations: 0,
  },
  {
    name: 'красный: вызова configureAttachmentPaths нет',
    source: WIRING_NO_CALL_FIXTURE,
    violations: 1,
  },
  {
    name: 'красный: в домен передано не значение конфига',
    source: WIRING_LITERAL_FIXTURE,
    violations: 1,
  },
];

/**
 * Проводка настройки: `index.ts` обязан вызвать `configureAttachmentPaths` со
 * значением `config.allowExternalAttachmentPaths`. Хардкод (в том числе
 * `false`) — красный: значение из конфига до домена не доходит.
 */
function attachmentPathWiringViolations(source: string): string[] {
  const code = stripComments(source);
  const marker = 'configureAttachmentPaths(';
  const at = code.indexOf(marker);
  if (at === -1) {
    return ['configureAttachmentPaths: вызов настройки не найден в index.ts'];
  }
  const args = code.slice(at + marker.length, at + marker.length + 240);
  if (!/allowExternalPaths\s*:\s*config\.allowExternalAttachmentPaths/.test(args)) {
    return [
      'configureAttachmentPaths: значение config.allowExternalAttachmentPaths не передано в домен',
    ];
  }
  return [];
}

function indexSource(): string {
  return fs.readFileSync(INDEX_SRC_PATH, 'utf8');
}

describe('guard: граница серверного хранения файлов вложений (079163d8)', () => {
  it('content-функции и хеш вызывают помощник границы', () => {
    assert.deepEqual(
      missingBoundaryCalls(serviceSource(), BOUNDARY_CALLERS),
      [],
      'функция трогает файл вложения в обход помощника границы',
    );
  });

  it('внутренние помощники ведут к единственному экспортируемому помощнику', () => {
    assert.deepEqual(missingBoundaryCalls(serviceSource(), BOUNDARY_HELPER_CHAIN), []);
  });

  it('помощник границы экспортируется и сравнивает реальные пути', () => {
    const src = serviceSource();
    assert.match(src, /export function isServerStoredAttachmentPath\(/, 'помощник не экспортирован');
    assert.match(src, /export function configureAttachmentPaths\(/, 'настройка не экспортирована');
    const body = extractFunctionBody(src, 'isServerStoredAttachmentPath');
    assert.ok(body !== null, 'тело помощника не найдено');
    assert.match(body!, /realpathSync\.native\s*\(/, 'помощник не раскрывает реальные пути');
    assert.match(body!, /path\.isAbsolute\s*\(/, 'относительный путь обязан считаться внешним');
    assert.match(body!, /realPathWithinDir\s*\(/, 'сравнение реальных путей вынесено в помощник');
    const compare = extractFunctionBody(src, 'realPathWithinDir');
    assert.ok(compare !== null, 'тело сравнения реальных путей не найдено');
    assert.match(
      compare!,
      /process\.platform\s*===\s*'win32'/,
      'на Windows регистр не учитывается',
    );
  });

  it('линии реестров не пусты и не сокращены', () => {
    assert.deepEqual(registryGrowthViolations('BOUNDARY_CALLERS', BOUNDARY_CALLERS_LINE, BOUNDARY_CALLERS), []);
    assert.deepEqual(
      registryGrowthViolations(
        'BOUNDARY_HELPER_CHAIN',
        BOUNDARY_HELPER_CHAIN_LINE,
        BOUNDARY_HELPER_CHAIN,
      ),
      [],
    );
  });

  it('настройка из конфига доходит до домена (index.ts)', () => {
    assert.deepEqual(
      attachmentPathWiringViolations(indexSource()),
      [],
      'index.ts не передаёт ETN_ALLOW_EXTERNAL_ATTACHMENT_PATHS в домен',
    );
  });

  it('самопроверка: проводка настройки краснит и чистит', () => {
    for (const testCase of WIRING_SELF_CHECK_CASES) {
      const found = attachmentPathWiringViolations(testCase.source);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
    assert.deepEqual(
      caseLineViolations(
        'WIRING_SELF_CHECK_BASELINE',
        WIRING_SELF_CHECK_BASELINE,
        WIRING_SELF_CHECK_CASES,
      ),
      [],
    );
    // Пустая линия, снятый и лишний кейс — красный.
    assert.notDeepEqual(
      caseLineViolations('WIRING_SELF_CHECK_BASELINE', [], WIRING_SELF_CHECK_CASES),
      [],
    );
    assert.deepEqual(
      caseLineViolations(
        'WIRING_SELF_CHECK_BASELINE',
        WIRING_SELF_CHECK_BASELINE,
        [...WIRING_SELF_CHECK_CASES, { name: 'лишний кейс' }],
      ),
      ['лишний кейс: кейса нет в линии WIRING_SELF_CHECK_BASELINE'],
    );
  });

  it('самопроверка: фикстурные кейсы краснят и чистят', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const found = missingBoundaryCalls(testCase.source, testCase.registry);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
  });

  it('самопроверка: кейсы и линии сверяются строго', () => {
    assert.deepEqual(caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES), []);
    // Пустая линия — красный для каждой линии включения.
    assert.notDeepEqual(registryGrowthViolations('BOUNDARY_CALLERS', [], BOUNDARY_CALLERS), []);
    assert.notDeepEqual(
      registryGrowthViolations('BOUNDARY_HELPER_CHAIN', [], BOUNDARY_HELPER_CHAIN),
      [],
    );
    assert.notDeepEqual(caseLineViolations('SELF_CHECK_BASELINE', [], SELF_CHECK_CASES), []);
    // Снятая строка линии реестра — красный; лишний кейс — красный.
    assert.deepEqual(registryGrowthViolations('BOUNDARY_CALLERS', ['ghost'], BOUNDARY_CALLERS), [
      'ghost: строка линии BOUNDARY_CALLERS снята из реестра',
    ]);
    assert.deepEqual(
      caseLineViolations(
        'SELF_CHECK_BASELINE',
        SELF_CHECK_BASELINE,
        [...SELF_CHECK_CASES, { name: 'лишний кейс' }],
      ),
      ['лишний кейс: кейса нет в линии SELF_CHECK_BASELINE'],
    );
  });
});
