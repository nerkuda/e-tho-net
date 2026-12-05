/**
 * Рамка области-источника — декоративное кольцо поверх затемнения модального
 * диалога (задача `b6f37215`, ADR «Рамка области-источника палитры команд»).
 *
 * **Зачем отдельный элемент.** Модальный диалог затемняет экран подложкой
 * (`.dialog-backdrop`): рамка на самом контейнере поверхности под затемнением
 * бледнеет (в тёмной теме — почти не читается), а класс панельного уровня занят
 * навигацией и снимается кликом внутри диалога. Поэтому дизайн-система получает
 * самостоятельный декоративный слой: элемент живёт в подложке диалога МЕЖДУ её
 * фоном-затемнением и окном (`z-index: -1` в стековом контексте подложки) и
 * повторяет прямоугольник области-источника.
 *
 * **Геометрия.** Прямоугольник снимается с контейнера поверхности при открытии
 * и пересчитывается на `resize` окна: область не двигается, пока диалог открыт.
 * Скрытый/отсоединённый контейнер (нулевой прямоугольник) — слой скрыт, а не
 * нарисован в углу экрана. Снятие — по ЗАПОМНЕННОМУ при открытии элементу, не
 * по повторному поиску активной панели: клик внутри диалога обнуляет активную
 * панель навигационного ядра.
 *
 * **Чего элемент не делает.** Не ставит и не снимает рамку каретки и панельного
 * уровня, не управляет фокусом, не объявляет панель/регион и не участвует в
 * дереве доступности (декоративный слой без ARIA-состояний). Вид —
 * `source-frame.css`.
 */

import { div } from '../dom.js';

/** Класс декоративного кольца области-источника (вид — `source-frame.css`). */
export const SOURCE_FRAME_CLASS = 'ui-source-frame';

/** Прямоугольник видимой области в координатах окна. */
export interface SourceFrameRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Прямоугольник области-источника; `null` — области нет на экране: контейнер не
 * задан, отсоединён от документа или имеет нулевой размер (скрыт настройкой,
 * `display: none`). Нулевая проверка — единственный признак видимости: у
 * контейнера нет собственного класса скрытия, его прячет кадр вида.
 */
export function sourceFrameRect(target: HTMLElement | null): SourceFrameRect | null {
  if (target === null) return null;
  if (target.isConnected === false) return null;
  const rect = target.getBoundingClientRect();
  if (!(rect.width > 0) || !(rect.height > 0)) return null;
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/** Рукоятка рамки: декоративный слой и его жизненный цикл. */
export interface SourceFrameHandle {
  /** Слой для подложки диалога (`DialogOptions.backdropLayer`). */
  readonly element: HTMLElement;
  /** Пересчитать геометрию по запомненному контейнеру. */
  refresh(): void;
  /** Снять слой и отпустить наблюдение за окном (идемпотентно). */
  remove(): void;
}

/** Окно документа (в тестовом DOM-шиме подставляется; его может не быть). */
function viewWindow(): (Window & typeof globalThis) | null {
  return (globalThis as { window?: Window & typeof globalThis }).window ?? null;
}

/**
 * Смонтировать рамку вокруг контейнера `target` (запомненного вызывающим).
 * Элемент создаётся сразу, в документ его вставляет каркас диалога — между
 * затемнением и окном. `remove()` убирает элемент и слушатель `resize`.
 */
export function mountSourceFrame(target: HTMLElement): SourceFrameHandle {
  const element = div(SOURCE_FRAME_CLASS);
  const win = viewWindow();
  const refresh = (): void => {
    const rect = sourceFrameRect(target);
    if (rect === null) {
      element.hidden = true;
      return;
    }
    element.hidden = false;
    element.style.left = `${rect.left}px`;
    element.style.top = `${rect.top}px`;
    element.style.width = `${rect.width}px`;
    element.style.height = `${rect.height}px`;
  };
  const onResize = (): void => refresh();
  win?.addEventListener('resize', onResize);
  refresh();
  let live = true;
  return {
    element,
    refresh,
    remove(): void {
      if (!live) return;
      live = false;
      win?.removeEventListener('resize', onResize);
      element.remove();
    },
  };
}
