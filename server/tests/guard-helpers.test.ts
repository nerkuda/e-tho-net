/**
 * Тест самой инфраструктуры сторожей (задача 8d1f8b79, веха 1).
 *
 * Проверяет, что скан действительно находит запрещённые конструкции:
 * фикстура собирается в temp-каталоге на время прогона, в репозиторий
 * нарушения не попадают. Дублирует ручную проверку «сторож обязан
 * краснеть на умышленно внесённом нарушении» — в постоянном, воспроизводимом
 * виде.
 *
 * Якорь самопроверки (ошибка 57f99f5d, круг 2): этот файл якорён тем же
 * блоком `self-source-anchors`, что и сторожа (полный текст `it` и хеш
 * скелета); пересчёт — `npm run guard:anchors -- <client|server>`, свежесть
 * якорей всех сторожей пакета держит `guard-anchors-fresh.test.ts`.
 *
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
import { after, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  assertGuardClean,
  collectSelfSourceItAnchors,
  collectViolations,
  formatViolations,
  selfAnchorSuiteOwnViolations,
  selfSourceAnchorHash,
  selfSourceAnchorSuite,
  selfSourceAnchorSuiteViolations,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
  type SelfSourceAnchorSuiteTarget,
} from './guard-helpers.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FORBIDDEN = /(?:from\s+|require\s*\(\s*)['"]electron['"]/;

/** Одноразовые фикстуры прогона: удаляются после файла (ошибка ffe6edd2). */
const TEMP_DIRS: string[] = [];

after(() => {
  for (const dir of TEMP_DIRS) fs.rmSync(dir, { recursive: true, force: true });
});

function makeFixture(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-test-'));
  TEMP_DIRS.push(dir);
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'clean.ts'), 'export const ok = 1;\n');
  // Однострочный импорт: ловится построчным pattern.
  fs.writeFileSync(path.join(dir, 'bad.ts'), "import { ipcRenderer } from 'electron';\n");
  // Многострочный импорт: построчно не виден, ловится filePattern.
  fs.writeFileSync(
    path.join(dir, 'sub', 'multiline.ts'),
    "import {\n  ipcRenderer,\n} from\n  'electron';\n",
  );
  // Неисходное расширение: не сканируется.
  fs.writeFileSync(path.join(dir, 'skipped.txt'), "from 'electron'");
  // Допустимая форма: import type разрешён allow-функцией.
  fs.writeFileSync(path.join(dir, 'allowed.ts'), "import type { IpcRenderer } from 'electron';\n");
  return dir;
}

const RULE_LINE = {
  name: 'no-electron',
  description: 'запрещён импорт "electron"',
  pattern: FORBIDDEN,
  allow: (_rel: string, line: string) => line.includes('import type'),
};

const RULE_FILE = {
  name: 'no-electron-multiline',
  description: 'запрещён импорт "electron" (многострочные конструкции)',
  filePattern: FORBIDDEN,
  allow: (_rel: string, line: string) => line.includes('import type'),
};

describe('guard-helpers: скан источников на запрещённые конструкции', () => {
  it('находит построчное совпадение и обходит неисходные расширения', () => {
    const dir = makeFixture();
    const hits = collectViolations(dir, [RULE_LINE]);
    const bad = hits.filter((v) => v.file === 'bad.ts');
    assert.equal(bad.length, 1);
    assert.equal(bad[0]!.line, 1);
    assert.ok(!hits.some((v) => v.file === 'skipped.txt'), 'неисходные файлы не сканируются');
    assert.ok(
      !hits.some((v) => v.file.startsWith('sub/')),
      'многострочный импорт построчно не виден',
    );
  });

  it('сопоставляет расширения без учёта регистра', () => {
    const dir = makeFixture();
    // `.TS` — тот же исходник, что `.ts`: регистр не должен прятать файл.
    fs.writeFileSync(path.join(dir, 'upper.TS'), "import { ipcRenderer } from 'electron';\n");
    const hits = collectViolations(dir, [RULE_LINE]);
    const upper = hits.filter((v) => v.file === 'upper.TS');
    assert.equal(upper.length, 1, 'файл .TS обязан сканироваться');
  });

  it('находит многострочный импорт через filePattern', () => {
    const dir = makeFixture();
    const hits = collectViolations(dir, [RULE_FILE]);
    const multi = hits.find((v) => v.file === 'sub/multiline.ts');
    assert.ok(multi, 'ожидалось нарушение в sub/multiline.ts');
    assert.equal(multi.line, 3); // строка `} from`
  });

  it('include ограничивает и файлы filePattern, а не только построчные', () => {
    const dir = makeFixture();
    // Запрещённая конструкция есть в двух файлах; include оставляет один.
    // Правило с filePattern обязано уважать тот же фильтр файлов, что и pattern,
    // иначе сторож незаметно сканирует всё дерево (репроверка 173f1540).
    const onlyBad = { ...RULE_FILE, include: (rel: string) => rel === 'bad.ts' };
    const hits = collectViolations(dir, [onlyBad]);
    assert.ok(
      hits.some((v) => v.file === 'bad.ts'),
      'включённый файл проверен',
    );
    assert.ok(
      !hits.some((v) => v.file === 'sub/multiline.ts'),
      'файл вне include правилом filePattern не сканируется',
    );
  });

  it('allow исключает import type, exclude убирает файлы и каталоги', () => {
    const dir = makeFixture();
    const hits = collectViolations(dir, [RULE_LINE]);
    assert.ok(!hits.some((v) => v.file === 'allowed.ts'), 'import type не считается нарушением');

    const excluded = collectViolations(dir, [RULE_LINE], { exclude: ['bad.ts', 'sub'] });
    assert.equal(excluded.length, 0);
  });

  it('stripComments: конструкция в комментарии нарушением не считается, номера строк сохраняются', () => {
    const dir = makeFixture();
    fs.writeFileSync(
      path.join(dir, 'sql.ts'),
      [
        '// В комментарии `DELETE /networks/:id` — пояснение, не запись.',
        'const sql = `DELETE FROM object_locks`;',
        '/* Блок: `DELETE FROM object_locks` —',
        '   и ещё строка пояснения. */',
        'export const done = true;',
      ].join('\n'),
    );
    const rule = {
      name: 'no-delete-sql',
      description: 'запрещён DELETE в строковом литерале',
      pattern: /['"`][^'"`]*DELETE[^'"`]*['"`]/,
    };
    const raw = collectViolations(dir, [rule]).filter((v) => v.file === 'sql.ts');
    assert.deepEqual(
      raw.map((v) => v.line),
      [1, 2, 3],
      'без stripComments упоминания в комментариях считаются нарушением',
    );
    const stripped = collectViolations(dir, [{ ...rule, stripComments: true }]).filter(
      (v) => v.file === 'sql.ts',
    );
    assert.deepEqual(
      stripped.map((v) => v.line),
      [2],
      'с stripComments остаётся только настоящий SQL в строке, номер строки не съезжает',
    );
  });

  it('allow получает содержимое файла для контекстных исключений', () => {
    const dir = makeFixture();
    fs.writeFileSync(
      path.join(dir, 'contextual.ts'),
      "// allow-context\nimport { ipcRenderer } from 'electron';\n",
    );
    const contextual = {
      name: 'no-electron-contextual',
      description: 'запрещён импорт "electron" (контекстное исключение)',
      pattern: FORBIDDEN,
      allow: (_rel: string, _line: string, _lineNo: number, content: string): boolean =>
        content.includes('allow-context'),
    };
    const hits = collectViolations(dir, [contextual]);
    assert.ok(
      !hits.some((v) => v.file === 'contextual.ts'),
      'allow обязан видеть содержимое файла целиком, а не только строку',
    );
  });

  it('assertGuardClean падает с перечислением нарушений и правил', () => {
    const dir = makeFixture();
    assert.throws(
      () => assertGuardClean(dir, [RULE_LINE, RULE_FILE]),
      (err: Error) =>
        err.message.includes('no-electron') &&
        err.message.includes('bad.ts:1') &&
        err.message.includes('sub/multiline.ts:3'),
    );
  });

  it('formatViolations форматирует файл, строку и правило', () => {
    const text = formatViolations([{ rule: 'r', file: 'a.ts', line: 2, text: 'x' }]);
    assert.ok(text.includes('a.ts:2') && text.includes('[r]'));
  });
});

describe('якорь самопроверки: selfSourceAnchorsViolations', () => {
  const PROBE = 'it("кейс", () => { assert.ok(true); })';
  const HASH = selfSourceAnchorHash(PROBE);

  it('selfSourceAnchorHash: CRLF и края нормализованы, изменение текста меняет хеш', () => {
    assert.equal(selfSourceAnchorHash(`\r\n${PROBE}\r\n`), HASH);
    assert.equal(
      selfSourceAnchorHash('a\r\nb'),
      selfSourceAnchorHash('a\nb'),
      'CRLF внутри текста нормализуется',
    );
    assert.notEqual(selfSourceAnchorHash(PROBE.replace('true', 'false')), HASH);
  });

  it('collectSelfSourceItAnchors: вложенный it не считается отдельным якорем', () => {
    const nested = 'it("внешний", () => { it("внутренний", () => { assert.ok(true); }); });';
    const names = collectSelfSourceItAnchors(nested).map((item) => item.name);
    assert.deepEqual(names, ['внешний']);
  });

  it('selfSourceAnchorsViolations: совпадающий файл — чисто', () => {
    assert.deepEqual(selfSourceAnchorsViolations(PROBE, [{ name: 'кейс', hash: HASH }]), []);
  });

  it('selfSourceAnchorsViolations: снятый it — красный', () => {
    const found = selfSourceAnchorsViolations('', [{ name: 'кейс', hash: HASH }]);
    assert.equal(found.length, 1);
  });

  it('selfSourceAnchorsViolations: изменённый ассерт внутри it — красный', () => {
    const mutated = PROBE.replace('assert.ok(true)', 'assert.ok(false)');
    const found = selfSourceAnchorsViolations(mutated, [{ name: 'кейс', hash: HASH }]);
    assert.equal(found.length, 1);
  });

  it('selfSourceAnchorsViolations: лишний it вне линии — красный', () => {
    const extra = `${PROBE}\nit("лишний", () => { assert.ok(true); });`;
    const found = selfSourceAnchorsViolations(extra, [{ name: 'кейс', hash: HASH }]);
    assert.equal(found.length, 1);
  });

  it('selfSourceAnchorsViolations: дубль строки линии — красный', () => {
    assert.deepEqual(
      selfSourceAnchorsViolations(PROBE, [
        { name: 'кейс', hash: HASH },
        { name: 'кейс', hash: HASH },
      ]),
      ['кейс: дубль строки в линии якорей самопроверки'],
    );
  });

  it('selfSourceAnchorsViolations: пустая линия якорей — красный (изолированно)', () => {
    assert.deepEqual(
      selfSourceAnchorsViolations('', []),
      ['линия якорей самопроверки пуста — перечень it не сокращается до нуля'],
    );
  });

  it('selfSourceAnchorsViolations: дубль it в файле — красный', () => {
    assert.deepEqual(
      selfSourceAnchorsViolations(`${PROBE}\n${PROBE}`, [{ name: 'кейс', hash: HASH }]),
      ['кейс: дубль it в файле сторожа'],
    );
  });
});

describe('якорь скелета сторожа: selfSourceSkeletonViolations', () => {
  const SRC = [
    "import fs from 'node:fs';",
    "const A = fs.readFileSync('a.txt', 'utf8');",
    'function helper(): number { return 1; }',
    "it('кейс', () => { assert.ok(true); });",
  ].join('\n');
  const HASH = selfSourceSkeletonHash(SRC);

  it('selfSourceSkeletonViolations: совпавший скелет — чисто', () => {
    assert.deepEqual(selfSourceSkeletonViolations(SRC, HASH), []);
  });

  it('selfSourceSkeletonViolations: изменение помощника или пути вне it — красный', () => {
    assert.equal(
      selfSourceSkeletonViolations(SRC.replace("readFileSync('a.txt'", "readFileSync('b.txt'"), HASH).length,
      1,
    );
    assert.equal(
      selfSourceSkeletonViolations(SRC.replace('return 1;', 'return 2;'), HASH).length,
      1,
    );
  });

  it('selfSourceSkeletonViolations: текст it не входит в скелет, удаление it — красный', () => {
    assert.equal(
      selfSourceSkeletonHash(SRC.replace('assert.ok(true)', 'assert.ok(false)')),
      HASH,
    );
    const withoutIt = SRC.replace("it('кейс', () => { assert.ok(true); });", '');
    assert.equal(selfSourceSkeletonViolations(withoutIt, HASH).length, 1);
  });

  it('selfSourceSkeletonViolations: пустой якорь — красный', () => {
    assert.deepEqual(selfSourceSkeletonViolations(SRC, ''), ['якорь скелета сторожа пуст']);
  });
});

describe('якорь самопроверки: selfSourceAnchorSuite', () => {
  const PROBE_IT = "it('кейс', () => { assert.ok(true); })";
  // Маркеры разведены конкатенацией: иначе скелет-хеш этого файла находит их в
  // литералах раньше настоящего блока якорей (тот же приём, что в fresh-тесте).
  const BLOCK_START = '/* self-source-anchors:' + 'start */';
  const BLOCK_END = '/* self-source-anchors:' + 'end */';
  const BASE = `const before = 1;\n${PROBE_IT}`;
  const BLOCKED = `${BASE}\n${BLOCK_START}\n${BLOCK_END}`;
  const SKELETON = selfSourceSkeletonHash(BLOCKED);
  const ANCHORS = [{ name: 'кейс', hash: selfSourceAnchorHash(PROBE_IT) }];
  const target = (
    patch: Partial<SelfSourceAnchorSuiteTarget> = {},
  ): SelfSourceAnchorSuiteTarget => ({
    source: BLOCKED,
    filePath: path.join('tmp', 'guard-x.test.ts'),
    fileSize: Buffer.byteLength(BLOCKED, 'utf8'),
    expectedFile: 'guard-x.test.ts',
    skeleton: SKELETON,
    anchors: ANCHORS,
    ...patch,
  });

  it('selfSourceAnchorSuiteViolations: свежий файл — чисто', () => {
    assert.deepEqual(selfSourceAnchorSuiteViolations(target()), []);
  });

  it('selfSourceAnchorSuiteViolations: нет блока якорей — точное сообщение', () => {
    const source = BASE;
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(
        target({
          source,
          fileSize: Buffer.byteLength(source, 'utf8'),
          skeleton: selfSourceSkeletonHash(source),
        }),
      ),
      ['нет блока якорей self-source-anchors'],
    );
  });

  it('selfSourceAnchorSuiteViolations: размер чтения разошёлся — красный', () => {
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(target({ fileSize: Buffer.byteLength(BLOCKED, 'utf8') + 1 })),
      ['чтение сторожа не совпадает с реальным размером файла'],
    );
  });

  it('selfSourceAnchorSuiteViolations: чужое имя файла — красный', () => {
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(target({ filePath: path.join('tmp', 'other.test.ts') })),
      ['SELF_FILE указывает не на сам файл сторожа'],
    );
  });

  it('selfSourceAnchorSuiteViolations: скелет разошёлся — красный', () => {
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(target({ skeleton: 'broken' })),
      [`скелет сторожа разошёлся с якорем: ожидалось broken, получено ${SKELETON}`],
    );
  });

  it('selfSourceAnchorSuiteViolations: текст it изменён — красный', () => {
    const source = BLOCKED.replace('assert.ok(true)', 'assert.ok(false)');
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(
        target({ source, fileSize: Buffer.byteLength(source, 'utf8') }),
      ),
      ['кейс: текст it разошёлся с якорем самопроверки'],
    );
  });

  it('selfSourceAnchorSuiteViolations: снятый it — красный', () => {
    const source = `${BLOCK_START}\n${BLOCK_END}`;
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(
        target({
          source,
          fileSize: Buffer.byteLength(source, 'utf8'),
          skeleton: selfSourceSkeletonHash(source),
        }),
      ),
      ['кейс: it линии якорей самопроверки снят'],
    );
  });

  it('selfSourceAnchorSuiteViolations: дубль it в файле — красный', () => {
    const source = `${BASE}\n${PROBE_IT}\n${BLOCK_START}\n${BLOCK_END}`;
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(
        target({
          source,
          fileSize: Buffer.byteLength(source, 'utf8'),
          skeleton: selfSourceSkeletonHash(source),
        }),
      ),
      ['кейс: дубль it в файле сторожа'],
    );
  });

  it('selfSourceAnchorSuiteViolations: пустая линия якорей при живых it — красный', () => {
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(target({ anchors: [] })),
      ['линия якорей самопроверки пуста — перечень it не сокращается до нуля'],
    );
  });

  it('selfSourceAnchorSuiteViolations: пустая линия якорей без it — чисто (только test)', () => {
    const source = `test('кейс', () => { assert.ok(true); });\n${BLOCK_START}\n${BLOCK_END}`;
    assert.deepEqual(
      selfSourceAnchorSuiteViolations(
        target({
          source,
          fileSize: Buffer.byteLength(source, 'utf8'),
          skeleton: selfSourceSkeletonHash(source),
          anchors: [],
        }),
      ),
      [],
    );
  });

  it('selfAnchorSuiteOwnViolations: собственный блок помощника свеж', () => {
    const helpersSource = fs.readFileSync(path.join(TESTS_DIR, 'guard-helpers.ts'), 'utf8');
    assert.deepEqual(selfAnchorSuiteOwnViolations(helpersSource), []);
  });

  it('selfAnchorSuiteOwnViolations: текст без блока помощника — красный (фикстура)', () => {
    assert.ok(
      selfAnchorSuiteOwnViolations('const x = 1;').includes('нет блока якорей self-source-anchors'),
      'фикстура без блока помощника обязана краснить',
    );
  });

  it('selfSourceAnchorSuite: в помощнике два якорных it (прямой и взаимный)', () => {
    const helpersSource = fs.readFileSync(path.join(TESTS_DIR, 'guard-helpers.ts'), 'utf8');
    assert.deepEqual(
      collectSelfSourceItAnchors(helpersSource).map((item) => item.name),
      [
        'якорь самопроверки: тексты it не сокращены (прямой)',
        'якорь самопроверки: тексты it не сокращены (взаимный)',
      ],
    );
  });

  it('selfSourceAnchorSuite: механизм экспортирован', () => {
    assert.equal(typeof selfSourceAnchorSuite, 'function');
  });
});

describe('копии guard-helpers.ts', () => {
  it('оба пакета держат одинаковый текст после шапки', () => {
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
    const clientText = fs.readFileSync(
      path.join(repoRoot, 'client', 'tests', 'guard-helpers.ts'),
      'utf8',
    );
    const serverText = fs.readFileSync(
      path.join(repoRoot, 'server', 'tests', 'guard-helpers.ts'),
      'utf8',
    );
    const stripLeadingBlockComment = (text: string): string => {
      const match = /^\/\*[\s\S]*?\*\//.exec(text);
      return match ? text.slice(match[0].length) : text;
    };
    assert.ok(clientText.length > 0 && serverText.length > 0, 'копии guard-helpers.ts прочитаны');
    assert.equal(
      stripLeadingBlockComment(clientText),
      stripLeadingBlockComment(serverText),
      'копии guard-helpers.ts разошлись после шапки — правь обе одинаково',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них; границы — в шапке
 * `guard-helpers.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'd004c8da74c73a7e';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'находит построчное совпадение и обходит неисходные расширения', hash: '9942c554d5c50ad3' },
  { name: 'сопоставляет расширения без учёта регистра', hash: 'b7f206b998e16cab' },
  { name: 'находит многострочный импорт через filePattern', hash: 'b29c68299391f790' },
  { name: 'include ограничивает и файлы filePattern, а не только построчные', hash: '584f8cc241e7b78f' },
  { name: 'allow исключает import type, exclude убирает файлы и каталоги', hash: 'be364e2eec0dd875' },
  { name: 'stripComments: конструкция в комментарии нарушением не считается, номера строк сохраняются', hash: 'ba271c347bfb2a4d' },
  { name: 'allow получает содержимое файла для контекстных исключений', hash: 'fb0f989f5135f61c' },
  { name: 'assertGuardClean падает с перечислением нарушений и правил', hash: '2dd7b4963001e551' },
  { name: 'formatViolations форматирует файл, строку и правило', hash: 'f7a1d7242b44ecc0' },
  { name: 'selfSourceAnchorHash: CRLF и края нормализованы, изменение текста меняет хеш', hash: '5abd1be8aa74c508' },
  { name: 'collectSelfSourceItAnchors: вложенный it не считается отдельным якорем', hash: '6fd3792e42937386' },
  { name: 'selfSourceAnchorsViolations: совпадающий файл — чисто', hash: '77677e2a28003c3b' },
  { name: 'selfSourceAnchorsViolations: снятый it — красный', hash: '92cd3d510e3f24ce' },
  { name: 'selfSourceAnchorsViolations: изменённый ассерт внутри it — красный', hash: 'ff4d21be6cd243fd' },
  { name: 'selfSourceAnchorsViolations: лишний it вне линии — красный', hash: '17d024cebb995b0b' },
  { name: 'selfSourceAnchorsViolations: дубль строки линии — красный', hash: '1d5e720b70b566c0' },
  { name: 'selfSourceAnchorsViolations: пустая линия якорей — красный (изолированно)', hash: 'ee33f71f09658824' },
  { name: 'selfSourceAnchorsViolations: дубль it в файле — красный', hash: 'f27d63d5eab8a6e4' },
  { name: 'selfSourceSkeletonViolations: совпавший скелет — чисто', hash: '2e921857a4cb8ac8' },
  { name: 'selfSourceSkeletonViolations: изменение помощника или пути вне it — красный', hash: '23c509d76816dd70' },
  { name: 'selfSourceSkeletonViolations: текст it не входит в скелет, удаление it — красный', hash: '2b77b218ee70c3da' },
  { name: 'selfSourceSkeletonViolations: пустой якорь — красный', hash: 'c099323d14acca0a' },
  { name: 'selfSourceAnchorSuiteViolations: свежий файл — чисто', hash: 'd59b59f35bdf4349' },
  { name: 'selfSourceAnchorSuiteViolations: нет блока якорей — точное сообщение', hash: 'b8ef9b34b6d26d6f' },
  { name: 'selfSourceAnchorSuiteViolations: размер чтения разошёлся — красный', hash: '560ae63d459a6e48' },
  { name: 'selfSourceAnchorSuiteViolations: чужое имя файла — красный', hash: 'f4b706fb197a5e58' },
  { name: 'selfSourceAnchorSuiteViolations: скелет разошёлся — красный', hash: '9e3eaf3eeea9633e' },
  { name: 'selfSourceAnchorSuiteViolations: текст it изменён — красный', hash: 'f2ddaac7ffd0f194' },
  { name: 'selfSourceAnchorSuiteViolations: снятый it — красный', hash: '217774d5589a4a27' },
  { name: 'selfSourceAnchorSuiteViolations: дубль it в файле — красный', hash: 'd306a692f811f521' },
  { name: 'selfSourceAnchorSuiteViolations: пустая линия якорей при живых it — красный', hash: '7d15adb0fb99c466' },
  { name: 'selfSourceAnchorSuiteViolations: пустая линия якорей без it — чисто (только test)', hash: '00eeaab76c33ed9c' },
  { name: 'selfAnchorSuiteOwnViolations: собственный блок помощника свеж', hash: '8ffdb9b1741cd04e' },
  { name: 'selfAnchorSuiteOwnViolations: текст без блока помощника — красный (фикстура)', hash: '72f7d7d47963ebf2' },
  { name: 'selfSourceAnchorSuite: в помощнике два якорных it (прямой и взаимный)', hash: '10198092edd11068' },
  { name: 'selfSourceAnchorSuite: механизм экспортирован', hash: '542ced6d0721c5a6' },
  { name: 'оба пакета держат одинаковый текст после шапки', hash: 'e641bc9ffb0ff8ab' },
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
