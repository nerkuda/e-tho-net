/**
 * Регресс ошибки 68897db3: MCP `etn.thoughts.copy_subtree` не переносил
 * постоянные комментарии связей — паритет с REST `copy-batch` неполон.
 *
 * Проверяем:
 *   * `create_always`: постоянный комментарий связи (title + body_md) попадает
 *     в целевую сеть при `include: 'comments'`;
 *   * `reuse`: существующая связь получает комментарий по политике
 *     докопирования, повтор идемпотентен; отсутствующая связь создаётся сразу
 *     с комментарием;
 *   * сбой переноса (слишком длинный комментарий) не роняет копию и отдаёт
 *     `PERMANENT_COMMENT_NOT_COPIED` с адресом связи;
 *   * без `include: 'comments'` комментарий связи не переносится.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { DEFAULT_MAX_LENGTH } from '@etn/markdown';

import { createInMemoryNetworkDb, type NetworkDb } from '../src/db/network-db.js';
import { createComment, listComments } from '../src/domain/comment-service.js';
import { createLink, findLinksBetween } from '../src/domain/link-service.js';
import { createThought } from '../src/domain/thought-service.js';
import {
  copySubtree,
  type CopySubtreeParams,
  type CopySubtreeSummary,
} from '../src/domain/thought-subtree-copy-service.js';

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

function params(
  src: NetworkDb,
  dst: NetworkDb,
  rootId: string,
  overrides: Partial<CopySubtreeParams> = {},
): CopySubtreeParams {
  return {
    source_ndb: src,
    target_ndb: dst,
    root_thought_ids: [rootId],
    max_depth: 1,
    include: ['thought', 'links', 'comments'],
    duplicate_policy: 'create_always',
    target_parent_thought_id: '',
    actor_user_id: ACTOR,
    fileCopier: null,
    ...overrides,
  };
}

function dstLinkOf(
  dst: NetworkDb,
  summary: CopySubtreeSummary,
  srcSourceId: string,
  srcTargetId: string,
): string {
  const sourceId = summary.thought_id_map[srcSourceId]!;
  const targetId = summary.thought_id_map[srcTargetId]!;
  const link = findLinksBetween(dst, sourceId, targetId, null).find((l) => l.active);
  assert.ok(link !== undefined, 'связь между мыслями должна существовать в целевой сети');
  return link.id;
}

function permanentOf(ndb: NetworkDb, ownerType: 'thought' | 'link', ownerId: string) {
  return listComments(ndb, ownerType, ownerId).find((c) => c.kind === 'permanent');
}

function makeLongCommentBody(): string {
  return 'x'.repeat(DEFAULT_MAX_LENGTH + 1);
}

/** Источник: две мысли и связь между ними (без комментария). */
function makeLinkSource(networkId: string): {
  src: NetworkDb;
  rootId: string;
  childId: string;
  linkId: string;
} {
  const src = createInMemoryNetworkDb(undefined, networkId);
  const root = createThought(src, { title: 'Корень связи с комментарием' }, ACTOR);
  const child = createThought(src, { title: 'Потомок связи с комментарием' }, ACTOR);
  const link = createLink(src, { source_id: root.id, target_id: child.id }, ACTOR);
  return { src, rootId: root.id, childId: child.id, linkId: link.id };
}

describe(
  'copySubtree — постоянные комментарии связей (ошибка 68897db3)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('create_always: переносит постоянный комментарий связи (title + body_md)', () => {
      const { src, rootId, childId, linkId } = makeLinkSource('68897db3-create-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-create-dst');
      try {
        createComment(
          src,
          'link',
          linkId,
          { kind: 'permanent', title: 'Заголовок связи', body_md: 'Текст постоянника связи' },
          ACTOR,
        );

        const summary = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'create_always' })),
        );
        const dstLinkId = dstLinkOf(dst, summary, rootId, childId);
        const copied = permanentOf(dst, 'link', dstLinkId);
        assert.ok(copied !== undefined, 'постоянный комментарий связи перенесён');
        assert.equal(copied.title, 'Заголовок связи');
        assert.equal(copied.body_md, 'Текст постоянника связи');
        assert.deepEqual(summary.warnings, []);
      } finally {
        src.close();
        dst.close();
      }
    });

    it('без include: comments постоянный комментарий связи не переносится', () => {
      const { src, rootId, childId, linkId } = makeLinkSource('68897db3-noinclude-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-noinclude-dst');
      try {
        createComment(src, 'link', linkId, { kind: 'permanent', body_md: 'Не копировать' }, ACTOR);

        const summary = dst.transaction(() =>
          copySubtree(
            params(src, dst, rootId, {
              include: ['thought', 'links'],
              duplicate_policy: 'create_always',
            }),
          ),
        );
        const dstLinkId = dstLinkOf(dst, summary, rootId, childId);
        assert.equal(permanentOf(dst, 'link', dstLinkId), undefined);
        assert.deepEqual(summary.warnings, []);
      } finally {
        src.close();
        dst.close();
      }
    });

    it('reuse: существующая связь докопирует комментарий, повтор идемпотентен', () => {
      const { src, rootId, linkId } = makeLinkSource('68897db3-reuse-existing-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-reuse-existing-dst');
      try {
        createComment(
          src,
          'link',
          linkId,
          { kind: 'permanent', title: 'Докопия', body_md: 'Комментарий докопирован reuse' },
          ACTOR,
        );
        const dstRoot = createThought(dst, { title: 'Корень связи с комментарием' }, ACTOR);
        const dstChild = createThought(dst, { title: 'Потомок связи с комментарием' }, ACTOR);
        const dstLink = createLink(
          dst,
          { source_id: dstRoot.id, target_id: dstChild.id },
          ACTOR,
        );

        const first = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.equal(first.thoughts_reused, 2);
        assert.equal(first.links_created, 0);
        const copied = permanentOf(dst, 'link', dstLink.id);
        assert.ok(copied !== undefined, 'существующая связь получила комментарий');
        assert.equal(copied.title, 'Докопия');
        assert.equal(copied.body_md, 'Комментарий докопирован reuse');
        assert.deepEqual(first.warnings, []);

        const second = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.deepEqual(second.warnings, []);
        assert.equal(
          listComments(dst, 'link', dstLink.id).filter((c) => c.kind === 'permanent').length,
          1,
          'повтор не создаёт второй постоянный комментарий',
        );
        assert.equal(permanentOf(dst, 'link', dstLink.id)?.body_md, 'Комментарий докопирован reuse');
      } finally {
        src.close();
        dst.close();
      }
    });

    it('reuse: существующий постоянный комментарий связи не перезаписывается', () => {
      const { src, rootId, linkId } = makeLinkSource('7b610381-existing-comment-src');
      const dst = createInMemoryNetworkDb(undefined, '7b610381-existing-comment-dst');
      try {
        createComment(
          src,
          'link',
          linkId,
          { kind: 'permanent', title: 'Архив', body_md: 'Комментарий из архива' },
          ACTOR,
        );
        const dstRoot = createThought(dst, { title: 'Корень связи с комментарием' }, ACTOR);
        const dstChild = createThought(dst, { title: 'Потомок связи с комментарием' }, ACTOR);
        const dstLink = createLink(
          dst,
          { source_id: dstRoot.id, target_id: dstChild.id },
          ACTOR,
        );
        createComment(
          dst,
          'link',
          dstLink.id,
          { kind: 'permanent', title: 'Свой', body_md: 'Свой постоянный комментарий связи' },
          ACTOR,
        );

        const first = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.equal(first.thoughts_reused, 2);
        assert.equal(first.links_created, 0);
        assert.deepEqual(first.warnings, []);
        const preserved = permanentOf(dst, 'link', dstLink.id);
        assert.ok(preserved !== undefined, 'постоянный комментарий приёмника на месте');
        assert.equal(preserved.title, 'Свой');
        assert.equal(preserved.body_md, 'Свой постоянный комментарий связи');
        assert.equal(
          listComments(dst, 'link', dstLink.id).filter((c) => c.kind === 'permanent').length,
          1,
          'второй постоянный комментарий не создан',
        );

        const second = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.deepEqual(second.warnings, []);
        assert.equal(
          listComments(dst, 'link', dstLink.id).filter((c) => c.kind === 'permanent').length,
          1,
          'повтор не создаёт второй постоянный комментарий',
        );
        assert.equal(permanentOf(dst, 'link', dstLink.id)?.body_md, 'Свой постоянный комментарий связи');
      } finally {
        src.close();
        dst.close();
      }
    });

    it('reuse: отсутствующая связь создаётся с постоянным комментарием', () => {
      const { src, rootId, childId, linkId } = makeLinkSource('68897db3-reuse-new-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-reuse-new-dst');
      try {
        createComment(
          src,
          'link',
          linkId,
          { kind: 'permanent', body_md: 'Комментарий новой связи reuse' },
          ACTOR,
        );
        // В цели есть только одноимённый корень: потомок создаётся, связь идёт
        // через reuse-ветку fillReusedThoughts.
        createThought(dst, { title: 'Корень связи с комментарием' }, ACTOR);

        const summary = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.equal(summary.thoughts_reused, 1);
        const dstLinkId = dstLinkOf(dst, summary, rootId, childId);
        assert.equal(summary.link_id_map[`${rootId}:${childId}:`], dstLinkId);
        const copied = permanentOf(dst, 'link', dstLinkId);
        assert.ok(copied !== undefined, 'новая связь reuse получила комментарий');
        assert.equal(copied.body_md, 'Комментарий новой связи reuse');
        assert.deepEqual(summary.warnings, []);
      } finally {
        src.close();
        dst.close();
      }
    });

    it('сбой переноса: PERMANENT_COMMENT_NOT_COPIED с адресом связи (новая связь)', () => {
      const { src, rootId, childId, linkId } = makeLinkSource('68897db3-fail-create-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-fail-create-dst');
      try {
        createComment(src, 'link', linkId, { kind: 'permanent', body_md: 'ok' }, ACTOR);
        src
          .prepare(
            "UPDATE comments SET body_md = ?, body_html = ? WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent' AND layer_id = ?",
          )
          .run(makeLongCommentBody(), '<p>x</p>', linkId, src.layerId);

        const summary = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'create_always' })),
        );
        const dstSourceId = summary.thought_id_map[rootId]!;
        const dstTargetId = summary.thought_id_map[childId]!;
        const dstLinkId = dstLinkOf(dst, summary, rootId, childId);
        assert.equal(permanentOf(dst, 'link', dstLinkId), undefined);

        const warning = summary.warnings.find((w) => w.code === 'PERMANENT_COMMENT_NOT_COPIED');
        assert.ok(warning, 'нужно предупреждение о постоянном комментарии связи');
        assert.equal(warning.part, 'permanent_comment');
        assert.equal(warning.owner_type, 'link');
        assert.equal(warning.link_id, dstLinkId);
        assert.equal(warning.thought_id, dstSourceId);
        assert.equal(warning.source_thought_id, rootId);
        assert.deepEqual(warning.link, {
          source_id: dstSourceId,
          target_id: dstTargetId,
          type_id: null,
        });
      } finally {
        src.close();
        dst.close();
      }
    });

    it('сбой переноса reuse: PERMANENT_COMMENT_NOT_COPIED с адресом связи (существующая связь)', () => {
      const { src, rootId, linkId } = makeLinkSource('68897db3-fail-reuse-src');
      const dst = createInMemoryNetworkDb(undefined, '68897db3-fail-reuse-dst');
      try {
        createComment(src, 'link', linkId, { kind: 'permanent', body_md: 'ok' }, ACTOR);
        src
          .prepare(
            "UPDATE comments SET body_md = ?, body_html = ? WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent' AND layer_id = ?",
          )
          .run(makeLongCommentBody(), '<p>x</p>', linkId, src.layerId);
        const dstRoot = createThought(dst, { title: 'Корень связи с комментарием' }, ACTOR);
        const dstChild = createThought(dst, { title: 'Потомок связи с комментарием' }, ACTOR);
        const dstLink = createLink(
          dst,
          { source_id: dstRoot.id, target_id: dstChild.id },
          ACTOR,
        );

        const summary = dst.transaction(() =>
          copySubtree(params(src, dst, rootId, { duplicate_policy: 'reuse' })),
        );
        assert.equal(permanentOf(dst, 'link', dstLink.id), undefined);

        const warning = summary.warnings.find((w) => w.code === 'PERMANENT_COMMENT_NOT_COPIED');
        assert.ok(warning, 'нужно предупреждение о постоянном комментарии связи');
        assert.equal(warning.part, 'permanent_comment');
        assert.equal(warning.owner_type, 'link');
        assert.equal(warning.link_id, dstLink.id);
        assert.equal(warning.thought_id, dstLink.source_id);
        assert.equal(warning.source_thought_id, rootId);
        assert.deepEqual(warning.link, {
          source_id: dstLink.source_id,
          target_id: dstLink.target_id,
          type_id: dstLink.type_id,
        });
      } finally {
        src.close();
        dst.close();
      }
    });
  },
);
