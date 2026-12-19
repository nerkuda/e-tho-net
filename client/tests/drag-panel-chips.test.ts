/**
 * Чипы панелей — источники перетаскивания на холст (ошибка 10c5bdcf).
 *
 * Заказчик (19.12.2026): перетаскивание облачка из панели закреплённых и
 * полосы истории перестало работать. Спека (элемент 30691be8, §16) требует,
 * чтобы чип и строка дропдауна обеих панелей перетаскивались на холст по общим
 * правилам; канал жеста один — `wireExternalDragSource` фасада
 * `canvas/drag-cloud.ts`.
 *
 * Тест гоняет сами модули панелей (не regex по исходнику): общий DOM-шим,
 * фальшивый мост `window.etn`, реальный store и реальная фабрика облачка.
 * Признак начала жеста — контракт источника (тот же, что у остальных
 * drag-тестов, ошибка 036bdbe6): `mousedown` гасит нативный дефолт и
 * возвращает фокус источнику. Без подключённого канала этих эффектов нет —
 * именно так чип истории вёл себя на HEAD d3fd0f3c.
 *
 * Красная фаза до фикса: кейс «чип истории» падал (`defaultPrevented` false,
 * фокуса нет) — строка дропдауна истории была подключена, а чип полосы нет
 * (потерян при переделке раскладки полосы). Кейс «чип закреплённых» был и
 * остаётся зелёным: он контроль, что тест видит подключённый канал и падение
 * истории — дефект самой панели, а не стенда.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

type AnyRec = Record<string, any>;

const NET = '00000000-0000-4000-8000-0000000000a1';
const TAB = 'tab-A';
const HISTORY_ID = '00000000-0000-4000-8000-0000000000b1';
const PIN_ID = '00000000-0000-4000-8000-0000000000c1';

function thoughtRef(id: string): AnyRec {
  return {
    id,
    title: `Мысль ${id}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    marked_for_deletion: false,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
  };
}

/** Мост: обе панели читают только свои списки и резолв метаданных. */
const bridge: AnyRec = {
  history: {
    list: async () => [{ thoughtId: HISTORY_ID, visitedAt: '' }],
  },
  pins: {
    list: async () => [{ thought_id: PIN_ID, position: 0 }],
  },
  thoughts: {
    resolve: async (_networkId: string, ids: string[]) => ids.map(thoughtRef),
  },
  tabs: { updateState: async () => undefined },
  ui: { setState: async () => undefined },
  logEvent: () => undefined,
};

/**
 * Шимы `document`/`window`/`ResizeObserver`. Ставятся ДО импорта модулей
 * экрана: `lib/etn.ts` читает `window.etn` при каждом обращении, элементы
 * строит `lib/dom.ts` через `document.createElement`.
 */
function installShims(): void {
  (globalThis as AnyRec).HTMLElement = ShimElement;
  (globalThis as AnyRec).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
    getSelection: () => null,
  };
  const win = new ShimElement('window') as unknown as AnyRec;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.etn = bridge;
  (globalThis as AnyRec).window = win;
  (globalThis as AnyRec).ResizeObserver = class {
    observe(): void {
      /* шим: раскладки нет */
    }
    unobserve(): void {
      /* шим */
    }
    disconnect(): void {
      /* шим */
    }
  };
}

/** Дать отработать асинхронной отрисовке панели (чтение → resolve → чипы). */
async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

/** Аргументы окна для `mount*Bar`: сеть открыта, вкладка A, экран карты. */
function workspaceState(): AnyRec {
  return {
    profileId: 'profile-1',
    networkId: NET,
    activeTabId: TAB,
    activeView: 'map',
    screen: 'workspace',
    editorTarget: null,
    selectedLinkId: null,
    focus: null,
    showInactive: false,
    showTrash: true,
    rtStatusByNetwork: { [NET]: 'connected' },
  };
}

/** `mousedown` левой кнопкой по чипу — тот самый вход жеста перетаскивания. */
function pressChip(chip: ShimElement): { defaultPrevented: boolean } {
  const state = { defaultPrevented: false };
  chip.emit('mousedown', {
    button: 0,
    clientX: 5,
    clientY: 5,
    target: chip,
    preventDefault: () => {
      state.defaultPrevented = true;
    },
    stopPropagation: () => undefined,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
  });
  return state;
}

/** Снимает жест, если кейс упал до завершения (модульный `gesture` — на файл). */
function finishDrag(): void {
  const win = (globalThis as AnyRec).window as ShimElement | undefined;
  win?.emit('mouseup', { clientX: 5, clientY: 5, shiftKey: false });
}

afterEach(() => {
  (globalThis as AnyRec).document = undefined;
  (globalThis as AnyRec).window = undefined;
});

describe('чипы панелей начинают жест перетаскивания (10c5bdcf)', () => {
  it('чип полосы истории: mousedown гасит дефолт и возвращает фокус чипу', async () => {
    installShims();
    const { store } = await import('../src/renderer/state.js');
    const { mountHistoryBar } = await import('../src/renderer/screens/history-bar.js');
    store.update(workspaceState());
    const host = new ShimElement('div', 'history-bar');
    const unmount = mountHistoryBar(host as unknown as HTMLElement);
    try {
      await flush();
      const chip = host.findAll('history-cloud')[0];
      assert.ok(chip !== undefined, 'чип истории отрисован');

      const result = pressChip(chip!);

      assert.equal(
        result.defaultPrevented,
        true,
        'mousedown чипа истории не начал жест: канал wireExternalDragSource не подключён — ' +
          'Chromium начнёт выделение текста, а перетаскивание не стартует',
      );
      assert.equal(chip!.focused, true, 'фокус чипа восстановлен — признак начатого жеста');
    } finally {
      unmount();
      finishDrag();
    }
  });

  it('чип закреплённых: mousedown гасит дефолт и возвращает фокус чипу (контроль канала)', async () => {
    installShims();
    const { store } = await import('../src/renderer/state.js');
    const { setQueryData, queryKeys } = await import('../src/renderer/lib/live/index.js');
    const { mountPinnedBar } = await import('../src/renderer/screens/pinned-bar.js');
    store.update(workspaceState());
    setQueryData(queryKeys.pins(), [PIN_ID]);
    const host = new ShimElement('div', 'pinned-bar');
    const unmount = mountPinnedBar(host as unknown as HTMLElement);
    try {
      await flush();
      const chip = host.findAll('pinned-chip')[0];
      assert.ok(chip !== undefined, 'чип закреплённых отрисован');

      const result = pressChip(chip!);

      assert.equal(result.defaultPrevented, true, 'канал перетаскивания чипа закреплённых подключён');
      assert.equal(chip!.focused, true, 'фокус чипа восстановлен');
    } finally {
      unmount();
      finishDrag();
    }
  });
});
