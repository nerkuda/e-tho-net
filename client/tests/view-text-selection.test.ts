/**
 * Юнит-тесты текстовых смещений просмотра (0.17.2, задача `c410ab3c`, круг 2).
 *
 * Проверяются контракты `lib/view-text-selection.ts`: DOM-позиция переводится в
 * символьное смещение текста и обратно. На этих смещениях лента «Дневника»
 * переносит выделение из статичного `body_html` в лениво смонтированное поле
 * markdown, чтобы штатный обработчик поля открыл меню ПРОСМОТРА. Сквозной путь
 * (contextmenu → меню → запись) проверяется GUI-сценарием стенда.
 *
 * DOM — общий шим тестов (`dom-shim.ts`): раскладка не нужна, важна структура
 * текстовых узлов, включая разметку внутри (жирный фрагмент, ссылки).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  textOffsetInView,
  viewPositionAtTextOffset,
} from '../src/renderer/lib/view-text-selection.js';
import { ShimElement } from './dom-shim.js';

/** Шим-узел в объёме DOM-типов (структура та же, типы разные). */
const asNode = (node: ShimElement): Node => node as unknown as Node;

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
    assert.equal((insideBold.node as unknown as ShimElement).parent, bold);
  });

  it('смещение за концом текста прижимается к концу последнего узла', () => {
    const { root, tail } = buildView();
    const atEnd = viewPositionAtTextOffset(asNode(root), 999);
    assert.equal((atEnd.node as unknown as ShimElement).parent, tail);
    assert.equal(atEnd.offset, 13, 'конец хвоста');
  });
});
