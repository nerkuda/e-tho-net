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

import { listSourceFiles, stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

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

/**
 * Класс каретки как ТОКЕН селектора: `.ui-caret-frame`, но не
 * `.ui-caret-frame-x` (другой класс) и не `ui-caret-frame` без точки.
 */
const CARET_CLASS_TOKEN = /(?:^|[^\w-])\.ui-caret-frame(?![\w-])/;

/**
 * Прелюдии правил CSS (текст перед каждой `{`), включая вложенные в `@media`
 * и `@container`: слепая зона составных селекторов закрыта.
 */
function rulePreludes(css: string): string[] {
  const clean = stripCssComments(css);
  const out: string[] = [];
  for (const match of clean.matchAll(/([^{}]+)\{/g)) {
    out.push(match[1]!.trim().replace(/\s+/g, ' '));
  }
  return out;
}

/**
 * Нарушения единственности правила каретки. Каноническое правило ровно одно:
 * прелюдия `.ui-caret-frame` в `lib/ui/current-element.css`. Любое ДРУГОЕ
 * упоминание класса в селекторе — псевдокласс/псевдоэлемент
 * (`.ui-caret-frame:hover`), группировка (`.ui-caret-frame, .x`), вложенность
 * (`.x .ui-caret-frame`), второй такой блок — запрещено: рамка каретки не имеет
 * вариаций, а её вид живёт в одном правиле `lib/ui`.
 */
function caretRuleViolations(sources: ReadonlyArray<{ rel: string; text: string }>): string[] {
  const problems: string[] = [];
  const canonical = `.${CARET_CLASS}`;
  let canonicalCount = 0;
  for (const { rel, text } of sources) {
    for (const prelude of rulePreludes(text)) {
      if (!CARET_CLASS_TOKEN.test(prelude)) continue;
      if (rel === CSS_REL && prelude === canonical) {
        canonicalCount += 1;
        continue;
      }
      problems.push(`${rel}: ${prelude}`);
    }
  }
  if (canonicalCount !== 1) {
    problems.push(
      `${CSS_REL}: каноническое правило .${CARET_CLASS} должно быть ровно одно (найдено ${canonicalCount})`,
    );
  }
  return problems;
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
    const problems = caretRuleViolations(readAll(['.css']));
    assert.deepEqual(problems, [], 'третий вид рамки каретки запрещён (ADR e6d48e09)');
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

  it('псевдоклассы, группировки и вложенность класса каретки — нарушения', () => {
    const probe = (text: string, rel = 'lib/ui/other.css'): string[] =>
      caretRuleViolations([
        { rel: 'lib/ui/current-element.css', text: `.${CARET_CLASS} { outline: 1px; }` },
        { rel, text },
      ]);
    assert.deepEqual(probe(`.${CARET_CLASS}:hover { outline: 2px; }`), [
      `lib/ui/other.css: .${CARET_CLASS}:hover`,
    ]);
    assert.deepEqual(probe(`.${CARET_CLASS}:not([hidden]) { outline: 2px; }`), [
      `lib/ui/other.css: .${CARET_CLASS}:not([hidden])`,
    ]);
    assert.deepEqual(probe(`.${CARET_CLASS}, .ui-other { outline: 2px; }`), [
      `lib/ui/other.css: .${CARET_CLASS}, .ui-other`,
    ]);
    assert.deepEqual(probe(`.ui-other .${CARET_CLASS} { outline: 2px; }`), [
      `lib/ui/other.css: .ui-other .${CARET_CLASS}`,
    ]);
    assert.deepEqual(
      probe(`@media (max-width: 480px) { .${CARET_CLASS}:hover { outline: 2px; } }`),
      [`lib/ui/other.css: .${CARET_CLASS}:hover`],
    );
    // Псевдокласс в САМОМ файле канонического правила — тоже нарушение: вид у
    // рамки один, вариаций нет.
    assert.deepEqual(probe(`.${CARET_CLASS}:hover { outline: 2px; }`, CSS_REL), [
      `${CSS_REL}: .${CARET_CLASS}:hover`,
    ]);
    // Другой класс с тем же префиксом — не каретка и не нарушение.
    assert.deepEqual(probe(`.${CARET_CLASS}-lite { outline: 2px; }`), []);
  });

  it('второе каноническое правило и его потеря считаются нарушением', () => {
    const duplicate = caretRuleViolations([
      { rel: 'lib/ui/current-element.css', text: `.${CARET_CLASS} { outline: 1px; }` },
      { rel: 'styles/screens/chronicle.css', text: `.${CARET_CLASS} { outline: 2px solid red; }` },
    ]);
    assert.deepEqual(duplicate, [`styles/screens/chronicle.css: .${CARET_CLASS}`]);

    const doubled = caretRuleViolations([
      {
        rel: 'lib/ui/current-element.css',
        text: `.${CARET_CLASS} { outline: 1px; }\n.${CARET_CLASS} { outline: 2px; }`,
      },
    ]);
    assert.equal(doubled.length, 1);
    assert.match(doubled[0]!, /должно быть ровно одно/);

    const missing = caretRuleViolations([
      { rel: 'lib/ui/other.css', text: '.ui-other { color: red; }' },
    ]);
    assert.equal(missing.length, 1);
    assert.match(missing[0]!, /ровно одно/);
  });

  it('класс каретки в экранном модуле считается нарушением', () => {
    const hits = caretClassOutsideUi([
      { rel: 'lib/ui/current-element.ts', text: `const cls = '${CARET_CLASS}';` },
      { rel: 'screens/chronicle/feed.ts', text: `row.classList.add('${CARET_CLASS}');` },
    ]);
    assert.deepEqual(hits, ['screens/chronicle/feed.ts']);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '7cdbb9d686f1a800';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'модуль каретки зависит только от nav-core.ts', hash: '0eca84355da8fd29' },
  { name: 'модуль не перехватывает клавиши и не вешает слушателей', hash: '8bf7d35b0a12ee2e' },
  { name: 'правило .ui-caret-frame объявлено ровно один раз и только в current-element.css', hash: 'f1fb698601404193' },
  { name: 'рамка берёт цвет цепочкой фокуса слоя, без литералов', hash: 'a7ed66ed5d0edcd8' },
  { name: 'класс каретки упоминается только внутри lib/ui', hash: 'f517882f84ca188c' },
  { name: 'чужой импорт в модуле каретки считается нарушением', hash: '31d62aef32655428' },
  { name: 'слушатель клавиатуры в модуле каретки считается нарушением', hash: '942c94c9c107f430' },
  { name: 'псевдоклассы, группировки и вложенность класса каретки — нарушения', hash: '58941d7c478bee1a' },
  { name: 'второе каноническое правило и его потеря считаются нарушением', hash: '78896917b3619816' },
  { name: 'класс каретки в экранном модуле считается нарушением', hash: 'e91efa0291d41c2d' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-caret-module.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
