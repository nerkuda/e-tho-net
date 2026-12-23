/**
 * Слияние слоя и модель владельцев вложений `attachment_owners` (0.12.1, задача
 * ff69343a; тех.проект «Общие вложения» f9b8917c; ADR 9f90b010; спека слоёв
 * b80cba23; сущности `attachments` 19dd0b5d и `attachment_owners` 2868dac0).
 *
 * Пробы доменного ядра слияния на СЫРЫХ слоевых данных — владения вставляются
 * напрямую в таблицу (переходный период: владения пишет только миграция, задача
 * домена 7678876a ещё впереди). Проверяется:
 *
 *   * замыкание и посрочный реплей строк владений: владение слоя доезжает до
 *     основы, вложение/владелец разрешаются по цепочке, неразрешимое вложение —
 *     `missing_closure`;
 *   * исчезновение вложения: когда после слияния во ВСЕХ рабочих слоях не
 *     осталось живого владения, строка вложения убирается из цели, а висячий
 *     `icon_attachment_id` мысли обнуляется;
 *   * пока у вложения есть живого владельца (в т.ч. другого) — вложение и
 *     указатель не трогаются.
 *
 * Пропускается, когда нативная сборка `better-sqlite3` недоступна.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { materializeShadow, materializeTombstone } from '../src/db/layer-write.js';
import {
  discardLayerThought,
  mergeLayer,
  mergeLayerThought,
  type MergeSelection,
} from '../src/domain/merge-service.js';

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

/** Слой работы — прямой ребёнок основы. */
function seedLayer(ndb: NetworkDb): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO layers (id, parent_id, title, is_base, depth, created_by, created_at, last_activity_at)
       VALUES (?, ?, 'Слой', 0, 1, 'u', ?, ?)`,
    )
    .run(id, BASE_LAYER_ID, now, now);
  return id;
}

/** Мысль в указанном слое (сырые данные). */
function seedThought(ndb: NetworkDb, id: string, title: string, layerId: string = BASE_LAYER_ID): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, active, is_protected, is_root,
         created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, 1, 0, 0, ?, 'u', ?, 'u')`,
    )
    .run(id, layerId, title, title.toLowerCase(), now, now);
}

/** Связь в указанном слое (сырые данные). */
function seedLink(
  ndb: NetworkDb,
  id: string,
  sourceId: string,
  targetId: string,
  layerId: string = BASE_LAYER_ID,
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, active,
         created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, 1, ?, ?, 'u', 'u')`,
    )
    .run(id, layerId, sourceId, targetId, now, now);
}

/** Постоянный комментарий мысли в указанном слое (сырые данные). */
function seedComment(
  ndb: NetworkDb,
  id: string,
  ownerId: string,
  bodyMd: string,
  layerId: string = BASE_LAYER_ID,
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO comments (id, layer_id, owner_type, owner_id, kind, body_md, body_html,
         valid_from, created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, 'thought', ?, 'permanent', ?, ?, ?, ?, ?, 'u', 'u')`,
    )
    .run(id, layerId, ownerId, bodyMd, `<p>${bodyMd}</p>`, now, now, now);
}

/** Живые строки сущности `id` в рабочих (не служебных) слоях. */
function liveEntityRows(ndb: NetworkDb, table: 'thoughts' | 'links' | 'comments', id: string): number {
  return (
    ndb
      .prepare(
        `SELECT COUNT(*) AS c FROM ${table} t
         JOIN layers l ON l.id = t.layer_id AND l.is_service = 0
         WHERE t.id = ? AND t.deleted = 0`,
      )
      .get(id) as { c: number }
  ).c;
}

/** Строка вложения (owner-колонки — легаси-путь домена, переходный период). */
function seedAttachment(
  ndb: NetworkDb,
  id: string,
  layerId: string = BASE_LAYER_ID,
  ownerType = 'thought',
  ownerId = 'legacy-owner',
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO attachments (id, layer_id, owner_type, owner_id, kind, url, position,
         created_at, created_by)
       VALUES (?, ?, ?, ?, 'url', 'http://example.test/a', 0, ?, 'u')`,
    )
    .run(id, layerId, ownerType, ownerId, now);
}

/** Публикация с обложкой-вложением (сырые данные). */
function seedPublication(ndb: NetworkDb, id: string, title: string, coverId: string): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO publications (id, layer_id, title, cover_attachment_id,
         created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, ?, ?, 'u', ?, 'u')`,
    )
    .run(id, BASE_LAYER_ID, title, coverId, now, now);
}

/** Одна строка владения (attachment_owners) напрямую. */
function seedOwnership(
  ndb: NetworkDb,
  args: {
    id: string;
    layerId?: string;
    attachmentId: string;
    ownerId: string;
    ownerType?: string;
    deleted?: number;
    position?: number;
  },
): void {
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO attachment_owners (id, layer_id, deleted, base_version, attachment_id,
         owner_type, owner_id, position, created_at, created_by)
       VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, 'u')`,
    )
    .run(
      args.id,
      args.layerId ?? BASE_LAYER_ID,
      args.deleted ?? 0,
      args.attachmentId,
      args.ownerType ?? 'thought',
      args.ownerId,
      args.position ?? 0,
      now,
    );
}

/** Строки вложения `id` в конкретном слое, включая надгробия. */
function attachmentRowsInLayer(ndb: NetworkDb, id: string, layerId: string): number {
  return (
    ndb
      .prepare('SELECT COUNT(*) AS c FROM attachments WHERE id = ? AND layer_id = ?')
      .get(id, layerId) as { c: number }
  ).c;
}

/** Живые строки вложения `id` в рабочих (не служебных) слоях. */
function liveAttachmentRows(ndb: NetworkDb, id: string): number {
  return (
    ndb
      .prepare(
        `SELECT COUNT(*) AS c FROM attachments a
         JOIN layers l ON l.id = a.layer_id AND l.is_service = 0
         WHERE a.id = ? AND a.deleted = 0`,
      )
      .get(id) as { c: number }
  ).c;
}

/** Физические строки владения `ownerId` во всех слоях. */
function ownershipRows(ndb: NetworkDb, ownerId: string): Array<{ layer_id: string; deleted: number }> {
  return ndb
    .prepare('SELECT layer_id, deleted FROM attachment_owners WHERE owner_id = ?')
    .all(ownerId) as Array<{ layer_id: string; deleted: number }>;
}

describe(
  'merge + attachment_owners: замыкание, реплей и исчезновение вложения',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('владение слоя реплеится в основу; вложение разрешается по цепочке', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const t2 = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');
        seedThought(ndb, t2, 'T2');
        seedAttachment(ndb, att);
        seedOwnership(ndb, { id: 'own-1', attachmentId: att, ownerId: t });

        const layer = seedLayer(ndb);
        // Новое владение второго объекта, созданное В СЛОЕ.
        seedOwnership(ndb, { id: 'own-2', layerId: layer, attachmentId: att, ownerId: t2 });

        const report = mergeLayer(ndb, layer, undefined, 'u');

        assert.equal(report.applied.attachment_owners, 1);
        assert.deepEqual(report.skipped, []);
        // Владение доехало до основы; вложение живо (есть живые владельцы).
        assert.equal(ownershipRows(ndb, t2).filter((r) => r.layer_id === BASE_LAYER_ID && r.deleted === 0).length, 1);
        assert.equal(liveAttachmentRows(ndb, att), 1);
        // Строка слоя убрана (§8.4).
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS c FROM attachment_owners WHERE layer_id = ?').get(layer) as { c: number }).c,
          0,
        );
      } finally {
        ndb.close();
      }
    });

    it('владение с неразрешимым вложением — набор не замкнут (missing_closure)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        seedThought(ndb, t, 'T');
        const layer = seedLayer(ndb);
        seedOwnership(ndb, { id: 'own-bad', layerId: layer, attachmentId: 'no-such-att', ownerId: t });

        const selection: MergeSelection = { attachment_owners: ['own-bad'] };
        let error: EtnError | undefined;
        try {
          mergeLayer(ndb, layer, selection, 'u');
        } catch (err) {
          error = err as EtnError;
        }
        assert.ok(error instanceof EtnError, 'ожидалась EtnError');
        assert.equal(error!.code, 'VALIDATION_ERROR');
        const missing = (error!.details as { missing_closure: Array<{ table: string; id: string }> })
          .missing_closure;
        assert.deepEqual(missing, [
          { table: 'attachments', id: 'no-such-att', referenced_by: { table: 'attachment_owners', id: 'own-bad' } },
        ]);
        // Слой не тронут: реплей не состоялся.
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS c FROM attachment_owners WHERE layer_id = ?').get(layer) as { c: number }).c,
          1,
        );
      } finally {
        ndb.close();
      }
    });

    it('исчезновение вложения: нет живых владений — строка убрана, icon_attachment_id обнулён', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');
        seedAttachment(ndb, att);
        seedOwnership(ndb, { id: 'own-1', attachmentId: att, ownerId: t });
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(att, t, BASE_LAYER_ID);

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        // Снятие последнего владения в слое — надгробие строки владельца.
        assert.equal(materializeTombstone(ndb, 'attachment_owners', 'own-1'), true);
        ndb.useLayer(BASE_LAYER_ID);

        const report = mergeLayer(ndb, layer, undefined, 'u');

        assert.equal(report.applied.attachment_owners, 1);
        // Вложение исчезло: живых владений не осталось ни в одном рабочем слое.
        assert.equal(liveAttachmentRows(ndb, att), 0);
        // Висячий указатель иконки обнулён.
        const icon = (
          ndb
            .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(t, BASE_LAYER_ID) as { icon_attachment_id: string | null }
        ).icon_attachment_id;
        assert.equal(icon, null);
      } finally {
        ndb.close();
      }
    });

    it('вложение с другим живым владельцем не исчезает и указатель не обнуляется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const t2 = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');
        seedThought(ndb, t2, 'T2');
        seedAttachment(ndb, att);
        seedOwnership(ndb, { id: 'own-1', attachmentId: att, ownerId: t });
        seedOwnership(ndb, { id: 'own-2', attachmentId: att, ownerId: t2 });
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(att, t, BASE_LAYER_ID);

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        assert.equal(materializeTombstone(ndb, 'attachment_owners', 'own-1'), true);
        ndb.useLayer(BASE_LAYER_ID);

        mergeLayer(ndb, layer, undefined, 'u');

        // Живое владение own-2 удерживает вложение и указатель.
        assert.equal(liveAttachmentRows(ndb, att), 1);
        const icon = (
          ndb
            .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(t, BASE_LAYER_ID) as { icon_attachment_id: string | null }
        ).icon_attachment_id;
        assert.equal(icon, att);
      } finally {
        ndb.close();
      }
    });

    it('переходный период: вложение слоя по owner-колонкам едет с мыслью (mergeLayerThought), без висячего icon', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        // Доменный путь 0.12.1: вложение создано в слое с owner-колонками,
        // строк владений attachment_owners не появилось (их пишет только
        // миграция 050). Мысль ссылается на вложение как на иконку.
        seedAttachment(ndb, att, layer, 'thought', t);
        assert.equal(materializeShadow(ndb, 'thoughts', t), true);
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(att, t, layer);
        ndb.useLayer(BASE_LAYER_ID);

        mergeLayerThought(ndb, layer, t, 'overwrite', 'u');

        // Вложение доехало ДО ОСНОВЫ (а не осталось в слое)…
        assert.equal(attachmentRowsInLayer(ndb, att, BASE_LAYER_ID), 1);
        assert.equal(attachmentRowsInLayer(ndb, att, layer), 0);
        // …и потому указатель иконки мысли в основе разрешим (не висячий).
        const icon = (
          ndb
            .prepare('SELECT icon_attachment_id FROM thoughts WHERE id = ? AND layer_id = ?')
            .get(t, BASE_LAYER_ID) as { icon_attachment_id: string | null }
        ).icon_attachment_id;
        assert.equal(icon, att);
        assert.equal(attachmentRowsInLayer(ndb, att, BASE_LAYER_ID), 1);
      } finally {
        ndb.close();
      }
    });

    it('переходный период: отбрасывание мысли убирает вложение слоя по owner-колонкам, основу не трогает', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        seedAttachment(ndb, att, layer, 'thought', t);
        assert.equal(materializeShadow(ndb, 'thoughts', t), true);
        ndb
          .prepare('UPDATE thoughts SET icon_attachment_id = ? WHERE id = ? AND layer_id = ?')
          .run(att, t, layer);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.attachments, 1);
        assert.equal(discarded.discarded.thoughts, 1);
        // В основе вложения нет и не было — отбрасывание его не создаёт.
        assert.equal(liveAttachmentRows(ndb, att), 0);
      } finally {
        ndb.close();
      }
    });

    it('отбрасывание мысли возвращает снимок физически удалённого вложения слоя (0f3600f7)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        seedThought(ndb, randomUUID(), 'не-трогаемая', layer);
        seedAttachment(ndb, att, layer, 'thought', t);
        seedOwnership(ndb, {
          id: 'own-discard-1',
          layerId: layer,
          attachmentId: att,
          ownerId: t,
          ownerType: 'thought',
        });
        assert.equal(materializeShadow(ndb, 'thoughts', t), true);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.attachments, 1);
        assert.equal(liveAttachmentRows(ndb, att), 0);
        assert.deepEqual(discarded.deleted_attachments, [
          { id: att, title: null, url: 'http://example.test/a', file_path: null },
        ]);
      } finally {
        ndb.close();
      }
    });

    it('отбрасывание мысли не отчитывается о вложении, живая строка которого осталась в основе (0f3600f7)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const att = randomUUID();
        seedThought(ndb, t, 'T');
        seedAttachment(ndb, att, BASE_LAYER_ID, 'thought', t);
        seedOwnership(ndb, {
          id: 'own-base-1',
          attachmentId: att,
          ownerId: t,
          ownerType: 'thought',
        });

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        // Правка вложения в слое — тень строки вложения в слое.
        assert.equal(materializeShadow(ndb, 'attachments', att), true);
        ndb
          .prepare('UPDATE attachments SET title = ? WHERE id = ? AND layer_id = ?')
          .run('в слое', att, layer);
        assert.equal(materializeShadow(ndb, 'thoughts', t), true);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.attachments, 1, 'тень вложения слоя удалена');
        assert.deepEqual(discarded.deleted_attachments, [], 'живое вложение основы не удалено');
        assert.equal(liveAttachmentRows(ndb, att), 1);
      } finally {
        ndb.close();
      }
    });

    it('отбрасывание мысли возвращает снимки физически удалённых мысли, связи и комментария слоя (ef36e23a)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const baseThought = randomUUID();
        const t = randomUUID();
        const link = randomUUID();
        const comment = randomUUID();
        seedThought(ndb, baseThought, 'Мысль основы');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        seedThought(ndb, t, 'Создана в слое', layer);
        seedLink(ndb, link, baseThought, t, layer);
        seedComment(ndb, comment, t, 'Постоянный комментарий слоя', layer);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.thoughts, 1);
        assert.equal(liveEntityRows(ndb, 'thoughts', t), 0);
        assert.deepEqual(discarded.deleted_thoughts, [
          { id: t, title: 'Создана в слое', type_id: null },
        ]);
        assert.equal(discarded.discarded.links, 1);
        assert.equal(liveEntityRows(ndb, 'links', link), 0);
        assert.deepEqual(discarded.deleted_links, [
          { id: link, source_id: baseThought, target_id: t, type_id: null },
        ]);
        assert.equal(discarded.discarded.comments, 1);
        assert.equal(liveEntityRows(ndb, 'comments', comment), 0);
        assert.deepEqual(discarded.deleted_comments, [
          { id: comment, owner_type: 'thought', body_md: 'Постоянный комментарий слоя' },
        ]);
      } finally {
        ndb.close();
      }
    });

    it('отбрасывание мысли не отчитывается о мысли основы и её строках, оставшихся в основе (ef36e23a)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const t = randomUUID();
        const other = randomUUID();
        const link = randomUUID();
        const comment = randomUUID();
        seedThought(ndb, t, 'Мысль основы');
        seedThought(ndb, other, 'Другая мысль основы');
        seedLink(ndb, link, t, other);
        seedComment(ndb, comment, t, 'Комментарий основы');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        assert.equal(materializeShadow(ndb, 'thoughts', t), true);
        ndb
          .prepare('UPDATE thoughts SET title = ?, title_norm = ? WHERE id = ? AND layer_id = ?')
          .run('Мысль основы (слой)', 'мысль основы (слой)', t, layer);
        assert.equal(materializeShadow(ndb, 'links', link), true);
        assert.equal(materializeShadow(ndb, 'comments', comment), true);
        ndb
          .prepare('UPDATE comments SET body_md = ? WHERE id = ? AND layer_id = ?')
          .run('Комментарий основы (слой)', comment, layer);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.thoughts, 1, 'тень мысли слоя удалена');
        assert.deepEqual(discarded.deleted_thoughts, [], 'мысль основы осталась');
        assert.deepEqual(discarded.deleted_links, [], 'связь основы осталась');
        assert.deepEqual(discarded.deleted_comments, [], 'комментарий основы остался');
        assert.equal(liveEntityRows(ndb, 'thoughts', t), 1);
        assert.equal(liveEntityRows(ndb, 'links', link), 1);
        assert.equal(liveEntityRows(ndb, 'comments', comment), 1);
      } finally {
        ndb.close();
      }
    });

    it('отбрасывание мысли не пишет deleted о надгробиях слоя (ef36e23a)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const other = randomUUID();
        const t = randomUUID();
        const link = randomUUID();
        const comment = randomUUID();
        seedThought(ndb, other, 'Другая мысль основы');

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        seedThought(ndb, t, 'Надгробие мысли слоя', layer);
        seedLink(ndb, link, other, t, layer);
        seedComment(ndb, comment, t, 'Надгробие комментария слоя', layer);
        assert.equal(materializeTombstone(ndb, 'thoughts', t), true);
        assert.equal(materializeTombstone(ndb, 'links', link), true);
        assert.equal(materializeTombstone(ndb, 'comments', comment), true);
        ndb.useLayer(BASE_LAYER_ID);

        const discarded = discardLayerThought(ndb, layer, t);

        assert.equal(discarded.discarded.thoughts, 1);
        assert.equal(discarded.discarded.links, 1);
        assert.equal(discarded.discarded.comments, 1);
        assert.deepEqual(discarded.deleted_thoughts, [], 'надгробие мысли слоя не даёт deleted');
        assert.deepEqual(discarded.deleted_links, [], 'надгробие связи слоя не даёт deleted');
        assert.deepEqual(discarded.deleted_comments, [], 'надгробие комментария слоя не даёт deleted');
      } finally {
        ndb.close();
      }
    });

    it('исчезновение вложения обнуляет cover_attachment_id публикации', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const pub = randomUUID();
        const att = randomUUID();
        seedPublication(ndb, pub, 'Публикация', att);
        seedAttachment(ndb, att);
        seedOwnership(ndb, {
          id: 'own-pub',
          attachmentId: att,
          ownerId: pub,
          ownerType: 'publication',
        });

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        assert.equal(materializeTombstone(ndb, 'attachment_owners', 'own-pub'), true);
        ndb.useLayer(BASE_LAYER_ID);

        mergeLayer(ndb, layer, undefined, 'u');

        assert.equal(liveAttachmentRows(ndb, att), 0);
        const cover = (
          ndb
            .prepare('SELECT cover_attachment_id FROM publications WHERE id = ? AND layer_id = ?')
            .get(pub, BASE_LAYER_ID) as { cover_attachment_id: string | null }
        ).cover_attachment_id;
        assert.equal(cover, null);
      } finally {
        ndb.close();
      }
    });

    it('исчезновение вложения с владением owner_type=link', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const att = randomUUID();
        seedAttachment(ndb, att);
        seedOwnership(ndb, {
          id: 'own-link',
          attachmentId: att,
          ownerId: randomUUID(),
          ownerType: 'link',
        });

        const layer = seedLayer(ndb);
        ndb.useLayer(layer);
        assert.equal(materializeTombstone(ndb, 'attachment_owners', 'own-link'), true);
        ndb.useLayer(BASE_LAYER_ID);

        mergeLayer(ndb, layer, undefined, 'u');

        assert.equal(liveAttachmentRows(ndb, att), 0);
      } finally {
        ndb.close();
      }
    });
  },
);
