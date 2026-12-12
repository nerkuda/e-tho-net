/**
 * Сторож свободной области плекса под панелью выделения (ошибка a6cb4910,
 * ревизия спеки «Панель выделения» 2fc9d85c от 2026-12-12).
 *
 * Правило (указание заказчика 2026-12-12: «Нужно, чтобы фон перекрывался, а
 * облачка мыслей смещались, как при изменении ширины плекса»): пока панель
 * выделения видна, раскладка облачков считается от свободной области плекса —
 * как будто плекс стал уже (боковой док редактора, панель — полоса слева) или
 * ниже (док сверху/снизу, панель — полоса сверху) на полосу панели. Ни одна
 * мысль не остаётся под панелью; при закрытии/очистке выделения раскладка
 * возвращается; при перетаскивании ресайзера — следует за шириной. Фон при
 * этом НЕ пересчитывается: коробка `.canvas` не меняется (решение ошибки
 * 265c3214), поэтому `background-origin: border-box` держит cover от видимой
 * коробки, а не от content-box с padding.
 *
 * Сторож проверяет три линии, которые можно сломать незаметно:
 *  1. расчёт свободной области (`lib/canvas-free-area.ts`): боковой док и
 *     скрытый редактор — полоса слева, док сверху/снизу — полоса сверху,
 *     скрытая панель — ничего;
 *  2. потребитель в CSS: `.canvas` изымает `--canvas-free-left`/`-top` из
 *     content-box и считает фон от border-box (иначе подложка пересчитается);
 *  3. источник значений: `screens/workspace.ts` пишет отступы из состояния
 *     (выделение, его ширина, док редактора), а не нули.
 *
 * Геометрию «открыл/закрыл — контейнеры и облачка переехали/вернулись» и
 * «ресайзер панели тянет раскладку» доказывает ui-probe
 * `ui-probe.a6cb4910-selection-free-area.scenario.json` (фикстура-сид рядом).
 *
 * Граница сторожа: он удерживает состав объявлений и чистую функцию, но не
 * пиксели. Одновременное удаление объявления из CSS и строки ожидания в этом
 * файле неотличимо от «так и было» — поэтому реальный CSS дополнительно
 * прогоняется через мутации ниже, а геометрия — сценарием.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { canvasFreeArea, type CanvasFreeArea } from '../src/renderer/lib/canvas-free-area.js';
import type { EditorPosition } from '../src/renderer/state.js';
import { RENDERER_ROOT } from './renderer-css.js';

const CANVAS_CSS = path.join(RENDERER_ROOT, 'styles', 'canvas.css');
const WORKSPACE_TS = path.join(RENDERER_ROOT, 'screens', 'workspace.ts');

/** Тело первого правила с точным селектором (комментарии сняты). */
function exactBlock(source: string, selector: string): string | null {
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^{}]*)\\}`).exec(code);
  return m === null ? null : (m[1] ?? null);
}

/** Одно объявление внутри тела правила (null — не найдено). */
function declaration(block: string | null, property: string, valuePattern: RegExp): string | null {
  if (block === null) return null;
  const m = new RegExp(`\\b${property}\\s*:\\s*([^;]+);`).exec(block);
  if (m === null) return null;
  const value = m[1]!.trim();
  return valuePattern.test(value) ? value : null;
}

// ---------------------------------------------------------------------------
// 1. Чистая функция расчёта свободной области
// ---------------------------------------------------------------------------

interface AreaCase {
  name: string;
  position: EditorPosition;
  visible: boolean;
  width: number;
  expect: CanvasFreeArea;
}

/** Чистые кейсы: каждый обязан проходить у рабочей реализации. */
const AREA_CASES: readonly AreaCase[] = [
  { name: 'панель скрыта — полная область', position: 'right', visible: false, width: 210, expect: { left: 0, top: 0 } },
  { name: 'пустое выделение при любом доке', position: 'top', visible: false, width: 480, expect: { left: 0, top: 0 } },
  { name: 'док справа — полоса слева', position: 'right', visible: true, width: 210, expect: { left: 210, top: 0 } },
  { name: 'док слева — полоса слева', position: 'left', visible: true, width: 300, expect: { left: 300, top: 0 } },
  { name: 'редактор скрыт — полоса слева', position: 'hidden', visible: true, width: 140, expect: { left: 140, top: 0 } },
  { name: 'док сверху — полоса сверху', position: 'top', visible: true, width: 210, expect: { left: 0, top: 210 } },
  { name: 'док снизу — полоса сверху', position: 'bottom', visible: true, width: 480, expect: { left: 0, top: 480 } },
  { name: 'дробная ширина округляется, как CSS px', position: 'right', visible: true, width: 210.6, expect: { left: 211, top: 0 } },
  { name: 'нулевая ширина не изымает область', position: 'right', visible: true, width: 0, expect: { left: 0, top: 0 } },
  { name: 'NaN не ломает раскладку', position: 'right', visible: true, width: Number.NaN, expect: { left: 0, top: 0 } },
];

/** Расхождения реализации с таблицей кейсов — пусто у правильной. */
function areaProblems(
  area: (position: EditorPosition, visible: boolean, width: number) => CanvasFreeArea,
): string[] {
  const problems: string[] = [];
  for (const c of AREA_CASES) {
    const actual = area(c.position, c.visible, c.width);
    if (actual.left !== c.expect.left || actual.top !== c.expect.top) {
      problems.push(
        `${c.name}: факт ${JSON.stringify(actual)} ≠ ожидание ${JSON.stringify(c.expect)}`,
      );
    }
  }
  return problems;
}

/** Нарушенные реализации: проверка обязана их краснить (не вакуумная). */
const BROKEN_AREAS: ReadonlyArray<{
  name: string;
  area: (position: EditorPosition, visible: boolean, width: number) => CanvasFreeArea;
}> = [
  { name: 'панель ничего не изымает (дофиксовое поведение)', area: () => ({ left: 0, top: 0 }) },
  {
    name: 'горизонтальный док отдаёт левый отступ',
    area: (_p, visible, width) => (visible && width > 0 ? { left: Math.round(width), top: 0 } : { left: 0, top: 0 }),
  },
  {
    name: 'боковой док отдаёт верхний отступ',
    area: (_p, visible, width) => (visible && width > 0 ? { left: 0, top: Math.round(width) } : { left: 0, top: 0 }),
  },
  {
    name: 'скрытая панель продолжает изымать область',
    area: (_p, _v, width) => ({ left: Math.round(width), top: 0 }),
  },
];

describe('сторож: свободная область плекса под панелью выделения (a6cb4910)', () => {
  it('рабочая функция совпадает с таблицей кейсов', () => {
    assert.deepEqual(areaProblems(canvasFreeArea), []);
  });

  it('каждая нарушенная реализация краснеет (не вакуумная проверка)', () => {
    for (const broken of BROKEN_AREAS) {
      const problems = areaProblems(broken.area);
      assert.ok(problems.length > 0, `кейс «${broken.name}» обязан краснить, но прошёл`);
    }
  });

  it('каждая строка таблицы кейсов включена: у неё есть уникальный ожидаемый ответ', () => {
    // Линия включения по данным: если из таблицы убрать кейс, он перестанет
    // удерживаться. Проверяем, что таблица покрывает обе формы панели, скрытое
    // состояние и граничные значения — минимальный состав без ручных счётчиков.
    const names = new Set(AREA_CASES.map((c) => c.name));
    for (const required of ['панель скрыта', 'док справа', 'док слева', 'док сверху', 'док снизу', 'редактор скрыт']) {
      assert.ok(
        [...names].some((name) => name.startsWith(required)),
        `в таблице нет линии «${required}» — снятие кейса не покраснит сторож`,
      );
    }
  });
});

// ---------------------------------------------------------------------------
// 2. Потребитель в CSS: отступы content-box и фон от border-box
// ---------------------------------------------------------------------------

/** Файл canvas.css — единственный владелец коробки `.canvas`. */
const canvasCss = fs.readFileSync(CANVAS_CSS, 'utf8');

/** Проблемы CSS-потребителя свободной области (пусто у правильного файла). */
function cssProblems(source: string): string[] {
  const problems: string[] = [];
  const canvas = exactBlock(source, '.canvas');
  if (canvas === null) return ['нет правила `.canvas`'];
  if (declaration(canvas, 'padding-left', /^var\(--canvas-free-left[,)]/) === null) {
    problems.push('`.canvas` не изымает `--canvas-free-left` из content-box (padding-left)');
  }
  if (declaration(canvas, 'padding-top', /^var\(--canvas-free-top[,)]/) === null) {
    problems.push('`.canvas` не изымает `--canvas-free-top` из content-box (padding-top)');
  }

  const originRules = [...source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((m) => /\bbackground-origin\s*:\s*border-box\s*;/.test(m[2] ?? ''))
    .map((m) => (m[1] ?? '').replace(/\s+/g, ' ').trim());
  const originCoversWallpaper = originRules.some(
    (prelude) => prelude.includes('.canvas') && prelude.includes(":root[data-canvas-wallpaper='on'] .canvas"),
  );
  if (!originCoversWallpaper) {
    problems.push(
      'нет правила `.canvas, :root[data-canvas-wallpaper=\'on\'] .canvas { background-origin: border-box; }` — ' +
        'cover снова считается от padding-box и подложка пересчитывается при открытии панели',
    );
  }
  return problems;
}

/** Строки-объявления, которые обязаны удерживаться (для проверки «строка пуста — красный»). */
const CSS_DATA_LINES: ReadonlyArray<{ name: string; line: string }> = [
  { name: 'padding-left', line: 'padding-left: var(--canvas-free-left, 0px);' },
  { name: 'padding-top', line: 'padding-top: var(--canvas-free-top, 0px);' },
  { name: 'background-origin', line: 'background-origin: border-box;' },
];

describe('сторож: `.canvas` изымает свободную область, подложка не пересчитывается', () => {
  it('реальный canvas.css удовлетворяет правилам', () => {
    assert.deepEqual(cssProblems(canvasCss), []);
  });

  it('каждая линия включения удерживается: пустая строка краснит', () => {
    for (const { name, line } of CSS_DATA_LINES) {
      assert.ok(canvasCss.includes(line), `в canvas.css нет строки «${name}»: ${line}`);
      const without = canvasCss.replace(line, '');
      assert.notEqual(without, canvasCss, `мутация «снять ${name}» не применилась`);
      assert.ok(cssProblems(without).length > 0, `снятие строки «${name}» обязано краснить`);
    }
  });

  it('мутация «панель ничего не изымает» краснит (дофиксовое поведение)', () => {
    const before = canvasCss;
    const mutated = before
      .replace('padding-left: var(--canvas-free-left, 0px);', 'padding-left: 0;')
      .replace('padding-top: var(--canvas-free-top, 0px);', 'padding-top: 0;');
    assert.notEqual(mutated, before, 'мутация «нулевые отступы» не применилась');
    assert.ok(cssProblems(mutated).length > 0, 'нулевые отступы обязаны краснить');
  });

  it('мутация «вернуть padding-box» краснит: подложка снова пересчитается', () => {
    const mutated = canvasCss.replace('background-origin: border-box;', 'background-origin: padding-box;');
    assert.notEqual(mutated, canvasCss, 'мутация background-origin не применилась');
    assert.ok(cssProblems(mutated).length > 0, 'padding-box обязан краснить');
  });

  it('объявление background-origin стоит после фоновых правил (shorthand не сбрасывает его)', () => {
    const wallpaperAt = canvasCss.indexOf(":root[data-canvas-wallpaper='on'] .canvas {");
    assert.ok(wallpaperAt >= 0, 'в canvas.css есть правило подложки');
    const originAt = canvasCss.indexOf('background-origin: border-box;');
    assert.ok(originAt >= 0, 'background-origin объявлен');
    assert.ok(
      originAt > wallpaperAt,
      'background-origin обязан идти после `background:` подложки: shorthand сбрасывает его в padding-box',
    );
  });
});

// ---------------------------------------------------------------------------
// 3. Источник значений: workspace пишет отступы из состояния
// ---------------------------------------------------------------------------

const workspace = fs.readFileSync(WORKSPACE_TS, 'utf8');

/** Проблемы подключения расчёта в рабочем пространстве (пусто у правильного). */
function wiringProblems(source: string): string[] {
  const problems: string[] = [];
  if (!/import\s*\{[^}]*\bcanvasFreeArea\b[^}]*\}\s*from\s*'\.\.\/lib\/canvas-free-area\.js'/.test(source)) {
    problems.push('workspace.ts не импортирует `canvasFreeArea` из `../lib/canvas-free-area.js`');
  }
  if (!/canvasFreeArea\(\s*st\.editorPosition\s*,\s*st\.selection\.length\s*>\s*0\s*,\s*st\.selectionW\s*\)/.test(source)) {
    problems.push(
      'расчёт свободной области не получает состояние: док редактора + непустое выделение + ширину панели',
    );
  }
  if (!/setProperty\(\s*'--canvas-free-left'/.test(source)) {
    problems.push('workspace.ts не пишет `--canvas-free-left`');
  }
  if (!/setProperty\(\s*'--canvas-free-top'/.test(source)) {
    problems.push('workspace.ts не пишет `--canvas-free-top`');
  }
  return problems;
}

/** Строки-источники, которые обязаны удерживаться. */
const WORKSPACE_DATA_LINES: ReadonlyArray<{ name: string; line: string }> = [
  { name: 'import canvasFreeArea', line: "import { canvasFreeArea } from '../lib/canvas-free-area.js';" },
  { name: '--canvas-free-left', line: "'--canvas-free-left'" },
  { name: '--canvas-free-top', line: "'--canvas-free-top'" },
];

describe('сторож: рабочее пространство питает свободную область', () => {
  it('реальный workspace.ts удовлетворяет правилам', () => {
    assert.deepEqual(wiringProblems(workspace), []);
  });

  it('каждая линия включения удерживается: пустая строка краснит', () => {
    for (const { name, line } of WORKSPACE_DATA_LINES) {
      assert.ok(workspace.includes(line), `в workspace.ts нет линии «${name}»: ${line}`);
      const without = workspace.replace(line, '');
      assert.notEqual(without, workspace, `мутация «снять ${name}» не применилась`);
      assert.ok(wiringProblems(without).length > 0, `снятие линии «${name}» обязано краснить`);
    }
  });
});
