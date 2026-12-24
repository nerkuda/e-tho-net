/**
 * Вид «Таймлапс» (задача f94af44b, элемент `76bf1cdc`, требования 7c98ebca,
 * 44ab45ce, bd2c865a; волна 1 ТП aa432b2b) — волна 3 (задача 17938f0d):
 * полоса времени, настройки, отбор, поиск мысли, состояние даты и позиция в
 * `ui_state`.
 *
 * **Что делает экран.** Читает метаданные истории сети
 * (`GET /networks/{id}/timelapse-history`, контракт 31f2bcdc) и локальное
 * состояние (`ui_state`, ключ {@link TIMELAPSE_STATE_KEY}); считает диапазон
 * полосы от самой ранней даты появления мысли до «сегодня» (61c6cce2),
 * масштаб по умолчанию — по возрасту сети (2de6d77d), позицию — с прижатием
 * к границам и сетке периодов (03b5f7fc). Полоса времени — новый модуль
 * `lib/timelapse/time-strip.ts` (ADR «Полоса времени таймлапса — отдельный
 * модуль lib/timelapse»): ось с тиками и подсветкой периода, ползунок
 * (`uiSlider`), поле точной даты (`dateField`), зум оси Ctrl+колесо, плашка
 * «Перемотка…».
 *
 * **Отбор.** Редактор отбора в настройках (`settings-dialog.ts`) отдаёт
 * AST-определение (профиль `thoughts`, без дефолтов видимости); серверный
 * id-набор собирается `etn.structures.queryIds` постранично до конца
 * (`ids_only`, ключ-курсор), пересекается на клиенте с историей
 * (`filterTimelapseHistory`): показываются только отобранные мысли и связи
 * между ними (0a0e323e, d32c34cd). Выдача истории при этом всегда полная.
 *
 * **Поиск мысли** (094c58ee): мысль есть на выбранный момент — запрос камеры
 * (`camera`; волна 4 `ff013396` наводит камеру), ещё не появилась — ползунок
 * переходит к её появлению (`move`).
 *
 * **«Старт»/«Стоп»** (a1f8ad49). Кнопка недоступна на позиции «сегодня»
 * (`isAtToday`), в пустой сети, во время загрузки и ошибки. Воспроизведение
 * (движок) — волна 4: экран держит состояние `playing` и передаёт команды
 * подключённому драйверу (`setTimelapsePlaybackDriver`); без драйвера
 * переключается только состояние вида (холст — заглушка до волны 4).
 *
 * **Холст** до волны 4 остаётся заглушкой (`emptyState`): при первом входе
 * (позиция не запомнена) ползунок в начале диапазона, пустой холст и
 * подсказка нажать «Старт» (a6f53d18); пустая сеть — своё пустое состояние и
 * недоступный «Старт» (5425158f).
 */

import {
  STRUCTURES_QUERY_IDS_MAX_LIMIT,
  type FilterAst,
  type SearchNameHit,
  type TimelapseHistory,
} from '@etn/shared';

import { div, errText } from '../../lib/dom.js';
import { resolveFirstDayOfWeek, type FirstDayOfWeekSource } from '../../lib/dates.js';
import { etn } from '../../lib/etn.js';
import { t } from '../../lib/i18n.js';
import { notice } from '../../lib/notice.js';
import {
  searchSuggestSource,
  wireSuggest,
  type SuggestEntry,
  type SuggestHandle,
} from '../../lib/suggest-dropdown.js';
import { iconButton, uiButton } from '../../lib/ui/button.js';
import { emptyState, errorState, loadingState } from '../../lib/ui/empty-state.js';
import { fieldInput } from '../../lib/ui/field.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { declarePanel } from '../../lib/ui/panel-nav.js';
import {
  appearanceByThoughtId,
  clampPosition,
  computeTimeRange,
  createTimeStrip,
  defaultScaleForAge,
  filterTimelapseHistory,
  isAtToday,
  networkAgeDays,
  parseTimelapseSavedState,
  searchTargetForThought,
  serializeTimelapseSavedState,
  TIMELAPSE_STATE_KEY,
  type TimeRange,
  type TimelapseSavedState,
  type TimelapseScale,
  type TimelapseSettings,
} from '../../lib/timelapse/time-strip.js';
import { store } from '../../state.js';
import { openTimelapseSettingsDialog } from './settings-dialog.js';

/** Предел страниц серверного id-набора (2000 id на страницу, как у структур). */
const FILTER_PAGES_MAX = 200;

/** Задержка отложенной записи позиции в `ui_state` (переживает серию движений). */
const PERSIST_DELAY_MS = 250;

/** Размер страницы подсказок поиска мысли. */
const SEARCH_PAGE_SIZE = 20;

/** Драйвер воспроизведения таймлапса: подключает волна 4 (`ff013396`). */
export interface TimelapsePlaybackDriver {
  /** «Старт»: непрерывное воспроизведение с текущей позиции. */
  start(): void;
  /** «Стоп»: остановить воспроизведение. */
  stop(): void;
}

/** Подключённый драйвер воспроизведения; `null` — движка ещё нет. */
let playbackDriver: TimelapsePlaybackDriver | null = null;

/** Рукоятка смонтированного экрана для команд и ленивой инициализации. */
let activeScreen: TimelapseScreenHandle | null = null;

interface TimelapseScreenHandle {
  ensureLoaded(): Promise<void>;
  canTogglePlay(): boolean;
  togglePlay(): boolean;
  stopPlayback(): void;
  teardown(): void;
}

/** Драйвер воспроизведения (волна 4); `null` — отсоединить. */
export function setTimelapsePlaybackDriver(driver: TimelapsePlaybackDriver | null): void {
  playbackDriver = driver;
  if (driver === null) activeScreen?.stopPlayback();
}

/** Стандартный маппинг попадания поиска по именам в строку подсказки (S1). */
function nameHitToSuggestEntry(hit: SearchNameHit): SuggestEntry {
  return {
    value: hit.thought_id,
    label: hit.title,
    thought: { ...hit, id: hit.thought_id },
  };
}

/** Постраничный сбор id-набора отбора на сервере по AST (d32c34cd, 0a0e323e). */
async function collectFilterIds(networkId: string, filter: FilterAst): Promise<Set<string>> {
  const ids = new Set<string>();
  let cursor: string | null = null;
  for (let page = 0; page < FILTER_PAGES_MAX; page++) {
    const result = await etn.structures.queryIds(networkId, {
      ast: filter,
      ids_only: true,
      limit: STRUCTURES_QUERY_IDS_MAX_LIMIT,
      offset: 0,
      ...(cursor !== null ? { cursor } : {}),
    });
    for (const id of result.ids) ids.add(id);
    const next = result.next_cursor ?? null;
    if (next === null || result.ids.length === 0) break;
    cursor = next;
  }
  return ids;
}

/**
 * Ленивая инициализация вида при первом показе (единый шаг смены вида —
 * `screens/active-view.ts`). Волна 3: читает состояние и историю сети.
 */
export async function ensureTimelapseInitialised(): Promise<void> {
  if (activeScreen === null) return;
  await activeScreen.ensureLoaded();
}

/**
 * Доступна ли команда «Старт»/«Стоп» (`timelapse.play`): на позиции
 * «сегодня» (a1f8ad49), в пустой сети и пока история не загружена — нет.
 */
export function timelapsePlaybackAvailable(): boolean {
  return activeScreen?.canTogglePlay() ?? false;
}

/** «Старт»/«Стоп» вида — делегат команды `timelapse.play`. */
export function toggleTimelapsePlayback(): boolean {
  return activeScreen?.togglePlay() ?? false;
}

/**
 * Монтирует экран вида в хост рабочего стола; возвращает teardown (снимает
 * экранную панель из обхода F6 — `guard-screen-panels`).
 */
export function mountTimelapse(hostEl: HTMLElement): () => void {
  hostEl.replaceChildren();

  // --- Разметка: строка над холстом, холст-заглушка, полоса времени --------
  const view = div('timelapse-view');
  const toolbar = div('timelapse-toolbar');
  const searchWrap = div('timelapse-search');
  const searchInput = fieldInput({
    type: 'search',
    extraClass: 'timelapse-search-input',
    placeholder: t('timelapse.search.placeholder'),
    ariaLabel: t('timelapse.search.ariaLabel'),
  });
  searchWrap.append(searchInput);
  const toolbarSpacer = div('timelapse-toolbar-spacer');
  const settingsBtn = iconButton({
    icon: svgIcon('settings'),
    title: t('timelapse.settings.button'),
    role: 'ghost',
    onClick: () => openSettings(),
  });
  const playBtn = uiButton({
    label: t('timelapse.action.start'),
    role: 'secondary',
    disabled: true,
    onClick: () => {
      togglePlay();
    },
  });
  toolbar.append(searchWrap, toolbarSpacer, settingsBtn, playBtn);

  const canvasArea = div('timelapse-canvas-area');
  // Центральная область вида — холст (до волны 4 заглушка), корень панели
  // `screen.timelapse` (`guard-screen-panels`).
  const canvasRoot = div('canvas-empty');
  canvasArea.append(canvasRoot);
  const stripHost = div('timelapse-strip-host');
  view.append(toolbar, canvasArea, stripHost);
  hostEl.append(view);

  // --- Состояние экрана ----------------------------------------------------
  let destroyed = false;
  let loading = true;
  let error: string | null = null;
  let history: TimelapseHistory | null = null;
  let saved: TimelapseSavedState = parseTimelapseSavedState(null);
  let appearance = new Map<string, number>();
  let range: TimeRange | null = null;
  let scale: TimelapseScale = 'day';
  let positionMs: number | null = null;
  let filterIds: ReadonlySet<string> | null = null;
  let filtered: TimelapseHistory | null = null;
  let filterLoading = false;
  let filterError: string | null = null;
  let filterSeq = 0;
  let playing = false;
  let cameraTarget: string | null = null;
  let loadedKey: string | null = null;
  let loadingKey: string | null = null;
  let failedKey: string | null = null;
  let loadedNetworkId: string | null = null;
  let loadSeq = 0;
  let loadPromise: Promise<void> | null = null;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  const firstDayOfWeek: FirstDayOfWeekSource = () => store.state.network?.first_day_of_week;
  const fdw = (): number => resolveFirstDayOfWeek(firstDayOfWeek);
  let lastFdw = fdw();

  // --- Полоса времени (новый модуль lib/timelapse/time-strip.ts) ----------
  const strip = createTimeStrip({
    firstDayOfWeek,
    onPositionChange: (ms) => {
      setPosition(ms, 'debounced');
    },
  });
  stripHost.append(strip.root);

  // Поиск мысли (094c58ee): подсказки по именам мыслей сети.
  const searchSource = searchSuggestSource({
    header: t('timelapse.search.header'),
    load: async (query: string): Promise<SuggestEntry[]> => {
      const networkId = store.state.networkId;
      const text = query.trim();
      if (networkId === null || text === '') return [];
      try {
        const response = await etn.thoughts.search(networkId, {
          q: text,
          scope: 'names',
          limit: SEARCH_PAGE_SIZE,
          offset: 0,
        });
        return response.by_names.map(nameHitToSuggestEntry);
      } catch {
        return [];
      }
    },
  });
  const suggest: SuggestHandle = wireSuggest(searchInput, {
    sources: [searchSource],
    pickFirstOnEnter: true,
    minWidth: 260,
    onPick: (entry) => {
      searchInput.value = entry.label;
      handleSearchPick(entry.value);
    },
  });

  // Экранная панель F6-обхода (`screen.timelapse`).
  const screenPanel = declarePanel({
    id: 'screen.timelapse',
    labelKey: 'panel.timelapse',
    root: canvasRoot,
    caretContainerId: null,
  });

  // --- Синхронизация DOM ---------------------------------------------------

  function renderCanvasState(): void {
    canvasRoot.replaceChildren();
    if (loading) {
      canvasRoot.append(loadingState());
      return;
    }
    if (error !== null) {
      canvasRoot.append(
        errorState(error, {
          label: t('timelapse.retry'),
          onClick: () => {
            void startLoad();
          },
        }),
      );
      return;
    }
    if (history !== null && range === null) {
      canvasRoot.append(
        emptyState({ title: t('timelapse.empty.title'), hint: t('timelapse.empty.hint') }),
      );
      return;
    }
    canvasRoot.append(
      emptyState({ title: t('timelapse.stub.title'), hint: t('timelapse.stub.hint') }),
    );
  }

  function syncStrip(): void {
    strip.setState({
      range,
      scale,
      positionMs,
      disabled: loading || error !== null || range === null,
    });
  }

  function canStart(): boolean {
    return (
      !loading &&
      error === null &&
      history !== null &&
      range !== null &&
      positionMs !== null &&
      !isAtToday(positionMs, range)
    );
  }

  function syncPlayButton(): void {
    if (playing) {
      playBtn.textContent = t('timelapse.action.stop');
      playBtn.disabled = range === null;
    } else {
      playBtn.textContent = t('timelapse.action.start');
      playBtn.disabled = !canStart();
    }
  }

  function syncAttrs(): void {
    const historyState = loading
      ? 'loading'
      : error !== null
        ? 'error'
        : history === null
          ? 'loading'
          : range === null
            ? 'empty'
            : 'ready';
    view.setAttribute('data-timelapse-history-state', historyState);
    view.setAttribute('data-timelapse-scale', scale);
    view.setAttribute('data-timelapse-range-start', range === null ? '' : String(range.startMs));
    view.setAttribute('data-timelapse-range-end', range === null ? '' : String(range.endMs));
    view.setAttribute('data-timelapse-position', positionMs === null ? '' : String(positionMs));
    view.setAttribute(
      'data-timelapse-at-today',
      range !== null && positionMs !== null && isAtToday(positionMs, range) ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-playing', playing ? 'true' : 'false');
    view.setAttribute('data-timelapse-play-disabled', playBtn.disabled ? 'true' : 'false');
    view.setAttribute('data-timelapse-history-thoughts', String(history?.thoughts.length ?? 0));
    view.setAttribute('data-timelapse-history-links', String(history?.links.length ?? 0));
    view.setAttribute('data-timelapse-visible-thoughts', String(filtered?.thoughts.length ?? 0));
    view.setAttribute('data-timelapse-visible-links', String(filtered?.links.length ?? 0));
    view.setAttribute('data-timelapse-filter-active', saved.filter !== null ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-filter-count',
      filterIds === null ? '' : String(filterIds.size),
    );
    view.setAttribute('data-timelapse-filter-loading', filterLoading ? 'true' : 'false');
    view.setAttribute('data-timelapse-filter-error', filterError === null ? '' : 'true');
    view.setAttribute('data-timelapse-camera-target', cameraTarget ?? '');
  }

  function syncAll(): void {
    syncStrip();
    renderCanvasState();
    syncPlayButton();
    syncAttrs();
  }

  // --- Сохранение состояния в ui_state (03b5f7fc) ---------------------------

  function flushPersist(): void {
    if (persistTimer === null) return;
    clearTimeout(persistTimer);
    persistTimer = null;
    const networkId = loadedNetworkId ?? store.state.networkId;
    if (networkId === null) return;
    const payload = serializeTimelapseSavedState(saved);
    void etn.ui.setState(networkId, TIMELAPSE_STATE_KEY, payload).catch(() => undefined);
  }

  function persistState(mode: 'now' | 'debounced'): void {
    const networkId = loadedNetworkId ?? store.state.networkId;
    if (networkId === null) return;
    const payload = serializeTimelapseSavedState(saved);
    if (mode === 'debounced') {
      if (persistTimer !== null) clearTimeout(persistTimer);
      persistTimer = setTimeout(() => {
        persistTimer = null;
        void etn.ui.setState(networkId, TIMELAPSE_STATE_KEY, payload).catch(() => undefined);
      }, PERSIST_DELAY_MS);
      return;
    }
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    void etn.ui.setState(networkId, TIMELAPSE_STATE_KEY, payload).catch(() => undefined);
  }

  // --- Позиция, playback, настройки, поиск ----------------------------------

  function stopPlaybackInternal(): void {
    if (!playing) return;
    playing = false;
    playbackDriver?.stop();
    syncPlayButton();
    syncAttrs();
  }

  function setPosition(nextMs: number, persist: 'now' | 'debounced'): void {
    if (range === null) return;
    const clamped = clampPosition(nextMs, range, scale, fdw());
    positionMs = clamped;
    saved.positionMs = clamped;
    cameraTarget = null;
    if (playing) stopPlaybackInternal();
    syncStrip();
    syncPlayButton();
    syncAttrs();
    persistState(persist);
  }

  function handleSearchPick(thoughtId: string): void {
    if (range === null || positionMs === null || history === null) return;
    const target = searchTargetForThought(thoughtId, appearance, positionMs, range, scale, fdw());
    if (target.kind === 'unknown') return;
    if (target.kind === 'move') {
      setPosition(target.positionMs, 'now');
      return;
    }
    cameraTarget = target.thoughtId;
    syncAttrs();
  }

  function openSettings(): void {
    const networkId = store.state.networkId;
    if (networkId === null) return;
    openTimelapseSettingsDialog({
      networkId,
      settings: {
        scale,
        speedDaysPerSec: saved.speedDaysPerSec,
        quality: saved.quality,
        filter: saved.filter,
      },
      onApply: (next) => {
        applySettings(next);
      },
    });
  }

  function applySettings(next: TimelapseSettings): void {
    stopPlaybackInternal();
    const filterChanged = JSON.stringify(saved.filter) !== JSON.stringify(next.filter);
    saved = {
      ...saved,
      scale: next.scale,
      speedDaysPerSec: next.speedDaysPerSec,
      quality: next.quality,
      filter: next.filter,
    };
    scale = next.scale;
    range = history === null ? null : computeTimeRange(history, scale, fdw(), Date.now());
    if (range === null) {
      positionMs = null;
      saved.positionMs = null;
    } else {
      positionMs = clampPosition(saved.positionMs ?? range.startMs, range, scale, fdw());
      saved.positionMs = positionMs;
    }
    cameraTarget = null;
    syncAll();
    persistState('now');
    if (filterChanged) void refreshFilter();
  }

  // --- Отбор: серверный id-набор + пересечение на клиенте -------------------

  function updateFiltered(): void {
    filtered = history === null ? null : filterTimelapseHistory(history, filterIds);
  }

  async function refreshFilter(): Promise<void> {
    const filter = saved.filter;
    const networkId = loadedNetworkId;
    const seq = ++filterSeq;
    if (filter === null || networkId === null) {
      filterIds = null;
      filterLoading = false;
      filterError = null;
      updateFiltered();
      syncAttrs();
      return;
    }
    filterLoading = true;
    filterError = null;
    syncAttrs();
    try {
      const ids = await collectFilterIds(networkId, filter);
      if (seq !== filterSeq || destroyed) return;
      filterIds = ids;
      filterLoading = false;
      updateFiltered();
      syncAttrs();
    } catch (err) {
      if (seq !== filterSeq || destroyed) return;
      filterIds = new Set<string>();
      filterLoading = false;
      filterError = errText(err);
      updateFiltered();
      syncAttrs();
      notice(t('timelapse.filter.failed', filterError), 'error');
    }
  }

  // --- Загрузка истории и состояния ----------------------------------------

  async function runLoad(
    networkId: string | null,
    layerId: string | null,
    key: string,
  ): Promise<void> {
    const seq = ++loadSeq;
    flushPersist();
    loadingKey = key;
    failedKey = null;
    stopPlaybackInternal();
    loading = true;
    error = null;
    history = null;
    range = null;
    positionMs = null;
    appearance = new Map();
    saved = parseTimelapseSavedState(null);
    filterIds = null;
    filtered = null;
    filterLoading = false;
    filterError = null;
    filterSeq++;
    cameraTarget = null;
    loadedKey = null;
    loadedNetworkId = null;
    syncAll();
    if (networkId === null) {
      if (seq === loadSeq) loading = false;
      syncAll();
      return;
    }
    try {
      const [rawSaved, snapshot] = await Promise.all([
        etn.ui.getState(networkId, TIMELAPSE_STATE_KEY).catch(() => null),
        etn.networks.timelapseHistory(networkId, layerId ?? undefined),
      ]);
      if (seq !== loadSeq || destroyed) return;
      const parsed = parseTimelapseSavedState(rawSaved);
      const nowMs = Date.now();
      const ageDays = networkAgeDays(snapshot, nowMs);
      const effectiveScale = parsed.scale ?? defaultScaleForAge(ageDays);
      const computedRange = computeTimeRange(snapshot, effectiveScale, fdw(), nowMs);
      const nextPosition =
        computedRange === null
          ? null
          : parsed.positionMs === null
            ? computedRange.startMs
            : clampPosition(parsed.positionMs, computedRange, effectiveScale, fdw());
      saved = parsed;
      if (computedRange !== null && nextPosition !== null) saved.positionMs = nextPosition;
      history = snapshot;
      appearance = appearanceByThoughtId(snapshot);
      scale = effectiveScale;
      range = computedRange;
      positionMs = nextPosition;
      loadedNetworkId = networkId;
      loadedKey = key;
      loading = false;
      updateFiltered();
      syncAll();
      // Восстановленная или прижатая позиция (03b5f7fc) и первый вход: фиксируем
      // в ui_state, чтобы следующий вход не считался первым.
      if (computedRange !== null) persistState('now');
      if (saved.filter !== null) void refreshFilter();
    } catch (err) {
      if (seq !== loadSeq || destroyed) return;
      loading = false;
      error = errText(err);
      failedKey = key;
      history = null;
      range = null;
      positionMs = null;
      updateFiltered();
      syncAll();
    }
  }

  function startLoad(): Promise<void> {
    const networkId = store.state.networkId;
    const layerId = store.state.currentLayer?.id ?? null;
    const key = networkId === null ? '' : `${networkId}:${layerId ?? ''}`;
    loadingKey = key;
    const promise = runLoad(networkId, layerId, key);
    loadPromise = promise;
    const cleanup = (): void => {
      if (loadingKey === key) loadingKey = null;
      if (loadPromise === promise) loadPromise = null;
    };
    void promise.then(cleanup, cleanup);
    return promise;
  }

  async function ensureLoaded(): Promise<void> {
    if (destroyed) return;
    const networkId = store.state.networkId;
    if (networkId === null) return;
    const key = `${networkId}:${store.state.currentLayer?.id ?? ''}`;
    if (loadedKey === key) return;
    if (loadingKey === key && loadPromise !== null) {
      await loadPromise;
      return;
    }
    if (loadingKey !== null) return;
    await startLoad();
  }

  function canTogglePlay(): boolean {
    if (playing) return range !== null;
    return canStart();
  }

  function togglePlay(): boolean {
    if (playing) {
      stopPlaybackInternal();
      return true;
    }
    if (!canTogglePlay()) return false;
    playing = true;
    playbackDriver?.start();
    syncPlayButton();
    syncAttrs();
    return true;
  }

  // --- Подписка на смену сети, слоя и первого дня недели --------------------

  const unsubscribe = store.subscribe(() => {
    if (destroyed) return;
    if (store.state.activeView === 'timelapse') {
      const networkId = store.state.networkId;
      const key =
        networkId === null ? null : `${networkId}:${store.state.currentLayer?.id ?? ''}`;
      if (
        key !== null &&
        key !== loadedKey &&
        key !== loadingKey &&
        key !== failedKey &&
        !loading
      ) {
        void startLoad();
      }
    }
    const currentFdw = fdw();
    if (currentFdw !== lastFdw) {
      lastFdw = currentFdw;
      if (history !== null && range !== null) {
        range = computeTimeRange(history, scale, currentFdw, Date.now());
        if (range === null) {
          positionMs = null;
          saved.positionMs = null;
        } else {
          positionMs = clampPosition(positionMs ?? range.startMs, range, scale, currentFdw);
          saved.positionMs = positionMs;
        }
        cameraTarget = null;
        syncAll();
        persistState('now');
      }
    }
  });

  // --- Запуск и teardown ----------------------------------------------------

  renderCanvasState();
  syncStrip();
  syncPlayButton();
  syncAttrs();
  if (store.state.activeView === 'timelapse' && store.state.networkId !== null) {
    void startLoad();
  }

  const handle: TimelapseScreenHandle = {
    ensureLoaded,
    canTogglePlay,
    togglePlay,
    stopPlayback: stopPlaybackInternal,
    teardown: () => {
      if (destroyed) return;
      flushPersist();
      destroyed = true;
      loadSeq++;
      filterSeq++;
      unsubscribe();
      if (playing) {
        playing = false;
        playbackDriver?.stop();
      }
      suggest.dispose();
      strip.destroy();
      screenPanel.remove();
      view.remove();
      if (activeScreen === handle) activeScreen = null;
    },
  };
  activeScreen = handle;

  return () => {
    handle.teardown();
  };
}
