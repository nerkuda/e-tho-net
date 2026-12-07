/**
 * Жесты выхода из правки markdown-редактора (задача 631bf35d, круг 1;
 * замечание верификатора к API).
 *
 * Контракт `mdEditorGestureKeymap`:
 *  - предикатов нет — две прежние статические привязки `Escape`/`Mod-Enter`
 *    (вложенные редакторы блоков и любой вызов без колбэков);
 *  - переданы оба предиката — одна `any`-привязка, литеральных сочетаний нет:
 *    жест разбирается на каждом нажатии (переопределение доходит до поля);
 *  - передан ТОЛЬКО один предикат — второй жест остаётся статической
 *    привязкой (API не теряет жест молча).
 */

import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { EditorState, type Extension } from '@codemirror/state';
import { keymap, runScopeHandlers, type EditorView, type KeyBinding } from '@codemirror/view';

import { commentEventMatches } from '../src/renderer/editor/comment-commands.js';
import { mdEditorGestureKeymap } from '../src/renderer/editor/md-editor.js';
import { keymapInternals, setKeymapOverrides } from '../src/renderer/lib/keymap.js';

interface FakeKeyEvent {
  key: string;
  code: string;
  keyCode: number;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: unknown;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: false,
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

const ESCAPE = { key: 'Escape', code: 'Escape', keyCode: 27 } as const;
const COMMIT = { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true } as const;

/** Привязки переданных расширений (фасет `keymap`). */
function keyBindings(extensions: Extension | readonly Extension[]): KeyBinding[] {
  const state = EditorState.create({ extensions });
  return state.facet(keymap).reduce<KeyBinding[]>((all, group) => all.concat(group), []);
}

/** Вид-заглушка для запуска обработчиков сочетаний: нужен только `state`. */
function fakeView(extensions: Extension | readonly Extension[]): EditorView {
  return { state: EditorState.create({ extensions }) } as unknown as EditorView;
}

beforeEach(() => {
  keymapInternals.reset();
});

afterEach(() => {
  setKeymapOverrides({});
  keymapInternals.reset();
});

describe('mdEditorGestureKeymap: состав привязок', () => {
  it('без предикатов — прежние статические Escape и Mod-Enter', () => {
    const bindings = keyBindings([mdEditorGestureKeymap({})]);
    assert.deepEqual(
      bindings.map((binding) => binding.key),
      ['Escape', 'Mod-Enter'],
      'статические жесты вложенных редакторов блоков на месте',
    );
    assert.equal(
      bindings.filter((binding) => binding.any !== undefined).length,
      0,
      'без предикатов any-привязки нет',
    );
  });

  it('оба предиката — одна any-привязка без литеральных сочетаний', () => {
    const bindings = keyBindings([
      mdEditorGestureKeymap({
        isCancelChord: () => true,
        isCommitChord: () => true,
      }),
    ]);
    assert.equal(bindings.length, 1, 'ровно одна привязка');
    assert.equal(bindings[0]?.any !== undefined, true, 'жесты разбираются предикатами');
    assert.equal(bindings[0]?.key, undefined, 'литерального сочетания нет');
  });

  it('только предикат сохранения — Escape остаётся статическим', () => {
    const bindings = keyBindings([mdEditorGestureKeymap({ isCommitChord: () => true })]);
    assert.deepEqual(
      bindings.map((binding) => binding.key),
      ['Escape', undefined],
      'Escape статический, сохранение — предикатом',
    );
  });

  it('только предикат отмены — Mod-Enter остаётся статическим', () => {
    const bindings = keyBindings([mdEditorGestureKeymap({ isCancelChord: () => true })]);
    assert.deepEqual(
      bindings.map((binding) => binding.key),
      ['Mod-Enter', undefined],
      'Mod-Enter статический, отмена — предикатом',
    );
  });
});

describe('mdEditorGestureKeymap: симметрия независимых предикатов', () => {
  it('передан только предикат отмены — Ctrl+Enter по-прежнему сохраняет', () => {
    let commits = 0;
    const extensions = [
      mdEditorGestureKeymap({
        isCancelChord: (event) => event.key === 'Escape',
        onCommit: () => {
          commits += 1;
        },
      }),
    ];
    const view = fakeView(extensions);
    assert.equal(runScopeHandlers(view, keyEvent(COMMIT), 'editor'), true, 'Ctrl+Enter обработан');
    assert.equal(commits, 1, 'статический Mod-Enter не потерян');
  });

  it('передан только предикат сохранения — Escape по-прежнему отменяет', () => {
    let cancels = 0;
    const extensions = [
      mdEditorGestureKeymap({
        isCommitChord: (event) => event.key === 'Enter' && event.ctrlKey,
        onEscape: () => {
          cancels += 1;
        },
      }),
    ];
    const view = fakeView(extensions);
    assert.equal(runScopeHandlers(view, keyEvent(ESCAPE), 'editor'), true, 'Escape обработан');
    assert.equal(cancels, 1, 'статический Escape не потерян');
  });
});

describe('mdEditorGestureKeymap: переопределения через предикаты реестра (8c504e1c)', () => {
  /** Жесты, привязанные к действующим сочетаниям реестра, как в поле. */
  function registryGestures(counters: { commits: number; cancels: number }): Extension[] {
    return [
      mdEditorGestureKeymap({
        isCancelChord: (event) => commentEventMatches('comment.cancel', event),
        isCommitChord: (event) => commentEventMatches('comment.save', event),
        onCommit: () => {
          counters.commits += 1;
        },
        onEscape: () => {
          counters.cancels += 1;
        },
      }),
    ];
  }

  it('переопределение comment.save: старое сочетание не сохраняет, новое — сохраняет', () => {
    const counters = { commits: 0, cancels: 0 };
    const view = fakeView(registryGestures(counters));
    setKeymapOverrides({ 'comment.save': 'Ctrl+Alt+Enter' });
    assert.equal(runScopeHandlers(view, keyEvent(COMMIT), 'editor'), false, 'старое молчит');
    assert.equal(counters.commits, 0, 'умолчание больше не сохраняет');
    assert.equal(
      runScopeHandlers(view, keyEvent({ ...COMMIT, altKey: true }), 'editor'),
      true,
      'новое сочетание принято',
    );
    assert.equal(counters.commits, 1, 'новое сочетание сохраняет');
  });

  it('переопределение comment.cancel: старое сочетание не отменяет, новое — отменяет', () => {
    const counters = { commits: 0, cancels: 0 };
    const view = fakeView(registryGestures(counters));
    setKeymapOverrides({ 'comment.cancel': 'Ctrl+Alt+Escape' });
    assert.equal(runScopeHandlers(view, keyEvent(ESCAPE), 'editor'), false, 'старый Esc молчит');
    assert.equal(counters.cancels, 0, 'умолчание больше не отменяет');
    assert.equal(
      runScopeHandlers(view, keyEvent({ ...ESCAPE, ctrlKey: true, altKey: true }), 'editor'),
      true,
      'новое сочетание принято',
    );
    assert.equal(counters.cancels, 1, 'новое сочетание отменяет');
  });
});
