/**
 * Мост «поле поиска → клавиатурная навигация списка» (`lib/ui`).
 *
 * **Зачем.** У списочных диалогов и пикеров поиск — ПЕРВАЯ строка (требование
 * 11ddd910): пользователь набирает запрос и дальше ждёт, что ↑/↓ поведут
 * выделение, а Enter выберет. Фокус при этом стоит в поле, а навигация списка
 * (ядро `./nav-core.ts` в фасадах `./table.ts` / `./tree.ts`) срабатывает только
 * на фокусе самого списка — стрелки и Enter в поле поиска молча пропадали
 * (ошибка 58981cf5: «в пикере свойств нет клавиатурной навигации»).
 *
 * **Что здесь.** Только ПЕРЕДАЧА нажатий: полный клавиатурный набор списка
 * (↑/↓, Home/End, PgUp/PgDn, Enter) из поля поиска уходит в штатный обработчик
 * списка ({@link SearchNavTarget.handleKey}) без второго разбора клавиш и без
 * собственных правил границ/активации — они остаются в `nav-core`/фасаде
 * (стандарт b6b2821d, ADR fadf99e0, задача 7d3e3818). Фокус остаётся в поле
 * поиска: набор запроса продолжается, а выделение и прокрутка списка видны.
 * Escape и прочие клавиши не перехватываются — ими распоряжаются поле и
 * каркас диалога.
 *
 * **Home/End и PgUp/PgDn (решение задачи 7d3e3818 по замечанию на срезе
 * элемента 2b84929e).** Эти клавиши передаются списку: из первой строки
 * поиска пользователь получает весь набор навигации списка — в том числе в
 * диалогах, где список один и фокус постоянно живёт в поиске. В однострочном
 * поле они не правят текст запроса; ←/→ по-прежнему остаются каретке.
 *
 * **←/→ и Ctrl+↑/↓ (решение задачи 15236418, для карточки компонента).**
 * ←/→ НЕ передаются: в поле поиска это клавиши каретки, и перехват ломал бы
 * набор/правку запроса (переход по колонкам доступен после ↓ — фокус
 * переходит в список клавиатурой, а выделение уже стоит на первой строке).
 * Ctrl+↑/↓ передаются: в однострочном поле они не управляют кареткой, а
 * свёрнутость полки/узла нужна и во время набора (библиотека публикаций).
 * Модификаторы идут в штатный `handleKey` фасада, поэтому `Ctrl+↓` не читается
 * как обычное «вниз».
 *
 * **Меню текущей строки — Shift+F10/ContextMenu (задача 9ccc567b, круг 2).**
 * Список, у которого единственная остановка Tab — поле поиска (редактор
 * сочетаний: строки и кнопки строки вне Tab), обязан давать клавиатурный путь
 * к операциям текущей строки. Поэтому мост передаёт меню тем же путём, что и
 * навигацию: `listSearch.menu` → штатный `handleKey` фасада, а тот зовёт
 * `adapter.onMenu(current)` (общая привязка `list.menu`). Не поддержавшая меню
 * цель просто вернёт `false` — клавиша уйдёт платформе, регрессии нет.
 *
 * **Механика.** Контекст сочетаний объявляется один раз на модуль (повторное
 * объявление того же id идемпотентно — реестр `lib/keymap.ts` не растёт с
 * каждым открытием диалога); конкретная цель нажатия ищется по `event.target`
 * в наборе активных мостов. Контекст кладётся на вершину стека на `focusin`
 * поля и снимается на `focusout` — перехват идёт через общеклиентский
 * диспетчер (ADR b420b08c): локальных слушателей keydown в клиенте нет.
 *
 * Собственных обработчиков стрелок в экранах это не разрешает: мост — часть
 * общего механизма списков, его наличие проверяет сторож `guard-list-nav`.
 */

import { binding, defineKeyContext, pushKeyContext } from '../keymap.js';
import type { NavKeyModifiers } from './nav-core.js';

/** Идентификатор контекста моста — один на клиент. */
export const SEARCH_NAV_CONTEXT_ID = 'list-search-nav';

/**
 * Клавиши, передаваемые списку: выделение, границы, перелистывание, выбор,
 * свёрнутость узла и меню текущей строки. ←/→ сюда НЕ входят — в поле поиска
 * они принадлежат каретке (см. выше).
 */
export const SEARCH_NAV_KEYS = [
  'ArrowDown',
  'ArrowUp',
  'Home',
  'End',
  'PageDown',
  'PageUp',
  'Enter',
  'Ctrl+ArrowDown',
  'Ctrl+ArrowUp',
  'Shift+F10',
  'ContextMenu',
] as const;

/** Цель моста — список, который обработает нажатие своим штатным механизмом. */
export interface SearchNavTarget {
  /**
   * Обработать клавишу так же, как при фокусе на списке (↑/↓ двигают текущую
   * строку с прокруткой, Home/End — границы, PgUp/PgDn — страница, Enter
   * активирует, Ctrl+↑/↓ сворачивают узел). `modifiers` — модификаторы
   * исходного нажатия: без них `Ctrl+↓` в фасаде не отличить от обычного
   * «вниз». `false` — клавиша списку не принадлежит.
   */
  handleKey: (key: string, modifiers?: NavKeyModifiers) => boolean;
}

/** Активные мосты: поле поиска → цель навигации. */
const targets = new WeakMap<object, SearchNavTarget>();

/** Обработчик контекста: нажатие адресуется полю-источнику события. */
function handleSearchNav(event: KeyboardEvent): boolean {
  const source = event.target as unknown;
  if (source === null || typeof source !== 'object') return false;
  const target = targets.get(source);
  if (target === undefined) return false;
  // Событие само несёт модификаторы нажатия — отдаём его как
  // `NavKeyModifiers`: они не разбираются повторно (иначе `Ctrl+↓` пришёл бы в
  // фасад обычной «вниз»).
  return target.handleKey(event.key, event);
}

/** Привязки контекста: объявление идемпотентно (повторная запись того же id). */
function ensureContext(): void {
  defineKeyContext({
    id: SEARCH_NAV_CONTEXT_ID,
    bindings: [
      binding('listSearch.down', handleSearchNav),
      binding('listSearch.up', handleSearchNav),
      // Границы и перелистывание списка — из поля поиска теми же правилами
      // ядра, что и при фокусе на списке (задача 7d3e3818): `Home`/`End` —
      // первый/последний элемент, `PageDown`/`PageUp` — страница видимого
      // списка. В однострочном поле эти клавиши текст запроса не правят.
      binding('listSearch.home', handleSearchNav),
      binding('listSearch.end', handleSearchNav),
      binding('listSearch.pageDown', handleSearchNav),
      binding('listSearch.pageUp', handleSearchNav),
      // Только «голый» Enter: Ctrl/Alt/Meta/Shift+Enter остаются каркасу
      // диалога и полю (подтверждение, вставка) — модификаторные привязки
      // здесь не размножаем (`lib/keymap-chords.ts`).
      binding('listSearch.enter', handleSearchNav),
      // Свёрнутость узла/полки доступна прямо из поиска (задача 15236418):
      // Ctrl-стрелки в поле не управляют кареткой.
      binding('listSearch.collapse', handleSearchNav),
      binding('listSearch.expand', handleSearchNav),
      // Меню текущей строки из единственной остановки Tab (задача 9ccc567b,
      // круг 2): список зовёт `onMenu(current)` — тот же путь, что
      // `Shift+F10` на самой строке.
      binding('listSearch.menu', handleSearchNav),
    ],
  });
}

/**
 * Связывает поле поиска со списком: пока фокус в поле, навигационные клавиши
 * списка (↑/↓, Home/End, PgUp/PgDn, Enter) исполняет его штатный обработчик.
 * Возвращает функцию снятия моста (снимает также контекст со стека, если поле
 * было в фокусе).
 */
export function bindSearchNav(
  search: HTMLInputElement,
  target: SearchNavTarget,
): () => void {
  ensureContext();
  targets.set(search, target);

  let releaseContext: (() => void) | null = null;
  const onFocusIn = (): void => {
    releaseContext ??= pushKeyContext(SEARCH_NAV_CONTEXT_ID);
  };
  const onFocusOut = (): void => {
    releaseContext?.();
    releaseContext = null;
  };
  search.addEventListener('focusin', onFocusIn as EventListener);
  search.addEventListener('focusout', onFocusOut as EventListener);

  return () => {
    targets.delete(search);
    releaseContext?.();
    releaseContext = null;
    search.removeEventListener('focusin', onFocusIn as EventListener);
    search.removeEventListener('focusout', onFocusOut as EventListener);
  };
}
