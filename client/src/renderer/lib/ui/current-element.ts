/**
 * Навигационная каретка — «текущий элемент окна» (ТП 5 «Навигационная модель»,
 * ADR `d99c9d78`, элементы `c2e1a8d5`/`0a3a15d4`; задача `5246bd93`).
 *
 * **Что это.** Единственный владелец понятия «на этот элемент применятся
 * клавиши». Каретка ОДНА на активное окно (позиция `{containerId, key}`),
 * каретка ≠ выделение (выделенных может быть много, каретка одна) и ≠ фокус
 * (фокус — указатель клавиатуры, каретка — текущий элемент поверхности).
 * Клавиши модуль НЕ перехватывает: правила стрелок живут в `nav-core.ts`, модуль
 * переводит решение владельца в состояние, доступность и рамку.
 *
 * **Механики контейнера** (требование `6136196f`). Контейнер объявляет при
 * регистрации одну из двух:
 * - `roving` — у текущего элемента `tabindex=0`, у остальных `-1`, DOM-фокус на
 *   самом элементе;
 * - `activedescendant` — контейнер одна точка остановки Tab, фокус на корне,
 *   текущая строка указана `aria-activedescendant`.
 * Модуль приводит обе к одному состоянию «текущий», чтобы механики не
 * расходились.
 *
 * **Отрисовка** (требования `85770e64`, `b369b777`, `b55a1d87`). На прочих
 * поверхностях каретка — один класс {@link CARET_FRAME_CLASS} (тонкая сплошная
 * рамка цвета фокуса слоя, вид — `current-element.css`). На элементе, который
 * уже несёт DOM-фокус, роль каретки исполняет его focus-ring: второй рамки
 * модуль не рисует. На карте каретку исполняет существующая курсорная рамка
 * `.kbd-cursor` (`canvas/kbd-nav.ts`) — туда модуль не вмешивается. Совпадение с
 * элементом, открытым в редакторе, снимает рамку правилом {@link
 * shouldDrawCurrentFrame} (`nav-core.ts`, ADR `e6d48e09`).
 *
 * **Позиция per-контейнер** (требование `2699cf7a`). Каждый контейнер помнит
 * свою последнюю позицию и восстанавливает её при возврате (`restoreCaret`).
 * Хранение — НЕ здесь: владелец передаёт колбэки `persist` (`ui_state`, L4; у
 * контейнера внутри таба ключ получает суффикс `: <tab_id>` — L4+tab). Модуль
 * не знает ни про БД, ни про сеть, ни про `store`.
 *
 * **Прокрутка** (требование `82b1ab9b`). Подводка к элементу
 * (`scrollIntoView({block:'nearest'})`) — только при клавиатурном перемещении
 * (`setCurrent(..., { scroll: true })`); клик и контекстное меню прокрутку не
 * меняют. Контейнер при этом не перерисовывается.
 *
 * **Чистота.** Модуль зависит только от `nav-core.ts`: ни `store`, ни сети, ни
 * `ui_state`, ни слушателей `keydown`. Это стережёт `guard-caret-module`.
 */

import { shouldDrawCurrentFrame } from './nav-core.js';

/** Единственный класс-модификатор каретки `lib/ui` (вид — `current-element.css`). */
export const CARET_FRAME_CLASS = 'ui-caret-frame';

/** Механика контейнера: roving tabindex или `aria-activedescendant` на корне. */
export type CaretMechanic = 'roving' | 'activedescendant';

/** Ключ элемента каретки; `null` — каретка на самом контейнере (он пуст). */
export type CaretKey = string | null;

/** Позиция каретки в окне: контейнер и ключ его элемента. */
export interface CaretPosition {
  containerId: string;
  key: CaretKey;
}

/** Подписчик смены текущего элемента; `null` — каретки в окне нет. */
export type CaretListener = (position: CaretPosition | null) => void;

/**
 * Хранение позиции контейнера силами владельца (`ui_state`, L4 / L4+tab).
 * Модуль формирует ключ хранения и не знает, где он лежит.
 */
export interface CaretPersist {
  read(storageKey: string): string | null;
  write(storageKey: string, key: CaretKey): void;
}

/** Объявление контейнера каретки. */
export interface CaretContainerOptions {
  /** Постоянный id контейнера (префикс ключа хранения и адрес для `setCurrent`). */
  id: string;
  mechanic: CaretMechanic;
  /** Корень контейнера: он же точка остановки Tab для `activedescendant`. */
  root: HTMLElement;
  /** Ключи элементов в порядке показа (фильтр/виртуализацию учитывает владелец). */
  keys: () => readonly string[];
  /** DOM-узел элемента по ключу; `null` — элемент не отрисован. */
  elementOf: (key: string) => HTMLElement | null;
  /**
   * Таб, внутри которого живёт контейнер: ключ хранения получает суффикс
   * `: <tabId>` (L4+tab, требование `2699cf7a`), чтобы табы одной сети не
   * перетирали позиции друг друга.
   */
  tabId?: string | null;
  /** Ключ элемента, открытого в редакторе (правило двухрамочности). */
  openedKey?: () => CaretKey;
  persist?: CaretPersist;
}

/** Настройки установки текущего элемента. */
export interface SetCurrentOptions {
  /** Перевести DOM-фокус на каретку (механика решает, куда: элемент или корень). */
  focus?: boolean;
  /** Подвести элемент в видимую часть контейнера (только клавиатурное движение). */
  scroll?: boolean;
}

/** Состояние зарегистрированного контейнера. */
interface ContainerState {
  options: CaretContainerOptions;
  storageKey: string;
  /** Последняя позиция этого контейнера (то, что вернёт `getCurrent`). */
  lastKey: CaretKey;
  /** Последний известный индекс текущего: «ближайший» при исчезновении элемента. */
  index: number;
  /** Стабильные id элементов для `aria-activedescendant` (по ключу). */
  ids: Map<string, string>;
  /** Все выданные id контейнера — защита от совпадения после замены символов. */
  usedIds: Set<string>;
  /** Счётчик для генерации id строк контейнера. */
  seq: number;
}

/** Зарегистрированные контейнеры по id. */
const containers = new Map<string, ContainerState>();

/** Текущая (глобальная) позиция каретки; `null` — каретка не установлена. */
let position: CaretPosition | null = null;

/** Узлы, которым модуль выставил класс каретки (снимается при переезде). */
const painted = new Set<HTMLElement>();

/** Подписчики смены текущего. */
const listeners = new Set<CaretListener>();

/** Последовательность для уникальных id элементов `activedescendant`. */
let containerSeq = 0;

/** Ключ хранения позиции контейнера: `id` или `id: <tabId>` (L4+tab). */
function storageKeyOf(options: CaretContainerOptions): string {
  const tabId = options.tabId ?? null;
  return tabId === null || tabId === '' ? options.id : `${options.id}: ${tabId}`;
}

/**
 * DOM-узел, несущий фокус клавиатуры. В шиме тестов `ownerDocument` нет —
 * фолбэк на глобальный `document`.
 */
function focusedNode(root: HTMLElement): Element | null {
  const doc = (root as { ownerDocument?: Document | null }).ownerDocument;
  if (doc !== undefined && doc !== null) return doc.activeElement;
  const fallback = (globalThis as { document?: Document }).document;
  return fallback?.activeElement ?? null;
}

/**
 * Элемент уже несёт индикацию фокуса: сам в фокусе или фокус внутри него
 * (чекбокс строки). Вторая рамка каретки на нём не рисуется (требование
 * `b369b777`).
 *
 * Фокус считается индикацией только если браузер показывает кольцо
 * `:focus-visible`. Клик по строке `aria-activedescendant` с `tabindex=-1`
 * ставит на неё DOM-фокус без кольца — и рамка каретки обязана остаться
 * видимой (хвост приёмки 5246bd93, задача 59271539). В окружении без
 * `matches(':focus-visible')` (тестовый DOM-шим) поведение прежнее: фокус
 * считается видимым.
 */
function carriesFocusRing(element: HTMLElement, root: HTMLElement): boolean {
  const active = focusedNode(root);
  if (active === null) return false;
  if (active === element) return showsFocusRing(active);
  return element.contains(active) && showsFocusRing(active);
}

/** Показывает ли браузер у узла кольцо `:focus-visible` (без селектора — да). */
function showsFocusRing(element: Element): boolean {
  const matches = (element as { matches?: (selector: string) => boolean }).matches;
  if (typeof matches !== 'function') return true;
  try {
    return matches.call(element, ':focus-visible');
  } catch {
    return true;
  }
}

/** Снять класс каретки со всех узлов, которым его выставлял модуль. */
function clearPainted(): void {
  for (const node of painted) node.classList.remove(CARET_FRAME_CLASS);
  painted.clear();
}

/** Ключ элемента открытого в редакторе, если владелец его объявил. */
function openedKeyOf(state: ContainerState): CaretKey {
  return state.options.openedKey?.() ?? null;
}

/** Стабильный DOM-id строки для `aria-activedescendant`. */
function idOf(state: ContainerState, key: string): string {
  const known = state.ids.get(key);
  if (known !== undefined) return known;
  const slug = key.replace(/[^\w-]/g, '_');
  const base = `ui-caret-${state.seq}-${slug}`;
  // Разные ключи после замены спецсимволов могут совпасть (`a b` и `a-b`) —
  // дубли DOM-id сломали бы `aria-activedescendant`: разводим суффиксом.
  let id = base;
  let suffix = 1;
  while (state.usedIds.has(id)) {
    suffix += 1;
    id = `${base}-${suffix}`;
  }
  state.ids.set(key, id);
  state.usedIds.add(id);
  return id;
}

/**
 * Отдать механики контейнера в согласованное состояние: `roving` — единственный
 * `tabindex=0` у текущей строки и корень НЕ точка остановки Tab;
 * `activedescendant` — корень одна точка остановки Tab, строки не таббируемы,
 * текущая указана `aria-activedescendant`. Сбрасываются ОБЕ механики, а не
 * только текущая: при перерегистрации с другой механикой иначе остаётся вторая
 * точка остановки Tab (требование `6136196f`). Идемпотентно: вызывается и
 * после перерисовки строк.
 */
function syncMechanics(state: ContainerState): void {
  const { mechanic, root, keys, elementOf } = state.options;
  const ordered = keys();
  if (mechanic === 'roving') {
    const target =
      state.lastKey !== null && ordered.includes(state.lastKey)
        ? state.lastKey
        : (ordered[0] ?? null);
    for (const key of ordered) {
      const element = elementOf(key);
      if (element === null) continue;
      element.tabIndex = key === target ? 0 : -1;
    }
    root.tabIndex = -1;
    root.removeAttribute('aria-activedescendant');
    return;
  }
  // `activedescendant`: строки — не точки остановки Tab; бывший roving-контейнер
  // приносит `tabindex=0` на своей строке, поэтому сбрасываем у всех.
  for (const key of ordered) {
    const row = elementOf(key);
    if (row !== null) row.tabIndex = -1;
  }
  root.tabIndex = 0;
  const key = state.lastKey;
  const element = key === null ? null : elementOf(key);
  if (key === null || element === null) {
    root.removeAttribute('aria-activedescendant');
    return;
  }
  if (element.id === '') element.id = idOf(state, key);
  root.setAttribute('aria-activedescendant', element.id);
}

/** Подвести элемент в видимую часть контейнера минимально (без перерисовки). */
function reveal(element: HTMLElement): void {
  element.scrollIntoView?.({ block: 'nearest' });
}

/**
 * Узел лежит в скрытом поддереве (`inert`/`aria-hidden`) до корня контейнера:
 * рамка каретки там не рисуется — тела свёрнутых панелей недоступны, и
 * «осиротевшая» позиция не должна светиться внутри (хвост 9f500b76).
 */
function inHiddenSubtree(element: HTMLElement, root: HTMLElement): boolean {
  let node: Element | null = element;
  while (node !== null) {
    if (node.hasAttribute?.('inert') === true) return true;
    if (node.getAttribute?.('aria-hidden') === 'true') return true;
    if (node === root) return false;
    node = node.parentElement ?? null;
  }
  return false;
}

/** Нарисовать каретку по текущей позиции; снимает прежнюю рамку. */
function paint(): void {
  clearPainted();
  if (position === null) return;
  const state = containers.get(position.containerId);
  if (state === undefined) return;
  const root = state.options.root;
  const element = position.key === null ? root : state.options.elementOf(position.key);
  if (element === null) return;
  if (position.key !== null && !shouldDrawCurrentFrame(position.key, openedKeyOf(state))) {
    return; // элемент открыт в редакторе — остаётся его сплошная рамка
  }
  if (inHiddenSubtree(element, root)) return; // тело свёрнутой панели не показывает каретку
  if (carriesFocusRing(element, root)) return; // роль каретки исполняет focus-ring
  element.classList.add(CARET_FRAME_CLASS);
  painted.add(element);
}

/** Уведомить подписчиков о новой позиции (`null` — каретки нет). */
function notify(next: CaretPosition | null): void {
  for (const listener of [...listeners]) listener(next === null ? null : { ...next });
}

/**
 * Зарегистрировать контейнер каретки (повторный вызов с тем же id обновляет
 * объявление — владелец перерегистрирует его после пересборки разметки).
 * Позиция контейнера при этом сохраняется, механика и рамка применяются заново.
 */
export function registerCaretContainer(options: CaretContainerOptions): void {
  const previous = containers.get(options.id);
  const state: ContainerState = previous ?? {
    options,
    storageKey: storageKeyOf(options),
    lastKey: null,
    index: 0,
    ids: new Map<string, string>(),
    usedIds: new Set<string>(),
    seq: (containerSeq += 1),
  };
  state.options = options;
  state.storageKey = storageKeyOf(options);
  containers.set(options.id, state);
  syncMechanics(state);
  paint();
}

/** Снять регистрацию контейнера (закрытие панели/таба): рамка и позиция уходят. */
export function unregisterCaretContainer(containerId: string): void {
  const state = containers.get(containerId);
  if (state === undefined) return;
  containers.delete(containerId);
  if (position !== null && position.containerId === containerId) {
    position = null;
    clearPainted();
    notify(null);
  }
}

/**
 * Сделать элемент текущим (каретка). Прежний текущий теряет признак — каретка
 * в окне одна (требование `0a3a15d4`). `key = null` — каретка на пустом
 * контейнере (на его корне).
 */
export function setCurrent(
  containerId: string,
  key: CaretKey,
  options: SetCurrentOptions = {},
): void {
  const state = containers.get(containerId);
  if (state === undefined) return;
  const nextKey = key === null || key === '' ? null : key;
  const ordered = state.options.keys();
  const nextIndex = nextKey === null ? state.index : ordered.indexOf(nextKey);
  const changed =
    position === null || position.containerId !== containerId || position.key !== nextKey;

  state.lastKey = nextKey;
  if (nextIndex >= 0) state.index = nextIndex;
  position = { containerId, key: nextKey };

  syncMechanics(state);
  paint();

  const element = nextKey === null ? null : state.options.elementOf(nextKey);
  if (options.focus === true) {
    if (state.options.mechanic === 'roving' && element !== null) element.focus();
    else state.options.root.focus();
  }
  if (options.scroll === true && element !== null) reveal(element);

  if (changed) {
    // Пустой контейнер НЕ затирает сохранённую позицию: данные могут приехать к
    // моменту возврата, и запомненная строка снова будет существовать.
    if (nextKey !== null) state.options.persist?.write(state.storageKey, nextKey);
    notify({ ...position });
  }
}

/**
 * Восстановить позицию контейнера из хранилища владельца (возврат по F6/Tab и
 * из диалога, требование `2699cf7a`). Возвращает ключ, на который встала
 * каретка, либо `null`, если сохранять было нечего (первый вход — правило
 * «куда встать» решает вызывающий, требование `7cf92fd8`).
 *
 * - сохранённый элемент найден — каретка на нём;
 * - элемент исчез — на ближайший по последнему известному индексу (не дальше
 *   конца набора; без индекса в памяти — первый);
 * - контейнер пуст — каретка на самом контейнере.
 */
export function restoreCaret(containerId: string, options: SetCurrentOptions = {}): CaretKey {
  const state = containers.get(containerId);
  if (state === undefined) return null;
  const ordered = state.options.keys();
  if (ordered.length === 0) {
    setCurrent(containerId, null, options);
    return null;
  }
  const saved = state.options.persist?.read(state.storageKey) ?? null;
  if (saved === null) return null;
  let key: string;
  if (ordered.includes(saved)) {
    key = saved;
  } else {
    const index = Math.min(Math.max(state.index, 0), ordered.length - 1);
    key = ordered[index] ?? ordered[0]!;
  }
  setCurrent(containerId, key, options);
  return key;
}

/**
 * Текущий ключ контейнера (его собственная последняя позиция, даже когда
 * каретка окна стоит в другом контейнере).
 */
export function getCurrent(containerId: string): CaretKey {
  return containers.get(containerId)?.lastKey ?? null;
}

/**
 * Первый ключ контейнера в порядке показа либо `null` (контейнер не объявлен или
 * пуст). Нужен выбору цели входа F6: у панели-списка с элементами «текущий по
 * умолчанию» — первая строка, а не её заголовок (сценарий `1f0a1bf0`).
 */
export function firstCaretKey(containerId: string): CaretKey {
  return containers.get(containerId)?.options.keys()[0] ?? null;
}

/** Текущая позиция каретки окна; `null` — каретка не установлена. */
export function currentCaret(): CaretPosition | null {
  return position === null ? null : { ...position };
}

/**
 * Повторно применить каретку: признаки механики всех контейнеров и рамку по
 * текущей позиции. Нужно после перерисовки строк (узлы новые) — владелец зовёт
 * после своей отрисовки; контейнер модуль не перерисовывает.
 */
export function applyCaretFrame(): void {
  for (const state of containers.values()) syncMechanics(state);
  paint();
}

/**
 * Снять ОТРИСОВКУ каретки, сохранив позицию: окно потеряло фокус — рамки нет,
 * при возврате {@link applyCaretFrame} покажет её на прежнем месте (элемент
 * `c2e1a8d5`, состояние «покой»).
 */
export function clearCaret(): void {
  clearPainted();
}

/**
 * Отпустить каретку окна: снять отрисовку И позицию. Нужно переходам фокуса вне
 * контейнеров (F6 на заголовок/в панель, свёртывание панели с кареткой): иначе
 * «текущим» окна остаётся элемент панели, из которой фокус ушёл, и повторное
 * {@link applyCaretFrame} воскрешает там рамку (замечание приёмки 59271539).
 *
 * Сохранённые позиции самих контейнеров (`persist`, `lastKey`) не трогаются —
 * возврат `restoreCaret` по-прежнему встаёт на прежний элемент. Подписчики
 * получают `null`, как при снятии текущего контейнера.
 */
export function releaseCaret(): void {
  clearPainted();
  if (position === null) return;
  position = null;
  notify(null);
}

/**
 * Подписка на смену текущего элемента: `CaretPosition` — новая каретка,
 * `null` — каретки в окне не осталось (текущий контейнер снят). Возврат —
 * отписка.
 */
export function onCaretChange(listener: CaretListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Тестовый сброс состояния модуля (реестр контейнеров, позиция, подписки). */
export const currentElementInternals = {
  reset(): void {
    clearPainted();
    containers.clear();
    listeners.clear();
    position = null;
  },
};
