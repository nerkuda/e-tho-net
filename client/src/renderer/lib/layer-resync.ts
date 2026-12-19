/**
 * Pure layer-switch resync helpers — the focus side of
 * `resyncAfterLayerSwitch` (app.ts).
 *
 * Lives in `lib/` (no canvas/editor dependency) so unit tests can exercise
 * the focus reset path without pulling the whole DOM stack. App.ts still
 * owns the canvas-cache invalidation calls — those are a separate concern.
 *
 * The focus side is what fixes ETN error dc4e0c07 «Переключение слоя не
 * сбрасывает открытый редактор мысли: сырая ошибка not found вместо
 * корректного состояния»: when a layer switch leaves the previously
 * focused thought without a row in the new layer (a thought that exists
 * only in a non-base layer that the tab just left), the server returns
 * 404 from `thoughts.focus` — without recovery the editor keeps the
 * stale entity from the previous layer's context and every property
 * fetch 404s with a raw server string visible in the UI. Falling back
 * to HOME (the only row guaranteed in every layer) gives the editor a
 * valid target in the new layer.
 */

import type { FocusResponse, Thought } from '@etn/shared';

import { etn } from './etn.js';
import { queryKeys } from './live/query-keys.js';
import { setQueryData, subscribeQuery } from './live/query-registry.js';
import { currentScreenPair, isCurrentScreenPair } from '../screens/tabs/tab-state.js';
import { store } from '../state.js';
import { t } from './i18n.js';

// ---------------------------------------------------------------------------
// Поколение установки фокуса (ошибка 1656ef58)
// ---------------------------------------------------------------------------
//
// Установка фокуса — длинная операция: `thoughts.focus` идёт по сети, затем
// ещё раз ждёт история (`noteThoughtWillOpen`). Если пользователь за это время
// выбрал другую мысль или ушёл в другую сеть/вкладку, запоздавший ответ
// прежней операции не имеет права публиковаться: он перезаписывал более новый
// фокус (карта показывала старую мысль в центре, а у неё — прежних детей) и
// переподписывал окрестность на прежнюю мысль.
//
// Каждая ПОЛЬЗОВАТЕЛЬСКАЯ операция берёт номер (`beginFocusOp`); фоновые пути
// (`refreshFocusOrNull`, `resetFocusToHome`) номер только читают — фон не
// отменяет выбор пользователя, но обязан уступить, если тот начал новую
// операцию, пока фон ждал сеть.
let focusOpSeq = 0;

/** Начать пользовательскую установку фокуса; вернуть номер операции. */
export function beginFocusOp(): number {
  focusOpSeq += 1;
  return focusOpSeq;
}

/** Актуальна ли ещё операция установки фокуса с этим номером. */
export function isFocusOpCurrent(seq: number): boolean {
  return seq === focusOpSeq;
}

/** Номер последней операции — для фоновых путей, которые не начинают новую. */
export function currentFocusOpSeq(): number {
  return focusOpSeq;
}

// ---------------------------------------------------------------------------
// Привязка окрестности фокуса к слою данных (G2 тех.проекта 269016e2)
// ---------------------------------------------------------------------------
//
// Окрестность фокуса живёт в слое запросов под ключом `focus:@id`. Активный
// запрос подписан (пока холст смонтирован) — его fetcher это тот же вызов
// `thoughts.focus()`, что и раньше, но перезапрос теперь запускает слой:
// роутер (`event-router.ts`) гасит `focus`-ключи на чужие события, а локальные
// мутации кладут ответ в кэш (`publishFocusResponse`) или гасят ключи
// (`invalidateQueries`, см. `scheduleRefresh` в app.ts). Ручных перечитываний
// окрестности у экранов больше нет.

/** Активная подписка на запрос окрестности фокуса (одна на клиент). */
let activeFocus: { key: string; networkId: string; thoughtId: string; unsub: () => void } | null =
  null;

/**
 * Спроецировать ответ фокуса в store (окрестность + порядок/сортировки зон).
 *
 * Ответ, идентичный уже лежащему (`store.state.focus === response`), не
 * проецируется (ошибка 101f8831): слой запросов уведомляет подписчика на КАЖДОЕ
 * изменение статуса записи — `stale` при инвалидации и `loading` при старте
 * перезапроса приходят с ТЕМ ЖЕ объектом `data`, а `store.update` уведомляет
 * всех подписчиков безусловно. Без гарда холст пересобирал расклад по данным,
 * которых не менялось, и заодно откатывал локальный порядок зоны
 * (`drag-cloud.ts` пишет его оптимистично до подтверждения сервером).
 *
 * Сравнение — ссылочное и только с уже лежащим `store.state.focus`: свежий
 * ответ приходит НОВЫМ объектом, повторная проекция того же снимка — тем же
 * самым, глубокое сравнение здесь не нужно и не заводится.
 *
 * Гард стоит в единственной точке проекции, поэтому покрывает оба пути: и
 * подписчика (`activateFocusQuery`), и `publishFocusResponse`. Последнему
 * собственный гард не нужен: при активной подписке `setQueryData` уведомляет её
 * синхронно, и повторный вызов из `publishFocusResponse` станет no-op; его
 * проверка `activeFocus.thoughtId` остаётся ранним выходом (не строит лишний
 * `zoneState`), а не защитой от дубля. Когда подписка на другую мысль,
 * `store.state.focus` — не этот объект, и проекция выполняется как нужно.
 */
function applyFocusResponse(response: FocusResponse): void {
  if (store.state.focus === response) return;
  const zoneState = zoneStateFromFocus(response);
  store.update({ focus: response, ...zoneState });
  const networkId = store.state.networkId;
  if (networkId !== null) {
    void ensureManualPositionsInitialized(
      networkId,
      response.focused.id,
      response,
      zoneState.zoneOrder,
    ).catch(() => undefined);
  }
}

/**
 * Подписать окрестность `thoughtId` на запрос слоя `focus:@id`. Повторный
 * вызов для того же фокуса — no-op. Смена фокуса снимает прежнюю подписку.
 */
export function activateFocusQuery(networkId: string, thoughtId: string): void {
  if (
    activeFocus !== null &&
    activeFocus.networkId === networkId &&
    activeFocus.thoughtId === thoughtId
  ) {
    return;
  }
  activeFocus?.unsub();
  const key = queryKeys.focus(thoughtId);
  const unsub = subscribeQuery<FocusResponse>(
    key,
    () => etn.thoughts.focus(networkId, thoughtId),
    (state) => {
      // `stale`/`loading` приходят с тем же объектом `data` — проекцию такого
      // ответа гасит гард в `applyFocusResponse` (ошибка 101f8831).
      if (state.data !== undefined) applyFocusResponse(state.data);
    },
  );
  activeFocus = { key, networkId, thoughtId, unsub };
}

/** Снять активную подписку окрестности (смена сети, разбор сессии, тесты). */
export function deactivateFocusQuery(): void {
  activeFocus?.unsub();
  activeFocus = null;
}

/**
 * Положить свежий ответ фокуса в кэш слоя и спроецировать в store.
 *
 * Мутатор-путь G2: и своя правка (REST-ответ), и чужая (перезапрос по
 * инвалидации роутера) приходят в один кэш `focus:@id`, затем в store — холст
 * перерисовывается из кэша без ручных вызовов обновления.
 *
 * `seq` — номер операции установки фокуса, если ответ пришёл из длинной
 * пользовательской цепочки: устаревший ответ (пользователь уже выбрал другую
 * мысль — ошибка 1656ef58) не публикуется вовсе.
 */
export function publishFocusResponse(response: FocusResponse, seq?: number): void {
  if (seq !== undefined && !isFocusOpCurrent(seq)) return;
  setQueryData(queryKeys.focus(response.focused.id), response);
  // Если на этот фокус уже подписана активная окрестность, её слушатель сам
  // спроецировал данные (setQueryData уведомляет синхронно) — не дублируем.
  // Второй проекции не будет и без этой проверки: `applyFocusResponse` гасит
  // ответ, уже лежащий в `store.state.focus` (ошибка 101f8831); проверка —
  // ранний выход, не строящий лишний `zoneState`.
  if (activeFocus === null || activeFocus.thoughtId !== response.focused.id) {
    applyFocusResponse(response);
  }
}

/**
 * Finds the protected HOME (root) thought of a freshly opened network. The
 * root is identified by the `is_root` flag, not by its title — the home
 * thought may be renamed (e.g. to the network's own name), so a title
 * search would miss it. The structural query with an empty filter returns
 * exactly the root thought (03-server-api.md §6.10).
 *
 * (Mirrors `findRootThought` in app.ts — duplicated here to keep this
 * module canvas-free; the copy is short and stable.)
 */
export async function findRootThought(networkId: string): Promise<Thought> {
  const result = await etn.structures.query(networkId, {
    sort: 'alpha',
    order: 'asc',
    limit: 1,
    offset: 0,
  });
  const root = result.items[0];
  if (root === undefined) {
    throw new Error(t('layerResync.notSucceededFindKornevuyuThoughtNetwork'));
  }
  return etn.thoughts.get(networkId, root.id);
}

/**
 * Derives the per-zone sort and display order from a focus response, so the
 * cloud drag module can decide reorder-vs-bounce-back and rebuild an order.
 */
export function zoneStateFromFocus(response: FocusResponse): {
  zoneSorts: FocusResponse['sorts'];
  zoneOrder: { parents: string[]; children: string[] };
} {
  const order = (arr: typeof response.parents): string[] => [...new Set(arr.map((n) => n.id))];
  return {
    zoneSorts: response.sorts,
    zoneOrder: { parents: order(response.parents), children: order(response.children) },
  };
}

// ---------------------------------------------------------------------------
// Записи порядка зоны (`user_focus_order`): одна очередь на зону
// ---------------------------------------------------------------------------
//
// Порядок зоны пишут ДВА вида путей: инициализация (зона только что переведена
// в ручную сортировку — выше) и явные перестановки пользователя (Alt+←/→
// на карте, перетаскивание облачка, «Изменить порядок» в меню, выбор ручной
// сортировки). Обе записи — полная замена `user_focus_order` зоны, поэтому без
// согласования они гоняются: отложенная инициализация, посчитанная по старому
// снимку фокуса, приходит ПОСЛЕ быстрой перестановки и откатывает её
// (ошибка 9f2bbf95).
//
// Согласование — здесь, в одном месте: (1) записи одной зоны идут строго по
// очереди, (2) зона, которую пользователь переставил явно, инициализацией
// больше не трогается — явная запись уже проставила позиции всем соседям.

/** Направление зоны, порядок которой можно писать. */
export type ZoneOrderDir = 'parents' | 'children';

/** Очередь записей `user_focus_order` по зоне (`network|focus|dir`). */
const zoneOrderQueues = new Map<string, Promise<unknown>>();

/** Зоны, порядок которых пользователь уже переставлял явно. */
const explicitZoneOrders = new Set<string>();

/** Ключ зоны для очередей и признака явной перестановки. */
function zoneOrderKey(networkId: string, focusId: string, dir: ZoneOrderDir): string {
  return `${networkId}|${focusId}|${dir}`;
}

/** Поставить запись порядка зоны в конец очереди этой зоны. */
function enqueueZoneOrderWrite<T>(key: string, task: () => Promise<T>): Promise<T> {
  const previous = zoneOrderQueues.get(key) ?? Promise.resolve();
  const next = previous.then(task, task);
  zoneOrderQueues.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

/**
 * Записать порядок зоны по ЯВНОЙ команде пользователя (перестановка, drag,
 * пункты меню, выбор ручной сортировки). Ошибка записи пробрасывается
 * вызывающему — у явных путей свой обработчик (диалог/уведомление).
 */
export async function setZoneOrderExplicit(
  networkId: string,
  focusId: string,
  dir: ZoneOrderDir,
  orderedIds: readonly string[],
): Promise<void> {
  const key = zoneOrderKey(networkId, focusId, dir);
  // Признак ставится синхронно: инициализация, стоящая в очереди или ещё не
  // начатая, обязана увидеть его до своей записи.
  explicitZoneOrders.add(key);
  await enqueueZoneOrderWrite(key, () =>
    etn.thoughts.setFocusOrder(networkId, focusId, { dir, ordered_ids: [...orderedIds] }),
  );
}

/**
 * Сброс согласования записей порядка (только для тестов: модули состояния
 * между кейсами не пересоздаются).
 */
export function resetZoneOrderTrackingForTests(): void {
  zoneOrderQueues.clear();
  explicitZoneOrders.clear();
}

/**
 * Initialise `user_focus_order` for any `manual`-sorted zone whose neighbours
 * all came back with `manual_position === null`. Best-effort — if it fails
 * the user can still reorder manually and the next refresh will see the
 * now-existing positions.
 *
 * Запись идёт в очередь зоны и перепроверяет признак явной перестановки перед
 * отправкой: быстрая перестановка пользователя (ошибка 9f2bbf95) не теряется —
 * либо инициализация уступает ей, либо обе записи встают в очередь в порядке
 * вызовов.
 */
export async function ensureManualPositionsInitialized(
  networkId: string,
  focusId: string,
  response: FocusResponse,
  zoneOrder: { parents: string[]; children: string[] },
): Promise<void> {
  for (const dir of ['parents', 'children'] as const) {
    if (response.sorts[dir].sort !== 'manual') continue;
    const neighbourArr = dir === 'parents' ? response.parents : response.children;
    if (neighbourArr.length === 0) continue;
    const allUnpositioned = neighbourArr.every((n) => n.manual_position === null);
    if (!allUnpositioned) continue;
    const ordered_ids = zoneOrder[dir];
    if (ordered_ids.length === 0) continue;
    const key = zoneOrderKey(networkId, focusId, dir);
    if (explicitZoneOrders.has(key)) continue;
    try {
      await enqueueZoneOrderWrite(key, async () => {
        // Пока ждали очередь, пользователь успел переставить зону — явная
        // запись уже расставила позиции, снимок инициализации устарел.
        if (explicitZoneOrders.has(key)) return;
        await etn.thoughts.setFocusOrder(networkId, focusId, {
          dir,
          ordered_ids: [...ordered_ids],
        });
      });
    } catch {
      // Best-effort — see the docstring above.
    }
  }
}

/**
 * Refetches the current focus without touching the focus history (used for
 * realtime refreshes and `resume.stale`).
 *
 * Returns the focus response on success, or `null` when the focused thought
 * is not present in the current layer (server returns 404). The caller
 * decides what to do in that case — typically `resetFocusToHome` for layer
 * switches, where HOME is the only row guaranteed in every layer.
 */
export async function refreshFocusOrNull(networkId: string): Promise<FocusResponse | null> {
  const focusId = store.state.focus?.focused.id;
  if (focusId === undefined) return null;
  // Фон НЕ начинает новую операцию (не отменяет выбор пользователя), но
  // уступает, если пользователь начал свою, пока этот запрос ждал сеть:
  // поздний фоновый ответ не должен перезаписать более новый фокус.
  const seq = currentFocusOpSeq();
  const pair = currentScreenPair();
  try {
    const response: FocusResponse = await etn.thoughts.focus(networkId, focusId);
    const stillCurrent =
      isFocusOpCurrent(seq) &&
      pair !== null &&
      isCurrentScreenPair(pair) &&
      store.state.focus?.focused.id === focusId;
    if (!stillCurrent) return response;
    publishFocusResponse(response, seq);
    activateFocusQuery(networkId, focusId);
    return response;
  } catch {
    return null;
  }
}

/**
 * Resets the workspace focus to the protected HOME thought of `networkId`.
 * Best-effort: if HOME itself can't be resolved (catalogue unreachable),
 * the previous focus is left as-is rather than wipe the workspace.
 *
 * Returns the new HOME focus response on success, `null` when HOME could
 * not be resolved. Caller must already be on the target layer — this
 * helper does NOT switch the server session.
 */
export async function resetFocusToHome(networkId: string): Promise<FocusResponse | null> {
  // Снимок поколения: если пользователь успел начать собственную установку
  // фокуса (клик по карте/ссылка) — HOME не публикуем, его выбор новее.
  const seq = currentFocusOpSeq();
  let home: Thought;
  try {
    home = await findRootThought(networkId);
  } catch {
    return null;
  }
  if (!isFocusOpCurrent(seq)) return null;
  try {
    const response: FocusResponse = await etn.thoughts.focus(networkId, home.id);
    if (!isFocusOpCurrent(seq)) return null;
    publishFocusResponse(response, seq);
    activateFocusQuery(networkId, home.id);
    return response;
  } catch {
    return null;
  }
}
