/**
 * Карточка публикации: уход на другую вкладку сети в окне дебаунса сохраняет
 * правку (ошибка `b48d4737`, класс `ceb98de2`; замечание 1 проверки
 * `47582f22-c542-4986-b2de-4cef45dd73d7`).
 *
 * У карточки две независимые защиты, и сценарный стенд различал их только
 * вместе (снятие любой одной оставляло 71/71):
 *  1. захват сети пачки правок при ПЛАНИРОВАНИИ (`pendingNetworkId`): `flushSave`
 *     в `dispose` пишет в сеть, где правку начали, даже если `store` уже
 *     переключён на новую вкладку сети;
 *  2. слушатель документа `etn:flush-live-edits`: `openNetwork` просит живые
 *     редакторы записаться ДО публикации новой сети, пока `store` ещё прежний.
 *
 * Здесь каждая защита проверяется отдельно: кейс 1 не шлёт событие документа,
 * кейс 2 не полагается на захват — снятие любой одной краснит свой кейс.
 */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import type { Publication, PublicationUpdateInput } from '@etn/shared';

import { ShimElement } from './dom-shim.js';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface UpdateCall {
  networkId: string;
  id: string;
  changes: PublicationUpdateInput;
}

const calls: UpdateCall[] = [];
/** Серверная «база» публикаций: id → строка. */
const db = new Map<string, Publication>();
/** Слушатели документа: `openNetwork` рассылает `etn:flush-live-edits`. */
const docListeners: Record<string, Array<(event: any) => void>> = {};

function publication(overrides: Partial<Publication> = {}): Publication {
  return {
    id: 'pub-1',
    title: 'Руководство КТ4',
    subtitle: null,
    summary_md: null,
    authorship: null,
    cover_attachment_id: null,
    cover_url: null,
    cover_kind: 'none',
    assembly_date: null,
    title_recipe: null,
    text_sources: [],
    extra_properties: [],
    numbering_from: null,
    numbering_to: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-10-01T00:00:00.000Z',
    created_by: 'u',
    updated_at: '2026-10-01T00:00:00.000Z',
    updated_by: 'u',
    ...overrides,
  } as Publication;
}

function installShim(seed: Publication[]): void {
  calls.length = 0;
  for (const key of Object.keys(docListeners)) delete docListeners[key];
  db.clear();
  for (const pub of seed) db.set(pub.id, pub);

  // `parentElement` реального DOM (в шиме только `parent`): без него карточка
  // не узнаёт «та же цель» и путь обновления на месте недостижим.
  Object.defineProperty(ShimElement.prototype, 'parentElement', {
    configurable: true,
    get(this: ShimElement): ShimElement | null {
      return this.parent;
    },
  });

  const body = new ShimElement('body');
  (globalThis as any).HTMLElement = ShimElement;
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body,
    documentElement: new ShimElement('html'),
    activeElement: body,
    addEventListener: (type: string, handler: (event: any) => void) => {
      (docListeners[type] ??= []).push(handler);
    },
    removeEventListener: (type: string, handler: (event: any) => void) => {
      docListeners[type] = (docListeners[type] ?? []).filter((fn) => fn !== handler);
    },
    // `openNetwork` рассылает событие документом — dispatch обязан дойти до
    // подписчиков (в соседних шимах он no-op, здесь он носитель контракта).
    dispatchEvent: (event: any) => {
      for (const handler of docListeners[event.type] ?? []) handler(event);
      return true;
    },
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win['etn'] = {
    ui: { getState: async () => null, setState: async () => undefined },
    publications: {
      listShelves: async () => [],
      update: async (networkId: string, id: string, changes: PublicationUpdateInput, version: number) => {
        const cur = db.get(id);
        if (cur === undefined) throw new Error('NOT_FOUND');
        if (version !== cur.version) throw new Error('VERSION_CONFLICT');
        calls.push({ networkId, id, changes });
        const next: Publication = { ...cur, ...changes, version: cur.version + 1 };
        db.set(id, next);
        return next;
      },
    },
    propertyRegistry: { list: async () => [] },
    linkTypes: { list: async () => [] },
    thoughts: { resolve: async () => [] },
    admin: { listUsers: async () => [] },
  };
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
}

installShim([publication()]);

const { store } = await import('../src/renderer/state.js');
const { clearEntities, resetQueryRegistry } = await import('../src/renderer/lib/live/index.js');
const { FLUSH_LIVE_EDITS_EVENT } = await import('../src/renderer/lib/field-exit.js');

type CardModule = typeof import('../src/renderer/editor/publication-card.js');

/** Stub markdown-редактора: CodeMirror в DOM-шиме не исполняется. */
function fakeMdEditor(initial: string): any {
  let value = initial;
  return {
    dom: new ShimElement('div'),
    getValue: () => value,
    setValue: (md: string) => {
      value = md;
    },
    insertAtCaret: () => undefined,
    setCaret: () => undefined,
    setSelection: () => undefined,
    enterBlockAt: () => undefined,
    focus: () => undefined,
    focusToEnd: () => undefined,
    blur: () => undefined,
    snapshot: () => ({ text: value, from: value.length, to: value.length }),
    applyEdit: () => undefined,
    subscribe: () => () => undefined,
    setSearchHighlight: () => undefined,
    selectMatch: () => undefined,
    toggleCollapseAtCaret: () => false,
    destroy: () => undefined,
  };
}

async function cardModule(): Promise<CardModule> {
  const mod = await import('../src/renderer/editor/publication-card.js');
  mod.publicationCardInternals.createMdEditor = (initial: string) => fakeMdEditor(initial);
  return mod;
}

const NET_A = 'net-A';
const NET_B = 'net-B';

/** Правка поля «Название» вкладки «Метаданные» (дебаунс `queueSave` 400 мс). */
function editTitle(host: ShimElement, value: string): void {
  const input = host.querySelector('#pub-card-title') as ShimElement | null;
  assert.ok(input !== null, 'поле «Название» построено');
  input.value = value;
  input.emit('input');
}

/** Смена сети в `openNetwork`: store публикует новую сеть до сноса workspace. */
function openNetworkState(networkId: string): void {
  store.update({ networkId });
}

describe('карточка публикации: уход из сети в окне дебаунса (замечание 1 проверки)', () => {
  let mod: CardModule;
  let host: ShimElement;

  async function openCard(): Promise<void> {
    installShim([publication()]);
    store.update({ networkId: NET_A, editorTarget: null });
    clearEntities();
    resetQueryRegistry();
    mod = await cardModule();
    host = new ShimElement('div');
    const pub = db.get('pub-1') as Publication;
    mod.showPublicationTarget({ scrollBox: host as unknown as HTMLElement }, pub.id, pub);
  }

  afterEach(() => {
    mod?.disposePublicationCard();
    clearEntities();
    resetQueryRegistry();
  });

  it('dispose после смены сети в окне debounce пишет в захваченную сеть', async () => {
    await openCard();
    editTitle(host, 'правка-в-сети-A');

    // Ctrl+Tab: новая сеть опубликована в store, дебаунс 400 мс не истёк.
    openNetworkState(NET_B);
    // Снос прежнего workspace — `disposePublicationCard` (editor.ts).
    mod.disposePublicationCard();

    assert.deepEqual(
      calls.map((call) => [call.networkId, call.id, call.changes.title]),
      [[NET_A, 'pub-1', 'правка-в-сети-A']],
      'отложенная правка ушла в сеть карточки, чужая сеть не получила PATCH',
    );
  });

  it('слушатель etn:flush-live-edits досылает правку до публикации новой сети', async () => {
    await openCard();
    editTitle(host, 'быстрая-правка');

    // `openNetwork` просит живые редакторы записаться ДО смены поколения:
    // store ещё в прежней сети, таймер 400 мс не истёк.
    (globalThis as any).document.dispatchEvent({ type: FLUSH_LIVE_EDITS_EVENT });
    assert.deepEqual(
      calls.map((call) => [call.networkId, call.changes.title]),
      [[NET_A, 'быстрая-правка']],
      'живая правка записана запросом flush, не дожидаясь дебаунса',
    );

    // Последующая смена сети и dispose дубля не создают.
    openNetworkState(NET_B);
    mod.disposePublicationCard();
    assert.equal(calls.length, 1, 'повторной записи после flush нет');
  });
});
