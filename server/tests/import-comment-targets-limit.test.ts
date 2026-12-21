/**
 * Импорт `.etnx`: лимит целей хроно-записи (ошибка 44d9a5c5, спека 80acb4cf,
 * требование 6679e3d3).
 *
 * Дефект на HEAD до правки: `resolveCommentTargets` резолвит и дедуплицирует
 * цели хроно-записи, но `COMMENT_TARGETS_MAX` при импорте не проверяется —
 * запись манифеста со 101+ целями-мыслями импортируется целиком молча (без
 * ошибки, предупреждения и усечения).
 *
 * Решение заказчика 21.12.2026: запись хронологии с числом целей больше 100 не
 * отклоняется и не усекается — импортируется целиком со всеми целями; в
 * `warnings[]` результата импорта добавляется `comment_targets_limit_exceeded`
 * (`entity_type: "comment"`, `entity_id` — id записи хроники,
 * `details: { count, limit: 100 }`). Граница 100 — без предупреждения; для
 * смешанной записи считаются только цели-мысли (цели-связи отбрасываются по
 * ADR 45f3d9a4); повторный импорт предупреждает о факте манифеста, не дублируя
 * ни предупреждение, ни привязки.
 *
 * Сценарии: доменный `applyManifest` в in-memory сети (быстрые границы) и
 * продуктовый путь REST `POST …/import/commit` с zip-архивом (ответ несёт
 * `warnings` сводки, запись в БД со всеми целями).
 */

import assert from 'node:assert/strict';
import { createWriteStream, readFileSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import archiver from 'archiver';

import {
  COMMENT_TARGETS_MAX,
  ETNX_VERSION,
  type Comment,
  type CommentTarget,
  type EtnxManifest,
  type ImportSummary,
  type Link,
  type Thought,
} from '@etn/shared';
import { renderMarkdown } from '@etn/markdown';

import { createInMemoryNetworkDb } from '../src/db/network-db.js';
import { applyManifest } from '../src/domain/import-service.js';
import { createThought, getThought } from '../src/domain/thought-service.js';
import { createLogger } from '../src/logger.js';
import {
  authHeaders,
  buildRestContext,
  closeRestContext,
  nativeAvailable,
} from './rest-helpers.js';

const USER = 'user-import-comment-targets-limit';
const log = createLogger('silent');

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

/** Шаблон DTO мысли (id и title заменяются в манифесте). */
function thoughtTemplate(ndb: ReturnType<typeof createInMemoryNetworkDb>): Thought {
  const anchor = createThought(ndb, { title: 'Якорь импорта целей' }, USER);
  const dto = getThought(ndb, anchor.id);
  assert.ok(dto !== null, 'шаблон мысли прочитан');
  return dto;
}

interface TargetsManifestScene {
  manifest: EtnxManifest;
  commentId: string;
  thoughtIds: string[];
  linkId: string | null;
}

/**
 * Манифест с `count` мыслями-целями хроно-записи (и опционально целью-связью
 * между первыми двумя мыслями). `targets` записи — все мысли-цели (плюс связь).
 */
function buildTargetsManifest(
  template: Thought,
  count: number,
  withLink: boolean,
): TargetsManifestScene {
  const now = new Date().toISOString();
  const stamp = randomUUID().slice(0, 6);
  const thoughtIds = Array.from({ length: count }, () => randomUUID());
  const thoughts: Thought[] = thoughtIds.map((id, i) => ({
    ...template,
    id,
    title: `Цель ${stamp} ${i}`,
    synonyms: [],
    version: 1,
    is_root: false,
    is_protected: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
  }));
  const linkId = withLink ? randomUUID() : null;
  const links: Link[] =
    linkId === null
      ? []
      : [
          {
            id: linkId,
            source_id: thoughtIds[0]!,
            target_id: thoughtIds[1]!,
            type_id: null,
            color: null,
            style: null,
            width: null,
            active: true,
            marked_for_deletion: false,
            marked_for_deletion_at: null,
            marked_for_deletion_by: null,
            version: 1,
            created_at: now,
            updated_at: now,
            created_by: USER,
            updated_by: USER,
            created_at_ms: Date.parse(now),
            updated_at_ms: Date.parse(now),
          },
        ];
  const targets: CommentTarget[] = thoughtIds.map((id) => ({
    owner_type: 'thought',
    owner_id: id,
  }));
  if (linkId !== null) targets.push({ owner_type: 'link', owner_id: linkId });

  const commentId = randomUUID();
  const body = `Тело хроно ${stamp}`;
  const comment: Comment = {
    id: commentId,
    owner_type: 'thought',
    owner_id: thoughtIds[0]!,
    targets,
    kind: 'chronological',
    title: `Хроно ${stamp}`,
    body_md: body,
    body_html: renderMarkdown(body),
    valid_from: now,
    valid_to: now,
    use_time: false,
    version: 1,
    created_at: now,
    updated_at: now,
    created_by: USER,
    updated_by: USER,
    created_at_ms: Date.parse(now),
    updated_at_ms: Date.parse(now),
  };

  return {
    manifest: minimalManifest({ thoughts, links, comments: [comment] }),
    commentId,
    thoughtIds,
    linkId,
  };
}

/** Число строк `comment_targets_v` у записи. */
function targetRows(
  ndb: ReturnType<typeof createInMemoryNetworkDb>,
  commentId: string,
): Array<{ owner_type: string; owner_id: string }> {
  return ndb
    .prepare('SELECT owner_type, owner_id FROM comment_targets_v WHERE comment_id = ?')
    .all(commentId) as Array<{ owner_type: string; owner_id: string }>;
}

/** Предупреждения о лимите целей хроно-записи из сводки импорта. */
function limitWarnings(
  summary: { warnings?: ImportSummary['warnings'] },
): ImportSummary['warnings'] {
  return (summary.warnings ?? []).filter((w) => w.code === 'comment_targets_limit_exceeded');
}

/** Собрать zip из перечня записей `{ name, data }`. */
async function writeZip(outPath: string, entries: Array<{ name: string; data: Buffer }>): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const out = createWriteStream(outPath);
  const done = new Promise<void>((resolve, reject) => {
    out.on('close', () => resolve());
    out.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(out);
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  await done;
  return readFileSync(outPath);
}

describe(
  'импорт .etnx: лимит целей хроно-записи (ошибка 44d9a5c5)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('101 цель-мысль: запись импортирована целиком, предупреждение comment_targets_limit_exceeded с count 101', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь 101' }, USER);
        const template = getThought(ndb, anchor.id);
        assert.ok(template !== null);
        const { manifest, commentId } = buildTargetsManifest(template, 101, false);

        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );

        assert.equal(result.thoughts_created, 101, 'все 101 мысль-цель созданы');
        assert.equal(result.chronological_comments_added, 1, 'запись хронологии импортирована');
        assert.equal(result.chronological_comments_skipped ?? 0, 0, 'запись не пропущена');
        assert.equal(result.chronological_link_targets_skipped ?? 0, 0, 'целей-связей нет');

        const row = ndb
          .prepare(
            `SELECT owner_type, owner_id, kind, title, body_md
               FROM comments_v WHERE id = ?`,
          )
          .get(commentId) as
          | { owner_type: string; owner_id: string; kind: string; title: string | null; body_md: string }
          | undefined;
        assert.ok(row !== undefined, 'запись хронологии есть в базе с id манифеста');
        assert.equal(row.kind, 'chronological');
        assert.equal(row.owner_type, 'thought');

        const owners = targetRows(ndb, commentId);
        assert.equal(owners.length, 101, 'запись импортирована со всеми 101 целями, без усечения');
        const remapped = new Set(result.thoughtIdRemap.values());
        assert.equal(
          owners.filter((o) => o.owner_type === 'thought' && remapped.has(o.owner_id)).length,
          101,
          'все привязки адресуют импортированные мысли',
        );

        assert.deepEqual(
          limitWarnings(result),
          [
            {
              code: 'comment_targets_limit_exceeded',
              entity_type: 'comment',
              entity_id: commentId,
              details: { count: 101, limit: COMMENT_TARGETS_MAX },
            },
          ],
          'предупреждение адресует запись хроники и несёт count/limit',
        );
        assert.equal(result.warnings.length, 1, 'других предупреждений нет');
      } finally {
        ndb.close();
      }
    });

    it('граница 100 целей-мыслей: запись импортирована, предупреждения нет', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь 100' }, USER);
        const template = getThought(ndb, anchor.id);
        assert.ok(template !== null);
        const { manifest, commentId } = buildTargetsManifest(template, 100, false);

        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );

        assert.equal(result.chronological_comments_added, 1, 'запись импортирована');
        assert.equal(targetRows(ndb, commentId).length, 100, 'все 100 целей записаны');
        assert.deepEqual(limitWarnings(result), [], 'на границе 100 предупреждения нет');
        assert.deepEqual(result.warnings, [], 'других предупреждений нет');
      } finally {
        ndb.close();
      }
    });

    it('смешанная запись (101 мысль + связь): лимит считается по целям-мыслям, цель-связь отброшена', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь смешанной' }, USER);
        const template = getThought(ndb, anchor.id);
        assert.ok(template !== null);
        const { manifest, commentId, linkId } = buildTargetsManifest(template, 101, true);
        assert.ok(linkId !== null);

        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );

        const linkRow = ndb.prepare('SELECT 1 FROM links_v WHERE id = ?').get(linkId);
        assert.ok(linkRow !== undefined, 'связь-цель импортирована как ребро');
        assert.equal(
          result.chronological_link_targets_skipped,
          1,
          'цель-связь отброшена по ADR 45f3d9a4',
        );
        const owners = targetRows(ndb, commentId);
        assert.equal(owners.length, 101, 'в comment_targets только 101 цель-мысль');
        assert.equal(
          owners.some((o) => o.owner_type === 'link'),
          false,
          'привязки к связи нет',
        );
        assert.deepEqual(
          limitWarnings(result),
          [
            {
              code: 'comment_targets_limit_exceeded',
              entity_type: 'comment',
              entity_id: commentId,
              details: { count: 101, limit: COMMENT_TARGETS_MAX },
            },
          ],
          'count — число целей-мыслей (связь не считается)',
        );
      } finally {
        ndb.close();
      }
    });

    it('ровно 100 мыслей + связь: предупреждения нет (цель-связь лимит не превышает)', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь 100+связь' }, USER);
        const template = getThought(ndb, anchor.id);
        assert.ok(template !== null);
        const { manifest, commentId } = buildTargetsManifest(template, 100, true);

        const result = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );

        assert.equal(result.chronological_link_targets_skipped, 1, 'цель-связь отброшена');
        assert.equal(targetRows(ndb, commentId).length, 100, '100 целей-мыслей записаны');
        assert.deepEqual(result.warnings, [], 'превышения нет — предупреждений нет');
      } finally {
        ndb.close();
      }
    });

    it('повторный импорт того же манифеста: предупреждение одно (факт манифеста), привязки не дублируются', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const anchor = createThought(ndb, { title: 'Якорь повтора' }, USER);
        const template = getThought(ndb, anchor.id);
        assert.ok(template !== null);
        const { manifest, commentId } = buildTargetsManifest(template, 101, false);

        const first = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );
        assert.equal(first.chronological_comments_added, 1);
        assert.equal(limitWarnings(first).length, 1);

        const again = applyManifest(
          ndb,
          manifest,
          new Map(),
          { actorUserId: USER, parentThoughtId: anchor.id },
          log,
        );
        assert.equal(again.chronological_comments_added, 0, 'повтор не добавляет запись');
        assert.equal(targetRows(ndb, commentId).length, 101, 'привязки не продублированы');
        assert.deepEqual(
          limitWarnings(again),
          [
            {
              code: 'comment_targets_limit_exceeded',
              entity_type: 'comment',
              entity_id: commentId,
              details: { count: 101, limit: COMMENT_TARGETS_MAX },
            },
          ],
          'предупреждение о факте манифеста одно, дублей нет',
        );
        assert.equal(again.warnings.length, 1, 'других предупреждений нет');
      } finally {
        ndb.close();
      }
    });

    it('REST /import/commit: ответ 200 несёт предупреждение, запись импортирована со всеми 101 целями', async () => {
      const ctx = await buildRestContext();
      const stamp = `REST ${randomUUID().slice(0, 6)}`;
      const tmpZip = path.join(tmpdir(), `etnx-targets-limit-${randomUUID()}.zip`);
      const templateDb = createInMemoryNetworkDb();
      try {
        const template = thoughtTemplate(templateDb);
        const { manifest, commentId } = buildTargetsManifest(template, 101, false);
        manifest.source = { network_id: 'src', network_name: stamp, user_id: ctx.adminId };
        for (const comment of manifest.comments) {
          comment.created_by = ctx.adminId;
          comment.updated_by = ctx.adminId;
        }

        const archive = await writeZip(tmpZip, [
          { name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest), 'utf-8') },
        ]);
        const res = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/import/commit`,
          headers: { ...authHeaders(ctx), 'content-type': 'application/json' },
          payload: {
            archive_b64: archive.toString('base64'),
            parent_thought_id: ctx.homeId,
          },
        });
        assert.equal(res.statusCode, 200, res.body);
        const summary = (res.json() as { data: ImportSummary }).data;
        assert.equal(summary.chronological_comments_added, 1, 'запись хронологии импортирована');
        assert.deepEqual(
          limitWarnings(summary),
          [
            {
              code: 'comment_targets_limit_exceeded',
              entity_type: 'comment',
              entity_id: commentId,
              details: { count: 101, limit: COMMENT_TARGETS_MAX },
            },
          ],
          'REST-сводка несёт предупреждение с адресом записи и count/limit',
        );

        const owners = targetRows(ctx.ndb, commentId);
        assert.equal(owners.length, 101, 'в сети-приёмнике запись со всеми 101 целями');
      } finally {
        templateDb.close();
        rmSync(tmpZip, { force: true });
        await closeRestContext(ctx);
      }
    });
  },
);
