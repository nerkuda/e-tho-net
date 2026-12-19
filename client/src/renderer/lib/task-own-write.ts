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
 *
 * Нахлёст записей одной записи считается счётчиком: подписчикам уходит один
 * `begin` при открытии серии и один `end` по её завершении с объединённым
 * итогом (успех любой операции и наибольшая известная ревизия). Иначе второй
 * `begin` перетирал бы снимок строк, а первый `end` снимал бы `pending` до
 * ответа второй операции (сервер её отклонит `VERSION_CONFLICT`).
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

/** Открытая серия своих записей одной записи: глубина нахлёста и итог. */
interface ActiveOwnWrite {
  depth: number;
  ok: boolean;
  version: number | null;
}

const activeWrites = new Map<string, ActiveOwnWrite>();

/** Подписаться на собственные записи строк задач; возврат — отписка. */
export function onTaskOwnWrite(listener: TaskOwnWriteListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Начало своей записи строки задачи — ДО отправки запроса (до эха события). */
export function beginTaskOwnWrite(commentId: string): void {
  const current = activeWrites.get(commentId);
  if (current !== undefined) {
    current.depth += 1;
    return;
  }
  activeWrites.set(commentId, { depth: 1, ok: false, version: null });
  const event: TaskOwnWriteEvent = { phase: 'begin', commentId };
  for (const listener of [...listeners]) listener(event);
}

/** Завершение своей записи строки задачи — ПОСЛЕ ответа (или отказа) записи. */
export function endTaskOwnWrite(commentId: string, outcome: TaskOwnWriteOutcome): void {
  const current = activeWrites.get(commentId);
  if (current === undefined) {
    emitEnd(commentId, outcome);
    return;
  }
  if (outcome.ok) current.ok = true;
  if (typeof outcome.version === 'number') {
    current.version =
      current.version === null ? outcome.version : Math.max(current.version, outcome.version);
  }
  current.depth -= 1;
  if (current.depth > 0) return;
  activeWrites.delete(commentId);
  emitEnd(commentId, { ok: current.ok, version: current.version });
}

/** Отправить подписчикам единственный `end` серии. */
function emitEnd(commentId: string, outcome: TaskOwnWriteOutcome): void {
  const event: TaskOwnWriteEvent = {
    phase: 'end',
    commentId,
    ok: outcome.ok,
    version: outcome.version ?? null,
  };
  for (const listener of [...listeners]) listener(event);
}
