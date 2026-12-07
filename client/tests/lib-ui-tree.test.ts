/**
 * Юнит-тесты единого дерева списков `lib/ui/tree.ts` (задача d1c15a2d,
 * требование 0086037c «Единое дерево списков lib/ui», компонент 24a05c95).
 *
 * Проверяется: чистые помощники над плоским списком узлов (глубина, счётчики
 * детей, фильтр с цепочкой предков, видимые строки), и поведение компонента —
 * рендер строк с кареткой и отступом, раскрытие/сворачивание, фильтр с
 * автораскрытием родителей, флажок и клик по строке, клавиатура (стрелки,
 * Enter, Space), ARIA-дерево и колонки. Согласованные размеры строки —
 * статическая проверка `guard-ui-tree.test.ts`.
 *
 * jsdom в проекте нет — используется общий DOM-шим (`./dom-shim.js`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import * as keymap from '../src/renderer/lib/keymap.js';
import { ShimElement } from './dom-shim.js';

// Клавиатура дерева идёт через диспетчер контекстов: стек между тестами чист.
beforeEach(() => keymap.keymapInternals.reset());

/** Минимальный DOM-шим для конструкторов дерева. */
function shimDom(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

type TreeModule = typeof import('../src/renderer/lib/ui/tree.js');

async function treeModule(): Promise<TreeModule> {
  shimDom();
  return import('../src/renderer/lib/ui/tree.js');
}

interface Item {
  id: string;
  parentId?: string | null;
  hasChildren?: boolean;
  filterText?: string;
}

const ITEMS: Item[] = [
  { id: 'root', parentId: null, hasChildren: true, filterText: 'Основной' },
  { id: 'a', parentId: 'root', hasChildren: true, filterText: 'Архив' },
  { id: 'b', parentId: 'a', hasChildren: false, filterText: 'Задача' },
  { id: 'c', parentId: 'root', hasChildren: false, filterText: 'Проект' },
];

/** Текстовый узел содержимого строки (шим вместо настоящего `Node`). */
function textNode(text: string): Node {
  return new ShimElement('#text', undefined, text) as unknown as Node;
}

/** Все строки дерева в порядке DOM. */
function rows(root: ShimElement): ShimElement[] {
  return root.findAll((el) => el.classList.contains('ui-tree-row'));
}

/** Строка по id узла. */
function rowById(root: ShimElement, id: string): ShimElement {
  const row = root.findAll((el) => el.classList.contains('ui-tree-row') && el.dataset['treeId'] === id)[0];
  assert.ok(row !== undefined, `строка ${id} есть`);
  return row!;
}

/** Узлы, у которых есть класс. */
function byClass(root: ShimElement, cls: string): ShimElement[] {
  return root.findAll((el) => el.classList.contains(cls));
}

/** Событие клавиатуры для шима (пробел несёт `code: Space`, как в браузере). */
function key(key: string): { key: string; code?: string; preventDefault: () => void } {
  return { key, ...(key === ' ' ? { code: 'Space' } : {}), preventDefault: () => undefined };
}

/** Событие клавиатуры с явными модификаторами (задача fd3d84f4, волна 1). */
function keyMods(
  key: string,
  mods: Record<string, boolean>,
): { key: string; preventDefault: () => void } {
  return { key, ...mods, preventDefault: () => undefined };
}

/** Нажатие клавиши на корне дерева: фокус кладёт контекст, событие — диспетчеру. */
function press(root: ShimElement, event: { key: string; preventDefault: () => void }): void {
  root.focus();
  keymap.dispatchKeyEvent(event as unknown as KeyboardEvent);
}

describe('lib/ui/tree: чистые помощники дерева', () => {
  it('глубина узла (верхний = 1), неизвестный/цикл не вешают', async () => {
    const { treeDepthOf } = await treeModule();
    assert.equal(treeDepthOf(ITEMS, 'root'), 1);
    assert.equal(treeDepthOf(ITEMS, 'a'), 2);
    assert.equal(treeDepthOf(ITEMS, 'b'), 3);
    assert.equal(treeDepthOf(ITEMS, 'нет'), 1);
    const cyclic: Item[] = [
      { id: 'x', parentId: 'y' },
      { id: 'y', parentId: 'x' },
    ];
    assert.equal(treeDepthOf(cyclic, 'x'), 2, 'цикл обрывается, не зависает');
  });

  it('счётчик прямых детей', async () => {
    const { treeChildCounts } = await treeModule();
    const counts = treeChildCounts(ITEMS);
    assert.equal(counts.get('root'), 2);
    assert.equal(counts.get('a'), 1);
    assert.equal(counts.get('b'), undefined);
  });

  it('фильтр: совпадения и цепочка предков; пустой запрос — «фильтра нет»', async () => {
    const { treeFilterKeepIds } = await treeModule();
    assert.equal(treeFilterKeepIds(ITEMS, ''), null);
    assert.deepEqual(
      [...treeFilterKeepIds(ITEMS, 'задач')!].sort(),
      ['a', 'b', 'root'],
      'совпадение b тянет предков a и root',
    );
  });

  it('видимые строки: свёрнутая ветвь скрывает потомков, фильтр раскрывает предков', async () => {
    const { treeVisibleIds } = await treeModule();
    const collapsed = new Set<string>(['root']);
    assert.deepEqual(treeVisibleIds(ITEMS, collapsed, ''), ['root', 'a', 'c']);
    const expanded = new Set<string>(['root', 'a']);
    assert.deepEqual(treeVisibleIds(ITEMS, expanded, ''), ['root', 'a', 'b', 'c']);
    // Фильтр «задач» оставляет b и его предков, даже если ветвь свёрнута.
    assert.deepEqual(treeVisibleIds(ITEMS, new Set(), 'задач'), ['root', 'a', 'b']);
  });
});

describe('lib/ui/tree: рендер строк и раскрытие', () => {
  it('строка: каретка, отступ по уровню, содержимое, счётчик детей', async () => {
    const { createTree } = await treeModule();
    const host = new ShimElement('div');
    const tree = createTree<Item>({
      items: ITEMS,
      expandAll: true,
      showChildCount: true,
      ariaLabel: 'Дерево',
      renderContent: (item) => textNode(item.filterText ?? item.id),
    });
    host.append(tree.root as unknown as ShimElement);

    assert.equal(tree.root.getAttribute('role'), 'tree');
    assert.equal(tree.root.getAttribute('aria-label'), 'Дерево');
    assert.equal(rows(host).length, 4, 'все строки видны при expandAll');

    const rootRow = rowById(host, 'root');
    assert.equal(rootRow.getAttribute('role'), 'treeitem');
    assert.equal(rootRow.getAttribute('aria-level'), '1');
    assert.equal(rootRow.getAttribute('aria-expanded'), 'true');
    assert.equal(rootRow.style.getPropertyValue('--tree-level'), '0', 'верхний уровень без отступа');

    const bRow = rowById(host, 'b');
    assert.equal(bRow.getAttribute('aria-level'), '3');
    assert.equal(bRow.style.getPropertyValue('--tree-level'), '2');

    // Каретка — первая колонка строки; у листа невидимая распорка с тем же классом.
    assert.ok(rootRow.children[0]!.classList.contains('ui-tree-caret'), 'у ветви каретка');
    assert.ok(
      !rootRow.children[0]!.classList.contains('ui-tree-caret--leaf'),
      'у ветви каретка активна',
    );
    assert.ok(bRow.children[0]!.classList.contains('ui-tree-caret--leaf'), 'у листа распорка');
    // Счётчик детей — бейдж.
    assert.equal(byClass(rootRow, 'ui-tree-count').length, 1, 'у root счётчик детей');
  });

  it('каретка сворачивает ветвь; лист-распорка раскрытия не даёт', async () => {
    const { createTree } = await treeModule();
    const host = new ShimElement('div');
    const tree = createTree<Item>({
      items: ITEMS,
      expandedIds: ['root', 'a'],
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    assert.deepEqual(tree.getVisibleIds(), ['root', 'a', 'b', 'c']);

    const caret = rowById(host, 'root').children[0]!;
    caret.click();
    assert.deepEqual(tree.getVisibleIds(), ['root'], 'каретка свернула ветвь root (скрылись a и c)');
  });

  it('keyed-сверка: неизменные строки сохраняют identity (раскрытие соседней ветви)', async () => {
    const { createTree } = await treeModule();
    const host = new ShimElement('div');
    const tree = createTree<Item>({
      items: ITEMS,
      expandedIds: ['root'],
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    const cBefore = rowById(host, 'c');
    const rootBefore = rowById(host, 'root');

    tree.setExpanded('a', true); // раскрывает ветвь a (появляется b)
    assert.ok(tree.getVisibleIds().includes('b'), 'новая строка b появилась');
    assert.equal(rowById(host, 'c'), cBefore, 'identity неизменной строки c сохранён');
    assert.equal(rowById(host, 'root'), rootBefore, 'identity неизменной строки root сохранён');
  });

  it('пустое состояние — текст из опции', async () => {
    const { createTree } = await treeModule();
    const tree = createTree<Item>({
      items: [],
      emptyText: 'Пусто',
      emptyHint: 'Добавьте узел',
      renderContent: () => textNode('x'),
    });
    const empty = byClass(tree.root as unknown as ShimElement, 'ui-tree-empty');
    assert.equal(empty.length, 1, 'пустое состояние — с хуком ui-tree-empty');
    // Текст — заголовок и подсказка общего компонента `lib/ui/empty-state.ts`.
    assert.ok(empty[0]!.flatText().includes('Пусто'), 'виден заголовок из опции');
    assert.ok(empty[0]!.flatText().includes('Добавьте узел'), 'видна подсказка из опции');
  });
});

describe('lib/ui/tree: фильтр и колонки', () => {
  it('фильтр скрывает несоответствующие с автораскрытием родителей', async () => {
    const { createTree } = await treeModule();
    const host = new ShimElement('div');
    const tree = createTree<Item>({
      items: ITEMS,
      expandedIds: [],
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    assert.deepEqual(tree.getVisibleIds(), ['root'], 'при пустом раскрытии виден только корень');

    tree.setFilter('задач');
    assert.deepEqual(tree.getVisibleIds(), ['root', 'a', 'b'], 'фильтр раскрыл цепочку предков');

    tree.setFilter('');
    assert.deepEqual(tree.getVisibleIds(), ['root'], 'снятие фильтра возвращает ручное раскрытие');
  });

  it('колонки и строка заголовков', async () => {
    const { createTree } = await treeModule();
    const tree = createTree<Item>({
      items: ITEMS,
      expandAll: true,
      treeColumnHeader: 'Тип',
      renderContent: () => textNode('x'),
      columns: [
        { key: 'count', header: 'Количество', align: 'end', render: (item) => item.id },
      ],
    });
    const root = tree.root as unknown as ShimElement;
    const head = byClass(root, 'ui-tree-head');
    assert.equal(head.length, 1, 'есть строка заголовков');
    assert.deepEqual(
      head[0]!.children.map((c) => c.textContent),
      ['Тип', 'Количество'],
    );
    const cell = byClass(rowById(root, 'root'), 'ui-tree-cell--count')[0]!;
    assert.equal(cell.textContent, 'root');
    assert.equal(cell.title, 'root', 'строка-значение колонки несёт полный текст в title');
    assert.ok(cell.classList.contains('ui-tree-cell--end'), 'колонка выровнена по концу');
  });
});

describe('lib/ui/tree: флажок, клик, клавиатура', () => {
  function buildTree(
    Tree: TreeModule,
    events: { checked: string[]; activated: string[] },
    host: ShimElement,
  ): import('../src/renderer/lib/ui/tree.js').TreeHandle<Item> {
    const tree = Tree.createTree<Item>({
      items: ITEMS,
      expandAll: true,
      checkbox: true,
      isChecked: (item) => events.checked.includes(item.id),
      onCheck: (item, on) => {
        events.checked = on
          ? [...events.checked, item.id]
          : events.checked.filter((id) => id !== item.id);
      },
      onActivate: (item) => events.activated.push(item.id),
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    return tree;
  }

  it('флажок отражает состояние, клик по строке переключает его', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const events = { checked: ['a'], activated: [] as string[] };
    buildTree(T, events, host);

    const aRow = rowById(host, 'a');
    const input = byClass(aRow, 'ui-tree-check')[0]!;
    assert.equal(input.checked, true, 'флажок отражает isChecked');
    assert.equal(aRow.getAttribute('aria-checked'), 'true');

    rowById(host, 'b').click();
    assert.deepEqual(events.checked, ['a', 'b'], 'клик по строке отметил флажок');
    assert.ok(
      rowById(host, 'b').classList.contains('ui-tree-row--current'),
      'клик делает строку текущей',
    );
    assert.ok(events.activated.length === 0, 'в режиме флажка клик не «активирует» строку');
  });

  it('клавиатура: стрелки двигают текущую строку, Space — флажок, Enter — активация', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const events = { checked: [] as string[], activated: [] as string[] };
    const tree = buildTree(T, events, host);
    const root = tree.root as unknown as ShimElement;
    assert.equal(tree.getCurrentId(), 'root', 'текущая строка — первая видимая');

    press(root, key('ArrowDown'));
    assert.equal(tree.getCurrentId(), 'a', 'вниз — к следующей строке');
    press(root, key(' '));
    assert.deepEqual(events.checked, ['a'], 'Space переключил флажок');
    press(root, key('Enter'));
    assert.deepEqual(events.activated, ['a'], 'Enter активировал строку');
  });

  it('PgUp/PgDn — перелистывание видимых строк, Home/End — границы', async () => {
    // Шаг страницы — правило ядра `nextNavIndex` (умолчание 10), как у
    // таблицы и списка: дерево отдаёт видимую последовательность строк.
    const T = await treeModule();
    const host = new ShimElement('div');
    const items: Item[] = Array.from({ length: 25 }, (_, i) => ({
      id: `n${i + 1}`,
      parentId: null,
    }));
    const tree = T.createTree<Item>({
      items,
      expandAll: true,
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    const root = tree.root as unknown as ShimElement;

    press(root, key('PageDown'));
    assert.equal(tree.getCurrentId(), 'n11', 'PgDn — на страницу от первой строки');
    press(root, key('PageDown'));
    assert.equal(tree.getCurrentId(), 'n21', 'PgDn — следующая страница');
    press(root, key('PageUp'));
    assert.equal(tree.getCurrentId(), 'n11', 'PgUp — страница назад');
    press(root, key('End'));
    assert.equal(tree.getCurrentId(), 'n25', 'End — последняя строка');
    press(root, key('Home'));
    assert.equal(tree.getCurrentId(), 'n1', 'Home — первая строка');
    // Мост поля поиска идёт тем же обработчиком.
    assert.equal(tree.handleKey('PageDown'), true);
    assert.equal(tree.getCurrentId(), 'n11', 'handleKey PgDn — та же страница');
  });

  it('модификаторный Enter (Ctrl/Shift/Alt/Meta) активирует строку, как прежде', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const events = { checked: [] as string[], activated: [] as string[] };
    const tree = buildTree(T, events, host);
    const root = tree.root as unknown as ShimElement;
    press(root, key('ArrowDown')); // текущая 'a'
    press(root, keyMods('Enter', { ctrlKey: true }));
    press(root, keyMods('Enter', { shiftKey: true }));
    press(root, keyMods('Enter', { altKey: true }));
    press(root, keyMods('Enter', { metaKey: true }));
    assert.deepEqual(
      events.activated,
      ['a', 'a', 'a', 'a'],
      'прежний `case Enter` в switch игнорировал модификаторы',
    );
  });

  it('клавиатура: ← сворачивает/уходит к родителю, → раскрывает/идёт к потомку', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const events = { checked: [] as string[], activated: [] as string[] };
    const tree = buildTree(T, events, host);
    const root = tree.root as unknown as ShimElement;
    press(root, key('ArrowDown')); // a
    press(root, key('ArrowDown')); // b
    press(root, key('ArrowLeft')); // b — лист → к родителю a
    assert.equal(tree.getCurrentId(), 'a');
    press(root, key('ArrowLeft')); // a раскрыт → свернуть
    assert.equal(tree.isExpanded('a'), false, '← свернул раскрытую ветвь');
    press(root, key('ArrowRight')); // → раскрыть
    assert.equal(tree.isExpanded('a'), true, '→ раскрыл ветвь');
    press(root, key('ArrowRight')); // → к первому потомку
    assert.equal(tree.getCurrentId(), 'b', '→ у раскрытой ветви идёт к потомку');
  });

  it('Ctrl+↓ разворачивает узел, Ctrl+↑ сворачивает; на листе — не перехватываются', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const tree = T.createTree<Item>({
      items: ITEMS,
      expandedIds: ['root'],
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    const root = tree.root as unknown as ShimElement;
    // На монтировании текущая — первая видимая строка (root).
    assert.deepEqual(tree.getCurrentId(), 'root');
    press(root, key('ArrowDown')); // a (ветвь свёрнута)
    assert.deepEqual(tree.getCurrentId(), 'a');
    assert.equal(tree.isExpanded('a'), false);
    // Ctrl+↓ — дублирующее сочетание прежней роли →.
    press(root, keyMods('ArrowDown', { ctrlKey: true }));
    assert.equal(tree.isExpanded('a'), true, 'Ctrl+↓ развернул узел');
    // Ctrl+↑ — дублирующее сочетание прежней роли ←.
    press(root, keyMods('ArrowUp', { ctrlKey: true }));
    assert.equal(tree.isExpanded('a'), false, 'Ctrl+↑ свернул узел');
    // Лист: свёрнутости нет — сочетания не перехватываются и состояние не меняют.
    press(root, keyMods('ArrowDown', { ctrlKey: true })); // развернуть обратно
    press(root, key('ArrowDown')); // b — лист
    assert.deepEqual(tree.getCurrentId(), 'b');
    press(root, keyMods('ArrowDown', { ctrlKey: true }));
    assert.equal(tree.isExpanded('b'), false, 'Ctrl+↓ на листе не раскрывает');
    press(root, keyMods('ArrowUp', { ctrlKey: true }));
    assert.deepEqual(tree.getCurrentId(), 'b', 'Ctrl+↑ на листе выделение не сдвигает');
    // ←/→ сохраняют прежнюю семантику дерева (решение: дублирование, не перенос).
    press(root, key('ArrowLeft'));
    assert.deepEqual(tree.getCurrentId(), 'a', '← с листа уходит к родителю');
    press(root, key('ArrowRight'));
    assert.deepEqual(tree.getCurrentId(), 'b', '→ у раскрытого узла идёт к потомку');
  });

  it('без флажка клик по строке делает её текущей, двойной клик активирует (пикер)', async () => {
    const T = await treeModule();
    const host = new ShimElement('div');
    const activated: string[] = [];
    const tree = T.createTree<Item>({
      items: ITEMS,
      expandAll: true,
      onActivate: (item) => activated.push(item.id),
      renderContent: () => textNode('x'),
    });
    host.append(tree.root as unknown as ShimElement);
    rowById(host, 'b').click();
    assert.equal(tree.getCurrentId(), 'b', 'клик только делает строку текущей');
    assert.deepEqual(activated, [], 'клик не подтверждает выбор (правило 6)');
    rowById(host, 'b').emit('dblclick');
    assert.deepEqual(activated, ['b'], 'двойной клик подтверждает выбор');
  });

  it('контекстное меню строки делает её текущей и строится из rowMenu (правило 8)', async () => {
    const T = await treeModule();
    const M = await import('../src/renderer/lib/menu.js');
    const win = (globalThis as any).window;
    win.innerWidth = 1200;
    win.innerHeight = 800;
    const host = new ShimElement('div');
    const asked: string[] = [];
    const tree = T.createTree<Item>({
      items: ITEMS,
      expandedIds: ['root', 'a'],
      renderContent: () => textNode('x'),
      rowMenu: (item) => {
        asked.push(item.id);
        return [M.menuAction('Изменить', () => undefined)];
      },
    });
    host.append(tree.root as unknown as ShimElement);
    const row = rowById(host, 'b');
    row.emit('contextmenu', { preventDefault: () => undefined, clientX: 10, clientY: 10 });
    assert.deepEqual(asked, ['b'], 'меню запрошено для строки под курсором');
    assert.equal(tree.getCurrentId(), 'b', 'строка под курсором стала текущей');
    M.closeMenu();
  });
});
