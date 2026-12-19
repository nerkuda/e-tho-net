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
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  collectSelfSourceItAnchors,
  selfSourceAnchorHash,
  selfSourceSkeletonHash,
  type SelfSourceAnchor,
} from './guard-helpers.js';

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKELETON_START = '/* self-source-anchors:start */';
const SKELETON_END = '/* self-source-anchors:end */';
const ANCHOR_BLOCK_MARKER_RE = /^\/\* self-source-anchors:start \*\/$/m;
const SKELETON_RE = /const SELF_SOURCE_SKELETON_HASH = '([^']*)';/;
const ANCHORS_HEADER = 'const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [';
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
  if (!skeleton || start < 0 || end < 0) return null;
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

describe('свежесть якорей самопроверки сторожей', () => {
  const PROBE_IT = "it('кейс', () => { assert.ok(true); })";
  const FIXTURE_BASE = `const before = 1;\n${PROBE_IT}`;
  const FIXTURE_BLOCKED_EMPTY = `${FIXTURE_BASE}\n${SKELETON_START}\n${SKELETON_END}`;
  const FRESH_SOURCE = [
    FIXTURE_BASE,
    SKELETON_START,
    '/** якорь */',
    `const SELF_SOURCE_SKELETON_HASH = '${selfSourceSkeletonHash(FIXTURE_BLOCKED_EMPTY)}';`,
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
