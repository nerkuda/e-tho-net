/**
 * Сторож компоненты поля даты `lib/date-field.ts` (волна 27, ошибка 4341a02a,
 * решение заказчика 28.12.2026): сегментная маска `yyyy|MM|dd` как у нативного
 * `<input type="date">` в редакторе мысли, но в порядке год-месяц-день.
 *
 * Что закрепляем:
 *   1. `dateField` собирает ввод фасадом `lib/ui/field` (`fieldInput`) и не
 *      заводит собственный `<input>` / нативный `type="date"` (нативный формат
 *      диктуется локалью ОС и yyyy-MM-dd не даёт);
 *   2. сегментная маска: сегменты строго `year → month → day`, разделитель
 *      «-», активный сегмент (`date-field-segment--active`), клавиатура
 *      сегментов — цифры, ←/→, Tab/Shift+Tab, Backspace, Delete; визуальный
 *      слой `aria-hidden` — доступное значение и фокус остаются у одного ввода;
 *   3. CSS маски: прозрачный текст/каретка ввода (рисует маска), подсветка
 *      активного сегмента при фокусе, слой не перехватывает клики, выключенное
 *      поле приглушает маску;
 *   4. поле даты полосы `timestrip-date` держит минимальную ширину под полный
 *      формат (yyyy-MM-dd целиком, без обрезки «2026-1», замечание заказчика
 *      28.12.2026) в обычном и компактном режимах;
 *   5. `lib/timelapse/time-strip.ts` продолжает собирать поле точной даты через
 *      `dateField` и управлять им через `setDisabled`/`setValue`;
 *   6. волна 28 (ошибка 581f5edb): `dateField` сохраняет API очистки (крестик
 *      для прочих потребителей, скрывается только `hideClear`) и возвращает
 *      прежнее значение при ручной очистке (`revertOnEmpty`); полоса таймлапса
 *      скрывает крестик (`hideClear: true`) и включает возврат прежней даты
 *      (`revertOnEmpty: true`).
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);

/** Исходник рендерера относительно `renderer/`. */
function readRenderer(rel: string): string {
  return fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8');
}

/** CSS без комментариев — запреты проверяются по правилам, не по пояснениям. */
function stripCssComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '');
}

/** Нарушения контракта компоненты `lib/date-field.ts` по тексту исходника. */
function dateFieldContractViolations(sourceText: string): string[] {
  const code = stripSourceComments(sourceText);
  const violations: string[] = [];
  if (!code.includes('fieldInput(')) {
    violations.push('ввод поля даты обязан собираться фасадом fieldInput (lib/ui/field)');
  }
  if (/el\(\s*'input'|createElement\(\s*['"]input/.test(code)) {
    violations.push('собственный <input> вне фасада fieldInput запрещён');
  }
  if (
    /type\s*:\s*['"]date['"]/.test(code) ||
    /\.type\s*=\s*['"]date['"]/.test(code)
  ) {
    violations.push(
      'нативное type=date в dateField запрещено — формат yyyy-MM-dd даёт сегментная маска',
    );
  }
  if (!/DATE_FIELD_SEGMENT_NAMES\s*=\s*\['year',\s*'month',\s*'day'\]\s*as const/.test(code)) {
    violations.push('порядок сегментов маски обязан быть year → month → day (yyyy-MM-dd)');
  }
  if (!/DATE_FIELD_SEGMENT_ACTIVE_CLASS\s*=\s*'date-field-segment--active'/.test(code)) {
    violations.push('константа активного сегмента обязана быть date-field-segment--active');
  }
  if (
    !/segment\.classList\.toggle\(\s*DATE_FIELD_SEGMENT_EMPTY_CLASS\s*,\s*digits\s*===\s*''\s*\);\s*segment\.classList\.toggle\(\s*DATE_FIELD_SEGMENT_ACTIVE_CLASS\s*,\s*index\s*===\s*active\s*\)/.test(
      code,
    )
  ) {
    violations.push(
      'активный сегмент маски обязан переключаться в render(): segment.classList.toggle(DATE_FIELD_SEGMENT_ACTIVE_CLASS, index === active)',
    );
  }
  if ((code.match(/span\('-', DATE_FIELD_SEPARATOR_CLASS\)/g)?.length ?? 0) < 2) {
    violations.push('разделитель «-» между сегментами маски пропал');
  }
  if (!/addEventListener\(\s*'keydown'/.test(code)) {
    violations.push('нет keydown-обработчика сегментов у ввода поля');
  }
  for (const key of ["'ArrowLeft'", "'ArrowRight'", "'Tab'", "'Backspace'", "'Delete'"]) {
    if (!code.includes(key)) violations.push(`клавиатура сегментов не обрабатывает ${key}`);
  }
  if (!/key\s*>=\s*'0'\s*&&\s*key\s*<=\s*'9'/.test(code)) {
    violations.push('цифровая печать в сегменты не обрабатывается');
  }
  if (!code.includes("setAttribute('aria-hidden', 'true')")) {
    violations.push('визуальный слой сегментов обязан быть aria-hidden — значение несёт один input');
  }
  if (!/DATE_FIELD_CLEAR_CLASS\s*=\s*'date-field-clear'/.test(code)) {
    violations.push('константа крестика очистки dateField обязана сохраняться для прочих потребителей');
  }
  if (!/if \(opts\.hideClear !== true\) root\.append\(clearBtn\);/.test(code)) {
    violations.push('крестик очистки dateField обязан оставаться у прочих потребителей (скрывается только hideClear)');
  }
  if (
    !/if \(raw === ''\) \{\s*if \(opts\.revertOnEmpty === true && current !== ''\) \{\s*input\.value = current;\s*syncSegments\(current\);\s*return;\s*\}/.test(
      code,
    )
  ) {
    violations.push(
      'ручная очистка при revertOnEmpty обязана возвращать прежнее значение (волна 28, ошибка 581f5edb)',
    );
  }
  return violations;
}

/** Нарушения CSS сегментной маски `date-field` по тексту стилей. */
function dateFieldCssViolations(cssText: string): string[] {
  const code = stripCssComments(cssText);
  const violations: string[] = [];
  if (
    !/\.date-field-mask:focus-within\s+\.date-field-segment--active\s*\{[^}]*background\s*:\s*var\(--accent-soft\)/.test(
      code,
    )
  ) {
    violations.push('подсветка активного сегмента при фокусе обязана задаваться в CSS (accent-soft)');
  }
  if (
    !/\.date-field-mask\s+\.date-field-input\s*\{[^}]*color\s*:\s*transparent[^}]*caret-color\s*:\s*transparent/.test(
      code,
    )
  ) {
    violations.push('текст и каретка ввода обязаны быть прозрачны — их рисует маска');
  }
  if (!/\.date-field-segments\s*\{[^}]*pointer-events\s*:\s*none/.test(code)) {
    violations.push('слой сегментов не должен перехватывать клики (pointer-events: none)');
  }
  if (!/\.date-field--disabled\s+\.date-field-segments\s*\{[^}]*opacity\s*:/.test(code)) {
    violations.push('выключенное поле обязано приглушать маску');
  }
  return violations;
}

/** Нарушения минимальной ширины поля даты полосы по тексту `timelapse.css`. */
function stripDateWidthViolations(cssText: string): string[] {
  const code = stripCssComments(cssText);
  const violations: string[] = [];
  const compactMarker = /@container\s+timelapse-strip\s*\(max-width:\s*560px\)/.exec(code);
  const baseCode = compactMarker === null ? code : code.slice(0, compactMarker.index);
  const compactCode = compactMarker === null ? '' : code.slice(compactMarker.index);
  const minWidthOf = (part: string): string | null => {
    const rule = /\.timestrip-date\s*\{([^}]*)\}/.exec(part);
    if (rule === null) return null;
    const value = /min-width\s*:\s*([^;}]+)/.exec(rule[1] ?? '')?.[1];
    return value === undefined ? null : value.trim();
  };
  if (minWidthOf(baseCode) !== '176px') {
    violations.push(
      'базовый блок .timestrip-date вне @container обязан держать min-width 176px под полный формат yyyy-MM-dd',
    );
  }
  if (/\.timestrip-date\s*\{[^}]*min-width\s*:\s*0\b/.test(code)) {
    violations.push('min-width: 0 у поля даты полосы обрезает формат «2026-1»');
  }
  if (minWidthOf(compactCode) !== '176px') {
    violations.push('компактный режим полосы обязан сохранять min-width 176px поля даты');
  }
  return violations;
}

/** Нарушения интеграции `dateField` в полосе времени. */
function timeStripIntegrationViolations(sourceText: string): string[] {
  const code = stripSourceComments(sourceText);
  const violations: string[] = [];
  if (!/import \{ dateField \} from '\.\.\/date-field\.js'/.test(code)) {
    violations.push('полоса времени обязана использовать dateField из lib/date-field');
  }
  if (!code.includes("dateControl.root.classList.add('timestrip-date')")) {
    violations.push('корень dateField в полосе обязан нести класс timestrip-date');
  }
  if (!code.includes('dateControl.setDisabled(')) {
    violations.push('полоса обязана выключать поле даты через setDisabled');
  }
  if (!code.includes('dateControl.setValue(')) {
    violations.push('полоса обязана обновлять поле даты через setValue');
  }
  if (!/const dateControl = dateField\(\{[\s\S]*?hideClear: true/.test(code)) {
    violations.push(
      'поле даты полосы обязано скрывать кнопку очистки (hideClear: true, волна 28, ошибка 581f5edb)',
    );
  }
  if (!/const dateControl = dateField\(\{[\s\S]*?revertOnEmpty: true/.test(code)) {
    violations.push(
      'ручная очистка поля даты полосы обязана возвращать прежнее значение (revertOnEmpty: true, волна 28, ошибка 581f5edb)',
    );
  }
  return violations;
}

describe('guard: поле даты dateField — сегментная маска yyyy-MM-dd', () => {
  it('dateField собирает сегментную маску yyyy-MM-dd через фасад fieldInput', () => {
    const violations = dateFieldContractViolations(readRenderer('lib/date-field.ts'));
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('CSS маски: прозрачный ввод, подсветка активного сегмента, слой без кликов', () => {
    const violations = dateFieldCssViolations(readRenderer('styles/condition-combo.css'));
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('поле даты полосы держит минимальную ширину под полный формат', () => {
    const violations = stripDateWidthViolations(
      readRenderer('styles/screens/timelapse.css'),
    );
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('полоса времени использует dateField и управляет им через рукоятку', () => {
    const violations = timeStripIntegrationViolations(
      readRenderer('lib/timelapse/time-strip.ts'),
    );
    assert.deepEqual(violations, [], violations.join('\n'));
  });

  it('правила краснеют на умышленных нарушениях', () => {
    const cleanField = readRenderer('lib/date-field.ts');
    assert.ok(dateFieldContractViolations(cleanField).length === 0, 'исходник чист');
    assert.ok(
      dateFieldContractViolations(cleanField.replace("type: 'text'", "type: 'date'")).some((m) =>
        m.includes('type=date'),
      ),
      'нативный type=date обязан краснеть',
    );
    assert.ok(
      dateFieldContractViolations(
        cleanField.replace('DATE_FIELD_SEGMENT_NAMES = [\'year\', \'month\', \'day\']', 'DATE_FIELD_SEGMENT_NAMES = [\'day\', \'month\', \'year\']'),
      ).some((m) => m.includes('year → month → day')),
      'подмена порядка сегментов обязана краснеть',
    );
    assert.ok(
      dateFieldContractViolations(cleanField.replace("input.addEventListener('keydown'", "input.addEventListener('keyup'"))
        .length > 0,
      'снятие keydown-обработчика обязано краснеть',
    );
    assert.ok(
      dateFieldContractViolations(cleanField.replaceAll("span('-', DATE_FIELD_SEPARATOR_CLASS)", "span('', DATE_FIELD_SEPARATOR_CLASS)"))
        .some((m) => m.includes('разделитель')),
      'снятие разделителя «-» обязано краснеть',
    );
    assert.ok(
      dateFieldContractViolations(cleanField.replace("setAttribute('aria-hidden', 'true')", "setAttribute('aria-hidden', 'false')"))
        .some((m) => m.includes('aria-hidden')),
      'снятие aria-hidden с визуального слоя обязано краснеть',
    );
    assert.ok(
      dateFieldContractViolations(
        cleanField.replace('segment.classList.toggle(DATE_FIELD_SEGMENT_ACTIVE_CLASS, index === active);', ''),
      ).some((m) => m.includes('активный сегмент')),
      'снятие toggle активного сегмента в render() обязано краснеть',
    );
    assert.ok(
      dateFieldContractViolations(
        cleanField.replace('if (opts.hideClear !== true) root.append(clearBtn);', ''),
      ).some((m) => m.includes('крестик очистки')),
      'снятие крестика очистки dateField (API для прочих потребителей) обязано краснеть',
    );
    assert.ok(
      dateFieldContractViolations(
        cleanField.replace(
          "DATE_FIELD_CLEAR_CLASS = 'date-field-clear'",
          "DATE_FIELD_CLEAR_CLASS = 'date-field-clear-legacy'",
        ),
      ).some((m) => m.includes('константа крестика очистки')),
      'подмена константы DATE_FIELD_CLEAR_CLASS (класс крестика очистки) обязана краснеть',
    );
    assert.ok(
      dateFieldContractViolations(
        cleanField.replace('opts.revertOnEmpty === true', 'false'),
      ).some((m) => m.includes('revertOnEmpty')),
      'снятие возврата прежнего значения при ручной очистке (revertOnEmpty) обязано краснеть',
    );
    const cleanCss = readRenderer('styles/condition-combo.css');
    assert.ok(dateFieldCssViolations(cleanCss).length === 0, 'CSS чист');
    assert.ok(
      dateFieldCssViolations(
        cleanCss.replace(
          '.date-field-mask:focus-within .date-field-segment--active {\n  background: var(--accent-soft);',
          '.date-field-mask:focus-within .date-field-segment--active {\n  background: transparent;',
        ),
      ).some((m) => m.includes('accent-soft')),
      'снятие подсветки активного сегмента обязано краснеть',
    );
    assert.ok(
      dateFieldCssViolations(
        cleanCss.replace(
          /(\.date-field-segments\s*\{[^}]*?)pointer-events:\s*none;/,
          '$1pointer-events: auto;',
        ),
      ).some((m) => m.includes('pointer-events')),
      'перехват кликов слоем сегментов обязан краснеть',
    );
    const cleanStripCss = readRenderer('styles/screens/timelapse.css');
    assert.ok(stripDateWidthViolations(cleanStripCss).length === 0, 'CSS полосы чист');
    assert.ok(
      stripDateWidthViolations(cleanStripCss.replace('min-width: 176px;', 'min-width: 0;'))
        .some((m) => m.includes('min-width: 0')),
      'снятие минимальной ширины поля даты обязано краснеть',
    );
    assert.ok(
      stripDateWidthViolations(cleanStripCss.replace('min-width: 176px;', 'min-width: 100px;'))
        .some((m) => m.includes('min-width 176px')),
      'занижение базовой минимальной ширины поля даты (176→100) обязано краснеть',
    );
    const cleanStrip = readRenderer('lib/timelapse/time-strip.ts');
    assert.ok(timeStripIntegrationViolations(cleanStrip).length === 0, 'интеграция чиста');
    assert.ok(
      timeStripIntegrationViolations(cleanStrip.replace("import { dateField } from '../date-field.js'", ''))
        .some((m) => m.includes('использовать dateField')),
      'снятие импорта dateField обязано краснеть',
    );
    assert.ok(
      timeStripIntegrationViolations(cleanStrip.replace('hideClear: true,', ''))
        .some((m) => m.includes('hideClear')),
      'возврат кнопки очистки в поле даты полосы (снятие hideClear) обязан краснеть',
    );
    assert.ok(
      timeStripIntegrationViolations(cleanStrip.replace('revertOnEmpty: true,', ''))
        .some((m) => m.includes('revertOnEmpty')),
      'снятие возврата прежней даты при ручной очистке в полосе обязано краснеть',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '1d6b88449a873f83';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'dateField собирает сегментную маску yyyy-MM-dd через фасад fieldInput', hash: 'e47efbbf0f9600f6' },
  { name: 'CSS маски: прозрачный ввод, подсветка активного сегмента, слой без кликов', hash: '67a723d40efba82c' },
  { name: 'поле даты полосы держит минимальную ширину под полный формат', hash: '19d833adf7964f85' },
  { name: 'полоса времени использует dateField и управляет им через рукоятку', hash: '3099bb7634aff5b7' },
  { name: 'правила краснеют на умышленных нарушениях', hash: '2826d99aab2fd83c' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(
  import.meta.url,
  'guard-date-field.test.ts',
  SELF_SOURCE_SKELETON_HASH,
  SELF_SOURCE_ANCHORS,
);
