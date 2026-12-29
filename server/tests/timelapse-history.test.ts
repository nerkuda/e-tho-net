/**
 * Метаданные истории таймлапса (0.18.1, задача 3ebe4827; контракт `31f2bcdc`,
 * ADR `b1a6fe13`, требования `137a72d1`, `00ef739e`, `60dba1e2`, `6fa5641a`,
 * `3381d940`): GET /api/v1/networks/:networkId/timelapse-history.
 *
 * Покрытие:
 *   * форма ответа — конверт `{ data: { thoughts, links, diary }, meta }`,
 *     компактные кортежи без имён полей, UTC-мс, полуоткрытые интервалы,
 *     флаги-булевы, текстов в снимке нет;
 *   * ETag + `If-None-Match` → 304 без чтения БД, кэша и reader-пула;
 *     повторный 200 — из кэша; запись сети меняет ETag и сбрасывает запись;
 *   * слой сессии: снимок слоя видит его изменения, основа — нет;
 *   * reader-пул и синхронный фолбэк дают идентичный снимок;
 *   * глобальное сжатие ответа (gzip/br) восстанавливается в тот же снимок;
 *   * legacy-цели записей на связях и несколько целей одной записи;
 *   * инвариантные тесты проекции истории по сценариям 3aee5289 (перенесённая
 *     сеть), 74713726 (мысль в одном периоде), 593a03a6 (даты вне рамок),
 *     3381d940 (корзина и восстановление в одном периоде).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import zlib from 'node:zlib';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  type TimelapseDiaryRow,
  type TimelapseHistory,
  type TimelapseLinkRow,
  type TimelapseThoughtRow,
} from '@etn/shared';

import type { ReaderTask } from '../src/contracts.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { closeReaderPool, configureReaderPool, getReaderPool } from '../src/db/reader-pool.js';
import { addCommentTarget, createComment } from '../src/domain/comment-service.js';
import { timelapseHistoryJsonAsync } from '../src/domain/heavy-read.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { createThought, updateThought } from '../src/domain/thought-service.js';
import { getViewResultCacheStats, resetViewResultCache } from '../src/domain/view-result-cache.js';
import {
  authHeaders,
  buildRestContext,
  clientHeaders,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** SQL, читающий таблицы снимка (ветвимые представления и их цель дневника). */
const SNAPSHOT_VIEW_SQL = /\b(thoughts_v|links_v|comments_v|comment_targets_v)\b/i;

interface SnapshotEnvelope {
  data: TimelapseHistory;
  meta: Record<string, unknown>;
}

/** Пауза, гарантирующая смену миллисекундного штампа ISO. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 6));
}

/** ISO-строка → UTC-мс (эталон ожиданий в тесте). */
function ms(iso: string): number {
  const value = Date.parse(iso);
  assert.ok(Number.isFinite(value), `не разобрана дата ${iso}`);
  return value;
}

function urlOf(ctx: RestTestContext): string {
  return `/api/v1/networks/${ctx.networkId}/timelapse-history`;
}

async function getHistory(ctx: RestTestContext, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'GET',
    url: urlOf(ctx),
    headers: { ...authHeaders(ctx), ...headers },
  });
}

function snapshotOf(res: {
  statusCode: number;
  body: string;
  json: () => unknown;
}): TimelapseHistory {
  assert.equal(res.statusCode, 200, res.body);
  const envelope = res.json() as SnapshotEnvelope;
  return envelope.data;
}

function thoughtRow(snapshot: TimelapseHistory, id: string): TimelapseThoughtRow | undefined {
  return snapshot.thoughts.find((row) => row[0] === id);
}

function linkRow(snapshot: TimelapseHistory, id: string): TimelapseLinkRow | undefined {
  return snapshot.links.find((row) => row[0] === id);
}

function diaryRows(snapshot: TimelapseHistory, commentId: string): TimelapseDiaryRow[] {
  return snapshot.diary.filter((row) => row[0] === commentId);
}

/** Физические поля истории мысли/связи основы — эталон для сверки снимка. */
function dbRow(
  ndb: NetworkDb,
  table: 'thoughts' | 'links',
  id: string,
): {
  created_at: string;
  content_changed_at?: string;
  actuality_changed_at: string;
  active: number;
  marked_for_deletion: number;
} {
  const row = ndb
    .prepare(
      `SELECT created_at, ${table === 'thoughts' ? 'content_changed_at,' : ''} actuality_changed_at,
              active, marked_for_deletion
       FROM ${table}
       WHERE id = ? AND layer_id = ?`,
    )
    .get(id, BASE_LAYER_ID) as
    | {
        created_at: string;
        content_changed_at?: string;
        actuality_changed_at: string;
        active: number;
        marked_for_deletion: number;
      }
    | undefined;
  assert.ok(row !== undefined, `${table} ${id} не найден в основе`);
  return row;
}

/** Подсмотреть SQL, уходящий на соединение, и вернуть способ снятия обёртки. */
function spyPrepare(ndb: NetworkDb): { sql: string[]; restore: () => void } {
  const sql: string[] = [];
  const original = ndb.prepare;
  ndb.prepare = (text: string) => {
    sql.push(text);
    return original.call(ndb, text);
  };
  return { sql, restore: () => void (ndb.prepare = original) };
}

/** Подсмотреть задачи reader-пула (какой op запрошен и сколько раз). */
function spyPoolRun(): { ops: ReaderTask['op'][]; restore: () => void } {
  const pool = getReaderPool();
  assert.ok(pool !== null, 'reader-пул обязан быть настроен');
  const original = pool.run;
  const ops: ReaderTask['op'][] = [];
  pool.run = function (task: ReaderTask): Promise<unknown> {
    ops.push(task.op);
    return original.call(pool, task);
  };
  return { ops, restore: () => void (pool.run = original) };
}

describe(
  'метаданные истории таймлапса (операция 31f2bcdc)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    let ctx: RestTestContext;

    beforeEach(async () => {
      resetViewResultCache();
      await closeReaderPool();
      ctx = await buildRestContext();
    });

    afterEach(async () => {
      await closeReaderPool();
      await closeRestContext(ctx);
    });

    it('форма ответа: конверт data/meta, компактные кортежи, UTC-мс, без текстов', async () => {
      const a = createThought(ctx.ndb, { title: 'A-мысль' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B-мысль' }, ctx.adminId);
      const link = createLink(ctx.ndb, { source_id: a.id, target_id: b.id }, ctx.adminId);
      const from = '2024-03-10T08:15:30.500Z';
      const to = '2024-03-11T09:00:00.000Z';
      const chrono = createComment(
        ctx.ndb,
        'thought',
        a.id,
        {
          kind: 'chronological',
          title: 'запись',
          body_md: 'СЕКРЕТНЫЙ ТЕКСТ ЗАПИСИ',
          valid_from: from,
          valid_to: to,
        },
        ctx.adminId,
      );
      createComment(
        ctx.ndb,
        'thought',
        b.id,
        { kind: 'permanent', body_md: 'СЕКРЕТНЫЙ ПОСТОЯННЫЙ ТЕКСТ' },
        ctx.adminId,
      );
      const trashed = createThought(ctx.ndb, { title: 'В корзине' }, ctx.adminId);
      await tick();
      updateThought(ctx.ndb, trashed.id, { marked_for_deletion: true }, undefined, ctx.adminId);
      const inactiveLink = createLink(ctx.ndb, { source_id: b.id, target_id: a.id }, ctx.adminId);
      await tick();
      updateLink(ctx.ndb, inactiveLink.id, { active: false }, undefined, ctx.adminId);

      const res = await getHistory(ctx);
      assert.equal(res.statusCode, 200, res.body);
      assert.match(String(res.headers['content-type']), /^application\/json/);
      assert.match(String(res.headers['etag']), /^"[0-9a-f]{64}"$/, 'сильный ETag в кавычках');

      const body = res.json() as SnapshotEnvelope;
      assert.deepEqual(Object.keys(body).sort(), ['data', 'meta']);
      assert.deepEqual(Object.keys(body.data).sort(), ['diary', 'links', 'thoughts']);
      assert.deepEqual(Object.keys(body.meta), ['request_id']);
      assert.equal(typeof body.meta['request_id'], 'string');

      // Компактные кортежи строго по контракту 31f2bcdc.
      for (const row of body.data.thoughts) {
        assert.equal(row.length, 6);
        assert.equal(typeof row[0], 'string');
        for (const index of [1, 2, 3] as const) {
          assert.ok(Number.isInteger(row[index]), `thought[${index}] — целое UTC-мс`);
        }
        assert.equal(typeof row[4], 'boolean');
        assert.equal(typeof row[5], 'boolean');
      }
      for (const row of body.data.links) {
        // 11 полей: 4 визуальных свойства связи (ревизия 24.12.2026, 31f2bcdc).
        assert.equal(row.length, 11);
        assert.equal(typeof row[0], 'string');
        assert.equal(typeof row[1], 'string');
        assert.equal(typeof row[2], 'string');
        for (const index of [3, 4] as const) {
          assert.ok(Number.isInteger(row[index]), `link[${index}] — целое UTC-мс`);
        }
        assert.equal(typeof row[5], 'boolean');
        assert.equal(typeof row[6], 'boolean');
        assert.ok(row[7] === null || typeof row[7] === 'string', 'link[7] — type_id');
        assert.ok(row[8] === null || typeof row[8] === 'string', 'link[8] — color');
        assert.ok(
          row[9] === null || row[9] === 'solid' || row[9] === 'dashed' || row[9] === 'dotted',
          'link[9] — style',
        );
        assert.ok(
          row[10] === null || Number.isInteger(row[10]),
          'link[10] — width (целое или null)',
        );
      }
      for (const row of body.data.diary) {
        assert.equal(row.length, 4);
        assert.equal(typeof row[0], 'string');
        assert.equal(typeof row[1], 'string');
        for (const index of [2, 3] as const) {
          assert.ok(Number.isInteger(row[index]), `diary[${index}] — целое UTC-мс`);
        }
      }

      // Значения мысли — из полей истории строки.
      const rowA = thoughtRow(body.data, a.id);
      assert.ok(rowA !== undefined);
      const dbA = dbRow(ctx.ndb, 'thoughts', a.id);
      assert.deepEqual(rowA, [
        a.id,
        ms(dbA.created_at),
        ms(dbA.content_changed_at!),
        ms(dbA.actuality_changed_at),
        dbA.active === 1,
        dbA.marked_for_deletion === 1,
      ]);
      // Мысль в корзине остаётся в снимке с флагом.
      const rowTrashed = thoughtRow(body.data, trashed.id);
      assert.ok(rowTrashed !== undefined);
      assert.equal(rowTrashed[5], true);
      assert.equal(rowTrashed[4], true);
      assert.ok(rowTrashed[3] > rowTrashed[1], 'actuality_changed_at сдвинут пометкой в корзину');

      // Связь: обе даты и флаги; неактуальная связь остаётся в снимке.
      const rowLink = linkRow(body.data, link.id);
      assert.ok(rowLink !== undefined);
      const dbLink = dbRow(ctx.ndb, 'links', link.id);
      assert.deepEqual(rowLink, [
        link.id,
        a.id,
        b.id,
        ms(dbLink.created_at),
        ms(dbLink.actuality_changed_at),
        dbLink.active === 1,
        dbLink.marked_for_deletion === 1,
        null,
        null,
        null,
        null,
      ]);
      const rowInactive = linkRow(body.data, inactiveLink.id);
      assert.ok(rowInactive !== undefined);
      assert.equal(rowInactive[5], false);
      assert.ok(rowInactive[4] > rowInactive[3], 'actuality_changed_at сдвинут сменой active');

      // Дневниковая запись: период — полуоткрытый интервал [from, to).
      assert.deepEqual(diaryRows(body.data, chrono.id), [[chrono.id, a.id, ms(from), ms(to)]]);
      assert.ok(ms(to) > ms(from));

      // Текстов мыслей, связей и записей в лёгкой выдаче нет.
      assert.ok(!res.body.includes('СЕКРЕТНЫЙ'), 'тексты записей не попадают в снимок');
      assert.ok(!res.body.includes('A-мысль'), 'названия мыслей не попадают в снимок');
    });

    it('визуальные свойства связи: type_id/color/style/width в снимке (ревизия 24.12.2026, 31f2bcdc)', async () => {
      const a = createThought(ctx.ndb, { title: 'A-связь' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B-связь' }, ctx.adminId);
      const linkType = createLinkType(
        ctx.ndb,
        { name_forward: 'ведёт к', name_reverse: 'идёт от' },
        ctx.adminId,
      );
      const typed = createLink(
        ctx.ndb,
        {
          source_id: a.id,
          target_id: b.id,
          type_id: linkType.id,
          color: '#ff0000',
          style: 'dashed',
          width: 3,
        },
        ctx.adminId,
      );
      const snap = snapshotOf(await getHistory(ctx));
      const rowTyped = linkRow(snap, typed.id);
      assert.ok(rowTyped !== undefined);
      assert.equal(rowTyped[7], linkType.id);
      assert.equal(rowTyped[8], '#ff0000');
      assert.equal(rowTyped[9], 'dashed');
      assert.equal(rowTyped[10], 3);
    });

    it('ETag/If-None-Match: 304 без чтения БД, кэша и reader-пула', async () => {
      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      const pool = spyPoolRun();
      const prepare = spyPrepare(ctx.ndb);
      try {
        const first = await getHistory(ctx);
        assert.equal(first.statusCode, 200, first.body);
        const etag = String(first.headers['etag']);
        assert.deepEqual(pool.ops, ['timelapse.history'], 'первый запрос строит снимок в пуле');
        const statsAfterFirst = getViewResultCacheStats();
        assert.equal(statsAfterFirst.stores, 1);
        assert.equal(statsAfterFirst.hits, 0);
        assert.equal(statsAfterFirst.misses, 1);

        pool.ops.length = 0;
        prepare.sql.length = 0;

        const conditional = await getHistory(ctx, { 'if-none-match': etag });
        assert.equal(conditional.statusCode, 304);
        assert.equal(conditional.rawPayload.length, 0, '304 без тела');
        assert.equal(conditional.headers['etag'], etag, '304 несёт ETag');
        assert.deepEqual(pool.ops, [], '304 не ставит задачу в reader-пул');
        assert.deepEqual(
          prepare.sql.filter((sql) => SNAPSHOT_VIEW_SQL.test(sql)),
          [],
          '304 не читает таблицы снимка',
        );
        assert.deepEqual(
          getViewResultCacheStats(),
          statsAfterFirst,
          '304 не трогает ни кэш, ни счётчики',
        );

        // Слабый тег того же ETag и `*` — тоже совпадение.
        for (const header of [`W/${etag}`, '*']) {
          const res = await getHistory(ctx, { 'if-none-match': header });
          assert.equal(res.statusCode, 304, header);
          assert.deepEqual(pool.ops, [], header);
        }

        // Другой ETag — промах условного запроса: 200 из кэша, без БД и пула.
        const cached = await getHistory(ctx, { 'if-none-match': `"${'0'.repeat(64)}"` });
        assert.equal(cached.statusCode, 200, cached.body);
        assert.deepEqual(
          (cached.json() as SnapshotEnvelope).data,
          (first.json() as SnapshotEnvelope).data,
          'кэш-попадание отдаёт тот же снимок',
        );
        assert.deepEqual(pool.ops, [], 'кэш-попадание не ходит в reader-пул');
        assert.deepEqual(
          prepare.sql.filter((sql) => SNAPSHOT_VIEW_SQL.test(sql)),
          [],
          'кэш-попадание не читает таблицы снимка',
        );
        assert.equal(getViewResultCacheStats().hits, 1);
      } finally {
        prepare.restore();
        pool.restore();
      }
    });

    it('повторный 200 — из кэша; запись сети меняет ETag и пересобирает снимок', async () => {
      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      const pool = spyPoolRun();
      const prepare = spyPrepare(ctx.ndb);
      try {
        const first = await getHistory(ctx);
        assert.equal(first.statusCode, 200, first.body);
        const etag0 = String(first.headers['etag']);
        const body0 = first.json() as SnapshotEnvelope;
        assert.equal(pool.ops.length, 1);
        pool.ops.length = 0;
        prepare.sql.length = 0;

        const again = await getHistory(ctx);
        assert.equal(again.statusCode, 200, again.body);
        assert.equal(again.headers['etag'], etag0);
        assert.deepEqual((again.json() as SnapshotEnvelope).data, body0.data);
        assert.deepEqual(pool.ops, [], 'повторный 200 — из кэша');
        assert.deepEqual(
          prepare.sql.filter((sql) => SNAPSHOT_VIEW_SQL.test(sql)),
          [],
          'повторный 200 не читает таблицы снимка',
        );
        let stats = getViewResultCacheStats();
        assert.equal(stats.hits, 1);
        assert.equal(stats.stores, 1);

        // Семантическая запись сети через REST (обёртка записи двигает поколение).
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Новая мысль' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const newId = (created.json().data as { id: string }).id;

        pool.ops.length = 0;
        const afterWrite = await getHistory(ctx, { 'if-none-match': etag0 });
        assert.equal(afterWrite.statusCode, 200, 'старый ETag после записи не даёт 304');
        const etag1 = String(afterWrite.headers['etag']);
        assert.notEqual(etag1, etag0, 'запись сети меняет ETag');
        const body1 = (afterWrite.json() as SnapshotEnvelope).data;
        assert.ok(thoughtRow(body1, newId) !== undefined, 'новый снимок видит созданную мысль');
        assert.deepEqual(pool.ops, ['timelapse.history'], 'после записи снимок пересобран в пуле');
        stats = getViewResultCacheStats();
        assert.equal(stats.stale, 1, 'старая запись кэша отброшена по поколению');
        assert.equal(stats.stores, 2);

        pool.ops.length = 0;
        const notModified = await getHistory(ctx, { 'if-none-match': etag1 });
        assert.equal(notModified.statusCode, 304);
        assert.deepEqual(pool.ops, []);
      } finally {
        prepare.restore();
        pool.restore();
      }
    });

    it('слой сессии: снимок слоя видит его изменения, основа — нет; ETag различается', async () => {
      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      const baseThought = createThought(ctx.ndb, { title: 'Мысль основы' }, ctx.adminId);

      const layerRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/layers`,
        headers: authHeaders(ctx),
        payload: { title: 'Слой таймлапса' },
      });
      assert.equal(layerRes.statusCode, 201, layerRes.body);
      const layerId = (layerRes.json().data as { id: string }).id;

      const CLIENT = 'timelapse-layer-client';
      const selectRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/layers/${layerId}/select`,
        headers: { ...authHeaders(ctx), ...clientHeaders(CLIENT) },
        payload: {},
      });
      assert.equal(selectRes.statusCode, 200, selectRes.body);

      const layerThoughtRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/thoughts`,
        headers: { ...authHeaders(ctx), ...clientHeaders(CLIENT) },
        payload: { title: 'Мысль слоя' },
      });
      assert.equal(layerThoughtRes.statusCode, 201, layerThoughtRes.body);
      const layerThoughtId = (layerThoughtRes.json().data as { id: string }).id;

      const baseRes = await getHistory(ctx);
      const layerRes2 = await getHistory(ctx, clientHeaders(CLIENT));
      assert.equal(baseRes.statusCode, 200, baseRes.body);
      assert.equal(layerRes2.statusCode, 200, layerRes2.body);
      const baseSnap = snapshotOf(baseRes);
      const layerSnap = snapshotOf(layerRes2);
      assert.ok(thoughtRow(baseSnap, baseThought.id) !== undefined);
      assert.equal(
        thoughtRow(baseSnap, layerThoughtId),
        undefined,
        'мысль рабочего слоя не видна из основы',
      );
      assert.ok(thoughtRow(layerSnap, layerThoughtId) !== undefined, 'мысль слоя видна в слое');
      assert.ok(thoughtRow(layerSnap, baseThought.id) !== undefined, 'основа видна из слоя');
      assert.notEqual(layerRes2.headers['etag'], baseRes.headers['etag'], 'ETag слоёв различаются');

      // Повторный запрос слоя — из кэша и не смешивается с основой.
      const layerAgain = await getHistory(ctx, clientHeaders(CLIENT));
      assert.equal(layerAgain.headers['etag'], layerRes2.headers['etag']);
      assert.deepEqual(snapshotOf(layerAgain), layerSnap, 'кэш слоя не затёрт снимком основы');
    });

    it('reader-пул и синхронный фолбэк отдают идентичный снимок', async () => {
      const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B' }, ctx.adminId);
      createLink(ctx.ndb, { source_id: a.id, target_id: b.id }, ctx.adminId);
      createComment(
        ctx.ndb,
        'thought',
        a.id,
        {
          kind: 'chronological',
          body_md: 'запись',
          valid_from: '2025-01-01T00:00:00.000Z',
          valid_to: '2025-01-02T00:00:00.000Z',
        },
        ctx.adminId,
      );

      // Синхронный фолбэк — процессный пул не настроен.
      await closeReaderPool();
      assert.equal(getReaderPool(), null);
      const syncJson = await timelapseHistoryJsonAsync(ctx.ndb);
      resetViewResultCache();
      const syncRes = await getHistory(ctx);
      assert.equal(syncRes.statusCode, 200, syncRes.body);

      // Процессный reader-пул.
      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      const poolJson = await timelapseHistoryJsonAsync(ctx.ndb);
      resetViewResultCache();
      const poolRes = await getHistory(ctx);
      assert.equal(poolRes.statusCode, 200, poolRes.body);

      assert.equal(poolJson, syncJson, 'JSON снимка совпадает побайтово (пул против фолбэка)');
      assert.deepEqual(
        snapshotOf(poolRes),
        snapshotOf(syncRes),
        'ответ маршрута совпадает (пул против фолбэка)',
      );
      assert.equal(poolRes.headers['etag'], syncRes.headers['etag']);
    });

    it('ответ сжимается gzip и br, сжатое тело разворачивается в тот же снимок', async () => {
      for (let i = 0; i < 20; i += 1) {
        createThought(ctx.ndb, { title: `M${i}` }, ctx.adminId);
      }
      const url = urlOf(ctx);
      const plain = await ctx.app.inject({ method: 'GET', url, headers: authHeaders(ctx) });
      assert.equal(plain.statusCode, 200, plain.body);
      assert.equal(plain.headers['content-encoding'], undefined);
      const plainBytes = plain.rawPayload.length;
      assert.ok(plainBytes > 1024, `снимок длиннее порога сжатия: ${plainBytes} Б`);
      const plainData = (plain.json() as SnapshotEnvelope).data;

      for (const encoding of ['gzip', 'br'] as const) {
        const res = await ctx.app.inject({
          method: 'GET',
          url,
          headers: { ...authHeaders(ctx), 'accept-encoding': encoding },
        });
        assert.equal(res.statusCode, 200, res.body);
        assert.equal(res.headers['content-encoding'], encoding);
        assert.match(String(res.headers['vary'] ?? ''), /accept-encoding/i);
        assert.equal(res.headers['content-length'], undefined);
        assert.ok(res.rawPayload.length < plainBytes, `${encoding}-тело меньше исходного`);
        const restored =
          encoding === 'gzip'
            ? zlib.gunzipSync(res.rawPayload)
            : zlib.brotliDecompressSync(res.rawPayload);
        const parsed = JSON.parse(restored.toString('utf8')) as SnapshotEnvelope;
        assert.deepEqual(parsed.data, plainData, `${encoding}: снимок восстановлен побайтово`);
        assert.equal(typeof parsed.meta['request_id'], 'string');
      }
    });

    it('legacy-цели на связях и несколько целей одной записи попадают в diary', async () => {
      const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B' }, ctx.adminId);
      const link = createLink(ctx.ndb, { source_id: a.id, target_id: b.id }, ctx.adminId);
      const from = '2023-05-01T00:00:00.000Z';
      const to = '2023-05-02T00:00:00.000Z';
      const chrono = createComment(
        ctx.ndb,
        'thought',
        a.id,
        { kind: 'chronological', body_md: 'запись', valid_from: from, valid_to: to },
        ctx.adminId,
      );
      addCommentTarget(ctx.ndb, chrono.id, 'thought', b.id, undefined, ctx.adminId);
      createComment(
        ctx.ndb,
        'thought',
        a.id,
        { kind: 'permanent', body_md: 'постоянник' },
        ctx.adminId,
      );

      // Legacy-запись, привязанная к связи (миграция 019): новые такие через
      // домен запрещены, поэтому воспроизводим строки перенесённой сети как есть.
      const legacyId = randomUUID();
      const legacyFrom = '2021-02-03T04:05:06.007Z';
      const legacyTo = '2021-02-04T00:00:00.000Z';
      ctx.ndb
        .prepare(
          `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                                 valid_from, valid_to, use_time, version,
                                 created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES (?, ?, 'link', ?, 'chronological', NULL, 'legacy', '<p>legacy</p>', ?, ?, 0, 1, ?, ?, 'u', 'u', 0, 0)`,
        )
        .run(legacyId, BASE_LAYER_ID, link.id, legacyFrom, legacyTo, legacyFrom, legacyFrom);
      ctx.ndb
        .prepare(
          `INSERT INTO comment_targets (id, layer_id, comment_id, owner_type, owner_id)
           VALUES (?, ?, ?, 'link', ?)`,
        )
        .run(randomUUID(), BASE_LAYER_ID, legacyId, link.id);

      const snap = snapshotOf(await getHistory(ctx));
      const chronoRows = diaryRows(snap, chrono.id);
      assert.equal(chronoRows.length, 2, 'запись с двумя целями даёт две строки diary');
      assert.deepEqual(
        chronoRows.map((row) => row[1]).sort(),
        [a.id, b.id].sort(),
        'обе цели записи присутствуют',
      );
      for (const row of chronoRows) {
        assert.equal(row[0], chrono.id);
        assert.deepEqual(row.slice(2), [ms(from), ms(to)]);
      }
      assert.deepEqual(
        diaryRows(snap, legacyId),
        [[legacyId, link.id, ms(legacyFrom), ms(legacyTo)]],
        'legacy-цель представлена идентификатором связи',
      );
    });

    describe('инвариантные тесты проекции истории', () => {
      it('3aee5289 перенесённая сеть: мысль появляется по дате записи, связи — в дату переноса', async () => {
        const a = createThought(ctx.ndb, { title: 'Перенесённая A' }, ctx.adminId);
        const b = createThought(ctx.ndb, { title: 'Перенесённая B' }, ctx.adminId);
        const diaryFrom = '2019-06-15T00:00:00.000Z';
        const diaryTo = '2019-06-16T00:00:00.000Z';
        const chrono = createComment(
          ctx.ndb,
          'thought',
          a.id,
          {
            kind: 'chronological',
            body_md: 'старая запись',
            valid_from: diaryFrom,
            valid_to: diaryTo,
          },
          ctx.adminId,
        );
        const transferLink1 = createLink(
          ctx.ndb,
          { source_id: a.id, target_id: b.id },
          ctx.adminId,
        );
        const transferLink2 = createLink(
          ctx.ndb,
          { source_id: b.id, target_id: a.id },
          ctx.adminId,
        );

        const snap = snapshotOf(await getHistory(ctx));
        const rowA = thoughtRow(snap, a.id);
        assert.ok(rowA !== undefined);
        const diary = diaryRows(snap, chrono.id);
        assert.equal(diary.length, 1);
        const diaryStart = diary[0]![2];
        assert.equal(diaryStart, ms(diaryFrom));
        assert.equal(rowA[1], ms(dbRow(ctx.ndb, 'thoughts', a.id).created_at));
        assert.ok(diaryStart < rowA[1], 'запись датирована годами раньше создания при переносе');
        // Правило проекции: появление мысли = min(created_at, начало самой ранней записи).
        assert.equal(
          Math.min(rowA[1], diaryStart),
          diaryStart,
          'мысль появляется в начале периода записи',
        );
        // Связи перенесены разом: их created_at_ms — дата переноса, а не дата записей.
        const transferMs = [transferLink1.id, transferLink2.id].map((id) => {
          const row = linkRow(snap, id);
          assert.ok(row !== undefined);
          assert.equal(row[3], ms(dbRow(ctx.ndb, 'links', id).created_at));
          return row[3];
        });
        for (const linkMs of transferMs) {
          assert.ok(linkMs > ms(diaryTo), 'связь не датирована старой записью');
          assert.ok(linkMs >= rowA[1], 'связь появилась не раньше мыслей переноса');
        }
        assert.ok(
          Math.abs(transferMs[0]! - transferMs[1]!) < 5_000,
          'связи перенесены одним моментом (дата переноса)',
        );
      });

      it('74713726 мысль появилась и закрылась внутри одного периода: флаги и обе границы дат', async () => {
        const thought = createThought(ctx.ndb, { title: 'Короткая жизнь' }, ctx.adminId);
        await tick();
        updateThought(ctx.ndb, thought.id, { active: false }, undefined, ctx.adminId);

        const snap = snapshotOf(await getHistory(ctx));
        const row = thoughtRow(snap, thought.id);
        assert.ok(row !== undefined);
        const db = dbRow(ctx.ndb, 'thoughts', thought.id);
        assert.deepEqual(row, [
          thought.id,
          ms(db.created_at),
          ms(db.content_changed_at!),
          ms(db.actuality_changed_at),
          false,
          false,
        ]);
        assert.ok(row[1] < row[3], 'появилась раньше, чем стала неактуальной');
        assert.equal(row[2], row[1], 'смена актуальности не сдвигает content_changed_at');
        assert.ok(
          row[3] - row[1] < 5_000,
          'появление и закрытие в пределах одного периода масштаба — период виден целиком, гаснет на границе',
        );
      });

      it('593a03a6 запись раньше создания и запись в будущем сохраняются как есть', async () => {
        const thought = createThought(ctx.ndb, { title: 'Даты вне рамок' }, ctx.adminId);
        await tick();
        const earlyFrom = '2020-01-01T00:00:00.000Z';
        const earlyTo = '2020-01-02T00:00:00.000Z';
        const early = createComment(
          ctx.ndb,
          'thought',
          thought.id,
          {
            kind: 'chronological',
            body_md: 'раньше создания',
            valid_from: earlyFrom,
            valid_to: earlyTo,
          },
          ctx.adminId,
        );
        const futureFrom = '2035-05-01T10:00:00.000Z';
        const futureTo = '2035-05-02T10:00:00.000Z';
        const future = createComment(
          ctx.ndb,
          'thought',
          thought.id,
          {
            kind: 'chronological',
            body_md: 'в будущем',
            valid_from: futureFrom,
            valid_to: futureTo,
          },
          ctx.adminId,
        );

        const snap = snapshotOf(await getHistory(ctx));
        const rowThought = thoughtRow(snap, thought.id);
        assert.ok(rowThought !== undefined);
        const earlyRows = diaryRows(snap, early.id);
        assert.deepEqual(earlyRows, [[early.id, thought.id, ms(earlyFrom), ms(earlyTo)]]);
        assert.ok(
          earlyRows[0]![2] < rowThought[1],
          'запись раньше создания мысли: мысль появится в начале периода записи',
        );
        assert.ok(earlyRows[0]![3] > earlyRows[0]![2], 'полуоткрытый интервал [from, to)');
        assert.deepEqual(diaryRows(snap, future.id), [
          [future.id, thought.id, ms(futureFrom), ms(futureTo)],
        ]);
        assert.ok(
          diaryRows(snap, future.id)[0]![2] > Date.now(),
          'будущая дата не обрезана к «сейчас» и шкалу не двигает',
        );
      });

      it('593a03a6 неактуальная мысль, правленая после закрытия: гаснет по content_changed_at', async () => {
        const thought = createThought(ctx.ndb, { title: 'Закрытая' }, ctx.adminId);
        await tick();
        updateThought(ctx.ndb, thought.id, { active: false }, undefined, ctx.adminId);
        await tick();
        updateThought(
          ctx.ndb,
          thought.id,
          { title: 'Правка после закрытия' },
          undefined,
          ctx.adminId,
        );

        const snap = snapshotOf(await getHistory(ctx));
        const row = thoughtRow(snap, thought.id);
        assert.ok(row !== undefined);
        assert.equal(row[4], false, 'мысль неактуальна');
        assert.equal(row[5], false);
        assert.ok(row[3] > row[1], 'actuality_changed_at — момент закрытия');
        assert.equal(row[2], ms(dbRow(ctx.ndb, 'thoughts', thought.id).content_changed_at!));
        assert.ok(row[2] > row[3], 'content_changed_at — дата правки после закрытия (давность)');
      });

      it('3381d940 корзина и восстановление в одном периоде: флаг снят, сдвинут только actuality_changed_at', async () => {
        const thought = createThought(ctx.ndb, { title: 'Туда-сюда' }, ctx.adminId);
        await tick();
        updateThought(ctx.ndb, thought.id, { marked_for_deletion: true }, undefined, ctx.adminId);
        await tick();
        updateThought(ctx.ndb, thought.id, { marked_for_deletion: false }, undefined, ctx.adminId);

        const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
        const b = createThought(ctx.ndb, { title: 'B' }, ctx.adminId);
        const link = createLink(ctx.ndb, { source_id: a.id, target_id: b.id }, ctx.adminId);
        await tick();
        updateLink(ctx.ndb, link.id, { marked_for_deletion: true }, undefined, ctx.adminId);
        await tick();
        updateLink(ctx.ndb, link.id, { marked_for_deletion: false }, undefined, ctx.adminId);

        const snap = snapshotOf(await getHistory(ctx));
        const rowThought = thoughtRow(snap, thought.id);
        assert.ok(rowThought !== undefined);
        const dbThoughtRow = dbRow(ctx.ndb, 'thoughts', thought.id);
        assert.deepEqual(rowThought, [
          thought.id,
          ms(dbThoughtRow.created_at),
          ms(dbThoughtRow.content_changed_at!),
          ms(dbThoughtRow.actuality_changed_at),
          true,
          false,
        ]);
        assert.ok(
          rowThought[3] > rowThought[1],
          'actuality_changed_at сдвинут пометкой и восстановлением',
        );
        assert.equal(rowThought[2], rowThought[1], 'флаги корзины не правят содержимое');

        const rowLink = linkRow(snap, link.id);
        assert.ok(rowLink !== undefined);
        const dbLinkRow = dbRow(ctx.ndb, 'links', link.id);
        assert.deepEqual(rowLink, [
          link.id,
          a.id,
          b.id,
          ms(dbLinkRow.created_at),
          ms(dbLinkRow.actuality_changed_at),
          true,
          false,
          null,
          null,
          null,
          null,
        ]);
        assert.ok(rowLink[4] > rowLink[3], 'у связи сдвинут actuality_changed_at');
      });
    });
  },
);
