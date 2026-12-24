/**
 * Общая фабрика облачка мысли (веха 2 версии 0.8.2, задача b28ab6d6).
 *
 * Единственное место клиента, где мысль превращается в готовый элемент
 * (ADR «Облачко мысли собирает одна фабрика DOM, различия — именованные
 * профили»): разметка, значок, цвета, начертание, признаки состояния
 * (неактуальная, в корзине, захваченная) и единые жесты. Различия
 * применений задаёт именованный профиль из закрытого перечня
 * `canvas` / `tree` / `chip` / `graph` — новая потребность отображения
 * добавляет профиль сюда, а не параметр в вызов.
 *
 * Канон `resolveCloudStyle` / `applyCloudStyle` / `resolveThoughtIcon` /
 * `applyThoughtIcon` перенесён сюда из `canvas/canvas.ts`; холст реэкспортирует
 * их отсюда, поведение не меняется.
 *
 * Зависимости — только `lib/*`, `state.ts` и типы `@etn/shared`: модуль
 * подключается из `canvas.ts`, поэтому `editor/*` импортировать нельзя
 * (грабли «Цикл импортов canvas.ts ↔ editor-модулей»). Обрезка названия —
 * раскладкой (`text-overflow: ellipsis`) с обязательной `title`-подсказкой;
 * числовые лимиты длины отображаемого текста запрещены (ADR «Обрезка текста
 * в интерфейсе — раскладкой, а не подсчётом символов»).
 *
 * Ширина облачка — опция {@link ThoughtCloudOptions.width}: имя всегда
 * обрезается либо по явно заданному пределу ширины (профиль/модификатор
 * контейнера: `.pinned-chip` 260px, `.history-cloud` 170px, холстовая
 * `--cloud-width`), либо по ширине своего контейнера (`'container'`).
 * Второй случай — не «размазанные» контекстные селекторы в стилях, а
 * класс-модификатор {@link CLOUD_WIDTH_CONTAINER_CLASS} и одно общее правило:
 * место, где предел ширины не задан явно, обязано передать `width: 'container'`
 * (следит сторож `guard-thought-cloud`).
 *
 * Жесты профилей ВНЕ карты: одиночный клик — открыть мысль в редакторе, фокус
 * холста не меняется; двойной — {@link doubleClickFocusOnMap} (открыть, фокус и
 * экран «Карта мыслей», элемент 1bd47ca3 v3, задача ef085714). Профиль `canvas`
 * сохраняет жест холста, чипы значений формы — `navigation: false`.
 *
 * Индикатор напоминаний (⏰, элемент ba827eb6) — часть облачка: ячейку строит
 * фабрика во всех профилях по кэшу `lib/reminder-indicators.ts` (ошибка
 * c3fc4c4f). Нет активных напоминаний владельца — ячейки в DOM нет вовсе.
 */

import type { IconKind, ThoughtRef } from '@etn/shared';

import { store } from '../state.js';
import { div, el, renderHighlightedText, setTooltip, span } from './dom.js';
import { noteFocusOrigin } from './focus-origin.js';
import { renderLibraryIcon, svgIcon } from './ui/icon.js';
import { isFromNestedControl } from './ui/nested-control.js';
import { renderDefaultThoughtIcon } from './ui/thought-default-icon.js';
import { adaptThoughtColors } from './adaptive-context.js';
import { contrastText } from './pure.js';
import { resolveThoughtTypeVisual } from './type-tree.js';
import { logUiEvent } from './ui-log.js';
import { t } from './i18n.js';
import { binding, defineKeyContext, pushKeyContext } from './keymap.js';
import { reminderIndicatorCell } from './reminder-indicators.js';

// ---------------------------------------------------------------------------
// Канон стиля и значка (перенесён из canvas/canvas.ts)
// ---------------------------------------------------------------------------

/** Resolved visual style of a cloud (own values win over type defaults). */
export interface CloudStyle {
  fg: string | null;
  bg: string | null;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strike: boolean;
}

/**
 * Resolves the visual style of a thought: own values win, then the type chain
 * defaults (L21: the type inherits unset fields from its ancestors; a thought
 * without a type resolves the root type «основной тип»).
 */
export function resolveCloudStyle(
  thought: Pick<
    ThoughtRef,
    | 'fg_color'
    | 'bg_color'
    | 'font_bold'
    | 'font_italic'
    | 'font_underline'
    | 'font_strike'
    | 'type_id'
  >,
): CloudStyle {
  const type = resolveThoughtTypeVisual(store.state.thoughtTypes, thought.type_id);
  return {
    fg: thought.fg_color ?? type.fg_color,
    bg: thought.bg_color ?? type.bg_color,
    // font_* use null-coalesce (NOT OR): a manual `false` must override a `true`
    // type default, which `||` would wrongly collapse (02-data-model.md §3.1.1).
    bold: thought.font_bold ?? type.font_bold ?? false,
    italic: thought.font_italic ?? type.font_italic ?? false,
    underline: thought.font_underline ?? type.font_underline ?? false,
    strike: thought.font_strike ?? type.font_strike ?? false,
  };
}

/**
 * Applies a resolved style to a cloud element.
 *
 * Цвета — производные под фактическую подложку (0.16.1, требование 26d53c26):
 * `lib/adaptive-context.ts::adaptThoughtColors` подгоняет текст под поверхность
 * облачка, а при нечитаемой паре «фон + авто-текст» сдвигает фон. Исходные
 * значения пользователя при этом не меняются — адаптация живёт только здесь,
 * на отрисовке. Шрифтовые флаги остаются данными пользователя: различимость в
 * светлых темах держат вес и начертание (сценарий 5797c15c).
 */
export function applyCloudStyle(cloud: HTMLElement, style: CloudStyle): void {
  const adapted = adaptThoughtColors({ fg: style.fg, bg: style.bg });
  if (adapted.fg !== null) {
    cloud.style.color = adapted.fg;
  } else if (adapted.bg !== null) {
    // Only the background is set — pick a readable text colour for it
    // (L12); an explicit fg always wins.
    cloud.style.color = contrastText(adapted.bg);
  } else {
    cloud.style.color = '';
  }
  if (adapted.bg !== null) cloud.style.background = adapted.bg;
  cloud.classList.toggle('font-bold', style.bold);
  cloud.classList.toggle('font-italic', style.italic);
  cloud.classList.toggle('font-underline', style.underline);
  cloud.classList.toggle('font-strike', style.strike);
}

/**
 * Resolves a thought's icon: its own icon wins, else the default icon resolved
 * along the type chain (L21; a thought without a type resolves the root type),
 * else none (the caller renders the built-in default cloud). Returns the icon
 * value together with its kind (02-data-model.md §3.1.1).
 */
export function resolveThoughtIcon(thought: {
  icon: string | null;
  icon_kind: IconKind;
  type_id: string | null;
  icon_color?: string | null;
}): { icon: string | null; kind: IconKind; color: string | null } {
  if (thought.icon !== null) {
    // Цвет берётся с ТЕМ ЖЕ источником, что иконка: своя иконка — свой цвет
    // (0.12.1, задача 4105bd6a), унаследованная — цвет давшего её типа.
    return { icon: thought.icon, kind: thought.icon_kind, color: thought.icon_color ?? null };
  }
  const type = resolveThoughtTypeVisual(store.state.thoughtTypes, thought.type_id);
  if (type.icon !== null) {
    return { icon: type.icon, kind: type.icon_kind, color: type.icon_color };
  }
  return { icon: null, kind: 'emoji', color: null };
}

/**
 * Renders a thought's resolved icon into an element: an `<img>` for an
 * `image`-kind icon, a Lucide glyph from the facade for an `icon`-kind icon
 * (requirement ead91183; the full catalog is fetched lazily), otherwise the
 * emoji glyph (own/type default), otherwise the built-in default cloud
 * (задача 26006db4). When the icon is backed by an
 * attachment (L16), the `<img>` carries the thought and attachment ids so the
 * Ctrl-hover magnifier shows the attachment's full picture instead of the
 * icon-sized preview.
 */
export function applyThoughtIcon(
  iconBox: HTMLElement,
  thought: {
    icon: string | null;
    icon_kind: IconKind;
    type_id: string | null;
    /**
     * Цвет символа иконки (0.12.1, задача 4105bd6a). Применяется ТОЛЬКО к
     * библиотечному виду `icon` (SVG со `stroke`); эмодзи и картинка цвет не
     * принимают — для них значение игнорируется (обратная совместимость).
     */
    icon_color?: string | null;
    /** Thought id — required together with {@link icon_attachment_id} for zoom. */
    id?: string;
    icon_attachment_id?: string | null;
  },
): void {
  const ic = resolveThoughtIcon(thought);
  iconBox.replaceChildren();
  if (ic.kind === 'image' && ic.icon !== null) {
    const img = el('img');
    img.src = ic.icon;
    img.alt = '';
    if (thought.id !== undefined && (thought.icon_attachment_id ?? null) !== null) {
      img.dataset['zoomThought'] = thought.id;
      img.dataset['zoomAttachment'] = thought.icon_attachment_id ?? '';
    }
    iconBox.append(img);
  } else if (ic.kind === 'icon' && ic.icon !== null) {
    // Библиотечная иконка (icon_kind='icon') — имя в каталоге Lucide, значок
    // рисует фасад (отложенно: полный каталог грузится лениво). Неизвестное
    // имя (устаревшие данные) — дефолтное облачко мысли, как у мысли без
    // иконки. Цвет символа передаётся фасаду (пусто — прежний `currentColor`).
    const iconOptions: { size: number; color?: string } = { size: 24 };
    if (ic.color !== null) iconOptions.color = ic.color;
    void renderLibraryIcon(iconBox, ic.icon, iconOptions, () =>
      renderDefaultThoughtIcon(iconBox),
    );
  } else if (ic.icon !== null) {
    // Пользовательская эмодзи-иконка (своя или унаследованная от типа) —
    // глифом, как раньше.
    iconBox.textContent = ic.icon;
  } else {
    // Иконки нет нигде — встроенное дефолтное облачко мысли (задача 26006db4).
    renderDefaultThoughtIcon(iconBox);
  }
}

// ---------------------------------------------------------------------------
// Единые жесты (эталон — поведение холста)
// ---------------------------------------------------------------------------

/**
 * How long a single click waits for a sibling double-click before it fires its
 * own action. The browser fires two `click` events for every double-click;
 * without this delay the first click would already run the single-click action
 * only for the second click to run the double-click action on top of it.
 * Mirrors the OS-level double-click threshold.
 */
export const SINGLE_CLICK_DELAY_MS = 220;

/**
 * Defers a single-click action until the browser has had a chance to emit a
 * matching `dblclick`. The first click schedules the action; a second click
 * inside {@link SINGLE_CLICK_DELAY_MS} cancels it and the element's `dblclick`
 * handler runs instead.
 */
export function deferSingleClick(action: () => void): { cancel: () => void } {
  let timer: number | null = window.setTimeout(() => {
    timer = null;
    action();
  }, SINGLE_CLICK_DELAY_MS);
  return {
    cancel(): void {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    },
  };
}

/**
 * Единый жест «двойной клик по облачку ВНЕ карты» (элемент 1bd47ca3 v3, задача
 * ef085714): открыть мысль в редакторе, поставить её в фокус и активировать
 * экран «Карта мыслей» — общий `focusThoughtOnMap` (эталон ошибки 562356a9).
 * Одиночный клик двойным отменён, поэтому редактор открывается здесь же.
 *
 * Это действие по умолчанию для профилей вне карты: потребителю не нужно
 * собирать пару «открыть + в фокус» самому (правило в одном месте). Импорты
 * динамические — модуль подключается из `canvas.ts`, и статическая зависимость
 * `editor/*`/`screens/*` замкнула бы цикл импортов.
 */
export function doubleClickFocusOnMap(id: string): void {
  void (async () => {
    const [{ openThoughtInEditor }, { focusThoughtOnMap }] = await Promise.all([
      import('../editor/editor.js'),
      import('../screens/active-view.js'),
    ]);
    try {
      openThoughtInEditor(id);
    } finally {
      // Фокус и активация карты — главный результат жеста: он выполняется,
      // даже если открытие редактора сорвалось.
      await focusThoughtOnMap(id);
    }
  })().catch(() => {
    // Жест интерфейса: отказ установки фокуса уже показан тостом внутри
    // `focusFromUi`, а сбой загрузки чанка не должен давать unhandled rejection
    // (ошибка 1656ef58).
  });
}

/** Действия домена, подставляемые вызывающим в единые жесты облачка. */
export interface ThoughtCloudActions {
  /** Одиночный клик — открыть мысль (откладывается на время двойного клика). */
  onClick?: (id: string) => void;
  /**
   * Двойной клик. Профили вне карты по умолчанию получают
   * {@link doubleClickFocusOnMap} (открыть + фокус + экран «Карта мыслей»);
   * свой обработчик нужен только области с иной семантикой (профиль `canvas` —
   * фокус без переключения вида, значение свойства — своя навигация).
   */
  onDoubleClick?: (id: string) => void;
  /** Ctrl/Cmd+клик — переход или мультивыбор по контексту. */
  onCtrlClick?: (id: string) => void;
  /** Контекстное меню — общее меню мысли. */
  onContextMenu?: (event: MouseEvent, id: string) => void;
  /** Клик по метке корзины — диалог удаления/восстановления. */
  onTrashBadgeClick?: (id: string) => void;
  /** Кнопка удаления чипа — убрать мысль из значения (только профиль `chip`).
   *  Событие клика передаётся вызывающему: модификатор (Shift) меняет способ
   *  снятия связи в редакторе значения свойства (задача 0d4f793a). */
  onRemove?: (id: string, event?: MouseEvent) => void;
}

/**
 * Действия чипа-ЗНАЧЕНИЯ поля: одиночный клик открывает значение; двойной
 * клик открывает его же в диалоге, перекрывающем основной экран, а вне
 * диалога идёт общим жестом «открыть + фокус + Карта мыслей» (элемент
 * 1bd47ca3). Чип такого поля собирается с `navigation: false` (решение задачи
 * ef085714), поэтому двойная семантика задаётся здесь, у владельца жеста:
 * без неё отложенный одиночный клик отменяется, а `onDoubleClick` фабрика не
 * подставляет — двойной клик становится «мёртвым» (ошибка 5d3afab8).
 * Потребитель (общий пикер сущностей) только передаёт действие открытия и
 * предикат контекста; ручную сборку жеста запрещает сторож `focus-on-map`.
 *
 * Клавиатура фабрики согласована с мышью: `Enter` — одиночный жест,
 * `Ctrl/Cmd+Enter` — двойной.
 */
export interface ValueChipOpenOptions {
  /**
   * Двойной клик ведёт в фокус и на карту? Считается В МОМЕНТ ЖЕСТА: поле
   * строится до вставки в диалог или панель, и контекст к клику уже определён.
   */
  focusOnDoubleClick?: () => boolean;
  /**
   * Действие «открыть + фокус + карта» для не-диалогового двойного клика;
   * по умолчанию общий {@link doubleClickFocusOnMap}. Точка подмены нужна
   * тестам: настоящий жест грузит редактор и экраны динамическими импортами.
   */
  focusOnMap?: (value: string) => void;
}

export function valueChipOpenActions(
  onOpen: ((value: string) => void) | undefined,
  options: ValueChipOpenOptions = {},
): Pick<ThoughtCloudActions, 'onClick' | 'onDoubleClick'> {
  if (onOpen === undefined) return {};
  const open = (value: string): void => onOpen(value);
  const focus = options.focusOnMap ?? doubleClickFocusOnMap;
  return {
    onClick: open,
    onDoubleClick: (value: string): void => {
      if (options.focusOnDoubleClick?.() === true) focus(value);
      else open(value);
    },
  };
}

/**
 * Атрибут корня облачка «клавиатурные жесты компонента подключены» (требование
 * `0d64d860`). По нему полосы (`lib/ui/strip-nav`) узнают, что `Enter`/`Space`
 * уже обработаны element-scoped `keydown` облачка, и не кликают его повторно —
 * один путь действия без двойной активации.
 */
export const CLOUD_KEYS_ATTR = 'data-cloud-keys';

/* ------------------------------------------------------------------ *
 * Shift+F10/ContextMenu — контекст-меню текущего облачка (требование
 * 07ab244c, конвенция ea469a22). Клавишу ловит контекст реестра действий
 * `cloud-chip-menu` (единый для всех облачков): он находит обработчик
 * облачка, на котором стоит фокус, и открывает ЕГО меню — то же, что правый
 * клик. Своих keydown-обработчиков F10 облачка не заводят.
 * ------------------------------------------------------------------ */

/** Обработчики меню облачков: элемент → открыть меню (то же, что правый клик). */
const cloudMenuHandlers = new WeakMap<HTMLElement, () => void>();
/** Однократная регистрация контекста (модуль живёт всё время работы окна). */
let cloudMenuContextRegistered = false;

/** Ближайшее облачко с меню (фокус может стоять на вложенной кнопке). */
function cloudMenuHandlerOf(node: Element | null): (() => void) | null {
  let cursor: Element | null = node;
  while (cursor !== null) {
    const handler = cloudMenuHandlers.get(cursor as HTMLElement);
    if (handler !== undefined) return handler;
    cursor = cursor.parentElement;
  }
  return null;
}

/** `Shift+F10`/`ContextMenu` в контексте облачка: `false` — меню не открыто. */
function handleCloudMenuKey(): boolean {
  const doc = (globalThis as { document?: Document }).document;
  const handler = cloudMenuHandlerOf(doc?.activeElement ?? null);
  if (handler === null) return false;
  handler();
  return true;
}

/**
 * Открыть контекст-меню облачка программно (клавиатура поверхностей, у которых
 * фокус стоит на хосте, а не на облачке: карта, «Структуры»). `false` — у
 * облачка меню нет.
 */
export function openCloudContextMenu(root: HTMLElement): boolean {
  const handler = cloudMenuHandlers.get(root);
  if (handler === undefined) return false;
  handler();
  return true;
}

/**
 * Монтирует единые жесты облачка на готовый элемент: одиночный клик
 * (отложенный — двойной клик успевает отменить его), двойной клик
 * (игнорируется с модификаторами), Ctrl/Cmd+клик и контекстное меню.
 * Вызывающий подставляет только действия своей области.
 *
 * `options.keyboard` (по умолчанию включено) добавляет клавиатурные жесты
 * компонента (требование `0d64d860`): `Enter`/`Space` без модификаторов —
 * действие одиночного клика СРАЗУ (мимо {@link deferSingleClick}), `Ctrl+Enter`/
 * `Cmd+Enter` — действие двойного клика (тот `onDoubleClick`, что и у мыши:
 * фабрика уже подставила {@link doubleClickFocusOnMap} там, где он положен).
 * Слушатель element-scoped — клавиатурный контракт самого фокусируемого узла
 * (категория `element` белого списка `guard-keymap-single-point`). Профиль
 * `canvas` жестов не получает: там клавиатуру ведёт навигация холста.
 */
export function wireCloudGestures(
  root: HTMLElement,
  id: string,
  actions: ThoughtCloudActions,
  options: { keyboard?: boolean } = {},
): void {
  let pendingClick: { cancel: () => void } | null = null;
  root.addEventListener('click', (event) => {
    logUiEvent('ui.cloud.click', { id });
    // Remember the clicked element as the origin of a focus flight: a click on
    // a chip outside the canvas (pinned/history/search) must send the selected
    // thought to the centre «со стороны клика» (дефект 2 задачи e9f0af94).
    // Captured synchronously — by the time the async `setFocus` render runs the
    // panel may already be rebuilt. Clicks inside the canvas are ignored there.
    noteFocusOrigin(id, root);
    if (event.ctrlKey || event.metaKey) {
      pendingClick?.cancel();
      pendingClick = null;
      actions.onCtrlClick?.(id);
      return;
    }
    pendingClick?.cancel();
    pendingClick = deferSingleClick(() => {
      pendingClick = null;
      actions.onClick?.(id);
    });
  });
  root.addEventListener('dblclick', (event) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    pendingClick?.cancel();
    pendingClick = null;
    actions.onDoubleClick?.(id);
  });
  root.addEventListener('contextmenu', (event) => {
    // Системное меню подавляем ТОЛЬКО когда у облачка есть своё меню мысли:
    // иначе правый клик превращался в «мёртвую зону» — `preventDefault()` гасил
    // браузерное меню, а обработчик отсутствовал (ошибка ffc173c9). Место,
    // которому меню не нужно, не обязано его заводить; облачка с меню (холст,
    // история, закреплённые, условия отбора) передают `onContextMenu` всегда.
    if (actions.onContextMenu === undefined) return;
    event.preventDefault();
    actions.onContextMenu(event, id);
  });
  if (actions.onContextMenu !== undefined) {
    // Меню по клавише открывается тем же путём, что правый клик: обработчик
    // поверхности получает событие с координатами нижней кромки облачка.
    cloudMenuHandlers.set(root, () => {
      const rect = root.getBoundingClientRect();
      const coords = { clientX: rect.left, clientY: rect.bottom };
      const MouseEventCtor = typeof MouseEvent === 'function' ? MouseEvent : null;
      const event =
        MouseEventCtor === null
          ? (Object.assign(coords, {
              preventDefault: () => undefined,
              stopPropagation: () => undefined,
            }) as unknown as MouseEvent)
          : new MouseEventCtor('contextmenu', { ...coords, bubbles: false, cancelable: true });
      actions.onContextMenu?.(event, id);
    });
    if (!cloudMenuContextRegistered) {
      cloudMenuContextRegistered = true;
      defineKeyContext({
        id: 'cloud-chip-menu',
        bindings: [binding('cloud.menu', handleCloudMenuKey)],
      });
    }
    let releaseCloudContext: (() => void) | null = null;
    root.addEventListener('focusin', () => {
      releaseCloudContext ??= pushKeyContext('cloud-chip-menu');
    });
    root.addEventListener('focusout', () => {
      releaseCloudContext?.();
      releaseCloudContext = null;
    });
  }
  if (options.keyboard !== false) {
    // Клавиатурные жесты компонента (требование 0d64d860): Enter/Space — как
    // одиночный клик, Ctrl/Cmd+Enter — как двойной. `stopImmediatePropagation`
    // обязателен: у того же узла могут быть свои keydown-обработчики домена
    // (чип значения свойства в `editor/value-editor.ts`) — иначе облачко
    // активируется дважды.
    root.addEventListener('keydown', (event) => {
      if (event.isComposing === true || event.shiftKey || event.altKey) return;
      const enter = event.key === 'Enter';
      const space = event.key === ' ' || event.key === 'Spacebar';
      if (!enter && !space) return;
      // Ctrl/Cmd+Enter — двойной жест; Ctrl/Cmd+Space не наш.
      if ((event.ctrlKey || event.metaKey) && !enter) return;
      // Событие из вложенного контрола («✕» удаления чипа, кнопка в облачке
      // действия) принадлежит ему: жест не активируем и событие не гасим —
      // иначе клавиатурное удаление значения открывало бы мысль (блокер
      // приёмки eb0a132c). Правило общее с disclosure-заголовком.
      if (isFromNestedControl(root, event.target)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      pendingClick?.cancel();
      pendingClick = null;
      if (event.ctrlKey || event.metaKey) {
        actions.onDoubleClick?.(id);
        return;
      }
      actions.onClick?.(id);
    });
  }
}

// ---------------------------------------------------------------------------
// Фабрика облачка
// ---------------------------------------------------------------------------

/**
 * Именованный профиль отображения облачка. Закрытый перечень: новая
 * потребность отображения добавляет профиль сюда, а не параметр в вызов.
 *
 * | Профиль | Где применяется |
 * |---|---|
 * | `canvas` | облачко на холсте — полный размер, эллипсы связей, перетаскивание |
 * | `tree`   | строка дерева и списка — компактно, одна строка, без эллипсов |
 * | `chip`   | чип в поле ввода значения — с кнопкой удаления |
 * | `graph`  | узел мини-графа — минимальный, поверх SVG |
 * | `timelapse` | облачко слоя таймлапса — малое, без индикатора активности (⏰) |
 */
export type CloudProfile = 'canvas' | 'tree' | 'chip' | 'graph' | 'timelapse';

/** Закрытый перечень профилей (для проверок и переборов). */
export const CLOUD_PROFILES: readonly CloudProfile[] = [
  'canvas',
  'tree',
  'chip',
  'graph',
  'timelapse',
];

/**
 * Откуда облачко берёт ширину — принцип «имя всегда обрезано»:
 *
 * | Ширина | Что задаёт предел имени |
 * |---|---|
 * | `fixed` (дефолт) | явный предел ширины: модификатор контейнера (`chip`-профиль в полосе закреплённых — `.pinned-chip` 260px, в полосе истории — `.history-cloud` 170px) или холстовая `--cloud-width` |
 * | `container` | ширину контейнера: облачко тянется по нему и обрезает имя многоточием по нему |
 *
 * Дефолт `fixed` — текущее поведение всех прочих мест. Место, где явного
 * предела нет (строка списка, поле ввода), обязано указать `container`.
 */
export type CloudWidth = 'fixed' | 'container';

/** Закрытый перечень ширин (для проверок и переборов). */
export const CLOUD_WIDTHS: readonly CloudWidth[] = ['fixed', 'container'];

/**
 * Класс-модификатор ширины «по контейнеру»: снимает заданный предел ширины
 * (`--cloud-width` у `.cloud`, пилюлю у `.prop-ref-cloud`) и растягивает
 * облачко по контейнеру. Единственный способ задать такую ширину — этот
 * класс и одно общее правило в `styles.css`; контекстные селекторы
 * (`.link-endpoint .cloud`, `.search-hit .cloud`) закрыты.
 */
export const CLOUD_WIDTH_CONTAINER_CLASS = 'cloud-width-container';

/**
 * Данные мысли, из которых облачко строится. Визуальные поля опциональны:
 * непришедшие значения резолвятся по цепочке типа как «не заданы».
 * Структурно совместимо с `ThoughtRef` — можно передавать напрямую.
 */
export interface ThoughtCloudInput {
  /** Идентификатор мысли (`dataset.id` элемента). */
  id: string;
  /** Полное название — подпись и обязательная подсказка. */
  title: string;
  icon?: string | null;
  icon_kind?: IconKind;
  icon_attachment_id?: string | null;
  /** Цвет символа иконки (HEX или `null`), задача 4105bd6a. */
  icon_color?: string | null;
  type_id?: string | null;
  fg_color?: string | null;
  bg_color?: string | null;
  // `boolean | null`: поля `font_*` в DTO мысли (`ThoughtRef`/`Thought`)
  // приходят именно так (`null` = «не задано»), и фабрика обещает принимать
  // их напрямую; внутри `null` сворачивается в `?? false`.
  font_bold?: boolean | null;
  font_italic?: boolean | null;
  font_underline?: boolean | null;
  font_strike?: boolean | null;
  /** Актуальна ли мысль; `false` → бледность. */
  active?: boolean;
  /** Помечена на удаление → бледность + метка корзины. */
  marked_for_deletion?: boolean;
}

/**
 * Отпечаток визуала мысли для keyed-сверки строк (0.16.1, задача 739eb698):
 * меняется ровно тогда, когда меняется то, что рисует фабрика, — название,
 * иконка (вид/цвет/вложение), цвета, стиль шрифта и признаки
 * `active`/`marked_for_deletion`. Потребитель кладёт отпечаток в модель строки:
 * совпал — узел не пересобирается, изменился — перерисовывается только эта
 * строка. Список полей живёт рядом с фабрикой, а не в потребителях (стандарт S1:
 * представление мысли собирает только она).
 */
export function thoughtVisualSignature(input: ThoughtCloudInput): string {
  return [
    input.title,
    input.icon ?? '',
    input.icon_kind ?? '',
    input.icon_attachment_id ?? '',
    input.icon_color ?? '',
    input.type_id ?? '',
    input.fg_color ?? '',
    input.bg_color ?? '',
    input.font_bold === true ? '1' : '0',
    input.font_italic === true ? '1' : '0',
    input.font_underline === true ? '1' : '0',
    input.font_strike === true ? '1' : '0',
    input.active === false ? '0' : '1',
    input.marked_for_deletion === true ? '1' : '0',
  ].join('\u0001');
}

/** Признак захвата (блокировки) мысли для индикации на облачке. */
export interface ThoughtCloudLock {
  /** Имя держателя блокировки; `null` — захват собственным клиентом. */
  holder: string | null;
  /** Захват своим клиентом (мягкая индикация). */
  bySelf: boolean;
}

/** Параметры сборки облачка. */
export interface ThoughtCloudOptions {
  /** Профиль отображения (закрытый перечень {@link CLOUD_PROFILES}). */
  profile: CloudProfile;
  /**
   * Откуда берётся ширина облачка (закрытый перечень {@link CLOUD_WIDTHS});
   * по умолчанию `fixed` — явный предел ширины задаёт место/контейнер.
   * {@link CloudWidth} — `'container'` для строк списка и полей ввода.
   */
  width?: CloudWidth;
  /**
   * Действия домена. Без них жесты не монтируются, а кнопка удаления чипа
   * не рисуется; элемент остаётся чисто визуальным.
   */
  actions?: ThoughtCloudActions;
  /**
   * Облачко — навигационное представление мысли (по умолчанию `true`): двойной
   * клик профилей вне карты открывает мысль, ставит её в фокус и активирует
   * «Карту мыслей» ({@link doubleClickFocusOnMap}). `false` — чип ЗНАЧЕНИЯ в
   * форме/диалоге: двойной клик не навигация, вид под формой не переключается.
   */
  navigation?: boolean;
  /** Признак захвата — индикация блокировки; `null`/не задано — индикации нет. */
  lock?: ThoughtCloudLock | null;
  /**
   * Метка «мысль чужой сети» (кросс-сетевая ссылка значения, ошибка 9be98ae1):
   * компактная метка-«сеть» по аналогии с меткой корзины ({@link buildTrashMark}).
   * `label` — отображаемое имя сети-источника (в подсказке метки). `null`/не
   * задано — метки нет (внутрисетевое представление мысли).
   */
  networkBadge?: { label: string } | null;
  /**
   * Термы подсветки совпадений в названии (задача a1766c7d): каждое вхождение
   * терма без учёта регистра оборачивается в `<mark>` — тем же видом, что
   * серверные сниппеты. Термы даёт {@link searchHighlightTerms}
   * (`lib/pure.ts`) из запроса строки поиска. Не задано/пусто — название как
   * есть. Профиль тут ни при чём: подсветка — украшение содержимого названия,
   * применимое в любом профиле.
   */
  highlightTerms?: readonly string[];
}

/** Подсказка метки корзины (S13); текст — в момент рендера (ошибка ebed42d3). */
function trashBadgeTooltip(): string {
  return t('thoughtCloud.thoughtNahoditsyaTrashClickDeleteRestore');
}

/** Классы корня и внутренних частей по профилю (один набор на профиль). */
const PROFILE_DOM: Record<CloudProfile, { root: string; icon: string; title: string; titleTag: 'div' | 'span' }> = {
  canvas: { root: 'cloud', icon: 'cloud-icon', title: 'cloud-title', titleTag: 'div' },
  tree: { root: 'cloud', icon: 'cloud-icon', title: 'cloud-title', titleTag: 'div' },
  chip: { root: 'prop-ref-cloud', icon: 'mini-icon', title: 'prc-title', titleTag: 'span' },
  graph: { root: 'cloud', icon: 'cloud-icon', title: 'cloud-title', titleTag: 'div' },
  timelapse: { root: 'cloud', icon: 'cloud-icon', title: 'cloud-title', titleTag: 'div' },
};

/** Профили с одной строкой названия: обрезка раскладкой (nowrap + ellipsis). */
const SINGLE_LINE_PROFILES: ReadonlySet<CloudProfile> = new Set([
  'tree',
  'chip',
  'graph',
  'timelapse',
]);

/**
 * Название облачка. Полное имя — обязательной `title`-подсказкой; длина
 * видимого текста ограничивается раскладкой, а не подсчётом символов:
 * на холсте — CSS-кламп по строкам, в однострочных профилях — `nowrap` +
 * `text-overflow: ellipsis` (ADR «Обрезка текста в интерфейсе…»).
 */
function buildTitle(
  profile: CloudProfile,
  title: string,
  highlightTerms: readonly string[],
): HTMLElement {
  const spec = PROFILE_DOM[profile];
  const node = el(spec.titleTag, spec.title);
  // Термы подсветки (поиск по карте, задача a1766c7d): совпадения запроса
  // оборачиваются в `<mark>` внутри названия. Это не раскладка, а украшение
  // содержимого — потому опция, а не отдельный профиль.
  renderHighlightedText(node, title, highlightTerms);
  setTooltip(node, title);
  if (SINGLE_LINE_PROFILES.has(profile)) {
    // Перебиваем `-webkit-box` из `.cloud-title`, чтобы ellipsis работал
    // в одну строку (инлайн-стиль сильнее таблицы).
    node.style.display = 'block';
    node.style.whiteSpace = 'nowrap';
    node.style.overflow = 'hidden';
    node.style.textOverflow = 'ellipsis';
    // Как flex-элемент пилюли/облачка имя без `min-width: 0` не сжимается
    // ниже min-content и многоточие не срабатывает: строка либо клипается
    // родителем, либо раздувает контейнер. Нужно для строк выпадашки и
    // чипов в узких колонках (`width: 'container'`).
    node.style.minWidth = '0';
  }
  return node;
}

/**
 * Метка корзины (S13). В профиле `chip` — компактная красная метка внутри
 * пилюли; в остальных — большой кликабельный бейдж в углу, открывающий
 * диалог удаления/восстановления через действие вызывающего.
 */
function buildTrashMark(
  profile: CloudProfile,
  id: string,
  actions: ThoughtCloudActions | undefined,
): HTMLElement {
  if (profile === 'chip') {
    const mark = span('', 'list-trash-mark');
    mark.append(svgIcon('trash', 10));
    setTooltip(mark, trashBadgeTooltip());
    mark.addEventListener('click', (event) => {
      event.stopPropagation();
      actions?.onTrashBadgeClick?.(id);
    });
    return mark;
  }
  const badge = span('', 'cloud-trash-badge');
  badge.append(svgIcon('trash', 17));
  setTooltip(badge, trashBadgeTooltip());
  badge.addEventListener('click', (event) => {
    event.stopPropagation();
    actions?.onTrashBadgeClick?.(id);
  });
  return badge;
}

/**
 * Метка «мысль чужой сети» — зеркало метки корзины для кросс-сетевой ссылки
 * (ошибка 9be98ae1): наглядный признак, что облачко адресует мысль ДРУГОЙ
 * сети. В профиле `chip` — компактная иконка внутри пилюли; в остальных —
 * бейдж в углу. Кликов не перехватывает: метка только читаемая.
 */
function buildNetworkMark(profile: CloudProfile, label: string): HTMLElement {
  const tooltip = t('thoughtCloud.thoughtOtherNetwork', label);
  if (profile === 'chip') {
    const mark = span('', 'list-network-mark');
    mark.append(svgIcon('network', 10));
    setTooltip(mark, tooltip);
    return mark;
  }
  const badge = span('', 'cloud-network-badge');
  badge.append(svgIcon('network', 17));
  setTooltip(badge, tooltip);
  for (const evt of ['click', 'dblclick', 'contextmenu'] as const) {
    badge.addEventListener(evt, (e) => {
      e.stopPropagation();
    });
  }
  return badge;
}

/**
 * Индикация захвата: класс рамки на облачке (`locked-by-other` /
 * `locked-by-self`) и бейдж 🔒 с подсказкой «Редактирует <имя>» /
 * «Вы редактируете эту мысль.». Бейдж только читаемый: клики подавляются,
 * чтобы облачко сохраняло свои обычные жесты.
 */
function applyLockIndicator(root: HTMLElement, lock: ThoughtCloudLock): void {
  root.classList.toggle('locked-by-other', !lock.bySelf);
  root.classList.toggle('locked-by-self', lock.bySelf);
  const badge = span('🔒', 'cloud-lock-badge' + (lock.bySelf ? ' own' : ''));
  setTooltip(
    badge,
    lock.bySelf ? t('canvas.youRedaktirueteEtuThought') : t('canvas.redaktiruet', lock.holder ?? '?'),
  );
  for (const evt of ['click', 'dblclick', 'contextmenu'] as const) {
    badge.addEventListener(evt, (e) => {
      e.stopPropagation();
    });
  }
  root.append(badge);
}

/** Кнопка удаления чипа: «✕» убирает мысль из значения, не открывая её. */
function buildRemoveButton(id: string, actions: ThoughtCloudActions): HTMLButtonElement {
  const btn = el('button', 'st-f-clear-inline', '✕');
  btn.type = 'button';
  btn.title = t('thoughtCloud.removeValues');
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    actions.onRemove?.(id, event);
  });
  return btn;
}

/**
 * Собирает готовый элемент облачка мысли по профилю: разметку, значок
 * (с наследованием от типа), цвета и начертание, признаки состояния,
 * бейджи и единые жесты. Возвращает узел, который можно вставить в DOM.
 *
 * Профиль `chip` резервирует место под значок и кнопку удаления: иначе
 * многоточие съедает кнопку и чип становится неудаляемым.
 *
 * Ширина — опция {@link ThoughtCloudOptions.width}: при `'container'` на
 * корень вешается {@link CLOUD_WIDTH_CONTAINER_CLASS}, и имя обрезается
 * многоточием по ширине контейнера, а не по холстовому пределу.
 */
export function createThoughtCloud(
  input: ThoughtCloudInput,
  options: ThoughtCloudOptions,
): HTMLElement {
  const { profile } = options;
  const spec = PROFILE_DOM[profile];
  const root = div(spec.root);
  root.classList.add(`cloud-profile-${profile}`);
  if ((options.width ?? 'fixed') === 'container') {
    root.classList.add(CLOUD_WIDTH_CONTAINER_CLASS);
  }
  root.dataset['id'] = input.id;
  // Фокусируемость = наличие действия (требование cc3747f1, задача edf978c4):
  // облачко без обработчиков — только отображение, в Tab-порядок не встаёт.
  const interactive = options.actions !== undefined;
  root.tabIndex = interactive ? 0 : -1;
  // Вне карты облачко — фокусируемый узел-кнопка с именем мысли (требование
  // 0d64d860): клавиатура и скринридер видят его как кнопку. На карте роль
  // ведёт навигация холста, ARIA-кнопкой облачко там не объявляется.
  if (profile !== 'canvas' && interactive) {
    root.setAttribute('role', 'button');
    root.setAttribute('aria-label', input.title);
  }

  // Состояние: неактуальная и помеченная на удаление читаются как «блёклая»
  // (08-ui-spec.md §2.2) — метка корзины поверх отличает вторую.
  const inactive = input.active === false;
  const marked = input.marked_for_deletion === true;
  if (inactive || marked) root.classList.add('dim');

  const style = resolveCloudStyle({
    fg_color: input.fg_color ?? null,
    bg_color: input.bg_color ?? null,
    font_bold: input.font_bold ?? false,
    font_italic: input.font_italic ?? false,
    font_underline: input.font_underline ?? false,
    font_strike: input.font_strike ?? false,
    type_id: input.type_id ?? null,
  });
  applyCloudStyle(root, style);

  const iconBox = div(spec.icon);
  applyThoughtIcon(iconBox, {
    icon: input.icon ?? null,
    icon_kind: input.icon_kind ?? 'emoji',
    type_id: input.type_id ?? null,
    icon_color: input.icon_color ?? null,
    id: input.id,
    icon_attachment_id: input.icon_attachment_id ?? null,
  });

  const titleEl = buildTitle(profile, input.title, options.highlightTerms ?? []);

  // Ячейка напоминаний (⏰, элемент ba827eb6, ошибка c3fc4c4f) строится здесь,
  // а не ручными вставками карты: индикатор получают ВСЕ профили облачка,
  // включая чипы. Нет активных напоминаний владельца — ячейки нет вовсе.
  // Исключение — профиль таймлапса: он малый и без индикатора активности
  // (требование 7a6e7cdd, ADR 7167fbe6).
  const reminderCell =
    profile === 'timelapse' ? null : reminderIndicatorCell(input.id, input.title);

  if (profile === 'canvas' || profile === 'tree') {
    const main = div('cloud-main');
    main.append(titleEl);
    // Ряд индикаторов облачка: ⏰ — ПЕРВОЙ, перед счётчиками 📝/📅/📎.
    // Счётчики дописывают потребители (карта, дерево) в готовый ряд.
    const indRow = div('cloud-ind');
    if (reminderCell !== null) indRow.append(reminderCell);
    main.append(indRow);
    root.append(iconBox, main);
  } else {
    // chip — значок, подпись, метки и кнопка в ряд; graph — минимальный набор.
    // ⏰ — сразу за названием, перед метками и кнопкой удаления.
    root.append(iconBox, titleEl);
    if (reminderCell !== null) root.append(reminderCell);
  }
  if (marked) {
    root.append(buildTrashMark(profile, input.id, options.actions));
  }
  if (options.networkBadge !== undefined && options.networkBadge !== null) {
    root.append(buildNetworkMark(profile, options.networkBadge.label));
  }
  if (options.lock !== undefined && options.lock !== null) {
    applyLockIndicator(root, options.lock);
  }
  if (profile === 'chip' && options.actions?.onRemove !== undefined) {
    root.append(buildRemoveButton(input.id, options.actions));
  }
  if (options.actions !== undefined) {
    // Двойной клик профилей ВНЕ карты — единое правило (элемент 1bd47ca3 v3,
    // задача ef085714): открыть мысль в редакторе, поставить её в фокус и
    // активировать «Карту мыслей». Профиль `canvas` остаётся при действии холста
    // (фокус без переключения вида), чипы значений формы передают
    // `navigation: false`, своя семантика области — собственный
    // `onDoubleClick`.
    const navigationDoubleClick =
      (options.navigation ?? true) &&
      profile !== 'canvas' &&
      options.actions.onDoubleClick === undefined;
    // Клавиатурный жест — только у профилей вне карты со списковой семантикой:
    // `canvas` ведёт навигация холста, `graph` (мини-граф связей) имеет
    // собственный контракт Enter/Space в `editor/mini-graph.ts`.
    const keyboard = profile === 'tree' || profile === 'chip';
    if (keyboard) root.setAttribute(CLOUD_KEYS_ATTR, '1');
    wireCloudGestures(
      root,
      input.id,
      navigationDoubleClick
        ? { ...options.actions, onDoubleClick: doubleClickFocusOnMap }
        : options.actions,
      { keyboard },
    );
  }
  return root;
}
