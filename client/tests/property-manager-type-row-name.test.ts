/**
 * Имя строки таблицы привязок (ошибка eb3afd06): снимок строки приоритетнее
 * каталога, каталог — резерв, короткий id — последний резерв.
 *
 * Снимок `TypeRowDraft.thoughtTypeName` снимается при появлении строки: в
 * основе тип может быть удалён физически, и ни каталог, ни ответ сервера имени
 * уже не дают. Тест держит приоритеты — на них стоит текст отказа
 * «тип «Тип C» в строке «Типы источников»…», а не короткий id.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { typeRowName } from '../src/renderer/screens/property-manager.js';

const FULL_ID = 'abcdef01-2222-4333-8444-555555555555';

describe('typeRowName: снимок → каталог → короткий id (ошибка eb3afd06)', () => {
  it('снимок имени приоритетнее каталога', () => {
    assert.equal(
      typeRowName({ thoughtTypeId: 'tt-1', thoughtTypeName: 'Тип C' }, [
        { id: 'tt-1', name: 'Тип C переименован' },
      ]),
      'Тип C',
      'строка помнит имя на момент появления: каталог мог переименовать или удалить тип',
    );
  });

  it('без снимка имя берётся из каталога', () => {
    assert.equal(
      typeRowName({ thoughtTypeId: 'tt-1' }, [{ id: 'tt-1', name: 'Тип D' }]),
      'Тип D',
    );
  });

  it('без снимка и каталога — короткий id', () => {
    assert.equal(typeRowName({ thoughtTypeId: FULL_ID }, []), 'abcdef01');
    assert.equal(typeRowName({ thoughtTypeId: 'tt-1' }, []), 'tt-1');
  });
});
