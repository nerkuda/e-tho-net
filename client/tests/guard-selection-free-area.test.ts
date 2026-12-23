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
 * **Самопроверка** (стандарт f36a5207). Логика — чистые функции
 * `lineViolations`, `failingAreaCases`/`areaProblems`, `cssProblems`,
 * `wiringProblems`; фикстуры «должно краснить» и «должно быть чисто» —
 * таблицами: `BROKEN_AREAS` (нарушенные реализации; каждая объявляет точный
 * набор кейсов, которые обязана уронить), `CSS_FIXTURES`, `WIRING_FIXTURES`,
 * `LINE_FIXTURES` помощника линий. У каждой линии включения по данным
 * (`AREA_CASES_BASELINE`, `BROKEN_AREAS_BASELINE`, `CSS_DATA_LINES_BASELINE`,
 * `CSS_FIXTURES_BASELINE`, `WORKSPACE_DATA_LINES_BASELINE`,
 * `WIRING_FIXTURES_BASELINE`, `FIXTURE_LINE_BASELINE`) — двусторонняя сверка
 * с таблицей и проверка «линия пуста — красный»: снятие любой строки линии
 * или кейса краснит прогон. Снятие правила, позитива, негатива, записи
 * реестра или отключение любой проверочной ветки краснит тест.
 *
 * Одновременное удаление строки линии и строки кейса/реестра краснит якорь
 * скелета и тексты `it`; пиксели сторож не удерживает — их доказывает ui-probe.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { canvasFreeArea, type CanvasFreeArea } from '../src/renderer/lib/canvas-free-area.js';
import type { EditorPosition } from '../src/renderer/state.js';
import { RENDERER_ROOT } from './renderer-css.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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
// Самопроверка помощника линий: линия включения — снимок таблицы
// ---------------------------------------------------------------------------

/** Кейс с именем — общий вид для любой таблицы и линии включения. */
interface NamedCase {
  name: string;
}

/**
 * Расхождения линии включения с таблицей: пустая линия, строка линии без
 * кейса и кейс вне линии. Проверка двусторонняя — линия снимок таблицы,
 * поэтому её строка не сокращается молча, а новый кейс заводится вместе со
 * строкой линии (стандарт f36a5207, образец — `guard-locale-no-project-artifacts`).
 */
function lineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly NamedCase[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: строка линии ${lineName} осталась без кейса`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Фикстурный кейс самопроверки помощника линий. */
interface LineFixtureCase extends NamedCase {
  /** Ожидаемый вердикт: красный или чистый. */
  expected: 'red' | 'clean';
  /** Базовая линия кейса. */
  baseline: readonly string[];
  /** Таблица кейсов. */
  cases: readonly NamedCase[];
}

/** Фикстуры `lineViolations`: каждая сторона сверки и пустота различимы отдельно. */
const LINE_FIXTURES: readonly LineFixtureCase[] = [
  { name: 'empty-line', expected: 'red', baseline: [], cases: [{ name: 'known' }] },
  // Пустая линия БЕЗ кейсов: держит пустую ветку помощника. С непустой
  // таблицей (кейс выше) пустота краснеет и за счёт второй стороны сверки,
  // поэтому отключение пустой ветки оставалось бы зелёным (круг 2, 7b37c14b).
  { name: 'empty-line-no-cases', expected: 'red', baseline: [], cases: [] },
  { name: 'case-removed', expected: 'red', baseline: ['known'], cases: [] },
  {
    name: 'case-outside-line',
    expected: 'red',
    baseline: ['known'],
    cases: [{ name: 'known' }, { name: 'extra' }],
  },
  { name: 'line-matches-cases', expected: 'clean', baseline: ['known'], cases: [{ name: 'known' }] },
];

/** Снимок фикстурных кейсов помощника линий: снятие любого кейса краснит. */
const FIXTURE_LINE_BASELINE: readonly string[] = [
  'empty-line',
  'empty-line-no-cases',
  'case-removed',
  'case-outside-line',
  'line-matches-cases',
];

// ---------------------------------------------------------------------------
// 1. Чистая функция расчёта свободной области
// ---------------------------------------------------------------------------

interface AreaCase extends NamedCase {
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
  { name: 'отрицательная ширина не изымает область', position: 'right', visible: true, width: -40, expect: { left: 0, top: 0 } },
  { name: 'NaN не ломает раскладку', position: 'right', visible: true, width: Number.NaN, expect: { left: 0, top: 0 } },
];

/**
 * Линия кейсов: снятие любой строки таблицы краснит тест, новый кейс заводится
 * вместе со строкой линии (иначе «10/10 шагов зелёные» на снятом кейсе).
 */
const AREA_CASES_BASELINE: readonly string[] = [
  'панель скрыта — полная область',
  'пустое выделение при любом доке',
  'док справа — полоса слева',
  'док слева — полоса слева',
  'редактор скрыт — полоса слева',
  'док сверху — полоса сверху',
  'док снизу — полоса сверху',
  'дробная ширина округляется, как CSS px',
  'нулевая ширина не изымает область',
  'отрицательная ширина не изымает область',
  'NaN не ломает раскладку',
];

type AreaFn = (position: EditorPosition, visible: boolean, width: number) => CanvasFreeArea;

/** Кейсы, на которых реализация расходится с таблицей. */
function failingAreaCases(area: AreaFn): AreaCase[] {
  return AREA_CASES.filter((testCase) => {
    const actual = area(testCase.position, testCase.visible, testCase.width);
    return actual.left !== testCase.expect.left || actual.top !== testCase.expect.top;
  });
}

/** Расхождения реализации с таблицей кейсов (пусто у правильной). */
function areaProblems(area: AreaFn): string[] {
  return failingAreaCases(area).map((testCase) => {
    const actual = area(testCase.position, testCase.visible, testCase.width);
    return `${testCase.name}: факт ${JSON.stringify(actual)} ≠ ожидание ${JSON.stringify(testCase.expect)}`;
  });
}

/**
 * Нарушенная реализация: `breaks` — точный набор кейсов `AREA_CASES`, которые
 * она обязана уронить. Точный набор, а не «хотя бы один»: иначе негатив
 * краснеет на чужой ветке и не удерживает свою.
 */
interface BrokenArea extends NamedCase {
  area: AreaFn;
  breaks: readonly string[];
}

/** Нарушенные реализации: каждая — одна проверочная ветка. */
const BROKEN_AREAS: readonly BrokenArea[] = [
  {
    name: 'панель ничего не изымает (дофиксовое поведение)',
    area: () => ({ left: 0, top: 0 }),
    breaks: [
      'док справа — полоса слева',
      'док слева — полоса слева',
      'редактор скрыт — полоса слева',
      'док сверху — полоса сверху',
      'док снизу — полоса сверху',
      'дробная ширина округляется, как CSS px',
    ],
  },
  {
    name: 'горизонтальный док отдаёт левый отступ',
    area: (_position, visible, width) =>
      visible && width > 0 ? { left: Math.round(width), top: 0 } : { left: 0, top: 0 },
    breaks: ['док сверху — полоса сверху', 'док снизу — полоса сверху'],
  },
  {
    name: 'боковой док отдаёт верхний отступ',
    area: (_position, visible, width) =>
      visible && width > 0 ? { left: 0, top: Math.round(width) } : { left: 0, top: 0 },
    breaks: [
      'док справа — полоса слева',
      'док слева — полоса слева',
      'редактор скрыт — полоса слева',
      'дробная ширина округляется, как CSS px',
    ],
  },
  {
    name: 'скрытая панель продолжает изымать область',
    area: (position, _visible, width) => {
      if (!Number.isFinite(width) || width <= 0) return { left: 0, top: 0 };
      const size = Math.round(width);
      return position === 'top' || position === 'bottom'
        ? { left: 0, top: size }
        : { left: size, top: 0 };
    },
    breaks: ['панель скрыта — полная область', 'пустое выделение при любом доке'],
  },
  {
    name: 'NaN не отсекается',
    area: (position, visible, width) => {
      if (!visible || width <= 0) return { left: 0, top: 0 };
      const size = Math.round(width);
      return position === 'top' || position === 'bottom'
        ? { left: 0, top: size }
        : { left: size, top: 0 };
    },
    breaks: ['NaN не ломает раскладку'],
  },
  {
    name: 'ширина не округляется',
    area: (position, visible, width) => {
      if (!visible || !Number.isFinite(width) || width <= 0) return { left: 0, top: 0 };
      return position === 'top' || position === 'bottom'
        ? { left: 0, top: width }
        : { left: width, top: 0 };
    },
    breaks: ['дробная ширина округляется, как CSS px'],
  },
  {
    name: 'отрицательная ширина отнимает область',
    area: (position, visible, width) => {
      if (!visible || !Number.isFinite(width) || width === 0) return { left: 0, top: 0 };
      const size = Math.round(width);
      return position === 'top' || position === 'bottom'
        ? { left: 0, top: size }
        : { left: size, top: 0 };
    },
    breaks: ['отрицательная ширина не изымает область'],
  },
];

/** Линия нарушенных реализаций: снятие любого негатива краснит тест. */
const BROKEN_AREAS_BASELINE: readonly string[] = [
  'панель ничего не изымает (дофиксовое поведение)',
  'горизонтальный док отдаёт левый отступ',
  'боковой док отдаёт верхний отступ',
  'скрытая панель продолжает изымать область',
  'NaN не отсекается',
  'ширина не округляется',
  'отрицательная ширина отнимает область',
];

// ---------------------------------------------------------------------------
// 2. Потребитель в CSS: отступы content-box и фон от border-box
// ---------------------------------------------------------------------------

/** Файл canvas.css — единственный владелец коробки `.canvas`. */
const canvasCss = fs.readFileSync(CANVAS_CSS, 'utf8');

/** Правило CSS: нормализованная прелюдия, тело и позиция в файле. */
interface CssRule {
  prelude: string;
  body: string;
  index: number;
}

/** Правила CSS по порядку (комментарии сняты). */
function cssRules(source: string): CssRule[] {
  return Array.from(source.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g), (match) => ({
    prelude: (match[1] ?? '').replace(/\s+/g, ' ').trim(),
    body: match[2] ?? '',
    index: match.index ?? 0,
  }));
}

/** Селекторы прелюдии правила. */
function ruleSelectors(rule: CssRule): string[] {
  return rule.prelude.split(',').map((selector) => selector.trim());
}

/** Селектор состояния с пользовательской подложкой. */
const WALLPAPER_CANVAS = ":root[data-canvas-wallpaper='on'] .canvas";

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

  const rules = cssRules(source);
  const origin = rules.find(
    (rule) =>
      /\bbackground-origin\s*:\s*border-box\s*;/.test(rule.body) &&
      ruleSelectors(rule).includes('.canvas') &&
      ruleSelectors(rule).includes(WALLPAPER_CANVAS),
  );
  if (origin === undefined) {
    problems.push(
      'нет правила `.canvas, :root[data-canvas-wallpaper=\'on\'] .canvas { background-origin: border-box; }` — ' +
        'cover снова считается от padding-box и подложка пересчитывается при открытии панели',
    );
  }
  if (origin !== undefined) {
    // `background:`-shorthand `background-origin` в padding-box: правило
    // origin обязано идти после shorthands обоих состояний (обычное и
    // подложка). Позиция считается по правилам, а не по `indexOf` прелюдии:
    // комбинированный селектор origin сам содержит WALLPAPER_CANVAS.
    const lateShorthand = rules.find(
      (rule) =>
        rule.index > origin.index &&
        /(?:^|;)\s*background\s*:/.test(rule.body) &&
        ruleSelectors(rule).some(
          (selector) => selector === '.canvas' || selector === WALLPAPER_CANVAS,
        ),
    );
    if (lateShorthand !== undefined) {
      problems.push(
        '`background:`-shorthand объявлен после `background-origin: border-box` — ' +
          'shorthand сбрасывает origin в padding-box и подложка пересчитывается',
      );
    }
  }
  return problems;
}

/** Фикстура источника: ожидаемые фрагменты сообщений по одной нарушенной ветке. */
interface SourceFixture extends NamedCase {
  source: string;
  /** Фрагменты сообщений; пусто — фикстура обязана быть чистой. */
  expected: readonly string[];
}

/** Сверка фикстуры источника: число нарушений и фрагмент на каждую ветку. */
function assertSourceFixture(
  lineName: string,
  problems: readonly string[],
  fixture: SourceFixture,
): void {
  assert.equal(
    problems.length,
    fixture.expected.length,
    `кейс «${fixture.name}» (${lineName}): ожидалось нарушений ${fixture.expected.length}, ` +
      `получено [${problems.join('; ')}]`,
  );
  for (const fragment of fixture.expected) {
    assert.ok(
      problems.some((problem) => problem.includes(fragment)),
      `кейс «${fixture.name}» (${lineName}): нет нарушения с фрагментом «${fragment}» — ветка не удержана`,
    );
  }
}

/** Эталон CSS-потребителя: обе формы панели, подложка и порядок origin. */
const CSS_SAMPLE = [
  '.canvas {',
  '  padding-left: var(--canvas-free-left, 0px);',
  '  padding-top: var(--canvas-free-top, 0px);',
  '}',
  '',
  `${WALLPAPER_CANVAS} {`,
  '  background: url(wallpaper.png) center / cover no-repeat;',
  '}',
  '',
  '.canvas,',
  `${WALLPAPER_CANVAS} {`,
  '  background-origin: border-box;',
  '}',
].join('\n');

/**
 * Фикстуры `cssProblems`: каждая проверочная ветка краснеет на своём
 * источнике, эталон — чистый.
 */
const CSS_FIXTURES: readonly SourceFixture[] = [
  { name: 'эталон: все правила выполнены', source: CSS_SAMPLE, expected: [] },
  {
    name: 'нет правила .canvas',
    source: CSS_SAMPLE.replace(/^\.canvas \{[^}]*\}\n\n/m, ''),
    expected: ['нет правила `.canvas`'],
  },
  {
    name: 'padding-left нулевой',
    source: CSS_SAMPLE.replace('padding-left: var(--canvas-free-left, 0px);', 'padding-left: 0;'),
    expected: ['`--canvas-free-left`'],
  },
  {
    name: 'padding-top нулевой',
    source: CSS_SAMPLE.replace('padding-top: var(--canvas-free-top, 0px);', 'padding-top: 0;'),
    expected: ['`--canvas-free-top`'],
  },
  {
    name: 'фон от padding-box',
    source: CSS_SAMPLE.replace('background-origin: border-box;', 'background-origin: padding-box;'),
    expected: ['cover снова считается от padding-box'],
  },
  {
    name: 'background-origin до подложки',
    source: [
      '.canvas {',
      '  padding-left: var(--canvas-free-left, 0px);',
      '  padding-top: var(--canvas-free-top, 0px);',
      '}',
      '.canvas,',
      `${WALLPAPER_CANVAS} {`,
      '  background-origin: border-box;',
      '}',
      `${WALLPAPER_CANVAS} {`,
      '  background: url(wallpaper.png) center / cover no-repeat;',
      '}',
    ].join('\n'),
    expected: ['`background:`-shorthand объявлен после'],
  },
];

/** Линия фикстур CSS: снятие любого кейса краснит тест. */
const CSS_FIXTURES_BASELINE: readonly string[] = [
  'эталон: все правила выполнены',
  'нет правила .canvas',
  'padding-left нулевой',
  'padding-top нулевой',
  'фон от padding-box',
  'background-origin до подложки',
];

/** Строка реестра: имя линии и точный текст в реальном файле. */
interface DataLine extends NamedCase {
  line: string;
}

/** Строки-объявления, которые обязаны удерживаться (для проверки «строка пуста — красный»). */
const CSS_DATA_LINES: readonly DataLine[] = [
  { name: 'padding-left', line: 'padding-left: var(--canvas-free-left, 0px);' },
  { name: 'padding-top', line: 'padding-top: var(--canvas-free-top, 0px);' },
  { name: 'background-origin', line: 'background-origin: border-box;' },
];

/** Линия строк canvas.css: снятие записи реестра краснит тест. */
const CSS_DATA_LINES_BASELINE: readonly string[] = ['padding-left', 'padding-top', 'background-origin'];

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

/** Эталон источника значений: импорт, вызов из состояния и две записи отступов. */
const WIRING_SAMPLE = [
  "import { canvasFreeArea } from '../lib/canvas-free-area.js';",
  '',
  'const freeArea = canvasFreeArea(st.editorPosition, st.selection.length > 0, st.selectionW);',
  "canvasHost.style.setProperty('--canvas-free-left', `${freeArea.left}px`);",
  "canvasHost.style.setProperty('--canvas-free-top', `${freeArea.top}px`);",
].join('\n');

/**
 * Фикстуры `wiringProblems`: каждая проверочная ветка краснеет на своём
 * источнике, эталон — чистый.
 */
const WIRING_FIXTURES: readonly SourceFixture[] = [
  { name: 'эталон: все правила выполнены', source: WIRING_SAMPLE, expected: [] },
  {
    name: 'нет импорта canvasFreeArea',
    source: WIRING_SAMPLE.replace("import { canvasFreeArea } from '../lib/canvas-free-area.js';", ''),
    expected: ['не импортирует `canvasFreeArea`'],
  },
  {
    name: 'вызов не получает состояние',
    source: WIRING_SAMPLE.replace(
      'canvasFreeArea(st.editorPosition, st.selection.length > 0, st.selectionW)',
      'canvasFreeArea(st.editorPosition, true, st.selectionW)',
    ),
    expected: ['не получает состояние'],
  },
  {
    name: 'нет записи --canvas-free-left',
    source: WIRING_SAMPLE.replace(
      "canvasHost.style.setProperty('--canvas-free-left', `${freeArea.left}px`);",
      '',
    ),
    expected: ['не пишет `--canvas-free-left`'],
  },
  {
    name: 'нет записи --canvas-free-top',
    source: WIRING_SAMPLE.replace(
      "canvasHost.style.setProperty('--canvas-free-top', `${freeArea.top}px`);",
      '',
    ),
    expected: ['не пишет `--canvas-free-top`'],
  },
];

/** Линия фикстур wiring: снятие любого кейса краснит тест. */
const WIRING_FIXTURES_BASELINE: readonly string[] = [
  'эталон: все правила выполнены',
  'нет импорта canvasFreeArea',
  'вызов не получает состояние',
  'нет записи --canvas-free-left',
  'нет записи --canvas-free-top',
];

/** Строки-источники, которые обязаны удерживаться. */
const WORKSPACE_DATA_LINES: readonly DataLine[] = [
  { name: 'import canvasFreeArea', line: "import { canvasFreeArea } from '../lib/canvas-free-area.js';" },
  { name: '--canvas-free-left', line: "'--canvas-free-left'" },
  { name: '--canvas-free-top', line: "'--canvas-free-top'" },
];

/** Линия строк workspace.ts: снятие записи реестра краснит тест. */
const WORKSPACE_DATA_LINES_BASELINE: readonly string[] = [
  'import canvasFreeArea',
  '--canvas-free-left',
  '--canvas-free-top',
];

describe('сторож: свободная область плекса под панелью выделения (a6cb4910)', () => {
  it('фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', () => {
    for (const fixture of LINE_FIXTURES) {
      const problems = lineViolations(fixture.name, fixture.baseline, fixture.cases);
      assert.equal(
        problems.length > 0,
        fixture.expected === 'red',
        `кейс «${fixture.name}»: ожидался ${fixture.expected}, получено [${problems.join('; ')}]`,
      );
    }
    assert.deepEqual(
      lineViolations('FIXTURE_LINE_BASELINE', FIXTURE_LINE_BASELINE, LINE_FIXTURES),
      [],
      'линия фикстурных кейсов разошлась с их таблицей',
    );
  });

  it('рабочая функция совпадает с таблицей кейсов', () => {
    assert.deepEqual(areaProblems(canvasFreeArea), []);
  });

  it('таблица кейсов совпадает с линией: снятие любого кейса краснит', () => {
    assert.deepEqual(lineViolations('AREA_CASES', AREA_CASES_BASELINE, AREA_CASES), []);
  });

  it('каждая нарушенная реализация краснеет ровно на своих кейсах', () => {
    for (const broken of BROKEN_AREAS) {
      const failing = failingAreaCases(broken.area).map((testCase) => testCase.name);
      assert.deepEqual(
        failing,
        [...broken.breaks],
        `кейс «${broken.name}»: ожидался красный ровно на [${broken.breaks.join('; ')}], ` +
          `получено [${failing.join('; ')}]`,
      );
    }
  });

  it('таблица нарушенных реализаций совпадает с линией: снятие негатива краснит', () => {
    assert.deepEqual(lineViolations('BROKEN_AREAS', BROKEN_AREAS_BASELINE, BROKEN_AREAS), []);
  });

  it('реальный canvas.css удовлетворяет правилам', () => {
    assert.deepEqual(cssProblems(canvasCss), []);
  });

  it('строки canvas.css совпадают с линией: снятие строки краснит', () => {
    assert.deepEqual(lineViolations('CSS_DATA_LINES', CSS_DATA_LINES_BASELINE, CSS_DATA_LINES), []);
    for (const { name, line } of CSS_DATA_LINES) {
      assert.ok(canvasCss.includes(line), `в canvas.css нет строки «${name}»: ${line}`);
      const without = canvasCss.replace(line, '');
      assert.notEqual(without, canvasCss, `мутация «снять ${name}» не применилась`);
      assert.ok(cssProblems(without).length > 0, `снятие строки «${name}» обязано краснить`);
    }
  });

  it('фикстуры cssProblems краснеют по своим веткам', () => {
    for (const fixture of CSS_FIXTURES) {
      assertSourceFixture('cssProblems', cssProblems(fixture.source), fixture);
    }
    assert.deepEqual(lineViolations('CSS_FIXTURES', CSS_FIXTURES_BASELINE, CSS_FIXTURES), []);
  });

  it('реальный workspace.ts удовлетворяет правилам', () => {
    assert.deepEqual(wiringProblems(workspace), []);
  });

  it('строки workspace.ts совпадают с линией: снятие строки краснит', () => {
    assert.deepEqual(
      lineViolations('WORKSPACE_DATA_LINES', WORKSPACE_DATA_LINES_BASELINE, WORKSPACE_DATA_LINES),
      [],
    );
    for (const { name, line } of WORKSPACE_DATA_LINES) {
      assert.ok(workspace.includes(line), `в workspace.ts нет линии «${name}»: ${line}`);
      const without = workspace.replace(line, '');
      assert.notEqual(without, workspace, `мутация «снять ${name}» не применилась`);
      assert.ok(wiringProblems(without).length > 0, `снятие линии «${name}» обязано краснить`);
    }
  });

  it('фикстуры wiringProblems краснеют по своим веткам', () => {
    for (const fixture of WIRING_FIXTURES) {
      assertSourceFixture('wiringProblems', wiringProblems(fixture.source), fixture);
    }
    assert.deepEqual(lineViolations('WIRING_FIXTURES', WIRING_FIXTURES_BASELINE, WIRING_FIXTURES), []);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '0699813a13a8c2de';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'фикстуры помощника линий: пустая линия, снятый кейс и кейс вне линии красны', hash: 'af80b90f6ea028b0' },
  { name: 'рабочая функция совпадает с таблицей кейсов', hash: 'aa6513525a215fa0' },
  { name: 'таблица кейсов совпадает с линией: снятие любого кейса краснит', hash: '2f00ff380b2c73d5' },
  { name: 'каждая нарушенная реализация краснеет ровно на своих кейсах', hash: '4edc9016c3ac1ed8' },
  { name: 'таблица нарушенных реализаций совпадает с линией: снятие негатива краснит', hash: 'a53ba56e65e79ac6' },
  { name: 'реальный canvas.css удовлетворяет правилам', hash: '52f5c34249c4c007' },
  { name: 'строки canvas.css совпадают с линией: снятие строки краснит', hash: 'f1ff3b4104bde33a' },
  { name: 'фикстуры cssProblems краснеют по своим веткам', hash: 'dba659a0cde4dcbf' },
  { name: 'реальный workspace.ts удовлетворяет правилам', hash: '14178c52b187e124' },
  { name: 'строки workspace.ts совпадают с линией: снятие строки краснит', hash: 'f590b7e0b406d063' },
  { name: 'фикстуры wiringProblems краснеют по своим веткам', hash: '7355005624e7835d' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
