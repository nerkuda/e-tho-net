/**
 * MCP-действие `etn.ops { action: "links.comment" }` (задача 35f01958,
 * требование e6839620, ревизия 14.12.2026).
 *
 * Агент видит у ребра только `has_comment`; тело пояснения («зачем эта
 * ссылка») пишется отдельным шагом по `link_id` из ответа записи свойства и
 * читается `etn.comments.get { comment_id }`. Действие пишет ПОСТОЯННЫЙ
 * комментарий ребра: один на ребро, повтор обновляет тот же (`comment_id` и
 * `version` пост-инкрементная).
 *
 * Покрыто:
 *   * создание/обновление, ответ `{ link_id, comment_id, version, action }`,
 *     эхо слоя, события `comment.created`/`comment.updated`, журнал
 *     `kind: "comment"`, одна строка аудита `etn.links.comment`, `link.updated`
 *     не публикуется, перечитка `neighbors`/`subgraph` (`has_comment`,
 *     `comment_id`);
 *   * ошибки: `NOT_FOUND` (`details.link_id`), схема без `body_md`,
 *     ребро в корзине (`reason: "link_in_trash"`, ничего не пишется),
 *     `VERSION_CONFLICT` (устаревшая версия и отсутствие комментария —
 *     `current: null`, комментарий не создаётся), лимит тела
 *     (`details.field`/`limit`/`link_id`), `LOCKED` без `link_id` (захват
 *     проверяется раньше версии и лимита: устаревший `expected_version` или
 *     сверхлимитное тело на захваченном ребре — `LOCKED`, как у
 *     `etn.comments.update`; на пути создания комментарий не создан, событий,
 *     журнала и аудита нет; решение проверки 14.12.2026);
 *   * пустое тело допустимо (требование 26f0aa52);
 *   * инверсия ребра в рабочем слое: комментарий ищется по `new_link_id` —
 *     `updated`, тот же `comment_id`, одна строка у владельца (`b2eefbfb`);
 *   * восстановление из корзины сохраняет комментарий;
 *   * симметричное и структурное ребро;
 *   * комментарии мысли и хронология ребра не затронуты;
 *   * один write-бюджет на вызов.
 *
 * Пропускается, если нативный биндинг `better-sqlite3` недоступен.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { DEFAULT_MAX_LENGTH } from '@etn/markdown';
import { BASE_LAYER_ID, type Layer } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createComment, getPermanentComment, listComments } from '../src/domain/comment-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { acquireLock } from '../src/domain/lock-service.js';
import { createTypeProperty } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
  type McpTestContext,
} from './mcp-helpers.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';

/** Актор прямых доменных вызовов (как в links-delete.test.ts). */
const USER = 'test-user';

/** Тело успешного ответа `links.comment` (+ эхо слоя). */
interface LinksCommentResponse {
  link_id: string;
  comment_id: string;
  version: number;
  action: 'created' | 'updated';
  warnings?: Array<{ code: string; sources: string[] }>;
  request_id: string;
  layer: { id: string; title: string };
}

/** Строка соседей: адрес ребра и постоянного комментария (efaa94f4). */
interface NeighborRow {
  link_id: string;
  has_comment: boolean;
  comment_id: string | null;
}

/** Номер последнего события сети — точка отсчёта для выборки новых. */
function eventCursor(ctx: McpTestContext): number {
  return ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;
}

/** События заданного префикса, появившиеся после точки отсчёта. */
function eventsAfter(
  ctx: McpTestContext,
  cursor: number,
  prefix: string,
): Array<{ type: string; data: unknown }> {
  return ctx.sys
    .readEventsAfter(ctx.networkId, cursor, 100)
    .filter((event) => event.type.startsWith(prefix))
    .map((event) => ({ type: event.type, data: event.data }));
}

/** Число строк `audit_log` по действию в этой сети. */
function auditCount(ctx: McpTestContext, action: string): number {
  return (
    ctx.rawDb
      .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?')
      .get(action, ctx.networkId) as { c: number }
  ).c;
}

/** Последняя строка аудита действия — `details` вызова. */
function lastAudit(
  ctx: McpTestContext,
  action: string,
): { target_type: string | null; target_id: string | null; details: unknown } {
  const row = ctx.rawDb
    .prepare(
      `SELECT target_type, target_id, details FROM audit_log
        WHERE action = ? AND network_id = ? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(action, ctx.networkId) as
    | { target_type: string | null; target_id: string | null; details: string | null }
    | undefined;
  assert.notEqual(row, undefined, `нет строки аудита ${action}`);
  return {
    target_type: row!.target_type,
    target_id: row!.target_id,
    details: row!.details === null ? null : (JSON.parse(row!.details) as unknown),
  };
}

/** Строки журнала активности по комментарию ребра. */
function commentJournal(
  ctx: McpTestContext,
  commentId: string,
): Array<{ action: string; entity_type: string }> {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  return ndb
    .prepare(
      `SELECT action, entity_type FROM activity_log
        WHERE network_id = ? AND entity_type = 'comment' AND entity_id = ?
        ORDER BY occurred_at_ms ASC, id ASC`,
    )
    .all(ctx.networkId, commentId) as Array<{ action: string; entity_type: string }>;
}

/** Номер последней строки журнала активности сети — точка отсчёта для новых. */
function activityCursor(ctx: McpTestContext): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  return (
    ndb
      .prepare('SELECT COALESCE(MAX(rowid), 0) AS r FROM activity_log WHERE network_id = ?')
      .get(ctx.networkId) as { r: number }
  ).r;
}

/** Число новых строк журнала с `entity_type = 'comment'` после точки отсчёта. */
function commentActivityAfter(ctx: McpTestContext, cursor: number): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  return (
    ndb
      .prepare(
        `SELECT COUNT(*) AS c FROM activity_log
          WHERE network_id = ? AND rowid > ? AND entity_type = 'comment'`,
      )
      .get(ctx.networkId, cursor) as { c: number }
  ).c;
}

/** Число видимых постоянных комментариев ребра-владельца. */
function permanentCount(ctx: McpTestContext, linkId: string): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  return (
    ndb
      .prepare(
        `SELECT COUNT(*) AS c FROM comments_v
          WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'`,
      )
      .get(linkId) as { c: number }
  ).c;
}

/** Каноническая ошибка MCP: код и `Details`-объект. */
function errorOf(text: string): { code: string; details: Record<string, unknown> } {
  const match = /^ETN error \[([A-Z_]+)\]:/.exec(text);
  assert.notEqual(match, null, `не канонический текст ошибки: ${text}`);
  const marker = text.indexOf('Details: ');
  const details =
    marker === -1
      ? {}
      : (JSON.parse(text.slice(marker + 'Details: '.length)) as Record<string, unknown>);
  return { code: match![1]!, details };
}

/** Пара мыслей и безтиповое ребро между ними в основе (без комментария). */
function seedBaseLink(
  ctx: McpTestContext,
  prefix: string,
  opts: { sourceId?: string; targetId?: string } = {},
): { linkId: string; sourceId: string; targetId: string } {
  const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
  const sourceId = opts.sourceId ?? createThought(base, { title: `${prefix}: источник` }, USER).id;
  const targetId = opts.targetId ?? createThought(base, { title: `${prefix}: цель` }, USER).id;
  const link = createLink(base, { source_id: sourceId, target_id: targetId }, USER);
  return { linkId: link.id, sourceId, targetId };
}

/** Пометить ребро на удаление мягко (корзина слоя/основы), как снятие цели. */
function markTrashed(ctx: McpTestContext, linkId: string): void {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  ndb
    .prepare(
      `UPDATE links SET marked_for_deletion = 1, marked_for_deletion_at = ?, marked_for_deletion_by = ?
        WHERE id = ?`,
    )
    .run(new Date().toISOString(), ctx.adminId, linkId);
}

/** Создать слой через `etn.ops` и выбрать его сессией ключа. */
async function createAndSelectLayer(
  ctx: McpTestContext,
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  title: string,
): Promise<Layer> {
  const layer = toolJson<Layer>(
    await callOp(client, 'layers.create', { network_id: ctx.networkId, title }),
  );
  const selected = await client.callTool({
    name: 'etn.layers.select',
    arguments: { network_id: ctx.networkId, layer_id: layer.id },
  });
  assert.equal(selected.isError, undefined, toolText(selected));
  return layer;
}

/** Запись комментария ребра через действие (успех обязателен). */
async function writeComment(
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  ctx: McpTestContext,
  linkId: string,
  bodyMd: string,
  extra: Record<string, unknown> = {},
): Promise<LinksCommentResponse> {
  const res = await callOp(client, 'links.comment', {
    network_id: ctx.networkId,
    link_id: linkId,
    body_md: bodyMd,
    ...extra,
  });
  assert.equal(res.isError, undefined, toolText(res));
  return toolJson<LinksCommentResponse>(res);
}

describe(
  'MCP links.comment: постоянный комментарий ребра (35f01958)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('создание: ответ, эхо слоя, события/журнал/аудит, перечитка neighbors и subgraph', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Создание');
          const cursor = eventCursor(ctx);

          const out = await writeComment(
            agent.client,
            ctx,
            seeded.linkId,
            'почему эта связь: пояснение агента',
          );
          assert.equal(out.link_id, seeded.linkId);
          assert.equal(out.action, 'created');
          assert.equal(out.version, 1, 'первая версия комментария');
          assert.equal(typeof out.comment_id, 'string');
          assert.equal(out.request_id.length > 0, true);
          assert.equal(out.layer.id, BASE_LAYER_ID, 'эхо текущего слоя');
          assert.equal(out.warnings, undefined, 'создание не теряет трансклюзий');

          // Событие — КОММЕНТАРИЯ: открытый редактор связи слушает именно его.
          const events = eventsAfter(ctx, cursor, 'comment.');
          assert.deepEqual(events.map((e) => e.type), ['comment.created']);
          assert.equal((events[0]!.data as { comment: { id: string } }).comment.id, out.comment_id);

          // Одна строка журнала `kind: "comment"`, action created.
          const journal = commentJournal(ctx, out.comment_id);
          assert.deepEqual(journal, [{ action: 'created', entity_type: 'comment' }]);

          // Одна строка аудита `etn.links.comment` с адресами обоих объектов.
          assert.equal(auditCount(ctx, 'etn.links.comment'), 1);
          const audit = lastAudit(ctx, 'etn.links.comment');
          assert.equal(audit.target_type, 'link');
          assert.equal(audit.target_id, seeded.linkId);
          assert.deepEqual(audit.details, {
            link_id: seeded.linkId,
            comment_id: out.comment_id,
            action: 'created',
          });

          // Перечитка тела — по `comment_id`.
          const read = toolJson<{ id: string; body_md: string }>(
            await agent.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, comment_id: out.comment_id },
            }),
          );
          assert.equal(read.id, out.comment_id);
          assert.equal(read.body_md, 'почему эта связь: пояснение агента');

          // Ребро видно в чтении с адресом постоянного комментария.
          const neighbors = toolJson<{ neighbors: NeighborRow[] }>(
            await agent.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: { network_id: ctx.networkId, thought_id: seeded.sourceId, dir: 'children' },
            }),
          );
          const row = neighbors.neighbors.find((n) => n.link_id === seeded.linkId);
          assert.notEqual(row, undefined, 'ребро не в выдаче соседей');
          assert.equal(row!.has_comment, true);
          assert.equal(row!.comment_id, out.comment_id);

          const graph = toolJson<{ edges: Array<{ id: string; has_comment?: boolean; comment_id: string | null }> }>(
            await agent.client.callTool({
              name: 'etn.thoughts.subgraph',
              arguments: { network_id: ctx.networkId, seed_ids: [seeded.sourceId], radius: 1 },
            }),
          );
          const edge = graph.edges.find((e) => e.id === seeded.linkId);
          assert.notEqual(edge, undefined, 'ребро не в выдаче подграфа');
          assert.equal(edge!.has_comment, true);
          assert.equal(edge!.comment_id, out.comment_id);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('повтор обновляет тот же комментарий (last-write-wins); link.updated не публикуется', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Повтор');
          const first = await writeComment(agent.client, ctx, seeded.linkId, 'первое пояснение');

          const cursor = eventCursor(ctx);
          const second = await writeComment(agent.client, ctx, seeded.linkId, 'уточнённое пояснение');
          assert.equal(second.action, 'updated');
          assert.equal(second.comment_id, first.comment_id, 'тот же комментарий');
          assert.equal(second.version, first.version + 1, 'версия пост-инкрементная');

          const commentEvents = eventsAfter(ctx, cursor, 'comment.');
          assert.deepEqual(commentEvents.map((e) => e.type), ['comment.updated']);
          assert.deepEqual(eventsAfter(ctx, cursor, 'link.'), [], 'link.updated не публикуется');

          const journal = commentJournal(ctx, first.comment_id);
          assert.deepEqual(
            journal.map((row) => row.action),
            ['created', 'updated'],
            'одна строка журнала на вызов',
          );
          assert.equal(auditCount(ctx, 'etn.links.comment'), 2, 'один аудит на вызов');
          assert.equal(permanentCount(ctx, seeded.linkId), 1, 'второго комментария нет');

          const read = toolJson<{ body_md: string; version: number }>(
            await agent.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, comment_id: second.comment_id },
            }),
          );
          assert.equal(read.body_md, 'уточнённое пояснение');
          assert.equal(read.version, second.version);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('ошибки: NOT_FOUND, схема, корзина, VERSION_CONFLICT (наличие и отсутствие комментария)', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // NOT_FOUND — через доменный контракт ребра, с `details.link_id`.
          const missing = randomUUID();
          const notFound = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: missing,
            body_md: 'текст',
          });
          assert.equal(notFound.isError, true);
          const notFoundError = errorOf(toolText(notFound));
          assert.equal(notFoundError.code, 'NOT_FOUND');
          assert.equal(notFoundError.details.link_id, missing);

          // Схема: `body_md` обязателен (пустое тело — да, отсутствие — нет).
          const seeded = seedBaseLink(ctx, 'Ошибки');
          const noBody = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
          });
          assert.equal(noBody.isError, true);
          assert.equal(errorOf(toolText(noBody)).code, 'VALIDATION_ERROR');
          assert.match(toolText(noBody), /body_md/);

          // Ребро в корзине: комментарий не пишется, событий/журнала/аудита нет.
          const trashed = seedBaseLink(ctx, 'Корзина');
          markTrashed(ctx, trashed.linkId);
          const cursor = eventCursor(ctx);
          const trashRes = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: trashed.linkId,
            body_md: 'текст',
          });
          assert.equal(trashRes.isError, true);
          const trashError = errorOf(toolText(trashRes));
          assert.equal(trashError.code, 'VALIDATION_ERROR');
          assert.equal(trashError.details.reason, 'link_in_trash');
          assert.equal(trashError.details.link_id, trashed.linkId);
          assert.equal(permanentCount(ctx, trashed.linkId), 0, 'комментарий не создан');
          assert.deepEqual(eventsAfter(ctx, cursor, 'comment.'), []);
          assert.equal(auditCount(ctx, 'etn.links.comment'), 0);

          // VERSION_CONFLICT: комментарий уже есть, версия не совпала.
          const existing = await writeComment(agent.client, ctx, seeded.linkId, 'есть комментарий');
          const stale = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            body_md: 'новая редакция',
            expected_version: 99,
          });
          assert.equal(stale.isError, true);
          const staleError = errorOf(toolText(stale));
          assert.equal(staleError.code, 'VERSION_CONFLICT');
          assert.equal(staleError.details.link_id, seeded.linkId);
          assert.equal(staleError.details.comment_id, existing.comment_id);
          assert.equal(staleError.details.current, existing.version);

          // VERSION_CONFLICT без комментария: `current: null`, комментарий НЕ
          // создаётся — необязательность `body_md` создавала бы пустой от вызова.
          const empty = seedBaseLink(ctx, 'Версия без комментария');
          const absent = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: empty.linkId,
            body_md: 'текст',
            expected_version: 1,
          });
          assert.equal(absent.isError, true);
          const absentError = errorOf(toolText(absent));
          assert.equal(absentError.code, 'VERSION_CONFLICT');
          assert.equal(absentError.details.link_id, empty.linkId);
          assert.equal(absentError.details.comment_id, null);
          assert.equal(absentError.details.current, null);
          assert.equal(permanentCount(ctx, empty.linkId), 0, 'комментарий не создан');
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('пустое тело допустимо (26f0aa52); лимит тела — VALIDATION_ERROR с field/limit/link_id', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Пустое тело');
          const created = await writeComment(agent.client, ctx, seeded.linkId, '');
          assert.equal(created.action, 'created');
          const read = toolJson<{ body_md: string }>(
            await agent.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, comment_id: created.comment_id },
            }),
          );
          assert.equal(read.body_md, '', 'пустое тело сохранено как есть');

          // Опустошение существующего комментария — тоже обычная правка.
          const updated = await writeComment(agent.client, ctx, seeded.linkId, 'текст');
          assert.equal(updated.action, 'updated');
          const emptied = await writeComment(agent.client, ctx, seeded.linkId, '');
          assert.equal(emptied.action, 'updated');
          assert.equal(emptied.comment_id, created.comment_id);

          const over = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            body_md: 'x'.repeat(DEFAULT_MAX_LENGTH + 1),
          });
          assert.equal(over.isError, true);
          const overError = errorOf(toolText(over));
          assert.equal(overError.code, 'VALIDATION_ERROR');
          assert.equal(overError.details.field, 'body_md');
          assert.equal(overError.details.limit, DEFAULT_MAX_LENGTH);
          assert.equal(overError.details.link_id, seeded.linkId);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('LOCKED — доменный контракт захвата, без link_id в деталях', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Захват');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          acquireLock(base, {
            entityType: 'link',
            entityId: seeded.linkId,
            userId: 'another-member',
            clientId: 'another-client',
          });

          const res = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            body_md: 'текст',
          });
          assert.equal(res.isError, true);
          const error = errorOf(toolText(res));
          assert.equal(error.code, 'LOCKED');
          assert.equal('link_id' in error.details, false, 'LOCKED не адресует ребро');
          assert.equal(
            (error.details.holder as { user_id: string }).user_id,
            'another-member',
          );
          assert.equal(permanentCount(ctx, seeded.linkId), 0);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('захват раньше версии: LOCKED, а не VERSION_CONFLICT — паритет с etn.comments.update', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Захват и версия');
          const existing = await writeComment(agent.client, ctx, seeded.linkId, 'исходное тело');

          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          acquireLock(base, {
            entityType: 'link',
            entityId: seeded.linkId,
            userId: 'another-member',
            clientId: 'another-client',
          });

          // Захват ребра + устаревший expected_version: порядок проверок —
          // канон комментариев (`updateComment`: locks → version), поэтому
          // ответ LOCKED, а не VERSION_CONFLICT (решение проверки 14.12.2026).
          const cursor = eventCursor(ctx);
          const res = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            body_md: 'перезапись под захватом',
            expected_version: existing.version + 3,
          });
          assert.equal(res.isError, true);
          const error = errorOf(toolText(res));
          assert.equal(error.code, 'LOCKED', 'захват проверяется раньше версии');
          assert.equal(
            (error.details.holder as { user_id: string }).user_id,
            'another-member',
          );

          // Ничего не записано: тело и версия комментария прежние, событий
          // комментария, строк журнала и аудита нет.
          const stored = getPermanentComment(base, 'link', seeded.linkId);
          assert.equal(stored?.body_md, 'исходное тело');
          assert.equal(stored?.version, existing.version);
          assert.deepEqual(eventsAfter(ctx, cursor, 'comment.'), []);
          assert.deepEqual(commentJournal(ctx, existing.comment_id), [
            { action: 'created', entity_type: 'comment' },
          ]);
          assert.equal(auditCount(ctx, 'etn.links.comment'), 1, 'только аудит создания');

          // Паритет: тот же захват и та же устаревшая версия на пути
          // `etn.comments.update` — тоже LOCKED.
          const update = await agent.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: existing.comment_id,
              changes: { body_md: 'правка под захватом' },
              expected_version: existing.version + 3,
            },
          });
          assert.equal(update.isError, true);
          assert.equal(errorOf(toolText(update)).code, 'LOCKED');
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('путь создания: захват раньше версии и лимита; без захвата сверхлимитное тело — VALIDATION_ERROR', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // (а) Ребро БЕЗ комментария захвачено другим участником + устаревший
          // expected_version: LOCKED (захват важнее версии), комментарий не
          // создан, событий/журнала/аудита нет.
          const locked = seedBaseLink(ctx, 'Создание под захватом');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          acquireLock(base, {
            entityType: 'link',
            entityId: locked.linkId,
            userId: 'another-member',
            clientId: 'another-client',
          });

          const cursor = eventCursor(ctx);
          const journal = activityCursor(ctx);
          const stale = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: locked.linkId,
            body_md: 'текст',
            expected_version: 1,
          });
          assert.equal(stale.isError, true);
          const staleError = errorOf(toolText(stale));
          assert.equal(staleError.code, 'LOCKED', 'захват проверяется раньше версии');
          assert.equal(
            (staleError.details.holder as { user_id: string }).user_id,
            'another-member',
          );
          assert.equal(permanentCount(ctx, locked.linkId), 0, 'комментарий не создан');
          assert.deepEqual(eventsAfter(ctx, cursor, 'comment.'), []);
          assert.equal(commentActivityAfter(ctx, journal), 0, 'журнал не пополнен');
          assert.equal(auditCount(ctx, 'etn.links.comment'), 0, 'аудита нет');

          // (б) То же захваченное ребро + тело сверх лимита: LOCKED, а не
          // VALIDATION_ERROR — захват проверяется раньше доменной проверки тела.
          const overLocked = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: locked.linkId,
            body_md: 'x'.repeat(DEFAULT_MAX_LENGTH + 1),
          });
          assert.equal(overLocked.isError, true);
          assert.equal(errorOf(toolText(overLocked)).code, 'LOCKED');
          assert.equal(permanentCount(ctx, locked.linkId), 0, 'комментарий не создан');

          // (в) Без захвата + тело сверх лимита на ребре БЕЗ комментария —
          // путь создания: VALIDATION_ERROR с адресом поля, лимитом и ребром;
          // комментарий не создан, эффектов нет.
          const free = seedBaseLink(ctx, 'Создание сверх лимита');
          const freeCursor = eventCursor(ctx);
          const freeJournal = activityCursor(ctx);
          const overFree = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: free.linkId,
            body_md: 'x'.repeat(DEFAULT_MAX_LENGTH + 1),
          });
          assert.equal(overFree.isError, true);
          const overError = errorOf(toolText(overFree));
          assert.equal(overError.code, 'VALIDATION_ERROR');
          assert.equal(overError.details.field, 'body_md');
          assert.equal(overError.details.limit, DEFAULT_MAX_LENGTH);
          assert.equal(overError.details.link_id, free.linkId);
          assert.equal(permanentCount(ctx, free.linkId), 0, 'комментарий не создан');
          assert.deepEqual(eventsAfter(ctx, freeCursor, 'comment.'), []);
          assert.equal(commentActivityAfter(ctx, freeJournal), 0, 'журнал не пополнен');
          assert.equal(auditCount(ctx, 'etn.links.comment'), 0, 'аудита нет');
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('инверсия в слое: links.comment по new_link_id — updated, тот же comment_id, одна строка', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Инверсия');
          const first = await writeComment(agent.client, ctx, seeded.linkId, 'зачем эта связь');

          const layer = await createAndSelectLayer(ctx, agent.client, 'Слой инверсии');
          const inverted = toolJson<{ items: Array<{ link_id: string; new_link_id: string }> }>(
            await callOp(agent.client, 'links.invert', {
              network_id: ctx.networkId,
              link_id: seeded.linkId,
            }),
          );
          const newLinkId = inverted.items[0]!.new_link_id;
          assert.notEqual(newLinkId, seeded.linkId, 'в слое инверсия даёт новый id');

          // Комментарий ищется по владельцу: расчётный UUIDv5 от нового id дал
          // бы DUPLICATE или второй комментарий.
          const second = await writeComment(agent.client, ctx, newLinkId, 'пояснение после инверсии');
          assert.equal(second.action, 'updated');
          assert.equal(second.comment_id, first.comment_id, 'тот же комментарий');
          // Инверсия сама поднимает версию перенесённой строки (b2eefbfb:
          // «`comments.version` растёт»), правка добавляет ещё одну.
          assert.equal(second.version, first.version + 2);

          const layerDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
          assert.equal(getPermanentComment(layerDb, 'link', newLinkId)?.id, first.comment_id);
          assert.equal(getPermanentComment(layerDb, 'link', seeded.linkId), null, 'старый id мёртв');
          assert.equal(
            (
              layerDb
                .prepare(
                  `SELECT COUNT(*) AS c FROM comments_v
                    WHERE owner_type = 'link' AND owner_id = ? AND kind = 'permanent'`,
                )
                .get(newLinkId) as { c: number }
            ).c,
            1,
            'второй комментарий не появился',
          );

          // Основа не тронута: комментарий остался у старого владельца.
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          assert.equal(getPermanentComment(base, 'link', seeded.linkId)?.id, first.comment_id);
          assert.equal(getPermanentComment(base, 'link', newLinkId), null);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('симметричное и структурное ребро: комментарий пишется и виден с обеих сторон', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Симметричное свойство: имена стороны совпадают, одно ребро читается
          // с любой стороны (требование 876a59ac).
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const linkType = createLinkType(
            base,
            {
              name_forward: 'TEST 35f01958 симметрично',
              name_reverse: 'TEST 35f01958 симметрично',
            },
            ctx.adminId,
          );
          const type = createThoughtType(
            base,
            { name: 'TEST 35f01958 носитель симметрии' },
            ctx.adminId,
          );
          const property = createTypeProperty(
            base,
            'thought_type',
            type.id,
            {
              key: 'TEST 35f01958 симметрично',
              value_type: 'link',
              config: { link_type_id: linkType.id, direction: 'out' },
            },
            ctx.adminId,
          );
          const symmetricKey = (
            base.prepare('SELECT name FROM properties_v WHERE id = ?').get(property.property_id) as {
              name: string;
            }
          ).name;
          const source = createThought(
            base,
            { title: 'Симметричный источник', type_id: type.id },
            ctx.adminId,
          );
          const target = createThought(base, { title: 'Симметричная цель' }, ctx.adminId);

          const symmetricEdge = toolJson<{ link_id: string; created: boolean }>(
            await agent.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: source.id,
                key: symmetricKey,
                value: target.id,
              },
            }),
          );
          assert.equal(symmetricEdge.created, true, 'симметричное ребро создано');
          const symmetric = await writeComment(
            agent.client,
            ctx,
            symmetricEdge.link_id,
            'симметричное пояснение',
          );
          assert.equal(symmetric.action, 'created');
          const mirror = toolJson<{ neighbors: NeighborRow[] }>(
            await agent.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: { network_id: ctx.networkId, thought_id: target.id, dir: 'parents' },
            }),
          );
          const mirrorRow = mirror.neighbors.find((n) => n.link_id === symmetricEdge.link_id);
          assert.notEqual(mirrorRow, undefined, 'встречная сторона не видит ребро');
          assert.equal(mirrorRow!.comment_id, symmetric.comment_id);

          // Структурное ребро («Потомки» сети): тот же путь записи комментария.
          const owner = await createThoughtViaWrite(agent.client, ctx.networkId, {
            title: 'Структурный владелец',
          });
          const child = await createThoughtViaWrite(agent.client, ctx.networkId, {
            title: 'Структурный потомок',
          });
          const structuralEdge = toolJson<{ link_id: string; created: boolean }>(
            await agent.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'Потомки',
                value: child.id,
              },
            }),
          );
          assert.equal(structuralEdge.created, true, 'структурное ребро создано');
          const structural = await writeComment(
            agent.client,
            ctx,
            structuralEdge.link_id,
            'структурное пояснение',
          );
          assert.equal(structural.action, 'created');
          const children = toolJson<{ neighbors: NeighborRow[] }>(
            await agent.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: { network_id: ctx.networkId, thought_id: owner.id, dir: 'children' },
            }),
          );
          const childRow = children.neighbors.find((n) => n.link_id === structuralEdge.link_id);
          assert.equal(childRow?.comment_id, structural.comment_id);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('восстановление ребра из корзины сохраняет комментарий — повтор обновляет его', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = await createThoughtViaWrite(agent.client, ctx.networkId, {
            title: 'Владелец восстановления',
          });
          const child = await createThoughtViaWrite(agent.client, ctx.networkId, {
            title: 'Потомок восстановления',
          });
          const edge = toolJson<{ link_id: string; created: boolean }>(
            await agent.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'Потомки',
                value: child.id,
              },
            }),
          );
          const first = await writeComment(agent.client, ctx, edge.link_id, 'пояснение до корзины');

          markTrashed(ctx, edge.link_id);
          const restored = toolJson<{ link_id: string; restored: boolean; created: boolean }>(
            await agent.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner.id,
                key: 'Потомки',
                value: child.id,
              },
            }),
          );
          assert.equal(restored.restored, true);
          assert.equal(restored.link_id, edge.link_id);

          const second = await writeComment(agent.client, ctx, restored.link_id, 'пояснение после корзины');
          assert.equal(second.action, 'updated');
          assert.equal(second.comment_id, first.comment_id, 'комментарий сохранился');
          assert.equal(permanentCount(ctx, restored.link_id), 1);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('комментарии мысли и хронология ребра не затронуты', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Соседние записи');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const thoughtComment = createComment(
            base,
            'thought',
            seeded.sourceId,
            { kind: 'permanent', body_md: 'постоянный комментарий мысли' },
            USER,
          );
          // Хронология ребра — ЛЕГАСИ (ADR 45f3d9a4, ошибка 4fecb0c6):
          // домен её больше не создаёт, а тест проверяет, что запись
          // `links.comment` её не трогает.
          const chronoId = seedLegacyLinkChronology(
            base,
            [{ owner_type: 'link', owner_id: seeded.linkId }],
            { body_md: 'хроно-запись ребра' },
            USER,
          );

          const written = await writeComment(agent.client, ctx, seeded.linkId, 'постоянный комментарий ребра');
          assert.equal(written.action, 'created');

          const thoughtRead = toolJson<{ permanent: { id: string; body_md: string } | null }>(
            await agent.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, thought_id: seeded.sourceId },
            }),
          );
          assert.equal(thoughtRead.permanent?.id, thoughtComment.id);
          assert.equal(thoughtRead.permanent?.body_md, 'постоянный комментарий мысли');

          const rows = listComments(base, 'link', seeded.linkId);
          const permanent = rows.filter((row) => row.kind === 'permanent');
          const chronological = rows.filter((row) => row.kind === 'chronological');
          assert.equal(permanent.length, 1);
          assert.equal(permanent[0]!.id, written.comment_id);
          assert.equal(permanent[0]!.body_md, 'постоянный комментарий ребра');
          assert.equal(chronological.length, 1);
          assert.equal(chronological[0]!.id, chronoId);
          assert.equal(chronological[0]!.body_md, 'хроно-запись ребра');
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('инструкция etn.guide: новое действие названо, «снятый инструмент» о нём не печатается', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const topic = await agent.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'links.comment' },
          });
          assert.equal(topic.isError, undefined, toolText(topic));
          const text = toolText(topic);
          assert.match(text, /PERMANENT comment of ONE edge by `link_id`/);
          assert.match(text, /`body_md` \(required\)/);
          assert.match(text, /`etn.comments.get \{ comment_id \}`/);
          // Действие никогда не было отдельным инструментом — строка о снятии
          // утверждала бы несуществующее прошлое (ревизия 14.12.2026).
          assert.equal(text.includes('Removed from the permanent set'), false);

          // То же для `links.invert`; у настоящего поглощённого действия строка
          // остаётся — правило не «мёртвое».
          const invert = await agent.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'links.invert' },
          });
          assert.equal(toolText(invert).includes('Removed from the permanent set'), false);
          const absorbed = await agent.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'locks.list' },
          });
          assert.match(toolText(absorbed), /Removed from the permanent set: `etn\.locks\.list`/);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('один write-бюджет на вызов', async () => {
      const ctx = await buildMcpContext();
      try {
        const seeded = seedBaseLink(ctx, 'Бюджет');
        // Ключ с лимитом 1 запись/минуту: успешный вызов тратит ровно один слот.
        const gen = generateApiKey();
        ctx.sys.createApiKey({
          id: randomUUID(),
          userId: ctx.adminId,
          label: 'links-comment-budget',
          keyHash: hashApiKey(gen.key),
          keyPrefix: gen.keyPrefix,
          maxWritesPerMinute: 1,
        });
        const agent = await connectMcpClient(ctx, gen.key);
        try {
          const first = await writeComment(agent.client, ctx, seeded.linkId, 'первый вызов');
          assert.equal(first.action, 'created');

          const second = await callOp(agent.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            body_md: 'второй вызов',
          });
          assert.equal(second.isError, true);
          assert.match(toolText(second), /RATE_LIMITED|write limit/);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
