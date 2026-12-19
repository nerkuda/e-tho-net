/**
 * Тесты реестра действий (`lib/action-registry.ts`, ADR `be74c7f2`, задача
 * b5f5cee9, ТП «Реестр действий и исполнитель», версия 0.17.1).
 *
 * Проверяются контракты модели и API, на которые опираются диспетчер,
 * редактор сочетаний и палитра команд:
 *  - заполнение умолчаний, класс только у глобальных действий, i18n-ключи
 *    названия действия и названия контекста у каждой записи (требования
 *    9fbc6041, 238aa693);
 *  - несколько умолчаний одного действия (требование 64b86346);
 *  - занятость в пределах области и отсутствие конфликта между областями,
 *    исключение жестов из занятости (требование fcdb8447);
 *  - доступность по состоянию без аргумента-события (требование c066e494);
 *  - падение на дубль id и на неканонические сочетания, жестовое сочетание
 *    без признака жеста (требование 9564a82a).
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  GLOBAL_ACTION_SCOPE,
  NO_CHORD_MARKERS,
  actionRegistryInternals,
  actionsForScope,
  allActions,
  chordConflicts,
  chordShadowing,
  defineAction,
  defineActions,
  getAction,
  isActionAvailable,
  type ActionDef,
} from '../src/renderer/lib/action-registry.js';
import { GLOBAL_CONTEXT_ID } from '../src/renderer/lib/keymap.js';
import {
  chordEventForms,
  chordInternals,
  chordsConflict,
  eventChordCandidates,
} from '../src/renderer/lib/keymap-chords.js';

/** Глобальное действие-фикстура: клавиатурная команда приложения. */
function globalDef(overrides: Partial<ActionDef> = {}): ActionDef {
  return {
    id: 'app.example',
    titleKey: 'listActions.edit',
    scopeTitleKey: 'comment.cmd.bold',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+F1'],
    ...overrides,
  };
}

/** Локальное действие-фикстура: команда контекста поля комментария. */
function localDef(overrides: Partial<ActionDef> = {}): ActionDef {
  return {
    id: 'comment.example',
    titleKey: 'comment.cmd.italic',
    scopeTitleKey: 'comment.cmd.underline',
    scope: 'comment-field',
    defaultChords: ['Ctrl+B'],
    ...overrides,
  };
}

beforeEach(() => {
  actionRegistryInternals.reset();
});

describe('модель записи действия', () => {
  it('заполняет умолчания и замораживает запись', () => {
    const action = defineAction(globalDef({ id: 'app.activate' }));
    assert.equal(action.id, 'app.activate');
    assert.equal(action.event, 'keydown');
    assert.equal(action.phase, 'bubble');
    assert.equal(action.gesture, false);
    assert.deepEqual(action.defaultChords, ['Ctrl+F1']);
    assert.ok(Object.isFrozen(action), 'запись неизменяема');
    assert.ok(Object.isFrozen(action.defaultChords), 'набор умолчаний неизменяем');
  });

  it('хранит i18n-ключи названия действия и названия контекста', () => {
    defineActions([
      globalDef({ id: 'app.activate', scopeTitleKey: 'comment.cmd.bold' }),
      localDef({ id: 'comment.italic' }),
    ]);
    for (const action of allActions()) {
      assert.ok(action.titleKey.length > 0, `titleKey у ${action.id}`);
      assert.ok(action.scopeTitleKey.length > 0, `scopeTitleKey у ${action.id}`);
      assert.ok(!/\s/.test(action.titleKey), 'titleKey — ключ, а не литерал');
      assert.ok(!/\s/.test(action.scopeTitleKey), 'scopeTitleKey — ключ, а не литерал');
    }
  });

  it('у глобального действия есть класс, у локального — нет', () => {
    const globalAction = defineAction(globalDef({ id: 'app.activate', class: 'text' }));
    assert.equal(globalAction.class, 'text');
    const localAction = defineAction(localDef({ id: 'comment.italic' }));
    assert.equal(localAction.class, undefined);
    assert.throws(() => defineAction(globalDef({ id: 'app.noclass', class: undefined })), /класс/);
    assert.throws(() => defineAction(localDef({ id: 'comment.classed', class: 'text' })), /класс/);
    assert.throws(
      () => defineAction(globalDef({ id: 'app.badclass', class: 'other' as never })),
      /класс/,
    );
  });

  it('сохраняет тип события и фазу перехвата расширенного диспетчера', () => {
    const action = defineAction(
      globalDef({ id: 'canvas.magnifier', event: 'keyup', phase: 'capture' }),
    );
    assert.equal(action.event, 'keyup');
    assert.equal(action.phase, 'capture');
    assert.throws(
      () => defineAction(globalDef({ id: 'app.badEvent', event: 'keypress' as never })),
      /тип события/,
    );
    assert.throws(
      () => defineAction(globalDef({ id: 'app.badPhase', phase: 'late' as never })),
      /фаза/,
    );
  });

  it('отвергает записи без обязательных ключей и с битым id', () => {
    assert.throws(() => defineAction(globalDef({ id: 'example' })), /id/);
    assert.throws(() => defineAction(globalDef({ id: '' })), /id/);
    assert.throws(() => defineAction(globalDef({ id: 'app.activate', titleKey: '' })), /titleKey/);
    assert.throws(
      () => defineAction(globalDef({ id: 'app.activate', titleKey: 'Редактировать' })),
      /titleKey/,
    );
    assert.throws(
      () => defineAction(globalDef({ id: 'app.activate', scopeTitleKey: 'Глобальные' })),
      /scopeTitleKey/,
    );
    assert.throws(() => defineAction(globalDef({ id: 'app.activate', scope: ' ' })), /scope/);
  });
});

describe('канонизация и жесты', () => {
  it('отвергает неканонические сочетания', () => {
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: ['ctrl+b'] })),
      /не канонично/,
    );
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: ['Alt+up'] })),
      /не канонично/,
    );
  });

  it('принимает пустой набор как явное действие без сочетания', () => {
    const action = defineAction(localDef({ id: 'comment.chordless', defaultChords: [] }));
    assert.deepEqual(action.defaultChords, [], 'сочетаний нет — штатная запись');
    assert.equal(action.gesture, false, 'это не жест');
    assert.ok(Object.isFrozen(action.defaultChords), 'пустой набор тоже неизменяем');
    assert.equal(getAction('comment.chordless')?.defaultChords.length, 0);
    assert.doesNotThrow(
      () => defineAction(globalDef({ id: 'app.chordless', defaultChords: [] })),
      'глобальная команда без сочетания тоже допустима',
    );
  });

  it('реальные key- и code-формы клавиш принимаются: списка клавиш у модели нет', () => {
    // ADR fc1f92c9: «настоящая клавиша» — знание диспетчера, модель его не
    // дублирует. Любая каноническая строка законна, включая code-формы
    // BrowserBack/Semicolon/BracketLeft/NumpadEnter, которые модель раньше
    // ошибочно считала псевдо-сочетаниями (блокер 1 третьего круга c81342e0).
    const realChords = [
      'Ctrl+B',
      'Ctrl+F24',
      'Ctrl+ArrowUp',
      'Ctrl+Space',
      'Ctrl+Equal',
      'Ctrl+Minus',
      'Ctrl+NumpadAdd',
      'Ctrl+NumpadSubtract',
      'Ctrl+NumpadMultiply',
      'Ctrl+NumpadDivide',
      'Ctrl+NumpadEnter',
      'Ctrl+BrowserBack',
      'Ctrl+Semicolon',
      'Ctrl+BracketLeft',
      'Ctrl+KeyB',
      'Ctrl+Digit8',
    ];
    let index = 0;
    for (const chord of realChords) {
      index += 1;
      assert.doesNotThrow(
        () => defineAction(localDef({ id: `comment.real.${index}`, defaultChords: [chord] })),
        `${chord} — законное сочетание`,
      );
    }
  });

  it('отвергает отсутствие поля, не-массив и дубли в наборе умолчаний', () => {
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: undefined as never })),
      /defaultChords/,
    );
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: null as never })),
      /defaultChords/,
    );
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: 'Ctrl+B' as never })),
      /defaultChords/,
    );
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: ['Ctrl+B', 'Ctrl+B'] })),
      /повторяется/,
    );
    assert.throws(
      () =>
        defineAction(
          localDef({ id: 'comment.bold', defaultChords: ['Ctrl+Shift+8', 'Ctrl+Shift+Digit8'] }),
        ),
      /повторяется/,
      'эквивалентные формы клавиши — тоже дубль',
    );
    // Блокер 2 третьего круга: code-форма и key-форма одной клавиши Numpad —
    // одно нажатие, а не два разных сочетания (в любом порядке).
    for (const [keyForm, codeForm] of [
      ['Add', 'NumpadAdd'],
      ['Subtract', 'NumpadSubtract'],
      ['Multiply', 'NumpadMultiply'],
      ['Divide', 'NumpadDivide'],
    ]) {
      assert.throws(
        () =>
          defineAction(
            localDef({
              id: `comment.dup.${keyForm}`,
              defaultChords: [`Ctrl+${keyForm}`, `Ctrl+${codeForm}`],
            }),
          ),
        /повторяется/,
        `Ctrl+${keyForm} и Ctrl+${codeForm} — эквивалентные формы`,
      );
      assert.throws(
        () =>
          defineAction(
            localDef({
              id: `comment.dupReverse.${keyForm}`,
              defaultChords: [`Ctrl+${codeForm}`, `Ctrl+${keyForm}`],
            }),
          ),
        /повторяется/,
        `обратный порядок Ctrl+${codeForm} → Ctrl+${keyForm} тоже дубль`,
      );
    }
    // Блокер 1 четвёртого круга: символьные key-формы и code-формы одной
    // клавиши — кандидаты одного события, значит дубль в одном наборе.
    for (const [keyForm, codeForm] of [
      [';', 'Semicolon'],
      ['[', 'BracketLeft'],
      [']', 'BracketRight'],
      ["'", 'Quote'],
      [',', 'Comma'],
      ['.', 'Period'],
      ['/', 'Slash'],
      ['\\', 'Backslash'],
      ['`', 'Backquote'],
      ['Enter', 'NumpadEnter'],
      ['.', 'NumpadDecimal'],
      ['+', 'NumpadAdd'],
      ['0', 'Numpad0'],
    ]) {
      assert.throws(
        () =>
          defineAction(
            localDef({
              id: `comment.symbolDup.${codeForm}`,
              defaultChords: [`Ctrl+${keyForm}`, `Ctrl+${codeForm}`],
            }),
          ),
        /повторяется/,
        `Ctrl+${keyForm} и Ctrl+${codeForm} — формы одной клавиши`,
      );
      assert.throws(
        () =>
          defineAction(
            localDef({
              id: `comment.symbolDupReverse.${codeForm}`,
              defaultChords: [`Ctrl+${codeForm}`, `Ctrl+${keyForm}`],
            }),
          ),
        /повторяется/,
        `обратный порядок Ctrl+${codeForm} → Ctrl+${keyForm} тоже дубль`,
      );
    }
  });

  it('жест без признака gesture отвергается как неразбираемое сочетание', () => {
    assert.throws(
      () => defineAction(globalDef({ id: 'canvas.magnifier', defaultChords: ['Ctrl'] })),
      /признака gesture/,
    );
  });

  it('псевдо-сочетания — полные маркеры (без регистра); формы с модификатором проходят', () => {
    // Блокер 4-го круга: полная форма маркера сравнивается с trim + lowercase;
    // формы с модификаторами — осознанная граница «модель не проверяет
    // существование клавиши» (ADR fc1f92c9).
    for (const pseudo of ['*', '—', 'None', '', 'none', 'NONE', 'NoNe', 'None ', ' NONE ']) {
      assert.throws(
        () => defineAction(localDef({ id: 'comment.pseudo', defaultChords: [pseudo] })),
        /псевдо-сочетание/,
        `маркер ${JSON.stringify(pseudo)} отвергается`,
      );
    }
    let modIndex = 0;
    for (const chord of ['Ctrl+None', 'Ctrl+none', 'Ctrl+NONE', 'Ctrl+None ', 'Ctrl+*']) {
      modIndex += 1;
      assert.doesNotThrow(
        () => defineAction(localDef({ id: `comment.pseudo.mod${modIndex}`, defaultChords: [chord] })),
        `${chord}: псевдо-сочетанием считается только полная форма`,
      );
    }
    // Закрытый список — данные: его полный состав не расширяется молча
    // (добавление пятого маркера без правки ADR краснит).
    assert.deepEqual([...NO_CHORD_MARKERS], ['*', '—', 'None', '']);
  });

  it('жестовая привязка состоит только из модификаторов в каноническом порядке', () => {
    const gesture = defineAction(
      globalDef({ id: 'canvas.magnifier', defaultChords: ['Ctrl'], gesture: true }),
    );
    assert.equal(gesture.gesture, true);
    assert.deepEqual(gesture.defaultChords, ['Ctrl']);
    defineAction(globalDef({ id: 'canvas.preview', defaultChords: ['Ctrl+Shift'], gesture: true }));
    assert.throws(
      () =>
        defineAction(
          globalDef({ id: 'canvas.bad1', defaultChords: ['Shift+Ctrl'], gesture: true }),
        ),
      /не канонично/,
    );
    assert.throws(
      () => defineAction(globalDef({ id: 'canvas.bad4', defaultChords: ['ctrl'], gesture: true })),
      /модификаторов/,
    );
    assert.throws(
      () =>
        defineAction(globalDef({ id: 'canvas.bad2', defaultChords: ['Ctrl+B'], gesture: true })),
      /модификаторов/,
    );
    assert.throws(
      () => defineAction(globalDef({ id: 'canvas.bad3', defaultChords: [], gesture: true })),
      /жестов/,
      'жест без клавиатурного набора не существует',
    );
  });
});

describe('регистрация', () => {
  it('идемпотентна для той же записи и падает на дубль id с другими данными', () => {
    const first = defineAction(localDef({ id: 'comment.bold', defaultChords: ['Ctrl+B'] }));
    const again = defineAction(localDef({ id: 'comment.bold', defaultChords: ['Ctrl+B'] }));
    assert.equal(again, first, 'повторная регистрация той же записи — no-op');
    assert.equal(allActions().length, 1, 'дубля в реестре нет');
    assert.equal(getAction('comment.bold'), first);
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', defaultChords: ['Ctrl+Alt+B'] })),
      /уже зарегистрировано/,
    );
    assert.throws(
      () => defineAction(localDef({ id: 'comment.bold', titleKey: 'comment.cmd.bold' })),
      /уже зарегистрировано/,
    );
  });

  it('читает действия по области и в порядке регистрации', () => {
    defineActions([
      localDef({ id: 'comment.bold' }),
      globalDef({ id: 'app.activate' }),
      localDef({ id: 'comment.italic', defaultChords: ['Ctrl+I'] }),
    ]);
    assert.deepEqual(
      allActions().map((action) => action.id),
      ['comment.bold', 'app.activate', 'comment.italic'],
    );
    assert.deepEqual(
      actionsForScope('comment-field').map((action) => action.id),
      ['comment.bold', 'comment.italic'],
    );
    assert.deepEqual(
      actionsForScope(GLOBAL_ACTION_SCOPE).map((action) => action.id),
      ['app.activate'],
    );
    assert.deepEqual(actionsForScope('unknown-scope'), []);
    assert.equal(getAction('comment.missing'), undefined);
  });

  it('глобальная область реестра — базовый контекст диспетчера', () => {
    assert.equal(GLOBAL_ACTION_SCOPE, GLOBAL_CONTEXT_ID);
  });

  it('обновляет предикат enabled при повторной регистрации (последний выигрывает)', () => {
    defineAction(localDef({ id: 'comment.bold', enabled: () => true }));
    assert.equal(isActionAvailable('comment.bold'), true);
    const updated = defineAction(localDef({ id: 'comment.bold', enabled: () => false }));
    assert.equal(allActions().length, 1, 'дубля в реестре нет');
    assert.equal(getAction('comment.bold'), updated);
    assert.equal(isActionAvailable('comment.bold'), false, 'новый предикат вытеснил прежний');
    // Повторная регистрация без предиката снимает ограничение.
    defineAction(localDef({ id: 'comment.bold' }));
    assert.equal(getAction('comment.bold')?.enabled, undefined);
    assert.equal(isActionAvailable('comment.bold'), true);
  });

  it('батч атомарен: падение в середине не оставляет следов', () => {
    defineAction(localDef({ id: 'comment.existing', defaultChords: ['Ctrl+E'] }));
    assert.throws(
      () =>
        defineActions([
          localDef({ id: 'comment.first', defaultChords: ['Ctrl+1'] }),
          localDef({ id: 'comment.broken', defaultChords: ['ctrl+2'] }),
          localDef({ id: 'comment.last', defaultChords: ['Ctrl+3'] }),
        ]),
      /не канонично/,
    );
    assert.deepEqual(
      allActions().map((action) => action.id),
      ['comment.existing'],
      'реестр остался в состоянии до вызова',
    );
    assert.equal(getAction('comment.first'), undefined);
    assert.equal(getAction('comment.last'), undefined);
  });

  it('батч атомарен и при дубле id внутри набора', () => {
    assert.throws(
      () =>
        defineActions([
          localDef({ id: 'comment.first', defaultChords: ['Ctrl+1'] }),
          localDef({ id: 'comment.first', defaultChords: ['Ctrl+2'] }),
        ]),
      /уже зарегистрировано/,
    );
    assert.deepEqual(allActions(), []);
  });

  it('батч откатывает уже применённое обновление enabled', () => {
    // Замечание верификации b5f5cee9: падение в СЕРЕДИНЕ регистрации после
    // успешного обновления `enabled` первого действия (второй экземпляр
    // resolveAction не ловит — набор уже нормализован) возвращает прежний
    // предикат, иначе реестр остаётся в промежуточном состоянии.
    const original = (): boolean => true;
    const replacement = (): boolean => false;
    defineAction(localDef({ id: 'comment.existing', enabled: original }));
    assert.equal(isActionAvailable('comment.existing'), true);
    assert.equal(getAction('comment.existing')?.enabled, original);

    assert.throws(
      () =>
        defineActions([
          // Успешное обновление: предикат уже вытеснен.
          localDef({ id: 'comment.existing', enabled: replacement }),
          localDef({ id: 'comment.other', defaultChords: ['Ctrl+1'] }),
          // Дубль id внутри набора — падение после двух успешных записей.
          localDef({ id: 'comment.other', defaultChords: ['Ctrl+2'] }),
        ]),
      /уже зарегистрировано/,
    );

    assert.equal(getAction('comment.existing')?.enabled, original, 'прежний предикат вернулся');
    assert.equal(isActionAvailable('comment.existing'), true, 'действие снова доступно');
    assert.equal(getAction('comment.other'), undefined, 'новая запись батча не осталась');
    assert.deepEqual(
      allActions().map((action) => action.id),
      ['comment.existing'],
      'реестр — ровно в состоянии до вызова',
    );
  });

  it('выдачи реестра заморожены', () => {
    defineAction(localDef({ id: 'comment.bold' }));
    defineAction(globalDef({ id: 'app.activate' }));
    assert.ok(Object.isFrozen(allActions()), 'allActions — неизменяемый снимок');
    assert.ok(Object.isFrozen(actionsForScope('comment-field')), 'actionsForScope заморожен');
    assert.ok(Object.isFrozen(actionsForScope('unknown-scope')), 'пустая выдача заморожена');
    assert.ok(Object.isFrozen(chordConflicts('comment-field')), 'chordConflicts заморожен');
  });
});

describe('эквивалентность форм: конфликт ⇔ общее событие (блокер 1 пятого круга)', () => {
  /** События клавиатуры: поддерживаемые пары (event.key, event.code). */
  const EVENTS: ReadonlyArray<{ key: string; code: string; shift?: boolean }> = [
    { key: 'b', code: 'KeyB' },
    { key: 'B', code: 'KeyB' },
    { key: '8', code: 'Digit8' },
    { key: '*', code: 'Digit8', shift: true },
    { key: '1', code: 'Digit1' },
    { key: '!', code: 'Digit1', shift: true },
    // Верхние символы цифр: каждая строка CODE_KEY_FORMS должна попасть в перебор.
    { key: '@', code: 'Digit2', shift: true },
    { key: '#', code: 'Digit3', shift: true },
    { key: '$', code: 'Digit4', shift: true },
    { key: '%', code: 'Digit5', shift: true },
    { key: '^', code: 'Digit6', shift: true },
    { key: '&', code: 'Digit7', shift: true },
    { key: '(', code: 'Digit9', shift: true },
    { key: ')', code: 'Digit0', shift: true },
    { key: '0', code: 'Digit0' },
    { key: ';', code: 'Semicolon' },
    { key: ':', code: 'Semicolon', shift: true },
    { key: '[', code: 'BracketLeft' },
    { key: '{', code: 'BracketLeft', shift: true },
    { key: ']', code: 'BracketRight' },
    { key: '}', code: 'BracketRight', shift: true },
    { key: "'", code: 'Quote' },
    { key: '"', code: 'Quote', shift: true },
    { key: ',', code: 'Comma' },
    { key: '<', code: 'Comma', shift: true },
    { key: '.', code: 'Period' },
    { key: '>', code: 'Period', shift: true },
    { key: '/', code: 'Slash' },
    { key: '?', code: 'Slash', shift: true },
    { key: '\\', code: 'Backslash' },
    { key: '|', code: 'Backslash', shift: true },
    { key: '`', code: 'Backquote' },
    { key: '~', code: 'Backquote', shift: true },
    { key: '-', code: 'Minus' },
    { key: '_', code: 'Minus', shift: true },
    { key: '=', code: 'Equal' },
    { key: '+', code: 'Equal', shift: true },
    { key: ' ', code: 'Space' },
    { key: 'Enter', code: 'Enter' },
    { key: 'Enter', code: 'NumpadEnter' },
    { key: '0', code: 'Numpad0' },
    { key: '1', code: 'Numpad1' },
    { key: '2', code: 'Numpad2' },
    { key: '3', code: 'Numpad3' },
    { key: '4', code: 'Numpad4' },
    { key: '5', code: 'Numpad5' },
    { key: '6', code: 'Numpad6' },
    { key: '7', code: 'Numpad7' },
    { key: '8', code: 'Numpad8' },
    { key: '9', code: 'Numpad9' },
    { key: '+', code: 'NumpadAdd' },
    { key: '-', code: 'NumpadSubtract' },
    { key: '*', code: 'NumpadMultiply' },
    { key: '/', code: 'NumpadDivide' },
    { key: '.', code: 'NumpadDecimal' },
    { key: 'ArrowUp', code: 'ArrowUp' },
    { key: 'F1', code: 'F1' },
    { key: 'Tab', code: 'Tab' },
    { key: 'Escape', code: 'Escape' },
    { key: 'Backspace', code: 'Backspace' },
  ];

  /** Синтетическое событие теста с Ctrl и заданным Shift. */
  function eventOf(sample: { key: string; code: string; shift?: boolean }): KeyboardEvent {
    return {
      key: sample.key,
      code: sample.code,
      ctrlKey: true,
      altKey: false,
      shiftKey: sample.shift === true,
      metaKey: false,
    } as unknown as KeyboardEvent;
  }

  it('все кандидаты одного события попарно конфликтуют', () => {
    for (const sample of EVENTS) {
      const candidates = eventChordCandidates(eventOf(sample));
      assert.ok(candidates.length > 0, `${sample.key}/${sample.code}: кандидаты есть`);
      for (let i = 0; i < candidates.length; i += 1) {
        for (let j = i + 1; j < candidates.length; j += 1) {
          assert.ok(
            chordsConflict(candidates[i]!, candidates[j]!),
            `${sample.key}/${sample.code}: "${candidates[i]}" и "${candidates[j]}" — общее событие`,
          );
          assert.ok(
            chordEventForms(candidates[i]!).size > 0,
            `${sample.key}/${sample.code}: у формы "${candidates[i]}" есть событие`,
          );
        }
      }
    }
  });

  it('перебор покрывает каждую строку таблицы code↔key', () => {
    for (const row of chordInternals.codeKeyForms) {
      const covered = EVENTS.some((sample) => {
        // Shift строки: `on` — только сдвинутое событие, `off` — только
        // несдвинутое, `any` — годится любой вариант перебора.
        if (row.shift === 'on' && sample.shift !== true) return false;
        if (row.shift === 'off' && sample.shift === true) return false;
        const shift = sample.shift === true;
        const candidates = eventChordCandidates(eventOf(sample));
        const prefix = shift ? 'Ctrl+Shift' : 'Ctrl';
        const keyToken = row.key === ' ' ? 'Space' : row.key;
        return (
          candidates.includes(`${prefix}+${keyToken}`) &&
          candidates.includes(`${prefix}+${row.code}`)
        );
      });
      assert.ok(
        covered,
        `${row.code}/${row.key} (shift ${row.shift}): строка входит в перебор событий`,
      );
    }
  });

  it('негатив: Ctrl+Period и Ctrl+NumpadDecimal — разные нажатия', () => {
    // Контрпример верификатора: общий токен «.» не образует общего события.
    assert.equal(chordsConflict('Ctrl+Period', 'Ctrl+NumpadDecimal'), false);
    actionRegistryInternals.reset();
    assert.doesNotThrow(
      () =>
        defineAction(
          localDef({ id: 'comment.numPair', defaultChords: ['Ctrl+Period', 'Ctrl+NumpadDecimal'] }),
        ),
      'набор из двух разных нажатий законен',
    );
    actionRegistryInternals.reset();
    defineActions([
      localDef({ id: 'comment.period', defaultChords: ['Ctrl+Period'] }),
      localDef({ id: 'comment.decimal', defaultChords: ['Ctrl+NumpadDecimal'] }),
    ]);
    assert.deepEqual(chordConflicts('comment-field'), [], 'занятости нет');
    assert.deepEqual(chordShadowing(), [], 'затенения нет');
  });

  it('позитив: Ctrl+. принадлежит событиям обеих клавиш', () => {
    assert.ok(chordsConflict('Ctrl+.', 'Ctrl+Period'));
    assert.ok(chordsConflict('Ctrl+.', 'Ctrl+NumpadDecimal'));
    for (const [first, second] of [
      ['Ctrl+.', 'Ctrl+Period'],
      ['Ctrl+Period', 'Ctrl+.'],
      ['Ctrl+.', 'Ctrl+NumpadDecimal'],
      ['Ctrl+NumpadDecimal', 'Ctrl+.'],
    ]) {
      actionRegistryInternals.reset();
      assert.throws(
        () =>
          defineAction(
            localDef({ id: 'comment.dotDup', defaultChords: [first!, second!] }),
          ),
        /повторяется/,
        `${first} и ${second}: общее событие — дубль`,
      );
    }
    actionRegistryInternals.reset();
    defineActions([
      globalDef({ id: 'app.dot', defaultChords: ['Ctrl+.'] }),
      localDef({ id: 'comment.period', defaultChords: ['Ctrl+Period'] }),
    ]);
    assert.deepEqual(chordShadowing(), [
      {
        chord: 'Ctrl+.',
        shadowedActionId: 'app.dot',
        byActionId: 'comment.period',
        byScopeTitleKey: 'comment.cmd.underline',
      },
    ]);
  });
});

describe('несколько умолчаний', () => {
  it('сохраняет порядок умолчаний и не считает их конфликтом внутри действия', () => {
    const zoom = defineAction(
      globalDef({
        id: 'canvas.zoomIn',
        class: 'navigation',
        defaultChords: ['Ctrl+=', 'Ctrl+Shift+=', 'Meta+='],
      }),
    );
    assert.deepEqual(zoom.defaultChords, ['Ctrl+=', 'Ctrl+Shift+=', 'Meta+=']);
    assert.deepEqual(chordConflicts(GLOBAL_ACTION_SCOPE), [], 'одно действие — не конфликт');
  });
});

describe('занятость сочетаний', () => {
  it('одно сочетание у двух действий одной области — конфликт', () => {
    defineActions([
      localDef({ id: 'comment.bold', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.bookmark', defaultChords: ['Ctrl+K', 'Ctrl+B'] }),
    ]);
    const conflicts = chordConflicts('comment-field');
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0]?.actions, ['comment.bold', 'comment.bookmark']);
    assert.equal(conflicts[0]?.chord, 'Ctrl+B');
  });

  it('совпадение сочетаний в разных областях — затенение, а не конфликт', () => {
    defineActions([
      globalDef({ id: 'app.find', defaultChords: ['Ctrl+F'] }),
      localDef({ id: 'comment.find', defaultChords: ['Ctrl+F'] }),
    ]);
    assert.deepEqual(chordConflicts(GLOBAL_ACTION_SCOPE), []);
    assert.deepEqual(chordConflicts('comment-field'), []);
  });

  it('сравнивает эквивалентные формы клавиши (раскладка)', () => {
    defineActions([
      localDef({ id: 'comment.bulletList', defaultChords: ['Ctrl+Shift+8'] }),
      localDef({ id: 'comment.eighth', defaultChords: ['Ctrl+Shift+Digit8'] }),
    ]);
    const conflicts = chordConflicts('comment-field');
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0]?.actions, ['comment.bulletList', 'comment.eighth']);
  });

  it('сравнивает key- и code-формы Numpad: Ctrl+Add и Ctrl+NumpadAdd — одно нажатие', () => {
    // Блокер 2 третьего круга c81342e0: раньше эта пара считалась разными
    // сочетаниями, и на одно нажатие приходилось две привязки.
    for (const [keyForm, codeForm] of [
      ['Add', 'NumpadAdd'],
      ['Subtract', 'NumpadSubtract'],
      ['Multiply', 'NumpadMultiply'],
      ['Divide', 'NumpadDivide'],
    ]) {
      actionRegistryInternals.reset();
      defineActions([
        localDef({ id: 'comment.a', defaultChords: [`Ctrl+${keyForm}`] }),
        localDef({ id: 'comment.b', defaultChords: [`Ctrl+${codeForm}`] }),
      ]);
      const conflicts = chordConflicts('comment-field');
      assert.equal(conflicts.length, 1, `Ctrl+${keyForm}/${codeForm} — один конфликт`);
      assert.deepEqual(conflicts[0]?.actions, ['comment.a', 'comment.b']);
      assert.ok(
        [`Ctrl+${keyForm}`, `Ctrl+${codeForm}`].includes(conflicts[0]!.chord),
        `поле chord — одна из эквивалентных форм, получили ${conflicts[0]!.chord}`,
      );
    }
  });

  it('сравнивает символьные формы и NumpadEnter: одно нажатие — один конфликт', () => {
    // Блокер 1 четвёртого круга: Ctrl+Semicolon и Ctrl+; — кандидаты одного
    // события (key ';', code Semicolon); то же для пунктуации и NumpadEnter.
    for (const [keyForm, codeForm] of [
      [';', 'Semicolon'],
      ['[', 'BracketLeft'],
      [']', 'BracketRight'],
      ["'", 'Quote'],
      [',', 'Comma'],
      ['.', 'Period'],
      ['/', 'Slash'],
      ['\\', 'Backslash'],
      ['`', 'Backquote'],
      ['Enter', 'NumpadEnter'],
      ['.', 'NumpadDecimal'],
      ['+', 'NumpadAdd'],
      ['0', 'Numpad0'],
    ]) {
      actionRegistryInternals.reset();
      defineActions([
        localDef({ id: 'comment.a', defaultChords: [`Ctrl+${keyForm}`] }),
        localDef({ id: 'comment.b', defaultChords: [`Ctrl+${codeForm}`] }),
      ]);
      const conflicts = chordConflicts('comment-field');
      assert.equal(conflicts.length, 1, `Ctrl+${keyForm}/${codeForm} — один конфликт`);
      assert.deepEqual(conflicts[0]?.actions, ['comment.a', 'comment.b']);
    }
  });

  it('тройка форм одного нажатия объединяется в один конфликт (общее событие)', () => {
    // Связующее действие получает обе формы из резолвера действующих
    // сочетаний. Все три формы — кандидаты события NumpadAdd, поэтому группа
    // одна; группировка per событие, а не по транзитивному замыканию токенов.
    defineActions([
      localDef({ id: 'comment.a', defaultChords: ['Ctrl+Add'] }),
      localDef({ id: 'comment.c', defaultChords: ['Ctrl+NumpadAdd'] }),
      localDef({ id: 'comment.b', defaultChords: ['Ctrl+Add'] }),
    ]);
    const conflicts = chordConflicts('comment-field', (action) =>
      action.id === 'comment.b' ? ['Ctrl+Add', 'Ctrl+NumpadAdd'] : action.defaultChords,
    );
    assert.deepEqual(conflicts, [
      { chord: 'Ctrl+Add', actions: ['comment.a', 'comment.b', 'comment.c'] },
    ]);
  });

  it('нетранзитивность: Period и NumpadDecimal не конфликтуют, хотя оба делят «.»', () => {
    // Тройка из контрпримера верификатора: связующее действие ЛЕГАЛЬНО
    // объявляет обе code-формы — они не делят событие; общий токен «.» их не
    // склеивает. Конфликтов ровно два — по одному на событие.
    defineActions([
      localDef({ id: 'comment.period', defaultChords: ['Ctrl+Period'] }),
      localDef({ id: 'comment.pair', defaultChords: ['Ctrl+Period', 'Ctrl+NumpadDecimal'] }),
      localDef({ id: 'comment.decimal', defaultChords: ['Ctrl+NumpadDecimal'] }),
    ]);
    assert.deepEqual(chordConflicts('comment-field'), [
      { chord: 'Ctrl+NumpadDecimal', actions: ['comment.decimal', 'comment.pair'] },
      { chord: 'Ctrl+Period', actions: ['comment.pair', 'comment.period'] },
    ]);
  });

  it('объединяет конфликт в группу из трёх действий', () => {
    defineActions([
      localDef({ id: 'comment.one', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.two', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.three', defaultChords: ['Ctrl+B'] }),
    ]);
    const conflicts = chordConflicts('comment-field');
    assert.equal(conflicts.length, 1);
    assert.deepEqual(conflicts[0]?.actions, ['comment.one', 'comment.three', 'comment.two']);
  });

  it('цепочку сочетаний не склеивает: каждое сочетание — своя запись конфликта', () => {
    defineActions([
      localDef({ id: 'comment.a', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.b', defaultChords: ['Ctrl+B', 'Ctrl+I'] }),
      localDef({ id: 'comment.c', defaultChords: ['Ctrl+I'] }),
    ]);
    const conflicts = chordConflicts('comment-field');
    assert.deepEqual(conflicts, [
      { chord: 'Ctrl+B', actions: ['comment.a', 'comment.b'] },
      { chord: 'Ctrl+I', actions: ['comment.b', 'comment.c'] },
    ]);
  });

  it('результат конфликтов не зависит от порядка регистрации', () => {
    const forward = [
      localDef({ id: 'comment.a', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.b', defaultChords: ['Ctrl+B', 'Ctrl+I'] }),
      localDef({ id: 'comment.c', defaultChords: ['Ctrl+I'] }),
    ];
    defineActions(forward);
    const first = chordConflicts('comment-field');
    actionRegistryInternals.reset();
    defineActions([...forward].reverse());
    const second = chordConflicts('comment-field');
    assert.deepEqual(second, first);
    assert.deepEqual(second, [
      { chord: 'Ctrl+B', actions: ['comment.a', 'comment.b'] },
      { chord: 'Ctrl+I', actions: ['comment.b', 'comment.c'] },
    ]);
  });

  it('жесты в занятости не участвуют', () => {
    defineActions([
      globalDef({ id: 'canvas.magnifier', defaultChords: ['Ctrl'], gesture: true }),
      globalDef({ id: 'canvas.preview', defaultChords: ['Ctrl'], gesture: true }),
      globalDef({ id: 'app.find', defaultChords: ['Ctrl+F'] }),
    ]);
    assert.deepEqual(chordConflicts(GLOBAL_ACTION_SCOPE), []);
  });

  it('резолвер сочетаний учитывает заменённую основную и варианты «также»', () => {
    // Решение заказчика 2026-11-28: занятость считается по ДЕЙСТВУЮЩИМ
    // сочетаниям — редактор передаёт резолвер с частичной заменой основной.
    defineActions([
      localDef({ id: 'comment.a', defaultChords: ['Ctrl+B', 'Meta+B'] }),
      localDef({ id: 'comment.d', defaultChords: ['Ctrl+B'] }),
      localDef({ id: 'comment.e', defaultChords: ['Ctrl+Alt+B'] }),
    ]);
    assert.deepEqual(chordConflicts('comment-field'), [
      { chord: 'Ctrl+B', actions: ['comment.a', 'comment.d'] },
    ]);

    const resolved = chordConflicts('comment-field', (action) =>
      action.id === 'comment.a' ? ['Ctrl+Alt+B', 'Meta+B'] : action.defaultChords,
    );
    assert.deepEqual(
      resolved,
      [{ chord: 'Ctrl+Alt+B', actions: ['comment.a', 'comment.e'] }],
      'конфликт — по заменённой основной; прежнее умолчание больше не конфликтует',
    );
  });
});

describe('затенение между областями (552da9eb, e4e6f170)', () => {
  it('локальное действие перекрывает глобальное с тем же нажатием', () => {
    defineActions([
      globalDef({ id: 'panel.jump.search', defaultChords: ['Ctrl+Shift+F', 'Shift+Meta+F'] }),
      localDef({
        id: 'comment.globalSearch',
        scopeTitleKey: 'comment.scope.field',
        defaultChords: ['Ctrl+Shift+F'],
      }),
    ]);
    assert.deepEqual(chordShadowing(), [
      {
        chord: 'Ctrl+Shift+F',
        shadowedActionId: 'panel.jump.search',
        byActionId: 'comment.globalSearch',
        byScopeTitleKey: 'comment.scope.field',
      },
    ]);
  });

  it('привязки разных фаз и типов события не конкурируют', () => {
    defineActions([
      globalDef({ id: 'panel.enter', defaultChords: ['Enter'] }),
      localDef({ id: 'dialog.confirm', defaultChords: ['Enter'], phase: 'capture' }),
    ]);
    assert.deepEqual(chordShadowing(), []);
  });

  it('жесты не участвуют, а действующие сочетания берутся из резолвера', () => {
    defineActions([
      globalDef({ id: 'app.find', defaultChords: ['Ctrl+F'] }),
      localDef({ id: 'comment.find', defaultChords: ['Ctrl+G'] }),
      localDef({ id: 'comment.gesture', defaultChords: ['Ctrl'], gesture: true }),
    ]);
    assert.deepEqual(chordShadowing(), [], 'умолчания не совпадают');
    const pairs = chordShadowing((action) =>
      action.id === 'comment.find' ? ['Ctrl+F'] : action.defaultChords,
    );
    assert.deepEqual(
      pairs.map((pair) => [pair.shadowedActionId, pair.byActionId]),
      [['app.find', 'comment.find']],
      'частичная замена основной учитывается',
    );
  });

  it('сравнивает эквивалентные формы клавиши (раскладка)', () => {
    defineActions([
      globalDef({ id: 'app.eighth', defaultChords: ['Ctrl+Shift+8'] }),
      localDef({ id: 'comment.eighth', defaultChords: ['Ctrl+Shift+Digit8'] }),
    ]);
    assert.deepEqual(
      chordShadowing().map((pair) => [pair.shadowedActionId, pair.byActionId]),
      [['app.eighth', 'comment.eighth']],
      'Ctrl+Shift+8 и Ctrl+Shift+Digit8 — одно нажатие',
    );
  });

  it('сравнивает key- и code-формы Numpad в затенении (блокер 3)', () => {
    defineActions([
      globalDef({ id: 'app.zoom', defaultChords: ['Ctrl+Add'] }),
      localDef({ id: 'editor.zoom', defaultChords: ['Ctrl+NumpadAdd'] }),
    ]);
    assert.deepEqual(
      chordShadowing().map((pair) => [pair.shadowedActionId, pair.byActionId]),
      [['app.zoom', 'editor.zoom']],
      'Ctrl+Add и Ctrl+NumpadAdd — одно нажатие',
    );
  });

  it('результат не зависит от порядка регистрации и заморожен', () => {
    defineActions([
      localDef({ id: 'comment.b', defaultChords: ['Ctrl+F'] }),
      localDef({ id: 'comment.a', defaultChords: ['Ctrl+F'] }),
      globalDef({ id: 'app.find', defaultChords: ['Ctrl+F'] }),
    ]);
    const pairs = chordShadowing();
    assert.deepEqual(
      pairs.map((pair) => pair.byActionId),
      ['comment.a', 'comment.b'],
    );
    assert.ok(Object.isFrozen(pairs), 'выдача заморожена');
  });
});

describe('доступность по состоянию', () => {
  it('без предиката доступно, с предикатом решает состояние', () => {
    defineAction(globalDef({ id: 'app.always' }));
    let open = true;
    defineAction(globalDef({ id: 'app.sometimes', enabled: () => open }));
    assert.equal(isActionAvailable('app.always'), true);
    assert.equal(isActionAvailable('app.sometimes'), true);
    open = false;
    assert.equal(isActionAvailable('app.sometimes'), false);
    assert.equal(isActionAvailable(getAction('app.sometimes') as ActionDef), false);
  });

  it('предикат вызывается без аргумента-события', () => {
    const calls: number[] = [];
    defineAction(
      globalDef({
        id: 'app.probe',
        enabled: (...args: unknown[]) => {
          calls.push(args.length);
          return true;
        },
      }),
    );
    isActionAvailable('app.probe');
    assert.deepEqual(calls, [0], 'enabled не получает события клавиатуры');
  });

  it('для незарегистрированного id ограничений нет', () => {
    assert.equal(isActionAvailable('legacy.unregistered'), true);
  });
});

describe('API достаточно для редактора сочетаний и палитры', () => {
  it('отдаёт группы, классы, умолчания, доступность и ключи контекста', () => {
    const editable = false;
    defineActions([
      globalDef({
        id: 'app.commandPalette',
        titleKey: 'listActions.edit',
        scopeTitleKey: 'comment.cmd.bold',
        class: 'navigation',
        defaultChords: ['Ctrl+F1'],
      }),
      globalDef({
        id: 'comment.save',
        titleKey: 'comment.cmd.italic',
        scopeTitleKey: 'comment.cmd.underline',
        class: 'text',
        defaultChords: ['Ctrl+Enter', 'Meta+Enter'],
        enabled: () => editable,
      }),
      localDef({
        id: 'comment.bold',
        titleKey: 'comment.cmd.bold',
        scopeTitleKey: 'comment.cmd.underline',
        scope: 'comment-field',
        defaultChords: ['Ctrl+B'],
      }),
    ]);

    const rows = allActions().map((action) => ({
      id: action.id,
      titleKey: action.titleKey,
      scope: action.scope,
      scopeTitleKey: action.scopeTitleKey,
      class: action.class ?? null,
      chords: [...action.defaultChords],
      available: isActionAvailable(action),
    }));

    assert.deepEqual(rows, [
      {
        id: 'app.commandPalette',
        titleKey: 'listActions.edit',
        scope: 'global',
        scopeTitleKey: 'comment.cmd.bold',
        class: 'navigation',
        chords: ['Ctrl+F1'],
        available: true,
      },
      {
        id: 'comment.save',
        titleKey: 'comment.cmd.italic',
        scope: 'global',
        scopeTitleKey: 'comment.cmd.underline',
        class: 'text',
        chords: ['Ctrl+Enter', 'Meta+Enter'],
        available: false,
      },
      {
        id: 'comment.bold',
        titleKey: 'comment.cmd.bold',
        scope: 'comment-field',
        scopeTitleKey: 'comment.cmd.underline',
        class: null,
        chords: ['Ctrl+B'],
        available: true,
      },
    ]);

    // Группировка по названию контекста (редактор сочетаний, страница «Горячие клавиши»).
    const groups = new Map<string, string[]>();
    for (const action of allActions()) {
      const group = groups.get(action.scopeTitleKey);
      if (group === undefined) groups.set(action.scopeTitleKey, [action.id]);
      else group.push(action.id);
    }
    assert.deepEqual(
      [...groups.entries()],
      [
        ['comment.cmd.bold', ['app.commandPalette']],
        ['comment.cmd.underline', ['comment.save', 'comment.bold']],
      ],
    );
  });
});
