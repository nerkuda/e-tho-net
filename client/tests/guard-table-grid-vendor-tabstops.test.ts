/**
 * Сторож единственного Tab-стопа табличного фасада (задача 9ccc567b, решение
 * заказчика 10.12.2026; требование 6136196f, ревизия 2).
 *
 * Правило: таблица `lib/ui/table.ts` — строго одна остановка Tab (обёртка
 * `.ui-table`), повторный Tab уходит из таблицы. Внутри shadow DOM Vaadin Grid
 * не остаётся ни одного `tabindex=0`: адаптер `lib/ui/table-grid.ts` гасит
 * `#table`, `#focusexit`, ячейку пустого состояния и перекрывает вендорский
 * расчёт стопа фокусной цели секции (`_updateGridSectionFocusTarget`), а
 * кнопки сортировки шапок выводятся из Tab (сортировка — указателем).
 * Кольцо фокуса обёртки рисуется внутрь (отрицательный `outline-offset`):
 * внешнее обрезается прокручиваемыми обёртками и стоп не виден.
 *
 * Почему сторож обязателен: гашение опирается на ПРИВАТНЫЕ внутренности
 * Vaadin Grid (`$`-карта, `_updateGridSectionFocusTarget` из
 * `KeyboardNavigationMixin` 25.3.0). Апгрейд вендора может молча вернуть
 * стопы — без сторожа регресс увидит только заказчик.
 *
 * Защита от апгрейда вендора — в соседнем
 * `guard-table-grid-vendor-package.test.ts`: он сверяет закреплённую линию
 * `@vaadin/grid` с фактически установленной и наличие вендорских символов,
 * на которых держится гашение. Здесь — маркеры адаптера и кольцо фокуса.
 *
 * Самопроверка (стандарт f36a5207, ревизия 0.17.3). Логика сторожа —
 * извлечённые чистые функции `cssBlock`, `markerViolations`, `ringViolations`,
 * `caseLineViolations`, `assertionCountViolations`, `positiveCheckViolations`.
 * Именованные кейсы `SELF_CHECK_CASES` держат «должно краснить» и «должно быть
 * чисто» на каждое правило функций сторожа, включая снятие каждого маркера
 * `GRID_MARKERS` из исходника; каждый кейс — ровно одна проверка. Имена кейсов
 * сверяются с линией `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`:
 * снятый кейс, кейс вне линии и пустая линия — красный); записи реестра
 * `GRID_MARKERS` — с линией `GRID_MARKERS_BASELINE` так же двусторонне. Пустой
 * `run()` (снятый ассерт при живом имени) ловит счётчик проверок
 * `assertionCountViolations`: его правило удержано фикстурными кейсами
 * «нулевое число проверок — красный» и «тело кейса — no-op — красный», а сам
 * счётчик, его вызов в цикле самопроверки, якоря линий и независимое чтение
 * реальных источников — позитивами-мета `GUARD_POSITIVE_CHECKS` по
 * собственному тексту файла (взаимный якорь в первом и последнем `it`).
 * Шаблоны полного текста держат первый и последний `it`, оба `it` двусторонних
 * линий, `it` маркеров и кольца, тело `assertNonEmptyLines`; сверка
 * `path.resolve(SELF_FILE)` с `import.meta.url` в первом и последнем `it`
 * удерживается теми же шаблонами. Дублирующего слоя, оставшегося зелёным,
 * нет: снятие любого ассерта основного правила, двусторонней линии, маркеров,
 * кольца фокуса, вызова `assertNonEmptyLines` или отдельного его ассерта
 * краснит прогон. Реальные `table-grid.ts` и `table.css` читаются независимо и сверяются на
 * равенство со снимками `REAL_GRID_TEXT`/`REAL_TABLE_CSS`: подмена снимка
 * фикстурой и реальное нарушение в файле краснят.
 *
 * Базовые линии. `SELF_CHECK_BASELINE`, `GRID_MARKERS_BASELINE` и
 * `GUARD_POSITIVE_BASELINE` — снимки одноимённых таблиц этого же файла;
 * одновременное удаление строки линии и кейса/записи реестра/позитива-меты
 * краснит якорь скелета и тексты `it`. Сторож статический: читает исходники
 * адаптера и стилей; поведение фокуса в рантайме он не проверяет.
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

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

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
const GRID_SOURCE = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui', 'table-grid.ts');
const TABLE_CSS = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui', 'table.css');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-table-grid-vendor-tabstops.test.ts');

/** Маркер механики в тексте файла: пропал — правило одной остановки снято. */
interface MarkerRule {
  name: string;
  description: string;
  pattern: RegExp;
}

/**
 * Маркеры гашения вендорских стопов в адаптере. Каждый — отдельное правило:
 * снятие любого оставляет таблице лишнюю остановку Tab.
 */
const GRID_MARKERS: readonly MarkerRule[] = [
  {
    name: 'vendor-template-tabstops',
    description:
      'Статические узлы шаблона сетки (#table, #focusexit, ячейка пустого состояния) обязаны гаситься.',
    pattern: /for \(const id of \['table', 'focusexit', 'emptystatecell'\]\)/,
  },
  {
    name: 'vendor-section-focus-override',
    description:
      'Вендорский расчёт Tab-стопа фокусной цели секции обязан быть перекрыт: ' +
      'сама цель остаётся вне Tab (tabIndex = -1).',
    pattern:
      /_updateGridSectionFocusTarget\s*=\s*\([^)]*\)[^}]*target\.tabIndex\s*=\s*-1/,
  },
  {
    name: 'sort-buttons-out-of-tab',
    description:
      'Кнопки сортировки шапок обязаны быть вне Tab (сортировка — указателем, решение 10.12.2026).',
    pattern: /button\.tabIndex\s*=\s*-1/,
  },
  {
    name: 'vendor-initial-render-suppression',
    description:
      'Узлы шаблона сетки существуют только после первого рендера — гашение обязано ' +
      'дождаться `updateComplete` (иначе синхронные таблицы оставляют вендорские стопы).',
    pattern: /updateComplete\.then\(\s*suppressVendorTabStops\s*\)/,
  },
];

/**
 * Базовая линия записей реестра `GRID_MARKERS`: снимок имён таблицы. Строка
 * сокращается только вместе с записью; новый маркер заводится вместе со
 * строкой линии. Снятие строки линии и записи реестра краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const GRID_MARKERS_BASELINE: readonly string[] = [
  'vendor-template-tabstops',
  'vendor-section-focus-override',
  'sort-buttons-out-of-tab',
  'vendor-initial-render-suppression',
];

/** Тело CSS-правила по селектору (первое вхождение, без вложенных @-блоков). */
function cssBlock(css: string, selector: string): string | null {
  const selectorIndex = css.indexOf(selector);
  if (selectorIndex < 0) return null;
  const open = css.indexOf('{', selectorIndex);
  if (open < 0) return null;
  const close = css.indexOf('}', open);
  if (close < 0) return null;
  return css.slice(open + 1, close);
}

/** Нарушения маркеров в переданных текстах (чистая функция — для самопроверки). */
function markerViolations(
  rules: readonly MarkerRule[],
  texts: ReadonlyMap<string, string>,
): string[] {
  if (rules.length === 0) {
    return ['линия правил гашения пуста — перечень маркеров не сокращается до нуля'];
  }
  if (texts.size === 0) {
    return ['фактический набор файлов пуст — маркеры гашения не проверены'];
  }
  const out: string[] = [];
  for (const [file, text] of texts) {
    for (const rule of rules) {
      if (!rule.pattern.test(text)) {
        out.push(`${file}: ${rule.name} — ${rule.description}`);
      }
    }
  }
  return out;
}

/** Нарушения вида кольца фокуса обёртки: кольцо внутрь, а не внешняя тень. */
function ringViolations(css: string | null): string[] {
  if (css === null || css === '') {
    return ['table.css не прочитан — кольцо фокуса обёртки не проверено'];
  }
  const block = cssBlock(css, '.ui-table:focus-visible');
  if (block === null) {
    return ['table.css: правило `.ui-table:focus-visible` отсутствует — стоп таблицы не виден'];
  }
  const out: string[] = [];
  if (!/outline\s*:/.test(block)) {
    out.push('table.css: у `.ui-table:focus-visible` нет `outline` — кольцо стопа не рисуется');
  }
  if (!/outline-offset\s*:\s*calc\(-1\s*\*\s*var\(--focus-ring-width\)\)/.test(block)) {
    out.push(
      'table.css: кольцо фокуса не рисуется внутрь (нужен отрицательный outline-offset) — ' +
        'внешнее обрезается прокручиваемыми обёртками',
    );
  }
  if (/box-shadow\s*:/.test(block)) {
    out.push('table.css: внешняя тень вместо внутреннего кольца — стоп таблицы обрезается');
  }
  return out;
}

function gridText(): string {
  return fs.readFileSync(GRID_SOURCE, 'utf8');
}

function cssText(): string {
  return fs.readFileSync(TABLE_CSS, 'utf8');
}

/** Снимок реальных источников на модуль: сверяется с независимым чтением в тестах. */
const REAL_GRID_TEXT = gridText();
const REAL_TABLE_CSS = cssText();

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя: линия — снимок таблицы кейсов, поэтому её
 * строка не сокращается молча, а новый кейс заводится вместе со строкой линии.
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

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени) — красный.
 */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Позитив-мета сторожа: шаблон обязан присутствовать в тексте файла. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Именованный фикстурный кейс самопроверки: ровно одна проверка. */
interface SelfCheckCase {
  name: string;
  run: () => void;
}

/** Фикстурный позитив-мета для самопроверки помощника `positiveCheckViolations`. */
const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/** Фикстурный маркер для самопроверки `markerViolations`. */
const MARKER_FIXTURE: MarkerRule = {
  name: 'rule-a',
  description: 'описание правила',
  pattern: /const marker = 1;/,
};

/** Чистая фикстура CSS: кольцо фокуса обёртки нарисовано внутрь. */
const CLEAN_RING_CSS =
  '.ui-table:focus-visible { outline: 2px solid var(--accent); ' +
  'outline-offset: calc(-1 * var(--focus-ring-width)); }';

/**
 * Таблица самопроверки: «должно краснить» и «должно быть чисто» на каждое
 * правило чистых функций сторожа. Каждый кейс — ровно один `assert.*`;
 * пустое тело кейса ловит счётчик проверок.
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'cssBlock: правило найдено — тело возвращено',
    run: () => assert.equal(cssBlock('.a { color: red; }', '.a'), ' color: red; '),
  },
  {
    name: 'cssBlock: селектор отсутствует — null',
    run: () => assert.equal(cssBlock('.a { color: red; }', '.b'), null),
  },
  {
    name: 'cssBlock: нет открывающей скобки — null',
    run: () => assert.equal(cssBlock('.a', '.a'), null),
  },
  {
    name: 'cssBlock: нет закрывающей скобки — null',
    run: () => assert.equal(cssBlock('.a { color: red;', '.a'), null),
  },
  {
    name: 'markerViolations: все маркеры на месте — чисто',
    run: () =>
      assert.deepEqual(
        markerViolations([MARKER_FIXTURE], new Map([['a.ts', 'const marker = 1;']])),
        [],
      ),
  },
  {
    name: 'markerViolations: маркер снят — красный',
    run: () =>
      assert.deepEqual(markerViolations([MARKER_FIXTURE], new Map([['a.ts', 'const marker = 2;']])), [
        'a.ts: rule-a — описание правила',
      ]),
  },
  {
    name: 'markerViolations: пустая линия правил — красная',
    run: () =>
      assert.deepEqual(markerViolations([], new Map([['a.ts', 'const marker = 1;']])), [
        'линия правил гашения пуста — перечень маркеров не сокращается до нуля',
      ]),
  },
  {
    name: 'markerViolations: пустой набор файлов — красный',
    run: () =>
      assert.deepEqual(markerViolations([MARKER_FIXTURE], new Map()), [
        'фактический набор файлов пуст — маркеры гашения не проверены',
      ]),
  },
  {
    name: 'ringViolations: кольцо внутрь — чисто',
    run: () => assert.deepEqual(ringViolations(CLEAN_RING_CSS), []),
  },
  {
    name: 'ringViolations: css не прочитан — красный',
    run: () =>
      assert.deepEqual(ringViolations(null), [
        'table.css не прочитан — кольцо фокуса обёртки не проверено',
      ]),
  },
  {
    name: 'ringViolations: пустой css — красный',
    run: () =>
      assert.deepEqual(ringViolations(''), [
        'table.css не прочитан — кольцо фокуса обёртки не проверено',
      ]),
  },
  {
    name: 'ringViolations: правило фокуса отсутствует — красный',
    run: () =>
      assert.deepEqual(ringViolations('.other { outline: 2px solid red; }'), [
        'table.css: правило `.ui-table:focus-visible` отсутствует — стоп таблицы не виден',
      ]),
  },
  {
    name: 'ringViolations: нет outline — красный',
    run: () =>
      assert.deepEqual(
        ringViolations(
          '.ui-table:focus-visible { outline-offset: calc(-1 * var(--focus-ring-width)); }',
        ),
        ['table.css: у `.ui-table:focus-visible` нет `outline` — кольцо стопа не рисуется'],
      ),
  },
  {
    name: 'ringViolations: кольцо наружу — красный',
    run: () =>
      assert.deepEqual(
        ringViolations(
          '.ui-table:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }',
        ),
        [
          'table.css: кольцо фокуса не рисуется внутрь (нужен отрицательный outline-offset) — ' +
            'внешнее обрезается прокручиваемыми обёртками',
        ],
      ),
  },
  {
    name: 'ringViolations: внешняя тень — красный',
    run: () =>
      assert.deepEqual(
        ringViolations(
          '.ui-table:focus-visible { outline: 2px solid var(--accent); ' +
            'outline-offset: calc(-1 * var(--focus-ring-width)); ' +
            'box-shadow: 0 0 0 var(--focus-ring-width) var(--accent); }',
        ),
        ['table.css: внешняя тень вместо внутреннего кольца — стоп таблицы обрезается'],
      ),
  },
  ...GRID_MARKERS.map(
    (rule): SelfCheckCase => ({
      name: `маркер ${rule.name}: снятие из исходника краснит`,
      run: () => {
        const source = gridText();
        const mutated = source.replace(new RegExp(rule.pattern.source, 'g'), '/* маркер снят */');
        assert.ok(
          mutated !== source &&
            markerViolations(GRID_MARKERS, new Map([['table-grid.ts', mutated]])).some(
              (violation) => violation.includes(rule.name),
            ),
          `снятие ${rule.name} обязано краснить сторож`,
        );
      },
    }),
  ),
  {
    name: 'линия кейсов: пустая линия — красная',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов — красная',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса — красная',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс без строки линии — красный',
    run: () =>
      assert.deepEqual(
        caseLineViolations(
          'fixtureLine',
          ['fixture-a'],
          [{ name: 'fixture-a' }, { name: 'fixture-b' }],
        ),
        ['fixture-b: кейса нет в линии fixtureLine'],
      ),
  },
  {
    name: 'линия кейсов: согласована — чисто',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
  },
  {
    name: 'позитив-мета: шаблон найден — чисто',
    run: () => assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'needle'), []),
  },
  {
    name: 'позитив-мета: шаблон не найден — красный',
    run: () =>
      assert.deepEqual(positiveCheckViolations([POSITIVE_FIXTURE_CHECK], 'other'), [
        'fixture: шаблон не найден',
      ]),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('fixture', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('fixture', 0, 0), [
        'кейс самопроверки «fixture» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'счётчик проверок: тело кейса — no-op — красный',
    run: () => {
      const noopCase = { name: 'fixture-noop', run: (): void => {} };
      const before = selfCheckAssertions;
      noopCase.run();
      assert.deepEqual(assertionCountViolations(noopCase.name, before, selfCheckAssertions), [
        'кейс самопроверки «fixture-noop» не выполнил ни одной проверки',
      ]);
    },
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'cssBlock: правило найдено — тело возвращено',
  'cssBlock: селектор отсутствует — null',
  'cssBlock: нет открывающей скобки — null',
  'cssBlock: нет закрывающей скобки — null',
  'markerViolations: все маркеры на месте — чисто',
  'markerViolations: маркер снят — красный',
  'markerViolations: пустая линия правил — красная',
  'markerViolations: пустой набор файлов — красный',
  'ringViolations: кольцо внутрь — чисто',
  'ringViolations: css не прочитан — красный',
  'ringViolations: пустой css — красный',
  'ringViolations: правило фокуса отсутствует — красный',
  'ringViolations: нет outline — красный',
  'ringViolations: кольцо наружу — красный',
  'ringViolations: внешняя тень — красный',
  'маркер vendor-template-tabstops: снятие из исходника краснит',
  'маркер vendor-section-focus-override: снятие из исходника краснит',
  'маркер sort-buttons-out-of-tab: снятие из исходника краснит',
  'маркер vendor-initial-render-suppression: снятие из исходника краснит',
  'линия кейсов: пустая линия — красная',
  'линия кейсов: пустая линия без кейсов — красная',
  'линия кейсов: строка линии без кейса — красная',
  'линия кейсов: кейс без строки линии — красный',
  'линия кейсов: согласована — чисто',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
];

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки, якоря
 * линий, прямого чтения реальных источников или отдельного `it` краснит прогон.
 */
const GUARD_POSITIVE_CHECKS: readonly PositiveCheck[] = [
  {
    name: 'счётчик проверок: объявлен',
    pattern: /let selfCheckAssertions\s*=\s*0;/,
    reason: 'счётчик проверок снят',
  },
  {
    name: 'счётчик проверок: Proxy считает вызовы',
    pattern: /const assert: typeof nodeAssert = new Proxy\(nodeAssert,\s*\{/,
    reason: 'Proxy-счётчик проверок заменён обычным assert',
  },
  {
    name: 'счётчик проверок: инкремент на каждом вызове',
    pattern: /selfCheckAssertions \+= 1;/,
    reason: 'счётчик проверок не увеличивается',
  },
  {
    name: 'проверка счётчика: before до run в цикле',
    pattern:
      /for \(const probe of SELF_CHECK_CASES\) \{\s*const before = selfCheckAssertions;\s*try \{\s*probe\.run\(\);/,
    reason: 'снимок счётчика до run() в цикле самопроверки снят',
  },
  {
    name: 'проверка счётчика: вызов и проверка в цикле',
    pattern:
      /const assertionViolations = assertionCountViolations\(\s*probe\.name,\s*before,\s*selfCheckAssertions,?\s*\);\s*assert\.deepEqual\(assertionViolations, \[\], assertionViolations\.join\('\\n'\)\);/,
    reason: 'проверка числа проверок в цикле самопроверки снята или изменена',
  },
  {
    name: 'самопроверка: ошибка кейса не глотается',
    pattern: /catch \(error\) \{\s*assert\.fail\(/,
    reason: 'ошибка кейса самопроверки не превращается в красный через assert.fail',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'позитив сторожа не исполняется в его файле',?\s*\);\s*\}\);/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'позитивы сторожа: якорь в первом it на месте',
    pattern:
      /it\(\s*'линии включения по данным, позитивы и самопроверка не пусты',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*path\.resolve\(SELF_FILE\),\s*path\.resolve\(fileURLToPath\(import\.meta\.url\)\),\s*'SELF_FILE указывает не на сам файл сторожа',?\s*\);\s*assert\.deepEqual\(\s*caseLineViolations\(\s*'GUARD_POSITIVE_BASELINE',\s*GUARD_POSITIVE_BASELINE,\s*GUARD_POSITIVE_CHECKS,?\s*\),\s*\[\],\s*'якорь: линия позитивов сторожа разошлась с таблицей',?\s*\);\s*assert\.deepEqual\(\s*positiveCheckViolations\(\s*GUARD_POSITIVE_CHECKS,\s*fs\.readFileSync\(SELF_FILE,\s*'utf8'\),?\s*\),\s*\[\],\s*'якорь: позитив сторожа не исполняется в его файле',?\s*\);\s*assertNonEmptyLines\(\);\s*\}\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'якорь: пустота линий проверяется вызовом',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все четыре линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{\s*assert\.ok\(GRID_MARKERS\.length > 0, 'линия GRID_MARKERS пуста'\);\s*assert\.ok\(GRID_MARKERS_BASELINE\.length > 0, 'линия GRID_MARKERS_BASELINE пуста'\);\s*assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);\s*assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);\s*\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
  {
    name: 'якорь: линия записей реестра GRID_MARKERS удерживается',
    pattern:
      /it\(\s*'линия записей реестра GRID_MARKERS совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*GRID_MARKERS_BASELINE\.length,\s*GRID_MARKERS\.length,\s*'линия GRID_MARKERS_BASELINE покрывает записи реестра один к одному',?\s*\);\s*const found = caseLineViolations\(\s*'GRID_MARKERS_BASELINE',\s*GRID_MARKERS_BASELINE,\s*GRID_MARKERS,?\s*\);\s*assert\.deepEqual\(found, \[\], `линия записей реестра нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии записей реестра снят или его ассерты изменены',
  },
  {
    name: 'независимое чтение: снимок table-grid.ts инициализирован чтением',
    pattern: /const REAL_GRID_TEXT = gridText\(\);/,
    reason: 'снимок table-grid.ts заменён фикстурой',
  },
  {
    name: 'независимое чтение: снимок table.css инициализирован чтением',
    pattern: /const REAL_TABLE_CSS = cssText\(\);/,
    reason: 'снимок table.css заменён фикстурой',
  },
  {
    name: 'независимое чтение: маркеры читают table-grid.ts в прямом тесте',
    pattern:
      /const source = gridText\(\);\s*assert\.equal\(\s*REAL_GRID_TEXT,\s*source,\s*'[^']*',?\s*\);\s*const violations = markerViolations\(\s*GRID_MARKERS,\s*new Map\(\[\['table-grid\.ts', source\]\]\),?\s*\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);/,
    reason: 'прямой тест перестал независимо читать table-grid.ts или снял сверку маркеров',
  },
  {
    name: 'независимое чтение: кольцо читает table.css в прямом тесте',
    pattern:
      /const css = cssText\(\);\s*assert\.equal\(\s*REAL_TABLE_CSS,\s*css,\s*'[^']*',?\s*\);\s*const violations = ringViolations\(css\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);/,
    reason: 'прямой тест перестал независимо читать table.css или снял сверку кольца',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'позитивы сторожа: it удерживается',
  'позитивы сторожа: якорь в первом it на месте',
  'якорь: пустота линий проверяется вызовом',
  'линии включения: assertNonEmptyLines проверяет все четыре линии',
  'якорь: линия имён кейсов самопроверки удерживается',
  'якорь: линия записей реестра GRID_MARKERS удерживается',
  'независимое чтение: снимок table-grid.ts инициализирован чтением',
  'независимое чтение: снимок table.css инициализирован чтением',
  'независимое чтение: маркеры читают table-grid.ts в прямом тесте',
  'независимое чтение: кольцо читает table.css в прямом тесте',
];

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(GRID_MARKERS.length > 0, 'линия GRID_MARKERS пуста');
  assert.ok(GRID_MARKERS_BASELINE.length > 0, 'линия GRID_MARKERS_BASELINE пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
}

describe('guard: таблица — единственный Tab-стоп обёртки (9ccc567b)', () => {
  it('линии включения по данным, позитивы и самопроверка не пусты', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'якорь: линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'якорь: позитив сторожа не исполняется в его файле',
    );
    assertNonEmptyLines();
  });

  it('самопроверка логики сторожа', () => {
    for (const probe of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      try {
        probe.run();
      } catch (error) {
        assert.fail(`кейс самопроверки «${probe.name}»: ${(error as Error).message}`);
      }
      const assertionViolations = assertionCountViolations(probe.name, before, selfCheckAssertions);
      assert.deepEqual(assertionViolations, [], assertionViolations.join('\n'));
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      SELF_CHECK_BASELINE.length,
      SELF_CHECK_CASES.length,
      'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',
    );
    const found = caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES);
    assert.deepEqual(found, [], `линия кейсов самопроверки нарушена:\n${found.join('\n')}`);
  });

  it('линия записей реестра GRID_MARKERS совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      GRID_MARKERS_BASELINE.length,
      GRID_MARKERS.length,
      'линия GRID_MARKERS_BASELINE покрывает записи реестра один к одному',
    );
    const found = caseLineViolations(
      'GRID_MARKERS_BASELINE',
      GRID_MARKERS_BASELINE,
      GRID_MARKERS,
    );
    assert.deepEqual(found, [], `линия записей реестра нарушена:\n${found.join('\n')}`);
  });

  it('маркеры гашения вендорских стопов на месте', () => {
    const source = gridText();
    assert.equal(
      REAL_GRID_TEXT,
      source,
      'снимок table-grid.ts разошёлся с независимым чтением',
    );
    const violations = markerViolations(GRID_MARKERS, new Map([['table-grid.ts', source]]));
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('кольцо фокуса обёртки рисуется внутрь (видно в прокручиваемой обёртке)', () => {
    const css = cssText();
    assert.equal(REAL_TABLE_CSS, css, 'снимок table.css разошёлся с независимым чтением');
    const violations = ringViolations(css);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('позитивы сторожа: проверки реально исполняются в файле', () => {
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    assert.deepEqual(
      caseLineViolations('GUARD_POSITIVE_BASELINE', GUARD_POSITIVE_BASELINE, GUARD_POSITIVE_CHECKS),
      [],
      'линия позитивов сторожа разошлась с таблицей',
    );
    assert.deepEqual(
      positiveCheckViolations(GUARD_POSITIVE_CHECKS, fs.readFileSync(SELF_FILE, 'utf8')),
      [],
      'позитив сторожа не исполняется в его файле',
    );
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
const SELF_SOURCE_SKELETON_HASH = 'ac255cf4b1277d08';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным, позитивы и самопроверка не пусты', hash: '165446168426700b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'линия записей реестра GRID_MARKERS совпадает с таблицей (двусторонняя)', hash: '0d4ef432f038a8b4' },
  { name: 'маркеры гашения вендорских стопов на месте', hash: '8d4bd9fc46d54736' },
  { name: 'кольцо фокуса обёртки рисуется внутрь (видно в прокручиваемой обёртке)', hash: '760a4c6c6be2fc06' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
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
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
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
