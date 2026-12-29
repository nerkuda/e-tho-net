/**
 * Сторож закладок-переключателей экранов (ошибка 3e57ee11, 0.9.1).
 *
 * Закладки в строке меню мыслесети («Карта мыслей / Структуры мыслей / Дневник /
 * Таймлапс / Публикации / События», задачи a0cdd731, f94af44b) имеют форму
 * «закладки в блокноте»:
 *  1. рамка скруглена только в ВЕРХНИХ углах, нижняя сторона открыта;
 *  2. между группой закладок и меню слоя («Основа») — разделительная граница;
 *  3. активная закладка: рамка цвета выделения слева-сверху-справа, НИЖНЕЙ
 *     границы нет (сливается с экраном), фон не меняется, символ крупнее на 5%
 *     (токен `--view-tab-active-scale` = 1.05);
 *  4. иконка «Хроника» — календарик месяца (`calendar-month`), не часы;
 *  5. закладка «Публикации» — иконка-книга (`value-publication`, не дубликат
 *     `layers`), а «Таймлапс» — `rotate-ccw`; порядок закладок требования
 *     7c98ebca: карта, структуры, дневник, таймлапс, публикации, события;
 *  6. хост вида «Таймлапс» несёт класс `canvas` — фон вида совпадает с фоном
 *     карты во всех трёх вариантах `canvas_background` (требование bd2c865a,
 *     задача f94af44b): правила `styles/canvas.css` привязаны к `.canvas`.
 *
 * Вид закладок — только CSS (`styles/layout.css`), размеры — токенами
 * (`styles/tokens.css`), поэтому проверяются текстом модулей в порядке
 * манифеста (как `dialog-size-tabs`/`guard-list-dialogs`). Сторож входит в
 * обычный прогон `npm -w @etn/client test`.
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции-детекторы (`tokenScaleViolations`,
 * `cssRuleViolations`, `iconSetViolations`, `buttonIconViolations`,
 * `viewOrderViolations`, `backdropViolations`); фикстурная таблица
 * `SELF_CHECK_CASES` содержит кейсы «должно краснить» и «должно быть чисто» на
 * КАЖДУЮ ветку каждого детектора — один ассерт на кейс; таблица кейсов и линия
 * имён `SELF_CHECK_BASELINE` сверяются двусторонне (`caseLineViolations`);
 * `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`, и на каждый кейс
 * требуется «число проверок > 0» (`assertionCountViolations`, его фикстурные
 * якоря — в таблице). Реальные проверки читают файлы рендерера напрямую
 * (`source` → `fs.readFileSync`) и передают текст в те же чистые детекторы, что
 * и фикстуры. Якорный блок `self-source-anchors` (`selfSourceAnchorSuite`)
 * держит полный текст каждого `it(...)` и скелет файла вне `it`; пара взаимных
 * якорных `it` ловит снятие каждого из них.
 *
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии `SELF_CHECK_BASELINE` и кейса
 *     `SELF_CHECK_CASES` одной пары неотличимо от «так и было» — граница
 *     только для пары «кейс + строка линии».
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- client/tests/guard-view-tabs.test.ts`,
 *     `guard-anchors-fresh.test.ts`), а не самим сторожем: позитивов-мета с
 *     шаблоном по собственному файлу в нём нет.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка в `selfSourceAnchorSuite` сравнивает длину, а не
 *     содержимое: подмена чтения собственного файла копией-фикстурой той же
 *     длины ею не ловится.
 */

import nodeAssert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { readRendererCss } from './renderer-css.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RENDERER_ROOT = path.join(CLIENT_ROOT, 'src', 'renderer');

/** Исходник модуля рендерера (прямое чтение реального файла). */
function source(rel: string): string {
  return readFileSync(path.join(RENDERER_ROOT, ...rel.split('/')), 'utf8');
}

/** Тело первого правила с селектором `selector`; `null` — правила нет. */
function ruleBody(css: string, selector: string): string | null {
  const start = css.indexOf(`${selector} {`);
  if (start < 0) return null;
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  if (open < 0 || close < 0) return null;
  return css.slice(open + 1, close);
}

const CSS = readRendererCss();

/** Нарушения токена масштаба активной закладки (ошибка 3e57ee11). */
function tokenScaleViolations(tokens: string): string[] {
  if (/--view-tab-active-scale:\s*1\.05\s*;/.test(tokens)) return [];
  return ['масштаб символа активной закладки обязан быть 1.05 (ошибка 3e57ee11)'];
}

/**
 * Нарушения CSS-правила закладки: правило есть, обязательные конструкции на
 * месте, запрещённых нет. Ветки: пустая линия required, правила нет, нет
 * обязательной конструкции, есть запрещённая.
 */
function cssRuleViolations(
  css: string,
  selector: string,
  required: readonly RegExp[],
  forbidden: readonly RegExp[] = [],
): string[] {
  if (required.length === 0) {
    return [`${selector}: линия required пуста — правило не проверяется`];
  }
  const body = ruleBody(css, selector);
  if (body === null) {
    return [`в собранном CSS нет правила ${selector}`];
  }
  const violations: string[] = [];
  for (const pattern of required) {
    if (!pattern.test(body)) {
      violations.push(`${selector}: нет обязательной конструкции ${pattern.source}`);
    }
  }
  for (const pattern of forbidden) {
    if (pattern.test(body)) {
      violations.push(`${selector}: запрещённая конструкция ${pattern.source}`);
    }
  }
  return violations;
}

/** Объявление кнопки-закладки `iconButton({...})` по имени константы. */
function iconButtonBlock(workspace: string, constName: string): string | null {
  const match = new RegExp(`const ${constName} = iconButton\\(\\{[\\s\\S]*?\\}\\);`).exec(workspace);
  return match === null ? null : match[0];
}

/**
 * Нарушения набора иконок и иконки «Хроники». Ветки: нет `calendar-month`,
 * устаревшая `history` в наборе, кнопка не найдена, у кнопки чужая иконка.
 */
function iconSetViolations(iconSource: string, workspace: string): string[] {
  const violations: string[] = [];
  if (!iconSource.includes("'calendar-month':")) {
    violations.push('в наборе иконок нет calendar-month');
  }
  if (iconSource.includes('\n  history:')) {
    violations.push('устаревшая иконка history не удалена из набора');
  }
  const block = iconButtonBlock(workspace, 'chronicleViewButton');
  if (block === null) {
    violations.push('не найдена кнопка экрана «Хроника»');
  } else if (!block.includes("svgIcon('calendar-month')")) {
    violations.push('кнопка «Хроника» обязана нести иконку календарика месяца');
  }
  return violations;
}

/** Ожидание иконки кнопки-закладки: обязательная и запрещённые (`layers`). */
interface ButtonIconCheck {
  readonly constName: string;
  readonly label: string;
  readonly requiredIcon: string;
  readonly forbiddenIcons: readonly string[];
}

/** Линия включения по данным: иконки кнопок «Публикации» и «Таймлапса». */
const BUTTON_ICON_CHECKS: readonly ButtonIconCheck[] = [
  {
    constName: 'publicationsViewButton',
    label: 'Публикации',
    requiredIcon: 'value-publication',
    forbiddenIcons: ['layers'],
  },
  {
    constName: 'timelapseViewButton',
    label: 'Таймлапс',
    requiredIcon: 'rotate-ccw',
    forbiddenIcons: [],
  },
];

/**
 * Нарушения иконок кнопок-закладок. Ветки: пустая линия проверок, кнопка не
 * найдена, нет обязательной иконки, есть запрещённая иконка.
 */
function buttonIconViolations(workspace: string, checks: readonly ButtonIconCheck[]): string[] {
  if (checks.length === 0) {
    return ['линия BUTTON_ICON_CHECKS пуста — перечень проверок не сокращается до нуля'];
  }
  const violations: string[] = [];
  for (const check of checks) {
    const block = iconButtonBlock(workspace, check.constName);
    if (block === null) {
      violations.push(`не найдена кнопка экрана «${check.label}»`);
      continue;
    }
    if (!block.includes(`svgIcon('${check.requiredIcon}')`)) {
      violations.push(`иконка «${check.label}» — обязана быть \`${check.requiredIcon}\``);
    }
    for (const forbidden of check.forbiddenIcons) {
      if (block.includes(`svgIcon('${forbidden}')`)) {
        violations.push(`иконка «${check.label}» не должна дублировать \`${forbidden}\``);
      }
    }
  }
  return violations;
}

/** Линия включения по данным: порядок закладок (требование 7c98ebca). */
const VIEW_ORDER: readonly string[] = [
  'mapViewButton',
  'structuresViewButton',
  'chronicleViewButton',
  'timelapseViewButton',
  'publicationsViewButton',
  'activityViewButton',
];

/**
 * Нарушения порядка закладок экранов. Ветки: пустая линия порядка, нет
 * `viewSwitch.append(`, порядок не совпал.
 */
function viewOrderViolations(workspace: string, expected: readonly string[]): string[] {
  if (expected.length === 0) {
    return ['линия VIEW_ORDER пуста — порядок закладок не сокращается до нуля'];
  }
  const appendAt = workspace.indexOf('viewSwitch.append(');
  if (appendAt < 0) return ['не найден порядок закладок экранов'];
  const closeAt = workspace.indexOf(');', appendAt);
  const orderLine = closeAt < 0 ? workspace.slice(appendAt) : workspace.slice(appendAt, closeAt);
  const order = [...orderLine.matchAll(/(\w+ViewButton)/g)].map((match) => match[1] as string);
  if (order.length !== expected.length || order.some((name, index) => name !== expected[index])) {
    return [
      `порядок закладок экранов: ожидалось [${expected.join(', ')}], получено [${order.join(', ')}] — ` +
        '«Таймлапс» обязан стоять между «Дневником» и «Публикациями» (7c98ebca)',
    ];
  }
  return [];
}

/** Объявление хоста вида «Таймлапс» (`div('...')`). */
const TIMELAPSE_HOST_RE = /const timelapseHost = div\('([^']*)'\);/;

/**
 * Нарушения фона хоста «Таймлапса» (требование bd2c865a): хост объявлен и
 * несёт класс `canvas` — фон карты во всех трёх вариантах настройки. Ветки:
 * хост не найден, класса `canvas` нет.
 */
function backdropViolations(workspace: string): string[] {
  const match = TIMELAPSE_HOST_RE.exec(workspace);
  if (match === null) {
    return ['в workspace.ts не найден хост вида «Таймлапс» (const timelapseHost = div(...))'];
  }
  const classes = (match[1] ?? '').split(/\s+/).filter((name) => name.length > 0);
  if (!classes.includes('canvas')) {
    return [
      'хост «Таймлапса» обязан нести класс canvas — фон вида совпадает с фоном карты во всех трёх вариантах (bd2c865a)',
    ];
  }
  return [];
}

/** Нарушения счётчика проверок: кейс обязан выполнить хотя бы одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/**
 * Двусторонняя сверка линии имён кейсов с таблицей кейсов: пустая линия,
 * строка линии без кейса и кейс вне линии — красный.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Готовая кнопка «Хроники» для фикстур. */
const FIXTURE_ICONS = "const icons = {\n  'calendar-month': 'x',\n};";
const FIXTURE_CHRONICLE_BUTTON =
  "const chronicleViewButton = iconButton({ icon: svgIcon('calendar-month') });";
const FIXTURE_BUTTONS =
  "const publicationsViewButton = iconButton({ icon: svgIcon('value-publication') });\n" +
  "const timelapseViewButton = iconButton({ icon: svgIcon('rotate-ccw') });";

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на каждую
 * ветку детекторов сторожа, счётчик проверок и линию имён кейсов. Один ассерт
 * на кейс; имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'tokenScaleViolations: без токена масштаба — красный',
    run: () =>
      assert.deepEqual(tokenScaleViolations(':root { --other: 1; }'), [
        'масштаб символа активной закладки обязан быть 1.05 (ошибка 3e57ee11)',
      ]),
  },
  {
    name: 'tokenScaleViolations: токен 1.05 — чисто',
    run: () =>
      assert.deepEqual(tokenScaleViolations(':root { --view-tab-active-scale: 1.05; }'), []),
  },
  {
    name: 'cssRuleViolations: пустая линия required — красный',
    run: () =>
      assert.deepEqual(cssRuleViolations('', '.x', []), [
        '.x: линия required пуста — правило не проверяется',
      ]),
  },
  {
    name: 'cssRuleViolations: правила нет в CSS — красный',
    run: () =>
      assert.deepEqual(cssRuleViolations('.a { color: red; }', '.b', [/color/]), [
        'в собранном CSS нет правила .b',
      ]),
  },
  {
    name: 'cssRuleViolations: нет обязательной конструкции — красный',
    run: () =>
      assert.deepEqual(cssRuleViolations('.b { color: red; }', '.b', [/border/]), [
        '.b: нет обязательной конструкции border',
      ]),
  },
  {
    name: 'cssRuleViolations: запрещённая конструкция — красный',
    run: () =>
      assert.deepEqual(
        cssRuleViolations('.b { color: red; background: red; }', '.b', [/color/], [/background/]),
        ['.b: запрещённая конструкция background'],
      ),
  },
  {
    name: 'cssRuleViolations: согласованное правило — чисто',
    run: () =>
      assert.deepEqual(
        cssRuleViolations('.b { color: red; }', '.b', [/color/], [/background/]),
        [],
      ),
  },
  {
    name: 'iconSetViolations: нет calendar-month — красный',
    run: () =>
      assert.deepEqual(
        iconSetViolations('const icons = { other: 1 };', FIXTURE_CHRONICLE_BUTTON),
        ['в наборе иконок нет calendar-month'],
      ),
  },
  {
    name: 'iconSetViolations: history не удалена — красный',
    run: () =>
      assert.deepEqual(
        iconSetViolations("const icons = {\n  history: 'x',\n  'calendar-month': 'y',\n};", FIXTURE_CHRONICLE_BUTTON),
        ['устаревшая иконка history не удалена из набора'],
      ),
  },
  {
    name: 'iconSetViolations: кнопка «Хроника» не найдена — красный',
    run: () =>
      assert.deepEqual(iconSetViolations(FIXTURE_ICONS, ''), [
        'не найдена кнопка экрана «Хроника»',
      ]),
  },
  {
    name: 'iconSetViolations: у кнопки «Хроника» не та иконка — красный',
    run: () =>
      assert.deepEqual(
        iconSetViolations(
          FIXTURE_ICONS,
          "const chronicleViewButton = iconButton({ icon: svgIcon('rotate-ccw') });",
        ),
        ['кнопка «Хроника» обязана нести иконку календарика месяца'],
      ),
  },
  {
    name: 'iconSetViolations: согласованные иконки — чисто',
    run: () => assert.deepEqual(iconSetViolations(FIXTURE_ICONS, FIXTURE_CHRONICLE_BUTTON), []),
  },
  {
    name: 'buttonIconViolations: пустая линия проверок — красный',
    run: () =>
      assert.deepEqual(buttonIconViolations('', []), [
        'линия BUTTON_ICON_CHECKS пуста — перечень проверок не сокращается до нуля',
      ]),
  },
  {
    name: 'buttonIconViolations: кнопка не найдена — красный',
    run: () =>
      assert.deepEqual(buttonIconViolations('', [BUTTON_ICON_CHECKS[1] as ButtonIconCheck]), [
        'не найдена кнопка экрана «Таймлапс»',
      ]),
  },
  {
    name: 'buttonIconViolations: обязательной иконки нет — красный',
    run: () =>
      assert.deepEqual(
        buttonIconViolations("const timelapseViewButton = iconButton({ icon: svgIcon('other') });", [
          BUTTON_ICON_CHECKS[1] as ButtonIconCheck,
        ]),
        ['иконка «Таймлапс» — обязана быть `rotate-ccw`'],
      ),
  },
  {
    name: 'buttonIconViolations: запрещённая иконка — красный',
    run: () =>
      assert.deepEqual(
        buttonIconViolations(
          "const publicationsViewButton = iconButton({ icon: svgIcon('value-publication'), alt: svgIcon('layers') });",
          [BUTTON_ICON_CHECKS[0] as ButtonIconCheck],
        ),
        ['иконка «Публикации» не должна дублировать `layers`'],
      ),
  },
  {
    name: 'buttonIconViolations: согласованные кнопки — чисто',
    run: () => assert.deepEqual(buttonIconViolations(FIXTURE_BUTTONS, BUTTON_ICON_CHECKS), []),
  },
  {
    name: 'viewOrderViolations: пустая линия порядка — красный',
    run: () =>
      assert.deepEqual(viewOrderViolations('', []), [
        'линия VIEW_ORDER пуста — порядок закладок не сокращается до нуля',
      ]),
  },
  {
    name: 'viewOrderViolations: нет viewSwitch.append — красный',
    run: () =>
      assert.deepEqual(viewOrderViolations('', ['mapViewButton']), [
        'не найден порядок закладок экранов',
      ]),
  },
  {
    name: 'viewOrderViolations: порядок нарушен — красный',
    run: () =>
      assert.deepEqual(
        viewOrderViolations('viewSwitch.append(activityViewButton, mapViewButton);', [
          'mapViewButton',
          'activityViewButton',
        ]),
        [
          'порядок закладок экранов: ожидалось [mapViewButton, activityViewButton], получено [activityViewButton, mapViewButton] — ' +
            '«Таймлапс» обязан стоять между «Дневником» и «Публикациями» (7c98ebca)',
        ],
      ),
  },
  {
    name: 'viewOrderViolations: согласованный порядок — чисто',
    run: () =>
      assert.deepEqual(
        viewOrderViolations('viewSwitch.append(mapViewButton, activityViewButton);', [
          'mapViewButton',
          'activityViewButton',
        ]),
        [],
      ),
  },
  {
    name: 'backdropViolations: хост не найден — красный',
    run: () =>
      assert.deepEqual(backdropViolations(''), [
        'в workspace.ts не найден хост вида «Таймлапс» (const timelapseHost = div(...))',
      ]),
  },
  {
    name: 'backdropViolations: класс canvas снят — красный',
    run: () =>
      assert.deepEqual(backdropViolations("const timelapseHost = div('timelapse-host hidden view-host');"), [
        'хост «Таймлапса» обязан нести класс canvas — фон вида совпадает с фоном карты во всех трёх вариантах (bd2c865a)',
      ]),
  },
  {
    name: 'backdropViolations: хост с классом canvas — чисто',
    run: () =>
      assert.deepEqual(
        backdropViolations("const timelapseHost = div('canvas timelapse-host hidden view-host');"),
        [],
      ),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('проба', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('проба', 0, 0), [
        'кейс самопроверки «проба» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', [], [{ name: 'кейс' }]), [
        'линия проба пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['снятый', 'живой'], [{ name: 'живой' }]), [
        'снятый: кейс линии проба снят',
      ]),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations('проба', ['известный'], [{ name: 'известный' }, { name: 'лишний' }]),
        ['лишний: кейса нет в линии проба'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['кейс'], [{ name: 'кейс' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (граница записана в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'tokenScaleViolations: без токена масштаба — красный',
  'tokenScaleViolations: токен 1.05 — чисто',
  'cssRuleViolations: пустая линия required — красный',
  'cssRuleViolations: правила нет в CSS — красный',
  'cssRuleViolations: нет обязательной конструкции — красный',
  'cssRuleViolations: запрещённая конструкция — красный',
  'cssRuleViolations: согласованное правило — чисто',
  'iconSetViolations: нет calendar-month — красный',
  'iconSetViolations: history не удалена — красный',
  'iconSetViolations: кнопка «Хроника» не найдена — красный',
  'iconSetViolations: у кнопки «Хроника» не та иконка — красный',
  'iconSetViolations: согласованные иконки — чисто',
  'buttonIconViolations: пустая линия проверок — красный',
  'buttonIconViolations: кнопка не найдена — красный',
  'buttonIconViolations: обязательной иконки нет — красный',
  'buttonIconViolations: запрещённая иконка — красный',
  'buttonIconViolations: согласованные кнопки — чисто',
  'viewOrderViolations: пустая линия порядка — красный',
  'viewOrderViolations: нет viewSwitch.append — красный',
  'viewOrderViolations: порядок нарушен — красный',
  'viewOrderViolations: согласованный порядок — чисто',
  'backdropViolations: хост не найден — красный',
  'backdropViolations: класс canvas снят — красный',
  'backdropViolations: хост с классом canvas — чисто',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

describe('guard: закладки-переключатели экранов (3e57ee11, 0.9.1)', () => {
  it('линии включения по данным и таблица самопроверки не пусты', () => {
    assert.ok(BUTTON_ICON_CHECKS.length > 0, 'линия BUTTON_ICON_CHECKS пуста');
    assert.ok(VIEW_ORDER.length > 0, 'линия VIEW_ORDER пуста');
    assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
    assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  });

  it('токен масштаба активной закладки — 1.05 (+5% к обычной)', () => {
    assert.deepEqual(tokenScaleViolations(source('styles/tokens.css')), []);
  });

  it('рамка закладки скруглена только в верхних углах, нижняя сторона открыта', () => {
    assert.deepEqual(
      cssRuleViolations(CSS, '.toolbar .view-tab', [
        /border-radius:\s*var\(--radius-sm\)\s+var\(--radius-sm\)\s+0\s+0/,
        /border-bottom:\s*0/,
      ]),
      [],
      'у закладки должны скругляться только верхние углы, нижние — прямые, нижняя сторона открыта',
    );
  });

  it('группа закладок отделена от меню слоя разделительной границей', () => {
    assert.deepEqual(
      cssRuleViolations(CSS, '.view-switch', [/border-right:\s*1px solid var\(--border\)/]),
      [],
      'нет разделительной границы между закладками экранов и меню слоя («Основа»)',
    );
  });

  it('активная закладка: рамка акцентом, без нижней границы и без фона', () => {
    assert.deepEqual(
      cssRuleViolations(
        CSS,
        '.toolbar .view-tab.ui-btn--active',
        [/border-color:\s*var\(--accent\)/, /font-size:\s*var\(--view-tab-icon-active\)/],
        [/border-bottom\s*:/, /background\s*:/],
      ),
      [],
      'активная закладка: рамка --accent, символ крупнее, без нижней границы и без фона',
    );
  });

  it('закладки делят одну вертикальную границу, а не удваивают её', () => {
    assert.deepEqual(
      cssRuleViolations(CSS, '.view-tab + .view-tab', [/margin-left:\s*-\d+px/]),
      [],
      'соседние закладки обязаны делить одну вертикальную границу (перекрытие рамок)',
    );
  });

  it('иконка «Хроника» — календарик месяца, а не часы', () => {
    assert.deepEqual(
      iconSetViolations(source('lib/ui/icon.ts'), source('screens/workspace.ts')),
      [],
    );
  });

  it('закладка «Публикации»: иконка-книга (не дубликат слоёв), порядок закладок с «Таймлапсом» (af076f53, f94af44b)', () => {
    const workspace = source('screens/workspace.ts');
    assert.deepEqual(buttonIconViolations(workspace, BUTTON_ICON_CHECKS), []);
    assert.deepEqual(viewOrderViolations(workspace, VIEW_ORDER), []);
  });

  it('хост «Таймлапса» несёт класс canvas — фон карты (bd2c865a, f94af44b)', () => {
    assert.deepEqual(backdropViolations(source('screens/workspace.ts')), []);
  });

  it('самопроверка логики сторожа', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      testCase.run();
      const after = selfCheckAssertions;
      assert.deepEqual(
        assertionCountViolations(testCase.name, before, after),
        [],
        `кейс самопроверки «${testCase.name}» обязан выполнить проверку`,
      );
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.deepEqual(caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES), []);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'a620f36d7e04540b';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и таблица самопроверки не пусты', hash: '4b9a2c9876d34bd7' },
  { name: 'токен масштаба активной закладки — 1.05 (+5% к обычной)', hash: 'f74ac1a8814d96da' },
  { name: 'рамка закладки скруглена только в верхних углах, нижняя сторона открыта', hash: '6118872997b480e2' },
  { name: 'группа закладок отделена от меню слоя разделительной границей', hash: 'c0a5d8371e8a6e97' },
  { name: 'активная закладка: рамка акцентом, без нижней границы и без фона', hash: 'd7b1fc5d50ce5c00' },
  { name: 'закладки делят одну вертикальную границу, а не удваивают её', hash: 'dd8e6506ae189c96' },
  { name: 'иконка «Хроника» — календарик месяца, а не часы', hash: 'c0ed0c20b6763210' },
  { name: 'закладка «Публикации»: иконка-книга (не дубликат слоёв), порядок закладок с «Таймлапсом» (af076f53, f94af44b)', hash: 'badfaf8d1a09d8f2' },
  { name: 'хост «Таймлапса» несёт класс canvas — фон карты (bd2c865a, f94af44b)', hash: 'd84fa30cf86efa97' },
  { name: 'самопроверка логики сторожа', hash: 'dc51b468d551ea3e' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'b353f40fd5f81368' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-view-tabs.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
