/**
 * Сторож правила «грамматика код-разметки — только в `@etn/markdown`
 * (карточка `5b192126`, docstring `codeRanges`)», AGENTS.md §2.5, ошибка
 * `780e5614` (блокеры Б1/Б2 проверки): потребители не заводят собственных
 * регэкспов код-спанов/фенсов.
 *
 * Правило. Диапазоны литерального кода (фенсы, отступные блоки, код-спаны)
 * отдаёт `codeRanges` пакета — из того же разбора единого рендерера, что и
 * HTML. Свой регэксп ограды (` ``` `, `~~~`, `` `{3,} ``) или парного бэктика
 * в клиенте/сервере/`shared` повторяет грамматику по-своему и снова спрячет
 * настоящую ссылку либо съест хвост после блока. Определение `codeRanges` вне
 * пакета запрещено отдельным правилом.
 *
 * Сторож краснеет на:
 *   1. регэксп-литерал с сигнатурой код-разметки в контексте кода;
 *   2. `new RegExp('…')` с той же сигнатурой;
 *   3. собственную функцию/константу `codeRanges` вне `markdown/`.
 *
 * Проза в строках (документация MCP с `…` и `/` внутри текста) нарушением не
 * считается: регэксп ищется только после `= ( , : return replace( match(` и
 * т.п. Строки-комментарии вырезаются (`stripComments`).
 *
 * Белый список — фактический долг на момент круга, только эти два места и
 * ровно по одному совпадению; он обязан сокращаться: редакторские хелперы
 * работают построчно (заголовок новой мысли, чипы дат), а не сканируют сырой
 * markdown экспорта. Новое место в список не прячется.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  collectViolations,
  formatViolations,
  type GuardRule,
  type GuardScanOptions,
} from './guard-helpers.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '..', '..');
const SRC_PREFIXES = ['client/src/', 'server/src/', 'shared/src/', 'markdown/src/'];
const inSrc = (rel: string): boolean => SRC_PREFIXES.some((p) => rel.startsWith(p));
const inMarkdownPackage = (rel: string): boolean => rel.startsWith('markdown/');

/** Бэктик и тильда — собираются из кодов, чтобы шаблоны файла читались. */
const TICK = String.fromCharCode(96);
const TILDE = '~';

/** Сигнатура ограды или парного код-спана в теле регэкспа. */
const SIGNATURE =
  `(?:${TICK.repeat(3)}|${TILDE.repeat(3)}|${TICK}\\{3|${TILDE}\\{3|` +
  `${TICK}[^${TICK}\\n]{0,80}${TICK})`;

/** Регэксп-литерал начинается в контексте кода, а не в прозе строки. */
const REGEX_CONTEXT =
  `(?:^|[=(,:]|\\breturn\\s+|\\breplace(?:All)?\\s*\\(|\\bmatch\\s*\\(|` +
  `\\btest\\s*\\(|exec\\s*\\()\\s*`;

/** Тело регэксп-литерала: экранированные пары и любые символы, кроме `/`. */
const REGEX_BODY = `(?:\\\\.|[^/\\n])*`;

/** Строка — только комментарий: проза в ней не грамматика кода. */
function commentOnly(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

const RULE_CODE_MARKUP_REGEX: GuardRule = {
  name: 'code-markup-regex-outside-package',
  description:
    'свой регэксп код-разметки (```/~~~, `{3,}, парный бэктик) вне @etn/markdown: диапазоны кода даёт codeRanges',
  pattern: new RegExp(`${REGEX_CONTEXT}\\/${REGEX_BODY}${SIGNATURE}${REGEX_BODY}\\/[a-z]*`),
  include: inSrc,
  allow: (rel, line) => inMarkdownPackage(rel) || commentOnly(line),
};

const RULE_CODE_MARKUP_REGEXP_STRING: GuardRule = {
  name: 'code-markup-regexp-string-outside-package',
  description:
    "свой new RegExp('…') с сигнатурой код-разметки вне @etn/markdown: диапазоны кода даёт codeRanges",
  pattern: new RegExp(`\\bnew\\s+RegExp\\(\\s*['"][^'"\\n]*${SIGNATURE}`),
  include: inSrc,
  allow: (rel, line) => inMarkdownPackage(rel) || commentOnly(line),
};

const RULE_OWN_CODE_RANGES: GuardRule = {
  name: 'own-code-ranges-outside-package',
  description:
    'собственное определение codeRanges вне @etn/markdown: разбор код-разметки живёт только в пакете',
  pattern: /(?:\bfunction\s+codeRanges\b|\b(?:const|let|var)\s+codeRanges\s*[=:])/,
  include: inSrc,
  allow: (rel, line) => inMarkdownPackage(rel) || commentOnly(line),
};

const RULES = [RULE_CODE_MARKUP_REGEX, RULE_CODE_MARKUP_REGEXP_STRING, RULE_OWN_CODE_RANGES];

/** Фактический долг: файл → точное число совпадений (новое сюда не добавлять). */
const KNOWN_SITES: Readonly<Record<string, number>> = {
  // Построчный хелпер заголовка новой мысли: строка-ограда не имя.
  'client/src/renderer/editor/comment-thought-create.ts': 1,
  // Построчный трекер ограды для чипов дат в редакторе.
  'client/src/renderer/editor/date-chip-menu.ts': 1,
};

const SCAN_OPTIONS: GuardScanOptions = {
  exclude: ['client/tests', 'server/tests', 'markdown/tests', 'docs', '.tmp', 'tmp', '.zcode', '.github'],
};

describe('сторож: грамматика код-разметки — только в @etn/markdown (5b192126)', () => {
  it('потребители не заводят собственных диапазонов кода', () => {
    const found = collectViolations(REPO_ROOT, RULES, SCAN_OPTIONS);
    const unexpected = found.filter((v) => KNOWN_SITES[v.file] === undefined);
    assert.equal(
      unexpected.length,
      0,
      `своя грамматика код-разметки вне @etn/markdown — используй codeRanges:\n${formatViolations(unexpected)}\n` +
        'Правило: диапазоны литерального кода — только из пакета (5b192126).',
    );
    // Белый список не расширяется молча: число долговых мест закреплено.
    const knownCounts = new Map<string, number>();
    for (const v of found) {
      if (KNOWN_SITES[v.file] !== undefined) {
        knownCounts.set(v.file, (knownCounts.get(v.file) ?? 0) + 1);
      }
    }
    assert.deepEqual(Object.fromEntries(knownCounts), { ...KNOWN_SITES });
  });

  it('детектор краснеет на подсаженных нарушениях и молчит на прозе', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-code-ranges-'));
    // Подсаженный файл лежит на пути потребителя: правило `include` смотрит
    // на каталоги исходников, как и в боевом прогоне.
    const consumerDir = path.join(root, 'client', 'src', 'fixture');
    fs.mkdirSync(consumerDir, { recursive: true });
    try {
      fs.writeFileSync(
        path.join(consumerDir, 'violating.ts'),
        [
          `const FENCE_RE = /^(?:${TICK.repeat(3)}|${TILDE.repeat(3)})/;`,
          `const SPAN_RE = /${TICK}[^${TICK}]*${TICK}/;`,
          `const RE_STR = new RegExp('${TICK}{3,}');`,
          'function codeRanges(source: string) { return source; }',
          // Одиночный бэктик в символьном классе — не код-разметка.
          `const strip = line.replace(/[#*_>${TICK}[\\]]/g, '');`,
          // Проза в комментарии — не грамматика кода.
          `/** Обёртка строки ${TICK}row${TICK} и колонки ${TICK}col${TICK} (${TICK}a${TICK}/${TICK}b${TICK}). */`,
        ].join('\n'),
      );
      const found = collectViolations(root, RULES, { extensions: ['.ts'] });
      assert.deepEqual(
        found.map((v) => v.rule).sort(),
        [
          // Ограда и парный бэктик — две разные строки одного правила.
          'code-markup-regex-outside-package',
          'code-markup-regex-outside-package',
          'code-markup-regexp-string-outside-package',
          'own-code-ranges-outside-package',
        ].sort(),
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
