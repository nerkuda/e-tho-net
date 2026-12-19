/**
 * Канал «своя запись строки задачи вне компоненты панели» (ошибка `2faeff9d`).
 *
 * Строку задачи панель «Задачи и напоминания» ведёт через `mountTaskList`
 * (`lib/ui/task-list.ts`): до перечитывания снапшота она гасит эхо своей записи
 * признаком «запись в полёте» (`pendingOwnWrites`) и токеном ревизии
 * (`comment_id:version`). Операции над строкой, которые выполняются ВНЕ
 * компоненты — контекстное меню date-чипа в строке панели
 * (`editor/date-chip-menu.ts`: «Перенести на завтра/неделю/месяц», «Изменить
 * дату…»), — обязаны сообщить о себе тем же каналом: иначе эхо
 * `comment.updated` (сервер публикует его ДО ответа) приходит как чужое
 * изменение, строка сереет и держит прежний текст/подпись чипа до «Обновить».
 *
 * События синхронные, без DOM и сети; подписчиков может быть несколько
 * (панель «Дневника» и зона «Задачи» редактора мысли). Канал ничего не знает
 * о сети: подписчик сам перечитывает запись и решает, поднимать ли маркер.
 */

/** Итог своей записи строки задачи: изменилась ли запись и её новая ревизия. */
export interface TaskOwnWriteOutcome {
  /** `false` — операция не изменила запись (отказ `PATCH` или ошибка сети). */
  ok: boolean;
  /** Новая ревизия комментария-источника из ответа записи, если известна. */
  version?: number | null;
}

/** Событие канала: начало своей записи (до запроса) и её завершение (после). */
export type TaskOwnWriteEvent =
  | { phase: 'begin'; commentId: string }
  | { phase: 'end'; commentId: string; ok: boolean; version: number | null };

type TaskOwnWriteListener = (event: TaskOwnWriteEvent) => void;

const listeners = new Set<TaskOwnWriteListener>();

/** Подписаться на собственные записи строк задач; возврат — отписка. */
export function onTaskOwnWrite(listener: TaskOwnWriteListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Начало своей записи строки задачи — ДО отправки запроса (до эха события). */
export function beginTaskOwnWrite(commentId: string): void {
  const event: TaskOwnWriteEvent = { phase: 'begin', commentId };
  for (const listener of [...listeners]) listener(event);
}

/** Завершение своей записи строки задачи — ПОСЛЕ ответа (или отказа) записи. */
export function endTaskOwnWrite(commentId: string, outcome: TaskOwnWriteOutcome): void {
  const event: TaskOwnWriteEvent = {
    phase: 'end',
    commentId,
    ok: outcome.ok,
    version: outcome.version ?? null,
  };
  for (const listener of [...listeners]) listener(event);
}
