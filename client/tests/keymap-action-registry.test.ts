/**
 * Тесты диспетчера с привязками из реестра действий (задача 968b24e4,
 * ТП «Реестр действий и исполнитель» f2c5bc5f, ADR b420b08c и be74c7f2,
 * версия 0.17.1).
 *
 * Проверяются правила уровня ДИСПЕТЧЕРА (не обработчиков):
 *  - привязка `binding(actionId, run)` берёт сочетания из реестра: несколько
 *    умолчаний действия работают, пользовательское переопределение (одно)
 *    вытесняет их все (требования f806ea75, 6b5ba293, 64b86346);
 *  - модальность: под открытым диалогом глобальная область молчит целиком,
 *    локальные контексты работают (требование 4cf6e0b3);
 *  - классы: глобальное навигационное действие работает в поле ввода,
 *    текстовое — уступает (требование c00c0439);
 *  - затенение доступно запросом `shadowing` (требование 552da9eb);
 *  - `runAction(actionId)` исполняет действие тем же путём, что и клавиатура:
 *    проверки доступности (`enabled` без события), модальности и класса; цель
 *    проверки класса при программном вызове — `document.activeElement`
 *    (требования c066e494, 4cf6e0b3, c00c0439, критерий К7).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  actionRegistryInternals,
  defineAction,
  type ActionDef,
} from '../src/renderer/lib/action-registry.js';
import { t } from '../src/renderer/lib/i18n.js';
import {
  GLOBAL_CONTEXT_ID,
  binding,
  defineKeyContext,
  dispatchKeyEvent,
  effectiveChord,
  effectiveChords,
  keymapInternals,
  pushKeyContext,
  runAction,
  setGlobalBlockPredicate,
  setKeymapOverrides,
  shadowing,
  type KeyCommandHandler,
} from '../src/renderer/lib/keymap.js';
import { mountStatusMessage, unmountStatusMessage } from '../src/renderer/lib/status-message.js';
import { ShimElement } from './dom-shim.js';

/* ------------------------------------------------------------------ *
 * DOM-шимы: `isEditableTarget` проверяет `instanceof HTMLElement`, а
 * программный вызов берёт цель из `document.activeElement`.
 * ------------------------------------------------------------------ */

(globalThis as any).HTMLElement = ShimElement;

const doc: Record<string, unknown> = {
  activeElement: null,
  body: new ShimElement('body'),
  createElement: (tag: string) => new ShimElement(tag),
  createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};
(globalThis as any).document = doc;

const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
  string,
  unknown
>;
win.setTimeout = setTimeout;
win.clearTimeout = clearTimeout;
win.addEventListener = () => undefined;
win.removeEventListener = () => undefined;

/* ------------------------------------------------------------------ *
 * Помощники.
 * ------------------------------------------------------------------ */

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
  target: EventTarget | null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

/** Запись действия-фикстуры; по умолчанию — глобальное навигационное. */
function actionDef(overrides: Partial<ActionDef> & { id: string }): ActionDef {
  return {
    titleKey: 'listActions.edit',
    scopeTitleKey: 'actions.save',
    scope: GLOBAL_CONTEXT_ID,
    class: 'navigation',
    defaultChords: ['Ctrl+B'],
    ...overrides,
  };
}

/** Обработчик со счётчиком вызовов и записью полученных событий. */
function runSpy(): { run: KeyCommandHandler; calls: () => number; events: KeyboardEvent[] } {
  const events: KeyboardEvent[] = [];
  return {
    run: (event) => {
      events.push(event);
      return true;
    },
    calls: () => events.length,
    events,
  };
}

beforeEach(() => {
  keymapInternals.reset();
  actionRegistryInternals.reset();
  setGlobalBlockPredicate(null);
  unmountStatusMessage();
  doc.activeElement = null;
});

/* ------------------------------------------------------------------ *
 * Привязки из реестра.
 * ------------------------------------------------------------------ */

describe('привязки из реестра действий', () => {
  it('работает по каждому умолчанию; переопределение заменяет только основную', () => {
    defineAction(actionDef({ id: 'app.multi', defaultChords: ['Ctrl+B', 'Meta+B'] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.multi', handler.run)],
    });

    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })), true);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', metaKey: true })), true);
    assert.equal(handler.calls(), 2, 'оба умолчания работают');
    assert.deepEqual(effectiveChords('app.multi'), ['Ctrl+B', 'Meta+B']);
    assert.equal(effectiveChord('app.multi'), 'Ctrl+B');

    // Частичная замена (решение заказчика 2026-11-28): пользовательская
    // комбинация адресует ОСНОВНУЮ, остальные варианты набора не меняются.
    setKeymapOverrides({ 'app.multi': 'Ctrl+Alt+B' });
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })),
      false,
      'заменённая основная молчит',
    );
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', metaKey: true })),
      true,
      'остальной вариант набора продолжает работать',
    );
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, altKey: true })),
      true,
    );
    assert.equal(handler.calls(), 4);
    assert.deepEqual(effectiveChords('app.multi'), ['Ctrl+Alt+B', 'Meta+B']);
    assert.equal(effectiveChord('app.multi'), 'Ctrl+Alt+B');

    // Сброс строки удаляет запись карты: основная возвращается к умолчанию.
    setKeymapOverrides({});
    assert.deepEqual(effectiveChords('app.multi'), ['Ctrl+B', 'Meta+B']);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })), true);
  });

  it('null в карте снимает только основную — остальные варианты набора живы', () => {
    defineAction(actionDef({ id: 'app.multiNull', defaultChords: ['Ctrl+B', 'Meta+B'] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.multiNull', handler.run)],
    });
    setKeymapOverrides({ 'app.multiNull': null });
    assert.deepEqual(effectiveChords('app.multiNull'), ['Meta+B']);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })), false);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', metaKey: true })), true);
    assert.equal(handler.calls(), 1);
  });

  it('незарегистрированное действие в привязке не срабатывает и не падает', () => {
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.notRegistered', handler.run)],
    });
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })), false);
    assert.equal(handler.calls(), 0);
    assert.deepEqual(effectiveChords('app.notRegistered'), []);
  });

  it('литеральная привязка переходного периода работает как раньше', () => {
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [{ command: 'legacy.command', chord: 'Ctrl+L', run: handler.run }],
    });
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'l', code: 'KeyL', ctrlKey: true })), true);
    assert.equal(handler.calls(), 1);
    setKeymapOverrides({ 'legacy.command': 'Ctrl+Alt+L' });
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'l', code: 'KeyL', ctrlKey: true })), false);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'l', code: 'KeyL', ctrlKey: true, altKey: true })),
      true,
    );
  });

  it('условие события (when) применяется к клавиатуре, но не к runAction', () => {
    defineAction(actionDef({ id: 'app.palette', defaultChords: ['Ctrl+F1'] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.palette', handler.run, () => false)],
    });
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'F1', code: 'F1', ctrlKey: true })), false);
    assert.equal(runAction('app.palette'), true, 'у программного вызова события нет');
    assert.equal(handler.calls(), 1);
  });
});

/* ------------------------------------------------------------------ *
 * Классы и модальность.
 * ------------------------------------------------------------------ */

describe('классы действий в поле ввода', () => {
  it('text уступает полю ввода, navigation исполняется', () => {
    defineAction(actionDef({ id: 'app.copy', class: 'text', defaultChords: ['Ctrl+C'] }));
    defineAction(actionDef({ id: 'app.palette', class: 'navigation', defaultChords: ['Ctrl+F1'] }));
    const copy = runSpy();
    const palette = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.copy', copy.run), binding('app.palette', palette.run)],
    });

    const input = new ShimElement('INPUT');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true, target: input })),
      false,
      'нативная копия поля важнее текстового действия',
    );
    assert.equal(copy.calls(), 0);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F1', code: 'F1', ctrlKey: true, target: input })),
      true,
      'навигационное действие работает в поле',
    );
    assert.equal(palette.calls(), 1);

    // Вне поля ввода текстовое действие работает.
    doc.activeElement = new ShimElement('DIV');
    assert.equal(
      dispatchKeyEvent(
        keyEvent({ key: 'c', code: 'KeyC', ctrlKey: true, target: new ShimElement('DIV') }),
      ),
      true,
    );
    assert.equal(copy.calls(), 1);
  });

  it('локальное действие класса не имеет и в поле ввода работает', () => {
    defineAction(actionDef({ id: 'comment.bold', scope: 'test-field', class: undefined }));
    const handler = runSpy();
    defineKeyContext({ id: 'test-field', bindings: [binding('comment.bold', handler.run)] });
    pushKeyContext('test-field');
    const input = new ShimElement('INPUT');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, target: input })),
      true,
    );
    assert.equal(handler.calls(), 1);
  });
});

describe('модальность', () => {
  it('под диалогом глобальная область молчит, локальные контексты работают', () => {
    defineAction(actionDef({ id: 'app.palette', defaultChords: ['Ctrl+F1'] }));
    defineAction(actionDef({ id: 'dialog.close', scope: 'test-dialog', class: undefined }));
    const palette = runSpy();
    const close = runSpy();
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.palette', palette.run)] });
    defineKeyContext({ id: 'test-dialog', bindings: [binding('dialog.close', close.run)] });

    setGlobalBlockPredicate(() => true);
    pushKeyContext('test-dialog');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F1', code: 'F1', ctrlKey: true })),
      false,
      'глобальное действие наследует правило без своей проверки',
    );
    assert.equal(palette.calls(), 0);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true })), true);
    assert.equal(close.calls(), 1);

    setGlobalBlockPredicate(() => false);
    assert.equal(dispatchKeyEvent(keyEvent({ key: 'F1', code: 'F1', ctrlKey: true })), true);
    assert.equal(palette.calls(), 1);
  });

  it('источник «действие глобальное» один — запись реестра, как у runAction', () => {
    // Глобальное действие объявлено в ЛОКАЛЬНОМ контексте — ошибка регистрации,
    // которую клавиатура и программный вызов обязаны трактовать одинаково:
    // раньше `bindingBlock` верил контексту привязки, а `runAction` — записи.
    defineAction(actionDef({ id: 'app.across', defaultChords: ['Ctrl+F2'] }));
    const handler = runSpy();
    defineKeyContext({ id: 'test-dialog', bindings: [binding('app.across', handler.run)] });
    pushKeyContext('test-dialog');

    setGlobalBlockPredicate(() => true);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F2', code: 'F2', ctrlKey: true })),
      false,
      'под диалогом глобальное действие молчит и из локального контекста',
    );
    assert.equal(handler.calls(), 0);
    assert.equal(runAction('app.across'), false, 'программный вызов согласен с клавиатурой');

    setGlobalBlockPredicate(() => false);
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'F2', code: 'F2', ctrlKey: true })),
      true,
      'без модальности действие исполняется',
    );
    assert.equal(handler.calls(), 1);
  });
});

/* ------------------------------------------------------------------ *
 * Действие без сочетания.
 * ------------------------------------------------------------------ */

describe('действие без сочетания', () => {
  it('не даёт привязок, не затеняет и не перехватывает нажатия', () => {
    defineAction(actionDef({ id: 'app.chordless', defaultChords: [] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.chordless', handler.run)],
    });

    assert.deepEqual(effectiveChords('app.chordless'), [], 'набора сочетаний нет');
    assert.equal(effectiveChord('app.chordless'), null, 'основной комбинации нет');
    assert.equal(shadowing('app.chordless'), null, 'затенять нечего');
    for (const chord of [
      { key: 'b', code: 'KeyB', ctrlKey: true },
      { key: 'b', code: 'KeyB' },
      { key: 'F1', code: 'F1' },
    ]) {
      assert.equal(dispatchKeyEvent(keyEvent(chord)), false, 'нажатие не перехватывается');
    }
    assert.equal(handler.calls(), 0, 'обработчик клавиатурой не вызван');
  });

  it('runAction исполняет действие как любую команду', () => {
    defineAction(actionDef({ id: 'app.chordless', defaultChords: [] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.chordless', handler.run)],
    });
    assert.equal(runAction('app.chordless'), true, 'программный вызов работает');
    assert.equal(handler.calls(), 1);
  });

  it('назначение клавиши включает сочетание, сброс возвращает пустой набор', () => {
    defineAction(actionDef({ id: 'app.chordless', defaultChords: [] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.chordless', handler.run)],
    });

    setKeymapOverrides({ 'app.chordless': 'Ctrl+Alt+X' });
    assert.deepEqual(effectiveChords('app.chordless'), ['Ctrl+Alt+X']);
    assert.equal(effectiveChord('app.chordless'), 'Ctrl+Alt+X');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, altKey: true })),
      true,
      'назначенное сочетание перехватывается',
    );

    setKeymapOverrides({});
    assert.deepEqual(effectiveChords('app.chordless'), [], 'сброс — снова без сочетания');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'x', code: 'KeyX', ctrlKey: true, altKey: true })),
      false,
    );
  });
});

/* ------------------------------------------------------------------ *
 * Затенение.
 * ------------------------------------------------------------------ */

describe('затенение действий', () => {
  it('локальное действие перекрывает глобальное и затенение доступно запросом', () => {
    defineAction(actionDef({ id: 'app.find', defaultChords: ['Ctrl+F'] }));
    defineAction(
      actionDef({
        id: 'comment.find',
        scope: 'comment-field',
        class: undefined,
        defaultChords: ['Ctrl+F'],
      }),
    );
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.find', runSpy().run)] });
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.find', runSpy().run)],
    });

    assert.equal(shadowing('app.find'), null, 'вне локального контекста затенения нет');

    const release = pushKeyContext('comment-field');
    assert.deepEqual(shadowing('app.find'), {
      byContextId: 'comment-field',
      byActionId: 'comment.find',
    });
    assert.equal(shadowing('comment.find'), null, 'само локальное действие ничем не перекрыто');

    release();
    assert.equal(shadowing('app.find'), null, 'после снятия контекста затенения нет');
  });

  it('runtime-затенение сравнивает эквивалентные формы Numpad (key vs code)', () => {
    // Блокер 2 четвёртого круга: статическое затенение видело пару, runtime —
    // нет, потому что сравнивал только key-формы (`chordCandidates`).
    defineAction(actionDef({ id: 'app.zoom', defaultChords: ['Ctrl+Add'] }));
    defineAction(
      actionDef({
        id: 'comment.zoom',
        scope: 'comment-field',
        class: undefined,
        defaultChords: ['Ctrl+NumpadAdd'],
      }),
    );
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.zoom', runSpy().run)] });
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.zoom', runSpy().run)],
    });
    const release = pushKeyContext('comment-field');
    assert.deepEqual(shadowing('app.zoom'), {
      byContextId: 'comment-field',
      byActionId: 'comment.zoom',
    });
    assert.equal(shadowing('comment.zoom'), null);
    release();
  });

  it('runtime-затенение: обратный порядок Numpad и символьные формы', () => {
    defineAction(actionDef({ id: 'app.zoom', defaultChords: ['Ctrl+NumpadAdd'] }));
    defineAction(
      actionDef({
        id: 'comment.zoom',
        scope: 'comment-field',
        class: undefined,
        defaultChords: ['Ctrl+Add'],
      }),
    );
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.zoom', runSpy().run)] });
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.zoom', runSpy().run)],
    });
    const release = pushKeyContext('comment-field');
    assert.deepEqual(shadowing('app.zoom'), {
      byContextId: 'comment-field',
      byActionId: 'comment.zoom',
    });
    release();

    // Semicolon/; — кандидаты одного события: runtime видит перекрытие.
    defineAction(actionDef({ id: 'app.semicolon', defaultChords: ['Ctrl+Semicolon'] }));
    defineAction(
      actionDef({
        id: 'comment.semicolon',
        scope: 'comment-field',
        class: undefined,
        defaultChords: ['Ctrl+;'],
      }),
    );
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.semicolon', runSpy().run)] });
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.semicolon', runSpy().run)],
    });
    const releaseSecond = pushKeyContext('comment-field');
    assert.deepEqual(shadowing('app.semicolon'), {
      byContextId: 'comment-field',
      byActionId: 'comment.semicolon',
    });
    releaseSecond();
  });

  it('привязки разных фаз и типов события не затеняют друг друга', () => {
    // Задача 103d39f5: capture-Escape диалога и bubble-Escape поля не
    // конкурируют за одно нажатие — это разные фазы, а не затенение.
    defineAction(actionDef({ id: 'app.close', defaultChords: ['Escape'], phase: 'capture' }));
    defineAction(
      actionDef({
        id: 'comment.cancel',
        scope: 'comment-field',
        class: undefined,
        defaultChords: ['Escape'],
      }),
    );
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.close', runSpy().run)] });
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.cancel', runSpy().run)],
    });
    pushKeyContext('comment-field');

    assert.equal(shadowing('app.close'), null, 'bubble-привязка поля не перекрывает capture');
    assert.equal(shadowing('comment.cancel'), null, 'capture-привязка не перекрывает bubble');
  });

  it('действие без сочетаний не имеет затенения', () => {
    defineAction(actionDef({ id: 'app.silent', defaultChords: ['Ctrl+S'] }));
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.silent', runSpy().run)] });
    setKeymapOverrides({ 'app.silent': null });
    assert.equal(shadowing('app.silent'), null);
  });
});

/* ------------------------------------------------------------------ *
 * Программный вызов действия.
 * ------------------------------------------------------------------ */

describe('runAction', () => {
  function registerPalette(): {
    run: KeyCommandHandler;
    calls: () => number;
    events: KeyboardEvent[];
  } {
    defineAction(actionDef({ id: 'app.palette', defaultChords: ['Ctrl+F1'] }));
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.palette', handler.run)],
    });
    return handler;
  }

  it('исполняет глобальное действие по id тем же обработчиком', () => {
    const handler = registerPalette();
    assert.equal(runAction('app.palette'), true);
    assert.equal(handler.calls(), 1);
    const event = handler.events[0];
    assert.ok(event !== undefined, 'обработчик получил событие');
    assert.ok(event?.target === null, 'цель — активный элемент (его нет)');
  });

  it('навигационное действие исполняется при фокусе в поле ввода', () => {
    const handler = registerPalette();
    doc.activeElement = new ShimElement('INPUT');
    assert.equal(runAction('app.palette'), true);
    assert.equal(handler.calls(), 1);
    assert.ok(handler.events[0]?.target === doc.activeElement, 'цель события — активный элемент');
  });

  it('текстовое действие из поля — no-op с сообщением, не тихий', () => {
    defineAction(actionDef({ id: 'app.copy', class: 'text', defaultChords: ['Ctrl+C'] }));
    const handler = runSpy();
    defineKeyContext({ id: GLOBAL_CONTEXT_ID, bindings: [binding('app.copy', handler.run)] });
    const status = { textContent: '', title: '' };
    mountStatusMessage(status);
    doc.activeElement = new ShimElement('INPUT');

    assert.equal(runAction('app.copy'), false);
    assert.equal(handler.calls(), 0);
    assert.equal(status.textContent, t('keymap.actionUnavailableInField'));
  });

  it('не исполняет недоступное действие и неизвестный id', () => {
    defineAction(
      actionDef({ id: 'app.sometimes', defaultChords: ['Ctrl+F1'], enabled: () => false }),
    );
    const handler = runSpy();
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [binding('app.sometimes', handler.run)],
    });
    assert.equal(runAction('app.sometimes'), false);
    assert.equal(handler.calls(), 0);
    assert.equal(runAction('app.unknown'), false);
  });

  it('соблюдает порядок «закрыть диалог → исполнить» (критерий К7)', () => {
    const handler = registerPalette();
    defineAction(actionDef({ id: 'dialog.close', scope: 'dialog', class: undefined }));
    defineKeyContext({ id: 'dialog', bindings: [binding('dialog.close', runSpy().run)] });
    setGlobalBlockPredicate(() => true);
    const release = pushKeyContext('dialog');
    assert.equal(runAction('app.palette'), false, 'пока диалог открыт, действие не исполняется');
    assert.equal(handler.calls(), 0);

    // Палитра закрывает диалог и снимает модальность ДО вызова действия.
    release();
    setGlobalBlockPredicate(() => false);
    assert.equal(runAction('app.palette'), true);
    assert.equal(handler.calls(), 1);
  });

  it('действие неактивного контекста не исполняется', () => {
    defineAction(actionDef({ id: 'comment.bold', scope: 'comment-field', class: undefined }));
    const handler = runSpy();
    defineKeyContext({
      id: 'comment-field',
      bindings: [binding('comment.bold', handler.run)],
    });
    assert.equal(runAction('comment.bold'), false, 'контекст не активен');
    assert.equal(handler.calls(), 0);

    const release = pushKeyContext('comment-field');
    assert.equal(runAction('comment.bold'), true);
    assert.equal(handler.calls(), 1);
    release();
  });
});
