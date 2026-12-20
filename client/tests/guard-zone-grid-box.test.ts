/**
 * Сторож ширины коробки сетки сектора (ошибка 1deced69).
 *
 * Правило: `.zone-grid` якорится ПО ВИДИМОМУ КОНТЕНТУ (самый широкий ряд,
 * `zoneContentWidth`), а не по полной колонковой коробке. `gridTemplateColumns`
 * фиксирует все `cols` колонок, поэтому при неполном последнем ряде (в секторе
 * меньше мыслей, чем колонок) коробка шире контента; её `translate` по якорю
 * выносил пустые хвостовые колонки за правый край зоны и рождал горизонтальную
 * полосу прокрутки в секторе с одной мыслью. Проверка дешёвая: пустые колонки
 * не содержат облачков, поэтому ширина коробки обязана быть равна
 * `contentWidth`, вычисленному из `zoneContentWidth`.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { selfSourceAnchorSuite } from './guard-helpers.js';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CANVAS = path.join(CLIENT_ROOT, 'src', 'renderer', 'canvas', 'canvas.ts');

/**
 * Тело функции одного прохода раскладки зоны (`renderZonePass`) из canvas.ts.
 * Раскладка живёт в проходе, а `renderZoneContent` — только цикл с лимитом
 * проходов (ошибка dc723634), поэтому сторожа интересует тело прохода.
 */
function renderZonePassBody(source: string): string {
  const start = source.indexOf('function renderZonePass(');
  assert.ok(start >= 0, 'в canvas.ts не найден renderZonePass');
  const next = source.indexOf('\nfunction ', start + 1);
  return source.slice(start, next === -1 ? source.length : next);
}

/** Строка — комментарий? (в пояснениях имена конструкций допустимы). */
function isComment(line: string): boolean {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}

describe('guard: сетка сектора якорится по видимому контенту, не по полной коробке', () => {
  it('проход раскладки сужает коробку до contentWidth перед якорем', () => {
    const body = renderZonePassBody(fs.readFileSync(CANVAS, 'utf8'));
    // Ищем по СТРОКАМ КОДА: закомментированная строка не считается фиксом.
    const code = body.split('\n').filter((line) => !isComment(line));
    assert.ok(
      code.some((line) => /const contentWidth = zoneContentWidth\(/.test(line)),
      'ширина видимого контента обязана считаться через zoneContentWidth',
    );
    assert.ok(
      code.some((line) => /grid\.style\.width\s*=\s*`\$\{contentWidth\}px`/.test(line)),
      'коробка .zone-grid обязана сужаться до contentWidth — иначе якорь выносит пустые колонки за край зоны (ошибка 1deced69)',
    );
    assert.ok(
      code.some((line) => /grid\.style\.transform\s*=/.test(line)),
      'якорь сетки пропал из renderZonePass',
    );
  });

  it('пустой сектор сбрасывает ширину коробки', () => {
    const body = renderZonePassBody(fs.readFileSync(CANVAS, 'utf8'));
    const emptyBranch = body.indexOf('if (entries.length === 0) {');
    assert.ok(emptyBranch >= 0, 'в renderZonePass не найдена ветка пустого сектора');
    const branch = body
      .slice(emptyBranch)
      .split('\n')
      .filter((line) => !isComment(line));
    const clearGrid = branch.findIndex((line) => /clear\(grid\);/.test(line));
    const resetWidth = branch.findIndex((line) => /grid\.style\.width = '';/.test(line));
    assert.ok(
      resetWidth >= 0,
      'пустой сектор не сбрасывает ширину коробки — остаточная коробка прокручиваема',
    );
    assert.ok(
      clearGrid >= 0 && resetWidth > clearGrid,
      'ширину коробки надо сбрасывать в ветке пустого сектора',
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
const SELF_SOURCE_SKELETON_HASH = '866815026cab78cf';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'проход раскладки сужает коробку до contentWidth перед якорем', hash: '1ae00484d6f2fdb3' },
  { name: 'пустой сектор сбрасывает ширину коробки', hash: 'b8744837bec4e2c9' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-zone-grid-box.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
