/** Счётчик id контекстов клавиатуры движка (свой на каждый экземпляр). */
let hoverContextSeq = 0;

/**
 * Адаптер движка таймлапса force-graph 1.52.1 (Canvas 2D + d3-force-3d +
 * d3-zoom; волна 4 ТП aa432b2b, задача ff013396; ADR 7167fbe6, требования
 * 44c469cc, fd469055, 851c65e6, 53d4c2d1, fc340a40, eaea1293, e66de4d9,
 * 09eba8ab, 7a6e7cdd, 11338ebf, 97be1611, b08948d0; ревизия 24.12.2026 по
 * повторной приёмке заказчика, ошибка 24bd993c — движок сменён с cosmos.gl на
 * force-graph, DOM-слой эллипсов отменён; волна 25, 28.12.2026 (ошибка
 * 56637a57; ревизия 8 требования 7a6e7cdd, спека волны 25) — наполнение
 * облачка пропорционально облачку (зона иконки ¼ ширины, иконка 0.4 высоты,
 * кегль 12…64 по влезанию полного текста) и экранная толщина связи ограничена
 * половиной высоты меньшего облачка на концах; ревизия 5,
 * 24.12.2026 — вес виден по размеру облачка (ширина и высота), драг — штатная
 * волновая симуляция d3-force без lerp-вмешательства (буст пружин связей
 * перетаскиваемой мысли ×2, заряд базовый, без d3ReheatSimulation); ревизия 7,
 * 25.12.2026 — изолированные мысли (degree 0, вариант A): заряд 0, отдельная
 * сила `isolated` (слабое притяжение к центроиду ядра и collide только
 * одиночек), физика связного графа и драг-волна прежние; ревизия 8, 26.12.2026
 * — плавное воспроизведение (ошибка 24bd993c): мягкий подогрев физики
 * (`PLAYBACK_SOFT_ALPHA` через обёртки сил, alpha=1 только на паузе), камера —
 * однократный дот без перезапуска поверх идущего (`FitDotState` в camera.ts,
 * без периодического `fitNetwork`), новая мысль при воспроизведении
 * наследует скорость видимых соседей (`cloudSpawnVelocity`)); волна 12,
 * 26.12.2026 — подсветка связей на паузе (наведение на связь и на мысль без
 * Ctrl с задержкой 0.5 с: линия/соседи поверх облачков цветом `--warn`,
 * как на карте) и преддемонстрация новых мыслей при воспроизведении
 * (пачка демо-облачков поверх схемы в экранных px, перетекание в готовую
 * точку графа, физика неизменна)); волна 16, 26.12.2026 — имена над
 * мини-облачками: пороги 1000/2000/10 отменены, раскладка без перекрытий
 * считается раз на кадр чистой `layoutCloudNames` (layout.ts) — общей для
 * экрана, экспорта ролика (`hovered=false`) и `probe()`; имя рисуется при
 * экранной ширине облачка не меньше настройки «Минимальный размер мысли для
 * отображения текста» (8–112 px), текст усекается по «Максимальной ширине
 * подписи мысли» (48–400 px), кэш ширины — на узле с ключом от настройки;
 * «всегда с именем» — наведение, открытая мысль, отбор; экспорт получает те же
 * настройки и признак отбора через `setData`.
 *
 * Модуль отвечает за:
 *  - рендер мыслей в canvas движка как ОБЛАЧКОВ (силуэт облачка фабрики:
 *    скруглённый прямоугольник с цветом фона из `resolveCloudStyle` + адаптация
 *    темы, как на карте): два профиля детализации по зуму с плавным переходом —
 *    мини-облачко (без иконки/текста внутри, имя мысли СВЕРХУ) при удалении и
 *    обычное облачко (иконка + текст внутри) при детальном масштабе; форма
 *    облачка не меняется никогда (ревизия 7a6e7cdd); наполнение облачка
 *    пропорционально облачку (волна 25): зона иконки — левая ¼ ширины, иконка
 *    0.4 высоты, кегль надписи 12…64 растёт, пока полный текст влезает в зону
 *    надписи (длинное имя — 12 px с переносом/многоточием);
 *  - размер облачка в графовых единицах растёт с числом связей (вес = размер,
 *    851c65e6) — на любом масштабе экранный размер пропорционален весу;
 *  - линии связей рисуются в том же canvas ПОД облачками цветом/стилем/
 *    толщиной из свойств связи, как рёбра карты (`resolveLinkTypeVisual`,
 *    переопределения `color`/`style`/`width`; ревизия 24bd993c) — видны на
 *    любом масштабе (толщина не ниже 1 CSS px, растёт при приближении, но не
 *    толще половины высоты меньшего облачка на концах — волна 25);
 *  - силовая укладка d3-force: связи притягивают, мысли отталкиваются; все
 *    связи равны (2996b7d6), сила пружины выводится из давности (fd469055) и
 *    числа связей лёгкого конца (`cloudSpringStrength`) — лёгкие мысли следуют
 *    быстрее; новая мысль появляется в центре с детерминированным джиттером,
 *    при воспроизведении наследуя скорость видимых соседей (`cloudSpawnVelocity`);
 *    при воспроизведении силы получают дозированную alpha (мягкий подогрев,
 *    ревизия 8), полный перегрев alpha=1 — только на паузе;
 *  - физика перетаскивания на паузе (ревизия 24bd993c): canvas-хит-тест
 *    облачка (`nodePointerAreaPaint`), встроенный драг force-graph двигает
 *    ноду и держит симуляцию горячей (alphaTarget 0.3 + resetCountdown);
 *    ревизия 5 (4140422b) — ВОЛНОВАЯ физика: штатная симуляция d3-force без
 *    lerp-вмешательства в позиции/скорости соседей — возмущение расходится по
 *    связям само (1-й уровень быстро, 2-й медленнее, 3-й ещё медленнее), заряд
 *    разводит соседей; на драге пружины связей перетаскиваемой мысли ×2 (волна
 *    входит через её пружины, дальше затухает) и затухание скоростей 0.15,
 *    заряд базовый, `d3ReheatSimulation()` не зовётся; отсечка внеэкранных
 *    (`isNodeOnScreen`) на драге отключена — сеть рисуется целиком;
 *    клик ≠ драг (порог 5 px), клик открывает «Дневник»; жесты (драг, зум,
 *    hover) — только на паузе (eaea1293);
 *  - плавный зум штатным d3-zoom движка (колесо — к курсору, без ручного
 *    re-dispatch WheelEvent; ревизия 5f0ee63a);
 *  - камера (`camera.ts`): вписывание при воспроизведении по фактическому bbox
 *    видимых облачков через `centerAt`/`zoom` с плавным дотом; дот стартует
 *    только после окончания предыдущего (отложенные запросы сливаются),
 *    свободный масштаб на паузе, сохранение вида после ручного перехода с
 *    вписыванием только если в поле зрения не осталось ни одной мысли;
 *  - часы воспроизведения (`clock.ts`) с проматыванием пустых промежутков и
 *    плашкой «Перемотка…» (через колбэк экрана);
 *  - подпись типа связи по наведению на паузе (DOM-подпись над canvas);
 *  - внутренние метрики производительности: открытие до первого кадра и
 *    средний fps первых 5 с воспроизведения (`budget.ts`); пользовательских
 *    предупреждений о медленности нет; движок больше не требует WebGL2
 *    (Canvas 2D), уведомление экрана — путь недоступности движка.
 *
 * Диагностика стенда: `window.__etnTimelapseProbe()` отдаёт снимок состояния
 * (режим, масштаб, экранные координаты видимых облачков) — только чтение.
 */

import type ForceGraph from 'force-graph';
import type { LinkObject, NodeObject } from 'force-graph';
import type { ThoughtRef } from '@etn/shared';

import { div, el, span } from '../dom.js';
import { etn } from '../etn.js';
import { adaptThoughtColors } from '../adaptive-context.js';
import { contrastText } from '../pure.js';
import {
  markThoughtCommentPreview,
  closeHoverPreview,
} from '../hover-preview.js';
import {
  defineKeyContext,
  predicateBinding,
  pushKeyContext,
  undefineKeyContext,
  type KeyCommandHandler,
} from '../keymap.js';
import { resolveCloudStyle, resolveThoughtIcon } from '../thought-cloud.js';
import { store } from '../../state.js';
import { resolveLinkTypeVisual } from '../type-tree.js';
import {
  loadIconCatalog,
  renderIconNode,
  serializeIconForRaster,
  type IconCatalog,
} from '../ui/icon.js';
import { renderDefaultThoughtIcon } from '../ui/thought-default-icon.js';
import {
  fpsWindowAverage,
  recordFpsFrame,
  startFpsWindow,
  type FpsWindow,
} from './budget.js';
import {
  cameraActionFor,
  FIT_DOT_MS,
  FOCUS_MIN_SPAN,
  fitDotDue,
  fitDotRequest,
  fitTrackNeeded,
  fitTrackZoom,
  fitViewFor,
  focusCameraOptions,
  focusViewFor,
  IDLE_FIT_DOT,
  pointInView,
  visibleBounds,
  type CameraViewState,
  type FitDotState,
  type FitView,
  type FocusCameraOptions,
  type VisibleBounds,
} from './camera.js';
import {
  advancePlaybackClock,
  createPlaybackClock,
  type PlaybackClockConfig,
  type PlaybackClockState,
} from './clock.js';
import {
  CLOUD_BASE_WIDTH,
  CLOUD_BUDGET,
  CLOUD_CHARGE_DISTANCE_MAX,
  CLOUD_INACTIVE_ALPHA,
  CLOUD_MIN_HEIGHT,
  CLOUD_NAME_FONT_PX,
  CLOUD_NAME_GAP_PX,
  CLOUD_NAME_HEIGHT_PX,
  DRAG_VELOCITY_DECAY,
  FIT_ZOOM_MAX,
  HOVER_HIGHLIGHT_DELAY_MS,
  IDLE_HOVER_HIGHLIGHT,
  linkArrowAlpha,
  linkScreenWidthPx,
  HIGHLIGHT_BORDER_DETAIL_EXTRA,
  HIGHLIGHT_BORDER_WIDTH,
  TIMELAPSE_ALPHA_MIN,
  TIMELAPSE_COOLDOWN_MS,
  TIMELAPSE_MAX_ZOOM,
  TIMELAPSE_MIN_ZOOM,
  TIMELAPSE_VELOCITY_DECAY,
  cloudChargeStrength,
  cloudCornerRadius,
  cloudDetailFactor,
  cloudDragLinkStrength,
  cloudFillMetrics,
  cloudHitSize,
  cloudInitialPosition,
  cloudLinkDistance,
  cloudSilhouetteInView,
  cloudSize,
  cloudSpawnPosition,
  cloudSpawnVelocity,
  cloudSpringStrength,
  createIsolatedForce,
  DEMO_FLIGHT_LAND_FRACTION,
  demoEase,
  demoLerp,
  demoPackLayout,
  demoPackSchedule,
  demoPhaseAt,
  demoShowIcons,
  externalHoverNext,
  hoverHighlightActivate,
  hoverHighlightHover,
  advanceCloudNameLayout,
  CLOUD_NAME_LAYOUT_DEBOUNCE_MS,
  CLOUD_NAME_LAYOUT_MARGIN_PX,
  stabilizeCloudNameLayout,
  playbackReheatScale,
  playbackSettleScale,
  pointRadius,
  type CloudFillMetrics,
  type CloudNameCandidate,
  type CloudNameLayoutAdapterState,
  type CloudNameLayoutEntry,
  type CloudNamePlacement,
  type CloudNameSuppressReason,
  type DemoPackLayout,
  type ExternalHoverTargets,
  type HoverHighlightState,
  type HoverHighlightTarget,
  type IsolatedForce,
} from './layout.js';
import {
  parseCssColor,
  resolveTimelapsePalette,
  type TimelapseColor,
  type TimelapsePalette,
} from './palette.js';
import {
  frameAt,
  LINK_ABSENT,
  LINK_ACTIVE,
  NODE_ABSENT,
  NODE_ACTIVE,
  type IndexedLink,
  type IndexedThought,
  type TimelapseFrame,
  type TimelapseIndex,
} from './projection.js';
import {
  clampMaxNameWidthPx,
  clampMinNameWidthPx,
  DAY_MS,
  GAP_SKIP_SECONDS,
  gapPlaybackSeconds,
  isAtToday,
  SKIP_PLATE_MS,
  TIMELAPSE_MAX_NAME_WIDTH_DEFAULT,
  TIMELAPSE_MIN_NAME_WIDTH_DEFAULT,
  type TimeRange,
  type TimelapseScale,
} from './time-strip.js';
import type {
  ExportCloudSnapshot,
  ExportFrameSnapshot,
  ExportIconSnapshot,
  ExportTitleSnapshot,
} from './export-canvas.js';

/** Частота визуальных обновлений при воспроизведении (сглаживание пиков). */
export const PLAYBACK_VISUAL_INTERVAL_MS = 60;

/** Прозрачность активной/неактуальной линии связи (цвет — из свойств связи). */
const LINK_ACTIVE_ALPHA = 0.85;
const LINK_INACTIVE_ALPHA = 0.4;

/** Отступ подписи типа связи от курсора, CSS px. */
const LINK_LABEL_OFFSET_PX = 12;

/** Стрелка направления связи (волна 10, ошибка 24bd993c): экранные px. */
const LINK_ARROW_LENGTH_PX = 10;
const LINK_ARROW_HALF_WIDTH_PX = 4.5;
const LINK_ARROW_MIN_VISIBLE_PX = 4;
/** Альфа стрелки ниже этого порога — стрелка не рисуется вовсе (волна 18). */
const LINK_ARROW_MIN_ALPHA = 0;

/** Задержка различения одиночного и двойного клика по облачку, мс (как у карты). */
const NODE_DOUBLE_CLICK_MS = 220;

/** Запас за краем экрана для облачков в снимке экспорта, CSS px. */
const EXPORT_OFFSCREEN_MARGIN = 120;

/** Шрифт эмодзи-иконок в canvas. */
const EMOJI_FONT = "'Segoe UI Emoji', 'Apple Color Emoji', 'Noto Color Emoji', sans-serif";

/** Опции создания движка. */
export interface TimelapseEngineOptions {
  /** Хост холста (`.timelapse-canvas-area`). */
  container: HTMLElement;
  /** Текущая сеть (геттер — экран может сменить сеть без пересоздания движка). */
  networkId: () => string;
  callbacks: TimelapseEngineCallbacks;
  /** Момент открытия вида (performance.now) — от него меряется время открытия. */
  openedAtMs?: number;
}

/** Колбэки экрана, которые вызывает движок. */
export interface TimelapseEngineCallbacks {
  /** Часы воспроизведения сдвинули позицию (экран обновляет полосу и атрибуты). */
  onPositionChange(positionMs: number): void;
  /** Воспроизведение остановлено (достигнута «сегодня» или движок остановлен). */
  onPlaybackStop(): void;
  /**
   * Движок недоступен (инициализация не удалась — путь недоступности движка;
   * Canvas 2D WebGL2 не требует; предупреждений о медленности нет — ревизия
   * 24.12.2026).
   */
  onWebglUnavailable(): void;
  /** Плашка «Перемотка…»: включить/выключить. */
  onSkippingChange(skipping: boolean): void;
  /** Одиночный клик по мысли на паузе. */
  onThoughtClick(thoughtId: string): void;
  /** Двойной клик по мысли на паузе — переход на карту с фокусом (волна 10). */
  onThoughtDoubleClick(thoughtId: string): void;
  /** Контекстное меню облачка на паузе. */
  onThoughtMenu(event: MouseEvent, thoughtId: string, title: string): void;
  /** Контекстное меню связи на паузе (правый клик по линии). */
  onLinkMenu(event: MouseEvent, linkId: string): void;
  /** Изменился кадр/режим облачков — экран синхронизирует атрибуты и подсказку. */
  onFrame(info: TimelapseFrameInfo): void;
}

/**
 * Режим отрисовки мыслей: облачка-силуэты (в бюджете `CLOUD_BUDGET`),
 * технические точки (30k-профиль сверх бюджета) или пусто.
 */
export type TimelapseCloudMode = 'clouds' | 'points' | 'none';

/** Сводка кадра для экрана/стенда. */
export interface TimelapseFrameInfo {
  visibleNodes: number;
  visibleLinks: number;
  /** Мыслей кадра, подсвеченных дневниковой записью своего периода. */
  highlightedNodes: number;
  cloudMode: TimelapseCloudMode;
  positionMs: number;
}

/** Метрики движка для стенда и отчёта о производительности. */
export interface EngineMetrics {
  renderer: 'canvas2d';
  openMs: number;
  avgFps: number | null;
  framesRendered: number;
  cloudMode: TimelapseCloudMode;
  visibleNodes: number;
  visibleLinks: number;
}

/** Рукоятка движка таймлапса. */
export interface TimelapseEngineHandle {
  readonly available: boolean;
  /**
   * Корень холста (`.timelapse-canvas`): фокус-стоп панели `screen.timelapse`
   * (волна 23, ошибка 909ebbf3) — `tabIndex=0`, первый фокус панели.
   */
  readonly root: HTMLElement;
  /** Заменить индекс/кадр истории (загрузка, отбор, масштаб, живое обновление). */
  setData(
    index: TimelapseIndex,
    options: {
      reason: 'load' | 'filter' | 'scale' | 'live';
      positionMs: number;
      range: TimeRange;
      scale: TimelapseScale;
      firstDayOfWeek: number;
      speedDaysPerSec: number;
      /**
       * Конец диапазона — «сегодня» (живой срез включён). `false` — период
       * ограничен «по» в прошлом: на конце диапазона картинка заморожена
       * (задача 8c67e1ef); не задано — как раньше, `true`.
       */
      liveEnd?: boolean;
      /** «Минимальный размер мысли для отображения текста», CSS px (волна 16). */
      minNameWidthPx?: number;
      /** «Максимальная ширина подписи мысли», CSS px (волна 16). */
      maxNameWidthPx?: number;
      /** Активен ли отбор: видимые активные мысли получают имя всегда (волна 16). */
      selectionActive?: boolean;
      /**
       * Предварительный показ новых мыслей (волна 24, требование d32c34cd):
       * `true` (по умолчанию) — демо-пачка и плавное перемещение в место
       * вставки; `false` — мысль появляется сразу в месте вставки, без
       * предпоказа; подсветка новой мысли сохраняется в обоих режимах.
       */
      previewNew?: boolean;
    },
  ): void;
  /** Установить позицию вручную (ползунок, дата, поиск-перенос). */
  setPosition(positionMs: number): void;
  /** Начать воспроизведение с текущей позиции. */
  startPlayback(): void;
  /** Остановить воспроизведение (без колбэка `onPlaybackStop`, если `notify` = false). */
  stopPlayback(notify?: boolean): void;
  /** Навести камеру на мысль (поиск): плавно, в центре, с соседями в кадре. */
  focusThought(thoughtId: string, options?: FocusCameraOptions): boolean;
  /** Вписать всю видимую сеть. */
  fitNetwork(): void;
  /** Пометить мысль как текущую — открытую в редакторе (гало как на карте). */
  setCurrentThought(thoughtId: string | null): void;
  /**
   * Внешняя подсветка «как при наведении на мысль» (волна 21, ошибка
   * d6c99732): цели — id мыслей (чип полосы дневниковых записей), `null` —
   * снять. Объединяется с подсветкой наведения холста в
   * `collectHoverHighlight` (цель + её видимые связи + видимые соседи; HOME
   * вне индекса и невидимые цели пропускаются); сбрасывается на
   * playback/setData/clear. На воспроизведении вызов игнорируется (подсветка
   * выключена).
   */
  setExternalHover(targets: readonly string[] | null): void;
  /**
   * Сбросить кэш деталей мыслей (название/цвета/иконка/начертание) и
   * перечитать их с сервера — мгновенное отражение правок редактора
   * (ревизия 6). Без аргумента — все мысли кадра; иначе перечисленные id.
   */
  refreshThoughts(thoughtIds?: readonly string[]): void;
  /** Пересчитать палитру после смены темы. */
  refreshTheme(): void;
  /** Очистить холст (загрузка/ошибка/пустая сеть). */
  clear(): void;
  /** Метрики для стенда/отчёта. */
  metrics(): EngineMetrics;
  /**
   * Снимок холста для экспорта ролика (задача de752e56, ОВ10 вариант А):
   * canvas движка, размеры в CSS-пикселях, фон темы, цвет сетки и видимые
   * облачка с геометрией/цветами/иконкой/именем. `null` — движок не готов.
   */
  exportSnapshot(): ExportFrameSnapshot | null;
  /**
   * Сбросить стабилизацию имён экспорта (волна 16, ревизия 12): первый кадр
   * новой записи ролика считается точной раскладкой `layoutCloudNames`.
   */
  beginExportRecording?(): void;
  /** Уничтожить движок и освободить DOM/canvas. */
  destroy(): void;
}

/** Состояние преддемонстрации новой мысли на демо-слое (волна 12). */
interface NodeDemoState {
  /** Момент появления мысли в кадре (performance.now, мс). */
  startAt: number;
  /** Сколько показывать мысль на демо-слое перед перелётом, мс. */
  holdMs: number;
  /** Длительность перелёта к месту в схеме, мс (усечён под следующий шаг). */
  flightMs: number;
  /** Центр слота пачки на экране (CSS px от угла холста). */
  slotX: number;
  slotY: number;
  /** Размер демо-облачка на экране (CSS px; одинаков для всей пачки). */
  width: number;
  height: number;
  /** Показывать ли иконки (быстрый показ — без иконок). */
  showIcons: boolean;
  /** Номер пачки (один визуальный кадр — одна пачка). */
  batch: number;
}

/** Экранная геометрия демо-облачка в момент кадра (волна 12). */
interface DemoVisual {
  phase: 'hold' | 'flow';
  progress: number;
  screenX: number;
  screenY: number;
  width: number;
  height: number;
}

/** Переопределения отрисовки облачка: демо-слой и подсветка наведения (волна 12). */
interface CloudPaintOptions {
  /** Центр облачка в графовых координатах (демо-слой — экранная точка, а не позиция узла). */
  center?: { x: number; y: number };
  /** Размер облачка на экране, CSS px (демо-слой — фиксированный, не от зума). */
  screenWidth?: number;
  screenHeight?: number;
  /** Рисовать ли иконку в детальном наполнении (по умолчанию да). */
  showIcon?: boolean;
  /** Подсветка периода (по умолчанию — `node.highlighted || node.playbackNew`). */
  lit?: boolean;
  /** Переопределить цвет рамки (подсветка наведения --warn). */
  borderColor?: string;
  /** Переопределить толщину рамки в CSS px (подсветка наведения 2 px). */
  borderWidth?: number;
  /** Кольцо-ореол снаружи рамки (подсветка наведения --warn-glow). */
  glowColor?: string | null;
}

/** Узел графа force-graph: мысль таймлапса. */
interface TimelapseNode extends NodeObject {
  id: string;
  /** Индекс мысли в индексе истории (`index.thoughts`). */
  ci: number;
  visible: boolean;
  state: number;
  highlighted: boolean;
  /** Мысль появилась в текущем периоде воспроизведения — подсветка периода до смены периода (волна 12). */
  playbackNew: boolean;
  /** Преддемонстрация новой мысли поверх схемы (волна 12); `null` — обычная отрисовка. */
  demo: NodeDemoState | null;
  degree: number;
  freshnessMs: number;
  cloudWidth: number;
  cloudHeight: number;
  /** Фон облачка (цвет мысли или типа, адаптированный к теме); `null` — `--surface`. */
  bg: string | null;
  /** Цвет текста облачка; `null` — `--text` темы. */
  fg: string | null;
  title: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
  iconKind: 'emoji' | 'image' | 'icon' | 'default';
  iconText: string;
  iconSrc: string;
  /** Вложение-источник иконки-картинки (`ThoughtRef.icon_attachment_id`, волна 24). */
  iconAttachmentId: string | null;
  iconColor: string | null;
  /**
   * Кэш обрезанных по ширине подписей (З.6, производительность ~1000
   * облачков; волна 25 — кэш метрик наполнения на узле): мини-имя сверху
   * (ширина постоянная — считается один раз на название) и метрики
   * детального наполнения облачка `fill` (ключ `fillKey` — название +
   * округлённые экранные ширина/высота + начертание), чтобы не гонять
   * `measureText` на каждом кадре.
   */
  textCache: {
    /** Ключ имени сверху: название + настройка «Максимальная ширина подписи». */
    nameKey: string;
    nameText: string;
    nameWidth: number;
    /** Ключ метрик наполнения: название + округлённые w/h + начертание (волна 25). */
    fillKey: string;
    /** Метрики наполнения облачка на последнем зуме (`null` — ещё не считали). */
    fill: CloudFillMetrics | null;
  };
}

/** Связь графа force-graph: связь таймлапса с вычисленным стилем. */
interface TimelapseGraphLink extends LinkObject<TimelapseNode> {
  id: string;
  source: string | TimelapseNode;
  target: string | TimelapseNode;
  sNode: TimelapseNode;
  tNode: TimelapseNode;
  typeId: string | null;
  visible: boolean;
  state: number;
  highlighted: boolean;
  /** Итоговый цвет линии с альфой состояния (rgba-строка для canvas). */
  color: string;
  colorActive: string;
  colorInactive: string;
  width: number;
  dashBase: number[] | null;
  styleKey: string;
  spring: number;
}

/** Прочитанные токены темы (разрешённые CSS-цвета для canvas). */
interface ThemeTokens {
  background: string;
  mode: 'light' | 'dark';
  surface: string;
  /** Фон чипа панели закреплённых мыслей (`.prop-ref-cloud`) по умолчанию. */
  surface2: string;
  text: string;
  border: string;
  /** Рамка чипа панели закреплённых мыслей (`.prop-ref-cloud`), 1px. */
  borderStrong: string;
  linkDefault: string;
  canvasDot: string | null;
  fontFamily: string;
  /** Цвет рамки открытой мысли (`--frame-open`, как `.cloud.halo` карты). */
  frameOpen: string;
  /** Контрастный кант гало (`--focus-ring-contrast`). */
  focusRingContrast: string;
  /**
   * Цвет рамки/подписи подсвеченной периодом мысли (`--frame-selected`):
   * отдельная роль дизайн-системы (рамка выделенной мысли), гарантированно
   * отличная от рамки открытой мысли на всех темах и слоях (guard-cloud-state-frames).
   */
  highlightFrame: string;
  /** Цвет подсветки наведения связи/мысли на карте (`--warn`, волна 12). */
  warn: string;
  /** Ореол подсветки наведения (`--warn-glow`, волна 12). */
  warnGlow: string;
}

/** Снимок узла для диагностики стенда (`window.__etnTimelapseProbe`). */
export interface TimelapseProbeNode {
  id: string;
  title: string;
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  width: number;
  height: number;
  degree: number;
  highlighted: boolean;
  detail: number;
  /** Вид иконки детального профиля (как на карте: своя/типа/дефолтный глиф). */
  iconKind: 'emoji' | 'image' | 'icon' | 'default';
  /** Иконка детального профиля реально отрисуется (эмодзи есть / растр готов). */
  iconDrawn: boolean;
  /** Кегль надписи детального наполнения на экране, CSS px (сетка 12…64 шаг 2, волна 25). */
  fontPx: number;
  /** Сторона иконки детального наполнения на экране, CSS px (0.4 высоты облачка, волна 25). */
  iconPx: number;
  /** Сколько строк помещается по высоте облачка при подобранном кегле (волна 25). */
  maxTextLines: number;
  /** Полный текст не влёз даже при 12 px — показан перенос с многоточием (волна 25). */
  fontTruncated: boolean;
  /** Наполнение внутри облачка реально рисуется (режим облачков и detail > 0.01, волна 25). */
  fillDrawn: boolean;
  /** Мысль новая в текущем периоде воспроизведения (подсветка периода, волна 12). */
  playbackNew: boolean;
  /** Силуэт мысли в поле зрения холста — предикат `cloudSilhouetteInView` (волна 14). */
  inView: boolean;
  /** Актуальность мысли на дату кадра (волна 14). */
  state: 'active' | 'inactive';
  /**
   * Надпись сверху реально рисуется для мысли в текущем кадре — результат
   * раскладки `layoutCloudNames` (волна 16): одна чистая функция для экрана,
   * экспорта и `probe()`.
   */
  nameShown: boolean;
  /** Место имени в последнем кадре (волна 16): above / below / none. */
  namePlacement: CloudNamePlacement;
  /**
   * Причина отсутствия имени в последнем кадре (волна 16): size / inactive /
   * collision; `null` — имя показано или вне правил имени (вне кадра, точки,
   * пустой заголовок).
   */
  nameSuppressReason: CloudNameSuppressReason | null;
}

/** Связь в снимке стенда (волна 25): заданная и итоговая экранная толщина линии. */
export interface TimelapseProbeLink {
  id: string;
  source: string;
  target: string;
  /** Итоговая экранная толщина линии с капом по меньшему облачку, CSS px. */
  widthPx: number;
  /** Толщина линии «по свойствам» до капа (с ростом при приближении), CSS px. */
  baseWidthPx: number;
  /** Кап — половина высоты меньшего облачка на концах (`null` — режим точек/без капа). */
  capPx: number | null;
}

/** Состояние растров иконок движка (диагностика стенда). */
export interface TimelapseProbeIconStats {
  total: number;
  ready: number;
  failed: number;
  pending: number;
  defaultSrcReady: boolean;
}

/** Демо-облачко преддемонстрации новой мысли в снимке стенда (волна 12). */
export interface TimelapseProbeDemoNode {
  id: string;
  title: string;
  batch: number;
  phase: 'hold' | 'flow';
  screenX: number;
  screenY: number;
  width: number;
  height: number;
  /** Демо-мысль всегда подсвечена цветом периода (волна 12). */
  highlighted: boolean;
  showIcons: boolean;
  iconDrawn: boolean;
  /** Сколько мс прошло с момента появления мысли в кадре (волна 12). */
  elapsedMs: number;
  /** Время показа демо-облачка, мс (волна 12). */
  holdMs: number;
  /** Длительность перелёта демо-облачка к месту в схеме, мс (волна 12). */
  flightMs: number;
}

/** Цель подсветки наведения в снимке стенда (волна 12). */
export interface TimelapseProbeHighlightTarget {
  kind: 'link' | 'node';
  id: string;
}

/** Состояние подсветки наведения на паузе в снимке стенда (волна 12). */
export interface TimelapseProbeHighlight {
  pending: TimelapseProbeHighlightTarget | null;
  active: TimelapseProbeHighlightTarget | null;
  linkIds: string[];
  nodeIds: string[];
  /** Внешняя подсветка (цели полосы дневниковых записей) — id целей или null (волна 21). */
  externalIds: string[] | null;
}

/** Состояние демо-слоя преддемонстрации новых мыслей (волна 12). */
export interface TimelapseProbeDemo {
  active: number;
  hold: number;
  flow: number;
  lastHoldMs: number;
  lastShowIcons: boolean;
  batches: number;
  shown: number;
  landed: number;
  nodes: TimelapseProbeDemoNode[];
}

/** Диагностические счётчики движка с открытия (стенд/замеры, только чтение). */
export interface TimelapseProbeCounters {
  /** Полные перегревы симуляции (`d3ReheatSimulation`, alpha=1). */
  reheatFull: number;
  /** Мягкие подогревы воспроизведения (дозированная alpha). */
  reheatSoft: number;
  /** Перенацеливания камеры с анимацией (`centerAt`/`zoom` с duration>0). */
  cameraRetargets: number;
  /** Вписывания камеры вслед за демо-пачкой (по кадру, `fitNetwork(0)`). */
  cameraFollows: number;
  /** Появления мыслей во время воспроизведения (спавн в центре). */
  playbackSpawns: number;
}

/** Снимок состояния движка для диагностики стенда (только чтение). */
export interface TimelapseProbeSnapshot {
  engine: 'force-graph';
  ready: boolean;
  playing: boolean;
  cloudMode: TimelapseCloudMode;
  zoom: number;
  fitZoom: number;
  positionMs: number;
  visibleNodes: number;
  visibleLinks: number;
  framesRendered: number;
  /** Активно ли усиление физики драга (З.4). */
  dragBoost: boolean;
  /** Сколько облачков/точек реально нарисовано в последнем кадре (после отсечки, З.6). */
  drawnNodes: number;
  /** Видимых мыслей кадра в поле зрения; `null` — размер холста неизвестен (волна 14). */
  nodesInView: number | null;
  /** Настройка «Минимальный размер мысли для отображения текста», CSS px (волна 16). */
  minNameWidthPx: number;
  /** Настройка «Максимальная ширина подписи мысли», CSS px (волна 16). */
  maxNameWidthPx: number;
  /** Активен ли отбор: видимые активные мысли с именем всегда (волна 16). */
  selectionActive: boolean;
  /** Предварительный показ новых мыслей (волна 24, требование d32c34cd). */
  previewNew: boolean;
  /** Сколько уникальных надписей сверху нарисовано за последний кадр (волна 16). */
  namesDrawn: number;
  /** Сколько стрелок направления реально нарисовано за последний кадр (волна 18). */
  arrowsDrawn: number;
  /** Мысль под курсором на паузе — ей имя сверху разрешено всегда (волна 16). */
  hoveredNodeId: string | null;
  icons: TimelapseProbeIconStats;
  counters: TimelapseProbeCounters;
  /** Подсветка наведения на паузе (волна 12). */
  highlight: TimelapseProbeHighlight;
  /** Демо-слой преддемонстрации новых мыслей (волна 12). */
  demo: TimelapseProbeDemo;
  nodes: TimelapseProbeNode[];
  /** Видимые связи кадра с заданной и итоговой экранной толщиной (волна 25). */
  links: TimelapseProbeLink[];
}

/** Сила d3-force link (доступ к настройкам через `d3Force('link')`). */
interface D3LinkForce {
  distance(accessor: (link: TimelapseGraphLink) => number): D3LinkForce;
  strength(accessor: (link: TimelapseGraphLink) => number): D3LinkForce;
}

/** Сила d3-force charge (доступ к настройкам через `d3Force('charge')`). */
interface D3ChargeForce {
  strength(accessor: (node: TimelapseNode) => number): D3ChargeForce;
  distanceMax(max: number): D3ChargeForce;
}

/**
 * Сила d3-force в форме, нужной для обёртки дозирования alpha (ревизия 8):
 * сам вызов `force(alpha)` и делегируемые методы force-graph (`initialize`,
 * `id`, `links` цепочки link-силы).
 */
interface ScalableForce {
  (alpha: number): void;
  initialize?: (nodes: TimelapseNode[], ...args: unknown[]) => void;
  id?: (...args: unknown[]) => unknown;
  links?: (...args: unknown[]) => unknown;
}

/**
 * Обёртка силы d3-force, дозирующая alpha (ревизия 8, 26.12.2026, ошибка
 * 24bd993c): `force(alpha * alphaScale())`. Позволяет мягко подогревать
 * воспроизведение, не теряя счётчик тиков/остывание force-graph (alpha
 * симуляции остаётся 1, но силы получают долю `PLAYBACK_SOFT_ALPHA`).
 * `initialize`/`id`/`links` делегируются исходной силе — force-graph при
 * обновлении данных вызывает `linkForce.id(...).links(...)` и `initialize()`.
 */
function wrapForceAlpha(raw: ScalableForce, alphaScale: () => number): ScalableForce {
  const wrapped: ScalableForce = (alpha: number): void => {
    raw(alpha * alphaScale());
  };
  if (raw.initialize !== undefined) {
    const rawInitialize = raw.initialize as (...args: unknown[]) => unknown;
    wrapped.initialize = (nodes: TimelapseNode[], ...args: unknown[]): void => {
      Reflect.apply(rawInitialize, raw, [nodes, ...args]);
    };
  }
  if (raw.id !== undefined) {
    const rawId = raw.id as (...args: unknown[]) => unknown;
    wrapped.id = (...args: unknown[]): ScalableForce => {
      Reflect.apply(rawId, raw, args);
      return wrapped;
    };
  }
  if (raw.links !== undefined) {
    const rawLinks = raw.links as (...args: unknown[]) => unknown;
    wrapped.links = (...args: unknown[]): ScalableForce => {
      Reflect.apply(rawLinks, raw, args);
      return wrapped;
    };
  }
  return wrapped;
}

/**
 * Подпись типа связи для наведения: имя типа только для реально назначенного
 * типа (`typeId !== null`); у связи без типа (структурной/нетипизированной)
 * подписи нет вовсе — корневой тип связи подставлять нельзя (ревизия 3,
 * баг `linkTypeName(null)` показывал «Основной тип»).
 */
export function linkTypeLabel(
  typeId: string | null,
  linkTypes: ReadonlyArray<{ id: string; name_forward: string }>,
): string | null {
  if (typeId === null) return null;
  const type = linkTypes.find((entry) => entry.id === typeId);
  if (type === undefined) return null;
  const name = type.name_forward.trim();
  return name === '' ? null : name;
}

/** Габариты конца связи для расчёта стрелки (графовые единицы). */
export interface ArrowEndpointShape {
  /** Полуширина/полувысота прямоугольного облачка; radius > 0 — круг точки. */
  halfWidth: number;
  halfHeight: number;
  radius: number;
}

/** Геометрия треугольной стрелки на конце линии (графовые координаты). */
export interface ArrowHeadGeometry {
  tipX: number;
  tipY: number;
  leftX: number;
  leftY: number;
  rightX: number;
  rightY: number;
}

/**
 * Стрелка направления связи (волна 10, ошибка 24bd993c): остриё на границе
 * облачка/точки цели, длина и ширина — экранные px (не зависят от зума и
 * длины линии); очень длинная линия получает ту же стрелку у цели, короткая
 * — укорачивает стрелку по видимому отрезку либо стрелки не получает.
 * Чистая функция — проверяется юнит-тестами движка.
 */
export function arrowHeadGeometry(
  sx: number,
  sy: number,
  tx: number,
  ty: number,
  source: ArrowEndpointShape,
  target: ArrowEndpointShape,
  scaleNow: number,
): ArrowHeadGeometry | null {
  const dx = tx - sx;
  const dy = ty - sy;
  const dist = Math.hypot(dx, dy);
  if (!(dist > 0) || !Number.isFinite(dist)) return null;
  const ux = dx / dist;
  const uy = dy / dist;
  const clearance = (shape: ArrowEndpointShape): number => {
    if (shape.radius > 0) return shape.radius;
    const ax = Math.abs(ux);
    const ay = Math.abs(uy);
    const cx = ax > 1e-9 ? shape.halfWidth / ax : Number.POSITIVE_INFINITY;
    const cy = ay > 1e-9 ? shape.halfHeight / ay : Number.POSITIVE_INFINITY;
    const value = Math.min(cx, cy);
    return Number.isFinite(value) ? value : 0;
  };
  const sourceClear = clearance(source);
  const targetClear = clearance(target);
  const visible = dist - sourceClear - targetClear;
  const scale = Number.isFinite(scaleNow) && scaleNow > 1e-6 ? scaleNow : 1;
  const visiblePx = visible * scale;
  if (!(visiblePx >= LINK_ARROW_MIN_VISIBLE_PX)) return null;
  const lengthPx = Math.min(LINK_ARROW_LENGTH_PX, visiblePx * 0.9);
  const length = lengthPx / scale;
  const halfWidth = (LINK_ARROW_HALF_WIDTH_PX * (lengthPx / LINK_ARROW_LENGTH_PX)) / scale;
  const tipX = tx - ux * targetClear;
  const tipY = ty - uy * targetClear;
  const baseX = tipX - ux * length;
  const baseY = tipY - uy * length;
  const nx = -uy;
  const ny = ux;
  return {
    tipX,
    tipY,
    leftX: baseX + nx * halfWidth,
    leftY: baseY + ny * halfWidth,
    rightX: baseX - nx * halfWidth,
    rightY: baseY - ny * halfWidth,
  };
}

/** Текущее время в мс (в тестах/окружениях без performance — Date.now). */
function nowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/** CSS-строка цвета палитры `{rgb, alpha}`. */
function timelapseColorCss(color: TimelapseColor): string {
  const [r, g, b] = color.rgb;
  const alpha = Math.max(0, Math.min(1, color.alpha));
  return `rgba(${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}, ${Math.round(alpha * 1000) / 1000})`;
}

/** CSS-цвет `color` с альфой `alpha` (rgba-строка; неразобранный цвет — как есть). */
function rgbaString(color: string, alpha: number): string {
  const parsed = parseCssColor(color);
  if (parsed === null) return color;
  const a = Math.max(0, Math.min(1, alpha * parsed.a));
  return `rgba(${Math.round(parsed.r)}, ${Math.round(parsed.g)}, ${Math.round(parsed.b)}, ${Math.round(a * 1000) / 1000})`;
}

/**
 * Разрешить CSS-цвет для canvas: `var(...)` раскрывается через временный
 * элемент (canvas не понимает переменные), остальные значения возвращаются как
 * есть. Пусто/не число — `null`.
 */
function resolveCssColor(value: string | null): string | null {
  if (value === null) return null;
  const text = value.trim();
  if (text === '') return null;
  if (!text.includes('var(')) return text;
  try {
    const probe = document.createElement('div');
    probe.style.color = text;
    probe.style.display = 'none';
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved !== '' ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Цвет точек сетки фона холста (`--canvas-dot`) для композитора ролика. При
 * включённой картинке или цветном фоне карты сетка на экране скрыта — `null`.
 */
function readCanvasDotColor(): string | null {
  try {
    const root = document.documentElement;
    if (root.dataset['canvasWallpaper'] === 'on' || root.dataset['canvasColor'] === 'on') {
      return null;
    }
    const raw = getComputedStyle(root).getPropertyValue('--canvas-dot').trim();
    if (raw === '') return null;
    return resolveCssColor(raw) ?? raw;
  } catch {
    return null;
  }
}

/** Токены темы для canvas (фон, поверхность, текст, рамка, линия по умолчанию, шрифт). */
function readThemeTokens(): ThemeTokens {
  const fallback: ThemeTokens = {
    background: '#eef0f4',
    mode: 'light',
    surface: '#ffffff',
    surface2: '#f6f7f9',
    text: '#20242d',
    border: '#d7dbe3',
    borderStrong: '#b9c1cf',
    linkDefault: '#9aa3b2',
    canvasDot: null,
    fontFamily: 'Inter, sans-serif',
    frameOpen: '#c02f77',
    focusRingContrast: '#1b2436',
    highlightFrame: '#0f8f86',
    warn: '#c98a06',
    warnGlow: 'rgba(201, 138, 6, 0.35)',
  };
  try {
    const rootEl = document.documentElement;
    const mode = rootEl.dataset['mode'] === 'dark' ? 'dark' : 'light';
    const styles = getComputedStyle(rootEl);
    const read = (name: string, fb: string): string => {
      const raw = styles.getPropertyValue(name).trim();
      if (raw === '') return fb;
      return resolveCssColor(raw) ?? fb;
    };
    const bodyFont = getComputedStyle(document.body).fontFamily.trim();
    return {
      background: read('--bg', fallback.background),
      mode,
      surface: read('--surface', fallback.surface),
      surface2: read('--surface-2', fallback.surface2),
      text: read('--text', fallback.text),
      border: read('--border', fallback.border),
      borderStrong: read('--border-strong', fallback.borderStrong),
      linkDefault: read('--link-default', fallback.linkDefault),
      canvasDot: readCanvasDotColor(),
      fontFamily: bodyFont !== '' ? bodyFont : fallback.fontFamily,
      frameOpen: read('--frame-open', read('--focus-accent', read('--accent', fallback.frameOpen))),
      focusRingContrast: read('--focus-ring-contrast', fallback.focusRingContrast),
      highlightFrame: read('--frame-selected', read('--selection', fallback.highlightFrame)),
      warn: read('--warn', fallback.warn),
      warnGlow: read('--warn-glow', fallback.warnGlow),
    };
  } catch {
    return fallback;
  }
}

/** Трасса скруглённого прямоугольника (силуэт облачка фабрики) в текущих осях canvas. */
function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const w = Math.max(0, width);
  const h = Math.max(0, height);
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.arcTo(x + w, y, x + w, y + r, r);
  ctx.lineTo(x + w, y + h - r);
  ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
  ctx.lineTo(x + r, y + h);
  ctx.arcTo(x, y + h, x, y + h - r, r);
  ctx.lineTo(x, y + r);
  ctx.arcTo(x, y, x + r, y, r);
  ctx.closePath();
}

/** Обрезать строку многоточием по ширине `maxWidth` (измерение — `ctx.measureText`). */
function truncateToWidth(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string {
  if (maxWidth <= 0 || text === '') return '';
  if (ctx.measureText(text).width <= maxWidth) return text;
  const ellipsis = '…';
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + ellipsis).width <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo <= 0 ? '' : `${text.slice(0, lo)}${ellipsis}`;
}

/** Вписать картинку в квадрат `size` с центром `(cx, cy)` (пропорции сохраняются). */
function drawImageContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cx: number,
  cy: number,
  size: number,
): void {
  const nw = img.naturalWidth || img.width;
  const nh = img.naturalHeight || img.height;
  if (!(nw > 0) || !(nh > 0) || !(size > 0)) return;
  const scale = Math.min(size / nw, size / nh);
  const dw = nw * scale;
  const dh = nh * scale;
  ctx.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
}

/** Иконка облачка без привязки к узлу графа (для отрисовки и юнит-тестов). */
export interface CloudIconGlyph {
  kind: 'emoji' | 'image' | 'icon' | 'default';
  text: string;
}

/**
 * Рисует иконку мысли в облачке: эмодзи — текстом, картинка/Lucide/дефолтный
 * глиф — растром, который отдаёт `raster()` (null, пока растр не готов).
 * Возвращает `true`, если иконка реально нарисована (диагностика стенда, З.5);
 * для `'default'` растровый образ — дефолтное облачко формы v1, поэтому
 * невидимой иконка быть не может: либо образ готов и нарисован, либо `false`.
 */
export function drawCloudIcon(
  ctx: CanvasRenderingContext2D,
  glyph: CloudIconGlyph,
  cx: number,
  cy: number,
  size: number,
  fg: string,
  raster: () => HTMLImageElement | null,
): boolean {
  if (!(size > 0)) return false;
  if (glyph.kind === 'emoji') {
    if (glyph.text === '') return false;
    ctx.save();
    ctx.font = `${Math.round(size)}px ${EMOJI_FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = fg;
    ctx.fillText(glyph.text, cx, cy);
    ctx.restore();
    return true;
  }
  const img = raster();
  if (img === null) return false;
  drawImageContained(ctx, img, cx, cy, size);
  return true;
}

/** Безопасен ли адрес картинки для рисования на canvas (не портит экспорт). */
function isCanvasSafeImageSrc(src: string): boolean {
  return src.startsWith('data:') || src.startsWith('blob:');
}

interface RasterSlot {
  img: HTMLImageElement;
  ready: boolean;
  failed: boolean;
}

/** Конструктор движка force-graph (значение загружается динамически). */
type ForceGraphConstructor = typeof import('force-graph')['default'];

/** Общий промис загрузки рантайма force-graph — один на процесс рендерера. */
let forceGraphLoader: Promise<ForceGraphConstructor> | null = null;

/**
 * Ленивая загрузка рантайма force-graph. Модуль при импорте исполняет побочные
 * эффекты уровня модуля: `float-tooltip`/собственный `styleInject` пишут стили
 * в `document`, dummy-капсулы `linkKapsule` поднимают d3-симуляцию с таймером и
 * читают `window.innerWidth`. Цепочка `app.ts` → экран таймлапса
 * импортируется в Node-тестах без DOM, поэтому движок грузится только при
 * реальном создании адаптера, а не при загрузке модуля.
 */
function loadForceGraph(): Promise<ForceGraphConstructor> {
  forceGraphLoader ??= import('force-graph').then((mod) => mod.default);
  return forceGraphLoader;
}

/**
 * Ключ применённой темы движка: тема + активный слой и его цвета (от них
 * зависит цвет рамок `--frame-open`/`--frame-selected`, как на карте) + фон
 * холста (стена/цвет меняют адаптацию слоя). Смена ключа перечитывает токены
 * и перерисовывает облачка без пересоздания экрана.
 */
function themeSignature(): string {
  const s = store.state;
  const layer = s.currentLayer;
  const meta = layer === null ? undefined : s.layers.find((item) => item.id === layer.id);
  const colors = meta?.colors ?? null;
  const layerPart =
    layer === null
      ? ''
      : `${layer.id}|${
          colors === null
            ? ''
            : `${colors.focus_stripe.light}|${colors.focus_stripe.dark}|${colors.background.light}|${colors.background.dark}`
        }`;
  let canvasPart = '';
  try {
    const root = document.documentElement;
    canvasPart = `${root.dataset['canvasWallpaper'] ?? ''}|${root.dataset['canvasColor'] ?? ''}`;
  } catch {
    canvasPart = '';
  }
  return `${s.uiTheme}|${s.theme}|${layerPart}|${canvasPart}`;
}

/** Предел общего кэша замеров наполнения облачков (волна 25). */
const FILL_MEASURE_CACHE_MAX = 4096;

/** Offscreen-контекст замеров текста наполнения облачков (волна 25). */
let measureCtx: CanvasRenderingContext2D | null = null;

function measureContext(): CanvasRenderingContext2D | null {
  if (measureCtx === null) {
    try {
      measureCtx = document.createElement('canvas').getContext('2d');
    } catch {
      measureCtx = null;
    }
  }
  return measureCtx;
}

/** Кэш метрик наполнения облачка на узле движка (волна 25). */
export interface CloudFillTextCache {
  fillKey: string;
  fill: CloudFillMetrics | null;
}

/**
 * Ширина текста для наполнения облачка с общим кэшем (волна 25): ключ
 * `${fontSpec}|${text}`, мера — offscreen-контекст (`measureContext`), при
 * его отсутствии — переданный `fallback` (контекст отрисовки/экспорта).
 * При переполнении кэш очищается целиком.
 */
export function measureFillText(
  text: string,
  fontSpec: string,
  measureTextCache: Map<string, number>,
  fallback?: CanvasRenderingContext2D | null,
): number {
  const key = `${fontSpec}|${text}`;
  const cached = measureTextCache.get(key);
  if (cached !== undefined) return cached;
  const ctx = measureContext() ?? fallback ?? null;
  if (ctx === null) return 0;
  ctx.save();
  ctx.font = fontSpec;
  const width = ctx.measureText(text).width;
  ctx.restore();
  if (measureTextCache.size >= FILL_MEASURE_CACHE_MAX) measureTextCache.clear();
  measureTextCache.set(key, width);
  return width;
}

/**
 * Метрики наполнения облачка узла с кэшем на узле (волна 25): ключ
 * `название|round(w)|round(h)|weight|italic` — на статичной камере и драге
 * совпадает (ноль `measureText` на кадр), на зуме пересчитывается только
 * для дошедших до отрисовки детальных облачков; промежуточные меры ложатся в
 * общий `measureTextCache`. `fallback` — контекст отрисовки/экспорта на случай
 * недоступного offscreen-канваса (`measureContext`).
 */
export function fillMetricsForNode(
  node: {
    title: string;
    bold: boolean;
    italic: boolean;
    textCache: CloudFillTextCache;
  },
  w: number,
  h: number,
  fontFamily: string,
  measureTextCache: Map<string, number>,
  fallback?: CanvasRenderingContext2D | null,
): CloudFillMetrics {
  const weight = node.bold ? '600' : '400';
  const italic = node.italic ? 'italic ' : '';
  const key = `${node.title}|${Math.round(w)}|${Math.round(h)}|${weight}|${italic}`;
  if (node.textCache.fillKey === key && node.textCache.fill !== null) {
    return node.textCache.fill;
  }
  const metrics = cloudFillMetrics(
    w,
    h,
    node.title,
    (text, f) =>
      measureFillText(text, `${italic}${weight} ${f}px ${fontFamily}`, measureTextCache, fallback),
    { bold: node.bold, italic: node.italic },
  );
  node.textCache.fillKey = key;
  node.textCache.fill = metrics;
  return metrics;
}

/**
 * Создаёт адаптер движка таймлапса. Движок — force-graph (Canvas 2D): WebGL2
 * не требуется. Рантайм движка грузится динамически (см. `loadForceGraph`);
 * до его готовности рукоятка отвечает на вызовы состоянием, накопленным экраном
 * (кадр и вписывание строятся после создания графа). Если загрузка/создание
 * графа не удались, движок недоступен (`available: false`) и сообщает экрану
 * `onWebglUnavailable`.
 */
export function createTimelapseEngine(options: TimelapseEngineOptions): TimelapseEngineHandle {
  const { container, callbacks } = options;
  const currentNetworkId = (): string => options.networkId();
  const openedAtMs = options.openedAtMs ?? nowMs();

  const root = div('timelapse-canvas');
  // Фокус-стоп холста (волна 23, ошибка 909ebbf3, требование a78dabe1):
  // панель `screen.timelapse` входит в холст как в фокус-стоп (`tabIndex=0`);
  // курсорный набор как на карте в объём не входит (решение заказчика).
  root.tabIndex = 0;
  root.dataset['timelapseEngine'] = 'force-graph';
  const graphHost = div('timelapse-graph');
  const linkLabel = span('', 'timelapse-link-label hidden');
  // Прозрачный якорь Ctrl-наведения на облачко (волна 10, ошибка 24bd993c):
  // DOM-триггер общего движка предпросмотра `lib/hover-preview.ts` поверх
  // нарисованного в canvas облачка; включается только при зажатом Ctrl над
  // облачком (иначе не перехватывает жесты холста).
  const hoverAnchor = div('timelapse-hover-anchor hidden');
  hoverAnchor.setAttribute('aria-hidden', 'true');
  // Волна 24 (требование cff7a443, ошибка a1b2ea26): прозрачная мишень
  // иконки-картинки внутри якоря Ctrl-наведения. Наведение на неё отдаёт точку
  // лупе (`lib/image-zoom.ts`) через `data-zoom-thought`/`data-zoom-attachment`,
  // как у иконки на карте; остальная поверхность якоря остаётся триггером
  // предпросмотра постоянного комментария. Ядро `hover-preview.ts` не меняется.
  const hoverIcon = el('img', 'timelapse-hover-anchor-icon hidden');
  hoverIcon.alt = '';
  hoverIcon.draggable = false;
  hoverIcon.setAttribute('aria-hidden', 'true');
  hoverAnchor.append(hoverIcon);
  root.append(graphHost, hoverAnchor, linkLabel);
  container.append(root);

  // --- Состояние движка -----------------------------------------------------
  let destroyed = false;
  let available = true;
  let ready = false;
  let graph: ForceGraph<TimelapseNode, TimelapseGraphLink> | null = null;
  let index: TimelapseIndex | null = null;
  let frame: TimelapseFrame | null = null;
  let positionMs = 0;
  let range: TimeRange | null = null;
  /** Верхняя граница диапазона — «сегодня» (живой срез на конце диапазона). */
  let liveEnd = true;
  let scale: TimelapseScale = 'day';
  let firstDayOfWeek = 1;
  let speedDaysPerSec = 1;
  /** Предварительный показ новых мыслей (волна 24); по умолчанию включён. */
  let previewNew = true;
  let playing = false;
  let clock: PlaybackClockState | null = null;
  let tokens: ThemeTokens = readThemeTokens();
  let palette: TimelapsePalette = resolveTimelapsePalette(tokens.background, tokens.mode);
  let appliedThemeKey = themeSignature();
  let unsubscribeTheme: (() => void) | null = null;
  let currentThoughtId: string | null = null;

  let activeNodeCss = '';
  let inactiveNodeCss = '';
  let highlightNodeCss = '';
  let highlightLinkCss = '';
  let highlightFrameCss = '';
  let frameOpenCss = '';
  let focusRingContrastCss = '';
  let warnCss = '';
  let warnGlowCss = '';
  const refreshPaletteCss = (): void => {
    activeNodeCss = timelapseColorCss(palette.activeNode);
    inactiveNodeCss = timelapseColorCss(palette.inactiveNode);
    highlightNodeCss = timelapseColorCss(palette.highlightNode);
    highlightLinkCss = timelapseColorCss(palette.highlightLink);
    highlightFrameCss = tokens.highlightFrame;
    frameOpenCss = tokens.frameOpen;
    focusRingContrastCss = tokens.focusRingContrast;
    warnCss = tokens.warn;
    warnGlowCss = tokens.warnGlow;
  };
  refreshPaletteCss();

  let viewWidth = 0;
  let viewHeight = 0;
  let cloudMode: TimelapseCloudMode = 'none';
  let structureMode: 'none' | 'reset' = 'none';
  let nodes: TimelapseNode[] = [];
  let links: TimelapseGraphLink[] = [];
  let nodeById = new Map<string, TimelapseNode>();

  let viewScale = 1;
  let zoomTx = 0;
  let zoomTy = 0;
  /** Геометрия последнего кадра отрисовки — по ней считается раскладка и снимок probe. */
  let frameOriginX = 0;
  let frameOriginY = 0;
  let frameScale = 0;
  let drawnNodesLastFrame = 0;
  /** Стрелок направления реально нарисовано за последний кадр (волна 18, ошибка 37f1b0c7). */
  let arrowsDrawnLastFrame = 0;
  /** Видимых мыслей кадра в поле зрения (волна 14): считается раз за кадр. */
  let nodesInViewLastFrame: number | null = null;
  /** Настройка «Минимальный размер мысли для отображения текста», CSS px (волна 16). */
  let minNameWidthPx = TIMELAPSE_MIN_NAME_WIDTH_DEFAULT;
  /** Настройка «Максимальная ширина подписи мысли», CSS px (волна 16). */
  let maxNameWidthPx = TIMELAPSE_MAX_NAME_WIDTH_DEFAULT;
  /** Активен ли отбор (волна 16): видимые активные мысли получают имя всегда. */
  let selectionActive = false;
  /** Раскладка имён последнего кадра (волна 16): одна чистая функция для экрана, экспорта и probe. */
  let nameLayoutLastFrame: Map<string, CloudNameLayoutEntry> = new Map();
  /**
   * Адаптер стабильной раскладки имён (волна 16, ревизия 12): дебаунс 150 мс
   * без жеста, гистерезис по предыдущему пересчёту (`advanceCloudNameLayout`
   * в `layout.ts`); `null` — раскладка сброшена или ещё не считалась.
   */
  let nameLayoutState: CloudNameLayoutAdapterState | null = null;
  /** Раскладка имён текущего кадра ещё не посчитана (первый paint после тика). */
  let nameLayoutFrameComputed = false;
  /**
   * Раскладка имён предыдущего кадра ролика (волна 16, ревизия 12): та же
   * стабилизация `stabilizeCloudNameLayout`, что на экране; `null` — первый
   * кадр записи (точная раскладка).
   */
  let exportNameLayoutState: Map<string, CloudNameLayoutEntry> | null = null;
  /** Уникальные мысли, у которых надпись сверху нарисована в последнем кадре (волна 14). */
  let namesDrawnLastFrame = 0;
  const namesDrawnIds = new Set<string>();
  let lastFitZoom = 1;
  let lastReportedZoom = 0;
  let hoveredNodeId: string | null = null;
  let hoveredLinkId: string | null = null;
  /** Подсветка по наведению на паузе (волна 12): ожидание 0.5 с и активная цель. */
  let hoverHighlight: HoverHighlightState = IDLE_HOVER_HIGHLIGHT;
  let hoverHighlightTimer: ReturnType<typeof setTimeout> | null = null;
  let hoverHighlightEpoch = 0;
  /** Внешняя подсветка (волна 21): цели — id мыслей с полосы дневниковых записей. */
  let externalHover: ExternalHoverTargets = null;
  let hoverAnchorNodeId: string | null = null;
  let ctrlHeld = false;
  let releaseHoverContext: (() => void) | null = null;
  let hoverContextId: string | null = null;
  let clickTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingClickId: string | null = null;
  let lastClickAt = 0;
  let lastMouse = { x: 0, y: 0 };
  let linkForceRef: D3LinkForce | null = null;
  let chargeForceRef: D3ChargeForce | null = null;
  /**
   * Коэффициент alpha для обёрток сил: на паузе 1 (штатный полный перегрев),
   * при воспроизведении `PLAYBACK_SOFT_ALPHA` (мягкий подогрев, ревизия 8).
   * Меняется только в точках перегрева/сброса — остаточная alpha после паузы
   * не взрывается полным импульсом.
   */
  let forceAlphaScale = 1;
  /** С какого коэффициента и с какого момента идёт плавный возврат к 1 после остановки (ревизия 8). */
  let forceSettleFrom = 1;
  let forceAlphaSettleAt = 0;
  let dragBoost = false;
  let draggedNodeId: string | null = null;

  const detailsCache = new Map<string, ThoughtRef>();
  /** id -> номер последнего запроса деталей (устаревшие ответы отбрасываются). */
  const detailsPending = new Map<string, number>();
  const detailsMissing = new Set<string>();
  /** Эпоха деталей мысли: растёт при сбросе кэша, старые ответы игнорируются. */
  const detailsEpoch = new Map<string, number>();
  let detailsRequestSeq = 0;
  const rasters = new Map<string, RasterSlot>();
  let iconCatalog: IconCatalog | null = null;
  let iconCatalogLoading = false;
  let defaultIconSrc: string | null | undefined;
  /**
   * Общий кэш `measureText` для наполнения облачков (волна 25): ключ —
   * `шрифт|текст`, значение — ширина, CSS px. Очищается при смене
   * шрифта/темы (`refreshTheme`) и ширины окна (`handleResize`), при
   * переполнении (`FILL_MEASURE_CACHE_MAX`) — целиком.
   */
  const measureTextCache = new Map<string, number>();

  let openMs = 0;
  let firstFrameDone = false;
  let framesRendered = 0;
  let lastLoopNow = 0;
  let lastVisualUpdate = 0;
  /** Состояние плавного дота камеры (ревизия 8): один дот за раз, без наложений. */
  let fitDot: FitDotState = IDLE_FIT_DOT;
  /** Цель отложенного дота, снятая в момент события (ревизия 8): кадр успевает сдвинуться до старта дота. */
  let pendingFitView: FitView | null = null;
  /**
   * Идущий плавный дот камеры (волна 12, ff013396) — интерполяция кадров в
   * `loop` (Quadratic.Out). Свой дот вместо твинов force-graph: его можно
   * отменить, когда начинается ведение за демо-пачкой, и твин не спорит с ним.
   */
  let fitAnim: {
    from: CameraViewState;
    to: FitView;
    startedAt: number;
    durationMs: number;
  } | null = null;
  let reheatFullCount = 0;
  let reheatSoftCount = 0;
  let cameraRetargetCount = 0;
  /** Вписывания камеры вслед за демо-пачкой (волна 12, ff013396). */
  let cameraFollowCount = 0;
  let playbackSpawnCount = 0;
  /** Время кадра отрисовки (performance.now, мс) — для фаз демо-слоя (волна 12). */
  let frameNow = 0;
  let demoBatchSeq = 0;
  let demoShownCount = 0;
  let demoLandedCount = 0;
  let lastDemoHoldMs = 0;
  let lastDemoShowIcons = false;
  let fpsWindow: FpsWindow | null = null;
  let avgFps: number | null = null;
  let skipTimer: ReturnType<typeof setTimeout> | null = null;
  let rafId = 0;
  let resizeObserver: ResizeObserver | null = null;

  const probeHost = window as unknown as {
    __etnTimelapseProbe?: () => TimelapseProbeSnapshot | null;
  };

  /** Отменить плавный возврат сил к полным (новый перегрев/драг/старт ролика). */
  function cancelForceSettle(): void {
    forceAlphaSettleAt = 0;
    forceSettleFrom = 1;
  }

  /**
   * Запустить плавный возврат сил к полным после остановки воспроизведения
   * (ревизия 8): остаточная alpha доводит недоселенную сеть без рывка alpha=1.
   */
  function startForceSettle(): void {
    if (forceAlphaScale >= 1) {
      cancelForceSettle();
      return;
    }
    forceSettleFrom = forceAlphaScale;
    forceAlphaSettleAt = nowMs();
  }

  /** Путь недоступности движка: рантайм не загрузился или граф не создался. */
  function failEngine(): void {
    if (destroyed || !available) return;
    available = false;
    root.classList.add('hidden');
    callbacks.onWebglUnavailable();
  }

  // --- Вспомогательные функции ---------------------------------------------

  const playbackConfig = (): PlaybackClockConfig | null => {
    if (range === null || index === null) return null;
    return {
      range,
      scale,
      firstDayOfWeek,
      speedDaysPerSec,
      eventPeriods: index.eventPeriods,
    };
  };

  function setRootAttrs(): void {
    root.dataset['timelapseCloudMode'] = cloudMode;
    root.dataset['timelapseVisibleNodes'] = String(frame?.visibleNodeCount ?? 0);
    root.dataset['timelapseVisibleLinks'] = String(frame?.visibleLinkCount ?? 0);
    root.dataset['timelapseOpenMs'] = String(Math.round(openMs));
    root.dataset['timelapseAvgFps'] = avgFps === null ? '' : String(Math.round(avgFps * 10) / 10);
    root.dataset['timelapseFrames'] = String(framesRendered);
    root.dataset['timelapsePlaying'] = playing ? 'true' : 'false';
    const zoomNow = graph !== null && ready ? Math.round(graph.zoom() * 1000) / 1000 : 0;
    lastReportedZoom = zoomNow;
    root.dataset['timelapseZoom'] = String(zoomNow);
  }

  function emitFrame(): void {
    setRootAttrs();
    callbacks.onFrame({
      visibleNodes: frame?.visibleNodeCount ?? 0,
      visibleLinks: frame?.visibleLinkCount ?? 0,
      highlightedNodes: frame?.highlightedNodeCount ?? 0,
      cloudMode,
      positionMs,
    });
  }

  /**
   * Поднять нужность перерисовки без публичного API движка: сеттер
   * `nodeVisibility` с тем же аксессором дёргает `onNeedsRedraw` kapsule
   * (значение не меняется — только флаг перерисовки).
   */
  function requestRedraw(): void {
    if (graph === null || !ready) return;
    graph.nodeVisibility(NODE_VISIBILITY);
  }

  /** Подсветить подпись связи цветом --warn, когда активна подсветка этой связи (волна 12). */
  function syncLinkLabelHighlight(): void {
    const highlighted =
      !linkLabel.classList.contains('hidden') &&
      hoverHighlight.active !== null &&
      hoverHighlight.active.kind === 'link' &&
      hoverHighlight.active.id === hoveredLinkId;
    linkLabel.classList.toggle('timelapse-link-label--highlighted', highlighted);
  }

  function hideLinkLabel(): void {
    linkLabel.classList.add('hidden');
    linkLabel.classList.remove('timelapse-link-label--highlighted');
  }

  function showLinkLabel(text: string): void {
    linkLabel.textContent = text;
    linkLabel.classList.remove('hidden');
    syncLinkLabelHighlight();
    updateLinkLabelPosition();
  }

  function updateLinkLabelPosition(): void {
    if (linkLabel.classList.contains('hidden')) return;
    const rect = root.getBoundingClientRect();
    const x = lastMouse.x - rect.left + LINK_LABEL_OFFSET_PX;
    const y = lastMouse.y - rect.top + LINK_LABEL_OFFSET_PX;
    linkLabel.style.transform = `translate(${x}px, ${y}px)`;
  }

  function showSkipPlate(): void {
    callbacks.onSkippingChange(true);
    if (skipTimer !== null) clearTimeout(skipTimer);
    skipTimer = setTimeout(() => {
      skipTimer = null;
      if (!destroyed) callbacks.onSkippingChange(false);
    }, SKIP_PLATE_MS);
  }

  // --- Иконки и детали мыслей ----------------------------------------------

  function defaultIconDataUrl(): string | null {
    if (defaultIconSrc !== undefined) return defaultIconSrc;
    // Причина бага (ревизия 3, 24.12.2026): дефолтный глиф красится инлайн-стилем
    // `stroke: var(--text-dim)` (presentation-атрибута stroke нет). У отвязанного
    // от документа `<svg>` `getComputedStyle` пуст, поэтому `serializeIconForRaster`
    // не переносил штрих в атрибут, а инлайн-стиль с `var(...)` снимал — значок
    // становился невидимым (`fill="none"` без stroke). Хост обязан быть в DOM на
    // время сериализации, чтобы var(--text-dim) вычислился темой.
    const host = document.createElement('div');
    host.style.position = 'fixed';
    host.style.left = '-10000px';
    host.style.top = '0';
    host.style.width = '64px';
    host.style.height = '64px';
    host.style.visibility = 'hidden';
    host.style.pointerEvents = 'none';
    host.setAttribute('aria-hidden', 'true');
    try {
      root.append(host);
      renderDefaultThoughtIcon(host);
      const svg = host.firstElementChild;
      if (svg instanceof SVGSVGElement) {
        const markup = serializeIconForRaster(svg);
        defaultIconSrc =
          markup === '' ? null : `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
      } else {
        defaultIconSrc = null;
      }
    } catch {
      defaultIconSrc = null;
    } finally {
      host.remove();
    }
    return defaultIconSrc;
  }

  function ensureIconCatalog(): void {
    if (iconCatalog !== null || iconCatalogLoading) return;
    iconCatalogLoading = true;
    void loadIconCatalog()
      .then((catalog) => {
        iconCatalog = catalog;
        iconCatalogLoading = false;
        if (!destroyed) requestRedraw();
      })
      .catch(() => {
        iconCatalogLoading = false;
      });
  }

  interface IconSource {
    key: string;
    src: string;
  }

  /** Источник растровой иконки мысли (эмодзи рисуются текстом — не здесь). */
  function iconSourceFor(node: TimelapseNode): IconSource | null {
    if (node.iconKind === 'image') {
      if (node.iconSrc === '' || !isCanvasSafeImageSrc(node.iconSrc)) return null;
      return { key: `img:${node.iconSrc}`, src: node.iconSrc };
    }
    if (node.iconKind === 'default') {
      const src = defaultIconDataUrl();
      return src === null ? null : { key: 'default', src };
    }
    if (node.iconKind === 'icon') {
      if (iconCatalog === null) {
        ensureIconCatalog();
        return null;
      }
      const catalogNode = iconCatalog.node(node.iconText);
      if (catalogNode === null) return null;
      const color = node.iconColor ?? node.fg ?? tokens.text;
      const key = `lucide:${node.iconText}|${color}`;
      const known = rasters.get(key);
      if (known !== undefined) return { key, src: '' };
      try {
        const svg = renderIconNode(catalogNode, { size: 64, color });
        const markup = serializeIconForRaster(svg);
        if (markup === '') return null;
        return { key, src: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}` };
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Растровая иконка мысли (грузится лениво; до загрузки — `null`). */
  function iconRasterFor(node: TimelapseNode): HTMLImageElement | null {
    if (node.iconKind === 'emoji') return null;
    const source = iconSourceFor(node);
    if (source === null) return null;
    return rasterFor(source.key, source.src);
  }

  function rasterFor(key: string, src: string): HTMLImageElement | null {
    let slot = rasters.get(key);
    if (slot === undefined) {
      const img = new Image();
      const entry: RasterSlot = { img, ready: false, failed: false };
      img.onload = () => {
        entry.ready = true;
        requestRedraw();
      };
      img.onerror = () => {
        entry.failed = true;
      };
      img.src = src;
      rasters.set(key, entry);
      slot = entry;
    }
    if (slot.failed || !slot.ready) return null;
    return slot.img;
  }

  /**
   * Применить загруженные детали мысли к узлу: цвета и начертание — каноном
   * облачка (`resolveCloudStyle` + `adaptThoughtColors`), иконка —
   * `resolveThoughtIcon`. Визуальные поля ThoughtRef напрямую не читаются
   * (guard-thought-cloud): только через канон.
   */
  function applyNodeDetails(node: TimelapseNode, ref: ThoughtRef): void {
    node.title = ref.title;
    node.iconAttachmentId = ref.icon_attachment_id ?? null;
    // Волна 25: название/начертание могли смениться — кэш метрик наполнения
    // узла (fillKey/fill) сбрасывается, чтобы наполнение пересчиталось.
    node.textCache.fillKey = '';
    node.textCache.fill = null;
    try {
      const style = resolveCloudStyle(ref);
      const adapted = adaptThoughtColors({ fg: style.fg, bg: style.bg });
      node.bg = adapted.bg !== null ? resolveCssColor(adapted.bg) : null;
      if (adapted.fg !== null) node.fg = resolveCssColor(adapted.fg);
      else if (adapted.bg !== null) node.fg = resolveCssColor(contrastText(adapted.bg));
      else node.fg = null;
      node.bold = style.bold;
      node.italic = style.italic;
      node.underline = style.underline;
      node.strike = style.strike;
      const ic = resolveThoughtIcon(ref);
      if (ic.icon !== null && ic.kind === 'emoji') {
        node.iconKind = 'emoji';
        node.iconText = ic.icon;
        node.iconSrc = '';
        node.iconColor = null;
      } else if (ic.icon !== null && ic.kind === 'image' && isCanvasSafeImageSrc(ic.icon)) {
        node.iconKind = 'image';
        node.iconText = '';
        node.iconSrc = ic.icon;
        node.iconColor = null;
      } else if (ic.icon !== null && ic.kind === 'icon') {
        node.iconKind = 'icon';
        node.iconText = ic.icon;
        node.iconSrc = '';
        node.iconColor = ic.color !== null ? resolveCssColor(ic.color) : null;
        ensureIconCatalog();
      } else {
        node.iconKind = 'default';
        node.iconText = '';
        node.iconSrc = '';
        node.iconColor = null;
      }
    } catch {
      // Нечитаемый стиль — облачко остаётся в цветах темы.
    }
  }

  /** Запросить детали видимых мыслей (по 100 id за вызов `thoughts.resolve`). */
  function scheduleDetails(): void {
    if (destroyed || index === null || cloudMode !== 'clouds') return;
    const missing: string[] = [];
    for (const node of nodes) {
      if (!node.visible) continue;
      if (detailsCache.has(node.id) || detailsPending.has(node.id) || detailsMissing.has(node.id)) {
        continue;
      }
      missing.push(node.id);
      if (missing.length >= 100) break;
    }
    if (missing.length === 0) return;
    void loadDetails(missing);
  }

  async function loadDetails(ids: string[]): Promise<void> {
    const requestId = ++detailsRequestSeq;
    for (const id of ids) detailsPending.set(id, requestId);
    const epochs = new Map<string, number>();
    for (const id of ids) epochs.set(id, detailsEpoch.get(id) ?? 0);
    let ok = false;
    try {
      const refs = await etn.thoughts.resolve(currentNetworkId(), ids);
      if (destroyed) return;
      for (const ref of refs) {
        if ((detailsEpoch.get(ref.id) ?? 0) !== epochs.get(ref.id)) continue;
        detailsCache.set(ref.id, ref);
        const node = nodeById.get(ref.id);
        if (node !== undefined) applyNodeDetails(node, ref);
      }
      for (const id of ids) {
        if ((detailsEpoch.get(id) ?? 0) !== epochs.get(id)) continue;
        if (!detailsCache.has(id)) detailsMissing.add(id);
      }
      ok = true;
      requestRedraw();
    } catch {
      // Сеть/сервер недоступны — повторим при следующем кадре.
    } finally {
      for (const id of ids) {
        if (detailsPending.get(id) === requestId) detailsPending.delete(id);
      }
      if (ok && !destroyed) scheduleDetails();
    }
  }

  // --- Рендер облачков и точек в canvas -------------------------------------

  /**
   * Число видимых мыслей кадра, чей силуэт на экране пересекает холст (волна
   * 14, определение «видимой мысли»): один проход O(N) по узлам по экранной
   * трансляции камеры (`originX/originY` + `scale`, без `graph2ScreenCoords`
   * на каждую мысль). Демо-мысль считается по её экранной геометрии
   * (`demoVisualAt`), обычная — по позиции узла; связи не считаются. `null` —
   * размер холста неизвестен (не подавлять). Предикат пересечения — общая
   * чистая `cloudSilhouetteInView` (ею же пользуются экспорт и диагностика).
   */
  function countCloudsInView(
    originX: number,
    originY: number,
    scale: number,
    width: number,
    height: number,
    at: number,
  ): number | null {
    if (!(width > 0) || !(height > 0)) return null;
    let count = 0;
    for (const node of nodes) {
      if (!node.visible) continue;
      if (node.demo !== null && isDemoActive(node, at)) {
        const visual = demoVisualAt(node, at);
        if (visual !== null) {
          if (
            cloudSilhouetteInView(
              visual.screenX,
              visual.screenY,
              visual.width,
              visual.height,
              width,
              height,
            )
          ) {
            count += 1;
          }
          continue;
        }
      }
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      if (
        cloudSilhouetteInView(
          x * scale + originX,
          y * scale + originY,
          node.cloudWidth * scale,
          node.cloudHeight * scale,
          width,
          height,
        )
      ) {
        count += 1;
      }
    }
    return count;
  }

  /**
   * Измеренная подпись мини-облачка с кэшем на узле (волна 16): ключ — название
   * + настройка «Максимальная ширина подписи мысли», чтобы смена настройки
   * перемерила текст, а неподвижный кадр не гонял `measureText` каждый раз.
   */
  function measureCloudName(
    ctx: CanvasRenderingContext2D,
    node: TimelapseNode,
  ): { text: string; width: number } {
    if (node.title === '') return { text: '', width: 0 };
    const key = `${node.title}|${maxNameWidthPx}`;
    if (node.textCache.nameKey === key) {
      return { text: node.textCache.nameText, width: node.textCache.nameWidth };
    }
    ctx.save();
    ctx.font = `400 ${CLOUD_NAME_FONT_PX}px ${tokens.fontFamily}`;
    // Ширина прямоугольника имени — по полной подписи с отсечкой настройкой
    // (та же формула, что у пробы и внешних проверок): усечённый текст рисуется
    // уже и не выходит за прямоугольник; для коротких названий ширина та же.
    const fullWidth = Math.ceil(ctx.measureText(node.title).width);
    const text = truncateToWidth(ctx, node.title, maxNameWidthPx);
    const width = text === '' ? 0 : Math.min(maxNameWidthPx, fullWidth);
    ctx.restore();
    node.textCache.nameKey = key;
    node.textCache.nameText = text;
    node.textCache.nameWidth = width;
    return { text, width };
  }

  /**
   * Кандидаты раскладки имён кадра (волна 16): один проход по узлам; демо-мысль
   * — по экранной точке показа (`demoVisualAt`), но ширина для порога имени —
   * `cloudWidth × zoom` по общему правилу (ревизия 7); обычная — по позиции
   * узла. Ширина подписи — из кэша узла (`measureCloudName`).
   */
  function buildNameCandidates(
    ctx: CanvasRenderingContext2D,
    originX: number,
    originY: number,
    scaleNow: number,
    width: number,
    height: number,
    at: number,
    hoveredId: string | null,
  ): CloudNameCandidate[] {
    const candidates: CloudNameCandidate[] = [];
    for (const node of nodes) {
      if (!node.visible) continue;
      let screenX: number;
      let screenY: number;
      let screenWidth: number;
      let screenHeight: number;
      let detail: number;
      let inView: boolean;
      if (node.demo !== null && isDemoActive(node, at)) {
        const visual = demoVisualAt(node, at);
        if (visual === null) continue;
        // Ревизия 7: порог имени — ширина облачка на экране `cloudWidth × zoom`
        // (подсветка периода уже в `cloudWidth`); геометрия демо-слоя задаёт
        // только точку показа и высоту силуэта для прямоугольника имени.
        // Профиль детализации — максимум из масштабной ширины и нарисованной
        // ширины пачки: paintCloud не рисует имя полного демо-облачка.
        screenX = visual.screenX;
        screenY = visual.screenY;
        screenWidth = node.cloudWidth * scaleNow;
        screenHeight = visual.height;
        detail = Math.max(
          cloudDetailFactor(screenWidth),
          cloudDetailFactor(visual.width),
        );
        inView = cloudSilhouetteInView(
          visual.screenX,
          visual.screenY,
          visual.width,
          visual.height,
          width,
          height,
        );
      } else {
        const x = node.x ?? Number.NaN;
        const y = node.y ?? Number.NaN;
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        screenX = x * scaleNow + originX;
        screenY = y * scaleNow + originY;
        screenWidth = node.cloudWidth * scaleNow;
        screenHeight = node.cloudHeight * scaleNow;
        detail = cloudDetailFactor(screenWidth);
        inView = cloudSilhouetteInView(screenX, screenY, screenWidth, screenHeight, width, height);
      }
      const name = measureCloudName(ctx, node);
      candidates.push({
        id: node.id,
        degree: node.degree,
        screenX,
        screenY,
        screenWidth,
        screenHeight,
        detail,
        inactive: node.state !== NODE_ACTIVE,
        hovered: hoveredId === node.id,
        open: currentThoughtId === node.id,
        inView,
        hasTitle: node.title !== '',
        nameWidth: name.width,
      });
    }
    return candidates;
  }

  /**
   * Видно ли облачко в текущем кадре (З.6, ~1000 облачков): force-graph зовёт
   * отрисовку для всех видимых узлов, включая за пределами окна; отсечка по
   * экранным координатам (запас — половина имени сверху/рамка) снимает
   * нагрузку от внеэкранных пилюль. До первого замера размера не режем.
   * На драге (dragBoost) отсечка отключена (ревизия 4, 24.12.2026): сеть
   * рисуется целиком, счётчик нарисованных облачков постоянен — нет мельтешения
   * улетевших и вернувшихся облачков; после драга отсечка возвращается.
   */
  function isNodeOnScreen(node: TimelapseNode, scaleNow: number): boolean {
    if (dragBoost) return true;
    if (!(viewWidth > 0) || !(viewHeight > 0)) return true;
    const x = node.x ?? 0;
    const y = node.y ?? 0;
    const sx = x * scaleNow + zoomTx;
    const sy = y * scaleNow + zoomTy;
    const halfWidth = Math.max((node.cloudWidth * scaleNow) / 2, maxNameWidthPx / 2) + 8;
    const halfHeight =
      (node.cloudHeight * scaleNow) / 2 + CLOUD_NAME_HEIGHT_PX + CLOUD_NAME_GAP_PX + 8;
    return (
      sx + halfWidth >= 0 &&
      sx - halfWidth <= viewWidth &&
      sy + halfHeight >= 0 &&
      sy - halfHeight <= viewHeight
    );
  }

  function paintCloud(
    node: TimelapseNode,
    ctx: CanvasRenderingContext2D,
    viewScaleNow: number,
    hovered: boolean,
    opts?: CloudPaintOptions,
  ): void {
    const cx = opts?.center?.x ?? node.x ?? 0;
    const cy = opts?.center?.y ?? node.y ?? 0;
    const w = opts?.screenWidth ?? node.cloudWidth * viewScaleNow;
    const h = opts?.screenHeight ?? node.cloudHeight * viewScaleNow;
    if (!(w > 0.5) || !(h > 0.5)) return;
    // Пилюля панели закреплённых мыслей: радиус скругления = половина высоты
    // (ревизия 3, 7a6e7cdd); рамка 1 CSS px цвета `--border-strong`, фон —
    // цвет мысли/типа, иначе `--surface-2` чипа.
    const radius = cloudCornerRadius(h);
    const inactive = node.state !== NODE_ACTIVE;
    const baseAlpha = inactive ? CLOUD_INACTIVE_ALPHA : 1;
    const bg = node.bg ?? tokens.surface2;
    const fg = node.fg ?? tokens.text;
    const current = currentThoughtId === node.id;
    const detail = cloudDetailFactor(w);
    // Ревизия 6: подсветка периода — отдельным цветом рамки (--frame-selected),
    // не равным рамке открытой мысли (--frame-open); на детальном масштабе
    // рамка подсветки толще (2 px обзор → 4 px детально).
    const lit = opts?.lit ?? (node.highlighted || node.playbackNew);
    const borderColor =
      opts?.borderColor ??
      (lit
        ? highlightFrameCss
        : hovered
          ? highlightNodeCss
          : current
            ? frameOpenCss
            : tokens.borderStrong);
    const borderWidth =
      opts?.borderWidth ??
      (lit ? HIGHLIGHT_BORDER_WIDTH + HIGHLIGHT_BORDER_DETAIL_EXTRA * detail : hovered ? 1.5 : 1);

    ctx.save();
    // Локальные оси — экранные CSS-пиксели с центром в мысли (текст чёткий на любом зуме).
    ctx.translate(cx, cy);
    ctx.scale(1 / viewScaleNow, 1 / viewScaleNow);
    ctx.globalAlpha = baseAlpha;
    roundedRectPath(ctx, -w / 2, -h / 2, w, h, radius);
    ctx.fillStyle = bg;
    ctx.fill();
    ctx.lineWidth = borderWidth;
    ctx.strokeStyle = borderColor;
    ctx.stroke();
    if (current) paintCurrentCloudHalo(ctx, w, h, radius, borderWidth, borderColor === frameOpenCss);
    if (opts?.glowColor !== undefined && opts.glowColor !== null) {
      // Подсветка наведения (волна 12): как `.link-end` карты — рамка 2 px
      // --warn и ореол 2 px --warn-glow снаружи рамки облачка.
      const offset = borderWidth / 2 + 1;
      ctx.save();
      ctx.lineWidth = 2;
      ctx.strokeStyle = opts.glowColor;
      roundedRectPath(
        ctx,
        -w / 2 - offset,
        -h / 2 - offset,
        w + offset * 2,
        h + offset * 2,
        radius + offset,
      );
      ctx.stroke();
      ctx.restore();
    }

    if (detail > 0.01) {
      ctx.save();
      roundedRectPath(ctx, -w / 2, -h / 2, w, h, radius);
      ctx.clip();
      ctx.globalAlpha = baseAlpha * detail;
      drawCloudFill(ctx, node, w, h, fg, opts?.showIcon !== false);
      ctx.restore();
    }
    if (detail < 0.99) {
      // Волна 16: место имени решает раскладка кадра `layoutCloudNames` (та же
      // чистая функция для экрана, экспорта и probe); не показанное имя не
      // измеряется и не рисуется.
      const placement = nameLayoutLastFrame.get(node.id)?.placement ?? 'none';
      if (placement !== 'none') {
        ctx.globalAlpha = baseAlpha * (1 - detail);
        drawCloudName(ctx, node, w, h, placement);
      }
    }
    ctx.restore();
  }

  /**
   * Наполнение детального облачка (волна 25): левая четверть облачка — зона
   * иконки (`iconSize = 0.4·h`, центр зоны `iconCenterX`), правая — текст с
   * паддингами, пропорциональными высоте. Кегль: минимум 12 px; если полный
   * перенос названия влезает по высоте — максимальный влезающий кегль сетки
   * 12..64 шагом 2 (кап 64); не влезает при 12 — 12 px + перенос с
   * многоточием (`truncated`). Метрики — `fillMetricsFor` (кэш на узле):
   * на статичной камере и драге `measureText` не повторяется; во время зума
   * пересчитываются только дошедшие до отрисовки детальные облачка.
   */
  function drawCloudFill(
    ctx: CanvasRenderingContext2D,
    node: TimelapseNode,
    w: number,
    h: number,
    fg: string,
    showIcon = true,
  ): void {
    const metrics = fillMetricsFor(node, w, h, ctx);
    const { fontPx, iconSize, iconCenterX, textLeft, lineHeight, lines } = metrics;
    if (showIcon) {
      drawNodeCloudIcon(ctx, node, iconCenterX, 0, iconSize, fg);
    }
    if (metrics.maxTextWidth <= 4 || node.title === '' || lines.length === 0) return;
    const weight = node.bold ? '600' : '400';
    const italic = node.italic ? 'italic ' : '';
    const fontSpec = `${italic}${weight} ${fontPx}px ${tokens.fontFamily}`;
    ctx.font = fontSpec;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    const totalHeight = lines.length * lineHeight;
    let lineY = -totalHeight / 2 + lineHeight / 2;
    const strokeWidth = Math.max(1, fontPx / 14);
    for (const line of lines) {
      ctx.fillStyle = fg;
      ctx.fillText(line, textLeft, lineY);
      if (node.underline || node.strike) {
        const lineWidthPx = measureFillText(line, fontSpec, measureTextCache, ctx);
        ctx.save();
        ctx.strokeStyle = fg;
        ctx.lineWidth = strokeWidth;
        if (node.underline) {
          ctx.beginPath();
          ctx.moveTo(textLeft, lineY + fontPx * 0.45);
          ctx.lineTo(textLeft + lineWidthPx, lineY + fontPx * 0.45);
          ctx.stroke();
        }
        if (node.strike) {
          ctx.beginPath();
          ctx.moveTo(textLeft, lineY);
          ctx.lineTo(textLeft + lineWidthPx, lineY);
          ctx.stroke();
        }
        ctx.restore();
      }
      lineY += lineHeight;
    }
  }

  /** Иконка мысли облачка движка: делегирует общей `drawCloudIcon` с растровым кэшем. */
  function drawNodeCloudIcon(
    ctx: CanvasRenderingContext2D,
    node: TimelapseNode,
    cx: number,
    cy: number,
    size: number,
    fg: string,
  ): boolean {
    return drawCloudIcon(
      ctx,
      { kind: node.iconKind, text: node.iconText },
      cx,
      cy,
      size,
      fg,
      () => iconRasterFor(node),
    );
  }

  /** Имя мысли СВЕРХУ или ПОД мини-облачком (ревизия 7a6e7cdd; волна 16): кегль с гало темы. */
  function drawCloudName(
    ctx: CanvasRenderingContext2D,
    node: TimelapseNode,
    w: number,
    h: number,
    placement: 'above' | 'below',
  ): void {
    if (node.title === '') return;
    const name = measureCloudName(ctx, node);
    if (name.text === '') return;
    const text = name.text;
    ctx.font = `400 ${CLOUD_NAME_FONT_PX}px ${tokens.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    // Волна 16: место имени (над облачком или под ним) решает раскладка
    // `layoutCloudNames`; геометрия совпадает с `cloudNameRect` и экспортом.
    const y =
      placement === 'below'
        ? h / 2 + CLOUD_NAME_GAP_PX + CLOUD_NAME_HEIGHT_PX
        : -h / 2 - CLOUD_NAME_GAP_PX;
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = tokens.background;
    ctx.strokeText(text, 0, y);
    // Ревизия 6: подпись НАД облачком подсвеченной мысли — цветом подсветки;
    // подпись ВНУТРИ детального облачка (drawCloudFill) остаётся цвета мысли.
    ctx.fillStyle = node.highlighted || node.playbackNew ? highlightFrameCss : tokens.text;
    ctx.fillText(text, 0, y);
    // Волна 14: счётчик реально нарисованных надписей за кадр — уникальные
    // мысли (наведённая мысль рисуется дважды, считается один раз).
    if (!namesDrawnIds.has(node.id)) {
      namesDrawnIds.add(node.id);
      namesDrawnLastFrame += 1;
    }
  }

  /**
   * Гало открытой в редакторе мысли (ревизия 6, «как на карте» `.cloud.halo`):
   * 2 px цветное кольцо `--frame-open` + 1 px контрастный кант
   * `--focus-ring-contrast` снаружи рамки облачка. Если рамка облачка уже
   * цвета открытой мысли (обычное облачко), наружу добавляется 1 px — итого
   * 2 px кольца, как border+box-shadow карты.
   */
  function paintCurrentCloudHalo(
    ctx: CanvasRenderingContext2D,
    w: number,
    h: number,
    radius: number,
    borderWidth: number,
    borderIsOpen: boolean,
  ): void {
    const outer = borderWidth / 2;
    const ringWidth = borderIsOpen ? 1 : 2;
    const ringOffset = outer + ringWidth / 2;
    ctx.save();
    ctx.lineWidth = ringWidth;
    ctx.strokeStyle = frameOpenCss;
    roundedRectPath(
      ctx,
      -w / 2 - ringOffset,
      -h / 2 - ringOffset,
      w + ringOffset * 2,
      h + ringOffset * 2,
      radius + ringOffset,
    );
    ctx.stroke();
    const contrastOffset = outer + ringWidth + 0.5;
    ctx.lineWidth = 1;
    ctx.strokeStyle = focusRingContrastCss;
    roundedRectPath(
      ctx,
      -w / 2 - contrastOffset,
      -h / 2 - contrastOffset,
      w + contrastOffset * 2,
      h + contrastOffset * 2,
      radius + contrastOffset,
    );
    ctx.stroke();
    ctx.restore();
  }

  /** Техническая точка (режим «points», сверх бюджета облачков): экранный радиус от веса. */
  function paintPoint(
    node: TimelapseNode,
    ctx: CanvasRenderingContext2D,
    viewScaleNow: number,
    colorOverride?: string,
  ): void {
    const cx = node.x ?? 0;
    const cy = node.y ?? 0;
    const lit = node.highlighted || node.playbackNew;
    const r = pointRadius(node.degree, lit);
    const inactive = node.state !== NODE_ACTIVE;
    const current = currentThoughtId === node.id;
    const color =
      colorOverride ??
      (lit ? highlightFrameCss : inactive ? inactiveNodeCss : activeNodeCss);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(1 / viewScaleNow, 1 / viewScaleNow);
    ctx.globalAlpha = inactive ? CLOUD_INACTIVE_ALPHA : 1;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
    if (current) {
      // Гало текущей мысли в точечном режиме: 2 px кольцо + 1 px контрастный кант.
      ctx.lineWidth = 2;
      ctx.strokeStyle = frameOpenCss;
      ctx.beginPath();
      ctx.arc(0, 0, r + 1.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.lineWidth = 1;
      ctx.strokeStyle = focusRingContrastCss;
      ctx.beginPath();
      ctx.arc(0, 0, r + 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /**
   * Раскладка имён кадра по фактическим позициям после тика симуляции
   * (волна 16, ревизия 12): force-graph вызывает onRenderFramePre до
   * tickFrame(), который двигает узлы и затем рисует их; раскладка в pre
   * отставала от нарисованных позиций на кадр. Считаем её один раз за кадр
   * при первом paint узла (или в afterRender, если узлов нет).
   */
  function ensureNameLayoutFrame(ctx: CanvasRenderingContext2D, scaleNow: number): void {
    if (nameLayoutFrameComputed) return;
    nameLayoutFrameComputed = true;
    if (graph === null) return;
    // Экранный сдвиг камеры (zoom transform) для отсечки внеэкранных
    // облачков (З.6): force-graph рисует все visible-узлы без собственной
    // отсечки; берём трансляцию один раз на кадр.
    const origin = graph.graph2ScreenCoords(0, 0);
    zoomTx = origin.x;
    zoomTy = origin.y;
    frameOriginX = origin.x;
    frameOriginY = origin.y;
    frameScale = scaleNow;
    nameLayoutState = advanceCloudNameLayout(
      nameLayoutState,
      {
        candidates: buildNameCandidates(
          ctx,
          zoomTx,
          zoomTy,
          scaleNow,
          viewWidth,
          viewHeight,
          frameNow,
          hoveredNodeId,
        ),
        minNameWidthPx,
        selectionActive,
        cloudMode,
        nameHeight: CLOUD_NAME_HEIGHT_PX,
        gapPx: CLOUD_NAME_GAP_PX,
      },
      {
        cameraX: zoomTx,
        cameraY: zoomTy,
        scale: scaleNow,
        hoveredId: hoveredNodeId,
        openId: currentThoughtId,
        dragActive: dragBoost,
        maxNameWidthPx,
      },
      frameNow,
    );
    nameLayoutLastFrame = nameLayoutState.layout;
    nodesInViewLastFrame = countCloudsInView(
      zoomTx,
      zoomTy,
      scaleNow,
      viewWidth,
      viewHeight,
      frameNow,
    );
  }

  function paintNodeObject(
    node: TimelapseNode,
    ctx: CanvasRenderingContext2D,
    viewScaleNow: number,
    hovered: boolean,
    countDrawn = true,
  ): void {
    if (!node.visible) return;
    if (isDemoActive(node)) return;
    if (!isNodeOnScreen(node, viewScaleNow)) return;
    if (countDrawn) drawnNodesLastFrame += 1;
    if (cloudMode === 'points') paintPoint(node, ctx, viewScaleNow);
    else paintCloud(node, ctx, viewScaleNow, hovered);
  }

  /** Маска хит-теста облачка на shadow-canvas force-graph (графовые координаты). */
  function paintPointerArea(
    node: TimelapseNode,
    paintColor: string,
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
  ): void {
    if (!node.visible) return;
    if (isDemoActive(node)) return;
    if (!isNodeOnScreen(node, scaleNow)) return;
    ctx.save();
    ctx.translate(node.x ?? 0, node.y ?? 0);
    ctx.fillStyle = paintColor;
    if (cloudMode === 'points') {
      const r = pointRadius(node.degree, node.highlighted) / Math.max(scaleNow, 1e-6);
      ctx.beginPath();
      ctx.arc(0, 0, r + 4 / Math.max(scaleNow, 1e-6), 0, Math.PI * 2);
      ctx.fill();
    } else {
      // Хит-область не меньше видимого облачка в обоих профилях (ревизия 3,
      // 4140422b): силуэт-пилюля плюс CLOUD_HIT_PAD_PX CSS px с каждой стороны.
      const hit = cloudHitSize(node.cloudWidth, node.cloudHeight, scaleNow);
      roundedRectPath(ctx, -hit.width / 2, -hit.height / 2, hit.width, hit.height, cloudCornerRadius(hit.height));
      ctx.fill();
    }
    ctx.restore();
  }

  // --- Ctrl-наведение: предпросмотр мысли (волна 10, ошибка 24bd993c) ------

  /** Активен ли якорь предпросмотра: Ctrl зажат над облачком на паузе. */
  function hoverAnchorActive(): boolean {
    return ctrlHeld && !playing && hoveredNodeId !== null;
  }

  /** Скрыть мишень иконки-вложения и снять её привязку к мысли. */
  function hideHoverIcon(): void {
    hoverIcon.classList.add('hidden');
    delete hoverIcon.dataset['zoomThought'];
    delete hoverIcon.dataset['zoomAttachment'];
    hoverIcon.removeAttribute('src');
  }

  /** Скрыть якорь и вернуть холсту обычные жесты. */
  function hideHoverAnchor(): void {
    hoverAnchorNodeId = null;
    hoverAnchor.classList.add('hidden');
    hoverAnchor.classList.remove('timelapse-hover-anchor--active');
    hideHoverIcon();
  }

  /**
   * Мишень иконки-картинки внутри якоря (волна 24, требование cff7a443):
   * только детальное облачко (`cloudDetailFactor > 0.01`) с иконкой `image`,
   * подкреплённой вложением (`iconAttachmentId`) и реально отрисованной
   * (`iconRasterFor(node) !== null`), получает прозрачный позиционированный
   * `<img data-zoom-thought data-zoom-attachment>` поверх иконки. Остальные
   * случаи (мини-облачко, точки, иконка не вложение) мишени не имеют —
   * предпросмотр постоянного комментария остаётся как раньше.
   */
  function updateHoverIcon(node: TimelapseNode, anchorWidth: number, anchorHeight: number): boolean {
    const scaleNow = Math.max(viewScale, 1e-6);
    const w = node.cloudWidth * scaleNow;
    const h = node.cloudHeight * scaleNow;
    const attachmentId = node.iconAttachmentId ?? '';
    const drawable =
      cloudMode === 'clouds' &&
      node.iconKind === 'image' &&
      node.iconSrc !== '' &&
      attachmentId !== '' &&
      cloudDetailFactor(w) > 0.01 &&
      iconRasterFor(node) !== null;
    if (!drawable) {
      hideHoverIcon();
      return false;
    }
    const metrics = cloudFillMetrics(w, h);
    // Якорь расширяет облачко на одинаковый отступ со всех сторон: центр якоря
    // совпадает с центром облачка, иконка стоит в левой зоне по метрикам
    // наполнения (волна 25: iconCenterX, iconSize = 0.4h).
    const iconCenterX = metrics.iconCenterX;
    const left = anchorWidth / 2 + iconCenterX - metrics.iconSize / 2;
    const top = anchorHeight / 2 - metrics.iconSize / 2;
    hoverIcon.style.left = `${Math.round(left * 100) / 100}px`;
    hoverIcon.style.top = `${Math.round(top * 100) / 100}px`;
    hoverIcon.style.width = `${metrics.iconSize}px`;
    hoverIcon.style.height = `${metrics.iconSize}px`;
    if (hoverIcon.getAttribute('src') !== node.iconSrc) hoverIcon.src = node.iconSrc;
    hoverIcon.dataset['zoomThought'] = node.id;
    hoverIcon.dataset['zoomAttachment'] = attachmentId;
    hoverIcon.classList.remove('hidden');
    return true;
  }

  /**
   * Синхронизировать прозрачный DOM-якорь с облачком под курсором: пока Ctrl
   * зажат, якорь ловит наведение и даёт общему движку hover-preview.ts
   * открыть предпросмотр постоянного комментария мысли (как у облачка на
   * карте/в списках мыслей); без Ctrl он не перехватывает события холста.
   * Поверх иконки-вложения детального облачка лежит прозрачная `<img>`-мишень
   * (волна 24): наведение на неё уступает точку лупе `image-zoom.ts`.
   */
  function updateHoverAnchor(): void {
    if (destroyed || graph === null || !ready || !hoverAnchorActive()) {
      hideHoverAnchor();
      return;
    }
    const node = hoveredNodeId === null ? undefined : nodeById.get(hoveredNodeId);
    if (node === undefined || !node.visible) {
      hideHoverAnchor();
      return;
    }
    const x = node.x ?? Number.NaN;
    const y = node.y ?? Number.NaN;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      hideHoverAnchor();
      return;
    }
    if (hoverAnchorNodeId !== node.id) {
      hoverAnchorNodeId = node.id;
      markThoughtCommentPreview(hoverAnchor, node.id, node.title !== '' ? node.title : node.id);
    }
    const pt = graph.graph2ScreenCoords(x, y);
    const scale = Math.max(viewScale, 1e-6);
    let width: number;
    let height: number;
    if (cloudMode === 'points') {
      const r = pointRadius(node.degree, node.highlighted) + 4;
      width = r * 2;
      height = r * 2;
    } else {
      const hit = cloudHitSize(node.cloudWidth, node.cloudHeight, scale);
      width = hit.width * scale;
      height = hit.height * scale;
    }
    hoverAnchor.style.left = `${Math.round((pt.x - width / 2) * 100) / 100}px`;
    hoverAnchor.style.top = `${Math.round((pt.y - height / 2) * 100) / 100}px`;
    hoverAnchor.style.width = `${Math.round(width * 100) / 100}px`;
    hoverAnchor.style.height = `${Math.round(height * 100) / 100}px`;
    hoverAnchor.classList.remove('hidden');
    hoverAnchor.classList.add('timelapse-hover-anchor--active');
    updateHoverIcon(node, width, height);
  }

  /**
   * Куда адресовать синтетическое наведение при нажатии Ctrl над облачком:
   * мишень иконки, если курсор лежит на ней, иначе сам якорь облачка
   * (предпросмотр комментария).
   */
  function hoverAnchorPointerTarget(): HTMLElement {
    if (!hoverIcon.classList.contains('hidden')) {
      const rect = hoverIcon.getBoundingClientRect();
      if (
        lastMouse.x >= rect.left &&
        lastMouse.x <= rect.right &&
        lastMouse.y >= rect.top &&
        lastMouse.y <= rect.bottom
      ) {
        return hoverIcon;
      }
    }
    return hoverAnchor;
  }

  /** Различение одиночного и двойного клика по облачку (волна 10). */
  function handleNodeClick(node: TimelapseNode): void {
    if (playing || destroyed) return;
    const at = nowMs();
    if (clickTimer !== null && pendingClickId === node.id && at - lastClickAt <= NODE_DOUBLE_CLICK_MS) {
      clearTimeout(clickTimer);
      clickTimer = null;
      pendingClickId = null;
      lastClickAt = 0;
      callbacks.onThoughtDoubleClick(node.id);
      return;
    }
    if (clickTimer !== null) {
      clearTimeout(clickTimer);
      clickTimer = null;
      const previous = pendingClickId;
      pendingClickId = null;
      if (previous !== null) callbacks.onThoughtClick(previous);
    }
    pendingClickId = node.id;
    lastClickAt = at;
    clickTimer = setTimeout(() => {
      clickTimer = null;
      const id = pendingClickId;
      pendingClickId = null;
      lastClickAt = 0;
      if (id !== null && !destroyed) callbacks.onThoughtClick(id);
    }, NODE_DOUBLE_CLICK_MS);
  }

  /** Форма конца связи для стрелки/обрезки линии: облачко или техническая точка. */
  function linkEndpointShape(node: TimelapseNode, scale: number): ArrowEndpointShape {
    if (cloudMode === 'points') {
      return {
        halfWidth: 0,
        halfHeight: 0,
        radius: pointRadius(node.degree, node.highlighted || node.playbackNew) / scale,
      };
    }
    return { halfWidth: node.cloudWidth / 2, halfHeight: node.cloudHeight / 2, radius: 0 };
  }

  /**
   * Экранный масштаб стрелки: та же защита от нечисла/нуля, что у геометрии
   * (`arrowHeadGeometry`) и ширины облачка на экране.
   */
  function arrowScale(scaleNow: number): number {
    return Number.isFinite(scaleNow) && scaleNow > 1e-6 ? scaleNow : 1;
  }

  /**
   * Альфа стрелки связи на текущем масштабе (волна 18, ошибка 37f1b0c7):
   * минимум детальности облачков-концов по их экранным ширинам. Одна функция
   * `linkArrowAlpha` для обычных связей, подсветки `--warn` и экспорта
   * (канвас движка кладётся в кадр ролика как есть).
   */
  function arrowAlphaFor(link: TimelapseGraphLink, scaleNow: number): number {
    const scale = arrowScale(scaleNow);
    return linkArrowAlpha(link.sNode.cloudWidth * scale, link.tNode.cloudWidth * scale);
  }

  /**
   * Стрелка одной связи заданным цветом (волна 10; волна 12 — подсветка цветом
   * --warn; волна 18 — альфа по детальности концов: нулевая не рисуется вовсе).
   */
  function drawLinkArrow(
    link: TimelapseGraphLink,
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
    color: string,
    alpha: number,
  ): void {
    const scale = arrowScale(scaleNow);
    const s = link.sNode;
    const t = link.tNode;
    const sx = s.x ?? Number.NaN;
    const sy = s.y ?? Number.NaN;
    const tx = t.x ?? Number.NaN;
    const ty = t.y ?? Number.NaN;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(tx) || !Number.isFinite(ty)) {
      return;
    }
    if (!(alpha > LINK_ARROW_MIN_ALPHA)) return;
    const arrow = arrowHeadGeometry(
      sx,
      sy,
      tx,
      ty,
      linkEndpointShape(s, scale),
      linkEndpointShape(t, scale),
      scaleNow,
    );
    if (arrow === null) return;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.beginPath();
    ctx.moveTo(arrow.tipX, arrow.tipY);
    ctx.lineTo(arrow.leftX, arrow.leftY);
    ctx.lineTo(arrow.rightX, arrow.rightY);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
    arrowsDrawnLastFrame += 1;
  }

  /**
   * Стрелки направления связей (волна 10): от источника к цели, в обоих
   * режимах; волна 18 — альфа по детальности концов связи, на дальнем плане
   * стрелок нет.
   */
  function paintLinkArrows(ctx: CanvasRenderingContext2D, scaleNow: number): void {
    const now = demoNow();
    for (const link of links) {
      if (!link.visible) continue;
      if (isDemoActive(link.sNode, now) || isDemoActive(link.tNode, now)) continue;
      drawLinkArrow(link, ctx, scaleNow, link.color, arrowAlphaFor(link, scaleNow));
    }
  }

  // --- Синхронизация данных графа и кадра -----------------------------------

  const NODE_VISIBILITY = (node: TimelapseNode): boolean => node.visible;
  const LINK_VISIBILITY = (link: TimelapseGraphLink): boolean => {
    if (!link.visible) return false;
    const at = demoNow();
    return !isDemoActive(link.sNode, at) && !isDemoActive(link.tNode, at);
  };

  function makeNode(
    thought: IndexedThought,
    ci: number,
    next: TimelapseFrame,
    initial: boolean,
  ): TimelapseNode {
    const node: TimelapseNode = {
      id: thought.id,
      ci,
      visible: false,
      state: NODE_ABSENT,
      highlighted: false,
      playbackNew: false,
      demo: null,
      degree: 0,
      freshnessMs: 0,
      cloudWidth: CLOUD_BASE_WIDTH,
      cloudHeight: CLOUD_MIN_HEIGHT,
      bg: null,
      fg: null,
      title: '',
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      iconKind: 'default',
      iconText: '',
      iconSrc: '',
      iconAttachmentId: null,
      iconColor: null,
      textCache: { nameKey: '', nameText: '', nameWidth: 0, fillKey: '', fill: null },
    };
    const cached = detailsCache.get(thought.id);
    if (cached !== undefined) applyNodeDetails(node, cached);
    if (initial) {
      const state = next.nodeState[ci] ?? NODE_ABSENT;
      if (state !== NODE_ABSENT) {
        node.visible = true;
        node.state = state;
        const [x, y] = cloudInitialPosition(ci);
        node.x = x;
        node.y = y;
      }
    }
    return node;
  }

  /** Пустой узел-заглушка (ссылка индекса всегда указывает на существующую мысль). */
  function blankNode(): TimelapseNode {
    return {
      id: '',
      ci: -1,
      visible: false,
      state: NODE_ABSENT,
      highlighted: false,
      playbackNew: false,
      demo: null,
      degree: 0,
      freshnessMs: 0,
      cloudWidth: CLOUD_BASE_WIDTH,
      cloudHeight: CLOUD_MIN_HEIGHT,
      bg: null,
      fg: null,
      title: '',
      bold: false,
      italic: false,
      underline: false,
      strike: false,
      iconKind: 'default',
      iconText: '',
      iconSrc: '',
      iconAttachmentId: null,
      iconColor: null,
      textCache: { nameKey: '', nameText: '', nameWidth: 0, fillKey: '', fill: null },
    };
  }

  function makeLink(row: IndexedLink): TimelapseGraphLink {
    const sNode = nodes[row.source];
    const tNode = nodes[row.target];
    return {
      id: row.id,
      source: sNode?.id ?? '',
      target: tNode?.id ?? '',
      sNode: sNode ?? blankNode(),
      tNode: tNode ?? blankNode(),
      typeId: row.typeId,
      visible: false,
      state: LINK_ABSENT,
      highlighted: false,
      color: 'transparent',
      colorActive: 'transparent',
      colorInactive: 'transparent',
      width: 1,
      dashBase: null,
      styleKey: '',
      spring: 0,
    };
  }

  /**
   * Синхронизировать объекты узлов/связей со структурой индекса: полная
   * пересборка при смене набора (загрузка/отбор) или дозапись хвоста при живом
   * добавлении (укладка сохраняется). `true` — набор передан в движок заново.
   */
  function ensureStructure(next: TimelapseFrame): boolean {
    if (index === null) return false;
    const nCount = index.thoughts.length;
    const lCount = index.links.length;
    if (structureMode === 'reset' || nodes.length > nCount) {
      nodes = index.thoughts.map((thought, i) => makeNode(thought, i, next, true));
      links = index.links.map((row) => makeLink(row));
      nodeById = new Map();
      for (const node of nodes) nodeById.set(node.id, node);
      structureMode = 'none';
      return true;
    }
    let changed = false;
    if (nodes.length < nCount) {
      for (let i = nodes.length; i < nCount; i += 1) {
        const thought = index.thoughts[i]!;
        const node = makeNode(thought, i, next, false);
        nodes.push(node);
        nodeById.set(node.id, node);
      }
      changed = true;
    }
    if (links.length > lCount) {
      // Живое удаление связи (ревизия 6): узлы и укладку сохраняем, пересобираем
      // только список связей — без сброса позиций и «прыжка» облачков.
      links = index.links.map((row) => makeLink(row));
      changed = true;
    } else if (links.length < lCount) {
      for (let i = links.length; i < lCount; i += 1) links.push(makeLink(index.links[i]!));
      changed = true;
    }
    structureMode = 'none';
    return changed;
  }

  /**
   * Оценка интервала до следующего шага воспроизведения (следующего события
   * истории за текущей позицией), мс реального времени (волна 12). `null` —
   * следующего события нет; `0` — часы промахнут пустой промежуток и шаг
   * придёт на следующем же кадре.
   */
  function nextStepIntervalMs(): number | null {
    if (index === null || !(speedDaysPerSec > 0) || !Number.isFinite(speedDaysPerSec)) return null;
    let next: number | null = null;
    for (const eventMs of index.eventPeriods) {
      if (eventMs > positionMs) {
        next = eventMs;
        break;
      }
    }
    if (next === null) return null;
    const gapMs = next - positionMs;
    if (gapPlaybackSeconds(gapMs, speedDaysPerSec) > GAP_SKIP_SECONDS) return 0;
    return (gapMs / DAY_MS / speedDaysPerSec) * 1000;
  }

  /**
   * Обновить состояние/размеры узлов из кадра; `changed` — видимость
   * изменилась (перегрев), `spawned` — сколько мыслей появилось в этом кадре
   * (ревизия 8: по нему выбирается мягкий/полный подогрев).
   */
  function syncNodes(next: TimelapseFrame): { changed: boolean; spawned: number } {
    let structureChanged = false;
    const count = Math.min(nodes.length, next.nodeState.length);
    const spawned: number[] = [];
    // Первый проход: состояние, размеры и видимость ВСЕХ мыслей кадра — новая
    // мысль наследует скорость уже видимых соседей (ревизия 8).
    for (let i = 0; i < count; i += 1) {
      const node = nodes[i]!;
      const state = next.nodeState[i] ?? NODE_ABSENT;
      const visible = state !== NODE_ABSENT;
      const highlighted = (next.nodeHighlighted[i] ?? 0) !== 0;
      const degree = next.nodeDegree[i] ?? 0;
      const wasVisible = node.visible;
      node.state = state;
      node.highlighted = highlighted;
      node.degree = degree;
      node.freshnessMs = next.nodeFreshness[i] ?? 0;
      node.visible = visible;
      if (!visible && node.demo !== null) {
        node.demo = null;
        demoLandedCount += 1;
      }
      const size = cloudSize(degree, highlighted);
      node.cloudWidth = size.width;
      node.cloudHeight = size.height;
      if (visible && !wasVisible) {
        spawned.push(i);
        structureChanged = true;
      } else if (!visible && wasVisible) {
        structureChanged = true;
      }
    }
    // Второй проход: появление новой мысли в центре с детерминированным
    // джиттером (fd469055); при воспроизведении она мягко входит, наследуя
    // средневзвешенную скорость видимых связанных соседей (ревизия 8), —
    // соседи не обнуляются и не получают рывка.
    for (const i of spawned) {
      const node = nodes[i]!;
      const [x, y] = cloudSpawnPosition(i);
      node.x = x;
      node.y = y;
      if (playing) {
        const neighbors: Array<{ vx?: number; vy?: number; weight?: number }> = [];
        for (const link of links) {
          const other =
            link.sNode === node ? link.tNode : link.tNode === node ? link.sNode : null;
          if (other === null || other === node || !other.visible) continue;
          neighbors.push({ vx: other.vx, vy: other.vy, weight: Math.max(1, other.degree) });
        }
        const [vx, vy] = cloudSpawnVelocity(neighbors);
        node.vx = vx;
        node.vy = vy;
        playbackSpawnCount += 1;
      } else {
        node.vx = 0;
        node.vy = 0;
      }
    }
    // Демо-слой преддемонстрации (волна 12): новые мысли кадра — одна пачка
    // вокруг центра холста, одинаковые читабельные облачка в экранных px.
    // Позиция/скорость/размер узла и физика не меняются: мысль уже в графе.
    // Волна 24 (требование d32c34cd): при выключенном «Предварительном показе
    // новых мыслей» демо-слой и плавное перемещение не запускаются — мысль
    // сразу в месте вставки (узел графа), но подсветка новой мысли остаётся.
    if (playing && spawned.length > 0) {
      const at = nowMs();
      if (!previewNew) {
        landAllDemo();
        for (const i of spawned) {
          const node = nodes[i]!;
          node.demo = null;
          node.playbackNew = true;
        }
      } else {
        // Уточнение решения 19 (замечание заказчика): на демо-слое всегда только
        // ОДНА пачка — текущего шага воспроизведения. Следующий шаг никогда не
        // накладывается на неулетевшую пачку: предыдущая мгновенно приземляется
        // по своим готовым позициям графа, затем раскладывается новая (чистый
        // слой, без очередей и «дожидающихся» узлов).
        landAllDemo();
        const fallbackW = typeof window !== 'undefined' ? window.innerWidth : 1;
        const fallbackH = typeof window !== 'undefined' ? window.innerHeight : 1;
        const layout: DemoPackLayout = demoPackLayout(spawned.length, {
          width: viewWidth > 0 ? viewWidth : Math.max(1, fallbackW),
          height: viewHeight > 0 ? viewHeight : Math.max(1, fallbackH),
        });
        const stepMs = nextStepIntervalMs();
        const schedule = demoPackSchedule(stepMs, speedDaysPerSec);
        const holdMs = schedule.holdMs;
        const flightMs = schedule.flightMs;
        const showIcons = demoShowIcons(flightMs);
        demoBatchSeq += 1;
        demoShownCount += spawned.length;
        lastDemoHoldMs = holdMs;
        lastDemoShowIcons = showIcons;
        for (let k = 0; k < spawned.length; k += 1) {
          const node = nodes[spawned[k]!]!;
          const slot = layout.slots[k];
          node.playbackNew = true;
          node.demo =
            slot === undefined
              ? null
              : {
                  startAt: at,
                  holdMs,
                  flightMs,
                  slotX: slot.x,
                  slotY: slot.y,
                  width: layout.width,
                  height: layout.height,
                  showIcons,
                  batch: demoBatchSeq,
                };
        }
      }
    } else if (!playing && spawned.length > 0) {
      for (const i of spawned) nodes[i]!.demo = null;
    }
    return { changed: structureChanged, spawned: spawned.length };
  }

  /** Стиль линии связи: цвет/стиль/толщина как у рёбер карты (`canvas/links.ts`). */
  function linkStyleFor(row: IndexedLink): { color: string; width: number; dash: number[] | null } {
    const type = resolveLinkTypeVisual(store.state.linkTypes, row.typeId);
    const rawColor = row.color ?? type.color ?? tokens.linkDefault;
    const color = resolveCssColor(rawColor) ?? tokens.linkDefault;
    const styleName = row.style ?? type.style;
    const dash = styleName === 'dashed' ? [6, 4] : styleName === 'dotted' ? [2, 4] : null;
    const rawWidth = row.width ?? type.width;
    const width = typeof rawWidth === 'number' && Number.isFinite(rawWidth) && rawWidth > 0 ? rawWidth : 1;
    return { color, width, dash };
  }

  /** Обновить связи кадра: стиль из свойств, пружины из давности и веса. */
  function syncLinks(next: TimelapseFrame): boolean {
    if (index === null) return false;
    let structureChanged = false;
    const count = Math.min(links.length, next.linkState.length);
    for (let i = 0; i < count; i += 1) {
      const link = links[i]!;
      const row = index.links[i]!;
      const state = next.linkState[i] ?? LINK_ABSENT;
      const visible = state !== LINK_ABSENT;
      const highlighted = (next.linkHighlighted[i] ?? 0) !== 0;
      const wasVisible = link.visible;
      link.state = state;
      link.highlighted = highlighted;
      link.visible = visible;
      if (visible !== wasVisible) structureChanged = true;
      if (!visible) {
        link.spring = 0;
        continue;
      }
      const styleKey = `${row.typeId ?? ''}|${row.color ?? ''}|${row.style ?? ''}|${row.width ?? ''}`;
      if (link.styleKey !== styleKey) {
        link.styleKey = styleKey;
        const style = linkStyleFor(row);
        link.width = style.width;
        link.dashBase = style.dash;
        link.colorActive = rgbaString(style.color, LINK_ACTIVE_ALPHA);
        link.colorInactive = rgbaString(style.color, LINK_INACTIVE_ALPHA);
      }
      link.color = highlighted
        ? highlightLinkCss
        : state === LINK_ACTIVE
          ? link.colorActive
          : link.colorInactive;
      const source = link.sNode;
      const target = link.tNode;
      link.spring =
        source.ci >= 0 && target.ci >= 0
          ? cloudSpringStrength(
              source.freshnessMs,
              target.freshnessMs,
              positionMs,
              source.degree,
              target.degree,
            )
          : 0;
    }
    return structureChanged;
  }

  /**
   * Экранная толщина линии «по свойствам связи» до капа облачками (волна 25):
   * `W × clamp(scale / max(lastFitZoom, 1e-6), 1, 3)`, не ниже 1 px; `W` —
   * `link.width > 0 ? link.width : 1`. Явный `scale` — для probe и подсветки.
   */
  function linkWidthPxAt(link: TimelapseGraphLink, scale: number): number {
    const base = link.width > 0 ? link.width : 1;
    const factor = Math.max(1, Math.min(3, scale / Math.max(lastFitZoom, 1e-6)));
    return Math.max(1, base * factor);
  }

  /**
   * Итоговая экранная толщина линии (волна 25): не толще половины высоты
   * меньшего облачка на концах (`linkScreenWidthPx`), минимум 1 px; в режиме
   * точек облачков нет — кап не применяется (`T = B`).
   */
  function linkScreenWidthFor(link: TimelapseGraphLink, scale: number): number {
    const base = linkWidthPxAt(link, scale);
    if (cloudMode === 'points') return base;
    const s = link.sNode;
    const t = link.tNode;
    return linkScreenWidthPx(base, s.cloudHeight * scale, t.cloudHeight * scale);
  }

  /** Штрих линии в графовых единицах: постоянен на экране (делится на масштаб). */
  function linkLineDash(link: TimelapseGraphLink): number[] | null {
    if (link.dashBase === null) return null;
    const k = Math.max(viewScale, 1e-6);
    return link.dashBase.map((segment) => segment / k);
  }

  /**
   * Вписать в кадр видимые облачка по фактическому bbox их позиций (ревизия
   * 24.12.2026, ошибка 24bd993c): центр рамки — центр bbox с половинками
   * облачков, масштаб — `fitViewFor` (не меньше `MIN_FIT_SPAN`, не больше
   * `FIT_ZOOM_MAX`); `duration` — плавный дот (при воспроизведении
   * `FIT_DOT_MS`).
   */
  /** Целевой вид вписывания по текущим видимым мыслям (ревизия 8). */
  function computeFitView(): FitView | null {
    if (graph === null || !ready || frame === null) return null;
    if (!(viewWidth > 0) || !(viewHeight > 0)) return null;
    const centers: number[] = [];
    let maxWidth = 0;
    let maxHeight = 0;
    for (const node of nodes) {
      if (!node.visible) continue;
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      centers.push(x, y);
      if (node.cloudWidth > maxWidth) maxWidth = node.cloudWidth;
      if (node.cloudHeight > maxHeight) maxHeight = node.cloudHeight;
    }
    const centerBounds = visibleBounds(centers, () => true);
    if (centerBounds === null) return null;
    const bounds: VisibleBounds = {
      minX: centerBounds.minX - maxWidth / 2,
      maxX: centerBounds.maxX + maxWidth / 2,
      minY: centerBounds.minY - maxHeight / 2,
      maxY: centerBounds.maxY + maxHeight / 2,
      count: centerBounds.count,
    };
    return fitViewFor(bounds, {
      width: viewWidth,
      height: viewHeight,
      minZoom: TIMELAPSE_MIN_ZOOM,
      maxZoom: FIT_ZOOM_MAX,
    });
  }

  /** Вписать сеть: готовая цель дота или расчёт по текущим мыслям. */
  function fitNetwork(duration = 0, view: FitView | null = null): void {
    if (graph === null || !ready || frame === null) return;
    const target = view ?? computeFitView();
    if (target === null) return;
    lastFitZoom = target.zoom;
    if (duration > 0) {
      // Плавный дот камеры (ревизия 8) ведём сами, а не твинами force-graph
      // (волна 12, ff013396): активный дот отменяется, когда начинается
      // ведение за демо-пачкой, и твин не спорит с ним (ошибка приёмки:
      // первый дот воспроизведения блокировал ведение на первом же шаге).
      const center = graph.centerAt();
      const zoom = graph.zoom();
      cameraRetargetCount += 1;
      fitAnim = {
        from: { cx: center.x, cy: center.y, zoom },
        to: target,
        startedAt: nowMs(),
        durationMs: duration,
      };
      return;
    }
    fitAnim = null;
    graph.centerAt(target.cx, target.cy, 0);
    graph.zoom(target.zoom, 0);
  }

  /** Шаг идущего плавного дота камеры (Quadratic.Out, как у прежних твинов). */
  function stepFitAnimation(now: number): void {
    if (fitAnim === null || graph === null || !ready) return;
    const progress = fitAnim.durationMs > 0 ? (now - fitAnim.startedAt) / fitAnim.durationMs : 1;
    if (!(progress < 1)) {
      const target = fitAnim.to;
      fitAnim = null;
      graph.centerAt(target.cx, target.cy, 0);
      graph.zoom(target.zoom, 0);
      return;
    }
    const p = Math.max(0, progress);
    const eased = 1 - (1 - p) * (1 - p);
    graph.centerAt(
      fitAnim.from.cx + (fitAnim.to.cx - fitAnim.from.cx) * eased,
      fitAnim.from.cy + (fitAnim.to.cy - fitAnim.from.cy) * eased,
      0,
    );
    graph.zoom(fitAnim.from.zoom + (fitAnim.to.zoom - fitAnim.from.zoom) * eased, 0);
  }

  /**
   * Вести камеру за демо-пачкой (волна 12, замечание заказчика, ff013396):
   * мысли пачки уже `visible` и раскладываются физикой по своим мировым
   * `node.x/node.y` (их включает `computeFitView`), а дот с целью, снятой в
   * момент показа, устаревает, пока пачка расходится. Поэтому пока демо-слой
   * активен, камера каждый кадр примеряет целевой вид по фактическому bbox и
   * сразу применяет его (`fitNetwork(0, nextView)`) при заметном расхождении —
   * без перезапуска поверх идущего дота: идущий дот отменяется, чтобы твин не
   * спорил с ведением. Отдаление (bbox расширился) — сразу, чтобы мысли не
   * вышли за кадр; приближение (укладка сжалась) — плавно и только на показе
   * пачки: на перелёте кадр остаётся не уже bbox, и мысли летят внутри видимой
   * области. К началу перелёта кадр вписан.
   */
  function followDemoCamera(dtMs = 0): void {
    if (graph === null || !ready || frame === null || !playing) return;
    if (!hasActiveDemo()) return;
    // Демо-пачка важнее идущего плавного дота (волна 12, ff013396): отменяем
    // его и ведём кадр сами — мысли пачки не должны уйти за край, пока
    // камера ещё едет к прежней цели (первый дот воспроизведения и т. п.).
    if (fitAnim !== null || fitDot.untilMs > nowMs() || fitDot.pending) {
      fitAnim = null;
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
    }
    const target = computeFitView();
    if (target === null) return;
    const center = graph.centerAt();
    const zoom = graph.zoom();
    if (!Number.isFinite(center.x) || !Number.isFinite(center.y) || !(zoom > 0)) return;
    const current: CameraViewState = { cx: center.x, cy: center.y, zoom };
    const nextZoom = fitTrackZoom(zoom, target.zoom, {
      allowZoomIn: demoInHold(nowMs()),
      dtMs,
    });
    const nextView: FitView = { cx: target.cx, cy: target.cy, zoom: nextZoom };
    if (!fitTrackNeeded(current, nextView)) return;
    cameraFollowCount += 1;
    fitNetwork(0, nextView);
  }

  /** Сколько видимых мыслей кадра сейчас в поле зрения (для политики камеры). */
  function countNodesInView(): number {
    if (graph === null || !ready) return frame?.visibleNodeCount ?? 0;
    if (!(viewWidth > 0) || !(viewHeight > 0)) return frame?.visibleNodeCount ?? 0;
    let count = 0;
    for (const node of nodes) {
      if (!node.visible) continue;
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const pt = graph.graph2ScreenCoords(x, y);
      if (pointInView(pt.x, pt.y, viewWidth, viewHeight, 0)) count += 1;
    }
    return count;
  }

  function applyFrame(
    next: TimelapseFrame,
    opts: {
      cameraEvent: 'play-frame' | 'manual-jump' | 'filter-change' | 'pause' | 'live-update';
      fit?: boolean;
    },
  ): void {
    if (graph === null || index === null) return;
    hideLinkLabel();
    const previousPositionMs = frame === null ? null : frame.positionMs;
    frame = next;
    positionMs = next.positionMs;
    if (previousPositionMs !== null && previousPositionMs !== next.positionMs) {
      // Смена периода воспроизведения/ручной переход (волна 12): подсветка
      // периода у новых мыслей прошлого периода гаснет; мысли нового периода
      // получат её при появлении в кадре. Мысль ещё в демо-слое/перетекании
      // сохраняет подсветку до входа в схему — период сменится после посадки.
      for (const node of nodes) {
        if (node.demo === null) node.playbackNew = false;
      }
    }
    const visible = next.visibleNodeCount;
    const mode: TimelapseCloudMode =
      visible === 0 ? 'none' : visible <= CLOUD_BUDGET ? 'clouds' : 'points';
    if (mode !== cloudMode) {
      cloudMode = mode;
      if (mode !== 'clouds') {
        hoveredNodeId = null;
        if (mode === 'none') hoveredLinkId = null;
        refreshHoverHighlight();
      }
    }
    const dataChanged = ensureStructure(next);
    if (dataChanged) graph.graphData({ nodes, links });
    const { changed: nodesChanged, spawned: spawnedCount } = syncNodes(next);
    const linksChanged = syncLinks(next);
    const contentChanged = dataChanged || nodesChanged || linksChanged;
    if (contentChanged) {
      // Мягкий подогрев воспроизведения (ревизия 8, ошибка 24bd993c): силы
      // получают долю PLAYBACK_SOFT_ALPHA, только если в кадре неизменное
      // большинство; полный alpha=1 — на паузе или когда новых не меньше половины.
      forceAlphaScale = playbackReheatScale(playing, next.visibleNodeCount, spawnedCount);
      cancelForceSettle();
      refreshPhysicsForces();
    }
    if (!dataChanged && (nodesChanged || linksChanged)) {
      graph.d3ReheatSimulation();
      if (forceAlphaScale < 1) reheatSoftCount += 1;
      else reheatFullCount += 1;
    }


    let fit = opts.fit === true;
    if (!fit) {
      const action = cameraActionFor({
        kind: opts.cameraEvent,
        playing,
        visibleNodeCount: next.visibleNodeCount,
        nodesInViewCount: countNodesInView(),
        contentChanged,
      });
      fit = action === 'fit';
    }
    if (fit) {
      // Демо-пачка (волна 12, замечание заказчика, ff013396): вписывание ведёт
      // `followDemoCamera` на каждом кадре — дот с целью на момент показа
      // устарел бы, пока физика разводит пачку по схеме; твин не стартуем и
      // отложенный дот не копим, чтобы он не спорил с ведением.
      if (hasActiveDemo()) {
        pendingFitView = null;
        if (fitDot.pending) fitDot = { untilMs: fitDot.untilMs, pending: false };
        followDemoCamera();
      } else {
        // Однократное наведение: один плавный дот за раз (ревизия 8).
        const request = fitDotRequest(fitDot, nowMs(), playing, FIT_DOT_MS);
        fitDot = request.state;
        if (request.decision === 'start') {
          pendingFitView = null;
          fitNetwork(FIT_DOT_MS);
        } else if (request.decision === 'immediate') {
          pendingFitView = null;
          fitNetwork(0);
        } else if (request.decision === 'queue') {
          // Цель снимаем в момент события: отложенный дот не должен целиться
          // в другую раскладку после того, как физика сдвинет мысли.
          pendingFitView = computeFitView() ?? pendingFitView;
        }
      }
    }

    scheduleDetails();
    requestRedraw();
    emitFrame();
  }

  /** Пересчитать кадр по текущей позиции и применить. */
  function recomputeFrame(
    cameraEvent: 'play-frame' | 'manual-jump' | 'filter-change' | 'pause' | 'live-update',
    opts: { fit?: boolean } = {},
  ): void {
    if (index === null) return;
    // На «сегодня» (живой срез) актуальность/корзина применяются сразу —
    // правки редактора видны на схеме немедленно (ревизия 6); в прошлом
    // действует граница периода (решение 4). Период с границей «по» в
    // прошлом (задача 8c67e1ef) живой срез на конце диапазона не включает.
    const next = frameAt(index, positionMs, {
      liveSnapshot: range !== null && isAtToday(positionMs, range) && liveEnd,
    });
    applyFrame(next, { cameraEvent, fit: opts.fit });
  }

  // --- Жесты, наведение, подпись связи --------------------------------------

  /** Жесты только на паузе (eaea1293): драг, зум/пан указателем, hover. */
  function syncGestures(): void {
    if (graph === null || !ready) return;
    graph.enableNodeDrag(!playing);
    graph.enableZoomInteraction(() => !playing);
    graph.enablePanInteraction(() => !playing);
    graph.enablePointerInteraction(!playing);
  }

  function handleLinkHover(link: TimelapseGraphLink | null): void {
    const nextId = link === null || playing ? null : link.id;
    let changed = false;
    if (nextId !== null && hoveredNodeId !== null) {
      hoveredNodeId = null;
      updateHoverAnchor();
      changed = true;
    }
    if (nextId !== hoveredLinkId) {
      hoveredLinkId = nextId;
      changed = true;
    }
    if (changed) {
      refreshHoverHighlight();
      requestRedraw();
    }
    if (link === null || playing) {
      hideLinkLabel();
      return;
    }
    // Связь без типа (`typeId === null` — структурная/нетипизированная):
    // никакой подписи, корневой тип связи не подставляется (ревизия 3).
    const label = linkTypeLabel(link.typeId, store.state.linkTypes);
    if (label === null) {
      hideLinkLabel();
      return;
    }
    showLinkLabel(label);
  }

  /**
   * Драг (ревизия 5, 24.12.2026) — ШТАТНАЯ ВОЛНОВАЯ СИМУЛЯЦИЯ d3-force без
   * lerp-вмешательства и без глобального разогрева. Внутренний драг force-graph
   * сам держит тики (alphaTarget 0.3 + resetCountdown): возмущение от таскаемой
   * мысли расходится по связям волной — 1-й уровень подтягивается быстро, его
   * связи тянут 2-й уровень (медленнее), третий — ещё медленнее; заряд
   * (`cloudChargeStrength`, тяжелее — сильнее) разводит соседей, не давая им
   * слипнуться пачкой. На драге лёгкий буст пружин ×2 (`cloudDragLinkStrength`)
   * ТОЛЬКО у связей перетаскиваемой мысли (`draggedNodeId`): волна входит через
   * её пружины, остальные остаются базовыми и затухают по уровням; затухание
   * скоростей 0.15; заряд базовый; `d3ReheatSimulation()` не зовётся (alpha=1
   * взрывал сеть — ревизия 2).
   *
   * `d3AlphaMin(0)` на драге: остывшая симуляция уже ниже порога alphaMin, а
   * встроенный drag force-graph (`resetCountdown`) alpha не поднимает —
   * без этой разблокировки первый же тик снова останавливал движок и
   * соседи не получали волны (ревизия 5). Конец драга возвращает порог.
   * Драг доступен только на паузе: здесь же снимается дозирование alpha
   * воспроизведения (`forceAlphaScale = 1`), волна идёт полной alpha
   * (ревизия 8).
   */
  function applyDragBoost(node: TimelapseNode): void {
    if (graph === null) return;
    draggedNodeId = node.id;
    if (dragBoost) return;
    dragBoost = true;
    cancelForceSettle();
    forceAlphaScale = 1;
    graph.d3AlphaMin(0);
    graph.d3VelocityDecay(DRAG_VELOCITY_DECAY);
    linkForceRef?.strength(dragSpringStrength);
  }

  /**
   * Конец драга/остановка: вернуть штатные силы и затухание (alphaTarget
   * обнуляет сам force-graph в конце драга); отсечка внеэкранных облачков
   * снова работает. Дозирование alpha не сбрасывается здесь: коэффициент
   * меняется только в точках перегрева (ревизия 8) — иначе остаточная alpha
   * после паузы получала бы полный импульс alpha=1.
   */
  function restoreDragBoost(): void {
    if (!dragBoost && draggedNodeId === null) return;
    dragBoost = false;
    draggedNodeId = null;
    if (graph === null) return;
    graph.d3AlphaMin(TIMELAPSE_ALPHA_MIN);
    graph.d3VelocityDecay(TIMELAPSE_VELOCITY_DECAY);
    linkForceRef?.strength((link) => link.spring);
  }

  /**
   * Сила пружины связи с учётом драга: ×2 (`cloudDragLinkStrength`) только у
   * связей перетаскиваемой мысли, остальные — базовая (волна затухает по
   * уровням); без драга — базовая пружина.
   */
  function dragSpringStrength(link: TimelapseGraphLink): number {
    const dragged = draggedNodeId;
    const incident =
      dragged !== null && (link.sNode.id === dragged || link.tNode.id === dragged);
    return dragBoost && incident ? cloudDragLinkStrength(link.spring) : link.spring;
  }

  /**
   * Пересчитать кэш сил d3-force по текущим размерам/видимости/пружинам.
   * d3-force вычисляет strength/distance один раз в `initialize()` (вызов
   * `nodes()`/`links()` из `graphData`), а движок обновляет `visible`,
   * `cloudWidth`/`cloudHeight` и `spring` уже после `graphData` — без
   * пересчёта новые мысли остаются с нулевым зарядом и нулевыми пружинами
   * (слипались в кучу после перехода на «сегодня», ревизия 5). Сеттеры
   * `.strength()`/`.distance()` пересчитывают кэш без разогрева симуляции.
   */
  function refreshPhysicsForces(): void {
    chargeForceRef?.strength((node) =>
      cloudChargeStrength(node.cloudWidth, node.visible, node.degree),
    );
    linkForceRef?.distance((link) => cloudLinkDistance(link.sNode.cloudWidth, link.tNode.cloudWidth));
    linkForceRef?.strength(dragSpringStrength);
  }

  // --- Замеры и диагностика -------------------------------------------------

  /**
   * Метрики наполнения облачка узла (волна 25): делегирует `fillMetricsForNode`
   * с шрифтом темы и общим кэшем замеров движка; `fallback` — контекст
   * отрисовки/экспорта на случай недоступного offscreen-канваса.
   */
  function fillMetricsFor(
    node: TimelapseNode,
    w: number,
    h: number,
    fallback?: CanvasRenderingContext2D | null,
  ): CloudFillMetrics {
    return fillMetricsForNode(node, w, h, tokens.fontFamily, measureTextCache, fallback);
  }

  /** Облачка для композитора ролика: геометрия/цвета/иконка/имя (задача de752e56). */
  function buildExportClouds(): ExportCloudSnapshot[] {
    const clouds: ExportCloudSnapshot[] = [];
    if (graph === null || !ready || cloudMode !== 'clouds') {
      exportNameLayoutState = null;
      return clouds;
    }
    const measurer = measureContext();
    const width = viewWidth > 0 ? viewWidth : root.clientWidth;
    const height = viewHeight > 0 ? viewHeight : root.clientHeight;
    const at = demoNow();
    // Волна 16, ревизия 12: раскладка имён ролика — та же стабилизация
    // `stabilizeCloudNameLayout`, что на экране, по предыдущему кадру ролика:
    // `hovered=false` (курсора в ролике нет), настройки и признак отбора — как
    // на экране, первый кадр записи — точная раскладка; порог — экранный CSS
    // px, поэтому имена появляются в те же моменты при любом качестве записи.
    const exportCandidates: CloudNameCandidate[] = [];
    const exportNameWidths = new Map<string, number>();
    if (measurer !== null) {
      for (const node of nodes) {
        if (!node.visible) continue;
        if (isDemoActive(node, at)) continue;
        const x = node.x ?? Number.NaN;
        const y = node.y ?? Number.NaN;
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const pt = graph.graph2ScreenCoords(x, y);
        const screenWidth = node.cloudWidth * viewScale;
        const screenHeight = node.cloudHeight * viewScale;
        const name = measureCloudName(measurer, node);
        exportNameWidths.set(node.id, name.width);
        exportCandidates.push({
          id: node.id,
          degree: node.degree,
          screenX: pt.x,
          screenY: pt.y,
          screenWidth,
          screenHeight,
          detail: cloudDetailFactor(screenWidth),
          inactive: node.state !== NODE_ACTIVE,
          hovered: false,
          open: currentThoughtId === node.id,
          inView: cloudSilhouetteInView(pt.x, pt.y, screenWidth, screenHeight, width, height),
          hasTitle: node.title !== '',
          nameWidth: name.width,
        });
      }
    }
    const exportNameLayout = stabilizeCloudNameLayout({
      candidates: exportCandidates,
      minNameWidthPx,
      selectionActive,
      cloudMode: 'clouds',
      nameHeight: CLOUD_NAME_HEIGHT_PX,
      gapPx: CLOUD_NAME_GAP_PX,
      previous: exportNameLayoutState,
      marginPx: CLOUD_NAME_LAYOUT_MARGIN_PX,
    });
    exportNameLayoutState = exportNameLayout;
    for (const node of nodes) {
      if (!node.visible) continue;
      if (isDemoActive(node, at)) continue;
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      const pt = graph.graph2ScreenCoords(x, y);
      if (
        pt.x < -EXPORT_OFFSCREEN_MARGIN ||
        pt.y < -EXPORT_OFFSCREEN_MARGIN ||
        pt.x > width + EXPORT_OFFSCREEN_MARGIN ||
        pt.y > height + EXPORT_OFFSCREEN_MARGIN
      ) {
        continue;
      }
      const w = node.cloudWidth * viewScale;
      const h = node.cloudHeight * viewScale;
      if (!(w > 1) || !(h > 1)) continue;
      const detail = cloudDetailFactor(w);
      const inactive = node.state !== NODE_ACTIVE;
      const normal = detail >= 0.5;
      const lit = node.highlighted || node.playbackNew;
      const fg = node.fg ?? tokens.text;
      const bg = node.bg ?? tokens.surface2;
      // Силуэт-пилюля панели закреплённых мыслей (ревизия 3, 7a6e7cdd):
      // скругление = половина высоты, рамка --border-strong.
      const radius = cloudCornerRadius(node.cloudHeight) * viewScale;
      let icon: ExportIconSnapshot | null = null;
      let title: ExportTitleSnapshot;
      if (normal) {
        // Волна 25: наполнение облачка ролика — те же метрики, что на холсте
        // (`fillMetricsFor`: зона иконки ¼, кегль по влезанию 12..64, паддинги
        // пропорциональны высоте, строки — перенос из метрик).
        const metrics = fillMetricsFor(node, w, h, measurer);
        const fontPx = metrics.fontPx;
        const lineHeight = metrics.lineHeight;
        const iconSize = metrics.iconSize;
        const iconX = metrics.iconLeft;
        const iconY = (h - iconSize) / 2;
        if (node.iconKind === 'emoji' && node.iconText !== '') {
          icon = {
            kind: 'text',
            x: iconX,
            y: iconY,
            width: iconSize,
            height: iconSize,
            text: node.iconText,
            src: '',
            markup: '',
            fontSize: iconSize,
            fontFamily: EMOJI_FONT,
          };
        } else {
          const src = iconSourceFor(node)?.src ?? '';
          if (src !== '') {
            icon = {
              kind: 'image',
              x: iconX,
              y: iconY,
              width: iconSize,
              height: iconSize,
              text: '',
              src,
              markup: '',
              fontSize: iconSize,
              fontFamily: '',
            };
          }
        }
        const textLeft = w / 2 + metrics.textLeft;
        const maxTextWidth = metrics.maxTextWidth;
        // Волна 25: строки уже подобраны `fillMetricsFor` тем же переносом
        // `wrapTitleLines`; блок центрируется по вертикали (как на холсте).
        const lineCount = Math.max(1, metrics.lines.length);
        const blockHeight = lineCount * lineHeight;
        title = {
          x: textLeft,
          y: Math.max(1, Math.round((h - blockHeight) / 2)),
          width: Math.max(1, Math.round(maxTextWidth)),
          height: blockHeight,
          text: node.title,
          fontFamily: tokens.fontFamily,
          fontSize: fontPx,
          fontWeight: node.bold ? '600' : '400',
          fontStyle: node.italic ? 'italic' : 'normal',
          lineHeight,
          underline: node.underline,
          strike: node.strike,
        };
      } else {
        // Волна 16: надпись сверху/снизу мини-облачка в ролике — результат той
        // же раскладки `layoutCloudNames` (`hovered=false`), настройки — не
        // константы; не показанная надпись не попадает в снимок композитора.
        const entry = exportNameLayout.get(node.id);
        const shownName = entry !== undefined && entry.placement !== 'none';
        const fontSize = CLOUD_NAME_FONT_PX;
        const lineHeight = CLOUD_NAME_HEIGHT_PX;
        const nameWidth = exportNameWidths.get(node.id) ?? 0;
        const textWidth = shownName ? Math.max(1, Math.round(nameWidth)) : 1;
        const textName = shownName ? node.textCache.nameText : '';
        title = {
          x: Math.round((w - textWidth) / 2),
          y:
            entry?.placement === 'below'
              ? h + CLOUD_NAME_GAP_PX
              : -(lineHeight + CLOUD_NAME_GAP_PX),
          width: textWidth,
          height: lineHeight,
          text: textName,
          fontFamily: tokens.fontFamily,
          fontSize,
          fontWeight: '400',
          fontStyle: 'normal',
          lineHeight,
          underline: false,
          strike: false,
        };
      }
      clouds.push({
        thoughtId: node.id,
        cx: pt.x,
        cy: pt.y,
        width: w,
        height: h,
        background: bg,
        borderColor: lit ? highlightFrameCss : tokens.borderStrong,
        borderWidth: lit ? HIGHLIGHT_BORDER_WIDTH + HIGHLIGHT_BORDER_DETAIL_EXTRA * detail : 1,
        borderRadius: radius,
        opacity: inactive ? CLOUD_INACTIVE_ALPHA : 1,
        color: normal ? fg : lit ? highlightFrameCss : tokens.text,
        boxShadow: '',
        icon,
        title,
      });
    }
    return clouds;
  }

  /** Снимок состояния движка для стенда (только чтение). */
  function probe(): TimelapseProbeSnapshot | null {
    if (destroyed || graph === null || !ready) return null;
    // Снимок согласован с последним нарисованным кадром: координаты, масштаб
    // и время демо-слоя — те же, по которым считалась раскладка имён кадра;
    // так probe() между кадрами (transform камеры уже сдвинут, а кадр ещё не
    // нарисован) не смешивает новую геометрию со старой раскладкой.
    const demoAt = frameNow > 0 ? frameNow : nowMs();
    const frameGeometry =
      frameScale > 0
        ? { originX: frameOriginX, originY: frameOriginY, scale: frameScale }
        : undefined;
    const visibleNodes: TimelapseProbeNode[] = [];
    for (const node of nodes) {
      if (!node.visible) continue;
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      let screenX: number;
      let screenY: number;
      let width: number;
      let height: number;
      if (frameGeometry !== undefined) {
        screenX = x * frameGeometry.scale + frameGeometry.originX;
        screenY = y * frameGeometry.scale + frameGeometry.originY;
        width = node.cloudWidth * frameGeometry.scale;
        height = node.cloudHeight * frameGeometry.scale;
      } else {
        const pt = graph.graph2ScreenCoords(x, y);
        screenX = pt.x;
        screenY = pt.y;
        width = node.cloudWidth * viewScale;
        height = node.cloudHeight * viewScale;
      }
      const fill = fillMetricsFor(node, width, height);
      const inactive = node.state !== NODE_ACTIVE;
      // Волна 16: диагностика имени — результат той же раскладки кадра
      // (`nameLayoutLastFrame`, чистая `layoutCloudNames`), что рисует экран и
      // экспорт; `probe()` не пересчитывает правила заново. Демо-мысль — по её
      // экранной геометрии (`demoVisualAt`).
      const visual =
        node.demo !== null ? demoVisualAt(node, demoAt, frameGeometry) : null;
      const inView =
        visual !== null
          ? cloudSilhouetteInView(
              visual.screenX,
              visual.screenY,
              visual.width,
              visual.height,
              viewWidth,
              viewHeight,
            )
          : cloudSilhouetteInView(screenX, screenY, width, height, viewWidth, viewHeight);
      const nameEntry = nameLayoutLastFrame.get(node.id);
      const nameShown = nameEntry?.shown === true;
      const namePlacement: CloudNamePlacement = nameEntry?.placement ?? 'none';
      const nameSuppressReason: CloudNameSuppressReason | null = nameEntry?.reason ?? null;
      visibleNodes.push({
        id: node.id,
        title: node.title,
        x,
        y,
        screenX,
        screenY,
        width,
        height,
        degree: node.degree,
        highlighted: node.highlighted,
        detail: Math.round(cloudDetailFactor(width) * 100) / 100,
        iconKind: node.iconKind,
        iconDrawn:
          node.iconKind === 'emoji' ? node.iconText !== '' : iconRasterFor(node) !== null,
        fontPx: fill.fontPx,
        iconPx: fill.iconSize,
        maxTextLines: fill.maxLines,
        fontTruncated: fill.truncated,
        fillDrawn: cloudMode === 'clouds' && cloudDetailFactor(width) > 0.01,
        playbackNew: node.playbackNew,
        inView,
        state: inactive ? 'inactive' : 'active',
        nameShown,
        namePlacement,
        nameSuppressReason,
      });
    }
    const demoNodes: TimelapseProbeDemoNode[] = [];
    const probeScale = frameScale > 0 ? frameScale : viewScale;
    const probeLinks: TimelapseProbeLink[] = [];
    for (const link of links) {
      const s = link.sNode;
      const t = link.tNode;
      if (!link.visible || !s.visible || !t.visible) continue;
      const baseWidthPx = linkWidthPxAt(link, probeScale);
      if (cloudMode === 'points') {
        probeLinks.push({
          id: link.id,
          source: s.id,
          target: t.id,
          widthPx: baseWidthPx,
          baseWidthPx,
          capPx: null,
        });
      } else {
        const capPx = Math.min(s.cloudHeight * probeScale, t.cloudHeight * probeScale) / 2;
        probeLinks.push({
          id: link.id,
          source: s.id,
          target: t.id,
          widthPx: linkScreenWidthFor(link, probeScale),
          baseWidthPx,
          capPx,
        });
      }
    }
    let demoHoldCount = 0;
    let demoFlowCount = 0;
    for (const node of nodes) {
      if (!node.visible || node.demo === null) continue;
      const visual = demoVisualAt(node, demoAt, frameGeometry);
      if (visual === null) continue;
      if (visual.phase === 'hold') demoHoldCount += 1;
      else demoFlowCount += 1;
      demoNodes.push({
        id: node.id,
        title: node.title,
        batch: node.demo.batch,
        phase: visual.phase,
        screenX: Math.round(visual.screenX * 100) / 100,
        screenY: Math.round(visual.screenY * 100) / 100,
        width: Math.round(visual.width * 100) / 100,
        height: Math.round(visual.height * 100) / 100,
        highlighted: true,
        showIcons: node.demo.showIcons,
        iconDrawn: node.iconKind === 'emoji' ? node.iconText !== '' : iconRasterFor(node) !== null,
        elapsedMs: Math.round((demoAt - node.demo.startAt) * 10) / 10,
        holdMs: node.demo.holdMs,
        flightMs: node.demo.flightMs,
      });
    }
    let rastersReady = 0;
    let rastersFailed = 0;
    let rastersPending = 0;
    for (const slot of rasters.values()) {
      if (slot.failed) rastersFailed += 1;
      else if (slot.ready) rastersReady += 1;
      else rastersPending += 1;
    }
    return {
      engine: 'force-graph',
      ready,
      playing,
      cloudMode,
      zoom: Math.round(graph.zoom() * 1000) / 1000,
      fitZoom: Math.round(lastFitZoom * 1000) / 1000,
      positionMs,
      visibleNodes: frame?.visibleNodeCount ?? 0,
      visibleLinks: frame?.visibleLinkCount ?? 0,
      framesRendered,
      dragBoost,
      drawnNodes: drawnNodesLastFrame,
      nodesInView: nodesInViewLastFrame,
      minNameWidthPx,
      maxNameWidthPx,
      selectionActive,
      namesDrawn: namesDrawnLastFrame,
      hoveredNodeId,
      previewNew,
      arrowsDrawn: arrowsDrawnLastFrame,
      icons: {
        total: rasters.size,
        ready: rastersReady,
        failed: rastersFailed,
        pending: rastersPending,
        defaultSrcReady: typeof defaultIconSrc === 'string' && defaultIconSrc !== '',
      },
      counters: {
        reheatFull: reheatFullCount,
        reheatSoft: reheatSoftCount,
        cameraRetargets: cameraRetargetCount,
        cameraFollows: cameraFollowCount,
        playbackSpawns: playbackSpawnCount,
      },
      highlight: (() => {
        const hl = collectHoverHighlight();
        return {
          pending: hoverHighlight.pending,
          active: hoverHighlight.active,
          linkIds: hl.links.map((link) => link.id),
          nodeIds: [...hl.nodes].map((node) => node.id),
          externalIds: externalHover === null ? null : [...externalHover],
        };
      })(),
      demo: {
        active: demoHoldCount + demoFlowCount,
        hold: demoHoldCount,
        flow: demoFlowCount,
        lastHoldMs: lastDemoHoldMs,
        lastShowIcons: lastDemoShowIcons,
        batches: demoBatchSeq,
        shown: demoShownCount,
        landed: demoLandedCount,
        nodes: demoNodes,
      },
      nodes: visibleNodes,
      links: probeLinks,
    };
  }

  // --- Демо-слой преддемонстрации новых мыслей (волна 12) -------------------

  /** Время кадра для фаз демо-слоя: из onRenderFramePre или текущее. */
  function demoNow(): number {
    return frameNow > 0 ? frameNow : nowMs();
  }

  /** Активна ли преддемонстрация узла (пачка или перетекание) в момент `at`. */
  function isDemoActive(node: TimelapseNode, at = demoNow()): boolean {
    const demo = node.demo;
    if (demo === null) return false;
    return demoPhaseAt(demo.startAt, demo.holdMs, demo.flightMs, at).phase !== 'done';
  }

  /** Есть ли на демо-слое активная пачка (мысль видима и ещё не приземлилась). */
  function hasActiveDemo(): boolean {
    for (const node of nodes) {
      if (node.demo !== null && node.visible) return true;
    }
    return false;
  }

  /** Идёт ли сейчас показ пачки (hold) — окно плавного приближения камеры. */
  function demoInHold(now: number): boolean {
    for (const node of nodes) {
      const demo = node.demo;
      if (demo === null || !node.visible) continue;
      if (demoPhaseAt(demo.startAt, demo.holdMs, demo.flightMs, now).phase === 'hold') return true;
    }
    return false;
  }

  /**
   * Экранная геометрия демо-облачка в момент `at`: во время показа — слот
   * пачки (фиксированный размер в экранных px), во время перетекания — плавная
   * интерполяция экранных координат от слота к готовой точке графа и размера к
   * масштабному размеру облачка. `null` — демо-слой завершён/не активен.
   */
  function demoVisualAt(
    node: TimelapseNode,
    at: number,
    geometry?: { originX: number; originY: number; scale: number },
  ): DemoVisual | null {
    const demo = node.demo;
    if (demo === null) return null;
    const phase = demoPhaseAt(demo.startAt, demo.holdMs, demo.flightMs, at);
    if (phase.phase === 'done') return null;
    if (phase.phase === 'hold') {
      return {
        phase: 'hold',
        progress: 0,
        screenX: demo.slotX,
        screenY: demo.slotY,
        width: demo.width,
        height: demo.height,
      };
    }
    // Перелёт (волна 12, уточнение решения 19 ТП): интерполяция в МИРОВЫХ
    // координатах от слота пачки к реальной текущей точке узла; экранная
    // точка считается через graph2ScreenCoords НА КАЖДОМ КАДРЕ, поэтому
    // движущаяся камера (fitNetwork/дот) не уводит цель из-под интерполяции.
    // К доле DEMO_FLIGHT_LAND_FRACTION облачко уже точно в точке графа (t = 1):
    // последний кадр перелёта совпадает с graph2ScreenCoords(node) и смена
    // на обычную отрисовку незаметна.
    const t = demoEase(Math.min(1, phase.progress / DEMO_FLIGHT_LAND_FRACTION));
    let screenX = demo.slotX;
    let screenY = demo.slotY;
    const x = node.x ?? Number.NaN;
    const y = node.y ?? Number.NaN;
    if (graph !== null && Number.isFinite(x) && Number.isFinite(y)) {
      const start =
        geometry !== undefined
          ? {
              x: (demo.slotX - geometry.originX) / geometry.scale,
              y: (demo.slotY - geometry.originY) / geometry.scale,
            }
          : graph.screen2GraphCoords(demo.slotX, demo.slotY);
      const wx = demoLerp(start.x, x, t);
      const wy = demoLerp(start.y, y, t);
      const pt =
        geometry !== undefined
          ? { x: wx * geometry.scale + geometry.originX, y: wy * geometry.scale + geometry.originY }
          : graph.graph2ScreenCoords(wx, wy);
      screenX = pt.x;
      screenY = pt.y;
    }
    const visualScale = geometry !== undefined ? geometry.scale : viewScale;
    return {
      phase: 'flow',
      progress: phase.progress,
      screenX,
      screenY,
      width: demoLerp(demo.width, node.cloudWidth * visualScale, t),
      height: demoLerp(demo.height, node.cloudHeight * visualScale, t),
    };
  }

  /**
   * Нарисовать демо-облачко поверх основной схемы в экранных координатах
   * (волна 12): цвет периода (`highlightFrameCss`), всегда одинаковый
   * читабельный размер пачки; в полёте размер плавно переходит к масштабному.
   */
  function paintDemoNode(
    node: TimelapseNode,
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
    at: number,
  ): void {
    if (graph === null || !node.visible || node.demo === null) return;
    const visual = demoVisualAt(node, at);
    if (visual === null) return;
    const pt = graph.screen2GraphCoords(visual.screenX, visual.screenY);
    paintCloud(node, ctx, scaleNow, false, {
      center: { x: pt.x, y: pt.y },
      screenWidth: visual.width,
      screenHeight: visual.height,
      showIcon: node.demo.showIcons,
      lit: true,
    });
  }

  /** Снять завершившиеся демо-состояния; `true` — демо-слой был активен в тике. */
  function updateDemoStates(now: number): boolean {
    let touched = false;
    for (const node of nodes) {
      const demo = node.demo;
      if (demo === null) continue;
      touched = true;
      if (!node.visible || demoPhaseAt(demo.startAt, demo.holdMs, demo.flightMs, now).phase === 'done') {
        node.demo = null;
        demoLandedCount += 1;
      }
    }
    return touched;
  }

  /**
   * Мгновенно приземлить все демо-мысли (пауза/стоп/ручной переход/очистка/
   * новый шаг воспроизведения — слой всегда несёт только одну пачку).
   */
  function landAllDemo(): boolean {
    let changed = false;
    for (const node of nodes) {
      if (node.demo === null) continue;
      node.demo = null;
      demoLandedCount += 1;
      changed = true;
    }
    return changed;
  }

  // --- Подсветка наведения на паузе (волна 12) -------------------------------

  /** Цель под курсором: мысль приоритетнее связи (одновременно не наводятся). */
  function currentHoverTarget(): HoverHighlightTarget | null {
    if (hoveredNodeId !== null) return { kind: 'node', id: hoveredNodeId };
    if (hoveredLinkId !== null) return { kind: 'link', id: hoveredLinkId };
    return null;
  }

  function hoverTargetsEqual(
    a: HoverHighlightTarget | null,
    b: HoverHighlightTarget | null,
  ): boolean {
    return a !== null && b !== null && a.kind === b.kind && a.id === b.id;
  }

  function clearHoverHighlightTimer(): void {
    if (hoverHighlightTimer !== null) {
      clearTimeout(hoverHighlightTimer);
      hoverHighlightTimer = null;
    }
    hoverHighlightEpoch += 1;
  }

  /** Завести таймер задержки 0.5 с для цели в ожидании (смена цели/модификатора). */
  function armHoverHighlightTimer(): void {
    clearHoverHighlightTimer();
    const pending = hoverHighlight.pending;
    if (pending === null || playing || destroyed) return;
    const epoch = hoverHighlightEpoch;
    hoverHighlightTimer = setTimeout(() => {
      hoverHighlightTimer = null;
      if (destroyed || epoch !== hoverHighlightEpoch || playing) return;
      if (!hoverTargetsEqual(currentHoverTarget(), pending)) return;
      if (pending.kind === 'node' && ctrlHeld) return;
      const next = hoverHighlightActivate(hoverHighlight, pending);
      if (next === hoverHighlight) return;
      const activeChanged = !hoverTargetsEqual(hoverHighlight.active, next.active);
      hoverHighlight = next;
      if (activeChanged) {
        syncLinkLabelHighlight();
        requestRedraw();
      }
    }, HOVER_HIGHLIGHT_DELAY_MS);
  }

  /** Применить состояние подсветки наведения: перезапуск/снятие таймера и перерисовка. */
  function setHoverHighlight(next: HoverHighlightState): void {
    if (next === hoverHighlight) return;
    const activeChanged = !hoverTargetsEqual(hoverHighlight.active, next.active);
    const pendingChanged = !hoverTargetsEqual(hoverHighlight.pending, next.pending);
    hoverHighlight = next;
    if (next.pending === null) clearHoverHighlightTimer();
    else if (pendingChanged) armHoverHighlightTimer();
    if (activeChanged) {
      syncLinkLabelHighlight();
      requestRedraw();
    }
  }

  /** Пересчитать подсветку по текущему объекту под курсором (пауза, Ctrl). */
  function refreshHoverHighlight(): void {
    setHoverHighlight(hoverHighlightHover(hoverHighlight, currentHoverTarget(), playing, ctrlHeld));
  }

  /** Снять подсветку наведения и таймер. */
  function clearHoverHighlight(): void {
    setHoverHighlight(IDLE_HOVER_HIGHLIGHT);
  }

  /**
   * Что подсвечивается сейчас: связь (наведение на связь), все видимые
   * входящие/исходящие связи мысли и мысли на их концах (наведение на мысль без
   * Ctrl) и объединённая внешняя подсветка целей полосы дневниковых записей
   * (волна 21: по каждой цели — цель + её видимые связи + видимые соседи, как
   * при наведении на мысль). Только на паузе; демо-связи не участвуют;
   * внеэкранные мысли не рисуются (`paintHighlightNodes`), невидимые цели и
   * HOME вне индекса молча пропускаются.
   */
  function collectHoverHighlight(): { nodes: Set<TimelapseNode>; links: TimelapseGraphLink[] } {
    const hlNodes = new Set<TimelapseNode>();
    const hlLinks: TimelapseGraphLink[] = [];
    if (playing) return { nodes: hlNodes, links: hlLinks };
    const at = demoNow();
    const active = hoverHighlight.active;
    const centers = new Set<TimelapseNode>();
    let activeLinkId: string | null = null;
    if (active !== null) {
      if (active.kind === 'link') {
        activeLinkId = active.id;
      } else {
        const center = nodeById.get(active.id);
        if (center !== undefined && center.visible && !isDemoActive(center, at)) {
          centers.add(center);
        }
      }
    }
    if (externalHover !== null) {
      for (const id of externalHover) {
        const center = nodeById.get(id);
        if (center === undefined || !center.visible || isDemoActive(center, at)) continue;
        centers.add(center);
      }
    }
    if (activeLinkId === null && centers.size === 0) return { nodes: hlNodes, links: hlLinks };
    for (const center of centers) hlNodes.add(center);
    let activeLinkDone = false;
    for (const link of links) {
      if (!link.visible) continue;
      if (isDemoActive(link.sNode, at) || isDemoActive(link.tNode, at)) continue;
      if (activeLinkId !== null && !activeLinkDone && link.id === activeLinkId) {
        hlLinks.push(link);
        hlNodes.add(link.sNode);
        hlNodes.add(link.tNode);
        activeLinkDone = true;
        if (centers.size === 0) break;
        continue;
      }
      if (!centers.has(link.sNode) && !centers.has(link.tNode)) continue;
      hlLinks.push(link);
      if (link.sNode.visible) hlNodes.add(link.sNode);
      if (link.tNode.visible) hlNodes.add(link.tNode);
    }
    return { nodes: hlNodes, links: hlLinks };
  }

  /**
   * Подсвеченная копия линии поверх облачков (волна 12): цвет `--warn`,
   * толщина как у обычной связи (без утолщения — волна 20, ошибка e696e23f),
   * непрозрачность 1, штрих сохраняется; линия обрезана по границам
   * облачков/точек концов.
   */
  function paintHighlightLine(
    link: TimelapseGraphLink,
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
  ): void {
    const scale = Number.isFinite(scaleNow) && scaleNow > 1e-6 ? scaleNow : 1;
    const s = link.sNode;
    const t = link.tNode;
    const sx = s.x ?? Number.NaN;
    const sy = s.y ?? Number.NaN;
    const tx = t.x ?? Number.NaN;
    const ty = t.y ?? Number.NaN;
    if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(tx) || !Number.isFinite(ty)) {
      return;
    }
    const dx = tx - sx;
    const dy = ty - sy;
    const dist = Math.hypot(dx, dy);
    if (!(dist > 0)) return;
    const ux = dx / dist;
    const uy = dy / dist;
    const clearance = (node: TimelapseNode): number => {
      if (cloudMode === 'points') {
        return pointRadius(node.degree, node.highlighted || node.playbackNew) / scale;
      }
      const shape = linkEndpointShape(node, scale);
      const ax = Math.abs(ux);
      const ay = Math.abs(uy);
      const cx = ax > 1e-9 ? shape.halfWidth / ax : Number.POSITIVE_INFINITY;
      const cy = ay > 1e-9 ? shape.halfHeight / ay : Number.POSITIVE_INFINITY;
      const value = Math.min(cx, cy);
      return Number.isFinite(value) ? value : 0;
    };
    const sourceClear = clearance(s);
    const targetClear = clearance(t);
    if (!(dist - sourceClear - targetClear > 0)) return;
    const lineWidth = linkScreenWidthFor(link, scale) / scale;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(sx + ux * sourceClear, sy + uy * sourceClear);
    ctx.lineTo(tx - ux * targetClear, ty - uy * targetClear);
    ctx.strokeStyle = warnCss;
    ctx.lineWidth = lineWidth;
    ctx.globalAlpha = 1;
    if (link.dashBase !== null) {
      ctx.setLineDash(link.dashBase.map((segment) => segment / scale));
    }
    ctx.stroke();
    ctx.restore();
  }

  /** Мысли на концах подсвеченных связей поверх облачков: рамка --warn + ореол --warn-glow. */
  function paintHighlightNodes(
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
    hlNodes: Set<TimelapseNode>,
    at: number,
  ): void {
    for (const node of hlNodes) {
      if (!node.visible || isDemoActive(node, at)) continue;
      if (!isNodeOnScreen(node, scaleNow)) continue;
      if (cloudMode === 'points') {
        paintPoint(node, ctx, scaleNow, warnCss);
      } else {
        paintCloud(node, ctx, scaleNow, false, {
          borderColor: warnCss,
          borderWidth: 2,
          glowColor: warnGlowCss,
        });
      }
    }
  }

  /** Подсвеченные связи поверх облачков/мыслей: линия и стрелка цвета --warn. */
  function paintHighlightLinks(
    ctx: CanvasRenderingContext2D,
    scaleNow: number,
    hlLinks: TimelapseGraphLink[],
  ): void {
    for (const link of hlLinks) paintHighlightLine(link, ctx, scaleNow);
    for (const link of hlLinks) {
      drawLinkArrow(link, ctx, scaleNow, warnCss, arrowAlphaFor(link, scaleNow));
    }
  }

  // --- Цикл кадров (часы воспроизведения, замеры) ---------------------------

  function loop(now: number): void {
    if (destroyed) return;
    rafId = requestAnimationFrame(loop);
    const dt = lastLoopNow === 0 ? 0 : Math.min(250, now - lastLoopNow);
    lastLoopNow = now;
    if (graph === null || !ready) return;

    if (playing && clock !== null) {
      const cfg = playbackConfig();
      if (cfg !== null && dt > 0) {
        const step = advancePlaybackClock(clock, dt, cfg);
        if (step.skippedFromMs !== null) showSkipPlate();
        clock = step.state;
        if (clock.positionMs !== positionMs) {
          positionMs = clock.positionMs;
          callbacks.onPositionChange(positionMs);
          if (now - lastVisualUpdate >= PLAYBACK_VISUAL_INTERVAL_MS || clock.done) {
            lastVisualUpdate = now;
            // Без явного fit: камера вписывает сеть только при изменении
            // состава/видимости кадра (ревизия 8, ошибка 24bd993c).
            recomputeFrame('play-frame');
          }
        }
        if (clock.done) {
          // Финальный кадр «сегодня» применяем безусловно.
          positionMs = range!.endMs;
          callbacks.onPositionChange(positionMs);
          recomputeFrame('play-frame');
          // Естественный финал сохраняет отложенный дот камеры (поднимет loop).
          stopPlaybackInternal(true, true);
        }
      }
      if (fpsWindow !== null) {
        fpsWindow = recordFpsFrame(fpsWindow, now);
        if (fpsWindow.complete && avgFps === null) {
          const average = fpsWindowAverage(fpsWindow);
          if (average !== null) {
            // Внутренняя метрика (стенд/отчёт); пользователю не показывается
            // (ревизия 24.12.2026, ошибка 24bd993c).
            avgFps = average;
            setRootAttrs();
          }
        }
      }
    }

    // Плавный возврат сил к полным после остановки воспроизведения (ревизия 8):
    // остаточная alpha доводит укладку без рывка alpha=1.
    if (forceAlphaSettleAt > 0) {
      forceAlphaScale = playbackSettleScale(forceSettleFrom, now - forceAlphaSettleAt);
      if (forceAlphaScale >= 1) forceAlphaSettleAt = 0;
    }

    // Отложенный плавный дот камеры (ревизия 8): стартует один раз, только
    // когда предыдущий дот завершён; после естественного финала тоже.
    const fitDue = fitDotDue(fitDot, now);
    fitDot = fitDue.state;
    if (fitDue.decision === 'start') {
      const view = pendingFitView;
      pendingFitView = null;
      fitNetwork(FIT_DOT_MS, view);
    }
    stepFitAnimation(now);

    // Демо-пачка на демо-слое (волна 12, ff013396): камера ведёт сеть по
    // фактическому bbox на каждом кадре — мысли пачки в схеме (visible) и
    // расходятся по мере укладки; к перелёту кадр вписан и держится.
    followDemoCamera(dt);

    // Демо-слой преддемонстрации (волна 12): показ и перетекание требуют
    // перерисовки каждый кадр; по завершении мысль рисуется обычно.
    if (updateDemoStates(now)) requestRedraw();

    // Волна 16, ревизия 12: если последний пересчёт имён был гистерезисным, а
    // кадры движка прекратились (симуляция остыла), один принудительный кадр
    // после окна дебаунса выдаёт финальную точную раскладку без гистерезиса.
    if (
      nameLayoutState !== null &&
      nameLayoutState.hysteresisActive &&
      now >= nameLayoutState.updatedAtMs &&
      now - nameLayoutState.updatedAtMs >= CLOUD_NAME_LAYOUT_DEBOUNCE_MS
    ) {
      requestRedraw();
    }

    // Масштаб мог измениться без нового кадра (колесо, поиск, анимация
    // вписывания) — атрибут для стенда следует за фактическим масштабом.
    const zoomNow = Math.round(graph.zoom() * 1000) / 1000;
    if (zoomNow !== lastReportedZoom) {
      lastReportedZoom = zoomNow;
      root.dataset['timelapseZoom'] = String(zoomNow);
    }
  }

  /**
   * Отклик после отрисовки кадра движком: подсвеченные периодом мысли и
   * текущая мысль поверх всех остальных (ревизия 6), hover-облачко поверх,
   * замеры. force-graph рисует узлы в порядке массива, поэтому подсветка
   * периода перерисовывается сверху в обоих режимах (облачка и точки) на
   * любом масштабе; счётчик нарисованных не растёт — это те же облачка.
   */
  function afterRender(ctx: CanvasRenderingContext2D, scaleNow: number): void {
    viewScale = scaleNow;
    ensureNameLayoutFrame(ctx, scaleNow);
    const now = demoNow();
    if (cloudMode !== 'none') {
      paintLinkArrows(ctx, scaleNow);
      for (const node of nodes) {
        if (!node.visible || !node.highlighted) continue;
        paintNodeObject(node, ctx, scaleNow, node.id === hoveredNodeId, false);
      }
      if (currentThoughtId !== null) {
        const current = nodeById.get(currentThoughtId);
        if (current !== undefined && current.visible && !current.highlighted) {
          paintNodeObject(current, ctx, scaleNow, current.id === hoveredNodeId, false);
        }
      }
      if (hoveredNodeId !== null) {
        const node = nodeById.get(hoveredNodeId);
        if (node !== undefined && node.visible) {
          paintNodeObject(node, ctx, scaleNow, true, false);
        }
      }
      // Подсветка наведения (волна 12, только на паузе): мысли на концах и
      // связи поверх облачков цветом --warn, как верхний слой карты.
      const hover = collectHoverHighlight();
      if (hover.nodes.size > 0) paintHighlightNodes(ctx, scaleNow, hover.nodes, now);
      if (hover.links.length > 0) paintHighlightLinks(ctx, scaleNow, hover.links);
      // Демо-слой преддемонстрации новых мыслей (волна 12) — поверх схемы.
      for (const node of nodes) {
        if (node.demo === null || !node.visible) continue;
        paintDemoNode(node, ctx, scaleNow, now);
      }
    }
    if (ctrlHeld || hoverAnchorNodeId !== null) updateHoverAnchor();
    framesRendered += 1;
    if (!firstFrameDone && index !== null) {
      firstFrameDone = true;
      openMs = Math.max(0, nowMs() - openedAtMs);
      root.dataset['timelapseOpenMs'] = String(Math.round(openMs));
    }
  }

  /**
   * Изменить размер поля зрения (ResizeObserver/window): только canvas.
   * Масштаб и позиция камеры сохраняются (волна 9, ошибка 24bd993c): сплиттер
   * панели редактора меняет ширину холста, но не сбрасывает вид на «вписать
   * всё». Во время воспроизведения кадр сам вписывает сеть по политике камеры.
   */
  function handleResize(): void {
    if (destroyed) return;
    const w = root.clientWidth;
    const h = root.clientHeight;
    if (!(w > 0) || !(h > 0)) return;
    if (w === viewWidth && h === viewHeight) return;
    viewWidth = w;
    viewHeight = h;
    // Смена ширины окна/DPR может сменить метрики шрифта — кэш замеров
    // наполнения облачков пересобирается (волна 25, арбитраж).
    measureTextCache.clear();
    if (graph === null || !ready) return;
    graph.width(w);
    graph.height(h);
  }

  // --- Инициализация графа --------------------------------------------------

  // Размер поля до создания графа (контейнер может быть ещё скрыт — тогда
  // ResizeObserver догонит размер при показе).
  {
    const w = root.clientWidth || container.clientWidth;
    const h = root.clientHeight || container.clientHeight;
    viewWidth = w > 0 ? w : Math.max(1, window.innerWidth);
    viewHeight = h > 0 ? h : Math.max(1, window.innerHeight);
  }

  root.addEventListener(
    'mousemove',
    (event) => {
      lastMouse = { x: event.clientX, y: event.clientY };
      const nextCtrl = event.ctrlKey || event.metaKey;
      if (nextCtrl !== ctrlHeld) {
        ctrlHeld = nextCtrl;
        updateHoverAnchor();
        refreshHoverHighlight();
      }
      updateLinkLabelPosition();
    },
    { passive: true },
  );
  root.addEventListener('mouseleave', () => {
    hideLinkLabel();
    hoveredLinkId = null;
    hoveredNodeId = null;
    updateHoverAnchor();
    refreshHoverHighlight();
    requestRedraw();
  });

  // Ctrl-наведение (волна 10): зажатие/отпускание модификатора включает и
  // выключает якорь предпросмотра. Клавиатура — привязки контекста
  // диспетчера (задача 103d39f5): capture-фаза обгоняет bubble-обработчик
  // жеста движка предпросмотра, поэтому якорь уже под курсором при
  // elementFromPoint. Обработчик возвращает `false` — тот же жест слушает
  // движок предпросмотра.
  const onHoverModifierKey: KeyCommandHandler = (event) => {
    if (event.key !== 'Control' && event.key !== 'Meta') return false;
    const next = event.type === 'keydown';
    if (next === ctrlHeld) return false;
    ctrlHeld = next;
    updateHoverAnchor();
    refreshHoverHighlight();
    if (next && hoverAnchorNodeId !== null) {
      // Ctrl нажат, когда курсор уже лежит на облачке: курсор не двигался,
      // поэтому отдаём движку предпросмотра наведение на якорь сами —
      // задержка открытия остаётся общей (lib/preview-open-delay). Если курсор
      // на иконке-вложении, цель — мишень иконки: лупа получает `mouseover`
      // (волна 24), а комментарий уступает точку по общему предикату
      // `zoom-anchor.ts`.
      const target = hoverAnchorPointerTarget();
      const init: MouseEventInit = {
        bubbles: true,
        clientX: lastMouse.x,
        clientY: lastMouse.y,
        ctrlKey: event.key === 'Control',
        metaKey: event.key === 'Meta',
      };
      target.dispatchEvent(new MouseEvent('mousemove', init));
      if (target === hoverIcon) target.dispatchEvent(new MouseEvent('mouseover', init));
    }
    return false;
  };
  const isHoverModifierEvent = (event: KeyboardEvent): boolean =>
    event.key === 'Control' || event.key === 'Meta';
  hoverContextId = `timelapse-hover-${(hoverContextSeq += 1)}`;
  defineKeyContext({
    id: hoverContextId,
    bindings: [
      {
        ...predicateBinding('hoverPreview.show', isHoverModifierEvent, onHoverModifierKey),
        phase: 'capture',
      },
      {
        ...predicateBinding('hoverPreview.hide', isHoverModifierEvent, onHoverModifierKey),
        phase: 'capture',
      },
    ],
  });
  releaseHoverContext = pushKeyContext(hoverContextId);
  const onHoverWindowBlur = (): void => {
    if (!ctrlHeld) return;
    ctrlHeld = false;
    updateHoverAnchor();
    refreshHoverHighlight();
  };
  window.addEventListener('blur', onHoverWindowBlur);

  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(() => {
      handleResize();
    });
    resizeObserver.observe(root);
  }

  /** Создание canvas-движка force-graph после ленивой загрузки его рантайма. */
  function initGraph(ForceGraphCtor: ForceGraphConstructor): void {
    if (destroyed) return;
    let created: ForceGraph<TimelapseNode, TimelapseGraphLink>;
    try {
      created = new ForceGraphCtor<TimelapseNode, TimelapseGraphLink>(graphHost);
    } catch {
      failEngine();
      return;
    }
    graph = created;
    created
      .width(viewWidth)
      .height(viewHeight)
      .backgroundColor('rgba(0,0,0,0)')
      .nodeId('id')
      .linkSource('source')
      .linkTarget('target')
      .nodeVisibility(NODE_VISIBILITY)
      .linkVisibility(LINK_VISIBILITY)
      .nodeCanvasObject((node, ctx, scaleNow) => {
        ensureNameLayoutFrame(ctx, scaleNow);
        paintNodeObject(node, ctx, scaleNow, node.id === hoveredNodeId);
      })
      .nodeCanvasObjectMode(() => 'replace')
      .nodePointerAreaPaint((node, paintColor, ctx, scaleNow) => {
        paintPointerArea(node, paintColor, ctx, scaleNow);
      })
      .linkColor((link) => link.color)
      .linkWidth((link) => linkScreenWidthFor(link, viewScale))
      .linkLineDash((link) => linkLineDash(link))
      .linkCurvature(0)
      .minZoom(TIMELAPSE_MIN_ZOOM)
      .maxZoom(TIMELAPSE_MAX_ZOOM)
      .d3AlphaMin(TIMELAPSE_ALPHA_MIN)
      .d3VelocityDecay(TIMELAPSE_VELOCITY_DECAY)
      .cooldownTime(TIMELAPSE_COOLDOWN_MS)
      .warmupTicks(0)
      .onNodeClick((node) => {
        handleNodeClick(node);
      })
      .onNodeRightClick((node, event) => {
        if (!playing) callbacks.onThoughtMenu(event, node.id, node.title !== '' ? node.title : node.id);
      })
      .onNodeHover((node) => {
        const nextId = node === null || playing ? null : node.id;
        if (nextId === hoveredNodeId) return;
        hoveredNodeId = nextId;
        if (nextId !== null) hoveredLinkId = null;
        updateHoverAnchor();
        refreshHoverHighlight();
        requestRedraw();
      })
      .onNodeDrag((node) => {
        hideLinkLabel();
        applyDragBoost(node);
      })
      .onNodeDragEnd(() => {
        hideLinkLabel();
        restoreDragBoost();
      })
      .onLinkClick((link, event) => {
        if (!playing) callbacks.onLinkMenu(event, link.id);
      })
      .onLinkRightClick((link, event) => {
        if (!playing) callbacks.onLinkMenu(event, link.id);
      })
      .onLinkHover((link) => {
        handleLinkHover(link);
      })
      .onZoom((transform) => {
        viewScale = transform.k;
        const zoomNow = Math.round(transform.k * 1000) / 1000;
        if (zoomNow !== lastReportedZoom) {
          lastReportedZoom = zoomNow;
          root.dataset['timelapseZoom'] = String(zoomNow);
        }
      })
      .onRenderFramePre((ctx, scaleNow) => {
        viewScale = scaleNow;
        frameNow = nowMs();
        drawnNodesLastFrame = 0;
        namesDrawnLastFrame = 0;
        namesDrawnIds.clear();
        arrowsDrawnLastFrame = 0;
        // Раскладка имён считается после тика симуляции (см.
        // `ensureNameLayoutFrame`): onRenderFramePre вызывается до
        // tickFrame(), который сдвигает узлы и только потом рисует их.
        nameLayoutFrameComputed = false;
      })
      .onRenderFramePost((ctx, scaleNow) => {
        afterRender(ctx, scaleNow);
      });

    // Силы d3-force: пружины с расстоянием по размерам облачков, отталкивание с
    // силой по весу; невидимые мысли и связи в физике не участвуют. Одиночки
    // (degree 0, ревизия 7, вариант A): заряд 0, слабое притяжение к центроиду
    // ядра и collide только одиночек — физика связного графа прежняя.
    // Регистрируются обёртки дозирования alpha (ревизия 8): публичный API
    // force-graph не отдаёт alpha/alphaTarget наружу, а обёртка умножает alpha,
    // приходящую в силу, — alpha симуляции, счётчик тиков и остывание остаются
    // штатными; сырые ссылки на силы — для настройки strength/distance.
    // graphData() сам поднимает alpha=1 — коэффициент выставлен в applyFrame
    // до первого тика (ревизия 8).
    const linkForce = created.d3Force('link');
    const chargeForce = created.d3Force('charge');
    linkForceRef = (linkForce ?? null) as unknown as D3LinkForce | null;
    chargeForceRef = (chargeForce ?? null) as unknown as D3ChargeForce | null;
    const forceScale = (): number => forceAlphaScale;
    if (linkForce !== undefined) {
      created.d3Force(
        'link',
        wrapForceAlpha(linkForce as unknown as ScalableForce, forceScale) as unknown as typeof linkForce,
      );
    }
    if (chargeForce !== undefined) {
      created.d3Force(
        'charge',
        wrapForceAlpha(chargeForce as unknown as ScalableForce, forceScale) as unknown as typeof chargeForce,
      );
    }
    chargeForceRef?.distanceMax(CLOUD_CHARGE_DISTANCE_MAX);
    created.d3Force(
      'isolated',
      wrapForceAlpha(
        createIsolatedForce<TimelapseNode>() as unknown as ScalableForce,
        forceScale,
      ) as unknown as IsolatedForce<TimelapseNode>,
    );
    refreshPhysicsForces();

    ready = true;
    syncGestures();
    probeHost.__etnTimelapseProbe = probe;
    rafId = requestAnimationFrame(loop);
    if (index !== null) {
      structureMode = 'reset';
      recomputeFrame('filter-change', { fit: true });
    }
  }

  // Движок грузится динамически (побочные эффекты рантайма force-graph на
  // уровне модуля — см. `loadForceGraph`); до готовности вызовы API копят
  // состояние, `initGraph` строит кадр и запускает цикл отрисовки.
  void loadForceGraph().then(initGraph, failEngine);

  // --- Публичный API --------------------------------------------------------

  function stopPlaybackInternal(notify: boolean, keepFitDot = false): void {
    if (!playing) return;
    playing = false;
    clock = null;
    if (!keepFitDot) {
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
      fitAnim = null;
    }
    if (keepFitDot) {
      // Естественный финал: остаточная alpha доводит укладку до равновесия
      // штатными полными силами (как на паузе до ревизии 8), без дозирования.
      cancelForceSettle();
      forceAlphaScale = 1;
    } else {
      // Пользовательская пауза: плавный возврат сил к полным (ревизия 8).
      startForceSettle();
    }
    hoveredNodeId = null;
    hoveredLinkId = null;
    clearHoverHighlight();
    externalHover = null;
    // Пауза/стоп во время показа (волна 12): пачка мгновенно приземляется.
    landAllDemo();
    updateHoverAnchor();
    hideLinkLabel();
    restoreDragBoost();
    syncGestures();
    root.dataset['timelapsePlaying'] = 'false';
    if (notify) callbacks.onPlaybackStop();
  }

  const handle: TimelapseEngineHandle = {
    get available(): boolean {
      return available;
    },

    root,

    setData(nextIndex, opts) {
      if (destroyed) return;
      // Смена данных/отбора/кадра (волна 21): внешняя подсветка целей
      // полосы дневниковых записей снимается — цели могли измениться.
      externalHover = null;
      const previous = index;
      index = nextIndex;
      positionMs = opts.positionMs;
      range = opts.range;
      liveEnd = opts.liveEnd !== false;
      scale = opts.scale;
      firstDayOfWeek = opts.firstDayOfWeek;
      speedDaysPerSec = opts.speedDaysPerSec;
      // Волна 16: настройки имён и признак отбора действуют без перезагрузки
      // данных; укладка облачков не сбрасывается — меняется только раскладка
      // имён на следующем кадре.
      minNameWidthPx = clampMinNameWidthPx(opts.minNameWidthPx ?? minNameWidthPx);
      maxNameWidthPx = clampMaxNameWidthPx(opts.maxNameWidthPx ?? maxNameWidthPx);
      selectionActive = opts.selectionActive === true;
      // Волна 24: по умолчанию предварительный показ включён; только явное
      // `false` выключает демо-слой и плавное перемещение новых мыслей.
      previewNew = opts.previewNew !== false;
      // Волна 16, ревизия 12: смена данных (дата, отбор, настройки) сбрасывает
      // состояние стабилизации имён — первый кадр после смены точный.
      nameLayoutState = null;
      exportNameLayoutState = null;

      // Укладка сохраняется, пока прежние мысли идут тем же префиксом
      // индексов (смена масштаба, живое добавление в конец снимка).
      const samePrefix =
        previous !== null &&
        nextIndex.thoughts.length >= previous.thoughts.length &&
        previous.thoughts.every((thought, i) => nextIndex.thoughts[i]?.id === thought.id);
      const reset =
        opts.reason === 'load' ||
        opts.reason === 'filter' ||
        previous === null ||
        !samePrefix;
      if (reset) {
        structureMode = 'reset';
        nodes = [];
        links = [];
        nodeById = new Map();
      }
      if (graph === null || !ready) return;
      const fit = reset || playing;
      recomputeFrame(
        reset ? 'filter-change' : opts.reason === 'live' ? 'live-update' : 'manual-jump',
        { fit },
      );
    },

    setPosition(ms) {
      if (destroyed || index === null) return;
      positionMs = ms;
      // Ручная смена даты (волна 16, ревизия 12): первый кадр — точная
      // раскладка имён, без гистерезиса прошлой даты.
      nameLayoutState = null;
      if (graph === null || !ready) return;
      landAllDemo();
      clearHoverHighlight();
      if (clock !== null && range !== null) {
        clock = { ...clock, positionMs: ms, residualMs: 0, done: isAtToday(ms, range) };
      }
      if (!playing) {
        fitDot = IDLE_FIT_DOT;
        pendingFitView = null;
        fitAnim = null;
      }
      recomputeFrame(playing ? 'play-frame' : 'manual-jump', { fit: playing });
    },

    startPlayback() {
      if (destroyed || index === null || range === null) return;
      if (playing) return;
      playing = true;
      clock = createPlaybackClock(positionMs, positionMs >= range.endMs);
      fpsWindow = startFpsWindow(nowMs());
      avgFps = null;
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
      fitAnim = null;
      // Остаточная alpha с паузы доживает без рывка (коэффициент не меняем);
      // первый перегрев кадра задаст мягкий/полный коэффициент в applyFrame.
      cancelForceSettle();
      hoveredNodeId = null;
      hoveredLinkId = null;
      clearHoverHighlight();
      externalHover = null;
      landAllDemo();
      hideLinkLabel();
      syncGestures();
      root.dataset['timelapsePlaying'] = 'true';
      // Единственный источник наведения при старте — applyFrame (ревизия 8):
      // без отдельного fitNetwork поверх него.
      recomputeFrame('play-frame', { fit: true });
    },

    stopPlayback(notify = true) {
      stopPlaybackInternal(notify);
    },

    focusThought(thoughtId, options) {
      if (destroyed || index === null || frame === null || graph === null || !ready) return false;
      const ci = index.thoughtIndexById.get(thoughtId);
      if (ci === undefined) return false;
      const node = nodes[ci];
      if (node === undefined || !node.visible) return false;
      const x = node.x ?? Number.NaN;
      const y = node.y ?? Number.NaN;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      // Рамка наведения: выбранная мысль и её непосредственно связанные
      // видимые соседи, с учётом габаритов облачков (волна 9, ошибка 24bd993c).
      let minX = x - node.cloudWidth / 2;
      let maxX = x + node.cloudWidth / 2;
      let minY = y - node.cloudHeight / 2;
      let maxY = y + node.cloudHeight / 2;
      const neighborIds = new Set<string>();
      for (const link of links) {
        if (!link.visible) continue;
        const other =
          link.sNode.id === thoughtId
            ? link.tNode
            : link.tNode.id === thoughtId
              ? link.sNode
              : null;
        if (other === null || other.id === thoughtId || !other.visible) continue;
        if (neighborIds.has(other.id)) continue;
        const ox = other.x ?? Number.NaN;
        const oy = other.y ?? Number.NaN;
        if (!Number.isFinite(ox) || !Number.isFinite(oy)) continue;
        neighborIds.add(other.id);
        minX = Math.min(minX, ox - other.cloudWidth / 2);
        maxX = Math.max(maxX, ox + other.cloudWidth / 2);
        minY = Math.min(minY, oy - other.cloudHeight / 2);
        maxY = Math.max(maxY, oy + other.cloudHeight / 2);
      }
      const opts = focusCameraOptions(options);
      // Наведение из поиска — явный источник камеры: отложенный дот сбрасываем.
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
      fitAnim = null;
      const view = focusViewFor(
        { minX, minY, maxX, maxY, count: 1 + neighborIds.size },
        {
          centerX: x,
          centerY: y,
          width: viewWidth,
          height: viewHeight,
          minSpan: FOCUS_MIN_SPAN,
          minZoom: TIMELAPSE_MIN_ZOOM,
          maxZoom: Math.min(TIMELAPSE_MAX_ZOOM, opts.zoomScale),
          focusWidth: node.cloudWidth,
        },
      );
      if (view === null) return false;
      if (opts.durationMs > 0) cameraRetargetCount += 1;
      graph.centerAt(view.cx, view.cy, opts.durationMs);
      graph.zoom(view.zoom, opts.durationMs);
      return true;
    },

    fitNetwork() {
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
      fitAnim = null;
      fitNetwork(0);
    },

    setCurrentThought(thoughtId) {
      if (destroyed) return;
      const next = thoughtId !== null && thoughtId !== '' ? thoughtId : null;
      if (next === currentThoughtId) return;
      currentThoughtId = next;
      requestRedraw();
    },

    setExternalHover(targets) {
      if (destroyed) return;
      // На воспроизведении наведение выключено — внешняя подсветка только снимается.
      const next = playing ? null : externalHoverNext(externalHover, targets);
      if (next === externalHover) return;
      externalHover = next;
      requestRedraw();
    },

    refreshThoughts(thoughtIds) {
      if (destroyed) return;
      if (thoughtIds === undefined) {
        const known = new Set<string>([
          ...detailsCache.keys(),
          ...detailsPending.keys(),
          ...detailsMissing,
        ]);
        for (const id of known) detailsEpoch.set(id, (detailsEpoch.get(id) ?? 0) + 1);
        detailsCache.clear();
        detailsPending.clear();
        detailsMissing.clear();
        scheduleDetails();
      } else {
        const requested = new Set<string>();
        for (const id of thoughtIds) {
          if (id === '') continue;
          requested.add(id);
          detailsCache.delete(id);
          detailsMissing.delete(id);
          detailsPending.delete(id);
          detailsEpoch.set(id, (detailsEpoch.get(id) ?? 0) + 1);
        }
        if (requested.size > 0 && cloudMode === 'clouds') {
          const visible: string[] = [];
          for (const id of requested) {
            if (nodeById.has(id)) visible.push(id);
          }
          for (let i = 0; i < visible.length; i += 100) {
            void loadDetails(visible.slice(i, i + 100));
          }
        }
        scheduleDetails();
      }
      requestRedraw();
    },

    refreshTheme() {
      appliedThemeKey = themeSignature();
      tokens = readThemeTokens();
      palette = resolveTimelapsePalette(tokens.background, tokens.mode);
      refreshPaletteCss();
      // Дефолтная иконка красится `var(--text-dim)` и Lucide-растры зависят от
      // темы — пересобираем их, чтобы цвет не застрял от старой темы (З.5).
      defaultIconSrc = undefined;
      rasters.delete('default');
      // Смена темы может сменить семейство/кегли шрифта — общий кэш замеров
      // наполнения облачков сбрасывается (волна 25).
      measureTextCache.clear();
      for (const link of links) link.styleKey = '';
      for (const node of nodes) {
        node.textCache.nameKey = '';
        node.textCache.fillKey = '';
        node.textCache.fill = null;
        const ref = detailsCache.get(node.id);
        if (ref !== undefined) applyNodeDetails(node, ref);
      }
      if (index !== null && ready && graph !== null) {
        recomputeFrame(playing ? 'play-frame' : 'pause', { fit: false });
      }
    },

    clear() {
      if (destroyed) return;
      if (playing) stopPlaybackInternal(false);
      restoreDragBoost();
      fitDot = IDLE_FIT_DOT;
      pendingFitView = null;
      fitAnim = null;
      cancelForceSettle();
      forceAlphaScale = 1;
      index = null;
      frame = null;
      range = null;
      structureMode = 'reset';
      nameLayoutState = null;
      exportNameLayoutState = null;
      nameLayoutLastFrame = new Map();
      landAllDemo();
      hoveredLinkId = null;
      clearHoverHighlight();
      externalHover = null;
      for (const node of nodes) {
        node.textCache.fillKey = '';
        node.textCache.fill = null;
      }
      nodes = [];
      links = [];
      nodeById = new Map();
      cloudMode = 'none';
      hoveredNodeId = null;
      updateHoverAnchor();
      hideLinkLabel();
      if (graph !== null && ready) {
        try {
          graph.graphData({ nodes: [], links: [] });
        } catch {
          // Очистка после ошибки графа не должна ломать экран.
        }
      }
      emitFrame();
    },

    metrics() {
      return {
        renderer: 'canvas2d',
        openMs,
        avgFps,
        framesRendered,
        cloudMode,
        visibleNodes: frame?.visibleNodeCount ?? 0,
        visibleLinks: frame?.visibleLinkCount ?? 0,
      };
    },

    exportSnapshot() {
      if (destroyed || graph === null || !ready) return null;
      const cssWidth = viewWidth > 0 ? viewWidth : root.clientWidth;
      const cssHeight = viewHeight > 0 ? viewHeight : root.clientHeight;
      if (!(cssWidth > 0) || !(cssHeight > 0)) return null;
      const canvasEl = graphHost.querySelector('canvas');
      return {
        graphCanvas: canvasEl instanceof HTMLCanvasElement ? canvasEl : null,
        cssWidth,
        cssHeight,
        background: tokens.background,
        dotColor: tokens.canvasDot,
        clouds: buildExportClouds(),
      };
    },

    beginExportRecording() {
      // Волна 16, ревизия 12: первый кадр ролика — точная раскладка имён.
      exportNameLayoutState = null;
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribeTheme?.();
      unsubscribeTheme = null;
      cancelAnimationFrame(rafId);
      if (clickTimer !== null) {
        clearTimeout(clickTimer);
        clickTimer = null;
      }
      pendingClickId = null;
      clearHoverHighlightTimer();
      hoverHighlight = IDLE_HOVER_HIGHLIGHT;
      externalHover = null;
      hoveredLinkId = null;
      for (const node of nodes) node.demo = null;
      frameNow = 0;
      releaseHoverContext?.();
      releaseHoverContext = null;
      if (hoverContextId !== null) {
        undefineKeyContext(hoverContextId);
        hoverContextId = null;
      }
      window.removeEventListener('blur', onHoverWindowBlur);
      ctrlHeld = false;
      hideHoverAnchor();
      closeHoverPreview();
      if (skipTimer !== null) {
        clearTimeout(skipTimer);
        skipTimer = null;
      }
      resizeObserver?.disconnect();
      resizeObserver = null;
      restoreDragBoost();
      playing = false;
      clock = null;
      nodes = [];
      links = [];
      nodeById = new Map();
      rasters.clear();
      try {
        graph?._destructor();
      } catch {
        // Уничтожение графа не должно ломать teardown экрана.
      }
      graph = null;
      linkForceRef = null;
      chargeForceRef = null;
      if (probeHost.__etnTimelapseProbe === probe) delete probeHost.__etnTimelapseProbe;
      root.remove();
    },
  };

  // Смена темы/режима (applyUiTheme обновляет стор) пересчитывает палитру
  // движка, токены canvas и облачка, не дожидаясь пересоздания экрана.
  unsubscribeTheme = store.subscribe(() => {
    if (destroyed) return;
    if (themeSignature() === appliedThemeKey) return;
    handle.refreshTheme();
  });

  return handle;
}
