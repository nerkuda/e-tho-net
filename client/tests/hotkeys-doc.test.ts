/**
 * Тест генератора страницы «Горячие клавиши» (требование 812420d1, ADR
 * 3748f368, задача 09708dad): полнота покрытия реестра (каждое действие, каждая
 * область, каждый контекст), идемпотентность вывода, язык как параметр и
 * разбор аргументов CLI.
 *
 * Генератор регистрирует полный набор действий клиента (как `initKeyboard`):
 * импорт `app.ts` + `registerMechanismActions` + `registerPaletteActions`.
 * Поэтому тест сверяет модель со ВСЕМ реестром, а не с выборкой.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { HOTKEYS_LANGS, buildHotkeysDoc, buildHotkeysModel, parseArgs } =
  await import('../scripts/gen-hotkeys-doc.mjs');
const { allActions } = await import('../src/renderer/lib/action-registry.js');
const { getLang, setLang, t } = await import('../src/renderer/lib/i18n.js');

import type { MessageKey } from '../src/renderer/lib/i18n.js';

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
): Map<string, { id: string; title: string; chords: readonly string[]; gesture: boolean }> {
  const rows = new Map<
    string,
    { id: string; title: string; chords: readonly string[]; gesture: boolean }
  >();
  for (const scope of model.scopes) {
    for (const action of scope.actions) rows.set(action.id, action);
  }
  return rows;
}

describe('hotkeys-doc: полнота реестра', () => {
  it('модель покрывает каждое действие и каждую область ровно один раз', () => {
    const model = buildHotkeysModel('ru');
    const actions = allActions();
    const rows = rowsById(model);
    assert.equal(rows.size, actions.length, 'все действия реестра в модели, дублей нет');
    // Группа — пара «область диспетчера + scopeTitleKey»: у `global` два
    // названия («Глобальные» и «Панельный уровень»), это две таблицы.
    const groupKey = (action: { scope: string; scopeTitleKey: string }): string =>
      `${action.scope}\u0000${action.scopeTitleKey}`;
    assert.equal(
      model.scopes.length,
      new Set(actions.map((action) => groupKey(action))).size,
      'групп ровно столько, сколько пар область+scopeTitleKey в реестре',
    );
    const scopes = new Map(
      model.scopes.map((scope) => [`${scope.id}\u0000${scope.titleKey}`, scope]),
    );
    withLang('ru', () => {
      for (const action of actions) {
        const row = rows.get(action.id);
        assert.ok(row !== undefined, `действие ${action.id} попало в вывод`);
        assert.equal(
          row!.title,
          t(action.titleKey as MessageKey),
          `название ${action.id} — из словаря`,
        );
        assert.equal(
          scopes.get(groupKey(action))?.title,
          t(action.scopeTitleKey as MessageKey),
          `группа ${action.scope} — по scopeTitleKey`,
        );
      }
    });
    for (const scope of model.scopes) {
      assert.ok(scope.actions.length > 0, `область ${scope.id} не пустая`);
    }
  });

  it('не-жестовое действие несёт сочетания, жест — заглушку без клавиш', () => {
    const model = buildHotkeysModel('en');
    const actions = allActions();
    const rows = rowsById(model);
    for (const action of actions) {
      const row = rows.get(action.id);
      assert.ok(row !== undefined);
      if (action.gesture) {
        assert.deepEqual(row!.chords, [], `жест ${action.id} без подписи сочетания`);
        continue;
      }
      assert.ok(row!.chords.length > 0, `умолчания ${action.id} показаны`);
      assert.ok(
        row!.chords.every((chord) => chord.length > 0),
        `пустых подписей у ${action.id} нет`,
      );
    }
    assert.equal(model.coverage.actions, actions.length);
    assert.equal(model.coverage.gestures, actions.filter((action) => action.gesture).length);
    assert.equal(model.coverage.missing, 0, 'действий без сочетаний нет');
    assert.equal(model.coverage.global + model.coverage.local, actions.length);
  });

  it('вывод содержит каждую область, её id и каждое действие на всех языках', () => {
    for (const lang of HOTKEYS_LANGS) {
      const model = buildHotkeysModel(lang);
      const text = buildHotkeysDoc(lang);
      for (const scope of model.scopes) {
        assert.ok(text.includes(scope.title), `${lang}: область «${scope.id}»`);
        assert.ok(text.includes(`\`${scope.id}\``), `${lang}: id области «${scope.id}»`);
        for (const action of scope.actions) {
          assert.ok(text.includes(action.title), `${lang}: действие «${action.id}»`);
        }
      }
    }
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
