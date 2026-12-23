/**
 * Пример зелёного сторожа (задача 8d1f8b79, веха 1 версии 0.8.2).
 *
 * Демонстрирует инфраструктуру `guard-helpers.ts` на реальном, уже
 * соблюдаемом правиле: драйвер БД `better-sqlite3` импортируется только
 * слоем доступа к данным `server/src/db`; домен и фасады (routes, mcp)
 * ходят через этот слой. Значение-импорт драйвера вне `src/db` запрещён,
 * `import type` допустим где угодно.
 *
 * Запрет SQL в фасадах (`guard-server-layers`) подключается задачей вехи 7
 * в этом же каталоге и по этому же образцу.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertGuardClean, selfSourceAnchorSuite } from './guard-helpers.js';

const SERVER_SRC_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
);

describe('guard: better-sqlite3 только в слое db', () => {
  it('вне server/src/db нет значений-импортов better-sqlite3', () => {
    assertGuardClean(SERVER_SRC_ROOT, [
      {
        name: 'better-sqlite3-only-in-db-layer',
        description:
          'Драйвер better-sqlite3 импортируется только из server/src/db; ' +
          'домен и фасады работают через слой db.',
        pattern: /(?:from\s+|require\s*\(\s*)['"]better-sqlite3['"]/,
        filePattern: /(?:from\s+|require\s*\(\s*)['"]better-sqlite3['"]/,
        allow: (rel, line) =>
          rel === 'db' || rel.startsWith('db/') || line.includes('import type'),
      },
    ]);
  });
});

/**
 * `db-backup.ts` кладётся в payload установщика как `etn-db-tool.mjs` и
 * запускается из `{tmp}`: любой статический импорт, кроме встроенных
 * `node:`-модулей, сделает инструмент неработоспособным. Внешние библиотеки
 * (`better-sqlite3`, `archiver`, `yauzl`) обязаны грузиться через
 * `createRequire` из `server/node_modules` поставки.
 */
describe('guard: db-backup самодостаточен для payload', () => {
  it('статические импорты — только node:, пакеты — через createRequire', () => {
    const source = fs.readFileSync(path.join(SERVER_SRC_ROOT, 'db', 'db-backup.ts'), 'utf8');
    const specifiers = [...source.matchAll(/\bfrom\s+['"]([^'"]+)['"]/g)].map((match) => match[1]!);
    assert.ok(specifiers.length > 0, 'в db-backup.ts есть статические импорты node:');
    for (const specifier of specifiers) {
      assert.ok(
        specifier.startsWith('node:'),
        `db-backup.ts не должен импортировать «${specifier}»: только node:-модули`,
      );
    }
    assert.equal(
      /\brequire\s*\(\s*['"](?!node:)/.test(source),
      false,
      'внешние пакеты нельзя требовать статически: только createRequire',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'a05b54e83daa723c';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'вне server/src/db нет значений-импортов better-sqlite3', hash: '3ac74105c4274b79' },
  { name: 'статические импорты — только node:, пакеты — через createRequire', hash: 'b7224212b0d4043f' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-db-layer.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
