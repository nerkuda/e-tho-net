/**
 * Сторож редактора сочетаний клавиш (задача bfa8de67, ТП 3 `1efb393c`;
 * требования `238aa693` — локализация названий, `941cc289` — хранение
 * переназначений, `54334971` — состав и группы).
 *
 * Правило: редактор — ТОЛЬКО представление реестра действий
 * (`lib/action-registry.ts`), а не второй перечень команд. Сторож держит
 * контракты модуля `lib/shortcut-editor.ts`:
 *
 * 1. Состав строк задан id записей реестра: каждое действие из
 *    `EDITOR_GROUP_DEFS` существует в реестре; своих названий, сочетаний
 *    литералом и русских строк в модуле нет — только ключи словаря.
 * 2. Названия контекстов — ключи `scopeTitleKey` записей реестра, переведённые
 *    в `ru`, `en`, `zh`; ни один потребитель (редактор, палитра) не пишет
 *    название контекста литералом.
 * 3. Запись — только через `saveKeymapOverrides` (`lib/user-settings.ts`):
 *    в модуле нет `localStorage`, `fetch(` и маршрута настроек.
 * 4. Второго диалога настройки сочетаний нет: `COMMENT_KEYMAP_DEFAULTS` читает
 *    только CM6-перекрытие, список команд из неё не строится. Подписи команд
 *    поля комментария читают реестр действий (`effectiveChords`/`displayChords`,
 *    требование 3cc99fb8), а не карту умолчаний.
 * 5. Временный capture-слушатель записи сочетания существует РОВНО один, живёт
 *    внутри публичного входа записи `openShortcutCapture` (ставится
 *    `attachCapture`, снимается `detachCapture` тем же обработчиком) и вне
 *    диалога записи инертен.
 * 6. Временного хука `window.__openShortcutEditor` нет: публичный вход —
 *    `openShortcutEditor` из `app.ts` (ADR `ee42b3cf`, задача `23dc28a6`).
 * 7. Действия без клавиатурного сочетания (`defaultChords: []`, ADR `fc1f92c9`,
 *    задача `c81342e0`) в редактор не выводятся: строка задаётся таблицей
 *    групп, а не отсутствием сочетания (решение заказчика 08.12.2026).
 *    Детектор проверяется таблицей фикстур с базовой линией
 *    `CHORDLESS_ROW_CASE_LINE`: снятая фикстура и фикстура вне линии — красный;
 *    в таблице есть red-фикстура и чистая.
 * 8. Группа «Таймлапс» (`timelapse-commands`, волна 23, ошибка 909ebbf3)
 *    объявлена в `EDITOR_GROUP_DEFS` с восемью командами поверхности и тогглами
 *    вида в порядке показа: снятие группы или команды из неё — красный. Волной 26
 *    (задача 9ad1ea8d) `timelapse.screenshot` из группы убрана, добавлена группа
 *    приложения `app-commands` с командой `app.screenshot` (Ctrl+F3).
 *
 * Сторож входит в обычный прогон `npm -w @etn/client test`.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { before, describe, it } from 'node:test';

import { appInternals } from '../src/renderer/app.js';
import {
  COMMENT_ACTION_DEFS,
  EDITOR_ACTION_DEFS,
  PUBLICATION_DOCUMENT_ACTION_DEFS,
  actionRegistryInternals,
  allActions,
  defineActions,
} from '../src/renderer/lib/action-registry.js';
import { en } from '../src/renderer/lib/locales/en.js';
import { ru } from '../src/renderer/lib/locales/ru.js';
import { zh } from '../src/renderer/lib/locales/zh.js';
import { EDITOR_GROUP_DEFS } from '../src/renderer/lib/shortcut-editor.js';
import { PANEL_COMMAND_DEFS } from '../src/renderer/lib/panel-commands.js';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const RENDERER_ROOT = path.resolve(import.meta.dirname, '..', 'src', 'renderer');
const EDITOR_REL = 'lib/shortcut-editor.ts';

/** Словари локалей: название контекста обязано быть переведено во всех трёх. */
const LOCALES: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
  ['ru', ru as Readonly<Record<string, string>>],
  ['en', en as Readonly<Record<string, string>>],
  ['zh', zh as Readonly<Record<string, string>>],
];

/** Рекурсивно собирает `.ts`-файлы под каталогом (posix-пути от `renderer/`). */
function collectTsFiles(dir: string, base = ''): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const rel = base === '' ? entry.name : `${base}/${entry.name}`;
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...collectTsFiles(abs, rel));
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(rel);
  }
  return out;
}

const SOURCES = new Map(
  collectTsFiles(RENDERER_ROOT).map((rel) => [
    rel,
    fs.readFileSync(path.join(RENDERER_ROOT, rel), 'utf8'),
  ]),
);

const EDITOR_SOURCE = SOURCES.get(EDITOR_REL);
assert.ok(EDITOR_SOURCE !== undefined, `есть ${EDITOR_REL}`);

/** Исходник без комментариев: проверки литералов смотрят только код. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

/** Строковые литералы кода: одинарные, двойные и шаблонные без подстановок. */
function stringLiterals(code: string): string[] {
  const out: string[] = [];
  for (const re of [/'([^'\\\n]*)'/g, /"([^"\\\n]*)"/g, /`([^`\\$\n]*)`/g]) {
    for (const match of code.matchAll(re)) out.push(match[1]!);
  }
  return out;
}

/** Значения ключей названий контекстов во всех локалях. */
function contextTitles(): string[] {
  const titles = new Set<string>();
  for (const [, dict] of LOCALES) {
    for (const [key, value] of Object.entries(dict)) {
      if (/(^|\.)scope\./.test(key) && value.trim() !== '') titles.add(value);
    }
  }
  return [...titles];
}

/** Литералы названий контекстов в исходниках потребителей (не локали). */
function contextLiteralOffenders(sources: ReadonlyMap<string, string>): string[] {
  const titles = contextTitles();
  const offenders: string[] = [];
  for (const [rel, source] of sources) {
    if (rel.startsWith('lib/locales/')) continue;
    const code = stripComments(source);
    for (const title of titles) {
      if (code.includes(`'${title}'`) || code.includes(`"${title}"`)) {
        offenders.push(`${rel}: название контекста «${title}» литералом`);
      }
    }
  }
  return offenders;
}

/** Действия, которые редактор выводит строками (в порядке групп). */
function editorActionIds(): string[] {
  return EDITOR_GROUP_DEFS.flatMap((def) => [...def.actions]);
}

/**
 * Строки редактора для действий без сочетания (нарушение правила 7): пустой
 * `defaultChords` у выведенного в редактор действия — строка без комбинации.
 * Пустая таблица групп нарушением не считается, её пустоту проверяет отдельный
 * тест «линия пуста — красный».
 */
function chordlessEditorRows(
  ids: readonly string[],
  actions: ReadonlyArray<{ id: string; defaultChords: readonly string[] }>,
): string[] {
  const byId = new Map(actions.map((action) => [action.id, action]));
  return ids.filter((id) => {
    const action = byId.get(id);
    return action !== undefined && action.defaultChords.length === 0;
  });
}

/**
 * Фикстура детектора `chordlessEditorRows`: строки редактора, записи реестра и
 * ожидаемый результат. Таблица — данные самопроверки, поэтому её имена
 * сверяются с базовой линией {@link CHORDLESS_ROW_CASE_LINE}: снятая фикстура
 * и фикстура вне линии — красный. Снятие строки линии вместе с фикстурой
 * краснит якорь скелета и тексты `it`.
 */
interface ChordlessRowCase {
  name: string;
  ids: readonly string[];
  actions: ReadonlyArray<{ id: string; defaultChords: readonly string[] }>;
  expected: readonly string[];
}

const CHORDLESS_ROW_CASES: readonly ChordlessRowCase[] = [
  {
    name: 'действие без сочетания в таблице групп',
    ids: ['probe.chordless'],
    actions: [
      { id: 'probe.chordless', defaultChords: [] },
      { id: 'probe.withChord', defaultChords: ['Ctrl+B'] },
    ],
    expected: ['probe.chordless'],
  },
  {
    name: 'действие с сочетанием и отсутствующая запись',
    ids: ['probe.withChord', 'probe.missing'],
    actions: [{ id: 'probe.withChord', defaultChords: ['Ctrl+B'] }],
    expected: [],
  },
];

/** Базовая линия таблицы фикстур: снимок имён; строка живёт вместе с фикстурой. */
const CHORDLESS_ROW_CASE_LINE: readonly string[] = [
  'действие без сочетания в таблице групп',
  'действие с сочетанием и отсутствующая запись',
];

describe('сторож: редактор сочетаний — представление реестра (bfa8de67)', () => {
  before(() => {
    actionRegistryInternals.reset();
    defineActions(COMMENT_ACTION_DEFS);
    defineActions(EDITOR_ACTION_DEFS);
    defineActions(PUBLICATION_DOCUMENT_ACTION_DEFS);
    defineActions(PANEL_COMMAND_DEFS);
    appInternals.registerGlobalActions();
  });

  it('состав строк — id записей реестра, все резолвятся', () => {
    const ids = editorActionIds();
    assert.equal(new Set(ids).size, ids.length, 'id строк редактора не повторяются');
    const registry = new Map(allActions().map((action) => [action.id, action]));
    const missing = ids.filter((id) => !registry.has(id));
    assert.deepEqual(
      missing,
      [],
      'Действие редактора обязано существовать в реестре (иначе строка молча исчезает):\n' +
        missing.join('\n'),
    );
  });

  it('действия без сочетания в редактор не выводятся', () => {
    const ids = editorActionIds();
    assert.ok(ids.length > 0, 'таблица групп не пуста — линия включения живая');
    const registry = allActions();
    assert.ok(registry.length > 0, 'реестр не пуст');

    assert.deepEqual(
      chordlessEditorRows(ids, registry),
      [],
      'Строка без комбинации не заводится: состав редактора — таблица групп, ' +
        'а не отсутствие сочетания (решение заказчика 08.12.2026)',
    );

    // Линия включения фикстур детектора: пустая линия, снятая фикстура и
    // фикстура вне линии — красный (двусторонняя сверка имён).
    assert.ok(CHORDLESS_ROW_CASE_LINE.length > 0, 'линия фикстур детектора не пуста');
    assert.deepEqual(
      CHORDLESS_ROW_CASES.map((fixture) => fixture.name).sort(),
      [...CHORDLESS_ROW_CASE_LINE].sort(),
      'линия фикстур — снимок таблицы: снятая фикстура и фикстура вне линии краснят',
    );
    for (const fixture of CHORDLESS_ROW_CASES) {
      assert.deepEqual(
        chordlessEditorRows(fixture.ids, fixture.actions),
        fixture.expected,
        fixture.name,
      );
    }
    assert.ok(
      CHORDLESS_ROW_CASES.some((fixture) => fixture.expected.length > 0),
      'в таблице есть red-фикстура: нарушение обязано краснить',
    );
    assert.ok(
      CHORDLESS_ROW_CASES.some((fixture) => fixture.expected.length === 0),
      'в таблице есть чистая фикстура: законная форма остаётся без нарушений',
    );
  });

  it('редактор не держит своих названий и сочетаний литералом', () => {
    const code = stripComments(EDITOR_SOURCE!);
    const literals = stringLiterals(code);
    assert.deepEqual(
      literals.filter((value) => /[А-Яа-яЁё]/.test(value)),
      [],
      'названия действий/групп — только ключи словаря (требование 238aa693)',
    );
    assert.deepEqual(
      literals.filter((value) => /(?:Ctrl|Alt|Shift|Meta|Cmd)\+/.test(value)),
      [],
      'сочетания — из записей реестра, не литералом (требование f806ea75)',
    );
    assert.ok(code.includes('allActions()'), 'строки строятся по актуальному реестру');
  });

  it('у действия редактора есть перевод названия контекста в ru, en, zh', () => {
    const registry = new Map(allActions().map((action) => [action.id, action]));
    const problems: string[] = [];
    for (const id of editorActionIds()) {
      const action = registry.get(id);
      if (action === undefined) continue; // отсутствие записи ловит тест выше
      for (const [lang, dict] of LOCALES) {
        const value = dict[action.scopeTitleKey];
        if (typeof value !== 'string' || value.trim() === '') {
          problems.push(`${id}: scopeTitleKey "${action.scopeTitleKey}" отсутствует в ${lang}`);
        }
      }
    }
    assert.deepEqual(
      problems,
      [],
      'Контекст без перевода безымянен в пометках перекрытия:\n' + problems.join('\n'),
    );
  });

  it('потребители не пишут названия контекстов литералом', () => {
    const offenders = contextLiteralOffenders(SOURCES);
    assert.deepEqual(
      offenders,
      [],
      'Название контекста — перевод ключа scopeTitleKey, а не строка в коде:\n' +
        offenders.join('\n'),
    );
  });

  it('детектор литералов контекста краснеет на умышленном нарушении', () => {
    const probe = new Map([
      ['lib/probe.ts', "const title = 'Поле комментария';"],
      ['lib/locales/ru.ts', "'Поле комментария': 'Поле комментария',"],
    ]);
    assert.deepEqual(contextLiteralOffenders(probe), [
      'lib/probe.ts: название контекста «Поле комментария» литералом',
    ]);
  });

  it('запись — только через saveKeymapOverrides, без обхода слоя настроек', () => {
    const code = stripComments(EDITOR_SOURCE!);
    assert.ok(
      code.includes("import { saveKeymapOverrides } from './user-settings.js';"),
      'сохранение идёт через общий слой пользовательских настроек',
    );
    assert.equal(
      (code.match(/saveKeymapOverrides\s*\(/g) ?? []).length,
      1,
      'одна точка записи карты (требование 941cc289)',
    );
    for (const forbidden of [
      'localStorage',
      'sessionStorage',
      'fetch(',
      '/users/me/settings',
      'setMySetting',
    ]) {
      assert.ok(
        !code.includes(forbidden),
        `редактор не обращается к хранилищу напрямую (${forbidden})`,
      );
    }
  });

  it('второго диалога настройки сочетаний нет', () => {
    const consumers: string[] = [];
    for (const [rel, source] of SOURCES) {
      if (rel === 'lib/keymap.ts' || rel.startsWith('lib/locales/')) continue;
      if (/\bCOMMENT_KEYMAP_DEFAULTS\b/.test(stripComments(source))) consumers.push(rel);
    }
    assert.deepEqual(
      consumers.sort(),
      ['editor/comment-format.ts'],
      'карту умолчаний читает только CM6-перекрытие — второй диалог настройки ' +
        'сочетаний не возвращается (задача de6044d4)',
    );
    const listBuilders = [...SOURCES]
      .filter(([, source]) => /Object\.keys\(\s*COMMENT_KEYMAP_DEFAULTS\s*\)/.test(source))
      .map(([rel]) => rel);
    assert.deepEqual(listBuilders, [], 'список команд из карты умолчаний не строится');
  });

  it('временный capture-слушатель — один и только в диалоге записи', () => {
    const code = stripComments(EDITOR_SOURCE!);
    // Любая capture-установка keydown на window — не только именованным
    // обработчиком: стрелка-заглушка так же обходит «одну точку перехвата».
    const adds = [
      ...code.matchAll(
        /window\.addEventListener\('keydown',[^;]*?,\s*(?:true|\{\s*capture:\s*true\s*\})\)/g,
      ),
    ];
    assert.equal(adds.length, 1, 'ровно один capture-перехват записи сочетания');
    const add = adds[0]![0];
    assert.match(add, /\bonCaptureKey\b/, 'перехват — обработчик диалога записи');
    assert.ok(
      code.includes("window.removeEventListener('keydown', onCaptureKey, true)"),
      'слушатель снимается тем же обработчиком',
    );
    const addIndex = code.indexOf(add);
    const entryIndex = code.indexOf('export function openShortcutCapture(');
    const attachIndex = code.indexOf('const attachCapture');
    const handlerStart = code.indexOf('function onCaptureKey(');
    assert.ok(entryIndex >= 0, 'есть публичный вход записи openShortcutCapture');
    assert.ok(attachIndex >= 0, 'есть точка установки перехвата attachCapture');
    assert.ok(
      attachIndex < addIndex && addIndex > entryIndex && addIndex < handlerStart,
      'слушатель ставится внутри openShortcutCapture при открытии диалога, а не при загрузке модуля',
    );
    const handlerEnd = code.indexOf('const showPendingChord', handlerStart);
    assert.ok(handlerStart >= 0 && handlerEnd > handlerStart, 'есть тело onCaptureKey');
    assert.match(
      code.slice(handlerStart, handlerEnd),
      /if \(closed \|\| applying\) return;/,
      'вне режима записи слушатель инертен',
    );
  });

  it('временного хука window.__openShortcutEditor нет', () => {
    const offenders = [...SOURCES]
      .filter(([, source]) => source.includes('__openShortcutEditor'))
      .map(([rel]) => rel);
    assert.deepEqual(
      offenders,
      [],
      'публичный вход редактора — openShortcutEditor; хук удалён задачей 23dc28a6:\n' +
        offenders.join('\n'),
    );
    const app = SOURCES.get('app.ts');
    assert.ok(app !== undefined, 'есть app.ts');
    assert.ok(
      app.includes("import { openShortcutEditor } from './lib/shortcut-editor.js';"),
      'app.ts импортирует публичный вход модуля',
    );
    assert.ok(app.includes("id: 'app.shortcutEditor'"), 'действие app.shortcutEditor объявлено');
    assert.ok(app.includes('openShortcutEditor()'), 'пункт/сочетание вызывает публичный вход');
  });

  it('группа «Таймлапс» объявлена с восемью командами поверхности вида (волна 23, волна 26)', () => {
    const group = EDITOR_GROUP_DEFS.find((def) => def.id === 'timelapse-commands');
    assert.ok(group !== undefined, 'группа timelapse-commands объявлена в таблице групп');
    assert.equal(group.titleKey, 'shortcutEditor.group.timelapse', 'название группы — ключ словаря');
    assert.deepEqual(
      [...group.actions],
      [
        'timelapse.play',
        'timelapse.jumpStart',
        'timelapse.jumpEnd',
        'timelapse.recordToggle',
        'timelapse.settings',
        'timelapse.fitNetwork',
        'timelapse.toggleHideInactive',
        'timelapse.toggleShowDiary',
      ],
      'группа «Таймлапс» — восемь команд поверхности вида (волна 23, ошибка 909ebbf3; волна 26)',
    );
  });

  it('группа приложения объявлена с командой снимка окна (волна 26)', () => {
    const group = EDITOR_GROUP_DEFS.find((def) => def.id === 'app-commands');
    assert.ok(group !== undefined, 'группа app-commands объявлена в таблице групп');
    assert.equal(group.titleKey, 'shortcutEditor.group.app', 'название группы — ключ словаря');
    assert.deepEqual(
      [...group.actions],
      ['app.screenshot'],
      'группа «Приложение» — команда снимка окна app.screenshot (волна 26, задача 9ad1ea8d)',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '1f81a803bfe70178';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'состав строк — id записей реестра, все резолвятся', hash: '90970811c7d9ccbd' },
  { name: 'действия без сочетания в редактор не выводятся', hash: 'bed77c96a68a46b1' },
  { name: 'редактор не держит своих названий и сочетаний литералом', hash: '2a231726137085ff' },
  { name: 'у действия редактора есть перевод названия контекста в ru, en, zh', hash: '0691653c0c887d55' },
  { name: 'потребители не пишут названия контекстов литералом', hash: 'cce2964763455286' },
  { name: 'детектор литералов контекста краснеет на умышленном нарушении', hash: '4f0aeb16b1fa3d29' },
  { name: 'запись — только через saveKeymapOverrides, без обхода слоя настроек', hash: 'fa835f50e0d090b2' },
  { name: 'второго диалога настройки сочетаний нет', hash: 'f55032cc3b5e45ff' },
  { name: 'временный capture-слушатель — один и только в диалоге записи', hash: 'acda814ed21f6eaf' },
  { name: 'временного хука window.__openShortcutEditor нет', hash: 'fa933b3457a655c1' },
  { name: 'группа «Таймлапс» объявлена с восемью командами поверхности вида (волна 23, волна 26)', hash: '1265b473ce4cd362' },
  { name: 'группа приложения объявлена с командой снимка окна (волна 26)', hash: 'a9206d7ec4d005c6' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
