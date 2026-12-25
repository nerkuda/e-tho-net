/**
 * Контекст даты правки истории (0.18.1, задача a9928f79; ADR 5f1e4ad0).
 *
 * Пока активен вид «Таймлапс», все мутации, идущие из GUI (редактор мысли,
 * свойства, комментарии, контекстное меню облачка, «Добавить…», дневник),
 * передают серверу `edit_date` — дату ПОЗИЦИИ ползунка таймлапса, а не
 * «сегодня». На других видах контекст пуст, и поле не передаётся — даты
 * правки остаются моментом сервера.
 *
 * Значение живое только на время открытого экрана таймлапса: экран выставляет
 * его при смене позиции и сбрасывает при уходе с вида/teardown.
 */

let timelapseEditDate: string | null = null;

/** Установить дату позиции ползунка таймлапса; `null` — сбросить контекст. */
export function setTimelapseEditDate(value: string | null): void {
  timelapseEditDate = value;
}

/** Действующая дата правки истории (ISO-инстанс позиции ползунка) либо `null`. */
export function currentTimelapseEditDate(): string | null {
  return timelapseEditDate;
}

/** Подмешать `edit_date` контекста в тело мутации, если контекст активен. */
export function withTimelapseEditDate<T extends { edit_date?: string }>(input: T): T {
  const date = currentTimelapseEditDate();
  if (date === null) return input;
  return { ...input, edit_date: date };
}
