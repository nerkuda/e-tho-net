/**
 * Ошибка e1b5daa0 (остаток класса 24d1293a): копирование не должно молча
 * гасить `EtnError` постоянного комментария, вложений и создания связей.
 *
 * Покрывает оба copy-пути:
 *   * `copyThoughtsBatch` — постоянный комментарий и вложения мысли/связи;
 *   * `copySubtree` (`fillReusedThoughts`) — вложения и связи при `reuse`.
 *
 * Предупреждения машиночитаемы: код, адрес мысли/связи и часть; пользовательский
 * текст на сервере не формируется (тексты — в словарях клиента).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import DatabaseConstructor from 'better-sqlite3';

import { DEFAULT_MAX_LENGTH } from '@etn/markdown';
import type {
  ThoughtCopyInput,
  ThoughtCopyItem,
  ThoughtCopyLink,
  ThoughtCopyWarning,
} from '@etn/shared';

import {
  createInMemoryNetworkDb,
  type NetworkDb,
} from '../src/db/network-db.js';
import { createAttachment, listAttachments } from '../src/domain/attachment-service.js';
import { createComment, listComments } from '../src/domain/comment-service.js';
import { createLink, findLinksBetween } from '../src/domain/link-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { copyThoughtsBatch } from '../src/domain/thought-copy-service.js';
import { copySubtree } from '../src/domain/thought-subtree-copy-service.js';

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
const PASTE_TARGET = 'paste-target-thought';

function setup(): NetworkDb {
  const ndb = createInMemoryNetworkDb(undefined, 'e1b5daa0-batch');
  ndb
    .prepare(
      `INSERT INTO thoughts (id, title, title_norm, type_id, icon, icon_kind, active,
                             is_protected, is_root, fg_color, bg_color,
                             font_bold, font_italic, font_underline, font_strike, font_manual,
                             version, created_at, created_by, updated_at, updated_by)
       VALUES (?, ?, ?, NULL, NULL, 'emoji', 1, 0, 0, NULL, NULL, 0, 0, 0, 0, 0,
               1, '2026-01-01T00:00:00.000Z', ?, '2026-01-01T00:00:00.000Z', ?)`,
    )
    .run(PASTE_TARGET, 'Paste target', 'paste target', ACTOR, ACTOR);
  return ndb;
}

function snapshot(title: string, sourceId: string): ThoughtCopyItem {
  return {
    source_id: sourceId,
    thought: {
      title,
      synonyms: [],
      type: { id: null, name: null },
      icon: null,
      icon_kind: 'emoji',
      active: true,
      fg_color: null,
      bg_color: null,
      font_bold: null,
      font_italic: null,
      font_underline: null,
      font_strike: null,
    },
  } as ThoughtCopyItem;
}

function untypedLink(sourceId: string, targetId: string): ThoughtCopyLink {
  return {
    source_id: sourceId,
    target_id: targetId,
    type: { id: null, name_forward: null, name_reverse: null },
    color: null,
    style: null,
    width: null,
    active: true,
  };
}

function makeLongCommentBody(): string {
  return 'x'.repeat(DEFAULT_MAX_LENGTH + 1);
}

function warningsOf(value: unknown): ThoughtCopyWarning[] {
  const raw = (value as { warnings?: unknown }).warnings;
  assert.ok(Array.isArray(raw), 'результат копирования обязан нести warnings');
  return raw as ThoughtCopyWarning[];
}

describe(
  'copyThoughtsBatch и copySubtree — части, не перенесённые из-за EtnError (e1b5daa0)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('copyThoughtsBatch: сбой постоянного комментария мысли — предупреждение, не тишина', () => {
      const ndb = setup();
      try {
        const input: ThoughtCopyInput = {
          source_network_id: 'source-net',
          parent_thought_id: PASTE_TARGET,
          thoughts: [
            {
              ...snapshot('Мысль с длинным комментарием', 'src-a'),
              permanent_comment: { body_md: makeLongCommentBody() },
            },
          ],
          links: [],
        };
        const result = copyThoughtsBatch(ndb, input, ACTOR);
        assert.equal(result.created_thoughts.length, 1);
        const newId = result.thought_id_map['src-a']!;
        assert.equal(
          listComments(ndb, 'thought', newId).filter((c) => c.kind === 'permanent').length,
          0,
        );

        const warnings = warningsOf(result);
        assert.equal(warnings.length, 1);
        const w = warnings[0]!;
        assert.equal(w.code, 'PERMANENT_COMMENT_NOT_COPIED');
        assert.equal(w.part, 'permanent_comment');
        assert.equal(w.owner_type, 'thought');
        assert.equal(w.thought_id, newId);
        assert.equal(w.source_thought_id, 'src-a');
        assert.equal('message' in w && w.message !== undefined, false, 'без текста на сервере');
      } finally {
        ndb.close();
      }
    });

    it('copyThoughtsBatch: сбой вложения мысли — предупреждение с индексом, прочие вложения переносятся', () => {
      const ndb = setup();
      try {
        const input: ThoughtCopyInput = {
          source_network_id: 'source-net',
          parent_thought_id: PASTE_TARGET,
          thoughts: [
            {
              ...snapshot('Мысль с битым вложением', 'src-a'),
              attachments: [
                { kind: 'url', url: null, title: 'битое' },
                { kind: 'url', url: 'https://ok.example/', title: 'годное' },
              ],
            },
          ],
          links: [],
        };
        const result = copyThoughtsBatch(ndb, input, ACTOR);
        const newId = result.thought_id_map['src-a']!;
        assert.equal(listAttachments(ndb, 'thought', newId).length, 1);
        assert.equal(result.created_attachments.length, 1);

        const warnings = warningsOf(result);
        assert.equal(warnings.length, 1);
        const w = warnings[0]!;
        assert.equal(w.code, 'ATTACHMENT_NOT_COPIED');
        assert.equal(w.part, 'attachment');
        assert.equal(w.owner_type, 'thought');
        assert.equal(w.thought_id, newId);
        assert.equal(w.source_thought_id, 'src-a');
        assert.equal(w.attachment_index, 0);
        assert.equal('message' in w && w.message !== undefined, false);
      } finally {
        ndb.close();
      }
    });

    it('copyThoughtsBatch: сбой постоянного комментария и вложения связи — предупреждения с адресом связи', () => {
      const ndb = setup();
      try {
        const input: ThoughtCopyInput = {
          source_network_id: 'source-net',
          parent_thought_id: PASTE_TARGET,
          thoughts: [
            snapshot('Мысль A', 'src-a'),
            snapshot('Мысль B', 'src-b'),
          ],
          links: [
            {
              ...untypedLink('src-a', 'src-b'),
              permanent_comment: { body_md: makeLongCommentBody() },
              attachments: [{ kind: 'url', url: null }],
            },
          ],
        };
        const result = copyThoughtsBatch(ndb, input, ACTOR);
        const newA = result.thought_id_map['src-a']!;
        const newB = result.thought_id_map['src-b']!;
        const linkId = result.link_id_map['src-a:src-b:']!;
        assert.ok(linkId, 'связь между скопированными мыслями должна быть создана');
        assert.equal(listComments(ndb, 'link', linkId).length, 0);
        assert.equal(listAttachments(ndb, 'link', linkId).length, 0);

        const warnings = warningsOf(result);
        assert.equal(warnings.length, 2);
        const comment = warnings.find((w) => w.code === 'PERMANENT_COMMENT_NOT_COPIED');
        assert.ok(comment, 'нужно предупреждение о постоянном комментарии связи');
        assert.equal(comment.part, 'permanent_comment');
        assert.equal(comment.owner_type, 'link');
        assert.equal(comment.link_id, linkId);
        assert.equal(comment.thought_id, newA);
        assert.equal(comment.source_thought_id, 'src-a');
        assert.deepEqual(comment.link, { source_id: newA, target_id: newB, type_id: null });

        const attachment = warnings.find((w) => w.code === 'ATTACHMENT_NOT_COPIED');
        assert.ok(attachment, 'нужно предупреждение о вложении связи');
        assert.equal(attachment.part, 'attachment');
        assert.equal(attachment.owner_type, 'link');
        assert.equal(attachment.link_id, linkId);
        assert.equal(attachment.attachment_index, 0);
        assert.deepEqual(attachment.link, { source_id: newA, target_id: newB, type_id: null });
      } finally {
        ndb.close();
      }
    });

    it('copySubtree: сбой постоянного комментария и вложения мысли — предупреждения в warnings', () => {
      const src = createInMemoryNetworkDb(undefined, 'e1b5daa0-sub-src');
      const dst = createInMemoryNetworkDb(undefined, 'e1b5daa0-sub-dst');
      try {
        const s = createThought(src, { title: 'Подграф с битыми частями' }, ACTOR);
        createComment(src, 'thought', s.id, { kind: 'permanent', body_md: 'ok' }, ACTOR);
        src
          .prepare(
            'UPDATE comments SET body_md = ?, body_html = ? WHERE owner_id = ? AND kind = ? AND layer_id = ?',
          )
          .run(makeLongCommentBody(), '<p>x</p>', s.id, 'permanent', src.layerId);
        const att = createAttachment(src, 'thought', s.id, { kind: 'url', url: 'https://x.example/' }, ACTOR);
        src.prepare('UPDATE attachments SET url = NULL WHERE id = ? AND layer_id = ?').run(att.id, src.layerId);

        const summary = copySubtree({
          source_ndb: src,
          target_ndb: dst,
          root_thought_ids: [s.id],
          max_depth: 1,
          include: ['thought', 'comments', 'attachments'],
          duplicate_policy: 'create_always',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        const newId = summary.thought_id_map[s.id]!;
        assert.equal(listComments(dst, 'thought', newId).filter((c) => c.kind === 'permanent').length, 0);
        assert.equal(listAttachments(dst, 'thought', newId).length, 0);

        const warnings = warningsOf(summary);
        const comment = warnings.find((w) => w.code === 'PERMANENT_COMMENT_NOT_COPIED');
        assert.ok(comment, 'нужно предупреждение о постоянном комментарии');
        assert.equal(comment.part, 'permanent_comment');
        assert.equal(comment.thought_id, newId);
        assert.equal(comment.source_thought_id, s.id);

        const attachment = warnings.find((w) => w.code === 'ATTACHMENT_NOT_COPIED');
        assert.ok(attachment, 'нужно предупреждение о вложении');
        assert.equal(attachment.part, 'attachment');
        assert.equal(attachment.thought_id, newId);
        assert.equal(attachment.source_thought_id, s.id);
        assert.equal(attachment.attachment_index, 0);
      } finally {
        src.close();
        dst.close();
      }
    });

    it('copySubtree reuse: сбой вложения переиспользуемой мысли — предупреждение', () => {
      const src = createInMemoryNetworkDb(undefined, 'e1b5daa0-reuse-att-src');
      const dst = createInMemoryNetworkDb(undefined, 'e1b5daa0-reuse-att-dst');
      try {
        const s = createThought(src, { title: 'Общая мысль с вложением' }, ACTOR);
        const att = createAttachment(src, 'thought', s.id, { kind: 'url', url: 'https://x.example/' }, ACTOR);
        src.prepare('UPDATE attachments SET url = NULL WHERE id = ? AND layer_id = ?').run(att.id, src.layerId);
        const t = createThought(dst, { title: 'Общая мысль с вложением' }, ACTOR);

        const summary = copySubtree({
          source_ndb: src,
          target_ndb: dst,
          root_thought_ids: [s.id],
          max_depth: 1,
          include: ['thought', 'attachments'],
          duplicate_policy: 'reuse',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.equal(summary.thoughts_reused, 1);
        assert.equal(listAttachments(dst, 'thought', t.id).length, 0);

        const warnings = warningsOf(summary);
        assert.equal(warnings.length, 1);
        const w = warnings[0]!;
        assert.equal(w.code, 'ATTACHMENT_NOT_COPIED');
        assert.equal(w.part, 'attachment');
        assert.equal(w.thought_id, t.id);
        assert.equal(w.source_thought_id, s.id);
        assert.equal(w.attachment_index, 0);
      } finally {
        src.close();
        dst.close();
      }
    });

    it('copySubtree reuse: сбой создания связи — LINK_NOT_COPIED с адресом связи', () => {
      const src = createInMemoryNetworkDb(undefined, 'e1b5daa0-reuse-link-src');
      const dst = createInMemoryNetworkDb(undefined, 'e1b5daa0-reuse-link-dst');
      try {
        const sa = createThought(src, { title: 'Переиспользуемая A' }, ACTOR);
        const sb = createThought(src, { title: 'Переиспользуемая B' }, ACTOR);
        createLink(src, { source_id: sa.id, target_id: sb.id, type_id: null }, ACTOR);
        const ta = createThought(dst, { title: 'Переиспользуемая A' }, ACTOR);
        const tb = createThought(dst, { title: 'Переиспользуемая B' }, ACTOR);
        createLink(dst, { source_id: ta.id, target_id: tb.id, type_id: null, active: false }, ACTOR);

        const summary = copySubtree({
          source_ndb: src,
          target_ndb: dst,
          root_thought_ids: [sa.id],
          max_depth: 1,
          include: ['thought', 'links'],
          duplicate_policy: 'reuse',
          target_parent_thought_id: '',
          actor_user_id: ACTOR,
        });
        assert.equal(summary.thoughts_reused, 2);
        assert.equal(findLinksBetween(dst, ta.id, tb.id, null).filter((l) => l.active).length, 0);

        const warnings = warningsOf(summary);
        assert.equal(warnings.length, 1);
        const w = warnings[0]!;
        assert.equal(w.code, 'LINK_NOT_COPIED');
        assert.equal(w.part, 'link');
        assert.equal(w.owner_type, 'link');
        assert.equal(w.thought_id, ta.id);
        assert.equal(w.source_thought_id, sa.id);
        assert.deepEqual(w.link, { source_id: ta.id, target_id: tb.id, type_id: null });
      } finally {
        src.close();
        dst.close();
      }
    });
  },
);

void randomUUID;
