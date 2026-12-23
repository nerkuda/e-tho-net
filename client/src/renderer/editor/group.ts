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
  /**
   * Корень построенной группы (вызывается после `collapsibleSection`, а также
   * при перепривязке `rebindGroupBody`): нужен, чтобы публиковать значения в
   * шапку напрямую — в том числе когда тело снято с экрана (группа свёрнута) и
   * событие из тела до корня не всплывает (ошибка f01455ee).
   */
  onRoot?(root: HTMLElement): void;
  /** Builds the body content; may be async (loading placeholders inside). */
  buildBody(): HTMLElement | Promise<HTMLElement>;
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
  groupSpecs.set(handle.root, spec);
  // Заголовок группы — точка остановки Tab (замечание заказчика 2026-11-28,
  // задача 9f500b76): Tab выделяет группу, Enter/Space сворачивают и
  // разворачивают (клавиатура disclosure — общая, `wireDisclosureKeys` в
  // `collapsible`). Заголовки секций других экранов строятся вне этой фабрики
  // и в Tab не добавляются.
  handle.header.tabIndex = 0;
  // Корень отдан потребителю после сборки: он может публиковать в шапку
  // значения, не завися от того, построено ли тело группы (f01455ee).
  spec.onRoot?.(handle.root);
  return handle.root;
}

/**
 * Спецификация построенной группы по её корню. Хранится живой: при смене
 * сущности редактор перепривязывает построитель тела `main`-зон к новому
 * контексту (ошибка 7e99a712) — сама группа и её тело остаются на месте,
 * меняется только содержимое.
 */
const groupSpecs = new WeakMap<HTMLElement, GroupSpec>();

/**
 * Перепривязать тело построенной группы к новой сущности НЕ пересобирая
 * группу: обновляет построитель для следующих раскрытий; уже показанное тело
 * вызывающий заменяет сам. Панель «Задачи» и «Комментарий» переживают смену
 * мысли вместе со свёрнутостью, шапкой и сплиттером (ошибка 7e99a712).
 */
export function rebindGroupBody(
  root: HTMLElement,
  patch: Pick<GroupSpec, 'buildBody' | 'onBeforeHide'> & Pick<GroupSpec, 'onRoot'>,
): void {
  const spec = groupSpecs.get(root);
  if (spec === undefined) return;
  spec.buildBody = patch.buildBody;
  if (patch.onBeforeHide !== undefined) spec.onBeforeHide = patch.onBeforeHide;
  // Перепривязка — новый экземпляр экрана со своим состоянием счётчиков:
  // отдаём ему тот же корень группы и сразу повторяем его последнее значение.
  spec.onRoot = patch.onRoot;
  patch.onRoot?.(root);
}

/**
 * Публикатор счётчиков в бейдж группы: шлёт `etn:set-count` ПРЯМО на корень
 * группы, поэтому бейдж обновляется и в свёрнутой зоне, когда тело снято с
 * экрана и событие из тела до корня не всплывает (ошибка f01455ee). Корень
 * отдаёт `bind` (из `onRoot` и при перепривязке `rebindGroupBody`); последнее
 * опубликованное значение повторяется сразу. Сырой текст ошибки загрузки —
 * в подсказке (`title`) бейджа.
 */
export function createGroupCount(): {
  bind(root: HTMLElement | null): void;
  publish(text: string, error?: string | null): void;
} {
  let root: HTMLElement | null = null;
  let last: { text: string; error: string | null } | null = null;
  const apply = (): void => {
    if (root === null || last === null) return;
    const badge = root.querySelector<HTMLElement>('.ui-badge');
    if (badge !== null) badge.title = last.error ?? '';
    root.dispatchEvent(new CustomEvent('etn:set-count', { detail: last.text }));
  };
  return {
    bind(next): void {
      root = next;
      apply();
    },
    publish(text, error = null): void {
      last = { text, error };
      apply();
    },
  };
}

/**
 * Заменить кнопки шапки группы (у зоны «Задачи» они принадлежат панели строк и
 * при смене мысли пересоздаются вместе с телом). Пустой набор убирает блок
 * действий. Сама шапка, каретка и заголовок остаются на месте.
 */
export function setGroupActions(root: HTMLElement, actions: readonly HTMLElement[]): void {
  const header = root.querySelector(':scope > .group-header');
  if (header === null) return;
  let box = header.querySelector(':scope > .group-actions') as HTMLElement | null;
  if (actions.length === 0) {
    box?.remove();
    return;
  }
  if (box === null) {
    box = document.createElement('div');
    box.className = 'group-actions';
    header.append(box);
  }
  box.replaceChildren(...actions);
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
