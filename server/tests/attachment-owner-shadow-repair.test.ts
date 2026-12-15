/**
 * Разовый ремонт теней владельцев вложений в неосновных слоях (ошибка
 * `30817bd2`, следствие `f9e2a5ec`).
 *
 * До фикса `f9e2a5ec` владение вложением в рабочем слое писалось без
 * материализации тени владельца (мысли/ребра/публикации). В таком слое
 * `listLinkChildHoldingLayers` не видит держателя: смена концов ребра в
 * родителе проходит, merge оставляет живое владение на мёртвом `link_id`, а
 * `checkLayerIntegrity` даёт `attachments owner missing → links`.
 *
 * Проверяется:
 *   * на снимке с такими строками ремонт материализует тень: инверсия ребра в
 *     родителе — 409 с `holding_layers` дочернего слоя, владение остаётся на
 *     живом id, `checkLayerIntegrity` пуст;
 *   * все три вида владельца (`thought`/`link`/`publication`);
 *   * повторный запуск идемпотентен; на БД без таких строк ремонт не пишет
 *     ничего;
 *   * владение на УДАЛЁННОМ владельце не ремонтируется (и нарушение
 *     целостности не прячется);
 *   * служебный (резервный) слой слияния не осматривается и не ремонтируется;
 *   * стартовый свип (`sweepAttachmentOwnerShadows`) отрабатывает на файловой
 *     сети и фиксирует версию в `_system.db`; после этого гейт не пропускает
 *     повторный проход — владение, записанное без тени ПОЗЖЕ, не ремонтируется.
 *
 * Требует нативного `better-sqlite3`; иначе пропускается.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { BASE_LAYER_ID, EtnError } from '@etn/shared';

import {
  closeNetworkDb,
  createInMemoryNetworkDb,
  openNetworkDb,
  type NetworkDb,
} from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { SystemDb } from '../src/db/system-db.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import {
  ATTACHMENT_OWNER_SHADOW_REPAIR_SETTING,
  ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION,
  repairAttachmentOwnerShadows,
  sweepAttachmentOwnerShadows,
} from '../src/domain/attachment-owner-shadow-repair.js';
import { checkLayerIntegrity } from '../src/domain/layer-integrity.js';
import { deleteLayer } from '../src/domain/layer-service.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import { mergeLayer } from '../src/domain/merge-service.js';
import { createPublication } from '../src/domain/publication-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { createLogger } from '../src/logger.js';
import { systemMigrationsDir } from '../src/paths.js';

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

const USER = 'u';
const LAYER_A = '11111111-1111-4111-8111-111111111111';
const CHILD = '77777777-7777-4777-8777-777777777777';
const SERVICE_LAYER = '99999999-9999-4999-8999-999999999999';

/**
 * Слои: рабочий родитель A (ребёнок основы), его ребёнок CHILD и служебный
 * (резервный) слой слияния — техническая копия для отката.
 */
function seedLayers(ndb: NetworkDb): void {
  const now = new Date().toISOString();
  const ins = ndb.prepare(
    `INSERT INTO layers (id, parent_id, title, is_base, is_service, depth, created_by, created_at, last_activity_at)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
  );
  ins.run(LAYER_A, BASE_LAYER_ID, 'Слой A', 0, 1, USER, now, now);
  ins.run(CHILD, LAYER_A, 'Ребёнок', 0, 2, USER, now, now);
  ins.run(SERVICE_LAYER, LAYER_A, 'Резерв', 1, 2, USER, now, now);
}

/** Физическое число строк ветвимой таблицы (все слои). */
function countRows(ndb: NetworkDb, table: string): number {
  return (ndb.prepare(`SELECT COUNT(*) AS c FROM ${table}`).get() as { c: number }).c;
}

/** Сырая строка-тень (или надгробие) в конкретном слое; `undefined` — строки нет. */
function rawRow(
  ndb: NetworkDb,
  table: string,
  id: string,
  layerId: string,
): { deleted: number } | undefined {
  return ndb
    .prepare(`SELECT deleted FROM ${table} WHERE id = ? AND layer_id = ?`)
    .get(id, layerId) as { deleted: number } | undefined;
}

/**
 * Эмуляция дофиксового состояния: владение в слое уже записано, а тень
 * владельца физически убрана. Такой слой и оставался после записей до
 * `f9e2a5ec` (включая строки, скопированные миграцией 050).
 */
function dropShadow(ndb: NetworkDb, table: string, id: string, layerId: string): void {
  ndb.prepare(`DELETE FROM ${table} WHERE id = ? AND layer_id = ?`).run(id, layerId);
}

/** Живая строка владения вложения в слое. */
function ownershipRow(
  ndb: NetworkDb,
  attachmentId: string,
  layerId: string,
): { owner_type: string; owner_id: string; deleted: number } | undefined {
  return ndb
    .prepare(
      `SELECT owner_type, owner_id, deleted FROM attachment_owners
        WHERE attachment_id = ? AND layer_id = ?`,
    )
    .get(attachmentId, layerId) as
    | { owner_type: string; owner_id: string; deleted: number }
    | undefined;
}

/** Владельцы-источники: мысль-носитель, ребро и публикация в основе. */
function seedOwners(ndb: NetworkDb): {
  a: { id: string };
  b: { id: string };
  holder: { id: string };
  link: { id: string };
  publication: { id: string };
} {
  const a = createThought(ndb, { title: 'A' }, USER);
  const b = createThought(ndb, { title: 'B' }, USER);
  const holder = createThought(ndb, { title: 'Носитель' }, USER);
  const link = createLink(ndb, { source_id: a.id, target_id: b.id }, USER);
  const publication = createPublication(ndb, { title: 'Публикация' }, USER);
  return { a, b, holder, link, publication };
}

/** Инверсия ребра; возвращает брошенную ошибку либо `null`. */
function tryInvert(ndb: NetworkDb, linkId: string, sourceId: string, targetId: string): unknown {
  try {
    updateLink(ndb, linkId, { source_id: sourceId, target_id: targetId }, undefined, USER);
    return null;
  } catch (err) {
    return err;
  }
}

describe(
  'attachment owner shadow repair',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('снимок с владением без тени: инверсия в родителе — 409, владение на живом id', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedLayers(ndb);
        const { a, b, link } = seedOwners(ndb);

        // Дофиксовое состояние: вложение к ребру основы создано из CHILD,
        // тень ребра в CHILD физически убрана.
        ndb.useLayer(CHILD);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/child' },
          USER,
        );
        dropShadow(ndb, 'links', link.id, CHILD);
        assert.equal(rawRow(ndb, 'links', link.id, CHILD), undefined, 'тени ребра нет');
        assert.equal(ownershipRow(ndb, attachment.id, CHILD)?.deleted, 0, 'владение живое');

        // Служебный (резервный) слой слияния: живое владение без тени — ремонт
        // его не трогает, это техническая копия для отката, а не рабочий слой.
        ndb.useLayer(SERVICE_LAYER);
        const serviceAttachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/service' },
          USER,
        );
        dropShadow(ndb, 'links', link.id, SERVICE_LAYER);
        assert.equal(
          rawRow(ndb, 'links', link.id, SERVICE_LAYER),
          undefined,
          'в резерве тени нет',
        );

        // Ремонт запускается из контекста основы — как стартовый свип.
        ndb.useLayer(BASE_LAYER_ID);
        const result = repairAttachmentOwnerShadows(ndb);
        assert.equal(ndb.layerId, BASE_LAYER_ID, 'контекст слоя восстановлен');
        assert.equal(result.layers, 2, 'осмотрены только рабочие неосновные слои (A и ребёнок)');
        assert.equal(result.materialized, 1, 'тень ребра материализована');

        // Служебный слой не осмотрен: тень в нём не появилась.
        ndb.useLayer(SERVICE_LAYER);
        assert.equal(
          rawRow(ndb, 'links', link.id, SERVICE_LAYER),
          undefined,
          'служебный слой не ремонтируется',
        );
        assert.equal(ownershipRow(ndb, serviceAttachment.id, SERVICE_LAYER)?.deleted, 0);

        ndb.useLayer(CHILD);
        assert.equal(rawRow(ndb, 'links', link.id, CHILD)?.deleted, 0, 'живая тень ребра');
        assert.deepEqual(checkLayerIntegrity(ndb), [], 'целостность слоёв чиста');

        // Инверсия в РОДИТЕЛЕ теперь отвергается: держатель — дочерний слой.
        ndb.useLayer(LAYER_A);
        const thrown = tryInvert(ndb, link.id, b.id, a.id);
        assert.ok(thrown instanceof EtnError, 'инверсия обязана быть отвергнута');
        assert.equal(thrown.code, 'VALIDATION_ERROR');
        const details = thrown.details as {
          status?: number;
          link_id?: string;
          holding_layers?: Array<{ id: string }>;
        };
        assert.equal(details.status, 409);
        assert.equal(details.link_id, link.id);
        assert.deepEqual(
          (details.holding_layers ?? []).map((layer) => layer.id),
          [CHILD],
        );

        // Родитель не тронут, владение осталось на живом id.
        assert.equal(rawRow(ndb, 'links', link.id, LAYER_A), undefined, 'строк в родителе нет');
        ndb.useLayer(CHILD);
        assert.equal(ownershipRow(ndb, attachment.id, CHILD)?.owner_id, link.id);
        assert.notEqual(getLink(ndb, link.id), null, 'ребро живо');
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('ремонт покрывает все виды владельца: мысль, ребро, публикация', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedLayers(ndb);
        const { holder, link, publication } = seedOwners(ndb);

        ndb.useLayer(CHILD);
        createAttachment(ndb, 'thought', holder.id, { kind: 'url', url: 'https://example.test/t' }, USER);
        createAttachment(ndb, 'link', link.id, { kind: 'url', url: 'https://example.test/l' }, USER);
        createAttachment(
          ndb,
          'publication',
          publication.id,
          { kind: 'url', url: 'https://example.test/p' },
          USER,
        );
        dropShadow(ndb, 'thoughts', holder.id, CHILD);
        dropShadow(ndb, 'links', link.id, CHILD);
        dropShadow(ndb, 'publications', publication.id, CHILD);

        ndb.useLayer(BASE_LAYER_ID);
        const result = repairAttachmentOwnerShadows(ndb);
        assert.equal(result.materialized, 3);

        ndb.useLayer(CHILD);
        assert.equal(rawRow(ndb, 'thoughts', holder.id, CHILD)?.deleted, 0, 'тень мысли');
        assert.equal(rawRow(ndb, 'links', link.id, CHILD)?.deleted, 0, 'тень ребра');
        assert.equal(rawRow(ndb, 'publications', publication.id, CHILD)?.deleted, 0, 'тень публикации');
        assert.deepEqual(checkLayerIntegrity(ndb), []);
      } finally {
        ndb.close();
      }
    });

    it('повторный запуск идемпотентен: новых строк нет', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedLayers(ndb);
        const { link } = seedOwners(ndb);
        ndb.useLayer(CHILD);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/idem' },
          USER,
        );
        dropShadow(ndb, 'links', link.id, CHILD);

        const tables = ['thoughts', 'links', 'publications', 'attachment_owners'];
        const countsBefore = Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)]));
        ndb.useLayer(BASE_LAYER_ID);

        const first = repairAttachmentOwnerShadows(ndb);
        assert.equal(first.materialized, 1);
        const countsAfterFirst = Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)]));
        assert.equal(countsAfterFirst.links, countsBefore.links! + 1, 'ровно одна строка тени');

        const activity = (
          ndb.prepare('SELECT last_activity_at FROM layers WHERE id = ?').get(CHILD) as {
            last_activity_at: string;
          }
        ).last_activity_at;

        const second = repairAttachmentOwnerShadows(ndb);
        assert.equal(second.materialized, 0, 'повторно ничего не материализуется');
        assert.equal(second.existing, 1, 'тень уже есть в своём слое');
        assert.deepEqual(
          Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)])),
          countsAfterFirst,
          'строки не изменились',
        );
        assert.equal(
          (
            ndb.prepare('SELECT last_activity_at FROM layers WHERE id = ?').get(CHILD) as {
              last_activity_at: string;
            }
          ).last_activity_at,
          activity,
          'слой не тронут',
        );
        assert.equal(ownershipRow(ndb, attachment.id, CHILD)?.owner_id, link.id);
      } finally {
        ndb.close();
      }
    });

    it('БД без таких строк: ремонт ничего не меняет', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedLayers(ndb);
        const a = createThought(ndb, { title: 'A' }, USER);
        const b = createThought(ndb, { title: 'B' }, USER);

        // Владение основы ремонта не требует; владение слоя с уже существующей
        // тенью (нормальная запись после f9e2a5ec) — тоже.
        createAttachment(ndb, 'thought', a.id, { kind: 'url', url: 'https://example.test/base' }, USER);
        ndb.useLayer(CHILD);
        createAttachment(ndb, 'thought', b.id, { kind: 'url', url: 'https://example.test/ok' }, USER);
        assert.equal(rawRow(ndb, 'thoughts', b.id, CHILD)?.deleted, 0, 'тень на месте');

        const tables = ['thoughts', 'links', 'publications', 'attachment_owners'];
        const before = Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)]));
        const activity = (
          ndb.prepare('SELECT last_activity_at FROM layers WHERE id = ?').get(CHILD) as {
            last_activity_at: string;
          }
        ).last_activity_at;

        ndb.useLayer(BASE_LAYER_ID);
        const result = repairAttachmentOwnerShadows(ndb);
        assert.equal(result.materialized, 0);
        assert.equal(result.existing, 1, 'владение слоя уже с тенью');
        assert.deepEqual(
          Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)])),
          before,
          'ни одной новой строки',
        );
        assert.equal(
          (
            ndb.prepare('SELECT last_activity_at FROM layers WHERE id = ?').get(CHILD) as {
              last_activity_at: string;
            }
          ).last_activity_at,
          activity,
        );
      } finally {
        ndb.close();
      }
    });

    it('владение на удалённом владельце не ремонтируется, нарушение не прячется', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        seedLayers(ndb);
        const { a, b, link } = seedOwners(ndb);

        // Эмулируем ПОСЛЕДСТВИЕ дефекта: дофиксовое состояние, инверсия в
        // родителе проходит, merge в основу и удаление резерва оставляют живое
        // владение на мёртвом id.
        ndb.useLayer(CHILD);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/dead' },
          USER,
        );
        dropShadow(ndb, 'links', link.id, CHILD);
        ndb.useLayer(LAYER_A);
        assert.equal(tryInvert(ndb, link.id, b.id, a.id), null, 'до ремонта инверсия проходит');
        const report = mergeLayer(ndb, LAYER_A, undefined, USER);
        if (report.reserve_layer_id !== null) {
          deleteLayer(ndb, report.reserve_layer_id, undefined, 0);
        }
        ndb.useLayer(BASE_LAYER_ID);
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS c FROM links WHERE id = ? AND deleted = 0').get(link.id) as {
            c: number;
          }).c,
          0,
          'живых строк ребра не осталось',
        );

        const result = repairAttachmentOwnerShadows(ndb);
        assert.equal(result.materialized, 0, 'мёртвого владельца не материализуем');
        assert.equal(result.unresolved, 1, 'владелец не виден из цепочки слоя');

        ndb.useLayer(CHILD);
        assert.equal(rawRow(ndb, 'links', link.id, CHILD), undefined, 'строки не появились');
        assert.equal(ownershipRow(ndb, attachment.id, CHILD)?.owner_id, link.id, 'владение не тронуто');

        // Нарушение остаётся видимым: ремонт не выдаёт его за исправленное.
        const violations = checkLayerIntegrity(ndb);
        assert.equal(violations.length, 1);
        assert.equal(violations[0]!.table, 'attachments');
        assert.deepEqual(violations[0]!.missing, { table: 'links', id: link.id });
      } finally {
        ndb.close();
      }
    });

    it('стартовый свип: файловая сеть отремонтирована, версия зафиксирована', () => {
      const dataDir = mkdtempSync(join(tmpdir(), 'etn-owner-shadow-sweep-'));
      const networkId = randomUUID();
      const sysHandle = new DatabaseConstructor(':memory:');
      try {
        sysHandle.pragma('foreign_keys = ON');
        runMigrations(sysHandle, systemMigrationsDir());
        const sys = new SystemDb(sysHandle);
        const owner = randomUUID();
        sys.createUser({ id: owner, username: 'sweep-owner', displayName: 'Sweep' });
        sys.createNetworkRow(networkId, owner, 'Сеть ремонта', null);

        const log = createLogger('silent');
        const ndb = openNetworkDb(dataDir, networkId, log);
        seedLayers(ndb);
        const { a, b, link } = seedOwners(ndb);
        ndb.useLayer(CHILD);
        const attachment = createAttachment(
          ndb,
          'link',
          link.id,
          { kind: 'url', url: 'https://example.test/sweep' },
          USER,
        );
        dropShadow(ndb, 'links', link.id, CHILD);
        ndb.useLayer(BASE_LAYER_ID);

        sweepAttachmentOwnerShadows(dataDir, sys, log);
        assert.equal(
          sys.getSetting(ATTACHMENT_OWNER_SHADOW_REPAIR_SETTING),
          ATTACHMENT_OWNER_SHADOW_REPAIR_VERSION,
          'успешный свип фиксирует версию ремонта',
        );

        ndb.useLayer(CHILD);
        assert.equal(rawRow(ndb, 'links', link.id, CHILD)?.deleted, 0, 'тень материализована свипом');
        assert.equal(ownershipRow(ndb, attachment.id, CHILD)?.owner_id, link.id);
        assert.deepEqual(checkLayerIntegrity(ndb), []);

        // Повторный свип — no-op (версия уже стоит), строки те же.
        ndb.useLayer(BASE_LAYER_ID);
        const tables = ['thoughts', 'links', 'publications', 'attachment_owners'];
        const before = Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)]));
        sweepAttachmentOwnerShadows(dataDir, sys, log);
        assert.deepEqual(Object.fromEntries(tables.map((t) => [t, countRows(ndb, t)])), before);

        // Гейт держит проход: дофиксовое владение, записанное ПОСЛЕ успешного
        // свипа (версия уже стоит), повторным запуском не ремонтируется.
        ndb.useLayer(BASE_LAYER_ID);
        const lateLink = createLink(ndb, { source_id: b.id, target_id: a.id }, USER);
        ndb.useLayer(CHILD);
        const lateAttachment = createAttachment(
          ndb,
          'link',
          lateLink.id,
          { kind: 'url', url: 'https://example.test/late' },
          USER,
        );
        dropShadow(ndb, 'links', lateLink.id, CHILD);
        ndb.useLayer(BASE_LAYER_ID);

        sweepAttachmentOwnerShadows(dataDir, sys, log);
        ndb.useLayer(CHILD);
        assert.equal(
          rawRow(ndb, 'links', lateLink.id, CHILD),
          undefined,
          'гейт: позднее владение не ремонтируется',
        );
        assert.equal(ownershipRow(ndb, lateAttachment.id, CHILD)?.owner_id, lateLink.id);
      } finally {
        closeNetworkDb(networkId);
        sysHandle.close();
        rmSync(dataDir, { recursive: true, force: true });
      }
    });
  },
);
