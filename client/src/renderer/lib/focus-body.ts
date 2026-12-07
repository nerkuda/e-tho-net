/**
 * Перевод DOM-фокуса в `body` — одна реализация на два потребителя:
 * панельный уровень (`lib/ui/panel-nav.ts`, требование `7cf92fd8`) и правило
 * записи живых правок перед сменой поколения workspace (`lib/field-exit.ts`,
 * ошибка `b48d4737`, класс `ceb98de2`).
 *
 * **Почему именно `body`, а не `blur()`.** Программный `blur()` — не уход
 * пользователя: markdown-поле намеренно не коммитит `focusout` с
 * `relatedTarget = null` (контракт `ea9c76d3`/`e2c6c66c`). Реальная передача
 * фокуса в `body` даёт `focusout` с `relatedTarget = body` — штатная ветка
 * выхода поля. `body` получает `tabindex = -1`, иначе `focus()` на нём молчит.
 *
 * Документ без `body` (тестовый шим) — снимаем фокус с текущего узла.
 */
export function focusDocumentBody(): void {
  const doc = (globalThis as { document?: Document }).document ?? null;
  const body = doc?.body as (HTMLElement & { focus?: (options?: FocusOptions) => void }) | null;
  if (body !== null && body !== undefined) {
    body.tabIndex = -1;
    body.focus?.({ preventScroll: true });
    return;
  }
  (doc?.activeElement as HTMLElement | null)?.blur?.();
}
