/**
 * Вид «Таймлапс» (задача f94af44b, элемент `76bf1cdc`, требования 7c98ebca,
 * 44ab45ce, bd2c865a; волна 1 ТП aa432b2b) — волны 3 (задача 17938f0d) и 4
 * (задача ff013396): полоса времени, настройки, отбор, поиск мысли, состояние
 * даты и позиция в `ui_state`, а также движок графа (`lib/timelapse/engine.ts`).
 *
 * **Что делает экран.** Читает метаданные истории сети
 * (`GET /networks/{id}/timelapse-history`, контракт 31f2bcdc) и локальное
 * состояние (`ui_state`, ключ {@link TIMELAPSE_STATE_KEY}); считает диапазон
 * полосы от самой ранней даты появления мысли до «сегодня» (61c6cce2),
 * масштаб по умолчанию — по возрасту сети (2de6d77d), позицию — с прижатием
 * к границам и сетке периодов (03b5f7fc). Полоса времени — модуль
 * `lib/timelapse/time-strip.ts`.
 *
 * **Отбор.** Редактор отбора в настройках (`settings-dialog.ts`) отдаёт
 * AST-определение (профиль `thoughts`, без дефолтов видимости); серверный
 * id-набор собирается `etn.structures.queryIds` постранично до конца
 * (`ids_only`, ключ-курсор), пересекается на клиенте с историей
 * (`filterTimelapseHistory`): показываются только отобранные мысли и связи
 * между ними (0a0e323e, d32c34cd). Выдача истории при этом всегда полная.
 *
 * **Движок (волна 4; ревизия 24.12.2026).** Экран держит адаптер
 * `createTimelapseEngine` (force-graph 1.52.1, Canvas 2D + d3-force,
 * ADR 7167fbe6): на кадр позиции проецирует историю
 * (`lib/timelapse/projection.ts`, правила таблицы решения 4), отдаёт движку
 * укладку/камеру/облачка-силуэты (mini ↔ обычные по зуму, 7a6e7cdd), линии
 * из свойств связи (как на карте) и физику драга, слушает его колбэки.
 * Одиночный клик по мысли на паузе открывает вкладку «Дневник» с первой
 * записью периода (e66de4d9), а без записей дня в выбранном периоде —
 * обычное открытие мысли в редакторе, как на карте (ревизия 6); правый
 * клик — меню мысли/связи; подпись типа связи — DOM-слой на паузе (09eba8ab).
 * Живые WS-события применяются редьюсером `lib/timelapse/live.ts`: на «сегодня»
 * картина обновляется сразу, в прошлом замирает до перехода к «сегодня»
 * (7dcb8bf1, a6646f0f); визуальные правки редактора перечитываются движком
 * сразу (`refreshThoughts`, ревизия 6). Пользовательских предупреждений о
 * медленности нет (ревизия 97be1611/b08948d0 по приёмке заказчика, ошибка
 * 24bd993c): единственное уведомление — недоступность запуска движка
 * (`.timelapse-webgl-notice`), без него вида нет.
 *
 * **Поиск мысли** (094c58ee): мысль есть на выбранный момент — камера
 * наводится на неё (`engine.focusThought`), ещё не появилась — ползунок
 * переходит к её появлению (`move`).
 *
 * **«Старт»/«Стоп»** (a1f8ad49). Кнопка недоступна на позиции «сегодня»
 * (`isAtToday`), в пустой сети, во время загрузки и ошибки. Воспроизведение
 * ведёт движок; экран держит состояние `playing` и синхронизирует полосу.
 */

import {
  STRUCTURES_QUERY_IDS_MAX_LIMIT,
  UI_STATE_KEY,
  type AnyRealtimeEvent,
  type FilterAst,
  type SearchNameHit,
  type TimelapseHistory,
} from '@etn/shared';

import { showLinkContextMenu, showOutOfCanvasThoughtMenu } from '../../canvas/context-menu.js';
import { div, errText, span } from '../../lib/dom.js';
import { resolveFirstDayOfWeek, type FirstDayOfWeekSource } from '../../lib/dates.js';
import { openRecordInEditor, openThoughtInEditor } from '../../editor/editor.js';
import { setTimelapseEditDate } from '../../lib/edit-date-context.js';
import { currentThoughtId } from '../../history.js';
import { doubleClickFocusOnMap } from '../../lib/thought-cloud.js';
import { etn } from '../../lib/etn.js';
import { cachedHomeId, getHomeId } from '../../lib/home.js';
import { t } from '../../lib/i18n.js';
import { onRoutedRealtimeEvent } from '../../lib/live/index.js';
import { notice } from '../../lib/notice.js';
import { dayClock } from '../../lib/today.js';
import {
  searchSuggestSource,
  wireSuggest,
  type SuggestEntry,
  type SuggestHandle,
} from '../../lib/suggest-dropdown.js';
import { mountFilterPanelFrame, type FilterPanelFrameHandle } from '../../lib/filter-panel-frame.js';
import { splitterElement } from '../../lib/ui/splitter.js';
import { iconButton, uiButton } from '../../lib/ui/button.js';
import { emptyState, errorState, loadingState } from '../../lib/ui/empty-state.js';
import { fieldInput } from '../../lib/ui/field.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { declarePanel } from '../../lib/ui/panel-nav.js';
import { menuAction } from '../../lib/menu.js';
import {
  saveBinaryResultFailure,
  screenshotDialogLabels,
  videoDialogLabels,
} from '../../lib/main-failure.js';
import { dataUrlToBase64, suggestExportFilename } from '../../lib/timelapse/export.js';
import { composeScreenshotWithLogo, ensureLogoLoaded } from '../../lib/timelapse/export-canvas.js';
import {
  blobToBase64,
  startTimelapseRecording,
  type RecordingResult,
  type RecordingSession,
} from '../../lib/timelapse/export-recorder.js';
import {
  createTimelapseEngine,
  type TimelapseEngineHandle,
  type TimelapseFrameInfo,
} from '../../lib/timelapse/engine.js';
import { applyTimelapseLiveEvent } from '../../lib/timelapse/live.js';
import {
  buildTimelapseIndex,
  diaryActiveInPeriod,
  type IndexedDiaryEntry,
  type TimelapseIndex,
} from '../../lib/timelapse/projection.js';
import {
  appearanceByThoughtId,
  clampPosition,
  computeTimeRange,
  createTimeStrip,
  defaultScaleForAge,
  filterTimelapseHistory,
  isAtLiveEnd,
  isAtToday,
  networkAgeDays,
  parseTimelapseSavedState,
  periodIncludesNow,
  searchTargetForThought,
  serializeTimelapseSavedState,
  TIMELAPSE_STATE_KEY,
  type TimeRange,
  type TimelapsePeriodBound,
  type TimelapseSavedState,
  type TimelapseScale,
  type TimelapseSettings,
} from '../../lib/timelapse/time-strip.js';
import {
  filterTimelapseHistoryByLinkTypes,
  normalizeTimelapseLinkFilter,
} from '../../lib/timelapse/link-filter.js';
import {
  buildTimelapseFilterPanel,
  type TimelapseFilterDraft,
  type TimelapseFilterPanelHandle,
} from './filter-panel.js';
import { store } from '../../state.js';
import { openTimelapseSettingsDialog } from './settings-dialog.js';

/** Предел страниц серверного id-набора (2000 id на страницу, как у структур). */
const FILTER_PAGES_MAX = 200;

/** Задержка отложенной записи позиции в `ui_state` (переживает серию движений). */
const PERSIST_DELAY_MS = 250;

/** Ширина панели отбора таймлапса — как у «Структур мыслей» (230–420 px). */
const TIMELAPSE_FILTER_W_MIN = 230;
const TIMELAPSE_FILTER_W_MAX = 420;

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

/** Хуки сценария скриншота — тестовые подмены боевых зависимостей экрана. */
export interface ScreenshotExportHooks {
  /** Композиция логотипа ETN; по умолчанию `composeScreenshotWithLogo`. */
  compose?: (pageDataUrl: string) => Promise<string | null>;
  /** Уведомление пользователя; по умолчанию `notice`. */
  notify?: (message: string, kind: 'success' | 'error') => void;
  /** Экран ещё жив после `await`; по умолчанию — жив. */
  isAlive?: () => boolean;
}

/**
 * Сценарий скриншота таймлапса (de752e56, требования a67559cb, 81e1bff8):
 * снимок страницы `capturePage` → логотип ETN в левом нижнем углу →
 * `writeClipboardImage` (буфер обмена) → `saveBinaryFile` (диалог сохранения
 * PNG). Целиком на клиенте, без обращений к серверу.
 *
 * Логотип ставится всегда (запрет ADR `648922f3`): если композиция не
 * удалась (`compose` вернул `null`), копирования и сохранения нет — только
 * уведомление об ошибке снимка.
 */
export async function runScreenshotExport(hooks: ScreenshotExportHooks = {}): Promise<void> {
  const notify = hooks.notify ?? notice;
  const notifyError = (message: string): void => notify(message, 'error');
  const notifySuccess = (message: string): void => notify(message, 'success');
  const isAlive = hooks.isAlive ?? (() => true);

  const capture = await etn.system.capturePage();
  if (!isAlive()) return;
  if (capture.status !== 'ok') {
    notifyError(t('timelapse.export.captureFailed'));
    return;
  }
  const composed =
    hooks.compose !== undefined
      ? await hooks.compose(capture.dataUrl)
      : await composeScreenshotWithLogo(capture.dataUrl);
  if (!isAlive()) return;
  if (composed === null) {
    notifyError(t('timelapse.export.captureFailed'));
    return;
  }
  const dataUrl = composed;
  const dataBase64 = dataUrlToBase64(dataUrl);
  if (dataBase64 === null) {
    notifyError(t('timelapse.export.captureFailed'));
    return;
  }
  const clipped = await etn.system.writeClipboardImage(dataUrl);
  if (!isAlive()) return;
  if (clipped.status === 'ok') notifySuccess(t('timelapse.export.copied'));
  else notifyError(t('timelapse.export.clipboardFailed'));
  const saved = await etn.system.saveBinaryFile({
    suggestedFilename: suggestExportFilename('screenshot', 'png', dayClock.nowMs()),
    dataBase64,
    extensions: ['png'],
    labels: screenshotDialogLabels(),
  });
  if (!isAlive()) return;
  if (saved.status === 'cancelled') return;
  const failure = saveBinaryResultFailure(saved);
  if (failure !== null) notifyError(t('timelapse.export.saveFailed', failure));
  else if (saved.status === 'saved') {
    notifySuccess(t('timelapse.export.saved', saved.saved_path));
  }
}

/**
 * Монтирует экран вида в хост рабочего стола; возвращает teardown (снимает
 * экранную панель из обхода F6 — `guard-screen-panels`).
 */
export function mountTimelapse(hostEl: HTMLElement): () => void {
  hostEl.replaceChildren();
  const mountOpenedAt = performance.now();

  // --- Разметка: строка над холстом, холст, полоса времени ----------------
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
  const screenshotBtn = uiButton({
    label: t('timelapse.action.screenshot'),
    role: 'secondary',
    disabled: true,
    onClick: () => {
      void takeScreenshot();
    },
  });
  screenshotBtn.classList.add('timelapse-screenshot-btn');
  // Ревизия 6: вписать всю показанную сеть в видимую область холста.
  // Ревизия 8 (волна 8, ошибка 24bd993c): кнопка — только иконка, подпись
  // только во всплывающей подсказке (title/aria-label).
  const fitBtn = iconButton({
    icon: svgIcon('maximize'),
    title: t('timelapse.action.fitNetwork'),
    role: 'secondary',
    class: 'timelapse-fit-btn',
    disabled: true,
    onClick: () => {
      engine?.fitNetwork();
    },
  });
  // Кнопка панели условий отбора — плавающая `.fp-toggle` общего каркаса в
  // левом верхнем углу полотна (волна 9, ошибка 24bd993c), как на «Структурах
  // мыслей» и прочих столах; индикатор активного отбора при скрытой панели
  // включает каркас (`setIndicator`, сигнал «показаны не все мысли»).
  toolbar.append(searchWrap, toolbarSpacer, settingsBtn, screenshotBtn, fitBtn);

  const canvasArea = div('timelapse-canvas-area');
  // Центральная область вида — заглушка/подсказка (волна 3) и холст движка
  // (волна 4); корень панели `screen.timelapse` (`guard-screen-panels`).
  const canvasRoot = div('canvas-empty');
  // Единственное уведомление в области движка — не удалось запустить
  // (ревизия 24.12.2026 по приёмке заказчика; движок Canvas 2D): о
  // медленности предупреждений нет.
  const webglNotice = div('timelapse-webgl-notice hidden');
  const webglNoticeText = span('', 'timelapse-webgl-notice-text');
  webglNotice.append(webglNoticeText);
  canvasArea.append(canvasRoot, webglNotice);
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
  /** Реально применённый к графу отбор (`null` — показаны все мысли). */
  let appliedFilter: FilterAst | null = null;
  /** Панель условий отбора открыта (по умолчанию скрыта). */
  let filterPanelVisible = false;
  let filterPanel: TimelapseFilterPanelHandle | null = null;
  let filterFrame: FilterPanelFrameHandle | null = null;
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

  // Состояние волны 4: индекс проекции, движок, кадр, живой режим, бюджет.
  let engine: TimelapseEngineHandle | null = null;
  let index: TimelapseIndex | null = null;
  let homeId: string | null = null;
  let webglUnavailable = false;
  let lastFrameInfo: TimelapseFrameInfo | null = null;
  let liveDirty = false;
  let liveResync = false;
  let liveUnsubscribe: (() => void) | null = null;
  let liveEvents = 0;

  // Экспорт (задача de752e56, волна 5): скриншот и запись ролика.
  /** Переключатель записи включён (запись начнётся со «Старта»). */
  let recordArmed = false;
  /** Идущая запись ролика; `null` — записи нет. */
  let recordingSession: RecordingSession | null = null;
  /** Идёт локальная операция экспорта (скриншот/диалог/финализация) — блокирует повтор. */
  let exportBusy = false;

  const firstDayOfWeek: FirstDayOfWeekSource = () => store.state.network?.first_day_of_week;
  const fdw = (): number => resolveFirstDayOfWeek(firstDayOfWeek);
  let lastFdw = fdw();

  // --- Движок (force-graph, ADR 7167fbe6, волна 4; ревизия 24.12.2026) ----
  // Создаётся до подписок: при недоступности движка сразу приходит
  // `onWebglUnavailable` (колбэк синхронный, состояние/DOM выше уже готовы).
  engine = createTimelapseEngine({
    container: canvasArea,
    networkId: () => loadedNetworkId ?? store.state.networkId ?? '',
    openedAtMs: mountOpenedAt,
    callbacks: {
      onPositionChange: (ms) => {
        handleEnginePosition(ms);
      },
      onPlaybackStop: () => {
        handleEnginePlaybackStop();
      },
      onWebglUnavailable: () => {
        setWebglUnavailable();
      },
      onSkippingChange: (skipping) => {
        strip.setSkipping(skipping);
      },
      onThoughtClick: (thoughtId) => {
        handleThoughtClick(thoughtId);
      },
      // Волна 10 (ошибка 24bd993c): двойной клик по облачку — переход на
      // «Карту мыслей» с этой мыслью в фокусе (жест карты/облачков фабрики).
      onThoughtDoubleClick: (thoughtId) => {
        if (playing) return;
        doubleClickFocusOnMap(thoughtId);
      },
      onThoughtMenu: (event, thoughtId, title) => {
        void showOutOfCanvasThoughtMenu(
          { event },
          { id: thoughtId, title, dir: 'children' },
          {
            // Волна 7: «Установить отбор» — первый пункт меню облачка (только
            // таймлапс): иерархия выбранной мысли по всем типам связей.
            leadingItems: [
              menuAction(t('timelapse.filterPanel.setFilter'), () => {
                filterPanel?.setFilterFromThought(thoughtId, title);
              }),
            ],
          },
        );
      },
      onLinkMenu: (event, linkId) => {
        showLinkContextMenu(event, linkId);
      },
      onFrame: (info) => {
        lastFrameInfo = info;
        syncCanvasVisibility();
        syncAttrs();
      },
    },
  });

  // --- Полоса времени (новый модуль lib/timelapse/time-strip.ts) ----------
  const strip = createTimeStrip({
    firstDayOfWeek,
    onPositionChange: (ms) => {
      setPosition(ms, 'debounced');
    },
    onPlayToggle: () => {
      togglePlay();
    },
    onRecordToggle: (pressed) => {
      handleRecordToggle(pressed);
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

  // Панель условий отбора (волна 7): тот же каркас и классы, что у «Структур
  // мыслей» (`st-filter` + `fp-panel`/`fp-splitter`, слева, ширина 300 px и
  // перетаскивание 230–420). Холст движка лежит абсолютом на всю область и
  // остаётся под панелью — открытая панель не сужает холст (решение 17 ТП).
  filterPanel = buildTimelapseFilterPanel({
    onDraftChange: handleFilterDraftChange,
    onApply: handleFilterApply,
  });
  const filterSplitter = splitterElement('timelapse-filter-splitter');
  canvasArea.append(filterPanel.root, filterSplitter);
  filterFrame = mountFilterPanelFrame({
    container: canvasArea,
    panel: filterPanel.root,
    splitter: filterSplitter,
    stateKey: UI_STATE_KEY.TIMELAPSE_FILTER_PANEL,
    minSize: TIMELAPSE_FILTER_W_MIN,
    maxSize: TIMELAPSE_FILTER_W_MAX,
    initialHidden: true,
    persistHidden: false,
    fixedPlacement: 'side',
    onHiddenChange: (hidden) => {
      filterPanelVisible = !hidden;
      syncFilterToggle();
      syncAttrs();
    },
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
      playing,
      playDisabled: playing ? range === null : !canStart(),
      recordPressed: recordingSession !== null || recordArmed,
      recordDisabled: !canArmRecord(),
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

  function syncCanvasVisibility(): void {
    const busy = loading || error !== null || history === null || range === null;
    const engineActive = engine !== null && engine.available && !busy;
    const hideStub = engineActive && (lastFrameInfo?.visibleNodes ?? 0) > 0;
    canvasRoot.classList.toggle('hidden', hideStub);
  }

  /** Доступен ли скриншот: история на экране, не идёт запись/экспорт. */
  function canTakeScreenshot(): boolean {
    return canExport() && !exportBusy && recordingSession === null;
  }

  /** Можно ли трогать переключатель записи (идёт запись или экспорт — нет). */
  function canArmRecord(): boolean {
    return canExport() && !exportBusy && recordingSession === null;
  }

  /** Экспорт возможен, когда есть загруженная непустая история и диапазон. */
  function canExport(): boolean {
    return !loading && error === null && history !== null && range !== null;
  }

  /** Доступна ли кнопка «Вписать сеть»: движок активен и история готова. */
  function canFitNetwork(): boolean {
    return canExport() && engine !== null && engine.available;
  }

  /** Синхронизация верхних кнопок экспорта и вписывания сети. */
  function syncExportControls(): void {
    screenshotBtn.disabled = !canTakeScreenshot();
    fitBtn.disabled = !canFitNetwork();
  }

  /**
   * Синхронизировать контекст даты правки истории с позицией ползунка
   * (задача a9928f79, ADR 5f1e4ad0): мутации из GUI на активном таймлапсе
   * датируются этой датой; на других видах контекст сброшен.
   */
  function syncEditDateContext(): void {
    if (destroyed || store.state.activeView !== 'timelapse' || positionMs === null) {
      setTimelapseEditDate(null);
      return;
    }
    setTimelapseEditDate(new Date(positionMs).toISOString());
  }

  function syncAttrs(): void {
    syncEditDateContext();
    syncExportControls();
    syncFilterToggle();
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
    view.setAttribute('data-timelapse-today', dayClock.today());
    view.setAttribute('data-timelapse-range-start', range === null ? '' : String(range.startMs));
    view.setAttribute('data-timelapse-range-end', range === null ? '' : String(range.endMs));
    view.setAttribute('data-timelapse-position', positionMs === null ? '' : String(positionMs));
    // Позиция на последней границе диапазона: «сегодня» или граница «по»
    // периода (задача 8c67e1ef); живой срез дополнительно требует, чтобы
    // период не был обрезан прошлым.
    view.setAttribute(
      'data-timelapse-at-today',
      range !== null && positionMs !== null && isAtToday(positionMs, range) ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-live', isLivePosition() ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-period-mode',
      saved.period === null ? 'all' : 'custom',
    );
    view.setAttribute('data-timelapse-period-from', periodBoundAttr(saved.period?.from));
    view.setAttribute('data-timelapse-period-to', periodBoundAttr(saved.period?.to));
    view.setAttribute(
      'data-timelapse-live-end',
      periodIncludesNow(saved.period, dayClock.nowMs()) ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-playing', playing ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-play-disabled',
      (playing ? range === null : !canStart()) ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-history-thoughts', String(history?.thoughts.length ?? 0));
    view.setAttribute('data-timelapse-history-links', String(history?.links.length ?? 0));
    view.setAttribute('data-timelapse-visible-thoughts', String(filtered?.thoughts.length ?? 0));
    view.setAttribute('data-timelapse-visible-links', String(filtered?.links.length ?? 0));
    view.setAttribute('data-timelapse-filter-active', appliedFilter !== null ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-filter-indicator',
      isFilterIndicatorActive() ? 'true' : 'false',
    );
    view.setAttribute(
      'data-timelapse-filter-panel-visible',
      filterPanelVisible ? 'true' : 'false',
    );
    view.setAttribute(
      'data-timelapse-link-filter-active',
      saved.linkFilter !== null ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-hide-inactive', saved.hideInactive ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-filter-count',
      filterIds === null ? '' : String(filterIds.size),
    );
    view.setAttribute('data-timelapse-filter-loading', filterLoading ? 'true' : 'false');
    view.setAttribute('data-timelapse-filter-error', filterError === null ? '' : 'true');
    view.setAttribute('data-timelapse-camera-target', cameraTarget ?? '');
    // Волна 4: состояние движка и кадра для стенда/наблюдателей.
    view.setAttribute(
      'data-timelapse-engine',
      engine === null ? 'none' : engine.available ? 'force-graph' : 'unavailable',
    );
    view.setAttribute('data-timelapse-cloud-mode', lastFrameInfo?.cloudMode ?? 'none');
    view.setAttribute('data-timelapse-webgl-unavailable', webglUnavailable ? 'true' : 'false');
    view.setAttribute('data-timelapse-frame-thoughts', String(lastFrameInfo?.visibleNodes ?? 0));
    view.setAttribute('data-timelapse-frame-links', String(lastFrameInfo?.visibleLinks ?? 0));
    view.setAttribute(
      'data-timelapse-frame-highlighted',
      String(lastFrameInfo?.highlightedNodes ?? 0),
    );
    view.setAttribute('data-timelapse-live-dirty', liveDirty || liveResync ? 'true' : 'false');
    view.setAttribute('data-timelapse-live-events', String(liveEvents));
    // Волна 5: состояние экспорта (скриншот и запись ролика) для стенда.
    view.setAttribute('data-timelapse-recording', recordingSession !== null ? 'true' : 'false');
    view.setAttribute('data-timelapse-record-armed', recordArmed ? 'true' : 'false');
    view.setAttribute(
      'data-timelapse-record-disabled',
      !canArmRecord() ? 'true' : 'false',
    );
    view.setAttribute(
      'data-timelapse-screenshot-disabled',
      screenshotBtn.disabled ? 'true' : 'false',
    );
    view.setAttribute('data-timelapse-fit-disabled', fitBtn.disabled ? 'true' : 'false');
    view.setAttribute('data-timelapse-export-busy', exportBusy ? 'true' : 'false');
  }

  function syncAll(): void {
    syncStrip();
    renderCanvasState();
    syncCanvasVisibility();
    syncAttrs();
  }

  /** Активен ли индикатор отбора: отбор применён, а панель скрыта. */
  function isFilterIndicatorActive(): boolean {
    return appliedFilter !== null && !filterPanelVisible;
  }

  /** Атрибут границы периода для стенда: `unbounded` / `today` / `YYYY-MM-DD`. */
  function periodBoundAttr(bound: TimelapsePeriodBound | undefined): string {
    if (bound === undefined || bound.kind === 'unbounded') return 'unbounded';
    if (bound.kind === 'today') return 'today';
    return bound.date ?? 'unbounded';
  }

  /**
   * Позиция на живом конце диапазона: последняя позиция полосы и период не
   * обрезан прошлым (граница «по» — сегодня или не задана). На «сегодня» и на
   * динамической границе «текущая дата» живые изменения применяются сразу; на
   * границе «по» в прошлом картинка заморожена (решение 4/5 ТП).
   */
  function isLivePosition(): boolean {
    if (range === null || positionMs === null) return true;
    return isAtLiveEnd(positionMs, range, saved.period, dayClock.nowMs());
  }

  /**
   * Синхронизация индикатора плавающей кнопки каркаса: отбор применён, а
   * панель скрыта — кнопка подсвечена и увеличена (`fp-toggle--indicator`).
   */
  function syncFilterToggle(): void {
    filterFrame?.setIndicator(isFilterIndicatorActive());
  }

  /** Правка черновика панели отбора: экран хранит её в `timelapse_state`. */
  function handleFilterDraftChange(draft: TimelapseFilterDraft): void {
    saved = {
      ...saved,
      filter: draft.filter,
      filterName: draft.name,
      filterSavedId: draft.savedId,
    };
    persistState('debounced');
  }

  /** Применённый отбор панели/меню: пересчитать id-набор и граф. */
  function handleFilterApply(filter: FilterAst | null): void {
    appliedFilter = filter;
    saved = { ...saved, filter };
    // Применённый отбор пишем сразу: закрытие вида в ту же секунду не должно
    // терять фильтр (черновик панели — отложенно, см. handleFilterDraftChange).
    persistState('now');
    syncAttrs();
    void refreshFilter();
  }

  /** Движок не удалось запустить — единственное уведомление (ревизия 24.12.2026). */
  function setWebglUnavailable(): void {
    webglUnavailable = true;
    webglNotice.classList.remove('hidden');
    webglNoticeText.textContent = t('timelapse.engine.unavailable');
    syncAttrs();
  }

  // --- Проекция истории и синхронизация движка -----------------------------

  function buildIndex(): void {
    if (filtered === null) {
      index = null;
      return;
    }
    index = buildTimelapseIndex(filtered, {
      scale,
      firstDayOfWeek: fdw(),
      homeId,
      hideInactive: saved.hideInactive,
    });
  }

  function applyEngineData(reason: 'load' | 'filter' | 'scale' | 'live'): void {
    buildIndex();
    if (engine === null) return;
    if (index === null || range === null || positionMs === null) {
      engine.clear();
      return;
    }
    engine.setData(index, {
      reason,
      positionMs,
      range,
      liveEnd: periodIncludesNow(saved.period, dayClock.nowMs()),
      scale,
      firstDayOfWeek: fdw(),
      speedDaysPerSec: saved.speedDaysPerSec,
      minNameWidthPx: saved.minNameWidthPx,
      maxNameWidthPx: saved.maxNameWidthPx,
      selectionActive: appliedFilter !== null,
    });
  }

  /** Первая запись периода для мысли (открытие вкладки «Дневник», e66de4d9). */
  function periodRecordFor(thoughtId: string): string | null {
    if (index === null || positionMs === null) return null;
    const ti = index.thoughtIndexById.get(thoughtId);
    if (ti === undefined) return null;
    const thought = index.thoughts[ti];
    if (thought === undefined) return null;
    let best: IndexedDiaryEntry | null = null;
    for (const entry of thought.diary) {
      if (!diaryActiveInPeriod(entry, positionMs, scale, fdw())) continue;
      if (
        best === null ||
        entry.validFromMs < best.validFromMs ||
        (entry.validFromMs === best.validFromMs && entry.id < best.id)
      ) {
        best = entry;
      }
    }
    return best?.id ?? null;
  }

  /**
   * Открыть мысль по правилам клика облачка: есть запись дня в выбранном
   * периоде — вкладка «Дневник» с ней; иначе обычное открытие мысли в
   * редакторе, как на карте (ревизия 6).
   */
  function openThoughtByClickRules(thoughtId: string): void {
    const recordId = periodRecordFor(thoughtId);
    if (recordId !== null) openRecordInEditor(thoughtId, recordId);
    // Ревизия 6: без записей дня в выбранном периоде — обычное открытие мысли
    // в редакторе, как на карте; вкладка «Дневник» сама не навязывается.
    else openThoughtInEditor(thoughtId);
  }

  function handleThoughtClick(thoughtId: string): void {
    if (playing) return;
    openThoughtByClickRules(thoughtId);
  }

  /** Текущая мысль — открытая в редакторе (гало как на карте, ревизия 6). */
  function syncCurrentThought(): void {
    engine?.setCurrentThought(currentThoughtId());
  }

  function handleEnginePosition(ms: number): void {
    if (range === null) return;
    positionMs = ms;
    saved.positionMs = ms;
    cameraTarget = null;
    syncStrip();
    syncAttrs();
    persistState('debounced');
  }

  function handleEnginePlaybackStop(): void {
    if (playing) {
      playing = false;
      if ((liveDirty || liveResync) && isLivePosition()) {
        if (liveResync) {
          flushPersist();
          liveDirty = false;
          liveResync = false;
          void startLoad();
        } else if (history !== null) {
          updateFiltered();
          applyEngineData('live');
          liveDirty = false;
        }
      }
      syncStrip();
    }
    // Достигли «сегодня» (или движок остановился сам) — запись завершается и
    // предлагает сохранение (требование 7579ae3e).
    if (recordingSession !== null) void finishRecording(true);
    syncAttrs();
  }

  // --- Живой режим (60dba1e2, 7dcb8bf1, a6646f0f) --------------------------

  function handleLiveEvent(event: AnyRealtimeEvent): void {
    if (destroyed || history === null || loadedNetworkId === null) return;
    if (event.network_id !== loadedNetworkId) return;
    const update = applyTimelapseLiveEvent(history, event);
    const visibleToday = isLivePosition();
    if (update.resync) {
      liveEvents += 1;
      liveDirty = true;
      liveResync = true;
      if (visibleToday) {
        flushPersist();
        liveDirty = false;
        liveResync = false;
        void startLoad();
      } else {
        syncAttrs();
      }
      return;
    }
    // Ревизия 6: название/цвета/иконка/тип мысли приходят и в «неизменяющих
    // снимок» событиях — движок перечитывает детали сразу, без перезагрузки.
    const visualIds = update.visualThoughtIds;
    if (visualIds !== undefined && visualIds.length > 0) {
      engine?.refreshThoughts(visualIds);
    }
    if (!update.changed) {
      if (visualIds !== undefined && visualIds.length > 0) {
        liveEvents += 1;
        syncAttrs();
      }
      return;
    }
    liveEvents += 1;
    history = update.history;
    appearance = appearanceByThoughtId(history);
    const nextRange = computeTimeRange(history, scale, fdw(), dayClock.nowMs(), saved.period);
    if (nextRange !== null) {
      range = nextRange;
      if (positionMs === null || visibleToday) {
        positionMs = nextRange.endMs;
      } else {
        positionMs = clampPosition(positionMs, range, scale, fdw());
      }
      saved.positionMs = positionMs;
    }
    updateFiltered();
    if (visibleToday) {
      applyEngineData('live');
      liveDirty = false;
      liveResync = false;
      syncAll();
      persistState('debounced');
    } else {
      liveDirty = true;
      syncStrip();
      syncAttrs();
    }
  }

  // --- Смена локальных суток (lib/today.ts, задача 8c67e1ef) ----------------

  /**
   * Смена календарного дня по локальному времени (таймлапс мог остаться
   * открытым через полночь): граница «текущая дата», диапазон полосы, поле
   * даты и живой режим двигаются за новым днём. Если пользователь смотрел
   * живой конец диапазона — позиция идёт на новое «сегодня»; иначе остаётся
   * (с прижатием к обновлённому диапазону).
   */
  function handleDayChange(): void {
    if (destroyed || history === null || range === null) return;
    const wasLive = isLivePosition();
    const nextRange = computeTimeRange(history, scale, fdw(), dayClock.nowMs(), saved.period);
    if (nextRange === null) return;
    const rangeChanged = range.startMs !== nextRange.startMs || range.endMs !== nextRange.endMs;
    range = nextRange;
    if (positionMs === null || wasLive) {
      positionMs = range.endMs;
    } else {
      positionMs = clampPosition(positionMs, range, scale, fdw());
    }
    saved.positionMs = positionMs;
    if (rangeChanged || wasLive) {
      cameraTarget = null;
      updateFiltered();
      applyEngineData(wasLive ? 'live' : 'scale');
      syncAll();
      persistState('now');
      return;
    }
    syncAll();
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

  // --- Экспорт: скриншот и запись ролика (de752e56, требования a67559cb,
  //     81e1bff8, 7579ae3e, 0f425dca, 65e4d452, 310a577c, 1f905f29) ---------

  /** Переключатель записи: включён — запись начнётся с ближайшего «Старта». */
  function handleRecordToggle(pressed: boolean): void {
    if (!canArmRecord()) {
      syncStrip();
      syncAttrs();
      return;
    }
    recordArmed = pressed;
    syncStrip();
    syncAttrs();
  }

  /**
   * Скриншот таймлапса: снимок страницы из main (`capturePage`) → логотип ETN
   * в левом нижнем углу → буфер обмена (новый канал записи изображения) →
   * диалог сохранения PNG. Целиком на клиенте, без обращений к серверу.
   */
  async function takeScreenshot(): Promise<void> {
    if (!canTakeScreenshot() || exportBusy) return;
    exportBusy = true;
    syncStrip();
    syncAttrs();
    try {
      await runScreenshotExport({ isAlive: () => !destroyed });
    } catch (err) {
      if (!destroyed) notice(t('timelapse.export.saveFailed', errText(err)), 'error');
    } finally {
      exportBusy = false;
      if (!destroyed) {
        syncStrip();
        syncAttrs();
      }
    }
  }

  /** Старт записи ролика вместе со «Стартом» воспроизведения. */
  function startRecording(): boolean {
    if (recordingSession !== null) return true;
    if (engine === null) {
      recordArmed = false;
      notice(t('timelapse.export.recordStartFailed'), 'error');
      syncStrip();
      syncAttrs();
      return false;
    }
    const session = startTimelapseRecording({
      engine,
      quality: saved.quality,
      onError: () => {
        if (!destroyed) notice(t('timelapse.export.recordFailed'), 'error');
      },
    });
    if (session === null) {
      recordArmed = false;
      notice(t('timelapse.export.recordStartFailed'), 'error');
      syncStrip();
      syncAttrs();
      return false;
    }
    recordingSession = session;
    syncStrip();
    syncAttrs();
    return true;
  }

  /**
   * Конец записи: остановить MediaRecorder, получить файл и (если `save`)
   * открыть диалог сохранения. Переключатель записи снимается в любом случае
   * — и после диалога, и при отмене/сбое (требование 7579ae3e).
   */
  async function finishRecording(save: boolean): Promise<void> {
    const session = recordingSession;
    if (session === null) return;
    recordingSession = null;
    exportBusy = save;
    syncStrip();
    syncAttrs();
    let result: RecordingResult | null = null;
    try {
      if (save) result = await session.stop();
      else session.cancel();
    } catch {
      result = null;
    }
    if (destroyed) return;
    try {
      if (!save) return;
      if (result === null) {
        notice(t('timelapse.export.recordFailed'), 'error');
        return;
      }
      const dataBase64 = await blobToBase64(result.blob);
      if (destroyed) return;
      if (dataBase64 === null) {
        notice(t('timelapse.export.recordFailed'), 'error');
        return;
      }
      const saved = await etn.system.saveBinaryFile({
        suggestedFilename: suggestExportFilename('video', result.extension, dayClock.nowMs()),
        dataBase64,
        extensions: [result.extension],
        labels: videoDialogLabels(),
      });
      if (destroyed) return;
      if (saved.status === 'cancelled') return;
      const failure = saveBinaryResultFailure(saved);
      if (failure !== null) notice(t('timelapse.export.saveFailed', failure), 'error');
      else if (saved.status === 'saved') {
        notice(t('timelapse.export.saved', saved.saved_path), 'success');
      }
    } finally {
      recordArmed = false;
      exportBusy = false;
      if (!destroyed) {
        syncStrip();
        syncAttrs();
      }
    }
  }

  // --- Позиция, playback, настройки, поиск ----------------------------------

  function stopPlaybackInternal(): void {
    const wasPlaying = playing;
    if (wasPlaying) {
      playing = false;
      playbackDriver?.stop();
    }
    if (recordingSession !== null) void finishRecording(!destroyed);
    if (wasPlaying) {
      syncStrip();
      syncAttrs();
    }
  }

  function setPosition(
    nextMs: number,
    persist: 'now' | 'debounced',
    source: 'user' | 'engine' = 'user',
  ): void {
    if (range === null) return;
    const clamped = clampPosition(nextMs, range, scale, fdw());
    positionMs = clamped;
    saved.positionMs = clamped;
    cameraTarget = null;
    if (playing && source === 'user') stopPlaybackInternal();
    syncStrip();
    syncAttrs();
    persistState(persist);
    if (source === 'engine' || engine === null) return;
    if (isLivePosition() && (liveDirty || liveResync)) {
      if (liveResync) {
        flushPersist();
        liveDirty = false;
        liveResync = false;
        void startLoad();
      } else {
        updateFiltered();
        applyEngineData('live');
        liveDirty = false;
        syncAll();
      }
      return;
    }
    engine.setPosition(clamped);
  }

  function handleSearchPick(thoughtId: string): void {
    if (range === null || positionMs === null || history === null) return;
    const target = searchTargetForThought(thoughtId, appearance, positionMs, range, scale, fdw());
    if (target.kind === 'unknown') return;
    // Ревизия 9 (волна 9, ошибка 24bd993c): выбранная мысль — текущая, камера
    // плавно наводится на неё (центр + соседи в кадре), редактор открывается
    // по правилам клика облачка; воспроизведение останавливается, чтобы дот
    // камеры не перебил наведение.
    if (playing) stopPlaybackInternal();
    if (target.kind === 'move') {
      setPosition(target.positionMs, 'now');
    }
    cameraTarget = target.thoughtId;
    engine?.focusThought(target.thoughtId);
    openThoughtByClickRules(target.thoughtId);
    syncCurrentThought();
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
        linkFilter: saved.linkFilter,
        period: saved.period,
        hideInactive: saved.hideInactive,
        minNameWidthPx: saved.minNameWidthPx,
        maxNameWidthPx: saved.maxNameWidthPx,
      },
      onApply: (next) => {
        applySettings(next);
      },
    });
  }

  function applySettings(next: TimelapseSettings): void {
    stopPlaybackInternal();
    const linkFilterChanged = JSON.stringify(saved.linkFilter) !== JSON.stringify(next.linkFilter);
    const periodChanged = JSON.stringify(saved.period) !== JSON.stringify(next.period);
    const hideInactiveChanged = saved.hideInactive !== next.hideInactive;
    saved = {
      ...saved,
      scale: next.scale,
      speedDaysPerSec: next.speedDaysPerSec,
      quality: next.quality,
      linkFilter: next.linkFilter,
      period: next.period,
      hideInactive: next.hideInactive,
      minNameWidthPx: next.minNameWidthPx,
      maxNameWidthPx: next.maxNameWidthPx,
    };
    scale = next.scale;
    range =
      history === null
        ? null
        : computeTimeRange(history, scale, fdw(), dayClock.nowMs(), saved.period);
    if (range === null) {
      positionMs = null;
      saved.positionMs = null;
    } else {
      positionMs = clampPosition(saved.positionMs ?? range.startMs, range, scale, fdw());
      saved.positionMs = positionMs;
    }
    cameraTarget = null;
    updateFiltered();
    applyEngineData(
      linkFilterChanged || periodChanged || hideInactiveChanged ? 'filter' : 'scale',
    );
    syncAll();
    persistState('now');
  }

  // --- Отбор: серверный id-набор + пересечение на клиенте -------------------

  function updateFiltered(): void {
    if (history === null) {
      filtered = null;
      return;
    }
    const byThoughts = filterTimelapseHistory(history, filterIds);
    filtered = filterTimelapseHistoryByLinkTypes(
      byThoughts,
      saved.linkFilter,
      store.state.linkTypes,
    );
  }

  async function refreshFilter(): Promise<void> {
    const filter = appliedFilter;
    const networkId = loadedNetworkId;
    const seq = ++filterSeq;
    if (filter === null || networkId === null) {
      filterIds = null;
      filterLoading = false;
      filterError = null;
      updateFiltered();
      applyEngineData('filter');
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
      applyEngineData('filter');
      syncAttrs();
    } catch (err) {
      if (seq !== filterSeq || destroyed) return;
      filterIds = new Set<string>();
      filterLoading = false;
      filterError = errText(err);
      updateFiltered();
      applyEngineData('filter');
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
    appliedFilter = null;
    filterLoading = false;
    filterError = null;
    filterSeq++;
    cameraTarget = null;
    loadedKey = null;
    loadedNetworkId = null;
    index = null;
    homeId = null;
    liveDirty = false;
    liveResync = false;
    lastFrameInfo = null;
    engine?.clear();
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
      const nowMs = dayClock.nowMs();
      const ageDays = networkAgeDays(snapshot, nowMs);
      const effectiveScale = parsed.scale ?? defaultScaleForAge(ageDays);
      const computedRange = computeTimeRange(snapshot, effectiveScale, fdw(), nowMs, parsed.period);
      const nextPosition =
        computedRange === null
          ? null
          : parsed.positionMs === null
            ? computedRange.startMs
            : clampPosition(parsed.positionMs, computedRange, effectiveScale, fdw());
      saved = parsed;
      // Фильтр типов связей нормализуем по каталогу сети: «выбраны все» → `null`
      // (дефолт таймлапса — видны все типы связей).
      saved.linkFilter = normalizeTimelapseLinkFilter(saved.linkFilter, store.state.linkTypes);
      appliedFilter = saved.filter;
      if (computedRange !== null && nextPosition !== null) saved.positionMs = nextPosition;
      history = snapshot;
      appearance = appearanceByThoughtId(snapshot);
      scale = effectiveScale;
      range = computedRange;
      positionMs = nextPosition;
      loadedNetworkId = networkId;
      loadedKey = key;
      loading = false;
      filterPanel?.setNetwork(networkId);
      filterPanel?.loadDraft({
        filter: saved.filter,
        name: saved.filterName,
        savedId: saved.filterSavedId,
      });
      homeId = cachedHomeId(networkId);
      if (homeId === null) {
        void getHomeId(networkId)
          .then((id) => {
            if (destroyed || seq !== loadSeq || loadedNetworkId !== networkId) return;
            homeId = id;
            updateFiltered();
            applyEngineData('live');
            syncAttrs();
          })
          .catch(() => undefined);
      }
      updateFiltered();
      applyEngineData('load');
      syncAll();
      // Восстановленная или прижатая позиция (03b5f7fc) и первый вход: фиксируем
      // в ui_state, чтобы следующий вход не считался первым.
      if (computedRange !== null) persistState('now');
      if (appliedFilter !== null) void refreshFilter();
    } catch (err) {
      if (seq !== loadSeq || destroyed) return;
      loading = false;
      error = errText(err);
      failedKey = key;
      history = null;
      range = null;
      positionMs = null;
      index = null;
      engine?.clear();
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
    // Включённый переключатель записи: ролик пишется от «Старта» до остановки
    // (требование 7579ae3e); при включённой записи «Старт» ведёт себя как
    // обычно — на «сегодня» сюда не попасть (310a577c).
    if (recordArmed) startRecording();
    playbackDriver?.start();
    syncStrip();
    syncAttrs();
    return true;
  }

  // --- Подписка на смену сети, слоя и первого дня недели --------------------

  const unsubscribe = store.subscribe(() => {
    if (destroyed) return;
    syncCurrentThought();
    syncEditDateContext();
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
        range = computeTimeRange(history, scale, currentFdw, dayClock.nowMs(), saved.period);
        if (range === null) {
          positionMs = null;
          saved.positionMs = null;
        } else {
          positionMs = clampPosition(positionMs ?? range.startMs, range, scale, currentFdw);
          saved.positionMs = positionMs;
        }
        cameraTarget = null;
        applyEngineData('scale');
        syncAll();
        persistState('now');
      }
    }
  });

  // --- Живые события и драйвер воспроизведения -----------------------------

  liveUnsubscribe = onRoutedRealtimeEvent((event) => {
    handleLiveEvent(event);
  });

  // Общий источник «сегодня» (lib/today.ts): смена календарных суток во время
  // работы — пересчёт границы «текущая дата», диапазона, поля даты и живого
  // режима (задача 8c67e1ef).
  const dayUnsubscribe = dayClock.subscribe(() => {
    handleDayChange();
  });

  const localDriver: TimelapsePlaybackDriver = {
    start: () => {
      if (engine !== null && engine.available) engine.startPlayback();
    },
    stop: () => {
      if (engine !== null && engine.available) engine.stopPlayback(false);
    },
  };

  // --- Запуск и teardown ----------------------------------------------------

  renderCanvasState();
  syncStrip();
  syncAttrs();
  syncCurrentThought();
  // Логотип ETN для экспорта грузится заранее, чтобы к первому кадру ролика
  // и скриншоту растровый кэш был готов.
  void ensureLogoLoaded();
  if (engine.available) setTimelapsePlaybackDriver(localDriver);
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
      setTimelapseEditDate(null);
      loadSeq++;
      filterSeq++;
      unsubscribe();
      liveUnsubscribe?.();
      liveUnsubscribe = null;
      dayUnsubscribe();
      if (playing) {
        playing = false;
        playbackDriver?.stop();
      }
      if (recordingSession !== null) {
        const session = recordingSession;
        recordingSession = null;
        session.cancel();
      }
      exportBusy = false;
      recordArmed = false;
      if (playbackDriver === localDriver) setTimelapsePlaybackDriver(null);
      if (engine !== null) {
        engine.destroy();
        engine = null;
      }
      suggest.dispose();
      strip.destroy();
      filterFrame?.destroy();
      filterFrame = null;
      filterPanel?.destroy();
      filterPanel = null;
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
