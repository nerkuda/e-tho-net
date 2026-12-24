/**
 * Адаптер движка таймлапса @cosmos.gl/graph 3.6.2 (волна 4 ТП aa432b2b,
 * задача ff013396; ADR 7167fbe6, требования 44c469cc, 7167fbe6, fd469055,
 * 851c65e6, 53d4c2d1, fc340a40, eaea1293, e66de4d9, 09eba8ab, 7a6e7cdd,
 * 11338ebf, 97be1611, b08948d0; ревизия 24.12.2026 по приёмке заказчика,
 * ошибка 24bd993c).
 *
 * Модуль отвечает за:
 *  - GPU-рендер и силовую укладку (cosmos.gl, WebGL2; без WebGL2 движок
 *    недоступен — холст показывает единственное уведомление «нужен WebGL2»);
 *  - инкрементальное применение кадров проекции (`projection.ts`): точки
 *    появляются в центре, исчезают через NaN-позицию, цвета/размеры/связи
 *    обновляются на границе периода; пики сглаживаются ограничением частоты
 *    визуальных обновлений при воспроизведении;
 *  - камеру (`camera.ts`): вписывание при воспроизведении по фактическому bbox
 *    видимых мыслей с плавным дотом (камера подстраивается под количество
 *    объектов), свободный масштаб на паузе, сохранение вида после ручного
 *    перехода с вписыванием только если в поле зрения не осталось ни одной
 *    мысли;
 *  - часы воспроизведения (`clock.ts`) с проматыванием пустых промежутков и
 *    плашкой «Перемотка…» (через колбэк экрана);
 *  - слой эллипсов-облачков с именами мыслей НАД ними на любом масштабе
 *    (DOM-слой поверх cosmos: эллипс цвета фона облачка как на карте, размер
 *    от числа связей; при наведении поднимается наверх; cosmos-точки —
 *    технический предел для наборов больше бюджета DOM) и подпись типа связи
 *    по наведению на паузе;
 *  - жесты и физику только на паузе: перетаскивание эллипса двигает мысль в
 *    cosmos (фиксация точки → симуляция расталкивает соседей, связи тянутся),
 *    wheel с DOM-слоя пробрасывается холсту — зум равномерен по всей карте;
 *  - внутренние метрики производительности: открытие до первого кадра и
 *    средний fps первых 5 с воспроизведения (`budget.ts`); пользовательских
 *    предупреждений о медленности нет.
 */

import { Graph, type GraphConfig } from '@cosmos.gl/graph';
import type { ThoughtRef } from '@etn/shared';

import { div, span } from '../dom.js';
import { etn } from '../etn.js';
import { t } from '../i18n.js';
import { adaptThoughtColors } from '../adaptive-context.js';
import { resolveCloudStyle } from '../thought-cloud.js';
import { store } from '../../state.js';
import {
  detectWebGL2,
  fpsWindowAverage,
  recordFpsFrame,
  startFpsWindow,
  type FpsWindow,
} from './budget.js';
import {
  cameraActionFor,
  FIT_DOT_MS,
  fitRectFor,
  SEARCH_ZOOM_SCALE,
  visibleBounds,
} from './camera.js';
import {
  advancePlaybackClock,
  createPlaybackClock,
  type PlaybackClockConfig,
  type PlaybackClockState,
} from './clock.js';
import {
  centerPosition,
  ellipseSize,
  linkStrengthFor,
  nodeSizes,
  timelapseGraphConfig,
  CLOUD_DOM_BUDGET,
} from './layout.js';
import {
  colorToUnitRgba,
  resolveTimelapsePalette,
  type TimelapsePalette,
} from './palette.js';
import {
  frameAt,
  LINK_ABSENT,
  NODE_ABSENT,
  NODE_ACTIVE,
  type TimelapseFrame,
  type TimelapseIndex,
} from './projection.js';
import { TIMELAPSE_SPACE_SIZE } from './layout.js';
import {
  isAtToday,
  SKIP_PLATE_MS,
  type TimeRange,
  type TimelapseScale,
} from './time-strip.js';
import type { ExportCloudSnapshot, ExportFrameSnapshot } from './export-canvas.js';

/** Частота визуальных обновлений при воспроизведении (сглаживание пиков). */
export const PLAYBACK_VISUAL_INTERVAL_MS = 60;

/** Частота подгонки камеры во время воспроизведения (сглаживание). */
export const PLAYBACK_FIT_INTERVAL_MS = 250;

/** Частота обновления позиций облачков (мс). */
const CLOUD_POSITION_INTERVAL_MS = 32;

/** Зазор между эллипсом и подписью-именем над ним, CSS px. */
const CLOUD_NAME_GAP_PX = 2;

/** Порог смещения указателя, после которого жест считается перетаскиванием, а не кликом. */
const DRAG_THRESHOLD_PX = 4;

/** Опции создани движка. */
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
   * Движок недоступен: нет WebGL2 (единственное пользовательское уведомление
   * в области движка; предупреждений о медленности нет — ревизия 24.12.2026).
   */
  onWebglUnavailable(): void;
  /** Плашка «Перемотка…»: включить/выключить. */
  onSkippingChange(skipping: boolean): void;
  /** Одиночный клик по мысли на паузе. */
  onThoughtClick(thoughtId: string): void;
  /** Контекстное меню облачка на паузе. */
  onThoughtMenu(event: MouseEvent, thoughtId: string, title: string): void;
  /** Контекстное меню связи на паузе (правый клик по линии). */
  onLinkMenu(event: MouseEvent, linkId: string): void;
  /** Изменился кадр/режим облачков — экран синхронизирует атрибуты и подсказку. */
  onFrame(info: TimelapseFrameInfo): void;
}

/** Режим DOM-слоя мыслей: эллипсы с именами, технические точки cosmos (сверх бюджета DOM) или пусто. */
export type TimelapseCloudMode = 'ellipses' | 'points' | 'none';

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
  webgl2: boolean;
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
    },
  ): void;
  /** Установить позицию вручную (ползунок, дата, поиск-перенос). */
  setPosition(positionMs: number): void;
  /** Начать воспроизведение с текущей позиции. */
  startPlayback(): void;
  /** Остановить воспроизведение (без колбэка `onPlaybackStop`, если `notify` = false). */
  stopPlayback(notify?: boolean): void;
  /** Навести камеру на мысль (поиск). */
  focusThought(thoughtId: string): boolean;
  /** Вписать всю видимую сеть. */
  fitNetwork(): void;
  /** Пересчитать палитру после смены темы. */
  refreshTheme(): void;
  /** Очистить холст (загрузка/ошибка/пустая сеть). */
  clear(): void;
  /** Метрики для стенда/отчёта. */
  metrics(): EngineMetrics;
  /**
   * Снимок холста для экспорта ролика (задача de752e56, ОВ10 вариант А):
   * WebGL-полотно, размеры в CSS-пикселях, фон темы, цвет сетки и видимые
   * DOM-облачка с измеренными стилями и позициями. `null` — движок не готов.
   */
  exportSnapshot(): ExportFrameSnapshot | null;
  /** Уничтожить движок и освободить DOM/GPU. */
  destroy(): void;
}

/** Чтение фактического фона и режима темы из корня документа. */
function readThemeBackground(): { background: string; mode: 'light' | 'dark' } {
  try {
    const root = document.documentElement;
    const mode = root.dataset['mode'] === 'dark' ? 'dark' : 'light';
    const raw = getComputedStyle(root).getPropertyValue('--bg').trim();
    // Значение токена может быть hsla/hex — разрешаем его через временный
    // элемент, чтобы получить rgb() (парсер палитры понимает оба, но для
    // надёжности берём вычисленный цвет).
    if (raw !== '') {
      const probe = document.createElement('div');
      probe.style.color = raw;
      probe.style.display = 'none';
      document.body.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      if (resolved !== '') return { background: resolved, mode };
      return { background: raw, mode };
    }
  } catch {
    // В юнит-тестах DOM может отсутствовать — дефолтная палитра.
  }
  return { background: modeFallbackBackground(), mode: 'light' };
}

/** Запасной фон, если токен темы не прочитан. */
function modeFallbackBackground(): string {
  return '#eef0f4';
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
    const probe = document.createElement('div');
    probe.style.color = raw;
    probe.style.display = 'none';
    document.body.append(probe);
    const resolved = getComputedStyle(probe).color;
    probe.remove();
    return resolved !== '' ? resolved : raw;
  } catch {
    return null;
  }
}

/** Элемент DOM-слоя мысли: обёртка-эллипс и подпись-имя над ним. */
interface CloudElement {
  wrapper: HTMLDivElement;
  ellipse: HTMLDivElement;
  name: HTMLDivElement;
}

/**
 * Создаёт адаптер движка таймлапса. При отсутствии WebGL2 движок недоступен
 * (`available: false`) и сразу сообщает экрану `onWebglUnavailable`.
 */
export function createTimelapseEngine(options: TimelapseEngineOptions): TimelapseEngineHandle {
  const { container, callbacks } = options;
  const currentNetworkId = (): string => options.networkId();
  const openedAtMs = options.openedAtMs ?? performance.now();
  const webgl2 = detectWebGL2();

  const root = div('timelapse-canvas');
  root.dataset['timelapseEngine'] = 'cosmos';
  const graphHost = div('timelapse-graph');
  const cloudsHost = div('timelapse-clouds');
  const linkLabel = span('', 'timelapse-link-label hidden');
  root.append(graphHost, cloudsHost, linkLabel);
  container.append(root);

  if (!webgl2) {
    callbacks.onWebglUnavailable();
    root.classList.add('hidden');
    return {
      available: false,
      setData: () => undefined,
      setPosition: () => undefined,
      startPlayback: () => undefined,
      stopPlayback: () => undefined,
      focusThought: () => false,
      fitNetwork: () => undefined,
      refreshTheme: () => undefined,
      clear: () => undefined,
      metrics: () => ({
        webgl2: false,
        openMs: 0,
        avgFps: null,
        framesRendered: 0,
        cloudMode: 'none',
        visibleNodes: 0,
        visibleLinks: 0,
      }),
      exportSnapshot: () => null,
      destroy: () => {
        root.remove();
      },
    };
  }

  // --- Состояние движка -----------------------------------------------------
  let destroyed = false;
  let ready = false;
  let graph: Graph | null = null;
  let index: TimelapseIndex | null = null;
  let frame: TimelapseFrame | null = null;
  let positionMs = 0;
  let range: TimeRange | null = null;
  let scale: TimelapseScale = 'day';
  let firstDayOfWeek = 1;
  let speedDaysPerSec = 1;
  let playing = false;
  let clock: PlaybackClockState | null = null;
  let theme: { background: string; mode: 'light' | 'dark' } = readThemeBackground();
  let palette: TimelapsePalette = resolveTimelapsePalette(theme.background, theme.mode);
  let canvasDot: string | null = readCanvasDotColor();
  /** Ключ темы/режима на момент последнего refreshTheme — см. подписку внизу. */
  let appliedThemeKey = `${store.state.uiTheme}|${store.state.theme}`;
  let unsubscribeTheme: (() => void) | null = null;

  // CPU-тень позиций (используется только при полной перезаливке / чтении).
  let positions = new Float32Array(0);
  let prevNodeState = new Uint8Array(0);
  let prevNodeHighlighted = new Uint8Array(0);
  let prevLinkState = new Uint8Array(0);
  let prevLinkHighlighted = new Uint8Array(0);
  let visibleLinkIndices: number[] = [];
  let linkSetInitialized = false;
  let pendingReset = true;
  let prevVisibleNodeCount = 0;

  let openMs = 0;
  let firstFrameDone = false;
  let framesRendered = 0;
  let lastLoopNow = 0;
  let lastVisualUpdate = 0;
  let lastFitAt = 0;
  let fpsWindow: FpsWindow | null = null;
  let avgFps: number | null = null;
  let skipTimer: ReturnType<typeof setTimeout> | null = null;
  let rafId = 0;

  // Эллипсы-облачка с именами и подпись связи.
  let cloudMode: TimelapseCloudMode = 'none';
  let cloudDesiredIds: string[] = [];
  let cloudElements = new Map<string, CloudElement>();
  // Измеренные стили эллипсов для композитора ролика (задача de752e56).
  let cloudStatic = new Map<string, ExportCloudSnapshot>();
  let trackedIndices: number[] = [];
  let lastCloudPosUpdate = 0;
  const detailsCache = new Map<string, ThoughtRef>();
  let detailsLoading = false;
  let hoveredLinkId: string | null = null;
  let hoveredLinkSeq = 0;
  let lastMouse = { x: 0, y: 0 };
  let lastFitZoom = 1;
  // Последний отданный в атрибут масштаб: loop сообщает зум поиска/колеса.
  let lastReportedZoom = 0;

  /** Идущее перетаскивание мысли DOM-эллипсом (только на паузе). */
  let drag: {
    id: string;
    ci: number;
    pointerId: number;
    startX: number;
    startY: number;
    moved: boolean;
    wasPinned: boolean;
    screenX: number;
    screenY: number;
  } | null = null;
  // Последний клик по эллипсу, уже обработанный pointer-жестом: браузерный
  // `click` вслед за pointerup не открывает запись второй раз; программный
  // `click` (стенд, accessibility) обрабатывается, если pointer-жеста не было.
  let lastGestureClickId = '';
  let lastGestureClickAt = 0;
  const gestureClickNow = (): number =>
    typeof performance !== 'undefined' ? performance.now() : Date.now();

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
    const zoomNow = graph !== null && ready ? Math.round(graph.getZoomLevel() * 1000) / 1000 : 0;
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

  function hideLinkLabel(): void {
    linkLabel.classList.add('hidden');
    hoveredLinkId = null;
    hoveredLinkSeq += 1;
  }

  function showLinkLabel(linkId: string): void {
    const typeId = linkTypesCache.get(linkId)?.type_id ?? null;
    const type = typeId === null ? undefined : store.state.linkTypes.find((x) => x.id === typeId);
    linkLabel.textContent = type?.name_forward ?? t('canvasLinks.linkWithoutType');
    linkLabel.classList.remove('hidden');
    updateLinkLabelPosition();
  }

  /** Кэш типов связей, прочитанных при наведении (по id связи). */
  const linkTypesCache = new Map<string, { type_id: string | null }>();

  function updateLinkLabelPosition(): void {
    if (linkLabel.classList.contains('hidden')) return;
    const rect = root.getBoundingClientRect();
    const x = lastMouse.x - rect.left + 12;
    const y = lastMouse.y - rect.top + 12;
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

  /**
   * Вписать в кадр видимые мысли кадра по фактическому bbox их позиций в
   * пространстве cosmos (ревизия 24.12.2026, ошибка 24bd993c): камера
   * подстраивается под количество объектов (малое облако — ближе, большая
   * сеть — дальше), но рамка не сжимается меньше `MIN_FIT_SPAN_RATIO`;
   * `duration` — плавный дот (при воспроизведении `FIT_DOT_MS`).
   */
  function fitNetwork(duration = 0): void {
    if (graph === null || !ready || frame === null) return;
    const current = graph.getPointPositionsArray(positions);
    if (current.length >= positions.length) positions.set(current);
    const bounds = visibleBounds(
      positions,
      (i) => (frame?.nodeState[i] ?? NODE_ABSENT) !== NODE_ABSENT,
    );
    if (bounds === null) return;
    graph.fitViewByPointPositions(fitRectFor(bounds, TIMELAPSE_SPACE_SIZE), duration, 0.1, false);
    lastFitZoom = Math.max(1e-6, graph.getZoomLevel());
  }

  /** Переключить жесты cosmos по состоянию воспроизведения (только пауза). */
  function syncGestures(): void {
    if (graph === null || !ready) return;
    graph.setConfigPartial({ enableZoom: !playing, enableDrag: !playing });
  }

  // --- Применение кадра к движку -------------------------------------------

  function writeColors(next: TimelapseFrame): Float32Array {
    const colors = new Float32Array(next.nodeState.length * 4);
    const active = colorToUnitRgba(palette.activeNode);
    const inactive = colorToUnitRgba(palette.inactiveNode);
    const highlighted = colorToUnitRgba(palette.highlightNode);
    for (let i = 0; i < next.nodeState.length; i += 1) {
      const state = next.nodeState[i]!;
      const hl = (next.nodeHighlighted[i] ?? 0) !== 0;
      const color = hl && state !== NODE_ABSENT ? highlighted : state === NODE_ACTIVE ? active : inactive;
      const offset = i * 4;
      colors[offset] = color[0];
      colors[offset + 1] = color[1];
      colors[offset + 2] = color[2];
      colors[offset + 3] = color[3];
    }
    return colors;
  }

  function applyPositions(next: TimelapseFrame): void {
    if (graph === null) return;
    const n = next.nodeState.length;
    const newlyVisible: number[] = [];
    const newlyAbsent: number[] = [];
    for (let i = 0; i < n; i += 1) {
      const prev = prevNodeState[i] ?? NODE_ABSENT;
      const cur = next.nodeState[i] ?? NODE_ABSENT;
      if (cur !== NODE_ABSENT && prev === NODE_ABSENT) newlyVisible.push(i);
      else if (cur === NODE_ABSENT && prev !== NODE_ABSENT) newlyAbsent.push(i);
    }

    if (pendingReset) {
      // Полная перезаливка: новый набор точек/связей (загрузка, отбор).
      positions = new Float32Array(n * 2);
      positions.fill(Number.NaN);
      for (const i of newlyVisible) {
        const [x, y] = centerPosition(i, TIMELAPSE_SPACE_SIZE);
        positions[i * 2] = x;
        positions[i * 2 + 1] = y;
      }
      graph.setPointPositions(positions, true);
      graph.setPointColors(writeColors(next));
      graph.setPointSizes(nodeSizes(next.nodeDegree, next.nodeHighlighted));
      pendingReset = false;
    } else {
      if (newlyAbsent.length > 0) {
        // Нужны актуальные GPU-позиции остальных точек, чтобы полная
        // перезаливка не сбросила укладку (NaN снимает точку с отрисовки).
        const read = graph.getPointPositionsArray(positions);
        if (read.length === positions.length) positions.set(read);
        for (const i of newlyAbsent) {
          positions[i * 2] = Number.NaN;
          positions[i * 2 + 1] = Number.NaN;
        }
        for (const i of newlyVisible) {
          const [x, y] = centerPosition(i, TIMELAPSE_SPACE_SIZE);
          positions[i * 2] = x;
          positions[i * 2 + 1] = y;
        }
        // Точки, ставшие видимыми, но с NaN-позицией (догоняем после сбоя).
        for (let i = 0; i < n; i += 1) {
          if ((next.nodeState[i] ?? 0) !== NODE_ABSENT && !Number.isFinite(positions[i * 2] ?? Number.NaN)) {
            const [x, y] = centerPosition(i, TIMELAPSE_SPACE_SIZE);
            positions[i * 2] = x;
            positions[i * 2 + 1] = y;
          }
        }
        graph.setPointPositions(positions, true);
      } else if (newlyVisible.length > 0) {
        if (newlyVisible.length > 1000) {
          for (const i of newlyVisible) {
            const [x, y] = centerPosition(i, TIMELAPSE_SPACE_SIZE);
            positions[i * 2] = x;
            positions[i * 2 + 1] = y;
          }
          graph.setPointPositions(positions, true);
        } else {
          const indices: number[] = [];
          const coords: number[] = [];
          for (const i of newlyVisible) {
            const [x, y] = centerPosition(i, TIMELAPSE_SPACE_SIZE);
            positions[i * 2] = x;
            positions[i * 2 + 1] = y;
            indices.push(i);
            coords.push(x, y);
          }
          graph.setPointPositionsByIndices(indices, coords);
        }
      }
      graph.setPointColors(writeColors(next));
      graph.setPointSizes(nodeSizes(next.nodeDegree, next.nodeHighlighted));
    }
  }

  function applyLinks(next: TimelapseFrame): boolean {
    if (graph === null) return false;
    const m = next.linkState.length;
    let setChanged = !linkSetInitialized || prevLinkState.length !== m;
    let visualChanged = setChanged;
    const pairCount = next.visibleLinkCount;
    const pairs = new Uint32Array(pairCount * 2);
    const colors = new Float32Array(pairCount * 4);
    const strengths = new Float32Array(pairCount);
    const links = index!.links;
    const activeLink = colorToUnitRgba(palette.activeLink);
    const inactiveLink = colorToUnitRgba(palette.inactiveLink);
    const highlightLink = colorToUnitRgba(palette.highlightLink);
    const indices: number[] = [];
    let cursor = 0;

    if (!setChanged) {
      for (let i = 0; i < m; i += 1) {
        if (
          (next.linkState[i] ?? 0) !== (prevLinkState[i] ?? 0) ||
          (next.linkHighlighted[i] ?? 0) !== (prevLinkHighlighted[i] ?? 0)
        ) {
          visualChanged = true;
          setChanged = true;
          break;
        }
      }
    }

    for (let i = 0; i < m; i += 1) {
      if ((next.linkState[i] ?? 0) === LINK_ABSENT) continue;
      const link = links[i]!;
      indices.push(i);
      pairs[cursor * 2] = link.source;
      pairs[cursor * 2 + 1] = link.target;
      const highlighted = (next.linkHighlighted[i] ?? 0) !== 0;
      const color =
        highlighted
          ? highlightLink
          : next.linkState[i] === 1
            ? activeLink
            : inactiveLink;
      colors[cursor * 4] = color[0];
      colors[cursor * 4 + 1] = color[1];
      colors[cursor * 4 + 2] = color[2];
      colors[cursor * 4 + 3] = color[3];
      strengths[cursor] = linkStrengthFor(
        next.nodeFreshness[link.source] ?? positionMs,
        next.nodeFreshness[link.target] ?? positionMs,
        positionMs,
      );
      cursor += 1;
    }

    visibleLinkIndices = indices;
    if (setChanged || visualChanged) {
      graph.setLinks(pairs);
      if (pairCount > 0) {
        graph.setLinkColors(colors);
        graph.setLinkStrength(strengths);
      }
      linkSetInitialized = true;
      return true;
    }
    // Тот же состав связей: обновляем только силы пружин (давность могла
    // измениться при сдвиге позиции).
    if (pairCount > 0) graph.setLinkStrength(strengths);
    return false;
  }

  function applyFrame(
    next: TimelapseFrame,
    opts: { cameraEvent: 'play-frame' | 'manual-jump' | 'filter-change' | 'pause' | 'live-update'; fit?: boolean },
  ): void {
    if (graph === null || index === null) return;
    hideLinkLabel();
    frame = next;
    positionMs = next.positionMs;
    applyPositions(next);
    const linksChanged = applyLinks(next);

    // Сдвигаем прежние состояния после применения.
    prevNodeState = next.nodeState.slice();
    prevNodeHighlighted = next.nodeHighlighted.slice();
    prevLinkState = next.linkState.slice();
    prevLinkHighlighted = next.linkHighlighted.slice();

    // Перегрев симуляции: новые точки/связи плавно расходятся; при смене
    // только цветов/размеров (например, подсветка) симуляцию не трогаем.
    const requiresSim = linksChanged || next.visibleNodeCount !== prevVisibleNodeCount;
    prevVisibleNodeCount = next.visibleNodeCount;
    if (requiresSim) {
      const alpha = playing ? 0.35 : 0.6;
      graph.render(alpha, 0);
      if (!graph.isSimulationRunning) graph.start(alpha);
    } else {
      graph.render(undefined, 0);
    }

    // Камера: политика вынесена в camera.ts.
    let fit = opts.fit === true;
    if (!fit) {
      const action = cameraActionFor({
        kind: opts.cameraEvent,
        playing,
        visibleNodeCount: next.visibleNodeCount,
        nodesInViewCount: countNodesInView(next),
      });
      fit = action === 'fit';
    }
    if (fit) fitNetwork(playing ? FIT_DOT_MS : 0);

    // Оверлей облачков: набор кандидатов мог измениться.
    syncCloudSelection(next, false);
    emitFrame();
  }

  /** Сколько видимых мыслей кадра сейчас в поле зрения (для политики камеры). */
  function countNodesInView(next: TimelapseFrame): number {
    if (graph === null || !ready) return next.visibleNodeCount;
    try {
      const sample = graph.getSampledPoints({ nonBlocking: true });
      let count = 0;
      for (const pointIndex of sample.indices) {
        if ((next.nodeState[pointIndex] ?? NODE_ABSENT) !== NODE_ABSENT) count += 1;
      }
      return count;
    } catch {
      return next.visibleNodeCount > 0 ? 1 : 0;
    }
  }

  /** Пересчитать кадр по текущей позиции и применить. */
  function recomputeFrame(
    cameraEvent: 'play-frame' | 'manual-jump' | 'filter-change' | 'pause' | 'live-update',
    opts: { fit?: boolean } = {},
  ): void {
    if (index === null) return;
    const next = frameAt(index, positionMs);
    applyFrame(next, { cameraEvent, fit: opts.fit });
  }

  // --- Облачка --------------------------------------------------------------

  function currentVisibleIds(next: TimelapseFrame): string[] {
    if (index === null || next.visibleNodeCount === 0 || next.visibleNodeCount > CLOUD_DOM_BUDGET) {
      return [];
    }
    const ids: string[] = [];
    for (let i = 0; i < next.nodeState.length; i += 1) {
      if ((next.nodeState[i] ?? NODE_ABSENT) !== NODE_ABSENT) ids.push(index.thoughts[i]!.id);
    }
    return ids;
  }

  /**
   * Режим слоя мыслей. Двухрежимности «точки ↔ облачка» по масштабу больше
   * нет (ревизия 24.12.2026, ошибка 24bd993c): пока видимый набор
   * укладывается в бюджет DOM — эллипсы с именами на ЛЮБОМ масштабе; сверх
   * бюджета (30k-профиль) — технические точки cosmos.
   */
  function cloudModeFor(next: TimelapseFrame, ids: string[]): TimelapseCloudMode {
    if (next.visibleNodeCount === 0) return 'none';
    if (ids.length === 0) return 'points';
    if (graph === null || !ready) return 'points';
    return 'ellipses';
  }

  /** Цвет фона облачка мысли — как на карте (resolveCloudStyle + адаптация). */
  function cloudBackgroundFor(ref: ThoughtRef | undefined): string | null {
    if (ref === undefined) return null;
    try {
      // Визуальные поля мысли читает только канон облачка (guard-thought-cloud):
      // передаём ThoughtRef целиком, без доступа к fg_color/bg_color/font_*.
      const style = resolveCloudStyle(ref);
      return adaptThoughtColors({ fg: style.fg, bg: style.bg }).bg;
    } catch {
      return null;
    }
  }

  function requestDetails(ids: readonly string[]): void {
    if (detailsLoading) return;
    const missing: string[] = [];
    for (const id of ids) {
      if (!detailsCache.has(id) && missing.length < 100) missing.push(id);
    }
    if (missing.length === 0) return;
    detailsLoading = true;
    void etn.thoughts
      .resolve(currentNetworkId(), missing)
      .then((refs) => {
        for (const ref of refs) detailsCache.set(ref.id, ref);
      })
      .catch(() => undefined)
      .finally(() => {
        detailsLoading = false;
        if (destroyed) return;
        // Продолжить загрузку оставшихся и перестроить облачка.
        requestDetails(cloudDesiredIds);
        if (frame !== null) syncCloudSelection(frame, true);
      });
  }

  /**
   * Эллипс и подпись-имя над ним: размер и цвет — из кадра и стиля облачка
   * (как на карте); имя — из загруженных деталей мысли (до загрузки пусто).
   */
  function applyCloudElementStyle(id: string, el: CloudElement): void {
    if (index === null || frame === null) return;
    const ci = index.thoughtIndexById.get(id);
    if (ci === undefined) return;
    const state = frame.nodeState[ci] ?? NODE_ACTIVE;
    const highlighted = (frame.nodeHighlighted[ci] ?? 0) !== 0;
    const size = ellipseSize(frame.nodeDegree[ci] ?? 0, highlighted);
    el.wrapper.style.width = `${size.width}px`;
    el.wrapper.style.height = `${size.height}px`;
    el.wrapper.dataset['ellipseWidth'] = String(size.width);
    el.wrapper.dataset['ellipseHeight'] = String(size.height);
    el.wrapper.classList.toggle('dim', state !== NODE_ACTIVE);
    el.wrapper.classList.toggle('highlighted', highlighted);
    const ref = detailsCache.get(id);
    const background = cloudBackgroundFor(ref);
    el.ellipse.style.background = background ?? '';
    const title = ref?.title ?? '';
    el.name.textContent = title;
    el.wrapper.setAttribute('title', title);
  }

  /**
   * Перетаскивание эллипса на паузе (ревизия 24.12.2026, ошибка 24bd993c):
   * фиксация точки в cosmos → `setPointPosition` двигает ноду, симуляция
   * расталкивает соседей и тянет связи; короткий жест без смещения — клик
   * (открыть запись в дневнике), правый клик — меню мысли. На воспроизведении
   * драг выключен (eaea1293).
   */
  function wireCloudPointer(el: CloudElement, id: string, ci: number): void {
    const { wrapper } = el;
    const onMove = (event: PointerEvent): void => {
      if (drag === null || drag.pointerId !== event.pointerId || graph === null) return;
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      const rect = root.getBoundingClientRect();
      const sx = event.clientX - rect.left;
      const sy = event.clientY - rect.top;
      drag.screenX = sx;
      drag.screenY = sy;
      const space = graph.screenToSpacePosition([sx, sy]);
      graph.setPointPosition(drag.ci, space[0], space[1]);
      if (!graph.isSimulationRunning) graph.start(0.3);
      wrapper.classList.remove('hidden');
      wrapper.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -50%)`;
      hideLinkLabel();
    };
    const finish = (event: PointerEvent, allowClick: boolean): void => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      if (drag === null || drag.pointerId !== event.pointerId) return;
      const active = drag;
      drag = null;
      if (graph !== null && !active.wasPinned) graph.setPinnedPoint(active.ci, false);
      if (allowClick) {
        lastGestureClickId = id;
        lastGestureClickAt = gestureClickNow();
        if (!active.moved && !playing) callbacks.onThoughtClick(id);
      }
    };
    const onUp = (event: PointerEvent): void => finish(event, true);
    const onCancel = (event: PointerEvent): void => finish(event, false);
    wrapper.addEventListener('pointerdown', (event) => {
      if (playing || event.button !== 0 || graph === null || !ready) return;
      drag = {
        id,
        ci,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        moved: false,
        wasPinned: graph.isPointPinned(ci),
        screenX: 0,
        screenY: 0,
      };
      graph.setPinnedPoint(ci, true);
      // Без захвата указателя (собственный pointer-drag разделителя запрещён):
      // ведём жест по window, пока кнопка не отпущена (как drag-cloud на карте).
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onCancel);
      event.preventDefault();
    });
    wrapper.addEventListener('click', () => {
      if (playing) return;
      if (lastGestureClickId === id && gestureClickNow() - lastGestureClickAt < 600) return;
      callbacks.onThoughtClick(id);
    });
    wrapper.addEventListener('contextmenu', (event) => {
      if (playing) return;
      event.preventDefault();
      callbacks.onThoughtMenu(event, id, detailsCache.get(id)?.title ?? id);
    });
  }

  /**
   * Снимает измеренные стили эллипса и подписи-имени для композитора ролика
   * (задача de752e56): геометрия эллипса, его фон/рамка/тень, имя — над
   * эллипсом (отрицательный `y`, центрировано по ширине). Позиция центра
   * подставляется на кадре (`exportSnapshot`).
   */
  function measureCloudStatic(id: string, el: CloudElement): ExportCloudSnapshot | null {
    try {
      const width = el.ellipse.offsetWidth;
      const height = el.ellipse.offsetHeight;
      if (!(width > 0) || !(height > 0)) return null;
      const cs = getComputedStyle(el.ellipse);
      const borderWidth = parseFloat(cs.borderTopWidth) || 0;
      const rawOpacity = parseFloat(cs.opacity);
      const opacity = Number.isFinite(rawOpacity) ? rawOpacity : 1;
      const ts = getComputedStyle(el.name);
      const fontSize = parseFloat(ts.fontSize) || 10;
      const rawLineHeight = parseFloat(ts.lineHeight);
      const lineHeight =
        Number.isFinite(rawLineHeight) && rawLineHeight > 0 ? rawLineHeight : fontSize * 1.35;
      const nameWidth = el.name.offsetWidth;
      const nameHeight = el.name.offsetHeight;
      return {
        thoughtId: id,
        cx: 0,
        cy: 0,
        width,
        height,
        background: cs.backgroundColor,
        borderColor: cs.borderTopColor,
        borderWidth,
        // Эллипс: радиус равен меньшей полуоси (прямоугольник со скруглением
        // export-canvas даёт капсулу — ближайшая форма без правки компоновщика).
        borderRadius: Math.min(width, height) / 2,
        opacity,
        color: ts.color,
        boxShadow: cs.boxShadow,
        icon: null,
        title: {
          x: nameWidth > 0 ? Math.round((width - nameWidth) / 2) : 0,
          y: -(nameHeight + CLOUD_NAME_GAP_PX),
          width: Math.max(1, nameWidth),
          height: Math.max(1, nameHeight),
          text: el.name.textContent ?? '',
          fontFamily: ts.fontFamily,
          fontSize,
          fontWeight: ts.fontWeight,
          fontStyle: ts.fontStyle,
          lineHeight,
          underline: false,
          strike: false,
        },
      };
    } catch {
      return null;
    }
  }

  function rebuildCloudElements(): void {
    for (const el of cloudElements.values()) el.wrapper.remove();
    cloudElements = new Map();
    cloudStatic = new Map();
    if (cloudMode !== 'ellipses' || index === null) return;
    for (const id of cloudDesiredIds) {
      const ci = index.thoughtIndexById.get(id);
      if (ci === undefined) continue;
      const wrapper = div('timelapse-cloud');
      wrapper.dataset['thoughtId'] = id;
      const ellipse = div('timelapse-ellipse');
      const name = div('timelapse-cloud-name');
      wrapper.append(ellipse, name);
      cloudsHost.append(wrapper);
      const el: CloudElement = { wrapper, ellipse, name };
      cloudElements.set(id, el);
      applyCloudElementStyle(id, el);
      wireCloudPointer(el, id, ci);
      const measured = measureCloudStatic(id, el);
      if (measured !== null) cloudStatic.set(id, measured);
    }
    if (graph !== null && ready) {
      const indices: number[] = [];
      for (const id of cloudDesiredIds) {
        const ci = index.thoughtIndexById.get(id);
        if (ci !== undefined) indices.push(ci);
      }
      trackedIndices = indices;
      graph.trackPointPositionsByIndices(trackedIndices);
    }
  }

  function syncCloudSelection(next: TimelapseFrame, force: boolean): void {
    const ids = currentVisibleIds(next);
    const desiredChanged =
      ids.length !== cloudDesiredIds.length ||
      ids.some((id, i) => id !== cloudDesiredIds[i]);
    if (desiredChanged) cloudDesiredIds = ids;
    const targetMode = cloudModeFor(next, ids);
    const modeChanged = targetMode !== cloudMode;
    if (desiredChanged || force || modeChanged) {
      if (ids.length > 0) requestDetails(ids);
      cloudMode = targetMode;
      if (cloudMode === 'ellipses') {
        rebuildCloudElements();
      } else {
        for (const el of cloudElements.values()) el.wrapper.remove();
        cloudElements = new Map();
        cloudStatic = new Map();
        trackedIndices = [];
      }
    }
    if (frame !== null) setRootAttrs();
  }

  function updateCloudOverlay(now: number): void {
    if (graph === null || !ready || frame === null) return;
    if (now - lastCloudPosUpdate < CLOUD_POSITION_INTERVAL_MS) return;
    lastCloudPosUpdate = now;
    if (cloudMode !== 'ellipses' || cloudElements.size === 0) return;
    const tracked = graph.getTrackedPointPositionsMap({ nonBlocking: true });
    const width = root.clientWidth;
    const height = root.clientHeight;
    for (const [id, el] of cloudElements) {
      // Перетаскиваемую мысль ведёт указатель, а не tracked-карта.
      if (drag !== null && drag.id === id) continue;
      const ci = index!.thoughtIndexById.get(id);
      const pos = ci === undefined ? undefined : tracked.get(ci);
      if (pos === undefined) {
        el.wrapper.classList.add('hidden');
        continue;
      }
      const [sx, sy] = graph.spaceToScreenPosition([pos[0], pos[1]]);
      if (sx < -120 || sy < -120 || sx > width + 120 || sy > height + 120) {
        el.wrapper.classList.add('hidden');
        continue;
      }
      el.wrapper.classList.remove('hidden');
      el.wrapper.style.transform = `translate(${Math.round(sx)}px, ${Math.round(sy)}px) translate(-50%, -50%)`;
    }
  }

  // --- Жесты, клики, контекстное меню, подпись связи -----------------------

  /**
   * Зум колесом равномерен по всей карте (ревизия 24.12.2026, ошибка
   * 24bd993c): DOM-слой эллипсов перехватывает pointer-events, поэтому
   * wheel-события с него пробрасываются холсту cosmos тем же событием
   * (координаты курсора сохраняются — зум идёт к точке под курсором).
   */
  function forwardWheelToGraph(event: WheelEvent): void {
    const canvas = graphHost.querySelector('canvas');
    if (!(canvas instanceof HTMLCanvasElement)) return;
    event.preventDefault();
    canvas.dispatchEvent(
      new WheelEvent('wheel', {
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        metaKey: event.metaKey,
        bubbles: true,
        cancelable: true,
      }),
    );
  }

  function handlePointClick(pointIndex: number): void {
    if (playing || index === null || frame === null) return;
    if ((frame.nodeState[pointIndex] ?? NODE_ABSENT) === NODE_ABSENT) return;
    const thought = index.thoughts[pointIndex];
    if (thought === undefined) return;
    callbacks.onThoughtClick(thought.id);
  }

  function handlePointMenu(pointIndex: number, event: MouseEvent): void {
    if (playing || index === null || frame === null) return;
    if ((frame.nodeState[pointIndex] ?? NODE_ABSENT) === NODE_ABSENT) return;
    const thought = index.thoughts[pointIndex];
    if (thought === undefined) return;
    const ref = detailsCache.get(thought.id);
    callbacks.onThoughtMenu(event, thought.id, ref?.title ?? thought.id);
  }

  function linkIdForCosmosIndex(linkIndex: number): string | null {
    const original = visibleLinkIndices[linkIndex];
    if (original === undefined || index === null) return null;
    const link = index.links[original];
    return link?.id ?? null;
  }

  function handleLinkClick(linkIndex: number, event: MouseEvent): void {
    if (playing) return;
    const linkId = linkIdForCosmosIndex(linkIndex);
    if (linkId === null) return;
    // Клик по связи на паузе — то же контекстное меню связи, что на холсте.
    callbacks.onLinkMenu(event, linkId);
  }

  function handleLinkMenu(linkIndex: number, event: MouseEvent): void {
    if (playing) return;
    const linkId = linkIdForCosmosIndex(linkIndex);
    if (linkId === null) return;
    callbacks.onLinkMenu(event, linkId);
  }

  function handleLinkHover(linkIndex: number): void {
    if (playing) return;
    const linkId = linkIdForCosmosIndex(linkIndex);
    if (linkId === null) return;
    hoveredLinkId = linkId;
    const seq = ++hoveredLinkSeq;
    if (linkTypesCache.has(linkId)) {
      showLinkLabel(linkId);
      return;
    }
    void etn.links
      .get(currentNetworkId(), linkId)
      .then((link) => {
        linkTypesCache.set(linkId, { type_id: link.type_id });
        if (seq === hoveredLinkSeq && hoveredLinkId === linkId && !playing && !destroyed) {
          showLinkLabel(linkId);
        }
      })
      .catch(() => undefined);
  }

  function handleLinkOut(): void {
    hideLinkLabel();
  }

  // --- Цикл кадров ----------------------------------------------------------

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
            recomputeFrame('play-frame', { fit: true });
          }
        }
        if (clock.done) {
          // Финальный кадр «сегодня» применяем безусловно.
          positionMs = range!.endMs;
          callbacks.onPositionChange(positionMs);
          recomputeFrame('play-frame', { fit: true });
          stopPlaybackInternal(true);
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
      if (now - lastFitAt >= PLAYBACK_FIT_INTERVAL_MS) {
        lastFitAt = now;
        // Плавный дот: камера следует за фактическим bbox видимых мыслей.
        fitNetwork(FIT_DOT_MS);
      }
    }

    graph.renderOneFrame();
    framesRendered += 1;
    // Зум мог измениться без нового кадра (поиск мысли, колесо на паузе) —
    // атрибут для стенда следует за фактическим масштабом движка.
    const zoomNow = Math.round(graph.getZoomLevel() * 1000) / 1000;
    if (zoomNow !== lastReportedZoom) {
      lastReportedZoom = zoomNow;
      root.dataset['timelapseZoom'] = String(zoomNow);
    }

    if (!firstFrameDone && index !== null) {
      firstFrameDone = true;
      openMs = Math.max(0, now - openedAtMs);
      root.dataset['timelapseOpenMs'] = String(Math.round(openMs));
    }

    updateCloudOverlay(now);
  }

  // --- Инициализация графа --------------------------------------------------

  const graphConfig: GraphConfig = timelapseGraphConfig({
    backgroundColor: [0, 0, 0, 0],
    onPointClick: (pointIndex) => {
      handlePointClick(pointIndex);
    },
    onPointContextMenu: (pointIndex, _position, event) => {
      handlePointMenu(pointIndex, event);
    },
    onLinkClick: (linkIndex, event) => {
      handleLinkClick(linkIndex, event);
    },
    onLinkContextMenu: (linkIndex, event) => {
      handleLinkMenu(linkIndex, event);
    },
    onLinkMouseOver: (linkIndex) => {
      handleLinkHover(linkIndex);
    },
    onLinkMouseOut: () => {
      handleLinkOut();
    },
  });

  const created = new Graph(graphHost as HTMLDivElement, graphConfig);
  graph = created;
  root.addEventListener(
    'mousemove',
    (event) => {
      lastMouse = { x: event.clientX, y: event.clientY };
      updateLinkLabelPosition();
    },
    { passive: true },
  );
  root.addEventListener('mouseleave', () => {
    hideLinkLabel();
  });
  // Колесо над эллипсом/подписью — тот же зум холста (п.6 приёмки 24bd993c).
  cloudsHost.addEventListener('wheel', forwardWheelToGraph, { passive: false });

  void created.ready
    .then(() => {
      if (destroyed) return;
      ready = true;
      lastFitZoom = Math.max(1e-6, created.getZoomLevel());
      syncGestures();
      // Дожидаемся данных, если setData уже вызван до готовности графа.
      if (index !== null) {
        pendingReset = true;
        recomputeFrame('filter-change', { fit: true });
      }
      rafId = requestAnimationFrame(loop);
    })
    .catch(() => {
      if (destroyed) return;
      callbacks.onWebglUnavailable();
      root.classList.add('hidden');
    });

  // --- Публичный API --------------------------------------------------------

  function stopPlaybackInternal(notify: boolean): void {
    if (!playing) return;
    playing = false;
    clock = null;
    syncGestures();
    root.dataset['timelapsePlaying'] = 'false';
    if (notify) callbacks.onPlaybackStop();
  }

  const handle: TimelapseEngineHandle = {
    available: true,

    setData(nextIndex, opts) {
      if (destroyed) return;
      const previous = index;
      index = nextIndex;
      positionMs = opts.positionMs;
      range = opts.range;
      scale = opts.scale;
      firstDayOfWeek = opts.firstDayOfWeek;
      speedDaysPerSec = opts.speedDaysPerSec;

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
        pendingReset = true;
        prevNodeState = new Uint8Array(0);
        prevNodeHighlighted = new Uint8Array(0);
        prevLinkState = new Uint8Array(0);
        prevLinkHighlighted = new Uint8Array(0);
        linkSetInitialized = false;
        prevVisibleNodeCount = 0;
        cloudDesiredIds = [];
        cloudElements = new Map();
        cloudMode = 'none';
        cloudsHost.replaceChildren();
      } else if (previous !== null && graph !== null && ready) {
        // Живое добавление мыслей/связей: сохраняем GPU-укладку, новый хвост
        // появляется в центре через обычный дифф кадра.
        if (nextIndex.thoughts.length > previous.thoughts.length) {
          const oldCount = previous.thoughts.length;
          const newCount = nextIndex.thoughts.length;
          const read = graph.getPointPositionsArray(positions);
          const nextPositions = new Float32Array(newCount * 2);
          nextPositions.fill(Number.NaN);
          for (let i = 0; i < oldCount; i += 1) {
            nextPositions[i * 2] = read[i * 2] ?? Number.NaN;
            nextPositions[i * 2 + 1] = read[i * 2 + 1] ?? Number.NaN;
          }
          positions = nextPositions;
          graph.setPointPositions(positions, true);
          const nextNodeState = new Uint8Array(newCount);
          nextNodeState.set(prevNodeState.subarray(0, oldCount));
          prevNodeState = nextNodeState;
          const nextHighlighted = new Uint8Array(newCount);
          nextHighlighted.set(prevNodeHighlighted.subarray(0, oldCount));
          prevNodeHighlighted = nextHighlighted;
        }
        if (nextIndex.links.length > prevLinkState.length) {
          const nextLinks = new Uint8Array(nextIndex.links.length);
          nextLinks.set(prevLinkState);
          prevLinkState = nextLinks;
          const nextLinkHl = new Uint8Array(nextIndex.links.length);
          nextLinkHl.set(prevLinkHighlighted);
          prevLinkHighlighted = nextLinkHl;
        }
      }
      if (graph === null || !ready || index === null) return;
      const fit = reset || playing;
      recomputeFrame(reset ? 'filter-change' : opts.reason === 'live' ? 'live-update' : 'manual-jump', {
        fit,
      });
    },

    setPosition(ms) {
      if (destroyed || index === null) return;
      positionMs = ms;
      if (graph === null || !ready) return;
      if (clock !== null && range !== null) {
        clock = { ...clock, positionMs: ms, residualMs: 0, done: isAtToday(ms, range) };
      }
      recomputeFrame(playing ? 'play-frame' : 'manual-jump', { fit: playing });
    },

    startPlayback() {
      if (destroyed || index === null || range === null) return;
      if (playing) return;
      playing = true;
      clock = createPlaybackClock(positionMs, positionMs >= range.endMs);
      fpsWindow = startFpsWindow(performance.now());
      avgFps = null;
      lastFitAt = 0;
      hideLinkLabel();
      syncGestures();
      root.dataset['timelapsePlaying'] = 'true';
      fitNetwork(FIT_DOT_MS);
      recomputeFrame('play-frame', { fit: true });
    },

    stopPlayback(notify = true) {
      stopPlaybackInternal(notify);
    },

    focusThought(thoughtId) {
      if (destroyed || index === null || frame === null || graph === null || !ready) return false;
      const ci = index.thoughtIndexById.get(thoughtId);
      if (ci === undefined) return false;
      if ((frame.nodeState[ci] ?? NODE_ABSENT) === NODE_ABSENT) return false;
      const targetScale = Math.max(SEARCH_ZOOM_SCALE, lastFitZoom * 1.6);
      graph.zoomToPointByIndex(ci, 0, targetScale, true, false);
      return true;
    },

    fitNetwork() {
      fitNetwork(0);
    },

    refreshTheme() {
      appliedThemeKey = `${store.state.uiTheme}|${store.state.theme}`;
      theme = readThemeBackground();
      palette = resolveTimelapsePalette(theme.background, theme.mode);
      canvasDot = readCanvasDotColor();
      if (index !== null && ready && graph !== null) {
        recomputeFrame(playing ? 'play-frame' : 'pause', { fit: false });
      }
    },

    clear() {
      if (destroyed) return;
      const wasPlaying = playing;
      if (wasPlaying) stopPlaybackInternal(false);
      index = null;
      frame = null;
      range = null;
      pendingReset = true;
      prevNodeState = new Uint8Array(0);
      prevNodeHighlighted = new Uint8Array(0);
      prevLinkState = new Uint8Array(0);
      prevLinkHighlighted = new Uint8Array(0);
      linkSetInitialized = false;
      prevVisibleNodeCount = 0;
      visibleLinkIndices = [];
      cloudDesiredIds = [];
      cloudElements = new Map();
      cloudStatic = new Map();
      cloudMode = 'none';
      cloudsHost.replaceChildren();
      hideLinkLabel();
      if (graph !== null && ready) {
        try {
          positions = new Float32Array(0);
          graph.setPointPositions(positions, true);
          graph.setLinks(new Uint32Array(0));
          graph.render(0, 0);
        } catch {
          // Очистка до готовности/после ошибки графа не должна ломать экран.
        }
      }
      emitFrame();
    },

    metrics() {
      return {
        webgl2,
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
      const cssWidth = root.clientWidth;
      const cssHeight = root.clientHeight;
      if (!(cssWidth > 0) || !(cssHeight > 0)) return null;
      const clouds: ExportCloudSnapshot[] = [];
      if (cloudMode === 'ellipses' && cloudElements.size > 0) {
        const tracked = graph.getTrackedPointPositionsMap({ nonBlocking: true });
        for (const [id, el] of cloudElements) {
          if (el.wrapper.classList.contains('hidden')) continue;
          let stat = cloudStatic.get(id);
          if (stat === undefined) {
            const measured = measureCloudStatic(id, el);
            if (measured !== null) {
              cloudStatic.set(id, measured);
              stat = measured;
            }
          }
          if (stat === undefined) continue;
          const ci = index?.thoughtIndexById.get(id);
          const pos = ci === undefined ? undefined : tracked.get(ci);
          if (pos === undefined) continue;
          const [sx, sy] = graph.spaceToScreenPosition([pos[0], pos[1]]);
          if (sx < -120 || sy < -120 || sx > cssWidth + 120 || sy > cssHeight + 120) continue;
          clouds.push({ ...stat, cx: sx, cy: sy });
        }
      }
      const canvasEl = graphHost.querySelector('canvas');
      return {
        graphCanvas: canvasEl instanceof HTMLCanvasElement ? canvasEl : null,
        cssWidth,
        cssHeight,
        background: theme.background,
        dotColor: canvasDot,
        clouds,
      };
    },

    destroy() {
      if (destroyed) return;
      destroyed = true;
      unsubscribeTheme?.();
      unsubscribeTheme = null;
      cancelAnimationFrame(rafId);
      if (skipTimer !== null) {
        clearTimeout(skipTimer);
        skipTimer = null;
      }
      playing = false;
      clock = null;
      cloudElements = new Map();
      cloudStatic = new Map();
      try {
        graph?.destroy();
      } catch {
        // Уничтожение графа не должно ломать teardown экрана.
      }
      graph = null;
      root.remove();
    },
  };

  // Смена темы/режима (applyUiTheme обновляет стор) пересчитывает палитру
  // движка, фон и цвет сетки для экспорта, не дожидаясь пересоздания экрана.
  unsubscribeTheme = store.subscribe(() => {
    if (destroyed) return;
    if (`${store.state.uiTheme}|${store.state.theme}` === appliedThemeKey) return;
    handle.refreshTheme();
  });

  return handle;
}
