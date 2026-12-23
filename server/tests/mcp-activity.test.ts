/**
 * MCP-мутации пишут журнал активности (ошибка 0ff98632, требование b0c7a57c
 * «activity_log — состав записи»).
 *
 * Representative-набор по классам мутирующих MCP-инструментов:
 *   * мысли — create/update/set_active/trash/delete (снимки + layer_id);
 *   * upsert_bundle — create/update бандла: строка на каждую часть;
 *   * комментарии — upsert (create/update)/update/delete;
 *   * связи — create/trash/delete + вложения add/copy;
 *   * properties.set — single и bulk: обновление сущности-владельца;
 *   * слои — create/update/delete пишут, select НЕ пишет, merge опирается
 *     на авто-свёртку журнала (паритет с REST-роутами слоёв);
 *   * trash.purge — deleted-строки со снимками до удаления;
 *   * захваты edit.* (locks.acquire/release) журнал НЕ пишут.
 *
 * Читаем `activity_log` напрямую из data.db — журнал не ветвится и живёт
 * в одной глобальной таблице на сеть, так что базового соединения хватает.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, type AnyRealtimeEvent } from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import { getAttachment, listAttachments } from '../src/domain/attachment-service.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { createThought, getThought } from '../src/domain/thought-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createTypeProperty } from '../src/domain/property-service.js';
import {
  callOp,
  buildMcpContext,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  createSecondNetwork,
  nativeAvailable,
  setPropertiesViaWrite,
  toolJson,
  toolText,
  type McpTestContext,
} from './mcp-helpers.js';

/** Actor-строка для прямых доменных вызовов (как в mcp-tools.test.ts). */
const USER = 'test-user';

/** Крошечный PNG (1×1) — файловое вложение без сетевого обогащения. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

interface ActivityDbRow {
  action: string;
  entity_type: string;
  entity_id: string;
  entity_title: string;
  layer_id: string | null;
  user_id: string;
}

/**
 * Все строки журнала сети в порядке ВСТАВКИ (свежие контексты стартуют с
 * пустым журналом).
 *
 * Почему rowid, а не `occurred_at_ms`: монотонные метки `baseMs + i` обёртка
 * записи выдаёт только строкам ОДНОГО исхода. Строки разных исходов получают
 * `Date.now()` каждый в своём вызове, и порядок записей, попавших в одну
 * миллисекунду, спецификация `/activity` не определяет (сортировка ленты —
 * `occurred_at_ms DESC`, при равенстве — `id`). Проверка «по часам» давала
 * редкий флейк: в CI-прогоне 93 созданная строка комментария (`baseMs + 1`,
 * второй элемент батча) оказалась позже `updated` (`baseMs`), и порядок
 * инвертировался (ошибка 87eabd31). Журнал append-only, поэтому порядок
 * вставки (`rowid`) — детерминированный и достаточный признак: тест
 * проверяет, что журнал записал действия в порядке их выполнения.
 */
function allActivity(ctx: McpTestContext): ActivityDbRow[] {
  return openNetworkDb(ctx.dataDir, ctx.networkId)
    .prepare(
      'SELECT action, entity_type, entity_id, entity_title, layer_id, user_id ' +
        'FROM activity_log ORDER BY rowid ASC',
    )
    .all() as ActivityDbRow[];
}

/** Строки журнала по конкретной сущности. */
function rowsOf(ctx: McpTestContext, entityType: string, entityId: string): ActivityDbRow[] {
  return allActivity(ctx).filter((r) => r.entity_type === entityType && r.entity_id === entityId);
}

/** Seed типа мысли с одним текстовым свойством (как в mcp-tools.test.ts). */
function seedTypeWithTextProperty(ctx: McpTestContext, typeName: string, key: string): string {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const typeId = createThoughtType(ndb, { name: typeName }, ctx.adminId).id;
  createTypeProperty(ndb, 'thought_type', typeId, { key, value_type: 'text' }, USER);
  return typeId;
}

describe(
  'MCP-мутации пишут журнал активности (0ff98632, b0c7a57c)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {    it('мысли: create/update/set_active/trash/delete пишут журнал со снимками и layer_id', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Журнальная мысль',
          });
          const thoughtId = created.id;

          // Правка через батч (веха 9: `etn.thoughts.update` удалён) —
          // `on_duplicate: 'update'` находит мысль по названию и правит её.
          const updated = await callWrite(handle.client, ctx.networkId, [
            {
              ref: 'u',
              thought: { title: 'Журнальная мысль', active: false },
              on_duplicate: 'update',
            },
          ]);
          assert.equal(updated.items[0]!.thought_action, 'updated');

          const trashed = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: true,
          });
          assert.equal(trashed.isError, undefined, toolText(trashed));

          const restored = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: false,
          });
          assert.equal(restored.isError, undefined, toolText(restored));

          const deleted = await callOp(handle.client, 'thoughts.delete', {
              network_id: ctx.networkId,
              thought_id: thoughtId,
            }, true);
          assert.equal(deleted.isError, undefined, toolText(deleted));

          const rows = rowsOf(ctx, 'thought', thoughtId);
          assert.deepEqual(
            rows.map((r) => r.action),
            ['created', 'updated', 'trashed', 'restored', 'deleted'],
          );
          // Снимок удаления хранит последнее живое имя.
          const deletedRow = rows.find((r) => r.action === 'deleted');
          assert.ok(deletedRow !== undefined);
          assert.match(deletedRow.entity_title, /Журнальная мысль/);
          // Автор — исполнитель операции; слой — текущий слой сессии ключа
          // (свежая сессия сидит на базе).
          for (const row of rows) {
            assert.equal(row.user_id, ctx.adminId);
            assert.equal(row.layer_id, BASE_LAYER_ID);
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('upsert_bundle create/update: журнал получает строку на каждую часть бандла', async () => {
      const ctx = await buildMcpContext();
      try {
        const typeId = seedTypeWithTextProperty(ctx, 'Книга-bundle', 'статус');

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const bundleItem = (title: string): Record<string, unknown> => ({
            ref: 'b',
            thought: { title, type_id: typeId },
            comment: { body_md: `Комментарий к ${title}.` },
            properties: { Родители: ctx.homeId },
            attachments: [{ kind: 'url', url: 'https://example.com/dune' }],
          });

          const created = await callWrite(handle.client, ctx.networkId, [
            { ...bundleItem('Дюна'), properties: { Родители: ctx.homeId, статус: 'прочитано' } },
          ]);
          const result = created.items[0]!;
          assert.equal(result.thought_action, 'created');

          // Создание бандла через батч: мысль + комментарий + связь +
          // вложение — по строке на каждую сущность. Значения свойств при
          // СОЗДАНИИ отдельной строки владельца не добавляют: создание мысли
          // этой строкой уже покрыто (у правки существующей — добавляют,
          // 0.17.2, ошибка e5d44812).
          const thoughtRows = rowsOf(ctx, 'thought', result.id);
          assert.deepEqual(
            thoughtRows.map((r) => r.action),
            ['created'],
            'создание мысли одной строкой',
          );
          assert.ok(result.comment !== undefined);
          const commentRows = rowsOf(ctx, 'comment', result.comment.id);
          assert.deepEqual(commentRows.map((r) => r.action), ['created']);
          const linkId = result.properties?.['Родители']?.added?.[0]?.link_id;
          assert.ok(linkId !== undefined);
          assert.deepEqual(
            rowsOf(ctx, 'link', linkId).map((r) => r.action),
            ['created'],
          );
          const attachmentId = result.attachments?.[0]?.id;
          assert.ok(attachmentId !== undefined);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // Обновление того же бандла: thought.updated + comment.updated.
          // Тип указывается явно — гейт дублей (задача bf9f46bd) блокирует
          // только точный матч ТОГО ЖЕ типа; без `type_id` новая мысль
          // считалась бы другого типа и создалась бы заново.
          const updated = await callWrite(handle.client, ctx.networkId, [
            {
              ref: 'u',
              thought: { title: 'Дюна', type_id: typeId },
              on_duplicate: 'update',
              comment: { body_md: 'Комментарий к Дюне. Обновлён.' },
            },
          ]);
          const updateResult = updated.items[0]!;
          assert.equal(updateResult.thought_action, 'updated');

          assert.deepEqual(
            rowsOf(ctx, 'thought', updateResult.id).map((r) => r.action),
            ['created', 'updated'],
          );
          assert.ok(updateResult.comment !== undefined);
          assert.deepEqual(
            rowsOf(ctx, 'comment', updateResult.comment.id).map((r) => r.action),
            ['created', 'updated'],
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('комментарии: upsert (create/update)/update/delete пишут журнал', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Создание мысли с постоянным комментарием одним батчем
          // (веха 9: `etn.comments.upsert` удалён) — журнал получает
          // created-строки и для мысли, и для комментария.
          const created = await callWrite(handle.client, ctx.networkId, [
            {
              ref: 'c',
              thought: { title: 'Хозяин комментария' },
              comment: { body_md: 'Второе тело комментария.' },
            },
          ]);
          const commentId = created.items[0]!.comment!.id;

          // Прямой comments.update.
          const updated = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { title: 'Заголовок' },
            },
          });
          assert.equal(updated.isError, undefined, toolText(updated));

          // comments.delete — снимок тела сохраняется.
          const deleted = await callOp(handle.client, 'comments.delete', { network_id: ctx.networkId, comment_id: commentId }, true);
          assert.equal(deleted.isError, undefined, toolText(deleted));

          const rows = rowsOf(ctx, 'comment', commentId);
          assert.deepEqual(
            rows.map((r) => r.action),
            ['created', 'updated', 'deleted'],
          );
          const deletedRow = rows.find((r) => r.action === 'deleted');
          assert.ok(deletedRow !== undefined);
          assert.match(deletedRow.entity_title, /Второе тело комментария/);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('связи и вложения: create/trash/delete + attachments.add/copy пишут журнал', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const mkThought = async (title: string): Promise<string> =>
            (await createThoughtViaWrite(handle.client, ctx.networkId, { title })).id;
          const sourceId = await mkThought('Источник связи');
          const targetId = await mkThought('Цель связи');
          const copyTargetId = await mkThought('Получатель вложения');

          // 0.8.1: связь создаётся через свойство-связь (структурные «Потомки»).
          const linkRes = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: sourceId,
              key: 'Потомки',
              value: targetId,
            },
          });
          assert.equal(linkRes.isError, undefined, toolText(linkRes));
          const linkId = toolJson<{ link_id: string }>(linkRes).link_id;

          const removed = await callOp(handle.client, 'properties.remove', {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: sourceId,
              key: 'Потомки',
              value: targetId,
            });
          assert.equal(removed.isError, undefined, toolText(removed));

          // 0.14.1: удаление цели в основе физическое (ADR a967d865) — журнал
          // получает `created` и `deleted` со снимком до удаления.
          assert.deepEqual(
            rowsOf(ctx, 'link', linkId).map((r) => r.action),
            ['created', 'deleted'],
          );

          // Восстановление из корзины (links.restore) — отдельное ребро:
          // корзину создаём явной командой корзины, минуя умное удаление.
          const secondRes = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: sourceId,
              key: 'Потомки',
              value: targetId,
            },
          });
          assert.equal(secondRes.isError, undefined, toolText(secondRes));
          const secondLinkId = toolJson<{ link_id: string }>(secondRes).link_id;
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          updateLink(ndb, secondLinkId, { marked_for_deletion: true }, undefined, ctx.adminId);
          const restored = await callOp(handle.client, 'links.restore', {
            network_id: ctx.networkId,
            link_id: secondLinkId,
          });
          assert.equal(restored.isError, undefined, toolText(restored));
          assert.deepEqual(
            rowsOf(ctx, 'link', secondLinkId).map((r) => r.action),
            ['created', 'restored'],
          );

          const attRes = await callOp(handle.client, 'attachments.add', {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: sourceId,
              kind: 'url',
              url: 'https://example.com/doc',
              title: 'Документация',
            });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attachmentId = toolJson<{ id: string }>(attRes).id;

          const copyRes = await callOp(handle.client, 'attachments.copy', {
              network_id: ctx.networkId,
              attachment_id: attachmentId,
              target_owner_type: 'thought',
              target_owner_ids: [copyTargetId],
            });
          assert.equal(copyRes.isError, undefined, toolText(copyRes));
          // Муль-владение: копия не создаёт новых строк — результат пуст,
          // владельцем той же строки стал целевой объект (задача 7678876a).
          assert.deepEqual(toolJson<unknown[]>(copyRes), []);

          // Снимок связи — концы в формате REST (`link <id> → <id>`).
          for (const row of [
            ...rowsOf(ctx, 'link', linkId),
            ...rowsOf(ctx, 'link', secondLinkId),
          ]) {
            assert.match(row.entity_title, new RegExp(`link ${sourceId} → ${targetId}`));
          }

          // Копирование с новым владельцем — изменение вложения: после
          // `created` идёт `updated` (51a1f579).
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created', 'updated'],
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('вложения: attachments.copy/removeOwner — успех пишет, отказ и отсутствие изменений не пишут (51a1f579)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const mkThought = async (title: string): Promise<string> =>
            (await createThoughtViaWrite(handle.client, ctx.networkId, { title })).id;
          const ownerA = await mkThought('Владелец A');
          const ownerB = await mkThought('Владелец B');
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: ownerA,
            kind: 'url',
            url: 'https://example.com/removable',
            title: 'Удаляемое',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attachmentId = toolJson<{ id: string }>(attRes).id;
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // Отказ copy (нет вложения) — записи нет.
          const badCopy = await callOp(handle.client, 'attachments.copy', {
            network_id: ctx.networkId,
            attachment_id: randomUUID(),
            target_owner_type: 'thought',
            target_owner_ids: [ownerB],
          });
          assert.equal(badCopy.isError, true);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // Отказ removeOwner (нет владения) — записи нет.
          const badRemove = await callOp(
            handle.client,
            'attachments.removeOwner',
            {
              network_id: ctx.networkId,
              attachment_id: attachmentId,
              owner_type: 'thought',
              owner_id: ownerB,
            },
            true,
          );
          assert.equal(badRemove.isError, true);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // copy новому владельцу — одна строка updated.
          const copy = await callOp(handle.client, 'attachments.copy', {
            network_id: ctx.networkId,
            attachment_id: attachmentId,
            target_owner_type: 'thought',
            target_owner_ids: [ownerB],
          });
          assert.equal(copy.isError, undefined, toolText(copy));
          let rows = rowsOf(ctx, 'attachment', attachmentId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'updated']);
          assert.equal(rows[1]!.entity_title, 'attachment "Удаляемое"');
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.layer_id, BASE_LAYER_ID);

          // Повторный copy тому же владельцу — изменений нет, записи нет.
          const copyAgain = await callOp(handle.client, 'attachments.copy', {
            network_id: ctx.networkId,
            attachment_id: attachmentId,
            target_owner_type: 'thought',
            target_owner_ids: [ownerB],
          });
          assert.equal(copyAgain.isError, undefined, toolText(copyAgain));
          assert.deepEqual(toolJson<unknown[]>(copyAgain), []);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created', 'updated'],
          );

          // Снятие B (не последний владелец) — updated.
          const removeB = await callOp(
            handle.client,
            'attachments.removeOwner',
            {
              network_id: ctx.networkId,
              attachment_id: attachmentId,
              owner_type: 'thought',
              owner_id: ownerB,
            },
            true,
          );
          assert.equal(removeB.isError, undefined, toolText(removeB));
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created', 'updated', 'updated'],
          );

          // Снятие A (последний живой владелец) — deleted со снимком до удаления.
          const removeA = await callOp(
            handle.client,
            'attachments.removeOwner',
            {
              network_id: ctx.networkId,
              attachment_id: attachmentId,
              owner_type: 'thought',
              owner_id: ownerA,
            },
            true,
          );
          assert.equal(removeA.isError, undefined, toolText(removeA));
          rows = rowsOf(ctx, 'attachment', attachmentId);
          assert.deepEqual(rows.map((r) => r.action), [
            'created',
            'updated',
            'updated',
            'deleted',
          ]);
          assert.equal(rows[3]!.entity_title, 'attachment "Удаляемое"');
          assert.equal(rows[3]!.layer_id, BASE_LAYER_ID);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('вложения в слое: removeOwner при надгробии пишет deleted и эмитит attachment.deleted (82ca4d12)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const layer = toolJson<{ id: string }>(
            await callOp(handle.client, 'layers.create', {
              network_id: ctx.networkId,
              title: 'Слой MCP removeOwner',
            }),
          );
          const layerId = layer.id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));

          const owner = (
            await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец в слое' })
          ).id;
          const add = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            kind: 'url',
            url: 'https://example.com/layer-remove-owner',
            title: 'Вложение слоя',
          });
          assert.equal(add.isError, undefined, toolText(add));
          const attId = toolJson<{ id: string }>(add).id;
          let rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created']);
          assert.equal(rows[0]!.layer_id, layerId);

          seen.length = 0;
          const remove = await callOp(
            handle.client,
            'attachments.removeOwner',
            {
              network_id: ctx.networkId,
              attachment_id: attId,
              owner_type: 'thought',
              owner_id: owner,
            },
            true,
          );
          assert.equal(remove.isError, undefined, toolText(remove));
          const removed = toolJson<{ removed: boolean; attachment_deleted: boolean }>(remove);
          assert.equal(removed.removed, true);
          assert.equal(removed.attachment_deleted, false);

          rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rows[1]!.layer_id, layerId);
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.entity_title, 'attachment "Вложение слоя"');

          const attEvents = seen.filter((e) => e.type.startsWith('attachment.'));
          assert.deepEqual(
            attEvents.map((e) => e.type),
            ['attachment.owner.removed', 'attachment.deleted'],
          );
          assert.equal(attEvents[1]!.layer_id, layerId);
        } finally {
          await handle.close();
        }
      } finally {
        unsubscribe();
        await closeMcpContext(ctx);
      }
    });

    it('вложения в слое: removeOwner при живом владении другого слоя пишет updated (82ca4d12)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = (
            await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец основы' })
          ).id;
          const add = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            kind: 'url',
            url: 'https://example.com/base-remove-owner',
            title: 'Вложение основы',
          });
          assert.equal(add.isError, undefined, toolText(add));
          const attId = toolJson<{ id: string }>(add).id;
          const layer = toolJson<{ id: string }>(
            await callOp(handle.client, 'layers.create', {
              network_id: ctx.networkId,
              title: 'Слой MCP живого владения',
            }),
          );
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layer.id },
          });
          assert.equal(select.isError, undefined, toolText(select));

          seen.length = 0;
          const remove = await callOp(
            handle.client,
            'attachments.removeOwner',
            {
              network_id: ctx.networkId,
              attachment_id: attId,
              owner_type: 'thought',
              owner_id: owner,
            },
            true,
          );
          assert.equal(remove.isError, undefined, toolText(remove));
          const removed = toolJson<{ removed: boolean; attachment_deleted: boolean }>(remove);
          assert.equal(removed.removed, true);
          assert.equal(removed.attachment_deleted, false);

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'updated']);
          assert.equal(rows[1]!.layer_id, layer.id);
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.entity_title, 'attachment "Вложение основы"');

          const attEvents = seen.filter((e) => e.type.startsWith('attachment.'));
          assert.deepEqual(attEvents.map((e) => e.type), ['attachment.owner.removed']);
          assert.equal(attEvents[0]!.layer_id, layer.id);
        } finally {
          await handle.close();
        }
      } finally {
        unsubscribe();
        await closeMcpContext(ctx);
      }
    });

    it('удаление мысли в слое: каскад пишет attachment/deleted со снимком и layer_id (fb9639ab)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const layer = toolJson<{ id: string }>(
            await callOp(handle.client, 'layers.create', {
              network_id: ctx.networkId,
              title: 'Слой MCP удаления мысли',
            }),
          );
          const layerId = layer.id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));

          const owner = (
            await createThoughtViaWrite(handle.client, ctx.networkId, {
              title: 'Мысль с вложением MCP',
            })
          ).id;
          const add = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            kind: 'url',
            url: 'https://example.com/mcp-cascade',
            title: 'Вложение каскада MCP',
          });
          assert.equal(add.isError, undefined, toolText(add));
          const attId = toolJson<{ id: string }>(add).id;
          let rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created']);
          assert.equal(rows[0]!.layer_id, layerId);

          const deleted = await callOp(
            handle.client,
            'thoughts.delete',
            { network_id: ctx.networkId, thought_id: owner },
            true,
          );
          assert.equal(deleted.isError, undefined, toolText(deleted));

          rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rows[1]!.layer_id, layerId);
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.entity_title, 'attachment "Вложение каскада MCP"');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('удаление мысли в основе: каскад пишет attachment/deleted со снимком (fb9639ab)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = (
            await createThoughtViaWrite(handle.client, ctx.networkId, {
              title: 'Мысль основы MCP',
            })
          ).id;
          const add = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            kind: 'url',
            url: 'https://example.com/mcp-base-cascade',
            title: 'Вложение основы MCP',
          });
          assert.equal(add.isError, undefined, toolText(add));
          const attId = toolJson<{ id: string }>(add).id;
          let rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created']);

          const deleted = await callOp(
            handle.client,
            'thoughts.delete',
            { network_id: ctx.networkId, thought_id: owner },
            true,
          );
          assert.equal(deleted.isError, undefined, toolText(deleted));

          rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rows[1]!.layer_id, BASE_LAYER_ID);
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.entity_title, 'attachment "Вложение основы MCP"');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('вложения: attachments.add на reuse пишет журнал по факту (75db9781)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const ownerA = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец A' })).id;
          const ownerB = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец B' })).id;
          const addTo = (ownerId: string) =>
            callOp(handle.client, 'attachments.add', {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: ownerId,
              kind: 'file',
              mime_type: 'image/png',
              data_base64: PNG_BASE64,
              title: 'Картинка-reuse',
            });

          const first = await addTo(ownerA);
          assert.equal(first.isError, undefined, toolText(first));
          const attachmentId = toolJson<{ id: string }>(first).id;
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // Повтор тому же владельцу: reuse, новых владений 0 — записи нет.
          const again = await addTo(ownerA);
          assert.equal(again.isError, undefined, toolText(again));
          assert.equal(toolJson<{ id: string }>(again).id, attachmentId);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
            'no-op — записи нет',
          );

          // Тот же файл новому владельцу — reuse + новое владение → одна
          // строка updated (не created).
          const toB = await addTo(ownerB);
          assert.equal(toB.isError, undefined, toolText(toB));
          assert.equal(toolJson<{ id: string }>(toB).id, attachmentId);
          const rows = rowsOf(ctx, 'attachment', attachmentId);
          assert.deepEqual(
            rows.map((r) => r.action),
            ['created', 'updated'],
          );
          assert.equal(rows[1]!.entity_title, 'attachment "Картинка-reuse"');
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.layer_id, BASE_LAYER_ID);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('вложения: attachments[] в etn.thoughts.write на reuse пишет журнал по факту (75db9781)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const spec = {
            kind: 'file',
            mime_type: 'image/png',
            data_base64: PNG_BASE64,
            title: 'Картинка-батч',
          };
          const created = await callWrite(handle.client, ctx.networkId, [
            { ref: 'a', thought: { title: 'Хозяин вложения' }, attachments: [spec] },
          ]);
          const thoughtA = created.items[0]!.id;
          const attachmentId = created.items[0]!.attachments?.[0]?.id;
          assert.ok(attachmentId !== undefined);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
          );

          // Повтор тому же владельцу: reuse без нового владения — журнал
          // вложения не растёт.
          const again = await callWrite(handle.client, ctx.networkId, [
            { thought_id: thoughtA, attachments: [spec] },
          ]);
          assert.equal(again.items[0]!.attachments?.[0]?.id, attachmentId);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created'],
            'no-op — записи нет',
          );

          // Тот же файл другой мысли — reuse + новое владение → одна строка updated.
          const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Новый владелец',
          });
          const toB = await callWrite(handle.client, ctx.networkId, [
            { thought_id: target.id, attachments: [spec] },
          ]);
          assert.equal(toB.items[0]!.attachments?.[0]?.id, attachmentId);
          assert.deepEqual(
            rowsOf(ctx, 'attachment', attachmentId).map((r) => r.action),
            ['created', 'updated'],
          );
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('копирование: copy_subtree пишет attachment created для созданных вложений и довложений reuse (497b4bb0)', async () => {
      const src = await buildMcpContext();
      const dst = await createSecondNetwork(src);
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = dst.pubsub.subscribe(dst.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const srcHandle = await connectMcpClient(src, src.adminKey);
      const dstHandle = await connectMcpClient(dst, dst.adminKey);
      try {
        const sourceThought = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Копируемая мысль с вложением',
        });
        const sourceAtt = await callOp(srcHandle.client, 'attachments.add', {
          network_id: src.networkId,
          owner_type: 'thought',
          owner_id: sourceThought.id,
          kind: 'url',
          url: 'https://example.com/copy-subtree',
          title: 'Вложение копии',
        });
        assert.equal(sourceAtt.isError, undefined, toolText(sourceAtt));

        // create_always: вложение создаётся в целевой сети — одна строка created
        // и одно событие attachment.created.
        seen.length = 0;
        const copied = await callOp(dstHandle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [sourceThought.id],
          max_depth: 1,
          include: ['thought', 'attachments'],
          duplicate_policy: 'create_always',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const copiedThoughtId =
          toolJson<{ thought_id_map: Record<string, string> }>(copied).thought_id_map[
            sourceThought.id
          ]!;
        const dstNdb = openNetworkDb(dst.dataDir, dst.networkId);
        const copiedAttachments = listAttachments(dstNdb, 'thought', copiedThoughtId);
        assert.equal(copiedAttachments.length, 1);
        const copiedAtt = copiedAttachments[0]!;

        let attRows = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        assert.equal(attRows.length, 1, 'одна запись на созданное вложение');
        assert.equal(attRows[0]!.action, 'created');
        assert.equal(attRows[0]!.entity_id, copiedAtt.id);
        assert.equal(attRows[0]!.entity_title, 'attachment "Вложение копии"');
        assert.equal(attRows[0]!.user_id, dst.adminId);
        assert.equal(attRows[0]!.layer_id, BASE_LAYER_ID);
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 1);
        assert.equal(createdEvents[0]!.layer_id, BASE_LAYER_ID);
        assert.equal(
          (createdEvents[0]!.data as unknown as { attachment: { id: string } }).attachment.id,
          copiedAtt.id,
        );

        // reuse: у целевой мысли с тем же названием вложения нет — докопирование
        // создаёт вложение и пишет created; повтор (вложение уже совпадает) — без записи.
        const reusedTarget = await createThoughtViaWrite(dstHandle.client, dst.networkId, {
          title: 'Дубль для довложения',
        });
        const sourceReuse = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Дубль для довложения',
        });
        const reuseAtt = await callOp(srcHandle.client, 'attachments.add', {
          network_id: src.networkId,
          owner_type: 'thought',
          owner_id: sourceReuse.id,
          kind: 'url',
          url: 'https://example.com/reuse-fill',
          title: 'Докопированное вложение',
        });
        assert.equal(reuseAtt.isError, undefined, toolText(reuseAtt));
        const reuseArgs = {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [sourceReuse.id],
          max_depth: 1,
          include: ['thought', 'attachments'],
          duplicate_policy: 'reuse',
        };
        const firstReuse = await callOp(dstHandle.client, 'thoughts.copy_subtree', reuseArgs);
        assert.equal(firstReuse.isError, undefined, toolText(firstReuse));
        const firstData = toolJson<{ thoughts_created: number; thoughts_reused: number }>(firstReuse);
        assert.equal(firstData.thoughts_created, 0);
        assert.equal(firstData.thoughts_reused, 1);
        const targetAtts = listAttachments(dstNdb, 'thought', reusedTarget.id);
        assert.equal(targetAtts.length, 1, 'вложение докопировано переиспользованной мысли');
        attRows = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        const reuseRows = attRows.filter((r) => r.entity_id === targetAtts[0]!.id);
        assert.deepEqual(reuseRows.map((r) => r.action), ['created']);
        assert.equal(reuseRows[0]!.entity_title, 'attachment "Докопированное вложение"');
        assert.equal(reuseRows[0]!.user_id, dst.adminId);
        assert.equal(reuseRows[0]!.layer_id, BASE_LAYER_ID);

        const secondReuse = await callOp(dstHandle.client, 'thoughts.copy_subtree', reuseArgs);
        assert.equal(secondReuse.isError, undefined, toolText(secondReuse));
        const afterRepeat = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        assert.equal(afterRepeat.length, attRows.length, 'совпавшее при reuse вложение — без записи');
        assert.equal(listAttachments(dstNdb, 'thought', reusedTarget.id).length, 1);
      } finally {
        unsubscribe();
        await srcHandle.close();
        await dstHandle.close();
        await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
        await closeMcpContext(src);
      }
    });

    it('копирование: copy_subtree внутри сети — хэш-reuse файла не пишет attachment created и событие (497b4bb0)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sourceThought = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Внутрисетевое FILE',
        });
        const add = await callOp(handle.client, 'attachments.add', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: sourceThought.id,
          kind: 'file',
          mime_type: 'text/plain',
          data_base64: Buffer.from('intra-network file copy 497b4bb0').toString('base64'),
          title: 'Внутрисетевое FILE',
        });
        assert.equal(add.isError, undefined, toolText(add));
        const sourceAtt = toolJson<{ id: string; file_path: string }>(add);
        const rowsBefore = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.deepEqual(
          rowsBefore
            .filter((r) => r.entity_id === sourceAtt.id)
            .map((r) => r.action),
          ['created'],
        );

        seen.length = 0;
        const copied = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: ctx.networkId,
          target_network_id: ctx.networkId,
          root_thought_ids: [sourceThought.id],
          max_depth: 1,
          include: ['thought', 'attachments'],
          duplicate_policy: 'create_always',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const copiedThoughtId =
          toolJson<{ thought_id_map: Record<string, string> }>(copied).thought_id_map[
            sourceThought.id
          ]!;
        assert.notEqual(copiedThoughtId, sourceThought.id, 'мысль скопирована');
        const dstNdb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const copiedAttachments = listAttachments(dstNdb, 'thought', copiedThoughtId);
        assert.equal(copiedAttachments.length, 1);
        assert.equal(
          copiedAttachments[0]!.id,
          sourceAtt.id,
          'файл переиспользован по хэшу, новая строка вложения не создана',
        );

        const rowsAfter = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.equal(rowsAfter.length, rowsBefore.length, 'копия не добавила строк журнала вложений');
        assert.deepEqual(
          rowsAfter
            .filter((r) => r.entity_id === sourceAtt.id)
            .map((r) => r.action),
          ['created'],
          'у переиспользованного вложения остаётся только исходная строка created',
        );
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 0, 'хэш-reuse не порождает событие attachment.created');
      } finally {
        unsubscribe();
        await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('копирование: copy_subtree reuse внутри сети — хэш-reuse вложения дубля не пишет attachment created и событие (497b4bb0)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        // Дубль-цель создан РАНЬШЕ источника: dedupe при reuse выберет его,
        // а не сам источник (иначе reuse вырождается в самоссылку).
        const target = createThought(ndb, { title: 'Дубль reuse внутри сети' }, ctx.adminId);
        const source = createThought(ndb, { title: 'Дубль reuse внутри сети' }, ctx.adminId);
        const add = await callOp(handle.client, 'attachments.add', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: source.id,
          kind: 'file',
          mime_type: 'text/plain',
          data_base64: Buffer.from('fillReusedThoughts intra-network hash reuse 497b4bb0').toString('base64'),
          title: 'Файл докопирования дубля',
        });
        assert.equal(add.isError, undefined, toolText(add));
        const sourceAtt = toolJson<{ id: string }>(add);
        const rowsBefore = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.deepEqual(
          rowsBefore.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
        );
        assert.equal(listAttachments(ndb, 'thought', target.id).length, 0, 'у дубля вложений ещё нет');

        seen.length = 0;
        const copied = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: ctx.networkId,
          target_network_id: ctx.networkId,
          root_thought_ids: [source.id],
          max_depth: 1,
          include: ['thought', 'attachments'],
          duplicate_policy: 'reuse',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const data = toolJson<{
          thoughts_created: number;
          thoughts_reused: number;
          thought_id_map: Record<string, string>;
        }>(copied);
        assert.equal(data.thoughts_created, 0);
        assert.equal(data.thoughts_reused, 1);
        assert.equal(data.thought_id_map[source.id], target.id, 'reuse указывает на дубль-цель');

        // Владение добавлено: та же строка вложения (хэш-reuse), файл не дублирован.
        const targetAtts = listAttachments(ndb, 'thought', target.id);
        assert.equal(targetAtts.length, 1, 'вложение докопировано дублю');
        assert.equal(targetAtts[0]!.id, sourceAtt.id, 'строка вложения переиспользована по хэшу');

        // fillReusedThoughts не журналирует хэш-reuse: ни строки, ни события.
        const rowsAfter = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.equal(rowsAfter.length, rowsBefore.length, 'ложная строка attachment created не пишется');
        assert.deepEqual(
          rowsAfter.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
        );
        assert.equal(
          seen.filter((e) => e.type === 'attachment.created').length,
          0,
          'хэш-reuse в fillReusedThoughts не эмитит attachment.created',
        );
      } finally {
        unsubscribe();
        await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('копирование: copy_subtree переносит вложение связи и пишет attachment created (f794aae9)', async () => {
      const src = await buildMcpContext();
      const dst = await createSecondNetwork(src);
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = dst.pubsub.subscribe(dst.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const srcHandle = await connectMcpClient(src, src.adminKey);
      const dstHandle = await connectMcpClient(dst, dst.adminKey);
      try {
        const srcNdb = openNetworkDb(src.dataDir, src.networkId);
        const srcRoot = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Корень со связью',
        });
        const srcChild = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Потомок со связью',
        });
        const link = createLink(
          srcNdb,
          { source_id: srcRoot.id, target_id: srcChild.id },
          src.adminId,
        );
        const linkAtt = await callOp(srcHandle.client, 'attachments.add', {
          network_id: src.networkId,
          owner_type: 'link',
          owner_id: link.id,
          kind: 'url',
          url: 'https://example.com/link-copy',
          title: 'Вложение связи',
        });
        assert.equal(linkAtt.isError, undefined, toolText(linkAtt));

        seen.length = 0;
        const copied = await callOp(dstHandle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [srcRoot.id],
          max_depth: 1,
          include: ['thought', 'links', 'attachments'],
          duplicate_policy: 'create_always',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const data = toolJson<{
          thought_id_map: Record<string, string>;
          link_id_map: Record<string, string>;
        }>(copied);
        assert.notEqual(data.thought_id_map[srcRoot.id], srcRoot.id, 'мысль скопирована');
        const copiedLinkId = data.link_id_map[`${srcRoot.id}:${srcChild.id}:`];
        assert.ok(copiedLinkId !== undefined, 'связь скопирована');
        assert.notEqual(copiedLinkId, link.id, 'связь копии — новая');

        const dstNdb = openNetworkDb(dst.dataDir, dst.networkId);
        const copiedAttachments = listAttachments(dstNdb, 'link', copiedLinkId);
        assert.equal(copiedAttachments.length, 1, 'вложение связи перенесено');
        const copiedAtt = copiedAttachments[0]!;
        assert.equal(copiedAtt.url, 'https://example.com/link-copy');
        assert.equal(copiedAtt.title, 'Вложение связи');

        const attRows = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        assert.equal(attRows.length, 1, 'одна запись журнала на созданное вложение связи');
        assert.equal(attRows[0]!.action, 'created');
        assert.equal(attRows[0]!.entity_id, copiedAtt.id);
        assert.equal(attRows[0]!.entity_title, 'attachment "Вложение связи"');
        assert.equal(attRows[0]!.user_id, dst.adminId);
        assert.equal(attRows[0]!.layer_id, BASE_LAYER_ID);

        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 1, 'событие attachment.created для вложения связи');
        assert.equal(
          (createdEvents[0]!.data as unknown as { attachment: { id: string } }).attachment.id,
          copiedAtt.id,
        );
        assert.equal(createdEvents[0]!.layer_id, BASE_LAYER_ID);
      } finally {
        unsubscribe();
        await srcHandle.close();
        await dstHandle.close();
        await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
        await closeMcpContext(src);
      }
    });

    it('копирование: copy_subtree внутри сети — хэш-reuse файла связи не пишет attachment created и событие (f794aae9)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Внутрисетевое FILE связи — корень',
        });
        const child = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Внутрисетевое FILE связи — потомок',
        });
        const link = createLink(ndb, { source_id: root.id, target_id: child.id }, ctx.adminId);
        const add = await callOp(handle.client, 'attachments.add', {
          network_id: ctx.networkId,
          owner_type: 'link',
          owner_id: link.id,
          kind: 'file',
          mime_type: 'text/plain',
          data_base64: Buffer.from('intra-network link file f794aae9').toString('base64'),
          title: 'Файл связи',
        });
        assert.equal(add.isError, undefined, toolText(add));
        const sourceAtt = toolJson<{ id: string }>(add);
        const rowsBefore = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.deepEqual(
          rowsBefore.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
        );

        seen.length = 0;
        const copied = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: ctx.networkId,
          target_network_id: ctx.networkId,
          root_thought_ids: [root.id],
          max_depth: 1,
          include: ['thought', 'links', 'attachments'],
          duplicate_policy: 'create_always',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const data = toolJson<{
          thought_id_map: Record<string, string>;
          link_id_map: Record<string, string>;
        }>(copied);
        assert.notEqual(data.thought_id_map[root.id], root.id, 'мысль скопирована');
        const copiedLinkId = data.link_id_map[`${root.id}:${child.id}:`];
        assert.ok(copiedLinkId !== undefined, 'связь скопирована');
        assert.notEqual(copiedLinkId, link.id, 'связь копии — новая');

        const copiedAttachments = listAttachments(ndb, 'link', copiedLinkId);
        assert.equal(copiedAttachments.length, 1, 'вложение связи перенесено в копию');
        assert.equal(
          copiedAttachments[0]!.id,
          sourceAtt.id,
          'файл переиспользован по хэшу, новая строка вложения не создана',
        );

        const rowsAfter = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.equal(rowsAfter.length, rowsBefore.length, 'копия не добавила строк журнала вложений');
        assert.deepEqual(
          rowsAfter.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
          'у переиспользованного вложения осталась только исходная строка created',
        );
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 0, 'хэш-reuse не порождает событие attachment.created');
      } finally {
        unsubscribe();
        await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('копирование: copy_subtree reuse докопирует вложение связи и пишет attachment created (f794aae9)', async () => {
      const src = await buildMcpContext();
      const dst = await createSecondNetwork(src);
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = dst.pubsub.subscribe(dst.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const srcHandle = await connectMcpClient(src, src.adminKey);
      const dstHandle = await connectMcpClient(dst, dst.adminKey);
      try {
        const srcNdb = openNetworkDb(src.dataDir, src.networkId);
        const dstNdb = openNetworkDb(dst.dataDir, dst.networkId);
        const srcRoot = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Корень reuse связи',
        });
        const srcChild = await createThoughtViaWrite(srcHandle.client, src.networkId, {
          title: 'Потомок reuse связи',
        });
        const link = createLink(
          srcNdb,
          { source_id: srcRoot.id, target_id: srcChild.id },
          src.adminId,
        );
        const linkAtt = await callOp(srcHandle.client, 'attachments.add', {
          network_id: src.networkId,
          owner_type: 'link',
          owner_id: link.id,
          kind: 'url',
          url: 'https://example.com/link-reuse',
          title: 'Вложение связи reuse',
        });
        assert.equal(linkAtt.isError, undefined, toolText(linkAtt));

        // В целевой сети уже есть корень: он переиспользуется, потомок создаётся,
        // связь создаёт `fillReusedThoughts` (один конец переиспользован).
        await createThoughtViaWrite(dstHandle.client, dst.networkId, {
          title: 'Корень reuse связи',
        });

        seen.length = 0;
        const first = await callOp(dstHandle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [srcRoot.id],
          max_depth: 1,
          include: ['thought', 'links', 'attachments'],
          duplicate_policy: 'reuse',
        });
        assert.equal(first.isError, undefined, toolText(first));
        const firstData = toolJson<{
          thoughts_reused: number;
          thoughts_created: number;
          links_created: number;
          link_id_map: Record<string, string>;
        }>(first);
        assert.equal(firstData.thoughts_reused, 1);
        assert.equal(firstData.thoughts_created, 1);
        assert.equal(firstData.links_created, 1, 'связь докопирована при reuse');
        const copiedLinkId = firstData.link_id_map[`${srcRoot.id}:${srcChild.id}:`];
        assert.ok(copiedLinkId !== undefined, 'связь скопирована');
        const copiedAttachments = listAttachments(dstNdb, 'link', copiedLinkId);
        assert.equal(copiedAttachments.length, 1, 'вложение связи докопировано');
        const copiedAtt = copiedAttachments[0]!;
        assert.equal(copiedAtt.url, 'https://example.com/link-reuse');

        let attRows = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        assert.equal(attRows.length, 1, 'одна запись журнала на созданное вложение связи');
        assert.equal(attRows[0]!.action, 'created');
        assert.equal(attRows[0]!.entity_id, copiedAtt.id);
        assert.equal(attRows[0]!.entity_title, 'attachment "Вложение связи reuse"');
        assert.equal(attRows[0]!.user_id, dst.adminId);
        assert.equal(attRows[0]!.layer_id, BASE_LAYER_ID);
        const createdEvents = seen.filter((e) => e.type === 'attachment.created');
        assert.equal(createdEvents.length, 1);
        assert.equal(
          (createdEvents[0]!.data as unknown as { attachment: { id: string } }).attachment.id,
          copiedAtt.id,
        );

        // Повтор идемпотентен: связь уже есть, вложение совпадает — ни строки, ни события.
        seen.length = 0;
        const second = await callOp(dstHandle.client, 'thoughts.copy_subtree', {
          source_network_id: src.networkId,
          target_network_id: dst.networkId,
          root_thought_ids: [srcRoot.id],
          max_depth: 1,
          include: ['thought', 'links', 'attachments'],
          duplicate_policy: 'reuse',
        });
        assert.equal(second.isError, undefined, toolText(second));
        attRows = allActivity(dst).filter((r) => r.entity_type === 'attachment');
        assert.equal(attRows.length, 1, 'повтор не пишет attachment created');
        assert.equal(
          listAttachments(dstNdb, 'link', copiedLinkId).length,
          1,
          'повтор не дублирует вложение связи',
        );
        assert.equal(
          seen.filter((e) => e.type === 'attachment.created').length,
          0,
          'повтор не эмитит attachment.created',
        );
      } finally {
        unsubscribe();
        await srcHandle.close();
        await dstHandle.close();
        await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
        await closeMcpContext(src);
      }
    });

    it('копирование: copy_subtree reuse внутри сети — хэш-reuse FILE-вложения существующей связи не пишет attachment created и событие (f794aae9)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        // Цель-дубль создана РАНЬШЕ источника: dedupe при reuse выберет её.
        const targetRoot = createThought(ndb, { title: 'Корень reuse связи' }, ctx.adminId);
        const targetChild = createThought(ndb, { title: 'Потомок reuse связи' }, ctx.adminId);
        const targetLink = createLink(
          ndb,
          { source_id: targetRoot.id, target_id: targetChild.id },
          ctx.adminId,
        );
        const sourceRoot = createThought(ndb, { title: 'Корень reuse связи' }, ctx.adminId);
        const sourceChild = createThought(ndb, { title: 'Потомок reuse связи' }, ctx.adminId);
        const sourceLink = createLink(
          ndb,
          { source_id: sourceRoot.id, target_id: sourceChild.id },
          ctx.adminId,
        );
        const add = await callOp(handle.client, 'attachments.add', {
          network_id: ctx.networkId,
          owner_type: 'link',
          owner_id: sourceLink.id,
          kind: 'file',
          mime_type: 'text/plain',
          data_base64: Buffer.from('fillLinkAttachments intra-network reuse f794aae9').toString('base64'),
          title: 'Файл связи reuse',
        });
        assert.equal(add.isError, undefined, toolText(add));
        const sourceAtt = toolJson<{ id: string }>(add);
        const rowsBefore = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.deepEqual(
          rowsBefore.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
        );
        assert.equal(
          listAttachments(ndb, 'link', targetLink.id).length,
          0,
          'у связи-дубля вложений ещё нет',
        );

        seen.length = 0;
        const copied = await callOp(handle.client, 'thoughts.copy_subtree', {
          source_network_id: ctx.networkId,
          target_network_id: ctx.networkId,
          root_thought_ids: [sourceRoot.id],
          max_depth: 1,
          include: ['thought', 'links', 'attachments'],
          duplicate_policy: 'reuse',
        });
        assert.equal(copied.isError, undefined, toolText(copied));
        const data = toolJson<{
          thoughts_created: number;
          thoughts_reused: number;
          links_created: number;
          link_id_map: Record<string, string>;
        }>(copied);
        assert.equal(data.thoughts_created, 0);
        assert.equal(data.thoughts_reused, 2);
        assert.equal(data.links_created, 0, 'существующая связь переиспользована');
        assert.equal(data.link_id_map[`${sourceRoot.id}:${sourceChild.id}:`], targetLink.id);

        // Владение добавлено существующей связи той же строкой вложения (хэш-reuse).
        const targetAtts = listAttachments(ndb, 'link', targetLink.id);
        assert.equal(targetAtts.length, 1, 'вложение докопировано существующей связи');
        assert.equal(targetAtts[0]!.id, sourceAtt.id, 'строка вложения переиспользована по хэшу');

        // fillLinkAttachments не журналирует хэш-reuse: ни строки, ни события.
        const rowsAfter = allActivity(ctx).filter((r) => r.entity_type === 'attachment');
        assert.equal(rowsAfter.length, rowsBefore.length, 'ложная строка attachment created не пишется');
        assert.deepEqual(
          rowsAfter.filter((r) => r.entity_id === sourceAtt.id).map((r) => r.action),
          ['created'],
        );
        assert.equal(
          seen.filter((e) => e.type === 'attachment.created').length,
          0,
          'хэш-reuse в fillLinkAttachments не эмитит attachment.created',
        );
      } finally {
        unsubscribe();
        await handle.close();
        await closeMcpContext(ctx);
      }
    });

    it('внетиповые отборы: etn.custom_views.write пишет activity мысли-владельца по строке на изменение (51a1f579)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thought = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль с отборами MCP',
          });
          assert.deepEqual(
            rowsOf(ctx, 'thought', thought.id).map((r) => r.action),
            ['created'],
          );
          const definition = JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' });
          const writeViews = (views: unknown[]) =>
            handle.client.callTool({
              name: 'etn.custom_views.write',
              arguments: {
                network_id: ctx.networkId,
                thought_id: thought.id,
                views,
              },
            });

          // create — строка updated мысли-владельца.
          const created = await writeViews([
            { action: 'create', ref: 'a', name: 'Отбор 1', definition },
          ]);
          assert.equal(created.isError, undefined, toolText(created));
          const viewId = toolJson<{ items: Array<{ id: string; version: number }> }>(
            created,
          ).items[0]!.id;
          let rows = rowsOf(ctx, 'thought', thought.id);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'updated']);
          assert.equal(rows[1]!.entity_title, 'thought without type, "Мысль с отборами MCP"');
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.layer_id, BASE_LAYER_ID);

          // Батч из двух изменений (update + create) — строка на каждое изменение.
          const batch = await writeViews([
            { action: 'update', id: viewId, expected_version: 1, name: 'Отбор 1 (правка)' },
            { action: 'create', ref: 'b', name: 'Отбор 2', definition },
          ]);
          assert.equal(batch.isError, undefined, toolText(batch));
          assert.deepEqual(
            rowsOf(ctx, 'thought', thought.id).map((r) => r.action),
            ['created', 'updated', 'updated', 'updated'],
          );

          // reuse (on_duplicate: 'reuse') изменением не считается — записи нет.
          const reused = await writeViews([
            { action: 'create', name: 'Отбор 2', definition, on_duplicate: 'reuse' },
          ]);
          assert.equal(reused.isError, undefined, toolText(reused));
          assert.deepEqual(
            rowsOf(ctx, 'thought', thought.id).map((r) => r.action),
            ['created', 'updated', 'updated', 'updated'],
          );

          // Отказ (DUPLICATE имени при fail) — записи нет.
          const duplicate = await writeViews([
            { action: 'create', name: 'Отбор 1 (правка)', definition },
          ]);
          assert.equal(duplicate.isError, true);
          assert.deepEqual(
            rowsOf(ctx, 'thought', thought.id).map((r) => r.action),
            ['created', 'updated', 'updated', 'updated'],
          );

          // Отказ (чужой id) — записи нет.
          const foreign = await writeViews([
            { action: 'update', id: randomUUID(), name: 'Чужой' },
          ]);
          assert.equal(foreign.isError, true);
          assert.deepEqual(
            rowsOf(ctx, 'thought', thought.id).map((r) => r.action),
            ['created', 'updated', 'updated', 'updated'],
          );

          // delete — тоже строка обновления владельца (отбор исчез из мысли).
          const deleted = await writeViews([{ action: 'delete', id: viewId }]);
          assert.equal(deleted.isError, undefined, toolText(deleted));
          rows = rowsOf(ctx, 'thought', thought.id);
          assert.deepEqual(rows.map((r) => r.action), [
            'created',
            'updated',
            'updated',
            'updated',
            'updated',
          ]);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('properties.set single и bulk: журнал пишет обновление владельца, не значение', async () => {
      const ctx = await buildMcpContext();
      try {
        const typeId = seedTypeWithTextProperty(ctx, 'Карточка-set', 'статус');
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createTypeProperty(ndb, 'thought_type', typeId, {
          key: 'приоритет',
          value_type: 'number',
        }, USER);

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Карточка',
            type_id: typeId,
          });
          const thoughtId = created.id;

          await setPropertiesViaWrite(handle.client, ctx.networkId, thoughtId, {
            статус: 'в работе',
            приоритет: 2,
          });

          await setPropertiesViaWrite(handle.client, ctx.networkId, thoughtId, {
            статус: 'готово',
          });

          // Скалярная запись и очистка — операция владельца (0.17.2, ошибка
          // e5d44812): как REST `PUT/DELETE …/properties/{key}`, каждая пишет
          // строку журнала владельца; первая строка — создание мысли.
          const rows = rowsOf(ctx, 'thought', thoughtId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'updated', 'updated']);
          assert.match(rows[0]?.entity_title ?? '', /thought of type .+, "Карточка"/);
          assert.equal(rows[0]?.layer_id, BASE_LAYER_ID);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('слои: create/update/delete пишут журнал, select НЕ пишет, merge сворачивает в базу', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const create = await callOp(handle.client, 'layers.create', { network_id: ctx.networkId, title: 'Рабочий слой', comment: 'для теста' });
          assert.equal(create.isError, undefined, toolText(create));
          const layerId = toolJson<{ id: string }>(create).id;

          // Создание и правка слоя — свои строки журнала (layer_id — слой
          // сессии на момент операции, т.е. база: create не переключает).
          let layerRows = rowsOf(ctx, 'layer', layerId);
          assert.deepEqual(layerRows.map((r) => r.action), ['created']);
          assert.match(layerRows[0]?.entity_title ?? '', /Рабочий слой/);
          assert.equal(layerRows[0]?.layer_id, BASE_LAYER_ID);

          const update = await callOp(handle.client, 'layers.update', {
              network_id: ctx.networkId,
              layer_id: layerId,
              comment: 'обновлённый комментарий',
            });
          assert.equal(update.isError, undefined, toolText(update));
          layerRows = rowsOf(ctx, 'layer', layerId);
          assert.deepEqual(layerRows.map((r) => r.action), ['created', 'updated']);

          // select журнал не пишет — переключение сессии не меняет слой.
          const before = allActivity(ctx).length;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));
          assert.equal(allActivity(ctx).length, before);

          // Мутация в слое фиксируется со layer_id этого слоя.
          const thoughtRes = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль в слое',
          });
          const inLayerThoughtId = thoughtRes.id;
          const inLayerRows = rowsOf(ctx, 'thought', inLayerThoughtId);
          assert.deepEqual(inLayerRows.map((r) => r.action), ['created']);
          assert.equal(inLayerRows[0]?.layer_id, layerId);

          // Merge: собственной строки про слой нет, детальные строки слоя
          // сворачиваются в базу (autoRollupLayerActivity внутри mergeLayer).
          const merge = await callOp(handle.client, 'layers.merge', { network_id: ctx.networkId, layer_id: layerId }, true);
          assert.equal(merge.isError, undefined, toolText(merge));
          const mergedThoughtRows = rowsOf(ctx, 'thought', inLayerThoughtId);
          assert.equal(mergedThoughtRows.length, 1, 'свёртка оставляет одну строку');
          assert.equal(mergedThoughtRows[0]?.action, 'created');
          assert.equal(mergedThoughtRows[0]?.layer_id, null, 'итог авто-свёртки живёт в базе');
          assert.equal(rowsOf(ctx, 'layer', layerId).length, 2, 'строки слоя не тронуты свёрткой');

          // Возвращаемся в базу и удаляем отдельный слой: строка deleted
          // со снимком названия и layer_id родителя.
          const back = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: BASE_LAYER_ID },
          });
          assert.equal(back.isError, undefined, toolText(back));
          const doomed = await callOp(handle.client, 'layers.create', { network_id: ctx.networkId, title: 'Обречённый слой' });
          assert.equal(doomed.isError, undefined, toolText(doomed));
          const doomedId = toolJson<{ id: string }>(doomed).id;
          const remove = await callOp(handle.client, 'layers.delete', { network_id: ctx.networkId, layer_id: doomedId }, true);
          assert.equal(remove.isError, undefined, toolText(remove));
          const doomedRows = rowsOf(ctx, 'layer', doomedId);
          assert.deepEqual(doomedRows.map((r) => r.action), ['created', 'deleted']);
          const deletedLayerRow = doomedRows.find((r) => r.action === 'deleted');
          assert.ok(deletedLayerRow !== undefined);
          assert.match(deletedLayerRow.entity_title, /Обречённый слой/);
          assert.equal(deletedLayerRow.layer_id, BASE_LAYER_ID, 'родитель удалённого слоя');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('trash.purge: физическое удаление помеченного пишет deleted-строки со снимками', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Будет очищен',
          });
          const thoughtId = created.id;
          const trashed = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: true,
          });
          assert.equal(trashed.isError, undefined, toolText(trashed));

          const purge = await callOp(handle.client, 'trash.purge', { network_id: ctx.networkId }, true);
          assert.equal(purge.isError, undefined, toolText(purge));
          const purged = toolJson<{ purged: number; skipped: number }>(purge);
          assert.ok(purged.purged >= 1);

          const rows = rowsOf(ctx, 'thought', thoughtId);
          assert.deepEqual(
            rows.map((r) => r.action),
            ['created', 'trashed', 'deleted'],
          );
          const deletedRow = rows.find((r) => r.action === 'deleted');
          assert.ok(deletedRow !== undefined);
          assert.match(deletedRow.entity_title, /Будет очищен/);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('захваты edit.* (locks.acquire/release) журнал НЕ пишут', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const acquire = await callOp(handle.client, 'locks.acquire', {
              network_id: ctx.networkId,
              entity_type: 'thought',
              entity_id: randomUUID(),
            });
          assert.equal(acquire.isError, undefined, toolText(acquire));
          const lockId = toolJson<{ id: string }>(acquire).id;

          const release = await callOp(handle.client, 'locks.release', { network_id: ctx.networkId, lock_id: lockId });
          assert.equal(release.isError, undefined, toolText(release));
        } finally {
          await handle.close();
        }

        // Требование b0c7a57c: захваты не попадают в журнал активности.
        assert.deepEqual(allActivity(ctx), []);
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP links.delete в основе: вложение связи получает attachment/deleted (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const source = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Источник MCP' })).id;
          const target = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель MCP' })).id;
          const addLink = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: source,
              key: 'Потомки',
              value: target,
            },
          });
          assert.equal(addLink.isError, undefined, toolText(addLink));
          const linkId = toolJson<{ link_id: string }>(addLink).link_id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'link',
            owner_id: linkId,
            kind: 'url',
            url: 'https://example.com/mcp-links-delete',
            title: 'Вложение MCP links delete',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;

          const removed = await callOp(handle.client, 'links.delete', {
            network_id: ctx.networkId,
            link_id: linkId,
          }, true);
          assert.equal(removed.isError, undefined, toolText(removed));

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          const deleted = rows.find((r) => r.action === 'deleted');
          assert.ok(deleted !== undefined);
          assert.equal(deleted.layer_id, BASE_LAYER_ID);
          assert.equal(deleted.user_id, ctx.adminId);
          assert.match(deleted.entity_title, /Вложение MCP links delete/);
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP links.delete в слое для свежей связи: вложение получает attachment/deleted со layer_id (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const source = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Источник слоя' })).id;
          const target = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель слоя' })).id;
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой links.delete',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));
          const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layerId);
          const link = createLink(layerNdb, { source_id: source, target_id: target }, ctx.adminId);
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'link',
            owner_id: link.id,
            kind: 'url',
            url: 'https://example.com/mcp-links-delete-layer',
            title: 'Вложение MCP links delete слоя',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;

          const removed = await callOp(handle.client, 'links.delete', {
            network_id: ctx.networkId,
            link_id: link.id,
          }, true);
          assert.equal(removed.isError, undefined, toolText(removed));

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          const deleted = rows.find((r) => r.action === 'deleted');
          assert.ok(deleted !== undefined);
          assert.equal(deleted.layer_id, layerId);
          assert.equal(deleted.user_id, ctx.adminId);
          assert.match(deleted.entity_title, /Вложение MCP links delete слоя/);
          assert.equal(getAttachment(layerNdb, attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP trash.purge в слое для помеченной свежей связи: вложение получает attachment/deleted (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const source = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Источник purge' })).id;
          const target = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель purge' })).id;
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой purge',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));
          const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layerId);
          const link = createLink(layerNdb, { source_id: source, target_id: target }, ctx.adminId);
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'link',
            owner_id: link.id,
            kind: 'url',
            url: 'https://example.com/mcp-trash-link-layer',
            title: 'Вложение MCP purge слоя',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;
          updateLink(layerNdb, link.id, { marked_for_deletion: true }, undefined, ctx.adminId);

          const purge = await callOp(handle.client, 'trash.purge', { network_id: ctx.networkId }, true);
          assert.equal(purge.isError, undefined, toolText(purge));
          assert.ok(toolJson<{ purged: number }>(purge).purged >= 1);

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          const deleted = rows.find((r) => r.action === 'deleted');
          assert.ok(deleted !== undefined);
          assert.equal(deleted.layer_id, layerId);
          assert.equal(deleted.user_id, ctx.adminId);
          assert.match(deleted.entity_title, /Вложение MCP purge слоя/);
          assert.equal(getAttachment(layerNdb, attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP publications.delete: вложение публикации получает attachment/deleted (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const pubRes = await callOp(handle.client, 'publications.create', {
            network_id: ctx.networkId,
            title: 'Публикация MCP delete',
          });
          assert.equal(pubRes.isError, undefined, toolText(pubRes));
          const pubId = toolJson<{ id: string }>(pubRes).id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'publication',
            owner_id: pubId,
            kind: 'url',
            url: 'https://example.com/mcp-publication-delete',
            title: 'Вложение публикации MCP',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;

          const del = await callOp(handle.client, 'publications.delete', {
            network_id: ctx.networkId,
            publication_id: pubId,
          }, true);
          assert.equal(del.isError, undefined, toolText(del));

          assert.deepEqual(rowsOf(ctx, 'publication', pubId).map((r) => r.action), ['created', 'deleted']);
          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          const deleted = rows.find((r) => r.action === 'deleted');
          assert.ok(deleted !== undefined);
          assert.equal(deleted.layer_id, BASE_LAYER_ID);
          assert.equal(deleted.user_id, ctx.adminId);
          assert.match(deleted.entity_title, /Вложение публикации MCP/);
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP properties.remove (с value и без): вложения снятых связей получают attachment/deleted (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец MCP' })).id;
          const targetA = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель MCP A' })).id;
          const targetB = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель MCP B' })).id;
          // Неструктурное свойство-связь: его снимает `deletePropertyValue`
          // веткой рёбер (структурные «Потомки» — отдельная ветка).
          const propRes = await handle.client.callTool({
            name: 'etn.ontology.write',
            arguments: {
              network_id: ctx.networkId,
              properties: [
                {
                  name: 'target-prop',
                  value_type: 'link',
                  name_forward: 'target-prop',
                  name_reverse: 'target-reverse',
                },
              ],
            },
          });
          assert.equal(propRes.isError, undefined, toolText(propRes));
          const addLink = async (target: string): Promise<string> => {
            const res = await handle.client.callTool({
              name: 'etn.properties.add',
              arguments: {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: owner,
                key: 'target-prop',
                value: target,
              },
            });
            assert.equal(res.isError, undefined, toolText(res));
            return toolJson<{ link_id: string }>(res).link_id;
          };
          const addAttachment = async (linkId: string, title: string): Promise<string> => {
            const res = await callOp(handle.client, 'attachments.add', {
              network_id: ctx.networkId,
              owner_type: 'link',
              owner_id: linkId,
              kind: 'url',
              url: `https://example.com/${encodeURIComponent(title)}`,
              title,
            });
            assert.equal(res.isError, undefined, toolText(res));
            return toolJson<{ id: string }>(res).id;
          };
          const base = openNetworkDb(ctx.dataDir, ctx.networkId);

          const linkA = await addLink(targetA);
          const attA = await addAttachment(linkA, 'Вложение снятия value');
          const removedA = await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            key: 'target-prop',
            value: targetA,
          });
          assert.equal(removedA.isError, undefined, toolText(removedA));
          const rowsA = rowsOf(ctx, 'attachment', attA);
          assert.deepEqual(rowsA.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rowsA.find((r) => r.action === 'deleted')?.layer_id, BASE_LAYER_ID);
          assert.equal(rowsA.find((r) => r.action === 'deleted')?.user_id, ctx.adminId);
          assert.equal(getAttachment(base, attA), null);

          const linkB = await addLink(targetB);
          const attB = await addAttachment(linkB, 'Вложение снятия свойства');
          const removedB = await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner,
            key: 'target-prop',
          });
          assert.equal(removedB.isError, undefined, toolText(removedB));
          const rowsB = rowsOf(ctx, 'attachment', attB);
          assert.deepEqual(rowsB.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rowsB.find((r) => r.action === 'deleted')?.layer_id, BASE_LAYER_ID);
          assert.equal(rowsB.find((r) => r.action === 'deleted')?.user_id, ctx.adminId);
          assert.equal(getAttachment(base, attB), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP etn.thoughts.write properties_remove: вложение снятой связи получает attachment/deleted (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const owner = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Владелец write' })).id;
          const target = (await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель write' })).id;
          const addLink = await handle.client.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: ctx.networkId,
              owner_type: 'thought',
              owner_id: owner,
              key: 'Потомки',
              value: target,
            },
          });
          assert.equal(addLink.isError, undefined, toolText(addLink));
          const linkId = toolJson<{ link_id: string }>(addLink).link_id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'link',
            owner_id: linkId,
            kind: 'url',
            url: 'https://example.com/mcp-write-properties-remove',
            title: 'Вложение write remove',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;

          await callWrite(handle.client, ctx.networkId, [
            { thought_id: owner, properties_remove: { Потомки: [target] } },
          ]);

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          const deleted = rows.find((r) => r.action === 'deleted');
          assert.ok(deleted !== undefined);
          assert.equal(deleted.layer_id, BASE_LAYER_ID);
          assert.equal(deleted.user_id, ctx.adminId);
          assert.match(deleted.entity_title, /Вложение write remove/);
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP layers.delete: авто-очистка пишет thought/deleted и attachment/deleted основы (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thoughtId = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль авто-очистки MCP delete',
          })).id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            kind: 'url',
            url: 'https://example.com/mcp-layer-delete-autopurge',
            title: 'Вложение авто-очистки MCP delete',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;
          const trashed = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: true,
          });
          assert.equal(trashed.isError, undefined, toolText(trashed));
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой авто-очистки delete',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));
          await callWrite(handle.client, ctx.networkId, [
            { thought_id: thoughtId, title: 'Мысль авто-очистки MCP delete (слой)' },
          ]);

          const del = await callOp(handle.client, 'layers.delete', {
            network_id: ctx.networkId,
            layer_id: layerId,
          }, true);
          assert.equal(del.isError, undefined, toolText(del));

          const attRows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(attRows.map((r) => r.action), ['created', 'deleted']);
          const attDeleted = attRows.find((r) => r.action === 'deleted');
          assert.ok(attDeleted !== undefined);
          assert.equal(attDeleted.layer_id, BASE_LAYER_ID);
          assert.equal(attDeleted.user_id, ctx.adminId);
          assert.match(attDeleted.entity_title, /Вложение авто-очистки MCP delete/);
          const thoughtDeleted = rowsOf(ctx, 'thought', thoughtId).filter((r) => r.action === 'deleted');
          assert.equal(thoughtDeleted.length, 1);
          assert.equal(thoughtDeleted[0]?.layer_id, BASE_LAYER_ID);
          assert.equal(thoughtDeleted[0]?.user_id, ctx.adminId);
          assert.match(thoughtDeleted[0]?.entity_title ?? '', /Мысль авто-очистки MCP delete/);
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP layers.delete: авто-очистка вложенного слоя пишет deleted основы и переживает удаление родителя (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thoughtId = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль авто-очистки MCP nested delete',
          })).id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            kind: 'url',
            url: 'https://example.com/mcp-nested-layer-delete-autopurge',
            title: 'Вложение вложенного слоя MCP delete',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;
          const trashed = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: true,
          });
          assert.equal(trashed.isError, undefined, toolText(trashed));

          const l1Res = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Родитель L1 MCP delete',
          });
          assert.equal(l1Res.isError, undefined, toolText(l1Res));
          const l1 = toolJson<{ id: string }>(l1Res).id;
          const selectL1 = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: l1 },
          });
          assert.equal(selectL1.isError, undefined, toolText(selectL1));
          const l2Res = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Вложенный L2 MCP delete',
            parent_id: l1,
          });
          assert.equal(l2Res.isError, undefined, toolText(l2Res));
          const l2 = toolJson<{ id: string }>(l2Res).id;
          const selectL2 = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: l2 },
          });
          assert.equal(selectL2.isError, undefined, toolText(selectL2));
          await callWrite(handle.client, ctx.networkId, [
            { thought_id: thoughtId, title: 'Мысль авто-очистки MCP nested delete (L2)' },
          ]);

          const checkDeleted = (): void => {
            const attDeleted = rowsOf(ctx, 'attachment', attId).find(
              (r) => r.action === 'deleted',
            );
            assert.ok(attDeleted !== undefined);
            assert.equal(
              attDeleted.layer_id,
              BASE_LAYER_ID,
              'attachment/deleted — в основу, а не в L1',
            );
            assert.equal(attDeleted.user_id, ctx.adminId);
            assert.match(attDeleted.entity_title, /Вложение вложенного слоя MCP delete/);
            const thoughtDeleted = rowsOf(ctx, 'thought', thoughtId).filter(
              (r) => r.action === 'deleted',
            );
            assert.equal(thoughtDeleted.length, 1, 'thought/deleted — одна запись');
            assert.equal(
              thoughtDeleted[0]?.layer_id,
              BASE_LAYER_ID,
              'thought/deleted — в основу, а не в L1',
            );
            assert.equal(thoughtDeleted[0]?.user_id, ctx.adminId);
          };

          const delL2 = await callOp(
            handle.client,
            'layers.delete',
            { network_id: ctx.networkId, layer_id: l2 },
            true,
          );
          assert.equal(delL2.isError, undefined, toolText(delL2));
          // layer/deleted сохраняет слой перепривязки сессий — рабочего родителя L1.
          const layerDeleted = rowsOf(ctx, 'layer', l2).find((r) => r.action === 'deleted');
          assert.ok(layerDeleted !== undefined, 'layer/deleted записан');
          assert.equal(layerDeleted.layer_id, l1, 'layer/deleted — в слой L1');
          checkDeleted();

          // DELETE родителя без слияния не должен унести записи основы.
          const delL1 = await callOp(
            handle.client,
            'layers.delete',
            { network_id: ctx.networkId, layer_id: l1 },
            true,
          );
          assert.equal(delL1.isError, undefined, toolText(delL1));
          checkDeleted();
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('MCP layers.discard: отказ слоя пишет attachment/deleted удалённого вложения слоя (0f3600f7)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой отказа MCP',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));

          const thoughtId = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Отказываемая мысль MCP',
          })).id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            kind: 'url',
            url: 'https://example.com/mcp-layer-discard-attachment',
            title: 'Вложение отказа MCP',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;
          const before = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(before.map((r) => r.action), ['created']);
          assert.equal(before[0]!.layer_id, layerId);

          seen.length = 0;
          const discard = await callOp(
            handle.client,
            'layers.discard',
            { network_id: ctx.networkId, layer_id: layerId, thought_id: thoughtId },
            true,
          );
          assert.equal(discard.isError, undefined, toolText(discard));
          const report = toolJson<Record<string, unknown>>(discard);
          assert.equal(
            Object.hasOwn(report, 'deleted_attachments'),
            false,
            'ответ layers.discard не несёт deleted_attachments',
          );

          const rows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(rows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(rows[1]!.layer_id, layerId, 'attachment/deleted — в слой отказа');
          assert.equal(rows[1]!.user_id, ctx.adminId);
          assert.equal(rows[1]!.entity_title, 'attachment "Вложение отказа MCP"');
          const attEvents = seen.filter((e) => e.type.startsWith('attachment.'));
          assert.deepEqual(
            attEvents.map((e) => e.type),
            [],
            'события attachment.* не эмитятся (как в c997ddc7)',
          );
          assert.ok(
            seen.some((e) => e.type === 'layer.merged'),
            'layer.merged эмитится',
          );
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        unsubscribe();
        await closeMcpContext(ctx);
      }
    });

    it('MCP layers.discard: отказ слоя пишет thought/deleted, link/deleted и comment/deleted сущностей слоя (ef36e23a)', async () => {
      const ctx = await buildMcpContext();
      const seen: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (e) =>
        seen.push(e as unknown as AnyRealtimeEvent),
      );
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const baseThought = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль основы для отказа MCP',
          })).id;
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой отказа мысли MCP',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));

          const thoughtId = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Отказываемая мысль MCP',
            link: { direction: 'parent', target_thought_id: baseThought },
            comment: { body_md: 'Комментарий отказываемой мысли MCP' },
          })).id;
          const raw = openNetworkDb(ctx.dataDir, ctx.networkId);
          const commentId = (
            raw
              .prepare(
                "SELECT id FROM comments WHERE owner_type = 'thought' AND owner_id = ? LIMIT 1",
              )
              .get(thoughtId) as { id: string } | undefined
          )?.id;
          const linkId = (
            raw
              .prepare(
                'SELECT id FROM links WHERE source_id = ? OR target_id = ? LIMIT 1',
              )
              .get(thoughtId, thoughtId) as { id: string } | undefined
          )?.id;
          assert.ok(commentId !== undefined, 'постоянный комментарий создан в слое');
          assert.ok(linkId !== undefined, 'связь с основой создана в слое');

          seen.length = 0;
          const discard = await callOp(
            handle.client,
            'layers.discard',
            { network_id: ctx.networkId, layer_id: layerId, thought_id: thoughtId },
            true,
          );
          assert.equal(discard.isError, undefined, toolText(discard));
          const report = toolJson<Record<string, unknown>>(discard);
          for (const key of ['deleted_thoughts', 'deleted_links', 'deleted_comments']) {
            assert.equal(
              Object.hasOwn(report, key),
              false,
              `ответ layers.discard не несёт ${key}`,
            );
          }

          const thoughtRows = rowsOf(ctx, 'thought', thoughtId);
          assert.deepEqual(thoughtRows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(thoughtRows[1]!.layer_id, layerId, 'thought/deleted — в слой отказа');
          assert.equal(thoughtRows[1]!.user_id, ctx.adminId);
          assert.equal(
            thoughtRows[1]!.entity_title,
            'thought without type, "Отказываемая мысль MCP"',
          );

          const commentRows = rowsOf(ctx, 'comment', commentId);
          assert.deepEqual(commentRows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(commentRows[1]!.layer_id, layerId, 'comment/deleted — в слой отказа');
          assert.equal(commentRows[1]!.user_id, ctx.adminId);
          assert.equal(
            commentRows[1]!.entity_title,
            'comment on thought "Комментарий отказываемой мысли MCP"',
          );

          const linkRows = rowsOf(ctx, 'link', linkId);
          assert.deepEqual(linkRows.map((r) => r.action), ['created', 'deleted']);
          assert.equal(linkRows[1]!.layer_id, layerId, 'link/deleted — в слой отказа');
          assert.equal(linkRows[1]!.user_id, ctx.adminId);
          assert.equal(linkRows[1]!.entity_title, `link ${baseThought} → ${thoughtId}`);

          const thoughtEvents = seen.filter((e) => e.type.startsWith('thought.'));
          assert.deepEqual(
            thoughtEvents.map((e) => e.type),
            [],
            'события thought.* не эмитятся (как в 0f3600f7/c997ddc7)',
          );
          assert.ok(
            seen.some((e) => e.type === 'layer.merged'),
            'layer.merged эмитится',
          );
          assert.equal(getThought(openNetworkDb(ctx.dataDir, ctx.networkId), thoughtId), null);
        } finally {
          await handle.close();
        }
      } finally {
        unsubscribe();
        await closeMcpContext(ctx);
      }
    });

    it('MCP layers.merge: авто-очистка пишет thought/deleted и attachment/deleted основы (c997ddc7)', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const thoughtId = (await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль авто-очистки MCP merge',
          })).id;
          const attRes = await callOp(handle.client, 'attachments.add', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            kind: 'url',
            url: 'https://example.com/mcp-layer-merge-autopurge',
            title: 'Вложение авто-очистки MCP merge',
          });
          assert.equal(attRes.isError, undefined, toolText(attRes));
          const attId = toolJson<{ id: string }>(attRes).id;
          const trashed = await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: thoughtId,
            trashed: true,
          });
          assert.equal(trashed.isError, undefined, toolText(trashed));
          const layerRes = await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой авто-очистки merge',
          });
          assert.equal(layerRes.isError, undefined, toolText(layerRes));
          const layerId = toolJson<{ id: string }>(layerRes).id;
          const select = await handle.client.callTool({
            name: 'etn.layers.select',
            arguments: { network_id: ctx.networkId, layer_id: layerId },
          });
          assert.equal(select.isError, undefined, toolText(select));
          await callWrite(handle.client, ctx.networkId, [
            { thought_id: thoughtId, title: 'Мысль авто-очистки MCP merge (слой)' },
          ]);

          const merge = await callOp(handle.client, 'layers.merge', {
            network_id: ctx.networkId,
            layer_id: layerId,
          }, true);
          assert.equal(merge.isError, undefined, toolText(merge));

          const attRows = rowsOf(ctx, 'attachment', attId);
          assert.deepEqual(attRows.map((r) => r.action), ['created', 'deleted']);
          const attDeleted = attRows.find((r) => r.action === 'deleted');
          assert.ok(attDeleted !== undefined);
          assert.equal(attDeleted.layer_id, BASE_LAYER_ID);
          assert.equal(attDeleted.user_id, ctx.adminId);
          assert.match(attDeleted.entity_title, /Вложение авто-очистки MCP merge/);
          const thoughtRows = rowsOf(ctx, 'thought', thoughtId);
          const thoughtDeleted = thoughtRows.filter((r) => r.action === 'deleted');
          assert.equal(thoughtDeleted.length, 1);
          assert.equal(thoughtDeleted[0]?.layer_id, BASE_LAYER_ID);
          assert.equal(thoughtDeleted[0]?.user_id, ctx.adminId);
          assert.match(thoughtDeleted[0]?.entity_title ?? '', /Мысль авто-очистки MCP merge/);
          // Слоёная правка перед слиянием свёрнута в запись основы (layer_id = NULL).
          const rolled = thoughtRows.find((r) => r.action === 'updated');
          assert.ok(rolled !== undefined);
          assert.equal(rolled.layer_id, null);
          assert.equal(getAttachment(openNetworkDb(ctx.dataDir, ctx.networkId), attId), null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
