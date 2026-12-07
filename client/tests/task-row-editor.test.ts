/**
 * Точечная правка строки задачи **компонентой редактирования комментария**
 * (0.16.1, задача `cfb8cb72`, пункт 1 ТЗ живой приёмки).
 *
 * Проверяется ПОВЕДЕНИЕ ПОЛЯ на настоящем CodeMirror 6 (не подделка): панель
 * получает поле фабрикой, поэтому клавиатурный контракт строки обязан быть
 * проверен здесь, а не через заглушку списка.
 *  • `Ctrl+Enter`/`Cmd+Enter` — ЕДИНОЕ сохранение (и однострочной, и
 *    многострочной строки): жест объявлен записью реестра `task-row.save` и
 *    разрешается keymap CM6 по ДЕЙСТВУЮЩЕМУ сочетанию (задача cd8aac0d), текст
 *    берётся у поля, отказ экрана оставляет правку открытой;
 *  • `Enter` — перевод строки/продолжение списка, а не сохранение;
 *  • `Tab`/`Shift+Tab` — отступ/сдвиг строки (подзадача/повышение), правка НЕ
 *    завершается;
 *  • `Ctrl+Enter` без изменений закрывает правку без записи.
 *
 * DOM — общий шим `./dom-shim.js` плюс глобалы, которые CodeMirror 6 читает сам
 * (`MutationObserver`, `localStorage`, `defaultView`, `document.head`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import { EditorView, runScopeHandlers } from '@codemirror/view';

import { ShimElement } from './dom-shim.js';
import {
  TASK_ROW_ACTION_SCOPE,
  actionsForScope,
  getAction,
} from '../src/renderer/lib/action-registry.js';
import { dispatchKeyEvent, runAction, setKeymapOverrides } from '../src/renderer/lib/keymap.js';

/** Дождаться промисов сохранения (микрозадачи + запись). */
async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Установить DOM-глобалы до импорта модулей рендерера. */
function shimDom(): void {
  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const doc: Record<string, any> = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body,
    adoptedStyleSheets: [],
    activeElement: null,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
    dispatchEvent: (): boolean => true,
    querySelector: (): null => null,
    getSelection: () => null,
    hasFocus: () => false,
    createRange: () => ({
      setStart: (): void => undefined,
      setEnd: (): void => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* no-op */
    }
    disconnect(): void {
      /* no-op */
    }
    takeRecords(): unknown[] {
      return [];
    }
  };
  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (key: string) => ls.get(key) ?? null,
    setItem: (key: string, value: string) => void ls.set(key, value),
    removeItem: (key: string) => void ls.delete(key),
    clear: () => ls.clear(),
    key: (index: number) => [...ls.keys()][index] ?? null,
    get length() {
      return ls.size;
    },
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, any>;
  win.innerWidth = 1200;
  win.innerHeight = 800;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = (): boolean => true;
  win.addEventListener = (): void => undefined;
  win.removeEventListener = (): void => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
  });
  doc.defaultView = win;
  win.document = doc;
  win.getSelection = () => null;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = (): void => undefined;
}

/** Корень CM6 внутри поля правки. */
function viewOf(root: HTMLElement): EditorView {
  const content = root.querySelector<HTMLElement>('.cm-content');
  assert.ok(content, 'поле CM6 смонтировано');
  const view = EditorView.findFromDOM(content);
  assert.ok(view, 'вид CM6 найден по DOM');
  return view;
}

/** Заменить текст поля так же, как печатает пользователь (транзакцией CM6). */
function type(root: HTMLElement, text: string): void {
  const view = viewOf(root);
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
}

/**
 * Нажатие клавиши по контракту поля: `runScopeHandlers` — публичная точка
 * разрешения keymap CM6 (`editor`-scope), без шума DOMObserver.
 */
function press(
  root: HTMLElement,
  key: string,
  keyCode: number,
  mods: Record<string, boolean> = {},
): boolean {
  const view = viewOf(root);
  return runScopeHandlers(
    view,
    {
      key,
      keyCode,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      preventDefault: (): void => undefined,
      stopPropagation: (): void => undefined,
      ...mods,
    } as unknown as KeyboardEvent,
    'editor',
  );
}

/**
 * Ctrl/Cmd+Enter через keymap CM6: жест-сохранение строки сверяется с
 * действующим сочетанием записи `task-row.save` (задача cd8aac0d).
 */
function pressCommit(root: HTMLElement, meta = false): boolean {
  return press(root, 'Enter', 13, meta ? { metaKey: true } : { ctrlKey: true });
}

/** Нажатие для ОБЩЕГО диспетчера сочетаний (оконный путь, не keymap CM6). */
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

const { createTaskRowEditor } = await import('../src/renderer/editor/task-row-editor.js');

/** Дескриптор поля правки с журналом сохранений и закрытий. */
interface Field {
  root: HTMLElement;
  saved: string[];
  closed: number;
  dispose(): void;
}

/** Открыть правку строки с заданным исходным markdown и исходом сохранения. */
function openField(
  md: string,
  saveResult = true,
  classes: readonly string[] = ['ui-task-row-edit'],
): Field {
  const field: Field = {
    root: null as unknown as HTMLElement,
    saved: [],
    closed: 0,
    dispose: () => undefined,
  };
  const handle = createTaskRowEditor({
    md,
    classes,
    ariaLabel: 'Правка строки задачи',
    save: async (next) => {
      field.saved.push(next);
      return saveResult;
    },
    closed: () => {
      field.closed += 1;
    },
  });
  field.root = handle.root;
  field.dispose = () => handle.dispose();
  return field;
}

before(async () => {
  shimDom();
  // Поле правки получает контекст комментария → требует открытую сеть.
  const state = await import('../src/renderer/state.js');
  state.store.update({ networkId: 'n1', network: { first_day_of_week: 1 } } as any);
});

describe('правка строки задачи компонентой комментария (пункт 1 ТЗ 2026-11-18)', () => {
  it('поле открывается сразу в правке и правит СЫРУЮ строку с маркером', () => {
    const field = openField('- [ ] задача');
    try {
      assert.ok(field.root.classList.contains('ui-task-row-md'), 'поле помечено компактным видом');
      assert.ok(field.root.classList.contains('ui-task-row-edit'), 'класс строки из фабрики');
      assert.equal(
        viewOf(field.root).state.doc.toString(),
        '- [ ] задача',
        'в поле — markdown строки как есть (маркер задачи на месте)',
      );
    } finally {
      field.dispose();
    }
  });

  it('блочная правка получает ОБА класса списком (блокер 84c71c37)', () => {
    // `classList.add('ui-task-row-edit ui-task-row-block-edit')` в Chromium бросает
    // InvalidCharacterError — блочная правка не открывалась вовсе. Классы идут
    // списком, каждый добавляется своим токеном.
    const field = openField('- [ ] задача\n  - [ ] пункт', true, [
      'ui-task-row-edit',
      'ui-task-row-block-edit',
    ]);
    try {
      assert.ok(field.root.classList.contains('ui-task-row-edit'), 'общий класс строки');
      assert.ok(
        field.root.classList.contains('ui-task-row-block-edit'),
        'класс блочной правки: детей правит одно поле',
      );
      assert.equal(viewOf(field.root).state.doc.lines, 2, 'в поле — весь блок источника');
    } finally {
      field.dispose();
    }
  });

  it('Ctrl+Enter сохраняет текст поля и закрывает правку (жест реестра `task-row.save`)', async () => {
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [ ] задача — сделано');
      const handled = pressCommit(field.root);
      assert.equal(handled, true, 'жест обработан keymap CM6 по действующему сочетанию');
      assert.equal(field.closed, 0, 'запись асинхронна — правка закрывается после неё');
      await flush();
      assert.deepEqual(field.saved, ['- [ ] задача — сделано'], 'сохранён текст ИЗ ПОЛЯ');
      assert.equal(field.closed, 1, 'успешное сохранение закрывает правку');
    } finally {
      field.dispose();
    }
  });

  it('Cmd+Enter на macOS — то же сохранение', async () => {
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [x] задача');
      pressCommit(field.root, true);
      await flush();
      assert.deepEqual(field.saved, ['- [x] задача'], 'Meta+Enter не хуже Ctrl+Enter');
      assert.equal(field.closed, 1, 'правка закрыта');
    } finally {
      field.dispose();
    }
  });

  it('многострочная строка сохраняется ЕДИНЫМ жестом (без отдельного «коммита»)', async () => {
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [ ] задача\n  - [ ] подзадача\nчто сделано');
      pressCommit(field.root);
      await flush();
      assert.deepEqual(
        field.saved,
        ['- [ ] задача\n  - [ ] подзадача\nчто сделано'],
        'в правке и сохранении — весь текст поля, включая дописанные строки',
      );
      assert.equal(field.closed, 1, 'правка закрыта');
    } finally {
      field.dispose();
    }
  });

  it('отказ экрана оставляет правку открытой (текст не теряется)', async () => {
    const field = openField('- [ ] задача', false);
    try {
      type(field.root, '- [ ] задача — правка отклонена');
      pressCommit(field.root);
      await flush();
      assert.equal(field.saved.length, 1, 'запись попытались выполнить');
      assert.equal(field.closed, 0, 'при отказе поле осталось в правке');
      assert.equal(
        viewOf(field.root).state.doc.toString(),
        '- [ ] задача — правка отклонена',
        'набранный текст остался в поле',
      );
    } finally {
      field.dispose();
    }
  });

  it('Ctrl+Enter без изменений закрывает правку, не трогая источник', async () => {
    const field = openField('- [ ] задача');
    try {
      pressCommit(field.root);
      await flush();
      assert.deepEqual(field.saved, [], 'нечего записывать — записи нет');
      assert.equal(field.closed, 1, 'правка закрыта');
    } finally {
      field.dispose();
    }
  });

  it('Enter — перевод строки, сохранение остаётся за Ctrl+Enter', async () => {
    const field = openField('- [ ] задача');
    try {
      const handled = press(field.root, 'Enter', 13);
      await flush();
      assert.deepEqual(field.saved, [], 'Enter не пишет источник');
      assert.equal(field.closed, 0, 'правка не завершается');
      assert.equal(handled, true, 'Enter обработан keymap поля (перевод строки)');
      assert.equal(
        viewOf(field.root).state.doc.lines,
        2,
        'Enter добавил строку — можно дописать «что сделано»',
      );
    } finally {
      field.dispose();
    }
  });

  it('Tab — отступ (подзадача), Shift+Tab — сдвиг влево; правка не завершается', async () => {
    const field = openField('- [ ] задача');
    try {
      assert.equal(press(field.root, 'Tab', 9), true, 'Tab обработан полем, а не ушёл в фокус');
      assert.equal(
        viewOf(field.root).state.doc.toString(),
        '  - [ ] задача',
        'Tab дал отступ вложенной строки',
      );
      press(field.root, 'Tab', 9);
      assert.equal(
        viewOf(field.root).state.doc.toString(),
        '    - [ ] задача',
        'второй Tab — ещё уровень',
      );
      assert.equal(
        press(field.root, 'Tab', 9, { shiftKey: true }),
        true,
        'Shift+Tab обработан полем',
      );
      assert.equal(
        viewOf(field.root).state.doc.toString(),
        '  - [ ] задача',
        'Shift+Tab сдвинул строку влево (повышение)',
      );
      assert.deepEqual(field.saved, [], 'ни один из жестов не пишет источник');
      assert.equal(field.closed, 0, 'правка открыта после отступов');
    } finally {
      field.dispose();
    }
  });
});

describe('жесты строки задачи — записи реестра области `task-row` (задача cd8aac0d)', () => {
  it('сохранение и отмена объявлены записями реестра области', () => {
    assert.deepEqual(
      actionsForScope(TASK_ROW_ACTION_SCOPE).map((action) => action.id),
      ['task-row.save', 'task-row.cancel'],
      'обе записи — в области строки задачи',
    );
    assert.equal(
      getAction('task-row.save')?.phase,
      'capture',
      'сохранение объявлено capture-фазой',
    );
    assert.deepEqual(getAction('task-row.save')?.defaultChords, ['Ctrl+Enter', 'Meta+Enter']);
    assert.deepEqual(getAction('task-row.cancel')?.defaultChords, ['Escape']);
  });

  it('палитра: runAction сохраняет строку через контекст поля', async () => {
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [ ] задача — из палитры');
      assert.equal(runAction('task-row.save'), true, 'действие исполнено тем же обработчиком');
      await flush();
      assert.deepEqual(field.saved, ['- [ ] задача — из палитры'], 'текст взят у поля');
      assert.equal(field.closed, 1, 'успешное сохранение закрывает правку');
    } finally {
      field.dispose();
    }
  });

  it('переопределение `task-row.save` вытесняет умолчание и в поле', async () => {
    const field = openField('- [ ] задача');
    try {
      setKeymapOverrides({ 'task-row.save': 'Ctrl+Alt+Y' });
      type(field.root, '- [ ] задача — переопределено');
      pressCommit(field.root);
      await flush();
      assert.deepEqual(field.saved, [], 'прежнее сочетание больше не сохраняет строку');
      assert.equal(field.closed, 0, 'правка остаётся открытой');
      // Поле могло получить действие CM6 по умолчанию для Mod-Enter
      // (`insertBlankLine`) — текст возвращаем к правке перед новым жестом.
      type(field.root, '- [ ] задача — переопределено');
      assert.equal(
        press(field.root, 'y', 89, { ctrlKey: true, altKey: true }),
        true,
        'новое сочетание разобрано keymap поля',
      );
      await flush();
      assert.deepEqual(field.saved, ['- [ ] задача — переопределено'], 'новое сочетание сохраняет');
      assert.equal(field.closed, 1, 'правка закрыта');
    } finally {
      setKeymapOverrides({});
      field.dispose();
    }
  });

  it('переопределение `task-row.cancel` вытесняет Esc и не уводит отмену в comment.cancel', () => {
    // Блокер круга 1: поле правки — markdown-компонента, и область комментария
    // (`comment.cancel` = Esc) стояла в стеке ВЫШЕ записей строки задачи.
    // После переопределения `task-row.cancel` прежний Esc проваливался в
    // `comment.cancel` и закрывал правку, обходя настройку (требование 64b86346).
    const field = openField('- [ ] задача');
    try {
      setKeymapOverrides({ 'task-row.cancel': 'Ctrl+Alt+Escape' });
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27 })),
        false,
        'прежний Esc больше не принят нажатием',
      );
      assert.equal(field.closed, 0, 'правка осталась ОТКРЫТОЙ после старого Esc');
      assert.equal(
        dispatchKeyEvent(
          keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27, ctrlKey: true, altKey: true }),
        ),
        true,
        'новое сочетание разобрано диспетчером',
      );
      assert.equal(field.closed, 1, 'новое сочетание закрывает правку');
      assert.deepEqual(field.saved, [], 'отмена ничего не записывает');
    } finally {
      setKeymapOverrides({});
      field.dispose();
    }
  });

  it('умолчание: Esc по-прежнему отменяет правку строки без записи', () => {
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [ ] задача — не сохранять');
      assert.equal(
        dispatchKeyEvent(keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27 })),
        true,
        'Esc разобран слоем правки',
      );
      assert.equal(field.closed, 1, 'правка закрыта');
      assert.deepEqual(field.saved, [], 'отмена не пишет строку');
    } finally {
      field.dispose();
    }
  });

  it('кнопка «Сохранить» под полем пишет строку, а не закрывает её молча', async () => {
    // Второй эффект блокера: `runFieldCommand('comment.save')` (кнопка режима)
    // обходил `exitGestures.onSave` и закрывал правку БЕЗ записи.
    const field = openField('- [ ] задача');
    try {
      type(field.root, '- [ ] задача — из кнопки');
      const actions = field.root.querySelector<HTMLElement>('.md-field-actions');
      assert.ok(actions !== null, 'кнопки режима под полем есть');
      const save = actions.querySelector<HTMLElement>('[data-action="save"]');
      assert.ok(save !== null, 'кнопка «Сохранить» найдена');
      save.click();
      await flush();
      assert.deepEqual(field.saved, ['- [ ] задача — из кнопки'], 'текст поля записан');
      assert.equal(field.closed, 1, 'кнопка закрывает правку после записи');
    } finally {
      field.dispose();
    }
  });
});
