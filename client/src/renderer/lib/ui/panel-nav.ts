/**
 * Панельное дерево рабочего стола — регионы окна и двухуровневая навигация
 * (ТП 5 «Навигационная модель», ADR `5480424c`, элемент `af1b8485`, требования
 * `cced8e02`/`dbd411e1`/`7cf92fd8`/`6d842f7c`/`0f4d4571`/`53f3b026`,
 * задача 7a3e8ded).
 *
 * **Зачем модуль отдельный.** Дерево областей окна нужно сразу всем экранам:
 * `nav-core.ts` чист от DOM и об областях не знает, `collapsible.ts` знает только
 * свою секцию, `lib/keymap.ts` — только перехват. Здесь живёт единственное
 * понятие «панель экрана»: владелец объявляет панели в порядке обхода, модуль
 * размечает регионы, ведёт активную панель и переводит в неё каретку.
 *
 * **Два уровня (требование `7cf92fd8`).** «Элементный» — каретка/DOM-фокус
 * внутри панели; «панельный» — текущий объект панель целиком, подсвеченная
 * рамкой {@link UI_PANEL_CURRENT_CLASS}, DOM-фокус в `body`, каретка снята
 * (позиции контейнеров сохраняются per-контейнер в `current-element.ts`).
 * Первый F6/Shift+F6 с элементного уровня ставит рамку на ТЕКУЩУЮ панель;
 * повторные — двигают её по циклу. Вход — Enter/Tab/Shift+Tab/Escape, Space и
 * Ctrl+↑/↓ — свёртка, стрелки — геометрия (`pickSpatialTargetByEdges`). Клавиши
 * панельного уровня — записи реестра действий ({@link PANEL_ACTION_DEFS}),
 * исполняет диспетчер; контекст {@link PANEL_LEVEL_CONTEXT_ID} лежит на вершине
 * стека, поэтому приоритетнее escape-перехватчиков строки поиска и панели
 * записей.
 *
 * **Порядок обхода.** Pre-order по объявленному дереву (`parentId`), родитель
 * перед детьми; порядок задаёт объявление, а не геометрия DOM. Цикл замыкается
 * в пределах объявленного леса — это и есть активная вкладка/экран: панели
 * неактивной вкладки не объявлены и потому не посещаются. Скрытая панель
 * (`isHidden`, `hidden` на корне, предок с `.hidden`/`inert`/`aria-hidden`) из
 * обхода выпадает; единственная панель оставляет F6 на себе (требование `dbd411e1`).
 *
 * **Цель входа** (требование `7cf92fd8`, ветви — в {@link PanelTarget}):
 * сохранённый текущий элемент панели (персист контейнера каретки
 * `current-element.ts`, иначе последний узел панели, где был фокус), иначе
 * первая строка непустого списка тела, иначе заголовок, иначе первый
 * фокусируемый элемент тела, иначе сама панель с `tabindex=-1`. Кнопка
 * сворачивания при входе пропускается — она достаётся только полным
 * Tab/Shift+Tab-обходом. Тело свёрнутой панели недоступно: модуль помечает его
 * `inert` и `aria-hidden` (или владелец снимает его сам через `collapsible`).
 *
 * **Клавиши здесь не перехватываются.** F6/Shift+F6 — записи реестра действий
 * (`app.ts`, класс `navigation`), исполняет диспетчер `lib/keymap.ts`
 * (требование `b69d1740`). Единственный элемент-scoped обработчик — Space/Enter
 * на заголовке сворачиваемой панели (WAI-ARIA disclosure), он общий с
 * `collapsible.ts` ({@link wireDisclosureKeys}); экранных `keydown`-обработчиков
 * нет — за этим следит `guard-keymap-single-point`, панельные — `guard-panel-nav`.
 *
 * **Чего модуль не делает.** Не переключает вкладки, виды и экраны; не рисует
 * вид панели (оформление — владельца, здесь только рамка панельного уровня и
 * то, без чего регион не читается); не добавляет клик по заголовку (клик
 * остаётся за владельцем — `collapsible` или собственный обработчик экрана).
 */

import { t, type MessageKey } from '../i18n.js';
import { GLOBAL_ACTION_SCOPE, type ActionDef } from '../action-registry.js';
import { binding, defineKeyContext, pushKeyContext } from '../keymap.js';
import { closeMenu } from '../menu.js';
import { wireDisclosureKeys } from './collapsible.js';
import {
  currentCaret,
  firstCaretKey,
  getCurrent,
  releaseCaret,
  restoreCaret,
  setCurrent,
} from './current-element.js';
import { pickSpatialTargetByEdges } from './nav-core.js';

/** Класс панели-региона (вид — `panel-nav.css`). */
export const UI_PANEL_CLASS = 'ui-panel';

/** Класс заголовка сворачиваемой панели (кнопка-раскрывашка). */
export const UI_PANEL_HEADER_CLASS = 'ui-panel-header';

/**
 * Класс подсвеченной панели на панельном уровне (вид — `panel-nav.css`).
 * Ставит и снимает только этот модуль: экран, рисующий рамку сам, обходит
 * единственного владельца панельного уровня.
 */
export const UI_PANEL_CURRENT_CLASS = 'ui-panel-current';

/** Идентификатор контекста клавиш панельного уровня (вершина стека диспетчера). */
export const PANEL_LEVEL_CONTEXT_ID = 'panel-level';

/** Идентификатор панели: стабильная строка, уникальная на объявленный экран. */
export type PanelId = string;

/**
 * Куда модуль поставил фокус/каретку при переходе в панель — ветви требования
 * `7cf92fd8`. Возвращается внутренними переходами и используется тестами.
 */
export type PanelTarget = 'caret' | 'header' | 'focusable' | 'panel';

/** Режим входа в панель: обычный, с начала/конца Tab-обхода или возврат. */
export type PanelEntryMode = 'caret' | 'tabFirst' | 'tabLast' | 'back';

/** Объявление панели при монтировании экрана. */
export interface PanelSpec {
  /** Стабильный идентификатор панели (он же id контейнера каретки по умолчанию). */
  readonly id: PanelId;
  /**
   * Родительская панель: вложенность дерева обхода. Не задана (или ссылается на
   * неизвестную панель) — корневая панель экрана.
   */
  readonly parentId?: PanelId;
  /** Ключ доступной подписи региона в словаре локализации (требование `cced8e02`). */
  readonly labelKey: MessageKey;
  /** Корень панели: на него ставится `role="region"` и подпись. */
  readonly root: HTMLElement;
  /** Заголовок панели (у сворачиваемой — фокусируемая кнопка). */
  readonly header?: HTMLElement;
  /** Тело панели: источник заголовка (`aria-controls`) и первого фокусируемого. */
  readonly body?: HTMLElement;
  /** Сворачиваемая панель: заголовок становится кнопкой с `aria-expanded`. */
  readonly collapsible?: boolean;
  /** Начальная свёрнутость, когда {@link getCollapsed} не задан (по умолчанию развёрнута). */
  readonly collapsed?: boolean;
  /** Внешнее состояние свёрнутости (персист L4, как у панели задач). */
  readonly getCollapsed?: () => boolean;
  /** Уведомление о переключении (запись персиста). */
  readonly setCollapsed?: (collapsed: boolean) => void;
  /**
   * Контейнер каретки панели — «текущий элемент» (требование `7cf92fd8`).
   * Не задан — берётся {@link PanelSpec.id}; `null` — каретки у панели нет.
   */
  readonly caretContainerId?: string | null;
  /** Панель сейчас не на экране: из обхода выпадает (требование `dbd411e1`). */
  readonly isHidden?: () => boolean;
  /**
   * Заголовок — уже интерактивный элемент (кнопка владельца) и годится целью
   * входа. По умолчанию интерактивен только заголовок сворачиваемой панели.
   */
  readonly headerInteractive?: boolean;
  /**
   * Первый фокусируемый элемент тела, если владелец не хочет полагаться на
   * поиск по разметке (виртуализация, вендорские контролы).
   */
  readonly firstFocusable?: () => HTMLElement | null;
}

/** Рукоятка объявленной панели. */
export interface PanelHandle {
  readonly id: PanelId;
  readonly root: HTMLElement;
  readonly header: HTMLElement | null;
  readonly body: HTMLElement | null;
  /** Текущая свёрнутость (живое состояние `getCollapsed`, иначе локальное). */
  collapsed(): boolean;
  /** Свернуть/развернуть панель (persist — через {@link PanelSpec.setCollapsed}). */
  setCollapsed(collapsed: boolean): void;
  /**
   * Перечитать внешнее состояние свёрнутости после изменения в обход модуля
   * (например, `Ctrl+↑/↓` свернул группу, заголовок которой — заголовок панели).
   */
  sync(): void;
  /** Снять панель с обхода (размонтирование экрана). */
  remove(): void;
}

/**
 * Канал прыжка в панель отборов (Ctrl+Shift+O; требование 0c1e12f6, задача
 * b2238b7c): действие реестра общее для всех экранов, исполнение живёт на
 * экране-потребителе. Экран с панелью отбора регистрирует здесь свою рукоятку;
 * вне такого экрана действие недоступно по предикату — сочетание не
 * перехватывается и ничего не делает.
 *
 * Клавиша ПРЫГАЕТ в панель, а не переключает её: скрытую панель рукоятка
 * показывает, дальше вход исполняет `jumpToPanel` (эквивалент F6+Enter).
 * Toggle-свёртка с этой клавиши снята решением заказчика 2026-11-28 (свёртка —
 * Space на панельном уровне или кнопка каркаса).
 */
export interface FilterPanelsControl {
  /** Есть ли сейчас экран с панелью отбора. */
  isAvailable(): boolean;
  /** Показать панель отборов (снять скрытие каркаса); `false` — показать нельзя. */
  show(): boolean;
  /** Панель отбора экрана — цель программного входа. */
  panelId(): PanelId;
}

/** Состояние объявленной панели. */
interface PanelState {
  spec: PanelSpec;
  root: HTMLElement;
  header: HTMLElement | null;
  body: HTMLElement | null;
  collapsed: boolean;
  /** `inert`/`aria-hidden` выставлены модулем (снимаем только свои). */
  bodyInertApplied: boolean;
  bodyAriaHiddenApplied: boolean;
  /**
   * Последний узел панели, получивший фокус: «сохранённый текущий элемент» для
   * панелей без контейнера каретки (редактор, полосы). Возврат встаёт на него.
   */
  lastFocused: HTMLElement | null;
}

/** Корни, которым уже подключён `focusin`-учёт активности панели. */
const focusTracked = new WeakSet<HTMLElement>();

const panels = new Map<PanelId, PanelState>();
let activeId: PanelId | null = null;
/** Рукоятки панелей отборов смонтированных экранов (активен ровно один). */
const filterPanelsControls: FilterPanelsControl[] = [];

/* ------------------------------------------------------------------ *
 * Состояние панельного уровня (режима выбора панели).
 * ------------------------------------------------------------------ */

/** Панельный уровень включён: текущий объект — панель, DOM-фокус в `body`. */
let panelLevelActive = false;

/** Корень, несущий класс рамки панельного уровня (снимаем адресно). */
let framedRoot: HTMLElement | null = null;

/** Снятие контекста клавиш панельного уровня (вершина стека диспетчера). */
let releaseLevelContext: (() => void) | null = null;

/** Документ, на котором уже стоит учёт клика вне панелей. */
let pointerDoc: Document | null = null;

/** Объявлен ли контекст клавиш панельного уровня. */
let levelContextDefined = false;

/** Слушатели входа/выхода панельного уровня (поиск, каретка холста, тесты). */
const levelListeners = new Set<(active: boolean, panelId: PanelId | null) => void>();

/**
 * Слушатели программного перехода в панель (F6/Shift+F6/прыжок). Экранам нужно
 * отличить переход от обычного ухода фокуса: строка поиска сворачивает свою
 * панель при уходе в соседнюю панель, но не при `mousedown` по цели вне неё
 * (жест «облачко → условие отбора», критерий 6 задачи 31b228f0). Слушатель
 * получает id панели, в которую встал фокус, — уже после его расстановки.
 */
const panelEnterListeners = new Set<(id: PanelId) => void>();

/**
 * Подписаться на программный переход в панель. Возвращает отписку
 * (размонтирование владельца).
 */
export function onPanelEnter(listener: (id: PanelId) => void): () => void {
  panelEnterListeners.add(listener);
  return () => {
    panelEnterListeners.delete(listener);
  };
}

/**
 * Подписаться на включение/выключение панельного уровня. Слушатели получают
 * `active = true` после перевода DOM-фокуса в `body` (строке поиска и панели
 * записей нужно закрыть свой поповер), `active = false` — после расстановки
 * фокуса при входе в панель (каретка холста возвращает пунктир, не отбирая
 * фокус). Возврат — отписка.
 */
export function onPanelLevelChange(
  listener: (active: boolean, panelId: PanelId | null) => void,
): () => void {
  levelListeners.add(listener);
  return () => {
    levelListeners.delete(listener);
  };
}

/** Панельный уровень сейчас включён (предикат записей реестра). */
export function isPanelLevelActive(): boolean {
  return panelLevelActive;
}

/* ------------------------------------------------------------------ *
 * Записи реестра действий панельного уровня.
 * ------------------------------------------------------------------ */

/**
 * Действия панельного уровня (требование `7cf92fd8`, решение 7 задачи
 * 7a3e8ded): область `global` (класс `navigation` — диспетчер пропускает их
 * сквозь поле ввода и блокирует модальным диалогом), но привязки живут в
 * контексте {@link PANEL_LEVEL_CONTEXT_ID} на вершине стека. Так Escape
 * панельного уровня приоритетнее локальных escape-перехватчиков строки поиска
 * и панели записей. Доступность — предикат «панельный уровень активен»:
 * сочетания не перехватываются на элементном уровне.
 */
export const PANEL_ACTION_DEFS: readonly ActionDef[] = [
  {
    id: 'panel.enter',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.enter',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Enter'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.enterTab',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.enterTab',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Tab'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.enterTabPrev',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.enterTabPrev',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Shift+Tab'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.escape',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.escape',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Escape'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.toggle',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.toggle',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Space'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.collapse',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.collapse',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+ArrowUp', 'Meta+ArrowUp'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.expand',
    // Панельный уровень действует только при выбранной панели —
    // команда-механизм, в палитре не показывается (ошибка de2d7435).
    palette: false,
    titleKey: 'action.panel.expand',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['Ctrl+ArrowDown', 'Meta+ArrowDown'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.move.up',
    // Раскладка панелей — не глобальный переход: в палитре не показывается
    // (ревизия состава 2026-12-03, ошибка 11f31c82). Сочетание сохраняется.
    palette: false,
    titleKey: 'action.panel.move.up',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['ArrowUp'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.move.down',
    // Раскладка панелей — не глобальный переход: в палитре не показывается
    // (ревизия состава 2026-12-03, ошибка 11f31c82). Сочетание сохраняется.
    palette: false,
    titleKey: 'action.panel.move.down',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['ArrowDown'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.move.left',
    // Раскладка панелей — не глобальный переход: в палитре не показывается
    // (ревизия состава 2026-12-03, ошибка 11f31c82). Сочетание сохраняется.
    palette: false,
    titleKey: 'action.panel.move.left',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['ArrowLeft'],
    enabled: isPanelLevelActive,
  },
  {
    id: 'panel.move.right',
    // Раскладка панелей — не глобальный переход: в палитре не показывается
    // (ревизия состава 2026-12-03, ошибка 11f31c82). Сочетание сохраняется.
    palette: false,
    titleKey: 'action.panel.move.right',
    scopeTitleKey: 'action.scope.panelLevel',
    scope: GLOBAL_ACTION_SCOPE,
    class: 'navigation',
    defaultChords: ['ArrowRight'],
    enabled: isPanelLevelActive,
  },
];

/**
 * Объявить контекст панельного уровня в диспетчере. Лениво: модуль импортируют
 * тесты без клавиатуры, а контекст нужен только при первом входе в режим.
 * Привязки — из реестра (`binding`), литеральных сочетаний здесь нет.
 */
function ensureLevelContext(): void {
  if (levelContextDefined) return;
  levelContextDefined = true;
  defineKeyContext({
    id: PANEL_LEVEL_CONTEXT_ID,
    bindings: [
      binding('panel.enter', () => enterFramedPanel('caret')),
      binding('panel.enterTab', () => enterFramedPanel('tabFirst')),
      binding('panel.enterTabPrev', () => enterFramedPanel('tabLast')),
      binding('panel.escape', () => enterFramedPanel('back')),
      binding('panel.toggle', () => {
        toggleFramedPanel();
        return true;
      }),
      binding('panel.collapse', () => {
        setFramedCollapsed(true);
        return true;
      }),
      binding('panel.expand', () => {
        setFramedCollapsed(false);
        return true;
      }),
      binding('panel.move.up', () => moveFramedPanel(0, -1)),
      binding('panel.move.down', () => moveFramedPanel(0, 1)),
      binding('panel.move.left', () => moveFramedPanel(-1, 0)),
      binding('panel.move.right', () => moveFramedPanel(1, 0)),
    ],
  });
}

/* ------------------------------------------------------------------ *
 * DOM-помощники.
 * ------------------------------------------------------------------ */

/** Документ окна (в тестах — подставленный объект или отсутствует). */
function documentLike(): Document | null {
  return (globalThis as { document?: Document }).document ?? null;
}

/** Узел, несущий фокус клавиатуры (в тестах — подставленный `document`). */
function activeElement(): Element | null {
  return documentLike()?.activeElement ?? null;
}

/**
 * Внутренняя (самая глубокая) панель, содержащая узел: `data-panel-id` на корне
 * панели ставит `declarePanel`. `null` — узел вне панелей.
 */
function panelIdOfNode(node: Element | null): PanelId | null {
  if (node === null) return null;
  const closest = (node as Element & { closest?: (selector: string) => Element | null }).closest;
  if (typeof closest !== 'function') return null;
  const owner = closest.call(node, '[data-panel-id]');
  return owner?.getAttribute('data-panel-id') ?? null;
}

/**
 * Фокус пришёл в панель: она становится активной, узел — «текущим». На
 * панельном уровне фокус живёт в `body`, поэтому `focusin` внутри панели —
 * уже выход из режима: активную панель не перебиваем.
 */
function trackFocus(state: PanelState, target: EventTarget | null): void {
  if (panelLevelActive) return;
  const ctor = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (ctor === undefined || !(target instanceof ctor)) return;
  const node = target as HTMLElement;
  if (panelIdOfNode(node) !== state.spec.id) return;
  activeId = state.spec.id;
  if (node !== state.root && node !== state.header) state.lastFocused = node;
}

/**
 * Корень панели лежит в скрытом поддереве: у него или выше есть `inert` либо
 * `aria-hidden="true"` (владелец убрал область из доступа — диалог, свёрнутая
 * зона, неактивная вкладка). Такая панель из обхода выпадает, как и под
 * `.hidden`-предком (обещание карты `lib/ui`, замечание приёмки 02a99e32).
 */
function inInertSubtree(root: HTMLElement): boolean {
  let node: Element | null = root;
  while (node !== null) {
    const element = node as Element & { hasAttribute?: (name: string) => boolean };
    if (element.hasAttribute?.('inert') === true) return true;
    if (node.getAttribute?.('aria-hidden') === 'true') return true;
    node = node.parentElement ?? null;
  }
  return false;
}

/** Панель не на экране: владелец скрыл её или скрыт сам корень. */
function isHidden(state: PanelState): boolean {
  if (state.root.hidden === true) return true;
  // Скрытие класса `.hidden` (display:none) — обычный способ экранов; предок с
  // ним скрывает и вложенную панель.
  const closest = (state.root as Element & { closest?: (selector: string) => Element | null })
    .closest;
  if (typeof closest === 'function' && closest.call(state.root, '.hidden') !== null) return true;
  if (inInertSubtree(state.root)) return true;
  return state.spec.isHidden?.() === true;
}

/** Заголовок — цель входа: кнопка сворачиваемой панели либо заявленный владельцем. */
function headerInteractive(state: PanelState): boolean {
  if (state.spec.headerInteractive !== undefined) return state.spec.headerInteractive;
  return state.spec.collapsible === true;
}

/** Контейнер каретки панели; `null` — каретка панели не ведётся. */
function caretContainerIdOf(state: PanelState): string | null {
  if (state.spec.caretContainerId === undefined) return state.spec.id;
  return state.spec.caretContainerId;
}

/* ------------------------------------------------------------------ *
 * Поиск фокусируемых элементов.
 * ------------------------------------------------------------------ */

/** Теги, фокусируемые по умолчанию (без явного `tabindex`). */
const FOCUSABLE_TAGS = new Set(['button', 'input', 'select', 'textarea', 'summary']);

/** Может ли узел получить фокус клавиатуры (грубая, но предсказуемая проверка). */
function isFocusableCandidate(element: HTMLElement): boolean {
  if (element.hidden === true) return false;
  if (element.hasAttribute('disabled') || element.hasAttribute('inert')) return false;
  if (element.getAttribute('aria-hidden') === 'true') return false;
  const tabindex = element.getAttribute('tabindex');
  if (tabindex !== null) {
    const value = Number(tabindex);
    return Number.isFinite(value) && value >= 0;
  }
  const tag = element.tagName.toLowerCase();
  if (tag === 'a') return element.hasAttribute('href');
  return FOCUSABLE_TAGS.has(tag);
}

/**
 * Первый фокусируемый элемент поддерева в порядке DOM. Вложенные объявленные
 * панели пропускаются: у них своя цель входа, и запасной поиск по корню не
 * должен забирать фокус из чужого региона (замечание приёмки 02a99e32).
 * `skip` — узел, который целью входа не является (кнопка сворачивания).
 */
function firstFocusableIn(
  root: HTMLElement,
  ownerId?: PanelId,
  skip?: HTMLElement | null,
): HTMLElement | null {
  for (const child of Array.from(root.children) as HTMLElement[]) {
    if (skip !== undefined && child === skip) continue;
    const panelOwner = child.getAttribute?.('data-panel-id') ?? null;
    if (ownerId !== undefined && panelOwner !== null && panelOwner !== ownerId) continue;
    if (isFocusableCandidate(child)) return child;
    const nested = firstFocusableIn(child, ownerId, skip);
    if (nested !== null) return nested;
  }
  return null;
}

/** Последний фокусируемый элемент поддерева (вход Shift+Tab — с конца обхода). */
function lastFocusableIn(
  root: HTMLElement,
  ownerId?: PanelId,
  skip?: HTMLElement | null,
): HTMLElement | null {
  const children = Array.from(root.children) as HTMLElement[];
  for (let index = children.length - 1; index >= 0; index -= 1) {
    const child = children[index]!;
    if (skip !== undefined && child === skip) continue;
    const panelOwner = child.getAttribute?.('data-panel-id') ?? null;
    if (ownerId !== undefined && panelOwner !== null && panelOwner !== ownerId) continue;
    const nested = lastFocusableIn(child, ownerId, skip);
    if (nested !== null) return nested;
    if (isFocusableCandidate(child)) return child;
  }
  return null;
}

function firstFocusableOf(state: PanelState): HTMLElement | null {
  if (state.spec.firstFocusable !== undefined) return state.spec.firstFocusable();
  if (state.body !== null) return firstFocusableIn(state.body, state.spec.id, state.header);
  // Тело не объявлено (панель видов, строка поиска — полоса без собственного
  // контейнера): первый фокусируемый узел ищем по разметке самого корня, чтобы
  // вход встал на первую кнопку, а не на регион (требование `7cf92fd8`).
  return firstFocusableIn(state.root, state.spec.id, state.header);
}

function lastFocusableOf(state: PanelState): HTMLElement | null {
  if (state.body !== null) return lastFocusableIn(state.body, state.spec.id, state.header);
  return lastFocusableIn(state.root, state.spec.id, state.header);
}

/* ------------------------------------------------------------------ *
 * Дерево и обход.
 * ------------------------------------------------------------------ */

/** Все объявленные панели в порядке pre-order (родитель перед детьми). */
function orderedPanels(): PanelState[] {
  const children = new Map<PanelId | null, PanelState[]>();
  for (const state of panels.values()) {
    const parentId = state.spec.parentId;
    const parent =
      parentId !== undefined && parentId !== state.spec.id && panels.has(parentId)
        ? parentId
        : null;
    const list = children.get(parent) ?? [];
    list.push(state);
    children.set(parent, list);
  }
  const out: PanelState[] = [];
  const visited = new Set<PanelId>();
  const visit = (parentId: PanelId | null): void => {
    for (const state of children.get(parentId) ?? []) {
      if (visited.has(state.spec.id)) continue;
      visited.add(state.spec.id);
      out.push(state);
      visit(state.spec.id);
    }
  };
  visit(null);
  // Цикл в `parentId` (ошибка объявления) не должен терять панели: остаток
  // добавляется в порядке объявления, без рекурсии.
  for (const state of panels.values()) {
    if (!visited.has(state.spec.id)) out.push(state);
  }
  return out;
}

/** Видимые панели в порядке обхода. */
function visiblePanels(): PanelState[] {
  return orderedPanels().filter((state) => !isHidden(state));
}

/* ------------------------------------------------------------------ *
 * Свёрнутость и разметка региона.
 * ------------------------------------------------------------------ */

/**
 * Снять с тела выставленные модулем `inert`/`aria-hidden`. Чужие атрибуты (их
 * поставил владелец) не трогаются — только то, что помечено флагами модуля.
 */
function releaseBodyMarkers(state: PanelState): void {
  const body = state.body;
  if (body === null) return;
  if (state.bodyInertApplied) {
    body.removeAttribute('inert');
    state.bodyInertApplied = false;
  }
  if (state.bodyAriaHiddenApplied) {
    body.removeAttribute('aria-hidden');
    state.bodyAriaHiddenApplied = false;
  }
}

/**
 * Отдать состояние сворачивания панели в разметку: `aria-expanded` заголовка,
 * `inert`/`aria-hidden` тела. Фокус/каретка, оказавшиеся в теле свёрнутой
 * панели, переезжают на заголовок (требование `6d842f7c`).
 *
 * На панельном уровне фокус держит `body`: свёртывание рамки не должно
 * возвращать его в панель (иначе печать попадёт в поле, а режим выбора
 * сломается) — каретка снимается, разметка обновляется, фокус остаётся.
 *
 * Порядок правил важен:
 *   • фокус ВНУТРИ тела свёрнутой панели → на заголовок ВСЕГДА: узел уходит в
 *     `inert`, фокус в нём недопустим (клик в список/поле без F6 — обычный путь);
 *   • каретка числится в панели → {@link releaseCaret} ВСЕГДА, если фокус внутри;
 *     без фокуса переезд решает активность панели (`activeId`): каретку неактивной
 *     панели не трогаем — это место работы другой панели.
 */
function applyCollapsed(state: PanelState): void {
  if (state.header !== null) {
    state.header.setAttribute('aria-expanded', state.collapsed ? 'false' : 'true');
  }
  const body = state.body;
  if (body !== null) {
    if (state.collapsed) {
      // Флаг — только на СОБСТВЕННЫЙ атрибут: если `inert` уже стоял (поставил
      // владелец), модуль его не забирает и при разворачивании не снимает.
      if (!state.bodyInertApplied && !body.hasAttribute('inert')) {
        body.setAttribute('inert', '');
        state.bodyInertApplied = true;
      }
      if (!state.bodyAriaHiddenApplied && !body.hasAttribute('aria-hidden')) {
        body.setAttribute('aria-hidden', 'true');
        state.bodyAriaHiddenApplied = true;
      }
    } else {
      releaseBodyMarkers(state);
    }
  }
  if (!state.collapsed) return;
  if (panelLevelActive) {
    // Фокус на панельном уровне — в `body`; переезд на заголовок отменил бы
    // режим выбора. Позиция каретки контейнера при этом сохраняется.
    releaseCaret();
    return;
  }
  const active = activeElement();
  const focusInside = active !== null && body !== null && body.contains(active);
  const caretId = caretContainerIdOf(state);
  const caretInside = caretId !== null && currentCaret()?.containerId === caretId;
  if (!focusInside && !caretInside) return;
  // Каретка без фокуса в теле: переезд только у активной панели, иначе свёртывание
  // фоновой панели унесло бы место работы из другой.
  if (!focusInside && activeId !== state.spec.id) return;
  if (caretInside) {
    // Каретка переезжает на заголовок: в теле её больше нет и отрисовка не должна
    // воскресать при `applyCaretFrame` (персист контейнера при этом цел).
    releaseCaret();
  }
  (state.header ?? state.root).focus();
}

/** Перечитать внешнее состояние сворачивания и применить его к разметке. */
function syncCollapsed(state: PanelState): void {
  if (state.spec.collapsible !== true) return;
  const collapsed = state.spec.getCollapsed?.() ?? state.collapsed;
  if (collapsed === state.collapsed) {
    applyCollapsed(state);
    return;
  }
  state.collapsed = collapsed;
  applyCollapsed(state);
}

/** Переключить свёрнутость панели (Space/Enter заголовка, рукоятка владельца). */
function togglePanel(state: PanelState): void {
  if (state.spec.collapsible !== true) return;
  setPanelCollapsed(state, !(state.spec.getCollapsed?.() ?? state.collapsed));
}

/** Свернуть/развернуть панель с записью персиста владельца. */
function setPanelCollapsed(state: PanelState, collapsed: boolean): void {
  if (state.spec.collapsible !== true) return;
  state.spec.setCollapsed?.(collapsed);
  state.collapsed = collapsed;
  applyCollapsed(state);
}

/** Уникальный id тела панели для `aria-controls` (не перетирает id владельца). */
const bodyIds = new Set<string>();

function bodyIdOf(state: PanelState): string {
  const body = state.body;
  if (body === null) return '';
  if (body.id !== '') return body.id;
  const slug = state.spec.id.replace(/[^\w-]/g, '_');
  let id = `ui-panel-${slug}-body`;
  let suffix = 1;
  while (bodyIds.has(id)) {
    suffix += 1;
    id = `ui-panel-${slug}-body-${suffix}`;
  }
  bodyIds.add(id);
  body.id = id;
  return id;
}

/* ------------------------------------------------------------------ *
 * Панельный уровень: рамка, фокус в body, контекст клавиш.
 * ------------------------------------------------------------------ */

/** Нарисовать рамку по `activeId` (снять прежнюю). */
function paintFrame(): void {
  if (framedRoot !== null) {
    framedRoot.classList.remove(UI_PANEL_CURRENT_CLASS);
    framedRoot = null;
  }
  if (!panelLevelActive || activeId === null) return;
  const state = panels.get(activeId);
  if (state === undefined || isHidden(state)) return;
  framedRoot = state.root;
  framedRoot.classList.add(UI_PANEL_CURRENT_CLASS);
}

/** Перевести DOM-фокус в `body` (печать никуда не попадает; требование `7cf92fd8`). */
function focusDocumentBody(): void {
  const doc = documentLike();
  const body = doc?.body as (HTMLElement & { focus?: (options?: FocusOptions) => void }) | null;
  if (body !== null && body !== undefined) {
    body.tabIndex = -1;
    body.focus?.({ preventScroll: true });
    return;
  }
  // Документ без body (тестовый шим): снимаем фокус с текущего узла.
  (activeElement() as HTMLElement | null)?.blur?.();
}

/** Включить панельный уровень; `false` — видимых панелей нет. */
function enterPanelLevel(fallback: 'first' | 'last' = 'first'): boolean {
  const visible = visiblePanels();
  if (visible.length === 0) return false;
  if (panelLevelActive) return true;
  const focusedId = panelIdOfNode(activeElement());
  const target =
    (focusedId === null ? undefined : visible.find((state) => state.spec.id === focusedId)) ??
    (activeId === null ? undefined : visible.find((state) => state.spec.id === activeId)) ??
    (fallback === 'last' ? visible[visible.length - 1] : visible[0]);
  if (target === undefined) return false;
  ensureLevelContext();
  panelLevelActive = true;
  activeId = target.spec.id;
  // Каретка снимается: на панельном уровне текущий объект — панель, а позиции
  // контейнеров остаются в персисте и в `lastKey`.
  releaseCaret();
  // Открытые меню закрываются программно: фокус уходит в body, и меню не должно
  // висеть над рамкой (требование `7cf92fd8`, решение 2).
  closeMenu();
  paintFrame();
  focusDocumentBody();
  releaseLevelContext = pushKeyContext(PANEL_LEVEL_CONTEXT_ID);
  for (const listener of [...levelListeners]) listener(true, activeId);
  return true;
}

/**
 * Выключить панельный уровень: снять рамку и контекст клавиш. `activeId`
 * сохраняется — следующий F6 начнёт от той же панели.
 */
function exitPanelLevel(): void {
  if (!panelLevelActive) return;
  panelLevelActive = false;
  releaseLevelContext?.();
  releaseLevelContext = null;
  paintFrame();
  for (const listener of [...levelListeners]) listener(false, activeId);
}

/** Рамка ещё на видимой панели? Иначе уровень закрывается. */
function ensureFramedVisible(): boolean {
  if (!panelLevelActive) return false;
  if (activeId === null) {
    exitPanelLevel();
    return false;
  }
  const state = panels.get(activeId);
  if (state === undefined || isHidden(state)) {
    exitPanelLevel();
    return false;
  }
  return true;
}

/** Сдвинуть рамку по циклу обхода (`direction = ±1`). */
function stepFramedPanel(direction: 1 | -1): boolean {
  if (!ensureFramedVisible()) return false;
  const visible = visiblePanels();
  if (visible.length === 0) {
    exitPanelLevel();
    return false;
  }
  const index = visible.findIndex((state) => state.spec.id === activeId);
  const nextIndex =
    index < 0
      ? direction > 0
        ? 0
        : visible.length - 1
      : (index + direction + visible.length) % visible.length;
  const target = visible[nextIndex]!;
  if (target.spec.id !== activeId) {
    activeId = target.spec.id;
    paintFrame();
  }
  return true;
}

/** Прямоугольник панели для геометрии стрелок (viewport-координаты). */
function boxOf(state: PanelState): { x: number; y: number; w: number; h: number } {
  const rect = state.root.getBoundingClientRect?.();
  if (rect === undefined || rect === null) return { x: 0, y: 0, w: 0, h: 0 };
  return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
}

/**
 * Сдвинуть рамку к панели в геометрической стороне (требование `53f3b026`).
 * Кандидаты — видимые панели активного экрана, кроме текущей; метрика —
 * {@link pickSpatialTargetByEdges} по прямоугольникам: продвижение по зазору
 * КРАЁВ вдоль оси шага (широкая панель не штрафуется за размер), боковое
 * смещение решает при близком зазоре, кандидат обязан лежать в полуплоскости
 * шага (панель, тянущаяся над текущей, — не «слева», а «сверху»). Общая
 * метрика карты и «Полок» (`pickSpatialTarget`) не затронута. Пустое
 * направление гасит нажатие: `true` возвращается, чтобы диспетчер сделал
 * `preventDefault` и страница не прокрутилась.
 */
function moveFramedPanel(dx: -1 | 0 | 1, dy: -1 | 0 | 1): boolean {
  if (!ensureFramedVisible()) return false;
  const current = activeId === null ? undefined : panels.get(activeId);
  if (current === undefined) return false;
  const candidates = visiblePanels().filter((state) => state.spec.id !== current.spec.id);
  if (candidates.length === 0) return true;
  const boxes = candidates.map((state) => ({ state, ...boxOf(state) }));
  const target = pickSpatialTargetByEdges(
    boxes,
    boxOf(current),
    dx,
    dy,
    (box) => box.state.spec.id,
    current.spec.id,
  );
  if (target !== null && target.state.spec.id !== activeId) {
    activeId = target.state.spec.id;
    paintFrame();
  }
  return true;
}

/** Space на рамке: свернуть/развернуть подсвеченную панель. */
function toggleFramedPanel(): void {
  if (!ensureFramedVisible() || activeId === null) return;
  const state = panels.get(activeId);
  if (state === undefined || state.spec.collapsible !== true) return;
  setPanelCollapsed(state, !(state.spec.getCollapsed?.() ?? state.collapsed));
}

/** Ctrl+↑/Ctrl+↓ на рамке: свернуть или развернуть подсвеченную панель. */
function setFramedCollapsed(collapsed: boolean): void {
  if (!ensureFramedVisible() || activeId === null) return;
  const state = panels.get(activeId);
  if (state === undefined || state.spec.collapsible !== true) return;
  setPanelCollapsed(state, collapsed);
}

/* ------------------------------------------------------------------ *
 * Вход в панель и цель входа.
 * ------------------------------------------------------------------ */

/** Слушатели узнают о переходе после расстановки фокуса. */
function notifyPanelEnter(id: PanelId): void {
  for (const listener of panelEnterListeners) listener(id);
}

/**
 * Войти в подсвеченную панель (Enter/Tab/Shift+Tab/Escape). `false` — панельного
 * уровня нет или панель исчезла. Свёрнутая панель для Enter/Tab/Shift+Tab
 * разворачивается; Escape возвращает фокус без разворота (паттерн отмены).
 */
function enterFramedPanel(mode: PanelEntryMode): boolean {
  if (!ensureFramedVisible() || activeId === null) return false;
  const state = panels.get(activeId);
  if (state === undefined) return false;
  if (mode !== 'back') syncCollapsed(state);
  const expanding = mode !== 'back' && state.collapsed;
  if (expanding) setPanelCollapsed(state, false);
  placeFocus(state, mode);
  // Вход после разворота: тело сворачиваемой панели пересобирается
  // асинхронно (`collapsible.apply` вставляет содержимое промисом), поэтому
  // синхронный `focus()` попадает в ещё не вставленные узлы. Повторяем
  // постановку фокуса после вставки (уровень к этому моменту уже снят).
  if (expanding) scheduleEntryRetry(state.spec.id, mode);
  // Выход ПОСЛЕ расстановки фокуса: слушатели уровня (каретка холста) увидят
  // фокус уже внутри панели и не отберут его возвратом на хост.
  exitPanelLevel();
  notifyPanelEnter(state.spec.id);
  return true;
}

/**
 * Программный вход в панель (прямой прыжок, эквивалент F6+Enter; задача
 * b2238b7c). Свёрнутая панель разворачивается. Слушатели `onPanelEnter`
 * получают id панели после расстановки фокуса.
 */
export function jumpToPanel(id: PanelId, mode: PanelEntryMode = 'caret'): boolean {
  const state = panels.get(id);
  if (state === undefined || isHidden(state)) return false;
  if (mode !== 'back' && state.collapsed) {
    setPanelCollapsed(state, false);
    scheduleEntryRetry(id, mode);
  }
  activeId = id;
  placeFocus(state, mode);
  if (panelLevelActive) exitPanelLevel();
  notifyPanelEnter(id);
  return true;
}

/**
 * Доступен ли программный вход в панель — предикат `enabled` действий
 * `panel.jump.*` (требование 0c1e12f6): панель объявлена и не скрыта. Побочных
 * эффектов нет: реестр спрашивает доступность до исполнения.
 */
export function canJumpToPanel(id: PanelId): boolean {
  const state = panels.get(id);
  return state !== undefined && !isHidden(state);
}

/**
 * Повтор входа после разворота свёрнутой панели. `collapsible.apply` вставляет
 * пересобранное тело промисом: в момент `Enter` узлы ещё не в документе и
 * `focus()` молчит. Повтор идёт микрозадачей — после вставки тела; если уровень
 * уже снова включён (пользователь успел нажать F6), повтор не выполняется.
 */
function scheduleEntryRetry(id: PanelId, mode: PanelEntryMode): void {
  queueMicrotask(() => {
    const fresh = panels.get(id);
    if (fresh === undefined || panelLevelActive || isHidden(fresh)) return;
    placeFocus(fresh, mode);
  });
}

/**
 * Расстановка цели входа в панель (ветви {@link PanelTarget}). Порядок —
 * требование `7cf92fd8`: сохранённый текущий элемент (персист каретки, иначе
 * последний узел с фокусом), первая строка непустого списка, заголовок, первый
 * фокусируемый, сама панель. `tabFirst`/`tabLast` — вход с края Tab-обхода;
 * заголовок-кнопка сворачивания пропускается.
 */
function placeFocus(state: PanelState, mode: PanelEntryMode = 'caret'): PanelTarget {
  activeId = state.spec.id;
  syncCollapsed(state);
  if (mode === 'tabFirst' || mode === 'tabLast') {
    const target = mode === 'tabFirst' ? firstFocusableOf(state) : lastFocusableOf(state);
    if (target !== null) {
      releaseCaret();
      target.focus();
      return 'focusable';
    }
    return focusHeaderOrPanel(state);
  }
  const caretId = caretContainerIdOf(state);
  if (!state.collapsed && caretId !== null) {
    let key = restoreCaret(caretId, { focus: true, scroll: true });
    if (key === null) {
      // Позиция в памяти контейнера (персиста у владельца может не быть).
      const live = getCurrent(caretId);
      if (live !== null) {
        setCurrent(caretId, live, { focus: true, scroll: true });
        key = live;
      }
    }
    if (key !== null) return 'caret';
  }
  // «Сохранённый текущий элемент» панели без контейнера каретки (редактор,
  // полосы): возврат встаёт туда, где пользователь был.
  const last = state.lastFocused;
  if (
    !state.collapsed &&
    last !== null &&
    last !== state.root &&
    last !== state.header &&
    state.root.contains(last) &&
    isFocusableCandidate(last)
  ) {
    releaseCaret();
    last.focus();
    return 'focusable';
  }
  // Первая строка непустого списка тела (сценарий «Основное без мыши»).
  if (!state.collapsed && caretId !== null) {
    const first = firstCaretKey(caretId);
    if (first !== null) {
      setCurrent(caretId, first, { focus: true, scroll: true });
      return 'caret';
    }
  }
  if (headerInteractive(state) || state.collapsed) return focusHeaderOrPanel(state);
  if (!state.collapsed) {
    const target = firstFocusableOf(state);
    if (target !== null) {
      releaseCaret();
      target.focus();
      return 'focusable';
    }
  }
  releaseCaret();
  state.root.tabIndex = -1;
  state.root.focus();
  return 'panel';
}

/** Заголовок как цель входа, иначе сама панель (tabindex=-1). */
function focusHeaderOrPanel(state: PanelState): PanelTarget {
  releaseCaret();
  if (state.header !== null) {
    state.header.focus();
    return 'header';
  }
  state.root.tabIndex = -1;
  state.root.focus();
  return 'panel';
}

/* ------------------------------------------------------------------ *
 * Учёт клика вне панелей (снятие активной панели).
 * ------------------------------------------------------------------ */

/** Клик мимо панелей снимает активную; клик по панели делает её текущей. */
function onDocumentClick(event: Event): void {
  const target = event.target as Element | null;
  const id = panelIdOfNode(target);
  if (panelLevelActive) exitPanelLevel();
  if (id === null) {
    activeId = null;
    return;
  }
  if (panels.has(id)) activeId = id;
}

/**
 * Подключить учёт клика один раз на документ (в шиме без `addEventListener` —
 * нет). Слушатель `click`, а не pointerdown: перетаскивание строк и облачков не
 * должно сбрасывать активную панель посреди жеста (общий канал DnD —
 * `lib/ui/drag-list.ts`, `guard-row-reorder`).
 */
function trackPointer(): void {
  const doc = documentLike();
  if (doc === null || typeof doc.addEventListener !== 'function' || pointerDoc === doc) return;
  pointerDoc = doc;
  doc.addEventListener('click', onDocumentClick, true);
}

/* ------------------------------------------------------------------ *
 * Публичный API.
 * ------------------------------------------------------------------ */

/**
 * Объявить панель (идемпотентно: повторное объявление с тем же id обновляет
 * панель, сохраняя место в порядке обхода). Размечает регион (`role="region"` и
 * подпись из словаря), у сворачиваемой панели — заголовок-кнопку с
 * `aria-expanded`/`aria-controls` и Space/Enter.
 */
export function declarePanel(spec: PanelSpec): PanelHandle {
  const previous = panels.get(spec.id);
  const state: PanelState = previous ?? {
    spec,
    root: spec.root,
    header: spec.header ?? null,
    body: spec.body ?? null,
    collapsed: spec.collapsible === true && (spec.getCollapsed?.() ?? spec.collapsed === true),
    bodyInertApplied: false,
    bodyAriaHiddenApplied: false,
    lastFocused: null,
  };
  state.spec = spec;
  state.root = spec.root;
  state.header = spec.header ?? null;
  const nextBody = spec.body ?? null;
  if (state.body !== nextBody) {
    // Пересобранное тело: признаки `inert`/`aria-hidden` снимаются с прежнего
    // узла (их выставлял модуль) и заново применяются к новому.
    releaseBodyMarkers(state);
    state.body = nextBody;
    state.bodyInertApplied = false;
    state.bodyAriaHiddenApplied = false;
  }
  if (spec.collapsible !== true) {
    // Панель перестала быть сворачиваемой: тело больше не скрыто, поэтому
    // собственные признаки модуля должны уйти (замечание приёмки 59271539).
    state.collapsed = false;
    releaseBodyMarkers(state);
  }
  panels.set(spec.id, state);
  trackPointer();

  state.root.classList.add(UI_PANEL_CLASS);
  state.root.setAttribute('role', 'region');
  state.root.setAttribute('aria-label', t(spec.labelKey));
  // `closest('[data-panel-id]')` ищет панель по узлу фокуса.
  state.root.setAttribute('data-panel-id', spec.id);
  if (!focusTracked.has(state.root)) {
    // Активность панели — по фокусу, не по одному F6: клик в тело делает панель
    // текущей, и следующий F6 идёт от неё (хвост 9f500b76).
    focusTracked.add(state.root);
    state.root.addEventListener('focusin', (event) => trackFocus(state, event.target));
  }

  const header = state.header;
  if (header !== null) {
    const wasToggle = header.classList.contains(UI_PANEL_HEADER_CLASS);
    if (spec.collapsible === true) {
      header.classList.add(UI_PANEL_HEADER_CLASS);
      header.setAttribute('role', 'button');
      header.tabIndex = 0;
      const bodyId = bodyIdOf(state);
      if (bodyId !== '') header.setAttribute('aria-controls', bodyId);
      // Клавиатура disclosure — одна на заголовок (общая с collapsible): если
      // владелец уже подключил заголовок как collapsible-секцию, второй
      // обработчик не ставится, а состояние подтянется через `sync()`.
      wireDisclosureKeys(header, () => togglePanel(state));
    } else if (wasToggle) {
      // Панель перестала быть сворачиваемой при перерегистрации: снимаем наш
      // заголовок-кнопку, чтобы в Tab не осталась мёртвая точка.
      header.classList.remove(UI_PANEL_HEADER_CLASS);
      header.removeAttribute('role');
      header.removeAttribute('aria-expanded');
      header.removeAttribute('aria-controls');
      header.tabIndex = -1;
    }
  }
  syncCollapsed(state);
  // Перерегистрация с новым корнем: рамка панельного уровня переезжает.
  if (panelLevelActive && activeId === spec.id) paintFrame();

  return {
    id: spec.id,
    root: state.root,
    header: state.header,
    body: state.body,
    collapsed: () => state.spec.getCollapsed?.() ?? state.collapsed,
    setCollapsed: (collapsed: boolean) => {
      setPanelCollapsed(state, collapsed);
    },
    sync: () => syncCollapsed(state),
    remove: () => removePanel(spec.id),
  };
}

/** Снять панель с обхода (размонтирование экрана/вкладки). */
export function removePanel(id: PanelId): void {
  const state = panels.get(id);
  if (state === undefined) return;
  panels.delete(id);
  if (framedRoot === state.root) {
    state.root.classList.remove(UI_PANEL_CURRENT_CLASS);
    framedRoot = null;
  }
  if (activeId === id) {
    activeId = null;
    if (panelLevelActive) exitPanelLevel();
  }
}

/** Идентификаторы видимых панелей в порядке обхода F6 (для тестов и отладки). */
export function panelOrder(): readonly PanelId[] {
  return visiblePanels().map((state) => state.spec.id);
}

/** Есть ли на экране хотя бы одна видимая панель (предикат F6-действий). */
export function hasPanels(): boolean {
  return visiblePanels().length > 0;
}

/** Активная панель (последняя, в которую переводили каретку/рамку), либо `null`. */
export function activePanel(): PanelId | null {
  return activeId;
}

/**
 * F6: с элементного уровня — панельный уровень на текущей панели (первый шаг),
 * на панельном — рамка к следующей панели по циклу. `false` — панелей нет.
 */
export function nextPanel(): boolean {
  if (!panelLevelActive) return enterPanelLevel('first');
  return stepFramedPanel(1);
}

/**
 * Shift+F6: с элементного уровня — панельный уровень на текущей панели, на
 * панельном — рамка к предыдущей панели по циклу. `false` — панелей нет.
 */
export function prevPanel(): boolean {
  if (!panelLevelActive) return enterPanelLevel('last');
  return stepFramedPanel(-1);
}

/**
 * Выйти с панельного уровня, если он включён (требование d62078ac): смена
 * вкладки сети — свой лес панелей, рамка и контекст клавиш прежней вкладки не
 * переживают переход. `activeId` сохраняется — следующий F6 начнёт от той же
 * панели (поведение {@link nextPanel} на элементном уровне).
 */
export function resetPanelLevel(): void {
  exitPanelLevel();
}

/* ------------------------------------------------------------------ *
 * Прыжок в панель отборов (Ctrl+Shift+O): исполнение — на экране.
 * ------------------------------------------------------------------ */

/**
 * Зарегистрировать рукоятку панели отборов активного экрана (этап 5, задача
 * 54035eff; прыжок — требование 0c1e12f6, задача b2238b7c). Возвращает
 * отписку; отписка старого экрана не снимает рукоятку нового (сравнение по
 * ссылке).
 */
export function registerFilterPanelsControl(control: FilterPanelsControl): () => void {
  filterPanelsControls.push(control);
  return () => {
    const index = filterPanelsControls.indexOf(control);
    if (index >= 0) filterPanelsControls.splice(index, 1);
  };
}

/** Доступен ли прыжок в панель отборов на текущем экране. */
export function filterPanelsJumpAvailable(): boolean {
  return filterPanelsControls.some((control) => control.isAvailable());
}

/**
 * Ctrl+Shift+O — прыжок в панель отборов (требование 0c1e12f6): скрытую панель
 * показать, затем войти в неё программно (эквивалент F6+Enter). `false` —
 * активного экрана с панелью отбора нет или показать её нельзя.
 */
export function jumpToFilterPanels(): boolean {
  const control = filterPanelsControls.find((candidate) => candidate.isAvailable());
  if (control === undefined) return false;
  if (!control.show()) return false;
  return jumpToPanel(control.panelId());
}

/* ------------------------------------------------------------------ *
 * Тестовые и отладочные операции.
 * ------------------------------------------------------------------ */

/** Сброс состояния модуля между тестами (в продукте не вызывается). */
export const panelNavInternals = {
  reset(): void {
    if (framedRoot !== null) framedRoot.classList.remove(UI_PANEL_CURRENT_CLASS);
    framedRoot = null;
    if (panelLevelActive) releaseLevelContext?.();
    releaseLevelContext = null;
    panelLevelActive = false;
    panels.clear();
    bodyIds.clear();
    activeId = null;
    filterPanelsControls.length = 0;
    panelEnterListeners.clear();
    levelListeners.clear();
    pointerDoc = null;
    levelContextDefined = false;
  },
  /** Панельный уровень включён (для проб и сторожа). */
  levelActive(): boolean {
    return panelLevelActive;
  },
  /** Корень с рамкой панельного уровня (для проб и сторожа). */
  framedRoot(): HTMLElement | null {
    return framedRoot;
  },
};
