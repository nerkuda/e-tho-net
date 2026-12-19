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
 * стопы — без сторожа регресс увидит только заказчик. Самопроверка:
 * умышленное снятие каждого маркера гашения краснит правило.
 *
 * Защита от апгрейда вендора — в соседнем
 * `guard-table-grid-vendor-package.test.ts`: он сверяет закреплённую линию
 * `@vaadin/grid` с фактически установленной и наличие вендорских символов,
 * на которых держится гашение. Здесь — маркеры адаптера и кольцо фокуса.
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRID_SOURCE = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui', 'table-grid.ts');
const TABLE_CSS = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'ui', 'table.css');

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

describe('guard: таблица — единственный Tab-стоп обёртки (9ccc567b)', () => {
  it('маркеры гашения вендорских стопов на месте', () => {
    const violations = markerViolations(GRID_MARKERS, new Map([['table-grid.ts', gridText()]]));
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('кольцо фокуса обёртки рисуется внутрь (видно в прокручиваемой обёртке)', () => {
    const violations = ringViolations(cssText());
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('снятие любого маркера гашения краснит правило (мутационная самопроверка)', () => {
    const source = gridText();
    for (const rule of GRID_MARKERS) {
      const mutated = source.replace(rule.pattern, '/* маркер снят */');
      assert.notEqual(mutated, source, `маркер ${rule.name} должен находиться в исходнике`);
      const violations = markerViolations(GRID_MARKERS, new Map([['table-grid.ts', mutated]]));
      assert.ok(
        violations.some((violation) => violation.includes(rule.name)),
        `снятие ${rule.name} обязано краснить сторож`,
      );
    }
    // Пустые линии и пустой набор файлов — тоже красный (стандарт f36a5207).
    assert.ok(markerViolations([], new Map([['table-grid.ts', source]])).length > 0);
    assert.ok(markerViolations(GRID_MARKERS, new Map()).length > 0);
  });

  it('внешняя тень вместо внутреннего кольца краснит (мутационная самопроверка)', () => {
    const css = cssText();
    const mutated = css.replace(
      /(\.ui-table:focus-visible\s*\{)[^}]*(\})/,
      '$1\n  box-shadow: 0 0 0 var(--focus-ring-width) var(--accent);\n$2',
    );
    assert.notEqual(mutated, css, 'правило фокуса обёртки обязано находиться в table.css');
    const violations = ringViolations(mutated);
    assert.ok(
      violations.some((violation) => violation.includes('внутрь')),
      'внешняя тень обязана краснить правило кольца внутрь',
    );
  });
});
