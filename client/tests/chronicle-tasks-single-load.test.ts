/**
 * Вход в «Дневник» загружает панель задач один раз (ошибка 5616a8d9).
 *
 * **Что было.** Экран «Дневник» монтируется заранее (рабочее пространство
 * поднимает все виды сразу), и панель «Задачи и напоминания» запускала
 * стартовую загрузку `loadPanel()` ещё до входа в вид. Затем
 * `initialiseChronicle` в конце звала `tasksPanel?.refresh()` — каждый срез
 * `tasks?scope=…` и `reminders` уходили дважды (в логе стенда — по два
 * запроса на срез).
 *
 * **Что стало.** Панель «Дневника» не загружается при монтаже скрытого экрана:
 * первая загрузка — `refresh()` входа в вид (`initialiseChronicle`). Тест
 * монтирует экран в неактивном виде «Карта», входит в «Дневник» и считает
 * запросы: каждый срез и напоминания — по одному; строки первого входа
 * отрисованы, а «Обновить» приносит изменившиеся данные.
 *
 * Экран монтируется целиком на DOM-шиме (`./dom-shim.js`), как
 * `chronicle-default-period.test.ts`.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { type NetworkProperty } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

type Dict = Record<string, unknown>;

const NET = '00000000-0000-4000-8000-0000000000f1';

/** Запросы срезов задач и напоминаний за всё время теста. */
const taskScopes: string[] = [];
let reminderCalls = 0;
/** Текущая выдача `tasks.list` для открытого среза (тест меняет между «Обновить»). */
let openRows: Array<Dict> = [];

/** Строка проекции задачи (постоянный комментарий мысли `t1`). */
function taskRow(text: string): Dict {
  const today = new Date().toISOString().slice(0, 10);
  return {
    comment_id: 'c1',
    line_no: 0,
    text,
    period_from: today,
    period_to: today,
    due: today,
    auto_period: false,
    done: false,
    subject_thoughts: [],
    subject_state: 'active',
    parent_task: null,
    subtask: false,
    revision: 1,
    parsed_revision: 1,
    owner_type: 'thought',
    owner_id: 't1',
    kind: 'chronological',
  };
}

function installShims(bridge: Dict): void {
  (globalThis as Dict).HTMLElement = ShimElement;
  (globalThis as Dict).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    body: new ShimElement('body'),
    documentElement: { style: {}, classList: new ShimElement('html').classList },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: () => null,
    activeElement: null,
    getSelection: () => null,
    contains: (node: unknown) => node !== null && node !== undefined,
  } satisfies Dict;
  const win = ((globalThis as Dict).window ?? ((globalThis as Dict).window = {})) as Dict;
  win.innerWidth = 1400;
  win.innerHeight = 900;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.setInterval = setInterval;
  win.clearInterval = clearInterval;
  win.requestAnimationFrame = (fn: () => void) => {
    fn();
    return 1;
  };
  win.cancelAnimationFrame = () => undefined;
  win.etn = bridge;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.dispatchEvent = () => undefined;
  win.matchMedia = () => ({
    matches: false,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  win.localStorage = { getItem: () => null, setItem: () => undefined, removeItem: () => undefined };
  (globalThis as Dict).ResizeObserver = class {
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
  (globalThis as Dict).localStorage = win.localStorage;
}

installShims({
  ui: { getState: async () => null, setState: async () => undefined },
  tabs: { updateState: async () => undefined, list: async () => [] },
  propertyRegistry: {
    list: async (): Promise<NetworkProperty[]> => [],
  },
  chronicle: {
    query: async () => ({ rows: [], total: 0, warnings: null }),
  },
  chronicleFilters: { list: async () => [] },
  structures: {
    query: async () => ({ items: [{ id: 'home-root' }], total: 1, directions: {}, next_cursor: null }),
  },
  thoughts: {
    get: async () => ({ id: 'home-root' }),
    resolve: async (_networkId: string, ids: string[]) =>
      ids.map((id) => ({ id, title: `Мысль ${id}`, exists: true })),
  },
  savedFilters: { list: async () => [] },
  reminders: {
    list: async () => {
      reminderCalls += 1;
      return { reminders: [], from: null, to: null };
    },
  },
  tasks: {
    list: async (_networkId: string, query: Dict) => {
      const scope = String(query['scope'] ?? '');
      taskScopes.push(scope);
      const items = scope === 'open' ? openRows.map((row) => ({ ...row })) : [];
      return {
        items,
        nested: [],
        cursor: null,
        max_revision: 1,
        total: items.length,
      };
    },
  },
});

const stateMod = await import('../src/renderer/state.js');
const panelMod = await import('../src/renderer/screens/chronicle/filter-panel.js');
const chronicleMod = await import('../src/renderer/screens/chronicle/chronicle.js');
const catalogueMod = await import('../src/renderer/lib/property-catalogue.js');

/** Дождаться асинхронных цепочек загрузки экрана и панели. */
async function flush(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

let mountedScreen: (() => void) | null = null;

function teardownScreen(): void {
  if (mountedScreen !== null) {
    mountedScreen();
    mountedScreen = null;
  }
  panelMod.unmountChronicleFilterPanel();
  catalogueMod.resetPropertyCatalogue();
}

afterEach(() => {
  teardownScreen();
});

describe('«Дневник»: вход загружает панель задач один раз (5616a8d9)', () => {
  it('каждый срез задач и напоминания запрашиваются однократно; строки и «Обновить» работают', async () => {
    taskScopes.length = 0;
    reminderCalls = 0;
    openRows = [taskRow('задача-первого-входа')];

    const tabId = 'tab-single-load';
    stateMod.store.update({
      networkId: NET,
      network: null,
      // Экран «Дневника» смонтирован заранее, а пользователь пока на «Карте».
      activeView: 'map',
      screen: 'workspace',
      tabs: [{ tab_id: tabId, network_id: NET, chronicle_state: null }] as any,
      activeTabId: tabId,
      rtStatusByNetwork: { [NET]: 'connected' },
    } as any);
    const host = new ShimElement('div');
    host.isConnected = true;
    mountedScreen = chronicleMod.mountChronicle(host as unknown as HTMLElement);
    await flush();

    // Вход в «Дневник»: штатная инициализация вида.
    stateMod.store.update({ activeView: 'chronicle' } as any);
    await chronicleMod.ensureChronicleInitialised();
    await flush();

    const scopeCounts: Record<string, number> = {};
    for (const scope of taskScopes) scopeCounts[scope] = (scopeCounts[scope] ?? 0) + 1;
    assert.deepEqual(
      scopeCounts,
      { open: 1, overdue: 1, undated: 1, done: 1 },
      `каждый срез задач запрошен один раз, получено: ${JSON.stringify(scopeCounts)}`,
    );
    assert.equal(reminderCalls, 1, 'напоминания запрошены один раз');

    // Первый вход не оставляет панель пустой: строка отрисована.
    // `renderHtml` кладёт разметку через `innerHTML` (шим HTML не разбирает).
    const textOf = (): string =>
      host
        .querySelectorAll('.ui-task-row-text')
        .map((node) => (node as unknown as { innerHTML?: string }).innerHTML ?? '')
        .join('|');
    assert.ok(
      textOf().includes('задача-первого-входа'),
      `строка задачи первого входа отрисована: «${textOf()}»`,
    );

    // «Обновить» после реального изменения задач приносит новые данные.
    openRows = [taskRow('задача-после-обновления')];
    const refresh = host.querySelector('.ui-task-panel-refresh') as unknown as ShimElement | null;
    assert.ok(refresh, 'кнопка «Обновить» на панели');
    refresh!.click();
    await flush();
    assert.ok(
      textOf().includes('задача-после-обновления'),
      `«Обновить» перечитал панель: «${textOf()}»`,
    );
  });
});
