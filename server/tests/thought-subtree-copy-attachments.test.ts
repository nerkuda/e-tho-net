/**
 * Регресс ошибки b83a7d89 для MCP-пути `etn.thoughts.copy_subtree`.
 *
 * При межсетевом копировании файлы вложений должен коммитить ВЫЗЫВАЮЩИЙ —
 * ПОСЛЕ фиксации внешней транзакции. Иначе, если фасад (`runWrite`) откатит
 * транзакцию после `copySubtree`, в каталоге целевой сети останется
 * файл-сирота, хотя строки БД откатились.
 *
 * Тест и есть модель фасада: он оборачивает `copySubtree` во внешнюю
 * `target.transaction(...)`, при откате НЕ вызывает `fileCopier.commit()` и
 * проверяет, что целевой каталог вложений пуст. Возврат старого порядка
 * (commit внутри `copySubtree`) делает тест красным.
 */

import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { AttachmentFileCopier, createAttachment, createAttachmentFile, listAttachments } from '../src/domain/attachment-service.js';
import { NetworkDb, registerMigrationHelpers } from '../src/db/network-db.js';
import { runMigrations } from '../src/db/migrator.js';
import { networkMigrationsDir } from '../src/paths.js';
import { copySubtree, type CopySubtreeParams } from '../src/domain/thought-subtree-copy-service.js';
import { createLink, findLinksBetween } from '../src/domain/link-service.js';
import { createThought } from '../src/domain/thought-service.js';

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

const ACTOR = '11111111-2222-3333-4444-555555555555';

/** Сетевая БД с файловым расположением (`attachments/` рядом с `data.db`). */
function makeFileDb(dataDir: string, networkId: string, rootDir: string = dataDir): NetworkDb {
  const db = new DatabaseConstructor(':memory:');
  db.pragma('foreign_keys = ON');
  registerMigrationHelpers(db);
  runMigrations(db, networkMigrationsDir());
  return new NetworkDb(db, networkId, path.join(dataDir, 'data.db'), undefined, rootDir);
}

/** Мир: сеть-источник с мыслью-корнем и файловым вложением + целевая сеть. */
function makeWorld(): {
  src: NetworkDb;
  dst: NetworkDb;
  srcDir: string;
  tgtDir: string;
  rootId: string;
  sourceFilePath: string;
  cleanup(): void;
} {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), 'etn-sub-pair-'));
  const srcDir = path.join(rootDir, 'src');
  const tgtDir = path.join(rootDir, 'tgt');
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(tgtDir, { recursive: true });
  const src = makeFileDb(srcDir, 'src-net', rootDir);
  const dst = makeFileDb(tgtDir, 'tgt-net', rootDir);
  const rootId = createThought(src, { title: 'Корень с файлом' }, ACTOR).id;
  const stored = createAttachmentFile(
    src,
    'thought',
    rootId,
    { title: 'Файл', mime_type: 'text/plain', data_base64: Buffer.from('subtree bytes').toString('base64') },
    ACTOR,
  );
  return {
    src,
    dst,
    srcDir,
    tgtDir,
    rootId,
    sourceFilePath: stored.file_path!,
    cleanup() {
      src.close();
      dst.close();
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

function params(
  src: NetworkDb,
  dst: NetworkDb,
  rootId: string,
  fileCopier: AttachmentFileCopier | null,
): CopySubtreeParams {
  return {
    source_ndb: src,
    target_ndb: dst,
    root_thought_ids: [rootId],
    max_depth: 1,
    include: ['thought', 'attachments'],
    duplicate_policy: 'create_always',
    target_parent_thought_id: '',
    actor_user_id: ACTOR,
    fileCopier,
  };
}

/** Файлов в каталоге вложений цели (0, если каталога ещё нет). */
function targetFileCount(tgtDir: string): number {
  const dir = path.join(tgtDir, 'attachments');
  return existsSync(dir) ? readdirSync(dir).length : 0;
}

describe(
  'copySubtree — файлы вложений коммитит вызывающий (b83a7d89)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('успешная внешняя транзакция: вызывающий коммитит — файл в целевой сети есть', () => {
      const w = makeWorld();
      try {
        const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
        const summary = w.dst.transaction(() =>
          copySubtree(params(w.src, w.dst, w.rootId, copier)),
        );
        copier.commit();

        const dstRoot = summary.thought_id_map[w.rootId]!;
        const atts = listAttachments(w.dst, 'thought', dstRoot);
        assert.equal(atts.length, 1);
        assert.ok(existsSync(atts[0]!.file_path!), 'файл копии должен существовать');
        assert.equal(targetFileCount(w.tgtDir), 1);
      } finally {
        w.cleanup();
      }
    });

    it('откат внешней транзакции: осиротевшего файла в целевой сети НЕ остаётся', () => {
      const w = makeWorld();
      try {
        const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
        // Модель фасада `runWrite`, которая откатывается после copySubtree.
        assert.throws(() => {
          w.dst.transaction(() => {
            copySubtree(params(w.src, w.dst, w.rootId, copier));
            throw new Error('boom');
          });
        }, /boom/);
        // Вызывающий не коммитит (исключение ушло наружу) — файлов быть не должно.
        assert.equal(targetFileCount(w.tgtDir), 0, 'на откате не должно остаться файлов-сирот');
        // И строк БД тоже нет.
        const rows = w.dst
          .prepare("SELECT COUNT(*) AS c FROM attachments_v WHERE kind = 'file'")
          .get() as { c: number };
        assert.equal(rows.c, 0);
      } finally {
        w.cleanup();
      }
    });
  },
);

/** Две сети с мыслями-корнем/потомком и связью между ними (без вложений). */
function makeLinkWorld(): {
  src: NetworkDb;
  dst: NetworkDb;
  srcDir: string;
  tgtDir: string;
  srcRootId: string;
  srcChildId: string;
  srcLinkId: string;
  cleanup(): void;
} {
  const rootDir = mkdtempSync(path.join(os.tmpdir(), 'etn-sub-link-pair-'));
  const srcDir = path.join(rootDir, 'src');
  const tgtDir = path.join(rootDir, 'tgt');
  mkdirSync(srcDir, { recursive: true });
  mkdirSync(tgtDir, { recursive: true });
  const src = makeFileDb(srcDir, 'src-net', rootDir);
  const dst = makeFileDb(tgtDir, 'tgt-net', rootDir);
  const srcRootId = createThought(src, { title: 'Корень связи' }, ACTOR).id;
  const srcChildId = createThought(src, { title: 'Потомок связи' }, ACTOR).id;
  const srcLinkId = createLink(
    src,
    { source_id: srcRootId, target_id: srcChildId },
    ACTOR,
  ).id;
  return {
    src,
    dst,
    srcDir,
    tgtDir,
    srcRootId,
    srcChildId,
    srcLinkId,
    cleanup() {
      src.close();
      dst.close();
      rmSync(rootDir, { recursive: true, force: true });
    },
  };
}

describe(
  'copySubtree — вложения связей (ошибка f794aae9)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('межсетевое копирование: файловое вложение связи переносится в целевую сеть', () => {
      const w = makeLinkWorld();
      try {
        const stored = createAttachmentFile(
          w.src,
          'link',
          w.srcLinkId,
          {
            title: 'Файл связи',
            mime_type: 'text/plain',
            data_base64: Buffer.from('link subtree bytes').toString('base64'),
          },
          ACTOR,
        );
        const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
        const summary = w.dst.transaction(() =>
          copySubtree({
            source_ndb: w.src,
            target_ndb: w.dst,
            root_thought_ids: [w.srcRootId],
            max_depth: 1,
            include: ['thought', 'links', 'attachments'],
            duplicate_policy: 'create_always',
            target_parent_thought_id: '',
            actor_user_id: ACTOR,
            fileCopier: copier,
          }),
        );
        copier.commit();

        const dstChildId = summary.thought_id_map[w.srcChildId]!;
        const dstRootId = summary.thought_id_map[w.srcRootId]!;
        const dstLink = findLinksBetween(w.dst, dstRootId, dstChildId, null).find((l) => l.active);
        assert.ok(dstLink !== undefined, 'связь скопирована');
        const atts = listAttachments(w.dst, 'link', dstLink.id);
        assert.equal(atts.length, 1, 'вложение связи перенесено');
        const copied = atts[0]!;
        assert.notEqual(copied.id, stored.id, 'межсетевое копирование создаёт строку вложения');
        assert.equal(copied.title, 'Файл связи');
        assert.ok(existsSync(copied.file_path!), 'файл копии должен существовать');
        assert.equal(path.dirname(copied.file_path!), path.join(w.tgtDir, 'attachments'));
        assert.deepEqual(summary.created_attachment_ids, [copied.id]);
      } finally {
        w.cleanup();
      }
    });

    it('reuse: существующая связь докопирует недостающее вложение идемпотентно', () => {
      const w = makeLinkWorld();
      try {
        createAttachment(
          w.src,
          'link',
          w.srcLinkId,
          { kind: 'url', url: 'https://example.org/link-reuse-docopy', title: 'Вложение reuse' },
          ACTOR,
        );
        const dstRootId = createThought(w.dst, { title: 'Корень связи' }, ACTOR).id;
        const dstChildId = createThought(w.dst, { title: 'Потомок связи' }, ACTOR).id;
        const dstLinkId = createLink(
          w.dst,
          { source_id: dstRootId, target_id: dstChildId },
          ACTOR,
        ).id;

        const first = w.dst.transaction(() =>
          copySubtree({
            source_ndb: w.src,
            target_ndb: w.dst,
            root_thought_ids: [w.srcRootId],
            max_depth: 1,
            include: ['thought', 'links', 'attachments'],
            duplicate_policy: 'reuse',
            target_parent_thought_id: '',
            actor_user_id: ACTOR,
            fileCopier: null,
          }),
        );
        const atts = listAttachments(w.dst, 'link', dstLinkId);
        assert.equal(atts.length, 1, 'вложение докопировано существующей связи');
        assert.equal(atts[0]!.url, 'https://example.org/link-reuse-docopy');
        assert.deepEqual(first.created_attachment_ids, [atts[0]!.id]);

        const second = w.dst.transaction(() =>
          copySubtree({
            source_ndb: w.src,
            target_ndb: w.dst,
            root_thought_ids: [w.srcRootId],
            max_depth: 1,
            include: ['thought', 'links', 'attachments'],
            duplicate_policy: 'reuse',
            target_parent_thought_id: '',
            actor_user_id: ACTOR,
            fileCopier: null,
          }),
        );
        assert.deepEqual(second.created_attachment_ids, [], 'повтор не создаёт вложение');
        assert.equal(listAttachments(w.dst, 'link', dstLinkId).length, 1, 'повтор не дублирует');
      } finally {
        w.cleanup();
      }
    });

    it('reuse: отсутствующая связь создаётся с файловым вложением (fileCopier)', () => {
      const w = makeLinkWorld();
      try {
        createAttachmentFile(
          w.src,
          'link',
          w.srcLinkId,
          {
            title: 'Файл связи reuse',
            mime_type: 'text/plain',
            data_base64: Buffer.from('link reuse file bytes').toString('base64'),
          },
          ACTOR,
        );
        // В целевой сети есть только одноимённый корень (reuse); потомка и связи нет.
        createThought(w.dst, { title: 'Корень связи' }, ACTOR);
        const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
        const summary = w.dst.transaction(() =>
          copySubtree({
            source_ndb: w.src,
            target_ndb: w.dst,
            root_thought_ids: [w.srcRootId],
            max_depth: 1,
            include: ['thought', 'links', 'attachments'],
            duplicate_policy: 'reuse',
            target_parent_thought_id: '',
            actor_user_id: ACTOR,
            fileCopier: copier,
          }),
        );
        copier.commit();

        const dstRootId = summary.thought_id_map[w.srcRootId]!;
        const dstChildId = summary.thought_id_map[w.srcChildId]!;
        const dstLink = findLinksBetween(w.dst, dstRootId, dstChildId, null).find((l) => l.active);
        assert.ok(dstLink !== undefined, 'связь докопирована reuse');
        const atts = listAttachments(w.dst, 'link', dstLink.id);
        assert.equal(atts.length, 1, 'вложение связи докопировано');
        const copied = atts[0]!;
        assert.equal(copied.title, 'Файл связи reuse');
        assert.ok(existsSync(copied.file_path!), 'файл копии должен существовать');
        assert.equal(path.dirname(copied.file_path!), path.join(w.tgtDir, 'attachments'));
        assert.deepEqual(summary.created_attachment_ids, [copied.id]);
      } finally {
        w.cleanup();
      }
    });

    it('reuse внутри сети: существующая связь + FILE-вложение источника — хэш-reuse, created_attachment_ids пуст (f794aae9)', () => {
      const rootDir = mkdtempSync(path.join(os.tmpdir(), 'etn-sub-link-reuse-'));
      const ndb = makeFileDb(rootDir, 'net-reuse', rootDir);
      try {
        // Цель-дубль создана РАНЬШЕ источника: dedupe при reuse выберет её.
        const targetRoot = createThought(ndb, { title: 'Корень reuse' }, ACTOR);
        const targetChild = createThought(ndb, { title: 'Потомок reuse' }, ACTOR);
        const targetLink = createLink(
          ndb,
          { source_id: targetRoot.id, target_id: targetChild.id },
          ACTOR,
        );
        const sourceRoot = createThought(ndb, { title: 'Корень reuse' }, ACTOR);
        const sourceChild = createThought(ndb, { title: 'Потомок reuse' }, ACTOR);
        const sourceLink = createLink(
          ndb,
          { source_id: sourceRoot.id, target_id: sourceChild.id },
          ACTOR,
        );
        const sourceAtt = createAttachmentFile(
          ndb,
          'link',
          sourceLink.id,
          {
            title: 'Файл связи reuse',
            mime_type: 'text/plain',
            data_base64: Buffer.from('link reuse hash bytes').toString('base64'),
          },
          ACTOR,
        );
        const rawBefore = (
          ndb.prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number }
        ).n;

        const summary = ndb.transaction(() =>
          copySubtree({
            source_ndb: ndb,
            target_ndb: ndb,
            root_thought_ids: [sourceRoot.id],
            max_depth: 1,
            include: ['thought', 'links', 'attachments'],
            duplicate_policy: 'reuse',
            target_parent_thought_id: '',
            actor_user_id: ACTOR,
            fileCopier: null,
          }),
        );

        assert.equal(summary.thoughts_reused, 2, 'обе мысли переиспользованы');
        assert.equal(summary.links_created, 0, 'существующая связь переиспользована');
        assert.equal(summary.link_id_map[`${sourceRoot.id}:${sourceChild.id}:`], targetLink.id);
        // Владение добавлено существующей связи, строка та же (хэш-reuse).
        const atts = listAttachments(ndb, 'link', targetLink.id);
        assert.equal(atts.length, 1, 'вложение докопировано существующей связи');
        assert.equal(atts[0]!.id, sourceAtt.id, 'строка вложения переиспользована по хэшу');
        assert.equal(
          (ndb.prepare('SELECT COUNT(*) AS n FROM attachments').get() as { n: number }).n,
          rawBefore,
          'новая строка вложения не создана',
        );
        // Ключевое место fillLinkAttachments: хэш-reuse не попадает в
        // created_attachment_ids (иначе фасад пишет ложные attachment created).
        assert.deepEqual(summary.created_attachment_ids, [], 'хэш-reuse не в created_attachment_ids');
      } finally {
        ndb.close();
        rmSync(rootDir, { recursive: true, force: true });
      }
    });
  },
);

describe(
  'copySubtree — идемпотентность reuse для межсетевых файловых вложений (ошибка 30a27728)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('reuse: повтор не дублирует межсетевое файловое вложение связи', () => {
      const w = makeLinkWorld();
      try {
        createAttachmentFile(
          w.src,
          'link',
          w.srcLinkId,
          {
            title: 'Файл связи повтор',
            mime_type: 'text/plain',
            data_base64: Buffer.from('link reuse idempotent bytes').toString('base64'),
          },
          ACTOR,
        );
        // В целевой сети есть только одноимённый корень (reuse); потомок и
        // связь создаются первым прогоном.
        createThought(w.dst, { title: 'Корень связи' }, ACTOR);

        const run = () => {
          const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
          const summary = w.dst.transaction(() =>
            copySubtree({
              source_ndb: w.src,
              target_ndb: w.dst,
              root_thought_ids: [w.srcRootId],
              max_depth: 1,
              include: ['thought', 'links', 'attachments'],
              duplicate_policy: 'reuse',
              target_parent_thought_id: '',
              actor_user_id: ACTOR,
              fileCopier: copier,
            }),
          );
          copier.commit();
          return summary;
        };

        const first = run();
        const dstRootId = first.thought_id_map[w.srcRootId]!;
        const dstChildId = first.thought_id_map[w.srcChildId]!;
        const dstLink = findLinksBetween(w.dst, dstRootId, dstChildId, null).find((l) => l.active);
        assert.ok(dstLink !== undefined, 'связь докопирована reuse');
        const firstAtts = listAttachments(w.dst, 'link', dstLink.id);
        assert.equal(firstAtts.length, 1, 'вложение связи перенесено первым прогоном');
        assert.equal(path.dirname(firstAtts[0]!.file_path!), path.join(w.tgtDir, 'attachments'));
        assert.ok(existsSync(firstAtts[0]!.file_path!), 'файл копии должен существовать');
        assert.deepEqual(first.created_attachment_ids, [firstAtts[0]!.id]);
        assert.equal(targetFileCount(w.tgtDir), 1);

        const second = run();
        assert.equal(second.thoughts_reused, 2, 'повтор переиспользует обе мысли');
        assert.deepEqual(second.created_attachment_ids, [], 'повтор не создаёт вложение связи');
        assert.equal(
          listAttachments(w.dst, 'link', dstLink.id).length,
          1,
          'повтор не дублирует строку вложения связи',
        );
        assert.equal(targetFileCount(w.tgtDir), 1, 'повтор не создаёт второй файл копии');
      } finally {
        w.cleanup();
      }
    });

    it('reuse: повтор не дублирует межсетевое файловое вложение мысли', () => {
      const w = makeWorld();
      try {
        // Одноимённая мысль в цели → reuse; вложение докопирует
        // fillReusedThoughts.
        const dstRoot = createThought(w.dst, { title: 'Корень с файлом' }, ACTOR);

        const run = () => {
          const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
          const summary = w.dst.transaction(() =>
            copySubtree({
              source_ndb: w.src,
              target_ndb: w.dst,
              root_thought_ids: [w.rootId],
              max_depth: 1,
              include: ['thought', 'attachments'],
              duplicate_policy: 'reuse',
              target_parent_thought_id: '',
              actor_user_id: ACTOR,
              fileCopier: copier,
            }),
          );
          copier.commit();
          return summary;
        };

        const first = run();
        assert.equal(first.thoughts_reused, 1);
        const firstAtts = listAttachments(w.dst, 'thought', dstRoot.id);
        assert.equal(firstAtts.length, 1, 'вложение мысли докопировано');
        assert.equal(path.dirname(firstAtts[0]!.file_path!), path.join(w.tgtDir, 'attachments'));
        assert.ok(existsSync(firstAtts[0]!.file_path!), 'файл копии должен существовать');
        assert.deepEqual(first.created_attachment_ids, [firstAtts[0]!.id]);
        assert.equal(targetFileCount(w.tgtDir), 1);

        const second = run();
        assert.equal(second.thoughts_reused, 1);
        assert.deepEqual(second.created_attachment_ids, [], 'повтор не создаёт вложение мысли');
        assert.equal(
          listAttachments(w.dst, 'thought', dstRoot.id).length,
          1,
          'повтор не дублирует строку вложения мысли',
        );
        assert.equal(targetFileCount(w.tgtDir), 1, 'повтор не создаёт второй файл копии');
      } finally {
        w.cleanup();
      }
    });

    it('reuse: копия-тёзка вне каталога вложений получателя не считается тем же вложением', () => {
      const w = makeWorld();
      try {
        const dstRoot = createThought(w.dst, { title: 'Корень с файлом' }, ACTOR);
        const sourceBase = path.basename(w.sourceFilePath);
        const ext = path.extname(sourceBase);
        const copyLikeOutside = path.join(
          path.dirname(w.sourceFilePath),
          `${sourceBase.slice(0, sourceBase.length - ext.length)}-2${ext}`,
        );
        // Видимые поля совпадают и имя похоже на копию, но файл не в каталоге
        // вложений целевой сети — это не перенесённая копия (30a27728).
        createAttachment(
          w.dst,
          'thought',
          dstRoot.id,
          { kind: 'file', file_path: copyLikeOutside, title: 'Файл' },
          ACTOR,
        );

        const run = () => {
          const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
          const summary = w.dst.transaction(() =>
            copySubtree({
              source_ndb: w.src,
              target_ndb: w.dst,
              root_thought_ids: [w.rootId],
              max_depth: 1,
              include: ['thought', 'attachments'],
              duplicate_policy: 'reuse',
              target_parent_thought_id: '',
              actor_user_id: ACTOR,
              fileCopier: copier,
            }),
          );
          copier.commit();
          return summary;
        };

        const first = run();
        const firstAtts = listAttachments(w.dst, 'thought', dstRoot.id);
        assert.equal(firstAtts.length, 2, 'настоящая копия создана рядом с посторонней строкой');
        const copied = firstAtts.find((a) => path.dirname(a.file_path!) === path.join(w.tgtDir, 'attachments'));
        assert.ok(copied !== undefined, 'копия должна лежать в каталоге вложений получателя');
        assert.deepEqual(first.created_attachment_ids, [copied.id]);
        assert.equal(targetFileCount(w.tgtDir), 1);

        const second = run();
        assert.deepEqual(second.created_attachment_ids, [], 'повтор узнаёт настоящую копию');
        assert.equal(listAttachments(w.dst, 'thought', dstRoot.id).length, 2);
        assert.equal(targetFileCount(w.tgtDir), 1);
      } finally {
        w.cleanup();
      }
    });

    it('reuse: копия получает сдвинутый номер (-3) и всё равно узнаётся повтором', () => {
      const w = makeWorld();
      try {
        const dstRoot = createThought(w.dst, { title: 'Корень с файлом' }, ACTOR);
        const sourceBase = path.basename(w.sourceFilePath);
        const ext = path.extname(sourceBase);
        const targetAttachments = path.join(w.tgtDir, 'attachments');
        mkdirSync(targetAttachments, { recursive: true });
        // Занятое имя -2 сдвигает копию на -3 (схема reserveName).
        writeFileSync(
          path.join(targetAttachments, `${sourceBase.slice(0, sourceBase.length - ext.length)}-2${ext}`),
          'occupied',
        );

        const run = () => {
          const copier = new AttachmentFileCopier(w.dst, path.join(w.srcDir, 'attachments'));
          const summary = w.dst.transaction(() =>
            copySubtree({
              source_ndb: w.src,
              target_ndb: w.dst,
              root_thought_ids: [w.rootId],
              max_depth: 1,
              include: ['thought', 'attachments'],
              duplicate_policy: 'reuse',
              target_parent_thought_id: '',
              actor_user_id: ACTOR,
              fileCopier: copier,
            }),
          );
          copier.commit();
          return summary;
        };

        const first = run();
        const firstAtts = listAttachments(w.dst, 'thought', dstRoot.id);
        assert.equal(firstAtts.length, 1);
        assert.equal(
          path.basename(firstAtts[0]!.file_path!),
          `${sourceBase.slice(0, sourceBase.length - ext.length)}-3${ext}`,
        );
        assert.deepEqual(first.created_attachment_ids, [firstAtts[0]!.id]);
        assert.equal(targetFileCount(w.tgtDir), 2, 'занятое -2 и копия -3');

        const second = run();
        assert.deepEqual(second.created_attachment_ids, [], 'повтор узнаёт копию -3');
        assert.equal(listAttachments(w.dst, 'thought', dstRoot.id).length, 1);
        assert.equal(targetFileCount(w.tgtDir), 2, 'повтор не создаёт -4');
      } finally {
        w.cleanup();
      }
    });
  },
);
