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
  TIMELAPSE_DIARY_TITLE_MAX,
  UI_STATE_KEY,
  type AnyRealtimeEvent,
  type FilterAst,
  type SearchNameHit,
  type TimelapseDiaryLabel,
  type TimelapseHistory,
} from '@etn/shared';

import { showLinkContextMenu, showOutOfCanvasThoughtMenu } from '../../canvas/context-menu.js';
import { div, errText, span } from '../../lib/dom.js';
import { resolveFirstDayOfWeek, type FirstDayOfWeekSource } from '../../lib/dates.js';
import {
  openRecordInEditor,
  openThoughtInEditor,
  revealRecordInEditor,
} from '../../editor/editor.js';
import { setTimelapseEditDate } from '../../lib/edit-date-context.js';
import { currentThoughtId } from '../../history.js';
import { doubleClickFocusOnMap } from '../../lib/thought-cloud.js';
import { etn } from '../../lib/etn.js';
import { cachedHomeId, getHomeId } from '../../lib/home.js';
import { t } from '../../lib/i18n.js';
import { onRoutedRealtimeEvent } from '../../lib/live/index.js';
import { notice } from '../../lib/notice.js';
import { dayClock } from '../../lib/today.js';
import { writeFreeInput } from '../../lib/free-input.js';
import {
  binding,
  defineKeyContext,
  pushKeyContext,
  undefineKeyContext,
} from '../../lib/keymap.js';
import {
  searchSuggestSource,
  wireSuggest,
  type SuggestEntry,
  type SuggestHandle,
} from '../../lib/suggest-dropdown.js';
import { mountFilterPanelFrame, type FilterPanelFrameHandle } from '../../lib/filter-panel-frame.js';
import { splitterElement } from '../../lib/ui/splitter.js';
import { iconButton } from '../../lib/ui/button.js';
import { emptyState, errorState, loadingState } from '../../lib/ui/empty-state.js';
import { fieldInput } from '../../lib/ui/field.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { declarePanel, registerFilterPanelsControl } from '../../lib/ui/panel-nav.js';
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
  buildDiaryStripItems,
  type DiaryStripItem,
} from '../../lib/timelapse/diary-strip-model.js';
import { recordDisplayTitle } from '../../lib/record-title.js';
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
  periodStart,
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
import { createDiaryStrip } from './diary-strip.js';
import { closeHoverPreview } from '../../lib/hover-preview.js';
import { openTimelapseSettingsDialog } from './settings-dialog.js';

/** Предел страниц серверного id-набора (2000 id на страницу, как у структур). */
const FILTER_PAGES_MAX = 200;

/** Задержка отложенной записи позиции в `ui_state` (переживает серию движений). */
const PERSIST_DELAY_MS = 250;

/**
 * Минимальный интервал обновления полосы дневниковых записей во время
 * воспроизведения (волна 19, требование b7227b2b): не чаще раза в 100 мс.
 */
const DIARY_PLAYBACK_THROTTLE_MS = 100;

/** Состояние загрузки подписей записей полосы дневниковых записей. */
type DiaryLabelsState = 'idle' | 'loading' | 'ready' | 'error';

/** Входы полосы дневниковых записей, по которым пропускается пересборка. */
interface DiarySyncInputs {
  visible: boolean;
  playing: boolean;
  periodKey: string | null;
  positionMs: number | null;
  labelsState: DiaryLabelsState;
  labelsVersion: number;
  filtered: TimelapseHistory | null;
  index: TimelapseIndex | null;
  homeId: string | null;
}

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

/** Счётчик контекстов клавиш строки поиска (у каждого монтажа свой id). */
let timelapseSearchContextSeq = 0;

interface TimelapseScreenHandle {
  ensureLoaded(): Promise<void>;
  canTogglePlay(): boolean;
  togglePlay(): boolean;
  stopPlayback(): void;
  /** Ctrl+Shift+F (волна 22): фокус в строку поиска, текст не меняется. */
  focusSearch(): boolean;
  /** Свободный ввод (волна 22): заменить запрос нажатым символом. */
  typeIntoSearch(text: string): boolean;
  /** Волна 23: перемотка к границе диапазона (`timelapse.jumpStart`/`jumpEnd`). */
  canJumpEdge(): boolean;
  jumpToEdge(edge: 'start' | 'end'): boolean;
  /** Волна 23: переключатель записи ролика (`timelapse.recordToggle`). */
  canToggleRecord(): boolean;
  toggleRecord(): boolean;
  /** Волна 23: скриншот (`timelapse.screenshot`). */
  canScreenshot(): boolean;
  screenshot(): boolean;
  /** Волна 23: настройки таймлапса (`timelapse.settings`). */
  settingsAvailable(): boolean;
  openSettings(): boolean;
  /** Волна 23: «Вписать сеть» (`timelapse.fitNetwork`). */
  canFit(): boolean;
  fitNetwork(): boolean;
  /** Волна 23: тогглы настроек (`timelapse.toggleHideInactive`/`toggleShowDiary`). */
  toggleHideInactive(): boolean;
  toggleShowDiary(): boolean;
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
 * Ctrl+Shift+F на таймлапсе (волна 22, ошибка 9270fbc6): фокус в строку
 * поиска; при непустом запросе переоткрываются подсказки. Текст запроса не
 * меняется; `false` — экран не смонтирован.
 */
export function focusTimelapseSearch(): boolean {
  return activeScreen?.focusSearch() ?? false;
}

/**
 * Свободный ввод на таймлапсе (волна 22, ошибка 9270fbc6): печатное нажатие
 * на холсте или ленте дневниковых записей заменяет текст строки поиска нажатым
 * символом. Воспроизведение ввод не блокирует.
 */
export function typeIntoTimelapseSearch(text: string): boolean {
  return activeScreen?.typeIntoSearch(text) ?? false;
}

/**
 * Доступна ли перемотка к границе диапазона (волна 23, ошибка 909ebbf3):
 * история загружена и диапазон есть — те же условия, что у кнопок полосы.
 */
export function timelapseJumpAvailable(): boolean {
  return activeScreen?.canJumpEdge() ?? false;
}

/** Перемотка к началу/концу диапазона — делегаты `timelapse.jumpStart`/`jumpEnd`. */
export function jumpTimelapseToEdge(edge: 'start' | 'end'): boolean {
  return activeScreen?.jumpToEdge(edge) ?? false;
}

/** Доступен ли переключатель записи ролика — `timelapse.recordToggle`. */
export function timelapseRecordAvailable(): boolean {
  return activeScreen?.canToggleRecord() ?? false;
}

/** Переключатель записи ролика — делегат `timelapse.recordToggle`. */
export function toggleTimelapseRecord(): boolean {
  return activeScreen?.toggleRecord() ?? false;
}

/** Доступен ли скриншот — `timelapse.screenshot`. */
export function timelapseScreenshotAvailable(): boolean {
  return activeScreen?.canScreenshot() ?? false;
}

/** Скриншот таймлапса — делегат `timelapse.screenshot`. */
export function takeTimelapseScreenshot(): boolean {
  return activeScreen?.screenshot() ?? false;
}

/** Доступны ли настройки таймлапса — `timelapse.settings`. */
export function timelapseSettingsAvailable(): boolean {
  return activeScreen?.settingsAvailable() ?? false;
}

/** Диалог «Настройки таймлапса» — делегат `timelapse.settings`. */
export function openTimelapseSettings(): boolean {
  return activeScreen?.openSettings() ?? false;
}

/** Доступно ли «Вписать сеть» — `timelapse.fitNetwork`. */
export function timelapseFitAvailable(): boolean {
  return activeScreen?.canFit() ?? false;
}

/** «Вписать сеть» — делегат `timelapse.fitNetwork`. */
export function fitTimelapseNetwork(): boolean {
  return activeScreen?.fitNetwork() ?? false;
}

/** Тоггл «Скрывать неактуальные мысли» — делегат `timelapse.toggleHideInactive`. */
export function toggleTimelapseHideInactive(): boolean {
  return activeScreen?.toggleHideInactive() ?? false;
}

/** Тоггл «Показывать дневниковые записи» — делегат `timelapse.toggleShowDiary`. */
export function toggleTimelapseShowDiary(): boolean {
  return activeScreen?.toggleShowDiary() ?? false;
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
  // Волна 24 (требование 44ab45ce): кнопка «Скриншот» — иконочная (камера),
  // без текста; подпись — только во всплывающей подсказке/aria-label.
  const screenshotBtn = iconButton({
    icon: svgIcon('camera'),
    title: t('timelapse.action.screenshot'),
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
  // (волна 4); корень панели `screen.timelapse` (`guard-screen-panels`) —
  // сама область `canvasArea` (волна 23), заглушка `canvasRoot` — потомок.
  const canvasRoot = div('canvas-empty');
  // Единственное уведомление в области движка — не удалось запустить
  // (ревизия 24.12.2026 по приёмке заказчика; движок Canvas 2D): о
  // медленности предупреждений нет.
  const webglNotice = div('timelapse-webgl-notice hidden');
  const webglNoticeText = span('', 'timelapse-webgl-notice-text');
  webglNotice.append(webglNoticeText);
  canvasArea.append(canvasRoot, webglNotice);
  const stripHost = div('timelapse-strip-host');
  // Полоса дневниковых записей (волна 19, задача bf964f1d): композитный
  // экранный модуль (ADR модуля) — прозрачный ряд в потоке между областью
  // холста и хостом полосы времени (вариант A компоновки); высота
  // зарезервирована при включённой опции, холст и камера не меняются.
  const diaryStrip = createDiaryStrip({
    onOpenRecord: (recordId, thoughtId) => {
      handleDiaryOpen(recordId, thoughtId);
    },
    targetLabel: (thoughtId) => resolveThoughtLabel(thoughtId),
    // Волна 21: подсветка целей записи на наведении чипа — внешняя подсветка
    // движка «как при наведении на мысль» (цель + видимые связи и соседи).
    onHighlightChange: (targets) => {
      engine?.setExternalHover(targets);
    },
    onChange: () => {
      if (!destroyed) syncAttrs();
    },
  });
  // Волна 24 (требования b7227b2b, 7bc5c36d): единый `fp-host` — обёртка
  // `stage` — охватывает холст, ленту дневниковых записей и хост полосы
  // времени; панель отбора лежит overlay-слоем поверх всех трёх до нижнего
  // края вида, поэтому ряд полосы не сжимается, а клики под панелью не
  // проходят (каркас `mountFilterPanelFrame` вешается на `stage`).
  const stage = div('timelapse-stage');
  stage.append(canvasArea, diaryStrip.root, stripHost);
  view.append(toolbar, stage);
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
  /** Слой загруженной истории (ключ кэша подписей записей, волна 19). */
  let loadedLayerId: string | null = null;

  // Полоса дневниковых записей (волна 19, задача bf964f1d): подписи записей
  // грузятся одним запросом на сессию просмотра при включённой настройке
  // (ETag-кэш бэкенда — как у истории) и правятся живыми событиями.
  let diaryLabels: Map<string, TimelapseDiaryLabel> | null = null;
  let diaryLabelsState: DiaryLabelsState = 'idle';
  let diaryLabelsKey: string | null = null;
  let diaryLabelsSeq = 0;
  let diaryLabelsVersion = 0;
  /** Событие подписей пришло, пока запрос в полёте, — перечитать после ответа. */
  let diaryLabelsStale = false;
  let diaryThrottleTimer: ReturnType<typeof setTimeout> | null = null;
  let diaryLastSyncMs = 0;
  let diaryLastInputs: DiarySyncInputs | null = null;
  let diaryLastItems: DiaryStripItem[] = [];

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
  // Волна 22 (ошибка 9270fbc6): выбор мысли не заменяет и не очищает набранный
  // в строке запрос; список закрывается, фокус с поля снимается. Возврат к
  // строке (`Ctrl+Shift+F` или клик) показывает прежний текст и переоткрывает
  // подсказки; последнее выбранное подсвечивается через `selectedValue` (аналог
  // `refreshOnActivation` карты).
  let lastPickedValue: string | null = null;
  let searchEditSeq = 0;
  const suggest: SuggestHandle = wireSuggest(searchInput, {
    sources: [searchSource],
    pickFirstOnEnter: true,
    minWidth: 260,
    selectedValue: () => lastPickedValue,
    onPick: (entry) => {
      lastPickedValue = entry.value;
      searchInput.blur();
      handleSearchPick(entry.value);
    },
  });

  // Esc как на карте (волна 22): при открытых подсказках их закрывает
  // capture-привязка `suggest.close` (wireSuggest); при закрытом списке Esc
  // снимает фокус с поля, текст запроса сохраняется — диспетчер гасит событие
  // (`preventDefault`), поэтому нативное очищение `input type=search` молчит.
  const searchContextId = `timelapse-search-${(timelapseSearchContextSeq += 1)}`;
  defineKeyContext({
    id: searchContextId,
    bindings: [
      binding('search.escape', () => {
        searchInput.blur();
        return true;
      }),
    ],
  });
  let releaseSearchContext: (() => void) | null = null;
  const onSearchFocus = (): void => {
    releaseSearchContext ??= pushKeyContext(searchContextId);
  };
  const onSearchBlur = (): void => {
    releaseSearchContext?.();
    releaseSearchContext = null;
  };
  searchInput.addEventListener('focus', onSearchFocus);
  searchInput.addEventListener('blur', onSearchBlur);

  // Текст запроса сохраняется в `timelapse_state` (волна 22): каждый ввод
  // обновляет снимок и пишет его отложенно, как остальные поля состояния.
  const onSearchInput = (): void => {
    searchEditSeq += 1;
    saved.searchQuery = searchInput.value;
    persistState('debounced');
  };
  searchInput.addEventListener('input', onSearchInput);

  // Панель условий отбора (волна 7; волна 24 — overlay-режим): тот же каркас и
  // классы, что у «Структур мыслей» (`st-filter` + `fp-panel`/`fp-splitter`,
  // слева, ширина 300 px и перетаскивание 230–420). Каркас вешается на `stage`
  // (единый `fp-host`): панель overlay до нижнего края вида поверх холста, ленты
  // и хоста полосы времени; содержимое под ней не сжимается, клики не проходят.
  filterPanel = buildTimelapseFilterPanel({
    onDraftChange: handleFilterDraftChange,
    onApply: handleFilterApply,
  });
  const filterSplitter = splitterElement('timelapse-filter-splitter');
  stage.append(filterPanel.root, filterSplitter);
  filterFrame = mountFilterPanelFrame({
    container: stage,
    panel: filterPanel.root,
    splitter: filterSplitter,
    stateKey: UI_STATE_KEY.TIMELAPSE_FILTER_PANEL,
    minSize: TIMELAPSE_FILTER_W_MIN,
    maxSize: TIMELAPSE_FILTER_W_MAX,
    initialHidden: true,
    persistHidden: false,
    fixedPlacement: 'side',
    overlay: true,
    onHiddenChange: (hidden) => {
      filterPanelVisible = !hidden;
      syncFilterToggle();
      syncAttrs();
    },
  });

  // Панели F6 вида «Таймлапс» (волна 23, ошибка 909ebbf3, требование
  // a78dabe1): плоский список, порядок объявления = порядок обхода F6 —
  // тулбар → холст → фильтры → лента дневниковых записей → полоса времени.
  const toolbarPanel = declarePanel({
    id: 'screen.timelapse.toolbar',
    labelKey: 'panel.timelapse.toolbar',
    root: toolbar,
    caretContainerId: null,
    firstFocusable: () => searchInput,
  });
  // Холст — центральная панель вида: корень — видимая обёртка области холста
  // (`canvasArea`), заглушка `canvasRoot` остаётся потомком и скрывается
  // классом `.hidden`; вход — фокус-стоп движка (`tabIndex=0`, `.timelapse-canvas`).
  const screenPanel = declarePanel({
    id: 'screen.timelapse',
    labelKey: 'panel.timelapse',
    root: canvasArea,
    caretContainerId: null,
    firstFocusable: () => engine?.root ?? null,
  });
  // Панель отборов — по образцу «Структур мыслей»: подпись `panel.filters`,
  // скрытие по `fp-hidden` каркаса; скрытая из обхода выпадает.
  const filtersPanel = declarePanel({
    id: 'screen.timelapse.filters',
    labelKey: 'panel.filters',
    root: filterPanel.root,
    caretContainerId: null,
    isHidden: () => stage.classList.contains('fp-hidden'),
  });
  // Лента дневниковых записей: корень — корень ленты, скрытая (опция
  // выключена, нет записей или история не готова) выпадает из обхода; вход —
  // первый чип (нативная кнопка).
  const diaryPanel = declarePanel({
    id: 'screen.timelapse.diary',
    labelKey: 'panel.timelapse.diary',
    root: diaryStrip.root,
    caretContainerId: null,
    isHidden: () => diaryStrip.root.hidden,
    firstFocusable: () => diaryStrip.root.querySelector<HTMLElement>('.diarystrip-chip'),
  });
  // Полоса времени: корень — корень полосы, вход — ползунок.
  const timelinePanel = declarePanel({
    id: 'screen.timelapse.timeline',
    labelKey: 'panel.timelapse.timeline',
    root: strip.root,
    caretContainerId: null,
    firstFocusable: () => strip.slider,
  });
  // Ctrl+Shift+O — прыжок в панель отборов (волна 23): скрытую панель каркас
  // показывает, вход исполняет `jumpToPanel` (эквивалент F6+Enter).
  const releaseFiltersControl = registerFilterPanelsControl({
    isAvailable: () => store.state.activeView === 'timelapse',
    show: () => {
      filterFrame?.setHidden(false);
      return true;
    },
    panelId: () => 'screen.timelapse.filters',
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
    // Волна 19, ревизия волны 21: полоса дневниковых записей (настройка,
    // видимость, чипы, переполнение, панорама, плотный режим, окно рендера,
    // наведение, анимация, воспроизведение, состояние подписей).
    const diary = diaryStrip.snapshot();
    view.setAttribute('data-timelapse-show-diary', saved.showDiary ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-visible', diary.visible ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-count', String(diary.count));
    view.setAttribute('data-timelapse-diary-overflow', diary.overflow ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-scroll', String(diary.scroll));
    view.setAttribute('data-timelapse-diary-dense', diary.dense ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-content-width', String(diary.contentWidth));
    view.setAttribute('data-timelapse-diary-rendered', String(diary.rendered));
    view.setAttribute('data-timelapse-diary-hover', diary.hover);
    view.setAttribute('data-timelapse-diary-animating', diary.animating ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-playing', diary.playing ? 'true' : 'false');
    view.setAttribute('data-timelapse-diary-labels', diaryLabelsState);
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

  // --- Полоса дневниковых записей (волна 19, задача bf964f1d) --------------

  /**
   * Загрузка подписей записей дневника сети: один запрос на сессию просмотра
   * при включённой настройке (ETag-кэш бэкенда — как у истории). `force` —
   * перечитать, когда локальный пересчёт имени по одному событию невозможен.
   * Ошибка сети: полоса остаётся видимой (высота зарезервирована), чипы не
   * показываются — ложных «Пустая запись» нет; состояние — в атрибуте
   * `data-timelapse-diary-labels="error"`.
   */
  async function ensureDiaryLabels(force = false): Promise<void> {
    if (!saved.showDiary) return;
    const networkId = loadedNetworkId;
    if (networkId === null) return;
    const key = `${networkId}:${loadedLayerId ?? ''}`;
    if (
      !force &&
      diaryLabelsKey === key &&
      (diaryLabelsState === 'loading' || diaryLabelsState === 'ready')
    ) {
      return;
    }
    const seq = ++diaryLabelsSeq;
    diaryLabelsKey = key;
    if (diaryLabels === null) diaryLabelsState = 'loading';
    syncDiary();
    syncAttrs();
    try {
      const labels = await etn.networks.timelapseDiary(networkId, loadedLayerId ?? undefined);
      if (destroyed || seq !== diaryLabelsSeq) return;
      diaryLabels = new Map(labels.map((label) => [label.id, label]));
      diaryLabelsState = 'ready';
      diaryLabelsVersion += 1;
      syncDiary();
      syncAttrs();
      if (diaryLabelsStale) {
        diaryLabelsStale = false;
        void ensureDiaryLabels(true);
      }
    } catch {
      if (destroyed || seq !== diaryLabelsSeq) return;
      if (diaryLabels === null) diaryLabelsState = 'error';
      syncDiary();
      syncAttrs();
    }
  }

  /**
   * Живая инвалидация подписей полосы дневниковых записей: создание/удаление
   * хронологической записи и правки имени/периода/«учитывать время» обновляют
   * карту локально; правка тела или очистка имени без тела требуют текста
   * записи — перечитывание подписей (ETag-кэш бэкенда).
   */
  function applyDiaryLabelLiveEvent(event: AnyRealtimeEvent): void {
    if (diaryLabelsState === 'loading') {
      if (event.type === 'comment.created' && event.data.comment.kind === 'chronological') {
        diaryLabelsStale = true;
      } else if (event.type === 'comment.updated' && event.data.kind === 'chronological') {
        diaryLabelsStale = true;
      } else if (event.type === 'comment.deleted') {
        diaryLabelsStale = true;
      }
      return;
    }
    if (diaryLabels === null || diaryLabelsState !== 'ready') return;
    if (event.type === 'comment.created') {
      const comment = event.data.comment;
      if (comment.kind !== 'chronological') return;
      diaryLabels.set(comment.id, {
        id: comment.id,
        displayTitle: recordDisplayTitle(comment.title, comment.body_md, TIMELAPSE_DIARY_TITLE_MAX),
        title: comment.title,
        valid_from: comment.valid_from,
        valid_to: comment.valid_to ?? comment.valid_from,
        use_time: comment.use_time === true,
      });
      diaryLabelsVersion += 1;
      syncDiary();
      syncAttrs();
      return;
    }
    if (event.type === 'comment.updated') {
      const data = event.data;
      if (data.kind !== 'chronological') return;
      const current = diaryLabels.get(data.id);
      if (current === undefined) return;
      const changes = data.changes;
      const touchesLabel =
        changes.title !== undefined ||
        changes.body_md !== undefined ||
        changes.valid_from !== undefined ||
        changes.valid_to !== undefined ||
        changes.use_time !== undefined;
      if (!touchesLabel) return;
      const nextTitle = changes.title !== undefined ? changes.title : current.title;
      const nextFrom = changes.valid_from ?? current.valid_from;
      const nextTo =
        changes.valid_to !== undefined
          ? (changes.valid_to ?? nextFrom)
          : (current.valid_to ?? nextFrom);
      const nextUseTime =
        changes.use_time !== undefined ? changes.use_time === true : current.use_time;
      let nextDisplayTitle = current.displayTitle;
      if (changes.title !== undefined || changes.body_md !== undefined) {
        if (changes.body_md !== undefined) {
          nextDisplayTitle = recordDisplayTitle(
            nextTitle,
            changes.body_md,
            TIMELAPSE_DIARY_TITLE_MAX,
          );
        } else if (nextTitle !== null && nextTitle.trim() !== '') {
          nextDisplayTitle = nextTitle.trim();
        } else if (current.title !== null && current.title.trim() !== '') {
          // Имя очищено — отображаемое имя теперь из тела, которого в событии
          // нет: перечитываем подписи.
          void ensureDiaryLabels(true);
          return;
        }
      }
      diaryLabels.set(data.id, {
        id: data.id,
        displayTitle: nextDisplayTitle,
        title: nextTitle,
        valid_from: nextFrom,
        valid_to: nextTo,
        use_time: nextUseTime,
      });
      diaryLabelsVersion += 1;
      syncDiary();
      syncAttrs();
      return;
    }
    if (event.type === 'comment.deleted') {
      if (!diaryLabels.has(event.data.id)) return;
      diaryLabels.delete(event.data.id);
      diaryLabelsVersion += 1;
      syncDiary();
      syncAttrs();
    }
  }

  function sameDiaryItems(a: readonly DiaryStripItem[], b: readonly DiaryStripItem[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      const x = a[i]!;
      const y = b[i]!;
      if (
        x.id !== y.id ||
        x.displayTitle !== y.displayTitle ||
        x.fullTitle !== y.fullTitle ||
        x.periodText !== y.periodText ||
        x.validFromMs !== y.validFromMs ||
        x.validToMs !== y.validToMs ||
        x.useTime !== y.useTime ||
        x.targets.length !== y.targets.length
      ) {
        return false;
      }
      for (let j = 0; j < x.targets.length; j += 1) {
        if (x.targets[j]!.id !== y.targets[j]!.id || x.targets[j]!.isHome !== y.targets[j]!.isHome) {
          return false;
        }
      }
    }
    return true;
  }

  /** Пересборка состояния полосы дневниковых записей (без ограничения частоты). */
  function syncDiaryNow(): void {
    if (destroyed) return;
    const show = saved.showDiary === true;
    const ready = !loading && error === null && history !== null && range !== null;
    const visible = show && ready;
    const position = positionMs;
    const periodKey =
      visible && position !== null ? `${scale}:${periodStart(position, scale, fdw())}` : null;
    const inputs: DiarySyncInputs = {
      visible,
      playing,
      periodKey,
      positionMs: position,
      labelsState: diaryLabelsState,
      labelsVersion: diaryLabelsVersion,
      filtered,
      index,
      homeId,
    };
    const prev = diaryLastInputs;
    if (
      prev !== null &&
      prev.visible === inputs.visible &&
      prev.playing === inputs.playing &&
      prev.periodKey === inputs.periodKey &&
      prev.positionMs === inputs.positionMs &&
      prev.labelsState === inputs.labelsState &&
      prev.labelsVersion === inputs.labelsVersion &&
      prev.filtered === inputs.filtered &&
      prev.index === inputs.index &&
      prev.homeId === inputs.homeId
    ) {
      return;
    }
    let items: DiaryStripItem[] = [];
    if (
      visible &&
      diaryLabelsState === 'ready' &&
      filtered !== null &&
      index !== null &&
      position !== null
    ) {
      const nextItems = buildDiaryStripItems({
        history: filtered,
        index,
        positionMs: position,
        liveSnapshot: isLivePosition(),
        labels: diaryLabels,
        homeId,
      });
      if (!sameDiaryItems(diaryLastItems, nextItems)) diaryLastItems = nextItems;
      items = diaryLastItems;
    }
    diaryLastInputs = inputs;
    diaryStrip.setState({ visible, items, playing, periodKey });
  }

  function cancelDiaryThrottle(): void {
    if (diaryThrottleTimer !== null) {
      clearTimeout(diaryThrottleTimer);
      diaryThrottleTimer = null;
    }
  }

  /**
   * Синхронизация полосы дневниковых записей: на паузе — сразу; во время
   * воспроизведения — не чаще раза в 100 мс (ведущее + замыкающее ограничение).
   */
  function syncDiary(): void {
    if (destroyed) return;
    if (!playing) {
      cancelDiaryThrottle();
      diaryLastSyncMs = performance.now();
      syncDiaryNow();
      return;
    }
    const now = performance.now();
    const since = now - diaryLastSyncMs;
    if (diaryLastSyncMs === 0 || since >= DIARY_PLAYBACK_THROTTLE_MS) {
      diaryLastSyncMs = now;
      syncDiaryNow();
      return;
    }
    if (diaryThrottleTimer === null) {
      diaryThrottleTimer = setTimeout(() => {
        diaryThrottleTimer = null;
        if (destroyed) return;
        diaryLastSyncMs = performance.now();
        syncDiaryNow();
      }, DIARY_PLAYBACK_THROTTLE_MS - since);
    }
  }

  /** Имя мысли для пункта меню целей записи (резолв батчем, откат — id). */
  async function resolveThoughtLabel(thoughtId: string): Promise<string> {
    const networkId = loadedNetworkId ?? store.state.networkId;
    if (networkId === null) return thoughtId;
    try {
      const refs = await etn.thoughts.resolve(networkId, [thoughtId]);
      const title = refs.find((ref) => ref.id === thoughtId)?.title ?? '';
      return title.trim() !== '' ? title : thoughtId;
    } catch {
      return thoughtId;
    }
  }

  /**
   * Клик по чипу полосы дневниковых записей: камера наводится на цель (как
   * `handleSearchPick`), редактор открывается на вкладке «Дневник» с выбранной
   * записью; скрытый редактор раскрывается (прецедент «Перейти к дневнику»).
   */
  function handleDiaryOpen(recordId: string, thoughtId: string): void {
    if (destroyed || playing) return;
    cameraTarget = thoughtId;
    engine?.focusThought(thoughtId);
    revealRecordInEditor(thoughtId, recordId);
    syncCurrentThought();
    syncAttrs();
  }

  function syncAll(): void {
    syncStrip();
    renderCanvasState();
    syncCanvasVisibility();
    syncDiary();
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
    if (engine === null) {
      syncDiary();
      return;
    }
    if (index === null || range === null || positionMs === null) {
      engine.clear();
      syncDiary();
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
      previewNew: saved.previewNew,
    });
    // Полоса дневниковых записей (волна 19): индекс/отбор/кадр изменились.
    syncDiary();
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
    syncDiary();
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
    cancelDiaryThrottle();
    diaryLastSyncMs = 0;
    syncDiary();
    syncAttrs();
  }

  // --- Живой режим (60dba1e2, 7dcb8bf1, a6646f0f) --------------------------

  function handleLiveEvent(event: AnyRealtimeEvent): void {
    if (destroyed || history === null || loadedNetworkId === null) return;
    if (event.network_id !== loadedNetworkId) return;
    applyDiaryLabelLiveEvent(event);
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
      syncDiary();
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
    // Волна 21: перед снимком гасим транзиентные hover-слои — всплывашку и
    // подсветку целей полосы записей и Ctrl-предпросмотр (в кадр не попадают).
    diaryStrip.clearHover();
    engine?.setExternalHover(null);
    closeHoverPreview();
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
      syncDiary();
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
    syncDiary();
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

  /**
   * Ctrl+Shift+F на таймлапсе: фокус в строку поиска, текст не меняется. При
   * непустом запросе подсказки переоткрываются принудительно (`suggest.open`)
   * — это важно и при уже сфокусированном поле после Esc или выбора.
   */
  function focusSearch(): boolean {
    if (destroyed) return false;
    searchInput.focus();
    if (searchInput.value.trim() !== '') suggest.open();
    return true;
  }

  /**
   * Свободный ввод на таймлапсе: печатный символ заменяет текст запроса и
   * начинает новый поиск (эхо стенда гасит общий helper `writeFreeInput`).
   * Воспроизведение ввод не блокирует — выбор мысли останавливает его позже.
   */
  function typeIntoSearch(text: string): boolean {
    if (destroyed) return false;
    if (text.length !== 1) return false;
    lastPickedValue = null;
    writeFreeInput(searchInput, text);
    searchInput.focus();
    return true;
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

  /** Текущие настройки экрана одним снимком — вход диалога и тогглов (волна 23). */
  function currentSettings(): TimelapseSettings {
    return {
      scale,
      speedDaysPerSec: saved.speedDaysPerSec,
      quality: saved.quality,
      linkFilter: saved.linkFilter,
      period: saved.period,
      hideInactive: saved.hideInactive,
      showDiary: saved.showDiary,
      previewNew: saved.previewNew,
      minNameWidthPx: saved.minNameWidthPx,
      maxNameWidthPx: saved.maxNameWidthPx,
    };
  }

  function openSettings(): boolean {
    const networkId = store.state.networkId;
    if (networkId === null) return false;
    openTimelapseSettingsDialog({
      networkId,
      settings: currentSettings(),
      onApply: (next) => {
        applySettings(next);
      },
    });
    return true;
  }

  /** Перемотка к границе диапазона — делегат команд `timelapse.jumpStart`/`jumpEnd`. */
  function jumpEdge(edge: 'start' | 'end'): boolean {
    if (!canExport()) return false;
    strip.jumpToEdge(edge);
    return true;
  }

  /** Переключатель записи ролика — делегат команды `timelapse.recordToggle`. */
  function toggleRecord(): boolean {
    if (!canArmRecord()) return false;
    handleRecordToggle(!(recordingSession !== null || recordArmed));
    return true;
  }

  /** Скриншот — делегат команды `timelapse.screenshot` (тот же путь, что кнопка). */
  function screenshotCommand(): boolean {
    if (!canTakeScreenshot()) return false;
    void takeScreenshot();
    return true;
  }

  /** «Вписать сеть» — делегат команды `timelapse.fitNetwork` (как кнопка). */
  function fitNetworkCommand(): boolean {
    if (!canFitNetwork() || engine === null) return false;
    engine.fitNetwork();
    return true;
  }

  /**
   * Тоггл «Скрывать неактуальные мысли» (волна 23, `Ctrl+Alt+H`): инверсия
   * настройки тем же путём, что диалог настроек (`applySettings`: пересчёт
   * диапазона, движок, `persistState('now')`).
   */
  function toggleHideInactive(): boolean {
    if (destroyed || store.state.networkId === null) return false;
    applySettings({ ...currentSettings(), hideInactive: !saved.hideInactive });
    return true;
  }

  /**
   * Тоггл «Показывать дневниковые записи» (волна 23, `Ctrl+Alt+D`): инверсия
   * настройки тем же путём, что диалог настроек (включая `ensureDiaryLabels`
   * для включения опции).
   */
  function toggleShowDiary(): boolean {
    if (destroyed || store.state.networkId === null) return false;
    applySettings({ ...currentSettings(), showDiary: !saved.showDiary });
    return true;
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
      showDiary: next.showDiary,
      previewNew: next.previewNew !== false,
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
    // Полоса дневниковых записей (волна 19): включение опции догружает подписи
    // записей (один запрос на сессию; уже загруженные остаются в кэше).
    if (next.showDiary) void ensureDiaryLabels();
  }

  // --- Отбор: серверный id-набор + пересечение на клиенте -------------------

  function updateFiltered(): void {
    if (history === null) {
      filtered = null;
      return;
    }
    // Дневниковые строки HOME сохраняются при отборе (волна 19, HOME — всегда
    // проходящая цель полосы дневниковых записей); мысль и связи HOME в кадр
    // отбора не добавляются — подсветка облачков HOME не меняется.
    const byThoughts = filterTimelapseHistory(history, filterIds, homeId);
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
    // Волна 22: правки строки поиска, сделанные во время загрузки, главнее
    // восстановленного из `ui_state` запроса (см. ниже).
    const searchEditAtStart = searchEditSeq;
    flushPersist();
    loadingKey = key;
    failedKey = null;
    loadedLayerId = layerId;
    // Подписи полосы дневниковых записей (волна 19): та же сеть и тот же слой
    // — кэш сессии остаётся (повторный вход/перезагрузка не шлют запрос);
    // другая сеть или слой — сброс и загрузка по настройке.
    if (diaryLabelsKey !== key) {
      cancelDiaryThrottle();
      diaryLabelsSeq++;
      diaryLabels = null;
      diaryLabelsState = 'idle';
      diaryLabelsKey = null;
      diaryLabelsStale = false;
      diaryLabelsVersion++;
    }
    stopPlaybackInternal();
    loading = true;
    error = null;
    history = null;
    range = null;
    positionMs = null;
    appearance = new Map();
    saved = parseTimelapseSavedState(null);
    lastPickedValue = null;
    suggest.close();
    // Строка поиска очищается при загрузке/смене сети; сохранённый запрос
    // своей сети восстанавливается ниже после ответа `ui_state` (волна 22).
    searchInput.value = '';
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
      // Волна 22: текст строки поиска восстанавливается из `timelapse_state`
      // своей сети; старые записи без поля дают пустую строку. Если
      // пользователь успел набрать текст во время загрузки — он главнее и уже
      // записан в `saved.searchQuery` обработчиком ввода.
      if (searchEditSeq === searchEditAtStart) {
        searchInput.value = saved.searchQuery;
      } else {
        saved.searchQuery = searchInput.value;
      }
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
      if (saved.showDiary) void ensureDiaryLabels();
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
    // Полоса дневниковых записей (волна 19): на старте — сразу (сброс
    // прокрутки и `pointer-events: none`), далее — не чаще раза в 100 мс.
    diaryLastSyncMs = 0;
    syncDiary();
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
    focusSearch,
    typeIntoSearch,
    canJumpEdge: canExport,
    jumpToEdge: jumpEdge,
    canToggleRecord: canArmRecord,
    toggleRecord,
    canScreenshot: canTakeScreenshot,
    screenshot: screenshotCommand,
    settingsAvailable: () => store.state.networkId !== null,
    openSettings,
    canFit: canFitNetwork,
    fitNetwork: fitNetworkCommand,
    toggleHideInactive,
    toggleShowDiary,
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
      cancelDiaryThrottle();
      diaryLabelsSeq++;
      searchInput.removeEventListener('focus', onSearchFocus);
      searchInput.removeEventListener('blur', onSearchBlur);
      searchInput.removeEventListener('input', onSearchInput);
      releaseSearchContext?.();
      releaseSearchContext = null;
      undefineKeyContext(searchContextId);
      suggest.dispose();
      diaryStrip.destroy();
      strip.destroy();
      filterFrame?.destroy();
      filterFrame = null;
      filterPanel?.destroy();
      filterPanel = null;
      releaseFiltersControl();
      toolbarPanel.remove();
      screenPanel.remove();
      filtersPanel.remove();
      diaryPanel.remove();
      timelinePanel.remove();
      view.remove();
      if (activeScreen === handle) activeScreen = null;
    },
  };
  activeScreen = handle;

  return () => {
    handle.teardown();
  };
}
