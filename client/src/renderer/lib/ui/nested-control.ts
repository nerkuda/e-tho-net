/**
 * Распознавание вложенного интерактивного потомка.
 *
 * Нужно там, где клавиатуру ведёт сам контейнер (заголовок disclosure, корень
 * облачка мысли): `Space`/`Enter`, всплывший от вложенной кнопки (например, «✕»
 * удаления чипа), принадлежит этой кнопке, а не контейнеру. Общий модуль —
 * чтобы правило было одно: раньше оно жило локально в `collapsible.ts`
 * (требование 0f4d4571), теперь им пользуется и фабрика облачка
 * (требование 0d64d860, блокер приёмки eb0a132c: жест облачка съедал
 * клавиатурное удаление значения).
 */

/** Интерактивные роли, которые обрабатывают Space/Enter сами. */
const NESTED_CONTROL_ROLES = new Set(['button', 'link', 'menuitem', 'checkbox', 'switch', 'tab']);

/** Интерактивные теги (кнопки, поля ввода, ссылки). */
const NESTED_CONTROL_TAGS = new Set(['button', 'input', 'select', 'textarea', 'summary', 'a']);

/**
 * Является ли элемент контролом: сам обрабатывает Space/Enter, и событие
 * всплывает через контейнер. Признаки — тег контрола, интерактивная роль,
 * `contenteditable` или собственный `tabindex`.
 */
export function isControlNode(element: HTMLElement): boolean {
  if (NESTED_CONTROL_TAGS.has(element.tagName.toLowerCase())) return true;
  const role = element.getAttribute('role');
  if (role !== null && NESTED_CONTROL_ROLES.has(role)) return true;
  if (element.getAttribute('contenteditable') === 'true') return true;
  return element.hasAttribute('tabindex');
}

/**
 * Пришло ли событие из вложенного контрола внутри `root`. Сам `root` контролом
 * не считается: у него свой клавиатурный контракт. Событие с целью-потомком,
 * которая не элемент DOM (текстовый узел, `window`) или лежит вне `root`,
 * контролом не считается.
 */
export function isFromNestedControl(root: HTMLElement, target: EventTarget | null): boolean {
  // `HTMLElement` может отсутствовать в окружении без DOM (тестовый шим):
  // тогда цель события не может быть контролом.
  const ctor = (globalThis as { HTMLElement?: typeof HTMLElement }).HTMLElement;
  if (ctor === undefined || !(target instanceof ctor)) return false;
  let node: Element | null = target as Element;
  while (node !== null && node !== root) {
    if (node instanceof ctor && isControlNode(node)) return true;
    node = node.parentElement;
  }
  return false;
}
