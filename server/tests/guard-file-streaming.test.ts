/**
 * Сторож класса «файл отдаётся без стриминга» (ошибка 24d75c96; тот же класс,
 * что закрыт в 99c16033 для `jobs/:id/download`). С версии 0.17.2 (задача
 * 0ba37e4d) реестр привязан к **обработчику маршрута**, а не к файлу: в
 * `routes/attachments.ts` живут два маршрута выдачи, и проверка «где-то в
 * файле есть `createReadStream`» не доказывала бы потоковость каждого.
 *
 * Правило: маршрут выдачи файла регистрируется с именованным обработчиком, и
 * в теле этого обработчика файл отдаётся потоком (`createReadStream` /
 * `pipeline`), а не читается целиком в память. Доменные описания файловой
 * выдачи не несут готовый `Buffer` тела.
 *
 * Граница сторожа: проверяется тело обработчика, найденного по регистрации
 * маршрута; помощники, которые он вызывает, не разворачиваются — за
 * потоковость отвечает сам обработчик. Тело обработчика обязано быть блочным
 * (`=> { … }` или `function … { … }`); конкатенация строк и шаблонные
 * литералы при разборе пропускаются целиком, вызов в комментарии вызовом не
 * считается. Регистрация вне `app.<method>('…')` (например, через промежуточную
 * переменную пути) не находится — это красный, а не «пропуск».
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

const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/** Обязательный в теле обработчика способ потоковой отдачи файла. */
type StreamCall = 'createReadStream' | 'pipeline';

/** Один маршрут выдачи файла: регистрация, файл и именованный обработчик. */
interface FileDeliveryRoute {
  /** `METHOD /path` — ровно как маршрут зарегистрирован в `app.<method>(…)`. */
  route: string;
  /** Исходник относительно `server/src`. */
  file: string;
  /** Имя обработчика: маршрут обязан быть зарегистрирован именно с ним. */
  handler: string;
  /** Обязательный вызов в теле обработчика. */
  require: StreamCall;
}

/**
 * Маршруты, отдающие файлы клиенту. Пополнять при добавлении новой файловой
 * выдачи — вместе с именованным обработчиком (как в `guard-*-реестрах`).
 */
const FILE_DELIVERY_ROUTES: readonly FileDeliveryRoute[] = [
  {
    route: 'GET /networks/:networkId/attachments/raw',
    file: 'routes/attachments.ts',
    handler: 'streamAttachmentByPath',
    require: 'createReadStream',
  },
  {
    route: 'GET /networks/:networkId/attachments/:id/raw',
    file: 'routes/attachments.ts',
    handler: 'streamAttachmentById',
    require: 'createReadStream',
  },
  {
    route: 'GET /system/logs/:filename',
    file: 'routes/system-logging.ts',
    handler: 'streamLogFile',
    require: 'createReadStream',
  },
  {
    route: 'GET /jobs/:jobId/download',
    file: 'routes/search.ts',
    handler: 'streamExportJobResult',
    require: 'createReadStream',
  },
];

/**
 * Снимок реестра: строгая линия — пустая линия и снятая запись красные,
 * новая запись линии не требует (дополнение реестра — не сокращение).
 */
const FILE_DELIVERY_ROUTES_LINE = [
  'GET /networks/:networkId/attachments/raw',
  'GET /networks/:networkId/attachments/:id/raw',
  'GET /system/logs/:filename',
  'GET /jobs/:jobId/download',
];

/** Убрать комментарии: упоминание в комментарии вызовом не считается. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
}

/** Пропустить строковый или шаблонный литерал; вернуть индекс закрывающей кавычки. */
function skipString(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i += 1) {
    if (source[i] === '\\') {
      i += 1;
      continue;
    }
    if (source[i] === quote) return i;
  }
  return source.length - 1;
}

const CLOSERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/**
 * Найти закрывающую скобку для открывающей в `openIndex` с учётом строк,
 * шаблонных литералов и комментариев. `-1` — пара не закрыта.
 */
function matchDelimiter(source: string, openIndex: number): number {
  const stack: string[] = [];
  for (let i = openIndex; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i);
      if (newline === -1) return -1;
      i = newline;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) return -1;
      i = end + 1;
      continue;
    }
    const closer = CLOSERS[ch];
    if (closer !== undefined) {
      stack.push(closer);
      continue;
    }
    if (stack.length > 0 && ch === stack[stack.length - 1]) {
      stack.pop();
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Аргументы верхнего уровня вызова между `openParen` и `closeParen`. */
function topLevelArguments(source: string, openParen: number, closeParen: number): string[] {
  const args: string[] = [];
  let start = openParen + 1;
  for (let i = openParen + 1; i < closeParen; i += 1) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === '`') {
      i = skipString(source, i);
      continue;
    }
    if (ch === '/' && source[i + 1] === '/') {
      const newline = source.indexOf('\n', i);
      if (newline === -1) break;
      i = newline;
      continue;
    }
    if (ch === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 1;
      continue;
    }
    if (ch === '(' || ch === '[' || ch === '{') {
      const close = matchDelimiter(source, i);
      if (close === -1) return [];
      i = close;
      continue;
    }
    if (ch === ',') {
      args.push(source.slice(start, i).trim());
      start = i + 1;
    }
  }
  args.push(source.slice(start, closeParen).trim());
  return args.filter((arg) => arg.length > 0);
}

/** Строковое значение литерала (снимает кавычки) либо `null`. */
function stringLiteralValue(text: string): string | null {
  const trimmed = text.trim();
  const open = trimmed[0];
  if (open !== "'" && open !== '"' && open !== '`') return null;
  if (trimmed.length < 2 || trimmed[trimmed.length - 1] !== open) return null;
  return trimmed.slice(1, -1);
}

/**
 * Тело именованного обработчика: `const name = async (…) => { … }` или
 * `function name(…) { … }`. `null` — объявления нет или тело не блочное.
 */
function extractHandlerBody(source: string, name: string): string | null {
  const functionMarker = `function ${name}(`;
  const functionAt = source.indexOf(functionMarker);
  if (functionAt !== -1) {
    const lineStart = source.lastIndexOf('\n', functionAt) + 1;
    if (/^(?:export\s+)?(?:async\s+)?$/.test(source.slice(lineStart, functionAt))) {
      const open = source.indexOf('{', functionAt);
      if (open !== -1) {
        const close = matchDelimiter(source, open);
        if (close !== -1) return source.slice(open, close + 1);
      }
    }
  }

  const constMarker = `const ${name} =`;
  const constAt = source.indexOf(constMarker);
  if (constAt === -1) return null;
  const arrowAt = source.indexOf('=>', constAt + constMarker.length);
  if (arrowAt === -1) return null;
  const open = source.indexOf('{', arrowAt);
  if (open === -1) return null;
  const close = matchDelimiter(source, open);
  if (close === -1) return null;
  return source.slice(open, close + 1);
}

/**
 * Найти регистрацию маршрута `app.<method>(<path>, …)` и вернуть её последний
 * аргумент (обработчик) и весь вызов. `null` — регистрации нет.
 */
function findRegistration(
  source: string,
  method: string,
  routePath: string,
): { handlerArgument: string; call: string } | null {
  const marker = `app.${method.toLowerCase()}(`;
  let from = 0;
  for (;;) {
    const at = source.indexOf(marker, from);
    if (at === -1) return null;
    const openParen = at + marker.length - 1;
    const closeParen = matchDelimiter(source, openParen);
    if (closeParen === -1) return null;
    const args = topLevelArguments(source, openParen, closeParen);
    const first = args[0];
    if (first !== undefined && stringLiteralValue(first) === routePath) {
      const handlerArgument = args[args.length - 1] ?? '';
      return { handlerArgument, call: source.slice(at, closeParen + 1) };
    }
    from = closeParen + 1;
  }
}

/**
 * Нарушения по одному маршруту реестра: регистрация существует, зарегистрирован
 * именно заявленный обработчик, в теле обработчика есть обязательный вызов.
 */
function routeViolations(source: string, entry: FileDeliveryRoute): string[] {
  const [method, routePath] = entry.route.split(' ', 2);
  assert.ok(method !== undefined && routePath !== undefined, `route: ${entry.route}`);
  const registration = findRegistration(source, method, routePath);
  if (registration === null) {
    return [`${entry.route}: регистрация маршрута не найдена в ${entry.file}`];
  }
  if (registration.handlerArgument !== entry.handler) {
    return [
      `${entry.route}: маршрут зарегистрирован не с обработчиком ${entry.handler} ` +
        `(найден аргумент: ${registration.handlerArgument})`,
    ];
  }
  const body = extractHandlerBody(source, entry.handler);
  if (body === null) {
    return [`${entry.handler}: тело обработчика не найдено в ${entry.file}`];
  }
  const call = new RegExp(`\\b${entry.require}\\s*\\(`);
  if (!call.test(stripComments(body))) {
    return [`${entry.route}: обработчик ${entry.handler} не вызывает ${entry.require}(`];
  }
  return [];
}

/** Линия реестра: пустая линия и снятая запись — красный. */
function registryLineViolations(
  line: readonly string[],
  registry: readonly FileDeliveryRoute[],
): string[] {
  if (line.length === 0) {
    return ['FILE_DELIVERY_ROUTES_LINE пуста — реестр не сокращается до нуля'];
  }
  const keys = new Set(registry.map((entry) => entry.route));
  return line.filter((key) => !keys.has(key)).map((key) => `${key}: строка реестра снята`);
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

/** Один фикстурный кейс: исходник, запись реестра и ожидаемое число нарушений. */
interface SelfCheckCase {
  name: string;
  source: string;
  entry: FileDeliveryRoute;
  violations: number;
}

const FIXTURE_ENTRY: FileDeliveryRoute = {
  route: 'GET /files/:id/raw',
  file: 'fixture.ts',
  handler: 'streamFile',
  require: 'createReadStream',
};

const CLEAN_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return reply.send(createReadStream(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const NO_CALL_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return reply.send(readFileSync(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const COMMENT_ONLY_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  // createReadStream(file.filePath);',
  '  return reply.send(readFileSync(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const BLOCK_COMMENT_ONLY_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  /* createReadStream(file.filePath); */',
  '  return reply.send(readFileSync(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const FUNCTION_FORM_CLEAN_FIXTURE = [
  'export function streamFile(req, reply) {',
  '  return reply.send(createReadStream(file.filePath));',
  '}',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const OTHER_HANDLER_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return reply.send(createReadStream(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, async (req, reply) => {",
  '  return reply.send(readFileSync(file.filePath));',
  '});',
].join('\n');

/**
 * Потоковый вызов живёт в помощнике рядом, а зарегистрированный обработчик
 * файл в память читает. Ловит подмену «тело обработчика → весь файл»: при
 * возврате всего исходника обязательный вызов находится в помощнике и сторож
 * ложно зеленеет (блокер проверки `0ba37e4d`).
 */
const HELPER_ONLY_STREAM_FIXTURE = [
  'const readStream = (file) => createReadStream(file.filePath);',
  'const streamFile = async (req, reply) => {',
  '  return reply.send(readFileSync(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const MISSING_HANDLER_FIXTURE = [
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const MISSING_ROUTE_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return reply.send(createReadStream(file.filePath));',
  '};',
].join('\n');

const PIPELINE_CLEAN_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return pipeline(createReadStream(file.filePath), reply.raw);',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

const PIPELINE_REQUIRED_FIXTURE = [
  'const streamFile = async (req, reply) => {',
  '  return reply.send(createReadStream(file.filePath));',
  '};',
  "app.get('/files/:id/raw', { preHandler: [auth] }, streamFile);",
].join('\n');

/**
 * Снимок таблицы самопроверки. Линия строгая: снятый кейс и кейс вне линии —
 * красный (логика сторожа и её доказательства живут в одном файле).
 */
const SELF_CHECK_BASELINE = [
  'чисто: обработчик стримит файл, маршрут привязан к нему',
  'красный: в теле обработчика нет обязательного вызова',
  'красный: вызов упомянут только в строчном комментарии',
  'красный: вызов упомянут только в блочном комментарии',
  'чисто: обработчик объявлен функцией',
  'красный: маршрут зарегистрирован с другим обработчиком',
  'красный: в файле есть потоковый помощник, а обработчик файл не стримит',
  'красный: объявления обработчика нет',
  'красный: регистрации маршрута нет',
  'чисто: обработчик отдаёт файл через pipeline',
  'красный: требуется pipeline, а вызов только createReadStream',
];

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'чисто: обработчик стримит файл, маршрут привязан к нему',
    source: CLEAN_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 0,
  },
  {
    name: 'красный: в теле обработчика нет обязательного вызова',
    source: NO_CALL_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в строчном комментарии',
    source: COMMENT_ONLY_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'красный: вызов упомянут только в блочном комментарии',
    source: BLOCK_COMMENT_ONLY_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'чисто: обработчик объявлен функцией',
    source: FUNCTION_FORM_CLEAN_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 0,
  },
  {
    name: 'красный: маршрут зарегистрирован с другим обработчиком',
    source: OTHER_HANDLER_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'красный: в файле есть потоковый помощник, а обработчик файл не стримит',
    source: HELPER_ONLY_STREAM_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'красный: объявления обработчика нет',
    source: MISSING_HANDLER_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'красный: регистрации маршрута нет',
    source: MISSING_ROUTE_FIXTURE,
    entry: FIXTURE_ENTRY,
    violations: 1,
  },
  {
    name: 'чисто: обработчик отдаёт файл через pipeline',
    source: PIPELINE_CLEAN_FIXTURE,
    entry: { ...FIXTURE_ENTRY, require: 'pipeline' },
    violations: 0,
  },
  {
    name: 'красный: требуется pipeline, а вызов только createReadStream',
    source: PIPELINE_REQUIRED_FIXTURE,
    entry: { ...FIXTURE_ENTRY, require: 'pipeline' },
    violations: 1,
  },
];

describe('guard: файлы отдаются потоком, а не читаются целиком в память', () => {
  it('каждый маршрут выдачи файлов стримит файл в своём обработчике', () => {
    const violations: string[] = [];
    for (const entry of FILE_DELIVERY_ROUTES) {
      const src = fs.readFileSync(path.join(SERVER_SRC, entry.file), 'utf8');
      violations.push(...routeViolations(src, entry));
    }
    assert.deepEqual(
      violations,
      [],
      `маршруты выдачи файлов без потоковой отдачи в обработчике: ${violations.join('; ')}`,
    );
  });

  it('реестр маршрутов не пуст и не сокращён', () => {
    assert.deepEqual(registryLineViolations(FILE_DELIVERY_ROUTES_LINE, FILE_DELIVERY_ROUTES), []);
    // Пустая линия и снятая запись — красный.
    assert.notDeepEqual(registryLineViolations([], FILE_DELIVERY_ROUTES), []);
    assert.deepEqual(
      registryLineViolations(
        [...FILE_DELIVERY_ROUTES_LINE, 'GET /files/:id/raw'],
        FILE_DELIVERY_ROUTES,
      ),
      ['GET /files/:id/raw: строка реестра снята'],
    );
  });

  it('самопроверка: сторож краснит и чистит на фикстурах', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const found = routeViolations(testCase.source, testCase.entry);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
    assert.deepEqual(
      caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES),
      [],
    );
    // Пустая линия, снятый и лишний кейс — красный.
    assert.notDeepEqual(caseLineViolations('SELF_CHECK_BASELINE', [], SELF_CHECK_CASES), []);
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

describe('guard: доменный контракт raw-выдачи не несёт тело файла', () => {
  it('AttachmentRawFile не несёт буфер целиком', () => {
    const src = fs.readFileSync(path.join(SERVER_SRC, 'domain', 'attachment-service.ts'), 'utf8');
    const start = src.indexOf('export interface AttachmentRawFile');
    assert.notEqual(start, -1, 'AttachmentRawFile не найден');
    const block = src.slice(start, src.indexOf('}', start));
    assert.match(block, /filePath\s*:\s*string/, 'AttachmentRawFile должен нести filePath');
    assert.doesNotMatch(
      block,
      /body\s*:\s*Buffer/,
      'AttachmentRawFile.body: Buffer вернулся — файл снова буферизуется',
    );
  });
});

describe('guard: текст вложения читается ограниченным префиксом, а не целиком', () => {
  it('getAttachmentContent не читает файл целиком ради обрезки (0dbe5d72)', () => {
    const src = fs.readFileSync(path.join(SERVER_SRC, 'domain', 'attachment-service.ts'), 'utf8');
    const start = src.indexOf('export function getAttachmentContent');
    assert.notEqual(start, -1, 'getAttachmentContent не найден');
    const block = src.slice(start, src.indexOf('\n}', start));
    assert.doesNotMatch(
      block,
      /readFileSync\s*\(/,
      'текст вложения снова читается целиком (readFileSync) — нужен ограниченный префикс',
    );
    assert.match(
      block,
      /readUtf8Prefix\s*\(/,
      'ожидается ограниченное чтение префикса (readUtf8Prefix) вместо чтения всего файла',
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
const SELF_SOURCE_SKELETON_HASH = 'ab25499e4f49b19c';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'каждый маршрут выдачи файлов стримит файл в своём обработчике', hash: 'a42b16cea900bbfd' },
  { name: 'реестр маршрутов не пуст и не сокращён', hash: 'fea4935288bc91f3' },
  { name: 'самопроверка: сторож краснит и чистит на фикстурах', hash: 'e76358d8eac48314' },
  { name: 'AttachmentRawFile не несёт буфер целиком', hash: '0a777cd0eca80ae1' },
  { name: 'getAttachmentContent не читает файл целиком ради обрезки (0dbe5d72)', hash: '8cbf30c369fad5a1' },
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
