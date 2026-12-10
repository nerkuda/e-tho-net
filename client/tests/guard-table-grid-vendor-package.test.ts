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
 * вместе с проверкой, а не молча потерять стопы. Самопроверка: чужая линия,
 * расширенный/суженный диапазон, отсутствующий пакет и переименование символов
 * краснят правила.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT_PACKAGE = path.join(CLIENT_ROOT, 'package.json');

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

describe('guard: таблица — защита от апгрейда вендора (9ccc567b)', () => {
  it('установленная версия @vaadin/grid совпадает с закреплённой линией и диапазоном', () => {
    const violations = versionViolations(declaredGridRange(), installedGridVersion());
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('вендорские символы, на которые опирается гашение, на месте', () => {
    const violations = vendorSymbolViolations(VENDOR_SYMBOLS, readVendorFile);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('апгрейд линии вендора и переименование символов краснят (самопроверка)', () => {
    // Другая линия вендора — красный, даже если объявленный диапазон совпал.
    assert.ok(
      versionViolations('^25.3.0', '26.0.0').some((violation) =>
        violation.includes('закреплённая'),
      ),
      'новая линия @vaadin/grid обязана краснить сторож',
    );
    // Диапазон клиента шире/уже фактического — красный.
    assert.ok(
      versionViolations('^24.0.0', '25.3.0').some((violation) => violation.includes('диапазон')),
      'установленная версия вне объявленного диапазона обязана краснить',
    );
    // Установленный пакет не разобран / отсутствует — красный.
    assert.ok(versionViolations('^25.3.0', null).length > 0);
    assert.ok(versionViolations(null, '25.3.0').length > 0);
    // Пустая линия символов — красный.
    assert.ok(vendorSymbolViolations([], readVendorFile).length > 0);
    // Переименование вендорских символов в пакете — красный.
    const renamed = new Map<string, string>();
    for (const symbol of VENDOR_SYMBOLS) {
      const text = renamed.get(symbol.file) ?? readVendorFile(symbol.file);
      if (text !== null) {
        // Все вхождения: метод вызывается и объявляется несколько раз.
        renamed.set(
          symbol.file,
          text.replace(new RegExp(symbol.pattern.source, 'g'), '__renamed__'),
        );
      }
    }
    const violations = vendorSymbolViolations(VENDOR_SYMBOLS, (file) => renamed.get(file) ?? null);
    assert.ok(
      violations.some((violation) => violation.includes('section-focus-target-method')),
      'переименование `_updateGridSectionFocusTarget` обязано краснить сторож',
    );
  });
});
