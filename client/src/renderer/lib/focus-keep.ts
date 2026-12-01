/**
 * Сохранение каретки при полной пересборке содержимого контейнера (ошибка
 * 81b328ce).
 *
 * Места ETN пересобирают сложные контейнеры целиком: дерево условий
 * (`lib/filter-tree.ts`) — на каждый фоновый тик живого справочника свойств,
 * панели отбора экранов (`screens/**`/filter-panel.ts) — на позднем чтении
 * каталога и смене настроек. Пересборка снимает прежние узлы (`clear`,
 * `replaceChildren`), и вместе с ними теряется фокус: браузер переносит его в
 * `body`. Для человека это «прыжок Ctrl+Shift+O не сработал» (каретка в панель
 * отборов уже вошла, но фоновый рендер её выбросил) либо оборванный набор в
 * поле панели.
 *
 * Снимок делается ДО пересборки, восстановление — ПОСЛЕ:
 *
 * ```ts
 * const restoreFocus = captureFocusWithin(host);
 * rebuild();
 * restoreFocus?.();
 * ```
 *
 * Снимок возвращается только когда фокус был ВНУТРИ контейнера — чужой фокус
 * пересборка не перетягивает, `null` означает «восстанавливать нечего».
 *
 * Цель восстановления — тот же по смыслу узел: сначала по пути дочерних
 * индексов от корня, затем (дерево пересобралось иначе) по подписи «тег +
 * класс + ближайший `[data-path]`». Не нашлось ничего подходящего — фокус
 * встаёт на сам контейнер (ему выставляется `tabindex=-1`): каретка остаётся в
 * панели, а не улетает в `body`.
 */

/** Подпись сфокусированного узла, переживающая пересборку дерева. */
interface FocusSnapshot {
  /** Путь дочерних ЭЛЕМЕНТНЫХ индексов от корня контейнера. */
  path: number[];
  tag: string;
  className: string;
  /** `data-path` ближайшего адресуемого предка (строки/элементы дерева). */
  ownerPath: string | null;
}

/** Документ окна (в тестах — подставленный объект или отсутствует). */
function documentLike(): Document | null {
  return (globalThis as { document?: Document }).document ?? null;
}

/** Узел, несущий фокус клавиатуры. */
function activeElement(): HTMLElement | null {
  return (documentLike()?.activeElement as HTMLElement | null) ?? null;
}

/** Снимок каретки внутри `root`; `null` — фокуса внутри не было. */
export function captureFocusWithin(root: HTMLElement): (() => void) | null {
  const active = activeElement();
  if (active === null || !root.contains(active)) return null;
  const snapshot = snapshotOf(root, active);
  return () => restore(root, snapshot);
}

/** Подпись узла: путь от корня, тег, класс и адресуемый предок. */
function snapshotOf(root: HTMLElement, node: HTMLElement): FocusSnapshot {
  const path: number[] = [];
  let current: HTMLElement | null = node;
  while (current !== null && current !== root) {
    const parent: HTMLElement | null = current.parentElement;
    if (parent === null) break;
    path.unshift(Array.prototype.indexOf.call(parent.children, current));
    current = parent;
  }
  return {
    path,
    tag: node.tagName.toLowerCase(),
    className: node.getAttribute('class') ?? '',
    ownerPath: ownerPathOf(node),
  };
}

/** `data-path` ближайшего предка (сам узел тоже учитывается). */
function ownerPathOf(node: HTMLElement): string | null {
  const closest = (node as HTMLElement & { closest?: (s: string) => Element | null }).closest;
  if (typeof closest !== 'function') return null;
  return closest.call(node, '[data-path]')?.getAttribute('data-path') ?? null;
}

/** Восстановление каретки: тот же узел по пути, по подписи, иначе контейнер. */
function restore(root: HTMLElement, snapshot: FocusSnapshot): void {
  const byPath = nodeAtPath(root, snapshot.path);
  if (byPath !== null && matchesSnapshot(byPath, snapshot) && tryFocus(byPath)) return;
  const bySignature = findBySnapshot(root, snapshot);
  if (bySignature !== null && tryFocus(bySignature)) return;
  focusRoot(root);
}

/** Узел по пути дочерних индексов; `null` — структура пересобралась иначе. */
function nodeAtPath(root: HTMLElement, path: readonly number[]): HTMLElement | null {
  let current: Element | null = root;
  for (const index of path) {
    current = current.children[index] ?? null;
    if (current === null) return null;
  }
  if (current === root) return null;
  const candidate = current as HTMLElement;
  return typeof candidate.focus === 'function' ? candidate : null;
}

/** Совпадает ли узел с подписью (тег, класс, адресуемый предок). */
function matchesSnapshot(node: HTMLElement, snapshot: FocusSnapshot): boolean {
  return (
    node.tagName.toLowerCase() === snapshot.tag &&
    (node.getAttribute('class') ?? '') === snapshot.className &&
    ownerPathOf(node) === snapshot.ownerPath
  );
}

/** Первый узел поддерева с подписью снимка (порядок DOM). */
function findBySnapshot(root: HTMLElement, snapshot: FocusSnapshot): HTMLElement | null {
  for (const child of Array.from(root.children) as HTMLElement[]) {
    if (matchesSnapshot(child, snapshot)) return child;
    const nested = findBySnapshot(child, snapshot);
    if (nested !== null) return nested;
  }
  return null;
}

/** Ставит фокус и сообщает, взялся ли он (нефокусируемый узел — `false`). */
function tryFocus(node: HTMLElement): boolean {
  node.focus();
  return activeElement() === node;
}

/** Запасная цель — сам контейнер: ему нужен `tabindex` для программного фокуса. */
function focusRoot(root: HTMLElement): void {
  if (!root.hasAttribute('tabindex')) root.tabIndex = -1;
  root.focus();
}
