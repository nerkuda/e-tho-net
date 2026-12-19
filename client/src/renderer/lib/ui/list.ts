/**
 * Общий компонент списка `lib/ui` — клавиатурная навигация обоих списковых
 * представлений клиента (ADR «Списки и таблицы: два компонента над общим ядром
 * навигации» fadf99e0, требование 93115633, задача 7893e429).
 *
 * **Роль.** Список — строка = элемент целиком, допускается группировка (полки,
 * дни). Компонент обслуживает оба нынешних списка клиента — ленту «Дневника»
 * (`screens/chronicle/feed-nav.ts`) и библиотеку «Публикаций»
 * (`screens/publications/library-nav.ts`) — и любой будущий: он не знает ни
 * разметки, ни источников данных. Разметку caller рисует сам инкрементально
 * (`reconcileKeyed`, `keyed-list.ts`) — это и есть keyed-строки; компонент
 * навешивает на неё ПОСЛЕДОВАТЕЛЬНОСТЬ и КЛАВИАТУРУ.
 *
 * **Ядро — `nav-core.ts`.** Все правила (какие клавиши, границы, Home/End,
 * PgUp/PgDn, переход по колонкам ←/→, сворачивание/разворачивание группы
 * Ctrl+↑/↓, активация, отсечка полей ввода) живут в ядре;
 * компонент связывает их с DOM. Свой обработчик стрелок в экране развёрнутого
 * списка не нужен и запрещён сторожем (`guard-list-nav`).
 *
 * **Вложенный контрол строки — сам себе Enter.** Если событие пришло с
 * интерактивного узла внутри строки (кнопка, ссылка, поле, раскрывашка), строка
 * не активируется и событие не гасится: Enter/Space получает сам контрол
 * (паттерн `nested-control.ts` — общий с облачком мысли и раскрывашками,
 * требование 0d64d860). Навигационные клавиши при фокусе на контроле по-прежнему
 * двигают список.
 *
 * **Адаптер представления** отдаёт компоненту: видимую последовательность
 * сущностей ({@link ListNavAdapter.entries}), их стабильный ключ
 * ({@link ListNavAdapter.tokenOf}, переживает перерисовку), узел и применение
 * выделения; по желанию — прокрутку/фокус и реакции на сворачивание/активацию.
 * Сущность описывается opaque-типом `E`: ядру важен только её ключ.
 *
 * **Устойчивость.** Текущая сущность хранится значением-plus-ключом: после
 * перерисовки {@link ListNavHandle.refresh} ищет её по ключу в новом видимом
 * списке, переприменяет выделение и возвращает фокус, если навигация была
 * активна и пользователь не правит текст. Пропавшая/скрытая сущность снимает
 * выделение (адаптер узнаёт об этом через {@link ListNavAdapter.onSelectionChange}).
 *
 * **Режим полей «Дневника» — расширение ядра.** Клавиши, которых нет в карте
 * ядра (Tab, Escape), представление обрабатывает через
 * {@link ListNavAdapter.onKey}, вызываемый ДО базовых правил: так лента шагает
 * по полям записи и выходит из правки, не заводя второго контроллера.
 *
 * **Roving-режим — расширение адаптера.** Задан {@link ListNavAdapter.targetOf}
 * — контейнер становится ОДНОЙ остановкой Tab (требование 6136196f): у текущей
 * строки её узел `tabindex=0`, у остальных `-1`, прочие фокусируемые узлы строк
 * выведены из Tab-обхода, DOM-фокус следует за кареткой. Без каретки Tab-стопом
 * служит узел ПЕРВОЙ строки (не корень): Tab входит в список на строку; у
 * пустого списка стопов нет — Tab его пропускает. Tab/Shift+Tab из roving-списка
 * всегда уводят фокус наружу и гасят навигацию: перерисовка после blur-коммита
 * редактора не возвращает фокус в список. Пробел на строке активирует её так же,
 * как Enter (запись реестра `list.activate.space`, ADR 53c47ec6); не-roving-списки
 * пробел не получают. Без `targetOf` список ведёт только выделение и фокус не
 * переносит (прежнее поведение).
 *
 * **Пространственный (2D) режим — расширение ядра.** Для сеточных представлений
 * (полки «книжками», задача 432ab7ba п.2) адаптер включает
 * {@link ListNavAdapter.useSpatialNav} и отдаёт прямоугольники сущностей
 * ({@link ListNavAdapter.boxOf}); стрелки ходят по геометрии строк/столбцов
 * (выбор цели — чистое ядро `nav-core.ts::pickSpatialTarget`), Home/End —
 * границы текущей группы, Ctrl+Home/End — первой/последней. Без этого режима
 * поведение не меняется. **←/→ — соседи по колонке** (решение пользователя
 * 2026-10-25, стандарт b6b2821d): работают только в 2D-режиме; нет соседа —
 * клавиша не перехватывается. Свёрнутость узла/группы — `Ctrl+↑`/`Ctrl+↓`
 * ({@link ListNavAdapter.onCollapse}), в том числе в последовательном режиме.
 */

import { binding, defineKeyContext, pushKeyContext, undefineKeyContext } from '../keymap.js';
import {
  isEditingTarget as coreIsEditingTarget,
  listTargetIndex,
  nextNavIndex,
  pickSpatialTarget,
  resolveNavAction,
  type NavAction,
  type NavBox,
  type NavKeyModifiers,
} from './nav-core.js';
import { isFromNestedControl } from './nested-control.js';
import { registerNavActivation, unregisterNavActivation } from './nav-activation.js';
import { tabStopOutside } from './tab-order.js';

/** Счётчик списков: у каждого свой контекст сочетаний (замыкание навигации). */
let listContextSeq = 0;

/**
 * Всплывающее событие «содержимое строки пересобрано»: вложенный компонент,
 * который перерисовывает DOM внутри строки roving-списка, объявляет его на
 * своём корне — список переприменяет Tab-стопы без явного
 * {@link ListNavHandle.refresh}. Нужно там, где строка переживает пересборку,
 * а её содержимое — нет: редактор значения-связи после асинхронного резолва
 * подписей целей заменяет поле целиком (`buildLinkValueEditor.render`), новые
 * контролы получают `tabIndex` по умолчанию `0`, и строка превращается в
 * несколько остановок Tab (блокер верификации круга 2 задачи 9ccc567b).
 * Контракт: событие на корне вложенного компонента с `bubbles: true`; список
 * сам решает, что переприменить. Без roving-режима событие не слушается.
 */
export const LIST_CONTENT_CHANGED_EVENT = 'etn:list-content-changed';

/**
 * Объявляет контейнеру-списку, что содержимое строки пересобрано (см.
 * {@link LIST_CONTENT_CHANGED_EVENT}). Зовёт вложенный компонент, заменивший
 * DOM внутри строки, — список переприменяет Tab-стопы. Диспатч живёт здесь, у
 * потребителя контракта, а не у каждого производителя: события документа
 * собираются в модулях `lib/` (ср. `property-values-refresh.ts`). Узел без
 * `dispatchEvent` (заглушка в юнит-тесте) — no-op.
 */
export function notifyListContentChanged(node: HTMLElement): void {
  if (typeof CustomEvent !== 'function') return;
  node.dispatchEvent?.(new CustomEvent(LIST_CONTENT_CHANGED_EVENT, { bubbles: true }));
}

/** Loose view of `KeyboardEvent` fields used by the controller (test-friendly). */
export interface ListNavKeyEvent {
  key?: string;
  shiftKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  target?: unknown | null;
  preventDefault?: () => void;
  stopPropagation?: () => void;
}

/** Loose view of a click event (real DOM and DOM shim). */
export interface ListNavClickEvent {
  target?: unknown | null;
}

/** Адаптер представления: что ядро видит и чем управляет. */
export interface ListNavAdapter<E> {
  /** Видимая последовательность сущностей в порядке ↑/↓ (свёрнутые группы исключены). */
  entries(): readonly E[];
  /** Стабильный ключ сущности — переживает перерисовку (составной: группа+ключ). */
  tokenOf(entry: E): string;
  /** DOM-узел сущности (для прокрутки/фокуса); `null`, если узел сейчас не в DOM. */
  elementOf(entry: E): HTMLElement | null;
  /**
   * Стоп строки (roving, требование 6136196f): узел, получающий `tabindex=0`,
   * когда строка текущая, и узел, на который входит Tab без каретки. Задан —
   * контейнер становится одной остановкой Tab: у остальных строк и их
   * фокусируемых потомков `-1`, DOM-фокус следует за кареткой. Без него список
   * ведёт только выделение.
   */
  targetOf?(entry: E): HTMLElement | null;
  /** Перерисовать выделение под текущую сущность (снять прежнее, подсветить новую). */
  applyHighlight(entry: E | null): void;
  /**
   * Текущая сущность изменилась (перемещение, клик, сброс после перерисовки).
   * Адаптер синхронизирует свои производные состояния (напр. курсор полей).
   */
  onSelectionChange?(entry: E | null): void;
  /** Подвести узел к видимой области; по умолчанию — `scrollIntoView({block:'nearest'})`. */
  reveal?(entry: E, el: HTMLElement | null): void;
  /** Дать фокус узлу (по умолчанию — сам узел, если фокусируем, иначе корень). */
  focus?(entry: E, el: HTMLElement | null): void;
  /** Отсечка полей ввода (по умолчанию — {@link coreIsEditingTarget}). */
  isEditingTarget?(target: unknown | null): boolean;
  /** Ctrl+↑/↓: свернуть (`collapsed: true`) или развернуть текущий узел/группу.
   *  `false` — сущность не сворачивается (лист): событие не перехватывается. */
  onCollapse?(entry: E, collapsed: boolean): boolean;
  /** Enter — активация текущей сущности. */
  onActivate?(entry: E): void;
  /**
   * Shift+F10/клавиша ContextMenu — контекст-меню ТЕКУЩЕЙ сущности
   * (требование 07ab244c). Поверхность только отдаёт вызов своего меню; клавишу
   * ловит ядро списка, своего обработчика в экране нет. `false` — у сущности
   * меню нет, клавиша не перехватывается.
   */
  onMenu?(entry: E): boolean;
  /**
   * Insert — стандартная команда добавления элемента списка (решение заказчика
   * 2026-12-06, задача c2abc15f). Хук не задан — клавиша поглощается списком,
   * чтобы событие не проваливалось в команду панели за ним. В поле ввода
   * клавиша платформе (нативная правка/вставка `Shift+Insert` не ломается).
   */
  onAdd?(): void;
  /**
   * Расширение ядра: обработка клавиши ДО базовых правил (режим полей ленты).
   * Вернула `true` — клавиша обработана, базовые правила не применяются.
   */
  onKey?(key: string, event: ListNavKeyEvent): boolean;
  /**
   * Навигационная клавиша (↑/↓, Home/End, PgUp/PgDn, активация, свёртка)
   * ОБРАБОТАНА списком. Адаптер может перевести фокус в своё поле ввода: после
   * клика/`Tab` фокус бывает на кнопке строки или заголовке группы, а набор
   * запроса и клавиатурный маршрут продолжаются в поле (решение заказчика
   * 2026-11-28, редактор сочетаний `5d756190`). Не задано — поведение прежнее.
   */
  onNavKey?(): void;
  /** Клик внутри корня; адаптер сам решает, что сделать текущим. */
  onClick?(target: HTMLElement): void;
  /** Клик вне корня (навигация гаснет — перерисовка не тянет фокус назад). */
  onOutsideClick?(): void;
  /**
   * Включена ли ПРОСТРАНСТВЕННАЯ (2D) навигация стрелками. Для сеточных
   * представлений (полки «книжками»): ←/→/↑/↓ перемещают по геометрии
   * (столбцами/строками, как на карте), Home/End — границы текущей группы,
   * Ctrl+Home/End — границы первой/последней группы. Без неё — обычный
   * последовательный ход ↑/↓, а ←/→ соседей не имеют (одна колонка) и не
   * перехватываются. Требует {@link ListNavAdapter.boxOf}.
   */
  useSpatialNav?(): boolean;
  /** Прямоугольник сущности в координатах окна — вход 2D-навигации. */
  boxOf?(entry: E): NavBox | null;
  /** Сущность — заголовок группы (граница группы для Home/End и стрелок). */
  isGroupHead?(entry: E): boolean;
  /** Ключ группы сущности (полка) — для Home/End «границы группы». */
  groupOf?(entry: E): string | null;
}

/** Настройки компонента списка. */
export interface ListNavOptions<E> {
  /** Смена текущей сущности (для вызывающего, если нужно). */
  onCurrentChange?(entry: E | null): void;
}

/** Настройки установки текущей сущности вне клавиатурного хода. */
export interface ListNavSetOptions {
  /**
   * Взвести навигацию (`navActive = true`) БЕЗ немедленного фокуса: тогда
   * ближайший {@link ListNavHandle.refresh} вернёт фокус (лечение регрессии
   * фокуса после перехода к записи, которой ещё нет в DOM, — ошибка ab78e7b5).
   */
  activate?: boolean;
  /** Подвести узел к видимой области (если он уже в DOM). */
  reveal?: boolean;
  /** Сразу дать фокус узлу (иначе фокус вернёт `refresh`, если навигация взведена). */
  focus?: boolean;
}

/** Публичный дескриптор навигации списка. */
export interface ListNavHandle<E> {
  /** Переприменить выделение/фокус после перерисовки списков. */
  refresh(): void;
  /** Вернуть фокус в навигацию. */
  focusNavigation(): void;
  /** Текущая сущность или `null`. */
  current(): E | null;
  /** Сделать сущность текущей (без прокрутки; узел может быть ещё не в DOM). */
  setCurrent(entry: E | null, options?: ListNavSetOptions): void;
  /** Ключ текущей сущности или `null`. */
  token(): string | null;
  /**
   * Обработать клавишу штатным обработчиком списка — тем же, что получает
   * нажатия при фокусе на списке (правила `nav-core`, Enter-активация).
   * Нужен мостам от полей поиска (`./search-nav.ts`): клавиатура остаётся
   * общей, второго разбора клавиш не появляется. `modifiers` передаются мостом:
   * по ним ядро отличает `Ctrl+↑/↓` (свёрнутость) от обычных стрелок.
   * `true` — клавиша обработана.
   */
  handleKey(key: string, modifiers?: NavKeyModifiers): boolean;
  /** Снять слушатели (размонтирование вида). */
  destroy(): void;
}

/** Может ли узел принять программный фокус (иначе фокус ставится на корень). */
function canReceiveFocus(el: HTMLElement): boolean {
  const tag = (el.tagName ?? '').toLowerCase();
  if (
    tag === 'input' ||
    tag === 'textarea' ||
    tag === 'select' ||
    tag === 'button' ||
    tag === 'a'
  ) {
    return true;
  }
  const tabIndex = el.tabIndex;
  return typeof tabIndex === 'number' && tabIndex >= 0;
}

/**
 * Подключить навигацию списка к корню. `root` — общий контейнер вида
 * (`.chron-feed-wrap`, `.publications` и т. п.).
 */
export function createListNav<E>(
  root: HTMLElement,
  adapter: ListNavAdapter<E>,
  options: ListNavOptions<E> = {},
): ListNavHandle<E> {
  let current: E | null = null;
  /**
   * Навигация «активна»: пользователь уже ходил стрелками либо кликал по
   * списку и не уводил фокус наружу. Нужна, чтобы после перерисовки вернуть
   * фокус, но не украсть его у правки текста или другой панели.
   */
  let navActive = false;
  const ownerDocument = (globalThis as { document?: Document }).document;
  const isEditing = adapter.isEditingTarget ?? coreIsEditingTarget;

  const list = (): readonly E[] => adapter.entries();

  /** Контейнер ведёт Tab-стопы строк (roving) — адаптер задал `targetOf`. */
  const roving = (): boolean => adapter.targetOf !== undefined;

  /** Tab-стоп сущности; `null` — у сущности своего стопа нет. */
  const targetOf = (entry: E | null): HTMLElement | null =>
    entry === null ? null : (adapter.targetOf?.(entry) ?? null);

  /**
   * Согласовать Tab-обход roving-контейнера с кареткой: у текущей строки её
   * узел `tabindex=0`, у остальных строк и их фокусируемых потомков `-1`. Без
   * каретки остановкой служит Tab-стоп ПЕРВОЙ строки (требование 6136196f,
   * работа 0d842b67): Tab входит в список на строку, а не на корень; у пустого
   * списка стопов нет — Tab его пропускает. Корень в roving-режиме всегда вне
   * Tab-обхода.
   */
  const syncRovingTabStops = (): void => {
    if (!roving()) return;
    const entries = list();
    const targets = new Set(
      entries
        .map((entry) => targetOf(entry))
        .filter((node): node is HTMLElement => node !== null),
    );
    const currentTarget = targetOf(current);
    // Без каретки Tab-стоп — первая строка, у которой стоп объявлен.
    const fallbackTarget =
      currentTarget === null
        ? (entries.map((entry) => targetOf(entry)).find((node) => node !== null) ?? null)
        : null;
    const tabStop = currentTarget ?? fallbackTarget;
    for (const node of targets) node.tabIndex = node === tabStop ? 0 : -1;
    // Внутри строки — только её Tab-стоп: поля и кнопки значений достижимы
    // Enter/F2, тело таблицы остаётся одной остановкой.
    for (const entry of entries) {
      const row = adapter.elementOf(entry);
      if (row === null) continue;
      const focusables = row.querySelectorAll<HTMLElement>(
        'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]',
      );
      for (const node of Array.from(focusables)) {
        if (!targets.has(node)) node.tabIndex = -1;
      }
    }
    root.tabIndex = -1;
  };

  const indexOf = (entries: readonly E[], entry: E | null): number => {
    if (entry === null) return -1;
    const token = adapter.tokenOf(entry);
    return entries.findIndex((candidate) => adapter.tokenOf(candidate) === token);
  };

  /** Фокус на сущности (по умолчанию — её Tab-стоп roving, узел или корень). */
  const focusEntry = (entry: E | null, el: HTMLElement | null): void => {
    if (adapter.focus !== undefined) {
      adapter.focus(entry as E, el);
      return;
    }
    const target = roving() ? targetOf(entry) : null;
    if (target !== null && canReceiveFocus(target)) target.focus?.();
    else if (el !== null && canReceiveFocus(el)) el.focus?.();
    else root.focus?.();
  };

  const revealEntry = (entry: E, el: HTMLElement | null): void => {
    if (adapter.reveal !== undefined) adapter.reveal(entry, el);
    else el?.scrollIntoView?.({ block: 'nearest' });
  };

  const setCurrent = (entry: E | null, opts: ListNavSetOptions = {}): void => {
    current = entry;
    if (opts.activate === true) navActive = true;
    adapter.onSelectionChange?.(entry);
    adapter.applyHighlight(entry);
    syncRovingTabStops();
    if (entry !== null && (opts.reveal === true || opts.focus === true)) {
      const el = adapter.elementOf(entry);
      if (opts.reveal === true) revealEntry(entry, el);
      if (opts.focus === true) focusEntry(entry, el);
    }
    options.onCurrentChange?.(entry);
  };

  /** Опции клавиатурного перемещения: roving-контейнер ведёт фокус за кареткой. */
  const moveOptions = (): ListNavSetOptions =>
    roving() ? { reveal: true, focus: true } : { reveal: true };

  /**
   * Enter/Space пришёл из вложенного контрола строки? Объявленный стоп
   * текущей строки (`targetOf`) — это САМА строка, а не вложенный контрол:
   * Enter на ячейке имени активирует строку (иначе переход в правку значения
   * не работал бы с клавиатуры). Кнопки и поля внутри строки остаются себе.
   * Правило живёт в roving-режиме: ячейка с объявленным стопом иначе попадала
   * бы под правило вложенного контрола — Enter не активировал строку (ошибка
   * e13a6c24, регресс 0854ecb1).
   */
  const isNestedRowControl = (target: EventTarget | null): boolean => {
    const element = target as Element | null;
    const rowTarget = targetOf(current);
    if (element !== null && rowTarget !== null && element === rowTarget) return false;
    return isFromNestedControl(root, target);
  };

  const focusNav = (): void => {
    navActive = true;
    const el = current === null ? null : adapter.elementOf(current);
    focusEntry(current, el);
  };

  /** Переместить выделение на `delta` видимых сущностей (границы — без движения). */
  const move = (delta: number): void => {
    const entries = list();
    if (entries.length === 0) {
      setCurrent(null);
      return;
    }
    const target = listTargetIndex(indexOf(entries, current), entries.length, delta);
    if (target < 0) return;
    setCurrent(entries[target] as E, moveOptions());
  };

  /**
   * Границы и перелистывание: Home/End — первая/последняя видимая сущность,
   * PgUp/PgDn — на страницу (расчёт цели — в ядре `nextNavIndex`; шаг страницы
   * тот же, что у таблицы, — умолчание ядра).
   */
  const moveByAction = (action: 'home' | 'end' | 'pageUp' | 'pageDown'): void => {
    const entries = list();
    const target = nextNavIndex(action, indexOf(entries, current), entries.length, {
      emptyTarget: 'direction',
    });
    if (target < 0) {
      setCurrent(null);
      return;
    }
    setCurrent(entries[target] as E, moveOptions());
  };

  /** Пространственный режим включён и адаптер умеет отдавать прямоугольники. */
  const spatial = (): boolean => adapter.boxOf !== undefined && adapter.useSpatialNav?.() === true;

  /** Прямоугольник сущности (null — сущность не видна / нет геометрии). */
  const boxOfEntry = (entry: E): NavBox | null => adapter.boxOf?.(entry) ?? null;

  /**
   * Пространственный шаг: из текущей сущности — ближайшая в направлении
   * `(dx, dy)` по геометрии (выбор — в ядре `pickSpatialTarget`). Без текущей
   * сущности: «вперёд» (вниз/вправо) — первая сущность, «назад» — последняя.
   *
   * Боковое смещение считается ПО ПЕРЕКРЫТИЮ интервалов (`lateral: 'overlap'`,
   * задача e80da89f п.1): заголовок группы во всю ширину не штрафуется боком за
   * колонку, поэтому вертикальный маршрут получается сам —
   * «заголовок → ряд 1 → … → ряд N → заголовок следующей группы»; ↑ с верхнего
   * ряда естественно ведёт на заголовок СВОЕЙ группы.
   *
   * Единственный негеометрический переход — ↑ С ЗАГОЛОВКА: он ведёт к заголовку
   * ПРЕДЫДУЩЕЙ группы (требование e80da89f п.1: заголовки — «столбец» границ
   * групп, и с заголовка вверх ожидается предыдущий заголовок, а не последний
   * ряд предыдущей группы). Вниз с заголовка геометрия сама даёт первую книжку
   * своей группы.
   *
   * ←/→ — шаг ТОЛЬКО в своём ряду (`sameRowOnly`): цель обязана пересекаться с
   * текущей по вертикали, иначе с карточки неполного последнего ряда шаг вправо
   * находил бы «соседа» в предыдущем ряду и прыгал через ряд. У крайней колонки
   * и у неполного ряда соседа справа/слева нет — `false` (решение пользователя
   * 2026-10-25: «нет соседа — не перехватывать»).
   *
   * `false` — цели в направлении нет: событие обязано остаться
   * необработанным.
   */
  const moveSpatial = (dx: -1 | 0 | 1, dy: -1 | 0 | 1): boolean => {
    const entries = list();
    if (entries.length === 0) {
      setCurrent(null);
      return false;
    }
    if (current === null) {
      // ←/→ без выделения соседа не имеют (не с чем сравнивать) — не наше.
      if (dy === 0) return false;
      const first = entries[0] as E;
      setCurrent(dy > 0 ? first : (entries[entries.length - 1] as E), moveOptions());
      return true;
    }
    const isHead = (entry: E): boolean => adapter.isGroupHead?.(entry) === true;
    if (dy < 0 && isHead(current)) {
      const prevHead = previousGroupHead(current);
      if (prevHead !== null) {
        setCurrent(prevHead, moveOptions());
        return true;
      }
    }
    const currentBox = boxOfEntry(current);
    if (currentBox === null) return false;
    const boxes = entries
      .map((entry) => ({ entry, box: boxOfEntry(entry) }))
      .filter((item): item is { entry: E; box: NavBox } => item.box !== null);
    const next = pickSpatialTarget(
      boxes.map((item) => ({ ...item.box, entry: item.entry })),
      currentBox,
      dx,
      dy,
      (item) => adapter.tokenOf(item.entry),
      adapter.tokenOf(current),
      { lateral: 'overlap', sameRowOnly: true },
    );
    if (next === null) return false;
    setCurrent(next.entry, moveOptions());
    return true;
  };

  /**
   * Заголовок ПРЕДЫДУЩЕЙ группы (в порядке видимых групп) — цель ↑ с заголовка.
   * `null` у первой группы (выше заголовков нет).
   */
  const previousGroupHead = (head: E): E | null => {
    const groupOf = (entry: E): string | null => adapter.groupOf?.(entry) ?? null;
    const isHead = (entry: E): boolean => adapter.isGroupHead?.(entry) === true;
    const currentGroup = groupOf(head);
    if (currentGroup === null) return null;
    const groups: string[] = [];
    const all = list();
    for (const entry of all) {
      const key = groupOf(entry);
      if (key !== null && !groups.includes(key)) groups.push(key);
    }
    const index = groups.indexOf(currentGroup);
    if (index <= 0) return null;
    const previous = groups[index - 1]!;
    return all.find((entry) => isHead(entry) && groupOf(entry) === previous) ?? null;
  };

  /**
   * Home/End в пространственном режиме: первая/последняя ПУБЛИКАЦИЯ группы
   * (полки) текущей сущности; `global` (Ctrl+Home/End) — первой/последней
   * группы. Пустая группа отдаёт свой заголовок.
   */
  const moveGroupEdge = (last: boolean, global: boolean): void => {
    const entries = list();
    if (entries.length === 0) {
      setCurrent(null);
      return;
    }
    const groupOf = (entry: E): string | null => adapter.groupOf?.(entry) ?? null;
    const isHead = (entry: E): boolean => adapter.isGroupHead?.(entry) === true;
    const groups: string[] = [];
    for (const entry of entries) {
      const key = groupOf(entry);
      if (key !== null && !groups.includes(key)) groups.push(key);
    }
    if (groups.length === 0) {
      moveByAction(last ? 'end' : 'home');
      return;
    }
    const currentGroup = current === null ? groups[0]! : groupOf(current);
    // Ctrl+Home/Ctrl+End (global) — к первой/последней ГРУППЕ, ГДЕ ЕСТЬ
    // элементы: пустые крайние полки пропускаются (замечание 432ab7ba п.2).
    // Если элементов нет ни в одной группе — прежнее поведение (крайняя
    // группа, т.е. её заголовок).
    let groupKey: string;
    if (global) {
      const withItems = groups.filter((key) =>
        entries.some((entry) => groupOf(entry) === key && !isHead(entry)),
      );
      const pool = withItems.length > 0 ? withItems : groups;
      groupKey = last ? pool[pool.length - 1]! : pool[0]!;
    } else {
      groupKey = currentGroup ?? groups[0]!;
    }
    const inGroup = entries.filter((entry) => groupOf(entry) === groupKey);
    const items = inGroup.filter((entry) => !isHead(entry));
    const target =
      items.length === 0 ? (inGroup[0] ?? null) : last ? items[items.length - 1]! : items[0]!;
    if (target !== null) setCurrent(target, moveOptions());
  };

  /** Клавиатурная команда списка; `true` — событие обработано (см. диспетчер). */
  const handleKeyDown = (event: KeyboardEvent): boolean => {
    const key = event.key ?? '';
    const target = (event.target ?? null) as HTMLElement | null;
    // Shift+F10/клавиша ContextMenu — контекст-меню текущей сущности
    // (требование 07ab244c, конвенция ea469a22): перехватывает ядро списка,
    // экран лишь передаёт вызов меню через `onMenu`.
    if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey === true)) {
      if (current === null || adapter.onMenu === undefined) return false;
      navActive = true;
      return adapter.onMenu(current) === true;
    }
    // Расширение ядра (режим полей «Дневника»): Tab/Escape и правка текста.
    if (adapter.onKey?.(key, event as unknown as ListNavKeyEvent) === true) {
      navActive = true;
      return true;
    }
    // Roving-список — одна остановка Tab (требование 6136196f): Tab/Shift+Tab
    // всегда уводят фокус наружу. Гасим навигацию ДО blur-коммита редактора:
    // перерисовка списка вызовет `refresh`, и он не должен вернуть фокус.
    // Со стопа строки ход нативный; с вложенного контрола ведём его явно:
    // `tabindex=-1` выпадает из tabbable-списка `focus-trap` диалога, и Tab
    // «заворачивает» на первый элемент диалога вместо остановки после списка
    // (требование 6136196f п. 4, работа 0d842b67).
    if (roving() && key === 'Tab') {
      navActive = false;
      if (isNestedRowControl(target)) {
        const outside = tabStopOutside(root, event.shiftKey === true);
        if (outside !== null) {
          event.preventDefault?.();
          outside.focus?.();
          return true;
        }
      }
      return false;
    }
    // Поле правки текста: стрелки/Tab/Enter принадлежат редактору.
    if (isEditing(target)) return false;
    // Пробел — активация текущей строки roving-списка (ADR 53c47ec6, отдельная
    // запись реестра `list.activate.space`): не-roving-списки пробел не
    // получают, вложенный контрол строки остаётся себе.
    if (key === ' ') {
      if (!roving() || current === null || adapter.onActivate === undefined) return false;
      if (isNestedRowControl(target)) return false;
      navActive = true;
      adapter.onActivate(current);
      return true;
    }
    // Insert — добавление элемента списка (c2abc15f). Есть хук — исполняем;
    // нет — поглощаем: иначе клавиша провалилась бы в команду панели за
    // списком (например, `thought.addChild` на экране с картой).
    if (key === 'Insert') {
      adapter.onAdd?.();
      return true;
    }
    // Alt+↑/↓ — сдвиг порядка; навигацию курсора ведёт базовый разбор без Alt.
    // Ctrl+↑/↓ — свёрнутость узла (прежняя роль ←/→, стандарт b6b2821d).
    const action = resolveNavAction(key, {
      altKey: event.altKey === true,
      ctrlKey: event.ctrlKey === true,
    });
    if (action === null) return false;
    // Вложенный контрол строки владеет Enter сам (кнопка «Сбросить» в строке
    // редактора сочетаний и подобные): строку не активируем и событие не
    // гасим — иначе клавиатурное нажатие кнопки запускало бы активацию строки
    // (паттерн `nested-control.ts`, требование 0d64d860). Навигационные клавиши
    // при фокусе на контроле остаются списку.
    if (action === 'activate' && isNestedRowControl(target)) return false;
    navActive = true;
    const handled = runNavAction(action, event);
    if (handled) adapter.onNavKey?.();
    return handled;
  };

  /** Базовые правила списка для одного навигационного действия. */
  const runNavAction = (action: NavAction, event: KeyboardEvent): boolean => {
    const useSpatial = spatial();
    switch (action) {
      case 'up':
        if (useSpatial) moveSpatial(0, -1);
        else move(-1);
        return true;
      case 'down':
        if (useSpatial) moveSpatial(0, 1);
        else move(1);
        return true;
      case 'left':
      case 'right': {
        // ←/→ — к соседнему элементу слева/справа (решение пользователя
        // 2026-10-25). Соседи есть только в многоколоночном (2D) наборе;
        // в последовательном списке одна колонка — клавиша не перехватывается.
        // Цели нет (край ряда/неполный ряд) — тоже не перехватываем.
        if (!useSpatial) return false;
        return moveSpatial(action === 'left' ? -1 : 1, 0);
      }
      case 'home':
        if (useSpatial) moveGroupEdge(false, event.ctrlKey === true);
        else moveByAction('home');
        return true;
      case 'end':
        if (useSpatial) moveGroupEdge(true, event.ctrlKey === true);
        else moveByAction('end');
        return true;
      case 'pageUp':
      case 'pageDown':
        // Перелистывание идёт по видимой последовательности (группы считаются
        // сущностями, свёрнутые — пропущены); шаг — правило ядра, как у
        // таблицы. В 2D-режиме страница тоже последовательная: геометрии
        // «на экран» компонент не знает.
        moveByAction(action);
        return true;
      case 'collapse':
      case 'expand': {
        // Сворачивает/разворачивает узел адаптер: полку, группу дня, тело
        // записи, раздел документа. Лист (публикация, запись дня) возвращает
        // `false` — событие уходит дальше, навигация его не гасит.
        if (current === null || adapter.onCollapse === undefined) return false;
        return adapter.onCollapse(current, action === 'collapse');
      }
      case 'activate':
        if (current !== null && adapter.onActivate !== undefined) {
          adapter.onActivate(current);
          return true;
        }
        return false;
      default:
        // Alt+↑/↓ (перестановка строк) и прочие действия ядра вне списка —
        // событие не перехватываем: им распоряжается владелец/адаптер.
        return false;
    }
  };

  const onClick = (event: ListNavClickEvent): void => {
    const target = (event.target ?? null) as HTMLElement | null;
    if (target === null) return;
    navActive = true;
    adapter.onClick?.(target);
  };

  /** Клик вне списка гасит навигацию: перерисовка не должна тянуть фокус назад. */
  const onDocumentClick = (event: ListNavClickEvent): void => {
    const target = (event.target ?? null) as HTMLElement | null;
    if (target !== null && root.contains?.(target as never) === true) return;
    navActive = false;
    adapter.onOutsideClick?.();
  };

  // Клавиатура списка — через общеклиентский диспетчер: пока фокус внутри
  // списка, его контекст на вершине стека (ADR b420b08c, задача fd3d84f4).
  const contextId = `ui-list-${(listContextSeq += 1)}`;
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('list.up', handleKeyDown),
      binding('list.down', handleKeyDown),
      binding('list.left', handleKeyDown),
      binding('list.right', handleKeyDown),
      // Ctrl+↑/↓ — свернуть/развернуть текущий узел (группу, полку, тело
      // записи): прежняя роль ←/→ перешла сюда (решение пользователя
      // 2026-10-25, стандарт b6b2821d, задача 15236418).
      binding('list.collapse', handleKeyDown),
      binding('list.expand', handleKeyDown),
      binding('list.home', handleKeyDown),
      binding('list.end', handleKeyDown),
      binding('list.pageUp', handleKeyDown),
      binding('list.pageDown', handleKeyDown),
      binding('list.home.global', handleKeyDown),
      binding('list.end.global', handleKeyDown),
      // Прежний обработчик активировал текущую сущность на Enter независимо от
      // модификаторов, КРОМЕ Alt (`resolveNavAction(key, { altKey })` при Alt даёт
      // null) — набор выражен привязками (`lib/keymap-chords.ts`). Ctrl+Enter
      // по-прежнему сперва отдаётся адаптеру (`adapter.onKey`).
      binding('list.activate', handleKeyDown),
      // Пробел активирует строку roving-списка — отдельная запись реестра
      // (ADR 53c47ec6): не-roving-списки её не получают.
      binding('list.activate.space', handleKeyDown),
      // Tab/Shift+Tab/Escape — расширение ядра (`adapter.onKey`, режим полей
      // «Дневника» и Ctrl+Enter-Ctrl-расширения потребителей).
      binding('list.tab', handleKeyDown),
      binding('list.tab.prev', handleKeyDown),
      binding('list.escape', handleKeyDown),
      // Alt+↑/↓ — сдвиг порядка (разбор в адаптере/ядре); гасим без обработки.
      binding('list.moveUp', handleKeyDown),
      binding('list.moveDown', handleKeyDown),
      // Shift+F10/ContextMenu - контекст-меню текущей сущности (07ab244c).
      binding('list.menu', handleKeyDown),
      // Insert — стандартная команда добавления элемента списка (c2abc15f).
      binding('list.add', handleKeyDown),
    ],
  });
  let releaseContext: (() => void) | null = null;
  const onFocusIn = (event: Event): void => {
    releaseContext ??= pushKeyContext(contextId);
    if (!roving()) return;
    navActive = true;
    if (current !== null) return;
    // Tab вошёл в список на стоп первой строки (требование 6136196f, работа
    // 0d842b67): усыновляем строку кареткой — фокус и каретка согласованы.
    // Программный фокус по стрелкам приходит уже с готовой кареткой.
    const target = (event.target ?? null) as HTMLElement | null;
    if (target === null) return;
    const entry = list().find((candidate) => {
      const stop = targetOf(candidate);
      if (stop === null) return false;
      return stop === target || stop.contains?.(target as never) === true;
    });
    if (entry !== undefined) setCurrent(entry, { activate: true });
  };
  const onFocusOut = (): void => {
    releaseContext?.();
    releaseContext = null;
  };
  /**
   * Вложенный компонент пересобрал содержимое строки ({@link
   * LIST_CONTENT_CHANGED_EVENT}): новые контролы значения пришли с `tabIndex`
   * по умолчанию и вернулись бы в Tab-обход — переприменяем стопы строк.
   */
  const onContentChanged = (): void => {
    syncRovingTabStops();
  };
  root.addEventListener('focusin', onFocusIn as EventListener);
  root.addEventListener('focusout', onFocusOut as EventListener);
  root.addEventListener('click', onClick as EventListener);
  if (roving()) root.addEventListener(LIST_CONTENT_CHANGED_EVENT, onContentChanged);
  // Минимальный DOM-шим без событий документа (тесты панели отбора) —
  // клик-усыновление строк просто не подключается; в браузере метод есть.
  if (typeof ownerDocument?.addEventListener === 'function') {
    ownerDocument.addEventListener('click', onDocumentClick as EventListener, true);
  }

  /**
   * Активация текущей строки тем же путём, что Enter: шов `F2`
   * (требование 1a4dbd86). Событие из вложенного контрола строки строку не
   * активирует — контрол владеет Enter сам (общее правило 0d64d860).
   */
  const activateCurrent = (from: Element | null): boolean => {
    if (current === null || adapter.onActivate === undefined) return false;
    if (isNestedRowControl(from)) return false;
    navActive = true;
    adapter.onActivate(current);
    return true;
  };

  // Шов F2 и позиция roving для входа в панель (d4286655): контейнер живёт,
  // пока живёт представление, — регистрация снимается в `destroy`.
  registerNavActivation(
    root,
    () => activateCurrent((ownerDocument?.activeElement ?? null) as Element | null),
    roving()
      ? {
          token: () => (current === null ? null : adapter.tokenOf(current)),
          restore: (token) => {
            const found =
              list().find((candidate) => adapter.tokenOf(candidate) === token) ?? current;
            if (found === null) return null;
            setCurrent(found, { reveal: true });
            return targetOf(found);
          },
        }
      : {},
  );
  if (roving()) syncRovingTabStops();

  return {
    refresh(): void {
      const entries = list();
      // Пересборка строк создаёт новые объекты: `current` обязан указывать на
      // живой объект, иначе потребитель читает устаревшие поля (меню строки
      // редактора сочетаний после назначения показывало один пункт по
      // `entry.custom` старого объекта). Идентичность строки между
      // перерисовками — `tokenOf`, по нему и находится свежая запись.
      const previous = current;
      const fresh =
        previous === null
          ? null
          : (entries.find((entry) => adapter.tokenOf(entry) === adapter.tokenOf(previous)) ??
            null);
      if (previous !== null && fresh === null) {
        setCurrent(null);
      } else {
        current = fresh;
        adapter.applyHighlight(fresh);
        syncRovingTabStops();
      }
      const active = (ownerDocument?.activeElement ?? null) as HTMLElement | null;
      if (current !== null && navActive && !isEditing(active)) focusNav();
    },
    focusNavigation(): void {
      focusNav();
    },
    current(): E | null {
      return current;
    },
    setCurrent(entry: E | null, setOptions?: ListNavSetOptions): void {
      setCurrent(entry, setOptions);
    },
    token(): string | null {
      return current === null ? null : adapter.tokenOf(current);
    },
    handleKey(key: string, modifiers: NavKeyModifiers = {}): boolean {
      // Тот же обработчик, что и у настоящего нажатия; модификаторы передаёт
      // мост поиска — иначе Ctrl+↑/↓ из поля поиска читались бы как обычные
      // стрелки и двигали выделение. `target: null` — нажатие передано мостом
      // из поля поиска, а не набрано на самом списке, поэтому отсечка
      // `isEditing` не применяется.
      return handleKeyDown({
        key,
        target: null,
        ctrlKey: modifiers.ctrlKey === true,
        metaKey: modifiers.metaKey === true,
        shiftKey: modifiers.shiftKey === true,
        altKey: modifiers.altKey === true,
      } as unknown as KeyboardEvent);
    },
    destroy(): void {
      unregisterNavActivation(root);
      root.removeEventListener('focusin', onFocusIn as EventListener);
      root.removeEventListener('focusout', onFocusOut as EventListener);
      root.removeEventListener(LIST_CONTENT_CHANGED_EVENT, onContentChanged);
      releaseContext?.();
      releaseContext = null;
      root.removeEventListener('click', onClick as EventListener);
      if (typeof ownerDocument?.removeEventListener === 'function') {
        ownerDocument.removeEventListener('click', onDocumentClick as EventListener, true);
      }
      // Объявление контекста снимается вместе с представлением: пересборка
      // списка не копит записи реестра (жизненный цикл — как у `drag-tree`;
      // проверка деревьев условий `filter-tree-drag`).
      undefineKeyContext(contextId);
    },
  };
}
