/**
 * MCP-действие `etn.ops { action: "links.invert" }` (задача 5b960023,
 * требование 67259981, ревизия 14.12.2026).
 *
 * Инверсия ребра — обмен концов `source_id`/`target_id` без удаления и
 * пересоздания связи: агент исправляет роль мысли, заполнившей свойство-связь
 * не с той стороны. Действие принимает ОДНО ребро (`link_id`) или пакет
 * (`link_ids`, до 200) и возвращает фактический id каждого ребра: в основе он
 * совпадает с запрошенным (строки обновляются на месте), в рабочем слое —
 * НОВЫЙ (S14: надгробие + вставка, требование 1f1200a1), а зависимости
 * переезжают за ним (b2eefbfb).
 *
 * Покрыто:
 *   * основа — id не меняется, концы местами, события `link.updated`,
 *     журнал по строке, один аудит и write-бюджет на вызов, эхо слоя;
 *   * слой — новый id (`version: 1`), комментарий/вложение/значение переехали,
 *     старый id мёртв, события `link.deleted` + `link.created`;
 *   * 409 живой тени старого ребра в дочернем слое — ничего не меняется;
 *   * `DUPLICATE` с `details.existing_link_id` на занятой результирующей тройке;
 *   * атомарность пакета: ошибка любого элемента откатывает весь пакет;
 *   * контракт: XOR адресов, `expected_version` только с одиночным id, дубли и
 *     потолок `link_ids`, `VERSION_CONFLICT`, `details.link_id` у ошибок элемента.
 *
 * Пропускается, если нативный биндинг `better-sqlite3` недоступен.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, type Layer } from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import { createAttachment } from '../src/domain/attachment-service.js';
import { createComment, getPermanentComment } from '../src/domain/comment-service.js';
import { createLink, getLink, updateLink } from '../src/domain/link-service.js';
import { createNetworkProperty } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
  type McpTestContext,
} from './mcp-helpers.js';
import { assertEventVersionsAscending } from './event-order-helpers.js';

/** Актор прямых доменных вызовов (как в links-delete.test.ts). */
const USER = 'test-user';

/** Элемент ответа `links.invert`. */
interface InvertItem {
  link_id: string;
  new_link_id: string;
  source_id: string;
  target_id: string;
  version: number;
  action: 'repointed';
}

/** Тело успешного ответа: `items[]` + эхо слоя + request_id. */
interface InvertResponse {
  items: InvertItem[];
  request_id: string;
  layer: { id: string; title: string };
}

/** Номер последнего события сети — точка отсчёта для выборки новых. */
function eventCursor(ctx: McpTestContext): number {
  return ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;
}

/** `link.*`-события, появившиеся после точки отсчёта. */
function linkEventsAfter(
  ctx: McpTestContext,
  cursor: number,
): Array<{ type: string; data: unknown }> {
  return ctx.sys
    .readEventsAfter(ctx.networkId, cursor, 100)
    .filter((event) => event.type.startsWith('link.'))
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

/** Детали ошибки из канонического текста `ETN error [CODE]: … Details: {…}`. */
function errorDetails(text: string): Record<string, unknown> {
  const marker = text.indexOf('Details: ');
  assert.notEqual(marker, -1, `в ошибке нет Details: ${text}`);
  return JSON.parse(text.slice(marker + 'Details: '.length)) as Record<string, unknown>;
}

/** Пара мыслей и безтиповое ребро между ними в основе. */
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

/** Создать слой через `etn.ops` и выбрать его сессией ключа. */
async function createAndSelectLayer(
  ctx: McpTestContext,
  client: Awaited<ReturnType<typeof connectMcpClient>>['client'],
  title: string,
  parentId?: string,
): Promise<Layer> {
  const layer = toolJson<Layer>(
    await callOp(client, 'layers.create', {
      network_id: ctx.networkId,
      title,
      ...(parentId === undefined ? {} : { parent_id: parentId }),
    }),
  );
  const selected = await client.callTool({
    name: 'etn.layers.select',
    arguments: { network_id: ctx.networkId, layer_id: layer.id },
  });
  assert.equal(selected.isError, undefined, toolText(selected));
  return layer;
}

describe(
  'MCP links.invert: инверсия ребра и пакета (5b960023)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('основа: id не меняется, концы местами, события/журнал/аудит/эхо слоя', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Основа');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const comment = createComment(
            base,
            'link',
            seeded.linkId,
            { kind: 'permanent', body_md: 'зачем эта связь' },
            USER,
          );
          const versionBefore = getLink(base, seeded.linkId)!.version;

          const cursor = eventCursor(ctx);
          const res = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
          });
          assert.equal(res.isError, undefined, toolText(res));
          const out = toolJson<InvertResponse>(res);

          // Ответ: фактический id — тот же, концы ПОСЛЕ операции.
          assert.equal(out.items.length, 1);
          const item = out.items[0]!;
          assert.equal(item.link_id, seeded.linkId);
          assert.equal(item.new_link_id, seeded.linkId, 'в основе id не меняется');
          assert.equal(item.source_id, seeded.targetId);
          assert.equal(item.target_id, seeded.sourceId);
          assert.equal(item.version, versionBefore + 1);
          assert.equal(item.action, 'repointed');
          // Эхо слоя — обязательное для записи (§7.1).
          assert.equal(out.layer.id, BASE_LAYER_ID);
          assert.equal(typeof out.request_id, 'string');

          // Ребро в основе: концы обменяны, id и комментарий на месте.
          const inverted = getLink(base, seeded.linkId)!;
          assert.equal(inverted.source_id, seeded.targetId);
          assert.equal(inverted.target_id, seeded.sourceId);
          assert.equal(getPermanentComment(base, 'link', seeded.linkId)?.id, comment.id);
          // Живой дубль не появился: строка одна.
          assert.equal(
            (base
              .prepare('SELECT COUNT(*) AS c FROM links WHERE id = ?')
              .get(seeded.linkId) as { c: number }).c,
            1,
          );

          // Событие — `link.updated` (в основе идентичность не меняется).
          const events = linkEventsAfter(ctx, cursor);
          assert.deepEqual(
            events.map((event) => event.type),
            ['link.updated'],
          );
          const updated = events[0]!.data as {
            id: string;
            changes: { source_id: string; target_id: string };
            version: number;
          };
          assert.equal(updated.id, seeded.linkId);
          assert.equal(updated.changes.source_id, seeded.targetId);
          assert.equal(updated.changes.target_id, seeded.sourceId);

          // Журнал — строка на ребро; аудит — ровно одна на ВЫЗОВ.
          const activity = base
            .prepare(
              `SELECT action, entity_id, layer_id FROM activity_log
                WHERE entity_type = 'link' AND entity_id = ?
                ORDER BY occurred_at_ms DESC LIMIT 1`,
            )
            .get(seeded.linkId) as
            | { action: string; entity_id: string; layer_id: string | null }
            | undefined;
          assert.equal(activity?.action, 'updated');
          assert.equal(activity?.layer_id, BASE_LAYER_ID);
          assert.equal(auditCount(ctx, 'etn.links.invert'), 1);
          const audit = ctx.rawDb
            .prepare(
              `SELECT target_type, target_id, details FROM audit_log
                WHERE action = ? AND network_id = ? ORDER BY ts DESC LIMIT 1`,
            )
            .get('etn.links.invert', ctx.networkId) as {
            target_type: string;
            target_id: string;
            details: string;
          };
          assert.equal(audit.target_type, 'link');
          assert.equal(audit.target_id, seeded.linkId);
          assert.deepEqual(JSON.parse(audit.details), { link_ids: [seeded.linkId] });

          // Повторная инверсия возвращает исходное направление (id тот же).
          const back = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
          });
          assert.equal(back.isError, undefined, toolText(back));
          const backItem = toolJson<InvertResponse>(back).items[0]!;
          assert.equal(backItem.new_link_id, seeded.linkId);
          assert.equal(backItem.source_id, seeded.sourceId);
          assert.equal(backItem.target_id, seeded.targetId);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('слой: новый id, зависимости переехали, старый id мёртв, события delete+create', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Слой');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const comment = createComment(
            base,
            'link',
            seeded.linkId,
            { kind: 'permanent', body_md: 'зачем' },
            USER,
          );
          const attachment = createAttachment(
            base,
            'link',
            seeded.linkId,
            { kind: 'url', url: 'https://example.test/invert' },
            USER,
          );
          const note = createNetworkProperty(base, { name: 'note', value_type: 'text' }, USER);
          base
            .prepare(
              `INSERT INTO property_values (id, layer_id, owner_type, owner_id, property_id, value_text, updated_at)
               VALUES ('pv-invert-note', ?, 'link', ?, ?, 'значение', ?)`,
            )
            .run(BASE_LAYER_ID, seeded.linkId, note.id, new Date().toISOString());

          const layer = await createAndSelectLayer(ctx, agent.client, 'Слой инверсии');
          const layerDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);

          const cursor = eventCursor(ctx);
          const res = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
          });
          assert.equal(res.isError, undefined, toolText(res));
          const out = toolJson<InvertResponse>(res);
          const item = out.items[0]!;

          // В слое — НОВЫЙ id и version 1; старый id мёртв.
          assert.notEqual(item.new_link_id, seeded.linkId);
          assert.equal(item.version, 1);
          assert.equal(item.source_id, seeded.targetId);
          assert.equal(item.target_id, seeded.sourceId);
          assert.equal(getLink(layerDb, seeded.linkId), null);
          const newLink = getLink(layerDb, item.new_link_id);
          assert.notEqual(newLink, null);
          assert.equal(newLink!.source_id, seeded.targetId);
          assert.equal(newLink!.target_id, seeded.sourceId);

          // Зависимости переехали: тот же комментарий, вложение и значение.
          assert.equal(getPermanentComment(layerDb, 'link', item.new_link_id)?.id, comment.id);
          assert.equal(getPermanentComment(layerDb, 'link', seeded.linkId), null);
          assert.equal(
            (layerDb
              .prepare(
                `SELECT COUNT(*) AS c FROM attachment_owners_v
                  WHERE owner_type = 'link' AND owner_id = ? AND attachment_id = ?`,
              )
              .get(item.new_link_id, attachment.id) as { c: number }).c,
            1,
          );
          assert.equal(
            (layerDb
              .prepare(
                `SELECT COUNT(*) AS c FROM property_values_v
                  WHERE owner_type = 'link' AND owner_id = ? AND property_id = ?`,
              )
              .get(item.new_link_id, note.id) as { c: number }).c,
            1,
          );

          // События — delete старого + create нового (идентичность сменилась).
          const events = linkEventsAfter(ctx, cursor);
          assert.deepEqual(
            events.map((event) => event.type),
            ['link.deleted', 'link.created'],
          );
          assert.equal((events[0]!.data as { id: string }).id, seeded.linkId);
          assert.equal(
            (events[1]!.data as { link: { id: string } }).link.id,
            item.new_link_id,
          );
          assert.equal(auditCount(ctx, 'etn.links.invert'), 1);

          // Основа не тронута: ребро, комментарий и владение — на старом id.
          assert.equal(getLink(base, seeded.linkId)!.source_id, seeded.sourceId);
          assert.equal(getPermanentComment(base, 'link', seeded.linkId)?.id, comment.id);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('409: живая тень старого ребра в дочернем слое — ничего не меняется', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Тень');
          const parent = await createAndSelectLayer(ctx, agent.client, 'Родитель');
          const child = await createAndSelectLayer(ctx, agent.client, 'Ребёнок', parent.id);

          // Живая тень в ребёнке: правка ребра основы из дочернего слоя.
          const childDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, child.id);
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          updateLink(childDb, seeded.linkId, { color: '#123456' }, undefined, USER);
          assert.notEqual(getLink(childDb, seeded.linkId), null);

          await agent.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: parent.id },
          });

          await agent.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: parent.id },
          });

          const cursor = eventCursor(ctx);
          const auditBefore = auditCount(ctx, 'etn.links.invert');
          const res = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
          });
          assert.equal(res.isError, true, 'инверсия обязана быть отвергнута');
          const text = toolText(res);
          assert.match(text, /ETN error \[VALIDATION_ERROR\]/);
          const details = errorDetails(text);
          assert.equal(details.status, 409);
          assert.equal(details.link_id, seeded.linkId);
          assert.deepEqual(
            (details.holding_layers as Array<{ id: string }>).map((entry) => entry.id),
            [child.id],
          );

          // Ничего не изменилось: концы основы, ни строки в родителе, ни
          // событий, ни новой строки аудита.
          assert.equal(getLink(base, seeded.linkId)!.source_id, seeded.sourceId);
          assert.equal(getLink(base, seeded.linkId)!.target_id, seeded.targetId);
          const parentDb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, parent.id);
          assert.equal(
            (parentDb
              .prepare('SELECT COUNT(*) AS c FROM links WHERE layer_id = ?')
              .get(parent.id) as { c: number }).c,
            0,
          );
          assert.deepEqual(linkEventsAfter(ctx, cursor), []);
          assert.equal(auditCount(ctx, 'etn.links.invert'), auditBefore);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('DUPLICATE: занятая результирующая тройка — 409 с existing_link_id', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const first = seedBaseLink(ctx, 'Дубль');
          const twin = seedBaseLink(ctx, 'Дубль-встречное', {
            sourceId: first.targetId,
            targetId: first.sourceId,
          });
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);

          const cursor = eventCursor(ctx);
          const res = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: first.linkId,
          });
          assert.equal(res.isError, true);
          const text = toolText(res);
          assert.match(text, /ETN error \[DUPLICATE\]/);
          const details = errorDetails(text);
          assert.equal(details.link_id, first.linkId);
          assert.equal(details.existing_link_id, twin.linkId);

          // Состояние не изменилось, событий нет.
          assert.equal(getLink(base, first.linkId)!.source_id, first.sourceId);
          assert.deepEqual(linkEventsAfter(ctx, cursor), []);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('атомарность пакета: ошибка любого элемента откатывает весь пакет', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const first = seedBaseLink(ctx, 'Пакет-1');
          const second = seedBaseLink(ctx, 'Пакет-2');
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);

          const cursor = eventCursor(ctx);
          const res = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: [first.linkId, randomUUID()],
          });
          assert.equal(res.isError, true);
          const text = toolText(res);
          assert.match(text, /ETN error \[NOT_FOUND\]/);
          const details = errorDetails(text);
          assert.equal(details.entity, 'link');
          assert.equal(typeof details.link_id, 'string');

          // Первый элемент не применён: концы прежние, событий и аудита нет.
          assert.equal(getLink(base, first.linkId)!.source_id, first.sourceId);
          assert.deepEqual(linkEventsAfter(ctx, cursor), []);
          assert.equal(auditCount(ctx, 'etn.links.invert'), 0);

          // Успешный пакет: оба элемента обработаны, `items` — в порядке запроса.
          const ok = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: [first.linkId, second.linkId],
          });
          assert.equal(ok.isError, undefined, toolText(ok));
          assertEventVersionsAscending(
            linkEventsAfter(ctx, cursor),
            'etn.ops links.invert (два шага)',
          );
          const out = toolJson<InvertResponse>(ok);
          assert.deepEqual(
            out.items.map((item) => item.link_id),
            [first.linkId, second.linkId],
          );
          assert.equal(getLink(base, first.linkId)!.source_id, first.targetId);
          assert.equal(getLink(base, second.linkId)!.source_id, second.targetId);
          assert.equal(auditCount(ctx, 'etn.links.invert'), 1, 'один аудит на вызов');
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('контракт: XOR, expected_version только с одиночным id, дубли, потолок', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const seeded = seedBaseLink(ctx, 'Контракт');

          const neither = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
          });
          assert.equal(neither.isError, true);
          assert.match(toolText(neither), /exactly one of link_id or link_ids/);

          const both = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            link_ids: [seeded.linkId],
          });
          assert.equal(both.isError, true);
          assert.match(toolText(both), /exactly one of link_id or link_ids/);

          const versionWithList = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: [seeded.linkId],
            expected_version: 1,
          });
          assert.equal(versionWithList.isError, true);
          assert.match(toolText(versionWithList), /expected_version is allowed only/);

          const duplicates = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: [seeded.linkId, seeded.linkId],
          });
          assert.equal(duplicates.isError, true);
          assert.deepEqual(errorDetails(toolText(duplicates)).duplicate_ids, [seeded.linkId]);

          const empty = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: [],
          });
          assert.equal(empty.isError, true, 'пустой список — 422 контракта');

          const overCap = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_ids: Array.from({ length: 201 }, () => randomUUID()),
          });
          assert.equal(overCap.isError, true, 'потолок пакета — 200');

          // VERSION_CONFLICT: ожидаемая версия не совпала — состояние цело.
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const wrong = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            expected_version: 99,
          });
          assert.equal(wrong.isError, true);
          const conflictText = toolText(wrong);
          assert.match(conflictText, /ETN error \[VERSION_CONFLICT\]/);
          assert.equal(errorDetails(conflictText).link_id, seeded.linkId);
          assert.equal(getLink(base, seeded.linkId)!.source_id, seeded.sourceId);

          // Верная версия — работает.
          const correct = await callOp(agent.client, 'links.invert', {
            network_id: ctx.networkId,
            link_id: seeded.linkId,
            expected_version: 1,
          });
          assert.equal(correct.isError, undefined, toolText(correct));
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
