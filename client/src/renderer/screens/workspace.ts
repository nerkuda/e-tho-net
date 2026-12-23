/**
 * Workspace layout (H1, 08-ui-spec.md §1, §16, workplan Q3):
 *
 * ```
 * ┌──────────────────────────────────────────────────────────────────┐
 * │ [Tab1 *][Tab2][Tab3][+] [▾N]                       [👤 User ▾]   │ ← top row (Q3)
 * ├──────────────────────────────────────────────────────────────────┤
 * │ [🗺][🌳][📜][🕓] [▾ Слой] [📌 закреплённые…]        [🌐 Мыслесеть] │ ← toolbar (виды)
 * ├──────────────────────────────────────────────────────────────────┤
 * │ [Поиск…]                                                  (карта)│
 * ├─────────┬──────────────────────────────────────────────┬────────┤
 * │ выделен.│                 холст (зоны)                 │ редак. │
 * ├─────────┴──────────────────────────────────────────────┴────────┤
 * │ Статус-бар: индикатор • история • счётчик • масштаб • последнее      │
 * │            событие • индикатор конфликта                              │
 * └──────────────────────────────────────────────────────────────────┘
 * ```
 *
 * The module owns the chrome (toolbar/status bar/containers). Content modules
 * (canvas H4, editor H8, search H13, selection H16, history H7, pinned L18)
 * mount into the exposed hosts; the toolbar/status bar re-render from the
 * shared store. С фазой Q верхняя строка (`top-row`) содержит tab-strip и
 * user-меню; подменю работы с мыслесетью переехало в toolbar видов (Q3-bugfix).
 */

import { BASE_LAYER_ID } from '@etn/shared';

import { div, el, setTooltip, span } from '../lib/dom.js';
import { openResultFailure } from '../lib/main-failure.js';
import { t } from '../lib/i18n.js';
import { etn } from '../lib/etn.js';
import { activeServerMaintenanceText } from '../lib/server-maintenance-text.js';
import { mountStatusMessage, unmountStatusMessage } from '../lib/status-message.js';
import { initUpdateBanner, createUpdateBannerHost } from '../lib/update-banner.js';
import { svgIcon } from '../lib/ui/icon.js';
import { setZoomIndicator, zoomIndicator } from '../lib/ui/zoom-indicator.js';
import { declarePanel, removePanel } from '../lib/ui/panel-nav.js';
import { bindStripNav } from '../lib/ui/strip-nav.js';
import { todayLocal } from '../lib/dates.js';
import {
  store,
  getRtStatus,
  getRtStatusDetail,
  type RtStatus,
  type RtStatusDetail,
} from '../state.js';
import type { ServerMaintenanceDto } from '../../main/ipc/contract.js';
import { wireNetMenu, wireUserMenu } from './workspace-menus.js';
import {
  LAYER_ROW_EVENTS,
  initLayerOverridesTracking,
  openDiffDialog,
  wireLayerMenu,
} from './layers.js';
import { onRoutedRealtimeEvent } from '../lib/live/event-router.js';
import { mountCanvas } from '../canvas/canvas.js';
import { mountHistoryBar } from './history-bar.js';
import { editorPanelEntryTarget, mountEditor } from '../editor/editor.js';
import { mountEditorResizer } from './editor-resizer.js';
import { mountEventAreaResizer } from './event-area-resizer.js';
import { mountSelectionResizer, mountUsageResizer } from './selection-resizer.js';
import {
  clampEventAreaW,
  layerMenuLabelFallback,
  layerMenuTooltip,
  truncateLayerMenuLabel,
} from '../lib/pure.js';
import { hidePanel as hideSearchPanel, mountSearch } from '../search/search.js';
import { bindSearchRowLinkFilter } from '../canvas/link-filter-dialog.js';
import { mountSelection } from '../selection/selection.js';
import { mountUsagePanel } from './usage-panel.js';
import { mountStructures } from './structures/structures.js';
import { mountChronicle, openChronicleDay } from './chronicle/chronicle.js';
import { mountReminderTodayBadge } from './chronicle/reminder-badge.js';
import { mountTimelapse } from './timelapse/timelapse.js';
import { mountActivity } from './activity/activity.js';
import { mountPublications } from './publications/publications.js';
import { setActiveView } from './active-view.js';
import { canvasFreeArea } from '../lib/canvas-free-area.js';
import { paletteSurfaceHost, setPaletteSurfaceHost } from '../lib/palette-surface-host.js';
import type { PaletteSurface } from '../lib/palette-surface.js';
import { mountPinnedBar } from './pinned-bar.js';
import { mountPicker } from './tabs/picker.js';
import { closeTab, mountTabStrip } from './tabs/tabs.js';
import { iconButton, setButtonActive, uiButton } from '../lib/ui/button.js';
import { splitterElement } from '../lib/ui/splitter.js';
import { fieldInput } from '../lib/ui/field.js';
import { logUiEvent } from '../lib/ui-log.js';

/** Hosts exposed to the content modules. */
export interface WorkspaceHandles {
  root: HTMLElement;
  /** Toolbar dropdown for the open network (members/leave/types/settings). */
  netMenuButton: HTMLButtonElement;
  /** Toolbar dropdown for change layers (S11): its label IS the current layer. */
  layerMenuButton: HTMLButtonElement;
  layerMenuLabel: HTMLSpanElement;
  userMenuButton: HTMLButtonElement;
  userMenuLabel: HTMLSpanElement;
  /** View switcher segment (L15/L20, задача f27809d0): map / structures / chronicle / timelapse / publications / activity. */
  mapViewButton: HTMLButtonElement;
  structuresViewButton: HTMLButtonElement;
  chronicleViewButton: HTMLButtonElement;
  activityViewButton: HTMLButtonElement;
  /** View switcher button of the «Таймлапс» view (задача f94af44b, требование 7c98ebca). */
  timelapseViewButton: HTMLButtonElement;
  /** View switcher button of the «Публикации» view (0.11.1). */
  publicationsViewButton: HTMLButtonElement;
  /** Pinned-thoughts panel host in the toolbar (L18). */
  pinnedHost: HTMLElement;
  /** Search row of the map view (L18): the search input, under the top bar. */
  searchRow: HTMLElement;
  /** Search input (H13, lives in the map-view search row). */
  searchInput: HTMLInputElement;
  /** Drop panel under the search row: search results + settings zone (H13). */
  searchHost: HTMLElement;
  /** Left selection panel (H16). */
  selectionHost: HTMLElement;
  /** Center canvas (H4–H6). */
  canvasHost: HTMLElement;
  /** Structures view host (L15, 08-ui-spec.md §15). */
  structuresHost: HTMLElement;
  /** Chronicle view host (L20, 08-ui-spec.md §17). */
  chronicleHost: HTMLElement;
  /** Timelapse view host (задача f94af44b, волна 1 ТП aa432b2b). */
  timelapseHost: HTMLElement;
  /** Activity-feed view host (задача f27809d0 «События», элемент UI 8cd9ad55). */
  activityHost: HTMLElement;
  /** Публикации view host (0.11.1, элемент интерфейса 1eecd988). */
  publicationsHost: HTMLElement;
  /** Editor container (H8–H12). */
  editorHost: HTMLElement;
  /** Status bar cells. */
  historyHost: HTMLElement;
  countsLabel: HTMLSpanElement;
  eventLabel: HTMLSpanElement;
  conflictHost: HTMLElement;
  /** Re-applies editor position + indicator from the store. */
  refresh(): void;
}

let current: WorkspaceHandles | null = null;

/**
 * Teardown-хендлы модулей, смонтированных `buildWorkspace`. Каждый `mountX`
 * возвращает функцию снятия своих глобальных подписок/наблюдателей; их
 * обязательно вызывать перед пересборкой рабочего пространства, иначе живые
 * подписки накапливаются между монтированиями и каждое событие стора
 * обрабатывается N раз (ошибка 37b713de).
 */
const teardowns: Array<() => void> = [];

/** Регистрирует teardown модуля, смонтированного `buildWorkspace`. */
export function onWorkspaceTeardown(fn: () => void): void {
  teardowns.push(fn);
}

/**
 * Снимает смонтированное рабочее пространство: вызывает все зарегистрированные
 * teardown-хендлы и сбрасывает модульные ссылки. Зовётся `showScreen` ПЕРЕД
 * `clear(root)` — модули обязаны отпустить свои подписки/наблюдатели до того,
 * как их DOM будет уничтожен. Идемпотентна: повторный вызов ничего не делает.
 */
export function teardownWorkspace(): void {
  for (const fn of teardowns.splice(0)) {
    try {
      fn();
    } catch (err) {
      // Teardown is best-effort: one failing handle must not block the rest.
      // The failure itself is diagnostic — surface it in the client journal
      // (fire-and-forget, `ui.workspace.teardown_failed`; 08-ui-spec.md §9.7).
      logUiEvent('ui.workspace.teardown_failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  current = null;
}

/** Returns the mounted workspace handles (null before the first build). */
export function getWorkspace(): WorkspaceHandles | null {
  return current;
}

/**
 * Декларация экранной панели «Строка поиска карты» (`workspace.search`).
 *
 * Экспортируется отдельно, чтобы тест панельной навигации проверял РЕАЛЬНУЮ
 * декларацию, а не собственный дабл (задача 4c1d1fa6, требование 6): цель
 * входа в панель — ПОЛЕ ввода, а не кнопка-воронка фильтра, вставленная в
 * строку после поля. Прыжок `panel.jump.search` и вход по F6 идут одним путём
 * `firstFocusable` (`lib/ui/panel-nav.ts`).
 */
export function declareSearchPanelRow(root: HTMLElement, input: HTMLInputElement): void {
  declarePanel({
    id: 'workspace.search',
    labelKey: 'panel.workspace.search',
    root,
    // Строка поиска принадлежит карте (L18): в других видах её нет в дереве.
    isHidden: () => store.state.activeView !== 'map',
    firstFocusable: () => input,
  });
}

/** Visible status glyph: colour class, short caption and the tooltip. */
export interface StatusGlyph {
  cls: string;
  text: string;
  title: string;
}

/**
 * Status indicator colour class, visible caption and tooltip per realtime
 * status (§11, L13, defect de34b35b; замечания заказчика после проверки GUI).
 *
 * The caption is deliberately short — the server name lives in the tooltip
 * (`serverLabel` = label of the active profile, fallback host). Yellow covers
 * every "link is not usable right now" state (`connecting`, `suspect`,
 * `reconnecting`, planned restart), red is the 60 s `offline`, neutral is
 * `idle` (no network open — not a failure).
 *
 * Обслуживание сервера (задача 479e37ed) важнее статуса сокета: пока main
 * подтверждает `serverMaintenance`, показатель говорит «Сервер: обновление»
 * и НЕ показывает «Нет соединения»/«Сервер недоступен» — это штатная
 * остановка на обновление, а не авария. Срок до возврата — в тултипе.
 */
export function statusGlyph(
  status: RtStatus,
  detail?: RtStatusDetail | null,
  serverLabel?: string | null,
  maintenance?: ServerMaintenanceDto | null,
): StatusGlyph {
  const label = serverLabel?.trim() ?? '';
  const named = label !== '';
  if (maintenance !== null && maintenance !== undefined && maintenance.active === true) {
    return {
      cls: 'warn',
      text: t('realtime.status.serverMaintenance'),
      title: activeServerMaintenanceText(maintenance),
    };
  }
  switch (status) {
    case 'connected':
      return {
        cls: 'ok',
        text: t('realtime.status.connected'),
        title: named ? t('realtime.tip.connected', label) : t('realtime.tip.connectedGeneric'),
      };
    case 'connecting':
      return {
        cls: 'warn',
        text: t('realtime.status.connecting'),
        title: named ? t('realtime.tip.connecting', label) : t('realtime.tip.connectingGeneric'),
      };
    case 'suspect':
      return {
        cls: 'warn',
        text: t('realtime.status.suspect'),
        title: named ? t('realtime.tip.recovering', label) : t('realtime.tip.recoveringGeneric'),
      };
    case 'reconnecting':
      return {
        cls: 'warn',
        // Planned server restart shares the caption; the tooltip is the same
        // «try to restore» wording (customer wording table).
        text:
          detail === 'server-restart'
            ? t('realtime.status.serverRestart')
            : t('realtime.status.reconnecting'),
        title: named ? t('realtime.tip.recovering', label) : t('realtime.tip.recoveringGeneric'),
      };
    case 'offline':
      return {
        cls: 'bad',
        text: t('realtime.status.offline'),
        title: t('realtime.tip.offline'),
      };
    default:
      // `idle` — no open network is a neutral state, not a failure.
      return { cls: '', text: t('realtime.status.idle'), title: t('realtime.tip.idle') };
  }
}

/** Applies `editor_position` (left/right/top/bottom/hidden) to the body. */
function applyEditorPosition(body: HTMLElement, pos: string): void {
  const valid = ['left', 'right', 'top', 'bottom', 'hidden'];
  body.dataset['editorPos'] = valid.includes(pos) ? pos : 'right';
}

/** Builds and mounts the workspace chrome. */
export function buildWorkspace(): HTMLElement {
  const root = div('workspace');

  // --- toolbar ---------------------------------------------------------------
  const toolbar = div('toolbar');

  // Network menu (Q3-bugfix, 08-ui-spec.md §8.1; задача a0cdd731): прижато к
  // ПРАВОМУ краю строки меню мыслесети (полоса закреплённых мыслей растягивается
  // и оттесняет его вправо). Метка фиксирована («Мыслесеть») — имя открытой
  // мыслесети показывает активная вкладка.
  const netMenuButton = uiButton({ role: 'ghost', title: t('workspace.netMenu.title') });
  netMenuButton.append(
    svgIcon('network'),
    span(t('workspace.networkLabel'), 'tb-label'),
    svgIcon('chevron-down', 12),
  );

  // Layer menu (S11, 08-ui-spec.md §8.2; задача a0cdd731): идёт сразу после
  // закладок экранов, сам состав меню не меняется. Метка — заголовок текущего
  // слоя сессии («Основа» по умолчанию), поэтому меню само служит постоянным
  // индикатором «где я» (§10.3). Метка обрезается до 32 кодпоинтов, а полное
  // имя слоя несёт тултип кнопки (задача 4388305f): refresh() ниже выставляет
  // и то, и другое.
  const layerMenuButton = uiButton({ role: 'ghost', title: layerMenuLabelFallback() });
  const layerMenuLabel = span(layerMenuLabelFallback(), 'tb-label');
  layerMenuButton.append(svgIcon('layers'), layerMenuLabel, svgIcon('chevron-down', 12));

  // View switcher (L15, 08-ui-spec.md §15.1; задача a0cdd731): ПЕРВАЯ группа
  // строки меню мыслесети — закладки-ярлыки экранов. Класс `view-tab` даёт
  // «блокнотную» рамку закладок, относительные размеры и разделители
  // (styles/layout.css): скруглены только верхние углы, активная подсвечена
  // рамкой цвета выделения и сливается с экраном ниже. Закладки стоят вплотную
  // (общий `.view-switch` без gap), чтобы вертикальные границы были между ними,
  // а не в воздухе.
  const mapViewButton = iconButton({
    icon: svgIcon('mindmap'),
    title: t('workspace.view.map'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('map'),
  });

  const structuresViewButton = iconButton({
    icon: svgIcon('tree'),
    title: t('workspace.view.structures'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('structures'),
  });

  const chronicleViewButton = iconButton({
    icon: svgIcon('calendar-month'),
    title: t('workspace.view.chronicle'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('chronicle'),
  });
  // Бейдж «сегодня» на закладке «Дневник» (0.16.1, элемент 23887005): число —
  // напоминания сегодня + просрочки, ноль — скрыт, клик — «Дневник» на сегодня.
  onWorkspaceTeardown(
    mountReminderTodayBadge(chronicleViewButton, {
      openToday: () => {
        void openChronicleDay(todayLocal());
      },
    }),
  );

  // Таймлапс (задача f94af44b, требование 7c98ebca): отдельный вид между
  // «Дневником» и «Публикациями». Иконка — `rotate-ccw` (стрелка назад по
  // времени): иконка `history` из набора удалена (сторож закладок), `network`
  // занята меню мыслесети; новых значков обвязки волна 1 не заводит.
  const timelapseViewButton = iconButton({
    icon: svgIcon('rotate-ccw'),
    title: t('workspace.view.timelapse'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('timelapse'),
  });

  // Activity-feed view button (задача f27809d0 «События»): fourth view
  // showing the network's `activity_log` (lenta from `GET /activity`).
  const activityViewButton = iconButton({
    icon: svgIcon('activity'),
    title: t('workspace.view.activity'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('activity'),
  });

  // Publications view button (0.11.1): library of publications. Иконка — не
  // «слои» (дублировала меню слоёв, ошибка af076f53): «раскрытая книга»
  // (`value-publication`, lucide book-open) — тот же смысл «публикации/документ».
  const publicationsViewButton = iconButton({
    icon: svgIcon('value-publication'),
    title: t('workspace.view.publications'),
    role: 'ghost',
    class: 'view-tab',
    onClick: () => setActiveView('publications'),
  });

  // Порядок закладок экранов (требование 7c98ebca): «Карта мыслей»,
  // «Структуры мыслей», «Дневник», «Таймлапс», «Публикации», «События»
  // (ошибка af076f53 — «Публикации» между «Дневником» и «Событиями»).
  const viewSwitch = div('view-switch');
  viewSwitch.append(
    mapViewButton,
    structuresViewButton,
    chronicleViewButton,
    timelapseViewButton,
    publicationsViewButton,
    activityViewButton,
  );

  // Pinned-thoughts panel (L18, 08-ui-spec.md §16): right after the view
  // switcher, visible in both views.
  const pinnedHost = div('pinned-bar');

  // The search row belongs to the map view (L18): it sits under the top bar
  // and hides in the structures view, which replaces canvas + search with its
  // own space.
  const searchInput = fieldInput({ extraClass: 'search-input', bare: true });
  // Глобальный поиск вызывается по Ctrl+Shift+F (0.12.1, задача 045f98db,
  // требование 778e13f4): Ctrl+F закреплён за поиском внутри текстового поля.
  searchInput.placeholder = t('actions.searchShortcut', 'Ctrl+Shift+F');
  setTooltip(searchInput, t('workspace.searchPlaceholder'));

  // The drop-panel settings gear used to sit here (задача a3247f84, 0.8.2);
  // it moved into the panel as the funnel toggle in its top corner.
  //
  // Кнопка-воронка фильтра типов связей — в строке поиска, у правого края
  // холста (задача 4c1d1fa6, ADR d5430278): она действует на весь холст, а не
  // на мысль в фокусе, поэтому не живёт в полосе отборов и доступна всегда.
  // Биндер — `canvas/link-filter-dialog.ts` (политика закрывающего клика).
  //
  // Индикатор масштаба карты (задача b56fe330) — третий элемент строки, сразу
  // справа от воронки: порядок «поле → фильтр → масштаб». Прежде он жил в
  // статус-баре и был виден на всех экранах, включая те, где масштаб ни о чём
  // не говорит. Разметка и общий вид — помощник `lib/ui/zoom-indicator.ts`
  // (задача 62ad518e): тот же индикатор живёт в строке итогов «Структур».
  // Значение пишет `refresh()` из `canvasZoom`; на карте виден всегда, без
  // мысли в фокусе. Строка скрывается вместе с картой (`refresh`).
  const zoomLabel = zoomIndicator(store.state.canvasZoom, 'search-row-zoom');
  const searchRow = div('search-row');
  searchRow.append(searchInput, bindSearchRowLinkFilter(), zoomLabel);

  const userMenuButton = uiButton({ role: 'ghost', title: t('workspace.userMenu.title') });
  const userMenuLabel = span('—', 'tb-label');
  userMenuButton.append(svgIcon('user'), userMenuLabel, svgIcon('chevron-down', 12));

  // Строка меню мыслесети (задача a0cdd731), слева направо: закладки экранов,
  // меню слоя, полоса закреплённых мыслей, меню «Мыслесеть» (прижато вправо —
  // полоса закреплённых растягивается и оттесняет его). Меню «бутерброд» (☰)
  // упразднено: показ/скрытие редактора переехало в меню «Мыслесеть».
  toolbar.append(viewSwitch, layerMenuButton, pinnedHost, netMenuButton);

  // Стрелки по полосе и ↓ на кнопках-меню (решение заказчика 2026-11-28,
  // задача 02a99e32): ←/→ переводят фокус по кнопкам полосы (а не Tab), ↓ на
  // кнопке, раскрывающей меню, открывает его. Сами меню обслуживает
  // `lib/menu.ts` (профиль по умолчанию у полосных меню).
  for (const trigger of [netMenuButton, layerMenuButton]) {
    trigger.dataset['menuTrigger'] = '1';
  }
  onWorkspaceTeardown(
    bindStripNav({
      root: toolbar,
      items: () =>
        Array.from(toolbar.querySelectorAll<HTMLElement>('button, a[href], [tabindex="0"]')),
      opensMenu: (item) =>
        item.hasAttribute('data-menu-trigger') || item.classList.contains('pinned-more'),
    }),
  );

  // --- top row (Q3) — tab strip + user menu ----------------------------------
  // Mounts the tab strip; the user menu lives here. The network menu used to
  // sit in this row (Q3); it moved into the toolbar (Q3-bugfix). The «Вид»
  // (☰) menu was removed in задача a0cdd731 — its commands moved to the
  // «Мыслесеть»/user menus.
  const tabStripHost = div('tab-strip-host');
  const topRow = div('top-row');
  const topRight = div('top-right');
  topRight.append(userMenuButton);
  topRow.append(tabStripHost, topRight);
  onWorkspaceTeardown(mountTabStrip(tabStripHost));

  // --- search drop panel -----------------------------------------------------
  // Строка поиска и панель результатов принадлежат ХОЛСТУ (задача 4c1d1fa6,
  // ADR d5430278): монтируются его детьми после `mountCanvas` (тот очищает
  // хост), поэтому живут в границах `.canvas` и обрезаются его
  // `overflow: hidden`. Прежнее размещение — прямыми детьми корня рабочей
  // области — растягивало строку над редактором и выпускало панель за холст.
  const searchHost = div('search-panel hidden');

  // --- body -------------------------------------------------------------------
  const body = div('workspace-body');
  const selectionHost = div('selection-panel hidden');
  // Панель использования (спека f7623077): в потоке, после дока редактора
  // слева, со своей шириной `--usage-w`. Плавающая панель выделения (ошибка
  // 265c3214) её не сдвигает, а встаёт сразу правее.
  const usageHost = div('usage-panel hidden');
  // Every view hangs its content host off the body next to the editor. The
  // shared `view-host` marker is the single anchor the dock-order rules
  // (`styles/layout.css`) key on — the editor position is a global setting and
  // must move the content the same way on the map, structures, chronicle and
  // activity views (ошибка 477fd133). A new view host MUST carry the marker,
  // otherwise the editor's dock order silently stops applying to it.
  const canvasHost = div('canvas view-host');
  const structuresHost = div('structures hidden view-host');
  const chronicleHost = div('chronicle hidden view-host');
  // Таймлапс (задача f94af44b, требование bd2c865a): хост несёт класс `canvas`
  // — фон вида совпадает с фоном карты во всех трёх вариантах настройки
  // `canvas_background` (общие модули `canvas-background.ts`/`wallpaper.ts`,
  // правила `styles/canvas.css` привязаны к `.canvas`); своего CSS-класса под
  // фон не заводится.
  const timelapseHost = div('canvas timelapse-host hidden view-host');
  const activityHost = div('activity hidden view-host');
  const publicationsHost = div('publications-host hidden view-host');
  const editorHost = div('editor hidden');
  // Draggable splitter between canvas and editor (08-ui-spec.md §6.1). Positioned
  // absolutely on the canvas/editor seam via the --editor-w/--editor-h variables.
  // The element comes from the shared `lib/ui/splitter` component (задача
  // 50f57b82); its drag is wired in `editor-resizer.ts`.
  const editorResizer = splitterElement('editor-resizer hidden');
  // Draggable splitter between the selection panel and the canvas (08-ui-spec.md
  // §5). Панель — плавающий слой (ошибка 265c3214): шов считается от
  // `--selection-left` (док редактора слева + панель использования) +
  // `--selection-w` — правила в `styles/layout.css`.
  const selectionResizer = splitterElement('selection-resizer hidden');
  // Сплиттер панели использования — та же механика (lib/ui/splitter),
  // ширина в `window_layout.u`.
  const usageResizer = splitterElement('usage-resizer hidden');
  body.append(
    selectionHost,
    usageHost,
    canvasHost,
    structuresHost,
    chronicleHost,
    timelapseHost,
    activityHost,
    publicationsHost,
    editorHost,
    editorResizer,
    selectionResizer,
    usageResizer,
  );

  // Контейнеры поверхностей палитры команд (задача b6f37215): рамка-источник
  // повторяет прямоугольник ВСЕЙ области вида (для «Публикаций» — библиотека и
  // чтение, для «Дневника» — лента и панель задач) либо редактора — тем же
  // правилом `paletteSurfaceFor`, что и состав палитры. Регистрация — по
  // «правилу аналогов» `lib/screen-thought-source.ts`; собственного перечня
  // панелей нет, ключ — общий `PaletteSurface`.
  const paletteSurfaceHosts: ReadonlyArray<readonly [PaletteSurface, HTMLElement]> = [
    ['map', canvasHost],
    ['structures', structuresHost],
    ['chronicle', chronicleHost],
    ['timelapse', timelapseHost],
    ['activity', activityHost],
    ['publications', publicationsHost],
    ['editor', editorHost],
  ];
  for (const [surface, host] of paletteSurfaceHosts) setPaletteSurfaceHost(surface, host);
  onWorkspaceTeardown(() => {
    for (const [surface, host] of paletteSurfaceHosts) {
      // Снимаем только собственную регистрацию: пересборка рабочего стола могла
      // уже поставить контейнер нового кадра.
      if (paletteSurfaceHost(surface) === host) setPaletteSurfaceHost(surface, null);
    }
  });

  // Q5: full-body placeholder shown when the active tab is inaccessible
  // (08-ui-spec.md §1.1). It subscribes to the store and toggles visibility on
  // every change of `activeTabId`/`inaccessibleTabIds`.
  const placeholderHost = div('workspace-placeholder hidden');
  body.append(placeholderHost);
  mountInaccessiblePlaceholder(placeholderHost);

  // Q-bugfix: the «+» tab opens a network picker overlay that lives inside
  // the workspace body. The top-row (with the tab strip) stays visible
  // above it, so the user can cancel by clicking any other tab.
  const pickerHost = div('workspace-picker hidden');
  body.append(pickerHost);
  onWorkspaceTeardown(mountPicker(pickerHost));

  // --- status bar ------------------------------------------------------------
  const statusbar = div('statusbar');

  const statusLeft = span('', 'status-light');
  // Visible status caption (defect de34b35b; замечания заказчика после
  // проверки GUI). The dot and the caption form ONE unit `.sb-status` and
  // live in the right `event-area`, immediately after the splitter, pinned
  // to its left edge. The caption width is reserved in CSS so the counts and
  // the event text do not shift when the status text changes.
  const statusText = span('', 'sb-status-text');
  const sbStatus = div('sb-status');
  sbStatus.append(statusLeft, statusText);
  // Зона сообщений статусной строки (задача 28d22b8a): рутинные подтверждения
  // клиента («сохранено», «скопировано») справа от индикации сервера. Одно
  // сообщение — новое заменяет предыдущее, TTL — `lib/status-message.ts`.
  const sbMessage = span('', 'sb-item sb-message');
  // Зона сообщений — живой регион (требование ea1f9ac0): `role="status"` и
  // `aria-live="polite"`, чтобы смена текста озвучивалась без переноса фокуса.
  sbMessage.setAttribute('role', 'status');
  sbMessage.setAttribute('aria-live', 'polite');
  // Zoom indicator moved to the map search row (задача b56fe330) — it is not a
  // status-bar item any more: the bar starts with the history strip.
  const historyHost = div('history-bar');
  // Drag-resize splitter on the seam between the history strip and the
  // right-most status-bar region. Dragging it changes the event-area width
  // (counts + last realtime event text) by writing `--event-area-w` on the
  // status bar. Cursor is set by `.event-area-resizer` so the affordance is
  // visible without JS on every render.
  const eventAreaResizer = splitterElement('event-area-resizer');
  setTooltip(eventAreaResizer, t('workspace.eventArea.resize'));
  // Fixed-width region of the status bar: connection indicator (dot +
  // caption), thought counts and the last realtime event text. The history
  // strip lives OUTSIDE this container so it no longer repaints when a
  // realtime event arrives and the event text reflows.
  const eventArea = div('event-area');
  const countsLabel = span('', 'sb-item sb-counts');
  const eventLabel = span('', 'sb-item sb-event');
  eventArea.append(sbStatus, sbMessage, countsLabel, eventLabel);
  const conflictHost = div('sb-conflict hidden');
  const conflictText = span(t('workspace.conflict.changed'));
  conflictHost.append(svgIcon('alert', 14), conflictText);
  const showConflictButton = el('button', 'link-btn', t('workspace.conflict.show'));
  showConflictButton.type = 'button';
  conflictHost.append(showConflictButton);

  // Status-bar order (замечания заказчика после проверки GUI): history,
  // splitter, event area (indicator + caption first, flush left), conflict.
  // Масштаба здесь нет — он переехал в строку поиска карты (задача b56fe330).
  statusbar.append(historyHost, eventAreaResizer, eventArea, conflictHost);

  // --- баннер рекомендованной версии клиента (ed068706, задача b57910b5) ----
  // Ненавязчивая полоса над статус-баром. Показом владеет lib/update-banner.ts
  // — единственная точка напоминания (сторож guard-update-banner).
  const updateBannerHost = createUpdateBannerHost();

  root.append(topRow, toolbar, body, updateBannerHost, statusbar);

  const handles: WorkspaceHandles = {
    root,
    netMenuButton,
    layerMenuButton,
    layerMenuLabel,
    userMenuButton,
    userMenuLabel,
    mapViewButton,
    structuresViewButton,
    chronicleViewButton,
    timelapseViewButton,
    activityViewButton,
    publicationsViewButton,
    pinnedHost,
    searchRow,
    searchInput,
    searchHost,
    selectionHost,
    canvasHost,
    structuresHost,
    chronicleHost,
    timelapseHost,
    activityHost,
    publicationsHost,
    editorHost,
    historyHost,
    countsLabel,
    eventLabel,
    conflictHost,
    refresh,
  };
  current = handles;

  // Toolbar dropdown menus (H3/H18), canvas (H4), history (H7), editor (H8),
  // search (H13), structures view (L15).
  wireNetMenu(handles);
  wireLayerMenu(handles);
  // Live override marking (08-ui-spec.md §2.2): the canvas badge appears the
  // moment a layer write happens, not on the next layer/tab switch.
  initLayerOverridesTracking();
  wireUserMenu(handles);
  onWorkspaceTeardown(mountCanvas(canvasHost));
  // Строка поиска и панель результатов — дети контейнера холста (задача
  // 4c1d1fa6, ADR d5430278): строка — первый flex-ребёнок `.canvas`, панель —
  // absolute-ребёнок, поэтому обе обрезаны границами холста и не наезжают на
  // редактор. Монтирование ПОСЛЕ `mountCanvas` обязательно — он очищает хост.
  canvasHost.prepend(searchRow);
  canvasHost.append(searchHost);
  onWorkspaceTeardown(mountHistoryBar(historyHost));
  onWorkspaceTeardown(mountPinnedBar(pinnedHost));
  mountEditor(editorHost);
  mountEditorResizer(editorResizer, body);
  mountSelectionResizer(selectionResizer, body);
  mountUsageResizer(usageResizer, body);
  mountEventAreaResizer(eventAreaResizer, statusbar);
  // Зона сообщений статусной строки живёт ровно столько, сколько статус-бар:
  // teardown отпускает узел и гасит таймер TTL (задача 28d22b8a).
  mountStatusMessage(sbMessage);
  onWorkspaceTeardown(unmountStatusMessage);
  // Баннер рекомендованной версии (ed068706): подписка на вердикт совместимости
  // снимается вместе с рабочим пространством; «Позже» и открытие страницы
  // релиза — внутри модуля.
  onWorkspaceTeardown(
    initUpdateBanner(updateBannerHost, {
      getState: () => ({
        compatibility: store.state.compatibility,
        authenticated: store.state.me !== null,
      }),
      subscribe: (listener) => store.subscribe(listener),
      // Страница релиза клиента — через `client-update.ts` (задача 61cec451).
      openExternal: async (url) => {
        const failure = openResultFailure(await etn.system.openClientUpdatePage(url));
        return failure ?? '';
      },
    }),
  );
  onWorkspaceTeardown(mountSearch({ input: searchInput, host: searchHost }));
  onWorkspaceTeardown(mountSelection(selectionHost, { caretContainerId: 'workspace.selection' }));
  onWorkspaceTeardown(mountUsagePanel(usageHost, usageResizer));

  // --- экранные панели «Основного» (ТП 5, af1b8485, ADR 5480424c; задача
  // 1dce11fd) --------------------------------------------------------------
  // Порядок объявления — порядок обхода F6 (pre-order). Модель «экранных
  // панелей» (af1b8485, редакция 2026-11-28) включила в состав полосы хрома:
  // верхняя строка (табы сетей + меню пользователя) — ПЕРВАЯ панель обхода,
  // нижняя панель (статус-бар) — ПОСЛЕДНЯЯ; прежнее решение 2026-11-25 о
  // непанельности полос отменено. Полоса вкладок редактора панелью не является —
  // она внутри панели `workspace.editor` (вкладки — Alt+цифры). Зона «Задачи» —
  // группа внутри панели редактора, отдельной панелью не является (af1b8485:
  // дерево экранных панелей плоское, требование 80b15fe0).
  const panelIds = [
    'workspace.top-row',
    'workspace.toolbar',
    'workspace.search',
    'workspace.selection',
    'workspace.canvas',
    'workspace.editor',
    'workspace.status-bar',
  ] as const;
  declarePanel({
    id: panelIds[0],
    labelKey: 'panel.workspace.topRow',
    root: topRow,
    // Вход встаёт на активный таб — единственный Tab-стоп полосы (требование
    // 837badde). Нет вкладок — общее правило цели входа (меню пользователя).
    firstFocusable: () =>
      topRow.querySelector<HTMLElement>('.tab[aria-selected="true"]') ??
      topRow.querySelector<HTMLElement>('.tab'),
    // Контейнера каретки у полосы нет: «текущий элемент» — DOM-фокус (полоса
    // ведёт свой roving tabindex), возврат F6 встаёт на `lastFocused`.
    caretContainerId: null,
  });
  declarePanel({ id: panelIds[1], labelKey: 'panel.workspace.toolbar', root: toolbar });
  declareSearchPanelRow(searchRow, searchInput);
  declarePanel({
    id: panelIds[3],
    labelKey: 'panel.workspace.selection',
    root: selectionHost,
    // Панель выделения присутствует только при непустом списке (§5).
    isHidden: () => store.state.selection.length === 0,
  });
  // Экраны вида: каждый объявляет свою центральную панель сам (задача
  // d0b7f292). Монтирование стоит здесь, между объявлением панели выделения и
  // панели холста, потому что порядок объявления — это порядок F6 (dbd411e1):
  // центральная область экрана идёт после полос хрома и до редактора.
  onWorkspaceTeardown(mountStructures(structuresHost));
  onWorkspaceTeardown(mountChronicle(chronicleHost));
  onWorkspaceTeardown(mountTimelapse(timelapseHost));
  onWorkspaceTeardown(mountActivity(activityHost));
  onWorkspaceTeardown(mountPublications(publicationsHost));
  declarePanel({
    id: panelIds[4],
    labelKey: 'panel.workspace.canvas',
    root: canvasHost,
    // Холст — вид «Карта мыслей»; каретка здесь — существующая курсорная рамка.
    isHidden: () => store.state.activeView !== 'map',
  });
  declarePanel({
    id: panelIds[5],
    labelKey: 'panel.workspace.editor',
    root: editorHost,
    // Настройка «скрыть редактор» убирает панель из обхода вместе с телом.
    isHidden: () => store.state.editorPosition === 'hidden',
    // Цель ПЕРВОГО входа в панель — поле наименования мысли (замечание
    // заказчика 2026-11-28, задача 9f500b76), а не кнопки шапки редактора.
    firstFocusable: () => editorPanelEntryTarget(),
    // Своего контейнера каретки у панели нет: «текущий элемент» активной
    // вкладки — DOM-фокус (списки вкладок ведут свои `nav-core`), а возврат F6
    // встаёт на последний узел панели (`lastFocused` в panel-nav). Контейнер
    // каретки зоны «Задачи» живёт в группе: F6 в неё не заходит, персист
    // позиции строк — общий механизм `current-element`.
    caretContainerId: null,
  });
  declarePanel({
    id: panelIds[6],
    labelKey: 'panel.workspace.statusBar',
    root: statusbar,
    // Цель входа — общее правило панели без каретки: последний использованный
    // элемент, иначе первый фокусируемый (чип истории → «▾N» → сплиттер →
    // кнопка конфликта; требование ea1f9ac0).
    caretContainerId: null,
  });
  onWorkspaceTeardown(() => {
    for (const id of panelIds) removePanel(id);
  });

  // --- настоящие конфликты слоя (задача 7b7524ab, требование 6f8b4f00) ------
  // Индикатор `sb-conflict` виден при непустом перечне конфликтов слияния
  // (`LayerPendingConflictsReport.conflicts` — теневые строки с отставшим
  // `base_version`), а НЕ при перекрытиях `overridden`: перекрытия включают
  // собственные правки слоя и уже питают бейдж полотна. Кнопка «Показать»
  // открывает существующий диалог «Отличия слоя» — просмотр без слияния.
  let conflictsSeq = 0;
  let conflictsLayerKey = '';
  let conflictsTimer: number | null = null;

  const setConflictCount = (count: number): void => {
    conflictHost.classList.toggle('hidden', count === 0);
  };

  async function refreshConflicts(): Promise<void> {
    const networkId = store.state.networkId;
    const layer = store.state.currentLayer;
    // Слой-основа конфликтов не имеет — маршрут не вызывается (422 — не ошибка).
    if (networkId === null || layer === null || layer.id === BASE_LAYER_ID) {
      conflictsSeq += 1;
      setConflictCount(0);
      return;
    }
    const seq = (conflictsSeq += 1);
    try {
      const report = await etn.layers.conflicts(networkId, layer.id);
      if (seq !== conflictsSeq || store.state.currentLayer?.id !== layer.id) return;
      setConflictCount(report.conflicts.length);
    } catch {
      // Удалённый слой (404) и недоступная сеть — «мёртвую» кнопку не держим:
      // следующий перезапрос перепроверит.
      if (seq === conflictsSeq) setConflictCount(0);
    }
  }

  /** Перезапрос по прецеденту `refreshLayerOverrides`: дебаунс на волну событий. */
  function scheduleConflictsRefresh(): void {
    if (conflictsTimer !== null) window.clearTimeout(conflictsTimer);
    conflictsTimer = window.setTimeout(() => {
      conflictsTimer = null;
      void refreshConflicts();
    }, 300);
  }

  showConflictButton.addEventListener('click', () => {
    const networkId = store.state.networkId;
    const layer = store.state.currentLayer;
    if (networkId === null || layer === null) return;
    void openDiffDialog(networkId, layer.id);
  });

  const offSelfMutated = etn.realtime.onSelfMutated((payload) => {
    if (payload.networkId === store.state.networkId) scheduleConflictsRefresh();
  });
  const offRoutedEvents = onRoutedRealtimeEvent((evt) => {
    if (evt.network_id !== store.state.networkId) return;
    if (evt.type === 'layer.merged' || LAYER_ROW_EVENTS.has(evt.type)) {
      scheduleConflictsRefresh();
    }
  });
  onWorkspaceTeardown(() => {
    offSelfMutated();
    offRoutedEvents();
    if (conflictsTimer !== null) {
      window.clearTimeout(conflictsTimer);
      conflictsTimer = null;
    }
  });

  /** Re-renders store-driven chrome (labels, indicator, editor position). */
  let lastMapActive = true;
  function refresh(): void {
    const st = store.state;
    // Смена сети/слоя — новый источник конфликтов: перезапрашиваем перечень.
    const conflictsKey = `${st.networkId ?? ''}|${st.currentLayer?.id ?? ''}`;
    if (conflictsKey !== conflictsLayerKey) {
      conflictsLayerKey = conflictsKey;
      scheduleConflictsRefresh();
    }
    const user = st.me?.display_name ?? st.me?.username ?? '—';
    userMenuLabel.textContent = user;
    // The layer menu label is the current layer indicator (S11, §10.3): capped
    // to 32 code points (задача 4388305f), while the button's tooltip always
    // carries the full layer name (even when the label is not truncated).
    layerMenuLabel.textContent = truncateLayerMenuLabel(st.currentLayer?.title);
    setTooltip(layerMenuButton, layerMenuTooltip(st.currentLayer?.title));
    const rtStatus = getRtStatus(st);
    const glyph = statusGlyph(
      rtStatus,
      getRtStatusDetail(st),
      st.serverLabel,
      st.serverMaintenance,
    );
    statusLeft.className = `status-light ${glyph.cls}`.trimEnd();
    // One tooltip for the whole indicator block (dot + caption).
    setTooltip(sbStatus, glyph.title);
    statusText.textContent = glyph.text;
    applyEditorPosition(body, st.editorPosition);
    const editorHidden = st.editorPosition === 'hidden';
    editorHost.classList.toggle('hidden', editorHidden);
    editorResizer.classList.toggle('hidden', editorHidden);
    body.style.setProperty('--editor-w', `${st.editorW}px`);
    body.style.setProperty('--editor-h', `${st.editorH}px`);
    body.style.setProperty('--selection-w', `${st.selectionW}px`);
    body.style.setProperty('--usage-w', `${st.usageW}px`);
    // Шов панели использования: левый док редактора + ширина панели
    // использования (спека f7623077). Панель выделения — плавающий слой
    // (ошибка 265c3214), в потоке не участвует и шов не сдвигает.
    const usageSeamW = (st.editorPosition === 'left' ? st.editorW : 0) + st.usageW;
    body.style.setProperty('--usage-seam', `${usageSeamW}px`);
    // Свободная область плекса под раскладку облачков (ошибка a6cb4910,
    // ревизия спеки 2fc9d85c 2026-12-12): панель выделения остаётся плавающим
    // слоем (коробка `.canvas` не меняется — фон не пересчитывается, решение
    // 265c3214), но её полоса изымается из content-box холста через padding.
    // Дальше работает существующая механика ресайза плекса: ResizeObserver зон
    // пересчитывает число колонок, ResizeObserver хоста — полосу фокуса и
    // счётчики зон. Форму панели задаёт док редактора: сверху/снизу — полоса
    // сверху, иначе — слева (`lib/canvas-free-area.ts`).
    const freeArea = canvasFreeArea(st.editorPosition, st.selection.length > 0, st.selectionW);
    canvasHost.style.setProperty('--canvas-free-left', `${freeArea.left}px`);
    canvasHost.style.setProperty('--canvas-free-top', `${freeArea.top}px`);
    // The selection panel (and its resizer) are visible only while the list is
    // non-empty (mountSelection toggles the panel's own hidden class).
    selectionResizer.classList.toggle('hidden', st.selection.length === 0);
    setZoomIndicator(zoomLabel, st.canvasZoom);
    // Event-area width is a CSS variable so the layout does not reflow the
    // history strip on every text change — only the right-most region grows
    // or shrinks. `clampEventAreaW` re-applies the window-relative upper
    // bound so a resize that shrank the window narrows the area too.
    const clampedEventW = clampEventAreaW(st.eventAreaW, statusbar.clientWidth);
    statusbar.style.setProperty('--event-area-w', `${clampedEventW}px`);
    eventLabel.textContent = st.lastEvent ?? '';

    // View switcher (L15/L18/L20, задача f27809d0): the structures/chronicle/
    // activity views replace the canvas and the search row (which belongs to
    // the map); editor, resizer, status bar, selection panel and the pinned
    // panel are shared.
    const mapActive = st.activeView === 'map';
    const structuresActive = st.activeView === 'structures';
    const chronicleActive = st.activeView === 'chronicle';
    const timelapseActive = st.activeView === 'timelapse';
    const activityActive = st.activeView === 'activity';
    const publicationsActive = st.activeView === 'publications';
    setButtonActive(mapViewButton, mapActive);
    setButtonActive(structuresViewButton, structuresActive);
    setButtonActive(chronicleViewButton, chronicleActive);
    setButtonActive(timelapseViewButton, timelapseActive);
    setButtonActive(activityViewButton, activityActive);
    setButtonActive(publicationsViewButton, publicationsActive);
    canvasHost.classList.toggle('hidden', !mapActive);
    structuresHost.classList.toggle('hidden', !structuresActive);
    chronicleHost.classList.toggle('hidden', !chronicleActive);
    timelapseHost.classList.toggle('hidden', !timelapseActive);
    activityHost.classList.toggle('hidden', !activityActive);
    publicationsHost.classList.toggle('hidden', !publicationsActive);
    searchRow.classList.toggle('hidden', !mapActive);
    // Leaving the map view closes the open search dropdown (it anchors to the
    // now hidden search row); returning leaves it closed.
    if (!mapActive && lastMapActive) hideSearchPanel();
    lastMapActive = mapActive;
  }

  onWorkspaceTeardown(
    store.subscribe(() => {
      if (root.isConnected) refresh();
    }),
  );
  refresh();
  return root;
}

/**
 * Renders the «Нет доступа к сети» placeholder inside `host`. Toggles visibility
 * whenever the active tab becomes inaccessible (Q5, 08-ui-spec.md §1.1).
 *
 * Exported for the regression test of ошибка 01dd88f4 (the close button must go
 * through the local `closeTab` path).
 */
export function mountInaccessiblePlaceholder(host: HTMLElement): void {
  const closeBtn = uiButton({ label: t('workspace.tab.close'), role: 'primary' });
  closeBtn.addEventListener('click', () => {
    const id = store.state.activeTabId;
    if (id === null) return;
    // Штатное локальное закрытие (ошибка 01dd88f4): `closeTab` снимает вкладку
    // из store/полосы, активирует соседа (или открывает пикер) и тем самым
    // сразу скрывает заглушку. Прямой `etn.tabs.close` менял только local.db:
    // активным оставался удалённый таб, заглушка и полоса не обновлялись.
    // Ошибки IPC не ломают UI-поток — их гасит сам `closeTab`.
    void closeTab(id).catch(() => undefined);
  });
  const text = document.createElement('div');
  text.className = 'placeholder-text';
  text.textContent = t('workspace.tab.noAccess');
  const hint = document.createElement('div');
  hint.className = 'placeholder-hint';
  hint.textContent = t('workspace.tab.inaccessible');
  host.append(text, hint, closeBtn);

  const update = (): void => {
    const id = store.state.activeTabId;
    const inaccessible = id !== null && store.state.inaccessibleTabIds.has(id);
    host.classList.toggle('hidden', !inaccessible);
    if (inaccessible) {
      const tab = store.state.tabs.find((t) => t.tab_id === id);
      text.textContent =
        tab !== undefined
          ? t('workspace.tab.noAccessWithId', shortNetworkId(tab.network_id))
          : t('workspace.tab.noAccess');
    }
  };

  store.subscribe(update);
  update();
}

/** Best-effort display label for a network id; falls back to a short id. */
function shortNetworkId(networkId: string): string {
  const found = store.state.networkList.find((n) => n.id === networkId);
  if (found !== undefined) return found.display_name;
  return networkId.length <= 8 ? networkId : `${networkId.slice(0, 8)}…`;
}
