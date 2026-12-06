/**
 * Дерево списков — единый компонент `lib/ui` (задача d1c15a2d, требование
 * 0086037c «Единое дерево списков lib/ui», компонент 24a05c95, техпроект
 * 78398ec5, ADR 03eb2c61, инвентаризация 3fc7c54d — раздел «TreeList»).
 *
 * **Зачем.** Три независимых рендера дерева (чек-дерево пикера сущностей,
 * дерево типов мыслей, дерево типов связей) расходились по отступам, размерам
 * и поведению; в списках типов чекбоксы и иконки не совпадали по размеру
 * (ошибка 6925ffa0). Здесь — тот самый единый рендер: строки с отступом по
 * уровню, каретка раскрытия, СХЕМАТИЗИРОВАННАЯ строка «каретка → флажок →
 * значок типа → облачко-подпись» с выровненными по токену `--hit-area`
 * размерами, клавиатура, текущая строка, встроенный фильтр с авто-раскрытием
 * родителей, счётчики детей и ARIA-дерево.
 *
 * **Источник данных — параметр.** Компонент не знает ни store, ни
 * `lib/type-tree.ts`: он работает над плоским списком узлов {@link TreeItem}
 * (`id`/`parentId`/`hasChildren`), а содержимое строки рисует вызывающий
 * ({@link TreeOptions.renderContent}). Деревья типов поставляют данные
 * функциями `lib/type-tree.ts` (`orderedTypeRows`/`flattenTypeTree`) — правило
 * «деревья типов строятся только через `lib/ui/tree`» держит сторож
 * `tests/guard-ui-tree.test.ts`.
 *
 * **Строки — из словаря.** Собственные тексты компонента (пустое состояние,
 * тултип каретки, ARIA-подпись) берутся из `lib/i18n.ts` — сторож
 * `guard-ui-i18n` (в `lib/ui/*` кириллических литералов нет). Заголовки
 * колонок и тексты пустых состояний вызывающий передаёт уже локализованными.
 *
 * **Семантика клика (требование 11ddd910 «Единые правила диалогов-списков»,
 * правило 6).** Клик ВСЕГДА только делает строку текущей (правило 5 —
 * подсветка `--row--current`) и никогда не активирует её; дальше — по режиму
 * списка:
 *  • список сам по себе (не выбор): вызывающий передаёт {@link TreeOptions.onDblActivate}
 *    — двойной клик и Enter открывают редактор ({@link TreeOptions.onActivate});
 *  • выбор одиночного значения (пикер): `onDblActivate` не задан — двойной
 *    клик и Enter ПОДТВЕРЖДАЮТ выбор ({@link TreeOptions.onActivate}; эквивалент
 *    кнопки «Выбрать», пикер закрывает диалог) — ошибка d1a009fa;
 *  • выбор нескольких: {@link TreeOptions.checkbox} — клик переключает флажок
 *    (и ставит текущую строку), двойной клик — {@link TreeOptions.onDblActivate}.
 *
 * **Позиционирование и копирование (правила 7 и 2 того же требования).**
 * {@link TreeHandle.revealRow} раскрывает цепочку предков, делает строку
 * текущей и прокручивает к ней — кнопка «Добавить» после записи обязана
 * вызывать её для новой записи. {@link TreeHandle.copyCurrent} (Ctrl+C и
 * кнопка «Копировать») пишет текст текущей строки — его задаёт
 * {@link TreeOptions.copyText}.
 *
 * **Разметка, а не вендорский `wa-tree`.** По той же причине, что у
 * `choice-row.ts`/`tabs.ts`: тестируемость на общем DOM-шиме (custom elements
 * вендора в нём не исполняются) и полный контроль над клавиатурой/ARIA.
 * Вид задают токены (`./tree.css`); вендорскую реализацию можно подставить
 * позже, не трогая потребителей (ADR 03eb2c61).
 */

import { div, el, span } from '../dom.js';
import { t } from '../i18n.js';
import { showMenuAt, type MenuItem } from '../menu.js';
import { binding, defineKeyContext, isEditableTarget, pushKeyContext } from '../keymap.js';
import { badge } from './badge.js';
import { choiceControl } from './choice-row.js';
import { emptyState, type StateAction } from './empty-state.js';
import { FOCUS_ANCHOR_ATTR } from './focus-anchor.js';
import { reconcileKeyed } from './keyed-list.js';
import { nextNavIndex, type NavKeyModifiers } from './nav-core.js';

/** Счётчик деревьев: у каждого свой контекст сочетаний (замыкание навигации). */
let treeContextSeq = 0;

/** Корневой класс дерева (роль `tree`). */
export const TREE_CLASS = 'ui-tree';

/**
 * Атрибут-метка корня дерева: контейнер клавиатурной навигации, которому
 * каркас диалога возвращает фокус после закрытия открытого над списком
 * редактора (ошибка 28d69bc6, правило 10 требования 11ddd910). Корень дерева —
 * устойчивый якорь: он переживает перерисовку строк (`render` заменяет только
 * детей), хранит текущую строку и владеет `keydown`-навигацией. Имя атрибута —
 * общее для всех списков (`./focus-anchor.ts`); псевдоним оставлен для
 * потребителей/тестов дерева.
 */
export const TREE_FOCUS_ANCHOR_ATTR = FOCUS_ANCHOR_ATTR;

/** Класс строки дерева (роль `treeitem`). */
export const TREE_ROW_CLASS = 'ui-tree-row';

/** Класс текущей (выделенной клавиатурой) строки. */
export const TREE_ROW_CURRENT_CLASS = 'ui-tree-row--current';

/** Класс каретки раскрытия (кнопка) и её пустой колонки у листа. */
export const TREE_CARET_CLASS = 'ui-tree-caret';

/** Класс флажка строки (множественный выбор). */
export const TREE_CHECK_CLASS = 'ui-tree-check';

/** Класс контейнера содержимого (значок + облачко/подпись). */
export const TREE_CONTENT_CLASS = 'ui-tree-content';

/** Класс текстовой подписи строки (одна строка с многоточием, `title` — полный текст). */
export const TREE_LABEL_CLASS = 'ui-tree-label';

/** Класс дополнительной колонки строки. */
export const TREE_CELL_CLASS = 'ui-tree-cell';

/** Класс строки заголовков колонок. */
export const TREE_HEAD_CLASS = 'ui-tree-head';

/** Класс пустого состояния дерева. */
export const TREE_EMPTY_CLASS = 'ui-tree-empty';

/** Класс бейджа-счётчика детей. */
export const TREE_COUNT_CLASS = 'ui-tree-count';

/** Глифы каретки (раскрыто/свёрнуто) — те же, что у выпадашки-подсказчика. */
export const TREE_CARET_OPEN = '▾';
export const TREE_CARET_CLOSED = '▸';

/** Узел дерева, каким его видит компонент: только структура, без содержимого. */
export interface TreeItem {
  /** Уникальный идентификатор узла. */
  id: string;
  /** Идентификатор родителя; `null`/не задан — верхний уровень. */
  parentId?: string | null;
  /** У узла есть потомки (каретка и `aria-expanded`). */
  hasChildren?: boolean;
  /** Текст, по которому матчит встроенный фильтр (подпись + синонимы). */
  filterText?: string;
}

/** Контекст строки для {@link TreeOptions.renderContent}. */
export interface TreeRowContext {
  /** Уровень в дереве, начиная с 1. */
  depth: number;
  /** Ветвь раскрыта. */
  expanded: boolean;
  /** Строка текущая (выделена клавиатурой). */
  current: boolean;
  /** У узла есть потомки. */
  hasChildren: boolean;
  /** Число прямых потомков. */
  childCount: number;
}

/** Дополнительная (не древовидная) колонка строки. */
export interface TreeColumn<T extends TreeItem> {
  /** Ключ колонки (попадает в `data-col`). */
  key: string;
  /** Локализованный заголовок; пусто — колонки нет в строке заголовков. */
  header?: string;
  /** CSS-ширина трека (например, `12rem`); нет — по содержимому. */
  width?: string;
  /** Выравнивание содержимого. */
  align?: 'start' | 'center' | 'end';
  /** Содержимое ячейки (узел или текст). */
  render: (item: T) => Node | string;
}

/** Опции {@link createTree}. */
export interface TreeOptions<T extends TreeItem> {
  /** Узлы дерева: массив или поставщик (перечитывается на каждом рендере). */
  items: readonly T[] | (() => readonly T[]);
  /** Содержимое древовидной колонки после каретки/отступа (значок + подпись). */
  renderContent: (item: T, ctx: TreeRowContext) => Node | readonly Node[];
  /** Дополнительные колонки после древовидной. */
  columns?: readonly TreeColumn<T>[];
  /** Заголовок древовидной колонки; задан — рисуется строка заголовков. */
  treeColumnHeader?: string;
  /** Локализованный текст пустого состояния; по умолчанию — `t('tree.empty')`. */
  emptyText?: string;
  /**
   * Подсказка пустого состояния — что сделать, чтобы строки появились
   * (локализована); по умолчанию `t('tree.emptyHint')`.
   */
  emptyHint?: string;
  /** Точка входа к действию из пустого состояния (необязательна). */
  emptyAction?: StateAction;
  /** ARIA-подпись дерева. */
  ariaLabel?: string;
  /** Множественный выбор: флажок в каждой строке. */
  checkbox?: boolean;
  /** Состояние флажка строки. */
  isChecked?: (item: T) => boolean;
  /** Переключение флажка (клик по строке или Space). */
  onCheck?: (item: T, checked: boolean) => void;
  /** Активация строки: Enter, а без {@link TreeOptions.onDblActivate} — и
   *  двойной клик (пикер подтверждает выбор; эквивалент «Выбрать»). */
  onActivate?: (item: T) => void;
  /**
   * Двойной клик по строке — редактор (правило 6 требования 11ddd910).
   * Задан — двойной клик и Enter открывают редактор ({@link TreeOptions.onActivate}),
   * а клик по строке без флажка только ставит её текущей; в режиме флажка клик
   * по-прежнему переключает флажок. Не задан — список считается ПИКЕРОМ:
   * двойной клик и Enter подтверждают выбор ({@link TreeOptions.onActivate}),
   * клик только делает строку текущей (ошибка d1a009fa).
   */
  onDblActivate?: (item: T) => void;
  /** Текущая строка сменилась (клик, клавиатура, `setCurrentId`/`revealRow`). */
  onCurrentChange?: (id: string | null) => void;
  /** Текст текущей строки для копирования; не задан — копирования нет. */
  copyText?: (item: T) => string;
  /**
   * Пункты контекстного меню строки (общий словарь `../menu.ts`). Каждая
   * строка списка-диалога получает меню действий над собой (требование
   * 11ddd910, правило 8): «Изменить», «Удалить», «Копировать», «Развернуть/
   * Свернуть» — в зависимости от допустимости. Пусто — меню не показывается.
   */
  rowMenu?: (item: T) => MenuItem[];
  /** Запись в буфер обмена; по умолчанию `navigator.clipboard.writeText`. */
  clipboard?: (text: string) => void;
  /** Вызывается после формирования текста копирования (для тестов/логов). */
  onCopy?: (text: string) => void;
  /** Начальный набор раскрытых узлов. */
  expandedIds?: Iterable<string>;
  /** Раскрыть всё дерево при создании. */
  expandAll?: boolean;
  /** Уведомление о переключении ветви. */
  onExpand?: (item: T, expanded: boolean) => void;
  /** Начальный запрос фильтра. */
  filter?: string;
  /** Текст узла для фильтра; сильнее `item.filterText`. */
  filterText?: (item: T) => string | undefined;
  /** Показывать бейдж с числом прямых потомков. */
  showChildCount?: boolean;
  /** Дополнительный класс строки (модификатор владельца). */
  rowClass?: (item: T) => string | undefined;
  /** Дополнительный класс корня. */
  class?: string;
  /**
   * Insert — стандартная команда добавления элемента дерева (решение заказчика
   * 2026-12-06, задача c2abc15f). Хук не задан — клавиша поглощается деревом,
   * чтобы событие не проваливалось в команду панели за ним; в поле ввода
   * клавиша остаётся платформе.
   */
  onAdd?: () => void;
}

/** Управление построенным деревом. */
export interface TreeHandle<T extends TreeItem> {
  /** Корневой узел (роль `tree`). */
  root: HTMLElement;
  /** Перерисовать дерево по текущим данным/состоянию. */
  render(): void;
  /** Заменить узлы и перерисовать. */
  setItems(items: readonly T[]): void;
  /** Задать запрос фильтра и перерисовать. */
  setFilter(query: string): void;
  /** Текущий запрос фильтра. */
  getFilter(): string;
  /** Идентификаторы видимых строк в порядке отображения. */
  getVisibleIds(): string[];
  /** Текущая (выделенная) строка. */
  getCurrentId(): string | null;
  /** Сделать строку текущей. */
  setCurrentId(id: string | null): void;
  /** Идентификатор узла раскрыт. */
  isExpanded(id: string): boolean;
  /** Раскрыть/свернуть узел. */
  setExpanded(id: string, open: boolean): void;
  /**
   * Позиционирует список на строке (правило 7 требования 11ddd910): раскрывает
   * цепочку её предков, делает строку текущей и прокручивает к ней. После
   * записи нового элемента («Добавить» → редактор → «Применить») вызывающий
   * обязан вызвать её для новой записи.
   */
  revealRow(id: string): void;
  /**
   * Копирует текст текущей строки ({@link TreeOptions.copyText}) в буфер —
   * кнопка «Копировать» строки управления и Ctrl+C. `false` — строки нет или
   * копирование не задано.
   */
  copyCurrent(): boolean;
  /** Раскрыть перечисленные узлы (цепочка предков) и перерисовать один раз. */
  expand(ids: Iterable<string>): void;
  /** Раскрыть всё дерево. */
  expandAll(): void;
  /** Свернуть всё (кроме `keepExpanded`). */
  collapseAll(keepExpanded?: Iterable<string>): void;
  /**
   * Обработать клавишу штатным обработчиком дерева — тем же, что получает
   * нажатия при фокусе на корне (правила `nav-core`, Enter-активация).
   * Нужен мостам от полей поиска (`./search-nav.ts`): клавиатура остаётся
   * общей, второго разбора клавиш не появляется. `modifiers` передаются мостом:
   * по ним `Ctrl+↑/↓` (свёрнутость узла) отличаются от обычных стрелок.
   * `true` — клавиша обработана.
   */
  handleKey(key: string, modifiers?: NavKeyModifiers): boolean;
}

// ---------------------------------------------------------------------------
// Чистые помощники над плоским списком узлов (проверяются юнит-тестами)
// ---------------------------------------------------------------------------

/** Выделенный текст узла для фильтра. */
function itemTextOf<T extends TreeItem>(item: T, textOf?: (item: T) => string | undefined): string {
  return textOf?.(item) ?? item.filterText ?? '';
}

/** Прямые потомки узла: `parentId` → список id (в порядке списка). */
export function treeChildIds<T extends TreeItem>(items: readonly T[], id: string): string[] {
  const out: string[] = [];
  for (const item of items) {
    const parent = item.parentId ?? null;
    if (parent !== null && parent !== item.id && parent === id) out.push(item.id);
  }
  return out;
}

/** Карта «id узла → число прямых потомков». */
export function treeChildCounts<T extends TreeItem>(items: readonly T[]): Map<string, number> {
  const known = new Set(items.map((item) => item.id));
  const counts = new Map<string, number>();
  for (const item of items) {
    const parent = item.parentId ?? null;
    if (parent === null || parent === item.id || !known.has(parent)) continue;
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return counts;
}

/** Уровень узла в дереве (верхний = 1); цикл/неизвестный родитель обрывают путь. */
export function treeDepthOf<T extends TreeItem>(items: readonly T[], id: string): number {
  const byId = new Map(items.map((item) => [item.id, item]));
  const seen = new Set<string>();
  let depth = 1;
  let current = byId.get(id);
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    const parent: string | null = current.parentId ?? null;
    if (parent === null || parent === current.id) break;
    const parentItem = byId.get(parent);
    if (parentItem === undefined || seen.has(parentItem.id)) break;
    depth += 1;
    current = parentItem;
  }
  return depth;
}

/**
 * Цепочка предков узла от родителя к корню (сам узел не входит). Циклы и
 * неизвестные родители обрывают путь. Чистая — юнит-тест; на ней стоит
 * {@link TreeHandle.revealRow} (правило 7 требования 11ddd910).
 */
export function treeAncestorIds<T extends TreeItem>(items: readonly T[], id: string): string[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const chain: string[] = [];
  const seen = new Set<string>([id]);
  let current = byId.get(id);
  while (current !== undefined) {
    const parent: string | null = current.parentId ?? null;
    if (parent === null || parent === current.id || seen.has(parent)) break;
    const parentItem = byId.get(parent);
    if (parentItem === undefined) break;
    chain.push(parent);
    seen.add(parent);
    current = parentItem;
  }
  return chain;
}

/**
 * Узлы, которые фильтр оставляет видимыми: совпадения и вся цепочка их предков
 * (совпадение не теряет ветвь). Пустой запрос — `null` («фильтра нет»).
 */
export function treeFilterKeepIds<T extends TreeItem>(
  items: readonly T[],
  query: string,
  textOf?: (item: T) => string | undefined,
): Set<string> | null {
  const needle = query.trim().toLowerCase();
  if (needle === '') return null;
  const byId = new Map(items.map((item) => [item.id, item]));
  const keep = new Set<string>();
  for (const item of items) {
    if (!itemTextOf(item, textOf).toLowerCase().includes(needle)) continue;
    let current: T | undefined = item;
    const seen = new Set<string>();
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      keep.add(current.id);
      const parent: string | null = current.parentId ?? null;
      current = parent === null ? undefined : byId.get(parent);
    }
  }
  return keep;
}

/**
 * Идентификаторы видимых строк в порядке списка: скрыты потомки свёрнутых
 * ветвей и (при фильтре) всё, кроме совпадений с цепочкой предков. Под
 * фильтром цепочки предков раскрыты принудительно — совпадение всегда видно.
 */
export function treeVisibleIds<T extends TreeItem>(
  items: readonly T[],
  expanded: ReadonlySet<string>,
  filter: string,
  textOf?: (item: T) => string | undefined,
): string[] {
  const keep = treeFilterKeepIds(items, filter, textOf);
  const byId = new Map(items.map((item) => [item.id, item]));
  const expandedForWalk = keep === null ? expanded : keep;
  const chainOpen = (item: T): boolean => {
    const seen = new Set<string>();
    let current: T | undefined = item;
    while (current !== undefined && !seen.has(current.id)) {
      seen.add(current.id);
      const parent: string | null = current.parentId ?? null;
      if (parent === null || parent === current.id) return true;
      const parentItem = byId.get(parent);
      if (parentItem === undefined) return true;
      if (keep !== null && !keep.has(parent)) return false;
      if (!expandedForWalk.has(parent)) return false;
      current = parentItem;
    }
    return true;
  };
  const out: string[] = [];
  for (const item of items) {
    if (keep !== null && !keep.has(item.id)) continue;
    if (!chainOpen(item)) continue;
    out.push(item.id);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Компонент
// ---------------------------------------------------------------------------

/** Сквозной счётчик деревьев — для уникальных id строк (`aria-activedescendant`). */
let treeSeq = 0;

/** Дополнительные классы элемента строки (модификатор владельца). */
function rowExtraClass(name: string | undefined): string | undefined {
  return name !== undefined && name.trim() !== '' ? name.trim() : undefined;
}

/**
 * Модель строки для keyed-сверки: ВСЁ, от чего зависит вид строки для
 * вызывающего ({@link TreeOptions.renderContent}, колонки, флажок, отступ).
 * Собирается из данных и состояния дерева. Равенство — по ССЫЛКЕ на узел
 * данных и по полям состояния ({@link rowModelEqual}): смена данных всегда даёт
 * новый объект элемента (поставщик пересобирает массив), а раскрытие, фильтр и
 * смена текущей строки ссылку не меняют — поэтому неизменная строка не
 * перерисовывается, а перезагрузка данных обновляет все строки.
 */
interface TreeRowModel<T extends TreeItem> {
  item: T;
  depth: number;
  expanded: boolean;
  current: boolean;
  hasChildren: boolean;
  childCount: number;
  checked: boolean;
}

/** Изменяемое состояние строки: актуальная модель и её флажок. */
interface TreeRowState<T extends TreeItem> {
  model: TreeRowModel<T>;
  input: HTMLInputElement | null;
}

/**
 * Элемент keyed-сверки корня дерева: шапка, пустое состояние или строка.
 * `deepEqual` по этой структуре — критерий «строка изменилась».
 */
type TreeRenderEntry<T extends TreeItem> =
  | { kind: 'head'; key: '__tree_head'; spec: string }
  | { kind: 'empty'; key: '__tree_empty'; spec: string }
  | { kind: 'row'; key: string; model: TreeRowModel<T> };

/** Равенство моделей строки: та же ССЫЛКА на данные и то же состояние вида. */
function rowModelEqual<T extends TreeItem>(a: TreeRowModel<T>, b: TreeRowModel<T>): boolean {
  return (
    Object.is(a.item, b.item) &&
    a.depth === b.depth &&
    a.expanded === b.expanded &&
    a.current === b.current &&
    a.hasChildren === b.hasChildren &&
    a.childCount === b.childCount &&
    a.checked === b.checked
  );
}

/**
 * Строит дерево списков. Возвращает {@link TreeHandle}: рендер, фильтр,
 * раскрытие, текущая строка. Все строки — из словаря/параметров, размеры —
 * по токенам (`./tree.css`).
 */
export function createTree<T extends TreeItem>(options: TreeOptions<T>): TreeHandle<T> {
  treeSeq += 1;
  const prefix = `ui-tree-${treeSeq}`;
  const textOf = options.filterText;

  const itemsOf = (): readonly T[] =>
    typeof options.items === 'function' ? options.items() : options.items;

  let expanded = new Set<string>(options.expandedIds ?? []);
  let filter = options.filter ?? '';
  let currentId: string | null = null;

  const root = div(
    options.class !== undefined && options.class.trim() !== ''
      ? `${TREE_CLASS} ${options.class.trim()}`
      : TREE_CLASS,
  );
  root.setAttribute('role', 'tree');
  root.setAttribute(FOCUS_ANCHOR_ATTR, '');
  root.tabIndex = 0;
  if (options.ariaLabel !== undefined) root.setAttribute('aria-label', options.ariaLabel);
  if (options.checkbox === true) root.setAttribute('aria-multiselectable', 'true');

  // Клик мышью по дереву/строке переводит клавиатурный фокус на корень дерева:
  // стрелочная навигация работает сразу, а каркас диалога возвращает фокус сюда
  // после закрытия открытого над списком редактора (ошибка 28d69bc6). Клик по
  // флажку/каретке (кнопке) фокус не перехватывает — у них своё поведение.
  root.addEventListener('mousedown', (event) => {
    const target = event.target as HTMLElement | null;
    if (target !== null && typeof target.closest === 'function' && target.closest('input, button') !== null) {
      return;
    }
    root.focus();
  });

  /** Раскрыть всё дерево: все узлы с потомками. */
  function collectExpandable(): string[] {
    const items = itemsOf();
    const counts = treeChildCounts(items);
    return items.filter((item) => (item.hasChildren ?? false) || (counts.get(item.id) ?? 0) > 0).map((item) => item.id);
  }

  if (options.expandAll === true) expanded = new Set(collectExpandable());
  else if (options.expandedIds === undefined) expanded = new Set();

  function applyExpand(id: string, open: boolean, item?: T): void {
    if (open) expanded.add(id);
    else expanded.delete(id);
    if (item !== undefined && options.onExpand !== undefined) options.onExpand(item, open);
  }

  function visible(): string[] {
    return treeVisibleIds(itemsOf(), expanded, filter, textOf);
  }

  /** Узел, если он виден; иначе — первый видимый (текущая строка не «слепнет»). */
  function normalizeCurrent(): void {
    const ids = visible();
    if (ids.length === 0) {
      currentId = null;
      return;
    }
    if (currentId === null || !ids.includes(currentId)) currentId = ids[0] ?? null;
  }

  /** Уведомить владельца о смене текущей строки (клавиатура, клик, reveal). */
  function notifyCurrent(): void {
    options.onCurrentChange?.(currentId);
  }

  /**
   * Перекрашивает подсветку текущей строки БЕЗ пересборки дерева. Клик по
   * строке обязан НЕ заменять элементы: иначе второй клик двойного клика
   * попадает в пересозданный узел и браузер не присылает `dblclick`
   * (правило 6 требования 11ddd910 — двойной клик открывает редактор).
   */
  function paintCurrent(): void {
    const currentRow =
      currentId === null ? null : root.querySelector(`#${cssId(currentId)}`);
    for (const row of root.querySelectorAll<HTMLElement>('.' + TREE_ROW_CLASS)) {
      const isCurrent = row === currentRow;
      row.classList.toggle(TREE_ROW_CURRENT_CLASS, isCurrent);
      row.setAttribute('aria-selected', String(isCurrent));
    }
    if (currentId !== null) root.setAttribute('aria-activedescendant', cssId(currentId));
    else root.removeAttribute('aria-activedescendant');
  }

  function moveCurrent(delta: number): void {
    const ids = visible();
    if (ids.length === 0) return;
    const index = currentId === null ? -1 : ids.indexOf(currentId);
    const next = Math.max(0, Math.min(ids.length - 1, (index < 0 ? 0 : index) + delta));
    currentId = ids[next] ?? currentId;
    render();
    scrollCurrentIntoView();
    notifyCurrent();
  }

  function scrollCurrentIntoView(): void {
    if (currentId === null) return;
    root.querySelector(`#${cssId(currentId)}`)?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Безопасный id элемента строки (id узла может содержать любые символы). */
  function cssId(id: string): string {
    return `${prefix}-${id.replace(/[^\w-]/g, '_')}`;
  }

  function toggleCheck(
    item: T,
    input: HTMLInputElement,
    checked: boolean,
    row?: HTMLElement | null,
  ): void {
    input.checked = checked;
    const host = row ?? input.parentElement ?? null;
    if (host !== null) host.setAttribute('aria-checked', String(checked));
    options.onCheck?.(item, checked);
  }

  function buildCaret(item: T, hasChildren: boolean, isOpen: boolean): HTMLElement {
    if (!hasChildren) {
      const spacer = span('', `${TREE_CARET_CLASS} ${TREE_CARET_CLASS}--leaf`);
      spacer.setAttribute('aria-hidden', 'true');
      return spacer;
    }
    const caret = el('button', TREE_CARET_CLASS, isOpen ? TREE_CARET_OPEN : TREE_CARET_CLOSED) as HTMLButtonElement;
    caret.type = 'button';
    caret.tabIndex = -1;
    caret.title = t('tree.toggle');
    caret.setAttribute('aria-hidden', 'true');
    caret.addEventListener('mousedown', (event) => event.preventDefault());
    caret.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      applyExpand(item.id, !expanded.has(item.id), item);
      render();
    });
    return caret;
  }

  /** Изменяемое состояние строки по её элементу (см. {@link TreeRowState}). */
  const rowStates = new WeakMap<HTMLElement, TreeRowState<T>>();

  /** Модель строки из данных и текущего состояния дерева. */
  function rowModelOf(item: T, counts: Map<string, number>, items: readonly T[]): TreeRowModel<T> {
    const childCount = counts.get(item.id) ?? 0;
    return {
      item,
      depth: treeDepthOf(items, item.id),
      expanded: expanded.has(item.id),
      current: item.id === currentId,
      hasChildren: (item.hasChildren ?? false) || childCount > 0,
      childCount,
      checked: options.isChecked?.(item) ?? false,
    };
  }

  /**
   * Наполнить/обновить строку дерева — общая сборка и keyed-обновление.
   * Пересобирается содержимое ОДНОЙ строки; коллекция строк сверяется по
   * ключу в {@link render}, поэтому неизменные строки не трогаются.
   */
  function fillRow(row: HTMLElement, state: TreeRowState<T>, model: TreeRowModel<T>): void {
    const item = model.item;
    state.model = model;

    row.className = TREE_ROW_CLASS;
    const extra = rowExtraClass(options.rowClass?.(item));
    if (extra !== undefined) row.classList.add(...extra.split(/\s+/));
    if (model.current) row.classList.add(TREE_ROW_CURRENT_CLASS);
    row.setAttribute('role', 'treeitem');
    row.setAttribute('aria-level', String(model.depth));
    row.id = cssId(item.id);
    row.dataset['treeId'] = item.id;
    if (model.hasChildren) row.setAttribute('aria-expanded', String(model.expanded));
    else row.removeAttribute('aria-expanded');
    row.setAttribute('aria-selected', String(model.current));
    row.style.setProperty('--tree-level', String(Math.max(0, model.depth - 1)));

    row.replaceChildren(buildCaret(item, model.hasChildren, model.expanded));

    state.input = null;
    if (options.checkbox === true) {
      const input = choiceControl('checkbox', { checked: model.checked });
      input.classList.add(TREE_CHECK_CLASS);
      input.tabIndex = -1;
      input.addEventListener('change', () => options.onCheck?.(state.model.item, input.checked));
      row.setAttribute('aria-checked', String(model.checked));
      row.append(input);
      state.input = input;
    }

    const content = div(TREE_CONTENT_CLASS);
    const ctx: TreeRowContext = {
      depth: model.depth,
      expanded: model.expanded,
      current: model.current,
      hasChildren: model.hasChildren,
      childCount: model.childCount,
    };
    const rendered = options.renderContent(item, ctx);
    if (Array.isArray(rendered)) content.append(...(rendered as Node[]));
    else content.append(rendered as Node);
    row.append(content);

    if (options.showChildCount === true && model.childCount > 0) {
      row.append(badge(String(model.childCount), { kind: 'quiet', extraClass: TREE_COUNT_CLASS }));
    }

    for (const column of options.columns ?? []) {
      const cell = div(`${TREE_CELL_CLASS} ${TREE_CELL_CLASS}--${column.key}`);
      cell.dataset['col'] = column.key;
      if (column.width !== undefined) cell.style.flexBasis = column.width;
      if (column.align === 'end') cell.classList.add(`${TREE_CELL_CLASS}--end`);
      else if (column.align === 'center') cell.classList.add(`${TREE_CELL_CLASS}--center`);
      const value = column.render(item);
      if (typeof value === 'string') {
        cell.textContent = value;
        // Колонки обрезаются многоточием (ошибка d866bc65) — полный текст
        // всегда доступен подсказкой.
        cell.title = value;
      } else {
        cell.append(value);
      }
      row.append(cell);
    }
  }

  /**
   * Собирает строку: элемент, его состояние и обработчики. Обработчики читают
   * АКТУАЛЬНУЮ модель из {@link TreeRowState}, поэтому keyed-обновление
   * (`fillRow` на том же узле) не требует пере-навешивания слушателей.
   */
  function createRow(model: TreeRowModel<T>): HTMLElement {
    const row = div(TREE_ROW_CLASS);
    const state: TreeRowState<T> = { model, input: null };
    rowStates.set(row, state);
    fillRow(row, state, model);

    row.addEventListener('click', (event) => {
      const target = event.target as HTMLElement | null;
      if (target !== null && typeof target.closest === 'function' && target.closest('button') !== null) return;
      const item = state.model.item;
      const wasCurrent = currentId === item.id;
      currentId = item.id;
      if (state.input !== null) {
        if (target === state.input) {
          if (!wasCurrent) {
            paintCurrent();
            notifyCurrent();
          }
          return; // нативный change флажка уже сработал
        }
        // Флажок и `aria-checked` синхронизирует toggleCheck; строка НЕ
        // пересобирается — иначе второй клик двойного клика придёт в новый
        // узел и `dblclick` (редактор, правило 6) не сработает.
        toggleCheck(item, state.input, !state.input.checked, row);
        if (!wasCurrent) {
          paintCurrent();
          notifyCurrent();
        }
        return;
      }
      // Правило 6 требования 11ddd910: одиночный клик ТОЛЬКО делает строку
      // текущей — не активирует. Активация — Enter или двойной клик: при
      // заданном `onDblActivate` это редактор строки (список), без него —
      // подтверждение выбора (пикер, эквивалент кнопки «Выбрать»), см.
      // обработчик `dblclick` ниже (ошибка d1a009fa).
      if (!wasCurrent) {
        paintCurrent();
        notifyCurrent();
      }
    });
    // Двойной клик — активация строки: редактор (задан `onDblActivate`) либо
    // подтверждение выбора в пикере (`onActivate`), правило 6 требования
    // 11ddd910. Флажковый режим переключается обычными кликами; двойной клик
    // поверх — дополнительным событием.
    row.addEventListener('dblclick', () => {
      const item = state.model.item;
      // Двойной клик подтверждает/активирует ту строку, по которой он сделан,
      // и делает её текущей (правило 5) — как и одиночный клик.
      if (currentId !== item.id) {
        currentId = item.id;
        paintCurrent();
        notifyCurrent();
      }
      (options.onDblActivate ?? options.onActivate)?.(item);
    });
    // Контекстное меню строки (правило 8 требования 11ddd910): строка сначала
    // становится текущей, затем показывается её меню — команды действуют на ту
    // строку, из которой меню вызвано.
    row.addEventListener('contextmenu', (event) => {
      const item = state.model.item;
      const items = options.rowMenu?.(item) ?? [];
      if (items.length === 0) return;
      event.preventDefault();
      if (currentId !== item.id) {
        currentId = item.id;
        paintCurrent();
        notifyCurrent();
      }
      const mouse = event as MouseEvent;
      showMenuAt(mouse.clientX ?? 0, mouse.clientY ?? 0, items);
    });

    return row;
  }

  /** Обновляет сохранённую строку под изменившуюся модель (keyed-сверка). */
  function updateRow(row: HTMLElement, model: TreeRowModel<T>): void {
    const state = rowStates.get(row);
    if (state === undefined) return;
    fillRow(row, state, model);
  }

  /** Состав шапки колонок строкой — по ней keyed-сверка видит изменение. */
  function headSpec(): string | null {
    const columns = options.columns ?? [];
    const hasHeaders =
      options.treeColumnHeader !== undefined || columns.some((c) => c.header !== undefined);
    if (!hasHeaders) return null;
    return [
      options.treeColumnHeader ?? '',
      ...columns.map(
        (c) => `${c.key}\u0000${c.header ?? ''}\u0000${c.width ?? ''}\u0000${c.align ?? ''}`,
      ),
    ].join('\u0001');
  }

  /** Наполняет шапку колонок (общая сборка и keyed-обновление). */
  function fillHead(head: HTMLElement): void {
    const columns = options.columns ?? [];
    const cells: Node[] = [];
    const treeCell = div(`${TREE_CELL_CLASS} ${TREE_CELL_CLASS}--tree`);
    treeCell.textContent = options.treeColumnHeader ?? '';
    cells.push(treeCell);
    for (const column of columns) {
      const cell = div(`${TREE_CELL_CLASS} ${TREE_CELL_CLASS}--${column.key}`);
      if (column.header !== undefined) cell.textContent = column.header;
      if (column.width !== undefined) cell.style.flexBasis = column.width;
      if (column.align === 'end') cell.classList.add(`${TREE_CELL_CLASS}--end`);
      cells.push(cell);
    }
    head.replaceChildren(...cells);
  }

  function buildHead(): HTMLElement | null {
    const columns = options.columns ?? [];
    const hasHeaders =
      options.treeColumnHeader !== undefined || columns.some((c) => c.header !== undefined);
    if (!hasHeaders) return null;
    const head = div(TREE_HEAD_CLASS);
    head.setAttribute('role', 'presentation');
    fillHead(head);
    return head;
  }

  /** Опции пустого состояния (заголовок/подсказка локализованы владельцем). */
  function emptyOptions(): { title: string; hint: string; action?: StateAction } {
    return {
      title: options.emptyText ?? t('tree.empty'),
      hint: options.emptyHint ?? t('tree.emptyHint'),
      ...(options.emptyAction !== undefined ? { action: options.emptyAction } : {}),
    };
  }

  /** Подпись пустого состояния строкой — по ней keyed-сверка видит изменение. */
  function emptySpec(): string {
    return [
      options.emptyText ?? t('tree.empty'),
      options.emptyHint ?? t('tree.emptyHint'),
      options.emptyAction !== undefined ? 'action' : '',
    ].join('\u0000');
  }

  function buildEmpty(): HTMLElement {
    const empty = emptyState(emptyOptions());
    empty.classList.add(TREE_EMPTY_CLASS);
    return empty;
  }

  /** Обновляет содержимое пустого состояния на сохранённом узле. */
  function updateEmpty(el: HTMLElement): void {
    const fresh = buildEmpty();
    el.replaceChildren(...Array.from(fresh.children));
  }

  /**
   * Перерисовывает дерево. Коллекция строк обновляется keyed-сверкой
   * (`reconcileKeyed`, уровень 2 тех.проекта `1d48df6d`): неизменные строки
   * сохраняют identity — живы прокрутка, hover и клавиатурный фокус. Шапка и
   * пустое состояние — тоже элементы сверки (с постоянными ключами); полной
   * пересборки коллекции нет.
   */
  function render(): void {
    const items = itemsOf();
    const counts = treeChildCounts(items);
    normalizeCurrent();
    const ids = visible();
    const byId = new Map(items.map((item) => [item.id, item]));

    const entries: TreeRenderEntry<T>[] = [];
    const head = headSpec();
    if (head !== null) entries.push({ kind: 'head', key: '__tree_head', spec: head });
    if (ids.length === 0) {
      entries.push({ kind: 'empty', key: '__tree_empty', spec: emptySpec() });
    } else {
      for (const id of ids) {
        const item = byId.get(id);
        if (item !== undefined) {
          entries.push({ kind: 'row', key: id, model: rowModelOf(item, counts, items) });
        }
      }
    }

    reconcileKeyed(root, entries, {
      key: (entry) => entry.key,
      build: (entry) => {
        if (entry.kind === 'row') return createRow(entry.model);
        if (entry.kind === 'head') return buildHead() as HTMLElement;
        return buildEmpty();
      },
      update: (el, entry) => {
        if (entry.kind === 'row') updateRow(el, entry.model);
        else if (entry.kind === 'head') fillHead(el);
        else updateEmpty(el);
      },
      equals: (a, b) => {
        if (a.kind === 'row' && b.kind === 'row') return rowModelEqual(a.model, b.model);
        if (a.kind !== 'row' && b.kind !== 'row') return a.spec === b.spec;
        return false;
      },
    });

    if (currentId !== null) root.setAttribute('aria-activedescendant', cssId(currentId));
    else root.removeAttribute('aria-activedescendant');
  }

  // Клавиатура дерева — через общеклиентский диспетчер: пока фокус на корне
  // дерева, его контекст на вершине стека (ADR b420b08c, задача fd3d84f4).
  // `true` — событие обработано (диспетчер вызовет `preventDefault`).
  const handleTreeKey = (keyEvent: KeyboardEvent): boolean => {
    // Insert — стандартная команда добавления элемента дерева (c2abc15f):
    // поле ввода отдаёт клавишу платформе; иначе — хук добавления либо
    // поглощение (до команды панели за деревом клавиша не доходит).
    if (keyEvent.key === 'Insert') {
      if (isEditableTarget(keyEvent.target)) return false;
      options.onAdd?.();
      return true;
    }
    // Копирование текущей строки — Ctrl+C (правило 2 требования 11ddd910,
    // кнопка «Копировать» строки управления).
    if ((keyEvent.ctrlKey === true || keyEvent.metaKey === true) && (keyEvent.key === 'c' || keyEvent.key === 'C')) {
      copyCurrent();
      return true;
    }
    const items = itemsOf();
    const byId = new Map(items.map((item) => [item.id, item]));
    const ids = visible();
    // Ctrl+↑/↓ — сворачивание/разворачивание текущего УЗЛА (дублирующие
    // сочетания, решение пользователя 2026-10-25, стандарт b6b2821d, задача
    // 15236418). У дерева одна колонка строк, «перехода по колонкам» нет,
    // поэтому ←/→ сохраняют древовидную семантику (см. ниже). Нет действия
    // (лист, уже свёрнут/развёрнут) — событие не перехватываем.
    if (keyEvent.ctrlKey === true && keyEvent.key === 'ArrowDown') {
      if (currentId === null) return false;
      const item = byId.get(currentId);
      if (item === undefined || expanded.has(currentId)) return false;
      if (treeChildIds(items, currentId).length === 0) return false;
      applyExpand(currentId, true, item);
      render();
      return true;
    }
    if (keyEvent.ctrlKey === true && keyEvent.key === 'ArrowUp') {
      if (currentId === null || !expanded.has(currentId)) return false;
      const item = byId.get(currentId);
      if (item === undefined) return false;
      applyExpand(currentId, false, item);
      render();
      return true;
    }
    switch (keyEvent.key) {
      case 'ArrowDown':
        moveCurrent(1);
        return true;
      case 'ArrowUp':
        moveCurrent(-1);
        return true;
      case 'Home':
        currentId = ids[0] ?? null;
        render();
        scrollCurrentIntoView();
        notifyCurrent();
        return true;
      case 'End':
        currentId = ids[ids.length - 1] ?? null;
        render();
        scrollCurrentIntoView();
        notifyCurrent();
        return true;
      case 'PageDown':
      case 'PageUp': {
        // Перелистывание по видимой последовательности — правило ядра
        // `nextNavIndex` (то же, что у таблицы и списка); шаг страницы —
        // умолчание ядра, границы не заворачиваются.
        const action = keyEvent.key === 'PageUp' ? 'pageUp' : 'pageDown';
        const target = nextNavIndex(
          action,
          currentId === null ? -1 : ids.indexOf(currentId),
          ids.length,
          { emptyTarget: 'direction' },
        );
        if (target < 0) return true;
        currentId = ids[target] ?? currentId;
        render();
        scrollCurrentIntoView();
        notifyCurrent();
        return true;
      }
      case 'ArrowRight': {
        if (currentId === null) return true;
        const item = byId.get(currentId);
        if (item === undefined) return true;
        if (expanded.has(currentId)) {
          const child = treeChildIds(items, currentId)[0];
          if (child !== undefined) {
            currentId = child;
            render();
            scrollCurrentIntoView();
            notifyCurrent();
          }
        } else {
          applyExpand(currentId, true, item);
          render();
        }
        return true;
      }
      case 'ArrowLeft': {
        if (currentId === null) return true;
        const item = byId.get(currentId);
        if (item === undefined) return true;
        if (expanded.has(currentId)) {
          applyExpand(currentId, false, item);
          render();
        } else {
          const parent = item.parentId ?? null;
          if (parent !== null && ids.includes(parent)) {
            currentId = parent;
            render();
            scrollCurrentIntoView();
            notifyCurrent();
          }
        }
        return true;
      }
      case ' ': {
        if (currentId === null) return true;
        const item = byId.get(currentId);
        if (item === undefined) return true;
        if (options.checkbox !== true) return true;
        const row = root.querySelector(`#${cssId(currentId)}`);
        const input = row?.querySelector(`.${TREE_CHECK_CLASS}`) as HTMLInputElement | null;
        if (input !== null && input !== undefined) toggleCheck(item, input, !input.checked);
        return true;
      }
      case 'Enter': {
        if (currentId === null) return true;
        const item = byId.get(currentId);
        if (item !== undefined) options.onActivate?.(item);
        return true;
      }
      default:
        return false;
    }
  };

  const contextId = `ui-tree-${(treeContextSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('tree.copy', handleTreeKey),
      binding('tree.copy.meta', handleTreeKey),
      binding('tree.up', handleTreeKey),
      binding('tree.down', handleTreeKey),
      binding('tree.home', handleTreeKey),
      binding('tree.end', handleTreeKey),
      binding('tree.pageUp', handleTreeKey),
      binding('tree.pageDown', handleTreeKey),
      binding('tree.collapse', handleTreeKey),
      binding('tree.expand', handleTreeKey),
      // Ctrl+↑/↓ — дублирующие сочетания сворачивания/разворачивания узла
      // (стандарт b6b2821d, задача 15236418); ←/→ остаются древовидными.
      binding('tree.collapse.ctrl', handleTreeKey),
      binding('tree.expand.ctrl', handleTreeKey),
      binding('tree.toggle', handleTreeKey),
      // Прежний обработчик активировал строку на Enter НЕЗАВИСИМО от
      // модификаторов — набор выражен привязками (`lib/keymap-chords.ts`).
      binding('tree.activate', handleTreeKey),
      // Insert — стандартная команда добавления элемента дерева (c2abc15f).
      binding('list.add', handleTreeKey),
    ],
  });
  let releaseContext: (() => void) | null = null;
  root.addEventListener('focus', () => {
    releaseContext ??= pushKeyContext(contextId);
  });
  root.addEventListener('blur', () => {
    releaseContext?.();
    releaseContext = null;
  });

  /** Копирует текст текущей строки (см. {@link TreeHandle.copyCurrent}). */
  function copyCurrent(): boolean {
    if (currentId === null || options.copyText === undefined) return false;
    const item = itemsOf().find((candidate) => candidate.id === currentId);
    if (item === undefined) return false;
    const text = options.copyText(item);
    options.onCopy?.(text);
    if (options.clipboard !== undefined) options.clipboard(text);
    else void navigator.clipboard?.writeText(text);
    return true;
  }

  const handle: TreeHandle<T> = {
    root,
    render,
    setItems(items) {
      options.items = items;
      render();
    },
    setFilter(query) {
      filter = query;
      render();
    },
    getFilter() {
      return filter;
    },
    getVisibleIds: visible,
    getCurrentId() {
      return currentId;
    },
    setCurrentId(id) {
      currentId = id;
      render();
      scrollCurrentIntoView();
      notifyCurrent();
    },
    isExpanded(id) {
      return expanded.has(id);
    },
    setExpanded(id, open) {
      applyExpand(id, open, itemsOf().find((item) => item.id === id));
      render();
    },
    revealRow(id) {
      // Правило 7 требования 11ddd910: после записи нового элемента список
      // позиционируется на нём — раскрываем цепочку предков, ставим текущей,
      // прокручиваем.
      for (const ancestor of treeAncestorIds(itemsOf(), id)) expanded.add(ancestor);
      currentId = id;
      render();
      scrollCurrentIntoView();
      notifyCurrent();
    },
    copyCurrent,
    expand(ids) {
      for (const id of ids) expanded.add(id);
      render();
    },
    expandAll() {
      expanded = new Set(collectExpandable());
      render();
    },
    collapseAll(keepExpanded) {
      expanded = new Set(keepExpanded ?? []);
      render();
    },
    handleKey(key: string, modifiers: NavKeyModifiers = {}): boolean {
      // Тот же обработчик, что и у настоящего нажатия; модификаторы передаёт
      // мост поиска — иначе Ctrl+↑/↓ из поля поиска читались бы как обычные
      // стрелки и двигали текущую строку.
      return handleTreeKey({
        key,
        ctrlKey: modifiers.ctrlKey === true,
        metaKey: modifiers.metaKey === true,
        shiftKey: modifiers.shiftKey === true,
        altKey: modifiers.altKey === true,
      } as KeyboardEvent);
    },
  };

  render();
  return handle;
}
