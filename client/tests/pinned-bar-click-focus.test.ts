/**
 * Клики по облачку закреплённой мысли: на карте — фокус, вне карты — прежнее
 * правило (задача 8cbdb6fc).
 *
 * Требование карточки: на экране «Карта мыслей» и одиночный, и двойной клик по
 * облачку закреплённой мысли переводят её в фокус — исключение из общего
 * правила; на всех прочих экранах правило прежнее — одиночный клик открывает
 * мысль в редакторе, двойной переключает на «Карту мыслей» и помещает мысль в
 * фокус.
 *
 * Гоняется сам модуль панели (не regex по исходнику): общий DOM-шим, фальшивый
 * мост `window.etn`, реальный store и реальная фабрика облачка. Одиночный клик
 * фабрика откладывает на `SINGLE_CLICK_DELAY_MS` (окно двойного) — тест ждёт
 * результат по условию, а не по кадрам.
 *
 * Красная фаза до фикса: одиночный клик на карте открывал редактор, но фокус не
 * переводил (кейс «карта, одиночный клик» падал по таймауту ожидания фокуса).
 *
 * Два замечания проверки удерживаются самим файлом: кейс двойного клика ждёт ЗА
 * окно `SINGLE_CLICK_DELAY_MS` (снятая отмена отложенного одиночного клика
 * краснит его), а кейс повторного клика по уже сфокусированной мысли считает
 * входы в редактор (снятый `return` ветки карты краснит его вторым входом).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

type AnyRec = Record<string, any>;

const NET = '00000000-0000-4000-8000-0000000000a1';
const TAB = 'tab-A';
const PIN = '00000000-0000-4000-8000-0000000000c1';
const PIN_TITLE = 'Закреплённая мысль';

interface Calls {
  /** `thoughts.focus` по порядку — какие мысли просили в фокус. */
  focus: string[];
  /** `tabs.updateState` по порядку — `view_mode` показывает смену экрана. */
  tabWrites: Array<{ tabId: string; patch: AnyRec }>;
  /** `history.rotate` — любые записи истории посещений. */
  rotates: string[];
}

const calls: Calls = { focus: [], tabWrites: [], rotates: [] };

/**
 * Журнальные метки окна (`window.etn.logEvent`) — по ним видно вход в редактор:
 * открытие мысли без действия редактор помечает `ui.focus.noop`.
 */
const journal: Array<{ name: string; data: AnyRec | undefined }> = [];

/** Плоский список закреплённых, который отдаёт фейковый сервер. */
let pinnedIds: string[] = [PIN];

function thoughtRef(id: string): AnyRec {
  return {
    id,
    title: id === PIN ? PIN_TITLE : `Мысль ${id}`,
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

/** Полная мысль для `thoughts.get` (редактор запрашивает сущность). */
function fullThought(id: string): AnyRec {
  return {
    ...thoughtRef(id),
    is_protected: false,
    is_root: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/** Ответ `thoughts.focus` — форма, которую ждёт публикация окрестности. */
function focusResponse(id: string): AnyRec {
  const sort = { sort: 'alpha', order: 'asc' };
  return {
    focused: fullThought(id),
    parents: [],
    children: [],
    siblings: [],
    edges: [],
    sorts: { parents: sort, children: sort, siblings: sort },
  };
}

const bridge: AnyRec = {
  pins: {
    list: async () => pinnedIds.map((thoughtId) => ({ thought_id: thoughtId, position: 0 })),
  },
  thoughts: {
    resolve: async (_networkId: string, ids: string[]) => ids.map(thoughtRef),
    get: async (_networkId: string, id: string) => fullThought(id),
    focus: async (_networkId: string, id: string) => {
      calls.focus.push(id);
      return focusResponse(id);
    },
  },
  tabs: {
    updateState: async (tabId: string, patch: AnyRec) => {
      calls.tabWrites.push({ tabId, patch });
    },
  },
  history: {
    rotate: async (oldId: string) => {
      calls.rotates.push(oldId);
    },
  },
  ui: { setState: async () => undefined },
  logEvent: (name: string, data?: AnyRec) => {
    journal.push({ name, data });
  },
};

/**
 * Шимы `document`/`window`/`ResizeObserver`. Ставятся ДО первого импорта
 * модулей экрана: `lib/etn.ts` читает `window.etn` при каждом обращении,
 * элементы строит `lib/dom.ts` через `document.createElement`, а ленивые
 * импорты редактора/экрана карты читают `window.setTimeout`.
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
  const win = ((globalThis as AnyRec).window ?? ((globalThis as AnyRec).window = {})) as AnyRec;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.etn = bridge;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  // Наблюдатель ширины в шиме не нужен: раскладки нет, чипы не переносятся.
  (globalThis as AnyRec).ResizeObserver = class {
    observe(): void {
      /* шим */
    }
    unobserve(): void {
      /* шим */
    }
    disconnect(): void {
      /* шим */
    }
  };
}

installShims();

const { store } = await import('../src/renderer/state.js');
const { setQueryData, queryKeys } = await import('../src/renderer/lib/live/index.js');
const { mountPinnedBar } = await import('../src/renderer/screens/pinned-bar.js');
// Окно отложенного одиночного клика — из фабрики облачка, без магического числа.
const { SINGLE_CLICK_DELAY_MS } = await import('../src/renderer/lib/thought-cloud.js');

/** Дать отработать асинхронным чтениям/микрозадачам ленивых импортов. */
async function flush(): Promise<void> {
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
  for (let index = 0; index < 6; index += 1) await new Promise((resolve) => setTimeout(resolve, 0));
  for (let index = 0; index < 30; index += 1) await Promise.resolve();
}

/** Ждать условие (не кадры): таймеры одиночного клика и фокус асинхронны. */
async function waitFor(check: () => boolean, what: string, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) assert.fail(`не дождались: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/** Монтаж панели на заданном экране; `null`-фокус и пустой редактор. */
async function mountBar(activeView: 'map' | 'structures'): Promise<{
  chip: ShimElement;
  opened: string[];
  unmount: () => void;
}> {
  pinnedIds = [PIN];
  store.update({
    profileId: 'profile-1',
    networkId: NET,
    activeTabId: TAB,
    activeView,
    screen: 'workspace',
    editorTarget: null,
    selectedLinkId: null,
    focus: null,
    showInactive: false,
    showTrash: true,
    rtStatusByNetwork: { [NET]: 'connected' },
  } as AnyRec);
  // Срез `pins` — кэш слоя: панель читает порядок отсюда, метаданные — с сервера.
  setQueryData(queryKeys.pins(), [PIN]);
  const host = new ShimElement('div', 'pinned-bar');
  const unmount = mountPinnedBar(host as unknown as HTMLElement);
  // Редактор открывается синхронным store-тиком и может быть затёрт следующим
  // шагом установки фокуса (фокус снимает `editorTarget`) — поэтому факт
  // открытия ловим подпиской, а не итоговым состоянием.
  const opened: string[] = [];
  const unsubscribe = store.subscribe(() => {
    const target = store.state.editorTarget;
    if (target !== null && target.kind === 'thought' && !opened.includes(target.id)) {
      opened.push(target.id);
    }
  });
  await flush();
  const chip = host.findAll('pinned-chip')[0];
  assert.ok(chip !== undefined, 'чип закреплённой мысли отрисован');
  return {
    chip: chip!,
    opened,
    unmount: () => {
      unsubscribe();
      unmount();
    },
  };
}

/** Событие мыши с флагами модификаторов, как их читает фабрика жестов. */
function mouseEvent(init: AnyRec = {}): AnyRec {
  return {
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    ...init,
  };
}

/** Событие клавиатуры для element-scoped жестов облачка. */
function keyEvent(init: AnyRec = {}): AnyRec {
  return {
    key: 'Enter',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    isComposing: false,
    preventDefault: () => undefined,
    stopPropagation: () => undefined,
    stopImmediatePropagation: () => undefined,
    ...init,
  };
}

/** Сверки, общие для «фокус на карте»: экран не переключался. */
function assertNoViewSwitch(): void {
  assert.deepEqual(
    calls.tabWrites.filter((write) => 'view_mode' in write.patch),
    [],
    'на самой карте смена вида не пишется — setActiveView(map) выходит сразу',
  );
}

/** Мысль в фокусе карты (`null` — фокуса нет). */
function focusedId(): string | null {
  return store.state.focus?.focused.id ?? null;
}

/**
 * Число входов в редактор без действия — ранних выходов `openThoughtInEditor`
 * (мысль уже в фокусе и уже показана): редактор помечает такой вход меткой
 * `ui.focus.noop`. Метка с `reason: 'focus_in_flight'` — дедупликация установки
 * фокуса (`app.ts`), это не вход в редактор и здесь не считается.
 */
function editorEntriesWithoutAction(): number {
  return journal.filter(
    (row) => row.name === 'ui.focus.noop' && row.data?.['reason'] === undefined,
  ).length;
}

/** Текущая панель кейса: снимается в `afterEach` (у панели модульные `host`). */
let activeUnmount: (() => void) | null = null;

afterEach(() => {
  activeUnmount?.();
  activeUnmount = null;
  calls.focus = [];
  calls.tabWrites = [];
  calls.rotates = [];
  journal.length = 0;
  store.update({
    networkId: null,
    focus: null,
    editorTarget: null,
    selectedLinkId: null,
  } as AnyRec);
  (globalThis as AnyRec).document.body = new ShimElement('body');
});

async function mountCase(
  view: 'map' | 'structures',
): Promise<Awaited<ReturnType<typeof mountBar>>> {
  activeUnmount?.();
  activeUnmount = null;
  const harness = await mountBar(view);
  activeUnmount = harness.unmount;
  return harness;
}

describe('закреплённые мысли: клик на карте и вне неё (задача 8cbdb6fc)', () => {
  it('карта, одиночный клик: мысль в фокусе, редактор открыт, экран тот же', async () => {
    const harness = await mountCase('map');
    await flush();
    harness.chip.dispatch('click', mouseEvent());
    await waitFor(() => focusedId() === PIN, 'карта: одиночный клик перевёл мысль в фокус');
    await flush();

    assert.deepEqual(harness.opened, [PIN], 'мысль открыта в редакторе');
    assert.equal(store.state.activeView, 'map', 'экран остался «Картой мыслей»');
    assertNoViewSwitch();
    assert.deepEqual(calls.focus, [PIN], 'фокус запрошен ровно один раз');
  });

  it('карта, двойной клик: мысль в фокусе, отложенный одиночный не дублирует действие', async () => {
    const harness = await mountCase('map');
    await flush();
    harness.chip.dispatch('click', mouseEvent());
    harness.chip.dispatch('dblclick', mouseEvent());
    await waitFor(() => focusedId() === PIN, 'карта: двойной клик перевёл мысль в фокус');
    // Ждём ЗА окно отложенного одиночного клика: иначе снятая отмена в
    // `dblclick` фабрики срабатывает уже после проверок, и кейс остаётся
    // зелёным. Действие отложенного клика после окна видно по `calls.focus`.
    await new Promise((resolve) => setTimeout(resolve, SINGLE_CLICK_DELAY_MS + 40));
    await flush();

    assert.deepEqual(harness.opened, [PIN], 'мысль открыта в редакторе');
    assert.equal(store.state.activeView, 'map', 'экран остался «Картой мыслей»');
    assertNoViewSwitch();
    assert.deepEqual(calls.focus, [PIN], 'фокус запрошен ровно один раз — без повтора одиночного');
  });

  it('карта, повторный клик по сфокусированной мысли: вход в редактор один', async () => {
    const harness = await mountCase('map');
    // Мысль уже в фокусе, редактор следует за фокусом (цель не выставлена):
    // клик по её облачку не даёт действия, но вход в редактор обязан быть один.
    store.update({ focus: focusResponse(PIN), editorTarget: null } as AnyRec);
    await flush();
    harness.chip.dispatch('click', mouseEvent());
    await waitFor(() => calls.focus.length > 0, 'карта: фокус уже стоящей мысли подтверждён');
    await flush();

    assert.deepEqual(calls.focus, [PIN], 'фокус подтверждён ровно одним запросом');
    assert.deepEqual(harness.opened, [], 'редактор уже следует за фокусом — новых целей нет');
    // Ветка карты обязана выйти, а не провалиться дальше в общий вход: снятый
    // `return` в `openPinnedEntry` даёт второй вход в редактор и вторую метку.
    assert.equal(editorEntriesWithoutAction(), 1, 'вход в редактор один — ветка карты вышла');
    assertNoViewSwitch();
  });

  it('карта, Enter на чипе: клавиатурный эквивалент одиночного клика тоже фокусирует', async () => {
    const harness = await mountCase('map');
    await flush();
    harness.chip.dispatch('keydown', keyEvent());
    await waitFor(() => focusedId() === PIN, 'карта: Enter перевёл мысль в фокус');
    await flush();

    assert.equal(store.state.activeView, 'map');
    assertNoViewSwitch();
  });

  it('«Структуры», одиночный клик: редактор открыт, фокус карты не изменился', async () => {
    const harness = await mountCase('structures');
    await flush();
    harness.chip.dispatch('click', mouseEvent());
    await waitFor(
      () =>
        store.state.editorTarget !== null &&
        store.state.editorTarget.kind === 'thought' &&
        store.state.editorTarget.id === PIN,
      '«Структуры»: одиночный клик открыл мысль в редакторе',
    );
    await flush();

    assert.equal(focusedId(), null, 'фокус карты не тронут');
    assert.deepEqual(calls.focus, [], 'фокус не запрашивался');
    assert.equal(store.state.activeView, 'structures', 'экран не переключался');
    assertNoViewSwitch();
  });

  it('«Структуры», двойной клик: экран «Карта мыслей» и мысль в фокусе', async () => {
    const harness = await mountCase('structures');
    await flush();
    harness.chip.dispatch('click', mouseEvent());
    harness.chip.dispatch('dblclick', mouseEvent());
    await waitFor(
      () => store.state.activeView === 'map' && focusedId() === PIN,
      '«Структуры»: двойной клик открыл карту и поставил мысль в фокус',
    );
    await flush();

    assert.deepEqual(
      calls.tabWrites.filter((write) => 'view_mode' in write.patch).map((write) => write.patch),
      [{ view_mode: 'map' }],
      'смена экрана сохранена в tab-состоянии',
    );
    assert.deepEqual(calls.focus, [PIN], 'фокус запрошен ровно один раз');
  });
});
