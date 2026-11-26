/**
 * Расширенный диспетчер сочетаний (задача acb882ac, требование e965c36e):
 * привязка исполняется по типу события (`keydown`/`keyup`) и фазе перехвата
 * (`capture`/`bubble`), а нажатие одной модификаторной клавиши выражается
 * gesture-привязкой (`chord: 'Ctrl'`, требование 79c56a46).
 *
 * Проверяются контракты механизма, а не потребители (перевод mechanism-слушателей
 * белого списка — задача 103d39f5):
 *  - capture-привязка обгоняет bubble-контекст и не исполняется повторно;
 *  - погашенное событие не даёт сработать нижележащим привязкам;
 *  - keyup-привязка молчит на keydown и срабатывает на отпускании;
 *  - модификатор-онли жест исполняется, автоповтор его не дублирует;
 *  - метаданные `event`/`phase`/`gesture` читаются из реестра действий;
 *  - модификатор-онли сочетание нельзя назначить (`chordFromEvent`,
 *    `normalizeChord`).
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import {
  actionRegistryInternals,
  defineActions,
  type ActionDef,
} from '../src/renderer/lib/action-registry.js';
import {
  GLOBAL_CONTEXT_ID,
  binding,
  chordFromEvent,
  defineKeyContext,
  dispatchKeyEvent,
  installKeymap,
  keymapInternals,
  normalizeChord,
  pushKeyContext,
  pushKeyOverlay,
  type KeyBindingDef,
} from '../src/renderer/lib/keymap.js';

/** Минимальное событие клавиатуры: `preventDefault` фиксируется флагом. */
interface FakeKeyEvent {
  type: string;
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
    type: init.type ?? 'keydown',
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

/** Привязка со счётчиком вызовов (литеральная форма переходного периода). */
function counted(
  init: Pick<
    Extract<KeyBindingDef, { chord: string }>,
    'command' | 'chord' | 'event' | 'phase' | 'gesture'
  >,
  calls: string[],
): KeyBindingDef {
  return {
    ...init,
    run: () => {
      calls.push(init.command);
      return true;
    },
  };
}

beforeEach(() => {
  keymapInternals.reset();
  actionRegistryInternals.reset();
});

describe('lib/keymap: фаза перехвата', () => {
  it('capture-привязка обгоняет bubble-контекст и не исполняется повторно', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: 'bubble-context',
      bindings: [counted({ command: 'bubble.action', chord: 'Ctrl+B' }, calls)],
    });
    defineKeyContext({
      id: 'capture-context',
      bindings: [counted({ command: 'capture.action', chord: 'Ctrl+B', phase: 'capture' }, calls)],
    });
    pushKeyContext('bubble-context');
    pushKeyContext('capture-context');

    const event = keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true });
    assert.equal(
      dispatchKeyEvent(event as unknown as KeyboardEvent, 'capture'),
      true,
      'capture-фаза исполняет capture-привязку',
    );
    assert.deepEqual(calls, ['capture.action'], 'bubble-привязка в capture-фазе молчит');
    assert.equal(event.defaultPrevented, true, 'обработанное событие помечено');

    assert.equal(
      dispatchKeyEvent(event as unknown as KeyboardEvent, 'bubble'),
      false,
      'погашенное событие до bubble-привязки не доходит',
    );
    assert.deepEqual(calls, ['capture.action'], 'capture-привязка не исполнена дважды');
  });

  it('bubble-привязка исполняется в своей фазе, а capture-привязка — нет', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        counted({ command: 'bubble.action', chord: 'Ctrl+B' }, calls),
        counted({ command: 'capture.action', chord: 'Ctrl+B', phase: 'capture' }, calls),
      ],
    });

    assert.equal(
      dispatchKeyEvent(
        keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }) as unknown as KeyboardEvent,
      ),
      true,
      'фаза по умолчанию — bubble',
    );
    assert.deepEqual(calls, ['bubble.action'], 'capture-привязка чужую фазу не перехватывает');
  });

  it('installKeymap передаёт фазу слушателя в диспетчер', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [counted({ command: 'capture.action', chord: 'Ctrl+B', phase: 'capture' }, calls)],
    });
    const listeners: Array<{ type: string; capture: boolean; listener: (event: unknown) => void }> =
      [];
    installKeymap({
      addEventListener: (type: string, listener: (event: unknown) => void, options?: boolean) => {
        listeners.push({ type, capture: options === true, listener });
      },
      removeEventListener: () => undefined,
    } as unknown as EventTarget);
    const capture = listeners.find((entry) => entry.type === 'keydown' && entry.capture);
    const bubble = listeners.find((entry) => entry.type === 'keydown' && !entry.capture);
    assert.ok(capture !== undefined && bubble !== undefined, 'обе фазы keydown зарегистрированы');
    capture.listener(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
    assert.deepEqual(calls, ['capture.action'], 'capture-слушатель исполняет capture-привязку');
    bubble.listener(keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }));
    assert.deepEqual(calls, ['capture.action'], 'bubble-слушатель capture-привязку не трогает');
  });

  it('погашенное событие не исполняет нижележащую привязку', () => {
    let handled = 0;
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        {
          command: 'bubble.action',
          chord: 'Ctrl+B',
          run: () => {
            handled += 1;
            return true;
          },
        },
      ],
    });
    const event = keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true, defaultPrevented: true });
    assert.equal(dispatchKeyEvent(event as unknown as KeyboardEvent), false);
    assert.equal(handled, 0, 'defaultPrevented уважается в каждой фазе');
  });
});

describe('lib/keymap: keyup-привязки', () => {
  it('keyup-привязка срабатывает на отпускании и молчит на нажатии', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        counted({ command: 'zoom.hide', chord: 'Ctrl', gesture: true, event: 'keyup' }, calls),
      ],
    });

    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
        }) as unknown as KeyboardEvent,
      ),
      false,
      'keydown не исполняет keyup-привязку',
    );
    assert.deepEqual(calls, []);
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          type: 'keyup',
          key: 'Control',
          code: 'ControlLeft',
        }) as unknown as KeyboardEvent,
      ),
      true,
      'отпускание Ctrl исполняет парную keyup-привязку',
    );
    assert.deepEqual(calls, ['zoom.hide']);
  });

  it('автоповтор keydown не исполняет keyup-привязку', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        counted({ command: 'zoom.hide', chord: 'Ctrl', gesture: true, event: 'keyup' }, calls),
      ],
    });
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
          repeat: true,
        }) as unknown as KeyboardEvent,
      ),
      false,
    );
    assert.deepEqual(calls, []);
  });

  it('keyup не разрешает слой Escape: слои закрываются нажатием', () => {
    let closed = 0;
    pushKeyOverlay({
      id: 'test-overlay',
      onEscape: () => {
        closed += 1;
      },
    });
    assert.equal(
      dispatchKeyEvent(
        keyEvent({ type: 'keyup', key: 'Escape', code: 'Escape' }) as unknown as KeyboardEvent,
      ),
      false,
    );
    assert.equal(closed, 0, 'отпускание Escape не закрывает слой');
    assert.equal(
      dispatchKeyEvent(keyEvent({ key: 'Escape', code: 'Escape' }) as unknown as KeyboardEvent),
      true,
    );
    assert.equal(closed, 1, 'нажатие Escape закрывает верхний слой');
  });
});

describe('lib/keymap: модификатор-онли жест', () => {
  it('нажатие Ctrl исполняет жест, автоповтор его не перезапускает', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [counted({ command: 'zoom.show', chord: 'Ctrl', gesture: true }, calls)],
    });

    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
        }) as unknown as KeyboardEvent,
      ),
      true,
      'нажатие одной модификаторной клавиши исполняет жест',
    );
    assert.deepEqual(calls, ['zoom.show']);
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
          repeat: true,
        }) as unknown as KeyboardEvent,
      ),
      false,
      'автоповтор удержанного Ctrl жест не перезапускает',
    );
    assert.deepEqual(calls, ['zoom.show'], 'жест исполнен ровно один раз');
  });

  it('без признака gesture модификатор-онли событие привязку не исполняет', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [counted({ command: 'plain.action', chord: 'Ctrl' }, calls)],
    });
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
        }) as unknown as KeyboardEvent,
      ),
      false,
    );
    assert.deepEqual(calls, []);
  });

  it('отпускание Ctrl при зажатом Shift остаётся жестом Ctrl', () => {
    const calls: string[] = [];
    defineKeyContext({
      id: GLOBAL_CONTEXT_ID,
      bindings: [
        counted({ command: 'zoom.show', chord: 'Ctrl', gesture: true }, calls),
        counted({ command: 'zoom.hide', chord: 'Ctrl', gesture: true, event: 'keyup' }, calls),
      ],
    });
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
          shiftKey: true,
        }) as unknown as KeyboardEvent,
      ),
      true,
      'Ctrl при зажатом Shift показывает лупу',
    );
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          type: 'keyup',
          key: 'Control',
          code: 'ControlLeft',
          shiftKey: true,
        }) as unknown as KeyboardEvent,
      ),
      true,
      'отпускание Ctrl при зажатом Shift скрывает лупу',
    );
    assert.deepEqual(calls, ['zoom.show', 'zoom.hide']);
  });

  it('модификатор-онли сочетание не назначается пользователем', () => {
    assert.equal(normalizeChord('Ctrl'), null, 'ввод «Ctrl» не даёт сочетания');
    assert.equal(
      chordFromEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
        }) as unknown as KeyboardEvent,
      ),
      null,
      'перехват Ctrl-нажатия в диалоге настройки невозможен',
    );
    assert.equal(
      chordFromEvent(
        keyEvent({ type: 'keyup', key: 'Shift', code: 'ShiftLeft' }) as unknown as KeyboardEvent,
      ),
      null,
    );
  });
});

describe('lib/keymap: метаданные записи реестра', () => {
  const ACTIONS: readonly ActionDef[] = [
    {
      id: 'test.captureAction',
      titleKey: 'action.test.capture',
      scopeTitleKey: 'action.scope.test',
      scope: 'test-capture',
      defaultChords: ['Ctrl+B'],
      phase: 'capture',
    },
    {
      id: 'test.releaseGesture',
      titleKey: 'action.test.release',
      scopeTitleKey: 'action.scope.test',
      scope: 'test-release',
      defaultChords: ['Ctrl'],
      gesture: true,
      event: 'keyup',
    },
  ];

  it('фаза привязки берётся из записи действия', () => {
    const calls: string[] = [];
    defineActions(ACTIONS);
    defineKeyContext({
      id: 'test-capture',
      bindings: [
        binding('test.captureAction', () => {
          calls.push('capture');
          return true;
        }),
      ],
    });
    pushKeyContext('test-capture');

    assert.equal(
      dispatchKeyEvent(
        keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }) as unknown as KeyboardEvent,
      ),
      false,
      'в bubble-фазе capture-действие реестра молчит',
    );
    assert.equal(
      dispatchKeyEvent(
        keyEvent({ key: 'b', code: 'KeyB', ctrlKey: true }) as unknown as KeyboardEvent,
        'capture',
      ),
      true,
    );
    assert.deepEqual(calls, ['capture']);
  });

  it('тип события и признак жеста берутся из записи действия', () => {
    const calls: string[] = [];
    defineActions(ACTIONS);
    defineKeyContext({
      id: 'test-release',
      bindings: [
        binding('test.releaseGesture', () => {
          calls.push('release');
          return true;
        }),
      ],
    });
    pushKeyContext('test-release');

    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          key: 'Control',
          code: 'ControlLeft',
          ctrlKey: true,
        }) as unknown as KeyboardEvent,
      ),
      false,
      'keydown не исполняет keyup-действие',
    );
    assert.equal(
      dispatchKeyEvent(
        keyEvent({
          type: 'keyup',
          key: 'Control',
          code: 'ControlLeft',
        }) as unknown as KeyboardEvent,
      ),
      true,
    );
    assert.deepEqual(calls, ['release']);
  });
});
