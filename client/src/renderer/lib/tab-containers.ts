/**
 * Контейнеры вкладок и переход по ним Alt+цифрами (требование 31980c9d,
 * задача 7cf99a14, версия 0.17.1).
 *
 * **Зачем модуль.** «Вкладки активного контейнера» — вкладки редактора,
 * разделы диалога настроек, режимы библиотеки публикаций и табы сетей — живут
 * в разных владельцах и не имеют общей модели. Клавиатурный жест у них один:
 * `Alt+<цифра>` выбирает вкладку ТОГО контейнера, в котором сейчас каретка
 * (фокус). Модуль держит единственный реестр владельцев: владелец регистрирует
 * корень, счётчик и операцию «активировать по индексу», а исполнение остаётся
 * у него (требование 31980c9d: «исполнение — у владельца контейнера»).
 *
 * **Контекст клавиш.** Девять действий `tabs.container.1…9` объявлены в реестре
 * (`app.ts`) с областью {@link TAB_CONTAINER_CONTEXT_ID}; привязки — здесь.
 * Контекст клавиш кладётся на стек, только пока фокус внутри одного из
 * зарегистрированных корней (`focusin`/`focusout` документа): вне контейнеров
 * сочетание не перехватывается вовсе. Поэтому модальный диалог, который уводит
 * фокус в собственную подложку, глушит жест без отдельной проверки, а диалог
 * настроек работает — он сам регистрирует свой корень.
 *
 * **Молчание.** Контейнер с единственной вкладкой, цифра за пределами набора и
 * фокус вне контейнеров — обработчик возвращает `false` (нажатие не съедено).
 * `Alt+9` — «последняя» вкладка набора при любом его размере (9 и больше).
 *
 * **Границы.** Модуль не знает ни одного конкретного контейнера и не трогает
 * модели экранов; он только разрешает фокус и зовёт `activate`. Второй точки
 * перехвата `keydown` нет — ADR `b420b08c`.
 */

import { binding, defineKeyContext, pushKeyContext } from './keymap.js';

/** Область действий вкладок контейнера: она же контекст их привязок. */
export const TAB_CONTAINER_CONTEXT_ID = 'tabs-container';

/** Число клавиатурных слотов: Alt+1…Alt+9 (`9` — последняя вкладка набора). */
export const TAB_CONTAINER_SLOTS = 9;

/** Владелец контейнера вкладок. */
export interface TabContainerDef {
  /**
   * Корень контейнера: фокус внутри него делает контейнер активным. Геттер,
   * потому что корень пересобирается при повторном монтировании экрана.
   * `null` — контейнера сейчас нет на экране.
   */
  root: () => HTMLElement | null;
  /** Сколько вкладок в контейнере сейчас (0 — вкладок нет). */
  count: () => number;
  /** Активировать вкладку по индексу `0 … count-1`; правило цели входа — владельца. */
  activate: (index: number) => void;
}

interface RegisteredContainer {
  def: TabContainerDef;
}

/** Зарегистрированные контейнеры в порядке регистрации (порядок неважен). */
const containers: RegisteredContainer[] = [];

/** Есть ли фокус в контейнере и контекст уже на стеке. */
let contextActive = false;
/** Функция снятия контекста с стека; `null` — контекст не на стеке. */
let releaseContext: (() => void) | null = null;
/** Слушатели `focusin`/`focusout` документа поставлены. */
let focusTracking = false;

function documentRef(): Document | null {
  if (typeof document === 'undefined') return null;
  return document;
}

/**
 * Объявляет контекст клавиш контейнеров. Вызов идемпотентен: объявление
 * повторяется перед каждым применением, поэтому сброс диспетчера в тестах не
 * оставляет жест без привязок.
 */
function ensureContext(): void {
  defineKeyContext({
    id: TAB_CONTAINER_CONTEXT_ID,
    bindings: Array.from({ length: TAB_CONTAINER_SLOTS }, (_, slot) =>
      binding(`tabs.container.${slot + 1}`, () => activateTabInFocusedContainer(slot + 1)),
    ),
  });
}

/** Глубина узла в документе: вложенный контейнер «глубже» объемлющего. */
function elementDepth(node: Element): number {
  let depth = 0;
  let current: Element | null = node;
  while (current !== null) {
    depth += 1;
    current = current.parentElement;
  }
  return depth;
}

/**
 * Контейнер, в котором сейчас фокус. Если корни вложены, активным считается
 * самый глубокий (внутренний) — фокус принадлежит ему.
 */
export function focusedTabContainer(): TabContainerDef | null {
  const doc = documentRef();
  const active = doc?.activeElement ?? null;
  if (active === null) return null;
  let found: TabContainerDef | null = null;
  let foundDepth = -1;
  for (const entry of containers) {
    const root = entry.def.root();
    if (root === null || !root.contains(active)) continue;
    const depth = elementDepth(root);
    if (depth <= foundDepth) continue;
    found = entry.def;
    foundDepth = depth;
  }
  return found;
}

/**
 * Доступен ли переход по цифрам: фокус в контейнере, у которого больше одной
 * вкладки (`enabled` записей — палитра и диспетчер видят одно и то же правило).
 */
export function hasFocusedTabContainerWithTabs(): boolean {
  const container = focusedTabContainer();
  return container !== null && container.count() >= 2;
}

/**
 * Переход по номеру вкладки активного контейнера. `false` — контейнера нет,
 * вкладок меньше двух или номера нет в наборе (нажатие не перехватывается).
 */
export function activateTabInFocusedContainer(number: number): boolean {
  const container = focusedTabContainer();
  if (container === null) return false;
  const count = container.count();
  if (count < 2 || number < 1 || number > TAB_CONTAINER_SLOTS) return false;
  const index = number === TAB_CONTAINER_SLOTS ? count - 1 : number - 1;
  if (index < 0 || index >= count) return false;
  container.activate(index);
  return true;
}

/** Ставит или снимает контекст клавиш по текущему фокусу. */
function syncActiveContainer(): void {
  const active = focusedTabContainer() !== null;
  if (active === contextActive) return;
  contextActive = active;
  if (!active) {
    releaseContext?.();
    releaseContext = null;
    return;
  }
  ensureContext();
  releaseContext ??= pushKeyContext(TAB_CONTAINER_CONTEXT_ID);
}

/** Слушатели фокуса документа — один раз на процесс. */
function installFocusTracking(): void {
  if (focusTracking) return;
  const doc = documentRef();
  if (doc === null || typeof doc.addEventListener !== 'function') return;
  focusTracking = true;
  doc.addEventListener('focusin', syncActiveContainer);
  doc.addEventListener('focusout', syncActiveContainer);
}

/**
 * Регистрирует контейнер вкладок. Возвращает отписку; её зовёт владелец при
 * снятии контейнера с экрана (teardown экрана/диалога).
 */
export function registerTabContainer(def: TabContainerDef): () => void {
  const entry: RegisteredContainer = { def };
  containers.push(entry);
  ensureContext();
  installFocusTracking();
  syncActiveContainer();
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const index = containers.indexOf(entry);
    if (index >= 0) containers.splice(index, 1);
    syncActiveContainer();
  };
}

/** Тестовый и отладочный слой модуля (в продукте не вызывается). */
export const tabContainerInternals = {
  /** Сброс реестра и контекста между тестами. */
  reset(): void {
    containers.length = 0;
    contextActive = false;
    releaseContext?.();
    releaseContext = null;
  },
  /** Пересчитать активный контейнер (в тестах фокус ставится без событий). */
  sync(): void {
    syncActiveContainer();
  },
  /** Контекст клавиш сейчас на стеке. */
  contextActive(): boolean {
    return contextActive;
  },
};
