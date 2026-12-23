/**
 * Сторож защиты от апгрейда вендора табличного фасада (задача 9ccc567b,
 * ремарка верификации круга 2; требование 6136196f, ревизия 2).
 *
 * Гашение вендорских Tab-стопов в `lib/ui/table-grid.ts` опирается на
 * ПРИВАТНЫЕ внутренности `@vaadin/grid` (`$`-карта, `#table`, `#focusexit`,
 * ячейка пустого состояния, `_updateGridSectionFocusTarget`). Смена линии
 * пакета или переименование символа молча вернёт таблице лишние остановки Tab.
 *
 * Поэтому сторож сверяет не только маркеры адаптера (это делает соседний
 * `guard-table-grid-vendor-tabstops.test.ts`), но и сам вендорский пакет:
 *   - объявленный в `client/package.json` диапазон обязан включать фактически
 *     установленную версию;
 *   - установленная версия обязана лежать в ЗАКРЕПЛЁННОЙ линии
 *     {@link VENDOR_PINNED_MINOR} — на её внутренностях держится гашение;
 *   - каждый вендорский символ из {@link VENDOR_SYMBOLS} обязан присутствовать
 *     в файлах пакета.
 *
 * Красный сторож — повод пересмотреть маркеры гашения и обновить константы
 * вместе с проверкой, а не молча потерять стопы.
 *
 * Самопроверка (стандарт f36a5207, ревизия 0.17.3). Логика сторожа —
 * извлечённые чистые функции `parseVersion`, `compareVersion`,
 * `versionViolations`, `vendorSymbolViolations`, `caseLineViolations`,
 * `assertionCountViolations`, `positiveCheckViolations`. Именованные кейсы
 * `SELF_CHECK_CASES` держат «должно краснить» и «должно быть чисто» на каждое
 * правило обеих функций сторожа; каждый кейс — ровно одна проверка. Имена
 * кейсов сверяются с линией `SELF_CHECK_BASELINE` двусторонне
 * (`caseLineViolations`: снятый кейс, кейс вне линии и пустая линия —
 * красный); записи реестра `VENDOR_SYMBOLS` — с линией
 * `VENDOR_SYMBOLS_BASELINE` так же двусторонне. Пустой `run()` (снятый ассерт
 * при живом имени) ловит счётчик проверок `assertionCountViolations`:
 * его правило удержано фикстурными кейсами «нулевое число проверок — красный»
 * и «тело кейса — no-op — красный», а сам счётчик, его вызов в цикле
 * самопроверки, якоря линий и независимое чтение реальных источников —
 * позитивами-мета `GUARD_POSITIVE_CHECKS` по собственному тексту файла
 * (взаимный якорь в первом и последнем `it`). Шаблоны полного текста держат
 * первый и последний `it`, оба `it` двусторонних линий и тело
 * `assertNonEmptyLines`; сверка `path.resolve(SELF_FILE)` с `import.meta.url`
 * в первом и последнем `it` удерживается теми же шаблонами. Дублирующего
 * слоя, оставшегося зелёным, нет: снятие любого ассерта основного правила,
 * двусторонней линии, вызова `assertNonEmptyLines` или отдельного его
 * ассерта краснит прогон. Реальные источники читаются
 * независимо и сверяются на равенство со снимками (`REAL_PACKAGE_TEXT`,
 * `REAL_DECLARED_RANGE`, `REAL_INSTALLED_VERSION`, `REAL_VENDOR_TEXTS`):
 * подмена снимка фикстурой и реальное нарушение в `client/package.json` или
 * файлах пакета краснят.
 *
 * Базовые линии. `SELF_CHECK_BASELINE`, `VENDOR_SYMBOLS_BASELINE` и
 * `GUARD_POSITIVE_BASELINE` — снимки одноимённых таблиц этого же файла;
 * одновременное удаление строки линии и кейса/записи реестра/позитива-меты
 * краснит якорь скелета и тексты `it`. Сторож статический: читает
 * `client/package.json` и файлы установленного пакета; поведение гашения в
 * рантайме он не проверяет.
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
const CLIENT_PACKAGE = path.join(CLIENT_ROOT, 'package.json');
/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(import.meta.dirname, 'guard-table-grid-vendor-package.test.ts');

/**
 * Линия вендора, на приватных внутренностях которой держится гашение
 * (`KeyboardNavigationMixin` 25.3.0). Смена линии — повод пересмотреть
 * маркеры: обнови константу вместе с проверкой.
 */
const VENDOR_PINNED_MINOR = '25.3';

/** Вендорский символ, на который опирается гашение (файл пакета + маркер). */
interface VendorSymbol {
  name: string;
  /** Путь внутри `node_modules/@vaadin/grid`. */
  file: string;
  pattern: RegExp;
  description: string;
}

/**
 * Символы вендора, без которых гашение не работает: приватный метод переноса
 * стопа фокусной цели секции и `id` узлов шаблона, которые адаптер гасит.
 */
const VENDOR_SYMBOLS: readonly VendorSymbol[] = [
  {
    name: 'section-focus-target-method',
    file: 'src/vaadin-grid-keyboard-navigation-mixin.js',
    pattern: /_updateGridSectionFocusTarget\s*\(/,
    description:
      'приватный `_updateGridSectionFocusTarget` — адаптер перекрывает его на экземпляре; ' +
      'переименование вернёт вендорские стопы секций.',
  },
  {
    name: 'template-table-node',
    file: 'src/vaadin-grid.js',
    pattern: /id="table"/,
    description: 'узел шаблона `#table` объявлен вендором с `tabindex=0`.',
  },
  {
    name: 'template-focusexit-node',
    file: 'src/vaadin-grid.js',
    pattern: /id="focusexit"/,
    description: 'узел шаблона `#focusexit` объявлен вендором с `tabindex=0`.',
  },
  {
    name: 'template-empty-state-cell',
    file: 'src/vaadin-grid.js',
    pattern: /id="emptystatecell"/,
    description: 'ячейка пустого состояния объявлена вендором с `tabindex=0`.',
  },
];

/**
 * Базовая линия записей реестра `VENDOR_SYMBOLS`: снимок имён таблицы.
 * Строка сокращается только вместе с записью; новый символ заводится вместе
 * со строкой линии. Снятие строки линии и записи реестра краснит якорь
 * скелета и тексты `it` (точный список границ — в шапке файла).
 */
const VENDOR_SYMBOLS_BASELINE: readonly string[] = [
  'section-focus-target-method',
  'template-table-node',
  'template-focusexit-node',
  'template-empty-state-cell',
];

/** Разобранная версия `[major, minor, patch]`. */
type Version = readonly [number, number, number];

/** Разбор версии вендора: `25.3.0` (суффиксы prerelease отбрасываются). */
function parseVersion(raw: string): Version | null {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (match === null) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Сравнение версий: `<0`, `0`, `>0` как у `Array.prototype`-порядка. */
function compareVersion(left: Version, right: Version): number {
  for (let index = 0; index < 3; index += 1) {
    const diff = (left[index] ?? 0) - (right[index] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/**
 * Нарушения версии вендора (чистая функция — для самопроверки): объявленный
 * диапазон `client/package.json` обязан включать установленную версию, а
 * установленная — лежать в закреплённой линии {@link VENDOR_PINNED_MINOR}.
 */
function versionViolations(declared: string | null, installedRaw: string | null): string[] {
  const out: string[] = [];
  if (declared === null || declared.trim() === '') {
    out.push('client/package.json: `@vaadin/grid` не объявлен — линия вендора не закреплена');
  }
  if (installedRaw === null) {
    out.push('node_modules/@vaadin/grid: пакет не установлен — внутренности вендора не проверены');
    return out;
  }
  const installed = parseVersion(installedRaw);
  if (installed === null) {
    out.push(`node_modules/@vaadin/grid: версия «${installedRaw}» не разобрана`);
    return out;
  }
  if (declared !== null && declared.trim() !== '') {
    const spec = declared.trim();
    const operator = spec.startsWith('^') || spec.startsWith('~') ? spec[0]! : '';
    const base = parseVersion(operator === '' ? spec : spec.slice(1));
    if (base === null) {
      out.push(
        `client/package.json: диапазон «${spec}» не разобран — проверка версии вендора не выполнена`,
      );
    } else if (operator === '') {
      if (compareVersion(installed, base) !== 0) {
        out.push(`установлен @vaadin/grid ${installedRaw}, а закреплён ровно ${spec}`);
      }
    } else if (operator === '^') {
      const sameLine =
        base[0] > 0 ? installed[0] === base[0] : installed[0] === 0 && installed[1] === base[1];
      if (!sameLine || compareVersion(installed, base) < 0) {
        out.push(
          `установлен @vaadin/grid ${installedRaw} вне объявленного диапазона «${spec}»`,
        );
      }
    } else if (
      installed[0] !== base[0] ||
      installed[1] !== base[1] ||
      compareVersion(installed, base) < 0
    ) {
      out.push(`установлен @vaadin/grid ${installedRaw} вне объявленного диапазона «${spec}»`);
    }
  }
  const installedMinor = `${installed[0]}.${installed[1]}`;
  if (installedMinor !== VENDOR_PINNED_MINOR) {
    out.push(
      `установлен @vaadin/grid ${installedRaw}: линия ${VENDOR_PINNED_MINOR}.x — закреплённая, ` +
        'гашение опирается на её приватные внутренности (апгрейд: пересмотри маркеры и обнови константу)',
    );
  }
  return out;
}

/** Нарушения вендорских символов (чистая функция — для самопроверки). */
function vendorSymbolViolations(
  symbols: readonly VendorSymbol[],
  read: (file: string) => string | null,
): string[] {
  if (symbols.length === 0) {
    return ['линия вендорских символов пуста — перечень опор гашения не сокращается до нуля'];
  }
  const out: string[] = [];
  for (const symbol of symbols) {
    const text = read(symbol.file);
    if (text === null) {
      out.push(`@vaadin/grid/${symbol.file}: файл вендора не найден — ${symbol.description}`);
      continue;
    }
    if (!symbol.pattern.test(text)) {
      out.push(`@vaadin/grid/${symbol.file}: ${symbol.name} — ${symbol.description}`);
    }
  }
  return out;
}

/** Каталог установленного `@vaadin/grid`: корень воркспейсов или клиента. */
function vendorPackageDir(): string | null {
  const candidates = [
    path.join(CLIENT_ROOT, 'node_modules', '@vaadin', 'grid'),
    path.join(CLIENT_ROOT, '..', 'node_modules', '@vaadin', 'grid'),
  ];
  return (
    candidates.find((dir) => fs.existsSync(path.join(dir, 'package.json'))) ?? null
  );
}

/** Установленная версия вендора (`null` — пакета нет). */
function installedGridVersion(): string | null {
  const dir = vendorPackageDir();
  if (dir === null) return null;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')) as {
      version?: string;
    };
    return typeof pkg.version === 'string' ? pkg.version : null;
  } catch {
    return null;
  }
}

/** Объявленный в `client/package.json` диапазон `@vaadin/grid`. */
function declaredGridRange(): string | null {
  const pkg = JSON.parse(fs.readFileSync(CLIENT_PACKAGE, 'utf8')) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  return pkg.dependencies?.['@vaadin/grid'] ?? pkg.devDependencies?.['@vaadin/grid'] ?? null;
}

/** Чтение файла вендора (нет пакета/файла — `null`). */
function readVendorFile(file: string): string | null {
  const dir = vendorPackageDir();
  if (dir === null) return null;
  try {
    return fs.readFileSync(path.join(dir, file), 'utf8');
  } catch {
    return null;
  }
}

/** Сырой текст `client/package.json` (независимое чтение реального источника). */
function readPackageText(): string {
  return fs.readFileSync(CLIENT_PACKAGE, 'utf8');
}

/** Снимок реальных источников на модуль: сверяется с независимым чтением в тестах. */
const REAL_PACKAGE_TEXT = readPackageText();
const REAL_DECLARED_RANGE = declaredGridRange();
const REAL_INSTALLED_VERSION = installedGridVersion();
const REAL_VENDOR_TEXTS: ReadonlyMap<string, string | null> = new Map(
  VENDOR_SYMBOLS.map((symbol): [string, string | null] => [symbol.file, readVendorFile(symbol.file)]),
);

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

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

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

/** Фикстурный вендорский символ для самопроверки `vendorSymbolViolations`. */
const VENDOR_SYMBOL_FIXTURE: VendorSymbol = {
  name: 'symbol-a',
  file: 'src/a.js',
  pattern: /marker\s*=/,
  description: 'описание символа',
};

/**
 * Таблица самопроверки: «должно краснить» и «должно быть чисто» на каждое
 * правило чистых функций сторожа. Каждый кейс — ровно один `assert.*`;
 * пустое тело кейса ловит счётчик проверок.
 */
const SELF_CHECK_CASES: readonly SelfCheckCase[] = [
  {
    name: 'parseVersion: версия с суффиксом разобрана',
    run: () => assert.deepEqual(parseVersion('25.3.0-alpha.1'), [25, 3, 0]),
  },
  {
    name: 'parseVersion: нечисловая строка — null',
    run: () => assert.equal(parseVersion('dev'), null),
  },
  {
    name: 'compareVersion: равные версии — 0',
    run: () => assert.equal(compareVersion([25, 3, 0], [25, 3, 0]), 0),
  },
  {
    name: 'compareVersion: старшая версия больше',
    run: () => assert.ok(compareVersion([25, 3, 0], [25, 2, 9]) > 0),
  },
  {
    name: 'versionViolations: диапазон и линия совпадают — чисто',
    run: () => assert.deepEqual(versionViolations('^25.3.0', '25.3.0'), []),
  },
  {
    name: 'versionViolations: закреплённая точная версия — чисто',
    run: () => assert.deepEqual(versionViolations('25.3.0', '25.3.0'), []),
  },
  {
    name: 'versionViolations: чужая линия вендора — красный',
    run: () =>
      assert.deepEqual(versionViolations('^26.0.0', '26.0.0'), [
        'установлен @vaadin/grid 26.0.0: линия 25.3.x — закреплённая, гашение опирается на её приватные внутренности (апгрейд: пересмотри маркеры и обнови константу)',
      ]),
  },
  {
    name: 'versionViolations: диапазон шире фактического — красный',
    run: () =>
      assert.deepEqual(versionViolations('^24.0.0', '25.3.0'), [
        'установлен @vaadin/grid 25.3.0 вне объявленного диапазона «^24.0.0»',
      ]),
  },
  {
    name: 'versionViolations: тильда вне диапазона — красный',
    run: () =>
      assert.deepEqual(versionViolations('~25.2.0', '25.3.0'), [
        'установлен @vaadin/grid 25.3.0 вне объявленного диапазона «~25.2.0»',
      ]),
  },
  {
    name: 'versionViolations: точная версия не совпала — красный',
    run: () =>
      assert.deepEqual(versionViolations('25.2.0', '25.3.0'), [
        'установлен @vaadin/grid 25.3.0, а закреплён ровно 25.2.0',
      ]),
  },
  {
    name: 'versionViolations: диапазон не объявлен — красный',
    run: () =>
      assert.deepEqual(versionViolations(null, '25.3.0'), [
        'client/package.json: `@vaadin/grid` не объявлен — линия вендора не закреплена',
      ]),
  },
  {
    name: 'versionViolations: пустая строка диапазона — красный',
    run: () =>
      assert.deepEqual(versionViolations('   ', '25.3.0'), [
        'client/package.json: `@vaadin/grid` не объявлен — линия вендора не закреплена',
      ]),
  },
  {
    name: 'versionViolations: диапазон не разобран — красный',
    run: () =>
      assert.deepEqual(versionViolations('latest', '25.3.0'), [
        'client/package.json: диапазон «latest» не разобран — проверка версии вендора не выполнена',
      ]),
  },
  {
    name: 'versionViolations: версия не разобрана — красный',
    run: () =>
      assert.deepEqual(versionViolations('^25.3.0', 'dev'), [
        'node_modules/@vaadin/grid: версия «dev» не разобрана',
      ]),
  },
  {
    name: 'versionViolations: пакет не установлен — красный',
    run: () =>
      assert.deepEqual(versionViolations('^25.3.0', null), [
        'node_modules/@vaadin/grid: пакет не установлен — внутренности вендора не проверены',
      ]),
  },
  {
    name: 'vendorSymbolViolations: все символы на месте — чисто',
    run: () =>
      assert.deepEqual(
        vendorSymbolViolations([VENDOR_SYMBOL_FIXTURE], (file) =>
          file === 'src/a.js' ? 'const marker = 1;' : null,
        ),
        [],
      ),
  },
  {
    name: 'vendorSymbolViolations: символ переименован — красный',
    run: () =>
      assert.deepEqual(
        vendorSymbolViolations([VENDOR_SYMBOL_FIXTURE], () => 'const renamed = 1;'),
        ['@vaadin/grid/src/a.js: symbol-a — описание символа'],
      ),
  },
  {
    name: 'vendorSymbolViolations: файл вендора не найден — красный',
    run: () =>
      assert.deepEqual(vendorSymbolViolations([VENDOR_SYMBOL_FIXTURE], () => null), [
        '@vaadin/grid/src/a.js: файл вендора не найден — описание символа',
      ]),
  },
  {
    name: 'vendorSymbolViolations: пустая линия символов — красная',
    run: () =>
      assert.deepEqual(vendorSymbolViolations([], () => 'const marker = 1;'), [
        'линия вендорских символов пуста — перечень опор гашения не сокращается до нуля',
      ]),
  },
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
  'parseVersion: версия с суффиксом разобрана',
  'parseVersion: нечисловая строка — null',
  'compareVersion: равные версии — 0',
  'compareVersion: старшая версия больше',
  'versionViolations: диапазон и линия совпадают — чисто',
  'versionViolations: закреплённая точная версия — чисто',
  'versionViolations: чужая линия вендора — красный',
  'versionViolations: диапазон шире фактического — красный',
  'versionViolations: тильда вне диапазона — красный',
  'versionViolations: точная версия не совпала — красный',
  'versionViolations: диапазон не объявлен — красный',
  'versionViolations: пустая строка диапазона — красный',
  'versionViolations: диапазон не разобран — красный',
  'versionViolations: версия не разобрана — красный',
  'versionViolations: пакет не установлен — красный',
  'vendorSymbolViolations: все символы на месте — чисто',
  'vendorSymbolViolations: символ переименован — красный',
  'vendorSymbolViolations: файл вендора не найден — красный',
  'vendorSymbolViolations: пустая линия символов — красная',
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
      /function assertNonEmptyLines\(\): void \{\s*assert\.ok\(VENDOR_SYMBOLS\.length > 0, 'линия VENDOR_SYMBOLS пуста'\);\s*assert\.ok\(VENDOR_SYMBOLS_BASELINE\.length > 0, 'линия VENDOR_SYMBOLS_BASELINE пуста'\);\s*assert\.ok\(SELF_CHECK_CASES\.length > 0, 'таблица SELF_CHECK_CASES пуста'\);\s*assert\.ok\(SELF_CHECK_BASELINE\.length > 0, 'линия SELF_CHECK_BASELINE пуста'\);\s*\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: линия имён кейсов самопроверки удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*SELF_CHECK_BASELINE\.length,\s*SELF_CHECK_CASES\.length,\s*'линия SELF_CHECK_BASELINE покрывает таблицу кейсов один к одному',?\s*\);\s*const found = caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\);\s*assert\.deepEqual\(found, \[\], `линия кейсов самопроверки нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерты изменены',
  },
  {
    name: 'якорь: линия записей реестра VENDOR_SYMBOLS удерживается',
    pattern:
      /it\(\s*'линия записей реестра VENDOR_SYMBOLS совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{\s*assert\.equal\(\s*VENDOR_SYMBOLS_BASELINE\.length,\s*VENDOR_SYMBOLS\.length,\s*'линия VENDOR_SYMBOLS_BASELINE покрывает записи реестра один к одному',?\s*\);\s*const found = caseLineViolations\(\s*'VENDOR_SYMBOLS_BASELINE',\s*VENDOR_SYMBOLS_BASELINE,\s*VENDOR_SYMBOLS,?\s*\);\s*assert\.deepEqual\(found, \[\], `линия записей реестра нарушена:\\n\$\{found\.join\('\\n'\)\}`\);\s*\}\);/,
    reason: 'it двусторонней сверки линии записей реестра снят или его ассерты изменены',
  },
  {
    name: 'независимое чтение: снимок client/package.json инициализирован чтением',
    pattern: /const REAL_PACKAGE_TEXT = readPackageText\(\);/,
    reason: 'снимок client/package.json заменён фикстурой',
  },
  {
    name: 'независимое чтение: package.json читается в прямом тесте',
    pattern:
      /const packageText = readPackageText\(\);\s*assert\.equal\(\s*REAL_PACKAGE_TEXT,\s*packageText,/,
    reason: 'прямой тест перестал независимо читать client/package.json',
  },
  {
    name: 'независимое чтение: диапазон и версия читаются в прямом тесте',
    pattern:
      /const declared = declaredGridRange\(\);\s*const installed = installedGridVersion\(\);\s*assert\.equal\(\s*REAL_DECLARED_RANGE,\s*declared,\s*'[^']*',?\s*\);\s*assert\.equal\(\s*REAL_INSTALLED_VERSION,\s*installed,\s*'[^']*',?\s*\);\s*const violations = versionViolations\(declared, installed\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);/,
    reason: 'прямой тест перестал независимо читать диапазон и версию вендора или снял сверку с линией',
  },
  {
    name: 'независимое чтение: снимок файлов вендора инициализирован чтением',
    pattern:
      /const REAL_VENDOR_TEXTS: ReadonlyMap<string, string \| null> = new Map\(\s*VENDOR_SYMBOLS\.map\(\(symbol\): \[string, string \| null\] => \[symbol\.file, readVendorFile\(symbol\.file\)\]\),?\s*\);/,
    reason: 'снимок файлов вендора заменён фикстурой',
  },
  {
    name: 'независимое чтение: файлы вендора читаются в прямом тесте',
    pattern:
      /const vendorTexts = new Map\(\s*VENDOR_SYMBOLS\.map\(\(symbol\) => \[symbol\.file, readVendorFile\(symbol\.file\)\]\),?\s*\);\s*assert\.deepEqual\(\s*vendorTexts,\s*REAL_VENDOR_TEXTS,/,
    reason: 'прямой тест перестал независимо читать файлы вендора',
  },
  {
    name: 'вендорские символы проверяются по реальному чтению',
    pattern:
      /const violations = vendorSymbolViolations\(VENDOR_SYMBOLS, readVendorFile\);\s*assert\.deepEqual\(violations, \[\], violations\.join\('\\n'\)\);/,
    reason: 'проверка символов переведена на фикстурный источник или снята сверка с линией',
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
  'якорь: линия записей реестра VENDOR_SYMBOLS удерживается',
  'независимое чтение: снимок client/package.json инициализирован чтением',
  'независимое чтение: package.json читается в прямом тесте',
  'независимое чтение: диапазон и версия читаются в прямом тесте',
  'независимое чтение: снимок файлов вендора инициализирован чтением',
  'независимое чтение: файлы вендора читаются в прямом тесте',
  'вендорские символы проверяются по реальному чтению',
];

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(VENDOR_SYMBOLS.length > 0, 'линия VENDOR_SYMBOLS пуста');
  assert.ok(VENDOR_SYMBOLS_BASELINE.length > 0, 'линия VENDOR_SYMBOLS_BASELINE пуста');
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
}

describe('guard: таблица — защита от апгрейда вендора (9ccc567b)', () => {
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

  it('линия записей реестра VENDOR_SYMBOLS совпадает с таблицей (двусторонняя)', () => {
    assert.equal(
      VENDOR_SYMBOLS_BASELINE.length,
      VENDOR_SYMBOLS.length,
      'линия VENDOR_SYMBOLS_BASELINE покрывает записи реестра один к одному',
    );
    const found = caseLineViolations(
      'VENDOR_SYMBOLS_BASELINE',
      VENDOR_SYMBOLS_BASELINE,
      VENDOR_SYMBOLS,
    );
    assert.deepEqual(found, [], `линия записей реестра нарушена:\n${found.join('\n')}`);
  });

  it('установленная версия @vaadin/grid совпадает с закреплённой линией и диапазоном', () => {
    const packageText = readPackageText();
    assert.equal(
      REAL_PACKAGE_TEXT,
      packageText,
      'снимок client/package.json разошёлся с независимым чтением',
    );
    const declared = declaredGridRange();
    const installed = installedGridVersion();
    assert.equal(
      REAL_DECLARED_RANGE,
      declared,
      'снимок диапазона разошёлся с независимым чтением client/package.json',
    );
    assert.equal(
      REAL_INSTALLED_VERSION,
      installed,
      'снимок версии разошёлся с независимым чтением пакета @vaadin/grid',
    );
    const violations = versionViolations(declared, installed);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('вендорские символы, на которые опирается гашение, на месте', () => {
    const vendorTexts = new Map(
      VENDOR_SYMBOLS.map((symbol) => [symbol.file, readVendorFile(symbol.file)]),
    );
    assert.deepEqual(
      vendorTexts,
      REAL_VENDOR_TEXTS,
      'снимок файлов вендора разошёлся с независимым чтением',
    );
    const violations = vendorSymbolViolations(VENDOR_SYMBOLS, readVendorFile);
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
const SELF_SOURCE_SKELETON_HASH = 'bfffd83139b5e4b7';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным, позитивы и самопроверка не пусты', hash: '165446168426700b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'линия записей реестра VENDOR_SYMBOLS совпадает с таблицей (двусторонняя)', hash: 'cbc33c3fceeba22d' },
  { name: 'установленная версия @vaadin/grid совпадает с закреплённой линией и диапазоном', hash: 'de9f6043feb3c3e6' },
  { name: 'вендорские символы, на которые опирается гашение, на месте', hash: 'dda8a222721f950f' },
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
