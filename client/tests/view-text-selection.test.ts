/**
 * Юнит-тесты текстовых смещений просмотра (0.17.2, задача `c410ab3c`, круг 2).
 *
 * Проверяются контракты `lib/view-text-selection.ts`: DOM-позиция переводится в
 * символьное смещение текста и обратно, а выделение документа читается из
 * статичного просмотра и восстанавливается по этим смещениям. На этом лента
 * «Дневника» переносит выделение из статичного `body_html` в лениво
 * смонтированное поле markdown, чтобы штатный обработчик поля открыл меню
 * ПРОСМОТРА. Сквозной путь (contextmenu → меню → запись) проверяется
 * GUI-сценарием стенда.
 *
 * DOM — общий шим тестов (`dom-shim.ts`): раскладка не нужна, важна структура
 * текстовых узлов, включая разметку внутри (жирный фрагмент, ссылки). Выделения
 * и документа в шиме нет — `viewSelectionTextRange`/`selectViewTextRange`
 * получают локальные двойники `Selection`/`Range` этого файла.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  selectViewTextRange,
  textOffsetInView,
  viewPositionAtTextOffset,
  viewSelectionTextRange,
  type ViewTextRange,
} from '../src/renderer/lib/view-text-selection.js';
import { ShimElement } from './dom-shim.js';

/** Шим-узел в объёме DOM-типов (структура та же, типы разные). */
const asNode = (node: ShimElement): Node => node as unknown as Node;

/** Шим-узел в объёме `HTMLElement`: продукт принимает просмотр элементом. */
const asHtml = (node: ShimElement): HTMLElement => node as unknown as HTMLElement;

/** Дерево: «Начало » + жирный «ленточного» + « текста конец». */
function buildView(): { root: ShimElement; bold: ShimElement; tail: ShimElement } {
  const root = new ShimElement('div');
  const bold = new ShimElement('strong');
  bold.append('ленточного');
  const tail = new ShimElement('span');
  tail.append(' текста конец');
  root.append('Начало ', bold, tail);
  return { root, bold, tail };
}

/** Текстовый узел элемента (первый — единственный в тестовом дереве). */
function textNodeOf(element: ShimElement): ShimElement {
  const node = Array.from(element.childNodes)[0];
  assert.ok(node !== undefined, 'у элемента есть текстовый узел');
  return node;
}

/** Двойник `Range`: хранит концы, которые выставил продукт. */
interface FakeRange {
  startNode: Node | null;
  startOffset: number;
  endNode: Node | null;
  endOffset: number;
  setStart(node: Node, offset: number): void;
  setEnd(node: Node, offset: number): void;
}

/**
 * Двойник `Selection`: концы выделения, счётчик `removeAllRanges` и последний
 * добавленный диапазон — по ним видно, что продукт снял прежнее выделение и
 * отдал новое.
 */
interface FakeSelection {
  rangeCount: number;
  isCollapsed: boolean;
  anchorNode: Node | null;
  focusNode: Node | null;
  anchorOffset: number;
  focusOffset: number;
  removed: number;
  added: FakeRange | null;
  removeAllRanges(): void;
  addRange(range: FakeRange): void;
}

/** Двойник `Document`: выделение и фабрика диапазонов для `selectViewTextRange`. */
interface FakeDocument {
  selection: FakeSelection;
  lastRange: FakeRange | null;
  getSelection(): FakeSelection;
  createRange(): FakeRange;
}

function makeSelection(): FakeSelection {
  const selection: FakeSelection = {
    rangeCount: 1,
    isCollapsed: false,
    anchorNode: null,
    focusNode: null,
    anchorOffset: 0,
    focusOffset: 0,
    removed: 0,
    added: null,
    removeAllRanges(): void {
      selection.removed += 1;
    },
    addRange(range: FakeRange): void {
      selection.added = range;
    },
  };
  return selection;
}

function makeDocument(selection: FakeSelection): FakeDocument {
  const doc: FakeDocument = {
    selection,
    lastRange: null,
    getSelection: (): FakeSelection => selection,
    createRange(): FakeRange {
      const range: FakeRange = {
        startNode: null,
        startOffset: 0,
        endNode: null,
        endOffset: 0,
        setStart(node: Node, offset: number): void {
          range.startNode = node;
          range.startOffset = offset;
        },
        setEnd(node: Node, offset: number): void {
          range.endNode = node;
          range.endOffset = offset;
        },
      };
      doc.lastRange = range;
      return range;
    },
  };
  return doc;
}

/** Подключает документ-двойник к просмотру: в шиме `ownerDocument` нет. */
function attachDocument(root: ShimElement, doc: FakeDocument): void {
  Object.defineProperty(root, 'ownerDocument', { value: doc, configurable: true });
}

/** Выставляет концы выделения: `anchor` — где начал пользователь, `focus` — где закончил. */
function select(
  selection: FakeSelection,
  anchor: { node: ShimElement; offset: number },
  focus: { node: ShimElement; offset: number },
): void {
  selection.rangeCount = 1;
  selection.isCollapsed = false;
  selection.anchorNode = asNode(anchor.node);
  selection.anchorOffset = anchor.offset;
  selection.focusNode = asNode(focus.node);
  selection.focusOffset = focus.offset;
}

describe('view-text-selection: текст просмотра ↔ смещения', () => {
  it('собирает текст поддерева в порядке документа', () => {
    const { root } = buildView();
    assert.equal(root.textContent, 'Начало ленточного текста конец');
  });

  it('переводит позицию текстового узла в смещение текста', () => {
    const { root, bold, tail } = buildView();
    assert.equal(textOffsetInView(asNode(root), asNode(textNodeOf(bold)), 0), 7, 'начало жирного');
    assert.equal(textOffsetInView(asNode(root), asNode(textNodeOf(bold)), 10), 17, 'конец жирного');
    assert.equal(textOffsetInView(asNode(root), asNode(textNodeOf(tail)), 3), 20, 'внутри хвоста');
  });

  it('позиция-элемент считается по тексту детей до offset', () => {
    const { root } = buildView();
    assert.equal(textOffsetInView(asNode(root), asNode(root), 0), 0, 'перед первым ребёнком');
    assert.equal(textOffsetInView(asNode(root), asNode(root), 1), 7, 'после «Начало »');
    assert.equal(textOffsetInView(asNode(root), asNode(root), 2), 17, 'после жирного');
    assert.equal(textOffsetInView(asNode(root), asNode(root), 3), 30, 'весь текст');
  });

  it('позиция вне поддерева даёт null', () => {
    const { root } = buildView();
    const foreign = new ShimElement('p');
    foreign.append('чужой');
    assert.equal(textOffsetInView(asNode(root), asNode(textNodeOf(foreign)), 0), null);
  });

  it('переводит смещение текста обратно в узел и смещение', () => {
    const { root, bold } = buildView();
    const atBold = viewPositionAtTextOffset(asNode(root), 7);
    assert.equal(atBold.node.nodeType, 3, 'текстовый узел');
    assert.equal(textOffsetInView(asNode(root), atBold.node, atBold.offset), 7, 'граница блока');
    const insideBold = viewPositionAtTextOffset(asNode(root), 12);
    assert.equal(insideBold.offset, 5, 'позиция внутри выделенного фрагмента');
    assert.ok((insideBold.node as unknown as ShimElement).parent === bold);
  });

  it('смещение за концом текста прижимается к концу последнего узла', () => {
    const { root, tail } = buildView();
    const atEnd = viewPositionAtTextOffset(asNode(root), 999);
    assert.ok((atEnd.node as unknown as ShimElement).parent === tail);
    assert.equal(atEnd.offset, 13, 'конец хвоста');
  });
});

describe('view-text-selection: выделение документа по смещениям', () => {
  it('читает диапазон из статичной разметки: концы в разных узлах', () => {
    const { root, bold, tail } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    select(doc.selection, { node: textNodeOf(bold), offset: 0 }, { node: textNodeOf(tail), offset: 3 });
    const expected: ViewTextRange = { start: 7, end: 20, text: 'ленточного те' };
    assert.deepEqual(viewSelectionTextRange(asHtml(root)), expected);
  });

  it('выделение целыми блоками: позиции-элементы дают края текста', () => {
    const { root, tail } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    // Так браузер отдаёт выделение целыми блоками: anchor — сам просмотр
    // между детьми, focus — конец хвоста.
    select(doc.selection, { node: root, offset: 1 }, { node: textNodeOf(tail), offset: 13 });
    assert.deepEqual(viewSelectionTextRange(asHtml(root)), {
      start: 7,
      end: 30,
      text: 'ленточного текста конец',
    });
  });

  it('обратное выделение (focus раньше anchor) даёт тот же диапазон', () => {
    const { root, bold, tail } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    select(doc.selection, { node: textNodeOf(tail), offset: 3 }, { node: textNodeOf(bold), offset: 0 });
    assert.deepEqual(viewSelectionTextRange(asHtml(root)), {
      start: 7,
      end: 20,
      text: 'ленточного те',
    });
  });

  it('пустое, схлопнутое и пробельное выделение не переносится', () => {
    const { root } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    doc.selection.rangeCount = 0;
    assert.equal(viewSelectionTextRange(asHtml(root)), null, 'выделения нет');

    select(doc.selection, { node: root, offset: 1 }, { node: root, offset: 2 });
    doc.selection.isCollapsed = true;
    assert.equal(viewSelectionTextRange(asHtml(root)), null, 'схлопнуто');

    doc.selection.isCollapsed = false;
    select(
      doc.selection,
      { node: textNodeOf(root), offset: 6 },
      { node: textNodeOf(root), offset: 7 },
    );
    assert.equal(viewSelectionTextRange(asHtml(root)), null, 'одни пробелы');
  });

  it('выделение с концом вне просмотра не переносится', () => {
    const { root, bold } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    const foreign = new ShimElement('p');
    foreign.append('чужой');
    select(
      doc.selection,
      { node: textNodeOf(bold), offset: 0 },
      { node: textNodeOf(foreign), offset: 2 },
    );
    assert.equal(viewSelectionTextRange(asHtml(root)), null);
  });

  it('восстанавливает выделение по смещениям того же текста', () => {
    const { root } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    const restored = selectViewTextRange(asHtml(root), { start: 7, end: 17, text: 'ленточного' });
    assert.equal(restored, true);
    assert.equal(doc.selection.removed, 1, 'прежнее выделение снято');
    const range = doc.lastRange;
    assert.ok(range !== null, 'диапазон создан');
    assert.ok(range.startNode !== null && range.endNode !== null, 'границы выставлены');
    assert.equal(textOffsetInView(asNode(root), range.startNode, range.startOffset), 7);
    assert.equal(textOffsetInView(asNode(root), range.endNode, range.endOffset), 17);
    assert.equal(doc.selection.added, range, 'диапазон отдан выделению');
  });

  it('разошедшийся текст выделяет ближайшее вхождение', () => {
    const root = new ShimElement('div');
    root.append('ААА цель БББ цель');
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    // Смещения после перерисовки сдвинулись: ближе второе вхождение (13),
    // а не первое (4).
    const restored = selectViewTextRange(asHtml(root), { start: 14, end: 18, text: 'цель' });
    assert.equal(restored, true);
    const range = doc.lastRange;
    assert.ok(range !== null, 'диапазон создан');
    assert.ok(range.startNode !== null && range.endNode !== null, 'границы выставлены');
    assert.equal(textOffsetInView(asNode(root), range.startNode, range.startOffset), 13);
    assert.equal(textOffsetInView(asNode(root), range.endNode, range.endOffset), 17);
  });

  it('сохранённого текста в просмотре нет — выделять нечего', () => {
    const { root } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    const restored = selectViewTextRange(asHtml(root), { start: 0, end: 3, text: 'нет' });
    assert.equal(restored, false);
    assert.equal(doc.selection.removed, 0, 'прежнее выделение не тронуто');
    assert.equal(doc.lastRange, null, 'диапазон не создавался');
  });

  it('смещения за концом текста прижимаются к концу последнего узла', () => {
    const { root } = buildView();
    const doc = makeDocument(makeSelection());
    attachDocument(root, doc);
    const restored = selectViewTextRange(asHtml(root), { start: 29, end: 999, text: 'ц' });
    assert.equal(restored, true);
    const range = doc.lastRange;
    assert.ok(range !== null, 'диапазон создан');
    assert.ok(range.startNode !== null && range.endNode !== null, 'границы выставлены');
    assert.equal(textOffsetInView(asNode(root), range.startNode, range.startOffset), 29);
    assert.equal(textOffsetInView(asNode(root), range.endNode, range.endOffset), 30);
  });
});

