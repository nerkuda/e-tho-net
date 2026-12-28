/**
 * Общий каркас панели отбора: скрываемость, положение по ширине полотна и
 * изменение размера перетаскиванием границы (задача 2ebe4206, версия 0.8.2).
 *
 * До этой задачи каждый экран («Структуры мыслей», «Хроника», «События») сам
 * располагал панель отбора и сам менял её размер — тремя разными способами:
 * «Структуры» и «События» имели сплиттер ширины, «Хроника» — сплиттер высоты
 * через общий `rowSplitter`; скрывать панель не умел никто. Каркас сводит это
 * к одному поведению для всех трёх экранов:
 *
 *   - **скрываемость** — плавающая кнопка в левом верхнем углу полотна;
 *     нажата (панель видна) / отжата (скрыта), иконка показывает действие
 *     («скрыть» / «показать»), состояние отражено в `aria-pressed`;
 *   - **положение** — по ширине ПОЛОТНА вида (окно минус панель редактора):
 *     меньше {@link FILTER_PANEL_SIDE_MIN_WIDTH} — панель сверху, иначе слева;
 *     пересчитывается `ResizeObserver`-ом на каждом ресайзе, без перезапуска;
 *   - **размер** — перетаскивание границы: в боковом положении меняется ширина,
 *     в верхнем — высота; значение зажимается диапазоном экрана и полотном;
 *   - **сохранение** — скрытость и размер (отдельно ширина и высота) живут в
 *     локальном L4 `ui_state` под ключом экрана и переживают перезапуск клиента.
 *
 * Экраны строят панель, разделитель и результаты как раньше и передают их
 * каркасу; `mountFilterPanelFrame` добавляет классы положения и поведения и
 * возвращает рукоятку для применения состояния. Своих критериев отбора каркас
 * не знает — он про геометрию панели.
 */

import { store } from '../state.js';
import { el, setTooltip } from './dom.js';
import { etn } from './etn.js';
import { t } from './i18n.js';
import { svgIcon } from './ui/icon.js';
import {
  DEFAULT_FILTER_PANEL_STATE,
  type FilterPanelPlacement,
  type FilterPanelState,
  clampFilterPanelSize,
  clampOverlayPanelWidth,
  filterPanelPlacement,
  filterPanelTopLimit,
  filterPanelWidthLimit,
  parseFilterPanelState,
  serializeFilterPanelState,
} from './pure.js';
import { wireSplitter } from './ui/splitter.js';

/** Параметры каркаса панели отбора одного экрана. */
export interface FilterPanelFrameOptions {
  /** Полотно вида: контейнер с панелью, разделителем и результатами. */
  container: HTMLElement;
  /** Панель отбора. */
  panel: HTMLElement;
  /** Грип-разделитель между панелью и результатами. */
  splitter: HTMLElement;
  /** Ключ L4 `ui_state` состояния панели (UI_STATE_KEY.*_FILTER_PANEL). */
  stateKey: string;
  /** Границы ширины панели (боковое положение), px. */
  minSize: number;
  maxSize: number;
  /** Границы высоты панели (верхнее положение), px (по умолчанию — как ширина). */
  minSizeTop?: number;
  maxSizeTop?: number;
  /**
   * Ширина из прежнего пер-экранного L4-снимка (`structures_state.panelWidth`,
   * `activity_state.panelWidth`) — миграция: используется, пока в `ui_state`
   * своего размера нет. Геттер, а не значение: экран восстанавливает снимок
   * позже монтирования каркаса. После первого перетаскивания значение живёт
   * только в `ui_state`.
   */
  legacySize?: () => number | null;
  /**
   * Минимум места, которое остаётся результатам, px (по умолчанию 160).
   * Геттер — когда резерв зависит от фактической раскладки экрана: «Дневник»
   * отдаёт высоту панели добавления, минимум панели задач, швы и минимум ленты
   * (`screens/chronicle/tasks-panel-geometry.ts`). Значение читается на каждом
   * `apply()`, поэтому измерение доступно после монтирования узлов.
   */
  resultsMinSize?: number | (() => number);
  /**
   * Начальная скрытость панели, когда её скрытость не запоминается
   * (`persistHidden: false`) — «Таймлапс» стартует со скрытой панелью, как
   * требует решение 17 техпроекта aa432b2b.
   */
  initialHidden?: boolean;
  /**
   * Запоминать ли скрытость в `ui_state` (по умолчанию да, как у «Структур»,
   * «Хроники» и «Событий»). `false` — скрытость задаёт только экран через
   * `initialHidden`/`setHidden`/`toggle`, а размеры по-прежнему сохраняются.
   */
  persistHidden?: boolean;
  /**
   * Не создавать плавающую кнопку `fp-toggle`: видимость переключает своя
   * кнопка экрана (верхняя панель «Таймлапса»), а каркас даёт геометрию,
   * классы и сохранение размера.
   */
  externalToggle?: boolean;
  /** Жёсткое положение панели вместо порога ширины полотна. */
  fixedPlacement?: FilterPanelPlacement;
  /**
   * Overlay-режим (волна 24, требование b7227b2b): панель лежит поверх
   * содержимого контейнера слева до нижнего края вида и не сжимает его;
   * размер задаёт CSS-переменная `--fp-panel-size` на контейнере. Контейнер
   * при этом остаётся единым `fp-host` (холст + лента + хост полосы таймлапса).
   */
  overlay?: boolean;
  /** Экран узнаёт о смене скрытости — в том числе после асинхронной загрузки. */
  onHiddenChange?: (hidden: boolean) => void;
}

/** Рукоятка каркаса панели отбора. */
export interface FilterPanelFrameHandle {
  /** Применяет состояние к DOM (после пересборки содержимого панели). */
  apply(): void;
  /** Показывает/скрывает панель (сохраняет состояние локально). */
  setHidden(hidden: boolean): void;
  /**
   * Переключает видимость панели — то же, что нажатие плавающей кнопки
   * «скрыть/показать» (задача 16df318c): экран включает глобальное действие
   * (Ctrl+Shift+O) без собственных keydown-обработчиков.
   */
  toggle(): void;
  /** Текущая скрытость панели (сразу отражает `toggle`/`setHidden`). */
  isHidden(): boolean;
  /** Текущее положение панели. */
  placement(): FilterPanelPlacement;
  /**
   * Подсветить плавающую кнопку как индикатор (например, применён отбор, а
   * панель скрыта): `true` включает класс `fp-toggle--indicator`. Без
   * плавающей кнопки (`externalToggle: true`) — no-op.
   */
  setIndicator(active: boolean): void;
  /** Отключает наблюдатель и снимает собственные узлы каркаса (уход с экрана). */
  destroy(): void;
}

/** Классы, которыми каркас помечает узлы экрана (и общий CSS). */
const HOST_CLASS = 'fp-host';
const PANEL_CLASS = 'fp-panel';
const SPLITTER_CLASS = 'fp-splitter';
const TOGGLE_CLASS = 'fp-toggle';

/** Резерв результатов по умолчанию (px) — как CSS-фолбэк `--fp-results-min`. */
const DEFAULT_RESULTS_MIN_SIZE = 160;

/**
 * Монтирует каркас панели отбора: добавляет плавающую кнопку скрытия, классы
 * положения и обработчики перетаскивания границы. Состояние читается из L4 при
 * монтировании и сохраняется при каждом изменении.
 */
export function mountFilterPanelFrame(opts: FilterPanelFrameOptions): FilterPanelFrameHandle {
  const { container, panel, splitter, stateKey } = opts;
  /**
   * Резерв результатов на текущий момент. Геттер экрана мерит фактическую
   * высоту своих узлов, поэтому читается при каждом пересчёте, а не один раз.
   */
  const resultsMinSize = (): number => {
    const raw =
      typeof opts.resultsMinSize === 'function' ? opts.resultsMinSize() : opts.resultsMinSize;
    return raw !== undefined && Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_RESULTS_MIN_SIZE;
  };
  let state: FilterPanelState = {
    ...DEFAULT_FILTER_PANEL_STATE,
    hidden: opts.initialHidden === true,
  };
  /** Экран получает onHiddenChange только при фактической смене скрытости. */
  let lastNotifiedHidden: boolean | null = null;

  container.classList.add(HOST_CLASS);
  panel.classList.add(PANEL_CLASS);
  splitter.classList.add(SPLITTER_CLASS);
  const overlay = opts.overlay === true;
  if (overlay) container.classList.add('fp-overlay');

  // Плавающая кнопка «скрыть/показать» — левый верхний угол полотна. Экран
  // с собственной кнопкой (externalToggle) её не получает.
  let toggle: HTMLButtonElement | null = null;
  let iconBox: HTMLElement | null = null;
  if (opts.externalToggle !== true) {
    toggle = el('button', TOGGLE_CLASS) as HTMLButtonElement;
    toggle.type = 'button';
    iconBox = el('span', 'fp-toggle-icon');
    toggle.append(iconBox);
    container.prepend(toggle);
  }

  const currentPlacement = (): FilterPanelPlacement =>
    opts.fixedPlacement ?? filterPanelPlacement(container.clientWidth);

  const limitsOf = (placement: FilterPanelPlacement): { min: number; max: number } => {
    const min = placement === 'top' ? (opts.minSizeTop ?? opts.minSize) : opts.minSize;
    // Размер панели не съедает результаты: верхняя граница упирается в полотно
    // минус резерв результатов (у «Дневника» — ещё и панель задач с лентой).
    if (placement === 'top') {
      const max = opts.maxSizeTop ?? opts.maxSize;
      const room = filterPanelTopLimit(container.clientHeight, resultsMinSize());
      return { min, max: Math.max(min, Math.min(max, room)) };
    }
    const room = container.clientWidth - resultsMinSize();
    // Ширина панели — не больше ПОЛОВИНЫ ПОЛОТНА вида, когда редактор
    // пришвартован слева/справа: половина (окно минус панель редактора)
    // (требование заказчика 2026-10-13; уточнено по живой проверке 2026-10-14,
    // ошибка 4258e694 п.11). Этот предел ЗАМЕНЯЕТ фиксированный `maxSize` (иначе
    // константы экранов доминировали бы над капом — блокер п.22).
    const editorPosition = store.state.editorPosition;
    const editorSide = editorPosition === 'left' || editorPosition === 'right';
    const widthCap = filterPanelWidthLimit(
      typeof window !== 'undefined' ? window.innerWidth : container.clientWidth,
      editorSide ? store.state.editorW : 0,
    );
    return { min, max: Math.max(min, Math.min(room, widthCap)) };
  };

  /** Размер панели для положения: своё значение, иначе миграционное, иначе CSS. */
  const sizeFor = (placement: FilterPanelPlacement): number | null => {
    if (placement === 'top') return state.height;
    return state.width ?? opts.legacySize?.() ?? null;
  };

  const persist = (): void => {
    const networkId = store.state.networkId;
    if (networkId === null) return;
    void etn.ui.setState(networkId, stateKey, serializeFilterPanelState(state)).catch(() => undefined);
  };

  const renderToggle = (placement: FilterPanelPlacement): void => {
    if (toggle === null || iconBox === null) return;
    const visible = !state.hidden;
    toggle.setAttribute('aria-pressed', visible ? 'true' : 'false');
    toggle.classList.toggle('pressed', visible);
    iconBox.replaceChildren(svgIcon(visible ? 'x' : 'filter'));
    setTooltip(
      toggle,
      visible ? t('filterPanel.hidePanelView') : t('filterPanel.showPanelView'),
    );
    toggle.setAttribute('aria-label', visible ? t('filterPanel.hidePanelView') : t('filterPanel.showPanelView'));
    toggle.dataset['placement'] = placement;
  };

  /** Размер панели: обычный flex-basis или CSS-переменная overlay-контейнера. */
  const applyPanelSize = (size: number | null): void => {
    if (overlay) {
      panel.style.removeProperty('flex-basis');
      // Волна 24 (замечание 2 приёмки a1b2ea26): в overlay-режиме панель не
      // шире полотна вида — в узком окне 300px-панель выходила за правый край,
      // а её шов оказывался под соседней панелью редактора. Ширина зажимается
      // на каждом apply() (ResizeObserver ловит ресайз), сохранённый размер
      // state не меняется — на широком полотне вернётся своё значение.
      const width = clampOverlayPanelWidth(size, container.clientWidth);
      container.style.setProperty('--fp-panel-size', `${width}px`);
      return;
    }
    if (size === null) {
      panel.style.removeProperty('flex-basis');
    } else {
      panel.style.flexBasis = `${size}px`;
    }
  };

  const apply = (): void => {
    const placement = currentPlacement();
    // Тот же резерв, что у границ перетаскивания, — в CSS: до первого драга
    // высоту панели ограничивает `max-height` в `filter-panel.css`, а не
    // inline-`flex-basis` (у панели ещё нет сохранённого размера).
    container.style.setProperty('--fp-results-min', `${resultsMinSize()}px`);
    container.classList.toggle('fp-side', !state.hidden && placement === 'side');
    container.classList.toggle('fp-top', !state.hidden && placement === 'top');
    container.classList.toggle('fp-hidden', state.hidden);
    panel.classList.toggle('fp-side', !state.hidden && placement === 'side');
    panel.classList.toggle('fp-top', !state.hidden && placement === 'top');
    splitter.classList.toggle('fp-side', !state.hidden && placement === 'side');
    splitter.classList.toggle('fp-top', !state.hidden && placement === 'top');
    splitter.hidden = state.hidden;
    // Доступное имя и подсказка — по оси панели (положение меняется на ходу):
    // разделитель фокусируем и управляется стрелками (lib/ui/splitter).
    splitter.title = t('splitter.resizeHint');
    splitter.setAttribute(
      'aria-label',
      placement === 'top'
        ? t('splitter.resizeAriaVertical')
        : t('splitter.resizeAriaHorizontal'),
    );

    const size = sizeFor(placement);
    if (size === null) {
      applyPanelSize(null);
    } else {
      const { min, max } = limitsOf(placement);
      applyPanelSize(clampFilterPanelSize(size, min, max));
    }
    renderToggle(placement);
    if (lastNotifiedHidden !== state.hidden) {
      lastNotifiedHidden = state.hidden;
      opts.onHiddenChange?.(state.hidden);
    }
  };

  const setHidden = (hidden: boolean): void => {
    state = { ...state, hidden };
    apply();
    persist();
  };

  // Кнопка, программный `setHidden` и `toggle()` меняют скрытость одной
  // функцией — состояние, DOM и сохранение не расходятся.
  if (toggle !== null) {
    toggle.addEventListener('click', () => {
      setHidden(!state.hidden);
    });
  }

  // Перетаскивание границы ведёт общий компонент `lib/ui/splitter`
  // (задача 50f57b82): каркас задаёт только политику — ось по положению
  // панели (боковое меняет ширину, верхнее — высоту), диапазон экрана и
  // сохранение измеренного размера в своё поле состояния.
  let placementAtStart: FilterPanelPlacement = 'side';
  wireSplitter(splitter, {
    plan: () => {
      if (state.hidden) return null;
      placementAtStart = currentPlacement();
      const rect = panel.getBoundingClientRect();
      const { min, max } = limitsOf(placementAtStart);
      return {
        axis: placementAtStart === 'top' ? 'y' : 'x',
        start: placementAtStart === 'top' ? rect.height : rect.width,
        min,
        max,
      };
    },
    apply: (value) => {
      applyPanelSize(value);
    },
    commit: () => {
      const measured =
        placementAtStart === 'top' ? panel.getBoundingClientRect().height : panel.getBoundingClientRect().width;
      const { min, max } = limitsOf(placementAtStart);
      const size = clampFilterPanelSize(measured, min, max);
      state =
        placementAtStart === 'top' ? { ...state, height: size } : { ...state, width: size };
      apply();
      persist();
    },
  });

  // Положение зависит от ширины полотна: пересчитываем на каждом ресайзе
  // (окна, панели редактора, полосы выделения) — без перезапуска.
  const observer = new ResizeObserver(() => apply());
  observer.observe(container);

  const reload = async (): Promise<void> => {
    const networkId = store.state.networkId;
    if (networkId === null) {
      apply();
      return;
    }
    const raw = await etn.ui.getState(networkId, stateKey).catch(() => null);
    const saved = parseFilterPanelState(raw);
    state =
      opts.persistHidden === false
        ? { ...saved, hidden: opts.initialHidden === true }
        : saved;
    apply();
  };

  apply();
  void reload();

  return {
    apply,
    placement: currentPlacement,
    setHidden,
    toggle: () => {
      setHidden(!state.hidden);
    },
    isHidden: () => state.hidden,
    setIndicator: (active: boolean) => {
      toggle?.classList.toggle('fp-toggle--indicator', active);
    },
    destroy: () => {
      observer.disconnect();
      toggle?.remove();
    },
  };
}
