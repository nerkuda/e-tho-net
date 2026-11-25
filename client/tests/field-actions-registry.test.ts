/**
 * «Невидимые» обработки полей — записи реестра действий (задача cd8aac0d,
 * версия 0.17.1).
 *
 * Проверяется контракт, ради которого локальные keydown-обработчики полей ушли:
 *  • сохранение/отмена заголовка и синонимов мысли, заголовка публикации и
 *    строки задачи объявлены записями областей реестра (а не литеральными
 *    сочетаниями в полях);
 *  • контекст поля активируется фокусом и снимается уходом фокуса — вне поля
 *    жест молчит;
 *  • `task-row.save` объявлен capture-фазой (обгон keymap CM6), а контекст
 *    строки задачи позволяет исполнить действие программно (палитра).
 *
 * DOM — общий шим `./dom-shim.js`; редактор здесь не монтируется: проверяется
 * механизм привязок, потребители покрыты своими тестами (`task-row-editor`,
 * редактор и карточка публикации).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Минимальные DOM-глобалы для диспетчера контекстов. */
function shimDom(): void {
  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  const doc: Record<string, any> = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body,
    activeElement: null,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
    querySelector: (): null => null,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
}

shimDom();

const {
  PUBLICATION_TITLE_ACTION_SCOPE,
  SYNONYMS_ACTION_SCOPE,
  TASK_ROW_ACTION_SCOPE,
  THOUGHT_TITLE_ACTION_SCOPE,
  actionsForScope,
  getAction,
} = await import('../src/renderer/lib/action-registry.js');
const { bindFieldActionKeys, holdFieldActionContext } =
  await import('../src/renderer/editor/field-keys.js');
const { dispatchKeyEvent, keymapInternals, runAction, setKeymapOverrides } =
  await import('../src/renderer/lib/keymap.js');
const { modifierChordVariants } = await import('../src/renderer/lib/keymap-chords.js');

/** Нажатие клавиши для диспетчера: то, что читают сочетания и обработчики. */
function keyEvent(init: {
  key: string;
  code: string;
  keyCode?: number;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): KeyboardEvent {
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code,
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: init.metaKey ?? false,
    shiftKey: init.shiftKey ?? false,
    altKey: init.altKey ?? false,
    repeat: false,
    target: null,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* событие не путешествует по DOM в тесте */
    },
  };
  return event as unknown as KeyboardEvent;
}

describe('записи реестра «невидимых» обработок полей', () => {
  it('объявляет сохранение и отмену в областях своих полей', () => {
    assert.deepEqual(
      actionsForScope(THOUGHT_TITLE_ACTION_SCOPE).map((action) => action.id),
      ['thought.title.save', 'thought.title.cancel'],
    );
    assert.deepEqual(
      actionsForScope(SYNONYMS_ACTION_SCOPE).map((action) => action.id),
      ['synonyms.save', 'synonyms.cancel'],
    );
    assert.deepEqual(
      actionsForScope(PUBLICATION_TITLE_ACTION_SCOPE).map((action) => action.id),
      ['publication.title.save', 'publication.title.cancel'],
    );
    assert.deepEqual(
      actionsForScope(TASK_ROW_ACTION_SCOPE).map((action) => action.id),
      ['task-row.save', 'task-row.cancel'],
    );
  });

  it('умолчания повторяют прежние жесты полей, у строки задачи — capture-фаза', () => {
    assert.deepEqual(getAction('thought.title.save')?.defaultChords, ['Ctrl+Enter', 'Meta+Enter']);
    assert.deepEqual(getAction('thought.title.cancel')?.defaultChords, ['Escape']);
    // Прежний обработчик сохранял по `event.key === 'Enter'` при ЛЮБЫХ
    // модификаторах: умолчания — все модификатор-варианты (замечание приёмки).
    assert.deepEqual(
      getAction('synonyms.save')?.defaultChords,
      modifierChordVariants('Enter'),
      'Enter сохраняет с любым набором модификаторов, как раньше',
    );
    assert.equal(getAction('synonyms.save')?.defaultChords[0], 'Enter', 'показываемое — Enter');
    assert.deepEqual(getAction('synonyms.cancel')?.defaultChords, ['Escape']);
    assert.deepEqual(getAction('publication.title.save')?.defaultChords, [
      'Ctrl+Enter',
      'Meta+Enter',
    ]);
    assert.deepEqual(getAction('publication.title.cancel')?.defaultChords, ['Escape']);
    assert.deepEqual(getAction('task-row.save')?.defaultChords, ['Ctrl+Enter', 'Meta+Enter']);
    assert.deepEqual(getAction('task-row.cancel')?.defaultChords, ['Escape']);
    assert.equal(getAction('task-row.save')?.phase, 'capture', 'обгон keymap CM6 объявлен');
    assert.equal(getAction('task-row.cancel')?.phase, 'bubble');
  });
});

describe('контекст поля: активен только при фокусе', () => {
  it('фокус включает привязки, уход фокуса их снимает', () => {
    keymapInternals.reset();
    const field = new ShimElement('input') as unknown as HTMLElement;
    const calls: string[] = [];
    const release = bindFieldActionKeys(THOUGHT_TITLE_ACTION_SCOPE, field, [
      {
        actionId: 'thought.title.save',
        run: () => {
          calls.push('save');
          return true;
        },
      },
      {
        actionId: 'thought.title.cancel',
        run: () => {
          calls.push('cancel');
          return true;
        },
      },
    ]);
    try {
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', ctrlKey: true })),
        false,
        'вне фокуса контекст поля не активен',
      );
      (field as any).emit('focus');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', ctrlKey: true })),
        true,
        'Ctrl+Enter в фокусе — жест поля',
      );
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27 })),
        true,
        'Esc в фокусе — отмена правки',
      );
      assert.deepEqual(calls, ['save', 'cancel'], 'сработали записи реестра');
      (field as any).emit('blur');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', ctrlKey: true })),
        false,
        'после ухода фокуса жест молчит',
      );
    } finally {
      release();
    }
  });

  it('synonyms.save сохраняет Enter с любым набором модификаторов (прежнее поведение)', () => {
    keymapInternals.reset();
    const field = new ShimElement('input') as unknown as HTMLElement;
    let saves = 0;
    const release = bindFieldActionKeys(SYNONYMS_ACTION_SCOPE, field, [
      {
        actionId: 'synonyms.save',
        run: () => {
          saves += 1;
          return true;
        },
      },
    ]);
    const presses = [
      {},
      { ctrlKey: true },
      { metaKey: true },
      { altKey: true },
      { shiftKey: true },
      { ctrlKey: true, shiftKey: true },
    ];
    try {
      (field as any).emit('focus');
      for (const mods of presses) {
        assert.equal(
          dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', keyCode: 13, ...mods })),
          true,
          'Enter с модификаторами ' + JSON.stringify(mods) + ' сохраняет синонимы',
        );
      }
      assert.equal(saves, presses.length, 'сработали все модификатор-варианты');
    } finally {
      setKeymapOverrides({});
      release();
    }
  });

  it('поле следует действующему сочетанию записи (переопределение)', () => {
    keymapInternals.reset();
    setKeymapOverrides({ 'synonyms.save': 'Ctrl+Alt+S' });
    const field = new ShimElement('input') as unknown as HTMLElement;
    const calls: string[] = [];
    const release = bindFieldActionKeys(SYNONYMS_ACTION_SCOPE, field, [
      {
        actionId: 'synonyms.save',
        run: () => {
          calls.push('save');
          return true;
        },
      },
    ]);
    try {
      (field as any).emit('focus');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Enter', code: 'Enter', keyCode: 13 })),
        false,
        'вытесненное умолчание молчит',
      );
      assert.equal(
        dispatchKeyEvent(
          keyEvent({ key: 's', code: 'KeyS', keyCode: 83, ctrlKey: true, altKey: true }),
        ),
        true,
        'новое сочетание исполняет запись',
      );
      assert.deepEqual(calls, ['save'], 'исполнено ровно один раз — по действующему сочетанию');
    } finally {
      setKeymapOverrides({});
      release();
    }
  });
});

describe('контекст на время жизни поля (строка задачи)', () => {
  it('runAction исполняет запись через контекст (палитра команд)', () => {
    keymapInternals.reset();
    const calls: string[] = [];
    const release = holdFieldActionContext(TASK_ROW_ACTION_SCOPE, [
      {
        actionId: 'task-row.save',
        run: () => {
          calls.push('save');
          return true;
        },
      },
      {
        actionId: 'task-row.cancel',
        run: () => {
          calls.push('cancel');
          return true;
        },
      },
    ]);
    try {
      assert.equal(runAction('task-row.save'), true, 'действие исполнено по id');
      assert.equal(runAction('task-row.cancel'), true, 'отмена — тоже');
      assert.deepEqual(calls, ['save', 'cancel']);
    } finally {
      release();
    }
    assert.equal(runAction('task-row.save'), false, 'без поля действие недоступно');
  });
});
