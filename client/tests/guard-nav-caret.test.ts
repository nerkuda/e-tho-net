/**
 * Сторож владения навигационной кареткой (ТП 5, ADR `d99c9d78`, требования
 * `0a3a15d4`/`85770e64`, задача `f7a733e6`).
 *
 * Правила, которых не было в сторожах других задач:
 *  1) контейнер каретки объявляют только фасады: `lib/ui/**` и три названных
 *     поверхности (панель «Задачи», панель выделения, календарь). Экран,
 *     регистрирующий свой контейнер, заводит второй «текущий» мимо
 *     `lib/ui/current-element.ts`;
 *  2) собственную курсорную рамку (`kbd-cursor`) рисуют только владельцы карты
 *     и дерева («Структуры») — по ADR `d99c9d78` п.4 на карте каретку исполняет
 *     существующая курсорная рамка, туда модуль не вмешивается. Третий экран с
 *     таким классом — своя каретка в обход `lib/ui`;
 *  3) `aria-activedescendant` выставляют фасады `lib/**`: экран или канва,
 *     ставящие его сами, обходят владельца состояния «текущий».
 *
 * Что покрыто ДРУГИМИ сторожами (не дублируется здесь): класс и правило
 * `.ui-caret-frame` — `guard-caret-module.test.ts`; «каретка не рисуется на
 * узле с focus-ring» — поведенческие тесты `current-element.test.ts`;
 * двухрамочность — `guard-two-frame-nav.test.ts`.
 *
 * Детекторы проверяются синтетическими пробами: сторож обязан уметь краснеть.
 * Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import { listSourceFiles, stripSourceComments, selfSourceAnchorSuite } from './guard-helpers.js';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');

/** Все модули рендерера (без комментариев): путь от `renderer/` → код. */
function readAll(): Map<string, string> {
  const files = new Map<string, string>();
  for (const abs of listSourceFiles(RENDERER, { extensions: ['.ts'] })) {
    const rel = path.relative(RENDERER, abs).split(path.sep).join('/');
    files.set(rel, stripSourceComments(fs.readFileSync(abs, 'utf8')));
  }
  return files;
}

/** Файл — фасад `lib/ui` (единственный владелец каретки). */
function isUiFacade(rel: string): boolean {
  return rel.startsWith('lib/ui/');
}

/**
 * Поверхности, которым разрешено объявлять свой контейнер каретки: это не
 * экраны и не дублирование `lib/ui` — панель «Задачи», панель выделения и
 * календарь ведут roving-каретку своего списка (элемент `af1b8485` п.8,
 * задача `fd6aa128`), потому что список принадлежит им, а не фасаду.
 */
const CONTAINER_OWNERS: Readonly<Record<string, string>> = {
  'editor/tasks-panel.ts': 'панель задач редактора ведёт roving-каретку своего списка',
  'selection/selection.ts': 'панель выделения ведёт roving-каретку своего списка',
  'lib/month-calendar.ts': 'календарь ведёт roving-каретку по дням сетки',
};

/** Нарушения правила «контейнер каретки — только у фасада/названной поверхности». */
function containerOwnerProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, code] of sources) {
    if (isUiFacade(rel) || rel in CONTAINER_OWNERS) continue;
    if (/\bregisterCaretContainer\s*\(/.test(code)) {
      problems.push(
        `${rel}: свой контейнер каретки — объявляй через фасад или добавь причину в сторож`,
      );
    }
  }
  return problems;
}

/**
 * Владельцы курсорной рамки карты/дерева (`kbd-cursor`): по ADR `d99c9d78` п.4
 * на карте роль каретки исполняет существующая курсорная рамка, а «Структуры»
 * используют тот же сборщик. Новый владелец — вторая каретка мимо `lib/ui`.
 */
const CURSOR_FRAME_OWNERS: Readonly<Record<string, string>> = {
  'canvas/kbd-nav.ts': 'курсорная рамка карты (ADR d99c9d78 п.4)',
  'screens/structures/kbd-nav.ts': 'курсорная рамка дерева «Структур» — тот же сборщик каретки',
};

/** Класс курсорной рамки как ТОКЕН строки: `kbd-cursor`, не `kbd-cursor-x`. */
const CURSOR_CLASS_TOKEN = /(['"`])kbd-cursor\1/;

/** Нарушения правила «своя курсорная рамка — только у карты и дерева». */
function cursorFrameOwnerProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, code] of sources) {
    if (isUiFacade(rel) || rel in CURSOR_FRAME_OWNERS) continue;
    if (CURSOR_CLASS_TOKEN.test(code)) {
      problems.push(`${rel}: класс kbd-cursor вне владельцев карты/дерева (ADR d99c9d78 п.4)`);
    }
  }
  return problems;
}

/**
 * Нарушения правила «aria-activedescendant выставляет фасад». Легальные места —
 * `lib/**` (фасады `lib/ui` и lib-виджеты со своим списком: палитра команд,
 * редактор сочетаний); экран, ставящий атрибут сам, ведёт второй «текущий».
 */
function activeDescendantProblems(sources: ReadonlyMap<string, string>): string[] {
  const problems: string[] = [];
  for (const [rel, code] of sources) {
    if (rel.startsWith('lib/')) continue;
    if (/aria-activedescendant/.test(code)) {
      problems.push(`${rel}: aria-activedescendant выставляет только фасад lib/**`);
    }
  }
  return problems;
}

describe('guard-nav-caret: контейнер каретки объявляет фасад', () => {
  const sources = readAll();

  it('экран не регистрирует свой контейнер каретки', () => {
    const problems = containerOwnerProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('каждая названная поверхность действительно объявляет контейнер', () => {
    for (const rel of Object.keys(CONTAINER_OWNERS)) {
      const code = sources.get(rel);
      assert.ok(code !== undefined, `${rel}: файла нет — обнови инвентарь владельцев`);
      assert.match(
        code,
        /\bregisterCaretContainer\s*\(/,
        `${rel}: запись инвентаря устарела — контейнер больше не объявляется`,
      );
    }
  });

  it('детектор краснеет на контейнере в экранном модуле', () => {
    assert.deepEqual(
      containerOwnerProblems(
        new Map([
          ['lib/ui/list.ts', 'registerCaretContainer({});'],
          ['selection/selection.ts', 'registerCaretContainer({});'],
          ['screens/chronicle/feed.ts', 'registerCaretContainer({});'],
        ]),
      ),
      [
        'screens/chronicle/feed.ts: свой контейнер каретки — объявляй через фасад или добавь причину в сторож',
      ],
    );
  });
});

describe('guard-nav-caret: курсорная рамка и aria-activedescendant', () => {
  const sources = readAll();

  it('свою курсорную рамку рисуют только карта и дерево «Структур»', () => {
    const problems = cursorFrameOwnerProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('экраны и канва не выставляют aria-activedescendant сами', () => {
    const problems = activeDescendantProblems(sources);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детекторы краснеют на второй каретке экрана', () => {
    assert.deepEqual(
      cursorFrameOwnerProblems(
        new Map([
          ['canvas/kbd-nav.ts', "const CURSOR_CLS = 'kbd-cursor';"],
          ['screens/events/events.ts', "row.classList.add('kbd-cursor');"],
        ]),
      ),
      ['screens/events/events.ts: класс kbd-cursor вне владельцев карты/дерева (ADR d99c9d78 п.4)'],
    );
    assert.deepEqual(
      activeDescendantProblems(
        new Map([
          ['lib/ui/tree.ts', "root.setAttribute('aria-activedescendant', id);"],
          ['lib/shortcut-editor.ts', "list.setAttribute('aria-activedescendant', id);"],
          ['screens/structures/structures.ts', "row.setAttribute('aria-activedescendant', id);"],
        ]),
      ),
      ['screens/structures/structures.ts: aria-activedescendant выставляет только фасад lib/**'],
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '222a202f5293a982';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'экран не регистрирует свой контейнер каретки', hash: 'ad5d030812651b4e' },
  { name: 'каждая названная поверхность действительно объявляет контейнер', hash: '0778a53efc31c173' },
  { name: 'детектор краснеет на контейнере в экранном модуле', hash: 'f5ed55d6a9c45e3a' },
  { name: 'свою курсорную рамку рисуют только карта и дерево «Структур»', hash: 'e99f8702f1d80d5d' },
  { name: 'экраны и канва не выставляют aria-activedescendant сами', hash: '9cacccc70bbbfb2f' },
  { name: 'детекторы краснеют на второй каретке экрана', hash: '13b52ea445f705b2' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-nav-caret.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
