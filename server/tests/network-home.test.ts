/**
 * Домен назначения HOME существующей сети (задача 1013b281, версия 0.17.2,
 * требование `7de2f3e0`).
 *
 * Проверяет: назначение и переназначение (в сети ровно одна HOME, признаки
 * снимаются с прежней), no-op повтора, отказы (несуществующая, неактивная,
 * помеченная на удаление, мысль только слоя), защиту `PROTECTED_ENTITY` после
 * назначения и «видимость во всех слоях»: признаки HOME физически пишутся и в
 * строку основы, и в живые тени слоёв, поэтому `thoughts_v` в слоевой сессии
 * показывает вход так же, как основа (без этого тень с прежним `is_root = 0`
 * скрывала бы HOME, а слияние слоя затирало бы признак в основе).
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { mergeLayer } from '../src/domain/merge-service.js';
import { assignHomeThought, restoreHomeThought } from '../src/domain/network-home-service.js';
import { getHomeThought, getHomeThoughtId } from '../src/domain/network-structure-service.js';
import { createThought, deleteThought, updateThought } from '../src/domain/thought-service.js';

/** Слой-потомок основы для проверки «видно во всех слоях». */
const LAYER_A = '11111111-1111-4111-8111-111111111111';
const ACTOR = 'user-1013b281';

function nativeAvailable(): boolean {
  try {
    const db = new DatabaseConstructor(':memory:');
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** Флаги HOME физической строки основы (`deleted = 0`). */
function baseFlags(ndb: NetworkDb, thoughtId: string): { is_root: number; is_protected: number } {
  const row = ndb
    .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ? AND deleted = 0')
    .get(thoughtId, BASE_LAYER_ID) as { is_root: number; is_protected: number } | undefined;
  assert.ok(row !== undefined, `нет строки основы для мысли ${thoughtId}`);
  return row;
}

/** Число мыслей сети с `is_root = 1` (по представлению текущего контекста). */
function homeCount(ndb: NetworkDb): number {
  const row = ndb.prepare('SELECT COUNT(*) AS c FROM thoughts_v WHERE is_root = 1').get() as {
    c: number;
  };
  return row.c;
}

/** Создать слой-потомок основы. */
function insertLayer(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, ?, ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, ACTOR, now, now);
}

/**
 * Тень мысли в слое: копия версии основы с признаками HOME, как их оставила
 * материализация ДО назначения входом (`is_root = 0`, `is_protected = 0`).
 * `base_version` фиксируется на версии основы (§5.1) — иначе слияние увидит
 * расхождение с предком.
 */
function insertShadow(ndb: NetworkDb, baseId: string, layerTitle: string): void {
  const now = new Date().toISOString();
  const base = ndb
    .prepare('SELECT title_norm, version FROM thoughts WHERE id = ? AND layer_id = ?')
    .get(baseId, BASE_LAYER_ID) as { title_norm: string; version: number };
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, is_root, is_protected,
                             base_version, version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      baseId,
      LAYER_A,
      layerTitle,
      base.title_norm,
      base.version,
      base.version,
      now,
      ACTOR,
      now,
      ACTOR,
    );
}

/** Ошибка `EtnError` ожидаемого кода (и, если задан, `details.reason`). */
function etnError(code: string, reason?: string): (err: unknown) => boolean {
  return (err: unknown): boolean => {
    if (!(err instanceof EtnError) || err.code !== code) return false;
    if (reason !== undefined) {
      assert.equal((err.details as { reason?: string } | undefined)?.reason, reason);
    }
    return true;
  };
}

describe('assignHomeThought — назначение HOME существующей сети (1013b281)', { skip: !nativeAvailable() }, () => {
  it('назначает HOME сети без входа, переназначает и делает повторное назначение no-op', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const one = createThought(ndb, { title: 'One' }, ACTOR);
      const two = createThought(ndb, { title: 'Two' }, ACTOR);
      assert.equal(getHomeThoughtId(ndb), null, 'у свежей in-memory сети HOME нет');

      const first = assignHomeThought(ndb, one.id);
      assert.deepEqual(first, {
        previous_home_thought_id: null,
        home_thought_id: one.id,
        unchanged: false,
      });
      assert.deepEqual(baseFlags(ndb, one.id), { is_root: 1, is_protected: 1 });
      assert.equal(getHomeThoughtId(ndb), one.id);
      assert.equal(getHomeThought(ndb)?.title, 'One');
      assert.equal(homeCount(ndb), 1);

      // Признаки — инфраструктура сети, а не правка мысли: версия не растёт.
      const versionRow = ndb
        .prepare('SELECT version FROM thoughts WHERE id = ? AND layer_id = ?')
        .get(one.id, BASE_LAYER_ID) as { version: number };
      assert.equal(versionRow.version, 1, 'назначение HOME не редактирует мысль');

      // Повтор того же входа — no-op: прежний вход остаётся, ни одна строка не
      // изменилась.
      const repeat = assignHomeThought(ndb, one.id);
      assert.deepEqual(repeat, {
        previous_home_thought_id: one.id,
        home_thought_id: one.id,
        unchanged: true,
      });

      const second = assignHomeThought(ndb, two.id);
      assert.deepEqual(second, {
        previous_home_thought_id: one.id,
        home_thought_id: two.id,
        unchanged: false,
      });
      assert.deepEqual(baseFlags(ndb, one.id), { is_root: 0, is_protected: 0 });
      assert.deepEqual(baseFlags(ndb, two.id), { is_root: 1, is_protected: 1 });
      assert.equal(homeCount(ndb), 1, 'в сети ровно одна HOME');
      assert.equal(getHomeThought(ndb)?.title, 'Two');
    } finally {
      ndb.close();
    }
  });

  it('снимает признаки со всех лишних корней (аномалия «два корня»)', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const one = createThought(ndb, { title: 'One' }, ACTOR);
      const two = createThought(ndb, { title: 'Two' }, ACTOR);
      const three = createThought(ndb, { title: 'Three' }, ACTOR);
      assignHomeThought(ndb, one.id);
      // Портим данные вручную: у сети появился второй корень.
      ndb
        .prepare('UPDATE thoughts SET is_root = 1, is_protected = 1 WHERE id = ? AND layer_id = ?')
        .run(two.id, BASE_LAYER_ID);
      assert.equal(homeCount(ndb), 2);

      const result = assignHomeThought(ndb, three.id);
      // При двух корнях «прежняя» — детерминированная по id первая из них.
      assert.ok([one.id, two.id].includes(result.previous_home_thought_id ?? ''));
      assert.equal(homeCount(ndb), 1);
      assert.deepEqual(baseFlags(ndb, one.id), { is_root: 0, is_protected: 0 });
      assert.deepEqual(baseFlags(ndb, two.id), { is_root: 0, is_protected: 0 });
      assert.deepEqual(baseFlags(ndb, three.id), { is_root: 1, is_protected: 1 });
    } finally {
      ndb.close();
    }
  });

  it('аномалия «два корня» чистится и повторным назначением текущей HOME', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const one = createThought(ndb, { title: 'One' }, ACTOR);
      const two = createThought(ndb, { title: 'Two' }, ACTOR);
      const three = createThought(ndb, { title: 'Three' }, ACTOR);
      // Ветка no-op требует, чтобы запрошенная мысль была первой по id среди
      // корней (`getHomeThoughtId` — ORDER BY id ASC): берём минимальный id.
      const ids = [one.id, two.id, three.id].sort();
      const home = ids[0]!;
      const extra = ids[1]!;
      assignHomeThought(ndb, home);
      // Портим данные вручную: у сети появился второй корень.
      ndb
        .prepare('UPDATE thoughts SET is_root = 1, is_protected = 1 WHERE id = ? AND layer_id = ?')
        .run(extra, BASE_LAYER_ID);
      assert.equal(homeCount(ndb), 2);

      const repeat = assignHomeThought(ndb, home);
      assert.equal(repeat.unchanged, true, 'повтор текущей HOME остаётся no-op');
      assert.equal(repeat.home_thought_id, home);
      assert.equal(homeCount(ndb), 1, 'аномалия вычищена даже при повторе');
      assert.deepEqual(baseFlags(ndb, home), { is_root: 1, is_protected: 1 });
      assert.deepEqual(baseFlags(ndb, extra), { is_root: 0, is_protected: 0 });
    } finally {
      ndb.close();
    }
  });

  it('отказывает несуществующей, неактивной и помеченной на удаление мысли', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const home = createThought(ndb, { title: 'Home' }, ACTOR);
      const target = createThought(ndb, { title: 'Target' }, ACTOR);
      assignHomeThought(ndb, home.id);

      assert.throws(
        () => assignHomeThought(ndb, randomUUID()),
        etnError('NOT_FOUND'),
        'несуществующая мысль — NOT_FOUND',
      );

      updateThought(ndb, target.id, { active: false }, undefined, ACTOR);
      assert.throws(() => assignHomeThought(ndb, target.id), etnError('VALIDATION_ERROR', 'inactive'));

      updateThought(ndb, target.id, { active: true, marked_for_deletion: true }, undefined, ACTOR);
      assert.throws(() => assignHomeThought(ndb, target.id), etnError('VALIDATION_ERROR', 'trashed'));

      assert.throws(() => assignHomeThought(ndb, '   '), etnError('VALIDATION_ERROR'));
      // Отказы ничего не сдвинули: вход — прежняя HOME, она же единственная.
      assert.equal(getHomeThoughtId(ndb), home.id);
      assert.equal(homeCount(ndb), 1);
      assert.deepEqual(baseFlags(ndb, target.id), { is_root: 0, is_protected: 0 });
    } finally {
      ndb.close();
    }
  });

  it('после назначения деактивация и удаление HOME — PROTECTED_ENTITY', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const home = createThought(ndb, { title: 'Home' }, ACTOR);
      assignHomeThought(ndb, home.id);
      assert.throws(
        () => updateThought(ndb, home.id, { active: false }, undefined, ACTOR),
        etnError('PROTECTED_ENTITY'),
      );
      assert.throws(() => deleteThought(ndb, home.id, undefined, ACTOR), etnError('PROTECTED_ENTITY'));
      assert.deepEqual(baseFlags(ndb, home.id), { is_root: 1, is_protected: 1 });
    } finally {
      ndb.close();
    }
  });

  it('признаки HOME видны в слоевой сессии через тень (запись во все слои)', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const one = createThought(ndb, { title: 'One' }, ACTOR);
      const two = createThought(ndb, { title: 'Two' }, ACTOR);
      insertLayer(ndb);
      // Обе тени материализованы ДО назначения: их `is_root = 0`, `is_protected = 0`.
      insertShadow(ndb, one.id, 'One в слое');
      insertShadow(ndb, two.id, 'Two в слое');

      // Назначение идёт в контексте основы (как NetworkService.setHomeThought).
      assignHomeThought(ndb, two.id);
      assert.deepEqual(baseFlags(ndb, one.id), { is_root: 0, is_protected: 0 });
      assert.deepEqual(baseFlags(ndb, two.id), { is_root: 1, is_protected: 1 });

      ndb.useLayer(LAYER_A);
      assert.equal(getHomeThoughtId(ndb), two.id, 'тень с прежним is_root не скрывает HOME');
      assert.equal(getHomeThought(ndb)?.title, 'Two в слое', 'название — из слоя');
      assert.equal(homeCount(ndb), 1);
      // Защита читает признак из представления слоя — он синхронизирован.
      assert.throws(
        () => updateThought(ndb, two.id, { active: false }, undefined, ACTOR),
        etnError('PROTECTED_ENTITY'),
      );
      assert.throws(() => deleteThought(ndb, two.id, undefined, ACTOR), etnError('PROTECTED_ENTITY'));
    } finally {
      ndb.close();
    }
  });

  it('слияние слоя не затирает HOME устаревшей тенью (копируются все колонки)', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      const one = createThought(ndb, { title: 'One' }, ACTOR);
      const two = createThought(ndb, { title: 'Two' }, ACTOR);
      insertLayer(ndb);
      // Тени материализованы ДО назначения: обе несут прежние 0/0.
      insertShadow(ndb, one.id, 'One в слое');
      insertShadow(ndb, two.id, 'Two в слое');
      const shadowFlags = (id: string): { is_root: number; is_protected: number } =>
        ndb
          .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(id, LAYER_A) as { is_root: number; is_protected: number };

      assignHomeThought(ndb, two.id);
      // Назначение синхронизировало и строки слоя: тень не несёт устаревших 0/0.
      assert.deepEqual(shadowFlags(two.id), { is_root: 1, is_protected: 1 });
      assert.deepEqual(shadowFlags(one.id), { is_root: 0, is_protected: 0 });

      const report = mergeLayer(ndb, LAYER_A, undefined, ACTOR);
      assert.deepEqual(report.skipped, []);
      // Слияние переносит все колонки тени в основу — HOME остаётся HOME.
      assert.deepEqual(baseFlags(ndb, two.id), { is_root: 1, is_protected: 1 });
      assert.deepEqual(baseFlags(ndb, one.id), { is_root: 0, is_protected: 0 });
      assert.equal(getHomeThoughtId(ndb), two.id);
      assert.equal(homeCount(ndb), 1);
      // Строк слоя у мыслей не осталось: слияние действительно состоялось.
      assert.equal(
        (
          ndb.prepare('SELECT COUNT(*) AS c FROM thoughts WHERE layer_id = ?').get(LAYER_A) as {
            c: number;
          }
        ).c,
        0,
      );
    } finally {
      ndb.close();
    }
  });

  it('мысль, существующая только в слое, HOME стать не может; restoreHomeThought — может', () => {
    const ndb = createInMemoryNetworkDb();
    try {
      insertLayer(ndb);
      const layerOnly = randomUUID();
      const now = new Date().toISOString();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, layer_id, title, title_norm, version, created_at, created_by, updated_at, updated_by)
           VALUES (?, ?, 'Layer only', 'layer only', 1, ?, ?, ?, ?)`,
        )
        .run(layerOnly, LAYER_A, now, ACTOR, now, ACTOR);

      assert.throws(
        () => assignHomeThought(ndb, layerOnly),
        etnError('NOT_FOUND'),
        'HOME — свойство основы, тень сетью не становится',
      );

      // Импорт восстанавливает вход без проверки активности/корзины, но только
      // для существующей строки основы.
      const imported = createThought(ndb, { title: 'Imported' }, ACTOR);
      updateThought(ndb, imported.id, { active: false, marked_for_deletion: true }, undefined, ACTOR);
      assert.equal(restoreHomeThought(ndb, imported.id), true);
      assert.deepEqual(baseFlags(ndb, imported.id), { is_root: 1, is_protected: 1 });
      assert.equal(restoreHomeThought(ndb, randomUUID()), false);
    } finally {
      ndb.close();
    }
  });
});
