/**
 * Откат нетранзакционных эффектов вложенного savepoint (задача 4bbccf12,
 * класс f620a296).
 *
 * Реестр откатов (`writeRollbacks` в `domain/write-wrapper.ts`) общий на
 * соединение и живёт на время САМОЙ ВНЕШНЕЙ транзакции. Каждый `runWriteCore`
 * запоминает метку — длину стека на своём входе — и при падении исполняет
 * откаты только ОТ метки: `depth === 1` начинает с 0, вложенный savepoint — с
 * текущего конца стека. Иначе падение внутренней записи удалило бы файлы
 * внешней: строка внешнего вложения закоммитилась бы, а файла нет.
 *
 * Тест держит наблюдаемое:
 *   * эффект внешней записи переживает откат вложенного savepoint, эффект
 *     вложенной записи убран (мутация «метка всегда 0» краснит первый тест);
 *   * успешная вложенная запись с последующим падением внешней снимает ОБА
 *     эффекта — внешняя попытка откатывает всё, что накопилось после её метки;
 *   * `registerWriteRollback` вне попытки записи не исполняет колбэк: отката,
 *     которому он принадлежал бы, нет;
 *   * неудачная попытка после успешной не трогает файл успешной: вход новой
 *     внешней транзакции начинает стек откатов заново.
 *
 * Реестр внутри транзакции тест не различает: очистка реестра после коммита и
 * ленивое создание стека вне транзакции дают тот же наблюдаемый результат
 * (вход на `depth === 1` всё равно сбрасывает стек), поэтому такие внутренности
 * здесь не заявлены — удерживаются только эффекты на диске и строках.
 *
 * Проверки — по файлам на диске и строкам вложения: числа, не сообщения.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { EtnError, type Attachment } from '@etn/shared';

import { closeAll, openNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { createAttachmentFile } from '../src/domain/attachment-service.js';
import { createThought } from '../src/domain/thought-service.js';
import {
  registerWriteRollback,
  runWrite,
  runWriteCore,
  type WriteFx,
  type WriteJournalContext,
} from '../src/domain/write-wrapper.js';

const ACTOR = 'savepoint-user';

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

/** Сколько строк вложений с таким заголовком у мысли-владельца. */
function countAttachmentsByTitle(ndb: NetworkDb, ownerId: string, title: string): number {
  const row = ndb
    .prepare(
      'SELECT COUNT(*) AS n FROM attachments WHERE owner_type = ? AND owner_id = ? AND title = ?',
    )
    .get('thought', ownerId, title) as { n: number };
  return row.n;
}

/** Фейковый транспорт фасада: события не проверяются, но канал нужен. */
function spyFx(ndb: NetworkDb): WriteFx {
  return {
    networkId: ndb.networkId,
    userId: ACTOR,
    layerId: ndb.layerId,
    emit: () => undefined,
  };
}

/** Создать вложение-файл с уникальным содержимым (дедупликация не мешает). */
function createFileAttachment(
  ndb: NetworkDb,
  ownerId: string,
  title: string,
  content: string,
): Attachment {
  return createAttachmentFile(
    ndb,
    'thought',
    ownerId,
    {
      title,
      mime_type: 'text/plain',
      data_base64: Buffer.from(content).toString('base64'),
    },
    ACTOR,
  );
}

/** Базовое имя файла вложения (вложение обязано быть файловым). */
function fileName(attachment: Attachment): string {
  assert.ok(attachment.file_path !== null, 'у вложения есть файл на диске');
  return path.basename(attachment.file_path);
}

describe(
  'откат эффектов вложенного savepoint',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let tmpDataDir: string;
    let ndb: NetworkDb;
    let ctx: WriteJournalContext;

    beforeEach(() => {
      closeAll();
      tmpDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'etn-write-savepoint-'));
      ndb = openNetworkDb(tmpDataDir, randomUUID());
      ctx = { networkId: ndb.networkId, userId: ACTOR, layerId: ndb.layerId };
    });

    afterEach(() => {
      closeAll();
      fs.rmSync(tmpDataDir, { recursive: true, force: true });
    });

    it('падение вложенной записи убирает только её файл; файл внешней остаётся', () => {
      const owner = createThought(ndb, { title: 'savepoint-outer-owner' }, ACTOR);
      const outer = runWrite(ndb, spyFx(ndb), () => {
        const outerAttachment = createFileAttachment(ndb, owner.id, 'Внешний', 'outer-bytes');
        assert.equal(countAttachments(ndb, owner.id), 1, 'внешнее вложение записано в транзакции');
        assert.throws(
          () =>
            runWriteCore(ndb, ctx, () => {
              createFileAttachment(ndb, owner.id, 'Внутренний', 'inner-bytes');
              throw new EtnError('VALIDATION_ERROR', 'внутренняя запись отменена');
            }),
          /внутренняя запись отменена/,
        );
        return { result: outerAttachment };
      });

      // Метка вложенного savepoint — длина стека на его входе: откат внутренней
      // записи исполняет только её эффекты. «Метка всегда 0» удалила бы и файл
      // ВНЕШНЕЙ записи, оставив её строку в закоммиченной БД.
      assert.deepEqual(
        attachmentFiles(ndb),
        [fileName(outer)],
        'на диске остаётся файл внешней записи и только он',
      );
      assert.equal(countAttachments(ndb, owner.id), 1, 'строка внешнего вложения одна');
      assert.equal(countAttachmentsByTitle(ndb, owner.id, 'Внутренний'), 0, 'строка внутреннего вложения откатана');
    });

    it('падение внешней записи после успешной вложенной снимает эффекты обеих', () => {
      const owner = createThought(ndb, { title: 'savepoint-outer-fails-owner' }, ACTOR);
      assert.throws(
        () =>
          runWrite(ndb, spyFx(ndb), () => {
            createFileAttachment(ndb, owner.id, 'Внешний', 'outer-bytes');
            runWriteCore(ndb, ctx, () => {
              createFileAttachment(ndb, owner.id, 'Внутренний', 'inner-bytes');
              return { result: null };
            });
            throw new EtnError('VALIDATION_ERROR', 'внешняя запись отменена');
          }),
        /внешняя запись отменена/,
      );

      assert.deepEqual(attachmentFiles(ndb), [], 'файлов обеих записей нет');
      assert.equal(countAttachments(ndb, owner.id), 0, 'строк вложений нет');
    });

    it('вне попытки записи регистрация отката не исполняет колбэк', () => {
      const owner = createThought(ndb, { title: 'savepoint-outside-owner' }, ACTOR);
      const outside = createFileAttachment(ndb, owner.id, 'Вне записи', 'outside-bytes');
      let called = 0;
      // Вне попытки записи отката нет: колбэк не исполняется, файл создан не
      // транзакцией и убирать его нечему.
      registerWriteRollback(ndb, () => {
        called += 1;
      });
      assert.equal(called, 0, 'колбэк не исполняется');
      assert.deepEqual(attachmentFiles(ndb), [fileName(outside)], 'файл, созданный вне записи, на месте');
      assert.equal(countAttachments(ndb, owner.id), 1);
    });

    it('неудачная попытка после успешной не трогает файл закоммиченной', () => {
      const owner = createThought(ndb, { title: 'savepoint-cleared-owner' }, ACTOR);
      const committed = runWrite(ndb, spyFx(ndb), () => ({
        result: createFileAttachment(ndb, owner.id, 'Закоммичен', 'committed-bytes'),
      }));
      assert.throws(
        () =>
          runWrite(ndb, spyFx(ndb), () => {
            createFileAttachment(ndb, owner.id, 'Неудачный', 'failed-bytes');
            throw new EtnError('VALIDATION_ERROR', 'попытка отменена');
          }),
        /попытка отменена/,
      );

      assert.deepEqual(
        attachmentFiles(ndb),
        [fileName(committed)],
        'откат неудачной попытки не задел файл прежней транзакции',
      );
      assert.equal(countAttachments(ndb, owner.id), 1, 'строка только у закоммиченного вложения');
    });
  },
);
