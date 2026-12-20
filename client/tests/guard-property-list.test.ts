/**
 * Сторож общего списка свойств (задача 6ebde54e, версия 0.8.2).
 *
 * Правила, введённые задачей:
 *  1. Список свойств — один общий модуль `lib/property-list.ts`; параллельных
 *     построителей строк в экранах нет (`buildAttachEntries` исчез,
 *     локальные сортировка/фильтр реестра исчезли).
 *  2. В строках списка нет кнопки-крестика удаления — удаление живёт в
 *     контекстном меню.
 *  3. Команда меню «Мыслесеть» называется «Свойства» (не «Свойства и связи»).
 *
 * Мета-стандарт «Правило без теста-сторожа не считается введённым»; сторож
 * подключён зелёным в том же изменении, которое вводит правила.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it } from 'node:test';

import { assertGuardClean, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER_ROOT = resolve(import.meta.dirname, '..', 'src', 'renderer');

describe('сторож общего списка свойств (задача 6ebde54e)', () => {
  it('в экранах нет параллельных построителей/фильтров списка свойств', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'second-property-row-builder',
        description:
          'второй построитель строк свойств: список строится общим модулем ' +
          'lib/property-list.ts (buildPropertyListRows), локальные — запрещены',
        pattern: /(?:export\s+)?function\s+(?:buildAttachEntries|attachEntryBlockReason|sortRegistryRows|annotateRows|filterRegistryRows)\b/,
      },
    ]);
  });

  it('в строках списка нет кнопки-крестика удаления', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'property-list-delete-cross',
        description:
          'крестик удаления в строке общего списка свойств: удаление — командой ' +
          'контекстного меню, а не кнопкой (задача 6ebde54e, требование 8)',
        pattern: /button\('✕'/,
        include: (rel) => rel === 'lib/property-list.ts',
      },
    ]);
  });

  it('команда меню «Мыслесеть» называется «Свойства»', () => {
    assertGuardClean(RENDERER_ROOT, [
      {
        name: 'property-menu-old-label',
        description:
          'старая подпись «Свойства и связи»: в 0.8.2 команда снова «Свойства» ' +
          '(задача 6ebde54e)',
        pattern: /'Свойства и связи'/,
        include: (rel) => rel === 'screens/workspace-menus.ts',
      },
    ]);
  });

  it('оба потребителя берут список из общего модуля', () => {
    for (const file of ['screens/property-manager.ts', 'screens/type-manager.ts']) {
      const src = readFileSync(resolve(RENDERER_ROOT, file), 'utf8');
      assert.ok(
        src.includes("from '../lib/property-list.js'"),
        `${file} импортирует общий список свойств`,
      );
      assert.ok(src.includes('buildPropertyList({'), `${file} собирает список общим компонентом`);
    }
  });

  it('исключение присутствующих — новый ОПЦИОНАЛЬНЫЙ параметр списка (626b29bd)', () => {
    const lib = readFileSync(resolve(RENDERER_ROOT, 'lib', 'property-list.ts'), 'utf8');
    // Параметр объявлен в опциях компонента и применяется ко ВСЕЙ выдаче.
    assert.match(lib, /excludeRow\?:\s*\(row: PropertyListRow\)\s*=>\s*boolean/, 'опция excludeRow в API');
    assert.match(
      lib,
      /sortPropertyListRows\(excludePropertyListRows\(allRows, opts\.excludeRow\)\)/,
      'исключение до сортировки/фильтра',
    );
    assert.match(lib, /const isExcluded = \(row: PropertyListRow\): boolean => opts\.excludeRow\?\.\(row\) === true;/, 'предикат потребителя');
    // Существующие потребители не передают опцию — их поведение не изменилось.
    for (const file of ['screens/property-manager.ts', 'screens/type-manager.ts']) {
      const src = readFileSync(resolve(RENDERER_ROOT, file), 'utf8');
      assert.ok(!src.includes('excludeRow'), `${file} не использует исключение — прежнее поведение`);
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'bc979ddc10bbb04b';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'в экранах нет параллельных построителей/фильтров списка свойств', hash: '90495a2687cee9a9' },
  { name: 'в строках списка нет кнопки-крестика удаления', hash: '9912538fa5112b0e' },
  { name: 'команда меню «Мыслесеть» называется «Свойства»', hash: '2d53a7c4e65dcc7c' },
  { name: 'оба потребителя берут список из общего модуля', hash: '14a92e4b1ff68087' },
  { name: 'исключение присутствующих — новый ОПЦИОНАЛЬНЫЙ параметр списка (626b29bd)', hash: '6af332115b4e387b' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-property-list.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
