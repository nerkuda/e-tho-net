/**
 * Подпись сочетания пункта меню (требование `3cc99fb8` «Пункт меню показывает
 * сочетание действия реестра», ошибка 2029119a, решения заказчика и
 * оркестратора 2026-12-06).
 *
 * **Что здесь.** Единственная точка, где строка меню спрашивает реестр действий
 * о подписи: `menuActionChord(actionId)` возвращает готовую строку основного
 * ДЕЙСТВУЮЩЕГО сочетания — первую комбинацию `effectiveChords` после
 * `displayChords` (пользовательское переопределение, платформенный двойник,
 * общий `formatChord`) — или пустую строку, если подписи быть не должно.
 * Рисует её общий словарь пунктов (`lib/menu.ts`, класс `.menu-item-chord`);
 * своего форматтера и второй таблицы подписей нет (требование 6f4c3220).
 *
 * **Когда подписи нет.** Действие не зарегистрировано, это жест без
 * назначаемого сочетания, набор сочетаний пуст или команда не исполнима в
 * текущем контексте: её область и панель не активны. На экранах без привязок
 * `thought.*` («Дневник», «Публикации», «События») подпись не появляется —
 * сочетание там ничего бы не исполнило. Для команд поля комментария контекст
 * считается исполнным, только пока в стеке диспетчера лежит `comment-field`
 * (режим правки и фокус в поле).
 *
 * **Чего здесь намеренно нет.** Проверки `isActionAvailable`: недоступный по
 * состоянию пункт показывает подпись ПРИГЛУШЁННОЙ вместе со строкой (решение
 * оркестратора), а не прячет её. Для меню мысли адресат к моменту показа уже
 * сделан текущим (`lib/menu-addressee.ts`), поэтому команда исполнится на той
 * же мысли, что и пункт.
 */

import {
  ACTION_PANELS,
  COMMENT_ACTION_SCOPE,
  GLOBAL_ACTION_SCOPE,
  getAction,
  type ActionPanel,
  type RegisteredAction,
} from './action-registry.js';
import { clientPlatform, displayChords } from './chord-label.js';
import { effectiveChords, keyContextStack } from './keymap.js';
import { store } from '../state.js';

/** Исполним ли действие в текущем контексте (по области записи и панели). */
function executableHere(action: RegisteredAction): boolean {
  if (action.scope === GLOBAL_ACTION_SCOPE) return true;
  if (action.scope === COMMENT_ACTION_SCOPE) {
    return keyContextStack().includes(COMMENT_ACTION_SCOPE);
  }
  // Команды экранных панелей: активна панель, к которой привязана запись.
  // Проверка совпадает с `when` привязок `panel-commands.ts` — подпись
  // обещает ровно то нажатие, которое диспетчер пропустит.
  const view = store.state.activeView;
  if (action.panels !== undefined && action.panels.length > 0) {
    return (
      (ACTION_PANELS as readonly string[]).includes(view) &&
      action.panels.includes(view as ActionPanel)
    );
  }
  return false;
}

/**
 * Готовая подпись сочетания для строки меню; пустая строка — подписи нет
 * (у пункта без `actionId` её и не спрашивают).
 */
export function menuActionChord(actionId: string): string {
  const action = getAction(actionId);
  if (action === undefined || action.gesture === true) return '';
  if (!executableHere(action)) return '';
  const labels = displayChords(
    effectiveChords(actionId),
    clientPlatform(),
    action.defaultChords,
  );
  return labels[0] ?? '';
}
