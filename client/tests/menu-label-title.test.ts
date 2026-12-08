/**
 * Регресс-тест ошибки f27bbfb0: подписи пунктов меню, которые не помещаются в
 * колонку (её сужает колонка сочетания справа), получают всплывающую подсказку
 * с ПОЛНЫМ названием; поместившиеся подписи подсказки не получают.
 *
 * Проверяется решение `menuLabelTooltip` (чистая функция: обрезка по
 * измеренным ширинам) и проставление подсказок `applyMenuLabelTitles` на
 * дереве строк меню. Сама обрезка раскладкой требует браузера — её доказывает
 * GUI-сценарий `client/scripts/ui-probe.f27bbfb0-comment-menu-labels.scenario.json`
 * (принудительно узкое меню: обрезанные строки получают `title`, поместившиеся
 * — нет).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): { body: ShimElement } {
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    body,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  return { body };
}

let menuModule: any = null;
async function loadMenu(): Promise<any> {
  if (menuModule === null) menuModule = await import('../src/renderer/lib/menu.js');
  return menuModule;
}

/** Метрики подписи: в DOM-шиме раскладки нет, ширины задаются явно. */
function setExtent(label: ShimElement, scrollWidth: number, clientWidth: number): void {
  (label as any).scrollWidth = scrollWidth;
  (label as any).clientWidth = clientWidth;
}

describe('menu: подсказка обрезанной подписи', () => {
  it('menuLabelTooltip: таблица «обрезка → подсказка»', async () => {
    const { menuLabelTooltip } = await loadMenu();
    const cases: Array<{
      title: string;
      text: string;
      extent: { scrollWidth: number; clientWidth: number };
      expected: string | null;
    }> = [
      {
        title: 'подпись шире колонки — полный текст подсказкой',
        text: 'Создать мысль из выделенного',
        extent: { scrollWidth: 203, clientWidth: 166 },
        expected: 'Создать мысль из выделенного',
      },
      {
        title: 'подпись ровно по колонке — подсказки нет',
        text: 'Жирный',
        extent: { scrollWidth: 44, clientWidth: 44 },
        expected: null,
      },
      {
        title: 'подпись уже колонки — подсказки нет',
        text: 'Поиск',
        extent: { scrollWidth: 38, clientWidth: 120 },
        expected: null,
      },
      {
        title: 'пустая подпись — подсказки нет',
        text: '',
        extent: { scrollWidth: 10, clientWidth: 4 },
        expected: null,
      },
    ];
    for (const testCase of cases) {
      assert.equal(
        menuLabelTooltip(testCase.text, testCase.extent),
        testCase.expected,
        testCase.title,
      );
    }
  });

  it('applyMenuLabelTitles: обрезанные строки подписаны, поместившиеся — нет', async () => {
    const { body } = installShim();
    const { applyMenuLabelTitles, showMenuAt } = await loadMenu();
    showMenuAt(10, 10, [
      { label: 'Жирный', actionId: 'comment.bold' },
      { label: 'Создать мысль из выделенного', actionId: 'comment.createFromSelection' },
      { label: 'Переместить строку выше', actionId: 'comment.moveLineUp' },
    ]);
    const root = body.children[body.children.length - 1] as ShimElement;
    const rows = Array.from(root.querySelectorAll('.menu-item')) as ShimElement[];
    assert.equal(rows.length, 3, 'три строки меню');
    const bold = rows[0] as ShimElement;
    const create = rows[1] as ShimElement;
    const move = rows[2] as ShimElement;
    const labelOf = (row: ShimElement): ShimElement =>
      row.querySelector('.menu-item-label') as ShimElement;
    setExtent(labelOf(bold), 44, 166);
    setExtent(labelOf(create), 203, 166);
    setExtent(labelOf(move), 171, 132);

    const titled = applyMenuLabelTitles(root);

    assert.equal(titled, 2, 'подсказку получили ровно две обрезанные строки');
    assert.equal(bold.title, '', 'поместившаяся подпись подсказки не несёт');
    assert.equal(create.title, 'Создать мысль из выделенного', 'полное название обрезанной подписи');
    assert.equal(move.title, 'Переместить строку выше', 'полное название обрезанной подписи');
  });

  it('applyMenuLabelTitles: повторный замер снимает устаревшую подсказку', async () => {
    const { body } = installShim();
    const { applyMenuLabelTitles, showMenuAt } = await loadMenu();
    showMenuAt(10, 10, [{ label: 'Создать мысль из выделенного' }]);
    const root = body.children[body.children.length - 1] as ShimElement;
    const row = root.querySelector('.menu-item') as ShimElement;
    const label = row.querySelector('.menu-item-label') as ShimElement;
    setExtent(label, 203, 166);
    assert.equal(applyMenuLabelTitles(root), 1, 'обрезанная подпись подписана');
    assert.equal(row.title, 'Создать мысль из выделенного');

    setExtent(label, 120, 166);
    assert.equal(applyMenuLabelTitles(root), 0, 'после расширения колонки подсказок нет');
    assert.equal(row.title, '', 'устаревшая подсказка снята');

  });
});
