/**
 * Юнит-проверки детектора критерия «Найти слова» в сохранённом определении
 * отбора (`client/src/renderer/lib/filter-definition.ts`; задача 10f61d81,
 * блокер круга 4 проверки `056b758b`).
 *
 * Детектор отвечает, меняет ли правка заголовка/синонимов мысли состав
 * отбора. Проверяются оба формата определения: легаси-плоский и AST, включая
 * вложенные группы, отключённые листья (пустая область/значение) и
 * определения без keywords.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { definitionUsesKeywords } from '../src/renderer/lib/filter-definition.js';

/** AST-лист «Найти слова» с областью и значением. */
const keywordLeaf = (scope: unknown, value: unknown) => ({
  entity: { kind: 'keywords', scope },
  operator: 'matches',
  value,
});

/** AST-корень с одним условием. */
const astRoot = (node: unknown) => ({ version: 1, filter: node });

describe('definitionUsesKeywords: легаси-плоская форма', () => {
  it('непустой keywords — использует', () => {
    assert.equal(
      definitionUsesKeywords({ keywords: 'cache member', keyword_scope: ['title'] }),
      true,
    );
  });

  it('пустой и пробельный keywords — не использует', () => {
    assert.equal(definitionUsesKeywords({ keywords: '', keyword_scope: ['title'] }), false);
    assert.equal(definitionUsesKeywords({ keywords: '   ' }), false);
    assert.equal(definitionUsesKeywords({ keyword_scope: ['title'] }), false);
  });
});

describe('definitionUsesKeywords: AST-форма', () => {
  it('лист keywords в корне — использует', () => {
    assert.equal(
      definitionUsesKeywords(
        astRoot(keywordLeaf(['title'], 'cache member')),
      ),
      true,
    );
  });

  it('лист keywords во вложенной группе — использует', () => {
    assert.equal(
      definitionUsesKeywords(
        astRoot({
          op: 'and',
          children: [
            { entity: { kind: 'type' }, operator: 'eq', value: 'type-id' },
            keywordLeaf(['title', 'synonyms'], 'cache member'),
          ],
        }),
      ),
      true,
    );
  });

  it('вложенность в or/not — использует', () => {
    assert.equal(
      definitionUsesKeywords(
        astRoot({
          op: 'or',
          children: [
            { entity: { kind: 'type' }, operator: 'eq', value: 'type-id' },
            {
              op: 'not',
              children: [{ entity: { kind: 'trashed' }, operator: 'eq', value: false }],
            },
            keywordLeaf(['title'], 'cache'),
          ],
        }),
      ),
      true,
    );
  });

  it('AST-токен в значении — использует', () => {
    assert.equal(
      definitionUsesKeywords(astRoot(keywordLeaf(['title'], { token: '$thought.title' }))),
      true,
    );
  });

  it('отключённый лист: пустая область — не использует', () => {
    assert.equal(definitionUsesKeywords(astRoot(keywordLeaf([], 'cache member'))), false);
  });

  it('отключённый лист: области нет — не использует', () => {
    assert.equal(
      definitionUsesKeywords(astRoot({ entity: { kind: 'keywords' }, operator: 'matches', value: 'x' })),
      false,
    );
  });

  it('отключённый лист: значения нет или оно пустое — не использует', () => {
    assert.equal(definitionUsesKeywords(astRoot(keywordLeaf(['title'], ''))), false);
    assert.equal(definitionUsesKeywords(astRoot(keywordLeaf(['title'], '   '))), false);
    assert.equal(
      definitionUsesKeywords(astRoot({ entity: { kind: 'keywords', scope: ['title'] }, operator: 'matches' })),
      false,
    );
  });

  it('AST без keywords — не использует', () => {
    assert.equal(
      definitionUsesKeywords(
        astRoot({ entity: { kind: 'type' }, operator: 'eq', value: 'type-id' }),
      ),
      false,
    );
    assert.equal(definitionUsesKeywords({ version: 1, filter: { op: 'and', children: [] } }), false);
  });
});

describe('definitionUsesKeywords: посторонние формы', () => {
  it('не объект — не использует', () => {
    assert.equal(definitionUsesKeywords(undefined), false);
    assert.equal(definitionUsesKeywords(null), false);
    assert.equal(definitionUsesKeywords('keywords: cache member'), false);
    assert.equal(definitionUsesKeywords(42), false);
  });

  it('пустой объект — не использует', () => {
    assert.equal(definitionUsesKeywords({}), false);
  });
});
