#!/usr/bin/env node
/**
 * gen-hotkeys-doc — генератор документации «Горячие клавиши» из реестра действий
 * клиента (требование 812420d1, ADR 3748f368, задача 09708dad).
 *
 * Что делает. Регистрирует полный набор действий клиента (глобальные — `app.ts`,
 * механизмы — `registerMechanismActions`, палитра — `registerPaletteActions`),
 * группирует их по областям (global + локальные контексты), берёт названия из
 * словаря выбранного языка (`titleKey`/`scopeTitleKey`) и печатает markdown:
 * таблицы по областям + снимок покрытия (действия, области, жесты, действия с
 * сочетаниями и без сочетаний). Действие без клавиатурного сочетания (пустой
 * `defaultChords`, ADR `fc1f92c9`, задача c81342e0) генератор не роняет: строка
 * помечается явной подписью «без сочетания» (ru/en/zh), псевдо-сочетание не
 * печатается, счётчик покрытия разделяет три категории.
 *
 * Сочетания — только через общий `formatChord` (внутри `displayChords` из
 * `lib/shortcut-editor.ts`): парные формы другой ОС не дублируются, подписи
 * знаков и numpad человекочитаемые. Записи-двойники `.meta` (`structures.parents.meta`
 * и т.п.) — одно нажатие на другой ОС: они сливаются с базовой строкой, а в
 * снимке покрытия считаются отдельно (это записи реестра). Раскладка в Node
 * недоступна — подписи канонические (en), как и в офлайн-документе; в клиенте
 * на macOS `Meta` показывается как `Cmd`.
 *
 * Переводы. Названия действий и областей берутся из словарей `lib/locales`; ключ
 * обязан быть во ВСЕХ языках вывода (`ru`, `en`, `zh`) — проверка идёт по
 * словарям, а не через `t`, потому что у `t` есть ru-fallback, который скрыл бы
 * пропуск в en/zh. Отсутствие перевода — ошибка генератора.
 *
 * Запуск (TypeScript-импорты, поэтому через tsx):
 *   npm -w @etn/client run hotkeys:doc        # ru, stdout
 *   npx tsx scripts/gen-hotkeys-doc.mjs --lang en --out hotkeys.en.md
 *
 * Ручная правка страницы «Горячие клавиши» запрещена (ADR 3748f368): страницу
 * базы знаний обновляет оркестратор выводом этого генератора.
 *
 * Вывод детерминирован: ни времени, ни версии, ни окружения в тексте нет —
 * повторный прогон на том же реестре даёт тот же текст (тест hotkeys-doc.test).
 */

import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { appInternals } from '../src/renderer/app.ts';
import { allActions, registerMechanismActions } from '../src/renderer/lib/action-registry.ts';
import { registerPanelCommandActions } from '../src/renderer/lib/panel-commands.ts';
import { registerPaletteActions } from '../src/renderer/lib/command-palette.ts';
import { displayChords } from '../src/renderer/lib/shortcut-editor.ts';
import { getLang, setLang, t } from '../src/renderer/lib/i18n.ts';
import { en } from '../src/renderer/lib/locales/en.ts';
import { ru } from '../src/renderer/lib/locales/ru.ts';
import { zh } from '../src/renderer/lib/locales/zh.ts';

/** Языки вывода: словари клиента (`lib/locales`), паритет проверяет guard-i18n. */
export const HOTKEYS_LANGS = Object.freeze(['ru', 'en', 'zh']);

/** Словари языков: паритет проверяется по ним, а не по `t` (у `t` есть ru-fallback). */
const CATALOGS = Object.freeze({ ru, en, zh });

/** Суффикс OS-двойника: отдельная запись реестра с тем же названием, что и базовая. */
const TWIN_SUFFIX = '.meta';

/**
 * Команды-механизмы, которые НЕ переназначаются (решение заказчика 2026-12-06,
 * задача c2abc15f): `Insert` — стандартная команда добавления элемента списка,
 * таблицы и дерева. В редакторе сочетаний записи нет, в палитре — тоже;
 * страница помечает строку явно.
 */
const NON_REASSIGNABLE_IDS = Object.freeze(['list.add']);

/** Платформа подписи в документе: Ctrl-форма (macOS в клиенте покажет Cmd). */
const PLATFORM = 'win32';

/** Заглушка сочетания у жеста (модификатор-онли/keyup): клавиши для показа нет. */
const GESTURE_DASH = '—';

/** Статичные подписи страницы (названия действий и областей — из словаря). */
const TEXT = Object.freeze({
  ru: Object.freeze({
    title: 'Горячие клавиши',
    intro:
      'Сгенерировано из реестра действий клиента (`client/src/renderer/lib/action-registry.ts`) ' +
      'скриптом `client/scripts/gen-hotkeys-doc.mjs`. Ручная правка страницы запрещена ' +
      '(ADR 3748f368): добавление действия в реестр меняет страницу при следующей генерации.',
    chord: 'Сочетание',
    action: 'Действие',
    gesture: 'жест',
    noChord: 'без сочетания',
    coverage: 'Снимок покрытия',
    actionsTotal: 'Действий в реестре',
    rowsTotal: 'Строк в таблицах (OS-двойники слиты)',
    mergedTotal: 'OS-двойников слито с базовыми строками',
    scopesTotal: 'Областей: глобальная и локальные контексты',
    globalTotal: 'Глобальных действий',
    localTotal: 'Локальных действий',
    chordedTotal: 'Действий с сочетаниями',
    gestureTotal: 'Жестов (модификатор-онли и keyup-пары)',
    missingTotal: 'Действий без сочетания (кроме жестов)',
    scopeColumn: 'Область',
    idColumn: 'id',
    titleKeyColumn: 'Ключ области',
    actionsColumn: 'Действий в реестре',
    gesturesColumn: 'Жестов в реестре',
    platformNote:
      'Подписи сочетаний — канонические (en) и без парных форм другой ОС: записи-двойники `.meta` сведены с базовыми строками; в клиенте на macOS `Meta` показывается как `Cmd`.',
    macNote:
      'macOS: клавиши Insert на клавиатурах Apple нет, поэтому клавиатурное добавление в списках и таблицах не поддерживается — добавление мышью и кнопкой (решение заказчика 2026-12-06, «Пока ограничение»); умолчания для macOS не вводятся.',
    nonReassignableTitle: 'Не переназначаемые команды',
    nonReassignableNote:
      'Команды механизмов поверхностей не переназначаются в редакторе сочетаний и не показываются в палитре команд: это стандартные клавиши взаимодействия со списком или таблицей (решение заказчика 2026-12-06).',
    notReassignable: 'не переназначается',
    langNote: 'Язык вывода: ru. Другие языки — `--lang en|zh`.',
  }),
  en: Object.freeze({
    title: 'Keyboard shortcuts',
    intro:
      'Generated from the client action registry (`client/src/renderer/lib/action-registry.ts`) ' +
      'by `client/scripts/gen-hotkeys-doc.mjs`. Do not edit this page by hand ' +
      '(ADR 3748f368): adding an action to the registry changes this page on the next run.',
    chord: 'Shortcut',
    action: 'Action',
    gesture: 'gesture',
    noChord: 'without shortcut',
    coverage: 'Coverage snapshot',
    actionsTotal: 'Actions in the registry',
    rowsTotal: 'Rows in the tables (OS twins merged)',
    mergedTotal: 'OS twins merged into base rows',
    scopesTotal: 'Scopes: global and local contexts',
    globalTotal: 'Global actions',
    localTotal: 'Local actions',
    chordedTotal: 'Actions with shortcuts',
    gestureTotal: 'Gestures (modifier-only and keyup pairs)',
    missingTotal: 'Actions without shortcuts, excluding gestures',
    scopeColumn: 'Scope',
    idColumn: 'id',
    titleKeyColumn: 'Scope key',
    actionsColumn: 'Actions in registry',
    gesturesColumn: 'Gestures in registry',
    platformNote:
      'Shortcut labels are canonical (en) and omit the twin form of the other OS: `.meta` twin entries are merged into their base rows; in the client macOS shows `Meta` as `Cmd`.',
    macNote:
      'macOS: Apple keyboards have no Insert key, so keyboard adding in lists and tables is not supported — use the mouse and the button (customer decision 2026-12-06, “a limitation for now”); no macOS defaults are introduced.',
    nonReassignableTitle: 'Non-reassignable commands',
    nonReassignableNote:
      'Surface mechanism commands are not reassigned in the shortcut editor and are not shown in the command palette: they are the standard keys for interacting with a list or table (customer decision 2026-12-06).',
    notReassignable: 'not reassignable',
    langNote: 'Output language: en. Other languages — `--lang ru|zh`.',
  }),
  zh: Object.freeze({
    title: '快捷键',
    intro:
      '本页由 `client/scripts/gen-hotkeys-doc.mjs` 根据客户端动作注册表 ' +
      '(`client/src/renderer/lib/action-registry.ts`) 生成。禁止手工编辑（ADR 3748f368）：' +
      '向注册表添加动作后，下次生成会更新本页。',
    chord: '快捷键',
    action: '动作',
    gesture: '手势',
    noChord: '无快捷键',
    coverage: '覆盖快照',
    actionsTotal: '注册表中的动作数',
    rowsTotal: '表格行数（已合并操作系统等价项）',
    mergedTotal: '已合并到基础行的操作系统等价项数',
    scopesTotal: '作用域数：全局与局部上下文',
    globalTotal: '全局动作',
    localTotal: '局部动作',
    chordedTotal: '有快捷键的动作',
    gestureTotal: '手势（仅修饰键与 keyup 对）',
    missingTotal: '无快捷键的动作（不含手势）',
    scopeColumn: '作用域',
    idColumn: 'id',
    titleKeyColumn: '作用域键',
    actionsColumn: '注册表动作数',
    gesturesColumn: '注册表手势数',
    platformNote:
      '快捷键标注为规范形式（en），不重复另一操作系统的等价形式：`.meta` 等价项已合并到基础行；客户端在 macOS 上把 `Meta` 显示为 `Cmd`。',
    macNote:
      'macOS：Apple 键盘没有 Insert 键，因此不支持用键盘在列表和表格中添加——请使用鼠标和按钮（客户决定 2026-12-06，“暂时限制”）；不为 macOS 引入默认快捷键。',
    nonReassignableTitle: '不可重新分配的命令',
    nonReassignableNote:
      '界面机制的命令不在快捷键编辑器中重新分配，也不显示在命令面板中：它们是用于与列表或表格交互的标准按键（客户决定 2026-12-06）。',
    notReassignable: '不可重新分配',
    langNote: '输出语言：zh。其他语言 — `--lang ru|en`。',
  }),
});

/** Статичные подписи выбранного языка. */
function words(lang) {
  const entry = TEXT[lang];
  if (entry === undefined) {
    throw new Error(
      `язык «${lang}» не поддерживается: ${HOTKEYS_LANGS.join(', ')}`, // i18n: technical — ошибка аргумента CLI, не пользовательская строка
    );
  }
  return entry;
}

/** Регистрация полного набора действий клиента (идемпотентно, один раз). */
let registered = false;
function registerAllActions() {
  if (registered) return;
  registered = true;
  appInternals.registerGlobalActions();
  registerMechanismActions();
  // Команды экранных панелей — тоже реестр (задача c2abc15f): страница обязана
  // показывать `Insert` / `Shift+Insert` добавления мысли и команды панелей.
  registerPanelCommandActions();
  registerPaletteActions();
}

/**
 * Паритет словарей: ключ обязан быть во ВСЕХ языках вывода. Проверка идёт по
 * самим словарям, потому что `t` отдаёт ru-fallback и скрыл бы пропуск в en/zh.
 */
export function assertTranslations(keys) {
  for (const lang of HOTKEYS_LANGS) {
    const catalog = CATALOGS[lang];
    for (const key of keys) {
      const value = catalog[key];
      if (typeof value !== 'string' || value === '') {
        throw new Error(
          `нет перевода «${key}» в словаре языка «${lang}»`, // i18n: technical — ошибка данных реестра/словаря
        );
      }
    }
  }
}

/** Перевод ключа текущего языка; паритет уже проверен `assertTranslations`. */
function translated(key, lang) {
  const value = t(key);
  if (value === key || value === '') {
    throw new Error(
      `нет перевода «${key}» в словаре языка «${lang}»`, // i18n: technical — ошибка данных реестра/словаря
    );
  }
  return value;
}

/**
 * OS-двойники: действия с суффиксом `.meta`, у которых есть базовая запись
 * (например, `structures.parents.meta` + `structures.parents`). Это ОДНО
 * нажатие на разных ОС, в документе — одна Ctrl-строка, без второй Meta-строки
 * с тем же названием (примечание страницы «без парных форм другой ОС»).
 */
function twinIdsOf(actions) {
  const ids = new Set(actions.map((action) => action.id));
  return new Set(
    actions
      .map((action) => action.id)
      .filter((id) => id.endsWith(TWIN_SUFFIX) && ids.has(id.slice(0, -TWIN_SUFFIX.length))),
  );
}

/**
 * Модель страницы: области в порядке показа, действия реестра и снимок покрытия.
 * Чистая относительно реестра и словаря: её проверяет юнит-тест полноты.
 *
 * `actionsOverride` — готовый набор записей для проверки модели на фикстуре
 * (юнит-тест действия без сочетания): без него регистрируется полный набор
 * клиента. Действие без сочетания — законная запись (ADR `fc1f92c9`): модель
 * не падает, строка получает пометку `noChord`, счётчик `missing` учитывает её
 * отдельно от действий с сочетаниями и жестов.
 */
export function buildHotkeysModel(lang = 'ru', actionsOverride = null) {
  const labels = words(lang);
  if (actionsOverride === null) registerAllActions();
  const previous = getLang();
  setLang(lang);
  try {
    const actions = actionsOverride === null ? allActions() : actionsOverride;
    const twinIds = twinIdsOf(actions);
    const visible = actions.filter((action) => !twinIds.has(action.id));
    const groupKeyOf = (action) => `${action.scope}\u0000${action.scopeTitleKey}`;
    // Паритет словарей по всем ключам реестра (ru/en/zh), а не только текущего.
    assertTranslations([
      ...new Set(actions.flatMap((action) => [action.titleKey, action.scopeTitleKey])),
    ]);
    // Счётчики областей — по РЕЕСТРУ (OS-двойники входят: это записи реестра),
    // строки таблиц — без двойников: одно нажатие показывается Ctrl-строкой.
    const registryGroups = new Map();
    for (const action of actions) {
      const key = groupKeyOf(action);
      const entry = registryGroups.get(key) ?? { total: 0, gestures: 0 };
      entry.total += 1;
      if (action.gesture === true) entry.gestures += 1;
      registryGroups.set(key, entry);
    }
    const scopes = new Map();
    let missing = 0;
    for (const action of visible) {
      const gestures = action.gesture === true;
      const chords = gestures ? [] : displayChords(action.defaultChords, PLATFORM);
      if (!gestures && chords.length === 0) missing += 1;
      // Группа — пара (область диспетчера, ключ названия): у `global` два
      // названия («Глобальные» и «Панельный уровень»), их таблицы раздельны.
      const groupKey = groupKeyOf(action);
      let scope = scopes.get(groupKey);
      if (scope === undefined) {
        const registry = registryGroups.get(groupKey) ?? { total: 0, gestures: 0 };
        scope = {
          id: action.scope,
          titleKey: action.scopeTitleKey,
          title: translated(action.scopeTitleKey, lang),
          isGlobal: action.scope === 'global',
          registryActions: registry.total,
          registryGestures: registry.gestures,
          actions: [],
        };
        scopes.set(groupKey, scope);
      }
      scope.actions.push({
        id: action.id,
        title: translated(action.titleKey, lang),
        chords,
        gesture: gestures,
        // Механизмы поверхностей (Insert в списках/таблицах) не переназначаются.
        reassignable: !NON_REASSIGNABLE_IDS.includes(action.id),
      });
    }
    // Действие без сочетания — штатная запись реестра (ADR fc1f92c9): страница
    // помечает строку явно, счётчик покрытия показывает её отдельной строкой.
    // Падение на `missing > 0` вернуло бы запрет, снятый задачей c81342e0.
    const ordered = [...scopes.values()].sort((a, b) => {
      if (a.isGlobal !== b.isGlobal) return a.isGlobal ? -1 : 1;
      return a.title.localeCompare(b.title, lang) || a.id.localeCompare(b.id);
    });
    const globalGroups = ordered.filter((scope) => scope.isGlobal);
    if (globalGroups.length === 0) {
      throw new Error('в реестре нет глобальной области'); // i18n: technical — ошибка модели реестра
    }
    const globalCount = actions.filter((action) => action.scope === 'global').length;
    return {
      lang,
      labels,
      scopes: ordered,
      coverage: {
        actions: actions.length,
        rows: visible.length,
        merged: twinIds.size,
        scopes: ordered.length,
        global: globalCount,
        local: actions.length - globalCount,
        withChords: actions.filter(
          (action) => action.gesture !== true && action.defaultChords.length > 0,
        ).length,
        gestures: actions.filter((action) => action.gesture === true).length,
        missing,
      },
    };
  } finally {
    setLang(previous);
  }
}

/** Строка таблицы: сочетания в backticks через « / », у жеста — заглушка. */
function chordCell(action, labels) {
  if (action.gesture) return `${GESTURE_DASH} (${labels.gesture})`;
  if (action.chords.length === 0) return labels.noChord;
  return action.chords.map((chord) => `\`${chord}\``).join(' / ');
}

/** Таблица области: «Сочетание | Действие». */
function scopeTable(scope, labels) {
  const rows = [
    `| ${labels.chord} | ${labels.action} |`,
    '| --- | --- |',
    ...scope.actions.map(
      (action) =>
        `| ${chordCell(action, labels)} | ${action.title}` +
        `${action.reassignable === false ? ` (${labels.notReassignable})` : ''} |`,
    ),
  ];
  return rows.join('\n');
}

/** Markdown-страница из готовой модели (чистое отображение, без окружения). */
export function renderHotkeysDoc(model) {
  const { labels, scopes } = model;
  const lines = [`# ${labels.title}`, '', labels.intro, ''];
  for (const scope of scopes) {
    if (scope.isGlobal) lines.push(`## ${scope.title}`, '', scopeTable(scope, labels), '');
  }
  for (const scope of scopes) {
    if (scope.isGlobal) continue;
    lines.push(`## ${scope.title} \`${scope.id}\``, '', scopeTable(scope, labels), '');
  }
  // Не переназначаемые механизмы — отдельный раздел: их сочетание стандартное
  // для поверхности, редактор сочетаний его не меняет и палитра не показывает.
  lines.push(`## ${labels.nonReassignableTitle}`, '', labels.nonReassignableNote, '');
  lines.push(`## ${labels.coverage}`, '');
  lines.push(`- ${labels.actionsTotal}: **${model.coverage.actions}**`);
  lines.push(`- ${labels.rowsTotal}: **${model.coverage.rows}**`);
  lines.push(`- ${labels.mergedTotal}: **${model.coverage.merged}**`);
  lines.push(`- ${labels.scopesTotal}: **${model.coverage.scopes}**`);
  lines.push(`- ${labels.globalTotal}: **${model.coverage.global}**`);
  lines.push(`- ${labels.localTotal}: **${model.coverage.local}**`);
  lines.push(`- ${labels.chordedTotal}: **${model.coverage.withChords}**`);
  lines.push(`- ${labels.gestureTotal}: **${model.coverage.gestures}**`);
  lines.push(`- ${labels.missingTotal}: **${model.coverage.missing}**`);
  lines.push(
    '',
    `| ${labels.scopeColumn} | ${labels.idColumn} | ${labels.titleKeyColumn} | ${labels.actionsColumn} | ${labels.gesturesColumn} |`,
    '| --- | --- | --- | --- | --- |',
  );
  for (const scope of scopes) {
    lines.push(
      `| ${scope.title} | \`${scope.id}\` | \`${scope.titleKey}\` | ${scope.registryActions} | ${scope.registryGestures} |`,
    );
  }
  lines.push('', labels.platformNote, '', labels.macNote, '', labels.langNote);
  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

/** Готовая страница выбранного языка (вход CLI и теста идемпотентности). */
export function buildHotkeysDoc(lang = 'ru') {
  return renderHotkeysDoc(buildHotkeysModel(lang));
}

/** Разбор аргументов CLI: `--lang`, `--out`, `--help`; неизвестный флаг — ошибка. */
export function parseArgs(argv) {
  const options = { lang: 'ru', out: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--lang' || arg === '--out') {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`флаг ${arg} требует значения`); // i18n: technical — ошибка аргумента CLI
      }
      index += 1;
      if (arg === '--lang') options.lang = value;
      else options.out = value;
      continue;
    }
    throw new Error(`неизвестный аргумент «${arg}»`); // i18n: technical — ошибка аргумента CLI
  }
  if (!options.help && !HOTKEYS_LANGS.includes(options.lang)) {
    throw new Error(
      `язык «${options.lang}» не поддерживается: ${HOTKEYS_LANGS.join(', ')}`, // i18n: technical — ошибка аргумента CLI
    );
  }
  return options;
}

const USAGE = [
  'Использование: tsx scripts/gen-hotkeys-doc.mjs [--lang ru|en|zh] [--out <file>]',
  '',
  'Печатает markdown-страницу «Горячие клавиши» из реестра действий клиента.',
  'Без --out текст идёт в stdout; страницу базы знаний обновляет оркестратор.',
].join('\n');

/** Точка входа CLI. */
export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const doc = buildHotkeysDoc(options.lang);
  if (options.out === null) process.stdout.write(doc);
  else writeFileSync(options.out, doc, 'utf8');
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
