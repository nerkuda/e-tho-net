/**
 * Метрика стрелок ПАНЕЛЬНОГО уровня (требование 53f3b026, правка 2026-11-28,
 * ошибка bfe89e22): продвижение — зазор КРАЁВ вдоль оси шага, кандидат обязан
 * лежать в полуплоскости шага, при близком зазоре решает боковое смещение.
 *
 * Регресс карточки: из закреплённого справа редактора ← выбирал строку поиска
 * (его центр ближе к центру редактора), а не широкий плекс. Метрика центров
 * (`pickSpatialTarget`) остаётся нетронутой — её используют карта и «Полки».
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  SPATIAL_EDGE_TOLERANCE_PX,
  pickSpatialTarget,
  pickSpatialTargetByEdges,
  type NavBox,
} from '../src/renderer/lib/ui/nav-core.js';

interface Box extends NavBox {
  id: string;
}

function box(id: string, x: number, y: number, w: number, h: number): Box {
  return { id, x, y, w, h };
}

const idOf = (b: Box): string => b.id;

function pick(items: readonly Box[], current: Box, dx: -1 | 0 | 1, dy: -1 | 0 | 1): string | null {
  return pickSpatialTargetByEdges(items, current, dx, dy, idOf, current.id)?.id ?? null;
}

describe('панельная метрика: зазор краёв вместо центров', () => {
  it('регресс bfe89e22: широкая панель вплотную слева побеждает узкую строку с более близким центром', () => {
    // Закреплённый справа редактор, широкий плекс вплотную слева (перекрытие по
    // вертикали) и узкая строка НАД плексом: её центр ближе к центру редактора,
    // хотя она в стороне не находится.
    const editor = box('editor', 1000, 40, 400, 760);
    const plex = box('plex', 0, 70, 1000, 730);
    const search = box('search', 700, 40, 250, 30);
    const current = pickSpatialTarget([plex, search], editor, -1, 0, idOf, editor.id, {
      lateral: 'overlap',
    });
    assert.equal(current?.id, 'search', 'старая метрика центров выбирала строку поиска');

    assert.equal(
      pick([plex, search], editor, -1, 0),
      'plex',
      'новая метрика: вплотную слева важнее близкого центра строки сверху',
    );
  });

  it('регресс bfe89e22 на живой раскладке «Основного»: строка поиска во всю ширину не «слева» от редактора', () => {
    // Прямоугольники из ui-probe живой пробы (2026-11-28, 1264×729):
    // toolbar 0,38 1264×46; search 0,84 1264×43; canvas 0,127 924×602;
    // editor 924,127 340×602.
    const toolbar = box('workspace.toolbar', 0, 38, 1264, 46);
    const search = box('workspace.search', 0, 84, 1264, 43);
    const canvas = box('workspace.canvas', 0, 127, 924, 602);
    const editor = box('workspace.editor', 924, 127, 340, 602);
    const panels = [toolbar, search, canvas, editor];

    const byCenters = pickSpatialTarget(panels, editor, -1, 0, idOf, editor.id, {
      lateral: 'overlap',
    });
    assert.equal(byCenters?.id, 'workspace.search', 'наблюдаемый дефект: рамка уходила в поиск');

    assert.equal(pick(panels, editor, -1, 0), 'workspace.canvas', 'из редактора ← ведёт в плекс');
    // И вверх/вниз раскладка остаётся осмысленной.
    assert.equal(pick(panels, editor, 0, -1), 'workspace.search', 'над редактором — строка поиска');
    assert.equal(pick(panels, search, 0, -1), 'workspace.toolbar');
    assert.equal(pick(panels, canvas, 1, 0), 'workspace.editor', 'справа от плекса — редактор');
    assert.equal(pick(panels, search, -1, 0), null, 'слева от строки поиска ничего нет');
  });

  it('полуплоскость шага: панель, тянущаяся над текущей, кандидатом в сторону не является', () => {
    const current = box('cur', 500, 200, 300, 300);
    // Строка во всю ширину НАД текущей: перекрывает проекцию по горизонтали.
    const rowAbove = box('row', 0, 150, 1200, 50);
    const left = box('left', 0, 200, 500, 300);
    assert.equal(pick([rowAbove, left], current, -1, 0), 'left');
    assert.equal(pick([rowAbove], current, -1, 0), null, 'назад по X — ничего');
    assert.equal(pick([rowAbove], current, 0, -1), 'row', 'вверх — это она');
  });

  it('боковое смещение решает при близком краевом зазоре: панель на одной линии', () => {
    const current = box('cur', 0, 300, 200, 100);
    const aligned = box('aligned', 400, 300, 200, 100); // зазор 200, смещение 0
    const offset = box('offset', 400, 0, 200, 100); // зазор 200, смещение 200
    assert.equal(pick([offset, aligned], current, 1, 0), 'aligned');
  });

  it('допуск: зазор на 1 px меньше не перебивает панель на одной линии', () => {
    const current = box('cur', 0, 300, 200, 100);
    const aligned = box('aligned', 400, 300, 200, 100); // зазор 200
    const closerButOffset = box('closer', 399, 0, 200, 100); // зазор 199, смещение 200
    assert.equal(
      pick([closerButOffset, aligned], current, 1, 0),
      'aligned',
      'разница в допуск — решает боковое смещение',
    );
    // Разница больше допуска — побеждает более близкий по курсу.
    const muchCloser = box('much-closer', 350, 0, 200, 100); // зазор 150
    assert.equal(pick([muchCloser, aligned], current, 1, 0), 'much-closer');
  });

  it('равный зазор и равное смещение — побеждает порядок объявления', () => {
    const current = box('cur', 0, 0, 100, 100);
    const first = box('first', 200, 0, 100, 100);
    const second = box('second', 200, 0, 100, 100);
    assert.equal(pick([first, second], current, 1, 0), 'first');
    assert.equal(pick([second, first], current, 1, 0), 'second');
  });

  it('допуск близкого зазора: разница в 1 px не перебивает боковое смещение', () => {
    const current = box('cur', 0, 0, 100, 100);
    const nearOffset = box('near', 200 + SPATIAL_EDGE_TOLERANCE_PX, 150, 100, 100);
    const aligned = box('aligned', 200 + SPATIAL_EDGE_TOLERANCE_PX * 2, 0, 100, 100);
    assert.equal(
      pick([nearOffset, aligned], current, 1, 0),
      'aligned',
      'зазор отличается на допуск — решает смещение',
    );
  });

  it('два этажа и колонки: вертикальный шаг по зазору краёв', () => {
    const top = box('top', 0, 0, 100, 100);
    const middle = box('middle', 0, 100, 100, 100);
    const bottom = box('bottom', 0, 300, 100, 100);
    const side = box('side', 300, 320, 100, 100);
    assert.equal(pick([bottom, side], middle, 0, 1), 'bottom', 'прямо под — важнее диагональной');
    assert.equal(pick([top, bottom], middle, 0, 1), 'bottom');
    assert.equal(pick([top, middle], bottom, 0, -1), 'middle');
  });

  it('регресс 326617e8: строка поиска внутри холста — из редактора ← ведёт в холст', () => {
    // Раскладка «Основного» после ADR d5430278 (задача 4c1d1fa6): строка
    // поиска физически вложена в контейнер холста и совпадает с ним правым
    // краем, поэтому краевой и боковой зазоры у обоих кандидатов равны нулю.
    const toolbar = box('workspace.toolbar', 0, 38, 1268, 46);
    const search = box('workspace.search', 0, 84, 928, 43);
    const canvas = box('workspace.canvas', 0, 84, 928, 650);
    const editor = box('workspace.editor', 928, 84, 340, 650);
    const panels = [toolbar, search, canvas, editor];

    assert.equal(
      pick(panels, editor, -1, 0),
      'workspace.canvas',
      '← из редактора ведёт в плекс: центр холста на одной линии с редактором, а строка у его края',
    );
    assert.equal(
      pick(panels, toolbar, 0, 1),
      'workspace.search',
      '↓ из переключателей — строка поиска: центры равноудалены, решает порядок объявления',
    );
    assert.equal(pick(panels, canvas, 0, -1), 'workspace.toolbar');
  });

  it('регресс 326617e8 с панелью выделения: строка поиска сдвинута вправо, порядок стрелок прежний', () => {
    // Плавающая панель выделения сдвигает содержимое холста (`--canvas-free-left`):
    // строка поиска 210,84 718×43, холст по-прежнему 0,84 928×650. ↓ из
    // переключателей обязан остаться на строке поиска (её центр на одной линии
    // с переключателями), а ← из редактора — на холсте.
    const toolbar = box('workspace.toolbar', 0, 38, 1268, 46);
    const selection = box('workspace.selection', 0, 84, 210, 650);
    const search = box('workspace.search', 210, 84, 718, 42.7);
    const canvas = box('workspace.canvas', 0, 84, 928, 650);
    const editor = box('workspace.editor', 928, 84, 340, 650);
    const panels = [toolbar, search, selection, canvas, editor];

    assert.equal(pick(panels, editor, -1, 0), 'workspace.canvas', '← из редактора — плекс');
    assert.equal(pick(panels, toolbar, 0, 1), 'workspace.search', '↓ из переключателей — поиск');
    assert.equal(pick(panels, canvas, 0, -1), 'workspace.toolbar', '↑ из холста — переключатели');
  });

  it('пустое направление возвращает null (нажатие гасится)', () => {
    const only = box('only', 0, 0, 100, 100);
    assert.equal(pick([only], only, -1, 0), null);
    assert.equal(pick([], only, 1, 0), null);
  });
});
