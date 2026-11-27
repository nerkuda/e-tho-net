/**
 * Collapsible editor group (08-ui-spec.md §6.3).
 *
 * Each group has a stable id, a header (caret, title, count badge, actions)
 * and a body. The collapsed state is kept globally per group id in
 * `store.state.collapsedGroups` (L4 `editor_collapsed_groups`, bug ee745368:
 * it is NOT per entity — switching to another thought must not restore the
 * default expansion of a group the user collapsed); the editor module
 * persists it to the local DB through the debounced
 * {@link setCollapseChangeHandler} hook.
 *
 * Механика группы — общий компонент `lib/ui/collapsible.ts` (задача
 * a57e7998): здесь остаётся только редакторская привязка состояния к
 * `store.state.collapsedGroups` и классы `group-*`. Компактные подгруппы
 * внутри вкладок и ленивые секции («Упоминания …», «Использование …»)
 * делегируют тело и счётчик тому же компоненту.
 */

import { collapsibleSection } from '../lib/ui/collapsible.js';
import type { MessageKey } from '../lib/i18n.js';
import { store } from '../state.js';

/**
 * Построенные группы по их корню: программное раскрытие из перехода к строке
 * (задача 3054fe86) не требует повторного поиска по DOM и состояния в разметке.
 */
const groupHandles = new WeakMap<HTMLElement, ReturnType<typeof collapsibleSection>>();
/** id группы по её корню — для записи свёрнутости из программного пути. */
const groupIds = new WeakMap<HTMLElement, string>();

/** Callback fired when a group is collapsed/expanded (persistence hook). */
export type CollapseChange = (groupId: string, collapsed: boolean) => void;

let collapseChange: CollapseChange | null = null;

/** Registers the collapse-persistence hook (editor module does this once). */
export function setCollapseChangeHandler(next: CollapseChange | null): void {
  collapseChange = next;
}

/** A collapsible group specification. */
export interface GroupSpec {
  /** Stable group id, e.g. `permanent`, `chrono`, `attachments`. */
  id: string;
  title: string;
  /** Optional count badge text (static). */
  count?: string;
  /** Resolves the count badge text asynchronously (shown when no static count). */
  loadCount?: () => Promise<string | undefined>;
  /**
   * Defer the count badge to the first expansion: the badge starts as `…` and
   * `loadCount` is not called until the group is expanded (08-ui-spec.md §6.7 —
   * the search itself runs only on demand). The body may also publish the
   * resolved count directly via the `etn:set-count` event.
   */
  lazyCount?: boolean;
  /** Collapsed when there is no saved per-entity preference (default: expanded). */
  defaultCollapsed?: boolean;
  /** Compact look for sub-groups (link-type sections, usage property groups). */
  compact?: boolean;
  /** Extra header buttons (right side). */
  actions?: HTMLElement[];
  /**
   * Зовётся перед снятием построенного тела с экрана (сворачивание/пересборка):
   * потребитель фиксирует недописанные значения — удалённый из документа
   * сфокусированный узел blur не получает (ошибка bfe1bc24).
   */
  onBeforeHide?(): void;
  /** Builds the body content; may be async (loading placeholders inside). */
  buildBody(): HTMLElement | Promise<HTMLElement>;
  /**
   * Группа — панель дерева F6 (элемент af1b8485, задача 02a99e32): редактор
   * объявляет её регионом с этим id и подписью. Не задано — группа остаётся
   * внутри панели редактора.
   */
  panel?: {
    id: string;
    /** Панель-родитель (редактор); не задана — корень экрана. */
    parentId?: string;
    labelKey: MessageKey;
  };
}

/**
 * Builds a collapsible group section on top of the shared `collapsibleSection`:
 * the body is built lazily on first expansion, async builders render a
 * placeholder until resolved, and a `loadCount` promise updates the badge once
 * resolved (immediately, or with `lazyCount` after the first expansion). The
 * collapsed state is read from and written back to the editor store.
 */
export function groupSection(spec: GroupSpec): HTMLElement {
  const handle = collapsibleSection({
    id: spec.id,
    title: spec.title,
    count: spec.count,
    loadCount: spec.loadCount,
    lazyCount: spec.lazyCount,
    compact: spec.compact,
    actions: spec.actions,
    getCollapsed: () => {
      const saved = store.state.collapsedGroups[spec.id];
      return saved === undefined ? spec.defaultCollapsed === true : saved;
    },
    onToggle: (collapsed) => collapseChange?.(spec.id, collapsed),
    ...(spec.onBeforeHide !== undefined ? { onBeforeHide: spec.onBeforeHide } : {}),
    classes: {
      root: 'group',
      header: 'group-header',
      title: 'group-title',
      count: 'ui-badge ui-badge--quiet',
      caret: 'group-caret',
      body: 'group-body',
      actions: 'group-actions',
    },
    buildBody: () => spec.buildBody(),
  });
  groupHandles.set(handle.root, handle);
  groupIds.set(handle.root, spec.id);
  // Заголовок группы — точка остановки Tab (замечание заказчика 2026-11-28,
  // задача 9f500b76): Tab выделяет группу, Enter/Space сворачивают и
  // разворачивают (клавиатура disclosure — общая, `wireDisclosureKeys` в
  // `collapsible`). Заголовки секций других экранов строятся вне этой фабрики
  // и в Tab не добавляются.
  handle.header.tabIndex = 0;
  return handle.root;
}

/**
 * Раскрыть/свернуть группу ПОМИМО клика по заголовку (задача 3054fe86: переход
 * к строке свойства может вести в свёрнутую группу «Свойства вне типа»).
 * По умолчанию сохранённое предпочтение пользователя не переписывается —
 * раскрытие нужно текущему переходу. `persist: true` — действие пользователя
 * (панельный уровень F6: Space/Enter/Ctrl+↑↓, задача 7a3e8ded): состояние
 * пишется в `store.state.collapsedGroups` и L4 через общий хук, иначе
 * свёрнутость не переживает перерисовку и перезагрузку клиента. Событие
 * `etn:toggled` шлётся как при клике: на нём держится раскладка панели
 * (сплиттеры/высоты групп).
 */
export function setGroupExpanded(
  root: HTMLElement,
  expanded: boolean,
  options: { persist?: boolean } = {},
): boolean {
  const handle = groupHandles.get(root);
  if (handle === undefined) return false;
  if (handle.collapsed() === !expanded) return true;
  handle.setCollapsed(!expanded);
  if (options.persist === true) {
    const groupId = groupIds.get(root);
    if (groupId !== undefined) collapseChange?.(groupId, !expanded);
  }
  root.dispatchEvent(new CustomEvent('etn:toggled', { detail: !expanded }));
  return true;
}

/**
 * Дескриптор `collapsibleSection` построенной группы: свёрнутость и смена
 * состояния. Нужен панельному дереву (задача 02a99e32): панель читает и меняет
 * свёрнутость группы, не разыскивая состояние по разметке.
 */
export function getGroupHandle(root: HTMLElement): ReturnType<typeof collapsibleSection> | null {
  return groupHandles.get(root) ?? null;
}
