/**
 * Сторож двухуровневой панельной навигации (ТП 5, ADR `5480424c`, требования
 * `7cf92fd8`/`53f3b026`, задача 7a3e8ded).
 *
 * Правила:
 *  1) рамку панельного уровня `ui-panel-current` ставит и снимает ТОЛЬКО
 *     `lib/ui/panel-nav.ts`, вид — одно правило в `lib/ui/panel-nav.css`; экран,
 *     красящий панель сам, обходит единственного владельца режима;
 *  2) рамка — inset-кольцо экранного токена `--layer-focus-ring-screen` без
 *     литеральных цветов (требование c19cbb81, снимок guard-focus-token-usage);
 *  3) клавиши панельного уровня (Enter/Tab/Shift+Tab/Escape/Space/Ctrl+↑↓/стрелки)
 *     — записи реестра действий и привязки `binding(...)` контекста `panel-level`;
 *     собственных `keydown`-обработчиков и литеральных сочетаний в модуле нет
 *     (единая точка перехвата — `lib/keymap.ts`, ADR `b420b08c`).
 *
 * Детекторы проверяются синтетическими пробами: сторож обязан уметь краснеть,
 * а не только быть зелёным. Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles } from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const PANEL_NAV_REL = 'lib/ui/panel-nav.ts';
const PANEL_CSS_REL = 'lib/ui/panel-nav.css';
const FRAME_CLASS = 'ui-panel-current';
const SCREEN_TOKEN = '--layer-focus-ring-screen';
const PANEL_CONTEXT_ID = 'panel-level';

/** Все файлы рендерера с расширениями: путь (posix от `renderer/`) → текст. */
function readAll(extensions: string[]): Map<string, string> {
  const files = new Map<string, string>();
  for (const abs of listSourceFiles(RENDERER, { extensions })) {
    const rel = path.relative(RENDERER, abs).split(path.sep).join('/');
    files.set(rel, fs.readFileSync(abs, 'utf8'));
  }
  return files;
}

/** Класс рамки как ТОКЕН селектора/строки: `ui-panel-current`, не `ui-panel-current-x`. */
const FRAME_CLASS_TOKEN = new RegExp(`(?:^|[^\\w-])${FRAME_CLASS}(?![\\w-])`);

/** Прелюдии CSS-правил (включая вложенные), комментарии вырезаны. */
function rulePreludes(css: string): string[] {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  return [...code.matchAll(/([^{}]+)\{/g)].map((match) => match[1]!.trim().replace(/\s+/g, ' '));
}

/**
 * Нарушения единственности рамки панельного уровня: ровно одно правило
 * `.ui-panel-current` в `lib/ui/panel-nav.css`; в прочих CSS селекторов с
 * классом нет; в TS строку класса знает только `panel-nav.ts`.
 */
function frameOwnershipProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  let canonical = 0;
  for (const [rel, text] of sources) {
    if (rel.endsWith('.css')) {
      for (const prelude of rulePreludes(text)) {
        if (!FRAME_CLASS_TOKEN.test(prelude)) continue;
        if (rel === PANEL_CSS_REL && prelude === `.${FRAME_CLASS}`) {
          canonical += 1;
          continue;
        }
        problems.push(`${rel}: ${prelude}`);
      }
      continue;
    }
    if (rel.endsWith('.ts') && rel !== PANEL_NAV_REL && text.includes(FRAME_CLASS)) {
      problems.push(`${rel}: класс рамки ставит только ${PANEL_NAV_REL}`);
    }
  }
  if (canonical !== 1) {
    problems.push(
      `${PANEL_CSS_REL}: правило .${FRAME_CLASS} должно быть ровно одно (${canonical})`,
    );
  }
  return problems;
}

/** Тело правила по точному селектору (`null` — правила нет). */
function ruleBody(css: string, selector: string): string | null {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([^}]*)\\}`).exec(code);
  return match?.[1] ?? null;
}

/** Нарушения вида рамки: токен экранного кольца, inset-offset, без литералов. */
function frameStyleProblems(css: string): string[] {
  const problems: string[] = [];
  const body = ruleBody(css, `.${FRAME_CLASS}`);
  if (body === null) return [`${PANEL_CSS_REL}: нет правила .${FRAME_CLASS}`];
  if (!/outline\s*:[^;]*var\(\s*--layer-focus-ring-screen\s*,/.test(body)) {
    problems.push(`.${FRAME_CLASS}: outline должен брать ${SCREEN_TOKEN}`);
  }
  if (!/outline-offset\s*:\s*calc\(\s*-1\s*\*\s*var\(\s*--focus-ring-width\s*\)\s*\)/.test(body)) {
    problems.push(
      `.${FRAME_CLASS}: рамка панельного уровня — inset (отрицательный outline-offset)`,
    );
  }
  if (/#[0-9a-f]{3,8}\b|\b(?:rgb|hsl)\(/i.test(body)) {
    problems.push(`.${FRAME_CLASS}: литеральные цвета запрещены`);
  }
  return problems;
}

/** Идентификаторы действий, объявленных записями реестра в модуле. */
function declaredActionIds(source: string): string[] {
  return [...source.matchAll(/id:\s*'(panel\.[A-Za-z.]+)'/g)].map((match) => match[1]!);
}

/** Идентификаторы действий, привязанных через `binding(...)` в модуле. */
function boundActionIds(source: string): string[] {
  return [...source.matchAll(/binding\(\s*'(panel\.[A-Za-z.]+)'/g)].map((match) => match[1]!);
}

/**
 * Нарушения клавиатурной модели: контекст панельного уровня объявлен, все его
 * привязки — `binding(...)` (без литеральных `chord`), наборы объявленных и
 * привязанных действий совпадают, собственного `keydown`-перехвата нет.
 */
function keyboardModelProblems(source: string): string[] {
  const problems: string[] = [];
  if (!source.includes(`'${PANEL_CONTEXT_ID}'`)) {
    problems.push(`нет контекста "${PANEL_CONTEXT_ID}"`);
  }
  if (/addEventListener\??\.?\(\s*['"]keydown['"]/.test(source)) {
    problems.push('собственный keydown-обработчик: клавиши идут через lib/keymap');
  }
  if (/\bchord\s*:/.test(source)) {
    problems.push('литеральное сочетание: привязка панельного уровня — только binding(...)');
  }
  const declared = declaredActionIds(source);
  const bound = boundActionIds(source);
  if (declared.length === 0) problems.push('нет записей реестра panel.*');
  const missingBinding = declared.filter((id) => !bound.includes(id));
  const withoutAction = bound.filter((id) => !declared.includes(id));
  if (missingBinding.length > 0) {
    problems.push(`действия без привязки: ${missingBinding.join(', ')}`);
  }
  if (withoutAction.length > 0) {
    problems.push(`привязки без записи реестра: ${withoutAction.join(', ')}`);
  }
  return problems;
}

describe('guard-panel-nav: рамка панельного уровня', () => {
  const sources = readAll(['.ts', '.css']);

  it('класс рамки ставит только panel-nav.ts, правило — одно в panel-nav.css', () => {
    const problems = frameOwnershipProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('рамка — inset-кольцо экранного токена без литеральных цветов', () => {
    const css = sources.get(PANEL_CSS_REL) ?? '';
    const problems = frameStyleProblems(css);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детекторы краснеют на чужом правиле и на потере класса', () => {
    const canonical = new Map([
      [PANEL_CSS_REL, `.${FRAME_CLASS} { outline: 2px solid var(${SCREEN_TOKEN}); }`],
      [PANEL_NAV_REL, `const cls = '${FRAME_CLASS}';`],
    ]);
    assert.deepEqual(frameOwnershipProblems(canonical), []);

    const foreign = new Map(canonical);
    foreign.set('styles/screens/other.css', `.${FRAME_CLASS} { outline: 1px; }`);
    assert.ok(
      frameOwnershipProblems(foreign).some((problem) => problem.includes('other.css')),
      'чужое правило обязано краснить',
    );

    const foreignTs = new Map(canonical);
    foreignTs.set('screens/other.ts', `root.classList.add('${FRAME_CLASS}');`);
    assert.ok(
      frameOwnershipProblems(foreignTs).some((problem) => problem.includes('other.ts')),
      'класс в экранном модуле обязан краснить',
    );

    const missing = new Map([[PANEL_CSS_REL, '.ui-panel { min-width: 0; }']]);
    assert.ok(
      frameOwnershipProblems(missing).some((problem) => problem.includes('ровно одно')),
      'потеря правила обязана краснить',
    );
  });

  it('детектор вида краснеет на литеральном цвете и внешнем кольце', () => {
    assert.deepEqual(
      frameStyleProblems(
        `.${FRAME_CLASS} { outline: 2px solid var(${SCREEN_TOKEN}, var(--accent)); ` +
          'outline-offset: calc(-1 * var(--focus-ring-width)); }',
      ),
      [],
    );
    assert.ok(
      frameStyleProblems(`.${FRAME_CLASS} { outline: 2px solid red; outline-offset: -2px; }`)
        .length >= 2,
      'литерал и внешняя рамка — нарушения',
    );
  });
});

describe('guard-panel-nav: клавиши панельного уровня', () => {
  it('все клавиши — записи реестра и привязки binding(...) контекста panel-level', () => {
    const source = fs.readFileSync(path.join(RENDERER, PANEL_NAV_REL), 'utf8');
    const problems = keyboardModelProblems(source);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('все объявленные действия панельного уровня доступны по предикату режима', () => {
    const source = fs.readFileSync(path.join(RENDERER, PANEL_NAV_REL), 'utf8');
    const defs = [
      ...source.matchAll(/id:\s*'(panel\.[A-Za-z.]+)'[\s\S]*?enabled:\s*isPanelLevelActive/g),
    ];
    assert.equal(
      defs.length,
      declaredActionIds(source).length,
      'у каждой записи panel.* условие «панельный уровень активен»',
    );
  });

  it('детектор клавиатурной модели краснеет на собственном keydown и литеральном chord', () => {
    const good = [
      `const PANEL_LEVEL_CONTEXT_ID = 'panel-level';`,
      `export const PANEL_ACTION_DEFS = [{ id: 'panel.enter', enabled: isPanelLevelActive }];`,
      `defineKeyContext({ id: 'panel-level', bindings: [binding('panel.enter', run)] });`,
    ].join('\n');
    assert.deepEqual(keyboardModelProblems(good), []);

    assert.ok(
      keyboardModelProblems(`${good}\nroot.addEventListener('keydown', handler);`).some((problem) =>
        problem.includes('keydown'),
      ),
      'локальный keydown обязан краснить',
    );
    assert.ok(
      keyboardModelProblems(
        `const PANEL_LEVEL_CONTEXT_ID = 'panel-level';\n` +
          `bindings: [{ command: 'panel.enter', chord: 'Enter', run }];`,
      ).some((problem) => problem.includes('литеральное сочетание')),
      'литеральный chord обязан краснить',
    );
    assert.ok(
      keyboardModelProblems(
        `const PANEL_LEVEL_CONTEXT_ID = 'panel-level';\n` +
          `export const ACTIONS = [{ id: 'panel.enter' }];\n` +
          `bindings: [binding('panel.escape', run)];`,
      ).some((problem) => problem.includes('без привязки')),
      'действие без привязки обязано краснить',
    );
  });
});
