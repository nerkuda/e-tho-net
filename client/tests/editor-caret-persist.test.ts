/**
 * Персист каретки редактора в L4 `ui_state` (ТП 5, требование `2699cf7a`,
 * задача `9f500b76`).
 *
 * Проверяется адаптер `editor/caret-persist.ts`, а не сеть: чтение позиции
 * синхронное (его зовёт `current-element.restoreCaret` при F6), запись — один
 * блоб с отложенным сохранением. Мост `ui_state` подставляется через `window.etn`
 * (живой Proxy `lib/etn.ts`), как в остальных тестах клиента.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { UI_STATE_KEY } from '@etn/shared';

import { createEditorCaretPersist } from '../src/renderer/editor/caret-persist.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Сохранённые записи `setState`: ключ и JSON-блоб. */
const writes: Array<{ key: string; value: string }> = [];
/** Что вернёт `getState` при загрузке (сырой блоб). */
let stored: string | null = null;
/** Прочитанные при загрузке ключи (запросов ровно столько, сколько нужно). */
let reads = 0;

function installBridge(): void {
  writes.length = 0;
  reads = 0;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win.etn = {
    ui: {
      getState: async (_networkId: string, key: string): Promise<string | null> => {
        assert.equal(key, UI_STATE_KEY.EDITOR_CARET_POSITIONS);
        reads += 1;
        return stored;
      },
      setState: async (_networkId: string, key: string, value: string): Promise<void> => {
        writes.push({ key, value });
        stored = value;
      },
    },
  };
}

/** Дать отложенной записи сработать (задержка адаптера — 300 мс). */
async function flushWrites(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 350));
}

beforeEach(() => {
  stored = null;
  installBridge();
});

describe('персист каретки редактора (L4 ui_state, L4+tab)', () => {
  it('до загрузки позиций нет, после — читаются по ключу контейнера с суффиксом вкладки', async () => {
    stored = JSON.stringify({
      'workspace.editor.tasks: tab-a': 'task-2',
      'workspace.editor.tasks: tab-b': 'task-7',
    });
    const caret = createEditorCaretPersist('net-1');
    assert.equal(caret.persist.read('workspace.editor.tasks: tab-a'), null, 'память пуста до load');

    caret.load();
    await new Promise((resolve) => setTimeout(resolve, 5));

    assert.equal(caret.persist.read('workspace.editor.tasks: tab-a'), 'task-2');
    assert.equal(caret.persist.read('workspace.editor.tasks: tab-b'), 'task-7');
    assert.equal(caret.persist.read('workspace.editor.tasks: tab-c'), null, 'чужой вкладки нет');
    assert.equal(reads, 1, 'блоб читается один раз');
  });

  it('запись позиции сохраняется отложенно одним JSON-блобом', async () => {
    const caret = createEditorCaretPersist('net-1');
    caret.persist.write('workspace.editor.tasks: tab-a', 'task-3');
    await flushWrites();

    assert.equal(writes.length, 1, 'одна запись на пачку изменений');
    assert.equal(writes[0]!.key, UI_STATE_KEY.EDITOR_CARET_POSITIONS);
    assert.deepEqual(JSON.parse(writes[0]!.value), {
      'workspace.editor.tasks: tab-a': 'task-3',
    });
  });

  it('позиция, записанная до прихода блоба, не перетирается загрузкой', async () => {
    stored = JSON.stringify({ 'workspace.editor.tasks: tab-a': 'stale' });
    const caret = createEditorCaretPersist('net-1');
    caret.persist.write('workspace.editor.tasks: tab-a', 'fresh');
    caret.load();
    await new Promise((resolve) => setTimeout(resolve, 5));

    assert.equal(caret.persist.read('workspace.editor.tasks: tab-a'), 'fresh');
    await flushWrites();
  });

  it('снятая позиция (`null`) удаляется из блоба', async () => {
    const caret = createEditorCaretPersist('net-1');
    caret.persist.write('workspace.editor.tasks: tab-a', 'task-1');
    await flushWrites();
    caret.persist.write('workspace.editor.tasks: tab-a', null);
    await flushWrites();

    assert.equal(caret.persist.read('workspace.editor.tasks: tab-a'), null);
    assert.deepEqual(JSON.parse(writes[writes.length - 1]!.value), {});
  });

  it('битый блоб не ломает вход: позиций нет, каретка встанет по правилу панели', async () => {
    stored = '{not json';
    const caret = createEditorCaretPersist('net-1');
    caret.load();
    await new Promise((resolve) => setTimeout(resolve, 5));

    assert.equal(caret.persist.read('workspace.editor.tasks: tab-a'), null);
  });
});
