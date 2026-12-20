/**
 * Свежесть якорей самопроверки сторожей (ошибка 57f99f5d, круг 2).
 *
 * Проверяет, что объявленные в каждом стороже пакета
 * `SELF_SOURCE_SKELETON_HASH` и `SELF_SOURCE_ANCHORS` совпадают с текущим
 * текстом файла. Пересчёт — штатный генератор
 * `client/scripts/generate-guard-anchors.mjs`:
 *   npm run guard:anchors -- <client|server>
 * Проверка без записи — `npm run guard:anchors:check -- <client|server>`.
 *
 * Хеш-логика берётся только из `guard-helpers.ts` своего пакета — второй
 * реализации хеша нет. Сторож читает файлы своего каталога `tests`.
 *
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой. Файл размечен
 * и сам входит в `listAnchoredGuardFiles`, поэтому свежесть его якорей проверяет и
 * тест «якоря всех сторожей пакета соответствуют текущему тексту».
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
  collectSelfSourceItAnchors,
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
  type SelfSourceAnchor,
} from './guard-helpers.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SELF_FILE = fileURLToPath(import.meta.url);
/**
 * Не-guard тесты пакета, которым якорный блок обязателен (реестр полноты):
 * снятие блока у любого из них краснит полноту и свежесть, как у сторожей.
 */
const ANCHORED_NON_GUARD_TESTS = [
  'e0c0ef0c-dod-e-boundary.test.ts',
  'layer-resync-focus-patch-cache.test.ts',
];
// Маркеры якорного блока разведены конкатенацией: иначе `selfSourceSkeletonHash`
// и генератор находят их в этих литералах раньше настоящего блока.
const SKELETON_START = '/* self-source-anchors:' + 'start */';
const SKELETON_END = '/* self-source-anchors:' + 'end */';
const ANCHOR_BLOCK_MARKER_RE = /^\/\* self-source-anchors:start \*\/$/m;
const SKELETON_RE = /const SELF_SOURCE_SKELETON_HASH = '([^']*)';/;
// Литерал заголовка разведён конкатенацией: иначе `indexOf(ANCHORS_HEADER)` и
// `ANCHORS_BLOCK_RE` генератора находят его в этой строке раньше блока якорей.
const ANCHORS_HEADER =
  'const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = ' + '[';
const SKELETON_DECL = 'const SELF_SOURCE_SKELETON_HASH';
const ANCHOR_LINE_RE =
  /\{ name: (?:'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"), hash: '([^']*)' \},/g;

interface DeclaredAnchors {
  skeleton: string;
  anchors: SelfSourceAnchor[];
}

function unescapeAnchorName(text: string): string {
  return text.replace(/\\(.)/g, '$1');
}

/** Объявленные в тексте якоря либо `null`, если блок не найден. */
function parseDeclaredAnchors(source: string): DeclaredAnchors | null {
  const skeleton = SKELETON_RE.exec(source);
  const start = source.indexOf(ANCHORS_HEADER);
  const end = start >= 0 ? source.indexOf('\n];', start) : -1;
  if (!skeleton || end < 0) return null;
  const body = source.slice(start + ANCHORS_HEADER.length, end);
  const anchors: SelfSourceAnchor[] = [];
  for (const match of body.matchAll(ANCHOR_LINE_RE)) {
    anchors.push({
      name: unescapeAnchorName(match[1] ?? match[2] ?? ''),
      hash: match[3] ?? '',
    });
  }
  return { skeleton: skeleton[1] ?? '', anchors };
}

/** Нарушения свежести якорей по тексту файла (чистая функция для фикстур). */
function anchorFreshnessViolations(source: string): string[] {
  const declared = parseDeclaredAnchors(source);
  if (declared === null) {
    return ['якорь самопроверки: блок SELF_SOURCE_SKELETON_HASH/SELF_SOURCE_ANCHORS не найден'];
  }
  const violations: string[] = [];
  const skeleton = selfSourceSkeletonHash(source);
  if (declared.skeleton !== skeleton) {
    violations.push(
      `SELF_SOURCE_SKELETON_HASH устарел: объявлено ${declared.skeleton}, текущий текст ${skeleton}`,
    );
  }
  const actual = collectSelfSourceItAnchors(source);
  if (declared.anchors.length !== actual.length) {
    violations.push(`SELF_SOURCE_ANCHORS: объявлено ${declared.anchors.length} it, в файле ${actual.length}`);
  }
  const count = Math.max(declared.anchors.length, actual.length);
  for (let index = 0; index < count; index += 1) {
    const was = declared.anchors[index];
    const now = actual[index];
    if (!was && now) {
      violations.push(`${now.name}: it не внесён в SELF_SOURCE_ANCHORS`);
      continue;
    }
    if (was && !now) {
      violations.push(`${was.name}: строка SELF_SOURCE_ANCHORS без it`);
      continue;
    }
    if (!was || !now) continue;
    if (was.name !== now.name) {
      violations.push(`имя it разошлось: объявлено ${was.name}, в файле ${now.name}`);
    } else if (was.hash !== now.hash) {
      violations.push(`${was.name}: хеш it устарел — пересчитай якоря генератором`);
    }
  }
  return violations;
}

/** Файлы сторожей пакета с блоком якорей. */
function listAnchoredGuardFiles(): string[] {
  return fs
    .readdirSync(TESTS_DIR)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => path.join(TESTS_DIR, name))
    .filter((file) => ANCHOR_BLOCK_MARKER_RE.test(fs.readFileSync(file, 'utf8')))
    .sort();
}

/** Нарушения полноты: каждый guard-*.test.ts обязан иметь якорный блок (чистая функция). */
function missingAnchorBlockViolations(
  entries: readonly { name: string; source: string }[],
): string[] {
  if (entries.length === 0) return ['в пакете нет guard-*.test.ts — линия включения пуста'];
  return entries
    .filter((entry) => !ANCHOR_BLOCK_MARKER_RE.test(entry.source))
    .map((entry) => `${entry.name}: сторож без якорного блока self-source-anchors`);
}

/** Все guard-*.test.ts пакета с содержимым — для проверки полноты якорных блоков. */
function listGuardFiles(): { name: string; source: string }[] {
  return fs
    .readdirSync(TESTS_DIR)
    .filter((name) => name.startsWith('guard-') && name.endsWith('.test.ts'))
    .map((name) => ({ name, source: fs.readFileSync(path.join(TESTS_DIR, name), 'utf8') }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Нарушения полноты реестра не-guard тестов с блоком (чистая функция). */
function missingRegisteredAnchorBlockViolations(
  entries: readonly { name: string; source: string }[],
  registry: readonly string[],
): string[] {
  if (registry.length === 0) {
    return ['реестр не-guard тестов с блоком якорей пуст — линия включения пуста'];
  }
  const violations: string[] = [];
  for (const name of registry) {
    const entry = entries.find((item) => item.name === name);
    if (!entry) {
      violations.push(`${name}: файл реестра не найден в пакете`);
    } else if (!ANCHOR_BLOCK_MARKER_RE.test(entry.source)) {
      violations.push(`${name}: файл реестра без якорного блока self-source-anchors`);
    }
  }
  return violations;
}

/** Файлы реестра не-guard тестов, найденные в пакете (содержимое читает тест). */
function listRegisteredFiles(registry: readonly string[]): { name: string; source: string }[] {
  return registry
    .filter((name) => fs.existsSync(path.join(TESTS_DIR, name)))
    .map((name) => ({ name, source: fs.readFileSync(path.join(TESTS_DIR, name), 'utf8') }));
}

describe('свежесть якорей самопроверки сторожей', () => {
  const PROBE_IT = "it('кейс', () => { assert.ok(true); })";
  const FIXTURE_BASE = `const before = 1;\n${PROBE_IT}`;
  const FIXTURE_BLOCKED_EMPTY = `${FIXTURE_BASE}\n${SKELETON_START}\n${SKELETON_END}`;
  const NOT_FOUND_MESSAGE =
    'якорь самопроверки: блок SELF_SOURCE_SKELETON_HASH/SELF_SOURCE_ANCHORS не найден';
  const FRESH_SOURCE = [
    FIXTURE_BASE,
    SKELETON_START,
    '/** якорь */',
    `${SKELETON_DECL} = '${selfSourceSkeletonHash(FIXTURE_BLOCKED_EMPTY)}';`,
    '',
    ANCHORS_HEADER,
    `  { name: 'кейс', hash: '${selfSourceAnchorHash(PROBE_IT)}' },`,
    '];',
    SKELETON_END,
  ].join('\n');

  it('свежий блок якорей — чисто (фикстура)', () => {
    assert.deepEqual(anchorFreshnessViolations(FRESH_SOURCE), []);
  });

  it('изменённый текст it — красный (фикстура)', () => {
    const stale = FRESH_SOURCE.replace('assert.ok(true)', 'assert.ok(false)');
    assert.deepEqual(anchorFreshnessViolations(stale), [
      'кейс: хеш it устарел — пересчитай якоря генератором',
    ]);
  });

  it('изменённый код вне it — красный (фикстура)', () => {
    const stale = `${FRESH_SOURCE}\nconst extra = 1;`;
    const found = anchorFreshnessViolations(stale);
    assert.equal(found.length, 1);
    assert.ok(found[0]?.startsWith('SELF_SOURCE_SKELETON_HASH устарел'), found[0]);
  });

  it('блок якорей не найден — красный (фикстура)', () => {
    assert.deepEqual(anchorFreshnessViolations(FIXTURE_BASE), [NOT_FOUND_MESSAGE]);
  });

  it('сторож без якорного блока — красный (фикстура)', () => {
    assert.deepEqual(
      missingAnchorBlockViolations([{ name: 'guard-x.test.ts', source: FIXTURE_BASE }]),
      ['guard-x.test.ts: сторож без якорного блока self-source-anchors'],
    );
  });

  it('все сторожа с якорным блоком — чисто (фикстура)', () => {
    assert.deepEqual(
      missingAnchorBlockViolations([{ name: 'guard-x.test.ts', source: FRESH_SOURCE }]),
      [],
    );
  });

  it('пустой список guard-*.test.ts — красный (фикстура)', () => {
    assert.deepEqual(missingAnchorBlockViolations([]), [
      'в пакете нет guard-*.test.ts — линия включения пуста',
    ]);
  });

  it('файл реестра без якорного блока — красный (фикстура)', () => {
    assert.deepEqual(
      missingRegisteredAnchorBlockViolations(
        [{ name: 'registered.test.ts', source: FIXTURE_BASE }],
        ['registered.test.ts'],
      ),
      ['registered.test.ts: файл реестра без якорного блока self-source-anchors'],
    );
  });

  it('файл реестра с якорным блоком — чисто (фикстура)', () => {
    assert.deepEqual(
      missingRegisteredAnchorBlockViolations(
        [{ name: 'registered.test.ts', source: FRESH_SOURCE }],
        ['registered.test.ts'],
      ),
      [],
    );
  });

  it('файл реестра не найден — красный (фикстура)', () => {
    assert.deepEqual(missingRegisteredAnchorBlockViolations([], ['registered.test.ts']), [
      'registered.test.ts: файл реестра не найден в пакете',
    ]);
  });

  it('пустой реестр не-guard файлов — красный (фикстура)', () => {
    assert.deepEqual(missingRegisteredAnchorBlockViolations([], []), [
      'реестр не-guard тестов с блоком якорей пуст — линия включения пуста',
    ]);
  });

  it('неполное объявление якорей — красный (фикстура)', () => {
    const noSkeleton = FRESH_SOURCE.replace(/^const SELF_SOURCE_SKELETON_HASH = '[^']*';\n/m, '');
    assert.deepEqual(anchorFreshnessViolations(noSkeleton), [NOT_FOUND_MESSAGE]);
    const noHeader = FRESH_SOURCE.replace(`${ANCHORS_HEADER}\n`, '');
    assert.deepEqual(anchorFreshnessViolations(noHeader), [NOT_FOUND_MESSAGE]);
    const noEnd = FRESH_SOURCE.replace('\n];', '');
    assert.deepEqual(anchorFreshnessViolations(noEnd), [NOT_FOUND_MESSAGE]);
  });

  it('счёт якорей разошёлся — красный (фикстура)', () => {
    const withoutAnchorLine = FRESH_SOURCE.replace(
      `  { name: 'кейс', hash: '${selfSourceAnchorHash(PROBE_IT)}' },\n`,
      '',
    );
    assert.deepEqual(anchorFreshnessViolations(withoutAnchorLine), [
      'SELF_SOURCE_ANCHORS: объявлено 0 it, в файле 1',
      'кейс: it не внесён в SELF_SOURCE_ANCHORS',
    ]);
    const withExtraAnchorLine = FRESH_SOURCE.replace(
      '\n];',
      "\n  { name: 'лишний', hash: 'deadbeefdeadbeef' },\n];",
    );
    assert.deepEqual(anchorFreshnessViolations(withExtraAnchorLine), [
      'SELF_SOURCE_ANCHORS: объявлено 2 it, в файле 1',
      'лишний: строка SELF_SOURCE_ANCHORS без it',
    ]);
  });

  it('имя it в SELF_SOURCE_ANCHORS разошлось — красный (фикстура)', () => {
    const renamed = FRESH_SOURCE.replace("{ name: 'кейс'", "{ name: 'другое'");
    assert.deepEqual(anchorFreshnessViolations(renamed), [
      'имя it разошлось: объявлено другое, в файле кейс',
    ]);
  });

  it('имя it в двойных кавычках и с экранированием разобрано (фикстура)', () => {
    const doubleQuoted = FRESH_SOURCE.replace("{ name: 'кейс'", '{ name: "кейс"');
    assert.deepEqual(anchorFreshnessViolations(doubleQuoted), []);
    const quotedIt = `it("it's", () => { assert.ok(true); })`;
    const quotedSource = FRESH_SOURCE.replace(PROBE_IT, quotedIt).replace(
      `{ name: 'кейс', hash: '${selfSourceAnchorHash(PROBE_IT)}' }`,
      `{ name: 'it\\'s', hash: '${selfSourceAnchorHash(quotedIt)}' }`,
    );
    assert.deepEqual(anchorFreshnessViolations(quotedSource), []);
  });

  it('у каждого сторожа пакета есть якорный блок', () => {
    const failures = missingAnchorBlockViolations(listGuardFiles());
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('каждый файл реестра не-guard тестов имеет якорный блок', () => {
    const failures = missingRegisteredAnchorBlockViolations(
      listRegisteredFiles(ANCHORED_NON_GUARD_TESTS),
      ANCHORED_NON_GUARD_TESTS,
    );
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('якоря файлов реестра не-guard тестов соответствуют текущему тексту', () => {
    const files = listRegisteredFiles(ANCHORED_NON_GUARD_TESTS);
    assert.ok(
      files.length === ANCHORED_NON_GUARD_TESTS.length,
      `файлы реестра не найдены в пакете: ${ANCHORED_NON_GUARD_TESTS.join(', ')}`,
    );
    const failures: string[] = [];
    for (const entry of files) {
      for (const violation of anchorFreshnessViolations(entry.source)) {
        failures.push(`${entry.name}: ${violation}`);
      }
    }
    assert.deepEqual(failures, [], failures.join('\n'));
  });

  it('якоря всех сторожей пакета соответствуют текущему тексту', () => {
    const files = listAnchoredGuardFiles();
    assert.ok(files.length > 0, 'в пакете нет размеченных сторожей — линия включения пуста');
    const failures: string[] = [];
    for (const file of files) {
      const relFile = path.basename(file);
      for (const violation of anchorFreshnessViolations(fs.readFileSync(file, 'utf8'))) {
        failures.push(`${relFile}: ${violation}`);
      }
    }
    assert.deepEqual(failures, [], failures.join('\n'));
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
const SELF_SOURCE_SKELETON_HASH = 'e5f986586f841951';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'свежий блок якорей — чисто (фикстура)', hash: '86f18ee0a0a884ab' },
  { name: 'изменённый текст it — красный (фикстура)', hash: '42b14b7da3135250' },
  { name: 'изменённый код вне it — красный (фикстура)', hash: 'ab9d302b9e6a55d1' },
  { name: 'блок якорей не найден — красный (фикстура)', hash: '1c35778442106140' },
  { name: 'сторож без якорного блока — красный (фикстура)', hash: '3508aff5f722ad50' },
  { name: 'все сторожа с якорным блоком — чисто (фикстура)', hash: '6ccaf7af7c18aa6b' },
  { name: 'пустой список guard-*.test.ts — красный (фикстура)', hash: '78b0d5088c7c3437' },
  { name: 'файл реестра без якорного блока — красный (фикстура)', hash: '77291e26166ff1b7' },
  { name: 'файл реестра с якорным блоком — чисто (фикстура)', hash: 'd3258dc95feeb998' },
  { name: 'файл реестра не найден — красный (фикстура)', hash: '31252aba14424785' },
  { name: 'пустой реестр не-guard файлов — красный (фикстура)', hash: '3e1f044a5e5fd170' },
  { name: 'неполное объявление якорей — красный (фикстура)', hash: '3b2430ce573c4686' },
  { name: 'счёт якорей разошёлся — красный (фикстура)', hash: '9705faeeb55e2474' },
  { name: 'имя it в SELF_SOURCE_ANCHORS разошлось — красный (фикстура)', hash: '7fc3350027846fa3' },
  { name: 'имя it в двойных кавычках и с экранированием разобрано (фикстура)', hash: 'a89c0969dc35b0e7' },
  { name: 'у каждого сторожа пакета есть якорный блок', hash: 'd3e51b4b26166660' },
  { name: 'каждый файл реестра не-guard тестов имеет якорный блок', hash: 'ec8f85cd8d33b3c6' },
  { name: 'якоря файлов реестра не-guard тестов соответствуют текущему тексту', hash: '98d2b7867d1221d7' },
  { name: 'якоря всех сторожей пакета соответствуют текущему тексту', hash: '336bb0daa144c2d5' },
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
