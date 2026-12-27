/**
 * Reader-воркер пула тяжёлых чтений (ADR bec191e6, тех.проект e29c0f00 этап 2,
 * требование 8e2fda79).
 *
 * Точка входа `worker_threads`: у каждого воркера — СВОЁ read-only соединение с
 * `data.db`, открытое с единым профилем прагм ({@link applyConnectionPragmas}) и
 * общим набором SQL-функций ({@link registerQueryFunctions}), и своим контекстом
 * слоя ({@link NetworkDb}). Воркер ничего не знает о
 * состоянии сессии: контекст (файл БД, сеть, слой, версия схемы) приходит в
 * каждой задаче {@link ReaderTask}.
 *
 * **Только чтение.** Воркер не применяет миграции, не чистит `object_locks` и
 * вообще не пишет в `main`: соединение открывается `readonly: true`, а состав
 * операций ограничен выборками (движок отбора, поиск, обходы графа, батчи
 * `resolve`/`neighbors`/`find_duplicates` и чтения комментариев — задача
 * 514dc30f). Единственный писатель сети — writer-воркер её write-пула (ADR
 * ca3a9218, `db/write-pool.ts`); запись из reader-воркера запрещена. Сторож
 * `guard-reader-pool.test.ts` не даёт появиться здесь записывающему SQL.
 *
 * Инвалидация состояния между задачами (запрет ADR «изменяемое состояние без
 * явной инвалидации»): контекст слоя переустанавливается на соединении каждой
 * задачей (`NetworkDb.useLayer` → `setupLayerContext`), а смена `schemaVersion`
 * переоткрывает соединение.
 */

import { parentPort } from 'node:worker_threads';

import type Database from 'better-sqlite3';
import DatabaseConstructor from 'better-sqlite3';

import { EtnError, type EtnErrorCode } from '@etn/shared';

import type {
  ReaderDbPingResult,
  ReaderTask,
  ReaderTaskContext,
  ReaderTaskResponse,
  ReaderThoughtsQueryResult,
  ReaderThoughtsQueryIdsResult,
} from '../contracts.js';
import { queryThoughts, queryThoughtIds } from '../domain/query-service.js';
import { findDuplicates, search } from '../domain/search-service.js';
import { subgraph, traverse } from '../domain/graph-traversal.js';
import {
  countNeighbors,
  getNeighbors,
  getThoughtsByIdsResolved,
  resolveThoughts,
  resolveThoughtsUncapped,
} from '../domain/thought-service.js';
import {
  getCommentsPreview,
  getPermanentComment,
  getVisibleComment,
  listComments,
} from '../domain/comment-service.js';
import { createBodyExpander, createBodyPresenter } from '../domain/transclusion-service.js';
import { listTasks } from '../domain/task-service.js';
import { buildTimelapseHistoryJson } from '../domain/timelapse-history-service.js';
import { buildTimelapseDiaryJson } from '../domain/timelapse-diary-service.js';
import { NetworkDb, registerQueryFunctions } from './network-db.js';
import { applyConnectionPragmas } from './pragmas.js';

/** Кэшированное соединение воркера вместе с контекстом, под который оно открыто. */
interface CachedConnection {
  ndb: NetworkDb;
  dbPath: string;
  schemaVersion: number;
}

let cached: CachedConnection | null = null;

/**
 * Открыть read-only соединение с профилем прагм и контекстом слоя.
 *
 * `openNetworkDb` здесь НЕ используется намеренно: он применяет миграции и
 * чистит `object_locks` — а это запись, запрещённая воркеру. Точка соединения,
 * профиль прагм и общие SQL-функции при этом переиспользуются: `NetworkDb` (тот
 * же конструктор с `setupLayerContext`), {@link applyConnectionPragmas} и
 * {@link registerQueryFunctions}.
 */
function openConnection(context: ReaderTaskContext): NetworkDb {
  const db: Database.Database = new DatabaseConstructor(context.dbPath, { readonly: true });
  db.pragma('foreign_keys = ON');
  applyConnectionPragmas(db);
  // Тот же набор SQL-функций, что и на главном соединении (`registerQueryFunctions`,
  // вызывается из `openNetworkDb` через `registerMigrationHelpers`): чтения зовут
  // `unicode_lower` в comment-scope keyword-поиске и `type_name_key` в запросах
  // свойств. Без них воркер падал «no such function: unicode_lower» (ошибка 883267ea).
  registerQueryFunctions(db);
  // `dataDir` передаётся явно — единый контракт контекста с write-воркером
  // (ошибка 75d37f9b): дефолт конструктора сужает границы до каталога сети.
  return new NetworkDb(db, context.networkId, context.dbPath, context.layerId, context.dataDir);
}

/** Получить соединение под контекст задачи, переоткрывая его при смене схемы. */
function connectionFor(context: ReaderTaskContext): NetworkDb {
  if (
    cached === null ||
    cached.dbPath !== context.dbPath ||
    cached.schemaVersion !== context.schemaVersion
  ) {
    cached?.ndb.close();
    cached = {
      ndb: openConnection(context),
      dbPath: context.dbPath,
      schemaVersion: context.schemaVersion,
    };
  }
  // Явная инвалидация контекста слоя: цепочка предков перечитывается на каждой
  // задаче, поэтому смена/перестройка слоёв видна чтениям воркера сразу.
  cached.ndb.useLayer(context.layerId);
  return cached.ndb;
}

/** Провести ошибку в плоский вид, переживающий границу потока. */
function toFailure(err: unknown): ReaderTaskResponse {
  if (err instanceof EtnError) {
    return {
      ok: false,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    };
  }
  // Неожиданный сбой вне домена (не-EtnError): текст ошибки и стек едут
  // отдельным полем `internal_error` — пул пишет их своим логгером (в stdio —
  // stderr), на провод уходит общий текст каталога кодов (ошибка 9cf5a6b9).
  const code: EtnErrorCode = 'INTERNAL';
  return {
    ok: false,
    error: { code, message: 'Internal server error' },
    internal_error: {
      message: err instanceof Error ? err.message : String(err),
      ...(err instanceof Error && err.stack !== undefined ? { stack: err.stack } : {}),
    },
  };
}

/**
 * Лёгкое чтение для `GET /api/v1/health` (задача 0178253c, требование
 * 0a79d9de): открыть файл `readonly: true`, прочитать `PRAGMA
 * schema_version` и закрыть соединение.
 *
 * Соединение НЕ кешируется: пинг редкий (кеш health — 1.5 с), а закрытое
 * соединение не держит файл на Windows — иначе `rmSync` временного каталога
 * после теста/удаления сети упирался бы в открытый дескриптор (класс ошибки
 * abcd3f0b). Контекст слоя не применяется: проверяется любой файл SQLite, а
 * не только `data.db` сети.
 */
function pingDatabase(dbPath: string): ReaderTaskResponse {
  let db: Database.Database | null = null;
  try {
    db = new DatabaseConstructor(dbPath, { readonly: true, fileMustExist: true });
    const rows = db.pragma('schema_version') as Array<{ schema_version: number }>;
    const result: ReaderDbPingResult = { schema_version: rows[0]?.schema_version ?? 0 };
    return { ok: true, result };
  } catch (err) {
    return toFailure(err);
  } finally {
    db?.close();
  }
}

/** Исполнить задачу на соединении воркера. Только чтение. */
function execute(task: ReaderTask): ReaderTaskResponse {
  // `db.ping` не привязан к сети и слою: соединение к файлу БД открывается
  // напрямую, `connectionFor` для него неприменим (в системной БД нет слоёв).
  if (task.op === 'db.ping') return pingDatabase(task.context.dbPath);
  const ndb = connectionFor(task.context);
  switch (task.op) {
    case 'thoughts.query': {
      const result = queryThoughts(ndb, task.payload.userId, task.payload.request, task.payload.options);
      const flat: ReaderThoughtsQueryResult = {
        items: result.items,
        total: result.total,
        has_more: result.has_more,
        next_cursor: result.next_cursor,
        directions: result.directions,
        depths: result.depths === null ? null : [...result.depths].map(([id, depth]) => ({ id, depth })),
        truncated: result.truncated,
        reason: result.reason,
        ...(result.unresolved !== undefined ? { unresolved: result.unresolved } : {}),
        ...(result.stats !== undefined ? { stats: result.stats } : {}),
      };
      return { ok: true, result: flat };
    }
    case 'thoughts.queryIds': {
      const result = queryThoughtIds(ndb, task.payload.userId, task.payload.request, task.payload.options);
      const flat: ReaderThoughtsQueryIdsResult = {
        ids: result.ids,
        total: result.total,
        has_more: result.has_more,
        next_cursor: result.next_cursor,
        ...(result.unresolved !== undefined ? { unresolved: result.unresolved } : {}),
        ...(result.stats !== undefined ? { stats: result.stats } : {}),
      };
      return { ok: true, result: flat };
    }
    case 'search.query':
      return {
        ok: true,
        result: search(
          ndb,
          task.payload.request,
          task.payload.showInactiveDefault,
          task.payload.tokenContext,
        ),
      };
    case 'graph.subgraph':
      return {
        ok: true,
        result: subgraph(ndb, task.payload.seedIds, task.payload.radius, task.payload.bounds),
      };
    case 'graph.traverse':
      return {
        ok: true,
        result: traverse(ndb, task.payload.seedIds, task.payload.direction, task.payload.bounds),
      };
    case 'thoughts.resolve':
      return {
        ok: true,
        result: task.payload.uncapped
          ? resolveThoughtsUncapped(ndb, task.payload.ids)
          : resolveThoughts(ndb, task.payload.ids),
      };
    case 'thoughts.resolveCards':
      return { ok: true, result: getThoughtsByIdsResolved(ndb, task.payload.ids) };
    case 'thoughts.neighbors': {
      // Одна задача отдаёт и страницу, и честный total: оба запроса идут на
      // одном соединении воркера и видят один контекст слоя (норма ADR).
      const { thoughtId, dir, opts, limit, offset } = task.payload;
      return {
        ok: true,
        result: {
          neighbors: getNeighbors(ndb, thoughtId, dir, { ...opts, limit, offset }),
          total: countNeighbors(ndb, thoughtId, dir, opts),
        },
      };
    }
    case 'thoughts.findDuplicates': {
      const { title, synonyms, typeIds, mode, typeId } = task.payload;
      return {
        ok: true,
        result: findDuplicates(ndb, title, synonyms, typeIds, { mode, typeId }),
      };
    }
    case 'comments.list':
      return {
        ok: true,
        result: listComments(ndb, task.payload.ownerType, task.payload.ownerId),
      };
    case 'comments.visible':
      return { ok: true, result: getVisibleComment(ndb, task.payload.commentId) };
    case 'comments.presented': {
      const comment = getVisibleComment(ndb, task.payload.commentId);
      if (comment === null) return { ok: true, result: null };
      return { ok: true, result: { ...comment, ...createBodyPresenter(ndb)(comment.body_md) } };
    }
    case 'comments.permanentPresented': {
      const comment = getPermanentComment(ndb, task.payload.ownerType, task.payload.ownerId);
      if (comment === null) return { ok: true, result: null };
      return { ok: true, result: { ...comment, ...createBodyPresenter(ndb)(comment.body_md) } };
    }
    case 'comments.previewBatch': {
      const { ownerType, ownerIds, previewChars, expandTransclusions } = task.payload;
      const expand = expandTransclusions ? createBodyExpander(ndb) : undefined;
      return {
        ok: true,
        result: ownerIds.map((ownerId) =>
          getCommentsPreview(ndb, ownerType, ownerId, previewChars, expand),
        ),
      };
    }
    case 'tasks.list':
      return { ok: true, result: listTasks(ndb, task.payload.options) };
    case 'timelapse.history':
      // Снимок метаданных истории таймлапса (операция 31f2bcdc, задача
      // 3ebe4827): читает `*_v` в контексте слоя задачи; сериализация в JSON —
      // здесь, в рабочем потоке, чтобы не занимать главный event loop.
      return { ok: true, result: { json: buildTimelapseHistoryJson(ndb) } };
    case 'timelapse.diary':
      // Дневниковые подписи таймлапса (волна 19, задача bf964f1d): читает
      // `comments_v`/`comment_targets_v` в контексте слоя задачи; сериализация
      // в JSON — здесь, в рабочем потоке.
      return { ok: true, result: { json: buildTimelapseDiaryJson(ndb) } };
    default: {
      // Исчерпывающий разбор: новый op обязан появиться выше и в контракте.
      const never: never = task;
      return { ok: false, error: { code: 'INTERNAL', message: `unknown reader op: ${String(never)}` } };
    }
  }
}

if (parentPort === null) {
  throw new Error('reader-worker must be started as a worker_threads Worker');
}

parentPort.on('message', (task: ReaderTask) => {
  let response: ReaderTaskResponse;
  try {
    response = execute(task);
  } catch (err) {
    response = toFailure(err);
  }
  parentPort?.postMessage(response);
});
