/**
 * Модификаторные Enter волны 3 миграции на диспетчер сочетаний (задача
 * fd3d84f4, повторная приёмка; перевод на реестр — задача 7a262f49).
 * Прежние локальные обработчики реагировали на `event.key === 'Enter'`
 * НЕЗАВИСИМО от модификаторов; после перевода на `lib/keymap.ts` (диспетчер
 * сопоставляет набор модификаторов точно) сочетания выражены умолчаниями
 * записей реестра действий — `modifierChordVariants('Enter')`.
 *
 * Поведенческие тесты восстановленных мест — в `add-dialog.test.ts`
 * (поле и строки кандидатов), `structures-expanded-kbd-nav.test.ts` (список),
 * `canvas-editor-frames.test.ts` (карта) и `chronicle-record-title.test.ts`
 * (поле заголовка). Здесь — якорные проверки остальных четырёх мест волны 3,
 * которые монтируются только целиком (поиск карты, строки дифа слоёв, грид
 * отборов, inline-переименование полки), и карты: контексты ссылаются на
 * записи реестра, а умолчания покрывают все подмножества модификаторов.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

function source(rel: string): string {
  return readFileSync(path.join(RENDERER, ...rel.split('/')), 'utf8');
}

const { UI_KEYMAP_ACTION_DEFS } = await import('../src/renderer/lib/action-registry.js');
const { modifierChordVariants } = await import('../src/renderer/lib/keymap-chords.js');

const defaults = new Map<string, readonly string[]>(
  UI_KEYMAP_ACTION_DEFS.map((action) => [action.id, action.defaultChords]),
);

function chordsOf(actionId: string): readonly string[] {
  const chords = defaults.get(actionId);
  assert.ok(chords !== undefined, `${actionId}: запись реестра не найдена`);
  return chords;
}

/** Место волны 3: файл, команда диспетчера и человекочитаемое имя. */
const WAVE3_SITES: ReadonlyArray<{ rel: string; command: string; what: string }> = [
  { rel: 'search/search.ts', command: 'search.enter', what: 'поле поиска карты' },
  { rel: 'screens/layers.ts', command: 'layers.diff.open', what: 'строки построчного дифа слоёв' },
  {
    rel: 'screens/thought-type/views-tab.ts',
    command: 'viewsTab.open',
    what: 'грид отборов типа мысли',
  },
  {
    rel: 'screens/publications/publications.ts',
    command: 'publications.shelf.rename.commit',
    what: 'inline-переименование полки',
  },
];

describe('волна 3: Enter-привязки выражены реестром действий (fd3d84f4, 7a262f49)', () => {
  for (const site of WAVE3_SITES) {
    it(`${site.what} (${site.rel}) строит привязки на все подмножества модификаторов`, () => {
      const text = source(site.rel);
      assert.ok(
        text.includes(`binding('${site.command}'`),
        `${site.rel}: команда ${site.command} обязана идти через запись реестра`,
      );
      // Чистый `chord: 'Enter'` — признак невосстановленной семантики (модификаторы
      // теряются). Механизмные места (Escape и т.п.) трогать не требуется.
      assert.doesNotMatch(
        text,
        /chord: 'Enter'/,
        `${site.rel}: не осталось чистого Enter — иначе Shift/Alt/Meta+Enter теряются`,
      );
      assert.deepEqual(
        [...chordsOf(site.command)].sort(),
        [...modifierChordVariants('Enter')].sort(),
        `${site.command}: умолчание покрывает все подмножества модификаторов`,
      );
    });
  }

  it('карта: Ctrl/Meta+Enter фокусируют курсор, прочие модификаторы — открывают мысль', () => {
    const text = source('canvas/kbd-nav.ts');
    assert.ok(
      text.includes("binding('canvas.focusCursor'"),
      'карта: привязка фокуса — запись реестра',
    );
    assert.ok(text.includes("binding('canvas.open'"), 'карта: привязка открытия — запись реестра');
    assert.doesNotMatch(
      text,
      /chord: 'Ctrl\+Enter'/,
      'нет отдельной одноразовой привязки Ctrl+Enter',
    );

    const all = modifierChordVariants('Enter');
    const withCommand = all.filter((chord) => chord.includes('Ctrl+') || chord.includes('Meta+'));
    const plain = all.filter((chord) => !(chord.includes('Ctrl+') || chord.includes('Meta+')));
    assert.deepEqual(
      [...chordsOf('canvas.focusCursor')].sort(),
      [...withCommand].sort(),
      'Ctrl/Meta-Enter — canvas.focusCursor (как прежде)',
    );
    assert.deepEqual(
      [...chordsOf('canvas.open')].sort(),
      [...plain].sort(),
      'прочие модификаторы — canvas.open',
    );
  });
});
