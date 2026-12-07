/**
 * Запись живых правок перед сменой поколения рабочего пространства
 * (ошибка `b48d4737`, класс `ceb98de2`).
 *
 * **Зачем.** `openNetwork` публикует новую сеть/вкладку в store и только после
 * этого сносит прежний workspace. Правки полей, которые читают адрес и сеть в
 * момент записи (заголовок и синонимы мысли, заголовок и тело записи
 * «Дневника», inline-переименование полки публикаций, строка поиска карты),
 * срабатывают уже с НОВЫМ контекстом: правка уходит не в ту сеть либо молча
 * теряется. Поэтому перед сменой поколения:
 *
 *  1. живым редакторам отправляется запрос «правку — на запись» — событие
 *     документа `etn:flush-live-edits`. Оно нужно полям, чей фокус держит
 *     сосед по группе правки: в единой правке дневниковой записи тело в
 *     правке, а фокус — в заголовке, поэтому своего `focusout` у тела нет;
 *  2. фокус из активного поля правки переводится в `body` — штатные
 *     blur-коммиты простых полей (заголовок, синонимы, переименование) успевают
 *     отработать со старым контекстом.
 *
 * **Почему фокус в `body`, а не `blur()`.** Markdown-поле намеренно не коммитит
 * `focusout` с `relatedTarget = null` (контракт `ea9c76d3`/`e2c6c66c`:
 * программный `blur()` — не уход пользователя; снятие вложенного редактора —
 * тоже). Реальная передача фокуса в `body` даёт `focusout` с
 * `relatedTarget = body` — это штатная ветка выхода поля. `body` получает
 * `tabindex = -1`, как в панельном уровне (`lib/ui/panel-nav.ts`), иначе
 * `focus()` на нём молчит.
 */

import { isEditableTarget } from './keymap.js';

/** Событие документа: «живые правки — на запись» (перед сменой поколения). */
export const FLUSH_LIVE_EDITS_EVENT = 'etn:flush-live-edits';

/**
 * Записать живые правки и снять фокус с активного поля — ДО публикации нового
 * поколения workspace. Вызывается только когда модальных диалогов нет: их поля
 * сохраняются явными кнопками.
 */
export function flushLiveEdits(): void {
  const doc = (globalThis as { document?: Document }).document ?? null;
  if (doc === null) return;
  doc.dispatchEvent(new CustomEvent(FLUSH_LIVE_EDITS_EVENT));
  const active = doc.activeElement;
  if (active === null || active === doc.body) return;
  if (!isEditableTarget(active)) return;
  const body = doc.body as (HTMLElement & { focus?: (options?: FocusOptions) => void }) | null;
  if (body === null || body === undefined) return;
  body.tabIndex = -1;
  body.focus?.({ preventScroll: true });
}
