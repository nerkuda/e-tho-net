/**
 * Сторож: функции, читающие, пишущие, хеширующие, отдающие потоком,
 * удаляющие и копирующие файл вложения, обязаны проходить через единый
 * помощник границы серверного хранения (ошибки 079163d8 и 378341fd, решение
 * пользователя 12.12.2026; стандарт «Правило без теста-сторожа не считается
 * введённым»).
 *
 * Правило: сервер трогает файл вложения только по РЕАЛЬНОМУ пути внутри
 * каталога `<dataDir>/networks/<nid>/attachments`; символьная ссылка или
 * junction из каталога наружу раскрывается и отвергается. Внешние пути
 * разрешаются только серверной настройкой и только для чтения/записи
 * содержимого; хеш, raw-поток, удаление серверной копии, межсетевое
 * копирование и экспорт внешние файлы не получают никогда. Код, трогающий
 * файл, обязан вызывать помощник границы:
 *   `getAttachmentContent` / `updateAttachmentContent` →
 *   `assertAttachmentFileServiceable` → `attachmentFileIsServiceable` →
 *   `isServerStoredAttachmentPath` → `resolveServerStoredAttachmentPath` →
 *   `resolveStoredAttachmentPathInside` (единственная реализация сравнения
 *   реальных путей);
 *   `fileContentHash` → `isServerStoredAttachmentPath`;
 *   `getAttachmentRawByPath` / `removeStoredFile` →
 *   `resolveServerStoredAttachmentPath`;
 *   `AttachmentFileCopier.resolveFilePath` → `resolveStoredAttachmentPathInside`.
 * Файловые точки экспорта ведутся отдельным реестром {@link BOUNDARY_FILE_POINTS}:
 *   `joinWithinDir` (экспорт `.etnx`) и `storedAttachmentPath` (экспорт
 *   публикации) → `resolveStoredAttachmentPathInside`.
 * Миграционный хеш `etn_file_sha256` (ошибка fb21b6ba) ведётся реестром
 *   {@link BOUNDARY_DB_POINTS}: `registerMigrationHelpers` в `db/network-db.ts` →
 *   `resolveStoredAttachmentPathInside`.
 * Единственная реализация сравнения реальных путей живёт в листовом модуле
 *   `domain/attachment-path.ts` (без импортов домена/БД); `attachment-service.ts`
 *   импортирует и реэкспортирует её для прежних вызывающих.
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
 * Граница сторожа: он видит только текст `server/src/domain/attachment-service.ts`,
 * `server/src/domain/attachment-path.ts` (реализация границы),
 * `server/src/db/network-db.ts` (миграционный хеш),
 * `server/src/domain/export-service.ts`, `server/src/domain/publication-export-service.ts`
 * и `server/src/index.ts` (проводка) и наличие вызова по имени. Вызов из
 * другого файла, обход вида `void assertAttachmentFileServiceable;` и вызов в
 * теле недостижимой ветки статически неотличимы — поведение держат
 * `server/tests/routes-attachment-content-boundary.test.ts`,
 * `server/tests/attachment-service.test.ts`,
 * `server/tests/publication-export.test.ts` и
 * `server/tests/etnx-direct-export.test.ts` (контракт 404/422, файл и
 * метаданные прежние, junction, потолок хеша, внешний путь без хеша, удаление
 * и копирование через ссылку, экспорт через ссылку, отсутствующий каталог
 * вложений целиком).
 *
 * Экспорт через симлинк НА ФАЙЛ наружу (`etnx-direct-export.test.ts`) на
 * Windows стоит со `skip` по платформе: файловый симлинк требует привилегии
 * `SeCreateSymbolicLinkPrivilege` (EPERM без неё), а junction на файл не
 * разрешается. Кейс доказывается Unix-прогоном, и он ОБЯЗАТЕЛЕН: зелёный
 * Windows-прогон этот путь не проверяет (дефект `22d94408`, найденный
 * тестировщиком именно в WSL/Linux). Junction на КАТАЛОГ наружу проверяется
 * на обеих платформах (raw, удаление, копирование, публикация).
 *
 * Сторож входит в обычный прогон `npm -w @etn/server test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Корень `server/src` — для файловых точек вне сервиса вложений. */
const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

const SERVICE_SRC_PATH = path.join(SERVER_SRC, 'domain', 'attachment-service.ts');

/** Листовой модуль единственной реализации правила границы. */
const PATH_SRC_PATH = path.join(SERVER_SRC, 'domain', 'attachment-path.ts');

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
  // Потоковая выдача — строго по реальному пути внутри каталога: настройка
  // внешних путей поток не расширяет (ошибка 378341fd).
  getAttachmentRawByPath: 'resolveServerStoredAttachmentPath',
  // Выдача по идентификатору вложения (0.17.2, задача 0ba37e4d): только
  // серверная копия внутри каталога; внешний путь — 404 `no_file`, настройка
  // внешних путей поток не расширяет (079163d8).
  getAttachmentRawById: 'resolveServerStoredAttachmentPath',
  // Удаление серверной копии — только реальный путь внутри каталога: ссылка
  // из каталога наружу не удаляет внешний файл (ошибка 378341fd).
  removeStoredFile: 'resolveServerStoredAttachmentPath',
  // Межсетевое копирование — только реальный файл внутри каталога источника:
  // ссылка наружу не выносит внешний файл в сеть-получатель (378341fd).
  'AttachmentFileCopier.resolveFilePath': 'resolveStoredAttachmentPathInside',
};

/** Цепочка внутренних помощников до единственной реализации правила. */
const BOUNDARY_HELPER_CHAIN: Record<string, string> = {
  assertAttachmentFileServiceable: 'attachmentFileIsServiceable',
  attachmentFileIsServiceable: 'isServerStoredAttachmentPath',
  isServerStoredAttachmentPath: 'resolveServerStoredAttachmentPath',
  resolveServerStoredAttachmentPath: 'resolveStoredAttachmentPathInside',
};

/**
 * Файловые точки экспорта вне сервиса вложений: `файл:функция` → обязательный
 * вызов помощника границы (ошибка 378341fd).
 */
const BOUNDARY_FILE_POINTS: Readonly<
  Record<string, { file: string; function: string; required: string }>
> = {
  'export-service.ts:joinWithinDir': {
    file: 'domain/export-service.ts',
    function: 'joinWithinDir',
    required: 'resolveStoredAttachmentPathInside',
  },
  'publication-export-service.ts:storedAttachmentPath': {
    file: 'domain/publication-export-service.ts',
    function: 'storedAttachmentPath',
    required: 'resolveStoredAttachmentPathInside',
  },
};

/** Снимок реестра вызывающих на момент введения сторожа (только растёт). */
const BOUNDARY_CALLERS_LINE = [
  'getAttachmentContent',
  'updateAttachmentContent',
  'fileContentHash',
  'getAttachmentRawByPath',
  'getAttachmentRawById',
  'removeStoredFile',
  'AttachmentFileCopier.resolveFilePath',
];

/** Снимок цепочки помощников на момент введения сторожа (только растёт). */
const BOUNDARY_HELPER_CHAIN_LINE = [
  'assertAttachmentFileServiceable',
  'attachmentFileIsServiceable',
  'isServerStoredAttachmentPath',
  'resolveServerStoredAttachmentPath',
];

/** Снимок файловых точек экспорта (только растёт). */
const BOUNDARY_FILE_POINTS_LINE = [
  'export-service.ts:joinWithinDir',
  'publication-export-service.ts:storedAttachmentPath',
];

/**
 * Точки вне сервиса вложений, читающие/хеширующие файл вложения: миграционный
 * хеш `etn_file_sha256` (ошибка fb21b6ba) обязан пройти через ту же границу.
 */
const BOUNDARY_DB_POINTS: Readonly<
  Record<string, { file: string; function: string; required: string }>
> = {
  'network-db.ts:registerMigrationHelpers': {
    file: 'db/network-db.ts',
    function: 'registerMigrationHelpers',
    required: 'resolveStoredAttachmentPathInside',
  },
};

/** Снимок точек БД с файловыми помощниками (только растёт). */
const BOUNDARY_DB_POINTS_LINE = ['network-db.ts:registerMigrationHelpers'];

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
  'чисто: метод класса вызывает помощник',
  'красный: метод класса без обязательного вызова',
];

/**
 * Тело функции верхнего уровня по её имени (`Owner.method` — тела метода
 * класса) либо `null`, если объявления нет.
 */
function extractFunctionBody(source: string, name: string): string | null {
  const dot = name.indexOf('.');
  if (dot !== -1) {
    return extractMethodBody(source, name.slice(0, dot), name.slice(dot + 1));
  }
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

/**
 * Тело метода класса по `Owner` и имени метода либо `null`. Объявление
 * ищется после `class Owner`; перед именем метода допускаются только
 * модификаторы — вызов `this.method(` этой ветке не удовлетворяет. Конец
 * тела — первая строка ровно с двумя пробелами и `}` (Prettier: тело метода
 * на отступе 4, вложенные блоки закрываются глубже).
 */
function extractMethodBody(source: string, owner: string, method: string): string | null {
  const classStart = source.indexOf(`class ${owner}`);
  if (classStart === -1) return null;
  const marker = `${method}(`;
  const at = source.indexOf(marker, classStart);
  if (at === -1) return null;
  const lineStart = source.lastIndexOf('\n', at) + 1;
  const prefix = source.slice(lineStart, at);
  if (!/^[ \t]*(?:(?:public|private|protected|static|readonly|async|get|set)\s+)*$/.test(prefix)) {
    return null;
  }
  const end = source.indexOf('\n  }', at);
  if (end === -1) return null;
  return source.slice(at, end + 4);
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

const METHOD_CLEAN_FIXTURE = [
  'export class Copier {',
  '  copy(file: string): string {',
  '    boundary(file);',
  '    return file;',
  '  }',
  '}',
].join('\n');

const METHOD_NO_CALL_FIXTURE = [
  'export class Copier {',
  '  copy(file: string): string {',
  '    return file;',
  '  }',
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
  {
    name: 'чисто: метод класса вызывает помощник',
    source: METHOD_CLEAN_FIXTURE,
    registry: { 'Copier.copy': 'boundary' },
    violations: 0,
  },
  {
    name: 'красный: метод класса без обязательного вызова',
    source: METHOD_NO_CALL_FIXTURE,
    registry: { 'Copier.copy': 'boundary' },
    violations: 1,
  },
];

function serviceSource(): string {
  return fs.readFileSync(SERVICE_SRC_PATH, 'utf8');
}

function pathSource(): string {
  return fs.readFileSync(PATH_SRC_PATH, 'utf8');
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
  it('файловые функции, хеш, поток, удаление и копирование вызывают помощник границы', () => {
    assert.deepEqual(
      missingBoundaryCalls(serviceSource(), BOUNDARY_CALLERS),
      [],
      'функция трогает файл вложения в обход помощника границы',
    );
  });

  it('помощники ведут к единственной реализации правила', () => {
    assert.deepEqual(missingBoundaryCalls(serviceSource(), BOUNDARY_HELPER_CHAIN), []);
  });

  it('файловые точки экспорта вызывают помощник границы', () => {
    const violations: string[] = [];
    for (const [key, point] of Object.entries(BOUNDARY_FILE_POINTS)) {
      const src = fs.readFileSync(path.join(SERVER_SRC, point.file), 'utf8');
      const found = missingBoundaryCalls(src, { [point.function]: point.required });
      for (const violation of found) violations.push(`${key}: ${violation}`);
    }
    assert.deepEqual(violations, []);
  });

  it('миграционный хеш файла вложения вызывает помощник границы', () => {
    const violations: string[] = [];
    for (const [key, point] of Object.entries(BOUNDARY_DB_POINTS)) {
      const src = fs.readFileSync(path.join(SERVER_SRC, point.file), 'utf8');
      const found = missingBoundaryCalls(src, { [point.function]: point.required });
      for (const violation of found) violations.push(`${key}: ${violation}`);
    }
    assert.deepEqual(violations, [], 'миграционный хеш читает файл в обход границы каталога');
  });

  it('помощник границы экспортируется и сравнивает реальные пути', () => {
    const src = serviceSource();
    const pathSrc = pathSource();
    assert.match(
      pathSrc,
      /export function resolveStoredAttachmentPathInside\(/,
      'единственная реализация правила не экспортирована из листового модуля',
    );
    assert.match(
      pathSrc,
      /export function isPathParentInsideDir\(/,
      'каталожный помощник реального родителя не экспортирован',
    );
    assert.match(
      src,
      /import\s*\{[^}]*\bresolveStoredAttachmentPathInside\b[^}]*\}\s*from\s*'\.\/attachment-path\.js'/,
      'сервис не импортирует границу из листового модуля',
    );
    assert.match(
      src,
      /export\s*\{[^}]*\bresolveStoredAttachmentPathInside\b[^}]*\}/,
      'прежняя точка импорта границы в сервисе не сохранена',
    );
    assert.match(
      src,
      /export function resolveServerStoredAttachmentPath\(/,
      'каталожный помощник границы не экспортирован',
    );
    assert.match(src, /export function isServerStoredAttachmentPath\(/, 'помощник не экспортирован');
    assert.match(src, /export function configureAttachmentPaths\(/, 'настройка не экспортирована');
    const impl = extractFunctionBody(pathSrc, 'resolveStoredAttachmentPathInside');
    assert.ok(impl !== null, 'тело единственной реализации правила не найдено');
    assert.match(impl!, /realpathSync\.native\s*\(/, 'помощник не раскрывает реальные пути');
    assert.match(impl!, /path\.isAbsolute\s*\(/, 'относительный путь обязан считаться внешним');
    assert.match(impl!, /realPathWithinDir\s*\(/, 'сравнение реальных путей вынесено в помощник');
    const compare = extractFunctionBody(pathSrc, 'realPathWithinDir');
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
    assert.deepEqual(
      registryGrowthViolations(
        'BOUNDARY_FILE_POINTS',
        BOUNDARY_FILE_POINTS_LINE,
        Object.fromEntries(
          Object.entries(BOUNDARY_FILE_POINTS).map(([key, point]) => [key, point.required]),
        ),
      ),
      [],
    );
    assert.deepEqual(
      registryGrowthViolations(
        'BOUNDARY_DB_POINTS',
        BOUNDARY_DB_POINTS_LINE,
        Object.fromEntries(
          Object.entries(BOUNDARY_DB_POINTS).map(([key, point]) => [key, point.required]),
        ),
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
    assert.notDeepEqual(
      registryGrowthViolations(
        'BOUNDARY_DB_POINTS',
        [],
        Object.fromEntries(
          Object.entries(BOUNDARY_DB_POINTS).map(([key, point]) => [key, point.required]),
        ),
      ),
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
