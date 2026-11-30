#!/usr/bin/env node
/**
 * gen-hotkeys-doc — генератор документации «Горячие клавиши» из реестра действий
 * клиента (требование 812420d1, ADR 3748f368, задача 09708dad).
 *
 * Что делает. Регистрирует полный набор действий клиента (глобальные — `app.ts`,
 * механизмы — `registerMechanismActions`, палитра — `registerPaletteActions`),
 * группирует их по областям (global + локальные контексты), берёт названия из
 * словаря выбранного языка (`titleKey`/`scopeTitleKey`) и печатает markdown:
 * таблицы по областям + снимок покрытия (действия, области, жесты, действия без
 * сочетаний).
 *
 * Сочетания — только через общий `formatChord` (внутри `displayChords` из
 * `lib/shortcut-editor.ts`): парные формы другой ОС не дублируются, подписи
 * знаков и numpad человекочитаемые. Раскладка в Node недоступна — подписи
 * канонические (en), как и в офлайн-документе; в клиенте на macOS `Meta`
 * показывается как `Cmd`.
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
import { registerPaletteActions } from '../src/renderer/lib/command-palette.ts';
import { displayChords } from '../src/renderer/lib/shortcut-editor.ts';
import { getLang, setLang, t } from '../src/renderer/lib/i18n.ts';

/** Языки вывода: словари клиента (`lib/locales`), паритет проверяет guard-i18n. */
export const HOTKEYS_LANGS = Object.freeze(['ru', 'en', 'zh']);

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
    coverage: 'Снимок покрытия',
    actionsTotal: 'Действий в реестре',
    scopesTotal: 'Областей: глобальная и локальные контексты',
    globalTotal: 'Глобальных действий',
    localTotal: 'Локальных действий',
    gestureTotal: 'Жестов (модификатор-онли и keyup-пары)',
    missingTotal: 'Действий без сочетаний, кроме жестов',
    scopeColumn: 'Область',
    idColumn: 'id',
    titleKeyColumn: 'Ключ области',
    actionsColumn: 'Действий',
    gesturesColumn: 'Жестов',
    platformNote:
      'Подписи сочетаний — канонические (en) и без парных форм другой ОС; в клиенте на macOS `Meta` показывается как `Cmd`.',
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
    coverage: 'Coverage snapshot',
    actionsTotal: 'Actions in the registry',
    scopesTotal: 'Scopes: global and local contexts',
    globalTotal: 'Global actions',
    localTotal: 'Local actions',
    gestureTotal: 'Gestures (modifier-only and keyup pairs)',
    missingTotal: 'Actions without shortcuts, excluding gestures',
    scopeColumn: 'Scope',
    idColumn: 'id',
    titleKeyColumn: 'Scope key',
    actionsColumn: 'Actions',
    gesturesColumn: 'Gestures',
    platformNote:
      'Shortcut labels are canonical (en) and omit the twin form of the other OS; in the client macOS shows `Meta` as `Cmd`.',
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
    coverage: '覆盖快照',
    actionsTotal: '注册表中的动作数',
    scopesTotal: '作用域数：全局与局部上下文',
    globalTotal: '全局动作',
    localTotal: '局部动作',
    gestureTotal: '手势（仅修饰键与 keyup 对）',
    missingTotal: '无快捷键的动作（不含手势）',
    scopeColumn: '作用域',
    idColumn: 'id',
    titleKeyColumn: '作用域键',
    actionsColumn: '动作数',
    gesturesColumn: '手势数',
    platformNote:
      '快捷键标注为规范形式（en），不重复另一操作系统的等价形式；客户端在 macOS 上把 `Meta` 显示为 `Cmd`。',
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
  registerPaletteActions();
}

/** Перевод ключа; отсутствие ключа в словаре — явная ошибка, а не сырой ключ в docs. */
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
 * Модель страницы: области в порядке показа, действия реестра и снимок покрытия.
 * Чистая относительно реестра и словаря: её проверяет юнит-тест полноты.
 */
export function buildHotkeysModel(lang = 'ru') {
  const labels = words(lang);
  registerAllActions();
  const previous = getLang();
  setLang(lang);
  try {
    const scopes = new Map();
    const actions = allActions();
    let missing = 0;
    for (const action of actions) {
      const gestures = action.gesture === true;
      const chords = gestures ? [] : displayChords(action.defaultChords, PLATFORM);
      if (!gestures && chords.length === 0) missing += 1;
      // Группа — пара (область диспетчера, ключ названия): у `global` два
      // названия («Глобальные» и «Панельный уровень»), их таблицы раздельны.
      const groupKey = `${action.scope}\u0000${action.scopeTitleKey}`;
      let scope = scopes.get(groupKey);
      if (scope === undefined) {
        scope = {
          id: action.scope,
          titleKey: action.scopeTitleKey,
          title: translated(action.scopeTitleKey, lang),
          isGlobal: action.scope === 'global',
          actions: [],
        };
        scopes.set(groupKey, scope);
      }
      scope.actions.push({
        id: action.id,
        title: translated(action.titleKey, lang),
        chords,
        gesture: gestures,
      });
    }
    if (missing > 0) {
      throw new Error(
        `действия без сочетаний (кроме жестов): ${missing} — реестр обязан задавать умолчания`, // i18n: technical — ошибка модели реестра
      );
    }
    const ordered = [...scopes.values()].sort((a, b) => {
      if (a.isGlobal !== b.isGlobal) return a.isGlobal ? -1 : 1;
      return a.title.localeCompare(b.title, lang) || a.id.localeCompare(b.id);
    });
    const globalScope = ordered.find((scope) => scope.isGlobal);
    if (globalScope === undefined) {
      throw new Error('в реестре нет глобальной области'); // i18n: technical — ошибка модели реестра
    }
    return {
      lang,
      labels,
      scopes: ordered,
      coverage: {
        actions: actions.length,
        scopes: ordered.length,
        global: globalScope.actions.length,
        local: actions.length - globalScope.actions.length,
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
  return action.chords.map((chord) => `\`${chord}\``).join(' / ');
}

/** Таблица области: «Сочетание | Действие». */
function scopeTable(scope, labels) {
  const rows = [
    `| ${labels.chord} | ${labels.action} |`,
    '| --- | --- |',
    ...scope.actions.map((action) => `| ${chordCell(action, labels)} | ${action.title} |`),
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
  lines.push(`## ${labels.coverage}`, '');
  lines.push(`- ${labels.actionsTotal}: **${model.coverage.actions}**`);
  lines.push(`- ${labels.scopesTotal}: **${model.coverage.scopes}**`);
  lines.push(`- ${labels.globalTotal}: **${model.coverage.global}**`);
  lines.push(`- ${labels.localTotal}: **${model.coverage.local}**`);
  lines.push(`- ${labels.gestureTotal}: **${model.coverage.gestures}**`);
  lines.push(`- ${labels.missingTotal}: **${model.coverage.missing}**`);
  lines.push(
    '',
    `| ${labels.scopeColumn} | ${labels.idColumn} | ${labels.titleKeyColumn} | ${labels.actionsColumn} | ${labels.gesturesColumn} |`,
    '| --- | --- | --- | --- | --- |',
  );
  for (const scope of scopes) {
    const gestures = scope.actions.filter((action) => action.gesture).length;
    lines.push(
      `| ${scope.title} | \`${scope.id}\` | \`${scope.titleKey}\` | ${scope.actions.length} | ${gestures} |`,
    );
  }
  lines.push('', labels.platformNote, '', labels.langNote);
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
