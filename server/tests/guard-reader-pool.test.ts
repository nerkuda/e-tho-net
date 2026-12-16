/**
 * Сторож reader-пула (задача d20edd33, этап 2 тех.проекта e29c0f00; ADR
 * bec191e6, требование 8e2fda79).
 *
 * Запрет, который можно нарушить кодом, действует только вместе со сторожем
 * (AGENTS.md §2 п.5): воркер пула — ЧИТАТЕЛЬ. Второй писатель запрещён, а
 * `openNetworkDb` при первом открытии применяет миграции и чистит
 * `object_locks` — то есть пишет. Поэтому сторож краснеет на:
 *
 *   1. записывающем SQL (INSERT/UPDATE/DELETE/DROP/ALTER) в файлах пула;
 *   2. вызове `openNetworkDb(` в воркере (своё соединение он открывает сам,
 *      `readonly: true`, с профилем прагм);
 *   3. оркестрации записи (`runWrite`/`emitDomainEvent`) в пуле и воркере.
 *
 * Дополнительно (позитивная проверка) тест требует, чтобы соединение воркера
 * открывалось `readonly: true` и получало единый профиль прагм — иначе
 * «читатель» однажды превратится в второго писателя тихо.
 *
 * Проверки идут по коду без комментариев (`stripComments`): упомянутый в
 * пояснении `DELETE /networks/:id` — не запись, а объяснение, и краснить
 * сторожа не должен (замечание приёмки 0178253c, задача bdd17318).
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
} from './guard-helpers.js';

const SERVER_SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
const WORKER_FILE = 'db/reader-worker.ts';
const POOL_FILE = 'db/reader-pool.ts';

/** Файл — один из файлов reader-пула. */
const inReaderPool = (rel: string): boolean => rel === WORKER_FILE || rel === POOL_FILE;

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
 * (уходит в журнал) или ветка доменной ошибки `if (err instanceof EtnError)`.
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
 * мутации `String(err)` в пуле и в плоском ответе воркера обязаны краснить.
 */
const INTERNAL_TEXT_RULES: GuardRule[] = [
  {
    name: 'no-internal-error-text-in-internal-message',
    description:
      'Сообщение INTERNAL не несёт текст внутренней ошибки (`err.message` / `String(err)` / ' +
      '`internal_error`): на провод уходит общий текст, текст ошибки — в журнал (ошибка 9cf5a6b9).',
    filePattern:
      /new EtnError\(\s*'INTERNAL'\s*,[^;]*?(?:String\(\s*err\b|err\.message\b|err\s+instanceof\s+Error|internal_error)/,
    include: inReaderPool,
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

describe('guard: reader-пул не пишет и не запускает миграции', () => {
  it('в файлах пула нет записывающего SQL', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'no-write-sql-in-reader-pool',
        description:
          'В `db/reader-worker.ts` и `db/reader-pool.ts` запрещён записывающий ' +
          'SQL: пул — читатель, второй писатель запрещён ADR bec191e6.',
        pattern: /['"`][^'"`]*(?:INSERT|UPDATE|DELETE|DROP|ALTER)[^'"`]*['"`]/i,
        filePattern: /['"`][^'"`]*(?:INSERT|UPDATE|DELETE|DROP|ALTER)[^'"`]*['"`]/i,
        include: inReaderPool,
        // Комментарии не сканируются: пояснение с примером запроса — не запись.
        stripComments: true,
      },
    ]);
  });

  it('воркер не открывает сеть через openNetworkDb и не пишет через обёртку', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'worker-does-not-open-network-db',
        description:
          'Воркер открывает своё READ-ONLY соединение сам; `openNetworkDb` ' +
          'применяет миграции и чистит object_locks — это запись.',
        pattern: /openNetworkDb\(/,
        include: (rel) => rel === WORKER_FILE,
        stripComments: true,
      },
      {
        name: 'no-write-orchestration-in-reader-pool',
        description:
          'Пул и воркер не оркеструют запись: `runWrite`/`emitDomainEvent` ' +
          'живут только в домене записи, а не на пути чтения.',
        pattern: /(runWrite|emitDomainEvent)\(/,
        include: inReaderPool,
        stripComments: true,
      },
    ]);
  });

  it('соединение воркера открывается read-only и с единым профилем прагм', () => {
    const source = fs.readFileSync(path.join(SERVER_SRC_ROOT, WORKER_FILE), 'utf8');
    assert.match(source, /readonly:\s*true/, 'воркер обязан открывать data.db read-only');
    assert.match(source, /applyConnectionPragmas\(/, 'воркер переиспользует единый профиль прагм');
    // Паритет SQL-функций с главным соединением (ошибка 883267ea): соединение
    // воркера обязано получать тот же набор функций, что и главный поток, —
    // иначе comment-scope keyword-поиск падает «no such function: unicode_lower».
    assert.match(
      source,
      /registerQueryFunctions\(/,
      'воркер регистрирует те же SQL-функции, что и главное соединение',
    );
  });

  it('текст внутренней ошибки не попадает в сообщение на проводе (9cf5a6b9)', () => {
    // Неожиданный сбой чтения (не-EtnError) — это INTERNAL: клиент получает
    // общий текст каталога кодов, а текст ошибки (SQL, имена слоёв, стек)
    // пишется только в журнал (пул логирует `internal_error` воркера). Падение
    // воркера поведением не воспроизвести, поэтому правило держит сторож по
    // исходникам.
    assertGuardClean(SERVER_SRC_ROOT, INTERNAL_TEXT_RULES);
  });

  it('сторож краснеет на дофиксовых мутациях (самопроверка 9cf5a6b9)', () => {
    // Мутации, которые снимала приёмка: сообщение пула с `String(err)` и
    // плоский ответ воркера с `String(err)`/тернарником от `err.message`.
    const mutations = [
      {
        file: POOL_FILE,
        from: "err instanceof EtnError ? err : new EtnError('INTERNAL', 'Internal server error'),",
        to: "err instanceof EtnError ? err : new EtnError('INTERNAL', String(err)),",
      },
      {
        file: WORKER_FILE,
        from: "error: { code, message: 'Internal server error' },",
        to: 'error: { code, message: String(err) },',
      },
      {
        file: WORKER_FILE,
        from: "error: { code, message: 'Internal server error' },",
        to: 'error: { code, message: err instanceof Error ? err.message : String(err) },',
      },
    ] as const;
    for (const mutation of mutations) {
      const violations = scanMutation(mutation);
      assert.ok(
        violations.length > 0,
        `сторож не поймал мутацию «${mutation.to}» в ${mutation.file}`,
      );
    }
  });
});
