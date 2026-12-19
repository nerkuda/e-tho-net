/**
 * Правка значения свойства с клавиатуры на РЕАЛЬНОМ пути списка свойств
 * (ошибка a34406af, сценарий de1c4f20 шаг 6; возврат с проверки заказчика
 * 19.12.2026).
 *
 * Проверяется не только общий редактор значения (`value-editor`), а весь путь
 * F2 из таблицы «Свойства»: имя строки → действие `editor.editCurrent` →
 * `activateNavAt` → активация строки списка → поле редактора значения →
 * клавиатурный жест через диспетчер (`Escape`/`Ctrl+Enter`) → возврат фокуса
 * на строку списка.
 *
 *  • `Escape` — отменить правку: прежнее значение в поле, записи НЕТ, фокус на
 *    строке свойства;
 *  • `Ctrl+Enter` — сохранить введённое и выйти, фокус на строке;
 *  • blur — сохранить как раньше (фокус уходит туда, куда ушёл пользователь);
 *  • множественное свойство: F2 ведёт в поле добавления чипа — те же жесты
 *    (Esc отбрасывает набранное, Ctrl+Enter фиксирует чип и выходит).
 *
 * До исправления тест красный: после Esc фокус уходил в `body`, а чип-редактор
 * жестов не имел вовсе (Esc ничего не делал).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Событие клавиатуры в форме, которую читает диспетчер. */
function keyEvent(init: {
  key: string;
  code: string;
  keyCode?: number;
  ctrlKey?: boolean;
  target?: unknown;
}): KeyboardEvent {
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code,
    keyCode: init.keyCode ?? 0,
    ctrlKey: init.ctrlKey ?? false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    repeat: false,
    target: init.target ?? null,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* событие в тесте не путешествует по DOM */
    },
    stopImmediatePropagation(): void {
      /* событие в тесте не путешествует по DOM */
    },
  };
  return event as unknown as KeyboardEvent;
}

/** Минимальный DOM-глобал редактора (по образцу editor-tab-traversal). */
function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  (globalThis as any).Window = class Window {};
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* наблюдение в шиме не требуется */
    }
    disconnect(): void {
      /* наблюдение в шиме не требуется */
    }
    takeRecords(): unknown[] {
      return [];
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {
      /* раскладки в шиме нет */
    }
    unobserve(): void {
      /* раскладки в шиме нет */
    }
    disconnect(): void {
      /* раскладки в шиме нет */
    }
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const body = new ShimElement('body');
  const documentShim = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: { style: { setProperty: () => undefined, removeProperty: () => undefined } },
    body,
    head: new ShimElement('head'),
    activeElement: null as unknown,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    getSelection: () => null,
    hasFocus: () => true,
  };
  (globalThis as any).document = documentShim;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = (cb: () => void): number => {
    setImmediate(cb);
    return 0;
  };
  win.cancelAnimationFrame = (): void => undefined;
  win.getSelection = () => null;
  win.getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  win.innerWidth = 1280;
  win.innerHeight = 800;
  win.document = documentShim;
  (documentShim as Record<string, unknown>).defaultView = win;
  (ShimElement.prototype as any).ownerDocument = documentShim;
  (ShimElement.prototype as any).getClientRects = () => [];
  Object.defineProperty(ShimElement.prototype, 'nodeValue', {
    get(this: { textContent: string }): string {
      return this.textContent;
    },
    configurable: true,
  });
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  (globalThis as any).localStorage = {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  };
  (globalThis as any).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
}

/** Записанные вызовы записи значения свойства. */
const saveCalls: Array<{ key: string; value: unknown }> = [];

/** Установка моста `window.etn` для таблицы свойств. */
function installEtn(): void {
  const definitions = [
    {
      id: 'binding-text',
      property_id: 'p-text',
      owner_type: 'thought_type',
      owner_id: 'ty1',
      key: 'textProp',
      value_type: 'text',
      config: null,
      required: false,
      position: 0,
    },
    {
      id: 'binding-multi',
      property_id: 'p-multi',
      owner_type: 'thought_type',
      owner_id: 'ty1',
      key: 'multiProp',
      value_type: 'text',
      config: { multiple: true },
      required: false,
      position: 1,
    },
  ];
  const values = [
    {
      id: 'v-text',
      owner_type: 'thought',
      owner_id: 't1',
      property_id: 'p-text',
      value: 'baseline',
      updated_at: '2026',
    },
    {
      id: 'v-multi',
      owner_type: 'thought',
      owner_id: 't1',
      property_id: 'p-multi',
      value: 'one',
      updated_at: '2026',
    },
  ];
  const api = {
    ui: {
      getState: async (_networkId: string, key: string) =>
        key === 'editor_active_tab' ? 'main' : null,
      setState: async () => undefined,
    },
    types: { listTypeProperties: async () => definitions },
    properties: {
      get: async () => values,
      set: async (_networkId: string, _ownerType: string, _ownerId: string, key: string, value: unknown) => {
        saveCalls.push({ key, value });
        return true;
      },
      remove: async () => true,
    },
    propertyRegistry: {
      list: async () => [
        { id: 'p-text', name: 'textProp', value_type: 'text', config: null, description: null },
        {
          id: 'p-multi',
          name: 'multiProp',
          value_type: 'text',
          config: { multiple: true },
          description: null,
        },
      ],
    },
    system: { openExternal: async () => ({ status: 'ok' }) },
    thoughts: {
      resolve: async () => [],
      findDuplicates: async () => [],
    },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 16; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Смонтированное тело «Свойства типа» с двумя свойствами. */
interface Harness {
  keymap: typeof import('../src/renderer/lib/keymap.js');
  editor: typeof import('../src/renderer/editor/editor.js');
  body: ShimElement;
}

async function setup(): Promise<Harness> {
  shimDom();
  installEtn();
  saveCalls.length = 0;

  const keymap = await import('../src/renderer/lib/keymap.js');
  const registry = await import('../src/renderer/lib/action-registry.js');
  keymap.keymapInternals.reset();
  registry.actionRegistryInternals.reset();
  // Сброс реестра снимает и записи полей (`registerFieldActions` выполняется
  // один раз при загрузке модуля привязок): без возврата записей у действий
  // `property.value.*` нет сочетаний, и диспетчер их не находит.
  registry.registerFieldActions();
  const { store } = await import('../src/renderer/state.js');
  store.update({ networkId: 'n1' } as any);
  const { propertiesInternals } = await import('../src/renderer/editor/properties.js');
  const editor = await import('../src/renderer/editor/editor.js');
  const ctx = {
    ownerType: 'thought' as const,
    ownerId: 't1',
    thought: {
      id: 't1',
      title: 'T',
      type_id: 'ty1',
      icon: null,
      icon_kind: 'emoji',
      active: true,
      is_protected: false,
      is_root: false,
      fg_color: null,
      bg_color: null,
      font_bold: null,
      font_italic: null,
      font_underline: null,
      font_strike: null,
      synonyms: [],
      version: 1,
      created_at: '2026',
      updated_at: '2026',
    },
    link: null,
  };
  const body = propertiesInternals.buildPropertiesBody(ctx as any) as unknown as ShimElement;
  await flush();
  return { keymap, editor, body };
}

/** Строка таблицы по тексту ячейки имени. */
function findRow(body: ShimElement, name: string): ShimElement {
  const rows = body.querySelectorAll('tr');
  const row = rows.find((candidate) =>
    ((candidate.querySelector('.prop-name-cell')?.textContent) ?? '').includes(name),
  );
  if (row === undefined) throw new Error(`строка свойства «${name}» не найдена`);
  return row;
}

/** Фокус на ячейку имени строки + focusin (в браузере его шлёт сам фокус). */
function focusRowNameCell(row: ShimElement): ShimElement {
  const cell = row.querySelector('.prop-name-cell');
  assert.ok(cell !== null, 'ячейка имени строки существует');
  cell!.focus();
  // Шим не поднимает focusin по родителям: контейнер каретки узнаёт о входе
  // в список тем же событием, что и в браузере.
  cell!.dispatchEvent({ type: 'focusin', bubbles: true, target: cell });
  return cell!;
}

/** F2 из панели редактора — реальное тело действия `editor.editCurrent`. */
function pressF2(harness: Harness): void {
  const handler = harness.editor.editorCommandInternals.handlers['editor.editCurrent'];
  assert.ok(handler !== undefined, 'действие F2 объявлено редактором');
  assert.equal(handler!(), true, 'F2 обработан панелью');
}

describe('F2 из списка свойств: Esc / Ctrl+Enter / blur (a34406af, de1c4f20 шаг 6)', () => {
  it('скалярное поле: Esc отменяет без записи и возвращает фокус на строку', async () => {
    const harness = await setup();
    const row = findRow(harness.body, 'textProp');
    const cell = focusRowNameCell(row);
    pressF2(harness);
    const input = row.querySelector('.prop-editor');
    assert.ok(input !== null, 'F2 открыл поле значения строки');
    assert.equal((globalThis as any).document.activeElement, input, 'фокус в поле значения');

    input!.value = 'dirty';
    const handled = harness.keymap.dispatchKeyEvent(
      keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27, target: input }),
    );
    await flush();
    assert.equal(handled, true, 'Esc обработан диспетчером');
    assert.deepEqual(saveCalls, [], 'Esc не пишет значение');
    assert.equal(input!.value, 'baseline', 'Esc вернул прежнее значение в поле');
    assert.equal(
      (globalThis as any).document.activeElement,
      cell,
      'Esc вернул фокус на строку свойства',
    );
  });

  it('скалярное поле: Ctrl+Enter сохраняет и возвращает фокус на строку', async () => {
    const harness = await setup();
    const row = findRow(harness.body, 'textProp');
    const cell = focusRowNameCell(row);
    pressF2(harness);
    const input = row.querySelector('.prop-editor');
    assert.ok(input !== null, 'F2 открыл поле значения строки');
    input!.value = 'saved';

    const handled = harness.keymap.dispatchKeyEvent(
      keyEvent({ key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true, target: input }),
    );
    await flush();
    assert.equal(handled, true, 'Ctrl+Enter обработан диспетчером');
    assert.deepEqual(saveCalls, [{ key: 'textProp', value: 'saved' }], 'Ctrl+Enter сохранил введённое');
    assert.equal(
      (globalThis as any).document.activeElement,
      cell,
      'Ctrl+Enter вернул фокус на строку свойства',
    );
  });

  it('скалярное поле: blur сохраняет как раньше', async () => {
    const harness = await setup();
    const row = findRow(harness.body, 'textProp');
    focusRowNameCell(row);
    pressF2(harness);
    const input = row.querySelector('.prop-editor');
    assert.ok(input !== null, 'F2 открыл поле значения строки');
    input!.value = 'blurred';

    input!.blur();
    await flush();
    assert.deepEqual(
      saveCalls,
      [{ key: 'textProp', value: 'blurred' }],
      'уход фокуса сохраняет введённое',
    );
  });

  it('множественное свойство: Esc отбрасывает набранное и возвращает фокус на строку', async () => {
    const harness = await setup();
    const row = findRow(harness.body, 'multiProp');
    const cell = focusRowNameCell(row);
    pressF2(harness);
    const input = row.querySelector('.value-chips-input');
    assert.ok(input !== null, 'F2 открыл поле добавления чипа');
    assert.equal((globalThis as any).document.activeElement, input, 'фокус в поле добавления');

    input!.value = 'draft';
    const handled = harness.keymap.dispatchKeyEvent(
      keyEvent({ key: 'Escape', code: 'Escape', keyCode: 27, target: input }),
    );
    await flush();
    assert.equal(handled, true, 'Esc обработан диспетчером');
    assert.deepEqual(saveCalls, [], 'Esc не пишет значение');
    assert.equal(input!.value, '', 'Esc отбросил набранное');
    assert.equal(
      (globalThis as any).document.activeElement,
      cell,
      'Esc вернул фокус на строку свойства',
    );
  });

  it('множественное свойство: Ctrl+Enter фиксирует набранное чипом и выходит', async () => {
    const harness = await setup();
    const row = findRow(harness.body, 'multiProp');
    const cell = focusRowNameCell(row);
    pressF2(harness);
    const input = row.querySelector('.value-chips-input');
    assert.ok(input !== null, 'F2 открыл поле добавления чипа');
    input!.value = 'two';

    const handled = harness.keymap.dispatchKeyEvent(
      keyEvent({ key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true, target: input }),
    );
    await flush();
    assert.equal(handled, true, 'Ctrl+Enter обработан диспетчером');
    assert.deepEqual(
      saveCalls,
      [{ key: 'multiProp', value: 'one, two' }],
      'Ctrl+Enter сохранил набор с новым чипом',
    );
    assert.equal(
      (globalThis as any).document.activeElement,
      cell,
      'Ctrl+Enter вернул фокус на строку свойства',
    );
  });
});
