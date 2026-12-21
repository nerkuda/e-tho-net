/**
 * Сторож полосы прогресса дизайн-системы `lib/ui/progress-bar.ts` (задача
 * 423a4288, Q17 техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Правило: полоса прогресса (`role="progressbar"` и нативный `<progress>`)
 * собирается ТОЛЬКО общим фасадом `lib/ui/progress-bar.ts`; экраны берут
 * `progressBar`. Так ARIA-контракт (`role`, `aria-valuenow`/`min`/`max`,
 * `aria-label`/`aria-labelledby`), вид по токенам темы и поведение при
 * `prefers-reduced-motion` остаются в одном месте.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertGuardClean, collectViolations, type GuardRule, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);

/** Область правила: весь рендерер, кроме самого фасада полосы прогресса. */
function outsideFacade(rel: string): boolean {
  return rel !== 'lib/ui/progress-bar.ts';
}

/** Комментарий — упоминание конструкций в пояснении не является использованием. */
function isComment(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*');
}

/** Собственная разметка полосы прогресса: строка `'progressbar'` (роль ARIA). */
const OWN_PROGRESSBAR = /['"]progressbar['"]/;

/** Нативный `<progress>`: `createElement('progress')` / `el('progress')`. */
const NATIVE_PROGRESS = /(?:createElement|el)\(\s*['"]progress['"]/;

const RULES: GuardRule[] = [
  {
    name: 'no-own-progressbar',
    description:
      'Полоса прогресса строится общим фасадом `lib/ui/progress-bar.ts` ' +
      '(задача 423a4288, Q17): литерал `progressbar` вне фасада запрещён.',
    pattern: OWN_PROGRESSBAR,
    include: outsideFacade,
    allow: (_rel, line) => isComment(line),
  },
  {
    name: 'no-native-progress',
    description:
      'Нативный `<progress>` вне фасада `lib/ui/progress-bar.ts` запрещён ' +
      '(задача 423a4288, Q17): полоса собирается фасадом `progressBar`.',
    pattern: NATIVE_PROGRESS,
    include: outsideFacade,
    allow: (_rel, line) => isComment(line),
  },
];

describe('guard: полоса прогресса lib/ui (423a4288)', () => {
  it('фасад объявлен, несёт ARIA-контракт и реэкспортируется из barrel lib/ui', () => {
    const source = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'progress-bar.ts'),
      'utf8',
    );
    assert.match(source, /export function progressBar\s*\(/, 'фасад progressBar объявлен');
    for (const token of [
      "'progressbar'",
      "'aria-valuenow'",
      "'aria-valuemin'",
      "'aria-valuemax'",
      "'aria-label'",
      "'aria-labelledby'",
    ]) {
      assert.ok(source.includes(token), `фасад обязан нести ${token}`);
    }
    const index = fs.readFileSync(path.join(RENDERER_ROOT, 'lib', 'ui', 'index.ts'), 'utf8');
    assert.match(index, /from '\.\/progress-bar\.js'/, 'progress-bar реэкспортируется из barrel');
    const register = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'register.ts'),
      'utf8',
    );
    assert.match(register, /import '\.\/progress-bar\.css';/, 'CSS фасада подключён в register.ts');
    const css = fs.readFileSync(
      path.join(RENDERER_ROOT, 'lib', 'ui', 'progress-bar.css'),
      'utf8',
    );
    assert.match(css, /\.ui-progress\b/, 'CSS фасада описывает .ui-progress');
    assert.match(
      css,
      /@media\s*\(\s*prefers-reduced-motion\s*:\s*reduce\s*\)/,
      'движение полосы гасится правилом @media (prefers-reduced-motion: reduce)',
    );
    assert.match(css, /var\(--accent\)/, 'заливка — токен темы --accent');
  });

  it('диалог прогресса импорта берёт полосу из фасада', () => {
    const dialog = fs.readFileSync(
      path.join(RENDERER_ROOT, 'import-export', 'import-progress-dialog.ts'),
      'utf8',
    );
    assert.match(dialog, /progressBar\(/, 'диалог прогресса импорта использует progressBar');
    assert.match(
      dialog,
      /from '\.\.\/lib\/ui\/progress-bar\.js'/,
      'полоса импортируется из lib/ui',
    );
  });

  it('вне фасада нет собственной разметки role="progressbar" и <progress>', () => {
    assertGuardClean(RENDERER_ROOT, RULES);
  });

  it('правило краснеет на умышленном нарушении', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-progress-bar-'));
    try {
      fs.mkdirSync(path.join(dir, 'import-export'), { recursive: true });
      fs.writeFileSync(
        path.join(dir, 'import-export', 'bad-progress.ts'),
        'const bar = el(\'progress\');\nbar.setAttribute(\'role\', \'progressbar\');\n',
        'utf8',
      );
      const violations = collectViolations(dir, RULES);
      assert.ok(
        violations.some((v) => v.rule === 'no-own-progressbar'),
        'собственная разметка progressbar обязана попадать в нарушение',
      );
      assert.ok(
        violations.some((v) => v.rule === 'no-native-progress'),
        'нативный <progress> обязан попадать в нарушение',
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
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
const SELF_SOURCE_SKELETON_HASH = '129c26e8f489e7ca';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фасад объявлен, несёт ARIA-контракт и реэкспортируется из barrel lib/ui', hash: '8d966457e1594717' },
  { name: 'диалог прогресса импорта берёт полосу из фасада', hash: '0220fc59beb918f3' },
  { name: 'вне фасада нет собственной разметки role="progressbar" и <progress>', hash: 'ebad4fca82821f58' },
  { name: 'правило краснеет на умышленном нарушении', hash: '8076a24d2c1e15c6' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-ui-progress-bar.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
