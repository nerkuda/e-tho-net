/**
 * Тест генератора страницы «Горячие клавиши» (требование 812420d1, ADR
 * 3748f368, задача 09708dad): полнота покрытия реестра (каждое действие, каждая
 * область, каждый контекст), слияние OS-двойников, точный снимок покрытия,
 * идемпотентность вывода, паритет словарей и разбор аргументов CLI.
 *
 * Генератор регистрирует полный набор действий клиента (как `initKeyboard`):
 * импорт `app.ts` + `registerMechanismActions` + `registerPaletteActions`.
 * Поэтому тест сверяет модель со ВСЕМ реестром, а не с выборкой.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const {
  HOTKEYS_LANGS,
  assertTranslations,
  buildHotkeysDoc,
  buildHotkeysModel,
  parseArgs,
  renderHotkeysDoc,
} = await import('../scripts/gen-hotkeys-doc.mjs');
const { allActions } = await import('../src/renderer/lib/action-registry.js');
const { getLang, setLang, t } = await import('../src/renderer/lib/i18n.js');

import type { MessageKey } from '../src/renderer/lib/i18n.js';

/** OS-двойники 0.17.2: отдельные `.meta`-записи с базовой парой (блокер приёмки). */
const EXPECTED_TWINS = [
  'structures.children.meta',
  'structures.parents.meta',
  'table.copy.meta',
  'tree.copy.meta',
];

/** Выполнить проверку на выбранном языке словаря и вернуть прежний язык. */
function withLang<T>(lang: string, run: () => T): T {
  const previous = getLang();
  setLang(lang);
  try {
    return run();
  } finally {
    setLang(previous);
  }
}

/** Действия модели по id — независимая карта для сверок. */
function rowsById(
  model: ReturnType<typeof buildHotkeysModel>,
): Map<
  string,
  { id: string; title: string; chords: readonly string[]; gesture: boolean; reassignable: boolean }
> {
  const rows = new Map<
    string,
    { id: string; title: string; chords: readonly string[]; gesture: boolean; reassignable: boolean }
  >();
  for (const scope of model.scopes) {
    for (const action of scope.actions) rows.set(action.id, action);
  }
  return rows;
}

/** Группа модели — пара «область диспетчера + scopeTitleKey». */
function groupKeyOf(action: { scope: string; scopeTitleKey: string }): string {
  return `${action.scope}\u0000${action.scopeTitleKey}`;
}

/** OS-двойники реестра — независимое от генератора ожидание. */
function twinIdsOf(actions: readonly { id: string }[]): string[] {
  const ids = new Set(actions.map((action) => action.id));
  return actions
    .filter((action) => action.id.endsWith('.meta') && ids.has(action.id.slice(0, -'.meta'.length)))
    .map((action) => action.id)
    .sort();
}

describe('hotkeys-doc: полнота реестра', () => {
  it('модель покрывает каждое действие и каждую область, OS-двойники слиты', () => {
    const model = buildHotkeysModel('ru');
    const actions = allActions();
    const twins = twinIdsOf(actions);
    assert.deepEqual(twins, EXPECTED_TWINS, 'OS-двойники реестра — ровно четыре записи');
    const visible = actions.filter((action) => !twins.includes(action.id));
    const rows = rowsById(model);
    assert.equal(rows.size, visible.length, 'в таблицах все действия, кроме OS-двойников');
    for (const id of EXPECTED_TWINS) {
      assert.ok(!rows.has(id), `Meta-строка ${id} не печатается отдельно`);
    }
    assert.equal(
      model.scopes.length,
      new Set(visible.map((action) => groupKeyOf(action))).size,
      'групп ровно столько, сколько пар область+scopeTitleKey в реестре',
    );
    const scopes = new Map(
      model.scopes.map((scope) => [`${scope.id}\u0000${scope.titleKey}`, scope]),
    );
    withLang('ru', () => {
      for (const action of visible) {
        const row = rows.get(action.id);
        assert.ok(row !== undefined, `действие ${action.id} попало в вывод`);
        assert.equal(
          row!.title,
          t(action.titleKey as MessageKey),
          `название ${action.id} — из словаря`,
        );
        assert.equal(
          scopes.get(groupKeyOf(action))?.title,
          t(action.scopeTitleKey as MessageKey),
          `группа ${action.scope} — по scopeTitleKey`,
        );
      }
    });
    for (const scope of model.scopes) {
      assert.ok(scope.actions.length > 0, `область ${scope.id} не пустая`);
    }
  });

  it('снимок покрытия считает все глобальные группы и весь реестр', () => {
    const model = buildHotkeysModel('en');
    const actions = allActions();
    const twins = twinIdsOf(actions);
    const visible = actions.filter((action) => !twins.includes(action.id));
    const global = actions.filter((action) => action.scope === 'global').length;
    // Обе глобальные группы (`global` с двумя scopeTitleKey) входят в счётчик.
    assert.ok(model.scopes.filter((scope) => scope.isGlobal).length >= 2, 'глобальных групп две');
    assert.deepEqual(model.coverage, {
      actions: actions.length,
      rows: visible.length,
      merged: twins.length,
      scopes: new Set(visible.map((action) => groupKeyOf(action))).size,
      global,
      local: actions.length - global,
      gestures: actions.filter((action) => action.gesture === true).length,
      // Действие без сочетания — законная запись реестра (ADR fc1f92c9):
      // счётчик вычисляется, а не прибит нулём, иначе первая же реальная
      // команда без сочетания (задачи 10f61d81/32e63179) роняет тест.
      // `missing` — по ВИДИМЫМ действиям (без OS-двойников), как в генераторе:
      // иначе первый chordless-двойник даёт ложную красноту.
      missing: visible.filter(
        (action) => action.gesture !== true && action.defaultChords.length === 0,
      ).length,
      withChords: actions.filter(
        (action) => action.gesture !== true && action.defaultChords.length > 0,
      ).length,
    });
    // Явные числа 0.17.1 (260/254/6/46/34/226/4/0) — страховка от регресса формул.
    // +6 действий контекст-меню поверхностей (задача 62032bf9).
    // +14 действий клавиатуры календаря (требование 6423f147, задача fd6aa128).
    // +12 действий редактора мысли и локального зума (требования 37e4e6ab,
    // 8866647b, задача 8572ef40): 6 команд области `editor` и 6 шагов зума.
    // +3 действия клавиатуры карты (требование 1008cd8f, задача e564bbf4):
    // Space — выделение, PgUp/PgDn — постраничный обход зон.
    // +2 глобальных перехода к комментарию/дневнику мысли (задача fd1ed139).
    // +22 команды экранных панелей и +1 механизм list.add (задача c2abc15f):
    // страница показывает Ins/Shift+Ins добавления мысли, `Insert` в списках
    // и таблицах помечен «не переназначается».
    // +1 команда `editor.editCurrent` — F2 «править текущий» (требование
    // 1a4dbd86, задача d4286655).
    // +1 действие `list.activate.space` — пробел активирует строку
    // roving-списка отдельной записью реестра (ADR 53c47ec6, работа 0d842b67).
    // 0.17.2 (задача 921ddb1c): перестановка на карте переведена на Alt+↑/↓,
    // два OS-двойника `canvas.reorderPrev/Next.meta` убраны без алиаса:
    // 320 действий, 316 строк, 4 слияния, 284 локальных, 316 с сочетаниями.
    // +1 действие без сочетания `editorGraph.resetLayout` — «Вернуть
    // расположение» (T3, задача 107e53d1, ADR fc1f92c9): 321 действие,
    // 317 строк, 285 локальных, сочетаний по-прежнему 316, missing = 1.
    // +1 действие `listSearch.menu` — Shift+F10/ContextMenu из поля поиска
    // списка (задача 9ccc567b, круг 2): 322 действия, 318 строк, 286
    // локальных, сочетаний 317.
    // +1 действие без сочетания `map.freeInput` — свободный ввод на карте
    // (задача 06c04fd7, требование b2ac6837, ADR eb39f13f): 323 действия,
    // 319 строк, 37 глобальных, сочетаний по-прежнему 317, missing = 2.
    // +1 действие `comment.insertImage` — «Вставить картинку…» в реестре с
    // сочетанием Ctrl+Shift+B (ошибка eb49417c): 324 действия, 320 строк,
    // 287 локальных, сочетаний 318, missing по-прежнему 2.
    // +4 команды вставки остатка меню поля (ошибка d90a5e64):
    // comment.insertPublication (Ctrl+Alt+Shift+P), comment.insertThoughtLink
    // (Ctrl+Alt+Shift+K), comment.insertThoughtTransclusion
    // (Ctrl+Alt+Shift+T), comment.insertTemplate (Ctrl+Alt+Shift+M):
    // 328 действий, 324 строки, 291 локальное, сочетаний 322, missing = 2.
    // +2 действия правки скалярного значения свойства `property.value.save`
    // и `property.value.cancel` — Ctrl+Enter/Esc в поле значения (ошибка
    // a34406af, сценарий de1c4f20 шаг 6): 330 действий, 326 строк, 55 областей,
    // 293 локальных, сочетаний 324, missing = 2.
    // +3 команды подменю «Прочие блочные» без сочетаний (ошибка a8ced902,
    // ADR fc1f92c9): comment.table, comment.hr, comment.htmlComment —
    // 333 действия, 329 строк, 55 областей, 296 локальных, сочетаний
    // по-прежнему 324, missing = 5.
    // +2 действия вида «Таймлапс» (задача f94af44b): глобальный переход
    // `screen.timelapse` (Alt+Shift+6) и команда панели `timelapse.play`
    // (Ctrl+Alt+Space, новая область `panel-timelapse`) — 335 действий,
    // 331 строка, 56 областей, 38 глобальных, 297 локальных, сочетаний 326.
    // +1 действие без сочетания `timelapse.freeInput` — свободный ввод на
    // таймлапсе (волна 22, ошибка 9270fbc6): 336 действий, 332 строки,
    // 39 глобальных, сочетаний по-прежнему 326, missing = 3.
    // +8 команд поверхности «Таймлапс» (волна 23, ошибка 909ebbf3,
    // требование a78dabe1): jumpStart (Ctrl+Alt+Home), jumpEnd (Ctrl+Alt+End),
    // recordToggle (Ctrl+Alt+V), settings (Ctrl+Alt+,), fitNetwork (Ctrl+Alt+F),
    // toggleHideInactive (Ctrl+Alt+H), toggleShowDiary (Ctrl+Alt+D) — та же
    // область `panel-timelapse`: 344 действия, 340 строк, 56 областей,
    // сочетаний 334.
    // Волна 26 (задача 9ad1ea8d): `timelapse.screenshot` (Ctrl+Alt+P) убрана
    // (−1 локальная команда), добавлено глобальное действие `app.screenshot`
    // (Ctrl+F3, меню «Мыслесеть») — действий и сочетаний столько же:
    // 344 действия, 340 строк, 56 областей, 40 глобальных, 304 локальных,
    // сочетаний 334, без сочетаний 6, жестов 4.
    // Волна 24б (ошибка a1b2ea26, требование 233d7c63): редактируемые даты
    // метаданных мысли/связи — +2 локальных действия в новой области
    // `metadata-date`: `metadata.date.save` (Enter-варианты) и
    // `metadata.date.cancel` (Esc) — 346 действий, 342 строки, 57 областей,
    // 40 глобальных, 306 локальных, сочетаний 336, без сочетаний 6, жестов 4.
    assert.equal(model.coverage.actions, 346);
    assert.equal(model.coverage.rows, 342);
    assert.equal(model.coverage.merged, 4);
    assert.equal(model.coverage.scopes, 57);
    assert.equal(model.coverage.global, 40);
    assert.equal(model.coverage.local, 306);
    assert.equal(model.coverage.gestures, 4);
    assert.equal(model.coverage.withChords, 336);

    const rows = rowsById(model);
    for (const action of visible) {
      const row = rows.get(action.id);
      assert.ok(row !== undefined);
      if (action.gesture) {
        assert.deepEqual(row!.chords, [], `жест ${action.id} без подписи сочетания`);
        continue;
      }
      if (action.defaultChords.length === 0) {
        // Действие без сочетания — штатная форма (ADR fc1f92c9): строка есть,
        // подписи сочетания нет; подпись «без сочетания» проверяет отдельный
        // тест модели генератора (`noChord`).
        assert.deepEqual(
          row!.chords,
          [],
          `действие без сочетания ${action.id} — строки сочетаний нет`,
        );
        continue;
      }
      assert.ok(row!.chords.length > 0, `умолчания ${action.id} показаны`);
      assert.ok(
        row!.chords.every((chord) => chord.length > 0),
        `пустых подписей у ${action.id} нет`,
      );
    }
  });

  it('команды панелей и механизм добавления в списках — на странице, механизм не переназначается', () => {
    const model = buildHotkeysModel('ru');
    const rows = rowsById(model);
    for (const id of [
      'thought.addChild',
      'thought.addParent',
      'thought.findOnMap',
      'publication.create',
      'chronicle.addRecord',
      'filter.apply',
      'list.add',
    ]) {
      assert.ok(rows.has(id), `действие ${id} попало на страницу`);
    }
    assert.deepEqual(rows.get('thought.addChild')!.chords, ['Insert'], 'добавить вниз — Insert');
    assert.deepEqual(rows.get('thought.addParent')!.chords, ['Shift+Insert'], 'добавить вверх — Shift+Insert');
    assert.equal(rows.get('thought.addChild')!.reassignable, true, 'команда мысли переназначается');
    assert.equal(rows.get('list.add')!.reassignable, false, 'механизм списков не переназначается');
    const text = buildHotkeysDoc('ru');
    assert.ok(text.includes('## Не переназначаемые команды'), 'отдельный раздел механизмов');
    assert.ok(text.includes('(не переназначается)'), 'строка механизма помечена');
    assert.ok(text.includes('macOS: клавиши Insert на клавиатурах Apple нет'), 'оговорка macOS');
  });

  it('вывод содержит каждую область, её id и каждое действие на всех языках', () => {
    for (const lang of HOTKEYS_LANGS) {
      const model = buildHotkeysModel(lang);
      const text = buildHotkeysDoc(lang);
      for (const scope of model.scopes) {
        assert.ok(text.includes(scope.title), `${lang}: область «${scope.id}»`);
        assert.ok(text.includes(`\`${scope.id}\``), `${lang}: id области «${scope.id}»`);
        assert.ok(text.includes(`\`${scope.titleKey}\``), `${lang}: ключ области «${scope.id}»`);
        for (const action of scope.actions) {
          assert.ok(text.includes(action.title), `${lang}: действие «${action.id}»`);
        }
      }
      // Число строк действий в таблицах совпадает со снимком: пропуск действия
      // (мутация «не добавлять») обязан краснить и эту проверку.
      // Строка без сочетания тоже строка действия: её ячейка — подпись
      // `noChord` языка, а не backtick/тире (первая такая запись — T3).
      const noChordRow = `| ${model.labels.noChord} |`;
      const actionRows = text
        .split('\n')
        .filter(
          (line) =>
            line.startsWith('| `') ||
            line.startsWith('| —') ||
            line.startsWith(noChordRow),
        ).length;
      assert.equal(actionRows, model.coverage.rows, `${lang}: строк действий в таблицах`);
    }
  });

  it('паритет словарей: ключ без перевода в любом языке — падение генератора', () => {
    assert.throws(
      () => assertTranslations(['no.such.hotkeys.key']),
      /нет перевода «no\.such\.hotkeys\.key» в словаре языка «ru»/,
      'ru-fallback не скрывает пропуск в en/zh: проверка идёт по словарям',
    );
    const keys = [
      ...new Set(allActions().flatMap((action) => [action.titleKey, action.scopeTitleKey])),
    ];
    assert.doesNotThrow(() => assertTranslations(keys), 'все ключи реестра есть во всех языках');
  });
});

describe('hotkeys-doc: действие без сочетания (задача c81342e0)', () => {
  /** Действие без сочетания — явная запись модели, а не пустая ячейка. */
  const CHORDLESS = {
    id: 'probe.chordless',
    titleKey: 'action.panel.jump.plex',
    scopeTitleKey: 'action.scope.global',
    scope: 'global',
    class: 'navigation',
    defaultChords: [],
    gesture: false,
    event: 'keydown',
    phase: 'bubble',
  } as const;

  it('генератор не падает, строка помечена «без сочетания» на ru/en/zh', () => {
    for (const lang of HOTKEYS_LANGS) {
      const model = buildHotkeysModel(lang, [CHORDLESS as never]);
      const text = renderHotkeysDoc(model);
      const label = model.labels['noChord'];
      assert.ok(typeof label === 'string' && label !== '', `${lang}: подпись «без сочетания» есть`);
      assert.ok(text.includes(`| ${label} |`), `${lang}: строка помечена «без сочетания»`);
      assert.equal(
        text.includes('`*`') || text.includes('`—`') || text.includes('`None`'),
        false,
        `${lang}: псевдо-сочетание не печатается`,
      );
      assert.equal(text, renderHotkeysDoc(buildHotkeysModel(lang, [CHORDLESS as never])));
    }
  });

  it('счётчик покрытия разделяет действия с сочетаниями, без сочетаний и жесты', () => {
    const model = buildHotkeysModel('ru', [CHORDLESS as never]);
    assert.deepEqual(model.coverage, {
      actions: 1,
      rows: 1,
      merged: 0,
      scopes: 1,
      global: 1,
      local: 0,
      gestures: 0,
      missing: 1,
      withChords: 0,
    });
    const real = buildHotkeysModel('ru');
    assert.equal(
      real.coverage.withChords + real.coverage.missing + real.coverage.gestures,
      real.coverage.actions,
      'каждое действие отнесено ровно к одной категории',
    );
  });
});

describe('hotkeys-doc: детерминизм и язык', () => {
  it('повторный прогон даёт тот же текст на ru, en и zh', () => {
    for (const lang of HOTKEYS_LANGS) {
      const first = buildHotkeysDoc(lang);
      const second = buildHotkeysDoc(lang);
      assert.equal(second, first, `вывод ${lang} идемпотентен`);
      assert.ok(first.endsWith('\n'), 'страница кончается переводом строки');
      assert.equal(first, buildHotkeysDoc(lang), 'третий прогон тоже совпадает');
    }
  });

  it('язык — параметр вывода: заголовки и названия берутся из словаря', () => {
    const ru = buildHotkeysDoc('ru');
    const en = buildHotkeysDoc('en');
    const zh = buildHotkeysDoc('zh');
    assert.notEqual(ru, en, 'ru и en различаются');
    assert.notEqual(en, zh, 'en и zh различаются');
    assert.ok(ru.includes('# Горячие клавиши'), 'русский заголовок');
    assert.ok(en.includes('# Keyboard shortcuts'), 'английский заголовок');
    assert.ok(zh.includes('# 快捷键'), 'китайский заголовок');
    assert.ok(ru.includes('— (жест)'), 'жест показан заглушкой');
  });

  it('CLI: язык по умолчанию ru, --lang/--out, неизвестный аргумент — ошибка', () => {
    assert.deepEqual(parseArgs([]), { lang: 'ru', out: null, help: false });
    assert.equal(parseArgs(['--lang', 'en']).lang, 'en');
    assert.equal(parseArgs(['--out', 'hotkeys.md']).out, 'hotkeys.md');
    assert.equal(parseArgs(['--help']).help, true);
    assert.throws(() => parseArgs(['--lang', 'de']), /не поддерживается/);
    assert.throws(() => parseArgs(['--lang']), /требует значения/);
    assert.throws(() => parseArgs(['--unknown']), /неизвестный аргумент/);
  });
});
