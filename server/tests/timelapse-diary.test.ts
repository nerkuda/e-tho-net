/**
 * Дневниковые подписи таймлапса (0.18.1, волна 19, задача bf964f1d;
 * требование `b7227b2b` «Полоса дневниковых записей таймлапса»):
 * `GET /api/v1/networks/:networkId/timelapse-diary`.
 *
 * Покрытие:
 *   * форма ответа — конверт `data` (массив `TimelapseDiaryLabel[]`) + `meta`,
 *     поля `id`/`displayTitle`/`title`/`valid_from`/`valid_to`/`use_time`,
 *     порядок по `id`; тел записей в выдаче нет;
 *   * расчёт `displayTitle` по общему правилу: `title` важнее тела, первая
 *     непустая строка тела со снятием markdown-маркеров/HTML и чужим «…»,
 *     усечение до 100 символов с многоточием, пустое тело и пустой заголовок
 *     дают пустую строку;
 *   * состав: хронологические записи с живой целью-мыслью или целью-связью
 *     (несколько целей — одна подпись), постоянные комментарии не попадают;
 *   * ETag/If-None-Match → 304 без чтения БД, кэша и reader-пула; повторный
 *     200 — из кэша; запись сети меняет ETag и пересобирает подписи;
 *   * слой сессии: подписи слоя видят его записи, основа — нет;
 *   * reader-пул и синхронный фолбэк отдают идентичный JSON.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';

import {
  BASE_LAYER_ID,
  TIMELAPSE_DIARY_TITLE_MAX,
  type TimelapseDiaryLabel,
} from '@etn/shared';

import type { ReaderTask } from '../src/contracts.js';
import type { NetworkDb } from '../src/db/network-db.js';
import { closeReaderPool, configureReaderPool, getReaderPool } from '../src/db/reader-pool.js';
import { addCommentTarget, createComment } from '../src/domain/comment-service.js';
import { timelapseDiaryJsonAsync } from '../src/domain/heavy-read.js';
import { createLink } from '../src/domain/link-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { getViewResultCacheStats, resetViewResultCache } from '../src/domain/view-result-cache.js';
import {
  authHeaders,
  buildRestContext,
  clientHeaders,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

interface DiaryEnvelope {
  data: TimelapseDiaryLabel[];
  meta: Record<string, unknown>;
}

/** SQL, читающий таблицы дневниковых подписей. */
const SNAPSHOT_VIEW_SQL = /\b(comments_v|comment_targets_v|thoughts_v|links_v)\b/i;

const T0 = '2024-03-10T08:15:30.500Z';
const T1 = '2024-03-11T09:00:00.000Z';

function urlOf(ctx: RestTestContext): string {
  return `/api/v1/networks/${ctx.networkId}/timelapse-diary`;
}

async function getDiary(ctx: RestTestContext, headers: Record<string, string> = {}) {
  return ctx.app.inject({
    method: 'GET',
    url: urlOf(ctx),
    headers: { ...authHeaders(ctx), ...headers },
  });
}

function labelsOf(res: { statusCode: number; body: string; json: () => unknown }): TimelapseDiaryLabel[] {
  assert.equal(res.statusCode, 200, res.body);
  const envelope = res.json() as DiaryEnvelope;
  assert.ok(Array.isArray(envelope.data), 'data — массив подписей');
  return envelope.data;
}

function labelById(labels: TimelapseDiaryLabel[], id: string): TimelapseDiaryLabel | undefined {
  return labels.find((label) => label.id === id);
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
  'дневниковые подписи таймлапса (волна 19)',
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

    it('форма ответа: массив подписей, поля контракта, порядок по id, без тел записей', async () => {
      const a = createThought(ctx.ndb, { title: 'A-мысль' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B-мысль' }, ctx.adminId);
      const chrono = createComment(
        ctx.ndb,
        'thought',
        a.id,
        {
          kind: 'chronological',
          title: 'Заголовок записи',
          body_md: 'СЕКРЕТНЫЙ ТЕКСТ ЗАПИСИ',
          valid_from: T0,
          valid_to: T1,
          use_time: true,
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

      const res = await getDiary(ctx);
      assert.equal(res.statusCode, 200, res.body);
      assert.match(String(res.headers['content-type']), /^application\/json/);
      assert.match(String(res.headers['etag']), /^"[0-9a-f]{64}"$/, 'сильный ETag в кавычках');
      const body = res.json() as DiaryEnvelope;
      assert.deepEqual(Object.keys(body).sort(), ['data', 'meta']);
      assert.deepEqual(Object.keys(body.meta), ['request_id']);

      assert.equal(body.data.length, 1, 'только хронологическая запись с целью');
      const label = body.data[0]!;
      assert.deepEqual(Object.keys(label).sort(), [
        'displayTitle',
        'id',
        'title',
        'use_time',
        'valid_from',
        'valid_to',
      ]);
      assert.equal(label.id, chrono.id);
      assert.equal(label.title, 'Заголовок записи');
      assert.equal(label.displayTitle, 'Заголовок записи');
      assert.equal(label.valid_from, T0);
      assert.equal(label.valid_to, T1);
      assert.equal(label.use_time, true);
      assert.ok(!res.body.includes('СЕКРЕТНЫЙ'), 'тел записей в выдаче нет');
    });

    it('displayTitle: title важнее тела; тело — первая непустая строка без разметки; усечение 100', async () => {
      const a = createThought(ctx.ndb, { title: 'A-заголовки' }, ctx.adminId);
      const long = 'Я'.repeat(TIMELAPSE_DIARY_TITLE_MAX + 25);
      const cases: Array<{ title: string | null; body: string; expected: string; name: string }> = [
        {
          title: '  Свой заголовок  ',
          body: 'строка тела',
          expected: 'Свой заголовок',
          name: 'title обрезается по краям и важнее тела',
        },
        {
          title: null,
          body: '\n\n# Заголовок из тела\nвторая строка',
          expected: 'Заголовок из тела',
          name: 'первая непустая строка тела без ведущего #',
        },
        {
          title: '   ',
          body: '> - вложенный маркер\nдальше',
          expected: 'вложенный маркер',
          name: 'пустой (пробельный) title падает на тело; маркеры снимаются повторно',
        },
        {
          title: null,
          body: '<b>тег</b> &amp; Rock &lt; 3',
          expected: 'тег & Rock < 3',
          name: 'сырые HTML-теги снимаются до разэкранирования, сущности разэкранируются',
        },
        {
          title: null,
          body: '&lt;b&gt;текст&lt;/b&gt;…',
          expected: '<b>текст</b>',
          name: 'экранированные теги после разэкранирования остаются текстом; чужое «…» отбрасывается',
        },
        {
          title: null,
          body: `1. ${long}`,
          expected: `${long.slice(0, TIMELAPSE_DIARY_TITLE_MAX)}…`,
          name: 'длинная строка усекается до 100 с многоточием',
        },
        {
          title: null,
          body: '   \n\t\n',
          expected: '',
          name: 'пустое тело без title — пустая строка (клиент подставит «Пустая запись»)',
        },
        {
          title: 'Коротко…',
          body: '',
          expected: 'Коротко…',
          name: 'title не усекается и не чистится от «…»',
        },
      ];
      const ids: string[] = [];
      for (const item of cases) {
        const created = createComment(
          ctx.ndb,
          'thought',
          a.id,
          {
            kind: 'chronological',
            title: item.title,
            body_md: item.body,
            valid_from: T0,
            valid_to: T1,
          },
          ctx.adminId,
        );
        ids.push(created.id);
      }

      const labels = labelsOf(await getDiary(ctx));
      for (let i = 0; i < cases.length; i += 1) {
        const label = labelById(labels, ids[i]!);
        assert.ok(label !== undefined, `подпись ${i} на месте`);
        assert.equal(label.displayTitle, cases[i]!.expected, cases[i]!.name);
      }
    });

    it('состав: несколько целей — одна подпись; цель-связь (legacy) видна; цель в корзине остаётся', async () => {
      const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      const b = createThought(ctx.ndb, { title: 'B' }, ctx.adminId);
      const link = createLink(ctx.ndb, { source_id: a.id, target_id: b.id }, ctx.adminId);
      const chrono = createComment(
        ctx.ndb,
        'thought',
        a.id,
        { kind: 'chronological', title: 'МногоЦелевая', body_md: 'тело', valid_from: T0, valid_to: T1 },
        ctx.adminId,
      );
      addCommentTarget(ctx.ndb, chrono.id, 'thought', b.id, undefined, ctx.adminId);

      // Legacy-запись на связи (миграция 019): воспроизводим строки перенесённой сети.
      const legacyId = randomUUID();
      ctx.ndb
        .prepare(
          `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                                 valid_from, valid_to, use_time, version,
                                 created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES (?, ?, 'link', ?, 'chronological', NULL, 'legacy', '<p>legacy</p>', ?, ?, 0, 1, ?, ?, 'u', 'u', 0, 0)`,
        )
        .run(legacyId, BASE_LAYER_ID, link.id, T0, T1, T0, T0);
      ctx.ndb
        .prepare(
          `INSERT INTO comment_targets (id, layer_id, comment_id, owner_type, owner_id)
           VALUES (?, ?, ?, 'link', ?)`,
        )
        .run(randomUUID(), BASE_LAYER_ID, legacyId, link.id);

      // Запись без живых целей (цель удалена из слоя) в выдачу не попадает.
      const orphanId = randomUUID();
      ctx.ndb
        .prepare(
          `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, title, body_md, body_html,
                                 valid_from, valid_to, use_time, version,
                                 created_at, updated_at, created_by, updated_by, created_at_ms, updated_at_ms)
           VALUES (?, ?, 'thought', ?, 'chronological', 'Сирота', 'тело', '<p>тело</p>', ?, ?, 0, 1, ?, ?, 'u', 'u', 0, 0)`,
        )
        .run(orphanId, BASE_LAYER_ID, randomUUID(), T0, T1, T0, T0);
      ctx.ndb
        .prepare(
          `INSERT INTO comment_targets (id, layer_id, comment_id, owner_type, owner_id)
           VALUES (?, ?, ?, 'thought', ?)`,
        )
        .run(randomUUID(), BASE_LAYER_ID, orphanId, randomUUID());

      const labels = labelsOf(await getDiary(ctx));
      assert.equal(labels.filter((label) => label.id === chrono.id).length, 1, 'одна запись — одна подпись');
      assert.equal(labelById(labels, chrono.id)?.displayTitle, 'МногоЦелевая');
      assert.ok(labelById(labels, legacyId) !== undefined, 'legacy-запись на связи попадает в подписи');
      assert.equal(labelById(labels, orphanId), undefined, 'запись без живой цели скрыта');
      const ids = labels.map((label) => label.id);
      assert.deepEqual(ids, [...ids].sort(), 'порядок — по id');
    });

    it('слой сессии: подписи слоя видят его записи, основа — нет; ETag различается', async () => {
      const baseThought = createThought(ctx.ndb, { title: 'Мысль основы' }, ctx.adminId);
      createComment(
        ctx.ndb,
        'thought',
        baseThought.id,
        { kind: 'chronological', title: 'Основа', body_md: 'т', valid_from: T0, valid_to: T1 },
        ctx.adminId,
      );

      const layerRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/layers`,
        headers: authHeaders(ctx),
        payload: { title: 'Слой дневниковых подписей' },
      });
      assert.equal(layerRes.statusCode, 201, layerRes.body);
      const layerId = (layerRes.json().data as { id: string }).id;
      const CLIENT = 'timelapse-diary-layer-client';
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
      const layerCommentRes = await ctx.app.inject({
        method: 'POST',
        url: `/api/v1/networks/${ctx.networkId}/thoughts/${layerThoughtId}/comments`,
        headers: { ...authHeaders(ctx), ...clientHeaders(CLIENT) },
        payload: {
          kind: 'chronological',
          title: 'Запись слоя',
          body_md: 'т',
          valid_from: T0,
          valid_to: T1,
        },
      });
      assert.equal(layerCommentRes.statusCode, 201, layerCommentRes.body);
      const layerCommentId = (layerCommentRes.json().data as { id: string }).id;

      const baseRes = await getDiary(ctx);
      const layerRes2 = await getDiary(ctx, clientHeaders(CLIENT));
      assert.equal(baseRes.statusCode, 200, baseRes.body);
      assert.equal(layerRes2.statusCode, 200, layerRes2.body);
      const baseLabels = labelsOf(baseRes);
      const layerLabels = labelsOf(layerRes2);
      assert.ok(
        baseLabels.some((label) => label.title === 'Основа'),
        'запись основы видна в основе',
      );
      assert.equal(
        labelById(baseLabels, layerCommentId),
        undefined,
        'запись рабочего слоя не видна из основы',
      );
      assert.ok(
        labelById(layerLabels, layerCommentId) !== undefined,
        'запись слоя видна в слое',
      );
      assert.notEqual(layerRes2.headers['etag'], baseRes.headers['etag'], 'ETag слоёв различаются');

      const layerAgain = await getDiary(ctx, clientHeaders(CLIENT));
      assert.equal(layerAgain.headers['etag'], layerRes2.headers['etag']);
      assert.deepEqual(labelsOf(layerAgain), layerLabels, 'кэш слоя не затёрт подписями основы');
    });

    it('ETag/If-None-Match: 304 без чтения БД, кэша и reader-пула; запись меняет ETag', async () => {
      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      createComment(
        ctx.ndb,
        'thought',
        a.id,
        { kind: 'chronological', title: 'Запись', body_md: 'т', valid_from: T0, valid_to: T1 },
        ctx.adminId,
      );
      const pool = spyPoolRun();
      const prepare = spyPrepare(ctx.ndb);
      try {
        const first = await getDiary(ctx);
        assert.equal(first.statusCode, 200, first.body);
        const etag = String(first.headers['etag']);
        assert.deepEqual(pool.ops, ['timelapse.diary'], 'первый запрос строит подписи в пуле');
        assert.equal(getViewResultCacheStats().stores, 1);

        pool.ops.length = 0;
        prepare.sql.length = 0;

        const conditional = await getDiary(ctx, { 'if-none-match': etag });
        assert.equal(conditional.statusCode, 304);
        assert.equal(conditional.rawPayload.length, 0, '304 без тела');
        assert.equal(conditional.headers['etag'], etag, '304 несёт ETag');
        assert.deepEqual(pool.ops, [], '304 не ставит задачу в reader-пул');
        assert.deepEqual(
          prepare.sql.filter((sql) => SNAPSHOT_VIEW_SQL.test(sql)),
          [],
          '304 не читает таблицы подписей',
        );

        const cached = await getDiary(ctx, { 'if-none-match': `"${'0'.repeat(64)}"` });
        assert.equal(cached.statusCode, 200, cached.body);
        assert.deepEqual(labelsOf(cached), labelsOf(first), 'кэш-попадание отдаёт те же подписи');
        assert.deepEqual(pool.ops, [], 'кэш-попадание не ходит в reader-пул');
        assert.equal(getViewResultCacheStats().hits, 1);

        // Семантическая запись сети через REST двигает поколение и меняет ETag.
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts/${a.id}/comments`,
          headers: authHeaders(ctx),
          payload: {
            kind: 'chronological',
            title: 'Новая запись',
            body_md: 'т',
            valid_from: T0,
            valid_to: T1,
          },
        });
        assert.equal(created.statusCode, 201, created.body);
        const newId = (created.json().data as { id: string }).id;

        pool.ops.length = 0;
        const afterWrite = await getDiary(ctx, { 'if-none-match': etag });
        assert.equal(afterWrite.statusCode, 200, 'старый ETag после записи не даёт 304');
        assert.notEqual(String(afterWrite.headers['etag']), etag, 'запись сети меняет ETag');
        assert.ok(
          labelById(labelsOf(afterWrite), newId) !== undefined,
          'новый ответ видит созданную запись',
        );
        assert.deepEqual(pool.ops, ['timelapse.diary'], 'после записи подписи пересобраны в пуле');
        assert.equal(getViewResultCacheStats().stale, 1);

        pool.ops.length = 0;
        const notModified = await getDiary(ctx, { 'if-none-match': String(afterWrite.headers['etag']) });
        assert.equal(notModified.statusCode, 304);
        assert.deepEqual(pool.ops, []);
      } finally {
        prepare.restore();
        pool.restore();
      }
    });

    it('reader-пул и синхронный фолбэк отдают идентичные подписи', async () => {
      const a = createThought(ctx.ndb, { title: 'A' }, ctx.adminId);
      createComment(
        ctx.ndb,
        'thought',
        a.id,
        { kind: 'chronological', title: 'Запись', body_md: '# Тело\nстрока', valid_from: T0, valid_to: T1 },
        ctx.adminId,
      );

      await closeReaderPool();
      assert.equal(getReaderPool(), null);
      const syncJson = await timelapseDiaryJsonAsync(ctx.ndb);
      resetViewResultCache();
      const syncRes = await getDiary(ctx);
      assert.equal(syncRes.statusCode, 200, syncRes.body);

      configureReaderPool({ size: 1, taskTimeoutMs: 60_000 });
      const poolJson = await timelapseDiaryJsonAsync(ctx.ndb);
      resetViewResultCache();
      const poolRes = await getDiary(ctx);
      assert.equal(poolRes.statusCode, 200, poolRes.body);

      assert.equal(poolJson, syncJson, 'JSON подписей совпадает побайтово (пул против фолбэка)');
      assert.deepEqual(labelsOf(poolRes), labelsOf(syncRes));
      assert.equal(poolRes.headers['etag'], syncRes.headers['etag']);
    });
  },
);
