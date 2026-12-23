/**
 * Сторож скрытия атрибутом `hidden` (задача d0526b73; грабля d61b0cb9).
 *
 * Правило: если элемент скрывается атрибутом `hidden` (`x.hidden = true`,
 * `x.setAttribute('hidden', …)`, `x.toggleAttribute('hidden')`), а авторский
 * CSS-класс этого элемента задаёт `display`, то без явного правила `[hidden]`
 * (`.класс[hidden]` или `тег[hidden]`) атрибут не работает: браузерное
 * `[hidden] { display: none }` — правило user-agent, и любое авторское
 * `display` перебивает его. Так сплиттер «Комментарий / Задачи» оставался
 * видимым при `hidden` (ошибка a869edd7), а строка замены поиска
 * (`replaceRow`, Ctrl+F в комментарии) была видна всегда (эта задача).
 *
 * Разбор статический — по образцу `guard-splitter.test.ts`:
 *   • элемент сопоставляется с классами по объявлению `const x = div('a b')`
 *     / `el('tag', 'a b')` / `span('', 'a b')` / `splitterElement('a b')`;
 *   • скрытие — по присваиванию `x.hidden` / `x.setAttribute('hidden')` /
 *     `x.toggleAttribute('hidden')` в том же файле;
 *   • класс `hidden` пропускается: он сам задаёт `display: none !important`
 *     (`styles/tokens.css`), то есть скрытие через класс, а не через атрибут.
 *
 * Границы (сознательно, чтобы не давать ложных тревог): элементы, полученные
 * через `querySelector`, и правила-предки вида `.панель [hidden]` не
 * анализируются — принадлежность элемента к предку статически не определить.
 * Для нового скрываемого класса нужен явный контракт `.класс[hidden]` в его
 * CSS-модуле; сторож подскажет, если его нет.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';
import { RENDERER_ROOT } from './renderer-css.js';

/** Одно правило CSS: последний составной селектор решает, к кому применяется `display`. */
interface CssRule {
  /** Исходный селектор (для сообщения). */
  selector: string;
  /** Последний составной селектор: `a .b > c` → `c`. */
  last: string;
  /** Значения `display` в теле правила. */
  display: readonly string[];
  /** Файл CSS относительно рендерера. */
  file: string;
}

/** Объявление элемента с классами в TS-файле. */
interface ElementDecl {
  /** Тег (`button`, `img`, …); пустая строка — фабрика без тега. */
  tag: string;
  classes: readonly string[];
}

/** Нарушение правила. */
export interface HiddenDisplayViolation {
  /** TS-файл относительно рендерера. */
  file: string;
  /** Строка присваивания `hidden` (с 1). */
  line: number;
  /** Имя переменной элемента. */
  element: string;
  /** Класс, задающий `display` без `[hidden]`. */
  cssClass: string;
  /** CSS-правило с `display` (для сообщения). */
  selector: string;
  /** CSS-файл относительно рендерера. */
  cssFile: string;
}

const TS_EXT = '.ts';
const CSS_EXT = '.css';

/** Все файлы с указанным расширением под корнем. */
function listFiles(root: string, extension: string): string[] {
  const out: string[] = [];
  const stack = [path.resolve(root)];
  while (stack.length > 0) {
    const dir = stack.pop()!;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (entry.name.endsWith(extension)) out.push(abs);
    }
  }
  return out.sort();
}

/** Относительный путь с прямыми слешами. */
function relOf(root: string, file: string): string {
  return path.relative(root, file).replace(/\\/g, '/');
}

/** Правила CSS: комментарии вырезаны, `display` собран по телам. */
function readCssRules(root: string): CssRule[] {
  const rules: CssRule[] = [];
  for (const file of listFiles(root, CSS_EXT)) {
    const text = fs.readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    for (const match of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const display = [...match[2]!.matchAll(/display\s*:\s*([^;]+)/g)].map((m) => m[1]!.trim());
      if (display.length === 0) continue;
      for (const selector of match[1]!.split(',')) {
        const normalized = selector.trim().replace(/\s+/g, ' ');
        if (normalized === '') continue;
        // display применяется к последнему составному селектору (после
        // пробелов и комбинаторов): `.a .b` задаёт вид `.b`, не `.a`.
        const last = normalized.split(/\s*[>+~]\s*|\s+/).filter(Boolean).pop() ?? '';
        rules.push({ selector: normalized, last, display, file: relOf(root, file) });
      }
    }
  }
  return rules;
}

/**
 * Объявления элементов `const x = div('a b')` / `el('tag', 'a b')` и т.п.:
 * ключ — `файл::переменная`. Шаблон намеренно узкий: только статические
 * строковые литералы классов, без вычисляемых выражений.
 */
function readDeclarations(root: string): Map<string, ElementDecl> {
  const declarations = new Map<string, ElementDecl>();
  const pattern =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:div|span|el|splitterElement)\(\s*(?:'([^']*)'\s*,\s*)?'([^']*)'/g;
  for (const file of listFiles(root, TS_EXT)) {
    const rel = relOf(root, file);
    const text = stripSourceComments(fs.readFileSync(file, 'utf8'));
    for (const match of text.matchAll(pattern)) {
      declarations.set(`${rel}::${match[1]}`, {
        tag: match[2] ?? '',
        classes: match[3]!.split(/\s+/).filter(Boolean),
      });
    }
  }
  return declarations;
}

/** Экранирование строки для регулярки. */
function escapeRe(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Нарушения правила: класс элемента задаёт `display` (не `none`) и при этом
 * нет явного `[hidden]`-контракта для этого класса или тега элемента.
 */
export function findHiddenDisplayViolations(root: string = RENDERER_ROOT): HiddenDisplayViolation[] {
  const rules = readCssRules(root);
  const declarations = readDeclarations(root);
  const violations: HiddenDisplayViolation[] = [];
  const hiddenAssign =
    /\b([A-Za-z_$][\w$]*)\.(hidden\s*=|setAttribute\(\s*'hidden'|toggleAttribute\(\s*'hidden')/g;

  for (const file of listFiles(root, TS_EXT)) {
    const rel = relOf(root, file);
    const text = stripSourceComments(fs.readFileSync(file, 'utf8'));
    for (const match of text.matchAll(hiddenAssign)) {
      const element = match[1]!;
      const declaration = declarations.get(`${rel}::${element}`);
      if (declaration === undefined) continue;
      const line = text.slice(0, match.index ?? 0).split('\n').length;
      for (const cssClass of declaration.classes) {
        // Класс `hidden` — сам скрывает (`display: none !important`).
        if (cssClass === 'hidden') continue;
        const classRe = new RegExp(`\\.${escapeRe(cssClass)}(?![\\w-])`);
        // display может приходить и от тега: `button { display: inline-flex }`.
        const tagRe =
          declaration.tag === ''
            ? null
            : new RegExp(`^${escapeRe(declaration.tag)}(?:[.#:\\[]|$)`);
        const applies = (last: string): boolean =>
          classRe.test(last) || (tagRe !== null && tagRe.test(last));
        const shown = rules.find(
          (rule) => applies(rule.last) && rule.display.some((value) => value.trim() !== 'none'),
        );
        if (shown === undefined) continue;
        const covered = rules.some(
          (rule) =>
            rule.last.includes('[hidden]') &&
            (classRe.test(rule.last) ||
              (declaration.tag !== '' &&
                new RegExp(`^${escapeRe(declaration.tag)}(?:\\[|$)`).test(rule.last))),
        );
        if (covered) continue;
        violations.push({
          file: rel,
          line,
          element,
          cssClass,
          selector: shown.selector,
          cssFile: shown.file,
        });
      }
    }
  }
  return violations;
}

/** Читаемое перечисление нарушений для сообщения об ошибке. */
function describeViolations(violations: readonly HiddenDisplayViolation[]): string {
  return violations
    .map(
      (v) =>
        `  • ${v.file}:${v.line} — ${v.element}.hidden: класс .${v.cssClass} задаёт display ` +
        `(${v.cssFile}: ${v.selector}) без правила [hidden]`,
    )
    .join('\n');
}

describe('guard: скрытие атрибутом hidden не перебивается авторским display (d0526b73)', () => {
  it('у каждого скрываемого через hidden элемента класс с display имеет [hidden]-контракт', () => {
    const violations = findHiddenDisplayViolations();
    assert.deepEqual(
      violations,
      [],
      'атрибут hidden перебит авторским display — элемент останется видимым ' +
        `(грабля d61b0cb9). Добавь в CSS-модуль класса правило «\`.класс[hidden] { display: none }\`»:\n${describeViolations(violations)}`,
    );
  });

  it('сторож разбирает реальные места рендерера (не вакуумный)', () => {
    // Сторож обязан видеть пары «элемент с hidden ↔ классы»: иначе пустой
    // список нарушений ничего не доказывает.
    const rules = readCssRules(RENDERER_ROOT);
    const contract = rules.find(
      (rule) => rule.last === '.ui-task-subgroup-icon[hidden]' && rule.display.includes('none'),
    );
    assert.ok(contract !== undefined, 'контракт `.ui-task-subgroup-icon[hidden]` найден в CSS');
    const declarations = readDeclarations(RENDERER_ROOT);
    const icon = declarations.get('lib/ui/task-panel.ts::icon');
    assert.ok(icon !== undefined, 'объявление `const icon = span(…, \'ui-task-subgroup-icon\')` разобрано');
    assert.ok(icon!.classes.includes('ui-task-subgroup-icon'), 'класс скрываемого элемента распознан');
  });

  it('нарушение краснеет, контракт [hidden] и тег button[hidden] снимают его', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-guard-hidden-'));
    try {
      fs.mkdirSync(path.join(dir, 'screens'), { recursive: true });
      const ts = path.join(dir, 'screens', 'probe.ts');
      const css = path.join(dir, 'probe.css');
      fs.writeFileSync(ts, ["const row = div('mutant-row');", 'row.hidden = true;'].join('\n'));
      fs.writeFileSync(css, '.mutant-row { display: flex; }');
      assert.equal(findHiddenDisplayViolations(dir).length, 1, 'display без [hidden] — нарушение');

      fs.writeFileSync(css, '.mutant-row { display: flex; }\n.mutant-row[hidden] { display: none; }');
      assert.equal(findHiddenDisplayViolations(dir).length, 0, 'контракт `.класс[hidden]` снимает нарушение');

      fs.writeFileSync(ts, ["const btn = el('button', 'mutant-btn');", 'btn.hidden = true;'].join('\n'));
      fs.writeFileSync(css, 'button { display: inline-flex; }');
      assert.equal(findHiddenDisplayViolations(dir).length, 1, 'кнопка без button[hidden] — нарушение');

      fs.writeFileSync(css, 'button { display: inline-flex; }\nbutton[hidden] { display: none; }');
      assert.equal(findHiddenDisplayViolations(dir).length, 0, 'тег-контракт `button[hidden]` снимает нарушение');

      // Комментарии не считаются кодом: ни в TS, ни в CSS.
      fs.writeFileSync(css, '.mutant-row { /* display: flex */ }');
      fs.writeFileSync(ts, ["const row = div('mutant-row');", '// row.hidden = true;'].join('\n'));
      assert.equal(findHiddenDisplayViolations(dir).length, 0, 'закомментированные строки пропускаются');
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
const SELF_SOURCE_SKELETON_HASH = 'dc26f418605e0989';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'у каждого скрываемого через hidden элемента класс с display имеет [hidden]-контракт', hash: '3036b529b3154b53' },
  { name: 'сторож разбирает реальные места рендерера (не вакуумный)', hash: 'e6d612518f733c49' },
  { name: 'нарушение краснеет, контракт [hidden] и тег button[hidden] снимают его', hash: '7e4ca6160b9a7153' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-hidden-attribute.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
