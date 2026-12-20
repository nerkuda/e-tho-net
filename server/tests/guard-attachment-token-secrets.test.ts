/**
 * Сторож секретов токена действия (0.17.2, задача 0ba37e4d; требование
 * 0ed20f4e, ADR f11571a2).
 *
 * Правило: значение токена (`etn_at_…`) и ключ API не попадают ни в журнал
 * приложения, ни в `audit_log`, ни в тело ошибки. Значение в готовой команде
 * MCP — штатный канал доставки: сторож его не запрещает и не сканирует текст
 * команды, только журнал, аудит и ошибку.
 *
 * Два слоя доказательства:
 *   1. статический — аргументы вызовов логгера и `insertAuditLog` в исходниках
 *      токен-модуля не содержат запрещённых выражений;
 *   2. рабочий — выпуск, применение и отказ с перехватывающим логгером: ни одна
 *      строка журнала, строка `audit_log` или тело `EtnError` не содержат
 *      значения токена и ключа API.
 *
 * Граница сторожа: статический слой смотрит только файлы токен-модуля (список
 * `SECRET_SOURCE_FILES`); общий `auth-middleware` не сканируется — он знает
 * только префикс токена и значение не получает. При разборе аргументов
 * комментарии и содержимое строковых/шаблонных литералов отбрасываются;
 * регулярные литералы с кавычками не разворачиваются. Рабочий слой покрывает
 * сервис токена; REST-маршруты проверяются `routes-attachment-token.test.ts`.
 *
 * Самопроверка (стандарт сторожевых тестов f36a5207): чистые функции,
 * фикстурные кейсы «чисто/красно», строгие линии реестров и кейсов.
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
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import pino from 'pino';

import { BASE_LAYER_ID, EtnError, type Attachment } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createAttachmentFileResult } from '../src/domain/attachment-service.js';
import {
  hashAttachmentToken,
  issueAttachmentToken,
  verifyAndConsumeAttachmentToken,
  type AttachmentTokenServiceDeps,
} from '../src/domain/attachment-token-service.js';
import type { Logger } from '../src/logger.js';
import {
  buildRestContext,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const SERVER_SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

/**
 * Исходники токен-модуля, в которых проверяются аргументы логгера и аудита.
 * Пополнять при вынесении работы с токеном в новый файл.
 */
const SECRET_SOURCE_FILES = ['domain/attachment-token-service.ts', 'auth/attachment-token.ts'];

/** Снимок реестра файлов: пустая линия и снятая запись — красный. */
const SECRET_SOURCE_FILES_LINE = ['domain/attachment-token-service.ts', 'auth/attachment-token.ts'];

/** Запрещённое выражение в аргументах логгера/аудита. */
interface SecretPattern {
  /** Устойчивый ключ строки реестра. */
  key: string;
  /** Что именно утекает (для сообщения сторожа). */
  secret: string;
  pattern: RegExp;
}

/**
 * Выражения, которых не должно быть в аргументах логгера и `insertAuditLog`:
 * значение токена и ключ API. Идентифицировать токен в журнале разрешено
 * только через `token_id`.
 */
const FORBIDDEN_PAYLOAD_PATTERNS: readonly SecretPattern[] = [
  { key: 'rawToken', secret: 'значение токена', pattern: /\brawToken\b/ },
  { key: 'token', secret: 'значение токена', pattern: /\btoken\b/ },
  { key: 'raw_token', secret: 'значение токена', pattern: /\braw_token\b/ },
  { key: 'token_hash', secret: 'хэш токена (достаточно token_id)', pattern: /\btoken_hash\b/ },
  { key: 'apiKey', secret: 'ключ API', pattern: /\bapiKey\b/ },
  { key: 'api_key', secret: 'ключ API', pattern: /\bapi_key\b/ },
  { key: 'key_hash', secret: 'хэш ключа API', pattern: /\bkey_hash\b/ },
  { key: 'plaintext', secret: 'значение ключа API', pattern: /\bplaintext\b/ },
  { key: 'authorization', secret: 'заголовок Authorization', pattern: /\bauthorization\b/i },
  { key: 'headers', secret: 'заголовки запроса', pattern: /\bheaders\b/ },
];

/** Снимок реестра выражений: пустая линия и снятая запись — красный. */
const FORBIDDEN_PAYLOAD_PATTERNS_LINE = [
  'rawToken',
  'token',
  'raw_token',
  'token_hash',
  'apiKey',
  'api_key',
  'key_hash',
  'plaintext',
  'authorization',
  'headers',
];

/** Убрать комментарии (строчные и блочные). */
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

/** Заменить содержимое строковых/шаблонных литералов кавычками (код остаётся). */
function stripStringLiterals(source: string): string {
  let out = '';
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === "'" || ch === '"' || ch === '`') {
      const end = skipString(source, i);
      out += ch + ch;
      i = end;
      continue;
    }
    out += ch;
  }
  return out;
}

const CLOSERS: Readonly<Record<string, string>> = { '(': ')', '[': ']', '{': '}' };

/** Найти закрывающую скобку для открывающей в `openIndex` либо `-1`. */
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

/** Вызовы, чьи аргументы не должны нести секретов: логгер и `insertAuditLog`. */
const PAYLOAD_CALL =
  /\b(?:logger|log)(?:\?\.|\.)(?:info|warn|error|debug|trace)\s*\(|\binsertAuditLog\s*\(/g;

/** Аргументы всех вызовов логгера и `insertAuditLog` (код без строк и комментариев). */
function payloadTexts(source: string): string[] {
  const clean = stripStringLiterals(stripComments(source));
  const texts: string[] = [];
  for (const match of clean.matchAll(PAYLOAD_CALL)) {
    const openParen = match.index + match[0].length - 1;
    const closeParen = matchDelimiter(clean, openParen);
    if (closeParen === -1) continue;
    texts.push(clean.slice(openParen + 1, closeParen));
  }
  return texts;
}

/**
 * Нарушения в исходнике: в аргументах логгера/аудита встретилось запрещённое
 * выражение. Один вызов — не больше одной записи на выражение.
 */
function secretViolations(source: string, patterns: readonly SecretPattern[]): string[] {
  const violations: string[] = [];
  for (const text of payloadTexts(source)) {
    for (const { key, secret, pattern } of patterns) {
      if (pattern.test(text)) {
        violations.push(`аргументы логгера/аудита содержат ${secret} (${key})`);
      }
    }
  }
  return violations;
}

/** Линия реестра: пустая линия и снятая запись — красный. */
function registryLineViolations(
  lineName: string,
  line: readonly string[],
  keys: readonly string[],
): string[] {
  if (line.length === 0) {
    return [`линия ${lineName} пуста — реестр не сокращается до нуля`];
  }
  const known = new Set(keys);
  return line.filter((key) => !known.has(key)).map((key) => `${key}: строка линии ${lineName} снята`);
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

/** Поиск утечки в наборе строк: что и где найдено. */
function leakedSecrets(
  haystacks: ReadonlyArray<{ label: string; text: string }>,
  secrets: readonly string[],
): string[] {
  const found: string[] = [];
  for (const { label, text } of haystacks) {
    for (const secret of secrets) {
      if (secret !== '' && text.includes(secret)) {
        found.push(`${label}: содержит ${secret.slice(0, 12)}…`);
      }
    }
  }
  return found;
}

/** Один фикстурный кейс статического слоя. */
interface SelfCheckCase {
  name: string;
  source: string;
  violations: number;
}

const CLEAN_FIXTURE = [
  'const logger = makeLogger();',
  'export function issue() {',
  '  const token = generateAttachmentToken();',
  '  logger.info({ token_id: id, action: input.action }, "attachment token issued");',
  '  systemDb.insertAuditLog({',
  '    category: "auth",',
  '    action: "attachment_token.issued",',
  '    details: { token_id: id, network_id: networkId },',
  '  });',
  '  return token;',
  '}',
].join('\n');

const LOGGER_TOKEN_FIXTURE = [
  'export function issue() {',
  '  const token = generateAttachmentToken();',
  '  logger.info({ token }, "attachment token issued");',
  '  return token;',
  '}',
].join('\n');

const AUDIT_RAW_TOKEN_FIXTURE = [
  'export function verify(rawToken) {',
  '  systemDb.insertAuditLog({ category: "auth", action: "x", details: { rawToken } });',
  '}',
].join('\n');

const AUDIT_TOKEN_HASH_FIXTURE = [
  'export function verify(hash) {',
  '  systemDb.insertAuditLog({ category: "auth", action: "x", details: { token_hash: hash } });',
  '}',
].join('\n');

const LOGGER_HEADERS_FIXTURE = [
  'export function guard(req) {',
  '  logger.warn({ headers: req.headers }, "request rejected");',
  '}',
].join('\n');

const COMMENT_MENTION_FIXTURE = [
  'export function issue() {',
  '  logger.info({ token_id: id /* token */ }, "attachment token issued");',
  '}',
].join('\n');

const STRING_MENTION_FIXTURE = [
  'export function issue() {',
  '  logger.info({ token_id: id, note: "token" }, "attachment token issued");',
  '}',
].join('\n');

/**
 * Снимок таблицы самопроверки. Линия строгая: снятый кейс и кейс вне линии —
 * красный (логика сторожа и её доказательства живут в одном файле).
 */
const SELF_CHECK_BASELINE = [
  'чисто: в аргументах только token_id',
  'красный: в журнал пишется значение токена',
  'красный: в аудит пишется значение токена',
  'красный: в аудит пишется хэш токена',
  'красный: в журнал пишутся заголовки запроса',
  'чисто: упоминание в комментарии не считается',
  'чисто: упоминание в строке не считается',
];

const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  { name: 'чисто: в аргументах только token_id', source: CLEAN_FIXTURE, violations: 0 },
  { name: 'красный: в журнал пишется значение токена', source: LOGGER_TOKEN_FIXTURE, violations: 1 },
  { name: 'красный: в аудит пишется значение токена', source: AUDIT_RAW_TOKEN_FIXTURE, violations: 1 },
  { name: 'красный: в аудит пишется хэш токена', source: AUDIT_TOKEN_HASH_FIXTURE, violations: 1 },
  {
    name: 'красный: в журнал пишутся заголовки запроса',
    source: LOGGER_HEADERS_FIXTURE,
    violations: 1,
  },
  {
    name: 'чисто: упоминание в комментарии не считается',
    source: COMMENT_MENTION_FIXTURE,
    violations: 0,
  },
  {
    name: 'чисто: упоминание в строке не считается',
    source: STRING_MENTION_FIXTURE,
    violations: 0,
  },
];

/** Перехватывающий логгер: строки pino складываются в массив. */
function capturingLogger(): { logger: Logger; lines: string[] } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer | string, _encoding, callback) {
      lines.push(String(chunk));
      callback();
    },
  });
  return { logger: pino({ level: 'info' }, stream), lines };
}

describe('guard: секреты токена действия не попадают в журнал, аудит и ошибку', () => {
  it('аргументы логгера и insertAuditLog в токен-модуле не несут значения токена и ключа', () => {
    const violations: string[] = [];
    for (const file of SECRET_SOURCE_FILES) {
      const src = fs.readFileSync(path.join(SERVER_SRC, file), 'utf8');
      violations.push(...secretViolations(src, FORBIDDEN_PAYLOAD_PATTERNS).map((v) => `${file}: ${v}`));
    }
    assert.deepEqual(violations, [], violations.join('; '));
  });

  it('реестры файлов и выражений не пусты и не сокращены', () => {
    assert.deepEqual(
      registryLineViolations('SECRET_SOURCE_FILES', SECRET_SOURCE_FILES_LINE, SECRET_SOURCE_FILES),
      [],
    );
    assert.deepEqual(
      registryLineViolations(
        'FORBIDDEN_PAYLOAD_PATTERNS',
        FORBIDDEN_PAYLOAD_PATTERNS_LINE,
        FORBIDDEN_PAYLOAD_PATTERNS.map((entry) => entry.key),
      ),
      [],
    );
    // Пустая линия и снятая запись — красный.
    assert.notDeepEqual(
      registryLineViolations('SECRET_SOURCE_FILES', [], SECRET_SOURCE_FILES),
      [],
    );
    assert.deepEqual(
      registryLineViolations(
        'SECRET_SOURCE_FILES',
        [...SECRET_SOURCE_FILES_LINE, 'domain/ghost.ts'],
        SECRET_SOURCE_FILES,
      ),
      ['domain/ghost.ts: строка линии SECRET_SOURCE_FILES снята'],
    );
  });

  it('самопроверка: сторож краснит и чистит на фикстурах', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const found = secretViolations(testCase.source, FORBIDDEN_PAYLOAD_PATTERNS);
      assert.equal(
        found.length,
        testCase.violations,
        `${testCase.name}: ожидалось нарушений ${testCase.violations}, получено ${JSON.stringify(found)}`,
      );
    }
    // Поиск утечки различает чисто/грязно.
    assert.deepEqual(leakedSecrets([{ label: 'log', text: 'token_id=abc' }], ['etn_at_x']), []);
    assert.deepEqual(leakedSecrets([{ label: 'log', text: 'etn_at_x' }], ['etn_at_x']), [
      'log: содержит etn_at_x…',
    ]);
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

describe(
  'guard: рабочий поток токена не пишет секреты в журнал и аудит',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;

    before(async () => {
      ctx = await buildRestContext();
    });

    after(async () => {
      await closeRestContext(ctx);
    });

    /** Серверная копия файла, принадлежащая HOME-мысли сети. */
    function storedFile(): Attachment {
      const { attachment } = createAttachmentFileResult(
        ctx.ndb,
        'thought',
        ctx.homeId,
        {
          title: 'secrets.txt',
          mime_type: 'text/plain',
          data_base64: Buffer.from('guard payload').toString('base64'),
        },
        ctx.adminId,
      );
      return attachment;
    }

    /** Строки аудита токена, накопленные тестом (details — уже объект). */
    function tokenAuditText(): string {
      const rows = ctx.sys.queryAudit({ category: 'auth', limit: 500 });
      return JSON.stringify(rows.filter((row) => row.action.startsWith('attachment_token.')));
    }

    it('выпуск, применение и отказ не несут значения токена и ключа API', () => {
      const attachment = storedFile();
      const plainKey = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: ctx.adminId,
        label: null,
        keyHash: hashApiKey(plainKey.key),
        keyPrefix: plainKey.keyPrefix,
        readOnly: false,
      });
      const plainKeyId = ctx.sys.listApiKeysByUser(ctx.adminId).at(-1)!.id;

      const { logger, lines } = capturingLogger();
      const deps: AttachmentTokenServiceDeps = {
        systemDb: ctx.sys,
        dataDir: ctx.dataDir,
        logger,
      };
      const issued = issueAttachmentToken(deps, {
        action: 'download',
        networkId: ctx.networkId,
        userId: ctx.adminId,
        keyId: plainKeyId,
        layerId: BASE_LAYER_ID,
        attachmentId: attachment.id,
      });
      const record = verifyAndConsumeAttachmentToken(deps, issued.token, {
        action: 'download',
        networkId: ctx.networkId,
        attachmentId: attachment.id,
      });
      assert.equal(record.usesLeft, 2);

      // Отказ по несуществующему токену: тело ошибки тоже не должно нести значение.
      const unknownToken = `${'etn_at_'}${'A'.repeat(43)}`;
      let refusal: EtnError | null = null;
      try {
        verifyAndConsumeAttachmentToken(deps, unknownToken, {
          action: 'download',
          networkId: ctx.networkId,
          attachmentId: attachment.id,
        });
      } catch (err) {
        assert.ok(err instanceof EtnError, `ожидался EtnError, получено: ${String(err)}`);
        refusal = err;
      }
      assert.ok(refusal !== null, 'отказ по неизвестному токену не сработал');

      // Утечка проверяется по живым строкам: иначе отсутствие вакуумно.
      assert.ok(lines.length > 0, 'перехватывающий логгер не получил строк');
      const auditText = tokenAuditText();
      assert.ok(auditText.includes('attachment_token.issued'), 'аудит выпуска не найден');
      assert.ok(auditText.includes('attachment_token.used'), 'аудит применения не найден');
      assert.ok(auditText.includes('attachment_token.rejected'), 'аудит отказа не найден');

      assert.deepEqual(
        leakedSecrets(
          [
            { label: 'журнал', text: lines.join('\n') },
            { label: 'audit_log', text: auditText },
            {
              label: 'ошибка отказа',
              text: `${refusal.message} ${JSON.stringify(refusal.details ?? null)}`,
            },
          ],
          [issued.token, issued.token.slice('etn_at_'.length), plainKey.key],
        ),
        [],
      );

      // Строка БД хранит только SHA-256: значение не записалось ни в одну колонку.
      const row = ctx.sys.findAttachmentActionTokenByHash(hashAttachmentToken(issued.token));
      assert.ok(row !== null, 'строка токена не найдена');
      assert.deepEqual(
        Object.entries(row)
          .filter(([, value]) => typeof value === 'string' && value.includes(issued.token))
          .map(([column]) => column),
        [],
      );
    });
  },
);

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
const SELF_SOURCE_SKELETON_HASH = 'd38e1e6e5b8f3ea2';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'аргументы логгера и insertAuditLog в токен-модуле не несут значения токена и ключа', hash: 'f8560775c535e81e' },
  { name: 'реестры файлов и выражений не пусты и не сокращены', hash: 'b41a0fff26a5d7f8' },
  { name: 'самопроверка: сторож краснит и чистит на фикстурах', hash: '32add6ca24f4b1fb' },
  { name: 'выпуск, применение и отказ не несут значения токена и ключа API', hash: 'b506c85e1f80a946' },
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
