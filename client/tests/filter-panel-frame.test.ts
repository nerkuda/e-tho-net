/**
 * Общий каркас панели отбора (задача 2ebe4206): скрываемость, положение по
 * ширине полотна, размер перетаскиванием границы, локальное сохранение.
 *
 * Клиентские тесты идут без jsdom (конвенция соседних тестов), поэтому чистая
 * логика проверяется напрямую, а привязка каркаса к экранам — по якорям
 * исходника и стилей.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import {
  DEFAULT_FILTER_PANEL_STATE,
  FILTER_PANEL_SIDE_MIN_WIDTH,
  clampFilterPanelSize,
  clampOverlayPanelWidth,
  filterPanelPlacement,
  parseFilterPanelState,
  serializeFilterPanelState,
} from '../src/renderer/lib/pure.js';
import { assembledStylesFile } from './renderer-css.js';

const RENDERER = resolve(import.meta.dirname, '..', 'src', 'renderer');
const FRAME_TS = resolve(RENDERER, 'lib', 'filter-panel-frame.ts');
const STRUCTURES_TS = resolve(RENDERER, 'screens', 'structures', 'structures.ts');
const CHRONICLE_TS = resolve(RENDERER, 'screens', 'chronicle', 'chronicle.ts');
const ACTIVITY_TS = resolve(RENDERER, 'screens', 'activity', 'activity.ts');
const STYLES_CSS = assembledStylesFile();
const CONSTANTS_TS = resolve(import.meta.dirname, '..', '..', 'shared', 'src', 'constants.ts');

function readText(path: string): string {
  return readFileSync(path, 'utf8');
}

describe('положение панели по ширине полотна (задача 2ebe4206)', () => {
  it('порог — 1000 px: уже полотна панель вверху, шире — слева', () => {
    assert.equal(FILTER_PANEL_SIDE_MIN_WIDTH, 1000);
    assert.equal(filterPanelPlacement(1400), 'side');
    assert.equal(filterPanelPlacement(1000), 'side', 'ровно 1000 — уже «слева»');
    assert.equal(filterPanelPlacement(999), 'top');
    assert.equal(filterPanelPlacement(700), 'top');
  });

  it('ширина полотна — не окно: каркас меряет контейнер вида (минус редактор)', () => {
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /filterPanelPlacement\(container\.clientWidth\)/,
      'положение считается по ширине контейнера вида, в котором лежит панель',
    );
  });

  it('положение переключается на ресайзе, без перезапуска', () => {
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /new ResizeObserver\(\(\) => apply\(\)\)/,
      'резкое изменение ширины полотна (окно, панель редактора) пересчитывает положение',
    );
    assert.match(frame, /observer\.observe\(container\)/, 'наблюдается контейнер вида');
    assert.match(
      frame,
      /container\.classList\.toggle\('fp-side', [^)]+\)/,
      'боковое положение выражено классом fp-side',
    );
    assert.match(
      frame,
      /container\.classList\.toggle\('fp-top', [^)]+\)/,
      'верхнее положение выражено классом fp-top',
    );
  });
});

describe('скрываемость панели кнопкой (задача 2ebe4206)', () => {
  it('плавающая кнопка с иконками «скрыть»/«показать» и aria-pressed', () => {
    const frame = readText(FRAME_TS);
    assert.match(frame, /svgIcon\(visible \? 'x' : 'filter'\)/, 'иконка отражает действие');
    assert.match(
      frame,
      /toggle\.setAttribute\('aria-pressed', visible \? 'true' : 'false'\)/,
      'нажатость отражена в aria-pressed',
    );
    assert.match(
      frame,
      /visible \? t\('filterPanel\.hidePanelView'\) : t\('filterPanel\.showPanelView'\)/,
      'подсказка кнопки зависит от состояния',
    );
    assert.match(frame, /const TOGGLE_CLASS = 'fp-toggle';/, 'кнопка живёт в классе каркаса');
  });

  it('клик переключает панель и сохраняет состояние локально', () => {
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /toggle\.addEventListener\('click', \(\) => \{\s*setHidden\(!state\.hidden\);\s*\}\)/,
      'клик меняет видимость через общий setHidden, а не своей копией логики',
    );
    assert.match(
      frame,
      /const setHidden = \(hidden: boolean\): void => \{\s*state = \{ \.\.\.state, hidden \};\s*apply\(\);\s*persist\(\);\s*\}/,
      'смена скрытости применяет DOM и сохраняет состояние',
    );
  });

  it('скрытость и размер переживают перезапуск: L4 `ui_state`, как `search_settings_open`', () => {
    const constants = readText(CONSTANTS_TS);
    for (const key of [
      /STRUCTURES_FILTER_PANEL: 'structures_filter_panel'/,
      /CHRONICLE_FILTER_PANEL: 'chronicle_filter_panel'/,
      /ACTIVITY_FILTER_PANEL: 'activity_filter_panel'/,
      /TIMELAPSE_FILTER_PANEL: 'timelapse_filter_panel'/,
    ]) {
      assert.match(constants, key, 'ключ L4-состояния панели объявлен в общих ключах клиента');
    }
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /etn\.ui\.getState\(networkId, stateKey\)/,
      'состояние читается тем же клиентским механизмом, что search_state',
    );
    assert.match(
      frame,
      /etn\.ui\.setState\(networkId, stateKey, serializeFilterPanelState\(state\)\)/,
      'состояние пишется тем же клиентским механизмом, что search_state',
    );
    assert.match(frame, /void reload\(\);/, 'состояние читается при монтировании каркаса');
  });

  it('сохранённое состояние читается устойчиво к мусору', () => {
    assert.deepEqual(parseFilterPanelState(null), DEFAULT_FILTER_PANEL_STATE);
    assert.deepEqual(parseFilterPanelState(''), DEFAULT_FILTER_PANEL_STATE);
    assert.deepEqual(parseFilterPanelState('не json'), DEFAULT_FILTER_PANEL_STATE);
    assert.deepEqual(parseFilterPanelState('[1,2]'), DEFAULT_FILTER_PANEL_STATE);
    assert.deepEqual(parseFilterPanelState('{"hidden":"да"}'), DEFAULT_FILTER_PANEL_STATE);
    assert.deepEqual(
      parseFilterPanelState('{"hidden":true,"width":-5,"height":"240"}'),
      { hidden: true, width: null, height: null },
      'нечисловые и отрицательные размеры отбрасываются',
    );
    assert.deepEqual(parseFilterPanelState('{"hidden":true,"width":320.4,"height":180}'), {
      hidden: true,
      width: 320,
      height: 180,
    });
  });

  it('сериализация обратима', () => {
    const state = { hidden: true, width: 333, height: 210 };
    assert.deepEqual(parseFilterPanelState(serializeFilterPanelState(state)), state);
  });
});

describe('размер панели перетаскиванием границы (задача 2ebe4206)', () => {
  it('размер зажат диапазоном экрана', () => {
    assert.equal(clampFilterPanelSize(100, 230, 420), 230);
    assert.equal(clampFilterPanelSize(999, 230, 420), 420);
    assert.equal(clampFilterPanelSize(300.6, 230, 420), 301);
    assert.equal(clampFilterPanelSize(Number.NaN, 80, 800), 80);
  });

  it('в боковом положении тянется ширина, в верхнем — высота', () => {
    const frame = readText(FRAME_TS);
    // Pointer-drag ведёт общий компонент `lib/ui/splitter` (задача 50f57b82):
    // каркас задаёт только политику — ось, диапазон и сохранение размера.
    assert.match(
      frame,
      /wireSplitter\(splitter,\s*\{/,
      'драг разделителя вешает общий компонент lib/ui/splitter',
    );
    assert.match(
      frame,
      /axis: placementAtStart === 'top' \? 'y' : 'x'/,
      'ось драга — по положению панели: вверху вертикаль, слева горизонталь',
    );
    assert.match(
      frame,
      /placementAtStart === 'top' \? \{ \.\.\.state, height: size \} : \{ \.\.\.state, width: size \}/,
      'измеренный размер пишется в своё поле состояния',
    );
    assert.match(
      frame,
      /commit: \(\) => \{[\s\S]*?apply\(\);\s*persist\(\);/,
      'конец перетаскивания сохраняет размер',
    );
  });

  it('стили: слева — ширина, вверху — высота, направления курсора различаются', () => {
    const css = readText(STYLES_CSS);
    assert.match(
      css,
      /\.fp-host\.fp-side > \.fp-panel \{\s*flex-basis: 300px;/,
      'боковое положение задаёт ширину панели',
    );
    assert.match(
      css,
      /\.fp-host\.fp-top > \.fp-panel \{[^}]*flex-basis: auto;[^}]*max-height: calc\(100% - var\(--fp-results-min, 160px\)\);/s,
      'верхнее положение: высота по содержимому с резервом результатов (ошибка b562f4db; замечание Н1 — резерв задаёт экран)',
    );
    assert.match(css, /\.fp-host > \.fp-splitter\.fp-side \{\s*cursor: col-resize;/, 'слева граница тянется по горизонтали');
    assert.match(css, /\.fp-host > \.fp-splitter\.fp-top \{\s*cursor: row-resize;/, 'вверху граница тянется по вертикали');
  });

  it('волна 24: overlay-режим — панель поверх содержимого до нижнего края вида', () => {
    const frame = readText(FRAME_TS);
    const css = readText(STYLES_CSS);
    assert.match(frame, /overlay\?: boolean;/, 'у каркаса есть overlay-режим (требование b7227b2b)');
    assert.match(
      frame,
      /if \(overlay\) container\.classList\.add\('fp-overlay'\);/,
      'overlay-режим помечает контейнер классом fp-overlay',
    );
    assert.match(
      frame,
      /if \(overlay\) \{[\s\S]*?const width = clampOverlayPanelWidth\(size, container\.clientWidth\);[\s\S]*?container\.style\.setProperty\('--fp-panel-size', `\$\{width\}px`\);/,
      'в overlay-режиме размер панели задаёт переменная --fp-panel-size контейнера (зажатая шириной вида)',
    );
    assert.match(
      css,
      /\.fp-host\.fp-overlay \{\s*flex-direction: column;/,
      'overlay-контейнер остаётся колонкой (холст + лента + хост полосы)',
    );
    assert.match(
      css,
      /\.fp-host\.fp-overlay > \.fp-panel \{[^}]*position: absolute;[^}]*top: 0;[^}]*bottom: 0;[^}]*left: 0;[^}]*width: var\(--fp-panel-size, 300px\);/s,
      'панель overlay лежит абсолютом от верха до низа вида и не сжимает содержимое',
    );
    assert.match(
      css,
      /\.fp-host\.fp-overlay > \.fp-splitter \{[^}]*position: absolute;[^}]*top: 0;[^}]*bottom: 0;[^}]*left: calc\(var\(--fp-panel-size, 300px\) - 2px\);/s,
      'шов панели в overlay-режиме тянется по её краю до низа вида',
    );
    const timelapse = readText(resolve(RENDERER, 'screens', 'timelapse', 'timelapse.ts'));
    assert.match(timelapse, /overlay: true,/, 'таймлапс включает overlay-режим каркаса');
  });

  it('волна 24: в узком окне overlay-панель зажата шириной вида, шов остаётся доступен', () => {
    assert.equal(clampOverlayPanelWidth(null, 1400), 300, 'широкое полотно — фолбэк CSS 300px');
    assert.equal(clampOverlayPanelWidth(340, 1400), 340, 'сохранённая ширина на широком полотне сохраняется');
    assert.equal(clampOverlayPanelWidth(null, 286), 286, 'узкий вид (окно 626px): 300px зажаты до ширины вида');
    assert.equal(clampOverlayPanelWidth(340, 286), 286, 'сохранённая ширина тоже зажимается видом');
    assert.equal(clampOverlayPanelWidth(null, 0), 300, 'неизмеренное полотно (0) не зажимает');
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /const width = clampOverlayPanelWidth\(size, container\.clientWidth\);/,
      'каркас зажимает ширину overlay-панели фактической шириной контейнера на каждом apply()',
    );
    const narrowWidth = clampOverlayPanelWidth(null, 286);
    assert.ok(
      narrowWidth <= 286 && narrowWidth - 2 < 286 && narrowWidth > 2,
      'шов (left = ширина − 2px) остаётся внутри вида — ресайз доступен',
    );
  });
});

describe('свёртываемость групп как в эталоне «Структур» (задача 2ebe4206)', () => {
  it('«Дневник»: сворачиваемых групп панели нет — период стал строкой дерева', () => {
    // Задача 608ecb79 (ADR fc23f9c1): спец-секция «Период» растворена в строку
    // «Время записи» единого редактора — своего состояния сворачивания у
    // панели не осталось.
    const src = readText(resolve(RENDERER, 'screens', 'chronicle', 'filter-panel.ts'));
    assert.match(src, /buildFilterEditor\(\{/, 'панель собирается общей фабрикой');
    assert.ok(!src.includes('periodCollapsed'), 'своего состояния сворачивания периода нет');
  });

  it('«События»: сворачиваемых групп панели нет — секции стали строками дерева', () => {
    // Пересборка ленты на единый редактор (задача 16899243, ADR fc23f9c1):
    // период, пользователь и оба словаря — строки дерева профиля «события»,
    // своего состояния сворачивания у панели не осталось.
    const src = readText(ACTIVITY_TS);
    assert.match(src, /buildFilterEditor\(\{/, 'панель собирается общей фабрикой');
    for (const varName of ['periodCollapsed', 'authorCollapsed', 'entitiesCollapsed', 'actionsCollapsed'] as const) {
      assert.ok(!src.includes(varName), `своего состояния сворачивания «${varName}» нет`);
    }
    assert.ok(!src.includes('buildPillGroupSection'), 'словарей-пилюль у ленты больше нет');
  });

  it('каркас формы умеет сворачивать группу-словарь (параметр сборки)', () => {
    const src = readText(resolve(RENDERER, 'lib', 'filter-form.ts'));
    assert.match(
      src,
      /collapse\?: \{ get: \(\) => boolean; set: \(value: boolean\) => void \};/,
      'у секции-словаря есть параметр сворачивания',
    );
    const pill = /export function buildPillGroupSection[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    assert.match(pill, /collapsible: true/, 'с переданным состоянием группа сворачивается');
  });
});

describe('однообразие: три экрана на одном каркасе (задача 2ebe4206)', () => {
  it('каждый экран монтирует общий каркас со своим ключом состояния', () => {
    const cases: Array<[string, RegExp]> = [
      [STRUCTURES_TS, /stateKey: UI_STATE_KEY\.STRUCTURES_FILTER_PANEL/],
      [CHRONICLE_TS, /stateKey: UI_STATE_KEY\.CHRONICLE_FILTER_PANEL/],
      [ACTIVITY_TS, /stateKey: UI_STATE_KEY\.ACTIVITY_FILTER_PANEL/],
      [
        resolve(RENDERER, 'screens', 'timelapse', 'timelapse.ts'),
        /stateKey: UI_STATE_KEY\.TIMELAPSE_FILTER_PANEL/,
      ],
    ];
    for (const [path, anchor] of cases) {
      const src = readText(path);
      assert.match(src, /mountFilterPanelFrame\(\{/, 'экран монтирует общий каркас панели');
      assert.match(src, anchor, 'ключ локального состояния панели — свой у каждого экрана');
    }
  });

  it('своих сплиттеров панели и своих CSS-переменных ширины у экранов больше нет', () => {
    for (const path of [STRUCTURES_TS, CHRONICLE_TS, ACTIVITY_TS]) {
      const src = readText(path);
      assert.ok(
        !src.includes('wirePanelSplitter'),
        'свой сплиттер панели заменён общим каркасом',
      );
    }
    const css = readText(STYLES_CSS);
    assert.ok(
      !css.includes('--st-filter-w'),
      'переменная ширины панели «Структур» больше не используется',
    );
    assert.ok(
      !css.includes('--act-filter-w'),
      'переменная ширины панели «Событий» больше не используется',
    );
  });
});

describe('контракт рукоятки: toggle() и isHidden() (задача 16df318c)', () => {
  it('интерфейс объявляет toggle() и isHidden()', () => {
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /toggle\(\): void;/,
      'toggle() в контракте — для глобального действия экрана',
    );
    assert.match(
      frame,
      /isHidden\(\): boolean;/,
      'isHidden() в контракте — экран опрашивает скрытость',
    );
  });

  it('toggle() переключает через общий setHidden, isHidden() читает состояние', () => {
    const frame = readText(FRAME_TS);
    assert.match(
      frame,
      /toggle: \(\) => \{\s*setHidden\(!state\.hidden\);\s*\}/,
      'toggle() — обратное текущему состоянию, не своя копия логики',
    );
    assert.match(frame, /isHidden: \(\) => state\.hidden/, 'isHidden() сразу отражает toggle()');
    assert.match(frame, /setHidden,/, 'рукоятка отдаёт общий setHidden');
  });
});
