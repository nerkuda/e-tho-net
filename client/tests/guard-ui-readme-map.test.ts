/**
 * Сторож полноты карты дизайн-системы `lib/ui` (ошибка
 * e0604ba5-4b2f-4fae-93dd-1a3a7649abf9, карточка компонента
 * 997cc029-77ff-4c26-b7a5-37077e96ba40).
 *
 * AGENTS.md (раздел 0) делает `lib/ui/README.md` точкой входа агента в каталог
 * фасадов: перед созданием своего контрола агент сверяется с картой, а карточка
 * `lib/ui` требует обновлять карту при добавлении фасада. Сторож краснеет, если
 * модуль `lib/ui/*.ts` не заведён строкой каталога: фасад существует, а агент о
 * нём из карты не узнает — так и вышло с `nav-activation.ts`,
 * `nested-control.ts`, `slider.ts` и `focus-anchor.ts`.
 *
 * Имя модуля засчитывается только в ПЕРВОМ столбце строки таблицы (столбце
 * «Модуль»): упоминание в прозе других столбцов — например, `list.ts` в перечне
 * потребителей строки `nested-control.ts` — карту не заменяет. Иначе удаление
 * собственной строки модуля проходит зелёным.
 *
 * Barrel `index.ts` не проверяется — его роль описана в разделе «Как
 * пользоваться», а реэкспорт каждого модуля стережёт `guard-ui-facades`.
 * Обратная проверка — строки каталога не называют отсутствующий в дереве
 * `.ts`-модуль: карта не должна показывать несуществующий фасад.
 * Перечень «Сторожа» обязан называть каждый `guard-ui-*.test.ts`: запрет, не
 * названный в карте, агент не найдёт; исключение — метасторож `guard-ui-run`.
 * Обратная сверка — каждое имя перечня имеет файл в `client/tests`, в том числе
 * имена без префикса `ui-`: перечень называет и не-ui сторожей, сужение разбора
 * имён до `guard-ui-` делает эту сверку вакуумной и краснит самопроверку.
 *
 * Одновременное удаление строки фикстуры и записи ожидания краснит якорь
 * скелета и тексты `it`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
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
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UI_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui');
const TESTS_ROOT = path.join(CLIENT_ROOT, 'tests');

/** Строки markdown-таблицы README (заголовки и разделители тоже начинаются с `|`). */
function tableRows(readme: string): string[] {
  return readme.split(/\r?\n/).filter((line) => line.trimStart().startsWith('|'));
}

/**
 * Имена `.ts`-модулей, заявленные в первом столбце строки таблицы (столбце
 * «Модуль»). Ячейка может перечислять пару файлов через `/` —
 * `` `button.ts` / `button.css` ``, — берутся только `.ts`.
 */
function rowModuleNames(row: string): string[] {
  const cells = row.split('|');
  const moduleCell = cells.length > 1 ? (cells[1] ?? '') : '';
  return Array.from(moduleCell.matchAll(/`([^`]+\.ts)`/g), (match) => match[1] as string);
}

/**
 * Модули `lib/ui/*.ts` (кроме barrel `index.ts`), не заявленные первым столбцом
 * ни одной строки каталога. Упоминание модуля в прозе других столбцов карту не
 * заменяет.
 */
function findMissingReadmeRows(uiDir: string): string[] {
  const readme = fs.readFileSync(path.join(uiDir, 'README.md'), 'utf8');
  const declared = new Set(tableRows(readme).flatMap(rowModuleNames));
  return fs
    .readdirSync(uiDir)
    .filter((name) => name.endsWith('.ts') && name !== 'index.ts')
    .filter((name) => !declared.has(name))
    .sort();
}

/** Строки каталога, первый столбец которых называет отсутствующий `.ts`-модуль. */
function findStaleReadmeRows(uiDir: string): string[] {
  const readme = fs.readFileSync(path.join(uiDir, 'README.md'), 'utf8');
  const modules = new Set(fs.readdirSync(uiDir).filter((name) => name.endsWith('.ts')));
  return Array.from(new Set(tableRows(readme).flatMap(rowModuleNames)))
    .filter((name) => !modules.has(name))
    .sort();
}

/** Имена сторожей, названные в разделе «Сторожа» карты, в обратных кавычках. */
function namedGuards(uiDir: string): Set<string> {
  const readme = fs.readFileSync(path.join(uiDir, 'README.md'), 'utf8');
  const section = readme.split(/^## /m).find((part) => part.startsWith('Сторожа')) ?? '';
  return new Set(
    Array.from(section.matchAll(/`(guard-[a-z0-9-]+)`/g), (m) => m[1] as string),
  );
}

/**
 * `guard-ui-*.test.ts` каталога тестов, не названные в разделе «Сторожа»
 * карты. Метасторож `guard-ui-run` — исключение: он проверяет живость и
 * прогон самих сторожей, а не запрет каталога.
 */
function findUnlistedGuards(uiDir: string, testsDir: string): string[] {
  const named = namedGuards(uiDir);
  return fs
    .readdirSync(testsDir)
    .filter((name) => name.startsWith('guard-ui-') && name.endsWith('.test.ts'))
    .map((name) => name.slice(0, -'.test.ts'.length))
    .filter((name) => !named.has(name) && name !== 'guard-ui-run')
    .sort();
}

/** Названные в разделе «Сторожа» сторожа, у которых нет файла в каталоге тестов. */
function findPhantomGuards(uiDir: string, testsDir: string): string[] {
  const tests = new Set(
    fs
      .readdirSync(testsDir)
      .filter((name) => name.endsWith('.test.ts'))
      .map((name) => name.slice(0, -'.test.ts'.length)),
  );
  return Array.from(namedGuards(uiDir))
    .filter((name) => !tests.has(name))
    .sort();
}

describe('guard: карта lib/ui/README.md полна (ошибка e0604ba5)', () => {
  it('каждый модуль lib/ui заведён строкой каталога карты', () => {
    const missing = findMissingReadmeRows(UI_ROOT);
    assert.deepEqual(
      missing,
      [],
      `Модули lib/ui без строки каталога в README.md: ${missing.join(', ')}. ` +
        'Карта — точка входа агента (AGENTS.md, раздел 0): новый фасад обязан ' +
        'получить строку «назначение / экспорт / ссылки» вместе с кодом.',
    );
  });

  it('строки каталога не называют отсутствующие модули', () => {
    const stale = findStaleReadmeRows(UI_ROOT);
    assert.deepEqual(
      stale,
      [],
      `Строки каталога README.md называют отсутствующие в lib/ui модули: ${stale.join(', ')}. ` +
        'Карта не должна показывать несуществующий фасад.',
    );
  });

  it('каждый сторож guard-ui-* назван в перечне «Сторожа» карты', () => {
    const unlisted = findUnlistedGuards(UI_ROOT, TESTS_ROOT);
    assert.deepEqual(
      unlisted,
      [],
      `Сторожа без записи в перечне «Сторожа» README.md: ${unlisted.join(', ')}. ` +
        'Новый guard-ui-* заводится строкой перечня вместе с файлом (роль — из шапки).',
    );
  });

  it('перечень «Сторожа» не называет отсутствующих сторожей', () => {
    const phantom = findPhantomGuards(UI_ROOT, TESTS_ROOT);
    assert.deepEqual(
      phantom,
      [],
      `Сторожа без файла в client/tests, названные в перечне «Сторожа»: ${phantom.join(', ')}. ` +
        'Имя в перечне — ссылка на существующий сторож.',
    );
  });

  it('правила карты краснеют на умышленном нарушении', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-ui-readme-'));
    try {
      const uiDir = path.join(root, 'ui');
      const testsDir = path.join(root, 'tests');
      fs.mkdirSync(uiDir);
      fs.mkdirSync(testsDir);
      fs.writeFileSync(
        path.join(uiDir, 'README.md'),
        '# Карта\n\nВ прозе упомянут `orphan.ts`.\n\n' +
          '| Модуль | Назначение |\n| --- | --- |\n' +
          '| `known.ts` | есть строка; потребитель — `orphan.ts` |\n' +
          '| `ghost.ts` | строка несуществующего модуля |\n\n' +
          '## Сторожа\n\nПеречень: `guard-ui-known`, `guard-ui-ghost`, `guard-keyed-lists`.\n',
        'utf8',
      );
      fs.writeFileSync(path.join(uiDir, 'known.ts'), 'export const a = 1;\n', 'utf8');
      fs.writeFileSync(path.join(uiDir, 'orphan.ts'), 'export const b = 2;\n', 'utf8');
      fs.writeFileSync(path.join(uiDir, 'index.ts'), 'export {} from "./known.js";\n', 'utf8');
      fs.writeFileSync(path.join(testsDir, 'guard-ui-known.test.ts'), '// есть строка\n', 'utf8');
      fs.writeFileSync(path.join(testsDir, 'guard-ui-listed.test.ts'), '// без строки\n', 'utf8');
      assert.deepEqual(
        findMissingReadmeRows(uiDir),
        ['orphan.ts'],
        'модуль без собственной строки обязан попадать в нарушение, даже если упомянут в чужой',
      );
      assert.deepEqual(
        findStaleReadmeRows(uiDir),
        ['ghost.ts'],
        'строка несуществующего модуля обязана попадать в нарушение',
      );
      assert.deepEqual(
        findUnlistedGuards(uiDir, testsDir),
        ['guard-ui-listed'],
        'сторож без строки в перечне обязан попадать в нарушение',
      );
      assert.deepEqual(
        findPhantomGuards(uiDir, testsDir),
        // Призрак без префикса `ui-` держит ширину разбора имён перечня:
        // сужение `namedGuards` до `guard-ui-` перестаёт его видеть.
        ['guard-keyed-lists', 'guard-ui-ghost'],
        'имя без файла в перечне обязано попадать в нарушение',
      );
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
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
const SELF_SOURCE_SKELETON_HASH = '1c96419ee920cdbd';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'каждый модуль lib/ui заведён строкой каталога карты', hash: 'b19dc8852018c427' },
  { name: 'строки каталога не называют отсутствующие модули', hash: 'c898b6d47b40f325' },
  { name: 'каждый сторож guard-ui-* назван в перечне «Сторожа» карты', hash: '600c7c032e754828' },
  { name: 'перечень «Сторожа» не называет отсутствующих сторожей', hash: 'e60e2d564006093a' },
  { name: 'правила карты краснеют на умышленном нарушении', hash: '1ee1ff861058a6a9' },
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
