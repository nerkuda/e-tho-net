/**
 * Сторож экранных панелей центральных областей (ТП 5, элемент `af1b8485`,
 * задача d0b7f292).
 *
 * Правила:
 *  1) центральная область каждого экрана объявлена панелью `declarePanel` с
 *     id `screen.<вид>` и подписью `panel.<вид>`, корень — контейнер именно
 *     этой области (дерево, лента, библиотека, таблица событий), а не весь
 *     экран вместе с панелью отбора; вид «Таймлапс» (задача f94af44b) —
 *     `screen.timelapse` с корнем-холстом `canvasRoot`;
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
 * Входит в обычный прогон `npm -w @etn/client test`.
 *
 * **Самопроверка (стандарт f36a5207, раздел «Самопроверка сторожа»).** Логика
 * сторожа — извлечённые чистые функции-детекторы (`declarationProblems`,
 * `localeLabelViolations`, `idViolations`, `panelIdFormatViolations`,
 * `filterPanelProblems`, `splitPanelProblems`, `filterHandleProblems`);
 * фикстурная таблица `SELF_CHECK_CASES` содержит кейсы «должно краснить» и
 * «должно быть чисто» на КАЖДУЮ ветку каждого детектора — один ассерт на кейс;
 * таблица кейсов и линия имён `SELF_CHECK_BASELINE` сверяются двусторонне
 * (`caseLineViolations`); `assert` обёрнут Proxy-счётчиком
 * `selfCheckAssertions`, и на каждый кейс требуется «число проверок > 0»
 * (`assertionCountViolations`, его фикстурные якоря — в таблице). Реальные
 * проверки читают файлы рендерера и словари напрямую (`fs.readFileSync`) и
 * передают текст в те же чистые детекторы, что и фикстуры. Якорный блок
 * `self-source-anchors` (`selfSourceAnchorSuite`) держит полный текст каждого
 * `it(...)` и скелет файла вне `it`; пара взаимных якорных `it` ловит снятие
 * каждого из них.
 *
 * Границы самопроверки (записаны точно):
 *  1. Одновременное удаление строки линии `SELF_CHECK_BASELINE` и кейса
 *     `SELF_CHECK_CASES` одной пары неотличимо от «так и было» — граница
 *     только для пары «кейс + строка линии».
 *  2. Снятие якорного блока целиком или обоих якорных `it` при целых
 *     константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- client/tests/guard-screen-panels.test.ts`,
 *     `guard-anchors-fresh.test.ts`), а не самим сторожем: позитивов-мета с
 *     шаблоном по собственному файлу в нём нет.
 *  3. Правка теста с полным пересчётом обоих хешей штатным генератором
 *     (включая подмену источника/чтения с пересчётом) — открытая граница,
 *     вынесена заказчику (решение по стандарту `f36a5207`).
 *  4. `fs.statSync`-сверка в `selfSourceAnchorSuite` сравнивает длину, а не
 *     содержимое: подмена чтения собственного файла копией-фикстурой той же
 *     длины ею не ловится.
 */

import nodeAssert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/**
 * Счётчик проверок: кейс самопроверки обязан выполнить хотя бы одну проверку.
 * Пустой `run()` (снятый ассерт при живом имени кейса) — красный.
 */
let selfCheckAssertions = 0;
const assert: typeof nodeAssert = new Proxy(nodeAssert, {
  get(target, prop, receiver) {
    const value = Reflect.get(target, prop, receiver) as unknown;
    if (typeof value !== 'function') return value;
    return (...args: unknown[]): unknown => {
      selfCheckAssertions += 1;
      return Reflect.apply(value, target, args);
    };
  },
});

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
  /** Выражение цели входа панели (`firstFocusable`); не задано — не проверяется. */
  readonly firstFocusable?: string;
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
    // Волна 23 (ошибка 909ebbf3, требование a78dabe1): корень панели — видимая
    // обёртка области холста `canvasArea`, заглушка `canvasRoot` прячется
    // потомком (правило `.hidden`); вход — фокус-стоп движка (`engine.root`).
    root: 'canvasArea',
    firstFocusable: 'engine?.root',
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
interface FilterPanelExpectation {
  readonly file: string;
  readonly id: string;
  readonly root: string;
  readonly hiddenOf: string;
}

const FILTER_PANELS: readonly FilterPanelExpectation[] = [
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
  // Волна 23 (ошибка 909ebbf3, требование a78dabe1): панель отборов
  // таймлапса — тот же каркас, подпись `panel.filters`; скрытая панель из
  // обхода F6 выпадает. Волна 24 (требование b7227b2b): каркас вешается на
  // единый `stage` (холст + лента + хост полосы), поэтому `fp-hidden` читается
  // у `stage`.
  {
    file: 'screens/timelapse/timelapse.ts',
    id: 'screen.timelapse.filters',
    root: 'filterPanel.root',
    hiddenOf: 'stage',
  },
];

const FILTER_LABEL_KEY = 'panel.filters';

/**
 * Панели частей экрана «Таймлапс» (волна 23, ошибка 909ebbf3, требование
 * a78dabe1): кроме центрального холста и панели отборов в обходе F6 есть
 * тулбар, лента дневниковых записей и полоса времени. Плоский список, порядок
 * объявления в экране = порядок обхода: тулбар → холст → фильтры → лента →
 * полоса; у каждой панели — корень, цель входа (`firstFocusable`, первая
 * точка входа с клавиатуры) и снятие в teardown экрана; скрытая лента несёт
 * `isHidden` по своей скрытости (корень ленты `root.hidden`).
 */
interface ScreenPartExpectation {
  readonly file: string;
  readonly id: string;
  readonly labelKey: string;
  readonly root: string;
  /** Выражение первого фокуса панели (вход с клавиатуры в панель). */
  readonly firstFocusable: string;
  /** Снятие панели в teardown экрана — литерал вызова. */
  readonly removeCall: string;
  /** Выражение скрытости панели (необязательно: у скрываемых панелей). */
  readonly isHidden?: string;
}

const SCREEN_PARTS: readonly ScreenPartExpectation[] = [
  {
    file: 'screens/timelapse/timelapse.ts',
    id: 'screen.timelapse.toolbar',
    labelKey: 'panel.timelapse.toolbar',
    root: 'toolbar',
    firstFocusable: 'searchInput',
    removeCall: 'toolbarPanel.remove()',
  },
  {
    file: 'screens/timelapse/timelapse.ts',
    id: 'screen.timelapse.diary',
    labelKey: 'panel.timelapse.diary',
    root: 'diaryStrip.root',
    firstFocusable: 'diaryStrip.root.querySelector',
    removeCall: 'diaryPanel.remove()',
    isHidden: 'diaryStrip.root.hidden',
  },
  {
    file: 'screens/timelapse/timelapse.ts',
    id: 'screen.timelapse.timeline',
    labelKey: 'panel.timelapse.timeline',
    root: 'strip.root',
    firstFocusable: 'strip.slider',
    removeCall: 'timelinePanel.remove()',
  },
];

/** Файл движка таймлапса — фокус-стоп холста (волна 23). */
const TIMELAPSE_ENGINE_FILE = 'lib/timelapse/engine.ts';

/**
 * Отдельные центральные панели, различающие области одного экрана (af1b8485
 * п. 8, задача dadb0706): «Задачи и напоминания» — отдельно от ленты
 * «Дневника», чтение публикации — отдельно от библиотеки. Сворачиваемая панель
 * задач объявляет заголовок-кнопку, тело и состояние (`getCollapsed`/
 * `setCollapsed`); скрывается из обхода она сама — по `.hidden` предка.
 */
interface SplitPanelExpectation {
  readonly file: string;
  readonly id: string;
  readonly labelKey: string;
  readonly root: string;
  readonly collapsible: boolean;
  readonly removeCall: string;
}

const SPLIT_PANELS: readonly SplitPanelExpectation[] = [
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
];

/**
 * Рукоятки прыжка в панель отборов (требование `0c1e12f6`, задача `b2238b7c`):
 * Ctrl+Shift+O исполняет `jumpToFilterPanels` — он находит рукоятку активного
 * экрана, показывает скрытую панель (`show`) и входит в неё (`panelId`).
 * Экран, не зарегистрировавший рукоятку, оставляет действие `enabled: false` —
 * клавиша молчит; живой сценарий покрывает не все экраны, поэтому регистрацию
 * и снятие стережёт этот тест (мутация верификатора: заглушка регистрации в
 * `activity.ts` оставляла 7065/7065 зелёными).
 */
interface FilterHandleExpectation {
  readonly file: string;
  readonly view: string;
  readonly frame: string;
  readonly panelId: string;
}

const FILTER_HANDLES: readonly FilterHandleExpectation[] = [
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
  // Волна 23 (ошибка 909ebbf3): Ctrl+Shift+O на таймлапсе показывает скрытую
  // панель отборов и входит в неё; снятие рукоятки — в teardown экрана.
  {
    file: 'screens/timelapse/timelapse.ts',
    view: 'timelapse',
    frame: 'filterFrame',
    panelId: 'screen.timelapse.filters',
  },
];

/** Экранирование строки для регулярного выражения. */
function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Нарушения объявлений экранных панелей: пустая линия, нет `declarePanel` с
 * ожидаемыми id/подписью/корнем или панель не снимается в teardown экрана.
 * Ветки: пустая линия SCREEN_PANELS, файл не найден, нет объявления, чужой
 * корень, нет снятия.
 */
function declarationProblems(
  screens: ReadonlyArray<ScreenPanelExpectation & { text: string }>,
): string[] {
  if (screens.length === 0) {
    return ['линия SCREEN_PANELS пуста — перечень экранов не сокращается до нуля'];
  }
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
    if (screen.firstFocusable !== undefined) {
      const focus = new RegExp(
        `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(screen.id)}'` +
          `[\\s\\S]{0,700}?firstFocusable:\\s*\\(\\)\\s*=>\\s*` +
          `${escapeRegExp(screen.firstFocusable)}\\b`,
      );
      if (!focus.test(screen.text)) {
        problems.push(
          `${screen.file}: firstFocusable панели '${screen.id}' должен быть ${screen.firstFocusable}`,
        );
      }
    }
    if (!/screenPanel\.remove\(\)/.test(screen.text)) {
      problems.push(`${screen.file}: панель '${screen.id}' не снимается в teardown`);
    }
  }
  return problems;
}

/**
 * Нарушения подписей: ключ панели отсутствует в одном из трёх словарей.
 * Ветки: пустая линия ключей, не прочитаны словари, нет подписи в словаре.
 */
function localeLabelViolations(
  labelKeys: readonly string[],
  locales: ReadonlyMap<string, string>,
): string[] {
  if (labelKeys.length === 0) {
    return ['линия подписей пуста — перечень подписей не сокращается до нуля'];
  }
  if (locales.size === 0) {
    return ['словари локалей не прочитаны — подписи не проверить'];
  }
  const problems: string[] = [];
  for (const labelKey of labelKeys) {
    for (const file of LOCALE_FILES) {
      const text = locales.get(file) ?? '';
      if (!text.includes(`'${labelKey}':`)) {
        problems.push(`locales/${file}: нет подписи '${labelKey}'`);
      }
    }
  }
  return problems;
}

/** Уникальность id панелей (ветки: пустой список id, повтор id). */
function idViolations(ids: readonly string[]): string[] {
  if (ids.length === 0) {
    return ['список id панелей пуст — проверка уникальности не сокращается до нуля'];
  }
  const duplicates = [...new Set(ids.filter((id, index) => ids.indexOf(id) !== index))];
  return duplicates.map((id) => `id панели повторяется: '${id}'`);
}

/** Формат id экранной панели `screen.<экран>` (ветки: пустой список id, чужой формат). */
function panelIdFormatViolations(ids: readonly string[]): string[] {
  if (ids.length === 0) {
    return ['список id панелей пуст — проверка формата не сокращается до нуля'];
  }
  const problems: string[] = [];
  for (const id of ids) {
    if (!/^screen\.[a-z]+$/.test(id)) {
      problems.push(`id '${id}' — вид screen.<экран>`);
    }
  }
  return problems;
}

/**
 * Нарушения панелей отборов: пустая линия, нет `declarePanel` с подписью и
 * корнем, `isHidden` не читает `fp-hidden` каркаса, панель не снимается в
 * teardown. Ветки: пустая линия FILTER_PANELS, нет объявления, нет isHidden,
 * нет снятия.
 */
function filterPanelProblems(
  panels: ReadonlyArray<FilterPanelExpectation & { text: string }>,
): string[] {
  if (panels.length === 0) {
    return ['линия FILTER_PANELS пуста — перечень панелей отборов не сокращается до нуля'];
  }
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

/**
 * Нарушения отдельных панелей экрана: пустая линия, нет объявления, нет
 * подписи, чужой корень, панель не сворачиваемая / без состояния свёртки /
 * без входа Enter в строку, нет снятия в teardown.
 */
function splitPanelProblems(
  panels: ReadonlyArray<SplitPanelExpectation & { text: string }>,
): string[] {
  if (panels.length === 0) {
    return ['линия SPLIT_PANELS пуста — перечень отдельных панелей не сокращается до нуля'];
  }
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

/**
 * Нарушения рукоятки отборов: пустая линия, нет регистрации, доступность не
 * привязана к экрану, `show` не снимает скрытие каркаса, чужой `panelId`,
 * рукоятка не снимается в teardown. Ветки: пустая линия FILTER_HANDLES,
 * файл не найден, нет регистрации, чужая доступность, чужой show, чужой
 * panelId, нет снятия.
 */
function filterHandleProblems(
  handles: ReadonlyArray<FilterHandleExpectation & { text: string }>,
): string[] {
  if (handles.length === 0) {
    return ['линия FILTER_HANDLES пуста — перечень рукояток не сокращается до нуля'];
  }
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

/**
 * Нарушения панелей частей экрана (волна 23): пустая линия, файл не найден,
 * нет `declarePanel` с id/подписью/корнем, чужой `firstFocusable`, `isHidden`
 * не читает скрытость, панель не снимается в teardown. Ветки: пустая линия
 * SCREEN_PARTS, файл не найден, нет объявления, чужой firstFocusable, чужой
 * isHidden, нет снятия.
 */
function screenPartProblems(
  parts: ReadonlyArray<ScreenPartExpectation & { text: string }>,
): string[] {
  if (parts.length === 0) {
    return ['линия SCREEN_PARTS пуста — перечень панелей частей экрана не сокращается до нуля'];
  }
  const problems: string[] = [];
  for (const part of parts) {
    if (part.text === '') {
      problems.push(`${part.file}: файл не найден`);
      continue;
    }
    const declaration = new RegExp(
      `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(part.id)}'` +
        `[\\s\\S]{0,700}?labelKey:\\s*'${escapeRegExp(part.labelKey)}'` +
        `[\\s\\S]{0,700}?root:\\s*${escapeRegExp(part.root)}\\b`,
    );
    if (!declaration.test(part.text)) {
      problems.push(
        `${part.file}: нет declarePanel '${part.id}' с подписью '${part.labelKey}' и корнем ${part.root}`,
      );
    }
    const focus = new RegExp(
      `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(part.id)}'` +
        `[\\s\\S]{0,700}?firstFocusable:\\s*\\(\\)\\s*=>\\s*` +
        `${escapeRegExp(part.firstFocusable)}\\b`,
    );
    if (!focus.test(part.text)) {
      problems.push(
        `${part.file}: firstFocusable панели '${part.id}' должен быть ${part.firstFocusable}`,
      );
    }
    if (part.isHidden !== undefined) {
      const hidden = new RegExp(
        `declarePanel\\(\\{[\\s\\S]{0,700}?id:\\s*'${escapeRegExp(part.id)}'` +
          `[\\s\\S]{0,700}?isHidden:\\s*\\(\\)\\s*=>\\s*` +
          `${escapeRegExp(part.isHidden)}\\b`,
      );
      if (!hidden.test(part.text)) {
        problems.push(`${part.file}: isHidden панели '${part.id}' должен читать ${part.isHidden}`);
      }
    }
    if (!part.text.includes(part.removeCall)) {
      problems.push(
        `${part.file}: панель '${part.id}' не снимается в teardown (${part.removeCall})`,
      );
    }
  }
  return problems;
}

/**
 * Фокус-стоп холста таймлапса (волна 23, требование a78dabe1): в движке
 * `lib/timelapse/engine.ts` корень холста получает `tabIndex = 0`, а рукоятка
 * движка отдаёт корень наружу (`root`) — `firstFocusable` панели
 * `screen.timelapse` ведёт на фокусируемый узел. Ветки: файл не найден, нет
 * tabIndex=0, рукоятка не отдаёт root.
 */
function focusStopProblems(engineText: string): string[] {
  if (engineText === '') return [`${TIMELAPSE_ENGINE_FILE}: файл не найден`];
  const problems: string[] = [];
  if (!/root\.tabIndex\s*=\s*0;/.test(engineText)) {
    problems.push(`${TIMELAPSE_ENGINE_FILE}: холст не фокус-стоп (root.tabIndex = 0)`);
  }
  if (!/readonly root:\s*HTMLElement;/.test(engineText)) {
    problems.push(`${TIMELAPSE_ENGINE_FILE}: рукоятка движка не отдаёт root холста`);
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

function readScreenParts(): Array<ScreenPartExpectation & { text: string }> {
  return SCREEN_PARTS.map((part) => ({
    ...part,
    text: fs.readFileSync(path.join(RENDERER, part.file), 'utf8'),
  }));
}

function readEngineText(): string {
  try {
    return fs.readFileSync(path.join(RENDERER, TIMELAPSE_ENGINE_FILE), 'utf8');
  } catch {
    return '';
  }
}

function readFilterPanels(): Array<FilterPanelExpectation & { text: string }> {
  return FILTER_PANELS.map((panel) => ({
    ...panel,
    text: fs.readFileSync(path.join(RENDERER, panel.file), 'utf8'),
  }));
}

function readSplitPanels(): Array<SplitPanelExpectation & { text: string }> {
  return SPLIT_PANELS.map((panel) => ({
    ...panel,
    text: fs.readFileSync(path.join(RENDERER, panel.file), 'utf8'),
  }));
}

function readFilterHandles(): Array<FilterHandleExpectation & { text: string }> {
  return FILTER_HANDLES.map((handle) => ({
    ...handle,
    text: fs.readFileSync(path.join(RENDERER, handle.file), 'utf8'),
  }));
}

/** Нарушения счётчика проверок: кейс обязан выполнить хотя бы одну проверку. */
function assertionCountViolations(caseName: string, before: number, after: number): string[] {
  if (after > before) return [];
  return [`кейс самопроверки «${caseName}» не выполнил ни одной проверки`];
}

/**
 * Двусторонняя сверка линии имён кейсов с таблицей кейсов: пустая линия,
 * строка линии без кейса и кейс вне линии — красный.
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

/* ---------------------------------------------------------------- фикстуры */

const GOOD_SCREEN: ScreenPanelExpectation = {
  file: 'screens/x.ts',
  id: 'screen.x',
  labelKey: 'panel.x',
  root: 'rootEl',
};
const GOOD_SCREEN_TEXT =
  "const screenPanel = declarePanel({ id: 'screen.x', labelKey: 'panel.x', root: rootEl, caretContainerId: null });\nscreenPanel.remove();";
const GOOD_LOCALES = new Map<string, string>([
  ['ru.ts', "  'panel.x': 'X',\n"],
  ['en.ts', "  'panel.x': 'X',\n"],
  ['zh.ts', "  'panel.x': 'X',\n"],
]);

const GOOD_FILTER: FilterPanelExpectation = {
  file: 'screens/x.ts',
  id: 'screen.x.filters',
  root: 'panel',
  hiddenOf: 'hostEl',
};
const GOOD_FILTER_TEXT =
  "const filtersPanel = declarePanel({ id: 'screen.x.filters', labelKey: 'panel.filters', root: panel, isHidden: () => hostEl.classList.contains('fp-hidden'), caretContainerId: null });\nfiltersPanel.remove();";

const GOOD_SPLIT: SplitPanelExpectation = {
  file: 'screens/x.ts',
  id: 'chronicle.tasks',
  labelKey: 'tasks.panelTitle',
  root: 'tasksHandle.panelRoot()',
  collapsible: true,
  removeCall: 'tasksScreenPanel.remove()',
};
const GOOD_SPLIT_TEXT =
  "const tasksScreenPanel = declarePanel({ id: 'chronicle.tasks', labelKey: 'tasks.panelTitle', root: tasksHandle.panelRoot(), collapsible: true, getCollapsed: () => tasksPanel?.panelCollapsed() ?? false, setCollapsed: (value) => tasksPanel?.setCollapsed(value), headerInteractive: false, caretContainerId: null });\ntasksScreenPanel.remove();";

const GOOD_HANDLE: FilterHandleExpectation = {
  file: 'screens/x.ts',
  view: 'structures',
  frame: 'structuresFrame',
  panelId: 'screen.structures.filters',
};
const GOOD_HANDLE_TEXT =
  "const releaseFiltersControl = registerFilterPanelsControl({\n  isAvailable: () => store.state.activeView === 'structures',\n  show: () => { structuresFrame?.setHidden(false); },\n  panelId: () => 'screen.structures.filters',\n});\nreleaseFiltersControl();";

const GOOD_SCREEN_FOCUS: ScreenPanelExpectation = {
  file: 'screens/x.ts',
  id: 'screen.x',
  labelKey: 'panel.x',
  root: 'rootEl',
  firstFocusable: 'engine?.root',
};
const GOOD_SCREEN_FOCUS_TEXT =
  "const screenPanel = declarePanel({ id: 'screen.x', labelKey: 'panel.x', root: rootEl, caretContainerId: null, firstFocusable: () => engine?.root ?? null });\nscreenPanel.remove();";

const GOOD_PART: ScreenPartExpectation = {
  file: 'screens/x.ts',
  id: 'screen.x.toolbar',
  labelKey: 'panel.x.toolbar',
  root: 'toolbar',
  firstFocusable: 'searchInput',
  removeCall: 'toolbarPanel.remove()',
};
const GOOD_PART_TEXT =
  "const toolbarPanel = declarePanel({ id: 'screen.x.toolbar', labelKey: 'panel.x.toolbar', root: toolbar, caretContainerId: null, firstFocusable: () => searchInput });\ntoolbarPanel.remove();";
const GOOD_PART_HIDDEN: ScreenPartExpectation = {
  file: 'screens/x.ts',
  id: 'screen.x.diary',
  labelKey: 'panel.x.diary',
  root: 'diaryStrip.root',
  firstFocusable: 'diaryStrip.root.querySelector',
  removeCall: 'diaryPanel.remove()',
  isHidden: 'diaryStrip.root.hidden',
};
const GOOD_PART_HIDDEN_TEXT =
  "const diaryPanel = declarePanel({ id: 'screen.x.diary', labelKey: 'panel.x.diary', root: diaryStrip.root, caretContainerId: null, isHidden: () => diaryStrip.root.hidden, firstFocusable: () => diaryStrip.root.querySelector('.chip') });\ndiaryPanel.remove();";
const GOOD_ENGINE_TEXT =
  'const root = div();\nroot.tabIndex = 0;\ninterface H { readonly root: HTMLElement; }\n';

/**
 * Таблица самопроверки: кейсы «должно краснить» и «должно быть чисто» на каждую
 * ветку детекторов сторожа, счётчик проверок и линию имён кейсов. Один ассерт
 * на кейс; имя кейса — в линии `SELF_CHECK_BASELINE`.
 */
const SELF_CHECK_CASES: ReadonlyArray<{ name: string; run: () => void }> = [
  {
    name: 'declarationProblems: пустая линия SCREEN_PANELS — красный',
    run: () =>
      assert.deepEqual(declarationProblems([]), [
        'линия SCREEN_PANELS пуста — перечень экранов не сокращается до нуля',
      ]),
  },
  {
    name: 'declarationProblems: файл не найден — красный',
    run: () =>
      assert.deepEqual(declarationProblems([{ ...GOOD_SCREEN, text: '' }]), [
        'screens/x.ts: файл не найден',
      ]),
  },
  {
    name: 'declarationProblems: нет declarePanel с id и подписью — красный',
    run: () =>
      assert.deepEqual(
        declarationProblems([
          {
            ...GOOD_SCREEN,
            text: "const screenPanel = declarePanel({ id: 'screen.x', root: rootEl });\nscreenPanel.remove();",
          },
        ]),
        ["screens/x.ts: нет declarePanel с id 'screen.x' и 'panel.x'"],
      ),
  },
  {
    name: 'declarationProblems: чужой корень панели — красный',
    run: () =>
      assert.deepEqual(
        declarationProblems([
          {
            ...GOOD_SCREEN,
            text: "const screenPanel = declarePanel({ id: 'screen.x', labelKey: 'panel.x', root: other });\nscreenPanel.remove();",
          },
        ]),
        ["screens/x.ts: корень панели 'screen.x' должен быть rootEl"],
      ),
  },
  {
    name: 'declarationProblems: нет снятия панели — красный',
    run: () =>
      assert.deepEqual(
        declarationProblems([
          {
            ...GOOD_SCREEN,
            text: "const screenPanel = declarePanel({ id: 'screen.x', labelKey: 'panel.x', root: rootEl });",
          },
        ]),
        ["screens/x.ts: панель 'screen.x' не снимается в teardown"],
      ),
  },
  {
    name: 'declarationProblems: согласованная панель — чисто',
    run: () => assert.deepEqual(declarationProblems([{ ...GOOD_SCREEN, text: GOOD_SCREEN_TEXT }]), []),
  },
  {
    name: 'localeLabelViolations: пустая линия ключей — красный',
    run: () =>
      assert.deepEqual(localeLabelViolations([], GOOD_LOCALES), [
        'линия подписей пуста — перечень подписей не сокращается до нуля',
      ]),
  },
  {
    name: 'localeLabelViolations: словари не прочитаны — красный',
    run: () =>
      assert.deepEqual(localeLabelViolations(['panel.x'], new Map()), [
        'словари локалей не прочитаны — подписи не проверить',
      ]),
  },
  {
    name: 'localeLabelViolations: нет подписи в словаре — красный',
    run: () => {
      const locales = new Map(GOOD_LOCALES);
      locales.set('en.ts', "  'panel.other': 'Other',\n");
      assert.deepEqual(localeLabelViolations(['panel.x'], locales), [
        "locales/en.ts: нет подписи 'panel.x'",
      ]);
    },
  },
  {
    name: 'localeLabelViolations: подписи во всех словарях — чисто',
    run: () => assert.deepEqual(localeLabelViolations(['panel.x'], GOOD_LOCALES), []),
  },
  {
    name: 'idViolations: пустой список id — красный',
    run: () =>
      assert.deepEqual(idViolations([]), [
        'список id панелей пуст — проверка уникальности не сокращается до нуля',
      ]),
  },
  {
    name: 'idViolations: повтор id — красный',
    run: () =>
      assert.deepEqual(idViolations(['screen.x', 'screen.x']), [
        "id панели повторяется: 'screen.x'",
      ]),
  },
  {
    name: 'idViolations: уникальные id — чисто',
    run: () => assert.deepEqual(idViolations(['screen.x', 'screen.y']), []),
  },
  {
    name: 'panelIdFormatViolations: пустой список id — красный',
    run: () =>
      assert.deepEqual(panelIdFormatViolations([]), [
        'список id панелей пуст — проверка формата не сокращается до нуля',
      ]),
  },
  {
    name: 'panelIdFormatViolations: чужой формат id — красный',
    run: () =>
      assert.deepEqual(panelIdFormatViolations(['screen.X1']), [
        "id 'screen.X1' — вид screen.<экран>",
      ]),
  },
  {
    name: 'panelIdFormatViolations: формат screen.<экран> — чисто',
    run: () => assert.deepEqual(panelIdFormatViolations(['screen.x', 'screen.y']), []),
  },
  {
    name: 'filterPanelProblems: пустая линия FILTER_PANELS — красный',
    run: () =>
      assert.deepEqual(filterPanelProblems([]), [
        'линия FILTER_PANELS пуста — перечень панелей отборов не сокращается до нуля',
      ]),
  },
  {
    name: 'filterPanelProblems: нет объявления панели отборов — красный',
    run: () =>
      assert.deepEqual(
        filterPanelProblems([
          {
            ...GOOD_FILTER,
            text: "const filtersPanel = { isHidden: () => hostEl.classList.contains('fp-hidden') };\nfiltersPanel.remove();",
          },
        ]),
        ["screens/x.ts: нет declarePanel 'screen.x.filters' с подписью и корнем"],
      ),
  },
  {
    name: 'filterPanelProblems: isHidden не читает fp-hidden — красный',
    run: () =>
      assert.deepEqual(
        filterPanelProblems([
          {
            ...GOOD_FILTER,
            text: "const filtersPanel = declarePanel({ id: 'screen.x.filters', labelKey: 'panel.filters', root: panel });\nfiltersPanel.remove();",
          },
        ]),
        ["screens/x.ts: isHidden панели 'screen.x.filters' должен читать 'fp-hidden' у hostEl"],
      ),
  },
  {
    name: 'filterPanelProblems: нет снятия панели отборов — красный',
    run: () =>
      assert.deepEqual(
        filterPanelProblems([
          {
            ...GOOD_FILTER,
            text: "const filtersPanel = declarePanel({ id: 'screen.x.filters', labelKey: 'panel.filters', root: panel, isHidden: () => hostEl.classList.contains('fp-hidden') });",
          },
        ]),
        ["screens/x.ts: панель 'screen.x.filters' не снимается в teardown"],
      ),
  },
  {
    name: 'filterPanelProblems: согласованная панель отборов — чисто',
    run: () => assert.deepEqual(filterPanelProblems([{ ...GOOD_FILTER, text: GOOD_FILTER_TEXT }]), []),
  },
  {
    name: 'splitPanelProblems: пустая линия SPLIT_PANELS — красный',
    run: () =>
      assert.deepEqual(splitPanelProblems([]), [
        'линия SPLIT_PANELS пуста — перечень отдельных панелей не сокращается до нуля',
      ]),
  },
  {
    name: 'splitPanelProblems: нет объявления панели — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([{ ...GOOD_SPLIT, text: 'const tasksScreenPanel = null;' }]),
        ["screens/x.ts: нет declarePanel 'chronicle.tasks'"],
      ),
  },
  {
    name: 'splitPanelProblems: нет подписи панели — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          { ...GOOD_SPLIT, text: GOOD_SPLIT_TEXT.replace("labelKey: 'tasks.panelTitle', ", '') },
        ]),
        ["screens/x.ts: у панели 'chronicle.tasks' нет подписи 'tasks.panelTitle'"],
      ),
  },
  {
    name: 'splitPanelProblems: чужой корень панели — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          {
            ...GOOD_SPLIT,
            text: GOOD_SPLIT_TEXT.replace('root: tasksHandle.panelRoot()', 'root: other'),
          },
        ]),
        ["screens/x.ts: корень панели 'chronicle.tasks' должен быть tasksHandle.panelRoot()"],
      ),
  },
  {
    name: 'splitPanelProblems: панель не объявлена сворачиваемой — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          { ...GOOD_SPLIT, text: GOOD_SPLIT_TEXT.replace('collapsible: true, ', '') },
        ]),
        ["screens/x.ts: панель 'chronicle.tasks' не объявлена сворачиваемой"],
      ),
  },
  {
    name: 'splitPanelProblems: нет getCollapsed — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          {
            ...GOOD_SPLIT,
            text: GOOD_SPLIT_TEXT.replace('getCollapsed: () => tasksPanel?.panelCollapsed() ?? false, ', ''),
          },
        ]),
        ["screens/x.ts: у панели 'chronicle.tasks' нет состояния свёрнутости (getCollapsed/setCollapsed)"],
      ),
  },
  {
    name: 'splitPanelProblems: нет setCollapsed — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          {
            ...GOOD_SPLIT,
            text: GOOD_SPLIT_TEXT.replace('setCollapsed: (value) => tasksPanel?.setCollapsed(value), ', ''),
          },
        ]),
        ["screens/x.ts: у панели 'chronicle.tasks' нет состояния свёрнутости (getCollapsed/setCollapsed)"],
      ),
  },
  {
    name: 'splitPanelProblems: вход Enter не в строку — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([
          { ...GOOD_SPLIT, text: GOOD_SPLIT_TEXT.replace('headerInteractive: false', 'headerInteractive: true') },
        ]),
        ["screens/x.ts: у панели 'chronicle.tasks' вход Enter должен идти в строку, а не в кнопку сворачивания"],
      ),
  },
  {
    name: 'splitPanelProblems: нет снятия панели — красный',
    run: () =>
      assert.deepEqual(
        splitPanelProblems([{ ...GOOD_SPLIT, text: GOOD_SPLIT_TEXT.replace('tasksScreenPanel.remove();', '') }]),
        ["screens/x.ts: панель 'chronicle.tasks' не снимается в teardown"],
      ),
  },
  {
    name: 'splitPanelProblems: согласованная панель — чисто',
    run: () => assert.deepEqual(splitPanelProblems([{ ...GOOD_SPLIT, text: GOOD_SPLIT_TEXT }]), []),
  },
  {
    name: 'filterHandleProblems: пустая линия FILTER_HANDLES — красный',
    run: () =>
      assert.deepEqual(filterHandleProblems([]), [
        'линия FILTER_HANDLES пуста — перечень рукояток не сокращается до нуля',
      ]),
  },
  {
    name: 'filterHandleProblems: файл не найден — красный',
    run: () =>
      assert.deepEqual(filterHandleProblems([{ ...GOOD_HANDLE, text: '' }]), [
        'screens/x.ts: файл не найден',
      ]),
  },
  {
    name: 'filterHandleProblems: нет регистрации рукоятки — красный',
    run: () =>
      assert.deepEqual(
        filterHandleProblems([
          {
            ...GOOD_HANDLE,
            text: GOOD_HANDLE_TEXT.replace('registerFilterPanelsControl({', 'otherControl({'),
          },
        ]),
        ['screens/x.ts: не регистрирует рукоятку registerFilterPanelsControl'],
      ),
  },
  {
    name: 'filterHandleProblems: чужая доступность рукоятки — красный',
    run: () =>
      assert.deepEqual(
        filterHandleProblems([
          {
            ...GOOD_HANDLE,
            text: GOOD_HANDLE_TEXT.replace("activeView === 'structures'", "activeView === 'activity'"),
          },
        ]),
        ["screens/x.ts: рукоятка отборов должна быть доступна только на экране 'structures'"],
      ),
  },
  {
    name: 'filterHandleProblems: show не снимает скрытие каркаса — красный',
    run: () =>
      assert.deepEqual(
        filterHandleProblems([
          { ...GOOD_HANDLE, text: GOOD_HANDLE_TEXT.replace('structuresFrame?.setHidden(false);', 'void 0;') },
        ]),
        [
          'screens/x.ts: show рукоятки не снимает скрытие каркаса (structuresFrame.setHidden(false))',
        ],
      ),
  },
  {
    name: 'filterHandleProblems: чужой panelId рукоятки — красный',
    run: () =>
      assert.deepEqual(
        filterHandleProblems([
          {
            ...GOOD_HANDLE,
            text: GOOD_HANDLE_TEXT.replace(
              "panelId: () => 'screen.structures.filters'",
              "panelId: () => 'screen.structures'",
            ),
          },
        ]),
        ["screens/x.ts: panelId рукоятки должен быть 'screen.structures.filters'"],
      ),
  },
  {
    name: 'filterHandleProblems: рукоятка не снимается — красный',
    run: () =>
      assert.deepEqual(
        filterHandleProblems([
          { ...GOOD_HANDLE, text: GOOD_HANDLE_TEXT.replace('releaseFiltersControl();', '') },
        ]),
        ['screens/x.ts: рукоятка отборов не снимается в teardown'],
      ),
  },
  {
    name: 'filterHandleProblems: согласованная рукоятка — чисто',
    run: () =>
      assert.deepEqual(filterHandleProblems([{ ...GOOD_HANDLE, text: GOOD_HANDLE_TEXT }]), []),
  },
  {
    name: 'состав реестра: FILTER_HANDLES — рукоятка таймлапса в списке (волна 23)',
    run: () =>
      assert.deepEqual(
        FILTER_HANDLES.filter((handle) => handle.view === 'timelapse'),
        [
          {
            file: 'screens/timelapse/timelapse.ts',
            view: 'timelapse',
            frame: 'filterFrame',
            panelId: 'screen.timelapse.filters',
          },
        ],
      ),
  },
  {
    name: 'declarationProblems: firstFocusable панели не совпал — красный',
    run: () =>
      assert.deepEqual(
        declarationProblems([
          {
            ...GOOD_SCREEN_FOCUS,
            text: GOOD_SCREEN_FOCUS_TEXT.replace(
              'firstFocusable: () => engine?.root ?? null',
              'firstFocusable: () => null',
            ),
          },
        ]),
        ["screens/x.ts: firstFocusable панели 'screen.x' должен быть engine?.root"],
      ),
  },
  {
    name: 'declarationProblems: firstFocusable совпал — чисто',
    run: () =>
      assert.deepEqual(
        declarationProblems([{ ...GOOD_SCREEN_FOCUS, text: GOOD_SCREEN_FOCUS_TEXT }]),
        [],
      ),
  },
  {
    name: 'screenPartProblems: пустая линия SCREEN_PARTS — красный',
    run: () =>
      assert.deepEqual(screenPartProblems([]), [
        'линия SCREEN_PARTS пуста — перечень панелей частей экрана не сокращается до нуля',
      ]),
  },
  {
    name: 'screenPartProblems: файл не найден — красный',
    run: () => assert.deepEqual(screenPartProblems([{ ...GOOD_PART, text: '' }]), ['screens/x.ts: файл не найден']),
  },
  {
    name: 'screenPartProblems: нет объявления панели части — красный',
    run: () =>
      assert.deepEqual(
        screenPartProblems([
          {
            ...GOOD_PART,
            text: "const toolbarPanel = { id: 'screen.x.toolbar' };\ntoolbarPanel.remove();",
          },
        ]),
        [
          "screens/x.ts: нет declarePanel 'screen.x.toolbar' с подписью 'panel.x.toolbar' и корнем toolbar",
          "screens/x.ts: firstFocusable панели 'screen.x.toolbar' должен быть searchInput",
        ],
      ),
  },
  {
    name: 'screenPartProblems: чужой firstFocusable — красный',
    run: () =>
      assert.deepEqual(
        screenPartProblems([
          { ...GOOD_PART, text: GOOD_PART_TEXT.replace('() => searchInput', '() => null') },
        ]),
        ["screens/x.ts: firstFocusable панели 'screen.x.toolbar' должен быть searchInput"],
      ),
  },
  {
    name: 'screenPartProblems: isHidden не читает скрытость — красный',
    run: () =>
      assert.deepEqual(
        screenPartProblems([
          {
            ...GOOD_PART_HIDDEN,
            text: GOOD_PART_HIDDEN_TEXT.replace('isHidden: () => diaryStrip.root.hidden, ', ''),
          },
        ]),
        ["screens/x.ts: isHidden панели 'screen.x.diary' должен читать diaryStrip.root.hidden"],
      ),
  },
  {
    name: 'screenPartProblems: панель части не снимается — красный',
    run: () =>
      assert.deepEqual(
        screenPartProblems([
          { ...GOOD_PART, text: GOOD_PART_TEXT.replace('toolbarPanel.remove();', '') },
        ]),
        [
          "screens/x.ts: панель 'screen.x.toolbar' не снимается в teardown (toolbarPanel.remove())",
        ],
      ),
  },
  {
    name: 'screenPartProblems: согласованная панель части — чисто',
    run: () =>
      assert.deepEqual(screenPartProblems([{ ...GOOD_PART, text: GOOD_PART_TEXT }]), []),
  },
  {
    name: 'screenPartProblems: панель части со скрытостью — чисто',
    run: () =>
      assert.deepEqual(
        screenPartProblems([{ ...GOOD_PART_HIDDEN, text: GOOD_PART_HIDDEN_TEXT }]),
        [],
      ),
  },
  {
    name: 'состав реестра: SCREEN_PARTS — три панели таймлапса (волна 23)',
    run: () =>
      assert.deepEqual(
        SCREEN_PARTS.map((part) => part.id),
        ['screen.timelapse.toolbar', 'screen.timelapse.diary', 'screen.timelapse.timeline'],
      ),
  },
  {
    name: 'focusStopProblems: файл не найден — красный',
    run: () => assert.deepEqual(focusStopProblems(''), ['lib/timelapse/engine.ts: файл не найден']),
  },
  {
    name: 'focusStopProblems: нет tabIndex=0 — красный',
    run: () =>
      assert.deepEqual(
        focusStopProblems(GOOD_ENGINE_TEXT.replace('root.tabIndex = 0;', '')),
        ['lib/timelapse/engine.ts: холст не фокус-стоп (root.tabIndex = 0)'],
      ),
  },
  {
    name: 'focusStopProblems: рукоятка не отдаёт root — красный',
    run: () =>
      assert.deepEqual(
        focusStopProblems(GOOD_ENGINE_TEXT.replace('readonly root: HTMLElement;', '')),
        ['lib/timelapse/engine.ts: рукоятка движка не отдаёт root холста'],
      ),
  },
  {
    name: 'focusStopProblems: фокус-стоп на месте — чисто',
    run: () => assert.deepEqual(focusStopProblems(GOOD_ENGINE_TEXT), []),
  },
  {
    name: 'счётчик проверок: проверка выполнена — чисто',
    run: () => assert.deepEqual(assertionCountViolations('проба', 0, 1), []),
  },
  {
    name: 'счётчик проверок: нулевое число проверок — красный',
    run: () =>
      assert.deepEqual(assertionCountViolations('проба', 0, 0), [
        'кейс самопроверки «проба» не выполнил ни одной проверки',
      ]),
  },
  {
    name: 'линия кейсов: пустая линия',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', [], [{ name: 'кейс' }]), [
        'линия проба пуста — перечень кейсов не сокращается до нуля',
      ]),
  },
  {
    name: 'линия кейсов: строка линии без кейса',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['снятый', 'живой'], [{ name: 'живой' }]), [
        'снятый: кейс линии проба снят',
      ]),
  },
  {
    name: 'линия кейсов: кейс вне линии',
    run: () =>
      assert.deepEqual(
        caseLineViolations('проба', ['известный'], [{ name: 'известный' }, { name: 'лишний' }]),
        ['лишний: кейса нет в линии проба'],
      ),
  },
  {
    name: 'линия кейсов: согласована',
    run: () =>
      assert.deepEqual(caseLineViolations('проба', ['кейс'], [{ name: 'кейс' }]), []),
  },
];

/**
 * Базовая линия имён кейсов самопроверки: снимок таблицы `SELF_CHECK_CASES`.
 * Строка сокращается только вместе с кейсом; новый кейс заводится вместе со
 * строкой линии. Снятие строки линии вместе с кейсом краснит якорь скелета и
 * тексты `it` (граница записана в шапке файла).
 */
const SELF_CHECK_BASELINE: readonly string[] = [
  'declarationProblems: пустая линия SCREEN_PANELS — красный',
  'declarationProblems: файл не найден — красный',
  'declarationProblems: нет declarePanel с id и подписью — красный',
  'declarationProblems: чужой корень панели — красный',
  'declarationProblems: нет снятия панели — красный',
  'declarationProblems: согласованная панель — чисто',
  'localeLabelViolations: пустая линия ключей — красный',
  'localeLabelViolations: словари не прочитаны — красный',
  'localeLabelViolations: нет подписи в словаре — красный',
  'localeLabelViolations: подписи во всех словарях — чисто',
  'idViolations: пустой список id — красный',
  'idViolations: повтор id — красный',
  'idViolations: уникальные id — чисто',
  'panelIdFormatViolations: пустой список id — красный',
  'panelIdFormatViolations: чужой формат id — красный',
  'panelIdFormatViolations: формат screen.<экран> — чисто',
  'filterPanelProblems: пустая линия FILTER_PANELS — красный',
  'filterPanelProblems: нет объявления панели отборов — красный',
  'filterPanelProblems: isHidden не читает fp-hidden — красный',
  'filterPanelProblems: нет снятия панели отборов — красный',
  'filterPanelProblems: согласованная панель отборов — чисто',
  'splitPanelProblems: пустая линия SPLIT_PANELS — красный',
  'splitPanelProblems: нет объявления панели — красный',
  'splitPanelProblems: нет подписи панели — красный',
  'splitPanelProblems: чужой корень панели — красный',
  'splitPanelProblems: панель не объявлена сворачиваемой — красный',
  'splitPanelProblems: нет getCollapsed — красный',
  'splitPanelProblems: нет setCollapsed — красный',
  'splitPanelProblems: вход Enter не в строку — красный',
  'splitPanelProblems: нет снятия панели — красный',
  'splitPanelProblems: согласованная панель — чисто',
  'filterHandleProblems: пустая линия FILTER_HANDLES — красный',
  'filterHandleProblems: файл не найден — красный',
  'filterHandleProblems: нет регистрации рукоятки — красный',
  'filterHandleProblems: чужая доступность рукоятки — красный',
  'filterHandleProblems: show не снимает скрытие каркаса — красный',
  'filterHandleProblems: чужой panelId рукоятки — красный',
  'filterHandleProblems: рукоятка не снимается — красный',
  'filterHandleProblems: согласованная рукоятка — чисто',
  'состав реестра: FILTER_HANDLES — рукоятка таймлапса в списке (волна 23)',
  'declarationProblems: firstFocusable панели не совпал — красный',
  'declarationProblems: firstFocusable совпал — чисто',
  'screenPartProblems: пустая линия SCREEN_PARTS — красный',
  'screenPartProblems: файл не найден — красный',
  'screenPartProblems: нет объявления панели части — красный',
  'screenPartProblems: чужой firstFocusable — красный',
  'screenPartProblems: isHidden не читает скрытость — красный',
  'screenPartProblems: панель части не снимается — красный',
  'screenPartProblems: согласованная панель части — чисто',
  'screenPartProblems: панель части со скрытостью — чисто',
  'состав реестра: SCREEN_PARTS — три панели таймлапса (волна 23)',
  'focusStopProblems: файл не найден — красный',
  'focusStopProblems: нет tabIndex=0 — красный',
  'focusStopProblems: рукоятка не отдаёт root — красный',
  'focusStopProblems: фокус-стоп на месте — чисто',
  'счётчик проверок: проверка выполнена — чисто',
  'счётчик проверок: нулевое число проверок — красный',
  'линия кейсов: пустая линия',
  'линия кейсов: строка линии без кейса',
  'линия кейсов: кейс вне линии',
  'линия кейсов: согласована',
];

describe('guard-screen-panels: центральные области экранов объявлены панелями', () => {
  it('линии включения по данным и таблица самопроверки не пусты', () => {
    assert.ok(SCREEN_PANELS.length > 0, 'линия SCREEN_PANELS пуста');
    assert.ok(SCREEN_PARTS.length > 0, 'линия SCREEN_PARTS пуста');
    assert.ok(FILTER_PANELS.length > 0, 'линия FILTER_PANELS пуста');
    assert.ok(SPLIT_PANELS.length > 0, 'линия SPLIT_PANELS пуста');
    assert.ok(FILTER_HANDLES.length > 0, 'линия FILTER_HANDLES пуста');
    assert.ok(SELF_CHECK_CASES.length > 0, 'таблица SELF_CHECK_CASES пуста');
    assert.ok(SELF_CHECK_BASELINE.length > 0, 'линия SELF_CHECK_BASELINE пуста');
  });

  it('каждый экран объявляет свою панель с подписью и снимает её в teardown', () => {
    const problems = declarationProblems(readScreens());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подписи панелей есть во всех трёх словарях (ru/en/zh)', () => {
    const problems = localeLabelViolations(
      SCREEN_PANELS.map((screen) => screen.labelKey),
      readLocales(),
    );
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('id экранных панелей не повторяются и не совпадают с панелями хрома', () => {
    const ids = SCREEN_PANELS.map((screen) => screen.id);
    assert.deepEqual(idViolations(ids), [], 'id экранных панелей должны быть уникальны');
    assert.deepEqual(panelIdFormatViolations(ids), [], 'id — вида screen.<экран>');
  });

  it('на каждом экране с каркасом: объявление, корень, isHidden и снятие', () => {
    const problems = filterPanelProblems(readFilterPanels());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подпись «Отборы» есть во всех трёх словарях', () => {
    const problems = localeLabelViolations([FILTER_LABEL_KEY], readLocales());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('панели объявлены с подписью, корнем, состоянием свёртки и снятием', () => {
    const problems = splitPanelProblems(readSplitPanels());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подписи отдельных панелей есть во всех трёх словарях', () => {
    const problems = localeLabelViolations(
      SPLIT_PANELS.map((panel) => panel.labelKey),
      readLocales(),
    );
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('панели частей экрана «Таймлапс»: корень, вход и снятие', () => {
    const problems = screenPartProblems(readScreenParts());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('подписи панелей частей экрана есть во всех трёх словарях', () => {
    const problems = localeLabelViolations(
      SCREEN_PARTS.map((part) => part.labelKey),
      readLocales(),
    );
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('холст таймлапса — фокус-стоп движка (tabIndex=0)', () => {
    const problems = focusStopProblems(readEngineText());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('id панелей уникальны во всех списках', () => {
    const ids = [...SCREEN_PANELS, ...SCREEN_PARTS, ...FILTER_PANELS, ...SPLIT_PANELS].map(
      (panel) => panel.id,
    );
    assert.deepEqual(idViolations(ids), [], 'id панелей должны быть уникальны');
  });

  it('каждый экран регистрирует рукоятку отборов и снимает её в teardown', () => {
    const problems = filterHandleProblems(readFilterHandles());
    assert.deepEqual(problems, [], problems.join('\n'));
  });

  it('самопроверка логики сторожа', () => {
    for (const testCase of SELF_CHECK_CASES) {
      const before = selfCheckAssertions;
      testCase.run();
      const after = selfCheckAssertions;
      assert.deepEqual(
        assertionCountViolations(testCase.name, before, after),
        [],
        `кейс самопроверки «${testCase.name}» обязан выполнить проверку`,
      );
    }
  });

  it('линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', () => {
    assert.deepEqual(caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES), []);
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` удержан
 * `SELF_SOURCE_ANCHORS`, остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH`
 * (пересчёт — `npm run guard:anchors -- <путь файла>`, свежесть —
 * `guard-anchors-fresh.test.ts`, два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = '7c876d8aef4bd240';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'линии включения по данным и таблица самопроверки не пусты', hash: 'ed4a241c1e477f20' },
  { name: 'каждый экран объявляет свою панель с подписью и снимает её в teardown', hash: '632a75b816c39ed8' },
  { name: 'подписи панелей есть во всех трёх словарях (ru/en/zh)', hash: 'b3ba281b2f778033' },
  { name: 'id экранных панелей не повторяются и не совпадают с панелями хрома', hash: '81093eb2ccdca3c6' },
  { name: 'на каждом экране с каркасом: объявление, корень, isHidden и снятие', hash: 'b72682f15f4a4588' },
  { name: 'подпись «Отборы» есть во всех трёх словарях', hash: '4c3f32b1d3d07b00' },
  { name: 'панели объявлены с подписью, корнем, состоянием свёртки и снятием', hash: '3c05f90a17f34b0c' },
  { name: 'подписи отдельных панелей есть во всех трёх словарях', hash: 'aab0b1919632844a' },
  { name: 'панели частей экрана «Таймлапс»: корень, вход и снятие', hash: '33411d2292b91c94' },
  { name: 'подписи панелей частей экрана есть во всех трёх словарях', hash: '0cadf28211df9847' },
  { name: 'холст таймлапса — фокус-стоп движка (tabIndex=0)', hash: 'b50b9b90b8b333c1' },
  { name: 'id панелей уникальны во всех списках', hash: '0cac58c17734373a' },
  { name: 'каждый экран регистрирует рукоятку отборов и снимает её в teardown', hash: '9a7d4dfaeded2012' },
  { name: 'самопроверка логики сторожа', hash: 'dc51b468d551ea3e' },
  { name: 'линия имён кейсов самопроверки совпадает с таблицей (двусторонняя)', hash: 'b353f40fd5f81368' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'guard-screen-panels.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
