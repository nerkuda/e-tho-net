/**
 * Контекстное меню date-чипа в строке панели «Задачи и напоминания» (ошибка
 * `2faeff9d`).
 *
 * **Что было.** «Перенести на завтра» из меню чипа в строке панели «Дневника»
 * уходило серверной операцией `PATCH /tasks`, но панель не знала, что запись
 * сделана ЕЮ: эхо `comment.updated` (сервер публикует его ДО ответа) приходило
 * как чужое изменение, строка серела, а текст и подпись date-чипа оставались
 * прежними до ручного «Обновить».
 *
 * **Что стало.** Перенос чипа в строке панели — СВОЯ команда строки: панель
 * перечитывает запись точечно (`GET /tasks?comment_id=`), строка не серая,
 * подпись чипа обновляется сразу, а смена срока поднимает маркер «Обновить»
 * (0e85b66e, уточнения 2026-11-18). Чип в ленте (не строка панели) остаётся
 * внешним изменением записи: серая строка до «Обновить».
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Минимальный `CustomEvent`: шиму нужен `type`/`bubbles`, продукту — `detail`. */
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

/** Установить DOM-глобалы до импорта модулей рендерера. */
function shimDom(): ShimElement {
  const body = new ShimElement('body');
  const ls = new Map<string, string>();
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).CustomEvent = ShimCustomEvent;
  (globalThis as any).getComputedStyle = () => ({ paddingLeft: '0px', paddingRight: '0px' });
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    createTextNode: (text: string) => new ShimElement('#text', undefined, text),
    documentElement: new ShimElement('html'),
    head: new ShimElement('head'),
    body,
    activeElement: null,
    addEventListener: (): void => undefined,
    removeEventListener: (): void => undefined,
    dispatchEvent: (): boolean => true,
    querySelector: (): null => null,
    querySelectorAll: (): [] => [],
    contains: (node: unknown) => body.contains(node as ShimElement | null),
    getSelection: () => null,
    hasFocus: () => false,
  };
  (ShimElement.prototype as any).ownerDocument = (globalThis as any).document;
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
  (globalThis as any).ResizeObserver = class {
    observe(): void {
      /* no-op */
    }
    unobserve(): void {
      /* no-op */
    }
    disconnect(): void {
      /* no-op */
    }
  };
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
  win.document = (globalThis as any).document;
  win.getSelection = () => null;
  win.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
  win.cancelAnimationFrame = (id: any) => clearTimeout(id);
  return body;
}

/** Дождаться асинхронных цепочек загрузки и перечитывания панели. */
async function flush(): Promise<void> {
  for (let i = 0; i < 16; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/** Подождать окно дебаунса автоперечитывания (150 мс) с запасом. */
async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

const NET = 'n1';
const PERIOD = { from: '2026-11-10', to: '2026-11-12' };
const INITIAL_DATE = '2026-11-10';
const MOVED_DATE = '2026-11-11';
const INITIAL_BODY = `- [ ] задача [[${INITIAL_DATE}]]`;

/** Строка проекции задачи-источника `c1` (одна строка, задача). */
function taskRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    comment_id: 'c1',
    line_no: 0,
    text: `задача [[${INITIAL_DATE}]]`,
    period_from: INITIAL_DATE,
    period_to: INITIAL_DATE,
    due: INITIAL_DATE,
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
    ...overrides,
  };
}

/** Сдвиг календарной даты `YYYY-MM-DD` на дни (UTC-арифметика теста). */
function shiftDay(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

interface ServerState {
  body: string;
  version: number;
  rows: Array<Record<string, unknown>>;
  seq: number;
  listCalls: Array<Record<string, unknown>>;
  patchCalls: Array<Record<string, unknown>>;
  updateCalls: Array<{ id: string; changes: { body_md?: string }; version: number }>;
}

/** Подставной сервер: мутирует запись и публикует `comment.updated` ДО ответа. */
function makeServer(): ServerState {
  return {
    body: INITIAL_BODY,
    version: 1,
    rows: [taskRow()],
    seq: 0,
    listCalls: [],
    patchCalls: [],
    updateCalls: [],
  };
}

/** Событие `comment.updated` записи-источника через реальный роутер. */
async function emitCommentUpdated(state: ServerState, id: string, version: number): Promise<void> {
  const { routeRealtimeEvent } = await import('../src/renderer/lib/live/event-router.js');
  state.seq += 1;
  routeRealtimeEvent({
    type: 'comment.updated',
    seq: state.seq,
    ts: '2026-11-20T09:00:00.000Z',
    actor: { user_id: 'u1', client_id: 'клиент' },
    network_id: NET,
    audience: 'network',
    data: {
      id,
      kind: 'chronological',
      version,
      changes: { body_md: state.body },
      owner_type: 'thought',
      owner_id: 't1',
    },
    layer_id: '00000000-0000-0000-0000-000000000000',
  } as any);
}

/** Подменить мост `etn` и поднять состояние подставного сервера. */
function installApi(state: ServerState): void {
  const api = {
    ui: { getState: async () => null, setState: async () => undefined },
    tasks: {
      list: async (_networkId: string, query: Record<string, unknown> = {}) => {
        state.listCalls.push(query);
        if (typeof query['comment_id'] === 'string') {
          const items = state.rows
            .filter((row) => row['comment_id'] === query['comment_id'])
            .map((row) => ({ ...row }));
          return {
            items,
            nested: [],
            cursor: null,
            max_revision: state.version,
            total: items.length,
          };
        }
        if (typeof query['thought_id'] === 'string') {
          const items = state.rows.map((row) => ({ ...row }));
          return { items, nested: [], cursor: null, max_revision: state.version };
        }
        const scope = query['scope'];
        const items =
          scope === 'done'
            ? state.rows.filter((row) => row['done'] === true)
            : scope === 'overdue' || scope === 'undated'
              ? []
              : state.rows.filter((row) => row['done'] !== true);
        return {
          items: items.map((row) => ({ ...row })),
          nested: [],
          cursor: null,
          max_revision: state.version,
          total: items.length,
        };
      },
      patch: async (_networkId: string, input: Record<string, unknown>) => {
        state.patchCalls.push(input);
        const ops = (input['ops'] ?? []) as Array<Record<string, unknown>>;
        const results: Array<Record<string, unknown>> = [];
        const revisions: Array<{ id: string; version: number }> = [];
        for (const op of ops) {
          const id = String(op['comment_id']);
          const lineNo = Number(op['line_no']);
          if (op['action'] === 'move' && typeof op['days'] === 'number') {
            const days = op['days'] as number;
            const row = state.rows.find(
              (item) => item['comment_id'] === id && item['line_no'] === lineNo,
            );
            if (row !== undefined) {
              const next = shiftDay(String(row['due']), days);
              row['text'] = String(row['text']).replace(INITIAL_DATE, next);
              row['due'] = next;
              row['period_from'] = next;
              row['period_to'] = next;
              state.body = state.body.replace(INITIAL_DATE, next);
            }
          }
          state.version += 1;
          const version = state.version;
          for (const row of state.rows) {
            if (row['comment_id'] === id) {
              row['revision'] = version;
              row['parsed_revision'] = version;
            }
          }
          // Сервер публикует `comment.updated` ДО ответа на запись.
          await emitCommentUpdated(state, id, version);
          results.push({ comment_id: id, line_no: lineNo, ok: true });
          revisions.push({ id, version });
        }
        return { results, revisions };
      },
    },
    comments: {
      get: async (_networkId: string, id: string) => ({
        id,
        body_md: state.body,
        version: state.version,
      }),
      update: async (
        _networkId: string,
        id: string,
        changes: { body_md?: string },
        version: number,
      ) => {
        state.updateCalls.push({ id, changes, version });
        state.version += 1;
        if (changes.body_md !== undefined) state.body = changes.body_md;
        await emitCommentUpdated(state, id, state.version);
        return { id, body_md: state.body, version: state.version };
      },
    },
    reminders: { list: async () => ({ reminders: [], from: null, to: null }) },
    thoughts: { get: async (_networkId: string, id: string) => ({ id, title: `Мысль ${id}` }) },
    publications: { get: async (_networkId: string, id: string) => ({ id, title: id }) },
  };
  (globalThis as any).etn = api;
  ((globalThis as any).window as Record<string, any>)['etn'] = api;
}

/**
 * Нарисовать текст строки панели с date-чипом: ровно то, что видит
 * пользователь подписью чипа ([data-wiki-date]).
 */
function renderTextWithDateChip(node: any, item: { text: string }): void {
  node.textContent = '';
  const matches = [...item.text.matchAll(/\[\[(\d{4}-\d{2}-\d{2})\]\]/g)];
  node.append(document.createTextNode(item.text.replace(/\s*\[\[\d{4}-\d{2}-\d{2}\]\]/g, '')));
  for (const match of matches) {
    const chip = document.createElement('span');
    chip.setAttribute('class', 'wiki-link wiki-link-date');
    chip.setAttribute('data-wiki-date', match[1]!);
    chip.textContent = match[1]!;
    node.append(chip);
  }
}

interface Harness {
  host: ShimElement;
  state: ServerState;
  refresh(): ShimElement;
  row(key?: string): ShimElement;
  chipDate(): string | null;
  /** То же, что делает контекстное меню чипа в строке панели. */
  moveFromPanelChip(days: number): Promise<void>;
  /** То же для чипа той же строки в ленте/просмотре (не строка панели). */
  moveFromFeedChip(days: number): Promise<void>;
  settle(): Promise<void>;
  destroy(): void;
}

/** Смонтировать панель «Задачи и напоминания» (`period` — Дневник или `thought`). */
async function setup(
  source: { kind: 'period'; getPeriod: () => { from: string; to: string } } | { kind: 'thought'; ownerId: string } = {
    kind: 'period',
    getPeriod: () => PERIOD,
  },
  autoRefresh = false,
): Promise<Harness> {
  const body = shimDom();
  const state = makeServer();
  if (source.kind === 'thought') {
    // Строка зоны «Задачи» принадлежит мысли-владельцу (`thought_id=t1`).
    state.rows = [taskRow({ subject_thoughts: ['t1'] })];
  }
  installApi(state);
  const { store } = await import('../src/renderer/state.js');
  store.update({ networkId: NET, showInactive: true } as any);
  const { resetEventRouter } = await import('../src/renderer/lib/live/event-router.js');
  resetEventRouter();
  const { mountTaskList } = await import('../src/renderer/lib/ui/task-list.js');
  const { __testing } = await import('../src/renderer/editor/date-chip-menu.js');

  const host = new ShimElement('div');
  const handle = mountTaskList(host as unknown as HTMLElement, {
    source,
    view: {
      headless: true,
      reminders: source.kind === 'period',
      doneSection: source.kind === 'period' ? 'toggle' : 'collapsed',
      ...(autoRefresh ? { autoRefreshOnCommentChange: true } : {}),
      renderText: renderTextWithDateChip,
    },
  });
  await flush();

  const rowOf = (key = 'c1:0'): ShimElement => {
    const row = host
      .querySelectorAll('[data-row-key]')
      .find((node) => node.getAttribute('data-row-key') === key);
    assert.ok(row, `строка ${key} есть на панели`);
    return row!;
  };
  const chipOf = (): ShimElement => {
    const chip = rowOf().querySelector('.wiki-link-date');
    assert.ok(chip, 'date-чип в тексте строки панели');
    return chip!;
  };

  return {
    host,
    state,
    refresh(): ShimElement {
      const button = (handle.headActions() as unknown as ShimElement[]).find((node) =>
        node.classList.contains('ui-task-panel-refresh'),
      );
      assert.ok(button, 'кнопка «Обновить» в шапке панели');
      return button!;
    },
    row: rowOf,
    chipDate(): string | null {
      return chipOf().getAttribute('data-wiki-date');
    },
    async moveFromPanelChip(days: number): Promise<void> {
      // Ключ строки панели `comment_id:line_no` → chipContext отдаёт lineNo.
      await __testing.moveChip(
        {
          kind: 'view',
          commentId: 'c1',
          offset: null,
          ordinal: 0,
          lineNo: 0,
        } as never,
        { days },
      );
      await flush();
    },
    async moveFromFeedChip(days: number): Promise<void> {
      // Чип в ленте/просмотре адресуется смещением в body_md (lineNo = null).
      await __testing.moveChip(
        {
          kind: 'view',
          commentId: 'c1',
          offset: state.body.indexOf(INITIAL_DATE),
          ordinal: null,
          lineNo: null,
        } as never,
        { days },
      );
      await flush();
    },
    settle: flush,
    destroy(): void {
      handle.destroy();
      body.replaceChildren();
    },
  };
}

beforeEach(() => {
  /* DOM и маршрутизатор событий поднимает каждый тест свой. */
});

describe('панель задач: перенос date-чипа в строке панели — своя команда строки (2faeff9d)', () => {
  it('строка перечитывается точечно, подпись чипа обновляется, серости нет, маркер зажжён', async () => {
    const h = await setup();
    try {
      assert.equal(h.chipDate(), INITIAL_DATE, 'до операции — исходная дата');
      assert.equal(h.row().classList.contains('is-stale'), false, 'строка свежая');
      assert.equal(h.refresh().classList.contains('is-stale'), false, 'маркер погашен');

      await h.moveFromPanelChip(1);

      assert.equal(h.state.patchCalls.length, 1, 'ровно один PATCH /tasks');
      const op = (h.state.patchCalls[0]!['ops'] as Array<Record<string, unknown>>)[0]!;
      assert.deepEqual(op, {
        comment_id: 'c1',
        line_no: 0,
        action: 'move',
        days: 1,
        expected_revision: 1,
      });

      // Своя команда строки: запись перечитана точечно, строка свежая и
      // показывает новый текст/чип; эхо события серой строку не сделало.
      assert.equal(h.chipDate(), MOVED_DATE, 'подпись date-чипа обновилась из нового body_md');
      assert.equal(h.row().classList.contains('is-stale'), false, 'строка не серая');
      const refetch = h.state.listCalls.some((query) => query['comment_id'] === 'c1');
      assert.equal(refetch, true, 'панель перечитала запись точечно (GET /tasks?comment_id=)');
      assert.equal(
        h.refresh().classList.contains('is-stale'),
        true,
        'смена срока зажгла маркер «Обновить» (пересборка секций — по кнопке)',
      );

      // «Обновить» тоже перечитывает список: строка остаётся с новой датой.
      h.refresh().click();
      await h.settle();
      assert.equal(h.chipDate(), MOVED_DATE, 'после «Обновить» — новая дата');
      assert.equal(h.row().classList.contains('is-stale'), false, 'после «Обновить» строк не серая');
      assert.equal(h.refresh().classList.contains('is-stale'), false, 'маркер погашен');
    } finally {
      h.destroy();
    }
  });

  it('чип в ленте (не строка панели) — внешнее изменение: строка серая до «Обновить»', async () => {
    const h = await setup();
    try {
      await h.moveFromFeedChip(1);

      assert.equal(h.state.patchCalls.length, 1, 'строка-задача ленты тоже уходит PATCH /tasks');
      assert.equal(
        h.state.listCalls.some((query) => query['comment_id'] === 'c1'),
        false,
        'внешнее изменение панель точечно не перечитывает',
      );
      assert.equal(h.row().classList.contains('is-stale'), true, 'строка серая до «Обновить»');
      assert.equal(h.chipDate(), INITIAL_DATE, 'снапшот строки держит прежний текст');
      assert.equal(h.refresh().classList.contains('is-stale'), true, 'маркер зажжён');

      h.refresh().click();
      await h.settle();
      assert.equal(h.chipDate(), MOVED_DATE, '«Обновить» принёс новую дату');
      assert.equal(h.row().classList.contains('is-stale'), false, 'после «Обновить» строка свежая');
    } finally {
      h.destroy();
    }
  });

  it('зона «Задачи» редактора мысли (autoRefresh): чип-перенос перечитывает сразу и зажигает маркер', async () => {
    const h = await setup({ kind: 'thought', ownerId: 't1' }, true);
    try {
      await h.moveFromPanelChip(1);
      await h.settle();

      assert.equal(h.state.patchCalls.length, 1, 'ровно один PATCH /tasks');
      assert.equal(
        h.state.listCalls.some((query) => query['comment_id'] === 'c1'),
        true,
        'точечное перечитывание записи без дебаунса автоперечитывания',
      );
      assert.equal(h.row().classList.contains('is-stale'), false, 'строка зоны не серая');
      assert.equal(h.chipDate(), MOVED_DATE, 'подпись чипа в зоне обновилась сразу');
      assert.equal(
        h.refresh().classList.contains('is-stale'),
        true,
        'смена срока зажигает маркер «Обновить» (списки пересобираются по кнопке)',
      );
      // Своего дебаунс-перечитывания сверх точечного нет: лишних запросов не шлём.
      await wait(220);
      assert.equal(h.chipDate(), MOVED_DATE, 'после окна дебаунса строка стабильна');
    } finally {
      h.destroy();
    }
  });
});
