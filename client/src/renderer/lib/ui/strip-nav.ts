/**
 * Горизонтальная полоса кнопок — стрелочная навигация и открытие меню с
 * клавиатуры (решение заказчика 2026-11-28, задача `02a99e32`).
 *
 * **Зачем отдельный модуль.** Панель видов «Основного» — это ряд кнопок
 * (закладки экранов, меню слоёв, закреплённые мысли, меню «Мыслесеть»).
 * Привычный пользователю ход по полосе — ←/→ (а не Tab), а ↓ на кнопке-меню
 * раскрывает меню. Правило одно на полосу, поэтому оно живёт здесь, а не
 * повторяется в каждом экране; клавиши идут через общий диспетчер
 * (`lib/keymap.ts`, ADR `b420b08c`, сторож `guard-keymap-single-point`) и записи
 * реестра действий (`STRIP_ACTION_DEFS`, требование f806ea75) — своих
 * `keydown`-слушателей и сочетаний мимо реестра модуль не заводит.
 *
 * **Что делает.**
 *   • ←/→ — фокус на соседнюю доступную кнопку полосы (без заворота на краях:
 *     на краю клавиша не перехватывается);
 *   • ↓ на кнопке, открывающей меню (`opensMenu`), раскрывает меню её штатным
 *     кликом — позиционирование и клавиатуру меню держит `lib/menu.ts`.
 *   • Enter/Space на фокусируемом НЕ-кнопочном элементе полосы (чип
 *     закреплённых, `div[tabindex="0"]`) активирует его штатным кликом: у кнопок
 *     и ссылок этот жест уже есть в браузере и не перехватывается.
 *   • ↑/↓ по пунктам открытого меню, →/Enter/Space — подменю, ← — закрыть
 *     подменю: это клавиатурный профиль меню (`lib/menu.ts`, профиль по умолчанию).
 *
 * **Чего не делает.** Не меняет `tabindex` кнопок (Tab-вход остаётся как был) и
 * не перехватывает клавиши с Alt/Ctrl/Meta — их роли принадлежат другим
 * действиям (сдвиг порядка перетаскиванием, свёрнутость, сочетания реестра).
 * Пока открыто меню, полоса клавиш не разбирает: их читает контекст меню.
 */

import { registerStripActions } from '../action-registry.js';
import { binding, defineKeyContext, pushKeyContext, undefineKeyContext } from '../keymap.js';
import { isMenuOpen } from '../menu.js';
import { resolveNavAction } from './nav-core.js';

/** Счётчик полос: у каждой свой контекст сочетаний (замыкание навигации). */
let stripSeq = 0;

/** Объявление полосы. */
export interface StripNavSpec {
  /** Контейнер полосы: клавиши действуют, пока фокус внутри него. */
  readonly root: HTMLElement;
  /** Кнопки полосы в порядке слева→вправо (список может меняться). */
  readonly items: () => readonly HTMLElement[];
  /** Кнопка открывает меню: ↓ раскрывает его штатным кликом. */
  readonly opensMenu?: (item: HTMLElement) => boolean;
  /**
   * Полоса с roving tabindex (полоса табов сетей, требование `837badde`): один
   * Tab-стоп на всю полосу, стрелки ходят и по элементам с `tabindex="-1"`.
   * Без флага такие элементы для стрелок недоступны — у обычной полосы
   * `tabindex="-1"` значит «вне обхода».
   */
  readonly roving?: boolean;
  /**
   * Delete/Backspace на элементе полосы — «закрыть элемент» (полоса табов:
   * подтверждение закрытия вкладки, требование `837badde`). Не задан — клавиши
   * полосой не перехватываются (в других полосах Delete остаётся чужим).
   */
  readonly onClose?: () => boolean;
}

/** Элемент окна, несущий фокус (в тестах — подставленный `document`). */
function focusedElement(): HTMLElement | null {
  const doc = (globalThis as { document?: { activeElement?: Element | null } }).document;
  const active = doc?.activeElement ?? null;
  return (active as HTMLElement | null) ?? null;
}

/** Кнопка полосы доступна для стрелок: не скрыта и не выключена. */
function isUsable(item: HTMLElement, roving: boolean): boolean {
  if (item.hidden === true) return false;
  if (item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true') return false;
  // Roving tabindex: `tabindex="-1"` — не Tab-стоп, но стрелками достижим.
  if (item.getAttribute('tabindex') === '-1' && !roving) return false;
  // Скрытая раскладкой кнопка (display:none) стрелку не принимает: пропускаем,
  // если окружение умеет отвечать про геометрию.
  const rects = (item as { getClientRects?: () => { length: number } }).getClientRects;
  if (typeof rects === 'function' && rects.call(item).length === 0) return false;
  return true;
}

/** Позиция фокуса в полосе: индекс кнопки, её потомка или `-1`. */
function indexOfFocus(items: readonly HTMLElement[]): number {
  const active = focusedElement();
  if (active === null) return -1;
  return items.findIndex((item) => item === active || item.contains(active));
}

/**
 * Включить стрелочную навигацию полосы. Возвращает снятие обработчиков
 * (размонтирование экрана).
 */
export function bindStripNav(spec: StripNavSpec): () => void {
  const { root } = spec;
  const roving = spec.roving === true;
  const usable = (): HTMLElement[] => spec.items().filter((item) => isUsable(item, roving));

  const moveFocus = (delta: -1 | 1): boolean => {
    const items = usable();
    if (items.length === 0) return false;
    const current = indexOfFocus(items);
    const target = current < 0 ? items[delta > 0 ? 0 : items.length - 1] : items[current + delta];
    if (target === undefined) return false;
    if (target === focusedElement()) return false;
    target.focus();
    return focusedElement() === target;
  };

  const openMenuOfFocus = (): boolean => {
    if (spec.opensMenu === undefined) return false;
    const items = usable();
    const index = indexOfFocus(items);
    const item = index < 0 ? null : items[index];
    if (item === null || item === undefined || spec.opensMenu(item) !== true) return false;
    item.click();
    return true;
  };

  /**
   * Enter/Space на текущем элементе полосы. У кнопок и ссылок жест уже есть в
   * браузере (Enter/Space → click) — их полоса не перехватывает, иначе клик
   * случился бы дважды. Своя активация нужна прочим фокусируемым узлам полосы:
   * чипы закреплённых мыслей — `div[tabindex="0"]` фабрики облачка, у которых
   * клавиатурного жеста не было (замечание заказчика 2026-11-28, задача
   * c9961d7d). Активация — штатный `click()`: тот же путь, что у мыши.
   */
  const activateFocus = (): boolean => {
    if (isMenuOpen()) return false;
    const items = usable();
    const index = indexOfFocus(items);
    const active = index < 0 ? null : items[index];
    if (active === null || active === undefined) return false;
    if (active.closest('button, a[href], input, select, textarea') !== null) return false;
    if (active.getAttribute('contenteditable') === 'true') return false;
    // Облачко мысли с собственным клавиатурным жестом (требование 0d64d860,
    // атрибут выставляет `lib/thought-cloud.ts`): Enter/Space уже обработаны его
    // element-scoped keydown — повторный `click()` дал бы вторую активацию.
    if (active.hasAttribute('data-cloud-keys')) return true;
    active.click();
    return true;
  };

  const handleKey = (event: KeyboardEvent): boolean => {
    // Меню поверх полосы читает стрелки само (контекст меню выше в стеке);
    // сюда они попадают только когда меню нажатие не приняло.
    if (isMenuOpen()) return false;
    // Сочетания полосы — голые стрелки (реестр действий): модифицированные
    // варианты до неё не доходят и ролей других действий не отнимают.
    // Shift+F10/клавиша ContextMenu — меню текущей кнопки (требование
    // 07ab244c): открывается тот же состав, что кликом/↓, но только у кнопки
    // с меню (`opensMenu`). Облачка полосы несут собственный контекст
    // (`lib/thought-cloud`) и обрабатывают клавишу сами.
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey === true)) {
      const items = usable();
      const index = indexOfFocus(items);
      const item = index < 0 ? null : items[index];
      if (item === null || item === undefined) return false;
      if (item.hasAttribute('data-cloud-keys')) return false;
      if (spec.opensMenu?.(item) !== true) return false;
      item.click();
      return true;
    }
    const action = resolveNavAction(event.key);
    if (action === 'left' || action === 'right') return moveFocus(action === 'left' ? -1 : 1);
    if (action === 'down') return openMenuOfFocus();
    return false;
  };

  /** Delete/Backspace на элементе полосы — владельцу полосы (закрытие). */
  const closeFocus = (): boolean => {
    if (isMenuOpen()) return false;
    if (spec.onClose === undefined) return false;
    if (indexOfFocus(usable()) < 0) return false;
    return spec.onClose();
  };

  registerStripActions();
  const contextId = `ui-strip-${(stripSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('strip.left', handleKey),
      binding('strip.right', handleKey),
      binding('strip.openMenu', handleKey),
      binding('strip.menu', handleKey),
      binding('strip.activate', activateFocus),
      binding('strip.close', closeFocus),
    ],
  });
  let release: (() => void) | null = null;
  const onFocusIn = (): void => {
    release ??= pushKeyContext(contextId);
  };
  const onFocusOut = (): void => {
    release?.();
    release = null;
  };
  root.addEventListener('focusin', onFocusIn as EventListener);
  root.addEventListener('focusout', onFocusOut as EventListener);

  return () => {
    root.removeEventListener('focusin', onFocusIn as EventListener);
    root.removeEventListener('focusout', onFocusOut as EventListener);
    release?.();
    release = null;
    undefineKeyContext(contextId);
  };
}
