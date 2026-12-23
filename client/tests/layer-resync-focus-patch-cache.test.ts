/**
 * Регресс-гейт ошибки c5bfd043 — «Локальный патч фокуса откатывается
 * неизменённым кэшевым ответом при stale/loading».
 *
 * Слой запросов держит окрестность фокуса под ключом `focus:@id`; в store она
 * лежит полем `store.state.focus`. Локальные патчи — ребро фокуса
 * (`patchFocusEdge`, `state.ts`) и поля сфокусированной мысли
 * (`reflectThoughtUpdate`, `editor.ts`) — меняли ТОЛЬКО store: кэш `focus:@id`
 * продолжал хранить прежний ответ. Дальше любое уведомление подписчика
 * (`stale` при инвалидации, `loading` при старте перезапроса) несло прежний
 * кэшевый объект, ссылочный гард `applyFocusResponse` (ошибка 101f8831) его не
 * узнавал — и патч откатывался вместе с лишним рендером холста.
 *
 * Лечение: локальный патч синхронно кладётся и в store, и в кэш `focus:@id`
 * (`applyFocusPatch`) — один объект в обоих местах. Тогда `stale`/`loading`
 * приходят с объектом, уже лежащим в store, и гард их гасит; свежий ответ
 * сервера приходит НОВОЙ ссылкой и по-прежнему проецируется (кэш не
 * «замораживает» устаревшие данные).
 *
 * Гейт держит:
 *   1. `patchFocusEdge` — все три ветки (ребро добавлено / снято при
 *      деактивации связи / обновлено на месте), порядок «патч → инвалидация»:
 *      `stale`/`loading` не уведомляют store и не откатывают патч, перезапрос
 *      действительно уходит в сеть (гейт не вакуумный);
 *   2. `patchFocusEdge` без активной подписки — патч доходит и до store, и до
 *      кэша (кэш без store не перерисовывает несмонтированный экран);
 *   3. `reflectThoughtUpdate` — реальный порядок «инвалидация → патч»: поле
 *      мысли не откатывается, уведомление store одно (сам патч);
 *   4. после патча свежий ответ сервера (новая ссылка) проецируется в store и
 *      заменяет кэшевый объект.
 *
 * Самопроверка судьи (стандарт f36a5207): `probeViolations` — чистый судья
 * наблюдаемого итога, `SELF_CHECK_CASES` — фикстуры «должно быть чисто» /
 * «должно краснить», линия `SELF_CHECK_BASELINE` — перепись кейсов (пустая линия
 * или кейс вне линии краснит).
 *
 * Линия сверяет имена кейсов; подмена значения под тем же именем (M20) и
 * снятие кейса вместе со строкой линии (M21) краснят якорь самопроверки.
 * Значения дополнительно держат мутации судьи.
 *
 * Мутации (каждая обязана краснить файл):
 *   A. не класть патч в кэш (store-only) → stale откатывает патч, кейсы 1–3;
 *   B. класть в кэш без store → кейс 2 (патч без подписки теряется);
 *   C. снять ссылочный гард в `applyFocusResponse` → лишнее уведомление store;
 *   D. отключить любую ветку `patchFocusEdge` → соответствующий кейс 1;
 *   E. судья перестаёт различать фикстуру → самопроверка кейсов 4.
 *
 * Тест гоняет РЕАЛЬНЫЕ `state.ts`, `editor.ts` и `lib/layer-resync.ts` на
 * подставном мосте `window.etn`: fetcher `focus:@id` висит на гейте, поэтому
 * `stale` и `loading` наблюдаются отдельно от свежего ответа.
 * Якорь самопроверки: `SELF_SOURCE_ANCHORS` + `selfSourceAnchorsViolations` держат
 * полный текст каждого `it(...)`, `SELF_SOURCE_SKELETON_HASH` + `selfSourceSkeletonViolations` —
 * весь код, фикстуры и чтения источников вне `it`; подмена чтения/источника, no-op
 * помощника, снятие `it`/ассерта — красный (скелет помнит и число `it`); пара
 * взаимных якорных `it` ловит снятие каждого из них, identity `SELF_FILE` (где есть) и
 * `fs.statSync`-сверка — подмену собственного файла копией-фикстурой.
 * Границы самопроверки (точный список; пересчёт — `npm run guard:anchors -- <пакет>`,
 * проверка без записи — `npm run guard:anchors:check -- <пакет>`; свежесть якорей
 * стережёт `guard-anchors-fresh.test.ts`):
 *  1. Снятие якорного блока целиком (`self-source-anchors:start`…`end`) или обоих
 *     якорных `it` при целых константах ловится проверкой свежести якорей
 *     (`npm run guard:anchors:check -- <путь>`; для `guard-*.test.ts` — также
 *     `guard-anchors-fresh.test.ts` и `npm run guard:anchors:check -- <пакет>`),
 *     а в сторожах с позитивами-мета «якорь: … удерживается» — ещё и самим
 *     сторожем (красный логический `it`).
 *  2. Правка теста с полным пересчётом обоих хешей штатным генератором (включая
 *     подмену источника/чтения с пересчётом) — открытая граница, вынесена заказчику
 *     (решение по стандарту `f36a5207`).
 *  3. `fs.statSync`-сверка сравнивает длину, а не содержимое: подмена чтения
 *     собственного файла копией-фикстурой той же длины ею не ловится.
 *  4. Только `guard-attachment-path-boundary`: правило проверяет присутствие вызова
 *     `resolveStoredAttachmentPathInside` в теле функции, а не в каждой ветке —
 *     снятие одного из двух вызовов в `resolveBoundedEtnxTargetPath`
 *     (`export-service.ts`) остаётся зелёным.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import fs from 'node:fs';

import type { FocusEdge, FocusNeighbor, FocusResponse, Link, Thought } from '@etn/shared';
import {
  selfSourceAnchorHash,
  selfSourceAnchorsViolations,
  selfSourceSkeletonHash,
  selfSourceSkeletonViolations,
} from './guard-helpers.js';

const NETWORK = '00000000-0000-4000-8000-0000000000aa';
const TYPE_ID = '00000000-0000-4000-8000-000000000010';
const FOCUS = '00000000-0000-4000-8000-0000000001f0';
const CHILD_A = '00000000-0000-4000-8000-0000000001a1';
const CHILD_B = '00000000-0000-4000-8000-0000000001b1';
const EDGE = '00000000-0000-4000-8000-0000000000e1';

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function thought(id: string, title: string, overrides: Partial<Thought> = {}): Thought {
  return {
    id,
    title,
    type_id: TYPE_ID,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: false,
    font_italic: false,
    font_underline: false,
    font_strike: false,
    synonyms: [],
    version: 1,
    created_at: '2026-12-12T00:00:00.000Z',
    updated_at: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

function neighbor(id: string): FocusNeighbor {
  return {
    id,
    title: `Сосед ${id.slice(-2)}`,
    type_id: TYPE_ID,
    icon: null,
    active: true,
    link_id: `link-${id}`,
    link_type_id: null,
    link_active: true,
    link_marked_for_deletion: false,
    has_incoming: false,
    has_outgoing: false,
    manual_position: null,
  };
}

function edge(overrides: Partial<FocusEdge> = {}): FocusEdge {
  return {
    id: EDGE,
    source_id: FOCUS,
    target_id: CHILD_A,
    type_id: null,
    link_marked_for_deletion: false,
    color: null,
    style: null,
    width: null,
    ...overrides,
  };
}

function link(overrides: Partial<Link> = {}): Link {
  return {
    id: EDGE,
    source_id: FOCUS,
    target_id: CHILD_A,
    type_id: null,
    color: null,
    style: null,
    width: null,
    active: true,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    version: 1,
    created_at: '2026-12-12T00:00:00.000Z',
    updated_at: '2026-12-12T00:00:00.000Z',
    ...overrides,
  };
}

/** Ответ фокуса в заданном составе; каждый вызов — НОВЫЙ объект. */
function focusResponse(
  opts: { focused?: Thought; edges?: FocusEdge[]; children?: string[] } = {},
): FocusResponse {
  const children = opts.children ?? [CHILD_A, CHILD_B];
  return {
    focused: opts.focused ?? thought(FOCUS, 'Фокус'),
    parents: [],
    children: children.map((id) => neighbor(id)),
    siblings: [],
    edges: opts.edges ?? [],
    sorts: {
      parents: { sort: 'alpha', order: 'asc' },
      children: { sort: 'alpha', order: 'asc' },
      siblings: { sort: 'alpha', order: 'asc' },
    },
  };
}

/** Отложенные ответы fetcher'а `focus:@id` — по одному на перезапрос. */
let gates: Array<Deferred<FocusResponse>> = [];
/** Число вызовов `thoughts.focus` (запросов в сеть). */
let focusCalls = 0;

/** Подставной мост `window.etn`: ответ фокуса висит до ручного разрешения. */
function installEtnBridge(): void {
  const api: any = {
    thoughts: {
      focus: () => {
        focusCalls += 1;
        const gate = deferred<FocusResponse>();
        gates.push(gate);
        return gate.promise;
      },
      setFocusOrder: async () => undefined,
    },
  };
  (globalThis as any).etn = api;
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.etn = api;
  // `scheduleRefresh`/редактор в фоновых ветках опираются на таймеры окна.
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 40; i += 1) await Promise.resolve();
}

type ResyncModule = typeof import('../src/renderer/lib/layer-resync.js');
type RegistryModule = typeof import('../src/renderer/lib/live/query-registry.js');
type QueryKeys = typeof import('../src/renderer/lib/live/query-keys.js').queryKeys;
type StateModule = typeof import('../src/renderer/state.js');
type EditorModule = typeof import('../src/renderer/editor/editor.js');

let resync: ResyncModule;
let registry: RegistryModule;
let queryKeys: QueryKeys;
let stateModule: StateModule;
let editor: EditorModule;

async function prepare(): Promise<void> {
  gates = [];
  focusCalls = 0;
  installEtnBridge();
  resync = await import('../src/renderer/lib/layer-resync.js');
  registry = await import('../src/renderer/lib/live/query-registry.js');
  ({ queryKeys } = await import('../src/renderer/lib/live/query-keys.js'));
  stateModule = await import('../src/renderer/state.js');
  editor = await import('../src/renderer/editor/editor.js');
  resync.deactivateFocusQuery();
  resync.resetZoneOrderTrackingForTests();
  registry.resetQueryRegistry();
  stateModule.store.resetNetwork();
  stateModule.store.update({
    screen: 'workspace',
    networkId: NETWORK,
    focus: null,
  } as any);
}

/**
 * Поднять активную подписку на `FOCUS` и отдать первый ответ. Возвращает
 * объект ответа, уже лежащий в store (подписчик спроецировал его).
 */
async function activateAndLoad(response: FocusResponse): Promise<FocusResponse> {
  resync.activateFocusQuery(NETWORK, FOCUS);
  await flush();
  assert.equal(gates.length, 1, 'подписка запустила запрос окрестности');
  gates[0]!.resolve(response);
  await flush();
  assert.equal(stateModule.store.state.focus, response, 'первый ответ спроецирован в store');
  assert.equal(
    registry.getQueryState(queryKeys.focus(FOCUS)).data,
    response,
    'кэш `focus:@id` хранит тот же объект, что store',
  );
  return response;
}

/** Наблюдатель уведомлений store: считает вызовы между двумя точками. */
function countNotifications(): { count: () => number; stop: () => void } {
  let count = 0;
  const unsub = stateModule.store.subscribe(() => {
    count += 1;
  });
  return { count: () => count, stop: unsub };
}

/**
 * Инвалидировать `focus:@id` и дать отработать `stale` → `loading`. Возвращает
 * число уведомлений store, пришедших на эти статусы (не на патч).
 */
async function runStaleLoadingWindow(): Promise<number> {
  const seen = countNotifications();
  try {
    registry.invalidateQueries(queryKeys.focus(FOCUS), registry.LOCAL_CAUSE);
    await flush();
  } finally {
    seen.stop();
  }
  return seen.count();
}

/**
 * Отдать свежий ответ сервера на перезапрос из полёта. Возвращает число
 * уведомлений store от проекции.
 */
async function resolveFresh(fresh: FocusResponse): Promise<number> {
  assert.equal(gates.length, 2, 'перезапрос окрестности действительно ушёл в сеть');
  const seen = countNotifications();
  try {
    gates[1]!.resolve(fresh);
    await flush();
  } finally {
    seen.stop();
  }
  return seen.count();
}

// ---------------------------------------------------------------------------
// Судья наблюдаемого итога и его самопроверка (стандарт f36a5207)
// ---------------------------------------------------------------------------

/** Наблюдаемый итог сценария «патч → stale/loading → свежий ответ». */
interface PatchProbe {
  /** Кэш `focus:@id` сразу после патча — тот же объект, что в store. */
  cacheSynced: boolean;
  /** Уведомлений store от `stale`/`loading` сверх уведомления самого патча. */
  extraNotifications: number;
  /** Патч остался в store после `stale`/`loading`. */
  patchKept: boolean;
  /** Свежий ответ сервера (новая ссылка) спроецирован в store. */
  freshProjected: boolean;
}

/** Чистый судья: пусто — сценарий чист, иначе — перечень нарушений. */
function probeViolations(probe: PatchProbe): string[] {
  const violations: string[] = [];
  if (!probe.cacheSynced) {
    violations.push('кэш focus:@id не получил патч — store и кэш разошлись');
  }
  if (probe.extraNotifications > 0) {
    violations.push(`stale/loading дали ${probe.extraNotifications} лишних уведомлений store`);
  }
  if (!probe.patchKept) violations.push('локальный патч откатился к кэшевому ответу');
  if (!probe.freshProjected) {
    violations.push('свежий ответ сервера не спроецирован — кэш заморозил устаревшие данные');
  }
  return violations;
}

/**
 * Сверка линии кейсов с её переписью: пустая линия — красный, снятый или новый
 * кейс мимо линии — тоже (кейсы самопроверки только растут осознанно).
 */
function caseLineViolations(
  lineName: string,
  baseline: readonly string[],
  cases: readonly { name: string }[],
): string[] {
  if (baseline.length === 0) {
    return [`линия ${lineName} пуста — перечень кейсов не сокращается до нуля`];
  }
  const names = new Set(cases.map((testCase) => testCase.name));
  return [
    ...baseline
      .filter((name) => !names.has(name))
      .map((name) => `${name}: кейс линии ${lineName} снят`),
    ...[...names]
      .filter((name) => !baseline.includes(name))
      .map((name) => `${name}: кейса нет в линии ${lineName}`),
  ];
}

interface SelfCheckCase {
  name: string;
  expected: 'red' | 'clean';
  /** Вердикт судьи на фикстуре. */
  violations: string[];
}

/** Фикстуры судьи: «должно быть чисто» и «должно краснить». */
const SELF_CHECK_CASES: SelfCheckCase[] = [
  {
    name: 'чисто: кэш синхронен, патч на месте, stale/loading молчат, свежий ответ спроецирован',
    expected: 'clean',
    violations: probeViolations({
      cacheSynced: true,
      extraNotifications: 0,
      patchKept: true,
      freshProjected: true,
    }),
  },
  {
    name: 'красно: кэш не получил патч',
    expected: 'red',
    violations: probeViolations({
      cacheSynced: false,
      extraNotifications: 0,
      patchKept: true,
      freshProjected: true,
    }),
  },
  {
    name: 'красно: патч откатился, кэш синхронен',
    expected: 'red',
    violations: probeViolations({
      cacheSynced: true,
      extraNotifications: 0,
      patchKept: false,
      freshProjected: true,
    }),
  },
  {
    name: 'красно: stale откатил патч и уведомил store',
    expected: 'red',
    violations: probeViolations({
      cacheSynced: false,
      extraNotifications: 1,
      patchKept: false,
      freshProjected: true,
    }),
  },
  {
    name: 'красно: лишнее уведомление store при сохранённом патче',
    expected: 'red',
    violations: probeViolations({
      cacheSynced: true,
      extraNotifications: 1,
      patchKept: true,
      freshProjected: true,
    }),
  },
  {
    name: 'красно: кэш заморозил свежий ответ сервера',
    expected: 'red',
    violations: probeViolations({
      cacheSynced: true,
      extraNotifications: 0,
      patchKept: true,
      freshProjected: false,
    }),
  },
  {
    name: 'линия: пустая линия',
    expected: 'red',
    violations: caseLineViolations('PROBE_CASES', [], [{ name: 'fixture' }]),
  },
  {
    name: 'линия: пустая линия без кейсов',
    expected: 'red',
    violations: caseLineViolations('PROBE_CASES', [], []),
  },
  {
    name: 'линия: строка линии без кейса',
    expected: 'red',
    violations: caseLineViolations('PROBE_CASES', ['fixture-a', 'fixture-b'], [
      { name: 'fixture-a' },
    ]),
  },
];

/** Перепись кейсов самопроверки (линия не сокращается до нуля). */
const SELF_CHECK_BASELINE: readonly string[] = [
  'чисто: кэш синхронен, патч на месте, stale/loading молчат, свежий ответ спроецирован',
  'красно: кэш не получил патч',
  'красно: патч откатился, кэш синхронен',
  'красно: stale откатил патч и уведомил store',
  'красно: лишнее уведомление store при сохранённом патче',
  'красно: кэш заморозил свежий ответ сервера',
  'линия: пустая линия',
  'линия: пустая линия без кейсов',
  'линия: строка линии без кейса',
];

/** Рёбра зоны совпадают с ожидаемыми (для чистого булева «патч на месте»). */
function sameEdges(actual: readonly FocusEdge[] | undefined, expected: readonly FocusEdge[]): boolean {
  try {
    assert.deepEqual(actual, expected);
    return true;
  } catch {
    return false;
  }
}

beforeEach(async () => {
  await prepare();
});

// ---------------------------------------------------------------------------
// Поведение: локальные патчи и уведомления слоя запросов
// ---------------------------------------------------------------------------

interface EdgePatchCase {
  name: string;
  /** Рёбра зоны до патча. */
  beforeEdges: FocusEdge[];
  /** Связь из REST-ответа — аргумент `patchFocusEdge`. */
  link: Link;
  /** Ожидаемый состав рёбер после патча. */
  expectedEdges: FocusEdge[];
  /** Ответ сервера на перезапрос после патча — НОВАЯ ссылка. */
  fresh: () => FocusResponse;
}

const EDGE_PATCH_CASES: readonly EdgePatchCase[] = [
  {
    name: 'активное ребро добавлено в зону',
    beforeEdges: [],
    link: link(),
    expectedEdges: [edge()],
    fresh: () => focusResponse({ edges: [edge()] }),
  },
  {
    name: 'связь деактивирована — ребро снято',
    beforeEdges: [edge()],
    link: link({ active: false }),
    expectedEdges: [],
    fresh: () => focusResponse({ edges: [] }),
  },
  {
    name: 'ребро обновлено на месте (метка корзины)',
    beforeEdges: [edge()],
    link: link({ marked_for_deletion: true }),
    expectedEdges: [edge({ link_marked_for_deletion: true })],
    fresh: () => focusResponse({ edges: [edge({ link_marked_for_deletion: true })] }),
  },
];

describe('c5bfd043: локальный патч фокуса не откатывается stale/loading', () => {
  it('patchFocusEdge, порядок «патч → инвалидация»: все ветки, патч на месте, store молчит', async () => {
    for (const testCase of EDGE_PATCH_CASES) {
      await prepare();
      await activateAndLoad(focusResponse({ edges: testCase.beforeEdges }));

      stateModule.patchFocusEdge(testCase.link);
      assert.deepEqual(
        stateModule.store.state.focus?.edges,
        testCase.expectedEdges,
        `${testCase.name}: патч применён к store`,
      );
      const cacheSynced =
        registry.getQueryState(queryKeys.focus(FOCUS)).data === stateModule.store.state.focus;

      const extraNotifications = await runStaleLoadingWindow();
      assert.equal(focusCalls, 2, `${testCase.name}: stale/loading вызвали перезапрос (гейт не вакуумный)`);
      const patchKept = sameEdges(stateModule.store.state.focus?.edges, testCase.expectedEdges);

      const fresh = testCase.fresh();
      const freshNotifications = await resolveFresh(fresh);
      const freshProjected = stateModule.store.state.focus === fresh;

      assert.deepEqual(
        probeViolations({ cacheSynced, extraNotifications, patchKept, freshProjected }),
        [],
        `${testCase.name}: патч фокуса откатился кэшевым ответом или дал лишний рендер холста`,
      );
      assert.equal(freshNotifications, 1, `${testCase.name}: свежий ответ даёт одно уведомление store`);
      assert.equal(
        registry.getQueryState(queryKeys.focus(FOCUS)).data,
        fresh,
        `${testCase.name}: кэш обновлён свежим ответом сервера`,
      );
    }
  });

  it('patchFocusEdge без активной подписки: патч доходит и до store, и до кэша', async () => {
    // Холст не смонтирован — подписки на `focus:@id` нет, проекцию сделать
    // некому: патч обязан положить себя в оба места сам.
    const first = focusResponse();
    stateModule.store.update({ focus: first } as any);

    stateModule.patchFocusEdge(link());

    assert.equal(focusCalls, 0, 'без подписки перезапроса нет');
    assert.deepEqual(
      stateModule.store.state.focus?.edges,
      [edge()],
      'патч без активной подписки обязан дойти до store',
    );
    assert.equal(
      registry.getQueryState(queryKeys.focus(FOCUS)).data,
      stateModule.store.state.focus,
      'кэш и store — один объект и без активной подписки',
    );
  });

  it('reflectThoughtUpdate, порядок «инвалидация → патч»: поля мысли не откатываются', async () => {
    await activateAndLoad(focusResponse());
    const updated = thought(FOCUS, 'Новое имя', { version: 2 });

    const seen = countNotifications();
    let cacheSynced = false;
    try {
      // Реальный путь `saveThought`: `signalThoughtUpdated` синхронно гасит
      // `focus:@id` (stale → микротаска → loading), затем патч полей мысли.
      editor.reflectThoughtUpdate(updated, { title: 'Новое имя' });
      // Кэш обязан получить патч синхронно, до `loading` в микротаске.
      cacheSynced =
        registry.getQueryState(queryKeys.focus(FOCUS)).data === stateModule.store.state.focus;
      await flush();
    } finally {
      seen.stop();
    }

    assert.equal(focusCalls, 2, 'инвалидация действительно запустила перезапрос');
    const patchKept = stateModule.store.state.focus?.focused === updated;

    const fresh = focusResponse({ focused: thought(FOCUS, 'Новое имя', { version: 3 }) });
    const freshNotifications = await resolveFresh(fresh);
    const freshProjected = stateModule.store.state.focus === fresh;

    // Уведомление самого патча — одно (`store.update` в `reflectThoughtUpdate`).
    const extraNotifications = Math.max(0, seen.count() - 1);
    assert.deepEqual(
      probeViolations({ cacheSynced, extraNotifications, patchKept, freshProjected }),
      [],
      'поле сфокусированной мысли откатилось кэшевым ответом или дало лишний рендер',
    );
    assert.equal(freshNotifications, 1, 'свежий ответ даёт одно уведомление store');
    assert.equal(stateModule.store.state.focus?.focused.title, 'Новое имя');
  });

  it('самопроверка судьи: фикстуры краснят и остаются чистыми (f36a5207)', () => {
    const failures: string[] = [];
    for (const testCase of SELF_CHECK_CASES) {
      const red = testCase.violations.length > 0;
      if (testCase.expected === 'red' && !red) {
        failures.push(`кейс «${testCase.name}»: ожидался красный, нарушений нет`);
      }
      if (testCase.expected === 'clean' && red) {
        failures.push(
          `кейс «${testCase.name}»: ожидалась чистота, получено ${JSON.stringify(testCase.violations)}`,
        );
      }
    }
    assert.deepEqual(failures, [], `самопроверка судьи разошлась с логикой:\n${failures.join('\n')}`);
    assert.deepEqual(
      caseLineViolations('SELF_CHECK_BASELINE', SELF_CHECK_BASELINE, SELF_CHECK_CASES),
      [],
      'линия кейсов самопроверки нарушена',
    );
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого верхнеуровневого `it(...)` этого
 * файла удержан по хешу, а весь остальной код, фикстуры и чтения источников —
 * хешем скелета (файл без блока якорей, комментариев и `it`). Снятие `it`,
 * изменение ассерта, no-op помощника или подмена чтения/источника — красный;
 * пара взаимных якорных `it` ловит снятие каждого из них и подмену собственного
 * чтения; границы самопроверки — точный список 1–4 в шапке файла, пересчёт —
 * `npm run guard:anchors -- <пакет>`; свежесть якорей стережёт
 * `guard-anchors-fresh.test.ts`.
 */
const SELF_SOURCE_SKELETON_HASH = '22bf4d91b6d2f44b';

const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'patchFocusEdge, порядок «патч → инвалидация»: все ветки, патч на месте, store молчит', hash: 'cc9e7d3af1b2cc03' },
  { name: 'patchFocusEdge без активной подписки: патч доходит и до store, и до кэша', hash: 'de44b0cfa4d49a12' },
  { name: 'reflectThoughtUpdate, порядок «инвалидация → патч»: поля мысли не откатываются', hash: '722be95775a2eac5' },
  { name: 'самопроверка судьи: фикстуры краснят и остаются чистыми (f36a5207)', hash: '1e55655366915d35' },
  { name: 'якорь самопроверки: тексты it не сокращены (прямой)', hash: '20a7fb8741d0850c' },
  { name: 'якорь самопроверки: тексты it не сокращены (взаимный)', hash: '9af619796dab2b86' },
];

describe('якорь самопроверки: тексты it не сокращены', () => {
  it('якорь самопроверки: тексты it не сокращены (прямой)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', 'broken').length,
      1,
      'фикстура скелета: несовпавший якорь — красный',
    );
    assert.equal(
      selfSourceSkeletonViolations('const x = 1;', selfSourceSkeletonHash('const x = 1;')).length,
      0,
      'фикстура скелета: совпавший якорь — чисто',
    );
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
    const probe = 'it("x", () => { assert.ok(true); })';
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: selfSourceAnchorHash(probe) }]).length,
      0,
      'фикстура якоря: совпадающий текст — чисто',
    );
    assert.equal(
      selfSourceAnchorsViolations(probe, [{ name: 'x', hash: 'broken' }]).length,
      1,
      'фикстура якоря: изменённый текст — красный',
    );
  });

  it('якорь самопроверки: тексты it не сокращены (взаимный)', () => {
    const source = fs.readFileSync(new URL(import.meta.url), 'utf8');
    assert.equal(
      fs.statSync(new URL(import.meta.url)).size,
      Buffer.byteLength(source, 'utf8'),
      'чтение сторожа не совпадает с реальным размером файла',
    );
    const skeletonFound = selfSourceSkeletonViolations(source, SELF_SOURCE_SKELETON_HASH);
    assert.deepEqual(skeletonFound, [], skeletonFound.join('\n'));
    const found = selfSourceAnchorsViolations(source, SELF_SOURCE_ANCHORS);
    assert.deepEqual(found, [], found.join('\n'));
  });
});
/* self-source-anchors:end */
