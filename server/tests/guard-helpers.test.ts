/**
 * Тест самой инфраструктуры сторожей (задача 8d1f8b79, веха 1).
 *
 * Проверяет, что скан действительно находит запрещённые конструкции:
 * фикстура собирается в temp-каталоге на время прогона, в репозиторий
 * нарушения не попадают. Дублирует ручную проверку «сторож обязан
 * краснеть на умышленно внесённом нарушении» — в постоянном, воспроизводимом
 * виде.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { assertGuardClean, collectViolations, formatViolations } from './guard-helpers.js';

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
