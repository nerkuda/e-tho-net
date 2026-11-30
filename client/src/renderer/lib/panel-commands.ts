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
import { binding, defineKeyContext, pushKeyContext } from './keymap.js';
import { hasOpenDialog } from './dialog.js';
import { store } from '../state.js';
import { currentThoughtId } from '../history.js';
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
import { focusFromUi } from '../app.js';

/** Подсказка недоступности команд мысли: нужна текущая мысль. */
const NEEDS_THOUGHT_HINT = 'commandPalette.needsThought';

/** Подсказка недоступности типового отбора: нужна мысль с типом. */
const NEEDS_THOUGHT_TYPE_HINT = 'commandPalette.needsThoughtType';

/** Текущая мысль (фокус карты) — адресат команд контекстного меню. */
function currentThought(): { id: string; title: string } | null {
  const focus = store.state.focus;
  if (focus === null) return null;
  return { id: focus.focused.id, title: focus.focused.title };
}

/** Текущая сеть рабочего стола; `null` — открывать команду некуда. */
function currentNetworkId(): string | null {
  return store.state.networkId;
}

/** Текущая мысль панели «Структуры»: выбранная в дереве или последняя открытая. */
function structuresThoughtId(): string | null {
  return store.state.structuresActiveThoughtId ?? currentThoughtId();
}

/** Запись «панель + сочетания + предикат доступности» с общими полями. */
function panelCommand(
  id: string,
  titleKey: string,
  panel: ActionPanel,
  defaultChords: readonly string[],
  enabled: () => boolean,
  unavailableHintKey?: string,
): ActionDef {
  const scope = panelActionScope(panel);
  return Object.freeze({
    id,
    titleKey,
    scopeTitleKey: panelScopeTitleKey(panel),
    scope,
    panels: Object.freeze([panel] as ActionPanel[]),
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
  panelCommand(
    'thought.addParent',
    'action.thought.addParent',
    'map',
    ['Ctrl+Alt+U'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.addChild',
    'action.thought.addChild',
    'map',
    ['Ctrl+Alt+J'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.toggleActive',
    'contextMenu.editActive',
    'map',
    ['Ctrl+Alt+A'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.changeType',
    'contextMenu.editType',
    'map',
    ['Ctrl+Alt+T'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.changeIcon',
    'contextMenu.editIcon',
    'map',
    ['Ctrl+Alt+I'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.addAttachment',
    'contextMenu.addAttachment',
    'map',
    ['Ctrl+Alt+O'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.showEvents',
    'thoughtMenu.activityForEntity',
    'map',
    ['Ctrl+Alt+E'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.togglePinned',
    'action.thought.togglePinned',
    'map',
    ['Ctrl+Alt+P'],
    () => currentThought() !== null,
    NEEDS_THOUGHT_HINT,
  ),
  panelCommand(
    'thought.delete',
    'contextMenu.deleteRestore',
    'map',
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
    () => currentThought()?.id !== undefined && store.state.focus?.focused.type_id != null,
    NEEDS_THOUGHT_TYPE_HINT,
  ),
  panelCommand(
    'filter.newCustom',
    'strip.addThoughtView',
    'map',
    ['Ctrl+Alt+Shift+F'],
    () => currentThought() !== null,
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
  // Контекстное меню карты без своего обработчика открывает мысль в редакторе
  // (`focusFromUi`); палитра повторяет именно этот путь.
  'thought.addAttachment': () => {
    const thought = currentThought();
    if (thought === null) return false;
    void focusFromUi(thought.id);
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
});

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
    const defs = PANEL_COMMAND_DEFS.filter((def) => def.scope === contextId);
    if (defs.length === 0) continue;
    defineKeyContext({
      id: contextId,
      bindings: defs.map((def) =>
        binding(
          def.id,
          () => PANEL_COMMAND_HANDLERS[def.id]?.() ?? false,
          // Панель активна и нет модального диалога: модальность — условие
          // события, а не состояния (в `enabled` её держать нельзя: палитра
          // спрашивает предикат, когда открыта сама).
          () => !hasOpenDialog() && store.state.activeView === panel,
        ),
      ),
    });
    pushKeyContext(contextId);
  }
}

/** Тестовый слой: доступность команд и наличие тел (без побочных эффектов). */
export const panelCommandInternals = {
  defs: PANEL_COMMAND_DEFS,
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
