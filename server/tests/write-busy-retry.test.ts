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
 *   * sync-путь фасада (`poolable: false`) повторяет попытку так же, как воркер:
 *     батч `runThoughtsWrite`, создание `runThoughtCreate` и батчевая операция
 *     `runThoughtsBatch` (снятие обёртки повтора на любом из них краснит);
 *   * копирование с вложениями пересоздаёт планировщик файлов на каждую попытку
 *     (наблюдаемо по счётчику конструкций);
 *   * неудавшаяся попытка не оставляет осиротевших файлов вложений: откат
 *     записи удаляет созданный файл, повтор не копит их на диске;
 *   * REST-путь получает тот же повтор: хелпер стоит в общей `runWrite`; при
 *     исчерпании — прежний `INTERNAL` и никакой частичной записи.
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
  type ThoughtCreateInput,
} from '@etn/shared';

import type { WriteTask, WriteTaskContext, WriteThoughtCopyPayload } from '../src/contracts.js';
import { closeAll, openNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import {
  WritePool,
  closeWritePool,
  configureWritePool,
  writeContextFor,
} from '../src/db/write-pool.js';
import {
  attachmentFileCopierConstructions,
  createAttachmentFile,
} from '../src/domain/attachment-service.js';
import { runThoughtCreate, runThoughtsBatch, runThoughtsWrite } from '../src/domain/heavy-write.js';
import { createThought, getThought, updateThought } from '../src/domain/thought-service.js';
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

/** Текущий `busy_timeout` соединения, мс. */
function busyTimeoutMs(ndb: NetworkDb): number {
  return (ndb.pragma('busy_timeout') as Array<{ timeout: number }>)[0]?.timeout ?? 0;
}

/** Файлы каталога вложений сети (каталога ещё нет — пусто). */
function attachmentFiles(ndb: NetworkDb): string[] {
  const dir = path.join(path.dirname(ndb.dbPath), 'attachments');
  return fs.existsSync(dir) ? fs.readdirSync(dir) : [];
}

/** Сколько строк вложений у мысли-владельца. */
function countAttachments(ndb: NetworkDb, ownerId: string): number {
  const row = ndb
    .prepare('SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ? AND owner_id = ?')
    .get('thought', ownerId) as { n: number };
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
  // Диагностическая граница ожидания — большой запас на загруженной машине:
  // старт потока-держателя под параллельной нагрузкой не должен краснить тест.
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (Atomics.load(holder.flags, 0) === 1) return;
    // Ранний выход держателя — ошибка старта (например, не поднялся нативный
    // биндинг): сообщаем её причину, а не ждём бесполезно тайм-аут.
    const exit = await Promise.race([
      holder.exited.then((result) => result),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 25)),
    ]);
    if (exit !== null) {
      assert.fail(
        `держатель блокировки завершился до взятия блокировки (код ${exit.code}): ` +
          `${exit.error?.message ?? 'без ошибки'}`,
      );
    }
  }
  assert.fail('держатель обязан взять блокировку записи за 30 с');
}

/** Снять блокировку досрочно и дождаться выхода потока-держателя. */
async function releaseLock(holder: LockHolder): Promise<void> {
  Atomics.store(holder.flags, 1, 1);
  Atomics.notify(holder.flags, 1);
  await holder.exited;
}

/**
 * Синхронно снять блокировку держателя из главного потока и дождаться его
 * выхода (ROLLBACK): состояние 2 выставляет сам поток-держатель после отката.
 */
function releaseLockSync(holder: LockHolder): void {
  Atomics.store(holder.flags, 1, 1);
  Atomics.notify(holder.flags, 1);
  while (Atomics.load(holder.flags, 0) !== 2) {
    if (Atomics.wait(holder.flags, 0, 1, 10_000) === 'timed-out') {
      if (Atomics.load(holder.flags, 0) !== 2) {
        throw new Error('держатель не отпустил блокировку записи за 10 с');
      }
    }
  }
}

/**
 * Отпустить держателя на ПЕРВОЙ неудачной попытке записи, не завязываясь на
 * фиксированный `holdMs`. Каждая попытка `runWriteCore` идёт через
 * `ndb.transaction`; перехватываем `SQLITE_BUSY*` при откате транзакции,
 * синхронно снимаем чужую блокировку (ROLLBACK держателя) и пробрасываем
 * ошибку — повтор (`WRITE_BUSY_RETRY_PAUSE_MS`) уходит уже без блокировки.
 *
 * Так тест проверяет именно повтор записи: под нагрузкой не бывает «блокировка
 * снята раньше первой попытки» (ложный зелёный/красный из-за гонки с `holdMs`).
 */
function releaseLockOnFirstBusy(ndb: NetworkDb, holder: LockHolder): void {
  const original = ndb.transaction.bind(ndb);
  let released = false;
  ndb.transaction = <T>(fn: () => T): T => {
    try {
      return original(fn);
    } catch (err) {
      const code = (err as { code?: unknown }).code;
      if (!released && typeof code === 'string' && code.startsWith('SQLITE_BUSY')) {
        released = true;
        releaseLockSync(holder);
      }
      throw err;
    }
  };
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
      const holder = holdWriteLock(ndb.dbPath, 30_000);
      try {
        await waitLocked(holder);
        releaseLockOnFirstBusy(ndb, holder);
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
      // Код может лежать на вложенной ошибке (обёртка без кода + `cause`):
      // поводом для повтора служит вся цепочка причин, а не только сама ошибка.
      let wrappedAttempts = 0;
      const busyCause = Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
      const wrapped = new Error('write failed', { cause: busyCause });
      const wrappedValue = runWriteWithBusyRetry(ndb, () => {
        wrappedAttempts += 1;
        if (wrappedAttempts < 2) throw wrapped;
        return 'ok';
      });
      assert.equal(wrappedValue, 'ok');
      assert.equal(wrappedAttempts, 2, 'код на cause тоже повторяется');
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
          // Окно наблюдения обязано уместиться в бюджет повторов (7 пауз по
          // 40 мс = 280 мс): под нагрузкой таймер может опоздать, и длинное
          // ожидание съело бы бюджет до снятия блокировки. 60 мс — заведомо
          // дольше первой неудачной попытки, но с запасом до исчерпания.
          assert.ok(
            await waitFor(() => pool.stats().busyWorkers >= 1, 10_000),
            'задача ушла воркеру',
          );
          await new Promise((resolve) => setTimeout(resolve, 60));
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
        // держит её 120 мс: тёплый воркер пула обязан упереться в неё и
        // повторить, иначе задача отклонилась бы `database is locked`.
        // Держим меньше бюджета повторов воркера (7 пауз по 40 мс = 280 мс),
        // чтобы даже задержка синхронной паузы под нагрузкой не исчерпала его.
        const raceTitles = titles('busy-race', BATCH);
        const workerRun = pool.run(batchTask(context, raceTitles));
        const mainThought = runWrite(ndb, spyFx(ndb), () => {
          ndb.prepare('SELECT COUNT(*) AS n FROM thoughts').get();
          const thought = createThought(ndb, { title: 'busy-race-main' }, ACTOR);
          sleepSync(120);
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

    it('батч мыслей: чужая блокировка прерывает батч и повторяет его целиком, а не INTERNAL по id', async () => {
      const first = createThought(ndb, { title: 'busy-batch-1' }, ACTOR);
      const second = createThought(ndb, { title: 'busy-batch-2' }, ACTOR);
      // Батч обязан именно включить мысли: выключенные дают наблюдаемое
      // изменение, а не перезапись тем же значением.
      runWrite(ndb, spyFx(ndb), () => ({
        result: [
          updateThought(ndb, first.id, { active: false }, undefined, ACTOR),
          updateThought(ndb, second.id, { active: false }, undefined, ACTOR),
        ],
      }));
      const baseline = [getThought(ndb, first.id)!, getThought(ndb, second.id)!];
      const fx = spyFx(ndb);
      // Задача `write.thought.batch` уходит в write-пул — как REST
      // `POST /thoughts/batch` и MCP `etn.thoughts.bulk_update` в работе.
      const pool = configureWritePool({ size: 1, taskTimeoutMs: 30_000 });
      assert.ok(pool !== null, 'пул настроен');
      try {
        // Прогрев: воркер поднят и его модуль загружен — иначе первые 120 мс
        // под блокировкой уйдут на старт воркера, и «задача не завершилась»
        // ничего не докажет (вакуумный гейт).
        await pool.run(batchTask(context, ['warmup-batch']));
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          const batch = runThoughtsBatch(ndb, fx, {
            ids: [first.id, second.id],
            op: 'set_active',
          });
          let settled = false;
          let observed: unknown = null;
          batch.then(
            (value) => {
              settled = true;
              observed = value;
            },
            (error: unknown) => {
              settled = true;
              observed = error;
            },
          );
          // Окно наблюдения — с запасом до бюджета повторов (7×40 = 280 мс):
          // под нагрузкой таймер может опоздать, а длинное ожидание съело бы
          // бюджет до снятия блокировки.
          assert.ok(
            await waitFor(() => pool.stats().busyWorkers >= 1, 10_000),
            'задача батча ушла воркеру',
          );
          await new Promise((resolve) => setTimeout(resolve, 60));
          assert.equal(
            settled,
            false,
            `под блокировкой батч повторяет, а не деградирует в INTERNAL по id: ${JSON.stringify(observed)}`,
          );

          Atomics.store(holder.flags, 1, 1);
          Atomics.notify(holder.flags, 1);
          const result = await batch;
          assert.equal(result.affected, 2, 'после снятия блокировки батч применён целиком');
          assert.deepEqual(result.failures, [], 'INTERNAL-отказов по id нет');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        await closeWritePool();
      }
      for (const [index, stored] of [first, second].entries()) {
        const current = getThought(ndb, stored.id);
        assert.equal(current?.active, true, 'мысль включена');
        assert.equal(
          current?.version,
          baseline[index]!.version + 1,
          'эффект применён ровно один раз: повтор не задвоил запись',
        );
      }
      assert.equal(fx.emitted.length, 2, 'по событию на мысль, без дублей от повтора');
    });

    it('локальная операция батча: чужая блокировка прерывает батч и повторяет его целиком', async () => {
      const doomed = createThought(ndb, { title: 'busy-batch-delete' }, ACTOR);
      const fx = spyFx(ndb);
      const pool = configureWritePool({ size: 1, taskTimeoutMs: 30_000 });
      assert.ok(pool !== null, 'пул настроен');
      try {
        // Прогрев: см. тест выше — без него «задача не завершилась» вакуумно.
        await pool.run(batchTask(context, ['warmup-batch-delete']));
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          const batch = runThoughtsBatch(ndb, fx, { ids: [doomed.id], op: 'delete' });
          let settled = false;
          let observed: unknown = null;
          batch.then(
            (value) => {
              settled = true;
              observed = value;
            },
            (error: unknown) => {
              settled = true;
              observed = error;
            },
          );
          // Окно наблюдения — с запасом до бюджета повторов (см. тест выше).
          assert.ok(
            await waitFor(() => pool.stats().busyWorkers >= 1, 10_000),
            'задача батча ушла воркеру',
          );
          await new Promise((resolve) => setTimeout(resolve, 60));
          assert.equal(
            settled,
            false,
            `под блокировкой локальная операция батча повторяет, а не отдаёт INTERNAL: ${JSON.stringify(observed)}`,
          );

          Atomics.store(holder.flags, 1, 1);
          Atomics.notify(holder.flags, 1);
          const result = await batch;
          assert.equal(result.affected, 1, 'мысль удалена после снятия блокировки');
          assert.deepEqual(result.failures, [], 'INTERNAL-отказов по id нет');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        await closeWritePool();
      }
      assert.equal(getThought(ndb, doomed.id), null, 'удаление применено ровно один раз');
      assert.equal(fx.emitted.length, 1, 'событие удаления одно');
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
      const busyTimeout = busyTimeoutMs(ndb);
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ndb, holder);
          const constructionsBefore = attachmentFileCopierConstructions();
          const outcome = composeThoughtCopyOutcome(ndb, payload);
          assert.equal(outcome.result.created_thoughts.length, 1, 'мысль скопирована один раз');
          // Планировщик — часть попытки: каждая неудачная попытка создаёт свой,
          // иначе вынос `copier`/`warnings` из замыкания повтора унаследовал бы
          // состояние первой попытки (имена и план копий).
          const constructions = attachmentFileCopierConstructions() - constructionsBefore;
          assert.ok(
            constructions > 1,
            `планировщик пересоздаётся на каждую попытку (создано: ${constructions})`,
          );
          assert.equal(outcome.files.length, 1, 'файл запланирован ровно один раз');
          assert.equal(countByTitle(ndb, 'Копия'), 1, 'повтор не задвоил мысль');
          assert.equal(
            countAttachments(ndb, outcome.result.created_thoughts[0]!.id),
            1,
            'вложение записано один раз',
          );
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
    });

    it('sync-путь без пула (poolable: false): кратковременная блокировка — попытка повторяется', async () => {
      const fx = spyFx(ndb);
      const busyTimeout = busyTimeoutMs(ndb);
      // Ноль делает конкуренцию видимой сразу: первая же запись под блокировкой
      // отдаёт SQLITE_BUSY, и без повтора sync-путь упал бы с первой попытки.
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ndb, holder);
          const input: McpThoughtWriteParams = {
            network_id: ndb.networkId,
            thoughts: [{ ref: 's0', thought: { title: 'busy-sync' } }],
          };
          // Пул в тесте не настроен, и задача явно непулябельна: исполняется
          // синхронное `sync:`-замыкание фасада (heavy-write.ts) — его повтор
          // при SQLITE_BUSY обязан дойти до коммита после снятия блокировки.
          const result = await runThoughtsWrite(ndb, fx, input, { poolable: false });
          assert.equal(result.thought_count, 1, 'sync-запись дошла до конца');
          assert.equal(countByTitle(ndb, 'busy-sync'), 1, 'повтор не задвоил строку');
          assert.equal(fx.emitted.length, 1, 'событие опубликовано ровно один раз');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
    });

    it('sync-путь создания мысли (poolable: false): блокировка — повтор, а не ошибка', async () => {
      const fx = spyFx(ndb);
      const busyTimeout = busyTimeoutMs(ndb);
      // Ноль делает конкуренцию видимой сразу: первая же запись под блокировкой
      // отдаёт SQLITE_BUSY, и без повтора sync-путь упал бы с первой попытки.
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ndb, holder);
          // `poolable: false` — синхронное `sync:`-замыкание `runThoughtCreate`
          // (heavy-write.ts): REST `POST /thoughts` на непереводимой задаче идёт
          // тем же кодом, что воркер. Повтор при SQLITE_BUSY обязан довести
          // создание до коммита после снятия блокировки.
          const input = { title: 'busy-sync-create' } as ThoughtCreateInput;
          const created = await runThoughtCreate(ndb, fx, input, { poolable: false });
          assert.equal(created.title, 'busy-sync-create', 'sync-создание дошло до конца');
          assert.equal(countByTitle(ndb, 'busy-sync-create'), 1, 'повтор не задвоил строку');
          assert.equal(fx.emitted.length, 1, 'событие создания опубликовано ровно один раз');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
    });

    it('sync-путь батча (poolable: false): блокировка прерывает батч и повторяет его целиком', async () => {
      const first = createThought(ndb, { title: 'busy-sync-batch-1' }, ACTOR);
      const second = createThought(ndb, { title: 'busy-sync-batch-2' }, ACTOR);
      // Батч обязан именно включить мысли: выключенные дают наблюдаемое
      // изменение, а не перезапись тем же значением.
      runWrite(ndb, spyFx(ndb), () => ({
        result: [
          updateThought(ndb, first.id, { active: false }, undefined, ACTOR),
          updateThought(ndb, second.id, { active: false }, undefined, ACTOR),
        ],
      }));
      const baseline = [getThought(ndb, first.id)!, getThought(ndb, second.id)!];
      const fx = spyFx(ndb);
      const busyTimeout = busyTimeoutMs(ndb);
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ndb, holder);
          // `poolable: false` — синхронное `sync:`-замыкание `runThoughtsBatch`:
          // без обёртки повтора `SQLITE_BUSY` не прерывает батч, а молча
          // деградирует в INTERNAL по каждому id (ошибка 9e7bab27) — тест это
          // и краснит: после снятия блокировки батч обязан примениться целиком.
          const result = await runThoughtsBatch(
            ndb,
            fx,
            { ids: [first.id, second.id], op: 'set_active' },
            { poolable: false },
          );
          assert.equal(result.affected, 2, 'после снятия блокировки батч применён целиком');
          assert.deepEqual(result.failures, [], 'INTERNAL-отказов по id нет');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
      for (const [index, stored] of [first, second].entries()) {
        const current = getThought(ndb, stored.id);
        assert.equal(current?.active, true, 'мысль включена');
        assert.equal(
          current?.version,
          baseline[index]!.version + 1,
          'эффект применён ровно один раз: повтор не задвоил запись',
        );
      }
      assert.equal(fx.emitted.length, 2, 'по событию на мысль, без дублей от повтора');
    });

    it('вложение: исчерпание попыток не оставляет осиротевших файлов', async () => {
      const owner = createThought(ndb, { title: 'busy-attach-exhausted' }, ACTOR);
      const busyTimeout = busyTimeoutMs(ndb);
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        let attempts = 0;
        try {
          await waitLocked(holder);
          assert.throws(
            () =>
              runWrite(ndb, spyFx(ndb), () => {
                attempts += 1;
                return {
                  result: createAttachmentFile(
                    ndb,
                    'thought',
                    owner.id,
                    {
                      title: 'Файл',
                      mime_type: 'text/plain',
                      data_base64: Buffer.from('busy retry attachment').toString('base64'),
                    },
                    ACTOR,
                  ),
                };
              }),
            /database is locked/,
          );
          assert.equal(attempts, WRITE_BUSY_MAX_ATTEMPTS, 'число попыток ограничено константой');
          // Файл — нетранзакционный эффект: откат SQLite его не видит, убирать
          // обязан ядро записи — иначе каждая попытка оставляла бы файл.
          assert.deepEqual(attachmentFiles(ndb), [], 'файлов на диске нет');
          assert.equal(countAttachments(ndb, owner.id), 0, 'строк вложений нет');
        } finally {
          await releaseLock(holder);
        }
      } finally {
        ndb.pragma(`busy_timeout = ${busyTimeout}`);
      }
    });

    it('вложение: успех после кратковременной блокировки — ровно один файл на одну строку', async () => {
      const owner = createThought(ndb, { title: 'busy-attach-success' }, ACTOR);
      const fx = spyFx(ndb);
      const busyTimeout = busyTimeoutMs(ndb);
      ndb.pragma('busy_timeout = 0');
      try {
        const holder = holdWriteLock(ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ndb, holder);
          let attempts = 0;
          const created = runWrite(ndb, fx, () => {
            attempts += 1;
            const attachment = createAttachmentFile(
              ndb,
              'thought',
              owner.id,
              {
                title: 'Файл',
                mime_type: 'text/plain',
                data_base64: Buffer.from('busy retry attachment').toString('base64'),
              },
              ACTOR,
            );
            return {
              result: attachment,
              events: [{ type: 'attachment.created', data: { attachment } }],
            };
          });
          assert.ok(attempts > 1, `попытка обязана повториться (попыток: ${attempts})`);
          assert.ok(created.file_path !== null, 'файл сохранён');
          // Неудачные попытки убрали свои файлы: на диске остаётся только файл
          // успешной попытки — ровно один на одну строку.
          assert.deepEqual(
            attachmentFiles(ndb),
            [path.basename(created.file_path)],
            'на диске ровно один файл — от успешной попытки',
          );
          assert.equal(countAttachments(ndb, owner.id), 1, 'строка вложения ровно одна');
          assert.equal(fx.emitted.length, 1, 'событие опубликовано ровно один раз');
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
        const holder = holdWriteLock(ctx.ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          releaseLockOnFirstBusy(ctx.ndb, holder);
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

    it('исчерпание попыток: прежний INTERNAL 500 и никакой частичной записи', async () => {
      const ctx = await buildRestContext();
      const focusUrl = `/api/v1/networks/${ctx.networkId}/thoughts/${ctx.homeId}/focus`;
      try {
        const holder = holdWriteLock(ctx.ndb.dbPath, 30_000);
        try {
          await waitLocked(holder);
          const response = await ctx.app.inject({
            method: 'POST',
            url: focusUrl,
            headers: authHeaders(ctx),
            payload: {},
          });
          assert.equal(response.statusCode, 500, response.body);
          const body = response.json() as { error?: { code?: string; message?: string } };
          assert.equal(body.error?.code, 'INTERNAL', 'граница REST не меняет прежний код');
          // Каноническая проводная ошибка: исходный текст SQLite уходит только
          // в лог (http/errors.ts), клиенту — прежний INTERNAL.
          assert.equal(body.error?.message, 'Internal server error');
          const viewed = ctx.ndb
            .prepare('SELECT COUNT(*) AS n FROM thought_views WHERE thought_id = ?')
            .get(ctx.homeId) as { n: number };
          assert.equal(viewed.n, 0, 'частичной записи нет');
        } finally {
          await releaseLock(holder);
        }
        // Соединение и маршрут рабочие: после снятия блокировки запрос проходит.
        const retried = await ctx.app.inject({
          method: 'POST',
          url: focusUrl,
          headers: authHeaders(ctx),
          payload: {},
        });
        assert.equal(retried.statusCode, 200, retried.body);
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
