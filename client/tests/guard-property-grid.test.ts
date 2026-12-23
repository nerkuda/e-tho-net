/**
 * Сторож раскладки двухколоночных таблиц свойств (ошибка 2012f46b, версия 0.8.2).
 *
 * Правило: колонке значения таблицы свойств «имя → значение» задаёт ширину
 * сама таблица, а не её содержимое. Подпись чипа однострочная (`nowrap` +
 * `text-overflow: ellipsis`), поэтому её min-content равен полной ширине имени;
 * при `table-layout: auto` min-content содержимого побеждает ширину панели,
 * таблица раздувается и вместо обрезки имени появляется горизонтальная
 * прокрутка (`min-width: 0` этого не снимает — ошибка 10ad23d1).
 *
 * Что проверяется:
 * 1. Обе двухколоночные таблицы свойств редактора (`editor/properties.ts`)
 *    собираются с классом-модификатором `prop-grid` — литерал таблицы без
 *    модификатора запрещён. Многостолбцовые таблицы свойств типа и выбора
 *    мыслей живут в других файлах и намеренно остаются на auto-раскладке.
 * 2. `styles.css` держит приём: `table-layout: fixed` у `.prop-grid` (колонка
 *    значения получает остаток ширины панели), снятый пол 220px у
 *    `.link-value-wrap` внутри грида (в фиксированной раскладке он только
 *    выталкивает поле за колонку) и сжатие чип-редактора внетипового значения
 *    внутри flex-строки `.prop-outside-cell`.
 *
 * Сторож подключён зелёным — в том же изменении, которое устраняет ошибку
 * (мета-стандарт «Правило без теста-сторожа не считается введённым»).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { assertGuardClean, selfSourceAnchorSuite } from './guard-helpers.js';
import { assembledStylesFile } from './renderer-css.js';

const RENDERER_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  'src',
  'renderer',
);
const STYLES_CSS = assembledStylesFile();
const PROPERTIES_TS = path.join(RENDERER_ROOT, 'editor', 'properties.ts');

/**
 * Тело CSS-правила по точному селектору: строка, начинающаяся селектором и
 * `{`, до закрывающей `}` на своём уровне. Комментарии над правилом не
 * задеваются — они не начинаются с селектора.
 */
function cssRuleBody(css: string, selector: string): string {
  const lines = css.split('\n');
  const start = lines.findIndex((line) => line.trimStart().startsWith(`${selector} {`));
  assert.notEqual(start, -1, `в styles.css нет правила «${selector}»`);
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === '}') break;
    body.push(lines[i]!);
  }
  return body.join('\n');
}

describe('сторож раскладки таблиц свойств (prop-grid, ошибка 2012f46b)', () => {
  it('обе двухколоночные таблицы свойств объявляют prop-grid', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'property-table-without-grid',
        description:
          'двухколоночная таблица свойств без класса prop-grid: ' +
          'auto-раскладка раздувает таблицу nowrap-именем чипа (ошибка 2012f46b)',
        pattern: /'table-list prop-(?:table|outside-table)'/,
        include: (rel) => rel === 'editor/properties.ts',
      },
    ]);
    const source = fs.readFileSync(PROPERTIES_TS, 'utf8');
    // Обе таблицы — и основная, и «Свойства вне типа» — на фиксированной
    // раскладке; модификатор объявляется литералом класса рядом с таблицей.
    assert.equal(
      (source.match(/'table-list prop-(?:table|outside-table) prop-grid'/g) ?? []).length,
      2,
      'prop-grid объявлен у обеих таблиц свойств',
    );
  });

  it('styles.css задаёт колонке значения определённую ширину на уровне таблицы', () => {
    const css = fs.readFileSync(STYLES_CSS, 'utf8');
    assert.match(
      cssRuleBody(css, '.prop-grid'),
      /table-layout:\s*fixed/,
      'фиксированная раскладка колонок — иначе min-content чипа побеждает панель',
    );
    assert.match(
      cssRuleBody(css, '.prop-grid > tbody > tr > td:first-child'),
      /width:\s*\d+px/,
      'колонке имени задан предел — остаток ширины достаётся колонке значения',
    );
  });

  it('внутри грида снят пол поля значения, а чип внетипового значения сжимается', () => {
    const css = fs.readFileSync(STYLES_CSS, 'utf8');
    // Пол 220px — страховка auto-раскладки (ошибка 10ad23d1); в фиксированной
    // он выталкивает поле за колонку и возвращает прокрутку на узких панелях.
    assert.match(
      cssRuleBody(css, '.prop-grid .link-value-wrap'),
      /min-width:\s*0/,
      'в гриде пол 220px у .link-value-wrap не нужен',
    );
    const outside = cssRuleBody(css, '.prop-outside-cell > .link-value-editor');
    assert.match(outside, /flex:\s*1 1 auto/, 'чип-редактор обязан сжиматься по колонке');
    assert.match(outside, /min-width:\s*0/, 'без min-width:0 flex-строка не даст сжаться');
  });
});

describe('сторож кнопки «Добавить тип» таблиц привязок (ошибка 945fc265)', () => {
  it('кнопка стоит ВВЕРХУ своей таблицы и идёт компактным рядом управления', () => {
    const src = fs.readFileSync(path.join(RENDERER_ROOT, 'screens', 'property-manager.ts'), 'utf8');
    const table = src.slice(
      src.indexOf('function buildTypeRowsTable('),
      src.indexOf('/** Загрузка строк таблицы привязок'),
    );
    const toolbarAt = table.indexOf('type-rows-toolbar');
    const tableWrapAt = table.indexOf('const tableWrap');
    assert.ok(toolbarAt >= 0, 'нет ряда «Добавить тип» (type-rows-toolbar)');
    assert.ok(tableWrapAt >= 0, 'нет обёртки таблицы привязок');
    assert.ok(
      toolbarAt < tableWrapAt,
      '«Добавить тип» обязан стоять ВВЕРХУ таблицы, до её обёртки (ошибка 945fc265)',
    );
    assert.ok(
      table.includes("label: t('propertyManager.label.addType')"),
      'кнопка «Добавить тип» пропала из таблиц привязок',
    );
  });

  it('высота кнопок ряда — токен --list-btn-h, общее правило для всех диалогов', () => {
    const css = fs.readFileSync(STYLES_CSS, 'utf8');
    const rule = cssRuleBody(css, '.type-list-toolbar .ui-btn');
    assert.match(
      rule,
      /height:\s*var\(--list-btn-h\)/,
      'кнопки управления списком/таблицей обязаны брать высоту из токена --list-btn-h',
    );
    assert.match(
      cssRuleBody(css, '.type-rows-toolbar'),
      /padding:\s*var\(--space-\d\) 0/,
      'у ряда «Добавить тип» нет небольших отступов сверху/снизу (ошибка 945fc265)',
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
const SELF_SOURCE_SKELETON_HASH = 'efce9c4ab0002c82';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'обе двухколоночные таблицы свойств объявляют prop-grid', hash: '0b1f0e07cfc86367' },
  { name: 'styles.css задаёт колонке значения определённую ширину на уровне таблицы', hash: 'e03d95049563c114' },
  { name: 'внутри грида снят пол поля значения, а чип внетипового значения сжимается', hash: 'd3f3df7b9f5bc594' },
  { name: 'кнопка стоит ВВЕРХУ своей таблицы и идёт компактным рядом управления', hash: 'e462f687968b717a' },
  { name: 'высота кнопок ряда — токен --list-btn-h, общее правило для всех диалогов', hash: '1b413a980f025c14' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-property-grid.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
