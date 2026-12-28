/**
 * Дата правки истории из таймлапса (0.18.1, задача a9928f79; решение 16 ТП
 * aa432b2b; ADR 5f1e4ad0-885c-4a32-90f7-76cda4a50bce).
 *
 * Необязательное поле `edit_date` во входе мутации датирует поля истории
 * (create/update мысли и связи, свойства, постоянный комментарий, хроно-запись
 * при создании) датой позиции ползунка таймлапса вместо момента правки.
 * Без поля поведение и даты прежние — момент сервера.
 *
 * Контекст действует на время синхронного вызова записи (WeakMap по
 * соединению сети) и восстанавливается после выхода; вложенные вызовы
 * (создание мысли → свойства-дефолты → рёбра, правка → перемещение) видят тот
 * же контекст. Формат и границы:
 *   * полный ISO-8601-инстанс с явным поясом или голая дата `YYYY-MM-DD`
 *     (начало суток UTC — `normaliseInstant(..., 'start')`);
 *   * будущее (`edit_date > now` сервера) — `VALIDATION_ERROR`;
 *   * дата правки существующего объекта раньше его `created_at` приводится к
 *     `created_at`; у новой сущности своя дата появления = `edit_date`.
 */

import { EtnError } from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { normaliseInstant } from './dates.js';

/** Действующий контекст даты правки для соединения сети. */
const activeEditDates = new WeakMap<NetworkDb, string>();

/** Пара «момент в миллисекундах + ISO-строка» для поля истории. */
export interface HistoryMoment {
  nowMs: number;
  now: string;
}

/** Момент сервера (факт операции). */
export function serverMoment(): HistoryMoment {
  const nowMs = Date.now();
  return { nowMs, now: new Date(nowMs).toISOString() };
}

/**
 * Нормализовать и проверить необязательную дату правки.
 * Отсутствие/пустая строка — `undefined` (дата сервера).
 */
export function resolveEditDate(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new EtnError(
      'VALIDATION_ERROR',
      'edit_date must be a full ISO-8601 instant with an explicit offset or a bare YYYY-MM-DD date',
      { field: 'edit_date' },
    );
  }
  const iso = normaliseInstant(raw, 'edit_date', 'start');
  if (iso === null) return undefined;
  if (Date.parse(iso) > Date.now()) {
    throw new EtnError('VALIDATION_ERROR', 'edit_date must not be in the future', {
      field: 'edit_date',
      value: raw,
    });
  }
  return iso;
}

/** Ручные даты метаданных из входа правки мысли/связи (волна 24б, a1b2ea26). */
export interface MetadataDates {
  /** Явная дата создания (ISO UTC), если задана. */
  createdAt?: string;
  /** Явная дата изменения (ISO UTC), если задана. */
  updatedAt?: string;
}

/**
 * Нормализовать и проверить необязательную ручную дату метаданных
 * (`created_at` / `updated_at`, волна 24б, ошибка a1b2ea26, требование
 * 233d7c63): полный ISO-8601-инстанс с явным поясом или голая дата
 * `YYYY-MM-DD` (начало суток UTC); будущее — `VALIDATION_ERROR`; пусто —
 * `undefined` (поле не переопределяется).
 */
export function resolveMetadataDate(
  raw: unknown,
  field: 'created_at' | 'updated_at',
): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'string') {
    throw new EtnError(
      'VALIDATION_ERROR',
      `${field} must be a full ISO-8601 instant with an explicit offset or a bare YYYY-MM-DD date`,
      { field },
    );
  }
  const iso = normaliseInstant(raw, field, 'start');
  if (iso === null) return undefined;
  if (Date.parse(iso) > Date.now()) {
    throw new EtnError('VALIDATION_ERROR', `${field} must not be in the future`, {
      field,
      value: raw,
    });
  }
  return iso;
}

/** Нормализовать обе ручные даты метаданных из входа правки. */
export function resolveMetadataDates(changes: {
  created_at?: unknown;
  updated_at?: unknown;
}): MetadataDates {
  const createdAt = resolveMetadataDate(changes.created_at, 'created_at');
  const updatedAt = resolveMetadataDate(changes.updated_at, 'updated_at');
  return {
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
  };
}

/**
 * Порядок ручных дат метаданных: дата изменения не раньше даты создания.
 * Если явная дата создания не задана, сверяется с текущей `created_at` записи
 * (без ручной даты изменения порядок обеспечен моментом сервера: новая
 * `updated_at = now` не раньше не-будущей `created_at`).
 */
export function assertMetadataDatesOrder(dates: MetadataDates, currentCreatedAt: string): void {
  if (dates.updatedAt === undefined) return;
  const createdAt = dates.createdAt ?? currentCreatedAt;
  if (Date.parse(dates.updatedAt) < Date.parse(createdAt)) {
    throw new EtnError('VALIDATION_ERROR', 'updated_at must not be earlier than created_at', {
      field: 'updated_at',
      value: dates.updatedAt,
      created_at: createdAt,
    });
  }
}

/** Выполнить запись под контекстом `edit_date` (восстановить прежний контекст). */
export function withEditDate<T>(
  ndb: NetworkDb,
  editDate: string | undefined,
  fn: () => T,
): T {
  if (editDate === undefined) return fn();
  const previous = activeEditDates.get(ndb);
  activeEditDates.set(ndb, editDate);
  try {
    return fn();
  } finally {
    if (previous === undefined) activeEditDates.delete(ndb);
    else activeEditDates.set(ndb, previous);
  }
}

/** Нормализовать дату из входа мутации и выполнить запись в её контексте. */
export function withInputEditDate<T>(ndb: NetworkDb, raw: unknown, fn: () => T): T {
  return withEditDate(ndb, resolveEditDate(raw), fn);
}

/** Действующая дата правки контекста, либо `undefined`. */
export function activeEditDate(ndb: NetworkDb): string | undefined {
  return activeEditDates.get(ndb);
}

/**
 * Дата для полей истории: контекст `edit_date` либо момент сервера.
 * Используется там, где объект создаётся (новая мысль/связь/ребро).
 */
export function historyMoment(ndb: NetworkDb): HistoryMoment {
  const editDate = activeEditDates.get(ndb);
  if (editDate === undefined) return serverMoment();
  return { nowMs: Date.parse(editDate), now: editDate };
}

/** Привести дату правки к `created_at` существующего объекта. */
export function clampEditDate(editDate: string, createdAt: string): string {
  return Date.parse(editDate) < Date.parse(createdAt) ? createdAt : editDate;
}

/**
 * Дата для полей истории правки существующего объекта с известной датой
 * создания: `edit_date` не раньше `created_at`, либо момент сервера.
 */
export function clampedHistoryMoment(
  ndb: NetworkDb,
  createdAt: string,
  server: HistoryMoment = serverMoment(),
): HistoryMoment {
  const editDate = activeEditDates.get(ndb);
  if (editDate === undefined) return server;
  const effective = clampEditDate(editDate, createdAt);
  return { nowMs: Date.parse(effective), now: effective };
}

/**
 * Момент появления новой сущности: `edit_date` контекста либо переданный
 * момент операции (без даты правки — тот же момент сервера, что и операция).
 */
export function creationHistoryMoment(ndb: NetworkDb, server: HistoryMoment): HistoryMoment {
  const editDate = activeEditDates.get(ndb);
  if (editDate === undefined) return server;
  return { nowMs: Date.parse(editDate), now: editDate };
}

/**
 * Момент полей истории правки существующего объекта: без контекста — момент
 * операции (сохраняет равенство `updated_at` и дат истории), с контекстом —
 * `edit_date`, приведённый к `created_at`.
 */
export function editHistoryMoment(
  ndb: NetworkDb,
  createdAt: string | undefined,
  server: HistoryMoment,
): HistoryMoment {
  const editDate = activeEditDates.get(ndb);
  if (editDate === undefined) return server;
  if (createdAt === undefined) return { nowMs: Date.parse(editDate), now: editDate };
  return clampedHistoryMoment(ndb, createdAt, server);
}

/**
 * Дата правки владельца (мысли или связи) для `touchOwner`/`touchOwnerContent`:
 * контекст `edit_date` с приведением к `created_at` видимой строки владельца,
 * либо момент сервера.
 */
export function ownerHistoryMoment(
  ndb: NetworkDb,
  table: 'thoughts' | 'links',
  ownerId: string,
  server: HistoryMoment = serverMoment(),
): HistoryMoment {
  const editDate = activeEditDates.get(ndb);
  if (editDate === undefined) return server;
  const row = ndb
    .prepare(`SELECT created_at FROM ${table}_v WHERE id = ? LIMIT 1`)
    .get(ownerId) as { created_at: string } | undefined;
  if (row === undefined) return { nowMs: Date.parse(editDate), now: editDate };
  return clampedHistoryMoment(ndb, row.created_at, server);
}
