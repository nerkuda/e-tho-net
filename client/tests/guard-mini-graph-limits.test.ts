/**
 * Сторож снятых пределов наглядности мини-графа (T1 тех.проекта 32e63179,
 * задача 608c9f2f; ADR «Пределы наглядности мини-графа сняты; все связи
 * рисуются» bc1c3a2f).
 *
 * Правило: в клиенте больше нет `PERIPHERY_CAP` (обрезал соседей) и
 * `MASS_LINK_THRESHOLD` (сворачивал пары в чип «+N»), а вместе с ними —
 * плана массовых рёбер, чипа и его метки корзины. Ограничитель наглядности
 * теперь шарики по свойствам; скрывать связи снова нельзя.
 *
 * Сторож сканирует `client/src` (ts/css) и `client/tests` (ts), кроме самого
 * себя: любой banned-идентификатор в коде, тесте или стилях краснит тест.
 * Детектор проверяется синтетическими данными — он обязан краснеть, а не
 * только быть зелёным на текущем дереве.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const CLIENT_ROOT = path.resolve(import.meta.dirname, '..');
const SRC_ROOT = path.join(CLIENT_ROOT, 'src');
const TESTS_ROOT = path.join(CLIENT_ROOT, 'tests');
const SELF = path.resolve(fileURLToPath(import.meta.url));

/** Идентификаторы удалённой механики пределов. */
export const BANNED_TOKENS = [
  'PERIPHERY_CAP',
  'MASS_LINK_THRESHOLD',
  'planGraphEdges',
  'massChipTooltip',
  'massByNeighbour',
  'massChips',
  'MASS_TRASH_OFFSET_Y',
  'mini-graph-mass-chip',
  'mini-graph-mass-trash',
] as const;

/** Нарушение: файл (относительно client) и найденный идентификатор. */
export interface LimitViolation {
  file: string;
  token: string;
}

/**
 * Детектор: ищет banned-идентификаторы в переданных исходниках. Проверяется
 * отдельно на чистой и грязной фикстурах (ниже), чтобы сторож не был
 * «зелёным по построению».
 */
export function miniGraphLimitViolations(
  sources: ReadonlyArray<{ file: string; text: string }>,
): LimitViolation[] {
  const violations: LimitViolation[] = [];
  for (const source of sources) {
    for (const token of BANNED_TOKENS) {
      if (source.text.includes(token)) violations.push({ file: source.file, token });
    }
  }
  return violations;
}

/** Все исходники клиента, которые обязан покрывать сторож. */
function clientSources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (dir: string, extensions: readonly string[]): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full, extensions);
        continue;
      }
      if (path.resolve(full) === SELF) continue;
      if (!extensions.some((extension) => full.endsWith(extension))) continue;
      out.push({
        file: path.relative(CLIENT_ROOT, full).replace(/\\/g, '/'),
        text: fs.readFileSync(full, 'utf8'),
      });
    }
  };
  walk(SRC_ROOT, ['.ts', '.css']);
  walk(TESTS_ROOT, ['.ts']);
  return out;
}

describe('сторож: пределы наглядности мини-графа сняты (T1, 608c9f2f)', () => {
  it('детектор краснеет на каждом banned-идентификаторе', () => {
    assert.deepEqual(
      miniGraphLimitViolations([{ file: 'probe/clean.ts', text: 'const edges = model.lines;' }]),
      [],
    );
    for (const token of BANNED_TOKENS) {
      const violations = miniGraphLimitViolations([
        { file: 'probe/dirty.ts', text: `const probe = '${token}';` },
      ]);
      assert.equal(violations.length, 1, `${token} must be detected`);
      assert.deepEqual(violations[0], { file: 'probe/dirty.ts', token });
    }
    // Сторож видит нарушение в ЛЮБОМ из переданных файлов, не только в первом.
    const many = miniGraphLimitViolations([
      { file: 'a.ts', text: 'clean' },
      { file: 'b.css', text: '.mini-graph-mass-chip { color: red; }' },
    ]);
    assert.deepEqual(many, [{ file: 'b.css', token: 'mini-graph-mass-chip' }]);
  });

  it('в client/src и client/tests нет остатков удалённой механики', () => {
    assert.deepEqual(
      miniGraphLimitViolations(clientSources()),
      [],
      'вернувшийся предел наглядности или чип «+N» — красный сторож',
    );
  });
});
