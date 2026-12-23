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
 *   3. собственную функцию/константу `codeRanges` вне `markdown/`;
 *   4. динамическую сборку той же сигнатуры из константы-тика/тильды или её
 *      кода: `TICK.repeat(3)`, `String.fromCharCode(96).repeat(3)`,
 *      ``'`'.repeat(3)``.
 *
 * Граница охвата. Это статический построчный сканер, а не анализ потока
 * данных: он не обещает поймать «любой регэксп». Закрыт канонический обход,
 * на котором сторож был обойдён (динамическая сборка
 * `new RegExp('^' + TICK.repeat(3))`): сигнатуру несут сами конструкции —
 * имя `*TICK*`/`*TILDE*`, коды 96/126 и литерал тика/тильды. Произвольная
 * маскировка (код символа вычислен под нейтральным именем, серия собрана
 * склейкой массива) построчному сканеру не видна — её закрывает ревью.
 * Правило 3 ищет точное имя `codeRanges`: обёртки `maskCodeRanges`/
 * `renderedCodeRanges` в потребителях легальны — они делегируют разбор
 * пакету, а не повторяют грамматику. Так же невидима пара тиков, завёрнутых
 * в одночленные символьные классы: тик-член класса не считается делимитером,
 * а такая запись грамматики — уже маскировка, её закрывает ревью.
 *
 * Проза в строках (документация MCP с `…` и `/` внутри текста) нарушением не
 * считается: регэксп ищется только после `= ( , : return replace( match(` и
 * т.п. Строки-комментарии вырезаются (`stripComments`).
 *
 * Тик-член символьного класса. В `` /[!#$%&'*+\-.^_`|~0-9A-Za-z]+/…/ `` обратная
 * кавычка — законный `tchar` RFC 9110 (строгий MIME-токен `MIME_TOKEN` в
 * `server/src/mcp/tools/ops.ts`), а не делимитер код-спана: сигнатуру дают
 * только тики ВНЕ классов. Поэтому класс-тики маскируются (`maskClassTicks`)
 * перед решением правила — ошибка 9f1c493b, ложное срабатывание на MIME-класс.
 * Ограда (три и более тика/тильды, `` `{3,} ``) маскировке не подлежит и
 * краснит в любой строке с код-контекстом, даже если рядом стоит MIME-класс.
 *
 * Белый список — фактический долг на момент круга: одно место и ровно одно
 * совпадение, и он обязан сокращаться. Чипы дат из долга вышли: границы
 * литерального кода там отдаёт `codeRanges` (ошибка `da79da69` — свой
 * построчный трекер ограды не видел фенс на строке списка и терял ссылки после
 * блока). Оставшееся место — построчный хелпер заголовка новой мысли: он решает
 * про ОДНУ строку ввода, а не сканирует сырой markdown. Новое место в список
 * не прячется.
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
  selfSourceAnchorSuite,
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

/**
 * Слова, после которых `/` открывает регэксп-литерал, а не деление, — та же
 * эвристика, что в {@link REGEX_CONTEXT} (там же `= ( , :` и начало строки).
 */
const REGEX_START_WORDS = new Set(['return', 'replace', 'replaceAll', 'match', 'test', 'exec']);

/** `/` в позиции `slash` открывает регэксп-литерал (контекст кода). */
function startsRegexLiteral(line: string, slash: number): boolean {
  let k = slash - 1;
  while (k >= 0 && /\s/.test(line[k]!)) k -= 1;
  if (k < 0) return true;
  if ('=(,:'.includes(line[k]!)) return true;
  let word = '';
  while (k >= 0 && /[A-Za-z]/.test(line[k]!)) {
    word = line[k]! + word;
    k -= 1;
  }
  return REGEX_START_WORDS.has(word);
}

/** Индекс закрывающего `/` литерала (учтены `\x` и `[...]`) или -1. */
function regexLiteralEnd(line: string, slash: number): number {
  let inClass = false;
  for (let j = slash + 1; j < line.length; j += 1) {
    const ch = line[j]!;
    if (ch === '\\') {
      j += 1;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) return j;
  }
  return -1;
}

/** Гасит тики-члены символьных классов в теле регэксп-источника `[start, end)`. */
function maskClassTicksInBody(chars: string[], line: string, start: number, end: number): void {
  let inClass = false;
  for (let j = start; j < end; j += 1) {
    const ch = line[j]!;
    if (ch === '\\') {
      j += 1;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === TICK && inClass) chars[j] = ' ';
  }
}

/** Начало строкового аргумента `new RegExp('…'` / `new RegExp("…"`. */
const REGEXP_STRING_OPEN = /\bnew\s+RegExp\(\s*(['"])/g;

/**
 * Строка, в которой тики-члены символьных классов заменены пробелами: тик в
 * классе — обычный литерал (`tchar` MIME-токена RFC 9110), а не делимитер
 * код-спана. Длина строки сохраняется, поэтому повторный прогон сигнатуры по
 * маске отвечает на вопрос «это настоящая код-разметка?». Регэксп-источники —
 * литералы `/…/` в контексте кода и строки `new RegExp('…')`; вне их (строки,
 * проза) тик остаётся тиком.
 */
function maskClassTicks(line: string): string {
  const chars = line.split('');
  let i = 0;
  while (i < line.length) {
    if (line[i] === '/' && startsRegexLiteral(line, i)) {
      const end = regexLiteralEnd(line, i);
      if (end !== -1) {
        maskClassTicksInBody(chars, line, i + 1, end);
        i = end + 1;
        continue;
      }
    }
    i += 1;
  }
  for (const match of line.matchAll(REGEXP_STRING_OPEN)) {
    const quote = match.index + match[0].length - 1;
    let end = line.length;
    for (let j = quote + 1; j < line.length; j += 1) {
      if (line[j] === '\\') {
        j += 1;
        continue;
      }
      if (line[j] === line[quote]) {
        end = j;
        break;
      }
    }
    maskClassTicksInBody(chars, line, quote + 1, end);
  }
  return chars.join('');
}

/**
 * Исключение правила: чужой пакет и проза не в счёт; совпадение сигнатуры
 * признаётся нарушением, только если оно переживает маскировку класс-тиков
 * (ошибка 9f1c493b).
 */
function allowCodeMarkup(pattern: RegExp) {
  return (relPath: string, line: string): boolean =>
    inMarkdownPackage(relPath) || commentOnly(line) || !pattern.test(maskClassTicks(line));
}

/** Регэксп-литерал код-разметки: предфильтр правила и повтор по маске классов. */
const CODE_MARKUP_LITERAL =
  new RegExp(`${REGEX_CONTEXT}\\/${REGEX_BODY}${SIGNATURE}${REGEX_BODY}\\/[a-z]*`);

/** `new RegExp('…')` с сигнатурой код-разметки. */
const CODE_MARKUP_REGEXP_STRING =
  new RegExp(`\\bnew\\s+RegExp\\(\\s*['"][^'"\\n]*${SIGNATURE}`);

const RULE_CODE_MARKUP_REGEX: GuardRule = {
  name: 'code-markup-regex-outside-package',
  description:
    'свой регэксп код-разметки (```/~~~, `{3,}, парный бэктик) вне @etn/markdown: диапазоны кода даёт codeRanges',
  pattern: CODE_MARKUP_LITERAL,
  include: inSrc,
  allow: allowCodeMarkup(CODE_MARKUP_LITERAL),
};

const RULE_CODE_MARKUP_REGEXP_STRING: GuardRule = {
  name: 'code-markup-regexp-string-outside-package',
  description:
    "свой new RegExp('…') с сигнатурой код-разметки вне @etn/markdown: диапазоны кода даёт codeRanges",
  pattern: CODE_MARKUP_REGEXP_STRING,
  include: inSrc,
  allow: allowCodeMarkup(CODE_MARKUP_REGEXP_STRING),
};

const RULE_OWN_CODE_RANGES: GuardRule = {
  name: 'own-code-ranges-outside-package',
  description:
    'собственное определение codeRanges вне @etn/markdown: разбор код-разметки живёт только в пакете',
  pattern: /(?:\bfunction\s+codeRanges\b|\b(?:const|let|var)\s+codeRanges\s*[=:])/,
  include: inSrc,
  allow: (rel, line) => inMarkdownPackage(rel) || commentOnly(line),
};

/**
 * Источник тика/тильды для динамической сборки: имя-константа (`TICK`, `TILDE`,
 * `OPEN_TICKS`), код символа (`String.fromCharCode(96|126)`) или char-литерал
 * (``'`'``/`'~'`). Дальше правило требует `.repeat(2)`/`.repeat(3)` — серия
 * ограды или парного бэктика собирается именно так.
 */
const TICKISH_SOURCE =
  `(?:[A-Za-z_$]*(?:[Tt][Ii][Cc][Kk]|[Tt][Ii][Ll][Dd][Ee])[A-Za-z0-9_$]*|` +
  `String\\.fromCharCode\\(\\s*(?:96|0x60|126|0x7e)\\s*\\)|` +
  `['"][${TICK}~]['"])`;

const RULE_DYNAMIC_FENCE: GuardRule = {
  name: 'code-markup-dynamic-fence-outside-package',
  description:
    'динамическая сборка ограды/тиков (TICK.repeat(3), String.fromCharCode(96).repeat(3)) вне @etn/markdown: диапазоны кода даёт codeRanges',
  pattern: new RegExp(`${TICKISH_SOURCE}\\s*\\.\\s*repeat\\(\\s*[23]\\s*\\)`),
  include: inSrc,
  allow: (rel, line) => inMarkdownPackage(rel) || commentOnly(line),
};

const RULES = [
  RULE_CODE_MARKUP_REGEX,
  RULE_CODE_MARKUP_REGEXP_STRING,
  RULE_OWN_CODE_RANGES,
  RULE_DYNAMIC_FENCE,
];

/** Фактический долг: файл → точное число совпадений (новое сюда не добавлять). */
const KNOWN_SITES: Readonly<Record<string, number>> = {
  // Построчный хелпер заголовка новой мысли: строка-ограда не имя.
  'client/src/renderer/editor/comment-thought-create.ts': 1,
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
          // Динамическая сборка той же сигнатуры: обход сторожа, на котором
          // он был обойдён (G6 проверки 780e5614).
          `const FENCE_DYN = new RegExp('^' + TICK.repeat(3));`,
          'const TICK_RUN = TICK.repeat(3);',
          'const TILDE_RUN = TILDE.repeat(2);',
          `const TICK_LITERAL_RUN = '${TICK}'.repeat(3);`,
          'const CHAR_RUN = String.fromCharCode(96).repeat(3);',
          // Маскировка класс-тиков не гасит остальные сигнатуры: MIME-подобный
          // класс в одной строке с настоящей оградой — по-прежнему нарушение.
          `const MIME_LIKE = /[a-z${TICK}|~]+/; const FENCE_AFTER_MIME = /${TICK.repeat(3)}/;`,
        ].join('\n'),
      );
      fs.writeFileSync(
        path.join(consumerDir, 'benign.ts'),
        [
          // Обратная кавычка — законный `tchar` RFC 9110: член символьного
          // класса, а не делимитер код-спана (MIME_TOKEN, ошибка 9f1c493b).
          `const MIME_TOKEN = /^[!#$%&'*+\\-.^_${TICK}|~0-9A-Za-z]+\\/[!#$%&'*+\\-.^_${TICK}|~0-9A-Za-z]+$/;`,
          `const MIME_ALT = new RegExp('^[a-z${TICK}|~]+/[a-z${TICK}|~]+$');`,
          // Одиночный бэктик в символьном классе — не код-разметка.
          `const strip = line.replace(/[#*_>${TICK}[\\]]/g, '');`,
          // Проза в комментарии — не грамматика кода.
          `/** Обёртка строки ${TICK}row${TICK} и колонки ${TICK}col${TICK} (${TICK}a${TICK}/${TICK}b${TICK}). */`,
        ].join('\n'),
      );
      const found = collectViolations(root, RULES, { extensions: ['.ts'] });
      // Кейс-негатив: MIME-подобный регекс не краснит ни литералом, ни строкой
      // `new RegExp('…')` — иначе сторож запрещал бы строгий MIME-токен.
      assert.deepEqual(
        found.filter((v) => v.file.endsWith('benign.ts')),
        [],
        'диапазон «тик-член символьного класса» принят за код-разметку (9f1c493b)',
      );
      assert.deepEqual(
        found.map((v) => v.rule).sort(),
        [
          // Ограда, парный бэктик и ограда рядом с MIME-классом — строки одного правила.
          'code-markup-regex-outside-package',
          'code-markup-regex-outside-package',
          'code-markup-regex-outside-package',
          'code-markup-regexp-string-outside-package',
          'own-code-ranges-outside-package',
          // Динамическая сборка: repeat(2|3) от тика/тильды/кода символа.
          'code-markup-dynamic-fence-outside-package',
          'code-markup-dynamic-fence-outside-package',
          'code-markup-dynamic-fence-outside-package',
          'code-markup-dynamic-fence-outside-package',
          'code-markup-dynamic-fence-outside-package',
        ].sort(),
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '9fd3bc96a8e421fd';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'потребители не заводят собственных диапазонов кода', hash: 'a59746132311519e' },
  { name: 'детектор краснеет на подсаженных нарушениях и молчит на прозе', hash: 'e6f4252b3bcc42df' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-markdown-code-ranges.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
