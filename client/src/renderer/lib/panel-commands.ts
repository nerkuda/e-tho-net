/**
 * Команды экранных панелей в реестре действий (задача `d08bb4b0`, ревизия
 * элемента `659a4261` п. 3, решение заказчика 2026-11-30).
 *
 * **Зачем модуль.** Команды контекстного меню текущей мысли (добавление мыслей
 * вверх/вниз, актуальность, тип, иконка, вложение, события, закрепление,
 * удаление), создания отборов карты и команды тулбаров панелей жили только в
 * обработчиках меню и кнопок — палитра команд их не видела, а реестр —
 * единственный источник команд (ADR `be74c7f2`). Здесь они описаны записями
 * реестра: название, область-панель, сочетание по умолчанию, предикат
 * доступности. Тела — прежние функции (`canvas/context-menu.ts`,
 * `canvas/focus-filter-strip.ts`, `screens/...`): регистрация их вызывает,
 * второго экземпляра логики нет.
 *
 * **Области и контексты.** У каждой панели свой контекст диспетчера
 * (`panel-<вид>`) — он же область записи. Контексты объявляются и кладутся в
 * стек при старте клиента, поэтому сочетание разрешается диспетчером, а
 * доступность решают `enabled` (текущая мысль, состояние) и `when` привязки
 * (панель активна, нет модального диалога). Модальность в `enabled` не входит:
 * палитра сама — диалог и спрашивает предикат при открытом стеке диалогов;
 * `when` проверяется только при нажатии клавиши, а `runAction` палитры его не
 * смотрит — палитра закрывается до исполнения. Поэтому `when` здесь — условие
 * СОБЫТИЯ, а не состояния команды.
 *
 * **Палитра.** Записи несут `panels`: палитра показывает их только на своей
 * панели (глобальные команды — всегда). Недоступная команда остаётся в списке
 * с положительной подсказкой (`unavailableHintKey`), а не исчезает.
 *
 * **Границы.** Только регистрация команд: раскладка панелей, элементы
 * интерфейса и прежние пути исполнения не меняются. `registerCommentCommand` и
 * стандартные copy/cut/paste не затрагиваются (вне этой задачи).
 */

import type { ActionDef, ActionPanel } from './action-registry.js';
import { ACTION_PANELS, defineActions, panelActionScope } from './action-registry.js';
import { binding, defineKeyContext, isEditableTarget, pushKeyContext } from './keymap.js';
import { hasOpenDialog } from './dialog.js';
import { isMenuOpen } from './menu.js';
import { isPopoverOpen } from './ui/popover.js';
import { store } from '../state.js';
import { currentThoughtId } from '../history.js';
import { menuAddressee } from './menu-addressee.js';
import { screenThoughtSource, screenThoughtTitle } from './screen-thought-source.js';
import {
  filterPanelCommandSet,
  type FilterPanelCommandSet,
} from './filter-panel-commands.js';
import { focusThoughtOnMap } from '../screens/active-view.js';
import { openAddDialog } from '../canvas/add-dialog.js';
import { createFocusView } from '../canvas/focus-filter-strip.js';
import {
  changeThoughtIcon,
  deleteThought,
  pickTypeForThought,
  showThoughtEvents,
  toggleThoughtActive,
} from '../canvas/context-menu.js';
import { togglePinned } from '../pinned/pins.js';
import { getRef } from '../canvas/canvas.js';
import { getCanvasCaretThought } from '../canvas/kbd-nav.js';
import { openThoughtInEditor } from '../editor/editor.js';
import {
  fitTimelapseNetwork,
  jumpTimelapseToEdge,
  openTimelapseSettings,
  takeTimelapseScreenshot,
  timelapseFitAvailable,
  timelapseJumpAvailable,
  timelapsePlaybackAvailable,
  timelapseRecordAvailable,
  timelapseScreenshotAvailable,
  timelapseSettingsAvailable,
  toggleTimelapseHideInactive,
  toggleTimelapsePlayback,
  toggleTimelapseRecord,
  toggleTimelapseShowDiary,
} from '../screens/timelapse/timelapse.js';

/** Подсказка недоступности команд мысли: нужна текущая мысль. */
const NEEDS_THOUGHT_HINT = 'commandPalette.needsThought';

/** Подсказка недоступности типового отбора: нужна мысль с типом. */
const NEEDS_THOUGHT_TYPE_HINT = 'commandPalette.needsThoughtType';

/**
 * Мысль в фокусе карты — адресат команд полосы отборов (`filter.newTyped`/
 * `filter.newCustom`): `createFocusView` работает с текущим фокусом холста.
 */
function focusedThought(): { id: string; title: string } | null {
  const focus = store.state.focus;
  if (focus === null) return null;
  return { id: focus.focused.id, title: focus.focused.title };
}

/**
 * Имя мысли по id из известных источников. Открытая в редакторе мысль несёт
 * полную сущность, «Структуры» — `structuresActiveThought` и кэш загруженных
 * строк дерева (геттер вида в `screen-thought-source.ts`, ошибка 4c0204f6),
 * фокус карты — собственное имя и соседей, а кэш облаков (`getRef`) покроет
 * остальные случаи. Неизвестное имя подписывается id — прежний контракт
 * диалогов (ошибка 89964a9b).
 */
function thoughtTitle(id: string): string {
  const target = store.state.editorTarget;
  if (target !== null && target.kind === 'thought' && target.id === id) {
    if (target.thought !== undefined) return target.thought.title;
  }
  const structuresThought = store.state.structuresActiveThought;
  if (structuresThought !== null && structuresThought.id === id) {
    return structuresThought.title;
  }
  // Имя из данных ТЕКУЩЕГО экрана: на «Структурах» это кэш строк дерева —
  // команда, исполненная по каретке, называет мысль её именем (4c0204f6).
  const screenTitle = screenThoughtTitle(store.state.activeView, id);
  if (screenTitle !== null) return screenTitle;
  const focus = store.state.focus;
  if (focus !== null) {
    if (focus.focused.id === id) return focus.focused.title;
    for (const zone of [focus.parents, focus.children, focus.siblings]) {
      const neighbour = zone.find((item) => item.id === id);
      if (neighbour !== undefined) return neighbour.title;
    }
  }
  return getRef(id)?.title ?? id;
}

/**
 * id текущей мысли ТЕКУЩЕГО вида (ошибка 6267e254). Правило адресата команд
 * мысли (решение заказчика 2026-12-05): на карте — мысль под ПОКАЗАННОЙ
 * кареткой (пунктирная рамка `.kbd-cursor`), иначе открытая в редакторе
 * (`currentThoughtId`); на «Структурах» — текущая мысль экрана (выделение →
 * каретка дерева → открытая). Ни каретки, ни открытой мысли — `null`:
 * команда недоступна со своей причиной.
 *
 * Экспорт — единый резолвер адресата глобальных команд «Перейти в комментарий»
 * и «Перейти к дневнику текущей мысли» (задача fd1ed139, п. 2 DoD): второй
 * реализации правила не заводится.
 */
export function currentThoughtIdForView(): string | null {
  // Открыто меню мысли — адресат его команд зафиксирован меню: пункт и
  // сочетание действуют на одну мысль, экранные приоритеты (выделение
  // «Структур», фокус редактора) не перебивают (ошибка 2029119a, требование
  // 3cc99fb8).
  const menuTarget = menuAddressee();
  if (menuTarget !== null) return menuTarget;
  if (store.state.activeView === 'structures') return structuresCurrentThoughtId();
  if (store.state.activeView === 'map') {
    const caret = getCanvasCaretThought();
    if (caret !== null) return caret;
  }
  return currentThoughtId();
}

/**
 * Текущая мысль «Структур» по приоритету экрана: выделение → последняя
 * открытая → текущая мысль рабочего стола. Смонтированный экран отдаёт свой
 * источник (`structuresThoughtSource`); до монтажа — те же шаги из store.
 */
function structuresCurrentThoughtId(): string | null {
  const source = screenThoughtSource('structures');
  if (source !== undefined) return source();
  const selection = store.state.selection;
  if (selection.length > 0 && selection[0] !== undefined) return selection[0];
  return store.state.structuresActiveThoughtId ?? currentThoughtId();
}

/** Текущая мысль — адресат команд контекстного меню мысли. */
function currentThought(): { id: string; title: string } | null {
  const id = currentThoughtIdForView();
  return id === null ? null : { id, title: thoughtTitle(id) };
}

/** Текущая сеть рабочего стола; `null` — открывать команду некуда. */
function currentNetworkId(): string | null {
  return store.state.networkId;
}

/** Текущая мысль панели «Структуры» — по приоритету источника экрана. */
function structuresThoughtId(): string | null {
  return currentThoughtIdForView();
}

/** Запись «панель + сочетания + предикат доступности» с общими полями. */
function panelCommand(
  id: string,
  titleKey: string,
  panel: ActionPanel | readonly ActionPanel[],
  defaultChords: readonly string[],
  enabled: () => boolean,
  unavailableHintKey?: string,
): ActionDef {
  // Одна запись может принадлежать нескольким панелям (команды мысли живут на
  // карте и «Структурах»): область записи — первая панель, привязки кладутся в
  // контекст каждой панели из `panels` (см. `initPanelCommands`).
  const panels = Object.freeze(
    typeof panel === 'string' ? [panel] : ([...panel] as ActionPanel[]),
  );
  const primary = panels[0] ?? 'map';
  const scope = panelActionScope(primary);
  return Object.freeze({
    id,
    titleKey,
    scopeTitleKey: panelScopeTitleKey(primary),
    scope,
    panels,
    defaultChords: Object.freeze([...defaultChords]),
    enabled,
    ...(unavailableHintKey === undefined ? {} : { unavailableHintKey }),
  });
}

/** Ключ названия области панели для подписи контекста (словари локалей). */
function panelScopeTitleKey(panel: ActionPanel): string {
  switch (panel) {
    case 'map':
      return 'action.scope.panelMap';
    case 'structures':
      return 'action.scope.panelStructures';
    case 'chronicle':
      return 'action.scope.panelChronicle';
    case 'timelapse':
      return 'action.scope.panelTimelapse';
    case 'publications':
      return 'action.scope.panelPublications';
    case 'activity':
      return 'action.scope.panelActivity';
  }
}

/**
 * Команды панелей в реестре (задача `d08bb4b0`). Порядок — порядок пунктов
 * контекстного меню мысли, полосы отборов и кнопок тулбаров панелей.
 */
export const PANEL_COMMAND_DEFS: readonly ActionDef[] = Object.freeze([
  // Карта мыслей: контекстное меню текущей мысли.
  // Решения заказчика 2026-12-06 (задача c2abc15f): `Insert` — добавить мысль
  // вниз (дочернюю), `Shift+Insert` — вверх (родительскую). Обе команды
  // переназначаются, видны в меню, палитре и редакторе сочетаний; формы
  // `Ctrl+Insert`/`Ctrl+Shift+Insert` и сиблинг конвенцией не назначены.
  panelCommand(
    'thought.addParent',
    'action.thought.addParent',
    ['map', 'structures'],
    ['Shift+Insert'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.addChild',
    'action.thought.addChild',
    ['map', 'structures'],
    ['Insert'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.toggleActive',
    'contextMenu.editActive',
    ['map', 'structures'],
    ['Ctrl+Alt+A'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.changeType',
    'contextMenu.editType',
    ['map', 'structures'],
    ['Ctrl+Alt+T'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.changeIcon',
    'contextMenu.editIcon',
    ['map', 'structures'],
    ['Ctrl+Alt+I'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.addAttachment',
    'contextMenu.addAttachment',
    ['map', 'structures'],
    ['Ctrl+Alt+O'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.showEvents',
    'thoughtMenu.activityForEntity',
    ['map', 'structures'],
    ['Ctrl+Alt+E'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.togglePinned',
    'action.thought.togglePinned',
    ['map', 'structures'],
    ['Ctrl+Alt+P'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.delete',
    'contextMenu.deleteRestore',
    ['map', 'structures'],
    ['Ctrl+Alt+D'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  // Карта мыслей: полоса отборов («+»).
  panelCommand(
    'filter.newTyped',
    'strip.addTypeView',
    'map',
    ['Ctrl+Alt+F'],
    () => focusedThought() !== null && store.state.focus?.focused.type_id != null,
    NEEDS_THOUGHT_TYPE_HINT,
  ),
  panelCommand(
    'filter.newCustom',
    'strip.addThoughtView',
    'map',
    ['Ctrl+Alt+Shift+F'],
    () => focusedThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  // Структуры: контекстное меню мысли «Найти на карте мыслей».
  panelCommand(
    'thought.findOnMap',
    'contextMenu.findMapThoughts',
    'structures',
    ['Ctrl+Alt+M'],
    () => structuresThoughtId() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  // Таймлапс: кнопка «Старт»/«Стоп» (требование 44ab45ce). Движок — волна 4
  // (ff013396): до его подключения команда в реестре и контексте панели есть, но
  // недоступна — предикат спрашивает `timelapsePlaybackAvailable` (как
  // `filter.apply` до монтажа панели отбора).
  panelCommand(
    'timelapse.play',
    'action.timelapse.play',
    'timelapse',
    ['Ctrl+Alt+Space'],
    () => currentNetworkId() !== null && timelapsePlaybackAvailable(),
  ),
  // Таймлапс: команды вида (волна 23, ошибка 909ebbf3, требование a78dabe1) —
  // кнопки тулбара и полосы времени теми же телами; enabled — делегаты
  // состояния экрана (история готова, движок активен и проч.).
  panelCommand(
    'timelapse.jumpStart',
    'action.timelapse.jumpStart',
    'timelapse',
    ['Ctrl+Alt+Home'],
    () => currentNetworkId() !== null && timelapseJumpAvailable(),
  ),
  panelCommand(
    'timelapse.jumpEnd',
    'action.timelapse.jumpEnd',
    'timelapse',
    ['Ctrl+Alt+End'],
    () => currentNetworkId() !== null && timelapseJumpAvailable(),
  ),
  panelCommand(
    'timelapse.recordToggle',
    'action.timelapse.recordToggle',
    'timelapse',
    ['Ctrl+Alt+V'],
    () => currentNetworkId() !== null && timelapseRecordAvailable(),
  ),
  panelCommand(
    'timelapse.screenshot',
    'action.timelapse.screenshot',
    'timelapse',
    ['Ctrl+Alt+P'],
    () => currentNetworkId() !== null && timelapseScreenshotAvailable(),
  ),
  panelCommand(
    'timelapse.settings',
    'action.timelapse.settings',
    'timelapse',
    ['Ctrl+Alt+,'],
    () => currentNetworkId() !== null && timelapseSettingsAvailable(),
  ),
  panelCommand(
    'timelapse.fitNetwork',
    'action.timelapse.fitNetwork',
    'timelapse',
    ['Ctrl+Alt+F'],
    () => currentNetworkId() !== null && timelapseFitAvailable(),
  ),
  // Настраиваемые тогглы вида (волна 23): инверсия настройки тем же путём,
  // что диалог настроек; переназначаются в группе «Таймлапс» редактора.
  panelCommand(
    'timelapse.toggleHideInactive',
    'action.timelapse.toggleHideInactive',
    'timelapse',
    ['Ctrl+Alt+H'],
    () => currentNetworkId() !== null,
  ),
  panelCommand(
    'timelapse.toggleShowDiary',
    'action.timelapse.toggleShowDiary',
    'timelapse',
    ['Ctrl+Alt+D'],
    () => currentNetworkId() !== null,
  ),
  // Публикации: кнопки тулбара «Публикация» и «Новая полка».
  panelCommand(
    'publication.create',
    'publications.new',
    'publications',
    ['Ctrl+Alt+N'],
    () => currentNetworkId() !== null,
  ),
  panelCommand(
    'publication.createShelf',
    'publications.newShelf',
    'publications',
    ['Ctrl+Alt+Shift+N'],
    () => currentNetworkId() !== null,
  ),
  // Дневник: кнопка «Добавить» (новая хроно-запись).
  panelCommand(
    'chronicle.addRecord',
    'diary.addRecord',
    'chronicle',
    ['Ctrl+Alt+R'],
    () => currentNetworkId() !== null,
  ),
  // События: кнопки обслуживания журнала («Свернуть/Обрезать до даты…»).
  // Оба пути открывают прежний диалог; обрезка без подтверждения не выполняется.
  panelCommand(
    'activity.rollup',
    'activity.toolbar.rollup',
    'activity',
    ['Ctrl+Alt+Shift+S'],
    () => currentNetworkId() !== null,
  ),
  panelCommand(
    'activity.truncate',
    'activity.toolbar.truncate',
    'activity',
    ['Ctrl+Alt+Shift+C'],
    () => currentNetworkId() !== null,
  ),
  // Панели отбора трёх экранов (ошибка 9bdf8ce3): в палитре — все кнопочные
  // команды смонтированной панели. Тела берут набор экрана из реестра
  // `lib/filter-panel-commands.ts`; панель не смонтирована — недоступна.
  panelCommand(
    'filter.apply',
    'action.filter.apply',
    ['structures', 'chronicle', 'activity', 'timelapse'],
    ['Ctrl+Enter'],
    () => filterPanelCommandSet(store.state.activeView)?.apply !== undefined,
  ),
  panelCommand(
    'filter.clear',
    'action.filter.clear',
    ['structures', 'chronicle', 'activity', 'timelapse'],
    ['Ctrl+Alt+Backspace'],
    () => filterPanelCommandSet(store.state.activeView)?.clear !== undefined,
  ),
  panelCommand(
    'filter.save',
    'action.filter.save',
    ['structures', 'chronicle', 'activity', 'timelapse'],
    ['Ctrl+Alt+S'],
    () => filterPanelCommandSet(store.state.activeView)?.save !== undefined,
  ),
  panelCommand(
    'filter.saved',
    'action.filter.saved',
    ['structures', 'chronicle', 'activity', 'timelapse'],
    ['Ctrl+Alt+L'],
    () => filterPanelCommandSet(store.state.activeView)?.openSaved !== undefined,
  ),
  panelCommand(
    'filter.commands',
    'action.filter.commands',
    ['structures'],
    ['Ctrl+Alt+K'],
    () => filterPanelCommandSet(store.state.activeView)?.commands !== undefined,
  ),
]);

/** Тела команд: каждая вызывает прежнюю функцию панели (второго экземпляра нет). */
const PANEL_COMMAND_HANDLERS: Readonly<Record<string, () => boolean>> = Object.freeze({
  'thought.addParent': () => {
    const thought = currentThought();
    if (thought === null) return false;
    void openAddDialog({ anchorId: thought.id, anchorTitle: thought.title, direction: 'parent' });
    return true;
  },
  'thought.addChild': () => {
    const thought = currentThought();
    if (thought === null) return false;
    void openAddDialog({ anchorId: thought.id, anchorTitle: thought.title, direction: 'child' });
    return true;
  },
  'thought.toggleActive': () => {
    const thought = currentThought();
    const networkId = currentNetworkId();
    if (thought === null || networkId === null) return false;
    void toggleThoughtActive(networkId, thought.id);
    return true;
  },
  'thought.changeType': () => {
    const thought = currentThought();
    const networkId = currentNetworkId();
    if (thought === null || networkId === null) return false;
    void pickTypeForThought(networkId, thought.id);
    return true;
  },
  'thought.changeIcon': () => {
    const thought = currentThought();
    const networkId = currentNetworkId();
    if (thought === null || networkId === null) return false;
    void changeThoughtIcon(networkId, thought.id);
    return true;
  },
  // «Добавить вложение» — единая последовательность со всеми входами команды
  // (ошибка c0e28ac8): мысль-адресат открывается/показывается в редакторе,
  // активна вкладка «Вложения», открыт диалог добавления. Адресат — по правилу
  // ошибки 6267e254 (каретка вида, иначе открытая мысль).
  'thought.addAttachment': () => {
    const thought = currentThought();
    if (thought === null) return false;
    openThoughtInEditor(thought.id, { tab: 'attachments', attachmentAdd: true });
    return true;
  },
  'thought.showEvents': () => {
    const thought = currentThought();
    if (thought === null) return false;
    void showThoughtEvents(thought.id, thought.title);
    return true;
  },
  'thought.togglePinned': () => {
    const thought = currentThought();
    if (thought === null) return false;
    void togglePinned(thought.id);
    return true;
  },
  'thought.delete': () => {
    const thought = currentThought();
    const networkId = currentNetworkId();
    if (thought === null || networkId === null) return false;
    void deleteThought(networkId, thought);
    return true;
  },
  'filter.newTyped': () => createFocusView('type'),
  'filter.newCustom': () => createFocusView('thought'),
  'thought.findOnMap': () => {
    const id = structuresThoughtId();
    if (id === null) return false;
    void focusThoughtOnMap(id);
    return true;
  },
  'publication.create': () => {
    // Экран панели грузится при первом исполнении: стартовый бандл не тянет
    // модуль публикаций (обратный статический импорт замкнул бы цикл с app).
    void import('../screens/publications/publications.js').then((m) => m.createPublication());
    return true;
  },
  'publication.createShelf': () => {
    void import('../screens/publications/publications.js').then((m) => m.createShelf());
    return true;
  },
  'chronicle.addRecord': () => {
    void import('../screens/chronicle/chronicle.js').then((m) => m.createChronicleRecord());
    return true;
  },
  'activity.rollup': () => {
    void import('../screens/activity/activity.js').then((m) => m.rollupActivityJournal());
    return true;
  },
  'activity.truncate': () => {
    void import('../screens/activity/activity.js').then((m) => m.truncateActivityJournal());
    return true;
  },
  'timelapse.play': () => toggleTimelapsePlayback(),
  'timelapse.jumpStart': () => jumpTimelapseToEdge('start'),
  'timelapse.jumpEnd': () => jumpTimelapseToEdge('end'),
  'timelapse.recordToggle': () => toggleTimelapseRecord(),
  'timelapse.screenshot': () => takeTimelapseScreenshot(),
  'timelapse.settings': () => openTimelapseSettings(),
  'timelapse.fitNetwork': () => fitTimelapseNetwork(),
  'timelapse.toggleHideInactive': () => toggleTimelapseHideInactive(),
  'timelapse.toggleShowDiary': () => toggleTimelapseShowDiary(),
  'filter.apply': () => runFilterPanelAction('apply'),
  'filter.clear': () => runFilterPanelAction('clear'),
  'filter.save': () => runFilterPanelAction('save'),
  'filter.saved': () => runFilterPanelAction('openSaved'),
  'filter.commands': () => runFilterPanelAction('commands'),
});

/** Кнопка панели отбора текущего вида; `false` — панель не смонтирована. */
function runFilterPanelAction(kind: keyof FilterPanelCommandSet): boolean {
  const set = filterPanelCommandSet(store.state.activeView);
  const command = set?.[kind];
  if (command === undefined) return false;
  command();
  return true;
}

/**
 * Условие СОБЫТИЯ команд мысли: клавиша не срабатывает из поля ввода и поверх
 * открытого меню/поповера (решение оркестратора к задаче c2abc15f). Палитра и
 * меню исполняют команду программно (`runAction`), где условия события не
 * применяются, — их путь не затронут.
 */
function thoughtCommandEventAllowed(event: KeyboardEvent): boolean {
  return !isEditableTarget(event.target) && !isMenuOpen() && !isPopoverOpen();
}

/** Регистрирует записи команд панелей (идемпотентно). */
export function registerPanelCommandActions(): void {
  defineActions(PANEL_COMMAND_DEFS);
}

/** Контексты панелей уже объявлены и положены в стек (init вызывается один раз). */
let initialized = false;

/**
 * Объявляет контексты панелей, кладёт их в стек и регистрирует записи.
 * Вызывается при старте клиента (`initKeyboard`): сочетания команд становятся
 * исполнимыми, палитра и редактор видят тот же реестр.
 */
export function initPanelCommands(): void {
  if (initialized) return;
  initialized = true;
  registerPanelCommandActions();
  for (const panel of ACTION_PANELS) {
    const contextId = panelActionScope(panel);
    // Запись с несколькими панелями (команды мысли) привязывается в контексте
    // каждой: `when` пропускает нажатие на чужом виде, палитра исполняет через
    // любую найденную привязку.
    const defs = PANEL_COMMAND_DEFS.filter((def) => def.panels?.includes(panel) === true);
    if (defs.length === 0) continue;
    defineKeyContext({
      id: contextId,
      bindings: defs.map((def) =>
        binding(
          def.id,
          () => PANEL_COMMAND_HANDLERS[def.id]?.() ?? false,
          // Панель активна и нет модального диалога: модальность — условие
          // события, а не состояния (в `enabled` её держать нельзя: палитра
          // спрашивает предикат, когда открыта сама). Команды мысли дополнительно
          // молчат в поле ввода и поверх меню/поповера (c2abc15f).
          (event) =>
            !hasOpenDialog() &&
            store.state.activeView === panel &&
            (def.id.startsWith('thought.') ? thoughtCommandEventAllowed(event) : true),
        ),
      ),
    });
    pushKeyContext(contextId);
  }
}

/** Тестовый слой: доступность команд и наличие тел (без побочных эффектов). */
export const panelCommandInternals = {
  defs: PANEL_COMMAND_DEFS,
  /** Адресат команд мысли в текущем виде (ошибка 6267e254). */
  currentThoughtId(): string | null {
    return currentThoughtIdForView();
  },
  /** Подпись адресата команд мысли — для тестов имён (ошибка 4c0204f6). */
  currentThoughtTitle(): string | null {
    return currentThought()?.title ?? null;
  },
  handlerIds(): readonly string[] {
    return Object.keys(PANEL_COMMAND_HANDLERS);
  },
  /**
   * Исполнить тело команды напрямую, минуя диспетчер. Тесты проверяют отказ
   * тела при отсутствии состояния (побочных эффектов нет: все ветки-гейты
   * возвращают `false` до вызова прежней функции).
   */
  run(id: string): boolean {
    return PANEL_COMMAND_HANDLERS[id]?.() ?? false;
  },
  /** Сброс признака инициализации между тестами. */
  reset(): void {
    initialized = false;
  },
};
