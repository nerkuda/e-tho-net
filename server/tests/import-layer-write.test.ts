/**
 * Пилот слой-осознанной записи импорта `.etnx` (задача d9db372a, техпроект
 * 6d4161de): мысли, синонимы и постоянный комментарий пишутся в слой сессии.
 *
 * Проверяется:
 *   * новый манифест в сессии слоя создаёт строки мыслей, синонимов,
 *     постоянного комментария и его привязки только с `layer_id` слоя; снимок
 *     основы (хеш всех её таблиц) до и после совпадает;
 *   * обновление существующих мыслей основы по id и по заголовку идёт через
 *     `materializeShadow` — в слое тень с `base_version` предка и `version + 1`,
 *     основа и её версии не тронуты;
 *   * надгробие собственной строки слоя (мысль, синоним, постоянник, привязка)
 *     восстанавливается данными архива без дубля и сырой ошибки уникальности;
 *   * повторное применение того же манифеста в слой не плодит строк;
 *   * в сессии основы `UPDATE` адресован только основе: строки дочернего слоя
 *     не меняются.
 *
 * Проводной маршрут импорта в слое (REST/MCP) покрыт приёмочными тестами
 * `import-acceptance.test.ts`; этот тест зовёт доменную `applyManifest`
 * напрямую в контексте слоя — образец: layers-s3/s4 и
 * import-comment-permanent-layers.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, ETNX_VERSION, type Comment, type EtnxManifest, type Thought } from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';
import DatabaseConstructor from 'better-sqlite3';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { permanentCommentId } from '../src/db/comment-permanent-id.js';
import { createComment, getComment, updateComment } from '../src/domain/comment-service.js';
import { applyManifest } from '../src/domain/import-service.js';
import { assignHomeThought } from '../src/domain/network-home-service.js';
import { getHomeThoughtId } from '../src/domain/network-structure-service.js';
import {
  createThought,
  deleteThought,
  getThought,
  normalizeTitle,
  updateThought,
} from '../src/domain/thought-service.js';
import { createLogger } from '../src/logger.js';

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

const LAYER_A = '33333333-3333-4333-8333-333333333333';
const USER = 'user-import-layer';
const log = createLogger('silent');

/** Seed the layer hierarchy (base → A) — same shape as layers-s4 tests. */
function insertLayerA(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой A', 0, 1, 'u', ?, ?)`,
    )
    .run(LAYER_A, BASE_LAYER_ID, now, now);
}

/**
 * Снимок основы: SHA-256 всех логических таблиц сети, отфильтрованных по
 * `layer_id = основа` (для безслоевых таблиц — всех строк; у `layers` — только
 * строка основы). Теневые таблицы FTS5 — общий индекс всех слоёв, не снимок
 * основы; логические строки FTS входят через виртуальные таблицы с `layer_id`.
 */
function baseSnapshot(ndb: NetworkDb): string {
  const tables = ndb
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all() as Array<{ name: string }>;
  const hash = createHash('sha256');
  for (const { name } of tables) {
    if (/^fts_.+_(?:config|content|data|docsize|idx)$/.test(name)) continue;
    const cols = (ndb.pragma(`table_info("${name}")`) as Array<{ name: string }>).map((c) => c.name);
    let rows: unknown[];
    if (cols.includes('layer_id')) {
      rows = ndb.prepare(`SELECT * FROM "${name}" WHERE layer_id = ?`).all(BASE_LAYER_ID);
    } else if (name === 'layers') {
      rows = ndb.prepare('SELECT * FROM layers WHERE id = ?').all(BASE_LAYER_ID);
    } else {
      rows = ndb.prepare(`SELECT * FROM "${name}"`).all();
    }
    const serialized = rows.map((row) => JSON.stringify(row)).sort();
    hash.update(`${name}\u0000${serialized.join('\u0001')}\u0002`);
  }
  return hash.digest('hex');
}

/** Минимальный манифест с заданными секциями. */
function minimalManifest(extra: Partial<EtnxManifest> = {}): EtnxManifest {
  const now = new Date().toISOString();
  return {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: now,
    source: { network_id: 'src', network_name: 'src', user_id: USER },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [],
    publications: [],
    publication_order: [],
    publication_exclusions: [],
    shelves: [],
    shelf_items: [],
    ...extra,
  };
}

/** Постоянный комментарий мысли для манифеста. */
function permanentCommentRow(ownerId: string, id: string, body: string): Comment {
  const now = new Date().toISOString();
  return {
    id,
    owner_type: 'thought',
    owner_id: ownerId,
    targets: [{ owner_type: 'thought', owner_id: ownerId }],
    kind: 'permanent',
    title: null,
    body_md: body,
    body_html: renderMarkdown(body),
    valid_from: now,
    valid_to: null,
    use_time: false,
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
  };
}

/** Строка мысли слоя (физическое чтение — проверка изоляции строк). */
function physicalThought(
  ndb: NetworkDb,
  id: string,
  layerId: string,
): { title: string; icon: string | null; active: number; deleted: number; version: number; base_version: number } | undefined {
  return ndb
    .prepare(
      `SELECT title, icon, active, deleted, version, base_version
         FROM thoughts WHERE id = ? AND layer_id = ?`,
    )
    .get(id, layerId) as
    | { title: string; icon: string | null; active: number; deleted: number; version: number; base_version: number }
    | undefined;
}

/** Строка постоянного комментария слоя (физическое чтение). */
function physicalPermanent(
  ndb: NetworkDb,
  ownerId: string,
  layerId: string,
): { id: string; body_md: string; deleted: number; version: number; base_version: number } | undefined {
  return ndb
    .prepare(
      `SELECT id, body_md, deleted, version, base_version
         FROM comments
        WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'permanent' AND layer_id = ?`,
    )
    .get(ownerId, layerId) as
    | { id: string; body_md: string; deleted: number; version: number; base_version: number }
    | undefined;
}

/** Флаги HOME физической строки основы (проверка неизменности признаков). */
function baseHomeFlags(
  ndb: NetworkDb,
  thoughtId: string,
): { is_root: number; is_protected: number } | undefined {
  return ndb
    .prepare(
      'SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ? AND deleted = 0',
    )
    .get(thoughtId, BASE_LAYER_ID) as { is_root: number; is_protected: number } | undefined;
}

describe(
  'импорт .etnx в слой сессии — пилот: мысли, синонимы, постоянный комментарий (d9db372a)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('сессия слоя: новый манифест пишет только в слой; снимок основы не меняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const anchor = createThought(ndb, { title: 'Якорь основы' }, USER);
        const source = getThought(ndb, anchor.id);
        assert.ok(source !== null);
        const before = baseSnapshot(ndb);

        const manifestId = randomUUID();
        const title = `Новая мысль ${randomUUID().slice(0, 6)}`;
        const newThought: Thought = {
          ...source,
          id: manifestId,
          title,
          icon: '✨',
          synonyms: [],
          version: 1,
        };
        const synonym = 'Синоним новой';
        const permId = permanentCommentId('thought', manifestId);
        const manifest = minimalManifest({
          thoughts: [newThought],
          thought_synonyms: [
            { thought_id: manifestId, synonym, synonym_norm: normalizeTitle(synonym) },
          ],
          comments: [permanentCommentRow(manifestId, permId, 'тело нового')],
        });

        ndb.useLayer(LAYER_A);
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );

        assert.equal(result.thoughts_created, 1);
        assert.equal(result.links_created, 1, 'прикрепление корня пишется связью в слой');
        const createdId = result.thoughtIdRemap.get(manifestId);
        assert.ok(createdId !== undefined);
        assert.equal(createdId, manifestId, 'новая мысль сохраняет UUID архива (Q4)');
        const rootLinkId = result.createdLinkIds[0];
        assert.ok(rootLinkId !== undefined, 'id связи прикрепления корня');
        const rootLink = ndb
          .prepare('SELECT layer_id, source_id, target_id, deleted FROM links WHERE id = ?')
          .get(rootLinkId) as
          | { layer_id: string; source_id: string; target_id: string; deleted: number }
          | undefined;
        assert.ok(rootLink !== undefined, 'связь прикрепления лежит в слое A');
        assert.equal(rootLink.layer_id, LAYER_A);
        assert.equal(rootLink.source_id, anchor.id);
        assert.equal(rootLink.target_id, createdId);
        assert.equal(rootLink.deleted, 0);
        const baseRootLinkCount = (
          ndb
            .prepare('SELECT COUNT(*) AS c FROM links WHERE id = ? AND layer_id = ?')
            .get(rootLinkId, BASE_LAYER_ID) as { c: number }
        ).c;
        assert.equal(baseRootLinkCount, 0, 'в основе связи нет');

        // Строки созданы в слое сессии.
        const tRow = physicalThought(ndb, createdId, LAYER_A);
        assert.ok(tRow !== undefined, 'мысль лежит в слое A');
        assert.equal(tRow.title, title);
        assert.equal(tRow.deleted, 0);
        assert.equal(tRow.version, 1);
        assert.equal(tRow.base_version, 0);
        assert.equal(physicalThought(ndb, createdId, BASE_LAYER_ID), undefined, 'в основе мысли нет');

        const synRows = ndb
          .prepare(
            'SELECT layer_id, deleted FROM thought_synonyms WHERE thought_id = ? AND synonym_norm = ?',
          )
          .all(createdId, normalizeTitle(synonym)) as Array<{ layer_id: string; deleted: number }>;
        assert.equal(synRows.length, 1);
        assert.equal(synRows[0]?.layer_id, LAYER_A);
        assert.equal(synRows[0]?.deleted, 0);

        const cRow = physicalPermanent(ndb, createdId, LAYER_A);
        assert.ok(cRow !== undefined, 'постоянный комментарий лежит в слое A');
        assert.equal(cRow.id, permId);
        assert.equal(cRow.body_md, 'тело нового');
        assert.equal(physicalPermanent(ndb, createdId, BASE_LAYER_ID), undefined);

        const ctRows = ndb
          .prepare('SELECT layer_id, deleted FROM comment_targets WHERE comment_id = ?')
          .all(permId) as Array<{ layer_id: string; deleted: number }>;
        assert.equal(ctRows.length, 1);
        assert.equal(ctRows[0]?.layer_id, LAYER_A);
        assert.equal(ctRows[0]?.deleted, 0);

        // В контексте слоя всё видно, в основе — ничего.
        assert.equal(getThought(ndb, createdId)?.title, title);
        assert.equal(getComment(ndb, permId)?.body_md, 'тело нового');
        assert.equal(baseSnapshot(ndb), before, 'снимок основы до и после совпадает');

        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getThought(ndb, createdId), null, 'в основе импортированной мысли нет');
        assert.equal(getComment(ndb, permId), null, 'в основе постоянника нет');

        // Повтор того же манифеста в слой не плодит строк и не трогает основу.
        ndb.useLayer(LAYER_A);
        const countsBefore = ndb
          .prepare(
            `SELECT (SELECT COUNT(*) FROM thoughts WHERE layer_id = ?) AS thoughts,
                    (SELECT COUNT(*) FROM thought_synonyms WHERE layer_id = ?) AS synonyms,
                    (SELECT COUNT(*) FROM comments WHERE layer_id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets WHERE layer_id = ?) AS targets`,
          )
          .get(LAYER_A, LAYER_A, LAYER_A, LAYER_A) as Record<string, number>;
        const again = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );
        assert.equal(again.thoughts_created, 0);
        assert.equal(again.links_created, 0);
        const countsAfter = ndb
          .prepare(
            `SELECT (SELECT COUNT(*) FROM thoughts WHERE layer_id = ?) AS thoughts,
                    (SELECT COUNT(*) FROM thought_synonyms WHERE layer_id = ?) AS synonyms,
                    (SELECT COUNT(*) FROM comments WHERE layer_id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets WHERE layer_id = ?) AS targets`,
          )
          .get(LAYER_A, LAYER_A, LAYER_A, LAYER_A) as Record<string, number>;
        assert.deepEqual(countsAfter, countsBefore, 'повтор не добавил строк в слой');
        assert.equal(baseSnapshot(ndb), before, 'повтор в слой основа не меняет');
      } finally {
        ndb.close();
      }
    });

    it('сессия слоя: обновление по id и по заголовку — тени слоя с base_version; основа не меняется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const baseT1 = createThought(
          ndb,
          { title: 'База для id', synonyms: ['старый синоним'] },
          USER,
        );
        // Версия основы > 1, чтобы проверить base_version тени.
        updateThought(ndb, baseT1.id, { icon: '🧪' }, undefined, USER);
        const basePerm = createComment(
          ndb,
          'thought',
          baseT1.id,
          { kind: 'permanent', body_md: 'тело основы' },
          USER,
        );
        updateComment(ndb, basePerm.id, { body_md: 'тело основы v2' }, undefined, USER);
        const baseT2 = createThought(ndb, { title: 'Заголовок для слияния' }, USER);

        const baseT1Before = physicalThought(ndb, baseT1.id, BASE_LAYER_ID);
        const baseT2Before = physicalThought(ndb, baseT2.id, BASE_LAYER_ID);
        const basePermBefore = physicalPermanent(ndb, baseT1.id, BASE_LAYER_ID);
        assert.ok(baseT1Before !== undefined && baseT2Before !== undefined && basePermBefore !== undefined);
        assert.equal(baseT1Before.version, 2);
        assert.equal(basePermBefore.version, 2);
        const before = baseSnapshot(ndb);

        const t1Dto = getThought(ndb, baseT1.id);
        const t2Dto = getThought(ndb, baseT2.id);
        assert.ok(t1Dto !== null && t2Dto !== null);
        const manifestT1: Thought = {
          ...t1Dto,
          title: 'База для id — импорт',
          icon: '🌟',
          synonyms: [],
        };
        const manifestIdT3 = randomUUID();
        const manifestT3: Thought = {
          ...t2Dto,
          id: manifestIdT3,
          icon: '★',
          active: false,
          synonyms: [],
        };
        const manifest = minimalManifest({
          thoughts: [manifestT1, manifestT3],
          thought_synonyms: [
            {
              thought_id: baseT1.id,
              synonym: 'новый синоним',
              synonym_norm: normalizeTitle('новый синоним'),
            },
            {
              thought_id: manifestIdT3,
              synonym: 'синоним по заголовку',
              synonym_norm: normalizeTitle('синоним по заголовку'),
            },
          ],
          comments: [
            permanentCommentRow(baseT1.id, basePerm.id, 'тело импорта'),
          ],
        });

        ndb.useLayer(LAYER_A);
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: baseT1.id },
          log,
        );

        assert.equal(result.thoughts_updated, 2, 'обновление по id и по заголовку');
        assert.deepEqual(
          [...result.updatedThoughtIds].sort(),
          [baseT1.id, baseT2.id].sort(),
          'обновлённые мысли — в updatedThoughtIds',
        );
        assert.equal(result.thoughts_created, 0);
        assert.equal(result.thoughtIdRemap.get(baseT1.id), baseT1.id);
        assert.equal(
          result.thoughtIdRemap.get(manifestIdT3),
          baseT2.id,
          'заголовок — второй ключ: UUID существующей мысли сохранён',
        );

        // Тени слоя A: base_version предка и version + 1.
        const layerT1 = physicalThought(ndb, baseT1.id, LAYER_A);
        assert.ok(layerT1 !== undefined);
        assert.equal(layerT1.title, 'База для id — импорт');
        assert.equal(layerT1.icon, '🌟');
        assert.equal(layerT1.base_version, baseT1Before.version);
        assert.equal(layerT1.version, baseT1Before.version + 1);

        const layerT2 = physicalThought(ndb, baseT2.id, LAYER_A);
        assert.ok(layerT2 !== undefined, 'тень мысли, совпавшей по заголовку');
        assert.equal(layerT2.title, 'Заголовок для слияния', 'заголовок при совпадении не меняется');
        assert.equal(layerT2.icon, '★');
        // Q14: флаги активности/корзины приёмника не перезаписываются архивом.
        assert.equal(layerT2.active, 1, 'флаг активности приёмника сохранён');
        assert.equal(
          result.warnings.some(
            (w) =>
              w.code === 'property_value_conflict' &&
              w.entity_type === 'thought' &&
              w.entity_id === baseT2.id &&
              w.details?.property === 'active',
          ),
          true,
          'расхождение флага активности — предупреждение',
        );
        assert.equal(layerT2.base_version, baseT2Before.version);
        assert.equal(layerT2.version, baseT2Before.version + 1);

        const layerPerm = physicalPermanent(ndb, baseT1.id, LAYER_A);
        assert.ok(layerPerm !== undefined);
        assert.equal(layerPerm.body_md, 'тело основы v2\n\nтело импорта');
        assert.equal(layerPerm.base_version, basePermBefore.version);
        assert.equal(layerPerm.version, basePermBefore.version + 1);

        // Синонимы: добавление, старая строка основы не дублирована в слое.
        const layerSynT1 = ndb
          .prepare(
            'SELECT synonym_norm FROM thought_synonyms WHERE thought_id = ? AND layer_id = ? ORDER BY synonym_norm',
          )
          .all(baseT1.id, LAYER_A) as Array<{ synonym_norm: string }>;
        assert.deepEqual(layerSynT1.map((r) => r.synonym_norm), [normalizeTitle('новый синоним')]);
        const layerSynT2 = ndb
          .prepare(
            'SELECT synonym_norm FROM thought_synonyms WHERE thought_id = ? AND layer_id = ? ORDER BY synonym_norm',
          )
          .all(baseT2.id, LAYER_A) as Array<{ synonym_norm: string }>;
        assert.deepEqual(layerSynT2.map((r) => r.synonym_norm), [normalizeTitle('синоним по заголовку')]);
        ndb.useLayer(LAYER_A);
        assert.deepEqual(
          getThought(ndb, baseT1.id)?.synonyms.sort(),
          ['новый синоним', 'старый синоним'].sort(),
          'в слое видны и синоним основы, и добавленный импортом',
        );
        assert.equal(getThought(ndb, baseT1.id)?.version, baseT1Before.version + 1);
        assert.equal(getComment(ndb, basePerm.id)?.body_md, 'тело основы v2\n\nтело импорта');

        // Основа не изменилась ни на строку.
        assert.equal(baseSnapshot(ndb), before, 'снимок основы до и после совпадает');
        assert.equal(physicalThought(ndb, baseT1.id, BASE_LAYER_ID)?.title, 'База для id');
        assert.equal(physicalThought(ndb, baseT1.id, BASE_LAYER_ID)?.version, baseT1Before.version);
        assert.equal(physicalPermanent(ndb, baseT1.id, BASE_LAYER_ID)?.body_md, 'тело основы v2');
        assert.equal(physicalPermanent(ndb, baseT1.id, BASE_LAYER_ID)?.version, basePermBefore.version);

        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getThought(ndb, baseT1.id)?.title, 'База для id');
        assert.equal(getComment(ndb, basePerm.id)?.body_md, 'тело основы v2');
      } finally {
        ndb.close();
      }
    });

    it('сессия слоя: надгробие своей строки слоя восстанавливается данными архива, без дубля; повтор идемпотентен', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const thought = createThought(
          ndb,
          { title: 'Мысль под надгробием', synonyms: ['базовый'] },
          USER,
        );
        const perm = createComment(
          ndb,
          'thought',
          thought.id,
          { kind: 'permanent', body_md: 'тело основы' },
          USER,
        );
        // Родитель импорта — видимая в слое мысль: доменная проверка
        // существования (ab854c72) отвергает скрытую надгробием мысль так же,
        // как REST сегодня (Q19 техпроекта 6d4161de не решается).
        const parent = createThought(ndb, { title: 'Родитель импорта в слое' }, USER);
        const before = baseSnapshot(ndb);

        // Штатное удаление мысли в слое — надгробия мысли, синонима, комментария и привязки.
        ndb.useLayer(LAYER_A);
        deleteThought(ndb, thought.id, undefined, USER);
        assert.equal(getThought(ndb, thought.id), null);
        assert.equal(getComment(ndb, perm.id), null);
        const tombThought = physicalThought(ndb, thought.id, LAYER_A);
        assert.ok(tombThought !== undefined);
        assert.equal(tombThought.deleted, 1);
        const tombPerm = physicalPermanent(ndb, thought.id, LAYER_A);
        assert.ok(tombPerm !== undefined);
        assert.equal(tombPerm.deleted, 1);
        const tombSyn = ndb
          .prepare(
            'SELECT deleted FROM thought_synonyms WHERE thought_id = ? AND layer_id = ?',
          )
          .all(thought.id, LAYER_A) as Array<{ deleted: number }>;
        assert.equal(tombSyn.length, 1);
        assert.equal(tombSyn[0]?.deleted, 1);
        const tombTarget = ndb
          .prepare('SELECT deleted FROM comment_targets WHERE comment_id = ? AND layer_id = ?')
          .all(perm.id, LAYER_A) as Array<{ deleted: number }>;
        assert.equal(tombTarget.length, 1);
        assert.equal(tombTarget[0]?.deleted, 1);
        assert.equal(baseSnapshot(ndb), before, 'надгробия слоя основу не меняют');

        // В слое мысль скрыта, поэтому DTO берём из основы.
        ndb.useLayer(BASE_LAYER_ID);
        const baseThoughtDto = getThought(ndb, thought.id);
        assert.ok(baseThoughtDto !== null);
        ndb.useLayer(LAYER_A);

        const manifest = minimalManifest({
          thoughts: [
            {
              ...baseThoughtDto,
              title: 'Мысль под надгробием — архив',
              icon: '♻️',
              synonyms: [],
            },
          ],
          thought_synonyms: [
            {
              thought_id: thought.id,
              synonym: 'базовый',
              synonym_norm: normalizeTitle('базовый'),
            },
            {
              thought_id: thought.id,
              synonym: 'архивный',
              synonym_norm: normalizeTitle('архивный'),
            },
          ],
          comments: [permanentCommentRow(thought.id, perm.id, 'архивное тело')],
        });

        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: parent.id },
          log,
        );

        assert.equal(result.thoughts_updated, 1, 'восстановление — обновление строки слоя');
        assert.deepEqual(result.updatedThoughtIds, [thought.id], 'восстановленная мысль — в updatedThoughtIds');
        assert.equal(result.thoughts_created, 0, 'дубль не создан');
        assert.equal(result.thoughtIdRemap.get(thought.id), thought.id);
        assert.equal(result.permanent_comments_updated, 1);

        // Мысль: та же строка слоя ожила данными архива.
        const restoredThought = physicalThought(ndb, thought.id, LAYER_A);
        assert.ok(restoredThought !== undefined);
        assert.equal(restoredThought.deleted, 0);
        assert.equal(restoredThought.title, 'Мысль под надгробием — архив');
        assert.equal(restoredThought.icon, '♻️');
        assert.equal(restoredThought.base_version, tombThought.base_version);
        assert.equal(restoredThought.version, tombThought.version + 1);
        const thoughtRows = ndb
          .prepare('SELECT COUNT(*) AS c FROM thoughts WHERE id = ?')
          .get(thought.id) as { c: number };
        assert.equal(thoughtRows.c, 2, 'одна строка в основе и одна в слое — без дубля в слое');

        // Синонимы: надгробие ожило, новый добавился, старый не задвоен.
        const layerSyn = ndb
          .prepare(
            'SELECT synonym_norm, deleted FROM thought_synonyms WHERE thought_id = ? AND layer_id = ? ORDER BY synonym_norm',
          )
          .all(thought.id, LAYER_A) as Array<{ synonym_norm: string; deleted: number }>;
        assert.deepEqual(
          layerSyn,
          [
            { synonym_norm: normalizeTitle('архивный'), deleted: 0 },
            { synonym_norm: normalizeTitle('базовый'), deleted: 0 },
          ],
          'в слое ровно две живые строки синонимов',
        );

        // Постоянник и привязка: надгробия ожили в слое, основа не тронута.
        const restoredPerm = physicalPermanent(ndb, thought.id, LAYER_A);
        assert.ok(restoredPerm !== undefined);
        assert.equal(restoredPerm.id, perm.id);
        assert.equal(restoredPerm.deleted, 0);
        assert.equal(restoredPerm.body_md, 'архивное тело');
        assert.equal(restoredPerm.version, tombPerm.version + 1);
        const restoredTarget = ndb
          .prepare(
            'SELECT deleted FROM comment_targets WHERE comment_id = ? AND layer_id = ?',
          )
          .all(perm.id, LAYER_A) as Array<{ deleted: number }>;
        assert.equal(restoredTarget.length, 1);
        assert.equal(restoredTarget[0]?.deleted, 0);

        assert.equal(getThought(ndb, thought.id)?.title, 'Мысль под надгробием — архив');
        assert.equal(getComment(ndb, perm.id)?.body_md, 'архивное тело');
        assert.equal(baseSnapshot(ndb), before, 'основа после восстановления не изменилась');

        // Повтор того же манифеста в слой не плодит строк.
        const layerCountsBefore = ndb
          .prepare(
            `SELECT (SELECT COUNT(*) FROM thoughts WHERE layer_id = ?) AS thoughts,
                    (SELECT COUNT(*) FROM thought_synonyms WHERE layer_id = ?) AS synonyms,
                    (SELECT COUNT(*) FROM comments WHERE layer_id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets WHERE layer_id = ?) AS targets`,
          )
          .get(LAYER_A, LAYER_A, LAYER_A, LAYER_A) as {
          thoughts: number;
          synonyms: number;
          comments: number;
          targets: number;
        };
        const again = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: parent.id },
          log,
        );
        assert.equal(again.thoughts_created, 0);
        assert.equal(again.thoughts_updated, 1);
        const layerCountsAfter = ndb
          .prepare(
            `SELECT (SELECT COUNT(*) FROM thoughts WHERE layer_id = ?) AS thoughts,
                    (SELECT COUNT(*) FROM thought_synonyms WHERE layer_id = ?) AS synonyms,
                    (SELECT COUNT(*) FROM comments WHERE layer_id = ?) AS comments,
                    (SELECT COUNT(*) FROM comment_targets WHERE layer_id = ?) AS targets`,
          )
          .get(LAYER_A, LAYER_A, LAYER_A, LAYER_A) as {
          thoughts: number;
          synonyms: number;
          comments: number;
          targets: number;
        };
        assert.deepEqual(layerCountsAfter, layerCountsBefore, 'повтор не добавил строк в слой');
        assert.equal(baseSnapshot(ndb), before, 'повтор в слой основа не меняет');

        // В основе по-прежнему своя (неизменная) редакция.
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getThought(ndb, thought.id)?.title, 'Мысль под надгробием');
        assert.equal(getComment(ndb, perm.id)?.body_md, 'тело основы');
      } finally {
        ndb.close();
      }
    });

    it('сессия основы: обновление не меняет строки дочернего слоя (UPDATE с layer_id)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const baseT1 = createThought(
          ndb,
          { title: 'Основа', synonyms: ['базовый синоним'] },
          USER,
        );
        const basePerm = createComment(
          ndb,
          'thought',
          baseT1.id,
          { kind: 'permanent', body_md: 'основа' },
          USER,
        );
        const baseT2 = createThought(ndb, { title: 'Заголовок основы' }, USER);

        // Слой A: тени мысли/комментария/второй мысли и свой синоним.
        ndb.useLayer(LAYER_A);
        updateThought(ndb, baseT1.id, { title: 'Основа — слой A' }, undefined, USER);
        updateComment(ndb, basePerm.id, { body_md: 'комментарий слоя A' }, undefined, USER);
        updateThought(ndb, baseT2.id, { icon: '🧪' }, undefined, USER);
        const synId = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thought_synonyms (id, thought_id, synonym, synonym_norm, layer_id)
             VALUES (?, ?, 'синоним слоя', ?, ?)`,
          )
          .run(synId, baseT1.id, normalizeTitle('синоним слоя'), LAYER_A);

        const baseT1VersionBefore = physicalThought(ndb, baseT1.id, BASE_LAYER_ID)?.version;
        assert.ok(baseT1VersionBefore !== undefined);
        const layerT1Before = physicalThought(ndb, baseT1.id, LAYER_A);
        const layerT2Before = physicalThought(ndb, baseT2.id, LAYER_A);
        const layerPermBefore = physicalPermanent(ndb, baseT1.id, LAYER_A);
        assert.ok(layerT1Before !== undefined && layerT2Before !== undefined && layerPermBefore !== undefined);
        const layerSynBefore = ndb
          .prepare('SELECT id, synonym_norm, deleted FROM thought_synonyms WHERE layer_id = ? ORDER BY id')
          .all(LAYER_A);

        // Импорт в сессии основы: обновляет мысли (id и заголовок), синоним и постоянник.
        ndb.useLayer(BASE_LAYER_ID);
        const t1Dto = getThought(ndb, baseT1.id);
        const t2Dto = getThought(ndb, baseT2.id);
        assert.ok(t1Dto !== null && t2Dto !== null);
        const manifestIdT3 = randomUUID();
        const manifest = minimalManifest({
          thoughts: [
            { ...t1Dto, title: 'Основа — импорт', icon: '★', synonyms: [] },
            { ...t2Dto, id: manifestIdT3, icon: '🔥', active: false, synonyms: [] },
          ],
          thought_synonyms: [
            {
              thought_id: baseT1.id,
              synonym: 'синоним импорта',
              synonym_norm: normalizeTitle('синоним импорта'),
            },
          ],
          comments: [permanentCommentRow(baseT1.id, basePerm.id, 'импорт в основу')],
        });
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: baseT1.id },
          log,
        );

        assert.equal(result.thoughts_updated, 2);
        assert.deepEqual(
          [...result.updatedThoughtIds].sort(),
          [baseT1.id, baseT2.id].sort(),
        );
        assert.equal(result.thoughts_created, 0);
        assert.equal(result.thoughtIdRemap.get(manifestIdT3), baseT2.id);

        // Основа обновлена как раньше.
        const baseT1After = physicalThought(ndb, baseT1.id, BASE_LAYER_ID);
        assert.ok(baseT1After !== undefined);
        assert.equal(baseT1After.title, 'Основа — импорт');
        assert.equal(baseT1After.version, baseT1VersionBefore + 1, 'версия основы выросла на 1');
        assert.equal(physicalThought(ndb, baseT2.id, BASE_LAYER_ID)?.icon, '🔥');
        assert.equal(
          physicalPermanent(ndb, baseT1.id, BASE_LAYER_ID)?.body_md,
          'основа\n\nимпорт в основу',
        );
        const baseSyn = ndb
          .prepare(
            'SELECT synonym_norm FROM thought_synonyms WHERE thought_id = ? AND layer_id = ? ORDER BY synonym_norm',
          )
          .all(baseT1.id, BASE_LAYER_ID) as Array<{ synonym_norm: string }>;
        assert.deepEqual(
          baseSyn.map((r) => r.synonym_norm),
          [normalizeTitle('базовый синоним'), normalizeTitle('синоним импорта')].sort(),
        );

        // Строки дочернего слоя не тронуты (побочный дефект UPDATE WHERE id = ?).
        assert.deepEqual(physicalThought(ndb, baseT1.id, LAYER_A), layerT1Before);
        assert.deepEqual(physicalThought(ndb, baseT2.id, LAYER_A), layerT2Before);
        assert.deepEqual(physicalPermanent(ndb, baseT1.id, LAYER_A), layerPermBefore);
        const layerSynAfter = ndb
          .prepare('SELECT id, synonym_norm, deleted FROM thought_synonyms WHERE layer_id = ? ORDER BY id')
          .all(LAYER_A);
        assert.deepEqual(layerSynAfter, layerSynBefore, 'синонимы слоя не тронуты импортом в основу');
      } finally {
        ndb.close();
      }
    });

    it('сессия слоя: home_thought_id архива не применяется — основа не меняется, предупреждение home_thought_skipped', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const previousHome = createThought(ndb, { title: 'Прежняя HOME сети' }, USER);
        assignHomeThought(ndb, previousHome.id);
        const archiveHome = createThought(ndb, { title: 'HOME архива' }, USER);
        const archiveHomeDto = getThought(ndb, archiveHome.id);
        assert.ok(archiveHomeDto !== null);
        assert.equal(getHomeThoughtId(ndb), previousHome.id);
        const before = baseSnapshot(ndb);

        const manifest = minimalManifest({
          thoughts: [{ ...archiveHomeDto, synonyms: [] }],
          home_thought_id: archiveHome.id,
        });

        ndb.useLayer(LAYER_A);
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: previousHome.id },
          log,
        );

        // Инвариант слоя: импорт в сеансе слоя не меняет основу — ни строк,
        // ни признаков HOME (до любого ответа Q1 техпроекта 6d4161de).
        assert.equal(baseSnapshot(ndb), before, 'снимок основы до и после совпадает');
        assert.deepEqual(
          baseHomeFlags(ndb, previousHome.id),
          { is_root: 1, is_protected: 1 },
          'прежняя HOME основа осталась HOME',
        );
        assert.deepEqual(
          baseHomeFlags(ndb, archiveHome.id),
          { is_root: 0, is_protected: 0 },
          'мысль HOME архива не получила признаки в основе',
        );
        assert.equal(getHomeThoughtId(ndb), previousHome.id, 'в чтении слоя HOME прежняя');
        assert.deepEqual(
          (result.warnings ?? []).filter((w) => w.code === 'home_thought_skipped'),
          [{ code: 'home_thought_skipped', entity_type: 'thought', entity_id: archiveHome.id }],
          'предупреждение адресует мысль HOME архива',
        );

        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(getHomeThoughtId(ndb), previousHome.id, 'в чтении основы HOME прежняя');
        assert.deepEqual(baseHomeFlags(ndb, archiveHome.id), { is_root: 0, is_protected: 0 });
      } finally {
        ndb.close();
      }
    });

    it('сессия основы: home_thought_id архива по-прежнему применяется (предупреждения нет)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        insertLayerA(ndb);
        const previousHome = createThought(ndb, { title: 'Прежняя HOME сети' }, USER);
        assignHomeThought(ndb, previousHome.id);
        const archiveHome = createThought(ndb, { title: 'HOME архива' }, USER);
        const archiveHomeDto = getThought(ndb, archiveHome.id);
        assert.ok(archiveHomeDto !== null);

        const manifest = minimalManifest({
          thoughts: [{ ...archiveHomeDto, synonyms: [] }],
          home_thought_id: archiveHome.id,
        });
        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: previousHome.id },
          log,
        );

        assert.deepEqual(baseHomeFlags(ndb, archiveHome.id), { is_root: 1, is_protected: 1 });
        assert.deepEqual(baseHomeFlags(ndb, previousHome.id), { is_root: 0, is_protected: 0 });
        assert.equal(getHomeThoughtId(ndb), archiveHome.id);
        assert.deepEqual(
          (result.warnings ?? []).filter((w) => w.code === 'home_thought_skipped'),
          [],
          'в основе предупреждения о пропуске нет',
        );
      } finally {
        ndb.close();
      }
    });
  },
);
