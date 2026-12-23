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
 *     `fp-hidden` каркаса;
 *  6) каждый экран с панелью отбора регистрирует рукоятку прыжка Ctrl+Shift+O
 *     (`registerFilterPanelsControl`: доступность/показ/panelId) и снимает её
 *     в teardown — иначе действие `panel.jump.filters` навсегда недоступно.
 *
 * Детекторы проверяются синтетическими пробами: сторож обязан краснеть на
 * удалении объявления, снятия панели или подписи (мутационная проверка
 * задания). Входит в обычный прогон `npm -w @etn/client test`.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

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
    root: 'resultsArea',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    id: 'screen.chronicle',
    labelKey: 'panel.chronicle',
    root: 'feedWrap',
  },
  {
    file: 'screens/timelapse/timelapse.ts',
    id: 'screen.timelapse',
    labelKey: 'panel.timelapse',
    // Волна 1 (задача f94af44b): центральная область — заглушка холста;
    // хост вида (`.canvas`) несёт фон карты, панель — сам холст.
    root: 'canvasRoot',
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

/**
 * Рукоятки прыжка в панель отборов (требование `0c1e12f6`, задача `b2238b7c`):
 * Ctrl+Shift+O исполняет `jumpToFilterPanels` — он находит рукоятку активного
 * экрана, показывает скрытую панель (`show`) и входит в неё (`panelId`).
 * Экран, не зарегистрировавший рукоятку, оставляет действие `enabled: false` —
 * клавиша молчит; живой сценарий покрывает не все экраны, поэтому регистрацию
 * и снятие стережёт этот тест (мутация верификатора: заглушка регистрации в
 * `activity.ts` оставляла 7065/7065 зелёными).
 */
const FILTER_HANDLES = [
  {
    file: 'screens/structures/structures.ts',
    view: 'structures',
    frame: 'structuresFrame',
    panelId: 'screen.structures.filters',
  },
  {
    file: 'screens/chronicle/chronicle.ts',
    view: 'chronicle',
    frame: 'filterFrame',
    panelId: 'screen.chronicle.filters',
  },
  {
    file: 'screens/activity/activity.ts',
    view: 'activity',
    frame: 'activityFrame',
    panelId: 'screen.activity.filters',
  },
] as const;

/**
 * Нарушения рукоятки: нет регистрации, доступность не привязана к экрану,
 * `show` не снимает скрытие каркаса, чужой `panelId`, рукоятка не снимается
 * в teardown.
 */
function filterHandleProblems(
  handles: ReadonlyArray<(typeof FILTER_HANDLES)[number] & { text: string }>,
): string[] {
  const problems: string[] = [];
  for (const handle of handles) {
    if (handle.text === '') {
      problems.push(`${handle.file}: файл не найден`);
      continue;
    }
    if (!/registerFilterPanelsControl\(\{/.test(handle.text)) {
      problems.push(`${handle.file}: не регистрирует рукоятку registerFilterPanelsControl`);
    } else {
      const available = new RegExp(
        `isAvailable:\\s*\\(\\)\\s*=>\\s*store\\.state\\.activeView\\s*===\\s*'${escapeRegExp(handle.view)}'`,
      );
      if (!available.test(handle.text)) {
        problems.push(
          `${handle.file}: рукоятка отборов должна быть доступна только на экране '${handle.view}'`,
        );
      }
      const show = new RegExp(
        `show:\\s*\\(\\)\\s*=>\\s*\\{[\\s\\S]{0,200}?` +
          `${escapeRegExp(handle.frame)}\\??\\.setHidden\\(false\\);`,
      );
      if (!show.test(handle.text)) {
        problems.push(
          `${handle.file}: show рукоятки не снимает скрытие каркаса (${handle.frame}.setHidden(false))`,
        );
      }
      const panelId = new RegExp(`panelId:\\s*\\(\\)\\s*=>\\s*'${escapeRegExp(handle.panelId)}'`);
      if (!panelId.test(handle.text)) {
        problems.push(`${handle.file}: panelId рукоятки должен быть '${handle.panelId}'`);
      }
    }
    if (!/releaseFiltersControl\(\);/.test(handle.text)) {
      problems.push(`${handle.file}: рукоятка отборов не снимается в teardown`);
    }
  }
  return problems;
}

describe('guard-screen-panels: рукоятки прыжка в отборы (Ctrl+Shift+O)', () => {
  function readFilterHandles(): Array<(typeof FILTER_HANDLES)[number] & { text: string }> {
    return FILTER_HANDLES.map((handle) => ({
      ...handle,
      text: fs.readFileSync(path.join(RENDERER, handle.file), 'utf8'),
    }));
  }

  it('каждый экран регистрирует рукоятку отборов и снимает её в teardown', () => {
    const problems = filterHandleProblems(readFilterHandles());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('детектор краснеет на заглушке регистрации, чужом panelId и без снятия', () => {
    const good = readFilterHandles();
    assert.deepEqual(filterHandleProblems(good), []);

    // Мутация приёмки: регистрация в activity заменена заглушкой с той же формой.
    const stubbed = good.map((handle) =>
      handle.file === 'screens/activity/activity.ts'
        ? {
            ...handle,
            text: handle.text.replace(
              'const releaseFiltersControl = registerFilterPanelsControl({',
              'const releaseFiltersControl = ((_control: unknown) => () => undefined)({',
            ),
          }
        : handle,
    );
    assert.ok(
      filterHandleProblems(stubbed).some((problem) =>
        problem.includes('registerFilterPanelsControl'),
      ),
      'заглушка регистрации обязана краснить',
    );

    const wrongPanel = good.map((handle) =>
      handle.file === 'screens/chronicle/chronicle.ts'
        ? {
            ...handle,
            text: handle.text.replace(
              "panelId: () => 'screen.chronicle.filters'",
              "panelId: () => 'screen.chronicle'",
            ),
          }
        : handle,
    );
    assert.ok(
      filterHandleProblems(wrongPanel).some((problem) =>
        problem.includes("'screen.chronicle.filters'"),
      ),
      'чужой panelId рукоятки обязан краснить',
    );

    const withoutRelease = good.map((handle) =>
      handle.file === 'screens/structures/structures.ts'
        ? { ...handle, text: handle.text.replace(/ {4}releaseFiltersControl\(\);\r?\n/, '') }
        : handle,
    );
    assert.ok(
      filterHandleProblems(withoutRelease).some((problem) => problem.includes('не снимается')),
      'отсутствующее снятие рукоятки обязано краснить',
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
const SELF_SOURCE_SKELETON_HASH = 'eaf67e22d5d82b0e';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'каждый экран объявляет свою панель с подписью и снимает её в teardown', hash: '632a75b816c39ed8' },
  { name: 'подписи панелей есть во всех трёх словарях (ru/en/zh)', hash: '3d208a3c7466a277' },
  { name: 'id экранных панелей не повторяются и не совпадают с панелями хрома', hash: '1b2697a07f6d1ef4' },
  { name: 'детектор краснеет на удалении объявления, снятия панели, корня и подписи', hash: 'f12a4211e667d60a' },
  { name: 'на каждом экране с каркасом: объявление, корень, isHidden и снятие', hash: 'b72682f15f4a4588' },
  { name: 'подпись «Отборы» есть во всех трёх словарях', hash: '444d1575641fd816' },
  { name: 'детектор краснеет без isHidden по каркасу и без снятия панели', hash: '53054c4b1f1f6fa7' },
  { name: 'панели объявлены с подписью, корнем, состоянием свёртки и снятием', hash: '3c05f90a17f34b0c' },
  { name: 'подписи отдельных панелей есть во всех трёх словарях', hash: '64e3ff05165c9963' },
  { name: 'id панелей уникальны во всех списках', hash: '9259670f77635ea6' },
  { name: 'детектор краснеет без объявления, состояния свёртки, снятия и подписи', hash: 'f71f0802af39c262' },
  { name: 'каждый экран регистрирует рукоятку отборов и снимает её в teardown', hash: '9a7d4dfaeded2012' },
  { name: 'детектор краснеет на заглушке регистрации, чужом panelId и без снятия', hash: 'd327b9104b2cc382' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-screen-panels.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
