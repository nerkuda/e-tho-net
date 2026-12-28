/**
 * Редактируемые даты вкладки «Метаданные» (волна 24б, ошибка a1b2ea26,
 * требование 233d7c63).
 *
 * Проверяет:
 *  - чистые помощники `toDatetimeLocalValue` / `fromDatetimeLocalValue`
 *    (локальное время до секунд, переполнение даты, пустое значение);
 *  - блок по умолчанию (диалоги типов/свойств) остаётся только для чтения;
 *  - с `editableDates`/`onSaveDate` двойной клик открывает поле фасада
 *    `fieldInput({ type: 'datetime-local', step: 1 })` с текущей датой;
 *  - blur и Enter сохраняют выбранную дату через `onSaveDate` (ISO), Escape
 *    отменяет; пустое значение и совпадение с текущим — выход без записи;
 *  - будущее и «дата изменения раньше даты создания» отклоняются до сервера;
 *  - отказ сервера возвращает фактическую дату;
 *  - live-обновление `update()` во время правки не затирает поле и
 *    обновляет другую ячейку;
 *  - у несохранённой сущности (`id === null`) правка не открывается;
 *  - `dispose()` снимает контекст клавиатуры правки.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

class ShimCustomEvent {
  readonly type: string;
  readonly detail: unknown;
  readonly bubbles: boolean;
  constructor(type: string, init: { detail?: unknown; bubbles?: boolean } = {}) {
    this.type = type;
    this.detail = init.detail;
    this.bubbles = init.bubbles === true;
  }
}

function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  const body = new ShimElement('body');
  const doc: any = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body,
    head: new ShimElement('head'),
    activeElement: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  (globalThis as any).document = doc;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  // Таймеры тостов не держим: задержка 4с удлиняла бы прогон.
  win.setTimeout = () => 0;
  win.clearTimeout = () => undefined;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.document = doc;
  (doc as Record<string, unknown>).defaultView = win;
  (ShimElement.prototype as any).ownerDocument = doc;
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  (globalThis as any).etn = {
    admin: { listUsers: async () => [] },
    networks: { listMembers: async () => [] },
  };
}

type MetadataModule = typeof import('../src/renderer/lib/metadata.js');
type KeymapModule = typeof import('../src/renderer/lib/keymap.js');

let meta: MetadataModule;
let keymap: KeymapModule;

/** Локальные моменты — ожидания по локальному же формату не зависят от TZ машины. */
const CREATED_MS = new Date(2026, 4, 15, 10, 20, 30).getTime();
const UPDATED_MS = new Date(2026, 4, 16, 11, 21, 31).getTime();

function fields(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    createdAtMs: CREATED_MS,
    createdBy: 'u1',
    updatedAtMs: UPDATED_MS,
    updatedBy: 'u2',
    ...overrides,
  } as {
    id: string | null;
    createdAtMs: number | string | null;
    createdBy: string | null;
    updatedAtMs: number | string | null;
    updatedBy: string | null;
  };
}

interface DateCells {
  created: ShimElement;
  updated: ShimElement;
}

/** Ячейки дат в порядке сетки: автор, дата создания, редактор, дата изменения. */
function dateCells(root: HTMLElement): DateCells {
  const values = (root as unknown as ShimElement).querySelectorAll('.metadata-field-value');
  assert.equal(values.length, 4, 'в блоке четыре значения полей');
  return { created: values[1]!, updated: values[3]! };
}

function keyEvent(key: string, target: unknown): KeyboardEvent {
  return {
    key,
    code: key,
    type: 'keydown',
    target,
    repeat: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault(): void {
      (this as { defaultPrevented: boolean }).defaultPrevented = true;
    },
  } as unknown as KeyboardEvent;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

before(async () => {
  shimDom();
  meta = await import('../src/renderer/lib/metadata.js');
  keymap = await import('../src/renderer/lib/keymap.js');
});

describe('хелперы datetime-local (волна 24б)', () => {
  it('toDatetimeLocalValue: локальное время до секунд, пустое — пустая строка', () => {
    assert.equal(meta.toDatetimeLocalValue(CREATED_MS), '2026-05-15T10:20:30');
    assert.equal(meta.toDatetimeLocalValue(new Date(CREATED_MS).toISOString()), '2026-05-15T10:20:30');
    assert.equal(meta.toDatetimeLocalValue(String(CREATED_MS)), '2026-05-15T10:20:30');
    assert.equal(meta.toDatetimeLocalValue(null), '');
    assert.equal(meta.toDatetimeLocalValue(''), '');
    assert.equal(meta.toDatetimeLocalValue('мусор'), '');
  });

  it('fromDatetimeLocalValue: обратное чтение, секунды необязательны, мусор — null', () => {
    assert.equal(meta.fromDatetimeLocalValue('2026-05-15T10:20:30'), CREATED_MS);
    assert.equal(
      meta.fromDatetimeLocalValue('2026-05-15T10:20'),
      new Date(2026, 4, 15, 10, 20, 0).getTime(),
    );
    assert.equal(meta.fromDatetimeLocalValue(''), null);
    assert.equal(meta.fromDatetimeLocalValue('не дата'), null);
    // Переполнение календаря (31 февраля) — не 3 марта, а null.
    assert.equal(meta.fromDatetimeLocalValue('2026-02-31T00:00:00'), null);
    assert.equal(meta.fromDatetimeLocalValue('2026-13-01T00:00:00'), null);
  });
});

describe('редактирование дат в блоке «Метаданные» (волна 24б)', () => {
  it('без опций блок только для чтения: двойной клик не открывает поле', () => {
    const handle = meta.createMetadataBlock(fields());
    const { created, updated } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    updated.dispatchEvent({ type: 'dblclick' });
    assert.equal(created.querySelector('input'), null, 'поле создания не открылось');
    assert.equal(updated.querySelector('input'), null, 'поле изменения не открылось');
    assert.ok(!created.classList.contains('metadata-field-value--editable'), 'метка правки не ставится');
    handle.dispose();
  });

  it('двойной клик открывает fieldInput datetime-local шаг 1 с текущей датой', () => {
    keymap.keymapInternals.reset();
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async () => true,
    });
    const { created } = dateCells(handle.root);
    assert.ok(created.classList.contains('metadata-field-value--editable'), 'ячейка помечена редактируемой');
    created.dispatchEvent({ type: 'dblclick' });
    const input = created.querySelector('input');
    assert.ok(input !== null, 'поле ввода открылось');
    assert.equal(input.type, 'datetime-local');
    assert.equal(input.step, '1');
    assert.equal(input.value, meta.toDatetimeLocalValue(CREATED_MS));
    assert.ok(input.className.includes('ui-input'), 'контрол собран фасадом fieldInput');
    assert.equal(keymap.keyContextStack().length, 1, 'контекст клавиатуры правки поднят');
    handle.dispose();
    assert.equal(keymap.keyContextStack().length, 0, 'dispose снял контекст клавиатуры');
  });

  it('blur сохраняет выбранную дату через onSaveDate и показывает её', async () => {
    keymap.keymapInternals.reset();
    const calls: Array<[string, string]> = [];
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async (field, iso) => {
        calls.push([field, iso]);
        return true;
      },
    });
    const { created } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    const input = created.querySelector('input')!;
    const nextMs = new Date(2025, 0, 2, 3, 4, 5).getTime();
    input.value = meta.toDatetimeLocalValue(nextMs);
    input.blur();
    await settle();
    assert.deepEqual(calls, [['created_at', new Date(nextMs).toISOString()]]);
    assert.equal(created.querySelector('input'), null, 'поле закрыто');
    assert.equal(created.textContent, meta.formatDateTime(nextMs), 'показана выбранная дата');
    assert.equal(keymap.keyContextStack().length, 0, 'контекст снят');
    handle.dispose();
  });

  it('Enter сохраняет через контекст клавиатуры, Escape отменяет без записи', async () => {
    keymap.keymapInternals.reset();
    const calls: Array<[string, string]> = [];
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async (field, iso) => {
        calls.push([field, iso]);
        return true;
      },
    });
    const { created, updated } = dateCells(handle.root);
    // Escape: изменение сбрасывается, надпись возвращается.
    created.dispatchEvent({ type: 'dblclick' });
    const createdInput = created.querySelector('input')!;
    createdInput.value = meta.toDatetimeLocalValue(new Date(2025, 5, 1, 0, 0, 0).getTime());
    assert.equal(
      keymap.dispatchKeyEvent(keyEvent('Escape', createdInput)),
      true,
      'Escape обработан контекстом правки даты',
    );
    await settle();
    assert.equal(calls.length, 0, 'Escape не сохраняет');
    assert.equal(created.querySelector('input'), null, 'поле закрыто');
    assert.equal(created.textContent, meta.formatDateTime(CREATED_MS), 'надпись прежняя');
    // Enter: дата изменения сохраняется.
    updated.dispatchEvent({ type: 'dblclick' });
    const updatedInput = updated.querySelector('input')!;
    const nextMs = new Date(2026, 6, 7, 8, 9, 10).getTime();
    updatedInput.value = meta.toDatetimeLocalValue(nextMs);
    assert.equal(
      keymap.dispatchKeyEvent(keyEvent('Enter', updatedInput)),
      true,
      'Enter обработан контекстом правки даты',
    );
    await settle();
    assert.deepEqual(calls, [['updated_at', new Date(nextMs).toISOString()]]);
    assert.equal(updated.textContent, meta.formatDateTime(nextMs));
    handle.dispose();
  });

  it('будущее и дата изменения раньше создания отклоняются до сервера', async () => {
    keymap.keymapInternals.reset();
    const calls: Array<[string, string]> = [];
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async (field, iso) => {
        calls.push([field, iso]);
        return true;
      },
    });
    const { updated } = dateCells(handle.root);
    updated.dispatchEvent({ type: 'dblclick' });
    const input = updated.querySelector('input')!;
    // Будущее — отказ, поле остаётся открытым.
    input.value = meta.toDatetimeLocalValue(Date.now() + 3_600_000);
    input.blur();
    await settle();
    assert.equal(calls.length, 0, 'будущая дата не ушла на сервер');
    assert.ok(updated.querySelector('input') !== null, 'поле осталось в правке');
    // Дата изменения раньше даты создания — отказ.
    input.value = meta.toDatetimeLocalValue(CREATED_MS - 60_000);
    input.blur();
    await settle();
    assert.equal(calls.length, 0, 'дата изменения раньше создания не ушла на сервер');
    assert.ok(updated.querySelector('input') !== null, 'поле осталось в правке');
    // Корректная дата — сохраняется.
    const goodMs = UPDATED_MS + 5_000;
    input.value = meta.toDatetimeLocalValue(goodMs);
    input.blur();
    await settle();
    assert.deepEqual(calls, [['updated_at', new Date(goodMs).toISOString()]]);
    handle.dispose();
  });

  it('пустое значение и совпадение с текущим — выход без вызова сервера', async () => {
    keymap.keymapInternals.reset();
    let calls = 0;
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async () => {
        calls += 1;
        return true;
      },
    });
    const { created } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    created.querySelector('input')!.blur();
    await settle();
    assert.equal(calls, 0, 'без изменений — без записи');
    assert.equal(created.textContent, meta.formatDateTime(CREATED_MS), 'надпись прежняя');
    created.dispatchEvent({ type: 'dblclick' });
    const input = created.querySelector('input')!;
    input.value = '';
    input.blur();
    await settle();
    assert.equal(calls, 0, 'пустая дата — без записи');
    assert.equal(created.querySelector('input'), null, 'поле закрыто');
    assert.equal(created.textContent, meta.formatDateTime(CREATED_MS));
    handle.dispose();
  });

  it('отказ сервера возвращает фактическую дату', async () => {
    keymap.keymapInternals.reset();
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async () => false,
    });
    const { created } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    const input = created.querySelector('input')!;
    input.value = meta.toDatetimeLocalValue(new Date(2025, 0, 2, 3, 4, 5).getTime());
    input.blur();
    await settle();
    assert.equal(created.querySelector('input'), null, 'поле закрыто');
    assert.equal(
      created.textContent,
      meta.formatDateTime(CREATED_MS),
      'после отказа показана фактическая дата',
    );
    handle.dispose();
  });

  it('live-обновление во время правки не затирает поле и обновляет другую ячейку', async () => {
    keymap.keymapInternals.reset();
    const calls: Array<[string, string]> = [];
    const handle = meta.createMetadataBlock(fields(), {
      editableDates: true,
      onSaveDate: async (field, iso) => {
        calls.push([field, iso]);
        return true;
      },
    });
    const { created, updated } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    const input = created.querySelector('input')!;
    input.value = '2025-07-07T08:09:10';
    const remoteUpdated = UPDATED_MS + 60_000;
    handle.update(fields({ updatedAtMs: remoteUpdated }));
    assert.ok(created.querySelector('input') === input, 'поле правки осталось тем же узлом');
    assert.equal(input.value, '2025-07-07T08:09:10', 'набранное значение не затёрто');
    assert.equal(updated.textContent, meta.formatDateTime(remoteUpdated), 'другая ячейка обновлена');
    // Правка завершается сохранением набранного значения.
    input.blur();
    await settle();
    assert.deepEqual(calls, [
      ['created_at', new Date(2025, 6, 7, 8, 9, 10).toISOString()],
    ]);
    handle.dispose();
  });

  it('у несохранённой сущности (id === null) правка не открывается', () => {
    keymap.keymapInternals.reset();
    const handle = meta.createMetadataBlock(fields({ id: null }), {
      editableDates: true,
      onSaveDate: async () => true,
    });
    const { created } = dateCells(handle.root);
    created.dispatchEvent({ type: 'dblclick' });
    assert.equal(created.querySelector('input'), null, 'поле не открыто');
    assert.equal(keymap.keyContextStack().length, 0, 'контекст не поднят');
    handle.dispose();
  });
});
