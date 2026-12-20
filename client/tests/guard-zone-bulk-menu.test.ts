/**
 * Сторож массовых команд зоны карты (задача 10f61d81, версия 0.17.2;
 * сценарий `e0acdfe2` «Зона: добавить/удалить всё»).
 *
 * Правила, которые держит файл:
 * 1. Контекстное меню пустого места ВСЕХ трёх зон (родители, родственники, низ)
 *    содержит пункты «Добавить все к выделению» и «Удалить все из выделения».
 * 2. Подписи — из словаря `t()` (guard-i18n-parity держит полноту ru/en/zh),
 *    а `actionId` у пунктов НЕТ: у команд нет клавиатурного сочетания, реестр
 *    действий их не выражает (требование 1 постановки).
 * 3. Доступность считается по снимку состава зоны и выделению: пустая зона,
 *    идущая догрузка, недоступный отбор, «всё уже выделено», отсутствие
 *    выделенных мыслей зоны и сменившийся состав отбора при том же `total`
 *    гасят или открывают пункт так же, как `zoneBulkAvailability`.
 * 4. Существующие пункты меню зоны не изменились: «Добавить мысль» есть у
 *    родителей/потомков и нет у родственников, «Сортировка» есть всегда и
 *    недоступна при активном отборе.
 *
 * Самопроверка. Логика сторожа — чистые функции {@link bulkPresenceViolations},
 * {@link availabilityViolations}, {@link existingItemsViolations}; фикстурные
 * кейсы {@link PRESENCE_CASES}, {@link AVAILABILITY_CASES}, {@link EXISTING_CASES}
 * держат «должно краснить» и «должно быть чисто». Линии включения по данным —
 * все пять — ЛИТЕРАЛЬНЫЕ снимки, а не вычисление из таблиц:
 * {@link ZONE_DIRS_BASELINE} (направления зоны), {@link BULK_LABEL_BASELINE}
 * (реестр подписей) и линии кейсов {@link PRESENCE_BASELINE},
 * {@link AVAILABILITY_BASELINE}, {@link EXISTING_BASELINE}. Снятие кейса из
 * таблицы, строки из линии или лишний кейс краснят сторож.
 *
 * Ветки линий проверяются собственной таблицей {@link LINE_SELF_CHECK_CASES}:
 * на каждую из пяти линий — пустая линия без кейсов (различима только своей
 * веткой), снятая строка (пустой фактический набор), лишняя запись и
 * согласованность; плюс фикстурные кейсы самих `caseLineViolations` и
 * `entryLineViolations`. Собственная линия таблицы —
 * {@link LINE_SELF_CHECK_BASELINE} (тоже литерал).
 *
 * Мутационная удержанность. Снятие `...bulkItems` из `buildZoneMenuItems`
 * краснит проверку наличия (круг 1: 7 fail/20 pass); включение `actionId` у
 * зонной команды краснит присутствие; возврат доступности на пустой зоне —
 * `availabilityViolations`; снятие запрета «Добавить мысль» у родственников и
 * снятие `disabled` у сортировки при отборе — `existingItemsViolations`.
 * Удаление кейса из таблицы краснит линию кейсов и кейс «согласована»;
 * отключение любой ветки линий краснит `LINE_SELF_CHECK_CASES`.
 *
 * Одновременное удаление кейса и его строки линии краснит якорь скелета и
 * тексты `it`; новое направление зоны добавляется в `ZONE_DIRS` и линию вместе,
 * а новая фикстурная таблица — в `LINE_SELF_CHECK_BASELINE` отдельной строкой.
 * Набор зон продукта ограничен типом `parents | siblings | children`. Сторож
 * проверяет состав и доступность собранного меню, а не фактическую догрузку
 * зоны — её держат юнит-тесты `zone-bulk.test.ts` и GUI-стенды задачи.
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
import { describe, it } from 'node:test';
import fs from 'node:fs';

import { ShimElement } from './dom-shim.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Ставит шим DOM, нужный импорту меню (как guard-menu-action-chord). */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    body: new ShimElement('body'),
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.innerWidth = 1024;
  win.innerHeight = 768;
}

installShim();

const { menuInternals } = await import('../src/renderer/canvas/context-menu.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const { EMPTY_ZONE_BULK, zoneBulkAvailability } = await import(
  '../src/renderer/canvas/zone-bulk.js'
);

type ZoneDir = 'parents' | 'siblings' | 'children';
type MenuItem = ReturnType<typeof menuInternals.buildZoneMenuItems>[number];
type Snapshot = typeof EMPTY_ZONE_BULK;

/* -------------------------------------------------------------------------- */
/* Реестр и линии включения по данным                                          */
/* -------------------------------------------------------------------------- */

/**
 * Реестр подписей массовых команд зоны: ключ словаря → роль пункта. Сторож
 * обязан найти в меню по пункту на каждую запись; подпись берётся только из
 * `t()`, поэтому список — единственный источник ожидаемых подписей.
 */
const BULK_LABEL_REGISTRY = {
  'contextMenu.zoneBulkAddAll': 'add',
  'contextMenu.zoneBulkRemoveAll': 'remove',
} as const;

/** Снимок реестра подписей: перечень только растёт (снятие строки краснит). */
const BULK_LABEL_BASELINE: readonly string[] = [
  'contextMenu.zoneBulkAddAll',
  'contextMenu.zoneBulkRemoveAll',
];

/**
 * Направления зоны, которые обязан обойти сторож. Снимок в линии: снятие
 * строки линии краснит; граница одновременного удаления — в шапке файла.
 */
const ZONE_DIRS: readonly ZoneDir[] = ['parents', 'siblings', 'children'];

/** Снимок набора направлений: перечень только растёт. */
const ZONE_DIRS_BASELINE: readonly string[] = ['parents', 'siblings', 'children'];

/* -------------------------------------------------------------------------- */
/* Чистые функции сторожа                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Нейтральный вид пункта меню зоны: сторож не зависит от формы `MenuItem`
 * продукта, поэтому логику можно гонять на фикстурах.
 */
interface MenuRow {
  label: string;
  actionId?: string;
  disabled?: boolean;
  hasSubmenu: boolean;
}

/** Пункты меню продукта → нейтральные строки для чистых функций. */
function rowsOf(items: readonly MenuItem[]): MenuRow[] {
  return items.map((entry) => ({
    label: entry.label,
    actionId: entry.actionId,
    disabled: entry.disabled,
    hasSubmenu: entry.submenu !== undefined,
  }));
}

/** Найти пункт по подписи из словаря. */
function byKey(rows: readonly MenuRow[], key: keyof typeof BULK_LABEL_REGISTRY): MenuRow | undefined {
  return rows.find((row) => row.label === t(key));
}

/**
 * Правило 1–2: каждый зарегистрированный пункт есть в меню, его подпись — из
 * словаря, `actionId` не задан (у команды нет сочетания), пункт не подменю.
 */
function bulkPresenceViolations(rows: readonly MenuRow[]): string[] {
  const violations: string[] = [];
  for (const key of Object.keys(BULK_LABEL_REGISTRY) as (keyof typeof BULK_LABEL_REGISTRY)[]) {
    const label = t(key);
    const found = byKey(rows, key);
    if (found === undefined) {
      violations.push(`нет пункта «${label}» (${key})`);
      continue;
    }
    if (found.actionId !== undefined) {
      violations.push(`«${label}»: задан actionId ${JSON.stringify(found.actionId)} — у команды без сочетания его быть не должно`);
    }
    if (found.hasSubmenu) {
      violations.push(`«${label}»: пункт оказался подменю`);
    }
  }
  return violations;
}

/** Ожидаемая доступность пунктов (значение `zoneBulkAvailability`). */
interface BulkAvailability {
  add: boolean;
  remove: boolean;
}

/** Правило 3: доступность пунктов совпадает с ожиданием. */
function availabilityViolations(
  rows: readonly MenuRow[],
  expected: BulkAvailability,
): string[] {
  const checks: readonly { key: keyof typeof BULK_LABEL_REGISTRY; wanted: boolean }[] = [
    { key: 'contextMenu.zoneBulkAddAll', wanted: expected.add },
    { key: 'contextMenu.zoneBulkRemoveAll', wanted: expected.remove },
  ];
  const violations: string[] = [];
  for (const { key, wanted } of checks) {
    const found = byKey(rows, key);
    if (found === undefined) {
      violations.push(`нет пункта «${t(key)}» — доступность не проверить`);
      continue;
    }
    const disabled = found.disabled === true;
    if (wanted && disabled) violations.push(`«${t(key)}» недоступен, ожидался доступным`);
    if (!wanted && !disabled) violations.push(`«${t(key)}» доступен, ожидался недоступным`);
  }
  return violations;
}

/** Правило 4: существующие пункты зоны и подменю сортировки не изменились. */
function existingItemsViolations(
  dir: ZoneDir,
  rows: readonly MenuRow[],
  viewResultActive: boolean,
): string[] {
  const violations: string[] = [];
  const hasAddThought = rows.some((row) => row.label === t('contextMenu.addThought'));
  if (dir === 'siblings' && hasAddThought) {
    violations.push('у зоны родственников «Добавить мысль» быть не должно');
  }
  if (dir !== 'siblings' && !hasAddThought) {
    violations.push('нет пункта «Добавить мысль»');
  }
  const sort = rows.find((row) => row.hasSubmenu);
  if (sort === undefined) {
    violations.push('нет подменю сортировки');
  } else if (viewResultActive && sort.disabled !== true) {
    violations.push('при активном отборе подменю сортировки обязано быть недоступно');
  }
  return violations;
}

/**
 * Линия кейсов: пустая линия, снятый кейс и кейс вне линии — красный.
 * Сверка строгая (кейс и линия в одном файле): снятие строки линии вместе с
 * кейсом краснит якорь скелета и тексты `it` (точный список — в шапке файла).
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
    ...baseline.filter((name) => !names.has(name)).map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names].filter((name) => !baseline.includes(name)).map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/** Линия включения: пустая линия и расхождение снимка с фактическим набором. */
function entryLineViolations(
  lineName: string,
  baseline: readonly string[],
  actual: readonly string[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень не сокращается до нуля`];
  }
  const actualSet = new Set(actual);
  return [
    ...baseline.filter((entry) => !actualSet.has(entry)).map((entry) => `${entry}: строка линии ${lineName} снята`),
    ...actual.filter((entry) => !baseline.includes(entry)).map((entry) => `${entry}: записи нет в линии ${lineName}`),
  ];
}

/* -------------------------------------------------------------------------- */
/* Фикстуры и таблицы кейсов                                                   */
/* -------------------------------------------------------------------------- */

/** Готовый набор строк меню зоны для фикстуры. */
function fixtureRows(over: {
  addLabel?: string;
  addActionId?: string;
  addDisabled?: boolean;
  addSubmenu?: boolean;
  removeLabel?: string;
  removeDisabled?: boolean;
  addThought?: boolean;
  sort?: boolean;
  sortDisabled?: boolean;
} = {}): MenuRow[] {
  return [
    ...(over.addThought === false
      ? []
      : [{ label: t('contextMenu.addThought'), hasSubmenu: false }]),
    {
      label: over.addLabel ?? t('contextMenu.zoneBulkAddAll'),
      actionId: over.addActionId,
      disabled: over.addDisabled,
      hasSubmenu: over.addSubmenu ?? false,
    },
    {
      label: over.removeLabel ?? t('contextMenu.zoneBulkRemoveAll'),
      disabled: over.removeDisabled,
      hasSubmenu: false,
    },
    ...(over.sort === false
      ? []
      : [{ label: t('contextMenu.sort'), hasSubmenu: true, disabled: over.sortDisabled }]),
  ];
}

/** Фикстурный кейс самопроверки: ожидается красный или чистота. */
interface SelfCheckCase {
  name: string;
  expected: 'red' | 'clean';
  violations: string[];
}

/** Кейсы правила наличия/подписей/сочетания. */
const PRESENCE_CASES: SelfCheckCase[] = [
  {
    name: 'наличие: нет «Добавить все»',
    expected: 'red',
    violations: bulkPresenceViolations(fixtureRows({ addLabel: 'Чужой пункт' })),
  },
  {
    name: 'наличие: нет «Удалить все»',
    expected: 'red',
    violations: bulkPresenceViolations(fixtureRows({ removeLabel: 'Чужой пункт' })),
  },
  {
    name: 'наличие: у команды задан actionId',
    expected: 'red',
    violations: bulkPresenceViolations(fixtureRows({ addActionId: 'zone.bulkAdd' })),
  },
  {
    name: 'наличие: пункт оказался подменю',
    expected: 'red',
    violations: bulkPresenceViolations(fixtureRows({ addSubmenu: true })),
  },
  {
    name: 'наличие: оба пункта на месте',
    expected: 'clean',
    violations: bulkPresenceViolations(fixtureRows()),
  },
];

/** Кейсы правила доступности. */
const AVAILABILITY_CASES: SelfCheckCase[] = [
  {
    name: 'доступность: «Добавить все» погашен, ожидался доступным',
    expected: 'red',
    violations: availabilityViolations(fixtureRows({ addDisabled: true }), {
      add: true,
      remove: false,
    }),
  },
  {
    name: 'доступность: «Удалить все» погашен, ожидался доступным',
    expected: 'red',
    violations: availabilityViolations(fixtureRows({ addDisabled: true, removeDisabled: true }), {
      add: false,
      remove: true,
    }),
  },
  {
    name: 'доступность: «Добавить все» доступен, ожидался погашенным',
    expected: 'red',
    violations: availabilityViolations(fixtureRows(), { add: false, remove: false }),
  },
  {
    name: 'доступность: «Удалить все» доступен, ожидался погашенным',
    expected: 'red',
    violations: availabilityViolations(fixtureRows({ removeDisabled: false }), {
      add: false,
      remove: false,
    }),
  },
  {
    name: 'доступность: пункта нет — проверить нельзя',
    expected: 'red',
    violations: availabilityViolations(fixtureRows({ addLabel: 'Чужой пункт' }), {
      add: true,
      remove: false,
    }),
  },
  {
    name: 'доступность: оба пункта доступны',
    expected: 'clean',
    violations: availabilityViolations(fixtureRows(), { add: true, remove: true }),
  },
  {
    name: 'доступность: оба пункта погашены',
    expected: 'clean',
    violations: availabilityViolations(fixtureRows({ addDisabled: true, removeDisabled: true }), {
      add: false,
      remove: false,
    }),
  },
  {
    name: 'доступность: только «Добавить все»',
    expected: 'clean',
    violations: availabilityViolations(fixtureRows({ removeDisabled: true }), {
      add: true,
      remove: false,
    }),
  },
];

/** Кейсы правила существующих пунктов. */
const EXISTING_CASES: SelfCheckCase[] = [
  {
    name: 'существующие: у родственников «Добавить мысль»',
    expected: 'red',
    violations: existingItemsViolations('siblings', fixtureRows(), false),
  },
  {
    name: 'существующие: у родителей нет «Добавить мысль»',
    expected: 'red',
    violations: existingItemsViolations('parents', fixtureRows({ addThought: false }), false),
  },
  {
    name: 'существующие: нет подменю сортировки',
    expected: 'red',
    violations: existingItemsViolations('children', fixtureRows({ sort: false }), false),
  },
  {
    name: 'существующие: при отборе сортировка доступна',
    expected: 'red',
    violations: existingItemsViolations('children', fixtureRows(), true),
  },
  {
    name: 'существующие: родители — пункт и подменю на месте',
    expected: 'clean',
    violations: existingItemsViolations('parents', fixtureRows(), false),
  },
  {
    name: 'существующие: родственники — без пункта, с подменю',
    expected: 'clean',
    violations: existingItemsViolations('siblings', fixtureRows({ addThought: false }), false),
  },
  {
    name: 'существующие: при отборе сортировка погашена',
    expected: 'clean',
    violations: existingItemsViolations('children', fixtureRows({ sortDisabled: true }), true),
  },
];

/**
 * Снимки линий кейсов — ЛИТЕРАЛЬНЫЕ перечни, не `map` из таблиц: снятие кейса
 * из таблицы обязано краснить сторож, а не пересчитывать линию. Перечень
 * только растёт; снятие кейса и строки линии краснит якорь скелета и тексты
 * `it` (точный список границ — в шапке файла).
 */
const PRESENCE_BASELINE: readonly string[] = [
  'наличие: нет «Добавить все»',
  'наличие: нет «Удалить все»',
  'наличие: у команды задан actionId',
  'наличие: пункт оказался подменю',
  'наличие: оба пункта на месте',
];

/** Снимок линии кейсов доступности (литерал, см. выше). */
const AVAILABILITY_BASELINE: readonly string[] = [
  'доступность: «Добавить все» погашен, ожидался доступным',
  'доступность: «Удалить все» погашен, ожидался доступным',
  'доступность: «Добавить все» доступен, ожидался погашенным',
  'доступность: «Удалить все» доступен, ожидался погашенным',
  'доступность: пункта нет — проверить нельзя',
  'доступность: оба пункта доступны',
  'доступность: оба пункта погашены',
  'доступность: только «Добавить все»',
];

/** Снимок линии кейсов существующих пунктов (литерал, см. выше). */
const EXISTING_BASELINE: readonly string[] = [
  'существующие: у родственников «Добавить мысль»',
  'существующие: у родителей нет «Добавить мысль»',
  'существующие: нет подменю сортировки',
  'существующие: при отборе сортировка доступна',
  'существующие: родители — пункт и подменю на месте',
  'существующие: родственники — без пункта, с подменю',
  'существующие: при отборе сортировка погашена',
];

/** Лишний кейс, которого нет ни в одной линии: проверка ветки «кейс вне линии». */
const EXTRA_CASE: SelfCheckCase = {
  name: 'лишний кейс вне линии включения',
  expected: 'clean',
  violations: [],
};

/**
 * Самопроверка веток линий включения. На каждую из пяти линий по четыре
 * кейса: пустая линия БЕЗ кейсов (без своей ветки функция вернёт пусто —
 * маскировка снята), снятая строка (фактический набор пуст), лишняя запись и
 * согласованность. Плюс фикстурные кейсы самих функций линий.
 */
const LINE_SELF_CHECK_CASES: SelfCheckCase[] = [
  // Линия кейсов наличия.
  {
    name: 'линия PRESENCE_BASELINE: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('PRESENCE_BASELINE', [], []),
  },
  {
    name: 'линия PRESENCE_BASELINE: строка линии снята',
    expected: 'red',
    violations: caseLineViolations('PRESENCE_BASELINE', PRESENCE_BASELINE, []),
  },
  {
    name: 'линия PRESENCE_BASELINE: лишний кейс вне линии',
    expected: 'red',
    violations: caseLineViolations('PRESENCE_BASELINE', PRESENCE_BASELINE, [
      ...PRESENCE_CASES,
      EXTRA_CASE,
    ]),
  },
  {
    name: 'линия PRESENCE_BASELINE: согласована',
    expected: 'clean',
    violations: caseLineViolations('PRESENCE_BASELINE', PRESENCE_BASELINE, PRESENCE_CASES),
  },
  // Линия кейсов доступности.
  {
    name: 'линия AVAILABILITY_BASELINE: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('AVAILABILITY_BASELINE', [], []),
  },
  {
    name: 'линия AVAILABILITY_BASELINE: строка линии снята',
    expected: 'red',
    violations: caseLineViolations('AVAILABILITY_BASELINE', AVAILABILITY_BASELINE, []),
  },
  {
    name: 'линия AVAILABILITY_BASELINE: лишний кейс вне линии',
    expected: 'red',
    violations: caseLineViolations('AVAILABILITY_BASELINE', AVAILABILITY_BASELINE, [
      ...AVAILABILITY_CASES,
      EXTRA_CASE,
    ]),
  },
  {
    name: 'линия AVAILABILITY_BASELINE: согласована',
    expected: 'clean',
    violations: caseLineViolations(
      'AVAILABILITY_BASELINE',
      AVAILABILITY_BASELINE,
      AVAILABILITY_CASES,
    ),
  },
  // Линия кейсов существующих пунктов.
  {
    name: 'линия EXISTING_BASELINE: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('EXISTING_BASELINE', [], []),
  },
  {
    name: 'линия EXISTING_BASELINE: строка линии снята',
    expected: 'red',
    violations: caseLineViolations('EXISTING_BASELINE', EXISTING_BASELINE, []),
  },
  {
    name: 'линия EXISTING_BASELINE: лишний кейс вне линии',
    expected: 'red',
    violations: caseLineViolations('EXISTING_BASELINE', EXISTING_BASELINE, [
      ...EXISTING_CASES,
      EXTRA_CASE,
    ]),
  },
  {
    name: 'линия EXISTING_BASELINE: согласована',
    expected: 'clean',
    violations: caseLineViolations('EXISTING_BASELINE', EXISTING_BASELINE, EXISTING_CASES),
  },
  // Линия направлений зоны.
  {
    name: 'линия ZONE_DIRS_BASELINE: пустая линия без записей',
    expected: 'red',
    violations: entryLineViolations('ZONE_DIRS_BASELINE', [], []),
  },
  {
    name: 'линия ZONE_DIRS_BASELINE: строка линии снята',
    expected: 'red',
    violations: entryLineViolations('ZONE_DIRS_BASELINE', ZONE_DIRS_BASELINE, []),
  },
  {
    name: 'линия ZONE_DIRS_BASELINE: запись вне линии',
    expected: 'red',
    violations: entryLineViolations('ZONE_DIRS_BASELINE', ZONE_DIRS_BASELINE, [
      ...ZONE_DIRS,
      '__extra__',
    ]),
  },
  {
    name: 'линия ZONE_DIRS_BASELINE: согласована',
    expected: 'clean',
    violations: entryLineViolations('ZONE_DIRS_BASELINE', ZONE_DIRS_BASELINE, ZONE_DIRS),
  },
  // Линия реестра подписей.
  {
    name: 'линия BULK_LABEL_BASELINE: пустая линия без записей',
    expected: 'red',
    violations: entryLineViolations('BULK_LABEL_BASELINE', [], []),
  },
  {
    name: 'линия BULK_LABEL_BASELINE: строка линии снята',
    expected: 'red',
    violations: entryLineViolations('BULK_LABEL_BASELINE', BULK_LABEL_BASELINE, []),
  },
  {
    name: 'линия BULK_LABEL_BASELINE: запись вне линии',
    expected: 'red',
    violations: entryLineViolations('BULK_LABEL_BASELINE', BULK_LABEL_BASELINE, [
      ...Object.keys(BULK_LABEL_REGISTRY),
      'contextMenu.zoneBulkExtra',
    ]),
  },
  {
    name: 'линия BULK_LABEL_BASELINE: согласована',
    expected: 'clean',
    violations: entryLineViolations(
      'BULK_LABEL_BASELINE',
      BULK_LABEL_BASELINE,
      Object.keys(BULK_LABEL_REGISTRY),
    ),
  },
  // Фикстурные кейсы функции линий кейсов.
  {
    name: 'линия кейсов: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', [], []),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [
      { name: 'fixture-a' },
    ]),
  },
  {
    name: 'линия кейсов: кейс без строки линии',
    expected: 'red',
    violations: caseLineViolations('fixtureLine', ['fixture-a'], [
      { name: 'fixture-a' },
      { name: 'fixture-b' },
    ]),
  },
  {
    name: 'линия кейсов: согласована',
    expected: 'clean',
    violations: caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]),
  },
  // Фикстурные кейсы функции линий записей.
  {
    name: 'линия записей: пустая линия без записей',
    expected: 'red',
    violations: entryLineViolations('fixtureEntryLine', [], []),
  },
  {
    name: 'линия записей: строка линии снята',
    expected: 'red',
    violations: entryLineViolations('fixtureEntryLine', ['fixture-a', 'fixture-b'], [
      'fixture-a',
    ]),
  },
  {
    name: 'линия записей: запись вне линии',
    expected: 'red',
    violations: entryLineViolations('fixtureEntryLine', ['fixture-a'], ['fixture-a', 'fixture-b']),
  },
  {
    name: 'линия записей: согласована',
    expected: 'clean',
    violations: entryLineViolations('fixtureEntryLine', ['fixture-a'], ['fixture-a']),
  },
];

/** Снимок кейсов самопроверки линий — литерал (удаление строки краснит). */
const LINE_SELF_CHECK_BASELINE: readonly string[] = [
  'линия PRESENCE_BASELINE: пустая линия без кейсов',
  'линия PRESENCE_BASELINE: строка линии снята',
  'линия PRESENCE_BASELINE: лишний кейс вне линии',
  'линия PRESENCE_BASELINE: согласована',
  'линия AVAILABILITY_BASELINE: пустая линия без кейсов',
  'линия AVAILABILITY_BASELINE: строка линии снята',
  'линия AVAILABILITY_BASELINE: лишний кейс вне линии',
  'линия AVAILABILITY_BASELINE: согласована',
  'линия EXISTING_BASELINE: пустая линия без кейсов',
  'линия EXISTING_BASELINE: строка линии снята',
  'линия EXISTING_BASELINE: лишний кейс вне линии',
  'линия EXISTING_BASELINE: согласована',
  'линия ZONE_DIRS_BASELINE: пустая линия без записей',
  'линия ZONE_DIRS_BASELINE: строка линии снята',
  'линия ZONE_DIRS_BASELINE: запись вне линии',
  'линия ZONE_DIRS_BASELINE: согласована',
  'линия BULK_LABEL_BASELINE: пустая линия без записей',
  'линия BULK_LABEL_BASELINE: строка линии снята',
  'линия BULK_LABEL_BASELINE: запись вне линии',
  'линия BULK_LABEL_BASELINE: согласована',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс без строки линии',
  'линия кейсов: согласована',
  'линия записей: пустая линия без записей',
  'линия записей: строка линии снята',
  'линия записей: запись вне линии',
  'линия записей: согласована',
];

/* -------------------------------------------------------------------------- */
/* Проверки продукта                                                           */
/* -------------------------------------------------------------------------- */

/** Полный вход меню зоны с переопределяемым снимком и выделением. */
function build(
  dir: ZoneDir,
  over: {
    bulk?: Snapshot;
    selection?: readonly string[];
    viewResultActive?: boolean;
  } = {},
): MenuItem[] {
  return menuInternals.buildZoneMenuItems({
    networkId: 'net',
    dir,
    focusId: 'focus',
    focusTitle: 'Фокус',
    currentSort: { sort: 'alpha', order: 'asc' },
    viewResultActive: over.viewResultActive ?? false,
    bulk: over.bulk ?? {
      total: 5,
      mode: 'neighbors',
      collecting: false,
      viewUnavailable: false,
      knownIds: ['a', 'b'],
      completeIds: null,
    },
    selection: over.selection ?? [],
  });
}

/** Сценарий доступности: снимок зоны + выделение → ожидание по продукту. */
interface AvailabilityScenario {
  name: string;
  dir: ZoneDir;
  bulk: Snapshot;
  selection: readonly string[];
}

const AVAILABILITY_SCENARIOS: readonly AvailabilityScenario[] = [
  {
    name: 'пустая зона',
    dir: 'children',
    bulk: { ...EMPTY_ZONE_BULK, total: 0, viewUnavailable: false },
    selection: [],
  },
  {
    name: 'идёт догрузка',
    dir: 'children',
    bulk: {
      total: 120,
      mode: 'view',
      collecting: true,
      viewUnavailable: false,
      knownIds: ['a', 'b'],
      completeIds: null,
    },
    selection: ['a'],
  },
  {
    name: 'отбор не разрешён',
    dir: 'children',
    bulk: {
      total: -1,
      mode: 'view',
      collecting: false,
      viewUnavailable: true,
      knownIds: [],
      completeIds: null,
    },
    selection: [],
  },
  {
    name: 'частичное выделение',
    dir: 'parents',
    bulk: {
      total: 5,
      mode: 'neighbors',
      collecting: false,
      viewUnavailable: false,
      knownIds: ['a', 'b'],
      completeIds: null,
    },
    selection: ['a'],
  },
  {
    name: 'выделено только вне зоны',
    dir: 'parents',
    bulk: {
      total: 5,
      mode: 'neighbors',
      collecting: false,
      viewUnavailable: false,
      knownIds: ['a', 'b'],
      completeIds: null,
    },
    selection: ['outside'],
  },
  {
    name: 'полный состав собран и выделен',
    dir: 'siblings',
    bulk: {
      total: 3,
      mode: 'neighbors',
      collecting: false,
      viewUnavailable: false,
      knownIds: [],
      completeIds: ['a', 'b', 'c'],
    },
    selection: ['a', 'b', 'c', 'outside'],
  },
  {
    name: 'состав отбора сменился при том же total (блокер 1 круга 2)',
    dir: 'children',
    bulk: {
      total: 4,
      mode: 'view',
      collecting: false,
      viewUnavailable: false,
      knownIds: ['new1', 'new2', 'new3', 'new4'],
      completeIds: ['old1', 'old2', 'old3', 'old4'],
    },
    selection: ['old1', 'old2', 'old3', 'old4'],
  },
];

describe('сторож: массовые команды в меню зоны', () => {
  it('все три направления: оба пункта на месте, подписи из словаря, без actionId', () => {
    const found: string[] = [];
    for (const dir of ZONE_DIRS) {
      found.push(...bulkPresenceViolations(rowsOf(build(dir))));
    }
    assert.deepEqual(found, [], `состав массовых пунктов меню зоны нарушен:\n${found.join('\n')}`);
  });

  it('доступность меню совпадает с zoneBulkAvailability', () => {
    const found: string[] = [];
    for (const scenario of AVAILABILITY_SCENARIOS) {
      const rows = rowsOf(build(scenario.dir, { bulk: scenario.bulk, selection: scenario.selection }));
      found.push(
        ...availabilityViolations(rows, zoneBulkAvailability(scenario.bulk, scenario.selection)).map(
          (violation) => `${scenario.name}: ${violation}`,
        ),
      );
    }
    assert.deepEqual(found, [], `доступность пунктов разошлась со снимком зоны:\n${found.join('\n')}`);
  });

  it('существующие пункты зоны не изменились', () => {
    const found: string[] = [];
    for (const dir of ZONE_DIRS) {
      found.push(...existingItemsViolations(dir, rowsOf(build(dir)), false));
    }
    found.push(
      ...existingItemsViolations(
        'children',
        rowsOf(build('children', { viewResultActive: true })),
        true,
      ),
    );
    assert.deepEqual(found, [], `состав существующих пунктов меню зоны нарушен:\n${found.join('\n')}`);
  });

  it('самопроверка: кейсы наличия краснят и остаются чистыми', () => {
    const failures = selfCheck(PRESENCE_CASES);
    assert.deepEqual(failures, [], `самопроверка наличия разошлась с логикой:\n${failures.join('\n')}`);
  });

  it('самопроверка: кейсы доступности краснят и остаются чистыми', () => {
    const failures = selfCheck(AVAILABILITY_CASES);
    assert.deepEqual(failures, [], `самопроверка доступности разошлась с логикой:\n${failures.join('\n')}`);
  });

  it('самопроверка: кейсы существующих пунктов краснят и остаются чистыми', () => {
    const failures = selfCheck(EXISTING_CASES);
    assert.deepEqual(failures, [], `самопроверка существующих пунктов разошлась с логикой:\n${failures.join('\n')}`);
  });

  it('линии кейсов самопроверки только растут (пустая линия — красный)', () => {
    const found = [
      ...caseLineViolations('PRESENCE_BASELINE', PRESENCE_BASELINE, PRESENCE_CASES),
      ...caseLineViolations('AVAILABILITY_BASELINE', AVAILABILITY_BASELINE, AVAILABILITY_CASES),
      ...caseLineViolations('EXISTING_BASELINE', EXISTING_BASELINE, EXISTING_CASES),
    ];
    assert.deepEqual(found, [], `линии кейсов самопроверки нарушены:\n${found.join('\n')}`);
  });

  it('линии направлений зоны и реестра подписей согласованы (пустая линия — красный)', () => {
    const found = [
      ...entryLineViolations('ZONE_DIRS_BASELINE', ZONE_DIRS_BASELINE, ZONE_DIRS),
      ...entryLineViolations(
        'BULK_LABEL_BASELINE',
        BULK_LABEL_BASELINE,
        Object.keys(BULK_LABEL_REGISTRY),
      ),
    ];
    assert.deepEqual(found, [], `линии включения сторожа нарушены:\n${found.join('\n')}`);
  });

  it('самопроверка: линии включения краснят на пустой линии, снятой строке и лишней записи', () => {
    const failures = selfCheck(LINE_SELF_CHECK_CASES);
    assert.deepEqual(
      failures,
      [],
      `самопроверка линий включения разошлась с логикой:\n${failures.join('\n')}`,
    );
  });

  it('линия кейсов самопроверки линий только растёт (пустая линия — красный)', () => {
    const found = caseLineViolations(
      'LINE_SELF_CHECK_BASELINE',
      LINE_SELF_CHECK_BASELINE,
      LINE_SELF_CHECK_CASES,
    );
    assert.deepEqual(found, [], `линия кейсов самопроверки линий нарушена:\n${found.join('\n')}`);
  });
});

/** Прогон таблицы кейсов: «red» обязан дать нарушения, «clean» — нет. */
function selfCheck(cases: readonly SelfCheckCase[]): string[] {
  const failures: string[] = [];
  for (const testCase of cases) {
    const red = testCase.violations.length > 0;
    if (testCase.expected === 'red' && !red) {
      failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
    }
    if (testCase.expected === 'clean' && red) {
      failures.push(`кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`);
    }
  }
  return failures;
}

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
const SELF_SOURCE_SKELETON_HASH = '6b041dfb7b76f1ff';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'все три направления: оба пункта на месте, подписи из словаря, без actionId', hash: '2ae2535caec6aabd' },
  { name: 'доступность меню совпадает с zoneBulkAvailability', hash: '7142c2ed52b4dd35' },
  { name: 'существующие пункты зоны не изменились', hash: '90a9f0f5f51f8d9f' },
  { name: 'самопроверка: кейсы наличия краснят и остаются чистыми', hash: '14acb616a7ff2529' },
  { name: 'самопроверка: кейсы доступности краснят и остаются чистыми', hash: '53e72349fb18e883' },
  { name: 'самопроверка: кейсы существующих пунктов краснят и остаются чистыми', hash: 'e3dc1928bc9f8a04' },
  { name: 'линии кейсов самопроверки только растут (пустая линия — красный)', hash: 'a6bdc6e3c782910b' },
  { name: 'линии направлений зоны и реестра подписей согласованы (пустая линия — красный)', hash: '5cd599a3316febe6' },
  { name: 'самопроверка: линии включения краснят на пустой линии, снятой строке и лишней записи', hash: '279d23c772b4b1e8' },
  { name: 'линия кейсов самопроверки линий только растёт (пустая линия — красный)', hash: 'bd775465f4a3151f' },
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
