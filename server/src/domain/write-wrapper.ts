/**
 * Обёртка записи домена (ADR 162d8e7a, задача 8b2efe2d, веха 9 версии 0.8.2).
 *
 * Единственный путь записи в `data.db` сети. Раньше «транзакция → событие →
 * журнал активности → аудит» оркестрировались вручную в каждом мутирующем
 * роуте и MCP-инструменте (~150 мест), и ручной шаг забывали: `purgeTrash`
 * удалял пачкой без транзакции (ошибка ac8a684b), `runWriteTool` в
 * `mcp/context.ts` транзакцию не открывал вовсе, а MCP-ветка
 * `unlink_parents`/`unlink_children` журналировала фальшивый DTO
 * (ошибка e8959ae7).
 *
 * {@link runWrite} открывает транзакцию, вызывает изменение и **после
 * успешного коммита** публикует real-time события, пишет журнал активности
 * и (опционально) аудит. Порядок «сначала коммит, потом событие» — свойство
 * обёртки, а не дисциплины вызывающего: событие о невыполненной записи уйти
 * не может, а сбой посреди изменения откатывает его целиком.
 *
 * Данные для журнала (и payload событий) обёртка берёт из **результата**
 * записи — `WriteOutcome` собирается внутри транзакции из значений, которые
 * вернули доменные функции, а не из аргументов вызова (требование
 * 7f526da1). Писать в БД в обход обёртки запрещено (ADR 162d8e7a).
 *
 * Транспорт (`emit`/`audit`) обёртка получает из фасада: домен не зависит
 * от REST и MCP, каждый фасад поставляет свой `WriteFx`.
 *
 * **Конкуренция за блокировку записи.** В WAL отложенная транзакция
 * (`better-sqlite3` начинает `BEGIN` без `IMMEDIATE`) под записью соседнего
 * соединения отдаёт `SQLITE_BUSY` сразу, не дожидаясь `busy_timeout` (грабли
 * bea23155). Чтобы параллельные изменяющие вызовы не выглядели сбоем сервера
 * (`INTERNAL: database is locked`, грабли 0f672a14), внешняя попытка записи
 * повторяется целиком ограниченное число раз — {@link runWriteWithBusyRetry}.
 * Повтор стоит ВОКРУГ транзакции: откат делает SQLite, а события и аудит
 * публикуются только по успешному коммиту, поэтому частичной записи и
 * «события о неудавшейся попытке» не бывает.
 */

import type {
  ActivityAction,
  Comment,
  Layer,
  Link,
  LinkType,
  NetworkProperty,
  Publication,
  RealtimeAudience,
  RealtimeEventMap,
  RealtimeEventType,
  Shelf,
  Thought,
  ThoughtType,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { bumpNetworkDataVersion } from './view-result-cache.js';
import { discardTaskProjectionQueue, flushTaskProjection } from './task-projection.js';
import {
  recordAttachmentActivity,
  recordCommentActivity,
  recordLayerActivity,
  recordLinkActivity,
  recordLinkTypeActivity,
  recordOwnerActivity,
  recordPropertyActivity,
  recordPublicationActivity,
  recordShelfActivity,
  recordThoughtActivity,
  recordThoughtTypeActivity,
  recordTypePropertyActivity,
} from './activity-service.js';

/**
 * Опции публикации одного события (mirror {@link EmitDomainEventOptions}):
 * аудитория доставки и/или слой, которому событие приписывается. Фасад
 * применяет их своим транспортом.
 */
export interface WriteEventOptions {
  audience?: RealtimeAudience;
  layerId?: string;
}

/** Одно real-time событие, публикуемое после коммита. */
export type AnyWriteEvent = {
  [E in RealtimeEventType]: {
    type: E;
    data: RealtimeEventMap[E];
    options?: WriteEventOptions;
  };
}[RealtimeEventType];

/**
 * Одна запись журнала активности — из результата записи. Различается
 * вариантом по типу сущности; снимок/заголовок строки строит
 * `activity-service` (те же `record*Activity`-обёртки, что раньше вызывали
 * фасады напрямую).
 */
export type WriteActivityEntry = (
  | { kind: 'thought'; action: ActivityAction; thought: Pick<Thought, 'id' | 'title' | 'type_id'> }
  | {
      kind: 'link';
      action: ActivityAction;
      link: Pick<Link, 'id' | 'source_id' | 'target_id' | 'type_id'>;
    }
  | {
      kind: 'comment';
      action: ActivityAction;
      comment: Pick<Comment, 'id' | 'owner_type' | 'body_md'>;
    }
  | {
      kind: 'attachment';
      action: ActivityAction;
      attachment: {
        id: string;
        title?: string | null;
        url?: string | null;
        file_path?: string | null;
      };
    }
  | { kind: 'thought-type'; action: ActivityAction; type: Pick<ThoughtType, 'id' | 'name'> }
  | { kind: 'link-type'; action: ActivityAction; type: Pick<LinkType, 'id' | 'name_forward'> }
  | { kind: 'property'; action: ActivityAction; property: Pick<NetworkProperty, 'id' | 'name'> }
  | {
      kind: 'type-property';
      action: ActivityAction;
      /** Вид типа-владельца: привязка к типу связи — `link_type` (f0e194a3). */
      ownerType: 'thought_type' | 'link_type';
      typeId: string;
      typeName: string;
    }
  | {
      kind: 'owner';
      entityType: 'thought' | 'link';
      entity:
        | Pick<Thought, 'id' | 'title' | 'type_id'>
        | Pick<Link, 'id' | 'source_id' | 'target_id' | 'type_id'>
        | { id: string };
    }
  | { kind: 'layer'; action: ActivityAction; layer: Pick<Layer, 'id' | 'title'> }
  | {
      kind: 'publication';
      action: ActivityAction;
      publication: Pick<Publication, 'id' | 'title'>;
    }
  | { kind: 'shelf'; action: ActivityAction; shelf: Pick<Shelf, 'id' | 'title'> }
) & {
  /**
   * Слой строки журнала, если он не совпадает со слоем контекста записи
   * (`fx.layerId`). Нужен операциям, которые одной транзакцией пишут в разные
   * слои: DELETE слоя адресует `layer/deleted` слою перепривязки сессий, а
   * `purge_activity` авто-очистки корзины — основе (ошибка c997ddc7).
   */
  layerId?: string;
};

/** Запись аудита — форма определяется фасадом (для MCP — одна строка на вызов). */
export interface WriteAuditEntry {
  action: string;
  targetType: string | null;
  targetId: string | null;
  details: unknown;
}

/** Итог записи: результат + события + журнал + аудит. */
export interface WriteOutcome<T> {
  result: T;
  events?: readonly AnyWriteEvent[];
  activity?: readonly WriteActivityEntry[];
  audit?: WriteAuditEntry;
}

/** Эмиттер реального времени фасада. */
export type WriteEmit = <E extends RealtimeEventType>(
  type: E,
  data: RealtimeEventMap[E],
  options?: WriteEventOptions,
) => void;

/**
 * Транспорт и контекст записи, поставляемые фасадом (REST или MCP):
 * сеть, актор, слой сессии, эмиттер событий и (опционально) запись аудита.
 */
export interface WriteFx {
  networkId: string;
  userId: string;
  layerId: string | null;
  emit: WriteEmit;
  audit?: (entry: WriteAuditEntry) => void;
}

/**
 * Контекст записи без транспорта: то, что нужно журналу активности — сеть,
 * актор и слой. Транспорт (публикация событий, аудит) остаётся фасаду главного
 * потока (ADR ca3a9218: события уходят строго после коммита и только на главном
 * потоке), поэтому ядру обёртки {@link runWriteCore} хватает этих трёх полей.
 */
export type WriteJournalContext = Pick<WriteFx, 'networkId' | 'userId' | 'layerId'>;

/**
 * Действие журнала для update-события: только пометка на удаление имеет
 * выделенные действия `trashed`/`restored`, прочие правки — `updated`
 * (требование b0c7a57c — так же писали REST-роуты и MCP-диспетчер).
 */
export function actionOfChanges(
  changes: { marked_for_deletion?: boolean } | undefined,
): 'trashed' | 'restored' | 'updated' {
  if (changes?.marked_for_deletion === true) return 'trashed';
  if (changes?.marked_for_deletion === false) return 'restored';
  return 'updated';
}

/** Применить одну запись журнала — диспетчеризация по варианту. */
function applyActivityEntry(
  ndb: NetworkDb,
  fx: WriteJournalContext,
  entry: WriteActivityEntry,
  occurredAtMs: number,
): void {
  const base = {
    networkId: fx.networkId,
    userId: fx.userId,
    layerId: entry.layerId ?? fx.layerId,
    occurredAtMs,
  };
  switch (entry.kind) {
    case 'thought':
      recordThoughtActivity(ndb, { ...base, action: entry.action, thought: entry.thought });
      return;
    case 'link':
      recordLinkActivity(ndb, { ...base, action: entry.action, link: entry.link });
      return;
    case 'comment':
      recordCommentActivity(ndb, { ...base, action: entry.action, comment: entry.comment });
      return;
    case 'attachment':
      recordAttachmentActivity(ndb, {
        ...base,
        action: entry.action,
        attachment: entry.attachment,
      });
      return;
    case 'thought-type':
      recordThoughtTypeActivity(ndb, { ...base, action: entry.action, type: entry.type });
      return;
    case 'link-type':
      recordLinkTypeActivity(ndb, { ...base, action: entry.action, type: entry.type });
      return;
    case 'property':
      recordPropertyActivity(ndb, { ...base, action: entry.action, property: entry.property });
      return;
    case 'type-property':
      recordTypePropertyActivity(ndb, {
        ...base,
        action: entry.action,
        ownerType: entry.ownerType,
        typeId: entry.typeId,
        typeName: entry.typeName,
      });
      return;
    case 'owner':
      recordOwnerActivity(ndb, { ...base, entityType: entry.entityType, entity: entry.entity });
      return;
    case 'layer':
      recordLayerActivity(ndb, { ...base, action: entry.action, layer: entry.layer });
      return;
    case 'publication':
      recordPublicationActivity(ndb, {
        ...base,
        action: entry.action,
        publication: entry.publication,
      });
      return;
    case 'shelf':
      recordShelfActivity(ndb, { ...base, action: entry.action, shelf: entry.shelf });
      return;
  }
}

/**
 * Ядро обёртки БЕЗ транспорта: «транзакция → журнал», события — наружу.
 *
 * 1. `fn` исполняется внутри `ndb.transaction` — вложенные транзакции
 *    доменных функций складываются в savepoints; исключение откатывает
 *    изменение целиком, и никакое событие/журнал не исполняется.
 * 2. После коммита пишутся строки `outcome.activity` (журнал `data.db` сети).
 * 3. Возвращается исход целиком (`result` + `events` + `audit`): вызывающий
 *    сам решает, куда отправить события и аудит.
 *
 * Зачем выделено (задача c8920d04, ADR ca3a9218). Батч-запись уходит в
 * write-воркер: там нужна ровно эта половина — транзакция и журнал в СВОЁМ
 * соединении, а публикация событий и аудит остаются главному потоку (событие
 * уходит строго после коммита). Воркер возвращает события плоским списком, фасад
 * публикует их по факту ответа. Событие о невыполненной записи уйти не может и
 * здесь: список собирается внутри транзакции, а отдаётся только после коммита.
 *
 * Сбой записи журнала не отменяет бизнес-операцию — `record*Activity`
 * поглощают ошибки сами (требование b0c7a57c, 05 §6.1).
 */
/**
 * Глубина вложенности обёртки на соединении: пере-парс проекции задач
 * выполняется ровно один раз — после коммита САМОЙ ВНЕШНЕЙ транзакции
 * (внутренняя может быть откачена внешним savepoint).
 */
const writeDepth = new WeakMap<NetworkDb, number>();

/**
 * Откаты нетранзакционных эффектов текущей попытки записи (файлы вложений).
 * Стек существует только на время транзакции: создаётся на `depth === 1` и
 * удаляется после коммита/отката. Вложенные `runWriteCore` помнят свою метку в
 * общем стеке — откат внутреннего savepoint убирает только свои эффекты.
 */
const writeRollbacks = new WeakMap<NetworkDb, Array<() => void>>();

/**
 * Зарегистрировать откат нетранзакционного эффекта попытки записи. Так
 * `createAttachmentFileResult` убирает записанный файл, если транзакция
 * откатилась или попытка будет повторена при `SQLITE_BUSY`: откат SQLite файл
 * не видит, и без уборки повтор копил бы осиротевшие файлы без строк.
 *
 * Вне транзакции записи вызов ничего не делает: файл создан не попыткой, и
 * откатывать его нечему.
 */
export function registerWriteRollback(ndb: NetworkDb, undo: () => void): void {
  writeRollbacks.get(ndb)?.push(undo);
}

/** Исполнить откаты эффектов начиная с метки `fromIndex` (в обратном порядке). */
function applyWriteRollbacks(ndb: NetworkDb, fromIndex: number): void {
  const stack = writeRollbacks.get(ndb);
  if (stack === undefined) return;
  for (let i = stack.length - 1; i >= fromIndex; i -= 1) {
    try {
      stack[i]!();
    } catch {
      // Уборка эффекта не должна подменять исходную ошибку записи.
    }
  }
  stack.length = fromIndex;
}

export function runWriteCore<T>(
  ndb: NetworkDb,
  ctx: WriteJournalContext,
  fn: () => WriteOutcome<T>,
): WriteOutcome<T> {
  let outcome!: WriteOutcome<T>;
  // Сигнал «данные сдвинулись» для кэша результатов отборов (задача
  // 3f2b0958): сравниваем до и после транзакции. Событие-only запись
  // (`thought-type-view.run`, пустой исход) счётчик не двигает — иначе кэш
  // инвалидировался бы собственным прогоном отбора. Журнал активности пишется
  // НИЖЕ, после снимка, и тоже не учитывается: это не данные отборов.
  const changesBefore = ndb.totalChanges();
  const depth = (writeDepth.get(ndb) ?? 0) + 1;
  writeDepth.set(ndb, depth);
  if (depth === 1) writeRollbacks.set(ndb, []);
  const rollbackMark = depth === 1 ? 0 : (writeRollbacks.get(ndb)?.length ?? 0);
  try {
    ndb.transaction(() => {
      outcome = fn();
    });
  } catch (err) {
    // Транзакция откатилась: её нетранзакционные эффекты (файлы вложений)
    // снимаем сейчас — иначе повтор оставил бы их на диске. Внутренний
    // savepoint откатывает только эффекты своей вложенной записи.
    applyWriteRollbacks(ndb, rollbackMark);
    if (depth === 1) {
      writeRollbacks.delete(ndb);
      // Отложенный пере-парс проекции задач тоже не нужен.
      discardTaskProjectionQueue(ndb);
    }
    throw err;
  } finally {
    if (depth === 1) writeDepth.delete(ndb);
    else writeDepth.set(ndb, depth - 1);
  }
  // Коммит состоялся: физические эффекты попытки остаются, откаты больше не нужны.
  if (depth === 1) writeRollbacks.delete(ndb);
  if (ndb.totalChanges() !== changesBefore) {
    bumpNetworkDataVersion(ctx.networkId);
  }
  const activityEntries = outcome.activity ?? [];
  if (activityEntries.length > 0) {
    // Строки журнала получают монотонно возрастающие метки времени от одной
    // базы: порядок исхода в ленте детерминирован, а не зависит от
    // случайного UUID при равенстве миллисекунд (`ORDER BY occurred_at_ms,
    // id` в listActivity).
    const baseMs = Date.now();
    for (let i = 0; i < activityEntries.length; i += 1) {
      applyActivityEntry(ndb, ctx, activityEntries[i]!, baseMs + i);
    }
  }
  // Проекция задач (0.16.1, ADR d0c07f33): пере-парс отложенных комментариев
  // идёт ПОСЛЕ коммита, своей транзакцией. Сбой разбора запись не отменяет —
  // актуальность страхуют маркер и свип.
  if (depth === 1) flushTaskProjection(ndb);
  return outcome;
}

/**
 * Сколько ВСЕГО попыток даёт {@link runWriteWithBusyRetry}: первая плюс
 * повторы.
 *
 * Бюджет короткий: конкуренция за блокировку записи между главным потоком и
 * воркером сети скоротечна, а `busy_timeout` (5 с, `db/pragmas.ts`) уже
 * отсчитывается внутри каждой попытки. Длинный бюджет съел бы тайм-аут задачи
 * write-пула: сценарий «сеть под чужой блокировкой записи»
 * (`tests/write-pool.test.ts`) ждёт доменную ошибку, а не `timed out`.
 */
export const WRITE_BUSY_MAX_ATTEMPTS = 8;

/**
 * Пауза между попытками, мс: заметно меньше тайм-аута задачи записи (5 с в
 * тесте «сеть под чужой блокировкой записи») и порога `busy_timeout`.
 */
export const WRITE_BUSY_RETRY_PAUSE_MS = 40;

/** Коды SQLite, означающие преходящую конкуренцию за блокировку записи. */
const BUSY_ERROR_CODES = new Set(['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT']);

/**
 * Синхронная пауза повтора: `Atomics.wait` не жжёт CPU и не зависит от цикла
 * событий (на главном потоке таймер бы уже не сработал — поток занят записью).
 */
const BUSY_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

/**
 * Признак преходящей ошибки блокировки: код SQLite на самой ошибке либо на
 * её `cause` (обёртку разворачиваем на пару уровней — так же классифицирует
 * гонку `bootstrap/data-dir.ts`). Текст ошибки поводом для повтора НЕ служит:
 * иначе `VALIDATION_ERROR` с «database is locked» в сообщении записался бы
 * дважды.
 */
function isBusyError(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current === null || typeof current !== 'object') return false;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && BUSY_ERROR_CODES.has(code)) return true;
    current = cause;
  }
  return false;
}

/**
 * Прервать текущую попытку записи, если ошибка — преходящая конкуренция за
 * блокировку записи (`SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT`).
 *
 * Нужен путям, которые собирают отказы отдельных сущностей в `failures`
 * (групповые операции мыслей): busy — не отказ отдельного id, а причина
 * прервать батч целиком, чтобы внешняя попытка повторила его
 * ({@link runWriteWithBusyRetry}, ошибка 9e7bab27). Остальные ошибки
 * классифицирует вызывающий — как раньше.
 */
export function rethrowIfWriteBusy(err: unknown): void {
  if (isBusyError(err)) throw err;
}

/**
 * Повторить вызов записи ЦЕЛИКОМ при `SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT`.
 *
 * Повтор необходим там, где видна сырая ошибка SQLite: воркер сети и записи
 * главного потока ({@link runWrite}, синхронные `sync:`-замыкания фасада
 * write-пула) обращаются к одной `data.db` разными соединениями. В WAL
 * отложенная транзакция под записью соседа отдаёт `SQLITE_BUSY` сразу (грабли
 * bea23155), и без повтора параллельный изменяющий вызов получает
 * `INTERNAL: database is locked` (грабли 0f672a14), хотя запись не применена и
 * безопасна к повтору.
 *
 * Контракт повтора:
 *
 *   1. `attempt` исполняется заново целиком — транзакцию открывает он сам
 *      (`runWriteCore`). SQLite к этому моменту уже откатил прерванную
 *      транзакцию, поэтому частичной записи и дублей строк/рёбер не появляется.
 *   2. Повторяются ТОЛЬКО коды `SQLITE_BUSY`/`SQLITE_BUSY_SNAPSHOT`; любая
 *      другая ошибка (валидация, `VERSION_CONFLICT`, ограничение уникальности)
 *      уходит вызывающему с первой попытки.
 *   3. По исчерпании попыток наружу уходит ИСХОДНАЯ ошибка: прежняя обработка
 *      (`INTERNAL` на границе пула MCP/REST) не меняется.
 *   4. Вложенная запись не повторяется: она идёт savepoint'ом уже открытой
 *      транзакции, и откат savepoint не выпускает внешний вызов из конкуренции —
 *      повторяет только внешняя попытка (`depth === 1`).
 */
export function runWriteWithBusyRetry<T>(ndb: NetworkDb, attempt: () => T): T {
  // Вложенный вызов: savepoint внешней транзакции, повторять нечего.
  if ((writeDepth.get(ndb) ?? 0) > 0) return attempt();
  for (let tries = 1; ; tries += 1) {
    try {
      return attempt();
    } catch (err) {
      if (tries >= WRITE_BUSY_MAX_ATTEMPTS || !isBusyError(err)) throw err;
      Atomics.wait(BUSY_WAIT_CELL, 0, 0, WRITE_BUSY_RETRY_PAUSE_MS);
    }
  }
}

/**
 * Единая обёртка записи домена: «транзакция → журнал → событие → аудит».
 *
 * 1. {@link runWriteWithBusyRetry} повторяет ВНЕШНЮЮ попытку целиком при
 *    кратковременной конкуренции за блокировку записи; {@link runWriteCore}
 *    исполняет изменение и пишет журнал после коммита.
 * 2. Публикуются события `outcome.events` (в порядке списка).
 * 3. Пишется `outcome.audit` (при наличии транспорта).
 * 4. Возвращается `outcome.result`.
 *
 * Журнал пишется ДО публикации событий: подписчик, отреагировавший на событие
 * и сразу запросивший `changes.list`, обязан увидеть уже записанную строку.
 * Ранее (до расщепления WriteFx, задача c8920d04) порядок был обратным — это
 * была не гарантия, а следствие того, что обёртка ходила в БД после фан-аута.
 */
export function runWrite<T>(ndb: NetworkDb, fx: WriteFx, fn: () => WriteOutcome<T>): T {
  // События и аудит — строго ПОСЛЕ успешного повтора: неудавшаяся попытка
  // ничего не публикует, потому что исход появляется только у успешной.
  const outcome = runWriteWithBusyRetry(ndb, () => runWriteCore(ndb, fx, fn));
  for (const ev of outcome.events ?? []) {
    // `ev` — объединение пар (type, data); в цикле корреляция пары
    // теряется. `RealtimeEventMap[RealtimeEventType]` — объединение всех
    // payload-типов, поэтому приведение безопасно: фасад получает ровно
    // ту же пару, которую вернула запись.
    fx.emit(ev.type, ev.data as RealtimeEventMap[RealtimeEventType], ev.options);
  }
  if (outcome.audit !== undefined && fx.audit !== undefined) {
    fx.audit(outcome.audit);
  }
  return outcome.result;
}

/**
 * Записи журнала `attachment/deleted` из снимков вложений, удалённых или
 * скрытых каскадом (ошибка c997ddc7). Дедуп по `id`: одно вложение может
 * прийти из нескольких снятых рёбер одного батча (например, общее вложение
 * или дубль тройки) — строка журнала должна быть одна.
 */
export function deletedAttachmentActivityEntries(
  snapshots:
    | readonly {
        id: string;
        title?: string | null;
        url?: string | null;
        file_path?: string | null;
      }[]
    | undefined,
): WriteActivityEntry[] {
  const seen = new Set<string>();
  const entries: WriteActivityEntry[] = [];
  for (const attachment of snapshots ?? []) {
    if (seen.has(attachment.id)) continue;
    seen.add(attachment.id);
    entries.push({ kind: 'attachment', action: 'deleted', attachment });
  }
  return entries;
}
