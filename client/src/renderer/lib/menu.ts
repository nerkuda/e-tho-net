/**
 * Общий словарь пунктов меню клиента (08-ui-spec.md §2.6, §8; требование
 * f9ad4f53 «Контекстное меню карты — на общем словаре пунктов меню»).
 *
 * Единственное описание пункта меню — тип {@link MenuItem}; единственный
 * способ собрать пункты — конструкторы словаря {@link menuAction},
 * {@link menuChoice}, {@link menuSubmenu} и разделитель {@link MENU_SEPARATOR}.
 * Меню карты мыслей и меню экранов строятся только из них: самодельные
 * объекты-пункты (`{ label: … }`) в месте сборки запрещены — за этим следит
 * сторож `tests/guard-canvas-menu-dictionary.test.ts`.
 *
 * Одно готовое меню поддерживает один уровень hover-подменю, закрытие кликом
 * вне / Escape / потерей фокуса / изменением размера окна, флаги пункта
 * `disabled` / `danger` / `checked` и клавиатурный профиль списка выбора
 * (↑/↓/→/←/Enter/Esc, ARIA `listbox`/`option`, 0.15.4, ADR 8f0e9412).
 * Клавиатура — УМОЛЧАНИЕ любого меню (требование 77319b3a, задача 611d47d1):
 * меню, открытое мышью, тоже отвечает на клавиши; отказ — осознанный
 * `keyboard: false` с обоснованием в месте вызова (белый список сторожа
 * `guard-menu-keyboard`). Потребители: меню тулбара, меню мысли холста и
 * редактора, меню сортировки зон, панель выделения, меню списков.
 *
 * Позиционирование — `@floating-ui/dom` (задача 611d47d1): точка открытия —
 * виртуальный якорь, `flip` разворачивает меню над точкой у нижнего края окна,
 * `shift` сдвигает внутрь окна у боковых. Отдельного модуля-фасада нет: меню —
 * собственный модуль рендерера (пункт 11 тех.проекта), а не вендорская
 * Web Component (ADR 03eb2c61).
 *
 * Строк интерфейса у словаря нет: подпись пункта задаёт потребитель (при
 * переводе — `t('…')` из `lib/i18n.ts`).
 */

import { computePosition, flip, offset, shift, size, type Middleware } from '@floating-ui/dom';
import { div, el, span } from './dom.js';
import { noteFocusOrigin } from './focus-origin.js';
import {
  binding,
  defineKeyContext,
  pushKeyContext,
  pushKeyOverlay,
  undefineKeyContext,
} from './keymap.js';
import { registerMenuActions } from './action-registry.js';
import { menuActionChord } from './menu-chord.js';
import { setMenuAddressee } from './menu-addressee.js';
import { nextNavIndex, resolveNavAction } from './ui/nav-core.js';

/** A menu entry: leaf with `onClick` or a parent with `submenu`.
 *  `dragId` marks a row as a drag source for a thought (the history dropdown)
 *  — it lands in `row.dataset['dragId']` for the caller to wire up. */
export interface MenuItem {
  label: string;
  /** A glyph string (rendered as text) or a DOM node (e.g. an inline-SVG
   *  icon). DOM nodes get the same `menu-item-icon` class wrapper so the
   *  layout stays consistent across both shapes. */
  icon?: string | Node;
  /**
   * Ready-made row content instead of the `icon` + `label` pair — for rich
   * rows (e.g. a thought cloud from the shared factory). Rendered in a
   * full-width `.menu-item-content` wrapper; `label` stays the textual
   * caption of the row (accessibility).
   */
  content?: Node;
  submenu?: MenuItem[];
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  dragId?: string;
  /**
   * id действия реестра, которому соответствует пункт (требование `3cc99fb8`).
   * Задан — строка получает в правой колонке основное действующее сочетание
   * (`.menu-item-chord`), собранное общим форматтером; нет — подписи нет.
   */
  actionId?: string;
  onClick?: () => void;
}

/** A visible separator. */
export const MENU_SEPARATOR: MenuItem = { label: '—' };

/**
 * Якорь позиционирования меню: элемент и выравнивание по его краю.
 * `align: 'end'` — правый край меню по правому краю якоря (кнопка `▾N` у
 * правой границы окна), `'start'` (по умолчанию) — по левому.
 */
export interface MenuAnchor {
  element: Element;
  align?: 'start' | 'end';
}

/**
 * Опции готового меню (профили поведения).
 *
 * `keyboard` — клавиатурная навигация по строкам (0.15.4, ADR 8f0e9412,
 * элемент 50299ca1 «Список выбора привязки дневниковой записи»): ↑/↓ двигают
 * подсвеченный пункт с пропуском недоступных, →/Enter/Space раскрывают подменю,
 * ← закрывает подменю, Enter выбирает его, текущий пункт подсвечен, контейнер —
 * ARIA `listbox`, строки — `option` с `aria-selected`. С задачи 611d47d1
 * (требование 77319b3a) профиль ВКЛЮЧЁН ПО УМОЛЧАНИЮ; отказ — только
 * `keyboard: false` с обоснованием в коде и записью в белом списке сторожа
 * `guard-menu-keyboard`. Клавиши гасятся в СУЩЕСТВУЮЩЕМ capture-слушателе
 * ({@link showMenuAt}) с `stopImmediatePropagation`: иначе стрелки одновременно
 * двигали бы список результатов/холст под меню (сторож
 * `guard-keymap-single-point` — второй слушатель здесь не заводится).
 */
export interface MenuOptions {
  /**
   * Клавиатурный профиль списка выбора. По умолчанию `true`; `false` —
   * осознанный отказ (обоснование обязательно, см. сторож).
   */
  keyboard?: boolean;
  /**
   * Якорь меню — элемент, к которому оно привязано (кнопка `▾N`, кнопка
   * панели). Не задан — меню ставится по точке `(x, y)` открытия.
   */
  anchor?: MenuAnchor;
  /**
   * Владелец меню — метка источника, который его открыл (`reminder-flag` и т. п.).
   * Нужна, чтобы фоновое обновление компонента закрывало ТОЛЬКО своё меню:
   * {@link closeMenuOwnedBy} (ошибка 0ffa00e4).
   */
  owner?: string;
}

/** Опции пункта словаря — всё, кроме подписи, обработчика и подменю. */
export interface MenuItemOptions {
  /** Значок: строка-глиф (текстом) или DOM-узел (например, inline-SVG). */
  icon?: string | Node;
  /** Готовое содержимое строки вместо пары «значок + подпись». */
  content?: Node;
  /** Пункт недоступен: клик игнорируется, строка приглушена. */
  disabled?: boolean;
  /** Разрушающее действие — опасный вид строки. */
  danger?: boolean;
  /** Идентификатор перетаскивания (попадает в `row.dataset['dragId']`). */
  dragId?: string;
  /** id действия реестра — пункт показывает его основное сочетание. */
  actionId?: string;
}

/** Разворачивает опции в поля пункта, не заводя `undefined`-ключей. */
function withOptions(item: MenuItem, options: MenuItemOptions): MenuItem {
  if (options.icon !== undefined) item.icon = options.icon;
  if (options.content !== undefined) item.content = options.content;
  if (options.disabled !== undefined) item.disabled = options.disabled;
  if (options.danger !== undefined) item.danger = options.danger;
  if (options.dragId !== undefined) item.dragId = options.dragId;
  if (options.actionId !== undefined) item.actionId = options.actionId;
  return item;
}

/**
 * Пункт-действие: лист меню с обработчиком. Основа словаря. `onClick` не
 * задан — строка без действия (обычно вместе с `disabled`: так показывают
 * недоступный режим, не убирая пункт из меню).
 */
export function menuAction(
  label: string,
  onClick?: () => void,
  options: MenuItemOptions = {},
): MenuItem {
  const item: MenuItem = { label };
  if (onClick !== undefined) item.onClick = onClick;
  return withOptions(item, options);
}

/**
 * Пункт-переключатель: отмечает текущий выбранный режим (`checked`) — так
 * показывается активная сортировка зоны и другие взаимоисключающие наборы
 * (по смыслу радио, а не флажок: выбор применяется сразу).
 */
export function menuChoice(
  label: string,
  checked: boolean,
  onClick?: () => void,
  options: MenuItemOptions = {},
): MenuItem {
  const item = menuAction(label, onClick, options);
  item.checked = checked;
  return item;
}

/**
 * Пункт-родитель: при наведении раскрывает подменю (один уровень, см.
 * {@link buildMenu}). Обработчика у самого пункта нет — клик по родителю
 * ничего не делает.
 */
export function menuSubmenu(
  label: string,
  submenu: MenuItem[],
  options: MenuItemOptions = {},
): MenuItem {
  const item = menuAction(label, undefined, options);
  item.submenu = submenu;
  return item;
}

let roots: HTMLElement[] = [];
let dismissers: Array<() => void> = [];
/** Счётчик контекстов диспетчера: у каждого открытия меню свой id. */
let menuContextSeq = 0;
/** Владелец открытого меню (`MenuOptions.owner`); `null` — меню без владельца. */
let currentOwner: string | null = null;

/** Closes the open menu (if any) and its submenus. */
export function closeMenu(): void {
  for (const dismiss of dismissers) dismiss();
  dismissers = [];
  for (const root of roots) root.remove();
  roots = [];
  currentOwner = null;
  // Меню мысли больше не открыто: адресат его команд возвращается экранному
  // правилу (ошибка 2029119a, `lib/menu-addressee.ts`).
  setMenuAddressee(null);
}

/**
 * Закрывает меню, только если его открыл указанный владелец. Фоновое обновление
 * компонента не должно сносить чужое меню: пока пользователь смотрит меню, смена
 * выделенной мысли (перенацеливание шапки редактора) не имеет права его закрыть
 * (ошибка 0ffa00e4).
 */
export function closeMenuOwnedBy(owner: string): void {
  if (currentOwner === owner) closeMenu();
}

/** True when any menu is currently open. */
export function isMenuOpen(): boolean {
  return roots.length > 0;
}

/**
 * Находится ли цель события внутри МЕНЮ (`lib/menu.ts`): его строки или
 * раскрытого подменю. Слои меню порталятся в `document.body`, поэтому клик по
 * строке меню — это клик «по всплывающему слою» для панелей, из которых меню
 * открыто. Строка поиска карты обязана не закрываться по такому нажатию: иначе
 * команда подменю применяется «вслепую», а условия и результаты прячутся вместе
 * с панелью (задача 4b1cc3d4). Один уровень подменю лежит ВНУТРИ корня меню
 * (класс `menu-sub` на том же узле `menu`), поэтому `closest('.menu')` покрывает
 * и строку, и подменю.
 */
export function isInsideMenu(target: EventTarget | null): boolean {
  const node = target as (Element & { closest?(selector: string): Element | null }) | null;
  if (node === null || typeof node !== 'object') return false;
  return typeof node.closest === 'function' && node.closest('.menu') !== null;
}

/**
 * Построители подменю строк (`mouseenter`): клавиатура раскрывает подменю ТЕМ ЖЕ
 * построителем, что и мышь, — второго построителя нет (ошибка 64b18420).
 */
const submenuBuilders = new WeakMap<HTMLElement, () => void>();

/**
 * Двинулся ли указатель после последней прокрутки корня меню (ошибка d15dfc1a):
 * после появления вертикальной прокрутки строки проезжают под НЕПОДВИЖНЫМ
 * курсором, и синтетический `mouseenter` такой строки не должен открывать или
 * пересобирать подменю. Прокрутка корня ставит `false`, первое `mousemove`
 * возвращает `true`; клавиатура это состояние не проверяет — она действует
 * осознанно.
 */
const pointerMovedAfterScroll = new WeakMap<HTMLElement, boolean>();

/**
 * Метрики подписи пункта для решения об обрезке: естественная ширина текста и
 * видимая ширина колонки подписи (`.menu-item-label`).
 */
export interface MenuLabelExtent {
  scrollWidth: number;
  clientWidth: number;
}

/**
 * Текст подсказки обрезанной подписи: подпись не помещается в колонку — полное
 * название уходит во всплывающую подсказку (требование «Обрезка названия — по
 * ширине контейнера, полный текст — подсказкой», `d29b8fd9`), помещается —
 * подсказки нет. Пустая подпись подсказки не получает.
 */
export function menuLabelTooltip(text: string, extent: MenuLabelExtent): string | null {
  if (text === '') return null;
  return extent.scrollWidth > extent.clientWidth ? text : null;
}

/**
 * Проставляет подсказку строкам меню, чью подпись обрезала раскладка (ошибка
 * `f27bbfb0`): колонка сочетания справа сужает колонку подписи, и длинные
 * названия команд видны не полностью. Полное название — в `title` СТРОКИ, а не
 * только подписи: навести курсор можно и на значок/сочетание. Вызывается после
 * вставки меню в документ (до этого раскладки нет и мерить нечего) — и для
 * корня меню, и для каждого лениво построенного подменю.
 *
 * @returns число строк, получивших подсказку.
 */
export function applyMenuLabelTitles(root: HTMLElement): number {
  let titled = 0;
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('.menu-item'))) {
    const label = row.querySelector<HTMLElement>('.menu-item-label');
    if (label === null) continue;
    const tooltip = menuLabelTooltip((label.textContent ?? '').trim(), label);
    if (tooltip === null) {
      // Повторный замер не оставляет подсказку у поместившейся подписи
      // (`title = ''` в браузере снимает и атрибут).
      row.title = '';
      continue;
    }
    row.title = tooltip;
    titled += 1;
  }
  return titled;
}

/** Builds a menu DOM node with items; submenus attach to the root list. */
function buildMenu(items: MenuItem[]): HTMLDivElement {
  const root = div('menu');
  // До первой прокрутки указатель считается «живым»: меню только открылось.
  pointerMovedAfterScroll.set(root, true);
  for (const item of items) {
    if (item.label === '—') {
      root.append(div('menu-sep'));
      continue;
    }
    const row = el('button', 'menu-item', '');
    row.type = 'button';
    row.classList.toggle('menu-item-danger', item.danger === true);
    row.classList.toggle('menu-item-disabled', item.disabled === true);
    row.classList.toggle('menu-item-checked', item.checked === true);
    if (item.dragId !== undefined) row.dataset['dragId'] = item.dragId;
    if (item.content !== undefined) {
      // Rich row: the caller-owned node replaces icon + label entirely.
      const wrap = span('', 'menu-item-content');
      wrap.append(item.content);
      row.append(wrap);
    } else {
      if (item.icon !== undefined) {
        if (typeof item.icon === 'string') {
          row.append(span(item.icon, 'menu-item-icon'));
        } else {
          const wrap = span('', 'menu-item-icon');
          wrap.append(item.icon);
          row.append(wrap);
        }
      }
      row.append(span(item.label, 'menu-item-label'));
    }
    if (item.actionId !== undefined) {
      // Правая колонка сочетания — общий помощник реестра и форматтера
      // (требование 3cc99fb8). Пустая строка — у команды нет сочетания или
      // она не исполнима в текущем контексте: колонка не рисуется.
      row.dataset['actionId'] = item.actionId;
      const chord = menuActionChord(item.actionId);
      if (chord !== '') row.append(span(chord, 'menu-item-chord'));
    }
    if (item.submenu !== undefined) {
      row.append(span('▸', 'menu-item-arrow'));
      // Признак «пункт-родитель» для клавиатуры (→ / Enter / Space раскрывают
      // подменю, ← закрывает): тот же построитель подменю, что у мыши.
      row.dataset['hasSubmenu'] = '1';
    }
    row.addEventListener('click', (event) => {
      event.stopPropagation();
      if (item.disabled === true) return;
      // Строка-мысль (drop-меню закреплённых/истории, `dragId` — её id) —
      // запоминаем её экранный прямоугольник как источник полёта к этой мысли
      // ДО закрытия меню, пока строка ещё в раскладке (дефект 2 задачи
      // e9f0af94).
      if (item.dragId !== undefined) noteFocusOrigin(item.dragId, row);
      closeMenu();
      item.onClick?.();
    });
    const openSub = (): void => {
      // Moving the highlight to ANY row closes this list's open submenu —
      // including disabled/leaf rows (hovering them must not leave the old
      // submenu hanging, 08-ui-spec.md §2.6).
      for (const existing of Array.from(root.querySelectorAll(':scope > .menu-sub'))) {
        existing.remove();
      }
      if (item.disabled === true || item.submenu === undefined) return;
      const sub = buildMenu(item.submenu);
      sub.classList.add('menu-sub');
      // Индекс строки-родителя: клавиатура возвращает по нему подсветку на ← и
      // не держит ссылку на снятый слой (задача 02a99e32, круг 3).
      sub.dataset['parentIndex'] = String(
        Array.from(root.querySelectorAll<HTMLElement>(':scope > .menu-item')).indexOf(row),
      );
      root.append(sub);
      // Подменю построено заново — свои подсказки у обрезанных подписей (ошибка
      // f27bbfb0). Мерить можно только после вставки в документ.
      applyMenuLabelTitles(sub);
      const rect = row.getBoundingClientRect();
      const subRect = sub.getBoundingClientRect();
      const left =
        rect.right + subRect.width > window.innerWidth - 4 ? rect.left - subRect.width : rect.right;
      const top = Math.max(4, Math.min(rect.top, window.innerHeight - subRect.height - 4));
      sub.style.left = `${Math.max(4, left)}px`;
      sub.style.top = `${top}px`;
    };
    submenuBuilders.set(row, openSub);
    row.addEventListener('mouseenter', () => {
      // Строка проехала под неподвижным курсором после прокрутки корня —
      // подменю не открываем и не пересобираем до первого движения указателя
      // (ошибка d15dfc1a). Клавиатура зовёт `openSub` напрямую.
      if (pointerMovedAfterScroll.get(root) === false) return;
      openSub();
    });
    root.append(row);
  }
  return root;
}

/**
 * Удерживает фокус текущего элемента при клике по строке меню: строки не
 * забирают фокус на `mousedown`, поэтому поле, из которого открыто меню
 * (в частности редактор комментария CodeMirror), не выходит из правки, а
 * команда применяется к текущему выделению.
 *
 * Обработчик делегирован на КОНТЕЙНЕР меню в фазе capture: `mousedown` по
 * любой строке-потомку `.menu-item` гасится — в том числе по строкам подменю,
 * которые строятся лениво на `mouseenter` ({@link buildMenu}) и появляются в
 * DOM уже ПОСЛЕ открытия меню, на любой глубине вложенности. Навешивание
 * обработчиков на строки, существовавшие на момент вызова, не защищало ленивые
 * подменю (ошибка 64b18420).
 */
export function guardMenuFocus(menuRoot: HTMLElement): void {
  menuRoot.addEventListener(
    'mousedown',
    (event) => {
      if (isMenuRowTarget(event.target)) event.preventDefault();
    },
    true,
  );
}

/** Цель `mousedown` — строка меню (сама `.menu-item` или её потомок). */
function isMenuRowTarget(target: EventTarget | null): boolean {
  const node = target as (Element & { closest?(selector: string): Element | null }) | null;
  if (node === null || typeof node !== 'object') return false;
  if (node.classList?.contains('menu-item') === true) return true;
  return typeof node.closest === 'function' && node.closest('.menu-item') !== null;
}

/** Клавиатурное управление открытым меню (профиль `keyboard`). */
interface MenuKeyboard {
  /** Сдвинуть подсвеченный пункт; `false` — двигать некуда (край/нет строк). */
  move(action: 'up' | 'down'): boolean;
  /** Выбрать подсвеченный пункт (как клик по строке); `false` — выбирать нечего. */
  activate(): boolean;
  /**
   * → : открыть подменю подсвеченного пункта и встать на его первый доступный
   * пункт. `false` — у пункта подменю нет.
   */
  openSubmenu(): boolean;
  /**
   * ← : закрыть открытое подменю и вернуться на его пункт-родитель.
   * `false` — подменю не открыто (клавиша свободна).
   */
  closeSubmenu(): boolean;
}

/**
 * Подводит строку в видимую область списка (ошибка d15dfc1a): после появления
 * вертикальной прокрутки стрелки уводили подсветку за пределы видимой части
 * меню. Вызывается ТОЛЬКО при пользовательской навигации (`move`,
 * `openSubmenu`, `closeSubmenu`), не на стартовом `mark`: меню в этот момент
 * ещё не позиционировано и прокручивать нечего. `block: 'nearest'` —
 * минимальная прокрутка, меню не прыгает.
 */
function revealMenuRow(row: HTMLElement | null): void {
  if (row === null) return;
  if (typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' });
}

/**
 * Включает клавиатурный профиль меню: ARIA `listbox`/`option`, стартовый пункт —
 * первый доступный, подсветка текущего (`aria-selected`). ↑/↓ ходят по пунктам,
 * → / Enter / Space открывают подменю (пункт-родитель), ← закрывает открытое
 * подменю, Enter/Space выбирают пункт. Логика самих клавиш живёт не здесь, а в
 * capture-слушателе {@link showMenuAt}: экранными слушателями клавиатуры клиент
 * не пользуется (ADR b420b08c, сторож `guard-keymap-single-point`).
 */
function setupMenuKeyboard(root: HTMLElement): MenuKeyboard {
  root.setAttribute('role', 'listbox');

  const rowsOf = (list: HTMLElement): HTMLElement[] =>
    Array.from(list.querySelectorAll<HTMLElement>(':scope > .menu-item'));
  /** Доступные пункты: по недоступным стрелки не ходят. */
  const enabledOf = (list: HTMLElement): HTMLElement[] =>
    rowsOf(list).filter((row) => !row.classList.contains('menu-item-disabled'));

  /**
   * Открытое подменю корня. Слой строит и снимает `mouseenter` (см.
   * {@link buildMenu}), поэтому состояние читается из DOM, а не хранится в
   * замыкании: подменю, снятое наведением на другой пункт, не оставляет
   * «фантомного» активного списка, по которому Enter исполнял бы невидимую
   * команду (задача 02a99e32, круг 3).
   */
  const openSubOf = (): HTMLElement | null => {
    const subs = Array.from(root.querySelectorAll<HTMLElement>(':scope > .menu-sub'));
    return subs[subs.length - 1] ?? null;
  };
  /** Список, в котором сейчас курсор: открытое подменю либо корень меню. */
  const activeList = (): HTMLElement => openSubOf() ?? root;
  /**
   * Список, которому ПРИНАДЛЕЖИТ строка. `null` — строка снята с экрана
   * (например, её подменю закрыто наведением на другой пункт): такая строка не
   * подсвечивается и не активируется.
   */
  const ownListOf = (row: HTMLElement | null): HTMLElement | null => {
    if (row === null) return null;
    const sub = openSubOf();
    if (sub !== null && rowsOf(sub).includes(row)) return sub;
    return rowsOf(root).includes(row) ? root : null;
  };

  let active: HTMLElement | null = null;

  const mark = (next: HTMLElement | null): void => {
    const list = ownListOf(next) ?? activeList();
    for (const row of rowsOf(list)) {
      row.setAttribute('aria-selected', row === next ? 'true' : 'false');
    }
    active = next;
  };

  for (const row of rowsOf(root)) row.setAttribute('role', 'option');
  // Список навигационный — курсор виден сразу, без первого нажатия стрелки.
  mark(enabledOf(root)[0] ?? null);

  /** Строка корня — родитель открытого подменю (её индекс пишет `buildMenu`). */
  const parentRowOf = (sub: HTMLElement | null): HTMLElement | null => {
    if (sub === null) return null;
    const index = Number(sub.dataset['parentIndex'] ?? '-1');
    return Number.isInteger(index) && index >= 0 ? (rowsOf(root)[index] ?? null) : null;
  };

  const openSubmenu = (): boolean => {
    if (active === null || ownListOf(active) !== root) return false;
    if (active.dataset['hasSubmenu'] !== '1') return false;
    // Подменю строит и позиционирует тот же построитель, что и `mouseenter`:
    // второго нет (ошибка 64b18420).
    submenuBuilders.get(active)?.();
    const sub = openSubOf();
    if (sub === null) return false;
    const first = enabledOf(sub)[0] ?? null;
    mark(first);
    revealMenuRow(first);
    return true;
  };

  const closeSubmenu = (): boolean => {
    const sub = openSubOf();
    if (sub === null) return false;
    const parent = parentRowOf(sub);
    sub.remove();
    mark(parent);
    revealMenuRow(parent);
    return true;
  };

  return {
    move(action) {
      const list = enabledOf(activeList());
      if (list.length === 0) return false;
      // Курсор в снятом подменю (или в другом списке) — ход начинается с края
      // ТЕКУЩЕГО списка, а не с невидимого пункта.
      const current =
        active !== null && ownListOf(active) === activeList() ? list.indexOf(active) : -1;
      const next = nextNavIndex(action, current, list.length, { emptyTarget: 'direction' });
      const target = list[next];
      if (target === undefined || target === active) return false;
      mark(target);
      revealMenuRow(target);
      return true;
    },
    activate() {
      if (active === null) return false;
      // Строка снята с экрана (наведение мыши на другой пункт пересобрало
      // подменю) — команду не исполняем, но клавишу меню всё равно забирает:
      // иначе Enter провалился бы слоям под меню (задача 02a99e32, круг 3).
      if (ownListOf(active) === null) return true;
      if (active.classList.contains('menu-item-disabled')) return false;
      // Пункт-родитель: Enter/Space раскрывает подменю, а не закрывает меню.
      // Вложенный родитель (второй уровень) клавиатурой не раскрывается —
      // уровень подменю один (ADR 8f0e9412); обычным пунктом он тоже не
      // исполняется (как и до правки круга 3).
      if (active.dataset['hasSubmenu'] === '1') {
        return ownListOf(active) === root ? openSubmenu() : false;
      }
      // Строка меню сама закроет меню и выполнит свою команду (см. `buildMenu`).
      active.click();
      return true;
    },
    openSubmenu,
    closeSubmenu,
  };
}

/** Отступ меню от краёв окна (прежняя семантика ограничения позиции). */
export const MENU_VIEWPORT_PADDING = 4;

/** Зазор между меню и якорем-элементом (прежние `+2`/`+4` в местах вызова). */
export const MENU_ANCHOR_GAP = 4;

/** Прямоугольник точки открытия для floating-ui (нулевой размер). */
function pointRect(
  x: number,
  y: number,
): {
  x: number;
  y: number;
  width: number;
  height: number;
  top: number;
  right: number;
  bottom: number;
  left: number;
} {
  return { x, y, width: 0, height: 0, top: y, right: x, bottom: y, left: x };
}

/**
 * Ограничивает меню доступной высотой окна и включает вертикальную прокрутку
 * (ошибка d15dfc1a): длинное меню уходило за край экрана, и нижние пункты были
 * недостижимы. Предел задаёт `size`-middleware по уже выбранной стороне
 * (`flip`/`shift`); без раскладки та же функция ставит предел окна в
 * fallback-ветви {@link placeMenuAt}. CSS `styles/menus.css` держит тот же
 * предел для подменю, которое позиционируется вручную.
 */
export function applyMenuOverflowLimit(root: HTMLElement, availableHeight: number): void {
  root.style.maxHeight = `${Math.max(0, Math.floor(availableHeight))}px`;
  root.style.overflowY = 'auto';
}

/**
 * План позиционирования меню: выравнивание и middleware `@floating-ui/dom`.
 * Вынесен из {@link placeMenuAt} отдельной функцией, чтобы состав middleware и
 * зазоры проверялись unit-тестом без раскладки: сама геометрия `flip`/`shift`/
 * `size` требует браузера (её доказывает GUI-сценарий стенда).
 */
export function menuPositionPlan(anchorOptions?: MenuAnchor): {
  placement: 'bottom-start' | 'bottom-end';
  middleware: Middleware[];
} {
  return {
    placement: anchorOptions?.align === 'end' ? 'bottom-end' : 'bottom-start',
    middleware: [
      // Меню по точке открытия ставится вплотную; у якоря-элемента — зазор.
      offset(anchorOptions === undefined ? 0 : MENU_ANCHOR_GAP),
      flip({ padding: MENU_VIEWPORT_PADDING }),
      shift({ padding: MENU_VIEWPORT_PADDING }),
      // `size` ПОСЛЕ flip/shift: сторона уже выбрана, и высота меню
      // ограничивается доступным местом окна, содержимое прокручивается
      // (ошибка d15dfc1a).
      size({
        padding: MENU_VIEWPORT_PADDING,
        apply: ({ availableHeight, elements }) => {
          applyMenuOverflowLimit(elements.floating as HTMLElement, availableHeight);
        },
      }),
    ],
  };
}

/**
 * Позиционирует открытое меню по точке открытия (задача 611d47d1).
 *
 * Точка — виртуальный якорь: `flip` разворачивает меню НАД точкой, если снизу
 * оно не помещается в окно, `shift` сдвигает его внутрь окна у боковых краёв;
 * `strategy: 'fixed'` совпадает с CSS (`.menu { position: fixed }`). Без
 * layout-окружения (тестовая DOM-заглушка без `getComputedStyle`) действует
 * прежнее простое ограничение по размеру окна — тесты видят ту же функцию
 * позиционирования, но без расчёта геометрии.
 */
export function placeMenuAt(
  root: HTMLElement,
  x: number,
  y: number,
  anchorOptions?: MenuAnchor,
): void {
  const rect = root.getBoundingClientRect();
  const clamp = (): void => {
    // Без раскладки `size` не считается: предел окна ставим сами (ошибка
    // d15dfc1a) — длинное меню прокручивается, а не уходит за край.
    applyMenuOverflowLimit(root, window.innerHeight - MENU_VIEWPORT_PADDING * 2);
    root.style.left = `${Math.max(MENU_VIEWPORT_PADDING, Math.min(x, window.innerWidth - rect.width - MENU_VIEWPORT_PADDING))}px`;
    root.style.top = `${Math.max(MENU_VIEWPORT_PADDING, Math.min(y, window.innerHeight - rect.height - MENU_VIEWPORT_PADDING))}px`;
  };
  if (typeof globalThis.getComputedStyle !== 'function') {
    clamp();
    return;
  }
  const reference: Element | { getBoundingClientRect: () => ReturnType<typeof pointRect> } =
    anchorOptions?.element ?? { getBoundingClientRect: () => pointRect(x, y) };
  const plan = menuPositionPlan(anchorOptions);
  void computePosition(reference, root, {
    placement: plan.placement,
    strategy: 'fixed',
    middleware: plan.middleware,
  })
    .then(({ x: left, y: top }) => {
      root.style.left = `${Math.round(left)}px`;
      root.style.top = `${Math.round(top)}px`;
      // Полоса прокрутки (size/overflow-y) сузила колонку подписи, и часть
      // названий могла обрезаться уже ПОСЛЕ первичного замера: подсказки
      // перемеряются (регресс ошибки f27bbfb0, ошибка d15dfc1a).
      applyMenuLabelTitles(root);
    })
    .catch(clamp);
}

/**
 * Shows a menu at viewport coordinates and returns its root element (so the
 * caller can wire extra behaviour onto the rows, e.g. drag sources).
 * Coordinates are clamped to the viewport and the menu is closed on outside
 * click, Escape, blur or window resize.
 *
 * Клавиатурный профиль списка выбора включён ПО УМОЛЧАНИЮ (требование
 * 77319b3a, задача 611d47d1): ↑/↓/→/←/Enter/Esc обслуживает ТОТ ЖЕ
 * capture-слушатель ниже. `keyboard: false` — осознанный отказ с обоснованием.
 */
export function showMenuAt(
  x: number,
  y: number,
  items: MenuItem[],
  options: MenuOptions = {},
): HTMLElement {
  closeMenu();
  const root = buildMenu(items);
  document.body.append(root);
  // Подсказки обрезанным подписям — только после вставки в документ: до неё
  // раскладки нет и ширина текста не измеряется (ошибка f27bbfb0).
  applyMenuLabelTitles(root);
  roots.push(root);
  currentOwner = options.owner ?? null;
  const keyboard = options.keyboard === false ? null : setupMenuKeyboard(root);

  // Прокрутка корня (ошибка d15dfc1a): подменю позиционируется fixed и при
  // прокрутке корня «повисает» над уехавшими строками — закрываем его. Указатель
  // при прокрутке не двигался: строки, проезжающие под курсором, подменю не
  // пересобирают до первого `mousemove`. Прокрутка самого подменю (target —
  // слой подменю) его не закрывает.
  const onMenuScroll = (event: Event): void => {
    if (event.target !== root) return;
    pointerMovedAfterScroll.set(root, false);
    for (const sub of Array.from(root.querySelectorAll(':scope > .menu-sub'))) {
      sub.remove();
    }
  };
  const onMenuPointerMove = (): void => {
    pointerMovedAfterScroll.set(root, true);
  };
  root.addEventListener('scroll', onMenuScroll);
  root.addEventListener('mousemove', onMenuPointerMove);

  placeMenuAt(root, x, y, options.anchor);

  const onDown = (event: MouseEvent): void => {
    if (!root.contains(event.target as Node)) closeMenu();
  };
  const onResize = (): void => closeMenu();
  // Меню — всплывающий слой: пока оно открыто и выше него нет другого слоя,
  // `Escape` принадлежит ему. Приоритет решает диспетчер (`lib/keymap.ts`,
  // ошибка 9ff6b606): `handleEscape` ответит `false`, если над меню открыт
  // поповер/другая панель, — тогда меню нажатие не трогает и не глушит.
  // Привязки контекста объявлены в фазе `capture` (записи реестра
  // `menu.close`/`menu.navigate`): иначе редактор CM6 под меню погасил бы
  // `Escape`, а стрелки двигали бы список/холст под меню одновременно.
  // `Escape` снимает ровно ВЕРХНИЙ слой меню (требование 77319b3a, сценарий
  // a057ef0e): открытое подменю закрывается первым и подсветка возвращается на
  // пункт-родителя, меню — следующим нажатием. Реестр слоёв диспетчера ведёт
  // только слои МЕЖДУ собой (диалог над меню), поэтому LIFO внутри меню решает
  // эта проверка, а не порядок нажатий.
  const escapeOverlay = pushKeyOverlay({
    id: 'menu',
    onEscape: () => {
      if (keyboard !== null && keyboard.closeSubmenu()) return;
      closeMenu();
    },
  });
  registerMenuActions();
  const contextId = `menu-${(menuContextSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('menu.close', (event) => {
        if (event.repeat) return false;
        if (!escapeOverlay.handleEscape(event)) return false;
        event.stopImmediatePropagation();
        return true;
      }),
      binding('menu.navigate', (event) => {
        if (keyboard === null) return false;
        // Клавиатура списка выбора гасится до слушателей под меню: ↑/↓/←/→,
        // Enter/Space иначе одновременно двигали бы список результатов/холст
        // под меню. ←/→ — подменю (решение заказчика 2026-11-28):
        // → / Enter / Space раскрывают пункт-родитель, ← закрывает подменю.
        const action = resolveNavAction(event.key);
        const isSpace = event.key === ' ' || event.key === 'Spacebar' || event.key === 'Space';
        const handled =
          action === 'up' || action === 'down'
            ? keyboard.move(action)
            : action === 'left'
              ? keyboard.closeSubmenu()
              : action === 'right'
                ? keyboard.openSubmenu()
                : action === 'activate' || isSpace
                  ? keyboard.activate()
                  : false;
        if (!handled) return false;
        event.stopImmediatePropagation();
        return true;
      }),
    ],
  });
  const releaseKeys = pushKeyContext(contextId);
  window.addEventListener('mousedown', onDown, true);
  // Клик по строке списка начинается с `pointerdown`; фасад перетаскивания
  // гасит его (`preventDefault`), и совместимый `mousedown` Chromium уже не
  // шлёт — без этого «клик вне» не закрывал меню строки свойства (50d57b19).
  window.addEventListener('pointerdown', onDown as EventListener, true);
  window.addEventListener('resize', onResize);
  // Уход фокуса закрывает меню: F6/Shift+F6 в соседнюю панель (решение заказчика
  // 2026-11-28, задача c9961d7d) и любой программный перевод фокуса. Клик мимо
  // ловится `mousedown`/`pointerdown` выше; здесь — именно уход фокуса, иначе
  // открытое меню висело бы над чужой панелью. Триггер запоминается на
  // открытии: возврат фокуса на него уходом не считается.
  const activeAtOpen = document.activeElement;
  // Триггер — только реальный элемент с фокусом: `body`/`documentElement`
  // содержит в себе весь документ, и «возврат фокуса на триггер» стал бы
  // вечным исключением (меню не закрывалось бы никогда).
  const anchor =
    activeAtOpen !== null &&
    activeAtOpen !== document.body &&
    activeAtOpen !== document.documentElement
      ? activeAtOpen
      : null;
  const onFocusIn = (event: FocusEvent): void => {
    const target = event.target as (Node & { nodeType?: number }) | null;
    // Узел проверяем по `nodeType`, а не `instanceof Node`: глобального `Node`
    // нет в тестовой DOM-заглушке, а фокус приходит только от узлов документа.
    if (target === null || typeof target.nodeType !== 'number') return;
    if (root.contains(target)) return;
    if (anchor !== null && (target === anchor || anchor.contains(target))) return;
    closeMenu();
  };
  // Фокус ловим на `window`: `focusin` всплывает, а обработчик окна уже есть в
  // DOM-заглушках тестов (у `document` их нет).
  window.addEventListener('focusin', onFocusIn as EventListener, true);
  dismissers.push(() => {
    escapeOverlay.release();
    releaseKeys();
    // Снятие объявления, не только стека (замечание верификатора 103d39f5):
    // иначе `menu-N` жил до конца сессии вместе с замыканиями привязок и
    // состоянием меню — 5 циклов «открыть/закрыть» давали 5 контекстов.
    undefineKeyContext(contextId);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('pointerdown', onDown as EventListener, true);
    window.removeEventListener('resize', onResize);
    window.removeEventListener('focusin', onFocusIn as EventListener, true);
    // Слушатели прокрутки корня (ошибка d15dfc1a) — в общей воронке закрытия.
    root.removeEventListener('scroll', onMenuScroll);
    root.removeEventListener('mousemove', onMenuPointerMove);
  });
  return root;
}
