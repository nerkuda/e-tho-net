/**
 * Юнит-тесты помощника границы `isBoundaryDirInsideDataDir` (ошибка 75d37f9b):
 * сам каталог границы (`exports`/`imports`/`attachments`) обязан лежать внутри
 * реального пути `dataDir`.
 *
 * Правила, которые держат тест (снятие каждого краснит прогон):
 *   * обычный каталог внутри `dataDir` и отсутствующий каталог с существующим
 *     предком внутри — `true`;
 *   * каталог-сосед с общим префиксом (`<dataDir>-evil`) — `false` (сравнение
 *     пути идёт по границе сегмента, а не `startsWith` без разделителя);
 *   * битая/нечитаемая ссылка — `false` (fail-closed: `lstat` видит запись, а
 *     `realpath` её не раскрывает);
 *   * junction/симлинк каталога наружу — `false`;
 *   * отсутствующий предок снаружи и полностью отсутствующий путь — `false`;
 *   * трейлинг-слэш и регистр буквы диска (Windows) — `true`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { isBoundaryDirInsideDataDir } from '../src/domain/attachment-path.js';

const JUNCTION_TYPE = process.platform === 'win32' ? 'junction' : 'dir';

describe('isBoundaryDirInsideDataDir: каталог границы внутри dataDir (75d37f9b)', () => {
  let root: string;
  let dataDir: string;
  let outsideDir: string;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'etn-boundary-'));
    dataDir = path.join(root, 'data');
    outsideDir = path.join(root, 'outside');
    mkdirSync(dataDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('обычный каталог внутри dataDir — true', () => {
    const attachments = path.join(dataDir, 'attachments');
    mkdirSync(attachments, { recursive: true });
    assert.equal(isBoundaryDirInsideDataDir(attachments, dataDir), true);
    assert.equal(isBoundaryDirInsideDataDir(dataDir, dataDir), true);
  });

  it('отсутствующий каталог границы при существующем предке внутри dataDir — true', () => {
    const missing = path.join(dataDir, 'absent-parent', 'attachments');
    assert.equal(isBoundaryDirInsideDataDir(missing, dataDir), true);
  });

  it('отсутствующий каталог границы при предке снаружи — false', () => {
    const missing = path.join(outsideDir, 'absent-parent', 'attachments');
    assert.equal(isBoundaryDirInsideDataDir(missing, dataDir), false);
  });

  it('полностью отсутствующий путь — false', () => {
    const volumeRoot = path.parse(root).root;
    const absent = path.join(volumeRoot, `etn-absent-${randomUUID()}`, 'attachments');
    assert.equal(isBoundaryDirInsideDataDir(absent, dataDir), false);
  });

  it('префиксный сосед dataDir-evil — false (граница сегмента, не startsWith)', () => {
    const evil = `${dataDir}-evil`;
    mkdirSync(evil, { recursive: true });
    assert.equal(isBoundaryDirInsideDataDir(evil, dataDir), false);
    const evilNested = path.join(evil, 'attachments');
    assert.equal(isBoundaryDirInsideDataDir(evilNested, dataDir), false);
  });

  it('битая ссылка каталога границы — false (fail-closed)', () => {
    const gone = path.join(root, 'gone');
    mkdirSync(gone, { recursive: true });
    const broken = path.join(dataDir, 'attachments');
    symlinkSync(gone, broken, JUNCTION_TYPE);
    rmSync(gone, { recursive: true, force: true });
    assert.equal(isBoundaryDirInsideDataDir(broken, dataDir), false);
  });

  it('junction/симлинк каталога границы наружу — false', () => {
    const escaped = path.join(dataDir, 'attachments');
    symlinkSync(outsideDir, escaped, JUNCTION_TYPE);
    assert.equal(isBoundaryDirInsideDataDir(escaped, dataDir), false);
    assert.equal(isBoundaryDirInsideDataDir(path.join(escaped, 'nested'), dataDir), false);
  });

  it('трейлинг-слэш у обоих путей — true', () => {
    const attachments = path.join(dataDir, 'attachments');
    mkdirSync(attachments, { recursive: true });
    assert.equal(
      isBoundaryDirInsideDataDir(`${attachments}${path.sep}`, `${dataDir}${path.sep}`),
      true,
    );
  });

  it(
    'регистр буквы диска dataDir не важен (Windows)',
    { skip: process.platform !== 'win32' ? 'буква диска — только Windows' : false },
    () => {
      const attachments = path.join(dataDir, 'attachments');
      mkdirSync(attachments, { recursive: true });
      const drive = dataDir[0]!;
      const flipped = (drive === drive.toLowerCase() ? drive.toUpperCase() : drive.toLowerCase()) + dataDir.slice(1);
      assert.notEqual(flipped, dataDir);
      assert.equal(isBoundaryDirInsideDataDir(attachments, flipped), true);
    },
  );

  it('пустые пути — false', () => {
    assert.equal(isBoundaryDirInsideDataDir('', dataDir), false);
    assert.equal(isBoundaryDirInsideDataDir(dataDir, ''), false);
  });
});
