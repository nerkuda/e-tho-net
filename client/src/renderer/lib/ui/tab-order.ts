/**
 * Порядок обхода Tab в DOM — общий для каркаса диалога и фасада списка.
 *
 * **Зачем модуль.** Списку в roving-режиме нужно уметь вывести фокус на
 * остановку ПОСЛЕ себя (требование 6136196f п. 4, работа 0d842b67), а каркасу
 * диалога — держать Tab внутри верхнего диалога и выбирать дефолтный элемент
 * фокуса. Обе задачи решает один список табулируемых элементов; правила
 * видимости и `tabindex` живут здесь, чтобы `list.ts` и `dialog.ts` не
 * расходились. Реализация своя, а не `tabbable`: в тестовом DOM-шиме у узлов
 * нет раскладки, и библиотека отбрасывает реальные поля (проверено на 30
 * тестах диалогов); `tabbable` работает внутри `focus-trap` на живом клиенте.
 *
 * Модуль только читает DOM: узлы не двигает, фокус не ставит.
 */

/** Теги, которые браузер табилит по умолчанию (шаг «Tab»). */
const FOCUSABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);

/** Константы `Node.compareDocumentPosition`: в DOM-шиме глобального `Node` нет. */
const DOCUMENT_POSITION_PRECEDING = 2;
const DOCUMENT_POSITION_FOLLOWING = 4;

/** Виден ли элемент для фокуса. */
function isVisibleForFocus(node: Element): boolean {
  const carrier = node as Element & { hidden?: boolean; offsetParent?: unknown };
  if (carrier.hidden === true) return false;
  if (carrier.offsetParent === null) return false;
  return true;
}

/** Фокусируемый элемент: поле, кнопка, ссылка или contenteditable; не заблокирован и виден. */
export function isFocusableNode(node: Element): boolean {
  const carrier = node as Element & {
    tagName?: string;
    disabled?: boolean;
    type?: string;
    isContentEditable?: boolean;
  };
  const tag = (carrier.tagName ?? '').toUpperCase();
  if (tag === 'A') return node.hasAttribute('href') && isVisibleForFocus(node);
  if (tag === 'INPUT' && carrier.type === 'hidden') return false;
  if (!FOCUSABLE_TAGS.has(tag) && carrier.isContentEditable !== true) return false;
  if (carrier.disabled === true) return false;
  return isVisibleForFocus(node);
}

/** Число из атрибута `tabindex`; `null` — атрибута нет (нативная фокусируемость). */
function tabIndexAttr(node: Element): number | null {
  const raw = node.getAttribute('tabindex');
  if (raw === null) return null;
  const parsed = Number.parseInt(raw, 10);
  return Number.isNaN(parsed) ? 0 : parsed;
}

/**
 * Ранг элемента в последовательной навигации Tab, либо `null` — не в порядке.
 *
 * `tabindex="-1"` исключает элемент из порядка даже когда он кликабелен — так
 * браузер пропускает кнопки неактивных вкладок (`lib/ui/tabs.ts`); раньше они
 * попадали в ловушку Tab, и порядок расходился с нативным. Явный неотрицательный
 * `tabindex` делает элемент шагом табуляции и тогда, когда его тег не входит в
 * нативный набор, — обёртка таблицы/дерева (`tabIndex = 0`) браузером табилится.
 * Без атрибута элемент участвует, только если фокусируем нативно; ранг `0` —
 * браузерный шаг по порядку DOM (ошибка ed26b7a3).
 */
function tabStopRank(node: Element): number | null {
  const attr = tabIndexAttr(node);
  // Свойство `tabIndex` — тот же источник, что атрибут: в реальном DOM оно его
  // отражает, а в тестовом DOM-шиме продукт ставит его напрямую (`tabs.ts` —
  // недоступные вкладки `tabIndex = -1`). Явный отрицательный признак берём из
  // любого источника — он исключает элемент из порядка табуляции.
  const prop = (node as { tabIndex?: number }).tabIndex;
  const explicit = attr ?? (typeof prop === 'number' && prop < 0 ? prop : null);
  if (explicit !== null) {
    if (explicit < 0) return null;
    const carrier = node as Element & { disabled?: boolean };
    if (carrier.disabled === true || !isVisibleForFocus(node)) return null;
    return explicit;
  }
  return isFocusableNode(node) ? 0 : null;
}

/**
 * Все фокусируемые потомки в НАТИВНОМ порядке табуляции — для ловушки Tab и
 * выбора дефолтного элемента. Положительный `tabindex` идёт впереди нулевого и
 * сортируется по возрастанию; элементы с нулевым рангом — в порядке DOM
 * (`Array.sort` в Node стабильна). Порядок совпадает с браузерной
 * последовательностью фокуса, иначе Tab «перепрыгивал» бы элементы (ошибка
 * ed26b7a3).
 */
export function collectFocusables(root: Element): HTMLElement[] {
  const out: Array<{ el: HTMLElement; rank: number }> = [];
  const walk = (node: Element): void => {
    for (const child of Array.from(node.children) as Element[]) {
      const rank = tabStopRank(child);
      if (rank !== null) out.push({ el: child as HTMLElement, rank });
      walk(child);
    }
  };
  walk(root);
  // Нулевой ранг — «после всех положительных», поэтому его ключ — +∞: так
  // стабильная сортировка сохраняет порядок DOM среди нулевых.
  const key = (rank: number): number => (rank > 0 ? rank : Number.POSITIVE_INFINITY);
  return out.sort((a, b) => key(a.rank) - key(b.rank)).map((entry) => entry.el);
}

/**
 * Ближайшая Tab-остановка ЗА пределами контейнера в его области фокуса.
 * `backward` — предыдущая перед контейнером. Область — ближайший диалог
 * (модальный слой), иначе документ: за пределы диалога Tab не выходит.
 * `null` — снаружи остановки нет (нативный ход/wrap решает платформа).
 *
 * Нужна roving-списку, когда фокус стоит на вложенном поле/кнопке строки:
 * браузерный ход в диалоге перехватывает `focus-trap`, а `tabindex=-1`
 * выпадает из его списка — без явной цели Tab «заворачивает» на первый элемент
 * диалога вместо остановки после списка (требование 6136196f п. 4, работа
 * 0d842b67).
 */
export function tabStopOutside(
  root: HTMLElement,
  backward = false,
): HTMLElement | null {
  const closest = (root as { closest?: (selector: string) => Element | null }).closest;
  const doc = (root as { ownerDocument?: Document | null }).ownerDocument ?? null;
  const dialog = typeof closest === 'function' ? closest.call(root, '.dialog-backdrop') : null;
  const scope = dialog ?? doc?.body ?? null;
  if (scope === null) return null;
  const candidates = collectFocusables(scope).filter(
    (node) => node !== root && !(root as { contains?: (other: Node) => boolean }).contains?.(node),
  );
  const compare = (node: Element): number =>
    typeof (root as { compareDocumentPosition?: (other: Node) => number })
      .compareDocumentPosition === 'function'
      ? root.compareDocumentPosition(node)
      : 0;
  if (backward) {
    for (let index = candidates.length - 1; index >= 0; index -= 1) {
      const node = candidates[index]!;
      if ((compare(node) & DOCUMENT_POSITION_PRECEDING) !== 0) return node;
    }
    return null;
  }
  for (const node of candidates) {
    if ((compare(node) & DOCUMENT_POSITION_FOLLOWING) !== 0) return node;
  }
  return null;
}
