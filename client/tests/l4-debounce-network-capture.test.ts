/**
 * Отложенные записи L4 захватывают сеть и payload при планировании (ошибка
 * `b48d4737`, класс `ceb98de2`).
 *
 * Симптом класса: правка, отложенная debounce-таймером, читает сеть в момент
 * записи; уход `Ctrl+Tab` на другую вкладку сети раньше таймера уводит запись в
 * чужую сеть, а в своей теряет настройку. Смоук-случай — заголовок карточки
 * публикации; здесь — тот же корень у L4-настроек, которые хранятся по сети.
 *
 * Контракт:
 *  1. масштаб холста: значение и сеть фиксируются на `applyCanvasZoom`;
 *  2. геометрия панелей: полный payload и сеть — на `scheduleLayoutPersist`;
 *  3. высоты списков: карта и сеть — на `saveListClamp`, запись расщепляется
 *     на `editor_list_heights` / `chronicle_list_heights` уже по снимку;
 *  4. приватные пути редактора (вкладка, свёрнутые группы) — поведенческие
 *     пробы на смонтированном редакторе: pending payload — снимок момента
 *     планирования, сеть — сеть планирования (замечание 2 проверки
 *     `47582f22-c542-4986-b2de-4cef45dd73d7`; раньше здесь читались подстроки
 *     исходника, и возврат чтения payload в момент записи проходил зелёным);
 *  5. панель задач: смонтированная компонента планирует высоту слайдера и
 *     несёт payload снимка даже при уже поставленном в очередь таймере
 *     (сворачивание панели меняет настройку, но не снимок).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CANVAS_TOP_SPLIT_DEFAULT, UI_STATE_KEY } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

interface WriteCall {
  networkId: string;
  key: string;
  payload: string;
}

const writes: WriteCall[] = [];

/** Отложенная загрузка сохранённой вкладки редактора: ответ отдаёт тест. */
let resolveActiveTabLoad: ((value: string | null) => void) | null = null;

/** Минимум глобалей: store/i18n и `window.etn.ui.setState` пишут в журнал. */
function installShim(): void {
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).Node = ShimElement;
  // Редактору и его каркасу нужны браузерные глобали, которых нет в Node.
  (globalThis as any).Window = class Window {};
  (globalThis as any).MutationObserver = class {
    observe(): void {}
    disconnect(): void {}
    takeRecords(): unknown[] {
      return [];
    }
  };
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void): number => {
    cb();
    return 0;
  };
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  const doc = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    head: new ShimElement('head'),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => true,
    activeElement: null,
    querySelector: () => null,
    querySelectorAll: () => [],
    defaultView: undefined as unknown,
    getSelection: () => null,
    hasFocus: () => false,
    nodeType: 9,
    contains: () => false,
  };
  (globalThis as any).document = doc;
  (ShimElement.prototype as any).ownerDocument = doc;
  const ls = new Map<string, string>();
  (globalThis as any).localStorage = {
    getItem: (k: string) => ls.get(k) ?? null,
    setItem: (k: string, v: string) => void ls.set(k, v),
    removeItem: (k: string) => void ls.delete(k),
    clear: () => void ls.clear(),
    key: (i: number) => [...ls.keys()][i] ?? null,
    get length() {
      return ls.size;
    },
  };
  const win = ((globalThis as any).window ??= {}) as Record<string, any>;
  win['document'] = doc;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => true;
  const ui = {
    // `editor.ts` при монтировании читает сохранённую вкладку: ответ выдаёт
    // тест, чтобы поздняя загрузка легла в окно отложенной записи.
    getState: (_networkId: string, key: string): Promise<string | null> => {
      if (key !== 'editor_active_tab') return Promise.resolve(null);
      return new Promise<string | null>((resolve) => {
        resolveActiveTabLoad = resolve;
      });
    },
    setState: async (networkId: string, key: string, payload: string) => {
      writes.push({ networkId, key, payload });
    },
  };
  win.etn = { ui };
  doc.defaultView = win;
}

installShim();

const { store } = await import('../src/renderer/state.js');
const { applyCanvasZoom } = await import('../src/renderer/canvas/canvas-zoom.js');
const { scheduleLayoutPersist } = await import('../src/renderer/screens/editor-resizer.js');
const { initListClamps, saveListClamp } = await import('../src/renderer/editor/list-heights.js');

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('L4: отложенная запись несёт сеть и payload момента планирования', () => {
  it('масштаб холста уходит в сеть, где его изменили', async () => {
    writes.length = 0;
    store.update({ networkId: 'net-A', canvasZoom: 1 });
    applyCanvasZoom('in');
    // Уход Ctrl+Tab: store уже в новой сети, таймер ещё не сработал.
    store.update({ networkId: 'net-B', canvasZoom: 1 });
    await sleep(500);

    assert.deepEqual(
      writes,
      [{ networkId: 'net-A', key: 'canvas_zoom', payload: '1.05' }],
      'масштаб записан в свою сеть, чужая не получила чужое значение',
    );
  });

  it('геометрия панелей уходит в свою сеть полным снимком', async () => {
    writes.length = 0;
    store.update({
      networkId: 'net-A',
      editorW: 510,
      editorH: 310,
      selectionW: 230,
      usageW: 210,
      eventAreaW: 270,
    });
    scheduleLayoutPersist();
    store.update({
      networkId: 'net-B',
      editorW: 700,
      editorH: 400,
      selectionW: 300,
      usageW: 300,
      eventAreaW: 400,
    });
    await sleep(500);

    assert.deepEqual(
      writes.map((w) => w.networkId),
      ['net-A'],
      'запись адресована сети, где тянули сплиттер',
    );
    assert.deepEqual(JSON.parse(writes[0]?.payload ?? '{}'), {
      w: 510,
      h: 310,
      s: 230,
      u: 210,
      e: 270,
    });
  });

  it('высоты списков расщепляются по снимку момента планирования', async () => {
    writes.length = 0;
    initListClamps({});
    store.update({ networkId: 'net-A' });
    saveListClamp('props', 120);
    saveListClamp('chronicle.today', 90);
    store.update({ networkId: 'net-B' });
    await sleep(400);

    assert.deepEqual(
      writes.map((w) => [w.networkId, w.key]),
      [
        ['net-A', 'editor_list_heights'],
        ['net-A', 'chronicle_list_heights'],
      ],
      'обе части настройки записаны в сеть, где их меняли',
    );
    assert.deepEqual(JSON.parse(writes[0]?.payload ?? '{}'), { props: 120 });
    assert.deepEqual(JSON.parse(writes[1]?.payload ?? '{}'), { 'chronicle.today': 90 });
  });

  it('доли зон уходят в сеть и payload момента планирования', async () => {
    const { mountZoneSplitters } = await import('../src/renderer/canvas/zone-splitters.js');
    writes.length = 0;
    store.update({ networkId: 'net-A', zoneTopSplit: 0.3, zoneChildrenShare: 0.4 });
    const el = (): HTMLElement => new ShimElement('div') as unknown as HTMLElement;
    const vertical = new ShimElement('div');
    const teardown = mountZoneSplitters({
      host: el(),
      top: el(),
      focusRow: el(),
      vertical: vertical as unknown as HTMLElement,
      horizontal: el(),
    });
    // Двойной клик по вертикальному сплиттеру: сброс доли к дефолту + запись.
    vertical.emit('dblclick');
    // Открытие другой сети: в store уже ЕЁ доли зон, таймер прежней не истёк.
    store.update({ networkId: 'net-B', zoneTopSplit: 0.9, zoneChildrenShare: 0.1 });
    await sleep(500);
    teardown();

    assert.deepEqual(
      writes,
      [
        {
          networkId: 'net-A',
          key: UI_STATE_KEY.CANVAS_LAYOUT,
          payload: JSON.stringify({
            topSplit: CANVAS_TOP_SPLIT_DEFAULT,
            childrenShare: 0.4,
          }),
        },
      ],
      'запись ушла в сеть, где тянули сплиттер, со снимком payload момента планирования',
    );
  });

  it('вкладка редактора: payload — выбор момента планирования, сеть — своя', async () => {
    const { mountEditor, editorInternals } = await import('../src/renderer/editor/editor.js');
    writes.length = 0;
    store.update({ networkId: 'net-A', focus: null, editorTarget: null });
    // Контракт порядка: это ПЕРВОЕ монтирование редактора в файле — только оно
    // запрашивает сохранённую вкладку (`loadActiveTab` одноразовый), и ответ
    // этой загрузки отдаёт тест (гонка поздней загрузки сохранённой вкладки).
    // Новый кейс с `mountEditor` выше по файлу сломает гонку.
    mountEditor(new ShimElement('div') as unknown as HTMLElement);
    // Монтирование запросило сохранённую вкладку — ответ ещё в пути. Пока он
    // не пришёл, пользователь выбирает «Свойства»: запись планируется.
    editorInternals.activateTab('properties');
    const resolveLoad = resolveActiveTabLoad;
    assert.ok(resolveLoad !== null, 'монтирование запросило сохранённую вкладку — ответ управляем');
    // Поздний ответ сохранённой вкладки меняет модульное состояние, но НЕ
    // перепланирует запись: payload обязан остаться снимком планирования.
    resolveLoad('metadata');
    await Promise.resolve();
    await Promise.resolve();
    store.update({ networkId: 'net-B' });
    await sleep(320);

    assert.deepEqual(
      writes,
      [{ networkId: 'net-A', key: UI_STATE_KEY.EDITOR_ACTIVE_TAB, payload: 'properties' }],
      'отложенная вкладка ушла в свою сеть с выбором момента планирования',
    );
  });

  it('свёрнутые группы: payload снимка не подменяется открытием другой сети', async () => {
    const { mountEditor } = await import('../src/renderer/editor/editor.js');
    const { groupSection, setGroupExpanded } = await import('../src/renderer/editor/group.js');
    writes.length = 0;
    store.update({ networkId: 'net-A', focus: null, editorTarget: null, collapsedGroups: {} });
    mountEditor(new ShimElement('div') as unknown as HTMLElement);
    // Хук персиста свёрнутости ставит mountEditor; группу строим сами — DOM
    // вкладок в шиме не нужен, персист идёт через тот же хук.
    const group = groupSection({
      id: 'probe-group',
      title: 'Проба',
      buildBody: () => new ShimElement('div') as unknown as HTMLElement,
    });
    assert.equal(setGroupExpanded(group, false, { persist: true }), true, 'группа свёрнута');
    // openNetwork другой сети: её значения сворачивания уже в store.
    store.update({ networkId: 'net-B', collapsedGroups: { 'other-group': true } });
    await sleep(400);

    assert.deepEqual(
      writes,
      [
        {
          networkId: 'net-A',
          key: UI_STATE_KEY.EDITOR_COLLAPSED_GROUPS,
          payload: JSON.stringify({ 'probe-group': true }),
        },
      ],
      'свёрнутость ушла в свою сеть со снимком, а не с состоянием новой сети',
    );
  });

  it('настройки панели задач несут payload снимка, даже если таймер уже в очереди', async () => {
    const { mountTaskList } = await import('../src/renderer/lib/ui/task-list.js');
    writes.length = 0;
    store.update({ networkId: 'net-A' });
    const handle = mountTaskList(new ShimElement('div') as unknown as HTMLElement, {
      source: { kind: 'period', getPeriod: () => ({ from: '2026-12-08', to: '2026-12-08' }) },
      view: {
        doneSection: 'toggle',
        renderText: (node: HTMLElement) => {
          void node;
        },
      },
      persistence: { uiStateKey: 'task_panel_settings' },
    });
    // Настройки панели прочитаны (серверных строк в шиме нет — панель пустая).
    await sleep(10);
    const win = (globalThis as any).window as Record<string, any>;
    const realSetTimeout = win.setTimeout;
    const realClearTimeout = win.clearTimeout;
    /** Таймеры, уже поставленные в очередь: `clearTimeout` их не снимает. */
    const queued: Array<() => void> = [];
    win.setTimeout = (cb: () => void): number => {
      queued.push(cb);
      return queued.length;
    };
    win.clearTimeout = (): void => undefined;
    try {
      // Драг слайдера: payload и сеть снимаются при планировании.
      handle.setPanelHeight(420);
      // Последний запланированный таймер — дебаунс записи (число не сверяем:
      // кейс не должен зависеть от PERSIST_DEBOUNCE_MS).
      const pending = queued[queued.length - 1];
      assert.ok(pending !== undefined, 'запись высоты запланирована на дебаунсе');
      // Сворачивание панели меняет настройку сразу, но callback записи уже в
      // очереди: он обязан нести снимок планирования, а не текущее состояние.
      handle.setPanelCollapsed(true);
      // Уход в другую сеть до срабатывания таймера: запись — в сеть захвата.
      store.update({ networkId: 'net-B' });
      pending();
      assert.deepEqual(
        writes,
        [
          {
            networkId: 'net-A',
            key: 'task_panel_settings',
            payload: JSON.stringify({ showDone: false, collapsed: { panel: true }, height: 420 }),
          },
          {
            networkId: 'net-A',
            key: 'task_panel_settings',
            payload: JSON.stringify({ showDone: false, collapsed: {}, height: 420 }),
          },
        ],
        'отложенная запись несёт payload момента планирования, а не состояние на момент срабатывания',
      );
    } finally {
      win.setTimeout = realSetTimeout;
      win.clearTimeout = realClearTimeout;
      handle.destroy();
    }
  });
});
