/**
 * Tab strip host (08-ui-spec.md §1.1, workplan Q3).
 *
 * Renders the tab strip into the workspace top row. Reads tabs from the store
 * and re-renders on changes. Wires:
 *  - tab click → `etn.tabs.activate(tabId)` (Q4 turns this into a full
 *    snapshot hydration);
 *  - "✕" click → `etn.tabs.close(tabId)`;
 *  - "+" click → opens the in-workspace network picker overlay (so the tab
 *    strip stays visible — clicking another tab or picking a network closes
 *    it);
 *  - pointer-gesture drag-reorder among the **visible** tabs (overflow tabs
 *    are not draggable in v1, see Q3 DoD).
 */
import { openNetwork } from '../../app.js';
import { t } from '../../lib/i18n.js';
import { div, el, setTooltip, span } from '../../lib/dom.js';
import { svgIcon } from '../../lib/ui/icon.js';
import { bindStripNav } from '../../lib/ui/strip-nav.js';
import { MENU_SEPARATOR, menuAction, menuSubmenu } from '../../lib/menu.js';
import { confirmDialog } from '../../lib/dialog.js';
import { etn } from '../../lib/etn.js';
import { registerTabContainer } from '../../lib/tab-containers.js';
import { resetPanelLevel } from '../../lib/ui/panel-nav.js';
import { store } from '../../state.js';
import type { TabDto } from '../../../main/ipc/contract.js';
import {
  clearTabDirty,
  clearTabInaccessible,
  pickCycledTab,
  pickNeighborTab,
  removeTab,
  upsertTab,
} from './tab-state.js';
import { beginWorkspaceTransition, endWorkspaceTransition } from '../workspace-transition.js';
import { buildOverflowButton, recomputeOverflow, type StripElements } from './tab-overflow.js';
import { wireTabDrag } from './tab-dnd.js';

/**
 * Ширина вкладки рабочего стола: одна на все — так строка выглядит ровной
 * (в отличие от адаптивных вкладок редактора, см. TabLayout).
 */
const TAB_LAYOUT = { kind: 'fixed', defaultWidth: 180, minWidth: 120 } as const;

/**
 * Mounts the tab strip into `host`. Returns the root element so the caller
 * (workspace.ts) can wire global listeners.
 */
export function mountTabStrip(host: HTMLElement): () => void {
  const root = div('tab-strip');
  // Полоса табов — одна ARIA-вкладка-полоса (требование 837badde): `tablist`,
  // табы — `tab` с `aria-selected`, ровно один Tab-стоп (roving tabindex).
  root.setAttribute('role', 'tablist');
  root.setAttribute('aria-label', t('tabs.listLabel'));
  host.append(root);
  mountedStripRoot = root;

  // Alt+цифры: полоса сетей — контейнер вкладок (требование 31980c9d, задача
  // 7cf99a14). Корень — смонтированная полоса, число вкладок — список табов,
  // исполнение — обычная активация таба; правила фокуса и молчания решает
  // `lib/tab-containers.ts`.
  const releaseTabContainer = registerTabContainer({
    root: () => (mountedStripRoot === root ? root : null),
    count: () => store.state.tabs.length,
    activate: (index) => {
      const tab = store.state.tabs[index];
      if (tab === undefined) return;
      void activateTab(tab.tab_id).then(() => focusActiveTab());
    },
  });

  const elements: StripElements<TabDto> & { reserveButton: HTMLButtonElement } = {
    root,
    visible: [],
    hidden: [],
    reserveButton: el('button', 'tab tab-plus') as HTMLButtonElement,
    overflowButton: null,
  };

  elements.reserveButton.type = 'button';
  elements.reserveButton.title = t('tabs.openNetwork');
  // Доступное имя, а не только title (требование 837badde): «+» — кнопка
  // полосы, у неё нет видимого текста.
  elements.reserveButton.setAttribute('aria-label', t('tabs.openNetwork'));
  elements.reserveButton.append(svgIcon('plus', 14));
  elements.reserveButton.addEventListener('click', () => {
    // In-workspace picker overlay (Q-bugfix): the tab strip stays visible
    // above the overlay, so clicking another tab or «+» again cancels.
    store.update({ pickerOpen: true });
  });
  root.append(elements.reserveButton);

  // Кнопка `[▾N]` для не поместившихся воркспейс-вкладок. Скрыта через
  // атрибут `hidden`; `recomputeOverflow` сбрасывает его, когда что-то не
  // влезает. CSS-класс `hidden` НЕ ставим — общий
  // `.hidden { display: none !important }` (styles.css) перебивает
  // `hidden=false` и оставляет кнопку невидимой (тот же баг, что в editor.ts).
  const overflowBtn = el('button', 'tab-overflow') as HTMLButtonElement;
  overflowBtn.type = 'button';
  overflowBtn.hidden = true;
  root.append(overflowBtn);
  elements.overflowButton = overflowBtn;

  const observer = new ResizeObserver(() => {
    recomputeOverflow(elements, store.state.tabs, TAB_LAYOUT);
  });
  observer.observe(root);

  const unsubscribe = store.subscribe(() => render(elements));

  render(elements);
  wireTabDrag(root, (orderedIds) => {
    void onReorder(orderedIds);
  });
  // Стрелки/активация/закрытие полосы — общая механика полос (`lib/ui/strip-nav`):
  // ←/→ по табам без заворота, Enter/Space — штатный клик кнопки, Delete/
  // Backspace — закрытие с подтверждением. `roving` разрешает стрелкам ходить
  // по табам с `tabindex="-1"` (один Tab-стоп на полосу, требование 837badde).
  const releaseStripNav = bindStripNav({
    root,
    items: () => stripItems(elements),
    roving: true,
    onClose: () => {
      const tabId = focusedTabId(elements);
      if (tabId === null) return false;
      void requestCloseTab(tabId);
      return true;
    },
  });
  // Roving tabindex: Tab-стоп переезжает на элемент, получивший фокус, и
  // возвращается к активному табу, когда фокус уходит из полосы (APG Tabs).
  const onFocusIn = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (target === null) return;
    applyTabStops(elements, target);
  };
  const onFocusOut = (event: Event): void => {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    if (next !== null && root.contains(next)) return;
    applyTabStops(elements, null);
  };
  root.addEventListener('focusin', onFocusIn as EventListener);
  root.addEventListener('focusout', onFocusOut as EventListener);
  void refreshTabs();

  // Release the store subscription and the ResizeObserver on workspace
  // teardown — otherwise each network open adds another live subscriber
  // (ошибка 37b713de).
  return () => {
    root.removeEventListener('focusin', onFocusIn as EventListener);
    root.removeEventListener('focusout', onFocusOut as EventListener);
    releaseStripNav();
    releaseTabContainer();
    if (mountedStripRoot === root) mountedStripRoot = null;
    unsubscribe();
    observer.disconnect();
  };
}

/** Элементы полосы в порядке слева→вправо: табы, «+», видимый «▾N». */
function stripItems(
  elements: StripElements<TabDto> & { reserveButton: HTMLButtonElement },
): HTMLElement[] {
  const items: HTMLElement[] = [...elements.visible];
  if (elements.overflowButton !== null && elements.overflowButton.hidden !== true) {
    items.push(elements.overflowButton);
  }
  items.push(elements.reserveButton);
  return items;
}

/** id таба, на котором сейчас фокус (или `null`). */
function focusedTabId(
  elements: StripElements<TabDto> & { reserveButton: HTMLButtonElement },
): string | null {
  const active = (globalThis as { document?: { activeElement?: Element | null } }).document
    ?.activeElement;
  if (active === null || active === undefined) return null;
  for (const button of elements.visible) {
    if (button === active || button.contains(active)) return button.dataset['tabId'] ?? null;
  }
  return null;
}

/**
 * Roving tabindex: ровно один Tab-стоп на полосу. `stop` — узел, получивший
 * фокус; `null` — вернуть стоп на активный таб (фокуса в полосе нет). Стоп —
 * табы, «+» и «▾N»: остальные получают `tabindex="-1"` и остаются достижимы
 * стрелками (`bindStripNav` с `roving`).
 */
function applyTabStops(
  elements: StripElements<TabDto> & { reserveButton: HTMLButtonElement },
  stop: Element | null,
): void {
  const activeId = store.state.activeTabId;
  const activeButton = elements.visible.find((b) => b.dataset['tabId'] === activeId) ?? null;
  const stopTabId =
    stop !== null && stop.closest('.tab[data-tab-id]') !== null
      ? ((stop.closest('.tab[data-tab-id]') as HTMLElement).dataset['tabId'] ?? null)
      : null;
  const stopIsPlus = stop !== null && stop === elements.reserveButton;
  const stopIsOverflow = stop !== null && stop === elements.overflowButton;
  for (const button of elements.visible) {
    const isStop =
      stopTabId !== null ? button.dataset['tabId'] === stopTabId : button === activeButton;
    button.tabIndex = isStop ? 0 : -1;
  }
  const hasTabStop = stopTabId !== null || activeButton !== null;
  elements.reserveButton.tabIndex = stopIsPlus || !hasTabStop ? 0 : -1;
  if (elements.overflowButton !== null) {
    elements.overflowButton.tabIndex = stopIsOverflow ? 0 : -1;
  }
}

/** Pulls the latest tab list from main and merges into the store. */
export async function refreshTabs(): Promise<void> {
  try {
    const tabs = await etn.tabs.list();
    store.update({ tabs });
  } catch {
    // Disconnected — store keeps its current tabs.
  }
}

/** Re-renders the strip based on the current `store.tabs`. */
function render(elements: StripElements<TabDto> & { reserveButton: HTMLButtonElement }): void {
  const tabs = store.state.tabs;
  const activeId = store.state.activeTabId;
  const dirty = store.state.dirtyTabIds;
  const inaccessible = store.state.inaccessibleTabIds;
  const pickerOpen = store.state.pickerOpen;
  // Фокус полосы не теряется при пересборке кнопок (требование 837badde):
  // запоминаем таб под фокусом и возвращаем фокус на его новую кнопку.
  const focusedBefore = focusedTabId(elements);

  // Clear existing tab buttons (keep + and overflow).
  for (const button of elements.visible) {
    button.remove();
  }
  elements.visible = [];

  for (const tab of tabs) {
    const button = buildTabButton(tab, {
      // Hide the active-tab highlight while the picker is open — the «+»
      // button carries the focus instead.
      active: !pickerOpen && tab.tab_id === activeId,
      dirty: dirty.has(tab.tab_id),
      inaccessible: inaccessible.has(tab.tab_id),
    });
    elements.visible.push(button);
    elements.root.insertBefore(button, elements.reserveButton);
  }

  // The «+» mirrors the picker's open state with a pressed look.
  elements.reserveButton.classList.toggle('tab-active', pickerOpen);

  recomputeOverflow(elements, tabs, TAB_LAYOUT);
  if (elements.overflowButton !== null) {
    // `buildOverflowButton` отсоединяет старую ноду через `replaceWith` и
    // возвращает свежий клон — сохраняем ссылку, чтобы последующие вызовы
    // `recomputeOverflow` обновляли именно DOM-кнопку, а не висящий в
    // памяти отсоединённый оригинал. Передаём getter `() => elements.hidden`,
    // а не сам массив: обработчик читает актуальный список на момент клика,
    // иначе при первом ренде до того, как `recomputeOverflow` обновит
    // `elements.hidden`, в дропдауне окажется пустой снимок.
    elements.overflowButton = buildOverflowButton(elements.overflowButton, () => elements.hidden, {
      // Пункт меню на скрытую вкладку: Enter/клик активирует её — тот же
      // состав, что у видимых кнопок полосы, но через общее меню (задача
      // 611d47d1): стрелки/Enter/Esc дают клавиатурный профиль фабрики.
      toMenuItem: (tab) =>
        menuAction(networkLabel(tab.network_id), () => void activateTab(tab.tab_id)),
      // Закрытие скрытой вкладки — действием над списком, а не второй кнопкой
      // в строке: строка меню — сама кнопка, вложенные кнопки в ней недопустимы.
      extraItems: () => {
        const hidden = elements.hidden;
        if (hidden.length === 0) return [];
        return [
          MENU_SEPARATOR,
          menuSubmenu(
            t('tabs.closeTab'),
            hidden.map((tab) =>
              menuAction(networkLabel(tab.network_id), () => void closeTab(tab.tab_id), {
                danger: true,
              }),
            ),
          ),
        ];
      },
    });
  }

  // Roving tabindex и возврат фокуса — после пересборки: таб под фокусом
  // получает `tabindex="0"` и фокус обратно, иначе — активный таб.
  const restored =
    focusedBefore === null
      ? null
      : (elements.visible.find((b) => b.dataset['tabId'] === focusedBefore) ?? null);
  applyTabStops(elements, restored);
  if (restored !== null) restored.focus();
}

/** Builds the button element for one tab. */
function buildTabButton(
  tab: TabDto,
  flags: { active: boolean; dirty: boolean; inaccessible: boolean },
): HTMLButtonElement {
  const button = el('button', 'tab') as HTMLButtonElement;
  button.type = 'button';
  button.dataset['tabId'] = tab.tab_id;
  // ARIA вкладки (требование 837badde): полоса — `tablist`, таб — `tab` с
  // `aria-selected`; `tabindex` полосы роутится в `applyTabStops` (один Tab-стоп).
  button.setAttribute('role', 'tab');
  button.setAttribute('aria-selected', flags.active ? 'true' : 'false');
  button.tabIndex = flags.active ? 0 : -1;
  if (flags.active) button.classList.add('tab-active');
  if (flags.inaccessible) button.classList.add('tab-inaccessible');
  if (flags.dirty) button.classList.add('tab-dirty');

  const label = networkLabel(tab.network_id);
  const title = el('span', 'tab-title', label);
  if (flags.dirty) title.prepend(span('* ', 'tab-marker'));

  // «✕» — не отдельный Tab-стоп (требование 837badde): внутри таба одна
  // остановка Tab, крестик достижим мышью и клавишей закрытия (Delete/
  // Backspace), поэтому он `tabindex="-1"` и не перехватывает Tab.
  const closeBtn = el('button', 'tab-close') as HTMLButtonElement;
  closeBtn.type = 'button';
  closeBtn.tabIndex = -1;
  closeBtn.title = t('tabs.closeTab');
  closeBtn.setAttribute('aria-label', t('tabs.closeTab'));
  closeBtn.append(svgIcon('x', 12));
  closeBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    void closeTab(tab.tab_id);
  });

  button.append(title, closeBtn);
  button.addEventListener('click', () => {
    void activateTab(tab.tab_id);
  });
  setTooltip(button, flags.inaccessible ? t('tabs.networkUnavailable') : label);
  return button;
}

/**
 * Human label for a tab — the network's `display_name` if known, else a
 * truncated network id (during the brief window before `networkList` is
 * populated, e.g. right after boot).
 */
function networkLabel(networkId: string): string {
  const found = store.state.networkList.find((n) => n.id === networkId);
  if (found !== undefined) return found.display_name;
  return networkId.length <= 8 ? networkId : `${networkId.slice(0, 8)}…`;
}

/**
 * Activates a tab. The actual snapshot hydration (loading the tab's stored
 * focus / view / filters, re-initialising the canvas and views) lives in
 * `app.openNetwork` — we just route through it with the right `tabId` so
 * the per-tab fields on the `tabs` row win over the legacy L4 keys.
 *
 * An inaccessible tab (Q5, 08-ui-spec.md §1.1) is switched to WITHOUT loading
 * its network: the workspace placeholder «Нет доступа к сети» covers the body
 * (its visibility follows `activeTabId` ∈ `inaccessibleTabIds`), the previous
 * workspace state stays beneath it, and closing the tab or picking another
 * one is the way out. Before 8efd5cf8 the failed `openNetwork` was swallowed
 * here, so the click on a marked-but-dead tab did nothing at all.
 *
 * Exported for unit tests.
 */
export async function activateTab(tabId: string): Promise<void> {
  // Активация вкладки не выбрасывает фокус в `body` (требование 837badde):
  // открытие сети пересобирает workspace вместе с полосой табов, и без
  // возврата фокуса клавиатурный пользователь после Enter на вкладке теряет
  // место в обходе. Возвращаем фокус только если он был в полосе — фокус
  // рабочей области не перехватываем.
  const wasInStrip = stripHasFocus();
  // Picking any tab closes the picker — the user opened it via «+», clicking
  // elsewhere (including the «+» again) is their way to dismiss.
  store.update({ pickerOpen: false });

  const target = store.state.tabs.find((t) => t.tab_id === tabId);
  if (target === undefined) return;
  // Q5/8efd5cf8: the network is known to be unavailable — switch the active
  // tab so the placeholder shows; do not attempt `openNetwork` (its failure
  // would be swallowed below, turning the click into a silent no-op).
  if (store.state.inaccessibleTabIds.has(tabId)) {
    store.update({ activeTabId: tabId });
    return;
  }
  const sameTab = store.state.activeTabId === tabId;
  const sameNetwork = store.state.networkId === target.network_id;
  if (sameTab && sameNetwork) {
    clearTabDirty(tabId);
    return;
  }

  try {
    await openNetworkTab(target.network_id, tabId);
    clearTabDirty(tabId);
  } catch {
    // ignore — workspace stays on its current state if the switch fails
  }
  // Возврат фокуса — после пересборки workspace (требование 837badde): новый
  // `tab-strip` уже отрисован с `aria-selected` на активной вкладке.
  if (wasInStrip) focusActiveTab();
}

/** Фокус сейчас внутри полосы табов? (тесты без `document` — «нет».) */
function stripHasFocus(): boolean {
  const doc = (globalThis as { document?: Document }).document;
  const active = doc?.activeElement ?? null;
  const closest = active as (Element & { closest?: (selector: string) => Element | null }) | null;
  if (closest === null || typeof closest.closest !== 'function') return false;
  return closest.closest('.tab-strip') !== null;
}

/** Корень смонтированной полосы: одна на workspace, нужна для возврата фокуса. */
let mountedStripRoot: HTMLElement | null = null;

/** Поставить DOM-фокус на активную вкладку текущей полосы (если она есть). */
function focusActiveTab(): void {
  if (mountedStripRoot === null) return;
  const buttons = Array.from(mountedStripRoot.querySelectorAll<HTMLElement>('.tab'));
  const active = buttons.find((button) => button.getAttribute('aria-selected') === 'true');
  active?.focus();
}

/**
 * Ctrl+Tab / Ctrl+Shift+Tab — цикл табов открытых сетей (требование d62078ac,
 * действие `tabs.network.next`/`tabs.network.prev`, задача 7cf99a14).
 *
 * Работает откуда угодно, включая поля ввода: сочетание глобальное и сеть
 * «главнее» локальных контейнеров. Переход вперёд — следующий таб, назад —
 * предыдущий, по кругу. Панельный уровень прежней вкладки сбрасывается: у новой
 * вкладки свой лес панелей. Каретка после переключения — на активном табе новой
 * вкладки (roving-стоп полосы), даже если до нажатия фокус был в поле
 * комментария: полосы не входят в обход F6, и это единственный клавиатурный
 * след переключения.
 *
 * `false` — табов меньше двух: нажатие не перехватывается (требование d62078ac).
 */
export function cycleNetworkTab(direction: 1 | -1): boolean {
  const target = pickCycledTab(store.state.tabs, store.state.activeTabId, direction);
  if (target === null) return false;
  resetPanelLevel();
  void activateTab(target.tab_id).then(() => focusActiveTab());
  return true;
}

/**
 * Loads the workspace for `tabId` and switches the active tab. Wraps
 * `etn.tabs.activate` (touch the row in local DB) with the renderer's
 * `openNetwork` so the canvas/views hydrate from the tab's snapshot.
 */
async function openNetworkTab(networkId: string, tabId: string): Promise<void> {
  // Окно смены поколения workspace (ошибка f1febdfc): между `tabs.activate` и
  // публикацией новой вкладки в DOM ещё прежнее пространство — клик по
  // закладке вида в нём запоминается и применяется к новой вкладке.
  const transition = beginWorkspaceTransition();
  try {
    await etn.tabs.activate(tabId).catch(() => undefined);
    const fresh = store.state.tabs.find((t) => t.tab_id === tabId);
    if (fresh !== undefined) upsertTab(fresh);
    await openNetwork(networkId, tabId);
  } finally {
    endWorkspaceTransition(transition);
  }
}

/**
 * Closes a tab via IPC and removes it from the store. If the closed tab was
 * active, activates a neighbour — left first, else right (bug cace2597):
 * `removeTab` only resets `activeTabId` to `null`, so without this the
 * just-closed network's workspace stayed on screen with nothing pointing at
 * it. No neighbour left (last tab closed) opens the network picker, same as
 * clicking «+».
 *
 * A failed IPC call does not abort the local close (ошибка 01dd88f4): the UI
 * route must still drop the tab, pick a neighbour and hide the «Нет доступа к
 * сети» placeholder. The row left in `local.db` reconciles on the next tab
 * list refresh; leaving the strip stuck is worse than a brief divergence.
 *
 * Exported for unit tests.
 */
export async function closeTab(tabId: string): Promise<void> {
  // Фокус после закрытия не уезжает в `body` (требование 837badde): закрытие
  // пересобирает полосу, а затем активирует соседнюю вкладку; клавиатурный
  // пользователь должен остаться в полосе. Запоминаем до закрытия.
  const wasInStrip = stripHasFocus();
  const wasActive = store.state.activeTabId === tabId;
  const tabsBeforeClose = store.state.tabs;
  const closedIndex = tabsBeforeClose.findIndex((t) => t.tab_id === tabId);
  try {
    await etn.tabs.close(tabId);
  } catch {
    // Сбой IPC не должен ломать UI-поток (ошибка 01dd88f4).
  } finally {
    removeTab(tabId);
  }
  clearTabInaccessible(tabId);
  if (!wasActive || closedIndex === -1) {
    if (wasInStrip) focusActiveTab();
    return;
  }
  const neighbor = pickNeighborTab(tabsBeforeClose, closedIndex);
  if (neighbor !== null) {
    await activateTab(neighbor.tab_id);
  } else {
    store.update({ pickerOpen: true });
  }
  if (wasInStrip) focusActiveTab();
}

/**
 * Закрытие вкладки с клавиатуры — всегда с подтверждением (требование
 * 837badde): Delete/Backspace на табе и глобальный Ctrl+W открывают модальный
 * диалог «Закрыть вкладку сети <имя>?»; Enter подтверждает, Escape отменяет.
 * «✕» мышью закрывает сразу, без диалога.
 */
export async function requestCloseTab(tabId: string): Promise<void> {
  const tab = store.state.tabs.find((candidate) => candidate.tab_id === tabId);
  if (tab === undefined) return;
  const confirmed = await confirmDialog(
    t('tabs.closeConfirmTitle', networkLabel(tab.network_id)),
    t('tabs.closeConfirmMessage'),
    false,
    t('actions.close'),
  );
  if (!confirmed) return;
  await closeTab(tabId);
}

/**
 * Ctrl+W (глобальное действие реестра): закрытие активной вкладки с тем же
 * подтверждением. `false` — активной вкладки нет, нажатие не обработано.
 */
export function requestCloseActiveTab(): boolean {
  const id = store.state.activeTabId;
  if (id === null) return false;
  void requestCloseTab(id);
  return true;
}

/**
 * Reorder handler invoked by the DnD module on commit. The drag layer has
 * already updated DOM order — we send the new id order to main and re-fetch.
 */
async function onReorder(orderedIds: string[]): Promise<void> {
  try {
    await etn.tabs.reorder(orderedIds);
    await refreshTabs();
  } catch {
    // best effort — UI keeps current order
  }
}
