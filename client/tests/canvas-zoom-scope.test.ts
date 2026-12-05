/**
 * Regression test for bug 63967c21 («Ctrl+±/0 меняют масштаб холста из видов,
 * где холст скрыт») and bug e1336b58 («на „Структурах“ увеличение масштаба не
 * работает»).
 *
 * The global canvas-zoom bindings (`canvas.zoomIn`/`canvas.zoomOut`/
 * `canvas.zoomReset`, `app.ts:globalKeyBindings`) used to be gated by
 * `screen === 'workspace'` only, so the shortcuts changed — and persisted — the
 * map zoom while the canvas was invisible: in the «Дневник»/«События»/
 * «Публикации» views (`screens/workspace.ts` hides `canvasHost` for every
 * non-map view) and under the two opaque full-cover overlays
 * (`.workspace-placeholder` for an inaccessible tab, `.workspace-picker` for the
 * network picker). Same class as bug 00275531: a global command acting on
 * another view's state.
 *
 * Contract under test: the zoom bindings fire while the scalable surface is
 * really visible — `screen === 'workspace'`, the view is «Карта» OR
 * «Структуры» (both draw from `canvasZoom` and apply `--cloud-*`/zoom
 * geometry — revision 2026-12-03, bug e1336b58) and no overlay covers it. The
 * test drives the REAL bindings through the REAL dispatcher
 * (`lib/keymap.ts`, ADR b420b08c), so dropping the guard turns it red.
 *
 * Также закрывает ошибку 1a3a476e: при ОТКРЫТОМ модальном диалоге
 * (`lib/dialog.ts`) подложка `.dialog-backdrop` полупрозрачна — холст «виден»,
 * но взаимодействие модально заблокировано, поэтому команды масштаба обязаны
 * молчать. Признак модальности берётся из того же стека диалогов
 * (`hasOpenDialog`), а не из собственного флага: тест открывает НАСТОЯЩИЙ
 * диалог через `showDialog`, поэтому снятие проверки `hasOpenDialog` в гейте
 * делает тест красным.
 */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

/**
 * Minimal `document`/`window` shims. Must run BEFORE the first dynamic import:
 * `lib/etn.ts` captures the `window` object at import time.
 */
function shimDom(): void {
  (globalThis as any).HTMLElement = class {};
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

/** Минимальное событие клавиатуры (форма — как в `keymap.test.ts`). */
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
    target: null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

/**
 * Сочетания масштаба холста ровно в том виде, в каком их нажимает клавиатура
 * (ошибка 029452f3: `Ctrl+Alt+…`, чтобы не конфликтовать с зумом Electron).
 */
const ZOOM_CHORDS: Array<{ name: string; event: KeyboardEvent }> = [
  {
    name: 'Ctrl+Alt+=',
    event: keyEvent({ key: '=', code: 'Equal', ctrlKey: true, altKey: true }),
  },
  {
    name: 'Ctrl+Alt+-',
    event: keyEvent({ key: '-', code: 'Minus', ctrlKey: true, altKey: true }),
  },
  {
    name: 'Ctrl+Alt+0',
    event: keyEvent({ key: '0', code: 'Digit0', ctrlKey: true, altKey: true }),
  },
];

/**
 * Прежние сочетания масштаба — акселераторы зума Electron. Клиент их больше не
 * перехватывает, нажатие уходит платформе (ошибка 029452f3).
 */
const ELECTRON_ZOOM_CHORDS: Array<{ name: string; event: KeyboardEvent }> = [
  { name: 'Ctrl+=', event: keyEvent({ key: '=', code: 'Equal', ctrlKey: true }) },
  { name: 'Ctrl+Shift+=', event: keyEvent({ key: '+', code: 'Equal', ctrlKey: true, shiftKey: true }) },
  { name: 'Ctrl+Add', event: keyEvent({ key: '+', code: 'NumpadAdd', ctrlKey: true }) },
  { name: 'Ctrl+-', event: keyEvent({ key: '-', code: 'Minus', ctrlKey: true }) },
  { name: 'Ctrl+Subtract', event: keyEvent({ key: '-', code: 'NumpadSubtract', ctrlKey: true }) },
  { name: 'Ctrl+0', event: keyEvent({ key: '0', code: 'Digit0', ctrlKey: true }) },
];

/** Поднимает клавиатуру ПРОДАКШН-проводкой (`initKeyboard`, как `main.ts`):
 *  сочетания масштаба теперь берутся из реестра действий, поэтому собственная
 *  регистрация контекста оставила бы привязки без сочетаний. */
async function installAppKeymap() {
  const { keymapInternals, dispatchKeyEvent } = await import('../src/renderer/lib/keymap.js');
  keymapInternals.reset();
  const { appInternals, initKeyboard } = await import('../src/renderer/app.js');
  initKeyboard();
  const { store } = await import('../src/renderer/state.js');
  return { appInternals, store, dispatch: dispatchKeyEvent };
}

/** Базовое состояние: рабочий стол, карта, масштаб 100 %, перекрытий нет. */
function baseState(): Record<string, unknown> {
  return {
    screen: 'workspace',
    activeView: 'map',
    canvasZoom: 1,
    networkId: null,
    pickerOpen: false,
    activeTabId: null,
    inaccessibleTabIds: new Set<string>(),
  };
}

/**
 * Открывает НАСТОЯЩИЙ модальный диалог через каркас `lib/dialog.ts` и отдаёт
 * функцию закрытия. Гейт масштаба обязан читать тот же стек диалогов, поэтому
 * подделка «признака модальности» тут недопустима: диалог кладётся в реальный
 * `stack` каркаса. Возвращённую функцию тест обязан вызвать — иначе стек
 * останется непустым и сломает соседние проверки.
 */
async function openModalDialog(): Promise<() => void> {
  const { showDialog } = await import('../src/renderer/lib/dialog.js');
  const modalBody = new ShimElement('div', 'dialog-body');
  return showDialog({ title: 'Модальный диалог', body: modalBody as unknown as HTMLElement });
}

describe('масштаб рабочей области срабатывает только при видимой масштабируемой поверхности (bug 63967c21, e1336b58)', () => {
  beforeEach(async () => {
    shimDom();
    await installAppKeymap();
  });

  it('canvasZoomAvailable: масштаб доступен на «Карте» и «Структурах» без перекрытий', async () => {
    const { appInternals, store } = await installAppKeymap();
    for (const view of ['chronicle', 'activity', 'publications'] as const) {
      store.update({ ...baseState(), activeView: view } as any);
      assert.equal(
        appInternals.canvasZoomAvailable(),
        false,
        `вид ${view}: масштабируемого полотна нет`,
      );
    }

    store.update({ ...baseState(), activeView: 'structures' } as any);
    assert.equal(appInternals.canvasZoomAvailable(), true, '«Структуры»: дерево масштабируется');

    store.update({ ...baseState(), screen: 'networks' } as any);
    assert.equal(appInternals.canvasZoomAvailable(), false, 'экран списка сетей: полотна нет');

    store.update({ ...baseState(), pickerOpen: true } as any);
    assert.equal(appInternals.canvasZoomAvailable(), false, 'панель выбора сети накрывает полотно');

    store.update({ ...baseState(), activeTabId: 't1', inaccessibleTabIds: new Set(['t1']) } as any);
    assert.equal(
      appInternals.canvasZoomAvailable(),
      false,
      'заглушка «Нет доступа к сети» накрывает полотно',
    );

    store.update(baseState() as any);
    assert.equal(
      appInternals.canvasZoomAvailable(),
      true,
      'карта без перекрытий: масштаб доступен',
    );
  });

  it('на видах без масштабируемого полотна и под перекрытиями Ctrl+Alt+±/0 не меняют масштаб', async () => {
    const { store, dispatch } = await installAppKeymap();
    const cases: Array<[string, Record<string, unknown>]> = [
      ['«Дневник»', { activeView: 'chronicle' }],
      ['«События»', { activeView: 'activity' }],
      ['«Публикации»', { activeView: 'publications' }],
      ['список сетей', { screen: 'networks' }],
      ['панель выбора сети', { pickerOpen: true }],
      ['заглушка «Нет доступа»', { activeTabId: 't1', inaccessibleTabIds: new Set(['t1']) }],
    ];

    for (const [name, patch] of cases) {
      for (const { name: chord, event } of ZOOM_CHORDS) {
        store.update({ ...baseState(), ...patch } as any);
        assert.equal(dispatch(event), false, `${name}: ${chord} не перехватывается`);
        assert.equal(store.state.canvasZoom, 1, `${name}: ${chord} не меняет масштаб`);
      }
    }
  });

  it('на видимой карте Ctrl+Alt+= масштабирует, Ctrl+Alt+0 сбрасывает', async () => {
    const { store, dispatch } = await installAppKeymap();

    store.update(baseState() as any);
    assert.equal(
      dispatch(keyEvent({ key: '=', code: 'Equal', ctrlKey: true, altKey: true })),
      true,
    );
    assert.ok(store.state.canvasZoom > 1, `масштаб вырос: ${store.state.canvasZoom}`);

    assert.equal(
      dispatch(keyEvent({ key: '0', code: 'Digit0', ctrlKey: true, altKey: true })),
      true,
    );
    assert.equal(store.state.canvasZoom, 1, 'Ctrl+Alt+0 сбрасывает масштаб');

    store.update({ ...baseState(), canvasZoom: 1 } as any);
    assert.equal(
      dispatch(keyEvent({ key: '-', code: 'Minus', ctrlKey: true, altKey: true })),
      true,
    );
    assert.ok(store.state.canvasZoom < 1, `масштаб уменьшился: ${store.state.canvasZoom}`);
  });

  it('прежние сочетания зума Electron клиент не перехватывает (ошибка 029452f3)', async () => {
    const { store, dispatch } = await installAppKeymap();
    store.update(baseState() as any);

    for (const { name: chord, event } of ELECTRON_ZOOM_CHORDS) {
      assert.equal(dispatch(event), false, `${chord}: нажатие уходит платформе`);
      assert.equal(store.state.canvasZoom, 1, `${chord}: масштаб холста не меняется`);
    }
  });

  it('на «Структурах» Ctrl+Alt+= и Ctrl+Alt+- меняют масштаб, Ctrl+Alt+0 сбрасывает (bug e1336b58)', async () => {
    const { store, dispatch } = await installAppKeymap();
    store.update({ ...baseState(), activeView: 'structures' } as any);

    assert.equal(
      dispatch(keyEvent({ key: '=', code: 'Equal', ctrlKey: true, altKey: true })),
      true,
      'Ctrl+Alt+= перехватывается на «Структурах»',
    );
    assert.ok(store.state.canvasZoom > 1, `масштаб дерева вырос: ${store.state.canvasZoom}`);

    assert.equal(
      dispatch(
        keyEvent({ key: '+', code: 'Equal', ctrlKey: true, altKey: true, shiftKey: true }),
      ),
      true,
      'Ctrl+Alt+Shift+= перехватывается на «Структурах»',
    );
    assert.ok(store.state.canvasZoom > 1.05, 'Ctrl+Alt++ тоже увеличивает масштаб дерева');

    assert.equal(
      dispatch(keyEvent({ key: '-', code: 'Minus', ctrlKey: true, altKey: true })),
      true,
    );
    assert.equal(
      dispatch(keyEvent({ key: '0', code: 'Digit0', ctrlKey: true, altKey: true })),
      true,
    );
    assert.equal(store.state.canvasZoom, 1, 'Ctrl+Alt+0 сбрасывает масштаб дерева');
  });

  it('при открытом модальном диалоге Ctrl+Alt+±/0 не меняют масштаб, после закрытия — снова меняют (bug 1a3a476e)', async () => {
    const { appInternals, store, dispatch } = await installAppKeymap();
    store.update(baseState() as any);

    const close = await openModalDialog();
    try {
      for (const { name: chord, event } of ZOOM_CHORDS) {
        assert.equal(dispatch(event), false, `диалог открыт: ${chord} не перехватывается`);
        assert.equal(store.state.canvasZoom, 1, `диалог открыт: ${chord} не меняет масштаб`);
      }
      assert.equal(
        appInternals.canvasZoomAvailable(),
        false,
        'диалог открыт: полотно не доступно для взаимодействия',
      );
    } finally {
      close();
    }

    assert.equal(appInternals.canvasZoomAvailable(), true, 'диалог закрыт: полотно снова доступно');
    assert.equal(
      dispatch(keyEvent({ key: '=', code: 'Equal', ctrlKey: true, altKey: true })),
      true,
      'после закрытия Ctrl+Alt+= снова перехватывается',
    );
    assert.ok(
      store.state.canvasZoom > 1,
      `после закрытия масштаб растёт: ${store.state.canvasZoom}`,
    );
  });
});
