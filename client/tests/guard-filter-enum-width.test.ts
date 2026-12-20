/**
 * Сторож перечислений редактора отбора (ошибка 1f3f0df5 «На экране "События"
 * не отображаются значения для отбора "Тип действия"», ревизия № 2 от
 * 2026-10-19: заказчик не принял ни первый, ни второй фикс).
 *
 * Образец — условие «Тип мысли»/«Тип связи», а не свободный чип-редактор
 * значения и не собственный чип-лист: набор перечисления ЗАКРЫТЫЙ, поэтому
 * ячейка строится стандартным `buildEntityChipField` (`lib/entity-picker.ts`):
 * рамка `.entity-chip-field` > `.link-value-wrap` > `.st-f-chipfield`, чипы с
 * крестиками, поле `.entity-chip-input` («Добавить значение…»), угловой «✕»
 * очистки и выпадашка «Значения» с ЧЕКБОКСАМИ; список не закрывается при
 * нескольких отметках, повторная отметка снимает значение.
 *
 * Значение в модели — КОДЫ словаря (`created`/`thought`/`file`), подписи — только
 * отображение. Сторож проверяет: выбор чекбоксом пишет код, снятие чипа/повторная
 * отметка/угловой крестик удаляют код, свободный текст и неизвестный код в AST
 * не попадают; прежних компонентов (`.value-chips-input`, `.ui-chip-list`,
 * «Выбрать значения…») нет; ячейка получает ширину колонки значения.
 *
 * DOM-пробы — на общем `tests/dom-shim.ts` (jsdom в проекте нет), мутации CSS
 * доказывают, что правило ширины краснеет. Входит в обычный
 * `npm -w @etn/client test`.
 *
 * Самопроверка (стандарт `f36a5207`, ревизия 0.17.3). Логика CSS-правила —
 * извлечённая чистая функция `collectEnumWidthViolations` (разбор CSS —
 * `stripComments`, `parseRules`, `mergedDeclarations`, `declarationsOf`,
 * `normalizeSelector`); именованные кейсы `SELF_CHECK_CASES` держат «должно
 * краснить» и «должно быть чисто» для КАЖДОЙ ветки детектора (e1–e13, включая
 * порог `padding-right` 56px/80px) на компактной фикстуре `CLEAN_ENUM_CSS`
 * с точным перечнем нарушений
 * (`deepEqual`). Каждый кейс — ровно одна проверка; имена кейсов сверяются с
 * линией `SELF_CHECK_BASELINE` двусторонне (`caseLineViolations`). Пустой
 * `run()` ловит счётчик проверок `assertionCountViolations` и его фикстурные
 * кейсы; сам счётчик, вызовы в цикле самопроверки и якорные `it` —
 * позитивами-мета `GUARD_POSITIVE_CHECKS` по собственному тексту файла.
 * Прямые проверки читают реальный `filter-tree.css` и `filter-value.ts`
 * независимо и сверяют чтение с общим (`CSS`, `FILTER_VALUE_SOURCE`).
 *
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах — красный: срабатывают логические `it` «линии
 *     включения по данным и самопроверка не пусты» и «позитивы сторожа: проверки
 *     реально исполняются в файле» (их держат позитивы-мета «якорь: прямой it якорей
 *     удерживается» и «якорь: взаимный it якорей удерживается» по тексту файла).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { ShimElement } from './dom-shim.js';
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
const STYLESHEET = path.join(CLIENT_ROOT, 'src', 'renderer', 'styles', 'filter-tree.css');
const FILTER_VALUE_SRC = path.join(CLIENT_ROOT, 'src', 'renderer', 'lib', 'filter-value.ts');

/** Сам файл сторожа: позитивы-мета проверяют его собственный текст. */
const SELF_FILE = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  'guard-filter-enum-width.test.ts',
);

/** Общее чтение реального стиля: прямая проверка сверяет с ним своё чтение. */
const CSS = fs.readFileSync(STYLESHEET, 'utf8');

/** Селектор растяжения ячейки значения с перечислением. */
const ENUM_CELL_SELECTOR = '.ft-row__value .fv:has(> .fv-enum)';
/** Селектор заполнения ширины обёрткой перечисления. */
const ENUM_WRAP_SELECTOR = '.ft-row__value .fv-enum';
/** Селектор снятия пола `.link-value-wrap` в узкой колонке значения. */
const ENUM_WRAP_FIELD_SELECTOR = '.ft-row__value .fv-enum .link-value-wrap';
/** Чип перечисления: компактные зазоры/паддинги. */
const ENUM_CHIP_SELECTOR = '.fv-enum .prop-ref-cloud';
/** Пустой слот значка чипа перечисления — не занимает места. */
const ENUM_CHIP_ICON_SELECTOR = '.fv-enum .prop-ref-cloud .mini-icon:empty';
/** Подпись чипа: ellipsis и сжатие до остатка ширины. */
const ENUM_CHIP_TITLE_SELECTOR = '.fv-enum .prop-ref-cloud .prc-title';
/** Чип-поле перечисления: запас справа под одну угловую кнопку. */
const ENUM_CHIP_FIELD_SELECTOR = '.ft-row__value .fv-enum .link-value-field';

// ---------------------------------------------------------------------------
// CSS: ширина ячейки значения
// ---------------------------------------------------------------------------

interface CssRule {
  readonly selector: string;
  readonly declarations: ReadonlyMap<string, string>;
}

/** Блочные комментарии → пробелы (структура CSS не меняется). */
function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
}

/** Разобрать CSS в плоский список правил «селектор → объявления». */
function parseRules(css: string): CssRule[] {
  const rules: CssRule[] = [];
  const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
  let match: RegExpExecArray | null;
  while ((match = ruleRe.exec(stripComments(css))) !== null) {
    const [, selectors = '', body = ''] = match;
    const declarations = new Map<string, string>();
    for (const decl of body.matchAll(/([a-zA-Z-]+)\s*:\s*([^;]+);?/g)) {
      const [, key = '', rawValue = ''] = decl;
      declarations.set(key.trim().toLowerCase(), rawValue.trim());
    }
    for (const selector of selectors.split(',')) {
      rules.push({ selector: selector.trim(), declarations });
    }
  }
  return rules;
}

/** Объединить объявления набора правил (позднее перекрывает раннее). */
function mergedDeclarations(rules: readonly CssRule[]): Map<string, string> {
  const merged = new Map<string, string>();
  for (const rule of rules) {
    for (const [key, value] of rule.declarations) merged.set(key, value);
  }
  return merged;
}

/** Нормализовать пробелы селектора для сравнения. */
function normalizeSelector(selector: string): string {
  return selector.replace(/\s+/g, ' ').trim();
}

/** Объявления последнего правила с точным селектором (слияние всех вхождений). */
function declarationsOf(rules: readonly CssRule[], selector: string): Map<string, string> {
  return mergedDeclarations(rules.filter((rule) => normalizeSelector(rule.selector) === selector));
}

/**
 * Нарушения правила ширины ячейки-перечисления. Пустой массив — правило
 * соблюдено.
 */
export function collectEnumWidthViolations(css: string): string[] {
  const violations: string[] = [];
  const rules = parseRules(css);

  // 1. Ячейка `.fv` с перечислением растягивается на ширину колонки значения:
  //    иначе стандартное чип-поле схлопывается при shrink-to-fit.
  const cellRules = rules.filter(
    (rule) => normalizeSelector(rule.selector) === ENUM_CELL_SELECTOR,
  );
  if (cellRules.length === 0) {
    violations.push(`нет правила «${ENUM_CELL_SELECTOR}» — ячейка перечисления не растягивается`);
  } else {
    const cell = mergedDeclarations(cellRules);
    if (cell.get('align-self') !== 'stretch') {
      violations.push(`у «${ENUM_CELL_SELECTOR}» нет align-self: stretch`);
    }
    if (cell.get('min-width') !== '0') {
      violations.push(`у «${ENUM_CELL_SELECTOR}» нет min-width: 0`);
    }
  }

  // 2. Обёртка перечисления заполняет растянутую ячейку целиком.
  const wrapRules = rules.filter(
    (rule) => normalizeSelector(rule.selector) === ENUM_WRAP_SELECTOR,
  );
  if (wrapRules.length === 0) {
    violations.push(`нет правила «${ENUM_WRAP_SELECTOR}» — обёртка не заполняет ширину ячейки`);
  } else {
    const wrap = mergedDeclarations(wrapRules);
    if (wrap.get('width') !== '100%') {
      violations.push(`у «${ENUM_WRAP_SELECTOR}» нет width: 100%`);
    }
    if (wrap.get('min-width') !== '0') {
      violations.push(`у «${ENUM_WRAP_SELECTOR}» нет min-width: 0`);
    }
  }

  // 3. Пол `.link-value-wrap` (220px в `legacy.css`) снят в узкой колонке
  //    значения: иначе стандартное чип-поле выходит за край панели.
  const field = declarationsOf(rules, ENUM_WRAP_FIELD_SELECTOR);
  if (field.size === 0) {
    violations.push(`нет правила «${ENUM_WRAP_FIELD_SELECTOR}» — пол поля не снят`);
  } else if (field.get('min-width') !== '0') {
    violations.push(`у «${ENUM_WRAP_FIELD_SELECTOR}» нет min-width: 0`);
  }

  // 4. Подпись чипа получает остаток ширины в узкой колонке (ревизия № 3):
  //    пустой слот значка скрыт, чип компактнее, поле резервирует место под
  //    ОДНУ угловую кнопку «✕», подпись сжимается с ellipsis.
  const iconSlot = declarationsOf(rules, ENUM_CHIP_ICON_SELECTOR);
  if (iconSlot.get('display') !== 'none') {
    violations.push(
      `«${ENUM_CHIP_ICON_SELECTOR}» не скрывает пустой слот — он съедает ширину подписи`,
    );
  }
  const chip = declarationsOf(rules, ENUM_CHIP_SELECTOR);
  if (chip.size === 0) {
    violations.push(`нет правила «${ENUM_CHIP_SELECTOR}» — чип не приведён к компактному виду`);
  } else if (chip.get('gap') === undefined) {
    violations.push(`у «${ENUM_CHIP_SELECTOR}» не уменьшен зазор (gap)`);
  }
  const chipTitle = declarationsOf(rules, ENUM_CHIP_TITLE_SELECTOR);
  if (chipTitle.get('min-width') !== '0') {
    violations.push(`у «${ENUM_CHIP_TITLE_SELECTOR}» нет min-width: 0 — подпись не сжимается`);
  }
  const chipField = declarationsOf(rules, ENUM_CHIP_FIELD_SELECTOR);
  const padRight = Number.parseFloat(chipField.get('padding-right') ?? '');
  if (!Number.isFinite(padRight) || padRight >= 56) {
    violations.push(
      `у «${ENUM_CHIP_FIELD_SELECTOR}» не снят запас 56px под две угловые кнопки`,
    );
  }

  return violations;
}

// ---------------------------------------------------------------------------
// Исходник: перечисление строит стандартное поле закрытого набора
// ---------------------------------------------------------------------------

/** Исходник без комментариев — проверяются только исполняемые строки. */
function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** Тело функции `name` (от сигнатуры до закрывающей строки). */
function functionBody(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `ожидалось объявление function ${name}(`);
  const stop = source.indexOf('\n}\n', start);
  assert.ok(stop > start, `${name}: тело не закрыто`);
  return source.slice(start, stop);
}

/** Общее чтение исходника без комментариев: прямая проверка сверяет с ним своё. */
const FILTER_VALUE_SOURCE = withoutComments(fs.readFileSync(FILTER_VALUE_SRC, 'utf8'));

/* ------------------------------------------------------------------ *
 * Самопроверка: чистая функция и фикстурные кейсы CSS-правила.
 * ------------------------------------------------------------------ */

/** Позитив-мета: шаблон обязан присутствовать в тексте файла сторожа. */
interface PositiveCheck {
  name: string;
  pattern: RegExp;
  reason: string;
}

const POSITIVE_FIXTURE_CHECK: PositiveCheck = {
  name: 'fixture',
  pattern: /needle/,
  reason: 'шаблон не найден',
};

/**
 * Компактная фикстура правила ширины: растянутая ячейка, обёртка на всю
 * ширину, снятый пол, компактный чип и подпись с остатком ширины. Все
 * веточные кейсы ниже — мутации этой фикстуры.
 */
const CLEAN_ENUM_CSS = [
  '.ft-row__value .fv:has(> .fv-user),',
  '.ft-row__value .fv:has(> .fv-enum) {',
  '  align-self: stretch;',
  '  min-width: 0;',
  '}',
  '',
  '.ft-row__value .fv-user,',
  '.ft-row__value .fv-enum {',
  '  width: 100%;',
  '  min-width: 0;',
  '}',
  '',
  '.ft-row__value .fv-enum .entity-chip-field,',
  '.ft-row__value .fv-enum .link-value-wrap {',
  '  width: 100%;',
  '  min-width: 0;',
  '}',
  '',
  '.ft-row__value .fv-enum .link-value-field {',
  '  padding-right: 26px;',
  '}',
  '',
  '.fv-enum .prop-ref-cloud {',
  '  gap: 2px;',
  '  padding: 1px 2px 1px 4px;',
  '}',
  '',
  '.fv-enum .prop-ref-cloud .mini-icon:empty {',
  '  display: none;',
  '}',
  '',
  '.fv-enum .prop-ref-cloud .prc-title {',
  '  flex: 1 1 auto;',
  '  min-width: 0;',
  '}',
  '',
].join('\n');

/** e1: правила растяжения ячейки нет. */
const WITHOUT_CELL_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv:has(> .fv-enum)',
  '.fv-enum-mutated',
);

/** e2: у ячейки пропал `align-self: stretch`. */
const WITHOUT_STRETCH_CSS = CLEAN_ENUM_CSS.replace('  align-self: stretch;\n', '');

/** e3: у ячейки пропал `min-width: 0`. */
const WITHOUT_CELL_MIN_WIDTH_CSS = CLEAN_ENUM_CSS.replace(
  '  align-self: stretch;\n  min-width: 0;\n',
  '  align-self: stretch;\n',
);

/** e4: правила обёртки нет. */
const WITHOUT_WRAP_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv-enum',
  '.fv-enum-mutated',
);

/** e5: у обёртки пропал `width: 100%`. */
const WITHOUT_WRAP_WIDTH_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv-user,\n.ft-row__value .fv-enum {\n  width: 100%;\n  min-width: 0;\n}',
  '.ft-row__value .fv-user,\n.ft-row__value .fv-enum {\n  min-width: 0;\n}',
);

/** e6: у обёртки пропал `min-width: 0`. */
const WITHOUT_WRAP_MIN_WIDTH_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv-user,\n.ft-row__value .fv-enum {\n  width: 100%;\n  min-width: 0;\n}',
  '.ft-row__value .fv-user,\n.ft-row__value .fv-enum {\n  width: 100%;\n}',
);

/** e7: правила снятия пола `.link-value-wrap` нет. */
const WITHOUT_FLOOR_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv-enum .link-value-wrap',
  '.fv-enum-field-mutated',
);

/** e8: у поля пропал `min-width: 0`. */
const WITHOUT_FIELD_MIN_WIDTH_CSS = CLEAN_ENUM_CSS.replace(
  '.ft-row__value .fv-enum .entity-chip-field,\n.ft-row__value .fv-enum .link-value-wrap {\n  width: 100%;\n  min-width: 0;\n}',
  '.ft-row__value .fv-enum .entity-chip-field,\n.ft-row__value .fv-enum .link-value-wrap {\n  width: 100%;\n}',
);

/** e9: пустой слот значка снова занимает место (`display: none` снят). */
const WITHOUT_ICON_DISPLAY_CSS = CLEAN_ENUM_CSS.replace('  display: none;\n', '');

/** e10: правила компактного чипа нет. */
const WITHOUT_CHIP_RULE_CSS = CLEAN_ENUM_CSS.replace(
  '.fv-enum .prop-ref-cloud {\n  gap: 2px;\n  padding: 1px 2px 1px 4px;\n}\n\n',
  '',
);

/** e11: у чипа не уменьшен зазор (`gap` пропал). */
const WITHOUT_CHIP_GAP_CSS = CLEAN_ENUM_CSS.replace('  gap: 2px;\n', '');

/** e12: подпись чипа перестала сжиматься (`min-width: 0` пропал). */
const WITHOUT_CHIP_TITLE_MIN_WIDTH_CSS = CLEAN_ENUM_CSS.replace(
  '.fv-enum .prop-ref-cloud .prc-title {\n  flex: 1 1 auto;\n  min-width: 0;\n}',
  '.fv-enum .prop-ref-cloud .prc-title {\n  flex: 1 1 auto;\n}',
);

/** e13: поле снова резервирует запас под две угловые кнопки (`padding-right` пропал). */
const WITHOUT_CHIP_FIELD_PAD_CSS = CLEAN_ENUM_CSS.replace('  padding-right: 26px;\n', '');

/** e13 (граница): поле резервирует ровно порог 56px — нарушение. */
const CHIP_FIELD_PAD_56_CSS = CLEAN_ENUM_CSS.replace(
  '  padding-right: 26px;\n',
  '  padding-right: 56px;\n',
);

/** e13 (граница): поле резервирует больше порога — 80px — нарушение. */
const CHIP_FIELD_PAD_80_CSS = CLEAN_ENUM_CSS.replace(
  '  padding-right: 26px;\n',
  '  padding-right: 80px;\n',
);

const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  // --- ветки детектора e1–e13 ---
  {
    name: 'чисто: ячейка растянута, обёртка на всю ширину, чип компактен',
    run: () => assert.deepEqual(collectEnumWidthViolations(CLEAN_ENUM_CSS), []),
  },
  {
    name: 'e1: нет правила растяжения ячейки',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CELL_CSS), [
        'нет правила «.ft-row__value .fv:has(> .fv-enum)» — ячейка перечисления не растягивается',
      ]),
  },
  {
    name: 'e2: у ячейки пропал align-self: stretch',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_STRETCH_CSS), [
        'у «.ft-row__value .fv:has(> .fv-enum)» нет align-self: stretch',
      ]),
  },
  {
    name: 'e3: у ячейки пропал min-width: 0',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CELL_MIN_WIDTH_CSS), [
        'у «.ft-row__value .fv:has(> .fv-enum)» нет min-width: 0',
      ]),
  },
  {
    name: 'e4: нет правила обёртки перечисления',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_WRAP_CSS), [
        'нет правила «.ft-row__value .fv-enum» — обёртка не заполняет ширину ячейки',
      ]),
  },
  {
    name: 'e5: у обёртки пропал width: 100%',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_WRAP_WIDTH_CSS), [
        'у «.ft-row__value .fv-enum» нет width: 100%',
      ]),
  },
  {
    name: 'e6: у обёртки пропал min-width: 0',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_WRAP_MIN_WIDTH_CSS), [
        'у «.ft-row__value .fv-enum» нет min-width: 0',
      ]),
  },
  {
    name: 'e7: нет правила снятия пола .link-value-wrap',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_FLOOR_CSS), [
        'нет правила «.ft-row__value .fv-enum .link-value-wrap» — пол поля не снят',
      ]),
  },
  {
    name: 'e8: у поля пропал min-width: 0',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_FIELD_MIN_WIDTH_CSS), [
        'у «.ft-row__value .fv-enum .link-value-wrap» нет min-width: 0',
      ]),
  },
  {
    name: 'e9: пустой слот значка не скрыт',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_ICON_DISPLAY_CSS), [
        '«.fv-enum .prop-ref-cloud .mini-icon:empty» не скрывает пустой слот — он съедает ширину подписи',
      ]),
  },
  {
    name: 'e10: нет правила компактного чипа',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CHIP_RULE_CSS), [
        'нет правила «.fv-enum .prop-ref-cloud» — чип не приведён к компактному виду',
      ]),
  },
  {
    name: 'e11: у чипа не уменьшен зазор',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CHIP_GAP_CSS), [
        'у «.fv-enum .prop-ref-cloud» не уменьшен зазор (gap)',
      ]),
  },
  {
    name: 'e12: подпись чипа не сжимается без min-width: 0',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CHIP_TITLE_MIN_WIDTH_CSS), [
        'у «.fv-enum .prop-ref-cloud .prc-title» нет min-width: 0 — подпись не сжимается',
      ]),
  },
  {
    name: 'e13: поле не снимает запас под две угловые кнопки',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(WITHOUT_CHIP_FIELD_PAD_CSS), [
        'у «.ft-row__value .fv-enum .link-value-field» не снят запас 56px под две угловые кнопки',
      ]),
  },
  {
    name: 'e13: padding-right: 56px на пороге — красный',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(CHIP_FIELD_PAD_56_CSS), [
        'у «.ft-row__value .fv-enum .link-value-field» не снят запас 56px под две угловые кнопки',
      ]),
  },
  {
    name: 'e13: padding-right: 80px выше порога — красный',
    run: () =>
      assert.deepEqual(collectEnumWidthViolations(CHIP_FIELD_PAD_80_CSS), [
        'у «.ft-row__value .fv-enum .link-value-field» не снят запас 56px под две угловые кнопки',
      ]),
  },
  // --- помощники самопроверки ---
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
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], [{ name: 'fixture-a' }]), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия без кейсов',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', [], []), [
        'линия fixtureLine пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(
        caseLineViolations('fixtureLine', ['fixture-a', 'fixture-b'], [{ name: 'fixture-a' }]),
        ['fixture-b: кейс линии fixtureLine снят'],
      ),
  },
  {
    name: 'линия кейсов: кейс вне линии',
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
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('fixtureLine', ['fixture-a'], [{ name: 'fixture-a' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (точный список границ — в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'чисто: ячейка растянута, обёртка на всю ширину, чип компактен',
  'e1: нет правила растяжения ячейки',
  'e2: у ячейки пропал align-self: stretch',
  'e3: у ячейки пропал min-width: 0',
  'e4: нет правила обёртки перечисления',
  'e5: у обёртки пропал width: 100%',
  'e6: у обёртки пропал min-width: 0',
  'e7: нет правила снятия пола .link-value-wrap',
  'e8: у поля пропал min-width: 0',
  'e9: пустой слот значка не скрыт',
  'e10: нет правила компактного чипа',
  'e11: у чипа не уменьшен зазор',
  'e12: подпись чипа не сжимается без min-width: 0',
  'e13: поле не снимает запас под две угловые кнопки',
  'e13: padding-right: 56px на пороге — красный',
  'e13: padding-right: 80px выше порога — красный',
  'позитив-мета: шаблон найден — чисто',
  'позитив-мета: шаблон не найден — красный',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'счётчик проверок: тело кейса — no-op — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: пустая линия без кейсов',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

/**
 * Линия кейсов самопроверки: пустая линия, снятый кейс и кейс вне линии —
 * красный. Проверка двусторонняя (образец — `guard-keymap-registry`,
 * `caseLineViolations`): линия — снимок таблицы кейсов.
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
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/** Нарушения позитивов-мета по переданному тексту файла сторожа. */
function positiveCheckViolations(checks: readonly PositiveCheck[], source: string): string[] {
  return checks
    .filter((check) => !check.pattern.test(source))
    .map((check) => `${check.name}: ${check.reason}`);
}

/** Линии включения по данным и таблица самопроверки не пусты. */
function assertNonEmptyLines(): void {
  assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
  assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  assert.ok(GUARD_POSITIVE_CHECKS.length > 0, 'таблица GUARD_POSITIVE_CHECKS пуста');
  assert.ok(GUARD_POSITIVE_BASELINE.length > 0, 'линия GUARD_POSITIVE_BASELINE пуста');
}

// ---------------------------------------------------------------------------
// DOM-шим (jsdom в проекте нет — общий `./dom-shim.js`)
// ---------------------------------------------------------------------------

type FilterValueModule = typeof import('../src/renderer/lib/filter-value.js');
type AnyRecord = Record<string, unknown>;

/** Минимальный DOM/window-шим, которого требуют фасады и чип-поле. */
function installShim(): void {
  (globalThis as AnyRecord)['document'] = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    querySelector: () => null,
  };
  const win = ((globalThis as AnyRecord)['window'] ??= {}) as AnyRecord;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['setTimeout'] = (fn: () => void) => {
    fn();
    return 1;
  };
  win['clearTimeout'] = () => undefined;
  win['addEventListener'] = () => undefined;
  win['removeEventListener'] = () => undefined;
  win['matchMedia'] = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  // `window.etn` — контракт preload: чип-поле читает его на этапе сборки.
  win['etn'] = etnStub();
}

/** Разрешающий заглушечный `window.etn`: любой путь — вызываемое значение. */
function etnStub(): unknown {
  const target = async (): Promise<unknown[]> => [];
  return new Proxy(target as unknown as AnyRecord, {
    get: (obj, prop) =>
      prop === 'then'
        ? undefined
        : prop in obj
          ? (obj as AnyRecord)[prop as string]
          : etnStub(),
    apply: () => Promise.resolve([]),
  });
}

installShim();
const mod: FilterValueModule = await import('../src/renderer/lib/filter-value.js');
const { dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');

/** Все потомки с точным классом. */
function all(root: ShimElement, cls: string): ShimElement[] {
  return root.findAll((node) => node.classList.contains(cls));
}

/** Первый потомок с точным классом. */
function one(root: ShimElement, cls: string): ShimElement | null {
  return all(root, cls)[0] ?? null;
}

/** `<body>` шима — сюда общая выпадашка кладёт список. */
function body(): ShimElement {
  return ((globalThis as AnyRecord)['document'] as AnyRecord)['body'] as ShimElement;
}

/** Строки открытого списка `type-combo-item` (последний список в `<body>`). */
function rows(): ShimElement[] {
  const lists = body().children.filter((child) => child.classList.contains('type-combo-list'));
  const list = lists.at(-1);
  if (list === undefined) return [];
  return list.children.filter((child) => child.classList.contains('type-combo-item'));
}

/** Подпись строки списка (шим не склеивает текст потомков — читаем `label`). */
function rowLabel(row: ShimElement): string {
  return (one(row, 'type-combo-label')?.textContent ?? '').trim();
}

/** Строка списка по подписи. */
function rowByLabel(label: string): ShimElement | undefined {
  return rows().find((row) => rowLabel(row) === label);
}

/** Лист модели: виды вложения (`kind`) — словарь самого модуля. */
function leaf(operator: string, value: unknown = { kind: 'none' }): AnyRecord {
  return { kind: 'leaf', entity: { kind: 'kind' }, operator, value };
}

/** Контекст ячейки значения (сеть и данные каркаса). */
function context(): AnyRecord {
  return {
    networkId: 'net-1',
    profile: 'thoughts',
    data: { registry: new Map(), linkTypes: [], thoughtTypes: [] },
  };
}

/** API слота: запоминает записанные значения. */
function slot(): { api: AnyRecord; writes: unknown[] } {
  const writes: unknown[] = [];
  return {
    api: {
      setValue: (value: unknown) => writes.push(value),
      setStructuralValue: (value: unknown) => writes.push(value),
    },
    writes,
  };
}

/**
 * Собрать ячейку перечисления. Запись значения в шиме «живая»: API слота
 * обновляет лист модели, как настоящий `api.setValue` каркаса — чип-поле
 * перерисовывает чипы из `getValues()` сразу после `onChange`.
 */
function renderEnum(leafNode: AnyRecord, api: AnyRecord): ShimElement {
  const live: AnyRecord = { ...api };
  const write = (value: unknown, via: 'setValue' | 'setStructuralValue'): void => {
    leafNode['value'] = value;
    const fn = api[via];
    if (typeof fn === 'function') (fn as (value: unknown) => void)(value);
  };
  live['setValue'] = (value: unknown) => write(value, 'setValue');
  if (typeof api['setStructuralValue'] === 'function') {
    live['setStructuralValue'] = (value: unknown) => write(value, 'setStructuralValue');
  }
  return mod.renderFilterValue(leafNode as never, live as never, context() as never) as unknown as ShimElement;
}

/** Дать отработать микротаскам выпадашки. */
async function flush(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 10));
}

/** Поле ввода чип-поля. */
function inputOf(root: ShimElement): ShimElement {
  const input = one(root, 'entity-chip-input');
  assert.ok(input !== null, 'поле ввода `.entity-chip-input`');
  return input;
}

/** Открыть выпадашку фокусом на поле (источник вариантов `always`). */
async function openDropdown(root: ShimElement): Promise<void> {
  // Списки прошлых ячеек живут в общем `<body>` шима — снимаем их, чтобы
  // проба читала список ЭТОГО поля.
  body().replaceChildren();
  inputOf(root).emit('focus');
  await flush();
}

/** Клик по строке списка (множественный выбор). */
async function clickRow(label: string): Promise<void> {
  const row = rowByLabel(label);
  assert.ok(row !== undefined, `строка «${label}» в выпадашке`);
  row.emit('click');
  await flush();
}

/** Событие клавиатуры для диспетчера (DOM-шим события не даёт). */
function keyEvent(init: { key: string; code: string }): AnyRecord {
  return {
    key: init.key,
    code: init.code,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
  };
}

/** Зафиксировать свободный текст клавиатурной командой поля (Enter). */
async function commitFreeText(root: ShimElement, text: string): Promise<void> {
  const field = one(root, 'st-f-chipfield');
  assert.ok(field !== null, 'рамка чип-поля');
  inputOf(root).value = text;
  field.emit('focusin', {});
  try {
    dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter' }) as never);
  } finally {
    field.emit('focusout', {});
  }
  await flush();
}

// ---------------------------------------------------------------------------
// Проверки
// ---------------------------------------------------------------------------

describe('guard: перечисления редактора отбора — стандартное поле закрытого набора (1f3f0df5)', () => {
  it('линии включения по данным и самопроверка не пусты', () => {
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

  it('ячейка-перечисление получает ширину колонки значения (нулевых ширин нет)', () => {
    const css = fs.readFileSync(STYLESHEET, 'utf8');
    assert.equal(css, CSS, 'прямое чтение filter-tree.css совпадает с общим чтением');
    const violations = collectEnumWidthViolations(css);
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('enumControl строит buildEntityChipField закрытого набора, без прежних компонентов', () => {
    const source = withoutComments(fs.readFileSync(FILTER_VALUE_SRC, 'utf8'));
    assert.equal(source, FILTER_VALUE_SOURCE, 'прямое чтение filter-value.ts совпадает с общим чтением');
    const enumBody = functionBody(source, 'enumControl');
    assert.ok(enumBody.includes('buildEntityChipField('), 'перечисление — чип-поле закрытого набора');
    assert.ok(enumBody.includes("optionsHeader: t('filterValue.optionsHeader.values')"), 'выпадашка — группа «Значения»');
    assert.ok(enumBody.includes('initialOptions'), 'каталог заполняет подписи чипов сразу');
    assert.ok(enumBody.includes('loadOptions'), 'живой поиск по каталогу');
    assert.ok(enumBody.includes('knownCodes.has'), 'в AST попадают только коды словаря');
    for (const forbidden of [
      'buildValueEditor',
      'value-chips-input',
      'ui-chip-list',
      'chipList',
      'Выбрать значения…',
    ]) {
      assert.ok(
        !enumBody.includes(forbidden),
        `в enumControl не должно быть «${forbidden}» — образец «Тип мысли/связи»`,
      );
    }
  });

  it('ячейка — разметка buildEntityChipField: поле, чипы, угловой крестик, без прежних', () => {
    const box = renderEnum(leaf('in'), slot().api);
    assert.equal(box.dataset['editor'], 'enum');
    assert.ok(one(box, 'fv-enum') !== null, 'обёртка ячейки перечисления');
    assert.ok(one(box, 'entity-chip-field') !== null, 'чип-поле закрытого набора');
    assert.ok(one(box, 'entity-chip-field-inner') !== null, 'рамка чип-поля');
    assert.equal(inputOf(box).placeholder, 'Добавить значение…', 'приглашение поля');
    assert.ok(one(box, 'link-value-corner') !== null, 'угол поля');
    assert.ok(one(box, 'link-value-corner-btn') !== null, 'угловой крестик очистки');
    assert.equal(all(box, 'ui-chip-list').length, 0, 'своего чип-листа нет');
    assert.equal(all(box, 'value-chips-input').length, 0, 'свободного чип-редактора нет');
    assert.ok(!(box.textContent ?? '').includes('Выбрать значения…'), 'чеклист-кнопки нет');
  });

  it('фокус открывает выпадашку «Значения» с чекбоксами во всех строках', async () => {
    const box = renderEnum(leaf('in'), slot().api);
    await openDropdown(box);
    const list = body().children.find((child) => child.classList.contains('type-combo-list'));
    assert.ok(list !== undefined, 'список открыт');
    const header = one(list!, 'type-combo-empty');
    assert.equal(header?.textContent, 'Значения', 'заголовок группы вариантов');
    const listRows = rows();
    assert.deepEqual(
      listRows.map(rowLabel),
      ['Файл', 'Ссылка'],
      'каталог вида вложения целиком',
    );
    for (const row of listRows) {
      const check = one(row, 'type-combo-check');
      assert.ok(check !== null, 'чекбокс в строке списка');
      assert.equal((check as unknown as { type: string }).type, 'checkbox');
      assert.equal((check as unknown as { checked: boolean }).checked, false);
    }
  });

  it('чекбокс добавляет код, повторная отметка снимает; список не закрывается', async () => {
    const { api, writes } = slot();
    const box = renderEnum(leaf('in'), api);
    await openDropdown(box);

    await clickRow('Файл');
    assert.deepEqual(writes[0], { kind: 'list', items: ['file'] }, 'в AST — код, не подпись');
    assert.equal(all(box, 'prop-ref-cloud').length, 1, 'чип появился');
    assert.equal(one(box, 'prc-title')?.textContent, 'Файл', 'чип показывает подпись');
    // Код перечисления — не мысль: значок не рисуется, а пустой слот скрыт CSS
    // (проверка правила — выше, в `collectEnumWidthViolations`). Видимым
    // пустой значок НЕ закрепляем: в узкой колонке он съедал ширину подписи
    // (ревизия № 3 ошибки 1f3f0df5).
    assert.equal(one(box, 'mini-icon')?.children.length, 0, 'значок не нарисован (слот пуст)');
    // Угловой крестик очистки появляется у заполненного поля.
    assert.equal(
      (one(box, 'link-value-corner-btn') as unknown as { hidden: boolean }).hidden,
      false,
      'угловой крестик доступен',
    );
    assert.ok(body().children.some((c) => c.classList.contains('type-combo-list')), 'список не закрылся');

    await clickRow('Ссылка');
    assert.deepEqual(writes[1], { kind: 'list', items: ['file', 'url'] }, 'второй код добавлен');
    assert.equal(all(box, 'prop-ref-cloud').length, 2, 'два чипа');
    assert.ok(body().children.some((c) => c.classList.contains('type-combo-list')), 'список всё ещё открыт');

    // Повторная отметка отмеченной строки снимает значение.
    await clickRow('Файл');
    assert.deepEqual(writes[2], { kind: 'list', items: ['url'] }, 'повторная отметка — код снят');
    assert.equal(all(box, 'prop-ref-cloud').length, 1);
  });

  it('устаревший код вне словаря сохраняется при отметке и снятии (ревизия № 3)', async () => {
    const { api, writes } = slot();
    const box = renderEnum(leaf('in', { kind: 'list', items: ['archived', 'file'] }), api);
    assert.deepEqual(
      all(box, 'prc-title').map((node) => node.textContent),
      ['archived', 'Файл'],
      'код вне словаря виден подписью-кодом',
    );

    await openDropdown(box);
    await clickRow('Ссылка');
    assert.deepEqual(
      writes[0],
      { kind: 'list', items: ['archived', 'file', 'url'] },
      'новый код добавлен, устаревший сохранён',
    );

    const legacy = all(box, 'prop-ref-cloud').find(
      (chip) => one(chip, 'prc-title')?.textContent === 'archived',
    );
    assert.ok(legacy !== undefined, 'чип устаревшего кода на месте');
    const remove = one(legacy!, 'st-f-clear-inline');
    assert.ok(remove !== null, 'крестик чипа устаревшего кода');
    remove!.emit('click', { stopPropagation: () => undefined });
    await flush();
    assert.deepEqual(
      writes[1],
      { kind: 'list', items: ['file', 'url'] },
      'снятие чипа убирает только устаревший код',
    );
  });

  it('крестик чипа и угловой крестик удаляют коды; свободный текст не попадает', async () => {
    const { api, writes } = slot();
    const box = renderEnum(leaf('in', { kind: 'list', items: ['file', 'url'] }), api);
    assert.equal(all(box, 'prop-ref-cloud').length, 2, 'сохранённые коды — чипами');
    assert.deepEqual(
      all(box, 'prc-title').map((node) => node.textContent),
      ['Файл', 'Ссылка'],
      'подписи из словаря',
    );

    const chipRemove = one(all(box, 'prop-ref-cloud')[0]!, 'st-f-clear-inline');
    assert.ok(chipRemove !== null, 'крестик чипа');
    chipRemove!.emit('click', { stopPropagation: () => undefined });
    await flush();
    assert.deepEqual(writes[0], { kind: 'list', items: ['url'] }, 'крестик чипа снял код');

    const clear = one(box, 'link-value-corner-btn');
    assert.ok(clear !== null, 'угловой крестик');
    clear!.emit('click');
    await flush();
    assert.deepEqual(writes[1], { kind: 'none' }, 'угловой крестик очистил набор');

    // Свободный текст: клавиатурная команда поля пыталась бы добавить значение.
    const free = renderEnum(leaf('in'), slot().api);
    await commitFreeText(free, 'Придуманный текст');
    assert.equal(all(free, 'prop-ref-cloud').length, 0, 'чип из свободного текста не появился');
  });

  it('свободный текст не пишется в AST, даже когда набор не пуст', async () => {
    const { api, writes } = slot();
    const box = renderEnum(leaf('in', { kind: 'list', items: ['file'] }), api);
    await commitFreeText(box, 'ещё текст');
    assert.deepEqual(writes.at(-1), { kind: 'list', items: ['file'] }, 'набор кодов не изменился');
    assert.ok(
      writes.every((value) => !JSON.stringify(value).includes('ещё текст')),
      'свободный текст в модель не попал',
    );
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

/**
 * Позитивы-мета сторожа: их исполнение в самом файле ловится шаблоном по
 * тексту `SELF_FILE`. Снятие счётчика, проверки в цикле самопроверки, `it`
 * самопроверки, линии имён, главного ассерта или положительных проверок
 * краснит прогон (взаимный якорь в первом и последнем `it`).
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
    name: 'самопроверка логики: it удерживается',
    pattern:
      /it\(\s*'самопроверка логики сторожа',\s*\(\)\s*=>\s*\{[\s\S]*?for \(const probe of SELF_CHECK_CASES\)/,
    reason: 'it самопроверки логики сторожа снят или его цикл изменён',
  },
  {
    name: 'линия имён кейсов: it удерживается',
    pattern:
      /it\(\s*'линия имён кейсов самопроверки совпадает с таблицей \(двусторонняя\)',\s*\(\)\s*=>\s*\{[\s\S]*?caseLineViolations\('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES\)/,
    reason: 'it двусторонней сверки линии имён кейсов снят или его ассерт изменён',
  },
  {
    name: 'позитивы сторожа: it удерживается',
    pattern:
      /it\(\s*'позитивы сторожа: проверки реально исполняются в файле',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)/,
    reason: 'it проверки позитивов-мета снят или его вызовы изменены',
  },
  {
    name: 'якорь: первый it самопроверки удерживается',
    pattern:
      /it\(\s*'линии включения по данным и самопроверка не пусты',\s*\(\)\s*=>\s*\{[\s\S]*?positiveCheckViolations\(GUARD_POSITIVE_CHECKS, fs\.readFileSync\(SELF_FILE, 'utf8'\)\)[\s\S]*?assertNonEmptyLines\(\);/,
    reason: 'первый it с якорной сверкой позитивов-мета снят или изменён',
  },
  {
    name: 'линии включения: assertNonEmptyLines проверяет все линии',
    pattern:
      /function assertNonEmptyLines\(\): void \{[\s\S]*?SELF_CHECK_CASES\.length > 0[\s\S]*?SELF_CHECK_BASELINE\.length > 0[\s\S]*?GUARD_POSITIVE_CHECKS\.length > 0[\s\S]*?GUARD_POSITIVE_BASELINE\.length > 0[\s\S]*?\n\}/,
    reason: 'проверка непустоты линий включения ослаблена или снята',
  },
  {
    name: 'якорь: вызов assertNonEmptyLines из первого it',
    pattern: /^\s{4}assertNonEmptyLines\(\);/m,
    reason: 'вызов проверки пустоты линий из первого it снят',
  },
  {
    name: 'якорь: прямой it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(прямой\)'/,
    reason: 'прямой якорный it снят',
  },
  {
    name: 'якорь: взаимный it якорей удерживается',
    pattern: /it\(\s*'якорь самопроверки: тексты it не сокращены \(взаимный\)'/,
    reason: 'взаимный якорный it снят',
  },
  {
    name: 'якорь: прямая проверка читает реальный filter-tree.css',
    pattern:
      /it\(\s*'ячейка-перечисление получает ширину колонки значения \(нулевых ширин нет\)',\s*\(\)\s*=>\s*\{\s*const css = fs\.readFileSync\(STYLESHEET, 'utf8'\);\s*assert\.equal\(css, CSS, 'прямое чтение filter-tree\.css совпадает с общим чтением'\);\s*const violations = collectEnumWidthViolations\(css\);/,
    reason: 'прямая проверка фильтра стиля снята, переименована или читает не тот источник',
  },
  {
    name: 'якорь: прямая проверка читает реальный filter-value.ts',
    pattern:
      /it\(\s*'enumControl строит buildEntityChipField закрытого набора, без прежних компонентов',\s*\(\)\s*=>\s*\{\s*const source = withoutComments\(fs\.readFileSync\(FILTER_VALUE_SRC, 'utf8'\)\);\s*assert\.equal\(source, FILTER_VALUE_SOURCE, 'прямое чтение filter-value\.ts совпадает с общим чтением'\);/,
    reason: 'прямая проверка enumControl снята, переименована или читает не тот источник',
  },
  {
    name: 'якорь: ячейка — разметка buildEntityChipField',
    pattern:
      /it\(\s*'ячейка — разметка buildEntityChipField: поле, чипы, угловой крестик, без прежних'/,
    reason: 'it проверки разметки ячейки снят или переименован',
  },
  {
    name: 'якорь: фокус открывает выпадашку «Значения»',
    pattern:
      /it\(\s*'фокус открывает выпадашку «Значения» с чекбоксами во всех строках'/,
    reason: 'it проверки выпадашки снят или переименован',
  },
  {
    name: 'якорь: чекбокс добавляет и снимает код',
    pattern:
      /it\(\s*'чекбокс добавляет код, повторная отметка снимает; список не закрывается'/,
    reason: 'it проверки чекбокса снят или переименован',
  },
  {
    name: 'якорь: устаревший код вне словаря сохраняется',
    pattern:
      /it\(\s*'устаревший код вне словаря сохраняется при отметке и снятии \(ревизия № 3\)'/,
    reason: 'it проверки устаревшего кода снят или переименован',
  },
  {
    name: 'якорь: крестик чипа и угловой крестик удаляют коды',
    pattern:
      /it\(\s*'крестик чипа и угловой крестик удаляют коды; свободный текст не попадает'/,
    reason: 'it проверки крестиков снят или переименован',
  },
  {
    name: 'якорь: свободный текст не пишется в AST',
    pattern:
      /it\(\s*'свободный текст не пишется в AST, даже когда набор не пуст'/,
    reason: 'it проверки свободного текста снят или переименован',
  },
];

const GUARD_POSITIVE_BASELINE: readonly string[] = [
  'счётчик проверок: объявлен',
  'счётчик проверок: Proxy считает вызовы',
  'счётчик проверок: инкремент на каждом вызове',
  'проверка счётчика: before до run в цикле',
  'проверка счётчика: вызов и проверка в цикле',
  'самопроверка: ошибка кейса не глотается',
  'самопроверка логики: it удерживается',
  'линия имён кейсов: it удерживается',
  'позитивы сторожа: it удерживается',
  'якорь: первый it самопроверки удерживается',
  'линии включения: assertNonEmptyLines проверяет все линии',
  'якорь: вызов assertNonEmptyLines из первого it',
  'якорь: прямой it якорей удерживается',
  'якорь: взаимный it якорей удерживается',
  'якорь: прямая проверка читает реальный filter-tree.css',
  'якорь: прямая проверка читает реальный filter-value.ts',
  'якорь: ячейка — разметка buildEntityChipField',
  'якорь: фокус открывает выпадашку «Значения»',
  'якорь: чекбокс добавляет и снимает код',
  'якорь: устаревший код вне словаря сохраняется',
  'якорь: крестик чипа и угловой крестик удаляют коды',
  'якорь: свободный текст не пишется в AST',
];

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–3 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = 'ad3ebb9b5f735e14';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и самопроверка не пусты', hash: 'ac167cd371a99d2b' },
  { name: 'самопроверка логики сторожа', hash: '194017f23fcd5ebf' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'e2bd1ca42f46e233' },
  { name: 'ячейка-перечисление получает ширину колонки значения (нулевых ширин нет)', hash: '7643814c32c4ab77' },
  { name: 'enumControl строит buildEntityChipField закрытого набора, без прежних компонентов', hash: 'de505c7f05a11ab3' },
  { name: 'ячейка — разметка buildEntityChipField: поле, чипы, угловой крестик, без прежних', hash: 'db1880ae02c3846f' },
  { name: 'фокус открывает выпадашку «Значения» с чекбоксами во всех строках', hash: '7b89cd90e0da75fe' },
  { name: 'чекбокс добавляет код, повторная отметка снимает; список не закрывается', hash: 'b5441dcd901da640' },
  { name: 'устаревший код вне словаря сохраняется при отметке и снятии (ревизия № 3)', hash: '5037db425a2a5498' },
  { name: 'крестик чипа и угловой крестик удаляют коды; свободный текст не попадает', hash: '3f56a8f350d70ac8' },
  { name: 'свободный текст не пишется в AST, даже когда набор не пуст', hash: '5687b1d4a8058b9e' },
  { name: 'позитивы сторожа: проверки реально исполняются в файле', hash: '50e1cfe0c5dcb594' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: 'a94dbe54e000a51d' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: 'd894d6d162e42688' },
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
    assert.equal(
      path.resolve(SELF_FILE),
      path.resolve(fileURLToPath(import.meta.url)),
      'SELF_FILE указывает не на сам файл сторожа',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
