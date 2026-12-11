/**
 * Editor tab «Граф» — мини-граф на всю высоту вкладки (d3-zoom/drag,
 * задача 8ab775d9, приёмка
 * 0.8.1; модель шариков и полная загрузка — T1 тех.проекта 32e63179,
 * задача 608c9f2f).
 *
 * Содержимое прежней группы «Локальный граф» с вкладки «Связи» переехало
 * сюда целиком: центр = редактируемая мысль, вокруг — все прямые соседи
 * (структурные родители/потомки + типизированные связи в обе стороны).
 * Пределов наглядности нет: соседи дочитываются страницами до `total`, все
 * связи мысли приходят из `links.listByThought`, а группировку по строкам
 * свойств карточки считает чистая модель внутри `buildMiniGraph`.
 *
 * Здесь нет сворачиваемой группы: вкладка одна, мини-граф заполняет всё
 * доступное место (`fillHeight: true`).
 */
import type { Link, ThoughtRef } from '@etn/shared';

import { requireNetworkId } from '../app.js';
import { div, el, errText } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { store } from '../state.js';
import { asRealtimeCause, onQueryInvalidated } from '../lib/live/index.js';
import { queryKeys } from '../lib/live/query-keys.js';
import {
  invalidateGraphTab,
  registerTabContent,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import { createGraphReloadCoalescer } from './graph-reload-coalescer.js';
import { miniGraphBallNodeId } from './mini-graph-layout.js';
import { buildMiniGraph, readMiniGraphView, type MiniGraphView } from './mini-graph.js';
import {
  flattenThoughtLinks,
  graphEventAffects,
  isLinkPropertyRow,
  isLinkVisible,
  isThoughtVisible,
  loadAllNeighbours,
  resolveAllInBatches,
  type GraphPropertyRow,
  type GraphVisibility,
} from './mini-graph-model.js';
import { t } from '../lib/i18n.js';

/** Размер порции `thoughts.resolve` — серверный лимит 100 id за вызов. */
const RESOLVE_BATCH = 100;
/** Размер страницы `thoughts.neighborsPage` при полной загрузке соседей. */
const NEIGHBOUR_PAGE = 200;

/**
 * Снимок сетевых настроек видимости — тот же источник, что у карты и
 * «Структур»: срезы `store.state` (L3). Своё чтение настроек панель не
 * заводит (задача 2028c5e8).
 */
function graphVisibility(): GraphVisibility {
  return {
    showInactive: store.state.showInactive,
    showTrash: store.state.showTrash,
  };
}

/** Подпись настроек видимости для дешёвого сравнения тиков store. */
function visibilitySignature(): string {
  return `${store.state.showInactive ? '1' : '0'}|${store.state.showTrash ? '1' : '0'}`;
}

let visibilityWired = false;
let visibilitySeen = '';

/**
 * Смена сетевой настройки пересобирает открытый граф без перезапуска:
 * `realtime-effects` и диалог настроек обновляют `store.state`, панель ловит
 * изменение подписи и перечитывает данные тем же путём, что и live-события.
 */
function wireGraphVisibility(): void {
  if (visibilityWired) return;
  visibilityWired = true;
  visibilitySeen = visibilitySignature();
  store.subscribe(() => {
    const next = visibilitySignature();
    if (next === visibilitySeen) return;
    visibilitySeen = next;
    const state = current;
    if (state === null) return;
    scheduleReload(state);
  });
}

/**
 * Состояние открытой панели «Граф» (одна на редактор): центр, снимок рёбер,
 * соседей и свойств для фильтра realtime-событий, перезагрузка и корень.
 * Заполняется после загрузки данных, сбрасывается при уничтожении панели.
 */
interface GraphPaneState {
  root: HTMLElement;
  ownerId: string;
  linkIds: Set<string>;
  /**
   * Неактивные связи мысли, которых нет на графе. Нужны фильтру событий:
   * `link.updated { active: true }` концов не меняет, и без этого набора
   * активированное ребро не пересобрало бы панель (регрессия e4aa6cca).
   */
  inactiveLinkIds: Set<string>;
  /**
   * id связей, скрытых сетевыми настройками (неактивные при выключенной
   * настройке неактуальных, помеченные при выключенной корзине, скрытый
   * конец). Их активация/восстановление возвращает ребро на граф без смены
   * концов — панель обязана пересобраться (задача 2028c5e8).
   */
  hiddenLinkIds: Set<string>;
  /**
   * id мыслей, события о которых касаются графа: все соседи снимка, включая
   * скрытых неактивных (их возврат в актуальность обязан пересобрать панель,
   * сценарий S6).
   */
  neighbourIds: Set<string>;
  propertyIds: Set<string>;
  /**
   * Ключ шарика, которому вернуть фокус после пересборки: toggle меняет
   * свёрнутость и перестраивает панель — без восстановления фокус улетал бы
   * в body и клавиатурное переключение прерывалось (T3).
   */
  focusBallKey: string | null;
  reload: () => void;
  /**
   * Номер текущей сборки панели. Своя мутация и её realtime-эхо дают ДВА
   * пересбора подряд; без счётчика устаревшая сборка дописывала свой граф
   * вторым телом (`host.replaceChildren` стоит ДО ожидания данных) — на
   * панели оказывались два канваса (поймано GUI-сценарием круга 3).
   */
  renderToken: number;
}

let current: GraphPaneState | null = null;

/**
 * Вид графа (зум/панорама + ручные позиции), переживающий пересборку панели,
 * ПО ВЛАДЕЛЬЦУ: один слот терял вид центра, пока пользователь смотрел граф
 * другой мысли, — возврат к центру показывал стартовый вид (S6, шаг 5).
 * Обновление состава рёбер инвалидирует вкладку (ошибка 42a7c0a1, круг 3) —
 * без снимка пересборка сбрасывала бы вид в стартовый.
 */
const savedViews = new Map<string, MiniGraphView>();

/**
 * Свёрнутые шарики в памяти вкладки по `ownerId`: Set ключей
 * `property_id|direction`. Пересборка панели и live-обновления его сохраняют,
 * перезапуск приложения — нет (вид по умолчанию, ADR 7b4001a2). Toggle
 * появится вместе с отрисовкой шариков (T3), модель уже принимает этот Set.
 */
const collapsedByOwner = new Map<string, Set<string>>();

function collapsedKeysFor(ownerId: string): Set<string> {
  let keys = collapsedByOwner.get(ownerId);
  if (keys === undefined) {
    keys = new Set();
    collapsedByOwner.set(ownerId, keys);
  }
  return keys;
}

/**
 * Отложенная пересборка открытой панели: пачка `property-value.*` + `link.*`
 * в окне 50 мс даёт один пересчёт (T1 DoD). Сама коалесценция — в
 * `graph-reload-coalescer.ts`, чтобы её поведение держал обычный тест.
 */
const graphReload = createGraphReloadCoalescer<GraphPaneState>();

/** Схлопывает пачку realtime-событий в одну пересборку панели. */
function scheduleReload(state: GraphPaneState): void {
  graphReload.schedule(state, state.reload);
}

/** Снимает отложенную пересборку панели (панель уничтожена/пересобрана). */
function cancelScheduledReload(state: GraphPaneState): void {
  graphReload.cancel(state);
}

let wired = false;

/** Registers the graph tab content (a single mini-graph that fills the pane). */
export function registerGraphTab(): void {
  registerTabContent('graph', buildGraphTab);
  if (wired) return;
  wired = true;
  wireGraphVisibility();
  // Realtime-путь и свои мутации, погасившие focus-ключи (корзина, правка
  // свойств-связей, удаление цели из другой вкладки): событие шины решает по
  // снимку панели, касается ли оно графа, — посторонние правки не мигают.
  // Префикс `focus:@id` нужен отдельно: роутер гасит его на `thought.updated`
  // (подпись/вид соседа) и на адресные концы `link.created`.
  onQueryInvalidated((prefix, _keys, cause) => {
    if (prefix !== queryKeys.focusAll() && !prefix.startsWith('focus:@')) return;
    const evt = asRealtimeCause(cause);
    const state = current;
    if (evt === null || state === null) return;
    if (!graphEventAffects(evt, state)) return;
    // Пачка `property-value.*` + `link.*` — одна пересборка (T1 DoD).
    scheduleReload(state);
  });
}

/** Builds the whole «Граф» tab pane content for the entity. */
function buildGraphTab(ctx: EditorContext, lifecycle?: TabPaneLifecycle): HTMLElement {
  const root = div('graph-tab');
  // Инлайн-стили дублируют CSS-правила `.graph-tab`. Vite в dev-режиме
  // кеширует styles.css между рестартами Electron, и без этой страховки
  // окно остаётся высотой по содержимому, если CSS не дошёл.
  root.style.display = 'flex';
  root.style.flexDirection = 'column';
  root.style.flex = '1 1 auto';
  root.style.minHeight = '0';
  root.append(el('div', 'graph-tab-body', t('graphTab.loadingGraph')));

  const state: GraphPaneState = {
    root,
    ownerId: ctx.ownerId,
    linkIds: new Set(),
    inactiveLinkIds: new Set(),
    hiddenLinkIds: new Set(),
    neighbourIds: new Set(),
    propertyIds: new Set(),
    focusBallKey: null,
    reload: () => undefined,
    renderToken: 0,
  };
  const view = savedViews.get(ctx.ownerId);
  state.reload = () => {
    cancelScheduledReload(state);
    if (!root.isConnected) {
      // Вкладка не показана: пересобирать отсоединённую панель некому, а кэш
      // с устаревшим снимком вернулся бы при переключении (блокер круга 4).
      // Помечаем панель устаревшей — `displayTab` соберёт её заново один раз
      // при возврате. Повторные события уже не дойдут: disposePane очищает
      // `current`, а `invalidatePanes` идемпотентен.
      invalidateGraphTab();
      return;
    }
    // Свежий снимок вида перед пересборкой: пользователь мог изменить зум.
    const next = readMiniGraphView(root) ?? view;
    if (next !== undefined) savedViews.set(ctx.ownerId, next);
    void renderGraph(root, ctx, state, next);
  };
  current = state;
  lifecycle?.onDispose(() => {
    cancelScheduledReload(state);
    if (current === state) current = null;
    const snapshot = readMiniGraphView(root);
    if (snapshot !== null) savedViews.set(ctx.ownerId, snapshot);
  });

  void renderGraph(root, ctx, state, view);
  return root;
}

/**
 * Кто из графа держит фокус: шарик или мысль. Нужен, чтобы live-пересборка
 * (realtime-событие при открытой вкладке) не сбрасывала клавиатурный фокус в
 * body: Tab/Enter/Space продолжают работать с тем же элементом (R2/T3).
 */
function readFocusedGraphItem(host: HTMLElement): {
  ballKey: string | null;
  thoughtId: string | null;
} {
  const active = host.ownerDocument.activeElement;
  // Утиная проверка, а не `instanceof Element`: тестовый DOM-шим даёт свои
  // узлы без глобального Element, а браузерному коду разницы нет — нужен
  // только `closest`.
  if (
    active === null ||
    typeof active.closest !== 'function' ||
    !host.contains(active)
  ) {
    return { ballKey: null, thoughtId: null };
  }
  const ball = active.closest('.mini-ball[data-ball-key]');
  if (ball !== null) {
    return { ballKey: ball.getAttribute('data-ball-key'), thoughtId: null };
  }
  const node = active.closest('.mini-node[data-thought-id]');
  if (node !== null) {
    return { ballKey: null, thoughtId: node.getAttribute('data-thought-id') };
  }
  return { ballKey: null, thoughtId: null };
}

async function renderGraph(
  host: HTMLElement,
  ctx: EditorContext,
  state: GraphPaneState,
  view?: MiniGraphView,
): Promise<void> {
  const token = (state.renderToken += 1);
  // Фокус снимается до await: пока грузятся данные, браузер мог его потерять
  // при пересборке, а после вставки тела его надо вернуть на тот же элемент.
  const focused = readFocusedGraphItem(host);
  const body = await buildGraphBody(ctx, state, view, token);
  // Пока грузились данные, могла стартовать следующая сборка (своя мутация +
  // её realtime-эхо) — устаревшее тело не дописываем вторым графом.
  if (token !== state.renderToken) return;
  host.replaceChildren(body);
  // Фокус после пересборки: приоритет — шарик, переключённый клавиатурой
  // (state.focusBallKey), иначе тот элемент, который держал фокус до неё.
  const focusBallKey = state.focusBallKey ?? focused.ballKey;
  state.focusBallKey = null;
  if (focusBallKey !== null) {
    for (const g of host.querySelectorAll<SVGGElement>('.mini-ball[data-ball-key]')) {
      if (g.dataset.ballKey !== focusBallKey) continue;
      g.querySelector<HTMLButtonElement>('.ui-toggle')?.focus();
      break;
    }
    return;
  }
  if (focused.thoughtId !== null) {
    const selector = `.mini-node[data-thought-id="${CSS.escape(focused.thoughtId)}"] .mini-node-cloud`;
    host.querySelector<HTMLElement>(selector)?.focus();
  }
}

/**
 * Тело вкладки: стягивает всех прямых соседей мысли (структурные
 * «Родители»/«Потомки» + типизированные связи в обе стороны), строки
 * свойств карточки центра и полный список связей; рисует мини-канвас,
 * занимающий всю высоту родителя.
 */
async function buildGraphBody(
  ctx: EditorContext,
  state: GraphPaneState,
  view: MiniGraphView | undefined,
  token: number,
): Promise<HTMLElement> {
  const networkId = requireNetworkId();
  // `links-local-graph--fill` включает flex-растяжение по высоте для всей
  // цепочки `.tab-pane.fixed → .links-local-graph → .mini-graph → viewport`,
  // чтобы viewport (`.mini-graph-viewport--fill`) получил реальное свободное
  // место и заполнил вкладку (приёмка 0.8.1: граф на всю высоту вкладки).
  // Инлайн-стили дублируют CSS-правила — см. комментарий в buildGraphTab.
  const root = div('links-local-graph links-local-graph--fill');
  root.style.flex = '1 1 auto';
  root.style.minHeight = '0';
  state.linkIds.clear();
  state.inactiveLinkIds.clear();
  state.hiddenLinkIds.clear();
  state.neighbourIds.clear();
  state.propertyIds.clear();
  if (ctx.thought === null) {
    root.append(el('p', 'muted', t('graphTab.graphUnavailableThoughtMoreZagruzhaetsya')));
    return root;
  }
  // Сетевые настройки видимости — тот же снимок store, что у карты и
  // «Структур» (L3): неактуальные и содержимое корзины (задача 2028c5e8).
  const visibility = graphVisibility();
  // Параллельно: соседи (обе стороны до total), полный список связей мысли,
  // строки свойств карточки центра (имена шариков = `property_name`) и сама
  // мысль (уже есть в `ctx.thought`).
  //
  // НЕЗАВИСИМОСТЬ ОТ ОТБОРОВ (задача 6811d5e7, п.5): граф показывает все связи
  // мысли ВСЕГДА. Источник — собственные запросы этой вкладки без фильтра
  // типов связей и без `type_id` — отбор карты мыслей (фильтр типов связей на
  // карте и прочие её условия) сюда не передаётся и не должен передаваться.
  const neighbours: Array<{ id: string; title: string }> = [];
  let links: Link[] = [];
  const propertyRows: GraphPropertyRow[] = [];
  try {
    const [loadedNeighbours, grouped, values] = await Promise.all([
      loadAllNeighbours(
        ctx.ownerId,
        (dir, offset, limit) =>
          // Полные флаги: панель обязана ЗНАТЬ неактивных и помеченных
          // соседей — их возврат/восстановление приходят `thought.updated`, и
          // без id в снимке событие отфильтровалось бы (S6). Что рисовать,
          // решают сетевые настройки ниже (задача 2028c5e8).
          etn.thoughts.neighborsPage(
            networkId,
            ctx.ownerId,
            dir,
            limit,
            offset,
            undefined,
            undefined,
            undefined,
            true,
            true,
          ),
        NEIGHBOUR_PAGE,
        visibility.showInactive,
      ),
      // Обе настройки читаются полностью: скрытое остаётся в снимке панели,
      // чтобы восстановление/активация пересобрали граф без перезапуска.
      etn.links.listByThought(networkId, ctx.ownerId, true, true),
      etn.properties.get(networkId, 'thought', ctx.ownerId),
    ]);
    neighbours.push(...loadedNeighbours);
    links = flattenThoughtLinks(grouped);
    for (const value of values) {
      if (!isLinkPropertyRow(value)) continue;
      propertyRows.push({
        property_id: value.property_id,
        property_name: value.property_name,
        direction: value.direction,
        link_type_id: value.link_type_id,
        values: value.values.map((item) => ({ link_id: item.link_id })),
      });
    }
    // Соседи по ПОЛНОМУ списку связей: ребро не должно остаться без пилюли,
    // даже если страница соседей почему-то его не вернула (рассинхрон/корзина).
    // Скрытые настройкой концы остаются в снимке событий, но в отрисовку не
    // попадут ниже.
    const known = new Set(neighbours.map((item) => item.id));
    for (const link of links) {
      const otherId = link.source_id === ctx.ownerId ? link.target_id : link.source_id;
      if (otherId === ctx.ownerId || known.has(otherId)) continue;
      known.add(otherId);
      neighbours.push({ id: otherId, title: '' });
    }
    // Снимок для фильтра realtime-событий: событие о посторонней связи,
    // посторонней мысли или постороннем свойстве не должно пересобирать
    // открытый граф. Пишет только актуальная сборка: устаревшая (её тело уже
    // не попадёт в DOM) не должна подменить снимок свежей.
    if (state.renderToken === token) {
      for (const nb of neighbours) state.neighbourIds.add(nb.id);
      for (const row of propertyRows) state.propertyIds.add(row.property_id);
      for (const link of links) {
        if (link.active !== true) state.inactiveLinkIds.add(link.id);
        if (!isLinkVisible(link, visibility)) state.hiddenLinkIds.add(link.id);
      }
    }
  } catch (err) {
    root.append(el('p', 'muted', t('graphTab.notSucceededLoadGraph', errText(err))));
    return root;
  }

  if (neighbours.length === 0) {
    root.append(el('p', 'muted', t('graphTab.uThoughtNoPryamyhLinks')));
    return root;
  }

  // Соседи для мини-графа — полными карточками (значок/цвета/шрифт/пометки,
  // приёмка 0.8.1 «облачка как везде»): резолв порциями ≤100 до полного
  // списка; при сотнях соседей нейтральных пилюль не остаётся. Неудача
  // резолва — сообщение об ошибке, а не молчаливое усечение (T3 DoD).
  //
  // Центр резолвится В ТОМ ЖЕ наборе: `ctx.thought` — снимок момента открытия
  // редактора, поэтому после realtime-переименования из другого клиента
  // пересборка нарисовала бы старую подпись (замечание 1 круга 4).
  let centerRef: ThoughtRef = ctx.thought;
  const graphRefs: ThoughtRef[] = [];
  try {
    const ids = [ctx.ownerId, ...neighbours.map((nb) => nb.id)];
    const resolved = await resolveAllInBatches(ids, RESOLVE_BATCH, (batch) =>
      etn.thoughts.resolve(networkId, [...batch]),
    );
    const byId = new Map(resolved.map((r) => [r.id, r]));
    centerRef = byId.get(ctx.ownerId) ?? centerRef;
    // Фактический видимый набор: настройки сети + скрытые концы. Скрытая
    // мысль не появляется, а ребро к ней не тянется; центр остаётся всегда —
    // его редактируют (задача 2028c5e8).
    const thoughtVisible = (id: string): boolean => {
      if (id === ctx.ownerId) return true;
      const ref = byId.get(id);
      return ref !== undefined && isThoughtVisible(ref, visibility);
    };
    const visibleLinks = links.filter(
      (link) =>
        isLinkVisible(link, visibility) &&
        thoughtVisible(link.source_id) &&
        thoughtVisible(link.target_id),
    );
    const visibleLinkIds = new Set(visibleLinks.map((link) => link.id));
    // Связь, скрытая из-за конца, тоже в снимке событий: восстановление
    // мысли вернёт ребро на граф (S6, шаг 3).
    if (state.renderToken === token) {
      for (const link of visibleLinks) state.linkIds.add(link.id);
      for (const link of links) {
        if (!visibleLinkIds.has(link.id)) state.hiddenLinkIds.add(link.id);
      }
    }
    const visibleNeighbourIds = new Set<string>();
    for (const link of visibleLinks) {
      const otherId = link.source_id === ctx.ownerId ? link.target_id : link.source_id;
      if (otherId !== ctx.ownerId) visibleNeighbourIds.add(otherId);
    }
    // Порядок пилюль — порядок страницы соседей. Мысль без видимой связи не
    // рисуется: иначе осталась бы пилюля без ребра (блокер круга 3).
    const seen = new Set<string>();
    for (const nb of neighbours) {
      if (!visibleNeighbourIds.has(nb.id) || seen.has(nb.id)) continue;
      const ref = byId.get(nb.id);
      if (ref === undefined) continue;
      seen.add(nb.id);
      graphRefs.push(ref);
    }
    // Страховка на рассинхрон страницы и списка связей: видимый конец ребра
    // не теряется, даже если страница соседей его не вернула.
    for (const id of visibleNeighbourIds) {
      if (seen.has(id)) continue;
      const ref = byId.get(id);
      if (ref === undefined) continue;
      seen.add(id);
      graphRefs.push(ref);
    }
    links = visibleLinks;
  } catch (err) {
    root.append(el('p', 'muted', t('graphTab.notSucceededLoadGraph', errText(err))));
    return root;
  }

  if (graphRefs.length === 0) {
    root.append(el('p', 'muted', t('graphTab.uThoughtNoPryamyhLinks')));
    return root;
  }

  root.append(
    buildMiniGraph({
      thought: centerRef,
      neighbours: graphRefs,
      links,
      propertyRows,
      visibility,
      collapsedKeys: collapsedKeysFor(ctx.ownerId),
      onToggleBall: (groupKey, collapsed) => {
        // Свёрнутость — состояние вкладки, не данные: набор живёт по ownerId
        // весь сеанс, пересборка и live-события его сохраняют (ADR 7b4001a2).
        const keys = collapsedKeysFor(ctx.ownerId);
        if (collapsed) keys.add(groupKey);
        else keys.delete(groupKey);
        state.focusBallKey = miniGraphBallNodeId(groupKey);
        state.reload();
      },
      fillHeight: true,
      ...(view !== undefined ? { view } : {}),
    }),
  );
  return root;
}
