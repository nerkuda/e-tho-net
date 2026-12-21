/**
 * Поведение общего ядра клавиатурной навигации и компонента списка `lib/ui`
 * (ADR «Списки и таблицы: два компонента над общим ядром навигации» fadf99e0,
 * требование 93115633, задача 7893e429).
 *
 * Проверяем то, за что отвечает ядро и что раньше дублировалось по модулям:
 *   • чистая математика навигации — стрелки, границы, Home/End, PgUp/PgDn,
 *     поведение без текущей строки;
 *   • компонент списка на подставном адаптере — ход по видимой
 *     последовательности (группа → её элементы), Home/End, Ctrl+↑/↓
 *     сворачивание/разворачивание группы, ←/→ шаг по ряду в сеточном списке,
 *     Enter-активация, отсечка полей ввода, сохранение выделения по ключу
 *     после перерисовки.
 *
 * jsdom в проекте нет — общий DOM-шим (`./dom-shim.js`), как в
 * `publications-library-nav.test.ts`.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import * as keymap from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';
import {
  isEditingTarget,
  listTargetIndex,
  nextNavIndex,
  pickSpatialTarget,
  resolveNavAction,
  shouldDrawCurrentFrame,
} from '../src/renderer/lib/ui/nav-core.js';
import {
  createListNav,
  type ListNavAdapter,
  type ListNavHandle,
} from '../src/renderer/lib/ui/list.js';
import {
  activateNavAt,
  navRovingAt,
  restoreNavRoving,
} from '../src/renderer/lib/ui/nav-activation.js';
import { bindSearchNav, SEARCH_NAV_KEYS } from '../src/renderer/lib/ui/search-nav.js';
import { tabStopOutside } from '../src/renderer/lib/ui/tab-order.js';

// Клавиатура списка идёт через диспетчер контекстов: стек между тестами чист.
beforeEach(() => keymap.keymapInternals.reset());

// ---------------------------------------------------------------------------
// Чистое ядро
// ---------------------------------------------------------------------------

describe('nav-core: чистая математика навигации', () => {
  it('resolveNavAction: карта клавиш едина для таблиц и списков', () => {
    assert.equal(resolveNavAction('ArrowUp'), 'up');
    assert.equal(resolveNavAction('ArrowDown'), 'down');
    assert.equal(resolveNavAction('Home'), 'home');
    assert.equal(resolveNavAction('End'), 'end');
    assert.equal(resolveNavAction('ArrowLeft'), 'left', '← — шаг влево по ряду');
    assert.equal(resolveNavAction('ArrowRight'), 'right', '→ — шаг вправо по ряду');
    assert.equal(resolveNavAction('Enter'), 'activate');
    assert.equal(resolveNavAction('Tab'), null, 'Tab ядром не перехватывается (режим полей)');
    assert.equal(resolveNavAction('Escape'), null);
    // Свёрнутость узла — только Ctrl-сочетания (решение пользователя 2026-10-25):
    // прежняя роль ←/→ ушла к Ctrl+↑/↓, ←/→ свободны для хода по колонкам.
    assert.equal(resolveNavAction('ArrowUp', { ctrlKey: true }), 'collapse');
    assert.equal(resolveNavAction('ArrowDown', { ctrlKey: true }), 'expand');
    assert.equal(resolveNavAction('ArrowUp', { altKey: true }), 'moveUp', 'Alt-перенос не задет');
    assert.equal(resolveNavAction('ArrowDown', { altKey: true }), 'moveDown');
    assert.equal(resolveNavAction('ArrowLeft', { ctrlKey: true }), 'left', 'Ctrl не меняет ←');
    assert.equal(resolveNavAction('ArrowUp', { ctrlKey: true, shiftKey: true }), 'collapse');
    assert.equal(
      resolveNavAction('ArrowUp', { altKey: true, ctrlKey: true }),
      'moveUp',
      'Alt приоритетнее',
    );
  });

  it('nextNavIndex: стрелки, границы, Home/End, PgUp/PgDn, без текущей строки', () => {
    assert.equal(nextNavIndex('down', 1, 5), 2);
    assert.equal(nextNavIndex('up', 1, 5), 0);
    assert.equal(nextNavIndex('down', 4, 5), 4, 'не выходим за конец');
    assert.equal(nextNavIndex('up', 0, 5), 0, 'не выходим за начало');
    assert.equal(nextNavIndex('home', 3, 5), 0);
    assert.equal(nextNavIndex('end', 0, 5), 4);
    assert.equal(nextNavIndex('pageDown', 0, 100, { pageStep: 10 }), 10);
    assert.equal(nextNavIndex('pageUp', 15, 100, { pageStep: 10 }), 5);
    assert.equal(nextNavIndex('down', -1, 5), 0, 'без выделения — первая');
    assert.equal(nextNavIndex('end', -1, 5), 4, 'без выделения End — последняя');
    assert.equal(
      nextNavIndex('pageDown', -1, 100, { pageStep: 10 }),
      9,
      'без выделения PgDn — первая страница',
    );

    // Правило списков: без выделения up встаёт на последнюю.
    assert.equal(
      nextNavIndex('up', -1, 5, { emptyTarget: 'direction' }),
      4,
      'список: ↑ без выделения — последняя',
    );
    assert.equal(nextNavIndex('down', -1, 5, { emptyTarget: 'direction' }), 0);

    assert.equal(nextNavIndex('down', 0, 0), -1, 'пусто — цели нет');
    // Последовательная навигация ←/→ индекса не двигает: колонки решает
    // геометрия в компоненте, ядро лишь распознаёт действие.
    assert.equal(nextNavIndex('left', 2, 5), 2);
    assert.equal(nextNavIndex('right', 2, 5), 2);
    assert.equal(nextNavIndex('collapse', 2, 5), 2);
    assert.equal(nextNavIndex('expand', 2, 5), 2);
  });

  it('listTargetIndex: границы списка — без заворота', () => {
    assert.equal(listTargetIndex(-1, 3, 1), 0, 'вниз без выделения — первая');
    assert.equal(listTargetIndex(-1, 3, -1), 2, 'вверх без выделения — последняя');
    assert.equal(listTargetIndex(0, 3, -1), -1, 'у верха дальше вверх — нет движения');
    assert.equal(listTargetIndex(2, 3, 1), -1, 'у низа дальше вниз — нет движения');
    assert.equal(listTargetIndex(1, 3, 1), 2);
    assert.equal(listTargetIndex(0, 0, 1), -1);
  });

  it('isEditingTarget: поля ввода отсекаются от навигации', () => {
    assert.equal(isEditingTarget(new ShimElement('input')), true);
    assert.equal(isEditingTarget(new ShimElement('textarea')), true);
    assert.equal(isEditingTarget(new ShimElement('div')), false);
    assert.equal(isEditingTarget(null), false);
    const editable = new ShimElement('div');
    editable.setAttribute('contenteditable', 'true');
    assert.equal(isEditingTarget(editable), true);
  });
});

// ---------------------------------------------------------------------------
// Пространственная (2D) навигация — общая для карты и сеточных списков
// (задача 432ab7ba п.2) и двухрамочная семантика (ADR e6d48e09)
// ---------------------------------------------------------------------------

describe('nav-core: пространственная навигация', () => {
  interface Box {
    key: string;
    x: number;
    y: number;
    w: number;
    h: number;
  }
  const box = (key: string, x: number, y: number, w = 100, h = 60): Box => ({ key, x, y, w, h });
  const pick = (items: Box[], cur: Box, dx: -1 | 0 | 1, dy: -1 | 0 | 1): Box | null =>
    pickSpatialTarget(items, cur, dx, dy, (item) => item.key, cur.key);

  it('матрица переходов «2 столбца × 2 строки»: ←/→ по строке, ↑/↓ по столбцу', () => {
    const a1 = box('a1', 105, 30);
    const a2 = box('a2', 305, 30);
    const b1 = box('b1', 105, 100);
    const b2 = box('b2', 305, 100);
    const items = [a1, a2, b1, b2];
    assert.equal(pick(items, a1, 1, 0)?.key, 'a2', '→ вправо по ряду');
    assert.equal(pick(items, a2, -1, 0)?.key, 'a1', '← влево по ряду');
    assert.equal(pick(items, a2, 0, 1)?.key, 'b2', '↓ по столбцу');
    assert.equal(pick(items, b1, 0, -1)?.key, 'a1', '↑ по столбцу');
    assert.equal(pick(items, b2, 1, 0), null, 'в крайнем ряду → вправо цели нет');
    assert.equal(pick(items, a1, 0, -1), null, 'из верхнего ряда ↑ цели нет');
  });

  it('sameRowOnly: ←/→ только к соседу своего ряда (крайние колонки, неполный ряд)', () => {
    // Сетка 3 колонки × 3 ряда; последний ряд неполный (одна карточка c1).
    //           a1(0) a2(105) a3(210)
    //           b1(0) b2(105) b3(210)
    //           c1(0)
    const a1 = box('a1', 0, 0);
    const a2 = box('a2', 105, 0);
    const a3 = box('a3', 210, 0);
    const b1 = box('b1', 0, 70);
    const b2 = box('b2', 105, 70);
    const b3 = box('b3', 210, 70);
    const c1 = box('c1', 0, 140);
    const items = [a1, a2, a3, b1, b2, b3, c1];
    const rowPick = (cur: Box, dx: -1 | 0 | 1): Box | null =>
      pickSpatialTarget(items, cur, dx, 0, (item) => item.key, cur.key, {
        lateral: 'overlap',
        sameRowOnly: true,
      });
    // Сосед есть — шаг к нему.
    assert.equal(rowPick(a1, 1)?.key, 'a2');
    assert.equal(rowPick(a2, 1)?.key, 'a3');
    assert.equal(rowPick(a2, -1)?.key, 'a1');
    assert.equal(rowPick(b3, -1)?.key, 'b2');
    // Крайняя правая/левая колонка — соседа нет.
    assert.equal(rowPick(a3, 1), null, 'правая колонка: → цели нет');
    assert.equal(rowPick(a1, -1), null, 'левая колонка: ← цели нет');
    // Неполный последний ряд: справа пусто. Без ограничения ряда карта нашла бы
    // «справа-сверху» (a2/b2) и прыгнула через ряд — соседом это не является.
    assert.equal(rowPick(c1, 1), null, 'неполный ряд: → цели нет (не прыгаем в верхний ряд)');
    assert.equal(
      pickSpatialTarget(items, c1, 1, 0, (item) => item.key, c1.key, { lateral: 'overlap' })?.key,
      'b2',
      'контроль: без sameRowOnly карта (и прежнее поведение) берёт справа-сверху',
    );
    // Один столбец: ←/→ целей нет ни у одной строки.
    const column = [box('s1', 0, 0, 400, 20), box('s2', 0, 30, 400, 60)];
    assert.equal(
      pickSpatialTarget(column, column[0]!, 1, 0, (item) => item.key, 's1', {
        lateral: 'overlap',
        sameRowOnly: true,
      }),
      null,
      'один столбец: → не перехватывается',
    );
  });

  it('боковой штраф: сущность на одной оси выигрывает у ближе по «вперёд»', () => {
    const cur = box('cur', 200, 200);
    const axis = box('axis', 210, 300);
    const diag = box('diag', 320, 280);
    assert.equal(pick([axis, diag], cur, 0, 1)?.key, 'axis');
  });

  it('текущая сущность сама целью не становится', () => {
    const cur = box('cur', 200, 200);
    assert.equal(pick([box('cur', 200, 200)], cur, 0, 1), null);
  });

  it('shouldDrawCurrentFrame: пунктир не рисуется на открытом в редакторе', () => {
    assert.equal(shouldDrawCurrentFrame('t1', null), true, 'нет открытого — пунктир есть');
    assert.equal(shouldDrawCurrentFrame('t1', 't2'), true, 'текущий ≠ открытый — обе рамки');
    assert.equal(shouldDrawCurrentFrame('t1', 't1'), false, 'текущий = открытый — только сплошная');
    assert.equal(shouldDrawCurrentFrame(null, 't1'), false, 'нет текущего — пунктира нет');
  });

  it('lateral «overlap»: заголовок во всю ширину выигрывает вертикаль у книжки своей колонки', () => {
    // Заголовок следующей группы (во всю ширину) прямо под текущей книжкой;
    // книжка той же колонки — чуть дальше. Центровая метрика берёт книжку
    // (бокового смещения нет), перекрытийная — заголовок (интервалы пересеклись).
    const header = box('header', 0, 100, 400, 20);
    const sameColBook = box('book', 305, 140, 100, 60);
    const cur = box('cur', 305, 30, 100, 60);
    assert.equal(
      pick(itemsWith(header, sameColBook), cur, 0, 1)?.key,
      'book',
      'по умолчанию (центры) — ближайшая книжка колонки',
    );
    assert.equal(
      pickSpatialTarget(itemsWith(header, sameColBook), cur, 0, 1, (i) => i.key, cur.key, {
        lateral: 'overlap',
      })?.key,
      'header',
      'по перекрытию — заголовок группы (e80da89f п.1)',
    );
  });
});

/** Хелпер: список боксов для точечной проверки метрики. */
function itemsWith(
  ...boxes: Array<{ key: string; x: number; y: number; w: number; h: number }>
): Array<{
  key: string;
  x: number;
  y: number;
  w: number;
  h: number;
}> {
  return boxes;
}

// ---------------------------------------------------------------------------
// Компонент списка на подставном адаптере
// ---------------------------------------------------------------------------

interface GroupedEntry {
  kind: 'group' | 'item';
  key: string;
}

/** Список из групп с элементами: DOM-контракт `.grp[data-group]` + `.it[data-item]`. */
function buildList(
  spec: Array<{ group: string; items: string[]; collapsed?: boolean }>,
): ShimElement {
  const root = new ShimElement('div', 'list-root');
  for (const group of spec) {
    const section = new ShimElement('div', 'grp');
    section.setAttribute('data-group', group.group);
    if (group.collapsed === true) section.classList.add('is-collapsed');
    section.append(new ShimElement('button', 'grp-head'));
    for (const item of group.items) {
      const node = new ShimElement('div', 'it');
      node.setAttribute('data-item', item);
      section.append(node);
    }
    root.append(section);
  }
  return root;
}

interface NavSpy {
  collapses: Array<{ key: string; collapsed: boolean }>;
  activations: string[];
}

function mount(root: ShimElement): { nav: ListNavHandle<GroupedEntry>; spy: NavSpy } {
  const spy: NavSpy = { collapses: [], activations: [] };
  const sections = (): ShimElement[] => root.querySelectorAll('.grp');
  const groupKey = (section: ShimElement): string => section.getAttribute('data-group') ?? '';
  const entries = (): GroupedEntry[] => {
    const out: GroupedEntry[] = [];
    for (const section of sections()) {
      out.push({ kind: 'group', key: groupKey(section) });
      if (section.classList.contains('is-collapsed')) continue;
      for (const node of section.querySelectorAll('.it')) {
        out.push({ kind: 'item', key: node.getAttribute('data-item') ?? '' });
      }
    }
    return out;
  };
  const elementOf = (entry: GroupedEntry): HTMLElement | null => {
    if (entry.kind === 'group') {
      const section = sections().find((s) => groupKey(s) === entry.key);
      return (section?.querySelector('.grp-head') as unknown as HTMLElement) ?? null;
    }
    for (const section of sections()) {
      const found = section
        .querySelectorAll('.it')
        .find((n) => n.getAttribute('data-item') === entry.key);
      if (found !== undefined) return found as unknown as HTMLElement;
    }
    return null;
  };
  const adapter: ListNavAdapter<GroupedEntry> = {
    entries,
    tokenOf: (entry) => `${entry.kind}\u0000${entry.key}`,
    elementOf,
    applyHighlight: (entry) => {
      for (const el of root.querySelectorAll('.current')) el.classList.remove('current');
      if (entry !== null) elementOf(entry)?.classList.add('current');
    },
    onCollapse: (entry, collapsed) => {
      // Лист (элемент группы) свёрнутости не имеет — событие не перехватываем.
      if (entry.kind !== 'group') return false;
      spy.collapses.push({ key: entry.key, collapsed });
      return true;
    },
    onActivate: (entry) => spy.activations.push(`${entry.kind}:${entry.key}`),
  };
  const nav = createListNav<GroupedEntry>(root as unknown as HTMLElement, adapter);
  return { nav, spy };
}

function press(root: ShimElement, key: string, target?: ShimElement): void {
  // Фокус внутри списка кладёт его контекст на вершину стека диспетчера.
  root.emit('focusin', {});
  keymap.dispatchKeyEvent({
    key,
    target: target ?? root,
    preventDefault: (): void => undefined,
  } as unknown as KeyboardEvent);
  root.emit('focusout', {});
}

/** Нажатие с явными модификаторами (задача fd3d84f4, волна 1). */
function pressMods(root: ShimElement, key: string, mods: Record<string, boolean>): void {
  root.emit('focusin', {});
  keymap.dispatchKeyEvent({
    key,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    ...mods,
    target: root,
    preventDefault: (): void => undefined,
  } as unknown as KeyboardEvent);
  root.emit('focusout', {});
}

/** Нажатие пробела: реальное событие несёт `code: 'Space'` (по нему и
 *  разрешается сочетание, раскладка не влияет). */
function pressSpace(root: ShimElement, target?: ShimElement): void {
  root.emit('focusin', {});
  keymap.dispatchKeyEvent({
    key: ' ',
    code: 'Space',
    target: target ?? root,
    preventDefault: (): void => undefined,
  } as unknown as KeyboardEvent);
  root.emit('focusout', {});
}

function currentKey(root: ShimElement): string | null {
  const el = root.querySelectorAll('.current')[0];
  return el === undefined
    ? null
    : (el.getAttribute('data-item') ?? el.parent?.getAttribute('data-group') ?? null);
}

describe('lib/ui/list: навигация компонента списка', () => {
  it('↓ идёт группа → её элементы → следующая группа; границы не заворачивают', () => {
    const root = buildList([
      { group: 'g1', items: ['a', 'b'] },
      { group: 'g2', items: ['c'] },
    ]);
    const { nav } = mount(root);
    press(root, 'ArrowDown');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    press(root, 'ArrowDown');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a' });
    press(root, 'ArrowDown');
    press(root, 'ArrowDown');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g2' });
    press(root, 'ArrowUp');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'b' });
    // Граница: дальше вверх от первой сущности ничего не меняется.
    press(root, 'Home');
    press(root, 'ArrowUp');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    nav.destroy();
  });

  it('элементы свёрнутой группы пропускаются', () => {
    const root = buildList([
      { group: 'g1', items: ['a', 'b'], collapsed: true },
      { group: 'g2', items: ['c'] },
    ]);
    const { nav } = mount(root);
    press(root, 'ArrowDown');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    press(root, 'ArrowDown');
    assert.deepEqual(
      nav.current(),
      { kind: 'group', key: 'g2' },
      'элементы свёрнутой группы пропущены',
    );
    nav.destroy();
  });

  it('Home/End — к границам видимого списка', () => {
    const root = buildList([
      { group: 'g1', items: ['a'] },
      { group: 'g2', items: ['b'] },
    ]);
    const { nav } = mount(root);
    press(root, 'End');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'b' });
    press(root, 'Home');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    nav.destroy();
  });

  it('PgUp/PgDn — перелистывание на страницу, границы не заворачиваются', () => {
    // Шаг страницы — правило ядра (`nextNavIndex`, умолчание 10), как у таблицы.
    const items = Array.from({ length: 25 }, (_, i) => `i${String(i + 1).padStart(2, '0')}`);
    const root = buildList([{ group: 'g1', items }]);
    const { nav } = mount(root);
    // Без выделения PgDn встаёт на конец первой страницы (index 9: группа + 8).
    assert.equal(nav.handleKey('PageDown'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i09' });
    assert.equal(nav.handleKey('PageDown'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i19' });
    assert.equal(nav.handleKey('PageUp'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i09' });
    assert.equal(nav.handleKey('End'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i25' });
    assert.equal(nav.handleKey('Home'), true);
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    // Нажатие на самом списке идёт теми же привязками контекста.
    press(root, 'End');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i25' });
    press(root, 'PageUp');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'i15' });
    nav.destroy();
  });

  it('Ctrl+↑/↓ сворачивают/разворачивают текущую группу; на листе — не перехватываются', () => {
    const root = buildList([{ group: 'g1', items: ['a'] }]);
    const { nav, spy } = mount(root);
    press(root, 'ArrowDown');
    pressMods(root, 'ArrowUp', { ctrlKey: true });
    pressMods(root, 'ArrowDown', { ctrlKey: true });
    assert.deepEqual(spy.collapses, [
      { key: 'g1', collapsed: true },
      { key: 'g1', collapsed: false },
    ]);
    // Обычные ←/→ свёрнутость больше не трогают: в одноколоночном списке
    // соседей по ряду нет — событие остаётся необработанным.
    assert.equal(nav.handleKey('ArrowLeft'), false, '← в одной колонке не перехватывается');
    assert.equal(nav.handleKey('ArrowRight'), false, '→ в одной колонке не перехватывается');
    assert.equal(spy.collapses.length, 2, '←/→ свёрнутость не меняют');
    // Лист (элемент группы) свёрнутости не имеет: Ctrl+↑ и Ctrl+↓ — не наши.
    press(root, 'ArrowDown'); // текущая — элемент a
    assert.equal(
      nav.handleKey('ArrowUp', { ctrlKey: true }),
      false,
      'Ctrl+↑ на листе не перехвачен',
    );
    assert.equal(
      nav.handleKey('ArrowDown', { ctrlKey: true }),
      false,
      'Ctrl+↓ на листе не перехвачен',
    );
    assert.equal(spy.collapses.length, 2, 'лист свёрнутость не меняет');
    nav.destroy();
  });

  it('←/→ в сеточном списке: сосед по ряду; крайние колонки и неполный ряд — не перехватываются', () => {
    // Сетка в координатах окна: 3 колонки, последний ряд неполный.
    const cells = new Map<string, ShimElement>();
    const boxes = new Map<string, { x: number; y: number; w: number; h: number }>([
      ['a1', { x: 0, y: 0, w: 100, h: 60 }],
      ['a2', { x: 105, y: 0, w: 100, h: 60 }],
      ['a3', { x: 210, y: 0, w: 100, h: 60 }],
      ['b1', { x: 0, y: 70, w: 100, h: 60 }],
      ['b2', { x: 105, y: 70, w: 100, h: 60 }],
      ['c1', { x: 0, y: 140, w: 100, h: 60 }],
    ]);
    const root = new ShimElement('div', 'grid');
    for (const key of boxes.keys()) {
      const cell = new ShimElement('div', 'cell');
      cell.setAttribute('data-item', key);
      cells.set(key, cell);
      root.append(cell);
    }
    const keys = [...boxes.keys()];
    const nav = createListNav<{ kind: 'item'; key: string }>(root as unknown as HTMLElement, {
      entries: () => keys.map((key) => ({ kind: 'item', key })),
      tokenOf: (entry) => entry.key,
      elementOf: (entry) => (cells.get(entry.key) as unknown as HTMLElement) ?? null,
      applyHighlight: (entry) => {
        for (const el of root.querySelectorAll('.current')) el.classList.remove('current');
        if (entry !== null) cells.get(entry.key)?.classList.add('current');
      },
      boxOf: (entry) => boxes.get(entry.key) ?? null,
      useSpatialNav: () => true,
    });
    const at = (key: string): void => nav.setCurrent({ kind: 'item', key });
    // Без выделения соседа нет — ←/→ не перехватываются (↓/↑ работают как прежде).
    assert.equal(nav.handleKey('ArrowRight'), false, '→ без выделения не перехвачена');
    assert.equal(nav.handleKey('ArrowLeft'), false, '← без выделения не перехвачена');
    assert.equal(nav.current(), null);
    // Соседи по ряду: a1 → a2 → a3 и обратно.
    at('a1');
    assert.equal(nav.handleKey('ArrowRight'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a2' });
    assert.equal(nav.handleKey('ArrowRight'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a3' });
    // Крайняя правая колонка — справа соседа нет, клавиша не наша.
    assert.equal(nav.handleKey('ArrowRight'), false, 'правая колонка: → не перехватывается');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a3' }, 'выделение не сдвинулось');
    assert.equal(nav.handleKey('ArrowLeft'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a2' });
    // Неполный последний ряд: справа пусто (в верхнем ряду «справа-сверху» —
    // не сосед, через ряд не прыгаем), слева тоже пусто.
    at('c1');
    assert.equal(nav.handleKey('ArrowRight'), false, 'неполный ряд: → не перехватывается');
    assert.equal(nav.handleKey('ArrowLeft'), false, 'неполный ряд: ← не перехватывается');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'c1' });
    // В полном ряду ← от первой колонки — цели нет.
    at('b1');
    assert.equal(nav.handleKey('ArrowLeft'), false, 'левая колонка: ← не перехватывается');
    nav.destroy();
  });

  it('Enter активирует текущую сущность; без выделения — ничего', () => {
    const root = buildList([{ group: 'g1', items: ['a'] }]);
    const { nav, spy } = mount(root);
    press(root, 'Enter');
    assert.deepEqual(spy.activations, [], 'без выделения активации нет');
    press(root, 'ArrowDown');
    press(root, 'Enter');
    press(root, 'ArrowDown');
    press(root, 'Enter');
    assert.deepEqual(spy.activations, ['group:g1', 'item:a']);
    nav.destroy();
  });

  it('модификаторный Enter (Ctrl/Shift/Meta) активирует; Alt+Enter — нет, как прежде', () => {
    const root = buildList([{ group: 'g1', items: ['a'] }]);
    const { nav, spy } = mount(root);
    press(root, 'ArrowDown'); // текущая — группа g1
    pressMods(root, 'Enter', { ctrlKey: true });
    pressMods(root, 'Enter', { shiftKey: true });
    pressMods(root, 'Enter', { metaKey: true });
    assert.deepEqual(
      spy.activations,
      ['group:g1', 'group:g1', 'group:g1'],
      'Ctrl/Shift/Meta+Enter активируют текущую сущность (прежний обработчик игнорировал модификаторы)',
    );
    // Прежний `resolveNavAction(key, { altKey })` при Alt даёт null — Alt+Enter не активировал.
    pressMods(root, 'Enter', { altKey: true });
    assert.equal(spy.activations.length, 3, 'Alt+Enter активации не даёт, как и раньше');
    nav.destroy();
  });

  it('Enter на вложенном контроле строки не активирует строку (nested-control)', () => {
    // Кнопка внутри строки (кнопка «Сбросить» редактора сочетаний) владеет
    // Enter сама: список не активирует строку и не гасит событие, чтобы клик
    // кнопки сработал (круг доработки 5d756190, паттерн nested-control).
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    const root = buildList([{ group: 'g1', items: ['a'] }]);
    const row = root
      .querySelectorAll('.it')
      .find((node) => node.getAttribute('data-item') === 'a')!;
    const button = new ShimElement('button', 'row-action');
    row.append(button);
    const { nav, spy } = mount(root);
    press(root, 'ArrowDown'); // текущая — группа
    press(root, 'ArrowDown'); // текущая — строка a
    press(root, 'Enter', button);
    assert.deepEqual(spy.activations, [], 'Enter на кнопке строку не активирует');
    // Enter на самой строке активирует её по-прежнему.
    press(root, 'Enter');
    assert.deepEqual(spy.activations, ['item:a'], 'строке без вложенного фокуса Enter принадлежит');
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    nav.destroy();
  });

  it('в поле ввода стрелки навигацию не двигают', () => {
    const root = buildList([{ group: 'g1', items: ['a'] }]);
    const { nav } = mount(root);
    press(root, 'ArrowDown', new ShimElement('input', 'rename'));
    assert.equal(nav.current(), null);
    nav.destroy();
  });

  it('handleKey: клавиша исполняется без фокуса на списке (мост поля поиска)', () => {
    // Мост `lib/ui/search-nav` передаёт ↑/↓/Enter списку, пока фокус стоит в
    // поле поиска: нажатие синтетическое (target — не поле правки), поэтому
    // отсечка `isEditing` не должна глушить навигацию (ошибка be095da7).
    const root = buildList([{ group: 'g1', items: ['a', 'b'] }]);
    const { nav, spy } = mount(root);
    assert.equal(nav.handleKey('ArrowDown'), true, '↓ обработан');
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' });
    assert.equal(nav.handleKey('ArrowDown'), true);
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a' }, 'выделение дошло до первой строки');
    assert.equal(nav.handleKey('Enter'), true, 'Enter активирует текущую сущность');
    assert.deepEqual(spy.activations, ['item:a']);
    assert.equal(nav.handleKey('Tab'), false, 'клавиши вне правил ядра списку не принадлежат');
    nav.destroy();
  });

  it('выделение переживает перерисовку; пропавшая сущность снимается', () => {
    const root = buildList([{ group: 'g1', items: ['a', 'b'] }]);
    const { nav } = mount(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // item a
    assert.equal(currentKey(root), 'a');

    // Полная перерисовка: узлы заменены новыми, выделения на них нет.
    root.replaceChildren(
      buildList([{ group: 'g1', items: ['a', 'b'] }]).children[0] as ShimElement,
    );
    assert.equal(currentKey(root), null);
    nav.refresh();
    assert.equal(currentKey(root), 'a', 'выделение переприменено по ключу');

    // Сущность исчезла — выделение снимается.
    root.replaceChildren(buildList([{ group: 'g1', items: ['b'] }]).children[0] as ShimElement);
    nav.refresh();
    assert.equal(nav.current(), null);
    nav.destroy();
  });
});

// ---------------------------------------------------------------------------
// Roving-режим и шов F2 (требования 6136196f, 1a4dbd86, задача d4286655)
// ---------------------------------------------------------------------------

/**
 * Строка roving-списка: у неё есть ячейка-стоп `.it-name` (как имя свойства в
 * таблице свойств) и вложенная кнопка `.it-action` (как меню/значение строки).
 * `elementOf` отдаёт всю строку, `targetOf` — только ячейку имени.
 */
interface RovingEntry {
  kind: 'group' | 'item';
  key: string;
}

function buildRovingList(spec: Array<{ group: string; items: string[] }>): ShimElement {
  const root = new ShimElement('div', 'roving-root');
  for (const group of spec) {
    const section = new ShimElement('div', 'grp');
    section.setAttribute('data-group', group.group);
    const head = new ShimElement('button', 'grp-head');
    section.append(head);
    for (const item of group.items) {
      const node = new ShimElement('div', 'it');
      node.setAttribute('data-item', item);
      const name = new ShimElement('span', 'it-name');
      const action = new ShimElement('button', 'it-action');
      node.append(name, action);
      section.append(node);
    }
    root.append(section);
  }
  return root;
}

function mountRoving(root: ShimElement): {
  nav: ListNavHandle<RovingEntry>;
  activations: string[];
} {
  const activations: string[] = [];
  const sections = (): ShimElement[] => root.querySelectorAll('.grp');
  const groupKey = (section: ShimElement): string => section.getAttribute('data-group') ?? '';
  const entries = (): RovingEntry[] => {
    const out: RovingEntry[] = [];
    for (const section of sections()) {
      out.push({ kind: 'group', key: groupKey(section) });
      for (const node of section.querySelectorAll('.it')) {
        out.push({ kind: 'item', key: node.getAttribute('data-item') ?? '' });
      }
    }
    return out;
  };
  const elementOf = (entry: RovingEntry): HTMLElement | null => {
    if (entry.kind === 'group') {
      const section = sections().find((s) => groupKey(s) === entry.key);
      return (section?.querySelector('.grp-head') as unknown as HTMLElement) ?? null;
    }
    for (const section of sections()) {
      const found = section
        .querySelectorAll('.it')
        .find((n) => n.getAttribute('data-item') === entry.key);
      if (found !== undefined) return found as unknown as HTMLElement;
    }
    return null;
  };
  const targetOf = (entry: RovingEntry): HTMLElement | null => {
    if (entry.kind === 'group') return elementOf(entry);
    const row = elementOf(entry) as unknown as ShimElement | null;
    return (row?.querySelector('.it-name') as unknown as HTMLElement) ?? null;
  };
  const nav = createListNav<RovingEntry>(root as unknown as HTMLElement, {
    entries,
    tokenOf: (entry) => `${entry.kind}\u0000${entry.key}`,
    elementOf,
    targetOf,
    applyHighlight: () => undefined,
    onActivate: (entry) => activations.push(`${entry.kind}:${entry.key}`),
  });
  return { nav, activations };
}

/** Name-ячейка строки или заголовок группы по ключу. */
function stopOf(root: ShimElement, key: string): ShimElement {
  const direct = root
    .querySelectorAll('.it')
    .find((node) => node.getAttribute('data-item') === key)
    ?.querySelector('.it-name');
  if (direct !== undefined && direct !== null) return direct;
  return root
    .querySelectorAll('.grp')
    .find((section) => section.getAttribute('data-group') === key)!
    .querySelector('.grp-head')!;
}

describe('lib/ui/list: roving — одна остановка Tab и шов F2 (6136196f, 1a4dbd86)', () => {
  it('без каретки остановка — Tab-стоп первой строки; каретка ведёт стоп и фокус', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a', 'b'] }]);
    const { nav } = mountRoving(root);
    // До каретки: тело — одна остановка Tab, и это Tab-стоп ПЕРВОЙ строки
    // (работа 0d842b67): Tab входит в список на строку, а не на корень.
    assert.equal(root.tabIndex, -1, 'корень вне Tab-обхода');
    assert.equal(stopOf(root, 'g1').tabIndex, 0, 'без каретки стоп — первая строка');
    assert.equal(stopOf(root, 'a').tabIndex, -1);
    assert.equal(stopOf(root, 'b').tabIndex, -1);

    press(root, 'ArrowDown');
    assert.equal(root.tabIndex, -1, 'корень уступает стоп каретке');
    assert.equal(stopOf(root, 'g1').tabIndex, 0, 'стоп текущей группы');
    assert.equal(stopOf(root, 'a').tabIndex, -1);

    press(root, 'ArrowDown');
    assert.equal(stopOf(root, 'a').tabIndex, 0, 'стоп текущей строки');
    assert.equal(stopOf(root, 'g1').tabIndex, -1);
    assert.equal(stopOf(root, 'b').tabIndex, -1);
    // Вложенные контролы строк выведены из Tab-обхода: Enter ведёт значения.
    const rowA = root
      .querySelectorAll('.it')
      .find((node) => node.getAttribute('data-item') === 'a')!;
    assert.equal(rowA.querySelector('.it-action')!.tabIndex, -1, 'кнопка строки вне Tab');
    assert.equal(rowA.querySelector('.it-name')!.focused, true, 'DOM-фокус за кареткой');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('Tab без каретки входит на первую строку; пустой список — не остановка Tab', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      activeElementTracking: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a', 'b'] }]);
    const { nav } = mountRoving(root);
    const head = stopOf(root, 'g1');
    // Платформа ставит фокус на единственный Tab-стоп списка — первую строку.
    head.focus();
    root.emit('focusin', { target: head });
    assert.deepEqual(nav.current(), { kind: 'group', key: 'g1' }, 'вход усыновил первую строку');
    assert.equal(head.tabIndex, 0, 'усыновлённая строка — Tab-стоп');
    nav.destroy();

    // Пустой roving-список не является остановкой Tab: стопов нет, корень -1.
    const empty = new ShimElement('div', 'roving-root');
    const emptyNav = createListNav<RovingEntry>(empty as unknown as HTMLElement, {
      entries: () => [],
      tokenOf: (entry) => `${entry.kind}\u0000${entry.key}`,
      elementOf: () => null,
      targetOf: () => null,
      applyHighlight: () => undefined,
      onActivate: () => undefined,
    });
    assert.equal(empty.tabIndex, -1, 'пустой список пропускается Tab');
    emptyNav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('пробел активирует строку roving-списка; не-roving список и вложенный контрол — нет', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a'] }]);
    const { nav, activations } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a
    pressSpace(root);
    assert.deepEqual(activations, ['item:a'], 'пробел на строке активирует её, как Enter');

    // Вложенная кнопка владеет пробелом: строка не активируется.
    const action = stopOf(root, 'a').parent!.querySelector('.it-action')!;
    pressSpace(root, action);
    assert.deepEqual(activations, ['item:a'], 'пробел на кнопке строку не активирует');
    nav.destroy();

    // Не-roving список (без `targetOf`) пробел не получает — поведение прежнее.
    const plain = buildList([{ group: 'g1', items: ['a'] }]);
    const { nav: plainNav, spy } = mount(plain);
    press(plain, 'ArrowDown');
    press(plain, 'ArrowDown'); // текущая — строка a
    pressSpace(plain);
    assert.deepEqual(spy.activations, [], 'не-roving список пробел не перехватывает');
    plainNav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('Tab из roving-списка уводит фокус навсегда: refresh его не возвращает', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      activeElementTracking: true,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a'] }]);
    const { nav } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a
    assert.equal(stopOf(root, 'a').focused, true);

    // Tab списку не принадлежит (нативный ход фокуса), но гасит навигацию:
    // blur-коммит редактора перерисует список, и refresh не должен вернуть фокус.
    press(root, 'Tab');
    root.replaceChildren(
      buildRovingList([{ group: 'g1', items: ['a'] }]).children[0] as ShimElement,
    );
    nav.refresh();
    assert.equal(stopOf(root, 'a').focused, false, 'фокус наружу не возвращён');
    assert.equal(stopOf(root, 'a').tabIndex, 0, 'стоп остался у текущей строки');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a' }, 'каретка сохранена');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('Enter на Tab-стопе строки активирует её; кнопка внутри остаётся себе', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a'] }]);
    const { nav, activations } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a
    press(root, 'Enter', stopOf(root, 'a'));
    assert.deepEqual(activations, ['item:a'], 'Enter на имени активирует строку');
    const action = stopOf(root, 'a').parent!.querySelector('.it-action')!;
    press(root, 'Enter', action);
    assert.deepEqual(activations, ['item:a'], 'Enter на кнопке строку не активирует');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('шов F2 активирует строку так же, как Enter; пропавший узел не активирует', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    const doc: { activeElement: ShimElement | null; addEventListener: () => void; removeEventListener: () => void } = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    (globalThis as { document?: unknown }).document = doc;
    const root = buildRovingList([{ group: 'g1', items: ['a'] }]);
    const { nav, activations } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a

    doc.activeElement = stopOf(root, 'a');
    assert.equal(activateNavAt(doc.activeElement as unknown as Element), true, 'F2 на имени активирует строку');
    assert.deepEqual(activations, ['item:a']);

    // Фокус на вложенной кнопке: активация принадлежит ей, строка молчит.
    const action = stopOf(root, 'a').parent!.querySelector('.it-action')!;
    doc.activeElement = action;
    assert.equal(activateNavAt(action as unknown as Element), false, 'вложенный контрол — не строка');
    assert.deepEqual(activations, ['item:a'], 'повторной активации нет');

    // Узел вне зарегистрированного контейнера — шов молчит.
    const outside = new ShimElement('div', 'outside');
    doc.activeElement = outside;
    assert.equal(activateNavAt(outside as unknown as Element), false, 'вне списка активации нет');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });

  it('Tab с вложенного контрола ведёт на остановку после/перед списком (tabStopOutside)', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    // Диалог: [до] [список: строка → её поле] [после]; снаружи диалога — ещё
    // остановка: за пределы модального слоя Tab не выходит.
    const backdrop = new ShimElement('div', 'dialog-backdrop');
    const before = new ShimElement('button', 'before');
    const root = new ShimElement('div', 'list');
    const row = new ShimElement('div', 'it-row');
    const name = new ShimElement('div', 'it-name');
    const action = new ShimElement('button', 'it-action');
    const after = new ShimElement('button', 'after');
    const outside = new ShimElement('button', 'outside-dialog');
    backdrop.append(before, root, after);
    row.append(name, action);
    root.append(row);
    // Tab-стоп списка — имя текущей строки; поле строки вне обхода.
    root.setAttribute('tabindex', '-1');
    name.setAttribute('tabindex', '0');
    action.setAttribute('tabindex', '-1');
    before.setAttribute('tabindex', '0');
    after.setAttribute('tabindex', '0');
    outside.setAttribute('tabindex', '0');
    // Относительный порядок в шиме не смоделирован — сравнение по стороне.
    (root as unknown as { compareDocumentPosition(node: ShimElement): number })
      .compareDocumentPosition = (node) => (node === after ? 4 : 2);

    assert.ok(
      tabStopOutside(root as unknown as HTMLElement) === (after as unknown as HTMLElement),
      'вперёд — первая остановка за списком',
    );
    assert.ok(
      tabStopOutside(root as unknown as HTMLElement, true) === (before as unknown as HTMLElement),
      'назад — остановка перед списком',
    );

    // За списком в диалоге остановок нет — нативный ход решает платформа.
    const tailBackdrop = new ShimElement('div', 'dialog-backdrop');
    const tailBefore = new ShimElement('button', 'before-tail');
    const tailRoot = new ShimElement('div', 'list-tail');
    const tailName = new ShimElement('div', 'it-name');
    tailBackdrop.append(tailBefore, tailRoot);
    tailRoot.append(tailName);
    tailRoot.setAttribute('tabindex', '-1');
    tailName.setAttribute('tabindex', '0');
    tailBefore.setAttribute('tabindex', '0');
    (tailRoot as unknown as { compareDocumentPosition(): number }).compareDocumentPosition = () => 2;
    assert.ok(
      tabStopOutside(tailRoot as unknown as HTMLElement) === null,
      'вперёд цели нет — нативный Tab',
    );
    assert.ok(
      tabStopOutside(tailRoot as unknown as HTMLElement, true) === (tailBefore as unknown as HTMLElement),
      'назад — остановка до списка',
    );
  });

  it('позиция roving восстанавливается по стабильному ключу после перерисовки', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a', 'b'] }]);
    const { nav } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a
    const record = navRovingAt(stopOf(root, 'a') as unknown as Element);
    assert.ok(record !== null, 'позиция каретки читается с узла');
    assert.equal(record!.token, 'item\u0000a');

    // Полная перерисовка: узлы новые, но ключ строки тот же — `refresh`
    // переприменяет каретку и её Tab-стоп (устойчивость roving по ключу).
    root.replaceChildren(
      buildRovingList([{ group: 'g1', items: ['a', 'b'] }]).children[0] as ShimElement,
    );
    nav.refresh();
    assert.equal(stopOf(root, 'a').tabIndex, 0, 'refresh вернул стоп по стабильному ключу');
    assert.equal(root.tabIndex, -1, 'корень по-прежнему уступает каретке');
    assert.deepEqual(nav.current(), { kind: 'item', key: 'a' }, 'каретка та же');

    // Явное восстановление позиции (шов входа, требование c3aeba74): тот же
    // ключ → Tab-стоп; исчезнувший ключ откатывается к текущей строке.
    const restored = restoreNavRoving(record!.root, record!.token);
    assert.ok(restored === stopOf(root, 'a') as unknown as HTMLElement, 'тот же ключ строки');
    assert.equal(stopOf(root, 'a').tabIndex, 0, 'восстановленный узел — Tab-стоп');
    assert.equal(stopOf(root, 'b').tabIndex, -1);
    const fallback = restoreNavRoving(record!.root, 'item\u0000missing');
    assert.ok(fallback === stopOf(root, 'a') as unknown as HTMLElement, 'пропавший ключ — текущая');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });
});

// ---------------------------------------------------------------------------
// Объявленный стоп строки — не вложенный контрол (ошибка e13a6c24). Правило
// живёт в roving-режиме: ячейка имени — Tab-стоп строки и узел активации,
// кнопки и редакторы строки выведены из Tab-обхода.
// ---------------------------------------------------------------------------

describe('lib/ui/list: объявленный стоп строки — не вложенный контрол (e13a6c24)', () => {
  it('Enter на объявленном стопе активирует строку; вложенная кнопка — нет', () => {
    (globalThis as { HTMLElement?: unknown }).HTMLElement = ShimElement;
    (globalThis as { document?: unknown }).document = {
      activeElement: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
    const root = buildRovingList([{ group: 'g1', items: ['a'] }]);
    const { nav, activations } = mountRoving(root);
    press(root, 'ArrowDown');
    press(root, 'ArrowDown'); // текущая — строка a

    press(root, 'Enter', stopOf(root, 'a'));
    assert.deepEqual(activations, ['item:a'], 'Enter на стопе строки активирует её');

    // Roving вывел вложенную кнопку из Tab-обхода, но Enter на ней по-прежнему
    // принадлежит кнопке (правило 0d64d860): строку не активируем.
    const action = stopOf(root, 'a').parent!.querySelector('.it-action')!;
    assert.equal(action.tabIndex, -1, 'вложенная кнопка вне Tab-обхода');
    press(root, 'Enter', action);
    assert.deepEqual(activations, ['item:a'], 'Enter на кнопке строки её не активирует');
    nav.destroy();
    delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
  });
});

// ---------------------------------------------------------------------------
// Мост «поле поиска → навигация списка» (задача 15236418): ←/→ НЕ передаются
// (каретка поля), Ctrl+↑/↓ передаются с модификаторами (свёрнутость из поиска).
// ---------------------------------------------------------------------------

describe('lib/ui/search-nav: передача клавиш и модификаторов', () => {
  interface Forwarded {
    key: string;
    modifiers:
      { ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; shiftKey?: boolean } | undefined;
  }

  function mountBridge(): { input: ShimElement; calls: Forwarded[]; unbind: () => void } {
    const calls: Forwarded[] = [];
    const input = new ShimElement('input', 'list-search');
    const unbind = bindSearchNav(input as unknown as HTMLInputElement, {
      handleKey: (key, modifiers) => {
        calls.push({ key, modifiers });
        return true;
      },
    });
    return { input, calls, unbind };
  }

  function dispatch(input: ShimElement, key: string, mods: Record<string, boolean> = {}): boolean {
    input.emit('focusin', {});
    const handled = keymap.dispatchKeyEvent({
      key,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      ...mods,
      target: input,
      preventDefault: (): void => undefined,
    } as unknown as KeyboardEvent);
    input.emit('focusout', {});
    return handled;
  }

  it('полный набор списка уходит в handleKey; модификаторы не теряются', () => {
    const { input, calls, unbind } = mountBridge();
    assert.equal(dispatch(input, 'ArrowDown'), true);
    assert.equal(dispatch(input, 'ArrowUp'), true);
    assert.equal(dispatch(input, 'Home'), true);
    assert.equal(dispatch(input, 'End'), true);
    assert.equal(dispatch(input, 'PageDown'), true);
    assert.equal(dispatch(input, 'PageUp'), true);
    assert.equal(dispatch(input, 'Enter'), true);
    assert.equal(dispatch(input, 'ArrowDown', { ctrlKey: true }), true);
    assert.equal(dispatch(input, 'ArrowUp', { ctrlKey: true }), true);
    // Меню текущей строки — из единственной остановки Tab (задача 9ccc567b,
    // круг 2): обе клавиши уходят в штатный handleKey списка, как `list.menu`.
    assert.equal(dispatch(input, 'F10', { shiftKey: true }), true);
    assert.equal(dispatch(input, 'ContextMenu'), true);
    assert.deepEqual(
      calls.map((call) => call.key),
      [
        'ArrowDown',
        'ArrowUp',
        'Home',
        'End',
        'PageDown',
        'PageUp',
        'Enter',
        'ArrowDown',
        'ArrowUp',
        'F10',
        'ContextMenu',
      ],
      'Ctrl+↑/↓ и клавиши меню доходят до списка, а не теряются',
    );
    assert.equal(calls[0]?.modifiers?.ctrlKey, false, 'обычная ↓ — без Ctrl');
    assert.equal(calls[7]?.modifiers?.ctrlKey, true, 'Ctrl+↓ — с Ctrl (иначе фасад прочтёт как ↓)');
    assert.equal(calls[8]?.modifiers?.ctrlKey, true, 'Ctrl+↑ — с Ctrl');
    assert.equal(calls[9]?.modifiers?.shiftKey, true, 'Shift+F10 — с Shift (иначе не меню)');
    assert.equal(calls[10]?.modifiers?.shiftKey, false, 'ContextMenu — без модификаторов');
    // ←/→ не входят в набор моста: в поле это клавиши каретки.
    assert.deepEqual(
      [...SEARCH_NAV_KEYS],
      [
        'ArrowDown',
        'ArrowUp',
        'Home',
        'End',
        'PageDown',
        'PageUp',
        'Enter',
        'Ctrl+ArrowDown',
        'Ctrl+ArrowUp',
        'Shift+F10',
        'ContextMenu',
      ],
    );
    assert.equal(dispatch(input, 'ArrowLeft'), false, '← полю, не списку');
    assert.equal(dispatch(input, 'ArrowRight'), false, '→ полю, не списку');
    assert.equal(calls.length, 11, '←/→ до списка не дошли');
    unbind();
    assert.equal(
      dispatch(input, 'ArrowDown'),
      false,
      'после снятия моста клавиши не перехватываются',
    );
  });
});
