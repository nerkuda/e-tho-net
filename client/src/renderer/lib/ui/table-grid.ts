/**
 * Тонкий адаптер табличного фасада к Vaadin Grid (задача dad2b029,
 * требование 93115633, ADR 03eb2c61).
 *
 * Ваддинг «наши данные/состояние ↔ вендорский элемент» — единственное место,
 * где фасад `./table.ts` касается вендорского Grid. Задача адаптера узкая:
 *  • получить/создать элемент `<vaadin-grid>`;
 *  • отдать ему готовое описание колонок и массив строк;
 *  • подсветить текущую (`activeItem`) и выделенные (`selectedItems`) строки;
 *  • подвести строку к видимой (`scrollToRow` — `scrollIntoView({block:'nearest'})`
 *    для отрисованной строки, иначе `scrollToIndex`);
 *  • перевести DOM-события сетки в индексы строк (`getEventContext`), собрав
 *    двойной клик из счётчика нажатий `click` (см. {@link GridTableAdapter.onRowDblClick});
 *  • попросить фасад пересчитать сортировку (`sort-changed`);
 *  • погасить ВСЕ вендорские остановки Tab внутри shadow DOM сетки: таблица
 *    фасада — строго одна остановка Tab (обёртка `.ui-table`), повторный Tab
 *    уходит из таблицы, а по строкам ходят стрелки фасада (решение заказчика
 *    10.12.2026, задача 9ccc567b; требование 6136196f, ревизия 2).
 *
 * Вся логика (цикл сортировки, порядок строк, навигационная математика, TSV,
 * меню) живёт в `./table.ts` и чистых функциях — поэтому она тестируется без
 * настоящего Grid. Этот модуль НЕ импортирует пакет `@vaadin/grid`: custom
 * element регистрирует `./register.ts` (единственная точка подключения
 * вендора), а здесь элемент создаётся по имени. Благодаря этому `./table.ts`
 * импортируется тестами на DOM-шиме без загрузки lit и вендорских модулей, а
 * сам Grid в тестах замещается стабом, реализующим {@link GridTableAdapter}.
 *
 * Вендорскому отдаются только те задачи, где он силён: виртуализация и
 * отрисовка строк. Сортировку фасад считает сам (см. шапку `./table.ts`),
 * `sort-changed` используется лишь как сигнал «кликнули заголовок».
 */

import { uiButton } from './button.js';

/** Точка вьюпорта для контекстного меню и кликов. */
export interface GridPoint {
  x: number;
  y: number;
}

/** Готовое описание одной колонки для адаптера. */
export interface GridColumnSpec {
  /** Ключ колонки (он же `path` для `sort-changed`). */
  key: string;
  /** Готовый заголовок (локализован вызывающим). */
  header: string;
  /** Ширина CSS (например, `12rem`); не задана — колонка тянется. */
  width?: string;
  /** Выравнивание содержимого ячейки. */
  align?: 'start' | 'center' | 'end';
  /** Сортируемая ли колонка. */
  sortable: boolean;
  /** Текущее направление сортировки этой колонки (`null` — не сортируется). */
  sortDir: 'asc' | 'desc' | null;
  /** Содержимое ячейки — готовый DOM-узел. */
  render: (row: unknown, index: number) => Node;
}

/**
 * Контракт адаптера сетки. Фасад владеет данными и состоянием, адаптер —
 * только отрисовкой строк вендорским элементом и трансляцией событий.
 * Тесты подставляют стаб, реализующий этот интерфейс, и наблюдают вызовы.
 */
export interface GridTableAdapter {
  /** Корневой элемент сетки (монтируется в обёртку фасада). */
  readonly element: HTMLElement;
  /** Заменяет описание колонок (вызывается при смене сортировки/языка). */
  setColumns(columns: readonly GridColumnSpec[]): void;
  /** Заменяет строки (уже в порядке отображения). */
  setItems(rows: readonly unknown[]): void;
  /** Подсвечивает текущую строку (`null` — снять подсветку). */
  setActive(row: unknown | null): void;
  /** Помечает выделенные строки. */
  setSelected(rows: readonly unknown[]): void;
  /** Прокручивает сетку к строке. */
  scrollToRow(row: unknown): void;
  /** Подписка на клик по заголовку сортируемой колонки (ключ колонки). */
  onSortRequest(cb: (key: string) => void): void;
  /** Подписка на клик по строке (индекс в текущем порядке + координаты). */
  onRowClick(cb: (index: number, at: GridPoint) => void): void;
  /**
   * Подписка на двойной клик по строке. Адаптер собирает его из второго
   * `click` (`MouseEvent.detail >= 2`), а не из нативного `dblclick`: строки
   * сетки могут пересобираться между двумя кликами (смена набора данных), узел
   * между нажатиями заменяется, и браузер `dblclick` не присылает — выбор в
   * пикере не подтверждался (ошибка d1a009fa). `detail` ведёт браузер по
   * времени и месту, а не по узлу, поэтому двойной клик доходит всегда.
   */
  onRowDblClick(cb: (index: number) => void): void;
  /** Подписка на контекстное меню строки (индекс + координаты). */
  onRowContextMenu(cb: (index: number, at: GridPoint) => void): void;
  /** Снимает слушатели и удаляет элемент. */
  destroy(): void;
}

/** Минимальная проекция вендорского `<vaadin-grid>` (без импорта типов пакета). */
interface VaadinGridElement extends HTMLElement {
  items: unknown[] | undefined;
  activeItem: unknown;
  selectedItems: unknown[] | undefined;
  /**
   * Генератор `part`-имён ячеек (Vaadin StylingMixin). Фасад помечает им ячейки
   * ТЕКУЩЕЙ строки (`row-current`) — единственная строка с подсветкой
   * (ошибка 4f27f85c: подсветка всех строк).
   */
  cellPartNameGenerator:
    ((column: unknown, model: { item: unknown; index: number }) => string | null) | null;
  clearCache(): void;
  /**
   * Перегенерирует `part`-имена ТОЛЬКО у отрисованных (видимых) ячеек — без
   * сброса кэша данных и пересчёта прокрутки (Vaadin StylingMixin). Лёгкий
   * способ перекрасить подсветку текущей строки при смене `activeItem`
   * (ошибка 85dea121): `clearCache` перезагружал данные и сдвигал список.
   */
  generateCellPartNames(): void;
  scrollToIndex(index: number): void;
  getEventContext(event: Event): { index?: number; item?: unknown } | null;
  /** Карта узлов шаблона по `id` (Polymer-совместимость `PolylitMixin`). */
  $?: Record<string, HTMLElement | undefined>;
  /**
   * Фокусные цели секций вендора (`KeyboardNavigationMixin`): шапка, тело,
   * подвал. Вендор держит `tabindex=0` на одной цели секции и переносит его
   * при виртуализации — адаптер гасит их.
   */
  _headerFocusable?: HTMLElement;
  _itemsFocusable?: HTMLElement;
  _footerFocusable?: HTMLElement;
  /**
   * Вендорский расчёт Tab-стопа фокусной цели секции (приватный метод
   * `KeyboardNavigationMixin`). Адаптер перекрывает его на экземпляре:
   * единственный Tab-стоп таблицы — обёртка фасада.
   */
  _updateGridSectionFocusTarget?: (target?: HTMLElement | null) => void;
}

/** Минимальная проекция колонки Vaadin. */
interface VaadinGridColumnElement extends HTMLElement {
  header: string;
  path: string;
  width: string | null;
  flexGrow: number;
  direction: string | null;
  /** Свой рендер шапки: даёт кнопку в `th` сортируемой колонки (fd6aa128). */
  headerRenderer?: ((root: HTMLElement, column: unknown, model: unknown) => void) | null;
  renderer:
    ((root: HTMLElement, column: unknown, model: { item: unknown; index: number }) => void) | null;
}

/** Подпись направления сортировки для скринридера (ARIA-значение `aria-sort`). */
function ariaSortOf(dir: 'asc' | 'desc' | null): 'ascending' | 'descending' | 'none' {
  if (dir === 'asc') return 'ascending';
  if (dir === 'desc') return 'descending';
  return 'none';
}

/**
 * Ячейка шапки (`th`) для узла рендера. Вендорский Grid отдаёт рендеру
 * `vaadin-grid-cell-content` в СВОЁМ светлом DOM с `slot`-именем; сама `th` —
 * в теневом корне сетки. Находим её по слоту, чтобы объявить `aria-sort` на
 * `columnheader`, а не на кнопке (семантика ARIA).
 */
function headerCellOf(root: HTMLElement): HTMLElement | null {
  const direct = root.closest?.('th') ?? null;
  if (direct !== null) return direct;
  const slot = root.getAttribute?.('slot') ?? '';
  const grid = root.closest?.('vaadin-grid') as
    (HTMLElement & { shadowRoot?: ShadowRoot | null }) | null;
  const shadow = grid?.shadowRoot ?? null;
  if (slot === '' || shadow === null) return null;
  const marker = shadow.querySelector(`slot[name="${slot}"]`);
  return (marker?.closest('th') as HTMLElement | null) ?? null;
}

/**
 * Колонка сетки. Сортируемая колонка получает настоящую кнопку в шапке
 * (требование fc1bf2ce): кнопка полностью рабочая по клику указателем, но
 * `tabindex=-1` — сортировка шапок мышью (решение заказчика 10.12.2026,
 * задача 9ccc567b): таблица остаётся строго одной остановкой Tab, клавиатурный
 * путь к сортировке не вводится (ревизия требования fc1bf2ce от 10.12.2026).
 * Своего обработчика клавиатуры нет — клик уходит в фасад через
 * {@link vaadinGridAdapter.onSortRequest}.
 */
function buildColumn(spec: GridColumnSpec, onSort: (key: string) => void): VaadinGridColumnElement {
  const column = document.createElement('vaadin-grid-column') as unknown as VaadinGridColumnElement;
  column.path = spec.key;
  if (spec.width !== undefined) {
    column.width = spec.width;
    column.flexGrow = 0;
  }
  column.headerRenderer = (root: HTMLElement): void => {
    root.textContent = '';
    if (!spec.sortable) {
      root.textContent = spec.header;
      return;
    }
    // Кнопка — эталонный член дизайн-системы (ghost): фокус, Enter/Space и
    // рамка — существующие состояния lib/ui, своих обработчиков нет. Вне Tab:
    // сортировка шапки — указателем, таблица — одна остановка Tab.
    const button = uiButton({
      label: spec.header,
      role: 'ghost',
      size: 's',
      title: spec.header,
      class: 'ui-table-sort',
      onClick: () => onSort(spec.key),
    });
    button.dataset['sortKey'] = spec.key;
    button.tabIndex = -1;
    const sortAttr = ariaSortOf(spec.sortDir);
    button.dataset['sortDir'] = spec.sortDir ?? '';
    // Текущее направление объявляем на ячейке шапки (role=columnheader), если
    // до неё можно дотянуться; иначе — на самой кнопке.
    const cell = headerCellOf(root);
    (cell ?? button).setAttribute('aria-sort', sortAttr);
    root.append(button);
  };
  column.renderer = (root, _column, model): void => {
    root.textContent = '';
    root.append(spec.render(model.item, model.index));
    if (spec.align !== undefined) root.style.textAlign = spec.align;
  };
  return column;
}

/**
 * Адаптер поверх настоящего Vaadin Grid. Компонент создаётся по имени
 * (`document.createElement('vaadin-grid')`): пакет подключает `./register.ts`,
 * поэтому до регистрации элемент останется «неапгрейженным» — но фасад
 * создаётся после `import './register.js'` (см. `lib/ui/index.ts`).
 */
export function vaadinGridAdapter(): GridTableAdapter {
  const grid = document.createElement('vaadin-grid') as unknown as VaadinGridElement;
  grid.className = 'ui-table-grid';

  /**
   * Текущая строка (для `cellPartNameGenerator`). Подсветка — НЕ глобальным
   * токеном `--vaadin-grid-row-highlight-background-color` (он красил бы все
   * строки), а `part`-именем `row-current` только у ячеек текущей строки
   * (ошибка 4f27f85c). Смена активной строки перегенерирует части видимых
   * ячеек через {@link VaadinGridElement.generateCellPartNames} — лёгкий путь
   * без `clearCache`: тот перезагружал данные и сдвигал прокрутку, из-за чего
   * клик по строке «подбрасывал» её вверх (ошибка 85dea121).
   */
  let activeRow: unknown = null;
  grid.cellPartNameGenerator = (_column, model): string | null =>
    activeRow !== null && model.item === activeRow ? 'row-current' : null;

  let sortCb: ((key: string) => void) | null = null;
  let clickCb: ((index: number, at: GridPoint) => void) | null = null;
  let dblCb: ((index: number) => void) | null = null;
  let ctxCb: ((index: number, at: GridPoint) => void) | null = null;

  const indexOfEvent = (event: Event): number | null => {
    const context = grid.getEventContext(event);
    return typeof context?.index === 'number' ? context.index : null;
  };

  /**
   * Готова ли теневая разметка сетки (контейнер строк `#items`). До первого
   * рендера `this.$` у элемента ещё нет, и `generateCellPartNames` бросил бы
   * ошибку; видимых ячеек в этот момент тоже нет — подсветка проставится при
   * первой отрисовке строк (`cellPartNameGenerator`).
   */
  const cellPartsReady = (): boolean => {
    const root = grid.shadowRoot;
    if (root === null || root === undefined) return false;
    return root.getElementById('items') !== null;
  };

  /**
   * Отрисованная строка виртуального скролла по индексу (тень грида). Нужна,
   * чтобы «подвести к видимой» минимально — `scrollIntoView({block:'nearest'})`
   * вместо `scrollToIndex`, который ставит строку в начало (прыжок вверх,
   * ошибка 85dea121). Строки вне окна виртуализации в DOM нет — тогда обычный
   * `scrollToIndex`.
   */
  const renderedRowAt = (index: number): HTMLElement | null => {
    const root = grid.shadowRoot;
    if (root === null || root === undefined) return null;
    for (const row of root.querySelectorAll<HTMLElement>('tr')) {
      if ((row as HTMLElement & { index?: number }).index === index) return row;
    }
    return null;
  };

  grid.addEventListener('sort-changed', (event: Event) => {
    // `detail.path` — ключ колонки (мы задаём его в `buildColumn`); фолбэк —
    // сам элемент колонки, если деталь не пришла.
    const detail = (event as CustomEvent<{ path?: string }>).detail;
    const target = event.target as VaadinGridColumnElement | null;
    const key = detail?.path ?? target?.path;
    if (typeof key === 'string' && key !== '') sortCb?.(key);
  });
  grid.addEventListener('click', (event: MouseEvent) => {
    const index = indexOfEvent(event);
    if (index === null) return;
    clickCb?.(index, { x: event.clientX, y: event.clientY });
    // Двойной клик распознаём по счётчику нажатий (`MouseEvent.detail`), а не
    // нативным `dblclick`: строки сетки пересобираются при смене набора данных,
    // узел строки между двумя кликами может замениться, и браузер `dblclick` не
    // присылает — выбор в пикере не подтверждался (ошибка d1a009fa). `detail`
    // ведёт браузер по времени и месту, а не по узлу, поэтому двойной клик
    // доходит всегда.
    if (event.detail >= 2) dblCb?.(index);
  });
  grid.addEventListener('contextmenu', (event: MouseEvent) => {
    const index = indexOfEvent(event);
    if (index === null) return;
    event.preventDefault();
    ctxCb?.(index, { x: event.clientX, y: event.clientY });
  });

  /**
   * Узел шаблона сетки по `id` (карта `$` вендора, фолбэк — поиск в shadow
   * root). Нужен для статических узлов `#table`/`#focusexit`/
   * `#emptystatecell`, которые вендор объявляет с `tabindex=0`.
   */
  const vendorTemplateNode = (id: string): HTMLElement | null => {
    const fromMap = grid.$?.[id];
    if (fromMap !== undefined) return fromMap;
    const root = grid.shadowRoot as
      | (ShadowRoot & { getElementById?: (id: string) => HTMLElement | null })
      | null
      | undefined;
    return root?.getElementById?.(id) ?? null;
  };

  /**
   * Гасит ВСЕ вендорские остановки Tab внутри shadow DOM сетки (решение
   * заказчика 10.12.2026, задача 9ccc567b; требование 6136196f, ревизия 2):
   * таблица — строго одна остановка Tab (обёртка `.ui-table`), повторный Tab
   * уходит из таблицы; навигация по строкам и ячейкам — стрелками и
   * PgUp/PgDown в контексте обёртки. Вендор объявляет `tabindex=0` на
   * `#table`, `#focusexit`, ячейке пустого состояния и на фокусной цели
   * секции (`_updateGridSectionFocusTarget` переносит его при виртуализации).
   * Вызывается после каждой пересборки колонок/строк и при скролле: строки
   * виртуализированы, фокусная цель секции к этому моменту может быть новой.
   */
  const suppressVendorTabStops = (): void => {
    for (const id of ['table', 'focusexit', 'emptystatecell']) {
      const node = vendorTemplateNode(id);
      if (node !== null) node.tabIndex = -1;
    }
    for (const target of [grid._headerFocusable, grid._itemsFocusable, grid._footerFocusable]) {
      if (target !== undefined && target !== null) target.tabIndex = -1;
    }
  };

  // Перекрываем вендорский расчёт Tab-стопа фокусной цели секции: вендор
  // ставит `tabindex=0` и переносит его при виртуализации (observer
  // `_focusableChanged` → `_updateGridSectionFocusTarget`). Любая цель секции
  // остаётся вне Tab — единственный стоп таблицы держит обёртка фасада.
  // Внутренности Vaadin 25.3.0 приватны; сторож
  // `guard-table-grid-vendor-tabstops` держит маркеры гашения при апгрейде.
  grid._updateGridSectionFocusTarget = (target?: HTMLElement | null): void => {
    if (target !== undefined && target !== null) target.tabIndex = -1;
  };

  // Статические узлы шаблона появляются с первым рендером (сетка монтируется
  // после создания адаптера) — гасим сразу, как только рендер готов.
  const updateComplete = (grid as { updateComplete?: Promise<unknown> }).updateComplete;
  if (updateComplete !== undefined && typeof updateComplete.then === 'function') {
    void updateComplete.then(suppressVendorTabStops);
  }

  return {
    element: grid,
    setColumns(columns: readonly GridColumnSpec[]): void {
      // Сортировку считает фасад: кнопка шапки просит её тем же путём, что
      // прежний клик по заголовку (sort-changed).
      const root = grid.getRootNode?.() as Document | ShadowRoot | undefined;
      const active = root?.activeElement as HTMLElement | null | undefined;
      const wasOnSortButton = (active?.dataset?.['sortKey'] ?? '') !== '';
      grid.replaceChildren(...columns.map((column) => buildColumn(column, (key) => sortCb?.(key))));
      suppressVendorTabStops();
      // Кнопки сортировки вне Tab (сортировка шапок — мышью): если фокус всё
      // же оказался на пересозданной кнопке (программная активация), возвращаем
      // его обёртке — Tab продолжит путь после таблицы, а не с начала страницы.
      if (wasOnSortButton) {
        const table = grid.closest?.('.ui-table') as HTMLElement | null;
        (table ?? grid).focus?.();
      }
    },
    setItems(rows: readonly unknown[]): void {
      grid.items = [...rows];
      grid.clearCache();
      // Виртуализация могла заменить фокусную цель секции — гасим её стоп.
      suppressVendorTabStops();
    },
    setActive(row: unknown | null): void {
      activeRow = row;
      grid.activeItem = row;
      // Перерисовать часть-имена видимых ячеек под новую текущую строку.
      // Именно `generateCellPartNames`, а не `clearCache`: сброс кэша данных
      // пересчитывал прокрутку и сдвигал список (ошибка 85dea121).
      if (cellPartsReady()) grid.generateCellPartNames();
      suppressVendorTabStops();
    },
    setSelected(rows: readonly unknown[]): void {
      grid.selectedItems = [...rows];
    },
    scrollToRow(row: unknown): void {
      const index = (grid.items ?? []).indexOf(row);
      if (index < 0) return;
      // Подсветка строки не должна двигать видимую часть: строку уже в окне
      // подводим минимально (nearest), вне окна — обычным scrollToIndex
      // (ошибка 85dea121).
      const rendered = renderedRowAt(index);
      if (rendered !== null && typeof rendered.scrollIntoView === 'function') {
        rendered.scrollIntoView({ block: 'nearest' });
      } else {
        grid.scrollToIndex(index);
      }
      // Скролл перерисовывает окно виртуализации — фокусная цель секции могла
      // смениться; её Tab-стоп гасим снова (правило одной остановки).
      suppressVendorTabStops();
    },
    onSortRequest(cb): void {
      sortCb = cb;
    },
    onRowClick(cb): void {
      clickCb = cb;
    },
    onRowDblClick(cb): void {
      dblCb = cb;
    },
    onRowContextMenu(cb): void {
      ctxCb = cb;
    },
    destroy(): void {
      grid.remove();
    },
  };
}

/** Тестовый шов: сборка колонки без вендорской сетки (требование fc1bf2ce). */
export const tableGridInternals = { buildColumn, ariaSortOf };
