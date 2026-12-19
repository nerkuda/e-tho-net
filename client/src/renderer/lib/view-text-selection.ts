/**
 * Перенос текстового выделения между просмотрами одного документа (0.17.2,
 * задача `c410ab3c`, круг 2).
 *
 * Лента «Дневника» держит тело записи статичным `body_html` (без поля markdown)
 * и монтирует поле только по правому клику на выделении. Чтобы меню ПРОСМОТРА
 * открылось штатным обработчиком поля (`editor/markdown-field.ts`), выделение
 * статичного просмотра переносится в свежий просмотр поля по символьным
 * смещениям текста: разметка (курсив, ссылки, вставки) снимается обоими путями
 * рендера одинаково, поэтому координата в тексте — устойчивый общий
 * знаменатель.
 *
 * Если тексты разошлись (например, имя ID-формы wiki-ссылки дорезолвилось
 * только в одном просмотре), берётся БЛИЖАЙШЕЕ вхождение того же текста:
 * выделение сохраняет смысл, а штатный обработчик поля считает точный
 * markdown-диапазон сам. Пустой, схлопнутый или внешний выделение не
 * переносится.
 */

/** Диапазон выделения в тексте просмотра. */
export interface ViewTextRange {
  /** Смещение начала (включительно). */
  readonly start: number;
  /** Смещение конца (исключительно). */
  readonly end: number;
  /** Выделенный текст — для проверки смещений после перерисовки. */
  readonly text: string;
}

/** Тип текстового узла (`Node.TEXT_NODE`) — без опоры на глобальный `Node`. */
const TEXT_NODE = 3;

function childNodes(node: Node): Node[] {
  return Array.from(node.childNodes);
}

function textLength(node: Node): number {
  return node.textContent?.length ?? 0;
}

/**
 * Смещение DOM-позиции (`node`, `offset`) в тексте поддерева `root`.
 * `null` — позиция вне поддерева. Позиция-элемент считается по детям: сумма
 * текста детей до `offset` (так браузер отдаёт выделение целыми блоками).
 */
export function textOffsetInView(root: Node, node: Node, offset: number): number | null {
  if (node !== root && !root.contains(node)) return null;
  let total = 0;
  let found: number | null = null;
  const walk = (current: Node): void => {
    if (found !== null) return;
    if (current === node) {
      if (current.nodeType === TEXT_NODE) {
        found = total + Math.max(0, Math.min(offset, textLength(current)));
        return;
      }
      const children = childNodes(current);
      let prefix = 0;
      const limit = Math.max(0, Math.min(offset, children.length));
      for (let i = 0; i < limit; i += 1) prefix += textLength(children[i]!);
      found = total + prefix;
      return;
    }
    if (current.nodeType === TEXT_NODE) {
      total += textLength(current);
      return;
    }
    for (const child of childNodes(current)) {
      walk(child);
      if (found !== null) return;
    }
  };
  walk(root);
  return found;
}

/**
 * DOM-позиция для смещения в тексте поддерева: текстовый узел и смещение в нём.
 * Смещение за концом текста прижимается к концу последнего текстового узла;
 * у пустого поддерева — сам `root` с нулём.
 */
export function viewPositionAtTextOffset(
  root: Node,
  offset: number,
): { node: Node; offset: number } {
  const target = Math.max(0, offset);
  let total = 0;
  let found: { node: Node; offset: number } | null = null;
  let last: { node: Node; offset: number } | null = null;
  const walk = (current: Node): void => {
    if (found !== null) return;
    if (current.nodeType === TEXT_NODE) {
      const length = textLength(current);
      last = { node: current, offset: length };
      if (target <= total + length) {
        found = { node: current, offset: Math.max(0, target - total) };
        return;
      }
      total += length;
      return;
    }
    for (const child of childNodes(current)) {
      walk(child);
      if (found !== null) return;
    }
  };
  walk(root);
  return found ?? last ?? { node: root, offset: 0 };
}

/**
 * Текущее выделение документа, целиком лежащее внутри `root`. `null` — нет
 * выделения, концы вне просмотра, выделение схлопнуто или состоит из одних
 * пробелов (такому выделению нечего показывать в меню действий).
 */
export function viewSelectionTextRange(root: HTMLElement): ViewTextRange | null {
  const selection = root.ownerDocument?.getSelection?.() ?? null;
  if (selection === null || selection.rangeCount === 0) return null;
  if (selection.isCollapsed === true) return null;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  if (anchor === null || focus === null) return null;
  if (!root.contains(anchor) || !root.contains(focus)) return null;
  const anchorOffset = textOffsetInView(root, anchor, selection.anchorOffset);
  const focusOffset = textOffsetInView(root, focus, selection.focusOffset);
  if (anchorOffset === null || focusOffset === null) return null;
  const start = Math.min(anchorOffset, focusOffset);
  const end = Math.max(anchorOffset, focusOffset);
  const text = (root.textContent ?? '').slice(start, end);
  if (text.trim() === '') return null;
  return { start, end, text };
}

/** Ближайшее к `near` вхождение `needle` в `text`; `-1` — вхождений нет. */
function nearestOccurrence(text: string, needle: string, near: number): number {
  if (needle === '') return -1;
  let best = -1;
  let at = text.indexOf(needle);
  while (at !== -1) {
    if (best === -1 || Math.abs(at - near) < Math.abs(best - near)) best = at;
    at = text.indexOf(needle, at + 1);
  }
  return best;
}

/**
 * Восстановить выделение документа по смещениям текста `root`. Смещения,
 * разошедшиеся с текстом после перерисовки, заменяются ближайшим вхождением
 * сохранённого текста; `false` — текста в просмотре нет (выделять нечего).
 */
export function selectViewTextRange(root: HTMLElement, range: ViewTextRange): boolean {
  const doc = root.ownerDocument;
  const selection = doc?.getSelection?.() ?? null;
  if (doc === null || selection === null) return false;
  const flat = root.textContent ?? '';
  let start = range.start;
  let end = range.end;
  if (flat.slice(start, end) !== range.text) {
    const found = nearestOccurrence(flat, range.text, start);
    if (found === -1) return false;
    start = found;
    end = found + range.text.length;
  }
  const from = viewPositionAtTextOffset(root, start);
  const to = viewPositionAtTextOffset(root, end);
  const domRange = doc.createRange();
  domRange.setStart(from.node, from.offset);
  domRange.setEnd(to.node, to.offset);
  selection.removeAllRanges();
  selection.addRange(domRange);
  return true;
}
