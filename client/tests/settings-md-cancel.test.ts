/**
 * Раздел «Мыслесеть» диалога «Все настройки»: `Esc` в markdown-поле отменяет
 * правку ЦЕЛИКОМ, а не только визуально (ошибка 7e669fe4).
 *
 * Поле по `Esc` откатывается само (`commitOrRevert` делает
 * `editor.setValue(currentMd, true)` — silent, `onInput` не приходит), но
 * черновик раздела до правки заполнялся на каждом `onInput` и оставался с
 * отменённым текстом: «Применить» была активна, и следующее сохранение любого
 * другого поля уносило отменённый (невидимый пользователю) текст в
 * `PATCH /networks/{id}`.
 *
 * Проверяется:
 *   - правка markdown-поля → `Esc`: просмотр и счётчик показывают сохранённое
 *     значение, «Применить» без других правок недоступна;
 *   - после отмены изменение ДРУГОГО поля сохраняет прежнее значение
 *     отменённого поля: в `PATCH` уходит исходное описание, а не набранное;
 *   - `Esc` после успешного коммита (`Ctrl+Enter`) возвращает к ЗАКОММИЧЕННОМУ
 *     значению, а не к построенному: раздел остаётся чистым.
 *
 * Прогон без живого окна: DOM-шим + реальные `showSettingsDialog` и
 * `createMarkdownField` (прецеденты — `settings-network-limits.test.ts`,
 * `markdown-field-comment-gestures.test.ts`).
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { EditorView } from '@codemirror/view';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  (globalThis as any).Window = class Window {};
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body: new ShimElement('body'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    activeElement: null,
    querySelectorAll: () => [],
    querySelector: () => null,
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
    createTextNode: (text: string) => {
      const node = new ShimElement('#text');
      node.textContent = text;
      return node;
    },
    createRange: () => ({
      setStart: () => undefined,
      setEnd: () => undefined,
      getClientRects: () => [],
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }),
    }),
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  (ShimElement.prototype as any).getSelection = () => null;
  const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
  win['document'] = doc;
  win['innerWidth'] = 1200;
  win['innerHeight'] = 800;
  win['getSelection'] = () => null;
  win['etn'] = {
    ui: { getState: async () => null, setState: async () => undefined },
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.requestAnimationFrame = () => 1;
  win.cancelAnimationFrame = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.getComputedStyle = () => ({ getPropertyValue: () => '' });
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  doc.defaultView = win;
  (globalThis as any).MutationObserver = class {
    observe(): void {
      /* раскладка/мутации в шиме не наблюдаются */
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
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
}

installShim();

const { store } = await import('../src/renderer/state.js');

/** Один `PATCH /networks/{id}` — предмет проверки. */
interface NetworkPatch {
  id: string;
  fields: Record<string, unknown>;
}

/** Сохранённое «сервером» описание (как в карточке ошибки — 900 знаков). */
const SAVED_DESCRIPTION = 'о'.repeat(900);
/** Набор в правке: другая длина, отменённый по `Esc` текст (700). */
const TYPED_DESCRIPTION = 'п'.repeat(700);

const NETWORK_STATE = {
  id: 'n1',
  display_name: 'Сеть',
  description: SAVED_DESCRIPTION,
  when_to_use: null,
  conventions: null,
  examples: null,
  type_roles: {},
  owner_id: 'u1',
  first_day_of_week: 1,
  language: null,
};

/** Мок сервера: принимает любой PATCH и помнит «серверное» состояние. */
function installEtnMock(patches: NetworkPatch[]): void {
  const stored: Record<string, unknown> = { ...NETWORK_STATE };
  (globalThis as any).window.etn = {
    networks: {
      update: async (id: string, fields: Record<string, unknown>) => {
        patches.push({ id, fields });
        Object.assign(stored, fields);
        return { ...stored };
      },
      setPreference: async () => undefined,
    },
    meta: { set: async () => undefined },
    ui: { setState: async () => undefined },
  };
}

/** Монтирует диалог настроек на разделе «Мыслесеть». */
async function openSettings(patches: NetworkPatch[]): Promise<ShimElement> {
  installEtnMock(patches);
  store.update({
    networkId: 'n1',
    me: { id: 'u1', username: 'me', display_name: 'Me', is_admin: false },
    network: { ...NETWORK_STATE },
    thoughtTypes: [],
    linkTypes: [],
    activeView: 'map',
    showTrash: false,
    showInactive: false,
  } as any);
  const { showSettingsDialog } = await import('../src/renderer/screens/settings.js');
  showSettingsDialog('network');
  const backdrops = (globalThis as any).document.body.findAll('dialog-backdrop');
  const backdrop = backdrops[backdrops.length - 1];
  assert.ok(backdrop !== undefined, 'диалог настроек смонтирован');
  return backdrop as ShimElement;
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Кнопка футера по точной подписи. */
function footerButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop
    .querySelectorAll('button')
    .find((b) => (b.textContent ?? '') === label);
  assert.ok(btn !== undefined, `кнопка «${label}» не найдена`);
  return btn!;
}

/** Поле markdown, построенное на активной вкладке (последнее собранное). */
function markdownFields(backdrop: ShimElement): ShimElement[] {
  return backdrop.findAll((el) => el.className.split(/\s+/).includes('md-field'));
}

function counterText(field: ShimElement): string | null {
  return field.querySelector('.ui-field-counter')?.textContent ?? null;
}

/** Поле ввода названия сети (единственное с значением «Сеть»). */
function networkNameInput(backdrop: ShimElement): ShimElement {
  const input = backdrop
    .findAll((el) => el.tagName === 'input')
    .find((el) => el.value === 'Сеть');
  assert.ok(input !== undefined, 'поле «Название сети» не найдено');
  return input!;
}

/** Войти в правку markdown-поля и вернуть его редактор. */
function enterEdit(field: ShimElement): EditorView {
  markdownFieldModule.editMarkdownField(field as unknown as HTMLElement);
  const editorDom = field.querySelector('.cm-editor');
  assert.ok(editorDom !== null, 'редактор поля смонтирован');
  const view = EditorView.findFromDOM(editorDom as unknown as HTMLElement);
  assert.ok(view !== null, 'инстанс редактора найден по DOM');
  return view;
}

/** Заменить весь текст поля так, как это делает вставка пользователя. */
function replaceAll(view: EditorView, text: string): void {
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text },
    userEvent: 'input.paste',
  });
}

/** `Esc` — через диспетчер клиента: его отдаёт верхний слой правки поля. */
function pressEscape(): boolean {
  const event = {
    key: 'Escape',
    code: 'Escape',
    keyCode: 27,
    type: 'keydown',
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    defaultPrevented: false,
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* всплытие в шиме не моделируется */
    },
  };
  return keymapModule.dispatchKeyEvent(event as unknown as KeyboardEvent);
}

const markdownFieldModule = await import('../src/renderer/editor/markdown-field.js');
const keymapModule = await import('../src/renderer/lib/keymap.js');

describe('настройки сети: Esc в markdown-поле отменяет правку целиком (7e669fe4)', () => {
  it('Esc: просмотр и счётчик — сохранённое значение, «Применить» недоступна', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);

    const description = markdownFields(backdrop)[0]!;
    assert.equal(counterText(description), '900/600', 'поле построено по сохранённому значению');

    const view = enterEdit(description);
    replaceAll(view, TYPED_DESCRIPTION);
    assert.equal(counterText(description), '700/600', 'ввод записан в черновик раздела');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'без Esc правка делает раздел грязным',
    );

    assert.equal(pressEscape(), true, 'Esc принят слоем правки поля');

    assert.equal(
      description.classList.contains('md-field--editing'),
      false,
      'поле вернулось в просмотр',
    );
    assert.equal(
      markdownFieldModule.markdownFieldValue(description as unknown as HTMLElement),
      SAVED_DESCRIPTION,
      'просмотр показывает сохранённый текст',
    );
    assert.equal(counterText(description), '900/600', 'счётчик вернулся к сохранённому значению');
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      true,
      'черновик раздела отменён целиком: применять нечего',
    );
    assert.equal(patches.length, 0, 'записей на сервер не было');
  });

  it('после Esc изменение другого поля сохраняет прежнее значение отменённого', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);

    const description = markdownFields(backdrop)[0]!;
    const view = enterEdit(description);
    replaceAll(view, TYPED_DESCRIPTION);
    assert.equal(pressEscape(), true, 'Esc отменил правку описания');

    const name = networkNameInput(backdrop);
    name.value = 'Сеть 2';
    name.emit('input');
    const apply = footerButton(backdrop, 'Применить');
    assert.equal(apply.disabled, false, '«Применить» доступна из-за другого поля');
    apply.click();
    await wait(0);

    assert.equal(patches.length, 1, 'один PATCH на раздел');
    assert.equal(patches[0]!.fields['display_name'], 'Сеть 2');
    assert.equal(
      patches[0]!.fields['description'],
      SAVED_DESCRIPTION,
      'в патче прежнее (отменённое по Esc) значение, а не набранное',
    );
  });

  it('Esc после Ctrl+Enter возвращает к закоммиченному значению', async () => {
    const patches: NetworkPatch[] = [];
    const backdrop = await openSettings(patches);

    const description = markdownFields(backdrop)[0]!;
    const view = enterEdit(description);
    const committed = 'к'.repeat(500);
    replaceAll(view, committed);
    // Ctrl+Enter — явный коммит поля: значение фиксируется в черновике.
    const committedOk = keymapModule.dispatchKeyEvent({
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      type: 'keydown',
      ctrlKey: true,
      altKey: false,
      shiftKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      preventDefault(): void {
        /* коммит гасит событие сам */
      },
      stopPropagation(): void {
        /* всплытие в шиме не моделируется */
      },
    } as unknown as KeyboardEvent);
    assert.equal(committedOk, true, 'Ctrl+Enter принят полем');
    await wait(0);
    assert.equal(
      markdownFieldModule.markdownFieldValue(description as unknown as HTMLElement),
      committed,
      'коммит поля зафиксировал текст',
    );

    // Новая правка и Esc: отменяется только она, коммит остаётся.
    const second = enterEdit(description);
    replaceAll(second, 'я'.repeat(400));
    assert.equal(pressEscape(), true, 'Esc отменил вторую правку');
    assert.equal(
      markdownFieldModule.markdownFieldValue(description as unknown as HTMLElement),
      committed,
      'откат — к закоммиченному значению, а не к построенному',
    );
    assert.equal(
      footerButton(backdrop, 'Применить').disabled,
      false,
      'закоммиченное значение отличается от сохранённого — применять есть что',
    );

    footerButton(backdrop, 'Применить').click();
    await wait(0);
    assert.equal(patches.length, 1);
    assert.equal(patches[0]!.fields['description'], committed, 'ушло закоммиченное значение');
  });
});
