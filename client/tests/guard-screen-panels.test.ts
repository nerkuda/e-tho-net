/**
 * Сторож экранных панелей центральных областей (ТП 5, элемент `af1b8485`,
 * задача d0b7f292).
 *
 * Правила:
 *  1) центральная область каждого экрана объявлена панелью `declarePanel` с
 *     id `screen.<вид>` и подписью `panel.<вид>`, корень — контейнер именно
 *     этой области (дерево, лента, библиотека, таблица событий), а не весь
 *     экран вместе с панелью отбора;
 *  2) панель снимается в teardown своего экрана (`screenPanel.remove()`), иначе
 *     после размонтирования регион остаётся в обходе F6;
 *  3) подпись есть во всех трёх словарях (ru/en/zh) — регион не остаётся без
 *     доступного имени;
 *  4) отдельные центральные панели одного экрана (af1b8485 п. 8, задача
 *     dadb0706): «Задачи и напоминания» объявлена отдельно от ленты «Дневника»
 *     (сворачиваемая: заголовок-кнопка, тело-список, состояние у панели),
 *     чтение публикации `.pub-doc` — отдельно от библиотеки;
 *  5) панели отборов объявлены с подписью `panel.filters` и `isHidden` по
 *     `fp-hidden` каркаса.
 *
 * Детекторы проверяются синтетическими пробами: сторож обязан краснеть на
 * удалении объявления, снятия панели или подписи (мутационная проверка
 * задания). Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

const RENDERER = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const LOCALES = path.join(RENDERER, 'lib', 'locales');

interface ScreenPanelExpectation {
  /** Модуль экрана, владеющий объявлением. */
  readonly file: string;
  /** Id панели в обходе F6. */
  readonly id: string;
  /** Ключ подписи региона. */
  readonly labelKey: string;
  /** Выражение корня панели — центральная область, не панель отбора. */
  readonly root: string;
}

const SCREEN_PANELS: readonly ScreenPanelExpectation[] = [
  {
    file: 'screens/structures/structures.ts',
    id: 'screen.structures',
    labelKey: 'panel.structures',
    root: 'results',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    id: 'screen.chronicle',
    labelKey: 'panel.chronicle',
    root: 'feedWrap',
  },
  {
    file: 'screens/publications/publications.ts',
    id: 'screen.publications',
    labelKey: 'panel.publications',
    // Библиотека — отдельная панель от чтения (af1b8485 п. 8, задача dadb0706).
    root: 'libraryRoot',
  },
  {
    file: 'screens/activity/activity.ts',
    id: 'screen.activity',
    labelKey: 'panel.activity',
    root: 'results',
  },
];

const LOCALE_FILES = ['ru.ts', 'en.ts', 'zh.ts'] as const;

/**
 * Панели отборов — частично глобальные экранные панели (af1b8485 п. 6, задача
 * 49c66a95): объявлены на каждом экране, где монтируется общий каркас, с одной
 * подписью `panel.filters`. Скрытие каркасом (`fp-hidden`) убирает панель с
 * экрана, поэтому `isHidden` обязан читать состояние каркаса.
 */
const FILTER_PANELS = [
  {
    file: 'screens/structures/structures.ts',
    id: 'screen.structures.filters',
    root: 'panel',
    hiddenOf: 'hostEl',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    id: 'screen.chronicle.filters',
    root: 'filterArea',
    hiddenOf: 'frameHost',
  },
  {
    file: 'screens/activity/activity.ts',
    id: 'screen.activity.filters',
    root: 'panel',
    hiddenOf: 'hostEl',
  },
] as const;

const FILTER_LABEL_KEY = 'panel.filters';

/**
 * Отдельные центральные панели, различающие области одного экрана (af1b8485
 * п. 8, задача dadb0706): «Задачи и напоминания» — отдельно от ленты
 * «Дневника», чтение публикации — отдельно от библиотеки. Сворачиваемая панель
 * задач объявляет заголовок-кнопку, тело и состояние (`getCollapsed`/
 * `setCollapsed`); скрывается из обхода она сама — по `.hidden` предка.
 */
const SPLIT_PANELS = [
  {
    file: 'screens/chronicle/chronicle.ts',
    id: 'chronicle.tasks',
    labelKey: 'tasks.panelTitle',
    root: 'tasksHandle.panelRoot()',
    collapsible: true,
    removeCall: 'tasksScreenPanel.remove()',
  },
  {
    file: 'screens/publications/publications.ts',
    id: 'screen.publications.reader',
    labelKey: 'panel.publicationsReader',
    root: 'docRoot',
    collapsible: false,
    removeCall: 'readerPanel?.remove()',
  },
] as const;

/** Экранирование строки для регулярного выражения. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Нарушения объявлений: нет `declarePanel` с ожидаемыми id/подписью/корнем или
 * панель не снимается в teardown экрана.
 */
function declarationProblems(
  screens: ReadonlyArray<ScreenPanelExpectation & { text: string }>,
): string[] {
  const problems: string[] = [];
  for (const screen of screens) {
    if (screen.text === '') {
      problems.push(`${screen.file}: файл не найден`);
      continue;
    }
    const declaration = new RegExp(
      `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(screen.id)}'` +
        `[\\s\\S]{0,700}?labelKey:\\s*'${escapeRegExp(screen.labelKey)}'`,
    );
    if (!declaration.test(screen.text)) {
      problems.push(`${screen.file}: нет declarePanel с id '${screen.id}' и '${screen.labelKey}'`);
    }
    const root = new RegExp(
      `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(screen.id)}'` +
        `[\\s\\S]{0,700}?root:\\s*${escapeRegExp(screen.root)}\\b`,
    );
    if (!root.test(screen.text)) {
      problems.push(`${screen.file}: корень панели '${screen.id}' должен быть ${screen.root}`);
    }
    if (!/screenPanel\.remove\(\)/.test(screen.text)) {
      problems.push(`${screen.file}: панель '${screen.id}' не снимается в teardown`);
    }
  }
  return problems;
}

/** Нарушения подписей: ключ панели отсутствует в одном из трёх словарей. */
function labelProblems(
  screens: ReadonlyArray<ScreenPanelExpectation>,
  locales: ReadonlyMap<string, string>,
): string[] {
  const problems: string[] = [];
  for (const screen of screens) {
    for (const file of LOCALE_FILES) {
      const text = locales.get(file) ?? '';
      if (!text.includes(`'${screen.labelKey}':`)) {
        problems.push(`locales/${file}: нет подписи '${screen.labelKey}'`);
      }
    }
  }
  return problems;
}

function readScreens(): Array<ScreenPanelExpectation & { text: string }> {
  return SCREEN_PANELS.map((screen) => ({
    ...screen,
    text: fs.readFileSync(path.join(RENDERER, screen.file), 'utf8'),
  }));
}

function readLocales(): Map<string, string> {
  const locales = new Map<string, string>();
  for (const file of LOCALE_FILES) {
    locales.set(file, fs.readFileSync(path.join(LOCALES, file), 'utf8'));
  }
  return locales;
}

describe('guard-screen-panels: центральные области экранов объявлены панелями', () => {
  it('каждый экран объявляет свою панель с подписью и снимает её в teardown', () => {
    const problems = declarationProblems(readScreens());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подписи панелей есть во всех трёх словарях (ru/en/zh)', () => {
    const problems = labelProblems(SCREEN_PANELS, readLocales());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('id экранных панелей не повторяются и не совпадают с панелями хрома', () => {
    const ids = SCREEN_PANELS.map((screen) => screen.id);
    assert.equal(new Set(ids).size, ids.length, 'id экранных панелей должны быть уникальны');
    for (const id of ids) {
      assert.match(id, /^screen\.[a-z]+$/, `id '${id}' — вид screen.<экран>`);
    }
  });

  it('детектор краснеет на удалении объявления, снятия панели, корня и подписи', () => {
    const good = readScreens();
    assert.deepEqual(declarationProblems(good), []);

    const withoutDeclaration = good.map((screen) =>
      screen.file === 'screens/structures/structures.ts'
        ? {
            ...screen,
            text: screen.text.replace(
              /const screenPanel = declarePanel\(\{[\s\S]*?\n {2}\}\);\n/,
              '',
            ),
          }
        : screen,
    );
    assert.ok(
      declarationProblems(withoutDeclaration).some((problem) =>
        problem.includes('screen.structures'),
      ),
      'удалённое объявление обязано краснить',
    );

    const withoutRemove = good.map((screen) =>
      screen.file === 'screens/activity/activity.ts'
        ? { ...screen, text: screen.text.replace('screenPanel.remove();\n', '') }
        : screen,
    );
    assert.ok(
      declarationProblems(withoutRemove).some((problem) => problem.includes('не снимается')),
      'отсутствующее снятие панели обязано краснить',
    );

    const wrongRoot = good.map((screen) =>
      screen.file === 'screens/chronicle/chronicle.ts'
        ? { ...screen, text: screen.text.replace('root: feedWrap', 'root: hostEl') }
        : screen,
    );
    assert.ok(
      declarationProblems(wrongRoot).some((problem) => problem.includes('корень панели')),
      'чужой корень (весь экран вместо ленты) обязан краснить',
    );

    const locales = readLocales();
    const withoutLabel = new Map(locales);
    withoutLabel.set(
      'en.ts',
      (locales.get('en.ts') ?? '').replace("  'panel.activity': 'Activity',\n", ''),
    );
    assert.ok(
      labelProblems(SCREEN_PANELS, withoutLabel).some((problem) =>
        problem.includes("'panel.activity'"),
      ),
      'пропавшая подпись в словаре обязана краснить',
    );
  });
});

describe('guard-screen-panels: панели отборов объявлены экранными панелями', () => {
  function filterPanelProblems(
    panels: ReadonlyArray<(typeof FILTER_PANELS)[number] & { text: string }>,
  ): string[] {
    const problems: string[] = [];
    for (const panel of panels) {
      const declaration = new RegExp(
        `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(panel.id)}'` +
          `[\\s\\S]{0,700}?labelKey:\\s*'${escapeRegExp(FILTER_LABEL_KEY)}'` +
          `[\\s\\S]{0,700}?root:\\s*${escapeRegExp(panel.root)}\\b`,
      );
      if (!declaration.test(panel.text)) {
        problems.push(`${panel.file}: нет declarePanel '${panel.id}' с подписью и корнем`);
      }
      const hidden = new RegExp(
        `isHidden:\\s*\\(\\)\\s*=>\\s*${escapeRegExp(panel.hiddenOf)}` +
          `\\.classList\\.contains\\('fp-hidden'\\)`,
      );
      if (!hidden.test(panel.text)) {
        problems.push(
          `${panel.file}: isHidden панели '${panel.id}' должен читать 'fp-hidden' у ${panel.hiddenOf}`,
        );
      }
      if (!/filtersPanel\.remove\(\)/.test(panel.text)) {
        problems.push(`${panel.file}: панель '${panel.id}' не снимается в teardown`);
      }
    }
    return problems;
  }

  function readFilterPanels(): Array<(typeof FILTER_PANELS)[number] & { text: string }> {
    return FILTER_PANELS.map((panel) => ({
      ...panel,
      text: fs.readFileSync(path.join(RENDERER, panel.file), 'utf8'),
    }));
  }

  it('на каждом экране с каркасом: объявление, корень, isHidden и снятие', () => {
    const problems = filterPanelProblems(readFilterPanels());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подпись «Отборы» есть во всех трёх словарях', () => {
    const locales = readLocales();
    const problems = LOCALE_FILES.filter(
      (file) => !(locales.get(file) ?? '').includes(`'${FILTER_LABEL_KEY}':`),
    ).map((file) => `locales/${file}: нет подписи '${FILTER_LABEL_KEY}'`);
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детектор краснеет без isHidden по каркасу и без снятия панели', () => {
    const good = readFilterPanels();
    assert.deepEqual(filterPanelProblems(good), []);

    const withoutHidden = good.map((panel) =>
      panel.file === 'screens/structures/structures.ts'
        ? {
            ...panel,
            text: panel.text.replace(
              "    isHidden: () => hostEl.classList.contains('fp-hidden'),\n",
              '',
            ),
          }
        : panel,
    );
    assert.ok(
      filterPanelProblems(withoutHidden).some((problem) => problem.includes("'fp-hidden'")),
      'isHidden без состояния каркаса обязан краснить',
    );

    const withoutRemove = good.map((panel) =>
      panel.file === 'screens/chronicle/chronicle.ts'
        ? { ...panel, text: panel.text.replace('filtersPanel.remove();\n', '') }
        : panel,
    );
    assert.ok(
      filterPanelProblems(withoutRemove).some((problem) => problem.includes('не снимается')),
      'отсутствующее снятие панели отборов обязано краснить',
    );
  });
});

describe('guard-screen-panels: отдельные центральные панели (задачи, чтение публикации)', () => {
  function splitPanelProblems(
    panels: ReadonlyArray<(typeof SPLIT_PANELS)[number] & { text: string }>,
  ): string[] {
    const problems: string[] = [];
    for (const panel of panels) {
      const index = panel.text.indexOf(`id: '${panel.id}'`);
      if (index < 0) {
        problems.push(`${panel.file}: нет declarePanel '${panel.id}'`);
        continue;
      }
      const block = panel.text.slice(index, index + 1800);
      if (!block.includes(`labelKey: '${panel.labelKey}'`)) {
        problems.push(`${panel.file}: у панели '${panel.id}' нет подписи '${panel.labelKey}'`);
      }
      if (!new RegExp(`root:\\s*${escapeRegExp(panel.root)}`).test(block)) {
        problems.push(`${panel.file}: корень панели '${panel.id}' должен быть ${panel.root}`);
      }
      if (panel.collapsible) {
        if (!/collapsible:\s*true/.test(block)) {
          problems.push(`${panel.file}: панель '${panel.id}' не объявлена сворачиваемой`);
        }
        if (!/getCollapsed:\s*\(\)\s*=>/.test(block) || !/setCollapsed:\s*\(/.test(block)) {
          problems.push(
            `${panel.file}: у панели '${panel.id}' нет состояния свёрнутости (getCollapsed/setCollapsed)`,
          );
        }
        if (!/headerInteractive:\s*false/.test(block)) {
          problems.push(
            `${panel.file}: у панели '${panel.id}' вход Enter должен идти в строку, а не в кнопку сворачивания`,
          );
        }
      }
      if (!panel.text.includes(panel.removeCall)) {
        problems.push(`${panel.file}: панель '${panel.id}' не снимается в teardown`);
      }
    }
    return problems;
  }

  function readSplitPanels(): Array<(typeof SPLIT_PANELS)[number] & { text: string }> {
    return SPLIT_PANELS.map((panel) => ({
      ...panel,
      text: fs.readFileSync(path.join(RENDERER, panel.file), 'utf8'),
    }));
  }

  it('панели объявлены с подписью, корнем, состоянием свёртки и снятием', () => {
    const problems = splitPanelProblems(readSplitPanels());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подписи отдельных панелей есть во всех трёх словарях', () => {
    const problems = labelProblems(SPLIT_PANELS, readLocales());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('id панелей уникальны во всех списках', () => {
    const ids = [...SCREEN_PANELS, ...FILTER_PANELS, ...SPLIT_PANELS].map((panel) => panel.id);
    assert.equal(new Set(ids).size, ids.length, 'id панелей должны быть уникальны');
  });

  it('детектор краснеет без объявления, состояния свёртки, снятия и подписи', () => {
    const good = readSplitPanels();
    assert.deepEqual(splitPanelProblems(good), []);

    const withoutDeclaration = good.map((panel) =>
      panel.file === 'screens/chronicle/chronicle.ts'
        ? { ...panel, text: panel.text.replace("id: 'chronicle.tasks',", '') }
        : panel,
    );
    assert.ok(
      splitPanelProblems(withoutDeclaration).some((problem) => problem.includes('chronicle.tasks')),
      'удалённое объявление панели задач обязано краснить',
    );

    const withoutCollapse = good.map((panel) =>
      panel.file === 'screens/chronicle/chronicle.ts'
        ? {
            ...panel,
            text: panel.text.replace(
              'getCollapsed: () => tasksPanel?.panelCollapsed() ?? false,',
              '',
            ),
          }
        : panel,
    );
    assert.ok(
      splitPanelProblems(withoutCollapse).some((problem) => problem.includes('getCollapsed')),
      'пропавшее состояние свёрнутости обязано краснить',
    );

    const withoutRemove = good.map((panel) =>
      panel.file === 'screens/publications/publications.ts'
        ? { ...panel, text: panel.text.replace('readerPanel?.remove();', '') }
        : panel,
    );
    assert.ok(
      splitPanelProblems(withoutRemove).some((problem) => problem.includes('не снимается')),
      'отсутствующее снятие панели чтения обязано краснить',
    );

    const locales = new Map(readLocales());
    locales.set(
      'en.ts',
      (locales.get('en.ts') ?? '').replace(
        "  'panel.publicationsReader': 'Publication reading',\n",
        '',
      ),
    );
    assert.ok(
      labelProblems(SPLIT_PANELS, locales).some((problem) =>
        problem.includes("'panel.publicationsReader'"),
      ),
      'пропавшая подпись панели чтения обязана краснить',
    );
  });
});
