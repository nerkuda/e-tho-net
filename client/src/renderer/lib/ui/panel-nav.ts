/**
 * Панельное дерево рабочего стола — регионы окна и обход F6/Shift+F6 (ТП 5
 * «Навигационная модель», ADR `5480424c`, элемент `af1b8485`, требования
 * `cced8e02`/`dbd411e1`/`7cf92fd8`/`6d842f7c`/`0f4d4571`/`80b15fe0`/`b69d1740`,
 * задача 59271539).
 *
 * **Зачем модуль отдельный.** Дерево областей окна нужно сразу всем экранам:
 * `nav-core.ts` чист от DOM и об областях не знает, `collapsible.ts` знает только
 * свою секцию, `lib/keymap.ts` — только перехват. Здесь живёт единственное
 * понятие «панель экрана»: владелец объявляет панели в порядке обхода, модуль
 * размечает регионы, ведёт активную панель и переводит в неё каретку.
 *
 * **Порядок обхода.** Pre-order по объявленному дереву (`parentId`), родитель
 * перед детьми; порядок задаёт объявление, а не геометрия DOM. Цикл замыкается
 * в пределах объявленного леса — это и есть активная вкладка/экран: панели
 * неактивной вкладки не объявлены и потому не посещаются. Скрытая панель
 * (`isHidden`, `hidden` на корне, предок с `.hidden`/`inert`/`aria-hidden`) из
 * обхода выпадает; единственная панель оставляет F6 на себе (требование `dbd411e1`).
 *
 * **Цель входа** (требование `7cf92fd8`, ветви — в {@link PanelTarget}):
 * сохранённый текущий элемент панели (контейнер каретки `current-element.ts`),
 * иначе заголовок, иначе первый фокусируемый элемент тела (у панели без
 * объявленного тела — разметки её корня), иначе сама панель с `tabindex=-1`. Тело свёрнутой панели недоступно: модуль помечает его `inert`
 * и `aria-hidden` (или владелец снимает его сам через `collapsible`), а
 * каретка/фокус из тела переезжают на заголовок (требование `6d842f7c`).
 *
 * **Клавиши здесь не перехватываются.** F6/Shift+F6 — записи реестра действий
 * (`app.ts`, класс `navigation`), исполняет диспетчер `lib/keymap.ts`
 * (требование `b69d1740`). Единственный элемент-scoped обработчик — Space/Enter
 * на заголовке сворачиваемой панели (WAI-ARIA disclosure), он общий с
 * `collapsible.ts` ({@link wireDisclosureKeys}); экранных `keydown`-обработчиков
 * F6 нет — за этим следит `guard-keymap-single-point`.
 *
 * **Чего модуль не делает.** Не переключает вкладки, виды и экраны; не рисует
 * вид панели (оформление — владельца, здесь только то, без чего регион не
 * читается); не добавляет клик по заголовку (клик остаётся за владельцем —
 * `collapsible` или собственный обработчик экрана).
 */

import { t, type MessageKey } from '../i18n.js';
import { wireDisclosureKeys } from './collapsible.js';
import {
  currentCaret,
  firstCaretKey,
  getCurrent,
  releaseCaret,
  restoreCaret,
  setCurrent,
} from './current-element.js';

/** Класс панели-региона (вид — `panel-nav.css`). */
export const UI_PANEL_CLASS = 'ui-panel';

/** Класс заголовка сворачиваемой панели (кнопка-раскрывашка). */
export const UI_PANEL_HEADER_CLASS = 'ui-panel-header';

/** Идентификатор панели: стабильная строка, уникальная на объявленный экран. */
export type PanelId = string;

/**
 * Куда модуль поставил фокус/каретку при переходе в панель — ветви требования
 * `7cf92fd8`. Возвращается внутренними переходами и используется тестами.
 */
export type PanelTarget = 'caret' | 'header' | 'focusable' | 'panel';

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
 * Канал «Показать/скрыть панели отборов» (требование `3c7e92e6`, сценарий
 * `ff4a72ba`): действие реестра общее для всех экранов, а исполнение живёт на
 * экране-потребителе (этап 5, задача 54035eff). Экран с панелью отбора
 * регистрирует здесь свою рукоятку; вне такого экрана действие недоступно по
 * предикату — сочетание не перехватывается и ничего не делает.
 */
export interface FilterPanelsToggle {
  /** Есть ли сейчас экран с панелью отбора. */
  isAvailable(): boolean;
  /** Показать/скрыть панель; `true` — нажатие обработано. */
  toggle(): boolean;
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
   * панелей без контейнера каретки (редактор, полосы). Возврат F6 встаёт на него.
   */
  lastFocused: HTMLElement | null;
}

/** Корни, которым уже подключён `focusin`-учёт активности панели. */
const focusTracked = new WeakSet<HTMLElement>();

const panels = new Map<PanelId, PanelState>();
let activeId: PanelId | null = null;
let filterPanels: FilterPanelsToggle | null = null;

/**
 * Слушатели программного перехода в панель (F6/Shift+F6). Экранам нужно
 * отличить переход от обычного ухода фокуса: строка поиска сворачивает свою
 * панель при уходе в соседнюю панель, но не при `mousedown` по цели вне неё
 * (жест «облачко → условие отбора», критерий 6 задачи 31b228f0). Слушатель
 * получает id панели, в которую встал фокус, — уже после его расстановки.
 */
const panelEnterListeners = new Set<(id: PanelId) => void>();

/**
 * Подписаться на программный переход в панель (F6/Shift+F6). Возвращает
 * отписку (размонтирование владельца).
 */
export function onPanelEnter(listener: (id: PanelId) => void): () => void {
  panelEnterListeners.add(listener);
  return () => {
    panelEnterListeners.delete(listener);
  };
}

/* ------------------------------------------------------------------ *
 * DOM-помощники.
 * ------------------------------------------------------------------ */

/** Узел, несущий фокус клавиатуры (в тестах — подставленный `document`). */
function activeElement(): Element | null {
  const doc = (globalThis as { document?: { activeElement?: Element | null } }).document;
  return doc?.activeElement ?? null;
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
 * Сверить активную панель с фокусом перед обходом: клик/программный фокус
 * делает панель текущей, не дожидаясь F6 (хвост 9f500b76: устаревший `activeId`
 * уводил обход не туда).
 */
function syncActiveFromFocus(): void {
  const id = panelIdOfNode(activeElement());
  if (id !== null && panels.has(id)) activeId = id;
}

/** Фокус пришёл в панель: она становится активной, узел — «текущим». */
function trackFocus(state: PanelState, target: EventTarget | null): void {
  const ctor = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (ctor === undefined || !(target instanceof ctor)) return;
  const node = target as HTMLElement;
  if (panelIdOfNode(node) !== state.spec.id) return;
  activeId = state.spec.id;
  if (node !== state.root) state.lastFocused = node;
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
 * Поиск первого фокусируемого элемента тела.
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
 */
function firstFocusableIn(root: HTMLElement, ownerId?: PanelId): HTMLElement | null {
  for (const child of Array.from(root.children) as HTMLElement[]) {
    const panelOwner = child.getAttribute?.('data-panel-id') ?? null;
    if (ownerId !== undefined && panelOwner !== null && panelOwner !== ownerId) continue;
    if (isFocusableCandidate(child)) return child;
    const nested = firstFocusableIn(child, ownerId);
    if (nested !== null) return nested;
  }
  return null;
}

function firstFocusableOf(state: PanelState): HTMLElement | null {
  if (state.spec.firstFocusable !== undefined) return state.spec.firstFocusable();
  if (state.body !== null) return firstFocusableIn(state.body, state.spec.id);
  // Тело не объявлено (панель видов, строка поиска — полоса без собственного
  // контейнера): первый фокусируемый узел ищем по разметке самого корня, чтобы
  // F6 встал на первую кнопку, а не на регион (требование `7cf92fd8`).
  return firstFocusableIn(state.root, state.spec.id);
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
  const next = !(state.spec.getCollapsed?.() ?? state.collapsed);
  state.spec.setCollapsed?.(next);
  state.collapsed = next;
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
 * Переход в панель.
 * ------------------------------------------------------------------ */

/**
 * Сделать панель активной и поставить в неё каретку/фокус. Ветви цели —
 * требование `7cf92fd8`; каретка ставится ДО перехода, поэтому Shift+F6 из
 * следующей панели возвращает в то же место.
 */
function enterPanel(state: PanelState): PanelTarget {
  const target = placeFocus(state);
  // Слушатели узнают о переходе ПОСЛЕ расстановки фокуса: им нужно знать, куда
  // он попал (панель поиска сворачивает свою панель при уходе, но не при клике).
  for (const listener of panelEnterListeners) listener(state.spec.id);
  return target;
}

/** Расстановка цели входа в панель (ветви {@link PanelTarget}). */
function placeFocus(state: PanelState): PanelTarget {
  activeId = state.spec.id;
  syncCollapsed(state);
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
    if (key === null) {
      // Позиции нет: у панели-списка «текущий по умолчанию» — первая строка
      // (сценарий «Основное без мыши»: F6 из комментария встаёт на строку
      // задач, а не на заголовок). Заголовок остаётся целью, когда контейнера
      // нет или он пуст (требование `7cf92fd8`).
      const first = firstCaretKey(caretId);
      if (first !== null) {
        setCurrent(caretId, first, { focus: true, scroll: true });
        key = first;
      }
    }
    if (key !== null) return 'caret';
  }
  const header = state.header;
  if (header !== null && (headerInteractive(state) || state.collapsed)) {
    // Ушли из контейнера каретки — «текущим» окна оставаться нечему.
    releaseCaret();
    header.focus();
    return 'header';
  }
  // «Сохранённый текущий элемент» панели без контейнера каретки (редактор,
  // полосы): возврат встаёт туда, где пользователь был, а не в первый Tab-узел.
  const last = state.lastFocused;
  if (last !== null && last !== state.root && state.root.contains(last)) {
    releaseCaret();
    last.focus();
    return 'focusable';
  }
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

  return {
    id: spec.id,
    root: state.root,
    header: state.header,
    body: state.body,
    collapsed: () => state.spec.getCollapsed?.() ?? state.collapsed,
    setCollapsed: (collapsed: boolean) => {
      if (state.spec.collapsible !== true) return;
      state.spec.setCollapsed?.(collapsed);
      state.collapsed = collapsed;
      applyCollapsed(state);
    },
    sync: () => syncCollapsed(state),
    remove: () => removePanel(spec.id),
  };
}

/** Снять панель с обхода (размонтирование экрана/вкладки). */
export function removePanel(id: PanelId): void {
  if (!panels.delete(id)) return;
  if (activeId === id) activeId = null;
}

/** Идентификаторы видимых панелей в порядке обхода F6 (для тестов и отладки). */
export function panelOrder(): readonly PanelId[] {
  return visiblePanels().map((state) => state.spec.id);
}

/** Есть ли на экране хотя бы одна видимая панель (предикат F6-действий). */
export function hasPanels(): boolean {
  return visiblePanels().length > 0;
}

/** Активная панель (последняя, в которую переводили каретку), либо `null`. */
export function activePanel(): PanelId | null {
  return activeId;
}

/**
 * Перейти к следующей видимой панели (F6), с циклом в конце. `false` — панелей
 * нет, нажатие не обработано. На единственной панели остаётся на ней.
 */
export function nextPanel(): boolean {
  syncActiveFromFocus();
  const visible = visiblePanels();
  if (visible.length === 0) return false;
  const index = visible.findIndex((state) => state.spec.id === activeId);
  const target = visible[(index + 1) % visible.length]!;
  enterPanel(target);
  return true;
}

/** Перейти к предыдущей видимой панели (Shift+F6), с циклом в начале. */
export function prevPanel(): boolean {
  syncActiveFromFocus();
  const visible = visiblePanels();
  if (visible.length === 0) return false;
  const index = visible.findIndex((state) => state.spec.id === activeId);
  const target =
    index < 0
      ? visible[visible.length - 1]!
      : visible[(index - 1 + visible.length) % visible.length]!;
  enterPanel(target);
  return true;
}

/* ------------------------------------------------------------------ *
 * Панели отборов (Ctrl+Shift+O): исполнение — на экране-потребителе.
 * ------------------------------------------------------------------ */

/**
 * Зарегистрировать рукоятку панелей отборов активного экрана (этап 5,
 * задача 54035eff). Возвращает отписку; отписка старого экрана не снимает
 * рукоятку нового (сравнение по ссылке).
 */
export function registerFilterPanelsToggle(control: FilterPanelsToggle): () => void {
  filterPanels = control;
  return () => {
    if (filterPanels === control) filterPanels = null;
  };
}

/** Доступно ли действие «Показать/скрыть панели отборов» на текущем экране. */
export function filterPanelsToggleAvailable(): boolean {
  return filterPanels?.isAvailable() === true;
}

/** Показать/скрыть панели отборов; `false` — экрана с панелями нет. */
export function toggleFilterPanels(): boolean {
  return filterPanels?.toggle() === true;
}

/* ------------------------------------------------------------------ *
 * Тестовые и отладочные операции.
 * ------------------------------------------------------------------ */

/** Сброс состояния модуля между тестами (в продукте не вызывается). */
export const panelNavInternals = {
  reset(): void {
    panels.clear();
    bodyIds.clear();
    activeId = null;
    filterPanels = null;
    panelEnterListeners.clear();
  },
};
