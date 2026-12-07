/**
 * Шов активации контейнеров каретки (задача d4286655, требование 1a4dbd86).
 *
 * `F2` («править текущий») исполняет у контейнера то же действие, что `Enter`,
 * но второго разбора клавиш не заводит: контейнеры `lib/ui/list.ts` и
 * `lib/ui/table.ts` регистрируют здесь активацию своего ТЕКУЩЕГО элемента, а
 * команда редактора находит ближайший контейнер от узла с фокусом и вызывает
 * её. Один реестр на клиент — ADR `b420b08c` (клавиатура в диспетчере) и
 * требование 93115633 (одно ядро навигации) не нарушаются.
 *
 * Реестр хранит и позицию roving: по ней вход в панель восстанавливает каретку
 * контейнера после перерисовки (требование c3aeba74, ветвь «узел откреплён»).
 */

/** Активация текущего элемента контейнера; `false` — активировать нечего. */
export type NavActivate = () => boolean;

/** Добавочные швы контейнера с кареткой (roving). */
export interface NavRovingHooks {
  /** Ключ текущего элемента; `null` — каретки нет. */
  token?(): string | null;
  /** Сделать элемент с ключом текущим и вернуть его Tab-стоп. */
  restore?(token: string): HTMLElement | null;
}

/** Регистрация контейнера: активация и необязательные швы roving. */
interface NavRegistration extends NavRovingHooks {
  activate: NavActivate;
}

/** Контейнеры по их корню: у списков и таблиц регистрация живёт с компонентом. */
const registrations = new WeakMap<HTMLElement, NavRegistration>();

/** Зарегистрировать контейнер (повторная регистрация заменяет прежнюю). */
export function registerNavActivation(
  root: HTMLElement,
  activate: NavActivate,
  roving: NavRovingHooks = {},
): void {
  registrations.set(root, { activate, ...roving });
}

/** Снять регистрацию при размонтировании контейнера. */
export function unregisterNavActivation(root: HTMLElement): void {
  registrations.delete(root);
}

/** Ближайший зарегистрированный контейнер от узла (включая сам узел). */
function navAt(node: Element | null): { root: HTMLElement; entry: NavRegistration } | null {
  let current = node as HTMLElement | null;
  while (current !== null) {
    const entry = registrations.get(current);
    if (entry !== undefined) return { root: current, entry };
    current = current.parentElement;
  }
  return null;
}

/**
 * Активировать текущий элемент ближайшего контейнера от `node` — то же
 * действие, что `Enter` этого контейнера. `false` — контейнера нет или
 * активировать нечего.
 */
export function activateNavAt(node: Element | null): boolean {
  return navAt(node)?.entry.activate() === true;
}

/**
 * Позиция roving ближайшего контейнера от `node`: корень (по нему вход находит
 * тот же контейнер после перерисовки) и ключ текущего элемента. `null` — узел
 * вне roving-контейнера или каретки нет.
 */
export function navRovingAt(node: Element | null): { root: HTMLElement; token: string } | null {
  const found = navAt(node);
  const token = found?.entry.token?.() ?? null;
  return found === null || token === null ? null : { root: found.root, token };
}

/**
 * Восстановить позицию roving контейнера: сделать элемент с ключом `token`
 * текущим и вернуть его Tab-стоп (узел, который должен получить фокус).
 * `null` — контейнер не зарегистрирован, ключа больше нет или восстановления
 * нет; вызывающий откатывается к следующей ветви входа.
 */
export function restoreNavRoving(root: HTMLElement, token: string): HTMLElement | null {
  return registrations.get(root)?.restore?.(token) ?? null;
}
