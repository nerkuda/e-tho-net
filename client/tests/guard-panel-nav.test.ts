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
 *     (единая точка перехвата — `lib/keymap.ts`, ADR `b420b08c`);
 *  4) дерево экранных панелей плоское (элемент af1b8485, редакция 2026-11-28):
 *     вложенных панелей нет, а группы редактора (комментарий, «Задачи», ссылки
 *     и прочие секции) панелями не объявляются и в обход F6 не входят
 *     (требование 80b15fe0).
 *
 * Детекторы проверяются синтетическими пробами: сторож обязан уметь краснеть,
 * а не только быть зелёным. Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles, stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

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

/* ------------------------------------------------------------------ *
 * Регион панели, F6 и прыжки — единственная точка (задача f7a733e6).
 *
 * Правила, которых не было в других сторожах:
 *  • `role="region"` в рендерере ставит только `declarePanel` (`panel-nav.ts`):
 *    декоративный регион или регион на заголовке группы — второй ориентир
 *    в обход дерева панелей (требование cced8e02);
 *  • каждый вызов `declarePanel` передаёт `labelKey` — панель без доступной
 *    подписи не объявляется (требование cced8e02);
 *  • литерал `F6`/`Shift+F6` живёт только в записях реестра (`app.ts`) и
 *    словарях: экранный обработчик `event.key === 'F6'` обходит реестр;
 *  • идентификаторы действий `panel.*` объявлены и привязаны только в
 *    `panel-nav.ts` (панельный уровень) и `app.ts` (F6 и прыжки);
 *  • прыжки `panel.jump.*` — только записи реестра `app.ts`, каждая с
 *    привязкой `binding(...)`; ключи подписи — в словарях.
 *
 * Не дублируется (покрыто другими сторожами): подписи трёх словарей у
 * экранных панелей и снятие панели в teardown — `guard-screen-panels`;
 * поведение региона и inert свёрнутого тела — `panel-nav.test.ts`;
 * единая точка перехвата клавиш — `guard-keymap-single-point`.
 * ------------------------------------------------------------------ */

const REGION_OWNER = PANEL_NAV_REL;

/** Регион объявляется только фасадом: три формы установки роли. */
const REGION_ATTRIBUTE =
  /(?:setAttribute\(\s*['"]role['"]\s*,\s*['"]region['"]\s*\)|\.role\s*=\s*['"]region['"]|role\s*=\s*['"]region['"])/;

/** Литерал клавиши F6 (в реестре записывается массивом `defaultChords`). */
const F6_LITERAL = /(['"`])(?:Shift\+)?F6\1/;

/** Файлы, где литералы F6 — записи реестра и словари, а не обработчики. */
const F6_ALLOWED_FILES = new Set(['app.ts']);
/** Редактор сочетаний: группы действий для списка настройки, не обработчик. */
const JUMP_EDITOR_REL = 'lib/shortcut-editor.ts';
const LOCALES_PREFIX = 'lib/locales/';

/** Модуль словаря локализации: текст клавиши, не обработчик. */
function isLocaleFile(rel: string): boolean {
  return rel.startsWith(LOCALES_PREFIX);
}

/** Нарушения правила «region ставит только declarePanel». */
function regionOwnershipProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (rel === REGION_OWNER) continue;
    if (REGION_ATTRIBUTE.test(stripSourceComments(text))) {
      problems.push(`${rel}: role="region" ставит только ${REGION_OWNER} (declarePanel)`);
    }
  }
  return problems;
}

/**
 * Аргументы-объекты всех вызовов `declarePanel({...})`. Скобки считаются по
 * тексту: в спецификации панели нет ни строк с фигурными скобками, ни вложенных
 * блоков, поэтому балансировка по символам точна (это держит отдельная проверка
 * «вызовы найдены»).
 */
function declarePanelCalls(code: string): string[] {
  const calls: string[] = [];
  for (const match of code.matchAll(/\bdeclarePanel\s*\(\s*\{/g)) {
    const start = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    let index = start;
    for (; index < code.length; index += 1) {
      const char = code[index];
      if (char === '{') depth += 1;
      else if (char === '}') {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    calls.push(code.slice(start, Math.min(index + 1, code.length)));
  }
  return calls;
}

/** Нарушения правила «у каждого declarePanel есть labelKey, фасад ставит подпись». */
function declarePanelLabelProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (rel === PANEL_NAV_REL) continue;
    const code = stripSourceComments(text);
    for (const call of declarePanelCalls(code)) {
      if (!/labelKey\s*:/.test(call)) {
        problems.push(`${rel}: declarePanel без labelKey — панель без доступной подписи`);
      }
    }
  }
  const facade = stripSourceComments(sources.get(PANEL_NAV_REL) ?? '');
  if (!/setAttribute\(\s*'aria-label'\s*,\s*t\(\s*spec\.labelKey\s*\)/.test(facade)) {
    problems.push(`${PANEL_NAV_REL}: declarePanel не ставит aria-label из labelKey`);
  }
  return problems;
}

/** Нарушения правила «литерал F6 — только реестр и словари». */
function f6LiteralProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (F6_ALLOWED_FILES.has(rel) || isLocaleFile(rel)) continue;
    if (F6_LITERAL.test(stripSourceComments(text))) {
      problems.push(`${rel}: литерал F6 вне записей реестра (app.ts) и словарей`);
    }
  }
  return problems;
}

/** Нарушения правила «действия panel.* — только записи реестра». */
function panelActionOwnerProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (rel === PANEL_NAV_REL || rel === 'app.ts') continue;
    const code = stripSourceComments(text);
    const ids = [...code.matchAll(/(?:id\s*:\s*|binding\(\s*)'(panel\.[A-Za-z.]+)'/g)].map(
      (match) => match[1]!,
    );
    for (const id of ids) {
      problems.push(`${rel}: действие ${id} — только запись реестра (${PANEL_NAV_REL}/app.ts)`);
    }
  }
  return problems;
}

/** Нарушения правила «прыжок panel.jump.* — запись реестра с привязкой». */
function jumpRegistryProblems(appSource: string): string[] {
  const code = stripSourceComments(appSource);
  const ids = [...code.matchAll(/id\s*:\s*'(panel\.jump\.[A-Za-z.]+)'/g)].map((match) => match[1]!);
  const bound = [...code.matchAll(/binding\(\s*'(panel\.jump\.[A-Za-z.]+)'/g)].map(
    (match) => match[1]!,
  );
  const problems: string[] = [];
  if (ids.length === 0) problems.push('app.ts: нет записей реестра panel.jump.*');
  for (const id of ids) {
    if (!bound.includes(id)) problems.push(`app.ts: прыжок ${id} без binding(...)`);
  }
  for (const id of bound) {
    if (!ids.includes(id)) problems.push(`app.ts: привязка ${id} без записи реестра`);
  }
  return problems;
}

/**
 * Нарушения правила «panel.jump.* вне реестра не упоминается». Кроме реестра
 * прыжков строку знает только редактор сочетаний — он группирует те же действия
 * для списка настройки (состав сверяется отдельной проверкой).
 */
function jumpLiteralProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (rel === 'app.ts' || rel === JUMP_EDITOR_REL || isLocaleFile(rel)) continue;
    if (/panel\.jump/.test(stripSourceComments(text))) {
      problems.push(`${rel}: panel.jump.* — только записи реестра app.ts и словари`);
    }
  }
  return problems;
}

describe('guard-panel-nav: регион и подпись панели', () => {
  const sources = readAll(['.ts']);

  it('role="region" ставит только declarePanel в panel-nav.ts', () => {
    const problems = regionOwnershipProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('каждый declarePanel передаёт labelKey, подпись ставится фасадом', () => {
    const problems = declarePanelLabelProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('заголовок группы — кнопка disclosure, не регион', () => {
    const code = stripSourceComments(
      fs.readFileSync(path.join(RENDERER, 'lib', 'ui', 'collapsible.ts'), 'utf8'),
    );
    assert.match(code, /header\.setAttribute\(\s*'role'\s*,\s*'button'\s*\)/);
    assert.equal(
      REGION_ATTRIBUTE.test(code),
      false,
      'заголовок группы/секции не объявляется регионом — регион только у панели',
    );
  });

  it('детекторы региона краснеют на декоративном регионе и на панели без подписи', () => {
    assert.deepEqual(
      regionOwnershipProblems(
        new Map([
          [PANEL_NAV_REL, "root.setAttribute('role', 'region');"],
          ['screens/evil.ts', "box.setAttribute('role', 'region');"],
        ]),
      ),
      ['screens/evil.ts: role="region" ставит только lib/ui/panel-nav.ts (declarePanel)'],
    );

    const facade: [string, string] = [
      PANEL_NAV_REL,
      "root.setAttribute('aria-label', t(spec.labelKey));",
    ];
    assert.deepEqual(
      declarePanelLabelProblems(
        new Map([
          facade,
          ['screens/ok.ts', "declarePanel({ id: 'x', labelKey: 'panel.x', root });"],
        ]),
      ),
      [],
    );
    assert.deepEqual(
      declarePanelLabelProblems(
        new Map([facade, ['screens/evil.ts', "declarePanel({ id: 'x', root });"]]),
      ),
      ['screens/evil.ts: declarePanel без labelKey — панель без доступной подписи'],
    );
    assert.ok(
      declarePanelLabelProblems(
        new Map([['screens/evil.ts', "declarePanel({ id: 'x', labelKey: 'panel.x' });"]]),
      ).some((problem) => problem.includes('aria-label')),
      'потеря подписи в фасаде обязана краснить',
    );
  });
});

/**
 * Плоское панельное дерево и «группа — не панель» (элемент af1b8485,
 * редакция 2026-11-28; требование 80b15fe0). Механизм `parentId` остаётся
 * в модуле для порядка обхода, но production-объявления его не используют:
 * вложенных экранных панелей нет, секции редактора — элементы своей панели.
 */
function nestedPanelProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, text] of sources) {
    if (rel === PANEL_NAV_REL) continue;
    for (const call of declarePanelCalls(stripSourceComments(text))) {
      if (/\bparentId\s*:/.test(call)) {
        problems.push(`${rel}: declarePanel с parentId — вложенных экранных панелей нет`);
      }
    }
  }
  return problems;
}

/** Файлы редактора, где группа могла бы стать панелью F6. */
const EDITOR_GROUP_FILES = ['editor/editor.ts', 'editor/group.ts', 'editor/tasks-panel.ts'];

/** Нарушения «группа — не панель»: объявление панели и поле `panel` в группе. */
function groupPanelProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const rel of EDITOR_GROUP_FILES) {
    const text = sources.get(rel);
    if (text === undefined) {
      problems.push(`${rel}: файл не найден`);
      continue;
    }
    const code = stripSourceComments(text);
    if (/\bdeclarePanel\s*\(/.test(code)) {
      problems.push(`${rel}: секции/группы редактора не объявляются панелями`);
    }
    if (/\bpanel\??\s*:\s*\{/.test(code)) {
      problems.push(`${rel}: у GroupSpec нет поля panel — группа живёт внутри панели редактора`);
    }
  }
  return problems;
}

describe('guard-panel-nav: плоское дерево панелей, группы — не панели', () => {
  const sources = readAll(['.ts']);

  it('production-объявления не задают parentId', () => {
    const problems = nestedPanelProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('секции редактора и группы задач панелями не объявляются', () => {
    const problems = groupPanelProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детекторы краснеют на вложенной панели и панели-группе', () => {
    assert.deepEqual(
      nestedPanelProblems(
        new Map([
          ['editor/evil.ts', "declarePanel({ id: 'x', parentId: 'y', labelKey: 'p.x', root });"],
        ]),
      ),
      ['editor/evil.ts: declarePanel с parentId — вложенных экранных панелей нет'],
    );
    assert.deepEqual(
      groupPanelProblems(
        new Map([
          ['editor/editor.ts', "declarePanel({ id: 'x', labelKey: 'p.x', root });"],
          ['editor/group.ts', 'panel?: { id: string };'],
          ['editor/tasks-panel.ts', 'return { panel: { id } };'],
        ]),
      ),
      [
        'editor/editor.ts: секции/группы редактора не объявляются панелями',
        'editor/group.ts: у GroupSpec нет поля panel — группа живёт внутри панели редактора',
        'editor/tasks-panel.ts: у GroupSpec нет поля panel — группа живёт внутри панели редактора',
      ],
    );
  });
});

describe('guard-panel-nav: F6 и прыжки — единственная точка', () => {
  const sources = readAll(['.ts']);

  it('литерал F6 живёт только в записях реестра и словарях', () => {
    const problems = f6LiteralProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('действия panel.* объявлены и привязаны только в реестре', () => {
    const problems = panelActionOwnerProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('каждый прыжок panel.jump.* — запись реестра с привязкой', () => {
    const app = fs.readFileSync(path.join(RENDERER, 'app.ts'), 'utf8');
    const problems = jumpRegistryProblems(app);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('panel.jump.* вне реестра не упоминается', () => {
    const problems = jumpLiteralProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('редактор сочетаний перечисляет ровно те прыжки, что есть в реестре', () => {
    const app = fs.readFileSync(path.join(RENDERER, 'app.ts'), 'utf8');
    const editor = fs.readFileSync(path.join(RENDERER, JUMP_EDITOR_REL), 'utf8');
    const registry = [...app.matchAll(/id\s*:\s*'(panel\.jump\.[A-Za-z.]+)'/g)].map(
      (match) => match[1]!,
    );
    const listed = [...editor.matchAll(/'(panel\.jump\.[A-Za-z.]+)'/g)].map((match) => match[1]!);
    assert.deepEqual(
      [...new Set(listed)].sort(),
      [...new Set(registry)].sort(),
      'группа «прыжки» редактора сочетаний обязана совпадать с реестром app.ts',
    );
  });

  it('детекторы F6 и прыжков краснеют на экранном обработчике и забытой привязке', () => {
    assert.deepEqual(
      f6LiteralProblems(
        new Map([
          ['app.ts', "defaultChords: ['F6'],"],
          ['lib/locales/ru.ts', "'keymap.key.f6': 'F6',"],
        ]),
      ),
      [],
    );
    assert.deepEqual(
      f6LiteralProblems(new Map([['screens/evil.ts', "if (event.key === 'F6') go();"]])),
      ['screens/evil.ts: литерал F6 вне записей реестра (app.ts) и словарей'],
    );

    assert.deepEqual(
      panelActionOwnerProblems(
        new Map([
          [PANEL_NAV_REL, "id: 'panel.enter',"],
          ['app.ts', "id: 'panel.next',"],
          ['screens/evil.ts', "id: 'panel.enter',"],
        ]),
      ),
      [
        'screens/evil.ts: действие panel.enter — только запись реестра (lib/ui/panel-nav.ts/app.ts)',
      ],
    );

    assert.deepEqual(
      jumpRegistryProblems("id: 'panel.jump.feed',\nbinding('panel.jump.feed', () => go());"),
      [],
    );
    assert.deepEqual(
      jumpRegistryProblems("id: 'panel.jump.feed',\nbinding('panel.jump.search', () => go());"),
      [
        'app.ts: прыжок panel.jump.feed без binding(...)',
        'app.ts: привязка panel.jump.search без записи реестра',
      ],
    );
    assert.ok(
      jumpRegistryProblems('const x = 1;').some((problem) => problem.includes('нет записей')),
      'потеря всех прыжков обязана краснить',
    );
    assert.deepEqual(
      jumpLiteralProblems(
        new Map([
          ['app.ts', "id: 'panel.jump.feed',"],
          [JUMP_EDITOR_REL, "'panel.jump.feed',"],
          ['screens/evil.ts', "runAction('panel.jump.feed');"],
        ]),
      ),
      ['screens/evil.ts: panel.jump.* — только записи реестра app.ts и словари'],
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
const SELF_SOURCE_SKELETON_HASH = '16436e0aab342e75';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'класс рамки ставит только panel-nav.ts, правило — одно в panel-nav.css', hash: '0903d0fb2e828a20' },
  { name: 'рамка — inset-кольцо экранного токена без литеральных цветов', hash: '3c82385b7c0cf19d' },
  { name: 'детекторы краснеют на чужом правиле и на потере класса', hash: '3c227736b438c68e' },
  { name: 'детектор вида краснеет на литеральном цвете и внешнем кольце', hash: '62a3926085c8e9c1' },
  { name: 'все клавиши — записи реестра и привязки binding(...) контекста panel-level', hash: '5ee20a1c271fc405' },
  { name: 'все объявленные действия панельного уровня доступны по предикату режима', hash: 'bcc2bdfc54d66911' },
  { name: 'детектор клавиатурной модели краснеет на собственном keydown и литеральном chord', hash: '2be4caab26da276e' },
  { name: 'role="region" ставит только declarePanel в panel-nav.ts', hash: 'f86f5a8c122962e8' },
  { name: 'каждый declarePanel передаёт labelKey, подпись ставится фасадом', hash: 'e8a62f1b534122b6' },
  { name: 'заголовок группы — кнопка disclosure, не регион', hash: 'f5546977d8f8e2f0' },
  { name: 'детекторы региона краснеют на декоративном регионе и на панели без подписи', hash: '1ad96f68607b6bcb' },
  { name: 'production-объявления не задают parentId', hash: '2a971710cf0dba9d' },
  { name: 'секции редактора и группы задач панелями не объявляются', hash: '1b4b402788293a12' },
  { name: 'детекторы краснеют на вложенной панели и панели-группе', hash: '8525a7da3bdd22d7' },
  { name: 'литерал F6 живёт только в записях реестра и словарях', hash: 'fd21e576a77ebe26' },
  { name: 'действия panel.* объявлены и привязаны только в реестре', hash: 'f4dc88165527277b' },
  { name: 'каждый прыжок panel.jump.* — запись реестра с привязкой', hash: '89b99830539b8bca' },
  { name: 'panel.jump.* вне реестра не упоминается', hash: 'f0d3c592056241ad' },
  { name: 'редактор сочетаний перечисляет ровно те прыжки, что есть в реестре', hash: '02f892e0988b602a' },
  { name: 'детекторы F6 и прыжков краснеют на экранном обработчике и забытой привязке', hash: 'd6ac4a7e4c370693' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-panel-nav.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
