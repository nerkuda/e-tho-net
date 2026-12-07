/**
 * Нажатие клавиши через общеклиентский диспетчер — общий помощник тестов.
 *
 * Механики клиента (каркас диалога, меню, выпадашка, лупа, предпросмотр,
 * документ публикации) переведены с собственных window-слушателей на контексты
 * диспетчера (`lib/keymap.ts`, задача 103d39f5), поэтому тесту, который раньше
 * рассылал событие по собранным оконным `keydown`-слушателям, нужно проходить
 * тот же путь, что и браузер: capture-фаза, затем bubble.
 *
 * Событие должно нести `key`/`code` и флаги модификаторов; `type: 'keyup'`
 * направляет нажатие в `keyup`-привязки. Повторное нажатие опознаётся по
 * `repeat`, а `preventDefault` обычно выставляет `defaultPrevented` — тогда
 * bubble-фаза уже не нужна (диспетчер её же и пропускает).
 */

import { dispatchKeyEvent } from '../src/renderer/lib/keymap.js';

/** Пропускает событие через обе фазы диспетчера; `true` — нажатие обработано. */
export function pressThroughDispatcher(event: Record<string, unknown>): boolean {
  const keyboardEvent = event as unknown as KeyboardEvent;
  if (dispatchKeyEvent(keyboardEvent, 'capture')) return true;
  return dispatchKeyEvent(keyboardEvent, 'bubble');
}
