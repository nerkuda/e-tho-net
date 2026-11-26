/**
 * Сторож навигационной каретки (ТП 5 «Навигационная модель», ADR `d99c9d78`,
 * задача `5246bd93`, требования `0a3a15d4`/`85770e64`/`b369b777`).
 *
 * Правила:
 *  1) модуль `lib/ui/current-element.ts` — чистая библиотека состояния
 *     «текущий элемент»: единственная разрешённая зависимость — `nav-core.ts`
 *     (общее правило двухрамочности). `store`, сеть, `ui_state`, `ipc`,
 *     `keymap` из него недоступны: персист позиции приходит колбэками
 *     владельца, база и клавиатура — не дело каретки;
 *  2) модуль не перехватывает клавиши и не вешает слушателей: правила стрелок
 *     живут в `nav-core.ts`, клавиатурные контексты — в `lib/keymap.ts`;
 *  3) рамка каретки `.ui-caret-frame` — ОДНО правило в рендерере и только в
 *     `lib/ui/current-element.css` (третий вид рамки запрещён, ADR `e6d48e09`);
 *  4) класс каретки `ui-caret-frame` упоминается только внутри `lib/ui/**`:
 *     экран, ставящий класс строкой сам, обходит единственного владельца.
 *
 * Сторож проверяется синтетическими пробами (обязан уметь краснеть, а не
 * только быть зелёным). Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles, stripSourceComments } from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const MODULE_REL = 'lib/ui/current-element.ts';
const CSS_REL = 'lib/ui/current-element.css';
const CARET_CLASS = 'ui-caret-frame';

/** Импорты файла: спецификаторы (в том числе side-effect `import './x.css'`). */
function importSpecifiers(source: string): string[] {
  const clean = stripSourceComments(source);
  const out: string[] = [];
  const withFrom = /\bimport\s+(?:type\s+)?[^;'"]*?from\s+['"]([^'"]+)['"]/g;
  for (const match of clean.matchAll(withFrom)) out.push(match[1]!);
  const sideEffect = /\bimport\s+['"]([^'"]+)['"]/g;
  for (const match of clean.matchAll(sideEffect)) out.push(match[1]!);
  return out;
}

/** Разрешённые зависимости модуля каретки (ADR `d99c9d78`: модуль чистый). */
const ALLOWED_IMPORTS = new Set(['./nav-core.js']);

/** Импорты модуля каретки вне разрешённого набора. */
function forbiddenImports(source: string): string[] {
  return importSpecifiers(source).filter((spec) => !ALLOWED_IMPORTS.has(spec));
}

/** Слушатели событий и клавиатурные имена в модуле (после вырезания комментариев). */
function keyboardTraces(source: string): string[] {
  const clean = stripSourceComments(source);
  const patterns: Array<[string, RegExp]> = [
    ['addEventListener', /\baddEventListener\s*\(/],
    ['removeEventListener', /\bremoveEventListener\s*\(/],
    ["'keydown'", /['"]keydown['"]/],
    ["'keyup'", /['"]keyup['"]/],
    ['onkeydown', /\bonkeydown\b/],
  ];
  return patterns.filter(([, re]) => re.test(clean)).map(([name]) => name);
}

/** CSS-файлы, объявляющие правило класса каретки. */
function caretRuleFiles(sources: ReadonlyArray<{ rel: string; text: string }>): string[] {
  const rule = new RegExp(`\\.${CARET_CLASS}\\s*\\{`);
  return sources.filter(({ text }) => rule.test(stripCssComments(text))).map(({ rel }) => rel);
}

/** Упрощённое вырезание CSS-комментариев (номера строк не нужны). */
function stripCssComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ');
}

/** Файлы рендерера, где строка класса каретки встречается вне `lib/ui/**`. */
function caretClassOutsideUi(sources: ReadonlyArray<{ rel: string; text: string }>): string[] {
  return sources
    .filter(
      ({ rel, text }) =>
        rel !== CSS_REL && !rel.startsWith('lib/ui/') && text.includes(CARET_CLASS),
    )
    .map(({ rel }) => rel);
}

function readAll(extensions: string[]): Array<{ rel: string; text: string }> {
  return listSourceFiles(RENDERER, { extensions }).map((abs) => ({
    rel: path.relative(RENDERER, abs).replace(/\\/g, '/'),
    text: fs.readFileSync(abs, 'utf8'),
  }));
}

describe('guard-caret-module: зависимости и клавиши', () => {
  it('модуль каретки зависит только от nav-core.ts', () => {
    const source = fs.readFileSync(path.join(RENDERER, MODULE_REL), 'utf8');
    assert.deepEqual(
      forbiddenImports(source),
      [],
      `current-element.ts обязан быть чистым (ADR d99c9d78): store/сеть/ui_state — через колбэки владельца`,
    );
  });

  it('модуль не перехватывает клавиши и не вешает слушателей', () => {
    const source = fs.readFileSync(path.join(RENDERER, MODULE_REL), 'utf8');
    assert.deepEqual(
      keyboardTraces(source),
      [],
      'правила клавиш живут в nav-core.ts, перехват — в lib/keymap.ts',
    );
  });
});

describe('guard-caret-module: единственность рамки', () => {
  it('правило .ui-caret-frame объявлено ровно один раз и только в current-element.css', () => {
    const files = caretRuleFiles(readAll(['.css']));
    assert.deepEqual(files, [CSS_REL], 'третий вид рамки каретки запрещён (ADR e6d48e09)');
  });

  it('рамка берёт цвет цепочкой фокуса слоя, без литералов', () => {
    const css = fs.readFileSync(path.join(RENDERER, CSS_REL), 'utf8');
    assert.match(
      css,
      /var\(--layer-focus-ring-screen,\s*var\(--focus-accent,\s*var\(--accent\)\)\)/,
      'цвет каретки — themed-токен (требование b55a1d87)',
    );
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)\(/i, 'литеральные цвета запрещены');
  });

  it('класс каретки упоминается только внутри lib/ui', () => {
    const hits = caretClassOutsideUi(readAll(['.ts', '.css']));
    assert.deepEqual(
      hits,
      [],
      'класс ставит только модуль current-element.ts (через CARET_FRAME_CLASS)',
    );
  });
});

describe('guard-caret-module: детекторы краснеют на нарушении', () => {
  it('чужой импорт в модуле каретки считается нарушением', () => {
    assert.deepEqual(forbiddenImports("import { store } from '../store.js';"), ['../store.js']);
    assert.deepEqual(
      forbiddenImports("import { shouldDrawCurrentFrame } from './nav-core.js';"),
      [],
    );
    assert.deepEqual(
      forbiddenImports("import './current-element.css';"),
      ['./current-element.css'],
      'CSS модуля каретки подключает register.ts, а не сам модуль состояния',
    );
  });

  it('слушатель клавиатуры в модуле каретки считается нарушением', () => {
    assert.deepEqual(keyboardTraces("root.addEventListener('keydown', handler);"), [
      'addEventListener',
      "'keydown'",
    ]);
    assert.deepEqual(
      keyboardTraces('// addEventListener в комментарии — не нарушение'),
      [],
      'комментарии не считаются кодом',
    );
  });

  it('второе правило .ui-caret-frame считается нарушением', () => {
    const files = caretRuleFiles([
      { rel: 'lib/ui/current-element.css', text: `.${CARET_CLASS} { outline: 1px; }` },
      { rel: 'styles/screens/chronicle.css', text: `.${CARET_CLASS} { outline: 2px solid red; }` },
    ]);
    assert.deepEqual(files, ['lib/ui/current-element.css', 'styles/screens/chronicle.css']);
  });

  it('класс каретки в экранном модуле считается нарушением', () => {
    const hits = caretClassOutsideUi([
      { rel: 'lib/ui/current-element.ts', text: `const cls = '${CARET_CLASS}';` },
      { rel: 'screens/chronicle/feed.ts', text: `row.classList.add('${CARET_CLASS}');` },
    ]);
    assert.deepEqual(hits, ['screens/chronicle/feed.ts']);
  });
});
