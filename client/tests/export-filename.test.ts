/**
 * Имя файла экспорта для диалога сохранения (задача 3335ed37, ошибка
 * 03705143): расширение по Content-Type дописывается, только если у имени
 * своего расширения ещё нет. Иначе имя джобы публикации `<slug>.zip`
 * склеивалось с `.etnx` (расширение графового zip-экспорта).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { resolveExportFilename } from '../src/main/ipc/handlers.js';

describe('resolveExportFilename', () => {
  it('сохраняет готовое расширение имени джобы', () => {
    assert.equal(
      resolveExportFilename('moya-publikaciya.zip', 'application/zip'),
      'moya-publikaciya.zip',
    );
    assert.equal(
      resolveExportFilename('moya-publikaciya.md', 'text/markdown; charset=utf-8'),
      'moya-publikaciya.md',
    );
  });

  it('дописывает расширение по Content-Type, когда его нет в имени', () => {
    assert.equal(resolveExportFilename('etnx-123', 'application/zip'), 'etnx-123.etnx');
    assert.equal(resolveExportFilename('publication', 'text/markdown; charset=utf-8'), 'publication.md');
    assert.equal(resolveExportFilename('publication', 'text/html; charset=utf-8'), 'publication.html');
  });

  it('пустое имя заменяется на export с расширением', () => {
    assert.equal(resolveExportFilename('', 'application/zip'), 'export.etnx');
    assert.equal(resolveExportFilename('   ', 'application/pdf'), 'export.pdf');
  });
});
