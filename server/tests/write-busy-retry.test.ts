/**
 * Штатная повторная попытка при `SQLITE_BUSY` в путях записи (задача f620a296,
 * требование ae73ce96, грабли 0f672a14 и bea23155).
 *
 * В WAL отложенная транзакция `better-sqlite3` под записью соседнего соединения
 * отдаёт `SQLITE_BUSY` сразу, не дожидаясь `busy_timeout` (грабли bea23155):
 * параллельные изменяющие вызовы (MCP/REST и воркер write-пула пишут в одну
 * `data.db` разными соединениями) получали `INTERNAL: database is locked`
 * (грабли 0f672a14). Теперь внешняя попытка повторяется целиком
 * (`runWriteWithBusyRetry`), и тесты проверяют НАБЛЮДАЕМОЕ поведение на
 * настоящих файловых БД и настоящих потоках:
 *
 *   * главный поток (`runWrite`) и воркер сети успевают под кратковременной
 *     блокировкой — оба вызова успешны, `INTERNAL` не возвращается;
 *   * повтор срабатывает только по `SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT`;
 *     валидация и `VERSION_CONFLICT` уходят с первой попытки;
 *   * без частичной записи и дублей; исчерпание попыток отдаёт исходную ошибку;
 *   * повторяет только внешняя попытка (`depth === 1`), вложенная — нет;
 *   * копирование с вложениями пересоздаёт планировщик файлов на каждую попытку;
 *   * REST-путь получает тот же повтор: хелпер стоит в общей `runWrite`.
 *
 * Блокировку держит ТРЕТЬЕ соединение в отдельном `worker_threads`-потоке:
 * главный поток во время записи занят (синхронная пауза повтора не пускает
 * таймеры), поэтому снять блокировку из него нельзя. Конкуренция «воркер сети
 * против записи главного потока» дополнительно проверяется тем, что главный
 * поток держит блокировку внутри своей транзакции, а тёплый воркер пула в это
 * время повторяет запись.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Worker } from 'node:worker_threads';
import { afterEach, beforeEach, describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import {
  EtnError,
  type McpThoughtWriteParams,
  type ThoughtCopyInput,
  type ThoughtCopyItem,
} from '@etn/shared';

import type { WriteTask, WriteTaskContext, WriteThoughtCopyPayload } from '../src/contracts.js';
import { closeAll, openNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { WritePool, writeContextFor } from '../src/db/write-pool.js';
import { createAttachmentFile } from '../src/domain/attachment-service.js';
import { createThought, getThought } from '../src/domain/thought-service.js';
import { composeThoughtCopyOutcome } from '../src/domain/write-ops.js';
import {
  WRITE_BUSY_MAX_ATTEMPTS,
  runWrite,
  runWriteCore,
  runWriteWithBusyRetry,
  type WriteFx,
} from '../src/domain/write-wrapper.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';

/** True when the `better-sqlite3` native binding loads. */
function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

const ACTOR = 'busy-retry-user';
/** Размер батча: проверяется конкурентный доступ, а не пропускная способность. */
const BATCH = 4;

/** Абсолютный путь к нативному биндингу: из него `worker_threads`-держатель
 *  поднимает своё (третье) соединение с `data.db`. */
const NATIVE_BINDING = createRequire(import.meta.url).resolve('better-sqlite3');

/** Задача батч-записи мыслей: `titles` становятся мыслями батча. */
function batchTask(context: WriteTaskContext, titles: readonly string[]): WriteTask {
  const input: McpThoughtWriteParams = {
    network_id: context.networkId,
    thoughts: titles.map((title, index) => ({ ref: `t${index}`, thought: { title } })),
  };
  return { context, op: 'write.thoughts', payload: { input, actorUserId: ACTOR } };
}

/** `count` заголовков с префиксом — полезная нагрузка батча. */
function titles(prefix: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) => `${prefix}-${index}`);
}

/** Сколько мыслей с таким заголовком уже в БД. */
function countByTitle(ndb: NetworkDb, title: string): number {
  const row = ndb.prepare('SELECT COUNT(*) AS n FROM thoughts WHERE title = ?').get(title) as {
    n: number;
  };
  return row.n;
}

/** Фейковый транспорт фасада: собирает события и аудит в списки. */
function spyFx(ndb: NetworkDb): WriteFx & { emitted: Array<{ type: string; data: unknown }> } {
  const emitted: Array<{ type: string; data: unknown }> = [];
  return {
    networkId: ndb.networkId,
    userId: ACTOR,
    layerId: ndb.layerId,
    emit: (type, data) => {
      emitted.push({ type, data });
    },
    emitted,
  };
}

/**
 * Флаги держателя блокировки: `[0]` — состояние (0 старт, 1 держит, 2 отпустил),
 * `[1]` — запрос снять блокировку досрочно (иначе держится `holdMs`).
 */
interface LockHolder {
  flags: Int32Array;
  exited: Promise<{ code: number | null; error: Error | null }>;
}

/**
 * Взять `BEGIN IMMEDIATE` третьим соединением в отдельном потоке.
 *
 * `holdMs` — сколько держать блокировку; `releaseLock` снимает её раньше.
 * Соединение открывается голым `better-sqlite3` (без миграций и прагм сети):
 * это «соседний писатель», а не второй участник домена.
 */
function holdWriteLock(dbPath: string, holdMs: number): LockHolder {
  const buffer = new SharedArrayBuffer(4 * 2);
  const flags = new Int32Array(buffer);
  const worker = new Worker(
    `
    const { workerData } = require('node:worker_threads');
    const Database = require(workerData.bindingPath);
    const flags = new Int32Array(workerData.flags);
    let db = null;
    try {
      db = new Database(workerData.dbPath);
      db.pragma('busy_timeout = 2000');
      db.exec('BEGIN IMMEDIATE');
      Atomics.store(flags, 0, 1);
      Atomics.notify(flags, 0);
      const deadline = Date.now() + workerData.holdMs;
      while (Date.now() < deadline) {
        const slice = Math.min(deadline - Date.now(), 25);
        if (Atomics.wait(flags, 1, 0, slice) !== 'timed-out') break;
      }
      db.exec('ROLLBACK');
      Atomics.store(flags, 0, 2);
      Atomics.notify(flags, 0);
    } finally {
      db?.close();
    }
    `,
    {
      eval: true,
      workerData: { dbPath, holdMs, flags: buffer, bindingPath: NATIVE_BINDING },
    },
  );
  const exited = new Promise<{ code: number | null; error: Error | null }>((resolve) => {
    worker.once('error', (error) => resolve({ code: null, error }));
    worker.once('exit', (code) => resolve({ code, error: null }));
  });
  return { flags, exited };
}

/** Дождаться состояния держателя (ожидание по состоянию, не по кадрам). */
async function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return predicate();
}

/** Дождаться, пока третье соединение действительно взяло блокировку записи. */
async function waitLocked(holder: LockHolder): Promise<void> {
  assert.ok(
    await waitFor(() => Atomics.load(holder.flags, 0) === 1),
    'держатель обязан взять блокировку записи',
  );
}

/** Снять блокировку досрочно и дождаться выхода потока-держателя. */
async function releaseLock(holder: LockHolder): Promise<void> {
  Atomics.store(holder.flags, 1, 1);
  Atomics.notify(holder.flags, 1);
  await holder.exited;
}

/** Синхронная пауза главного потока: таймеры здесь не сработают — поток занят. */
const SLEEP_CELL = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms: number): void {
  Atomics.wait(SLEEP_CELL, 0, 0, ms);
}

describe(
  'повтор записи при SQLITE_BUSY',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let tmpDataDir: string;
    let ndb: NetworkDb;
    let context: WriteTaskContext;

    beforeEach(() => {
      closeAll();
      tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-busy-retry-'));
      ndb = openNetworkDb(tmpDataDir, randomUUID());
      const built = writeContextFor(ndb);
      assert.ok(built !== null, 'контекст файловой сети строится');
      context = built;
    });

    afterEach(() => {
      closeAll();
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    });

    it('главный поток: кратковременная блокировка — попытка повторяется, INTERNAL не появляется', async () => {
      const fx = spyFx(ndb);
      let attempts = 0;
      const holder = holdWriteLock(ndb.dbPath, 200);
      try {
        await waitLocked(holder);
        const created = runWrite(ndb, fx, () => {
          attempts += 1;
          // Чтение ДО записи снимает снимок WAL: попытка записи под чужим
          // писателем отдаёт SQLITE_BUSY сразу (грабли bea23155), а не ждёт
          // busy_timeout — тест проверяет именно повтор.
          ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get();
          const thought = createThought(ndb, { title: 'busy-main' }, ACTOR);
          return {
            result: thought,
            events: [{ type: 'thought.created', data: { thought } }],
          };
        });
        assert.ok(attempts > 1, `попытка обязана повториться (попыток: ${attempts})`);
        assert.equal(fx.emitted.length, 1, 'успешная попытка публикует событие ровно один раз');
        assert.equal(countByTitle(ndb, 'busy-main'), 1, 'повтор не задвоил строку');
        assert.equal(getThought(ndb, created.id)?.title, 'busy-main');
      } finally {
        await releaseLock(holder);
      }
    });

    it('исчерпание попыток: прежняя ошибка SQLite, частичной записи нет, соединение рабочее', async () => {
      const holder = holdWriteLock(ndb.dbPath, 30_000);
      let attempts = 0;
      let failure: unknown = null;
      try {
        await waitLocked(holder);
        try {
          runWrite(ndb, spyFx(ndb), () => {
            attempts += 1;
            ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get();
            return { result: createThought(ndb, { title: 'busy-exhausted' }, ACTOR) };
          });
        } catch (err) {
          failure = err;
        }
        assert.ok(failure !== null, 'запись под удержанной блокировкой обязана упасть');
        assert.equal(
          (failure as { code?: string }).code,
          'SQLITE_BUSY',
          'наружу уходит исходная ошибка SQLite (граница MCP/REST сделает из неё INTERNAL)',
        );
        assert.match((failure as Error).message, /database is locked/);
        assert.equal(attempts, WRITE_BUSY_MAX_ATTEMPTS, 'число попыток ограничено константой');
        assert.equal(countByTitle(ndb, 'busy-exhausted'), 0, 'частичной записи нет');
      } finally {
        await releaseLock(holder);
      }
      // Повторы не выводят соединение из строя: после снятия блокировки запись идёт.
      const after = runWrite(ndb, spyFx(ndb), () => ({
        result: createThought(ndb, { title: 'busy-after-lock' }, ACTOR),
      }));
      assert.equal(getThought(ndb, after.id)?.title, 'busy-after-lock');
    });

    it('прочие ошибки не повторяются: VERSION_CONFLICT и валидация уходят с первой попытки', () => {
      let attempts = 0;
      const stale = new EtnError('VERSION_CONFLICT', 'thought version mismatch');
      assert.throws(
        () =>
          runWrite(ndb, spyFx(ndb), () => {
            attempts += 1;
            throw stale;
          }),
        (err: unknown) => err === stale,
      );
      assert.equal(attempts, 1, 'VERSION_CONFLICT не повторяется');

      let validationAttempts = 0;
      assert.throws(
        () =>
          runWrite(ndb, spyFx(ndb), () => {
            validationAttempts += 1;
            throw new EtnError('VALIDATION_ERROR', 'bad input');
          }),
        (err: unknown) => err instanceof EtnError && err.code === 'VALIDATION_ERROR',
      );
      assert.equal(validationAttempts, 1, 'валидация не повторяется');
    });

    it('хелпер повторяет только SQLITE_BUSY/SQLITE_BUSY_SNAPSHOT', () => {
      for (const code of ['SQLITE_CONSTRAINT_UNIQUE', 'SQLITE_IOERR_WRITE', 'SQLITE_LOCKED']) {
        let attempts = 0;
        const err = Object.assign(new Error(`${code}: synthetic`), { code });
        assert.throws(
          () =>
            runWriteWithBusyRetry(ndb, () => {
              attempts += 1;
              throw err;
            }),
          (caught: unknown) => caught === err,
        );
        assert.equal(attempts, 1, `${code} не повторяется`);
      }
      for (const code of ['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT']) {
        let attempts = 0;
        const err = Object.assign(new Error('database is locked'), { code });
        const value = runWriteWithBusyRetry(ndb, () => {
          attempts += 1;
          if (attempts < 3) throw err;
          return 'ok';
        });
        assert.equal(value, 'ok');
        assert.equal(attempts, 3, `${code} повторяется`);
      }
    });

    it('вложенная запись не повторяется: повтор — только у внешней попытки', () => {
      let attempts = 0;
      const busy = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      assert.throws(
        () =>
          runWriteCore(
            ndb,
            { networkId: ndb.networkId, userId: ACTOR, layerId: ndb.layerId },
            () => {
              runWriteWithBusyRetry(ndb, () => {
                attempts += 1;
                throw busy;
              });
              return { result: null };
            },
          ),
        (err: unknown) => err === busy,
      );
      assert.equal(attempts, 1, 'вложенный savepoint повтор не делает');
    });

    it('воркер сети: под блокировкой задача не падает сразу — повторяет и проходит', async () => {
      const pool = new WritePool({ size: 1, taskTimeoutMs: 30_000 });
      try {
        // Прогрев: воркер поднят и его модуль загружен — первая проверяемая
        // задача начнёт исполняться сразу, не тратя окно блокировки на старт.
        await pool.run(batchTask(context, ['warmup']));

        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          let settled = false;
          const workerTitles = titles('busy-worker', BATCH);
          const workerRun = pool.run(batchTask(context, workerTitles));
          workerRun.then(
            () => {
              settled = true;
            },
            () => {
              settled = true;
            },
          );
          // Дольше одной неудачной попытки: без повтора задача уже отклонилась
          // бы `database is locked`, но бюджет повторов ещё не исчерпан.
          await new Promise((resolve) => setTimeout(resolve, 120));
          assert.equal(settled, false, 'под блокировкой задача повторяет, а не падает сразу');

          Atomics.store(holder.flags, 1, 1);
          Atomics.notify(holder.flags, 1);
          const outcome = (await workerRun) as { result: { thought_count: number } };
          assert.equal(outcome.result.thought_count, BATCH);
        } finally {
          await releaseLock(holder);
        }
        for (const title of titles('busy-worker', BATCH)) {
          assert.equal(countByTitle(ndb, title), 1, `повтор не задвоил мысль «${title}»`);
        }
        assert.equal(pool.stats().spawns, 1, 'воркер не перезапускался');
        assert.equal(pool.stats().timedOut, 0, 'это не тайм-аут');
      } finally {
        await pool.close();
      }
    });

    it('воркер сети против записи главного потока: обе записи успешны', async () => {
      const pool = new WritePool({ size: 1, taskTimeoutMs: 30_000 });
      try {
        await pool.run(batchTask(context, ['warmup-2']));
        // Главный поток захватывает блокировку записи в СВОЕЙ транзакции и
        // держит её 200 мс: тёплый воркер пула обязан упереться в неё и
        // повторить, иначе задача отклонилась бы `database is locked`.
        const raceTitles = titles('busy-race', BATCH);
        const workerRun = pool.run(batchTask(context, raceTitles));
        const mainThought = runWrite(ndb, spyFx(ndb), () => {
          ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get();
          const thought = createThought(ndb, { title: 'busy-race-main' }, ACTOR);
          sleepSync(200);
          return { result: thought };
        });
        const outcome = (await workerRun) as { result: { thought_count: number } };

        assert.equal(outcome.result.thought_count, BATCH, 'воркер дошёл до конца');
        for (const title of raceTitles) {
          assert.equal(countByTitle(ndb, title), 1, `повтор не задвоил мысль «${title}»`);
        }
        assert.equal(getThought(ndb, mainThought.id)?.title, 'busy-race-main');
        assert.equal(pool.stats().completed, 2, 'обе задачи пула завершены');
      } finally {
        await pool.close();
      }
    });

    it('копирование с вложением: повтор целиком — планировщик файлов создаётся заново', async () => {
      const source = openNetworkDb(tmpDataDir, randomUUID());
      const sourceThought = createThought(source, { title: 'Источник' }, ACTOR);
      const stored = createAttachmentFile(
        source,
        'thought',
        sourceThought.id,
        {
          title: 'План',
          mime_type: 'text/plain',
          data_base64: Buffer.from('busy retry payload').toString('base64'),
        },
        ACTOR,
      );
      assert.ok(stored.file_path !== null);

      const item = {
        source_id: sourceThought.id,
        thought: {
          title: 'Копия',
          synonyms: [],
          type: { id: null, name: null },
          icon: null,
          icon_kind: 'emoji',
          active: true,
          fg_color: null,
          bg_color: null,
          font_bold: null,
          font_italic: null,
          font_underline: null,
          font_strike: null,
        },
        attachments: [
          {
            kind: 'file',
            file_path: stored.file_path,
            file_size: stored.file_size,
            mime_type: 'text/plain',
            title: 'План',
          },
        ],
      } as unknown as ThoughtCopyItem;
      const input: ThoughtCopyInput = {
        source_network_id: source.networkId,
        parent_thought_id: '',
        thoughts: [item],
        links: [],
      };
      const payload: WriteThoughtCopyPayload = {
        input,
        actorUserId: ACTOR,
        sourceAttachmentsDir: path.join(path.dirname(source.dbPath), 'attachments'),
      };

      // Первый шаг транзакции копии — INSERT (чтения до него нет), и в WAL он
      // ждал бы busy_timeout. Ноль делает конкуренцию видимой сразу: тест
      // проверяет повтор, а не пятисекундное ожидание блокировки.
      const busyTimeout =
        (ndb.pragma('busy_timeout') as Array<{ timeout: number }>)[0]?.timeout ?? 0;
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 200);
        try {
          await waitLocked(holder);
          const outcome = composeThoughtCopyOutcome(ndb, payload);
          assert.equal(outcome.result.created_thoughts.length, 1, 'мысль скопирована один раз');
          assert.equal(outcome.files.length, 1, 'файл запланирован ровно один раз (копировальщик пересоздан)');
          assert.equal(countByTitle(ndb, 'Копия'), 1, 'повтор не задвоил мысль');
          const attachments = ndb
            .prepare('SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ? AND owner_id = ?')
            .get('thought', outcome.result.created_thoughts[0]!.id) as { n: number };
          assert.equal(attachments.n, 1, 'вложение записано один раз');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
    });
  },
);

describe(
  'REST-путь: повтор при SQLITE_BUSY',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('изменяющий запрос под кратковременной блокировкой завершается успехом, а не INTERNAL', async () => {
      const ctx = await buildRestContext();
      try {
        const holder = holdWriteLock(ctx.ndb.dbPath, 200);
        try {
          await waitLocked(holder);
          // `focus` читает мысль ДО записи отметки просмотра: в WAL попытка
          // записи отдаёт SQLITE_BUSY сразу, и без повтора маршрут ответил бы
          // 500 INTERNAL (граница REST делает INTERNAL из сырой ошибки).
          const response = await ctx.app.inject({
            method: 'POST',
            url: `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/focus`,
            headers: authHeaders(ctx),
            payload: {},
          });
          assert.equal(response.statusCode, 200, response.body);
          const viewed = ctx.ndb
            .prepare('SELECT COUNT(*) AS n FROM thought_views WHERE thought_id = ?')
            .get(ctx.homeId) as { n: number };
          assert.equal(viewed.n, 1, 'отметка просмотра записана ровно один раз');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
