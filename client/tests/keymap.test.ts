/**
 * Тесты общеклиентского диспетчера контекстов сочетаний клавиш
 * (`lib/keymap.ts`, ADR `b420b08c`, задача e7bf87e3, ТП1).
 *
 * Проверяются контракты модуля:
 *  - реестр контекстов и стек активных контекстов: «текущий элемент» = вершина,
 *    диалог поверх поля перехватывает сочетания, поле внутри диалога несёт свои
 *    сочетания, а не сочетания диалога-хозяина;
 *  - независимость сопоставления от раскладки (`event.code`: `Digit8`, `KeyC` —
 *    ср. ошибка 98302e81);
 *  - разрешение пользовательских переопределений (в т.ч. снятие сочетания);
 *  - единственная точка перехвата `installKeymap` (уважает уже `preventDefault`);
 *  - таблица умолчаний команд комментария из реестра аудита `2ec4058b`.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { COMMENT_ACTION_DEFS } from '../src/renderer/lib/action-registry.js';
import {
  COMMENT_KEYMAP_DEFAULTS,
  GLOBAL_CONTEXT_ID,
  chordCandidates,
  currentKeyContext,
  defineKeyContext,
  dispatchKeyEvent,
  effectiveChord,
  eventChordCandidates,
  getKeymapOverrides,
  installKeymap,
  keyContextStack,
  keymapInternals,
  pushKeyContext,
  removeKeyContext,
  setKeymapOverrides,
  type KeyBindingDef,
} from '../src/renderer/lib/keymap.js';

/** Минимальное событие клавиатуры: `preventDefault` фиксируется флагом. */
interface FakeKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): FakeKeyEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event;
}

/** Регистрирует контекст с одной командой и возвращает счётчик вызовов. */
function registerOne(id: string, command: string, chord: string): () => number {
  const calls = { count: 0 };
  const binding: KeyBindingDef = {
    command,
    chord,
    run: () => {
      calls.count += 1;
      return true;
    },
  };
  defineKeyContext({ id, bindings: [binding] });
  return () => calls.count;
}

beforeEach(() => {
  keymapInternals.reset();
});

describe('lib/keymap: нормализация сочетаний', () => {
  it('раскладывает модификаторы в фиксированном порядке', () => {
    assert.deepEqual(chordCandidates('Shift+Ctrl+8'), chordCandidates('Ctrl+Shift+8'));
    assert.ok(chordCandidates('Ctrl+Shift+8').includes('Ctrl+Shift+8'));
    assert.ok(chordCandidates('Ctrl+Shift+8').includes('Ctrl+Shift+Digit8'));
  });

  it('независимо от раскладки: Ctrl+Shift+8 совпадает с event.code Digit8', () => {
    // На русской раскладке Shift+8 даёт '*', но физическая клавиша Digit8.
    const event = keyEvent({ key: '*', code: 'Digit8', ctrlKey: true, shiftKey: true });
    const candidates = new Set(eventChordCandidates(event as unknown as KeyboardEvent));
    assert.ok(chordCandidates('Ctrl+Shift+8').some((c) => candidates.has(c)));
  });

  it('независимо от раскладки: Ctrl+C совпадает на кириллице (KeyC)', () => {
    const event = keyEvent({ key: 'с', code: 'KeyC', ctrlKey: true });
    const candidates = new Set(eventChordCandidates(event as unknown as KeyboardEvent));
    assert.ok(chordCandidates('Ctrl+C').some((c) => candidates.has(c)));
  });

  it('сочетание «Ctrl++» парсится, несмотря на клавишу «+»', () => {
    assert.ok(chordCandidates('Ctrl++').length > 0);
  });
});

describe('lib/keymap: стек контекстов', () => {
  it('вершина стека выигрывает у нижележащих', () => {
    const globalCalls = registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    const fieldCalls = registerOne('comment-field', 'b', 'Ctrl+B');

    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent),
      true,
    );
    assert.equal(globalCalls(), 1, 'сочетание без активного контекста идёт в глобальный');
    assert.equal(fieldCalls(), 0);

    const pop = pushKeyContext('comment-field');
    assert.equal(currentKeyContext(), 'comment-field');
    dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent);
    assert.equal(fieldCalls(), 1, 'контекст поля перекрывает глобальный');
    assert.equal(globalCalls(), 1);

    pop();
    assert.equal(currentKeyContext(), null);
  });

  it('диалог поверх поля перехватывает сочетания', () => {
    registerOne('comment-field', 'field.action', 'Ctrl+B');
    const dialogCalls = registerOne('dialog', 'dialog.action', 'Ctrl+B');

    pushKeyContext('comment-field');
    pushKeyContext('dialog');
    assert.deepEqual(keyContextStack(), ['comment-field', 'dialog']);
    assert.equal(currentKeyContext(), 'dialog');

    dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent);
    assert.equal(dialogCalls(), 1, 'сочетание исполняет диалог, а не поле под ним');
  });

  it('поле внутри диалога несёт свои сочетания, а не сочетания хозяина', () => {
    const dialogCalls = registerOne('dialog', 'dialog.action', 'Ctrl+B');
    const fieldCalls = registerOne('comment-field', 'field.action', 'Ctrl+B');

    // Диалог открыт, затем фокус ушёл в его вложенное поле комментария —
    // поле на вершине и перекрывает диалог-хозяина.
    pushKeyContext('dialog');
    pushKeyContext('comment-field');

    dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent);
    assert.equal(fieldCalls(), 1, 'вложенное поле поля выигрывает у диалога');
    assert.equal(dialogCalls(), 0);

    // Фокус вернулся диалогу — снова его сочетание.
    removeKeyContext('comment-field');
    dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent);
    assert.equal(dialogCalls(), 1);
  });

  it('обработчик, вернувший false, уступает нижележащему контексту', () => {
    const globalCalls = registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    defineKeyContext({
      id: 'field',
      bindings: [{ command: 'decline', chord: 'Ctrl+B', run: () => false }],
    });
    pushKeyContext('field');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent),
      true,
    );
    assert.equal(globalCalls(), 1, 'отказ верхней привязки пропускает событие ниже');
  });

  it('неизвестное сочетание не обрабатывается', () => {
    registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'z', ctrlKey: true }) as unknown as KeyboardEvent),
      false,
    );
  });

  it('pushKeyContext требует объявленный контекст', () => {
    assert.throws(() => pushKeyContext('nope'), /не объявлен/);
  });
});

describe('lib/keymap: форма привязки (замечание верификации 968b24e4)', () => {
  /** Привязка вне типа: так выглядел бы вызов из JS без проверки формы. */
  function malformed(init: Record<string, unknown>): KeyBindingDef {
    return { run: () => true, ...init } as unknown as KeyBindingDef;
  }

  it('привязка без реестра и без литерального сочетания — ошибка объявления', () => {
    assert.throws(
      () =>
        defineKeyContext({
          id: 'broken',
          bindings: [malformed({ command: 'broken.action' })],
        }),
      /привязка "broken\.action": нет ни записи реестра \(registry\), ни литерального сочетания \(chord\)/,
    );
    assert.equal(
      keymapInternals.contextIds().includes('broken'),
      false,
      'негодный контекст не объявлен — молча не срабатывающая привязка не живёт',
    );
  });

  it('пустое литеральное сочетание — тоже ошибка', () => {
    assert.throws(
      () =>
        defineKeyContext({
          id: 'broken',
          bindings: [malformed({ command: 'broken.action', chord: '   ' })],
        }),
      /нет ни записи реестра/,
    );
  });

  it('сочетание задано и реестром, и литерально — ошибка', () => {
    assert.throws(
      () =>
        defineKeyContext({
          id: 'broken',
          bindings: [malformed({ command: 'broken.action', registry: true, chord: 'Ctrl+B' })],
        }),
      /и реестром \(registry\), и литерально \(chord\)/,
    );
  });

  it('обе законные формы объявляются, литеральная — срабатывает', () => {
    const globalCalls = registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    defineKeyContext({
      id: 'legacy',
      bindings: [malformed({ command: 'legacy.action', chord: 'Ctrl+L' })],
    });
    // Форма «из реестра» проверки формы не боится; сочетания ей даст запись
    // действия (здесь записи нет — привязка просто ни с чем не совпадёт).
    defineKeyContext({
      id: 'from-registry',
      bindings: [malformed({ command: 'app.probe', registry: true })],
    });
    pushKeyContext('legacy');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent),
      true,
      'литеральная привязка с нижнего контекста работает',
    );
    assert.equal(globalCalls(), 1);
    assert.deepEqual(keymapInternals.contextIds().sort(), ['from-registry', 'global', 'legacy']);
  });
});

describe('lib/keymap: preventDefault', () => {
  it('обработанное сочетание помечается preventDefault', () => {
    registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    const event = keyEvent({ key: 'b', ctrlKey: true });
    dispatchKeyEvent(event as unknown as KeyboardEvent);
    assert.equal(event.defaultPrevented, true);
  });

  it('необработанное сочетание preventDefault не зовёт', () => {
    registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    const event = keyEvent({ key: 'x', ctrlKey: true });
    dispatchKeyEvent(event as unknown as KeyboardEvent);
    assert.equal(event.defaultPrevented, false);
  });
});

describe('lib/keymap: пользовательские переопределения', () => {
  it('override заменяет сочетание команды', () => {
    registerOne(GLOBAL_CONTEXT_ID, 'comment.bold', 'Ctrl+B');
    setKeymapOverrides({ 'comment.bold': 'Ctrl+Shift+B' });

    assert.equal(effectiveChord('comment.bold'), 'Ctrl+Shift+B');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent),
      false,
      'старое сочетание больше не срабатывает',
    );
    assert.equal(
      dispatchKeyEvent(
        keyEvent({ key: 'b', ctrlKey: true, shiftKey: true }) as unknown as KeyboardEvent,
      ),
      true,
      'новое сочетание срабатывает',
    );
  });

  it('override = null снимает сочетание с команды', () => {
    registerOne(GLOBAL_CONTEXT_ID, 'comment.bold', 'Ctrl+B');
    setKeymapOverrides({ 'comment.bold': null });
    assert.equal(effectiveChord('comment.bold'), null);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', ctrlKey: true }) as unknown as KeyboardEvent),
      false,
    );
    assert.deepEqual(getKeymapOverrides(), { 'comment.bold': null });
  });
});

describe('lib/keymap: единственная точка перехвата', () => {
  it('installKeymap ставит по слушателю на пару «тип × фаза» и снимает их', () => {
    interface Installed {
      type: string;
      capture: boolean;
      listener: (event: unknown) => void;
    }
    const isCapture = (options?: boolean | { capture?: boolean }): boolean =>
      options === true || (typeof options === 'object' && options?.capture === true);
    const listeners: Installed[] = [];
    const target = {
      addEventListener: (
        type: string,
        listener: (event: unknown) => void,
        options?: boolean | { capture?: boolean },
      ): void => {
        listeners.push({ type, capture: isCapture(options), listener });
      },
      removeEventListener: (
        type: string,
        listener: (event: unknown) => void,
        options?: boolean | { capture?: boolean },
      ): void => {
        const capture = isCapture(options);
        const index = listeners.findIndex(
          (entry) =>
            entry.type === type && entry.capture === capture && entry.listener === listener,
        );
        if (index >= 0) listeners.splice(index, 1);
      },
    };
    registerOne(GLOBAL_CONTEXT_ID, 'a', 'Ctrl+B');
    const uninstall = installKeymap(target as unknown as EventTarget);
    assert.deepEqual(
      listeners.map((entry) => `${entry.type}:${entry.capture ? 'capture' : 'bubble'}`).sort(),
      ['keydown:bubble', 'keydown:capture', 'keyup:bubble', 'keyup:capture'],
      'по одному слушателю на каждую пару «тип события × фаза»',
    );

    const bubble = listeners.find((entry) => entry.type === 'keydown' && !entry.capture);
    const event = keyEvent({ key: 'b', ctrlKey: true });
    bubble?.listener(event);
    assert.equal(event.defaultPrevented, true, 'bubble-слушатель исполняет bubble-привязку');

    uninstall();
    assert.equal(listeners.length, 0, 'снятие возвращает все четыре слушателя');
  });

  it('уже preventDefault-нутое событие диспетчер не трогает', () => {
    let handled = 0;
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        {
          command: 'a',
          chord: 'Escape',
          run: () => {
            handled += 1;
            return true;
          },
        },
      ],
    });
    const listeners: Array<{ capture: boolean; listener: (event: unknown) => void }> = [];
    const target = {
      addEventListener: (
        _type: string,
        listener: (event: unknown) => void,
        options?: boolean | { capture?: boolean },
      ): void => {
        listeners.push({
          capture: options === true || (typeof options === 'object' && options?.capture === true),
          listener,
        });
      },
      removeEventListener: (): void => undefined,
    };
    installKeymap(target as unknown as EventTarget);
    const bubble = listeners.find((entry) => !entry.capture);
    bubble?.listener(keyEvent({ key: 'Escape', defaultPrevented: true }));
    assert.equal(handled, 0, 'съеденное capture-обработчиком нажатие не повторяется');
  });
});

describe('lib/keymap: умолчания команд комментария (реестр аудита 2ec4058b)', () => {
  it('итоговые умолчания зафиксированы', () => {
    assert.deepEqual(COMMENT_KEYMAP_DEFAULTS, {
      'comment.bold': 'Ctrl+B',
      'comment.italic': 'Ctrl+I',
      'comment.underline': 'Ctrl+U',
      'comment.strike': 'Ctrl+S',
      'comment.inlineCode': 'Ctrl+E',
      'comment.highlight': 'Ctrl+Shift+H',
      'comment.h1': 'Ctrl+Alt+1',
      'comment.h2': 'Ctrl+Alt+2',
      'comment.h3': 'Ctrl+Alt+3',
      'comment.bulletList': 'Ctrl+Shift+8',
      'comment.orderedList': 'Ctrl+Shift+7',
      'comment.taskList': 'Ctrl+Shift+9',
      'comment.blockquote': 'Ctrl+Shift+Q',
      'comment.codeBlock': 'Ctrl+Shift+K',
      'comment.moveLineUp': 'Alt+ArrowUp',
      'comment.moveLineDown': 'Alt+ArrowDown',
      'comment.fold': 'Ctrl+ArrowUp',
      'comment.unfold': 'Ctrl+ArrowDown',
      // Задача 70d8105d: команды, жившие вне реестра (предложение реализации,
      // конвенций не было).
      'comment.createFromSelection': 'Ctrl+Alt+Enter',
      'comment.createFromSection': 'Ctrl+Alt+Shift+Enter',
      'comment.copyAsText': 'Ctrl+Shift+C',
      'comment.cutAsText': 'Ctrl+Shift+X',
      'comment.pasteAsText': 'Ctrl+Shift+V',
      'comment.indentList': 'Tab',
      'comment.outdentList': 'Shift+Tab',
      'comment.find': 'Ctrl+F',
      'comment.replace': 'Ctrl+H',
      'comment.findNext': 'F3',
      'comment.findPrevious': 'Shift+F3',
      'comment.globalSearch': 'Ctrl+Shift+F',
      // Ошибка eb49417c: «Вставить картинку…» — команда реестра, а не только
      // пункт контекстного меню; сочетание свободно в области.
      'comment.insertImage': 'Ctrl+Shift+B',
      // Ошибка d90a5e64: остаток меню поля комментария — тоже записи реестра.
      'comment.insertPublication': 'Ctrl+Alt+Shift+P',
      'comment.insertThoughtLink': 'Ctrl+Alt+Shift+K',
      'comment.insertThoughtTransclusion': 'Ctrl+Alt+Shift+T',
      'comment.insertTemplate': 'Ctrl+Alt+Shift+M',
      // Пакет конвенций ad2229fd (задачи 631bf35d, c2a0a7c4): раньше жили в keymap CM6.
      'comment.edit': 'F2',
      'comment.save': 'Ctrl+Enter',
      'comment.cancel': 'Escape',
      // Ошибка a8ced902 (ADR fc1f92c9): три пункта подменю «Прочие блочные» —
      // записи реестра без сочетаний; карта совместимости хранит ''.
      'comment.table': '',
      'comment.hr': '',
      'comment.htmlComment': '',
    });
  });

  it('карта совместимости выведена из записей реестра, а не задана отдельно', () => {
    assert.deepEqual(
      COMMENT_KEYMAP_DEFAULTS,
      Object.fromEntries(
        COMMENT_ACTION_DEFS.map((action) => [action.id, action.defaultChords[0] ?? '']),
      ),
      'единственный источник умолчаний — COMMENT_ACTION_DEFS реестра',
    );
    assert.equal(
      COMMENT_ACTION_DEFS.length,
      41,
      '25 команд таблицы + правка/сохранение/отмена + пять команд задачи 70d8105d + «Вставить картинку…» + четыре команды меню вставки (d90a5e64) + три блочные команды без сочетаний (a8ced902)',
    );
  });

  it('непустые умолчания разбираются в сочетания; без сочетания — три блочные команды', () => {
    const chordless: string[] = [];
    for (const [command, chord] of Object.entries(COMMENT_KEYMAP_DEFAULTS)) {
      if (chord === '') {
        chordless.push(command);
        continue;
      }
      assert.ok(chordCandidates(chord).length > 0, `сочетание команды ${command} разбирается`);
    }
    assert.deepEqual(
      chordless.sort(),
      ['comment.hr', 'comment.htmlComment', 'comment.table'],
      'пустое умолчание в карте — только у трёх блочных команд (ошибка a8ced902)',
    );
  });
});
