/**
 * Ошибка 29894765 «Вкладка "События" не восстанавливает вид при возврате».
 *
 * Симптом: `view_mode` вкладки равен `activity`, в снимке вкладки есть
 * сохранённый отбор, но при открытии сети экран откатывается к карте. Корень —
 * локальный предикат `knownView` в `app.ts` знал только `structures`,
 * `chronicle`, `publications` (вид `activity` отбрасывался, восстановление
 * падало на legacy-ключ/карту).
 *
 * Контракт: перечень видов рабочего стола — ОДИН канонический список
 * (`WORKSPACE_VIEWS` в `state.ts`), предикат вида и правило «снимок вкладки →
 * legacy-ключ → карта» проверяются таблицей по КАЖДОМУ виду. Пропуск вида в
 * предикате (поведение до фикса) краснит таблицу, а не один случай.
 *
 * Плюс type-level сторож: вид рабочей области (`WorkspaceView`), режим вида в
 * снимке вкладки (`TabViewMode` main-процесса) и словарь экранных панелей
 * (`ActionPanel`) обязаны совпадать — иначе `view_mode` нового экрана не
 * сохранится, не прочитается или панель выпадет из палитры команд.
 *
 * Вид «Таймлапс» (задача f94af44b, требование 7c98ebca): строка `timelapse`
 * добавлена в таблицу ожиданий `EXPECTED_VIEWS`; ассерты миграции не ослаблены.
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции-детекторы (`tableViolations`,
 * `predicateViolations`, `resolveViolations`, `sourceViewListViolations`,
 * `listDiffViolations`); фикстурная таблица `SELF_CHECK_CASES` содержит кейсы
 * «должно краснить» и «должно быть чисто» на КАЖДУЮ ветку каждого детектора —
 * один ассерт на кейс; таблица кейсов и линия имён `SELF_CHECK_BASELINE`
 * сверяются двусторонне (`caseLineViolations`: строка без кейса, кейс вне
 * линии, пустая линия); `assert` обёрнут Proxy-счётчиком `selfCheckAssertions`,
 * и на каждый кейс требуется «число проверок > 0» (`assertionCountViolations`,
 * его фикстурные якоря — в таблице); канонический список видов читается
 * НЕЗАВИСИМО — по тексту `state.ts` (`sourceViewListViolations`), а не только из
 * импортированного модуля. Якорный блок `self-source-anchors` держит полный
 * текст каждого `it(...)` и скелет файла вне `it`; пара взаимных якорных `it`
 * ловит снятие каждого из них и подмену собственного чтения.
 *
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии `SELF_CHECK_BASELINE` и кейса
 *     `SELF_CHECK_CASES` одной пары неотличимо от «так и было» — граница
 *     только для пары «кейс + строка линии».
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- client/tests/workspace-view-restore.test.ts`,
 *     `guard-anchors-fresh.test.ts`), а не самим сторожем: позитивов-мета с
 *     шаблоном по собственному файлу в нём нет.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

import type { TabViewMode } from '../src/main/ipc/contract.js';
import type { ActionPanel } from '../src/renderer/lib/action-registry.js';
import {
  WORKSPACE_VIEWS,
  isWorkspaceView,
  resolveWorkspaceView,
  type WorkspaceView,
} from '../src/renderer/state.js';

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
/** Источник канонического списка видов (независимое чтение реального файла). */
const STATE_TS = path.join(CLIENT_ROOT, 'src', 'renderer', 'state.ts');

/**
 * Явная таблица «вид → подпись»: ожидаемый состав перечислен литералами, а не
 * ссылкой на тот же массив, иначе проверка была бы вакуумной.
 */
const EXPECTED_VIEWS: ReadonlyArray<readonly [WorkspaceView, string]> = [
  ['map', 'Карта'],
  ['structures', 'Структуры'],
  ['chronicle', 'Дневник'],
  ['timelapse', 'Таймлапс'],
  ['activity', 'События'],
  ['publications', 'Публикации'],
];

/**
 * Линия включения по данным: значения, не являющиеся видом рабочего стола.
 * Пустая линия красит отдельную проверку детектора (`predicateViolations`).
 */
const UNKNOWN_VIEW_VALUES: readonly (string | null | undefined)[] = [
  null,
  undefined,
  '',
  'events',
  'Activity',
  'maps',
  ' activities',
];

/** Литерал канонического списка видов в `state.ts` (независимое чтение). */
const WORKSPACE_VIEWS_LITERAL_RE = /export const WORKSPACE_VIEWS = \[([\s\S]*?)\] as const;/;

/** Нарушения расхождения двух списков видов: `subject` — где искали. */
function listDiffViolations(
  actual: readonly string[],
  expected: readonly string[],
  subject: string,
): string[] {
  return [
    ...expected
      .filter((view) => !actual.includes(view))
      .map((view) => `${view}: вида нет ${subject}`),
    ...actual
      .filter((view) => !expected.includes(view))
      .map((view) => `${view}: лишний вид ${subject}`),
  ];
}

/** Нарушения линии видов и таблицы ожиданий (ветки — по одной на причину). */
function tableViolations(
  views: readonly string[],
  expected: readonly (readonly [string, string])[],
): string[] {
  if (expected.length === 0) {
    return ['линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля'];
  }
  if (views.length === 0) {
    return ['список видов пуст — WORKSPACE_VIEWS не сокращается до нуля'];
  }
  const duplicates = [...new Set(views.filter((view, index) => views.indexOf(view) !== index))].map(
    (view) => `${view}: вид повторяется в списке видов`,
  );
  if (duplicates.length > 0) return duplicates;
  return listDiffViolations(
    views,
    expected.map(([view]) => view),
    'в списке видов WORKSPACE_VIEWS',
  );
}

/** Нарушения независимого чтения литерала `WORKSPACE_VIEWS` из `state.ts`. */
function sourceViewListViolations(
  source: string,
  expected: readonly (readonly [string, string])[],
): string[] {
  if (expected.length === 0) {
    return ['линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля'];
  }
  const match = WORKSPACE_VIEWS_LITERAL_RE.exec(source);
  if (match === null) {
    return ['в state.ts не найден литерал export const WORKSPACE_VIEWS = [...] as const'];
  }
  const actual = Array.from((match[1] ?? '').matchAll(/'([a-z]+)'/g), (item) => item[1] as string);
  if (actual.length === 0) {
    return ['литерал WORKSPACE_VIEWS в state.ts не содержит ни одного вида'];
  }
  return listDiffViolations(
    actual,
    expected.map(([view]) => view),
    'в литерале WORKSPACE_VIEWS (state.ts)',
  );
}

/**
 * Нарушения предиката вида: каждый ожидаемый вид распознаётся, а каждое
 * значение линии `UNKNOWN_VIEW_VALUES` — нет.
 */
function predicateViolations(
  probe: (value: string | null | undefined) => boolean,
  views: readonly string[],
  unknowns: readonly (string | null | undefined)[],
): string[] {
  if (views.length === 0) {
    return ['линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля'];
  }
  if (unknowns.length === 0) {
    return ['линия UNKNOWN_VIEW_VALUES пуста — перечень неизвестных значений не сокращается до нуля'];
  }
  return [
    ...views
      .filter((view) => probe(view) !== true)
      .map((view) => `${view}: предикат вида не распознаёт вид`),
    ...unknowns
      .filter((value) => probe(value) !== false)
      .map((value) => `${String(value)}: неизвестное значение распознано как вид`),
  ];
}

/**
 * Нарушения правила восстановления вида: снимок вкладки сильнее legacy-ключа,
 * неизвестные значения и отсутствие снимков дают карту.
 */
function resolveViolations(
  resolve: (tab: string | null, legacy: string | null) => string,
  views: readonly string[],
): string[] {
  if (views.length === 0) {
    return ['линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля'];
  }
  const violations: string[] = [];
  for (const view of views) {
    if (resolve(view, null) !== view) {
      violations.push(`${view}: снимок вкладки не восстанавливается`);
    }
    if (resolve(null, view) !== view) {
      violations.push(`${view}: legacy-ключ не восстанавливается`);
    }
    const other = view === 'structures' ? 'map' : 'structures';
    if (resolve(view, other) !== view) {
      violations.push(`${view}: снимок вкладки не сильнее legacy-ключа`);
    }
    if (resolve('structures', view) !== 'structures') {
      violations.push(`${view}: известный снимок вкладки перебит legacy-ключом`);
    }
  }
  if (resolve(null, null) !== 'map') {
    violations.push('без снимков вид не карта');
  }
  if (resolve('', '') !== 'map') {
    violations.push('пустые значения видов — не карта');
  }
  if (resolve('events', 'book') !== 'map') {
    violations.push('чужие значения видов — не карта');
  }
  return violations;
}

/** Фикстура «чистого» правила восстановления: знает ровно `map` и `structures`. */
const CLEAN_VIEWS = ['map', 'structures'] as const;
function cleanResolve(
  tab: string | null,
  legacy: string | null,
  known: readonly string[] = CLEAN_VIEWS,
): string {
  if (tab !== null && known.includes(tab)) return tab;
  if (legacy !== null && known.includes(legacy)) return legacy;
  return 'map';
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

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на каждую
 * ветку детекторов сторожа, счётчик проверок и линию имён кейсов. Один ассерт
 * на кейс; имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'tableViolations: пустая линия EXPECTED_VIEWS — красный',
    run: () =>
      assert.deepEqual(tableViolations(['map'], []), [
        'линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля',
      ]),
  },
  {
    name: 'tableViolations: пустой список видов — красный',
    run: () =>
      assert.deepEqual(tableViolations([], [['map', 'Карта']]), [
        'список видов пуст — WORKSPACE_VIEWS не сокращается до нуля',
      ]),
  },
  {
    name: 'tableViolations: повтор вида — красный',
    run: () =>
      assert.deepEqual(
        tableViolations(['map', 'map'], [['map', 'Карта']]),
        ['map: вид повторяется в списке видов'],
      ),
  },
  {
    name: 'tableViolations: вида нет в списке — красный',
    run: () =>
      assert.deepEqual(
        tableViolations(['map'], [
          ['map', 'Карта'],
          ['timelapse', 'Таймлапс'],
        ]),
        ['timelapse: вида нет в списке видов WORKSPACE_VIEWS'],
      ),
  },
  {
    name: 'tableViolations: лишний вид в списке — красный',
    run: () =>
      assert.deepEqual(tableViolations(['map', 'ghost'], [['map', 'Карта']]), [
        'ghost: лишний вид в списке видов WORKSPACE_VIEWS',
      ]),
  },
  {
    name: 'tableViolations: согласованная таблица — чисто',
    run: () =>
      assert.deepEqual(
        tableViolations(['map', 'structures'], [
          ['map', 'Карта'],
          ['structures', 'Структуры'],
        ]),
        [],
      ),
  },
  {
    name: 'sourceViewListViolations: пустая линия ожиданий — красный',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations('export const WORKSPACE_VIEWS = [\n  \'map\',\n] as const;', []),
        ['линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля'],
      ),
  },
  {
    name: 'sourceViewListViolations: литерал не найден — красный',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations('export const OTHER = [] as const;', [['map', 'Карта']]),
        ['в state.ts не найден литерал export const WORKSPACE_VIEWS = [...] as const'],
      ),
  },
  {
    name: 'sourceViewListViolations: пустой литерал — красный',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations('export const WORKSPACE_VIEWS = [\n] as const;', [
          ['map', 'Карта'],
        ]),
        ['литерал WORKSPACE_VIEWS в state.ts не содержит ни одного вида'],
      ),
  },
  {
    name: 'sourceViewListViolations: вида нет в литерале — красный',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations("export const WORKSPACE_VIEWS = [\n  'map',\n] as const;", [
          ['map', 'Карта'],
          ['timelapse', 'Таймлапс'],
        ]),
        ['timelapse: вида нет в литерале WORKSPACE_VIEWS (state.ts)'],
      ),
  },
  {
    name: 'sourceViewListViolations: лишний вид в литерале — красный',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations(
          "export const WORKSPACE_VIEWS = [\n  'map',\n  'ghost',\n] as const;",
          [['map', 'Карта']],
        ),
        ['ghost: лишний вид в литерале WORKSPACE_VIEWS (state.ts)'],
      ),
  },
  {
    name: 'sourceViewListViolations: согласованный литерал — чисто',
    run: () =>
      assert.deepEqual(
        sourceViewListViolations(
          "export const WORKSPACE_VIEWS = [\n  'map',\n  'structures',\n] as const;",
          [
            ['map', 'Карта'],
            ['structures', 'Структуры'],
          ],
        ),
        [],
      ),
  },
  {
    name: 'predicateViolations: пустая линия видов — красный',
    run: () =>
      assert.deepEqual(predicateViolations(() => true, [], [null]), [
        'линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля',
      ]),
  },
  {
    name: 'predicateViolations: пустая линия неизвестных — красный',
    run: () =>
      assert.deepEqual(predicateViolations(() => true, ['map'], []), [
        'линия UNKNOWN_VIEW_VALUES пуста — перечень неизвестных значений не сокращается до нуля',
      ]),
  },
  {
    name: 'predicateViolations: вид не распознан — красный',
    run: () =>
      assert.deepEqual(predicateViolations((value) => value === 'other', ['map'], [null]), [
        'map: предикат вида не распознаёт вид',
      ]),
  },
  {
    name: 'predicateViolations: неизвестное значение распознано — красный',
    run: () =>
      assert.deepEqual(predicateViolations(() => true, ['map'], ['events']), [
        'events: неизвестное значение распознано как вид',
      ]),
  },
  {
    name: 'predicateViolations: согласованный предикат — чисто',
    run: () =>
      assert.deepEqual(
        predicateViolations(
          (value) => value === 'map' || value === 'structures',
          ['map', 'structures'],
          UNKNOWN_VIEW_VALUES,
        ),
        [],
      ),
  },
  {
    name: 'resolveViolations: пустая линия видов — красный',
    run: () =>
      assert.deepEqual(resolveViolations(cleanResolve, []), [
        'линия EXPECTED_VIEWS пуста — перечень видов не сокращается до нуля',
      ]),
  },
  {
    name: 'resolveViolations: снимок вкладки не восстанавливается — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === 'structures' && legacy === null ? 'map' : cleanResolve(tab, legacy),
          ['structures'],
        ),
        ['structures: снимок вкладки не восстанавливается'],
      ),
  },
  {
    name: 'resolveViolations: legacy-ключ не восстанавливается — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === null && legacy === 'structures' ? 'map' : cleanResolve(tab, legacy),
          ['structures'],
        ),
        ['structures: legacy-ключ не восстанавливается'],
      ),
  },
  {
    name: 'resolveViolations: снимок вкладки не сильнее legacy-ключа — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === 'structures' && legacy === 'map' ? 'map' : cleanResolve(tab, legacy),
          ['structures'],
        ),
        ['structures: снимок вкладки не сильнее legacy-ключа'],
      ),
  },
  {
    name: 'resolveViolations: известный снимок перебит legacy-ключом — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === 'structures' && legacy === 'map' ? 'map' : cleanResolve(tab, legacy),
          ['map'],
        ),
        ['map: известный снимок вкладки перебит legacy-ключом'],
      ),
  },
  {
    name: 'resolveViolations: без снимков вид не карта — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === null && legacy === null ? 'chronicle' : cleanResolve(tab, legacy),
          ['map'],
        ),
        ['без снимков вид не карта'],
      ),
  },
  {
    name: 'resolveViolations: пустые значения видов не карта — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) => (tab === '' && legacy === '' ? 'chronicle' : cleanResolve(tab, legacy)),
          ['map'],
        ),
        ['пустые значения видов — не карта'],
      ),
  },
  {
    name: 'resolveViolations: чужие значения видов не карта — красный',
    run: () =>
      assert.deepEqual(
        resolveViolations(
          (tab, legacy) =>
            tab === 'events' && legacy === 'book' ? 'events' : cleanResolve(tab, legacy),
          ['map'],
        ),
        ['чужие значения видов — не карта'],
      ),
  },
  {
    name: 'resolveViolations: согласованное правило — чисто',
    run: () => assert.deepEqual(resolveViolations(cleanResolve, ['map', 'structures']), []),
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
  'tableViolations: пустая линия EXPECTED_VIEWS — красный',
  'tableViolations: пустой список видов — красный',
  'tableViolations: повтор вида — красный',
  'tableViolations: вида нет в списке — красный',
  'tableViolations: лишний вид в списке — красный',
  'tableViolations: согласованная таблица — чисто',
  'sourceViewListViolations: пустая линия ожиданий — красный',
  'sourceViewListViolations: литерал не найден — красный',
  'sourceViewListViolations: пустой литерал — красный',
  'sourceViewListViolations: вида нет в литерале — красный',
  'sourceViewListViolations: лишний вид в литерале — красный',
  'sourceViewListViolations: согласованный литерал — чисто',
  'predicateViolations: пустая линия видов — красный',
  'predicateViolations: пустая линия неизвестных — красный',
  'predicateViolations: вид не распознан — красный',
  'predicateViolations: неизвестное значение распознано — красный',
  'predicateViolations: согласованный предикат — чисто',
  'resolveViolations: пустая линия видов — красный',
  'resolveViolations: снимок вкладки не восстанавливается — красный',
  'resolveViolations: legacy-ключ не восстанавливается — красный',
  'resolveViolations: снимок вкладки не сильнее legacy-ключа — красный',
  'resolveViolations: известный снимок перебит legacy-ключом — красный',
  'resolveViolations: без снимков вид не карта — красный',
  'resolveViolations: пустые значения видов не карта — красный',
  'resolveViolations: чужие значения видов не карта — красный',
  'resolveViolations: согласованное правило — чисто',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

describe('восстановление вида рабочей области (ошибка 29894765)', () => {
  it('линии включения по данным и таблица самопроверки не пусты', () => {
    assert.ok(EXPECTED_VIEWS.length > 0, 'линия EXPECTED_VIEWS пуста');
    assert.ok(UNKNOWN_VIEW_VALUES.length > 0, 'линия UNKNOWN_VIEW_VALUES пуста');
    assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
    assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  });

  it('канонический список видов — ровно шесть видов без повторов', () => {
    const views = WORKSPACE_VIEWS.map((view) => view as string);
    assert.deepEqual(tableViolations(views, EXPECTED_VIEWS), []);
    assert.equal(new Set(WORKSPACE_VIEWS).size, WORKSPACE_VIEWS.length, 'вид не повторяется');
    assert.equal(WORKSPACE_VIEWS.length, EXPECTED_VIEWS.length, 'видов ровно столько, сколько в таблице');
  });

  it('канонический список видов в state.ts совпадает с таблицей ожиданий (независимое чтение)', () => {
    const source = fs.readFileSync(STATE_TS, 'utf8');
    assert.deepEqual(sourceViewListViolations(source, EXPECTED_VIEWS), []);
    assert.equal(
      sourceViewListViolations(source, EXPECTED_VIEWS).length,
      0,
      'литерал WORKSPACE_VIEWS в state.ts обязан совпадать с EXPECTED_VIEWS',
    );
  });

  it('каждый вид распознаётся, восстанавливается и не подменяется неизвестным значением', () => {
    const views = EXPECTED_VIEWS.map(([view]) => view as string);
    assert.deepEqual(predicateViolations(isWorkspaceView, views, UNKNOWN_VIEW_VALUES), []);
    assert.deepEqual(resolveViolations(resolveWorkspaceView, views), []);
    for (const [view, label] of EXPECTED_VIEWS) {
      assert.equal(
        resolveWorkspaceView(view, null),
        view,
        `${label}: снимок вкладки восстанавливается`,
      );
    }
  });

  it('тип режима вида вкладки (main) и вид рабочей области не расходятся', () => {
    // Оба направления проверяет typecheck: вид только в одном union — ошибка типа.
    const asTabModes: readonly TabViewMode[] = WORKSPACE_VIEWS;
    const asWorkspaceViews: readonly WorkspaceView[] = asTabModes;
    assert.equal(asWorkspaceViews.length, WORKSPACE_VIEWS.length);
  });

  it('словарь экранных панелей действий совпадает со словарём видов', () => {
    // `ActionPanel` объявлен «одним словарём панелей» с `WorkspaceView`
    // (`action-registry.ts`): вид, добавленный только в один union, — ошибка типа.
    const asPanels: readonly ActionPanel[] = WORKSPACE_VIEWS;
    const backToViews: readonly WorkspaceView[] = asPanels;
    assert.equal(backToViews.length, WORKSPACE_VIEWS.length);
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
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <путь файла>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'f607f3e7bac484c2';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и таблица самопроверки не пусты', hash: '7ae4437b51abeadb' },
  { name: 'канонический список видов — ровно шесть видов без повторов', hash: 'aae98b88d321028f' },
  { name: 'канонический список видов в state.ts совпадает с таблицей ожиданий (независимое чтение)', hash: 'b35ca6ac7d28a7fb' },
  { name: 'каждый вид распознаётся, восстанавливается и не подменяется неизвестным значением', hash: '9568711cf3738cb0' },
  { name: 'тип режима вида вкладки (main) и вид рабочей области не расходятся', hash: 'bf0326687f29634e' },
  { name: 'словарь экранных панелей действий совпадает со словарём видов', hash: 'bce0c25b2e2afb09' },
  { name: 'самопроверка логики сторожа', hash: 'dc51b468d551ea3e' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'b353f40fd5f81368' },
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
