/**
 * MCP tools behaviour tests (task F4 DoD + F6): an agent creates a thought
 * through `etn.thoughts.create` and network participants see it through the
 * same realtime stream as human changes; the call lands in `audit_log`
 * (category `data`). Also covers find_duplicates-before-create, read-only
 * key rejection (F2), membership isolation, subgraph/export/path read tools
 * and the write-rate limit (F6).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent, McpChangesListResult } from '@etn/shared';

import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createApiKeyAuthProvider } from '../src/mcp/auth.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import {
  createNetworkProperty,
  createTypeProperty,
  getLinkPropertyValues,
  setTypePropertyDefaultOverride,
  setTypePropertyDescriptionOverride,
} from '../src/domain/property-service.js';
import { seedThoughtRefProperty } from './seed-thought-ref.js';
import { ICON_DATA_URL_PLACEHOLDER } from '../src/mcp/catalogs.js';
import { firstTwoNonEmptyLines } from '../src/mcp/tools/networks.js';
import {
  callOp,
  addChronicleViaWrite,
  buildMcpContext,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  toolText,
  nativeAvailable,
  setPropertiesViaWrite,
  toolJson,
  upsertPermanentViaWrite,
} from './mcp-helpers.js';
import type { WriteThoughtFixture, WriteToolResult } from './mcp-helpers.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';

// Test user for authorship columns (task 5ef8b5bb)
const USER = 'test-user';

describe('MCP tools (F4)', { skip: !nativeAvailable() }, () => {
  it('find_duplicates is empty before create, then create emits realtime + audit', async () => {
    const ctx = await buildMcpContext();
    try {
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event) => {
        // The broker types listeners as RealtimeEvent<E=union>; the runtime
        // envelope is a catalogue member, so re-cast (same as emit.ts).
        events.push(event as unknown as AnyRealtimeEvent);
      });
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Dedup check first (05 §4.3).
          const dups = await handle.client.callTool({
            name: 'etn.thoughts.find_duplicates',
            arguments: { network_id: ctx.networkId, title: 'Конкуренты 1С' },
          });
          assert.equal(dups.isError, undefined);
          assert.deepEqual(toolJson(dups), []);

          // Create with a parent link to HOME (new thought hangs UNDER HOME) —
          // через `etn.thoughts.write` (замена удалённого `etn.thoughts.create`).
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Конкуренты 1С',
            synonyms: ['конкуренты', 'ERP-альтернативы'],
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          assert.equal(created.version, 1);
          assert.equal(typeof created.id, 'string');

          // Second create of the same title is a duplicate.
          const dupsAfter = await handle.client.callTool({
            name: 'etn.thoughts.find_duplicates',
            arguments: { network_id: ctx.networkId, title: 'Конкуренты 1С' },
          });
          const hits = toolJson<Array<{ matched_on: string }>>(dupsAfter);
          assert.ok(hits.length >= 1);
          assert.equal(hits[0]?.matched_on, 'title');

          // The graph now has the thought linked to HOME.
          const count = openNetworkDb(ctx.dataDir, ctx.networkId)
            .prepare('SELECT COUNT(*) AS c FROM thoughts')
            .get() as { c: number };
          assert.equal(count.c, 2);
        } finally {
          await handle.close();
        }

        // Participants received thought.created (and link.created) via PubSub.
        const types = events.map((e) => e.type).sort();
        assert.ok(types.includes('thought.created'), `events: ${types.join(',')}`);
        assert.ok(types.includes('link.created'), `events: ${types.join(',')}`);
        const createdEvent = events.find((e) => e.type === 'thought.created');
        assert.ok(createdEvent !== undefined);
        assert.equal(createdEvent.actor.user_id, ctx.adminId);
      } finally {
        unsubscribe();
      }

      // The mutating call is in audit_log with category=data (F6).
      const audit = ctx.sys.queryAudit({ category: 'data' });
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.action, 'etn.thoughts.write');
      assert.equal(audit[0]?.actor_user_id, ctx.adminId);
      assert.equal(audit[0]?.network_id, ctx.networkId);
      const details = audit[0]?.details as { thought_count?: number; link_count?: number };
      assert.equal(details.thought_count, 1);
      assert.equal(details.link_count, 1);
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('thoughts.create link.direction: "parent" — new thought UNDER target, "child" — new thought ABOVE target (045)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // An anchor thought with no links.
        const anchor = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Раздел',
        });
        const anchorId = anchor.id;

        // direction: "parent" — the new thought must hang UNDER the target:
        // target_thought_id becomes its parent (link source).
        const under = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Подумка под разделом',
          link: { direction: 'parent', target_thought_id: anchorId },
        });
        const underId = under.id;

        // direction: "child" — the new thought becomes the parent of the
        // target: the new thought is the link source.
        const above = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Родитель раздела',
          link: { direction: 'child', target_thought_id: anchorId },
        });
        const aboveId = above.id;

        // The links table holds the exact source→target pairs.
        const links = openNetworkDb(ctx.dataDir, ctx.networkId)
          .prepare('SELECT source_id, target_id FROM links ORDER BY created_at')
          .all() as Array<{ source_id: string; target_id: string }>;
        assert.deepEqual(links, [
          { source_id: anchorId, target_id: underId },
          { source_id: aboveId, target_id: anchorId },
        ]);

        // The same picture through the read API: anchor sees both thoughts.
        const neigh = await handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: { network_id: ctx.networkId, thought_id: anchorId, dir: 'parents' },
        });
        const parents = toolJson<{ neighbors: Array<{ id: string }> }>(neigh).neighbors;
        assert.deepEqual(
          parents.map((n) => n.id),
          [aboveId],
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('upsert_bundle links[].direction: "parent" — bundle thought UNDER target, "child" — bundle thought ABOVE target (045)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const anchor = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Опорная',
        });
        const anchorId = anchor.id;

        // "parent" — the bundle thought hangs UNDER the target.
        const under = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Бандл под опорной',
          link: { direction: 'parent', target_thought_id: anchorId },
        });
        const underId = under.id;

        // "child" — the bundle thought becomes the parent of the target.
        const above = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Бандл над опорной',
          link: { direction: 'child', target_thought_id: anchorId },
        });
        const aboveId = above.id;

        const links = openNetworkDb(ctx.dataDir, ctx.networkId)
          .prepare('SELECT source_id, target_id FROM links ORDER BY created_at')
          .all() as Array<{ source_id: string; target_id: string }>;
        assert.deepEqual(links, [
          { source_id: anchorId, target_id: underId },
          { source_id: aboveId, target_id: anchorId },
        ]);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.create applies comment_template_md of the type (0.4.3)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const type = createThoughtType(
        ndb,
        { name: 'Карточка', comment_template_md: '## Суть\n\n- факт: \n- вывод: ' },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Создание через `etn.thoughts.write` (замена удалённого
        // `etn.thoughts.create`) — шаблон комментария применяет тот же домен.
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Серверная карточка',
          type_id: type.id,
        });
        const id = created.id;

        const got = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, thought_id: id },
        });
        assert.equal(got.isError, undefined, toolText(got));
        const comment = toolJson<{
          thought_id: string;
          permanent: { body_md: string } | null;
        }>(got);
        assert.ok(comment.permanent, 'permanent comment must be seeded from the template');
        assert.equal(comment.permanent.body_md, '## Суть\n\n- факт: \n- вывод: ');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('read-only key: reads pass, mutating tools are rejected (F2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.readOnlyKey);
      try {
        const list = await callOp(handle.client, 'networks.list', {});
        assert.equal(list.isError, undefined);
        assert.equal(toolJson<unknown[]>(list).length, 1);

        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'x', thought: { title: 'Запрещено' } }],
          },
        });
        assert.equal(created.isError, true);
        assert.match(toolText(created), /read-only/);
      } finally {
        await handle.close();
      }

      // Nothing was written.
      const audit = ctx.sys.queryAudit({ category: 'data' });
      assert.equal(audit.length, 0);
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('a global admin without explicit membership can read and write the network via MCP (task 0.4.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const secondAdminId = randomUUID();
      ctx.sys.createUser({
        id: secondAdminId,
        username: 'admin2',
        displayName: null,
        isAdmin: true,
      });
      const secondAdminKey = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: secondAdminId,
        label: 'admin2',
        keyHash: hashApiKey(secondAdminKey.key),
        keyPrefix: secondAdminKey.keyPrefix,
      });
      assert.equal(ctx.sys.getMemberRole(secondAdminId, ctx.networkId), null);

      const handle = await connectMcpClient(ctx, secondAdminKey.key);
      try {
        const get = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
        });
        assert.equal(get.isError, undefined);

        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Создано вторым админом',
        });
        assert.equal(typeof created.id, 'string');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('a plain member (added, not owner, not admin) has full write rights via MCP (task 0.4.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const memberId = randomUUID();
      ctx.sys.createUser({ id: memberId, username: 'member1', displayName: null });
      const memberKey = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: memberId,
        label: 'member1',
        keyHash: hashApiKey(memberKey.key),
        keyPrefix: memberKey.keyPrefix,
      });
      ctx.sys.addNetworkMember(ctx.networkId, memberId, 'member', ctx.adminId);

      const handle = await connectMcpClient(ctx, memberKey.key);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Создано участником',
        });
        const thoughtId = created.id;

        const deleted = await callOp(handle.client, 'thoughts.delete', { network_id: ctx.networkId, thought_id: thoughtId }, true);
        assert.equal(deleted.isError, undefined);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('a user with a key but no membership cannot touch the network (F2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const strangerId = randomUUID();
      ctx.sys.createUser({ id: strangerId, username: 'stranger', displayName: null });
      const strangerKey = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: strangerId,
        label: 'stranger',
        keyHash: hashApiKey(strangerKey.key),
        keyPrefix: strangerKey.keyPrefix,
      });

      const handle = await connectMcpClient(ctx, strangerKey.key);
      try {
        // Networks list is empty — nothing to see.
        const list = await callOp(handle.client, 'networks.list', {});
        assert.deepEqual(toolJson<unknown[]>(list), []);

        // Direct access to the admin network is forbidden.
        const get = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
        });
        assert.equal(get.isError, true);
        assert.match(toolText(get), /not a member/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('subgraph, path and export tools work over a two-node graph', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Вторая мысль',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        const childId = created.id;

        const subgraph = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: { network_id: ctx.networkId, seed_ids: [ctx.homeId], radius: 1 },
        });
        const sub = toolJson<{
          nodes: Array<{ id: string }>;
          edges: Array<{ id: string }>;
          truncated: boolean;
        }>(subgraph);
        assert.equal(sub.nodes.length, 2);
        assert.equal(sub.edges.length, 1);
        assert.equal(sub.truncated, false);

        const path = await callOp(handle.client, 'thoughts.path', { network_id: ctx.networkId, from_id: ctx.homeId, to_id: childId });
        const pathResult = toolJson<{ path: string[] | null }>(path);
        assert.deepEqual(pathResult.path, [ctx.homeId, childId]);

        const exported = await callOp(handle.client, 'export.subgraph', { network_id: ctx.networkId, seed_ids: [ctx.homeId], radius: 1 });
        const doc = toolJson<{ format: string; content: string }>(exported);
        assert.equal(doc.format, 'markdown');
        assert.match(doc.content, /Вторая мысль/);
        assert.match(doc.content, /HOME/);

        // .etnx export: `source.network_name` — display_name сети, а не id
        // (ошибка b52caa66). `import.dry_run` отдаёт имя из манифеста без
        // распаковки zip — им и проверяем.
        const exportedEtnx = await callOp(handle.client, 'export.subgraph', {
          network_id: ctx.networkId,
          seed_ids: [ctx.homeId],
          radius: 1,
          format: 'etnx',
        });
        const etnxDoc = toolJson<{ format: string; content_b64: string }>(exportedEtnx);
        assert.equal(etnxDoc.format, 'etnx');
        const dry = await callOp(handle.client, 'import.dry_run', {
          network_id: ctx.networkId,
          source: { kind: 'etnx_base64', content_base64: etnxDoc.content_b64 },
        });
        const plan = toolJson<{ source_network_name: string }>(dry);
        assert.equal(plan.source_network_name, 'Test Net', 'имя сети-источника — display_name');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('write rate limit kicks in when the L1 setting is low (F6)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Lower the limit for this server instance (resolved at creation).
      ctx.rawDb
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mcp.max_writes_per_minute', '2', new Date().toISOString());

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const first = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Раз' });
        assert.equal(typeof first.id, 'string');
        const second = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Два' });
        assert.equal(typeof second.id, 'string');
        const third = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 't', thought: { title: 'Три' } }],
          },
        });
        assert.equal(third.isError, true);
        assert.match(toolText(third), /write limit|RATE_LIMITED/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.usage — витрина значений одного свойства-связи (efb6feea)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Свойство-связь «включает работы» у типа «версия»: ребро — формальная
      // связь, витрина читает ОДНО свойство страницей (карточка операции
      // 8d542aba).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionType = createThoughtType(ndb, { name: 'версия' }, USER);
      const workType = createThoughtType(ndb, { name: 'работа' }, USER);
      const linkType = createLinkType(
        ndb,
        { name_forward: 'включает работы', name_reverse: 'включено в версию' },
        USER,
      );
      createTypeProperty(
        ndb,
        'thought_type',
        versionType.id,
        {
          key: 'включает работы',
          value_type: 'link',
          config: { link_type_id: linkType.id, direction: 'out' },
        },
        USER,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const version = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Версия 0.17.2',
          type_id: versionType.id,
        });
        const workA = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Работа A',
          type_id: workType.id,
        });
        const workB = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Работа B',
          type_id: workType.id,
        });
        for (const target of [workA.id, workB.id]) {
          await setPropertiesViaWrite(handle.client, ctx.networkId, version.id, {
            'включает работы': target,
          });
        }

        interface UsagePage {
          values: Array<{
            thought_id: string;
            title: string;
            type_id: string | null;
            active: boolean;
            marked_for_deletion: boolean;
            link_id: string;
            comment_id: string | null;
          }>;
          total: number;
          returned: number;
          has_more: boolean;
          next_offset: number | null;
        }
        const callUsage = async (args: Record<string, unknown>): Promise<UsagePage> => {
          const result = await handle.client.callTool({
            name: 'etn.thoughts.usage',
            arguments: { network_id: ctx.networkId, thought_id: version.id, ...args },
          });
          assert.equal(result.isError, undefined, toolText(result));
          return toolJson<UsagePage>(result);
        };

        // Конверт и состав строки; страница ведёт по всему списку.
        const firstPage = await callUsage({ property: 'включает работы', limit: 1 });
        assert.deepEqual(
          Object.keys(firstPage).sort(),
          ['has_more', 'next_offset', 'returned', 'total', 'values'],
          'конверт без thought_types/groups/holding_layers и эха property',
        );
        assert.equal(firstPage.total, 2);
        assert.equal(firstPage.returned, 1);
        assert.equal(firstPage.has_more, true);
        assert.equal(firstPage.next_offset, 1);
        assert.deepEqual(
          Object.keys(firstPage.values[0]!).sort(),
          ['active', 'comment_id', 'link_id', 'marked_for_deletion', 'thought_id', 'title', 'type_id'],
          'строка витрины (требование e12bc8ee)',
        );
        assert.equal(typeof firstPage.values[0]!.link_id, 'string');
        assert.equal(firstPage.values[0]!.comment_id, null);

        const secondPage = await callUsage({
          property: 'включает работы',
          limit: 1,
          offset: firstPage.next_offset,
        });
        assert.equal(secondPage.returned, 1);
        assert.equal(secondPage.has_more, false);
        assert.equal(secondPage.next_offset, null);
        assert.notEqual(
          secondPage.values[0]!.thought_id,
          firstPage.values[0]!.thought_id,
          'страницы не повторяют строк',
        );

        // Отборы и адресация имени/типа.
        assert.deepEqual(
          (await callUsage({ property: 'включено в версию' })).values,
          [],
          'обратное имя — входящая сторона у якоря',
        );
        assert.equal((await callUsage({ property: 'включает работы', keywords: 'Работа A' })).total, 1);
        assert.equal((await callUsage({ property: 'включает работы', type: ['работа'] })).total, 2);
        assert.equal(
          (await callUsage({ property: 'включает работы', type_id: [workType.id] })).total,
          2,
        );
        assert.equal(
          (await callUsage({ property: 'включает работы', value_ids: [workB.id] })).values[0]!.thought_id,
          workB.id,
        );
        assert.equal((await callUsage({ property: 'включает работы', active: 'any' })).total, 2);

        // Схема: `property` обязателен, `view` снят, `type_id` XOR `type`.
        const noProperty = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: { network_id: ctx.networkId, thought_id: version.id },
        });
        assert.equal(noProperty.isError, true, 'property обязателен');
        const viewParam = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: version.id,
            property: 'включает работы',
            view: 'compact',
          },
        });
        assert.equal(viewParam.isError, true, 'параметр view снят');
        const typeConflict = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: version.id,
            property: 'включает работы',
            type_id: [workType.id],
            type: ['работа'],
          },
        });
        assert.equal(typeConflict.isError, true, 'type_id XOR type');

        // Доменные ошибки адресации.
        const unknownProperty = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: version.id,
            property: 'нет такого свойства',
          },
        });
        assert.equal(unknownProperty.isError, true);
        assert.match(toolText(unknownProperty), /NOT_FOUND/);
        const structural = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: version.id,
            property: 'Родители',
          },
        });
        assert.equal(structural.isError, true);
        assert.match(toolText(structural), /VALIDATION_ERROR/);
        createNetworkProperty(ndb, { name: 'скаляр', value_type: 'text' }, USER);
        const scalar = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: version.id,
            property: 'скаляр',
          },
        });
        assert.equal(scalar.isError, true);
        assert.match(toolText(scalar), /VALIDATION_ERROR/);
        const missingAnchor = await handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: ctx.networkId,
            thought_id: randomUUID(),
            property: 'включает работы',
          },
        });
        assert.equal(missingAnchor.isError, true);
        assert.match(toolText(missingAnchor), /NOT_FOUND/);

        // Легаси-свойство-связь без `link_type_id` — пустая витрина, не ошибка.
        ndb
          .prepare(
            `INSERT INTO properties (id, layer_id, name, name_key, value_type, config,
                                     description, created_at, updated_at)
             VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', 'Легаси связь',
                     'легаси связь', 'link', NULL, NULL, '2024', '2024')`,
          )
          .run(randomUUID());
        const legacy = await callUsage({ property: 'Легаси связь' });
        assert.deepEqual(legacy.values, []);
        assert.equal(legacy.total, 0);

        // N4: etn.thoughts.get resolves thought_ref values to {id, title}.
        const refType = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thought_types (id, name, version, created_at, updated_at, created_by)
             VALUES (?, 'book', 1, '2024', '2024', 'u')`,
          )
          .run(refType);
        const refProp = randomUUID();
        ndb
          .prepare(
            `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
             VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', 'author', 'author', 'thought_ref', NULL, NULL, '2024', '2024')`,
          )
          .run(refProp);
        const seedRef = (title: string): string => {
          const id = randomUUID();
          ndb
            .prepare(
              `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                     version, created_at, created_by, updated_at, updated_by)
               VALUES (?, ?, ?, ?, 1, 0, 0, 1, '2024', 'u', '2024', 'u')`,
            )
            .run(id, title, title.toLowerCase(), refType);
          return id;
        };
        const author = seedRef('Автор');
        const book = seedRef('Книга');
        ndb
          .prepare(
            `INSERT INTO property_values (id, owner_type, owner_id, property_id, value_thought_ref, updated_at)
             VALUES (?, 'thought', ?, ?, ?, '2024')`,
          )
          .run(randomUUID(), book, refProp, author);
        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: book },
        });
        const thought = toolJson<{ properties: Array<{ value: unknown }> }>(got);
        assert.deepEqual(thought.properties[0]?.value, { id: author, title: 'Автор' });

        // A dangling ref (no SQL FK) resolves to {id, title: null}.
        const orphan = seedRef('Мысль без ссылки');
        ndb
          .prepare(
            `INSERT INTO property_values (id, owner_type, owner_id, property_id, value_thought_ref, updated_at)
             VALUES (?, 'thought', ?, ?, ?, '2024')`,
          )
          .run(randomUUID(), orphan, refProp, randomUUID());
        const gotOrphan = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: orphan },
        });
        const orphanThought = toolJson<{ properties: Array<{ value: unknown }> }>(gotOrphan);
        const dangling = orphanThought.properties[0]?.value as { id: string; title: string | null };
        assert.equal(typeof dangling.id, 'string');
        assert.equal(dangling.title, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('subgraph include_comments returns previews with truncation metadata (N5)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль с хронией',
        });
        const { id } = created;
        // 12 хронологических записей; последняя — длинная (проверка обрезки тела).
        for (let i = 0; i < 12; i++) {
          await addChronicleViaWrite(
            handle.client,
            ctx.networkId,
            id,
            i === 11 ? 'y'.repeat(2500) : `Запись ${i}`,
          );
        }

        const sub = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [id],
            radius: 0,
            include_comments: true,
          },
        });
        assert.equal(sub.isError, undefined, toolText(sub));
        const res = toolJson<{
          comments: Array<{
            thought_id: string;
            permanent: unknown;
            chronological: {
              entries: Array<{
                body_md: string;
                chars_returned: number;
                chars_total: number;
                truncated: boolean;
              }>;
              total: number;
              returned: number;
              truncated: boolean;
            };
          }>;
        }>(sub);
        const node = res.comments.find((c) => c.thought_id === id);
        assert.ok(node, 'comments array must contain the created thought');
        assert.equal(node.permanent, null);
        assert.equal(node.chronological.total, 12);
        assert.equal(node.chronological.returned, 10);
        assert.equal(node.chronological.truncated, true);
        const longEntry = node.chronological.entries.find((e) => e.truncated);
        assert.ok(longEntry, 'the long entry must be among the returned previews');
        assert.equal(longEntry.chars_total, 2500);
        assert.equal(longEntry.chars_returned, 2000);
        assert.equal(longEntry.body_md.length, 2000);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('subgraph max_chars shrinks comment previews when only comment bodies overflow (O13)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Build a small graph: 2 children of HOME with a long permanent
        // comment AND a long chronological entry. The topology is tiny, so a
        // moderate `max_chars` forces the preview-shortening step without
        // dropping any node. (С 0.8.3 базовое превью permanent — 600 символов,
        // поэтому объём набирается ещё и хронологией с её базовыми 2000.)
        const ids: string[] = [];
        for (let i = 0; i < 2; i++) {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: `Узел ${i}`,
            link: { direction: 'parent', target_thought_id: ctx.homeId },
            // Permanent preview body of ~3000 chars on every node.
            comment: { body_md: 'z'.repeat(3000) },
          });
          await addChronicleViaWrite(
            handle.client,
            ctx.networkId,
            created.id,
            'y'.repeat(2500),
            '2026-09-23',
          );
          ids.push(created.id);
        }

        const sub = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [ctx.homeId],
            radius: 1,
            include_comments: true,
            max_chars: 5000,
          },
        });
        assert.equal(sub.isError, undefined, toolText(sub));
        const res = toolJson<{
          nodes: Array<{ id: string }>;
          edges: Array<unknown>;
          truncated: boolean;
          reason: string | null;
          budget?: {
            max_chars: number;
            original_chars: number;
            final_chars: number;
            steps: string | null;
          };
          comments: Array<{
            thought_id: string;
            permanent: { body_md: string } | null;
            chronological: { entries: Array<{ body_md: string }> };
          }>;
        }>(sub);

        // All topology preserved — preview shrinking was enough on its own.
        assert.equal(res.nodes.length, 3);
        assert.equal(res.truncated, true);
        assert.equal(res.reason, 'max_chars_preview');
        assert.ok(res.budget !== undefined, 'budget diagnostics must be reported');
        assert.equal(res.budget.max_chars, 5000);
        assert.ok(res.budget.original_chars > res.budget.final_chars);
        assert.ok(res.budget.final_chars <= 5000);
        for (const c of res.comments) {
          if (c.permanent !== null) {
            assert.ok(
              c.permanent.body_md.length <= 500,
              `permanent body for ${c.thought_id} must be trimmed to the budget floor (got ${c.permanent.body_md.length})`,
            );
          }
          for (const entry of c.chronological.entries) {
            assert.ok(
              entry.body_md.length <= 500,
              `chronological body for ${c.thought_id} must be trimmed to the budget floor (got ${entry.body_md.length})`,
            );
          }
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('subgraph max_chars drops farthest nodes when preview shrinking is not enough (O13)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Build a chain home → a → b → c → d (depth 1 only — every link is
        // parent→child). With `radius: 2` we collect the whole chain.
        let lastId = ctx.homeId;
        const chain: string[] = [];
        for (let i = 0; i < 4; i++) {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: `Цепь ${i}`,
            link: { direction: 'parent', target_thought_id: lastId },
            // Big comment body to inflate the JSON.
            comment: { body_md: 'q'.repeat(1500) },
          });
          const id = created.id;
          chain.push(id);
          lastId = id;
        }

        // Pick a budget well below what the shrunk-previews payload weighs,
        // forcing the node-drop step.
        const sub = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [ctx.homeId],
            radius: 4,
            include_comments: true,
            max_chars: 1500,
          },
        });
        assert.equal(sub.isError, undefined, toolText(sub));
        const res = toolJson<{
          nodes: Array<{ id: string }>;
          edges: Array<{ source_id: string; target_id: string }>;
          truncated: boolean;
          reason: string | null;
          budget?: { max_chars: number; final_chars: number; steps: string | null };
          comments: Array<{ thought_id: string }>;
        }>(sub);

        assert.equal(res.truncated, true);
        assert.equal(res.reason, 'max_chars_nodes');
        assert.ok(res.budget !== undefined);
        assert.ok(res.budget.final_chars <= 1500);

        // Seed must survive; the farthest node must be the first dropped.
        assert.ok(res.nodes.some((n) => n.id === ctx.homeId));
        assert.equal(
          res.nodes.some((n) => n.id === chain[3]),
          false,
          'the farthest chain node must be dropped first',
        );

        // Surviving edges must reference surviving nodes only.
        const surviving = new Set(res.nodes.map((n) => n.id));
        for (const edge of res.edges) {
          assert.ok(
            surviving.has(edge.source_id) && surviving.has(edge.target_id),
            `edge ${edge.source_id} → ${edge.target_id} must reference surviving nodes`,
          );
        }
        // Surviving comment slots must reference surviving nodes only.
        for (const c of res.comments) {
          assert.ok(surviving.has(c.thought_id), `comment slot for dropped node ${c.thought_id}`);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('subgraph without max_chars reports reason=null (O13 default)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sub = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: { network_id: ctx.networkId, seed_ids: [ctx.homeId], radius: 0 },
        });
        assert.equal(sub.isError, undefined, toolText(sub));
        const res = toolJson<{
          truncated: boolean;
          reason: string | null;
          budget?: unknown;
        }>(sub);
        assert.equal(res.truncated, false);
        assert.equal(res.reason, null);
        assert.equal(res.budget, undefined, 'budget diagnostics must be absent without max_chars');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('read tools attach type catalogues with names and descriptions (N6)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed a thought type and a link type with AI-facing descriptions
      // (direct inserts — no MCP tool creates types).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thought_types (id, name, description, version, created_at, updated_at, created_by)
           VALUES (?, 'ошибка', 'Дефект: воспроизведение, ожидание, факт', 1, '2024', '2024', 'u')`,
        )
        .run(thoughtTypeId);
      const linkTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO link_types (id, name_forward, name_reverse, description, version, created_at, updated_at, created_by)
           VALUES (?, 'блокирует', 'заблокирован', 'Блокировка: A не даёт завершить B', 1, '2024', '2024', 'u')`,
        )
        .run(linkTypeId);
      // Свойство-связь того же типа: обратное имя адресует ребро HOME → мысль
      // (прежний `links[]` с `direction: parent`, задача b6c867d4).
      createNetworkProperty(
        ndb,
        { name: 'блокирует', value_type: 'link', config: { link_type_id: linkTypeId } },
        ctx.adminId,
      );
      // NB: do not close — openNetworkDb caches the connection shared with the MCP server.

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Баг: фокус',
          type_id: thoughtTypeId,
          properties: { 'заблокирован': ctx.homeId },
        });
        const { id } = created;

        // subgraph: both catalogues, keyed by the ids used in nodes/edges.
        const sub = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: { network_id: ctx.networkId, seed_ids: [ctx.homeId], radius: 1 },
        });
        const sg = toolJson<{
          nodes: Array<{ id: string; type_id: string | null }>;
          edges: Array<{ type_id: string | null }>;
          thought_types: Record<string, { id: string; name: string; icon: string | null }>;
          link_types: Record<string, { id: string; name_forward: string; name_reverse: string }>;
        }>(sub);
        assert.ok(sg.thought_types[thoughtTypeId], 'thought type of a node must be catalogued');
        assert.equal(sg.thought_types[thoughtTypeId]?.name, 'ошибка');
        assert.equal(sg.thought_types[thoughtTypeId]?.id, thoughtTypeId);
        // 0.8.3: справочник списка худой — AI-описания не дублируются,
        // полный каталог типов отдаёт `etn.types.list`.
        assert.equal('description' in (sg.thought_types[thoughtTypeId] ?? {}), false);
        assert.ok(sg.link_types[linkTypeId], 'link type of an edge must be catalogued');
        assert.equal(sg.link_types[linkTypeId]?.name_forward, 'блокирует');
        assert.equal(sg.link_types[linkTypeId]?.name_reverse, 'заблокирован');
        assert.equal('description' in (sg.link_types[linkTypeId] ?? {}), false);

        // neighbors: the neighbour's link_type_id resolves through the catalogue.
        const neigh = await handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: { network_id: ctx.networkId, thought_id: ctx.homeId, dir: 'children' },
        });
        const nb = toolJson<{
          neighbors: Array<{ link_type_id: string | null; type_id: string | null }>;
          link_types: Record<string, unknown>;
          thought_types: Record<string, unknown>;
        }>(neigh);
        assert.equal(nb.neighbors[0]?.link_type_id, linkTypeId);
        assert.ok(nb.link_types[linkTypeId]);
        assert.ok(nb.thought_types[thoughtTypeId]);

        // parents — та же таблица по фактическим типам найденных соседей
        // (0.17.2, аудит): типизированный родитель обязан попасть в
        // `thought_types`, как и типизированный ребёнок выше. HOME по умолчанию
        // без типа, поэтому типизируем его напрямую (MCP-инструмента нет).
        ndb.prepare('UPDATE thoughts SET type_id = ? WHERE id = ?').run(thoughtTypeId, ctx.homeId);
        const up = await handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: { network_id: ctx.networkId, thought_id: id, dir: 'parents' },
        });
        assert.equal(up.isError, undefined, toolText(up));
        const upRes = toolJson<{
          neighbors: Array<{ id: string; type_id: string | null }>;
          thought_types: Record<string, { id: string; name: string }>;
        }>(up);
        assert.ok(upRes.neighbors.some((n) => n.id === ctx.homeId), 'HOME — родитель');
        assert.ok(
          upRes.thought_types[thoughtTypeId],
          `parents: тип соседа обязан быть в thought_types\n${toolText(up)}`,
        );
        assert.equal(upRes.thought_types[thoughtTypeId]?.name, 'ошибка');
        // Вернуть HOME без типа — он не должен попасть в последующие счётчики.
        ndb.prepare('UPDATE thoughts SET type_id = NULL WHERE id = ?').run(ctx.homeId);

        // query and path: thought_types catalogue present and resolved.
        const q = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: { network_id: ctx.networkId, count: true, type_id: [thoughtTypeId] },
        });
        const qr = toolJson<{ total: number; thought_types: Record<string, { name: string }> }>(q);
        assert.equal(qr.total, 1);
        assert.equal(qr.thought_types[thoughtTypeId]?.name, 'ошибка');

        const p = await callOp(handle.client, 'thoughts.path', { network_id: ctx.networkId, from_id: ctx.homeId, to_id: id });
        const pr = toolJson<{ path: string[] | null; thought_types: Record<string, unknown> }>(p);
        assert.ok(pr.thought_types[thoughtTypeId]);

        // `etn.thoughts.usage` больше не отдаёт `thought_types`: с 0.17.2
        // (задача efb6feea) это витрина значений одного свойства-связи, её
        // строка — адреса и состояние цели; справочник типов у витрины снят.
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.comments.get returns the full text by comment id and by thought id (N7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const longBody = 'z'.repeat(3000);
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль с большим комментарием',
        });
        const { id } = created;
        const perm = await upsertPermanentViaWrite(handle.client, ctx.networkId, id, longBody);
        const permId = perm.id;

        // By comment_id: the complete body_md, no truncation.
        const byId = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, comment_id: permId },
        });
        assert.equal(byId.isError, undefined, toolText(byId));
        const full = toolJson<{ id: string; kind: string; body_md: string }>(byId);
        assert.equal(full.id, permId);
        assert.equal(full.kind, 'permanent');
        assert.equal(full.body_md, longBody);

        // By thought_id: the thought's permanent comment.
        const byThought = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, thought_id: id },
        });
        const tp = toolJson<{
          thought_id: string;
          permanent: { id: string; body_md: string } | null;
        }>(byThought);
        assert.equal(tp.thought_id, id);
        assert.equal(tp.permanent?.id, permId);
        assert.equal(tp.permanent?.body_md, longBody);

        // meta.permanent now carries the comment id, so the agent can follow up.
        // Задача 3ea09a54 «Условная обрезка текстов в ответах MCP»: для
        // `etn.thoughts.get` обрезка отключена, форма full
        // (`PermanentCommentFull`) — без `chars_*`/`truncated`/`chars_total`.
        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: id },
        });
        const thought = toolJson<{
          meta: {
            permanent:
              | {
                  id: string;
                  body_md: string;
                  valid_from: string;
                  created_at: string;
                  updated_at: string;
                }
              | null;
          };
        }>(got);
        assert.ok(thought.meta.permanent !== null, 'permanent должен быть');
        assert.equal(thought.meta.permanent.id, permId);
        // Полный текст — без обрезки (3000 символов > COMMENT_PREVIEW_CHARS).
        assert.equal(thought.meta.permanent.body_md, longBody);
        assert.equal(
          (thought.meta.permanent as unknown as { truncated?: boolean }).truncated,
          undefined,
          'поле truncated отсутствует в full-форме',
        );
        assert.equal(
          (thought.meta.permanent as unknown as { chars_returned?: number }).chars_returned,
          undefined,
          'поле chars_returned отсутствует',
        );
        assert.equal(
          (thought.meta.permanent as unknown as { chars_total?: number }).chars_total,
          undefined,
          'поле chars_total отсутствует',
        );

        // Exactly one of comment_id / thought_id is required.
        const bad = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(bad.isError, true);
        assert.match(toolText(bad), /exactly one/);

        // Unknown comment id → NOT_FOUND.
        const missing = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, comment_id: 'no-such-comment' },
        });
        assert.equal(missing.isError, true);
        assert.match(toolText(missing), /NOT_FOUND/);

        // A thought without a permanent comment → { thought_id, permanent: null }.
        const bare = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль без комментария',
        });
        const bareId = bare.id;
        const none = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, thought_id: bareId },
        });
        const noPerm = toolJson<{ permanent: unknown }>(none);
        assert.equal(noPerm.permanent, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.comments.update edits and etn.comments.delete removes a comment', async () => {
    const ctx = await buildMcpContext();
    let thoughtId = '';
    let commentId = '';
    try {
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event) => {
        events.push(event as unknown as AnyRealtimeEvent);
      });
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Мысль с правкой хронологии',
          });
          thoughtId = created.id;

          const upserted = await callWrite(handle.client, ctx.networkId, [
            {
              thought_id: thoughtId,
              chronicle: [
                { title: 'Запись', body_md: 'Первоначальный текст', valid_from: '2026-08-01' },
              ],
            },
          ]);
          commentId = upserted.items[0]!.chronicle![0]!.id;

          // Patch body + title with optimistic concurrency.
          const updated = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { body_md: 'Исправленный текст', title: 'Запись (правка)' },
              expected_version: 1,
            },
          });
          assert.equal(updated.isError, undefined, toolText(updated));
          assert.equal(toolJson<{ version: number }>(updated).version, 2);

          const got = await handle.client.callTool({
            name: 'etn.comments.get',
            arguments: { network_id: ctx.networkId, comment_id: commentId },
          });
          const after = toolJson<{
            body_md: string;
            title: string | null;
            valid_from: string;
            version: number;
          }>(got);
          assert.equal(after.body_md, 'Исправленный текст');
          assert.equal(after.title, 'Запись (правка)');
          assert.equal(after.valid_from, '2026-08-01T00:00:00.000Z');
          assert.equal(after.version, 2);

          // Stale expected_version → VERSION_CONFLICT.
          const conflict = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { body_md: 'Никогда' },
              expected_version: 1,
            },
          });
          assert.equal(conflict.isError, true);
          assert.match(toolText(conflict), /VERSION_CONFLICT/);

          // Empty changes are rejected by the schema.
          const emptyChanges = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: { network_id: ctx.networkId, comment_id: commentId, changes: {} },
          });
          assert.equal(emptyChanges.isError, true);

          // Unknown comment id → NOT_FOUND.
          const missing = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: 'no-such-comment',
              changes: { body_md: 'Никогда' },
            },
          });
          assert.equal(missing.isError, true);
          assert.match(toolText(missing), /NOT_FOUND/);

          // Delete, then the comment is gone.
          const deleted = await callOp(handle.client, 'comments.delete', { network_id: ctx.networkId, comment_id: commentId, expected_version: 2 }, true);
          assert.equal(deleted.isError, undefined, toolText(deleted));
          assert.equal(toolJson<{ version: number }>(deleted).version, 0);

          const gone = await handle.client.callTool({
            name: 'etn.comments.get',
            arguments: { network_id: ctx.networkId, comment_id: commentId },
          });
          assert.equal(gone.isError, true);
          assert.match(toolText(gone), /NOT_FOUND/);

          const missingDelete = await callOp(handle.client, 'comments.delete', { network_id: ctx.networkId, comment_id: commentId }, true);
          assert.equal(missingDelete.isError, true);
          assert.match(toolText(missingDelete), /NOT_FOUND/);
        } finally {
          await handle.close();
        }

        // Participants saw the same catalogue events as for human edits.
        const types = events.map((e) => e.type);
        assert.ok(types.includes('comment.updated'), `events: ${types.join(',')}`);
        // Событие обновления несёт владельца и вид комментария — нужно точечным
        // подписчикам (документ публикации, замечания 6 и блокер приёмки
        // b02ef1cf): по `kind` клиент отличает постоянный комментарий мысли от
        // хроно-записи и не подменяет текст блока.
        assert.ok(thoughtId !== '', 'мысль-владелец известна');
        for (const evt of events.filter((e) => e.type === 'comment.updated')) {
          assert.equal(
            (evt.data as { owner_id?: string }).owner_id,
            thoughtId,
            'comment.updated несёт owner_id владельца',
          );
          assert.equal(
            (evt.data as { kind?: string }).kind,
            'chronological',
            'comment.updated несёт kind комментария',
          );
        }
        assert.ok(types.includes('comment.deleted'), `events: ${types.join(',')}`);
        const deletedEvent = events.find((e) => e.type === 'comment.deleted');
        assert.ok(deletedEvent !== undefined);
        assert.equal(deletedEvent.data.id, commentId);
        assert.equal(deletedEvent.data.owner_id, thoughtId);
      } finally {
        unsubscribe();
      }

      // Both mutating calls landed in audit_log.
      const actions = ctx.sys.queryAudit({ category: 'data' }).map((a) => a.action);
      assert.ok(actions.includes('etn.comments.update'));
      assert.ok(actions.includes('etn.comments.delete'));
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('8e34b02f: etn.comments.update заменяет цели хроно-записи, отдаёт targets и одно событие', async () => {
    const ctx = await buildMcpContext();
    try {
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event) => {
        events.push(event as unknown as AnyRealtimeEvent);
      });
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const t1 = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель 1' });
          const t2 = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель 2' });
          const t3 = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Цель 3' });
          const upserted = await callWrite(handle.client, ctx.networkId, [
            {
              thought_id: t1.id,
              chronicle: [
                { title: 'Запись', body_md: 'Исходный текст', valid_from: '2026-08-01' },
              ],
            },
          ]);
          const commentId = upserted.items[0]!.chronicle![0]!.id;
          events.length = 0;

          // Текст и targets одним вызовом: версия +1, ответ несёт итоговый targets.
          const updated = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { body_md: 'Новый текст', targets: [t2.id, t3.id] },
              expected_version: 1,
            },
          });
          assert.equal(updated.isError, undefined, toolText(updated));
          const result = toolJson<{
            id: string;
            version: number;
            targets: Array<{ owner_type: string; owner_id: string }>;
            request_id?: string;
          }>(updated);
          assert.equal(result.id, commentId);
          assert.equal(result.version, 2, 'текст и targets — одна версия');
          assert.equal(typeof result.request_id, 'string');
          assert.deepEqual(result.targets, [
            { owner_type: 'thought', owner_id: t2.id },
            { owner_type: 'thought', owner_id: t3.id },
          ]);

          const got = toolJson<{
            body_md: string;
            owner_id: string;
            version: number;
            targets: Array<{ owner_type: string; owner_id: string }>;
          }>(
            await handle.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, comment_id: commentId },
            }),
          );
          assert.equal(got.body_md, 'Новый текст');
          assert.equal(got.owner_id, t2.id, 'первый элемент targets — первичный владелец');
          assert.deepEqual(got.targets, result.targets);
          assert.equal(got.version, 2);

          const updatedEvents = events.filter((e) => e.type === 'comment.updated');
          assert.equal(updatedEvents.length, 1, 'одно событие comment.updated на вызов');
          const data = updatedEvents[0]!.data as {
            id: string;
            owner_id: string;
            owner_type: string;
            kind: string;
            version: number;
            changes: Record<string, unknown>;
          };
          assert.equal(data.id, commentId);
          assert.equal(data.owner_id, t2.id);
          assert.equal(data.owner_type, 'thought');
          assert.equal(data.kind, 'chronological');
          assert.equal(data.version, 2);
          assert.deepEqual(data.changes, {
            body_md: 'Новый текст',
            targets: [
              { owner_type: 'thought', owner_id: t2.id },
              { owner_type: 'thought', owner_id: t3.id },
            ],
          });
          // Форма `changes.targets` — как у REST-события привязки цели: CommentTarget[].
          assert.deepEqual(data.changes.targets, result.targets);

          // Только targets — это поле (changes не пуст); событие несёт только targets.
          events.length = 0;
          const onlyTargets = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { targets: [t1.id] },
              expected_version: 2,
            },
          });
          assert.equal(onlyTargets.isError, undefined, toolText(onlyTargets));
          const onlyResult = toolJson<{
            version: number;
            targets: Array<{ owner_type: string; owner_id: string }>;
          }>(onlyTargets);
          assert.equal(onlyResult.version, 3);
          assert.deepEqual(onlyResult.targets, [{ owner_type: 'thought', owner_id: t1.id }]);
          const onlyEvents = events.filter((e) => e.type === 'comment.updated');
          assert.equal(onlyEvents.length, 1);
          assert.deepEqual((onlyEvents[0]!.data as { changes: unknown }).changes, {
            targets: [{ owner_type: 'thought', owner_id: t1.id }],
          });

          // `[]` возвращает запись в HOME.
          const homeUpdate = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { targets: [] },
              expected_version: 3,
            },
          });
          assert.equal(homeUpdate.isError, undefined, toolText(homeUpdate));
          const homeResult = toolJson<{
            version: number;
            targets: Array<{ owner_type: string; owner_id: string }>;
          }>(homeUpdate);
          assert.equal(homeResult.version, 4);
          assert.deepEqual(homeResult.targets, [
            { owner_type: 'thought', owner_id: ctx.homeId },
          ]);

          // changes остаётся строгим: неизвестный ключ — ошибка схемы.
          const unknownKey = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { body_md: 'Новый текст', bogus: true },
              expected_version: 4,
            },
          });
          assert.equal(unknownKey.isError, true, 'неизвестный ключ в changes обязан отвергаться');

          // targets — только непустые строки: число отвергается схемой.
          const nonString = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { body_md: 'Новый текст', targets: [123] },
              expected_version: 4,
            },
          });
          assert.equal(nonString.isError, true, 'не-строка в targets обязана отвергаться');

          // targets — массив непустых строк: пустая строка отвергается схемой.
          const emptyTarget = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: { targets: [''] },
              expected_version: 4,
            },
          });
          assert.equal(emptyTarget.isError, true, 'пустая строка в targets обязана отвергаться');

          // Пустой changes недопустим: targets — поле, но только когда присутствует.
          const emptyChanges = await handle.client.callTool({
            name: 'etn.comments.update',
            arguments: {
              network_id: ctx.networkId,
              comment_id: commentId,
              changes: {},
              expected_version: 4,
            },
          });
          assert.equal(emptyChanges.isError, true, 'пустой changes обязан отвергаться');

          // Отвергнутые вызовы не изменили комментарий.
          const finalGot = toolJson<{
            version: number;
            body_md: string;
            targets: Array<{ owner_type: string; owner_id: string }>;
          }>(
            await handle.client.callTool({
              name: 'etn.comments.get',
              arguments: { network_id: ctx.networkId, comment_id: commentId },
            }),
          );
          assert.equal(finalGot.version, 4);
          assert.equal(finalGot.body_md, 'Новый текст');
          assert.deepEqual(finalGot.targets, [
            { owner_type: 'thought', owner_id: ctx.homeId },
          ]);
        } finally {
          await handle.close();
        }
      } finally {
        unsubscribe();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('51a1f579: etn.comments.update targets при полном наборе и несуществующей цели — NOT_FOUND раньше лимита', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // 100 существующих мыслей-целей — прямо в БД, как в прочих тестах MCP.
      const targetIds: string[] = [];
      for (let i = 0; i < 100; i += 1) {
        const id = randomUUID();
        targetIds.push(id);
        ndb
          .prepare(
            `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                   version, created_at, created_by, updated_at, updated_by)
             VALUES (?, ?, ?, NULL, 1, 0, 0, 1, '2024', ?, '2024', ?)`,
          )
          .run(id, `Цель ${i}`, `цель ${i}`, ctx.adminId, ctx.adminId);
      }
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Владелец записи',
        });
        const upserted = await callWrite(handle.client, ctx.networkId, [
          {
            thought_id: owner.id,
            chronicle: [
              { title: 'Запись', body_md: 'Исходный текст', valid_from: '2026-08-01' },
            ],
          },
        ]);
        const commentId = upserted.items[0]!.chronicle![0]!.id;

        // 100 существующих + 1 несуществующая = 101: существование целей
        // проверяется до лимита → NOT_FOUND (единый порядок с REST-маршрутом
        // целей; спека cb6718dd порядок не задаёт — решение 51a1f579).
        const res = await handle.client.callTool({
          name: 'etn.comments.update',
          arguments: {
            network_id: ctx.networkId,
            comment_id: commentId,
            changes: { targets: [...targetIds, randomUUID()] },
            expected_version: 1,
          },
        });
        assert.equal(res.isError, true, toolText(res));
        const text = toolText(res);
        assert.match(text, /NOT_FOUND/, `ожидался NOT_FOUND, получено: ${text}`);
        assert.ok(!text.includes('VALIDATION_ERROR'), `лимит не должен срабатывать раньше: ${text}`);

        // Запись и версия не изменились.
        const got = toolJson<{
          version: number;
          targets: Array<{ owner_type: string; owner_id: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.comments.get',
            arguments: { network_id: ctx.networkId, comment_id: commentId },
          }),
        );
        assert.equal(got.version, 1);
        assert.deepEqual(got.targets, [{ owner_type: 'thought', owner_id: owner.id }]);

        // Контроль: 101 существующая цель — по-прежнему VALIDATION_ERROR лимита.
        const extra = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                   version, created_at, created_by, updated_at, updated_by)
             VALUES (?, 'Цель 100', 'цель 100', NULL, 1, 0, 0, 1, '2024', ?, '2024', ?)`,
          )
          .run(extra, ctx.adminId, ctx.adminId);
        const over = await handle.client.callTool({
          name: 'etn.comments.update',
          arguments: {
            network_id: ctx.networkId,
            comment_id: commentId,
            changes: { targets: [...targetIds, extra] },
            expected_version: 1,
          },
        });
        assert.equal(over.isError, true, toolText(over));
        assert.match(toolText(over), /VALIDATION_ERROR/, toolText(over));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list returns both catalogues with hierarchy and effective properties (O4)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const parentType = createThoughtType(ndb, { name: 'Проект' }, ctx.adminId);
      const deadlineProp = createTypeProperty(ndb, 'thought_type', parentType.id, {
        key: 'дедлайн',
        value_type: 'date',
        required: true,
        description: 'крайний срок реализации, ISO-дата',
      }, USER);
      const childType = createThoughtType(
        ndb,
        { name: 'Подпроект', parent_id: parentType.id },
        ctx.adminId,
      );
      // The child overrides the inherited description (task «Добавить
      // описание (description) к определениям свойств типов»).
      setTypePropertyDescriptionOverride(
        ndb,
        'thought_type',
        childType.id,
        deadlineProp.id,
        'срок передачи подпроекта в тестирование', USER);

      const parentLinkType = createLinkType(
        ndb,
        { name_forward: 'содержит', name_reverse: 'входит в' },
        ctx.adminId,
      );
      // NB: do not close — openNetworkDb caches the connection shared with the MCP server.

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(listed.isError, undefined, toolText(listed));
        const result = toolJson<{
          thought_types: Array<{
            id: string;
            name: string;
            parent_id: string | null;
            is_root: boolean;
            properties: Array<{
              key: string;
              inherited: boolean;
              description: string | null;
            }>;
          }>;
          link_types: Array<{ id: string; name_forward: string; name_reverse: string }>;
        }>(listed);

        const parentEntry = result.thought_types.find((t) => t.id === parentType.id);
        const childEntry = result.thought_types.find((t) => t.id === childType.id);
        assert.ok(parentEntry, 'parent type must be listed');
        assert.ok(childEntry, 'child type must be listed');
        assert.equal(childEntry.parent_id, parentType.id);
        // The child inherits the parent's property (L21) as an effective one.
        const inherited = childEntry.properties.find((p) => p.key === 'дедлайн');
        assert.ok(inherited, 'child must see the inherited property');
        assert.equal(inherited.inherited, true);
        // 0.8.3: сервисные поля привязки (defined_on/owner_*/overridden_here/
        // description_overridden) в ответе не отдаются.
        assert.equal('defined_on' in inherited, false);
        assert.equal('owner_id' in inherited, false);
        assert.equal('description_overridden' in inherited, false);
        // The effective description of the child is ITS override.
        assert.equal(inherited.description, 'срок передачи подпроекта в тестирование');
        // The parent's own definition is not marked inherited.
        const ownDef = parentEntry.properties.find((p) => p.key === 'дедлайн');
        assert.ok(ownDef);
        assert.equal(ownDef.inherited, false);
        assert.equal(ownDef.description, 'крайний срок реализации, ISO-дата');

        const linkEntry = result.link_types.find((t) => t.id === parentLinkType.id);
        assert.ok(linkEntry, 'link type must be listed');
        assert.equal(linkEntry.name_forward, 'содержит');
        assert.equal(linkEntry.name_reverse, 'входит в');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list scope returns a single catalogue (0.4.3)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      createThoughtType(ndb, { name: 'Заметка' }, ctx.adminId);
      createLinkType(ndb, { name_forward: 'ссылается', name_reverse: 'ссылка' }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const linksOnly = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'links' },
        });
        assert.equal(linksOnly.isError, undefined, toolText(linksOnly));
        const linksJson = toolJson<{
          thought_types?: Array<{ id: string }>;
          link_types: Array<{ id: string; name_forward: string }>;
        }>(linksOnly);
        assert.equal(linksJson.thought_types, undefined, 'thought_types must be omitted');
        assert.ok(linksJson.link_types.length >= 1, 'link catalogue must be present');

        const thoughtsOnly = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'thoughts' },
        });
        assert.equal(thoughtsOnly.isError, undefined, toolText(thoughtsOnly));
        const thoughtsJson = toolJson<{
          thought_types: Array<{ id: string }>;
          link_types?: Array<{ id: string }>;
        }>(thoughtsOnly);
        assert.equal(thoughtsJson.link_types, undefined, 'link_types must be omitted');
        assert.ok(thoughtsJson.thought_types.length >= 1, 'thought catalogue must be present');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.list exposes description/when_to_use/has_structure (O5)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Fill the four markdown fields directly through the system DB so the
      // test does not depend on a (yet-to-exist) MCP wrapper for PATCH /networks.
      const current = ctx.sys.getNetworkById(ctx.networkId);
      assert.ok(current);
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current!.display_name,
        description: 'Назначение сети',
        when_to_use: 'Coding → conventions',
        conventions: null,
        examples: null,
        type_roles: {},
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await callOp(handle.client, 'networks.list', {});
        assert.equal(listed.isError, undefined, toolText(listed));
        const data = toolJson<Array<{
          id: string;
          description: string | null;
          when_to_use: string | null;
          has_structure: boolean;
          // These two must NOT be present in the compact list (O5).
          conventions?: unknown;
          examples?: unknown;
          type_roles?: unknown;
        }>>(listed);
        assert.equal(data.length, 1);
        const item = data[0]!;
        assert.equal(item.id, ctx.networkId);
        assert.equal(item.description, 'Назначение сети');
        assert.equal(item.when_to_use, 'Coding → conventions');
        assert.equal(item.has_structure, false);
        assert.equal(item.conventions, undefined);
        assert.equal(item.examples, undefined);
        assert.equal(item.type_roles, undefined);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.list/structure отдают first_day_of_week; значение = GET /networks/:id (8eaeba9a)', async () => {
    const rest = await buildRestContext();
    const mcp = await buildMcpContext({
      dataDir: rest.dataDir,
      networkId: rest.networkId,
      systemDb: rest.sys,
    });
    const handle = await connectMcpClient(mcp, rest.adminKey);
    try {
      // Одна настройка в системной БД — источник для обоих фасадов.
      const current = rest.sys.getNetworkById(rest.networkId)!;
      rest.sys.updateNetwork(rest.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: current.type_roles,
        first_day_of_week: 7,
      });

      // Эталон — REST GET /networks/:id.
      const restGet = await rest.app.inject({
        method: 'GET',
        url: `/api/v1/networks/${rest.networkId}`,
        headers: authHeaders(rest),
      });
      assert.equal(restGet.statusCode, 200, JSON.stringify(restGet.json()));
      const expected = (restGet.json().data as { first_day_of_week: number }).first_day_of_week;
      assert.equal(expected, 7);

      // MCP networks.list.
      const listed = await callOp(handle.client, 'networks.list', {});
      assert.equal(listed.isError, undefined, toolText(listed));
      const items = toolJson<Array<{ id: string; first_day_of_week?: number }>>(listed);
      const mine = items.find((i) => i.id === rest.networkId);
      assert.ok(mine !== undefined, 'сеть ключа присутствует в networks.list');
      assert.equal(mine!.first_day_of_week, expected, 'networks.list = GET /networks/:id');

      // MCP networks.structure (обе ветки: со структурой и без).
      const structure = await handle.client.callTool({
        name: 'etn.networks.structure',
        arguments: { network_id: rest.networkId },
      });
      assert.equal(structure.isError, undefined, toolText(structure));
      const structureData = toolJson<{ first_day_of_week?: number }>(structure);
      assert.equal(structureData.first_day_of_week, expected, 'networks.structure = GET /networks/:id');
    } finally {
      await handle.close();
      await closeMcpContext(mcp, {
        dataDir: rest.dataDir,
        networkId: rest.networkId,
        systemDb: rest.sys,
      });
      await closeRestContext(rest);
    }
  });

  it('firstTwoNonEmptyLines: пустые и пробельные строки не считаются (771464c7)', () => {
    assert.equal(firstTwoNonEmptyLines(null), null);
    assert.equal(firstTwoNonEmptyLines(''), null);
    assert.equal(firstTwoNonEmptyLines(' \n\t\n  '), null);
    assert.equal(firstTwoNonEmptyLines('Одна строка'), 'Одна строка');
    assert.equal(
      firstTwoNonEmptyLines('\n\nПервая\nВторая\nТретья'),
      'Первая\nВторая',
      'берутся ровно две первые непустые строки',
    );
    assert.equal(
      firstTwoNonEmptyLines('Первая\r\n \r\nВторая'),
      'Первая\nВторая',
      'CRLF и пробельная строка не мешают проекции',
    );
    // Дельта проверки 20c704a7: одиночный `\r` — тоже перевод строки, как в
    // `response-projection` (там `\r\n?` нормализуется до `\n`).
    assert.equal(
      firstTwoNonEmptyLines('Первая\rВторая'),
      'Первая\nВторая',
      'одиночный CR считается границей строк',
    );
    assert.equal(
      firstTwoNonEmptyLines('Первая\r\nВторая\rТретья'),
      'Первая\nВторая',
      'смешанные CRLF/CR/LF дают те же две первые строки',
    );
  });

  it('etn.networks.list — постоянный инструмент: 10 полей и две первые непустые строки (20c704a7)', async () => {
    const rest = await buildRestContext();
    const mcp = await buildMcpContext({
      dataDir: rest.dataDir,
      networkId: rest.networkId,
      systemDb: rest.sys,
    });
    const handle = await connectMcpClient(mcp, rest.adminKey);
    try {
      // Полные тексты в данных; проекция — только в MCP-списке.
      const fullDescription =
        '\n  \nПервая строка назначения.\n\n \t \nВторая строка назначения.\n' +
        'Третья строка — за пределами списка.';
      const fullWhenToUse = 'Coding → conventions';
      const current = rest.sys.getNetworkById(rest.networkId)!;
      rest.sys.updateNetwork(rest.networkId, {
        displayName: current.display_name,
        description: fullDescription,
        when_to_use: fullWhenToUse,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: current.type_roles,
      });

      const result = await handle.client.callTool({
        name: 'etn.networks.list',
        arguments: {},
      });
      assert.equal(result.isError, undefined, toolText(result));
      const rows = toolJson<Array<Record<string, unknown>>>(result);
      assert.equal(rows.length, 1);
      const row = rows[0]!;
      // Дополнение к DoD 12.12.2026: ровно 10 полей, `my_focus_thought_id`
      // (клиентское состояние) в MCP-строку не входит.
      assert.deepEqual(
        Object.keys(row).sort(),
        [
          'id',
          'display_name',
          'owner',
          'role',
          'members_count',
          'description',
          'when_to_use',
          'has_structure',
          'first_day_of_week',
          'language',
        ].sort(),
        'строка MCP-списка — ровно 10 полей, без my_focus_thought_id',
      );
      assert.deepEqual(
        Object.keys(row.owner as Record<string, unknown>).sort(),
        ['display_name', 'id'],
        'owner — ровно { id, display_name }',
      );
      assert.equal(
        row.description,
        'Первая строка назначения.\nВторая строка назначения.',
        'description — первые две непустые строки',
      );
      assert.equal(row.when_to_use, fullWhenToUse, 'одна непустая строка — она сама');
      assert.equal(row.id, rest.networkId);

      // Параметров у инструмента нет: лишний ключ отвергается strict-схемой.
      const extra = await handle.client.callTool({
        name: 'etn.networks.list',
        arguments: { network_id: rest.networkId },
      });
      assert.equal(extra.isError, true);
      assert.match(toolText(extra), /VALIDATION_ERROR/);

      // REST GET /networks — полный текст (проекция живёт в MCP-слое).
      const restGet = await rest.app.inject({
        method: 'GET',
        url: '/api/v1/networks',
        headers: authHeaders(rest),
      });
      assert.equal(restGet.statusCode, 200, JSON.stringify(restGet.json()));
      const restRow = (
        restGet.json().data as Array<{ id: string; description: string | null }>
      ).find((network) => network.id === rest.networkId);
      assert.ok(restRow !== undefined, 'сеть ключа присутствует в GET /networks');
      assert.equal(restRow!.description, fullDescription, 'REST отдаёт полный текст');

      // Сохранённое действие etn.ops даёт тот же список через общий хелпер.
      const viaOps = await callOp(handle.client, 'networks.list', {});
      assert.equal(viaOps.isError, undefined, toolText(viaOps));
      assert.deepEqual(toolJson(viaOps), rows, 'etn.ops networks.list = etn.networks.list');

      // Пустой список — не ошибка: пользователь без сетей.
      const strangerId = randomUUID();
      rest.sys.createUser({ id: strangerId, username: 'no-networks', displayName: null });
      const strangerKey = generateApiKey();
      rest.sys.createApiKey({
        id: randomUUID(),
        userId: strangerId,
        label: 'no-networks',
        keyHash: hashApiKey(strangerKey.key),
        keyPrefix: strangerKey.keyPrefix,
      });
      const strangerHandle = await connectMcpClient(mcp, strangerKey.key);
      try {
        const empty = await strangerHandle.client.callTool({
          name: 'etn.networks.list',
          arguments: {},
        });
        assert.equal(empty.isError, undefined, toolText(empty));
        assert.deepEqual(toolJson(empty), []);
      } finally {
        await strangerHandle.close();
      }
    } finally {
      await handle.close();
      await closeMcpContext(mcp, {
        dataDir: rest.dataDir,
        networkId: rest.networkId,
        systemDb: rest.sys,
      });
      await closeRestContext(rest);
    }
  });
  it('etn.networks.structure returns empty sections when no type_roles.table_of_contents (O5)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          network_id: string;
          display_name: string;
          description: string | null;
          when_to_use: string | null;
          type_roles: Record<string, string | null>;
          conventions: string | null;
          home: { id: string; title: string; body_md: string | null } | null;
          has_structure: boolean;
          sections: unknown[];
          instructions_count: number;
          instructions_ref: string | null;
          layer: { id: string; title: string };
          notice: string | null;
          first_day_of_week: number;
          examples?: unknown;
          node_section_type?: unknown;
          thought_types?: unknown;
        }>(result);
        assert.equal(data.network_id, ctx.networkId);
        assert.equal(data.display_name, 'Test Net');
        // Полные значения полей выбора — не сокращённые, как в списке сетей.
        assert.equal(data.description, null);
        assert.equal(data.when_to_use, null);
        assert.equal(data.has_structure, false);
        // The dictionary is present (defaulted to `{}`) — `table_of_contents`
        // is absent, so `has_structure` is false. The full dictionary is
        // echoed back so an agent sees the current role configuration.
        assert.deepEqual(data.type_roles, {});
        // `conventions` — всегда (спека f13c1f0f, ошибка bb862b8d): у этой
        // сети правил нет, поэтому `null`, а не отсутствие ключа. Ветка
        // `has_structure: false` возвращает его так же, как ветка со структурой.
        assert.equal(data.conventions, null);
        // `examples` is intentionally omitted unless `include_examples: true`.
        assert.equal(data.examples, undefined);
        assert.deepEqual(data.sections, []);
        // HOME — системный признак `is_root = 1` (требование 7de2f3e0):
        // найден без роли структуры, без родительских рёбер и без поиска по
        // названию. Сеть создаётся с HOME без постоянного комментария —
        // `body_md: null`, не пустая строка.
        assert.ok(data.home !== null, 'HOME обязан быть найден по is_root');
        assert.equal(data.home!.id, ctx.homeId);
        assert.equal(data.home!.title, 'HOME');
        assert.equal(data.home!.body_md, null);
        // Роль `instructions` не назначена: счётчик 0, подсказки нет.
        assert.equal(data.instructions_count, 0);
        assert.equal(data.instructions_ref, null);
        // `layer` — слой сессии ключа (основа): видно, куда пойдёт запись.
        assert.equal(typeof data.layer.id, 'string');
        assert.equal(typeof data.layer.title, 'string');
        assert.equal(data.layer.title, 'Основа');
        // `notice` называет причину пустоты и путь поиска (скан П5).
        assert.equal(typeof data.notice, 'string');
        assert.match(data.notice!, /table_of_contents/);
        assert.match(data.notice!, /etn\.thoughts\.search/);
        // Снятые в 0.17.2 поля отсутствуют и в ветке без структуры.
        assert.equal('node_section_type' in data, false);
        assert.equal('thought_types' in data, false);
        assert.equal(typeof data.first_day_of_week, 'number');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure surfaces `conventions` and, on request, `examples` (bug fix)', async () => {
    const ctx = await buildMcpContext();
    try {
      const longDescription = 'Назначение сети первой строкой.\nВторая строка назначения.\nТретья строка.';
      const longWhenToUse = 'Coding → conventions\nRegistry → rules\nNotes → diary';
      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: longDescription,
        when_to_use: longWhenToUse,
        conventions: 'Пиши хронологию с датой в ISO-8601.',
        examples: 'Хорошо: "2026-08-25 — релиз 0.4.2". Плохо: "вчера".',
        type_roles: {},
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const withoutExamples = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(withoutExamples.isError, undefined, toolText(withoutExamples));
        const dataDefault = toolJson<{
          description: string | null;
          when_to_use: string | null;
          conventions?: string | null;
          examples?: unknown;
        }>(withoutExamples);
        // `conventions` — всегда (спека f13c1f0f, ошибка bb862b8d): правила
        // сети приходят без отдельного флага.
        assert.equal(dataDefault.conventions, 'Пиши хронологию с датой в ISO-8601.');
        // Полные значения полей выбора (требование 2da0e70e): многострочные
        // тексты не сокращаются до двух строк, как в `etn.networks.list`.
        assert.equal(dataDefault.description, longDescription);
        assert.equal(dataDefault.when_to_use, longWhenToUse);
        // Default call does not carry `examples` — it can be long and most
        // orientation flows do not need it.
        assert.equal(dataDefault.examples, undefined);

        const withExamples = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId, include_examples: true },
        });
        assert.equal(withExamples.isError, undefined, toolText(withExamples));
        const dataWithExamples = toolJson<{
          conventions: string | null;
          examples: string | null;
        }>(withExamples);
        assert.equal(dataWithExamples.conventions, 'Пиши хронологию с датой в ISO-8601.');
        assert.equal(
          dataWithExamples.examples,
          'Хорошо: "2026-08-25 — релиз 0.4.2". Плохо: "вчера".',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  /** Прямая вставка мысли для сценариев `etn.networks.structure` (0.17.2). */
  function insertStructureThought(
    ndb: ReturnType<typeof openNetworkDb>,
    title: string,
    typeId: string | null,
    userId: string,
    opts: { active?: boolean; markedForDeletion?: boolean; createdAt?: string } = {},
  ): string {
    const id = randomUUID();
    const now = opts.createdAt ?? new Date().toISOString();
    const trashed = opts.markedForDeletion === true;
    ndb
      .prepare(
        `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                               marked_for_deletion, marked_for_deletion_at, marked_for_deletion_by,
                               version, created_at, created_by, updated_at, updated_by)
         VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        title.toLowerCase(),
        typeId,
        opts.active === false ? 0 : 1,
        trashed ? 1 : 0,
        trashed ? now : null,
        trashed ? userId : null,
        now,
        userId,
        now,
        userId,
      );
    return id;
  }

  /** Прямая вставка нетипизированного ребра (дубль допускает UNIQUE по NULL type). */
  function insertStructureLink(
    ndb: ReturnType<typeof openNetworkDb>,
    sourceId: string,
    targetId: string,
    userId: string,
    opts: { active?: boolean; markedForDeletion?: boolean } = {},
  ): void {
    const now = new Date().toISOString();
    const trashed = opts.markedForDeletion === true;
    ndb
      .prepare(
        `INSERT INTO links (id, source_id, target_id, active, marked_for_deletion,
                            marked_for_deletion_at, marked_for_deletion_by,
                            version, created_at, updated_at, created_by, updated_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        sourceId,
        targetId,
        opts.active === false ? 0 : 1,
        trashed ? 1 : 0,
        trashed ? now : null,
        trashed ? userId : null,
        now,
        now,
        userId,
        userId,
      );
  }

  it('etn.networks.structure отдаёт строки разделов: purpose, children_count и N15b (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const sectionType = createThoughtType(ndb, { name: 'Раздел' }, ctx.adminId);
      const noteType = createThoughtType(ndb, { name: 'Заметка' }, ctx.adminId);

      // Два живых раздела; неактивный и корзинный — вне перечня (N15b:
      // маркировка в корзину НЕ сбрасывает `active`).
      const sectionA = insertStructureThought(ndb, 'Введение', sectionType.id, ctx.adminId, {
        createdAt: '2024-01-01T00:00:00.000Z',
      });
      const sectionB = insertStructureThought(ndb, 'Заключение', sectionType.id, ctx.adminId, {
        createdAt: '2024-01-02T00:00:00.000Z',
      });
      insertStructureThought(ndb, 'Скрытый', sectionType.id, ctx.adminId, { active: false });
      insertStructureThought(ndb, 'Корзинный раздел', sectionType.id, ctx.adminId, {
        markedForDeletion: true,
      });

      // Дети раздела A: живое ребро, его дубль (children_count = 2, а мысль —
      // одна), неактивное ребро и ребро в корзине (не считаются).
      const note = insertStructureThought(ndb, 'Подтема', noteType.id, ctx.adminId);
      const secondNote = insertStructureThought(ndb, 'Вторая подтема', noteType.id, ctx.adminId);
      const trashedNote = insertStructureThought(ndb, 'Корзинная подтема', noteType.id, ctx.adminId);
      insertStructureLink(ndb, sectionA, note, ctx.adminId);
      insertStructureLink(ndb, sectionA, note, ctx.adminId);
      insertStructureLink(ndb, sectionA, secondNote, ctx.adminId, { active: false });
      insertStructureLink(ndb, sectionA, trashedNote, ctx.adminId, { markedForDeletion: true });

      // Set the network type_roles.table_of_contents via the system DB.
      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: 'Именуй разделы существительными в единственном числе.',
        examples: current.examples,
        type_roles: { table_of_contents: sectionType.id },
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Назначение — первое предложение постоянного комментария без метки
        // «Зачем»; у «Заключения» комментария нет — `purpose: null`.
        await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          sectionA,
          '## Зачем\n\nКлючевые материалы сети. Второе предложение.',
        );

        const result = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          has_structure: boolean;
          type_roles: Record<string, string | null>;
          conventions: string | null;
          home: { id: string; title: string; body_md: string | null } | null;
          sections: Array<{
            id: string;
            title: string;
            purpose: string | null;
            children_count: number;
          }>;
          instructions_count: number;
          instructions_ref: string | null;
          layer: { id: string; title: string };
          notice: string | null;
          examples?: unknown;
          node_section_type?: unknown;
          thought_types?: unknown;
        }>(result);

        assert.equal(data.has_structure, true);
        assert.equal(data.type_roles.table_of_contents, sectionType.id);
        // `conventions` — всегда (спека f13c1f0f, ошибка bb862b8d), в обеих
        // ветках. `examples` — только по явному `include_examples: true`.
        assert.equal(data.conventions, 'Именуй разделы существительными в единственном числе.');
        assert.equal(data.examples, undefined);

        // Перечень: только живые разделы (неактивный и корзинный — вне),
        // порядок создания; строка — ровно четыре поля ответа.
        assert.equal(data.sections.length, 2);
        assert.deepEqual(
          data.sections.map((s) => s.title),
          ['Введение', 'Заключение'],
        );
        for (const row of data.sections) {
          assert.deepEqual(
            Object.keys(row).sort(),
            ['children_count', 'id', 'purpose', 'title'],
            'строка раздела — { id, title, purpose, children_count }',
          );
          assert.equal('permanent' in row, false, 'превью постоянного комментария снято');
          assert.equal('properties' in row, false, 'значения свойств раздела сняты');
          assert.equal('counters' in row, false, 'блок counters заменён полями строки');
        }

        // `purpose` — первое предложение без метки «Зачем»; нет комментария — null.
        const intro = data.sections.find((s) => s.id === sectionA);
        const conclusion = data.sections.find((s) => s.id === sectionB);
        assert.ok(intro, 'sectionA must be present');
        assert.ok(conclusion, 'sectionB must be present');
        assert.equal(intro!.purpose, 'Ключевые материалы сети');
        assert.equal(conclusion!.purpose, null);

        // `children_count` — живые исходящие рёбра, не число мыслей: дубль
        // ребра даёт 2, неактивное и корзинное не считаются. Паритет с
        // `meta.outgoing_count` карточки (`etn.thoughts.get`, 0.17.2).
        assert.equal(intro!.children_count, 2);
        assert.equal(conclusion!.children_count, 0);
        const card = toolJson<{
          meta: { outgoing_count: number };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: sectionA },
          }),
        );
        assert.equal(
          card.meta.outgoing_count,
          intro!.children_count,
          'children_count строки = meta.outgoing_count карточки',
        );

        // Сняты справочники: `thought_types`, `node_section_type` (0.17.2).
        assert.equal('node_section_type' in data, false);
        assert.equal('thought_types' in data, false);
        // HOME найден по `is_root = 1`; комментария у него нет — `null`.
        assert.equal(data.home?.id, ctx.homeId);
        assert.equal(data.home?.body_md, null);
        // Роли `instructions` нет — счётчик 0, подсказки нет.
        assert.equal(data.instructions_count, 0);
        assert.equal(data.instructions_ref, null);
        // Слой сессии отдаётся в ответе.
        assert.equal(typeof data.layer.id, 'string');
        // HOME без текста — `notice` называет и этот факт.
        assert.match(data.notice ?? '', /no permanent comment/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: края purpose — метка, без метки, пустой блок, >200 знаков, без комментария (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const sectionType = createThoughtType(ndb, { name: 'Раздел' }, ctx.adminId);
      const withLabel = insertStructureThought(ndb, 'С меткой', sectionType.id, ctx.adminId);
      const withoutLabel = insertStructureThought(ndb, 'Без метки', sectionType.id, ctx.adminId);
      const emptyBlock = insertStructureThought(ndb, 'Пустой блок', sectionType.id, ctx.adminId);
      const longSentence = insertStructureThought(ndb, 'Длинное', sectionType.id, ctx.adminId);
      const noComment = insertStructureThought(ndb, 'Без комментария', sectionType.id, ctx.adminId);

      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: { table_of_contents: sectionType.id },
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          withLabel,
          '## Зачем\n\nНазначение раздела одной строкой. Второе предложение.',
        );
        await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          withoutLabel,
          'Первый абзац без метки и без заголовка. Второе предложение.',
        );
        // Только шаблонная метка, содержательного текста нет.
        await upsertPermanentViaWrite(handle.client, ctx.networkId, emptyBlock, '## Зачем\n\n');
        // Первое предложение длиннее 200 знаков — обрезка по границе слова.
        await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          longSentence,
          `${'длинный текст '.repeat(20)}конец.`,
        );

        const data = toolJson<{
          sections: Array<{ id: string; purpose: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        const purposeOf = (id: string): string | null =>
          data.sections.find((s) => s.id === id)?.purpose ?? null;

        // Метка «Зачем» отброшена, предложение — без завершающей точки.
        assert.equal(purposeOf(withLabel), 'Назначение раздела одной строкой');
        // Абзац без метки — первое предложение как есть.
        assert.equal(purposeOf(withoutLabel), 'Первый абзац без метки и без заголовка');
        // Пустой блок после метки — `null`, не пустая строка.
        assert.equal(purposeOf(emptyBlock), null);
        // Длинное предложение обрезано до 200 знаков по границе слова с многоточием.
        const long = purposeOf(longSentence);
        assert.ok(long !== null, 'длинное назначение обязано присутствовать');
        assert.ok(long!.length <= 200, `purpose длиной ${long!.length} превышает 200`);
        assert.ok(long!.endsWith('…'), 'обрезка помечается многоточием');
        assert.equal(
          long!.slice(0, -1),
          long!.slice(0, -1).trimEnd(),
          'обрезка идёт по границе слова — без висячего пробела',
        );
        // Комментария нет — `purpose: null`.
        assert.equal(purposeOf(noComment), null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: instructions_count = meta.total перечня scope:all, instructions_ref только при >0 (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const instructionType = createThoughtType(ndb, { name: 'Инструкция' }, ctx.adminId);
      const rootInstruction = insertStructureThought(ndb, 'Корневая инструкция', instructionType.id, ctx.adminId);
      const nestedInstruction = insertStructureThought(ndb, 'Под-инструкция', instructionType.id, ctx.adminId);
      insertStructureLink(ndb, rootInstruction, nestedInstruction, ctx.adminId);

      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: { instructions: instructionType.id },
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const structure = () =>
          handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          });
        const allInstructions = () =>
          handle.client.callTool({
            name: 'etn.instructions',
            arguments: { network_id: ctx.networkId, scope: 'all' },
          });

        // Роль назначена, обе инструкции активны (подчинённая входит в scope:all).
        const activeData = toolJson<{
          instructions_count: number;
          instructions_ref: string | null;
        }>(await structure());
        const activeList = toolJson<{ meta: { total: number } }>(await allInstructions());
        assert.equal(activeData.instructions_count, 2);
        assert.equal(activeData.instructions_count, activeList.meta.total);
        assert.equal(typeof activeData.instructions_ref, 'string');
        assert.match(activeData.instructions_ref!, /etn\.instructions/);

        // Роль назначена, но активных инструкций нет — 0 и `null`.
        ndb
          .prepare('UPDATE thoughts SET active = 0 WHERE id IN (?, ?)')
          .run(rootInstruction, nestedInstruction);
        const emptyData = toolJson<{
          instructions_count: number;
          instructions_ref: string | null;
        }>(await structure());
        const emptyList = toolJson<{ has_instructions: boolean; meta?: { total?: number } }>(
          await allInstructions(),
        );
        assert.equal(emptyData.instructions_count, 0);
        assert.equal(emptyList.has_instructions, true);
        assert.equal(emptyList.meta?.total ?? 0, 0, 'перечень scope:all пуст');
        assert.equal(emptyData.instructions_ref, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: HOME по is_root при переименованном заголовке и без родительских рёбер (7de2f3e0)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Пользователь переименовал HOME — поиск по названию невозможен.
      ndb.prepare('UPDATE thoughts SET title = ?, title_norm = ? WHERE id = ?').run(
        'Штаб сети',
        'штаб сети',
        ctx.homeId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const data = toolJson<{
          home: { id: string; title: string; body_md: string | null } | null;
        }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        // Родительских рёбер у HOME нет, название изменено — признак один:
        // `thoughts_v.is_root = 1`.
        assert.equal(data.home?.id, ctx.homeId);
        assert.equal(data.home?.title, 'Штаб сети');
        // Пустой постоянный комментарий — `null`, не пустая строка.
        assert.equal(data.home?.body_md, null);
        // Линия не вакуумная: у HOME действительно нет родительских рёбер,
        // иначе тест не доказывал бы поиск по `is_root`, а не обход дерева.
        const homeCard = toolJson<{ meta: { incoming_count: number } }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
          }),
        );
        assert.equal(homeCard.meta.incoming_count, 0, 'fixture: у HOME нет родительских рёбер');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: home.body_md — полный постоянный комментарий с развёрнутыми трансклюзиями (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const source = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Источник трансклюзии',
          comment: { body_md: 'Текст источника.' },
        });
        await upsertPermanentViaWrite(
          handle.client,
          ctx.networkId,
          ctx.homeId,
          `Назначение сети.\n\n![[#${source.id}]]`,
        );

        const data = toolJson<{
          home: { id: string; body_md: string | null } | null;
        }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        assert.equal(data.home?.id, ctx.homeId);
        assert.ok(data.home?.body_md !== null, 'HOME с текстом обязан отдать body_md');
        // Трансклюзия развёрнута тем же движком, что и в `etn.instructions`:
        // в теле видны маркеры развёртки и текст источника.
        assert.ok(
          data.home!.body_md!.includes(`<!-- etn:transclusion begin source=${source.id} depth=1 -->`),
          'трансклюзия HOME не развёрнута',
        );
        assert.ok(data.home!.body_md!.includes('Текст источника.'), 'текст источника потерян');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: прочтение регистрируется только для HOME, строки разделов — нет (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const sectionType = createThoughtType(ndb, { name: 'Раздел' }, ctx.adminId);
      const sectionId = insertStructureThought(ndb, 'Раздел с текстом', sectionType.id, ctx.adminId);
      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: { table_of_contents: sectionType.id },
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await upsertPermanentViaWrite(handle.client, ctx.networkId, ctx.homeId, 'Назначение сети.');
        await upsertPermanentViaWrite(handle.client, ctx.networkId, sectionId, 'Глубокий текст раздела.');

        const data = toolJson<{ home: { body_md: string | null } | null }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        assert.ok(data.home?.body_md !== null);

        const reads = ndb
          .prepare('SELECT thought_id, reads_count FROM thought_read_metrics')
          .all() as Array<{ thought_id: string; reads_count: number }>;
        const byId = new Map(reads.map((row) => [row.thought_id, row.reads_count] as const));
        // HOME открыт целиком (`body_md`) — прочтение записано.
        assert.equal(byId.get(ctx.homeId), 1, 'прочтение HOME обязано попасть в метрику');
        // Строка раздела прочтением мысли не считается.
        assert.equal(byId.get(sectionId) ?? 0, 0, 'раздел не должен считаться прочитанным');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: аномалия двух is_root — HOME детерминирован по id (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Аномалия (в норме `is_root = 1` ровно у одной мысли): второй корень с
      // заведомо меньшим id. Прежний `LIMIT 1` без сортировки давал
      // недетерминированный ответ.
      const secondRootId = '00000000-0000-4000-8000-0000000000ff';
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, is_protected, is_root, active,
                                 version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Второй корень', 'второй корень', 0, 1, 1, 1, '2024', ?, '2024', ?)`,
        )
        .run(secondRootId, ctx.adminId, ctx.adminId);
      assert.ok(ctx.homeId > secondRootId, 'fixture: случайный HOME должен быть лексикографически больше');

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const data = toolJson<{ home: { id: string } | null }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        assert.equal(data.home?.id, secondRootId, 'HOME при аномалии — минимальный id');
      } finally {
        await handle.close();
      }
      // Помощник (re-export из `thought-service`) отдаёт тот же id.
      const { getHomeThoughtId } = await import('../src/domain/thought-service.js');
      assert.equal(getHomeThoughtId(ndb), secondRootId);
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: нет HOME — home: null, notice называет факт (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Аномалия «сети без HOME»: корневой признак снят (удалять защищённую
      // мысль не нужно — инструмент ищет только `is_root = 1`).
      ndb.prepare('UPDATE thoughts SET is_root = 0 WHERE id = ?').run(ctx.homeId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const data = toolJson<{
          home: unknown;
          sections: unknown[];
          notice: string | null;
        }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        assert.equal(data.home, null, 'нет HOME — `home: null`, не ошибка');
        assert.deepEqual(data.sections, []);
        assert.match(data.notice ?? '', /no HOME thought/);
        // Подсказка поиска — сеть пуста и без структуры.
        assert.match(data.notice ?? '', /etn\.thoughts\.search/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure: роль table_of_contents назначена, разделов нет — has_structure: true, sections: [], notice (0.17.2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Тип роли есть, активных мыслей этого типа нет (и один корзинный раздел —
      // он тоже не считается, N15b).
      const sectionType = createThoughtType(ndb, { name: 'Раздел' }, ctx.adminId);
      insertStructureThought(ndb, 'Корзинный раздел', sectionType.id, ctx.adminId, {
        markedForDeletion: true,
      });
      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: current.description,
        when_to_use: current.when_to_use,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: { table_of_contents: sectionType.id },
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const data = toolJson<{
          has_structure: boolean;
          sections: unknown[];
          notice: string | null;
        }>(
          await handle.client.callTool({
            name: 'etn.networks.structure',
            arguments: { network_id: ctx.networkId },
          }),
        );
        assert.equal(data.has_structure, true, 'роль назначена — has_structure: true');
        assert.deepEqual(data.sections, []);
        assert.match(data.notice ?? '', /role is assigned, but no active sections/);
        assert.match(data.notice ?? '', /etn\.thoughts\.search/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.structure rejects a non-member (FORBIDDEN, O5)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Create a second user that is NOT a member of ctx.networkId.
      const { id: outsiderId } = ctx.sys.createUser({
        id: randomUUID(),
        username: 'outsider',
        displayName: 'Outsider',
      });
      const gen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: outsiderId,
        label: 'p',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const handle = await connectMcpClient(ctx, gen.key);
      try {
        const result = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(result.isError, true);
        assert.match(toolText(result), /FORBIDDEN/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list with in_subtree_of returns only types used in the subtree (O16)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const sectionType = createThoughtType(ndb, { name: 'Раздел' }, ctx.adminId);
      const noteType = createThoughtType(ndb, { name: 'Заметка' }, ctx.adminId);
      // A second type that lives OUTSIDE the subtree and must not leak in.
      const strayType = createThoughtType(ndb, { name: 'Сторонний' }, ctx.adminId);
      const linkType = createLinkType(
        ndb,
        { name_forward: 'содержит', name_reverse: 'входит в' },
        ctx.adminId,
      );

      // Seed → A (Раздел) → B (Заметка), one typed link.
      const seedId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Корень', 'корень', ?, 1, 0, 0, 1, '2024', ?, '2024', ?)`,
        )
        .run(seedId, sectionType.id, ctx.adminId, ctx.adminId);
      const aId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'A', 'a', ?, 1, 0, 0, 1, '2024', ?, '2024', ?)`,
        )
        .run(aId, sectionType.id, ctx.adminId, ctx.adminId);
      const bId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'B', 'b', ?, 1, 0, 0, 1, '2024', ?, '2024', ?)`,
        )
        .run(bId, noteType.id, ctx.adminId, ctx.adminId);
      ndb
        .prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                              created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, 1, 1, '2024', '2024', ?, ?)`,
        )
        .run(randomUUID(), seedId, aId, linkType.id, ctx.adminId, ctx.adminId);
      ndb
        .prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                              created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, 1, 1, '2024', '2024', ?, ?)`,
        )
        .run(randomUUID(), aId, bId, linkType.id, ctx.adminId, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, in_subtree_of: aId },
        });
        assert.equal(listed.isError, undefined, toolText(listed));
        const data = toolJson<{
          thought_types: Array<{ id: string; name: string; usage_count?: number }>;
          link_types: Array<{ id: string; usage_count?: number }>;
          scope?: {
            in_subtree_of: string;
            max_depth: number;
            thought_types_total: number;
            link_types_total: number;
          };
        }>(listed);

        // The stray type is NOT in the subtree's reach — it must be excluded.
        assert.ok(!data.thought_types.some((t) => t.id === strayType.id));
        // Section + Note are inside the subtree of `aId` (a itself + b).
        const thoughtNames = data.thought_types.map((t) => t.name).sort();
        assert.deepEqual(thoughtNames, ['Заметка', 'Раздел']);
        const sectionEntry = data.thought_types.find((t) => t.id === sectionType.id);
        const noteEntry = data.thought_types.find((t) => t.id === noteType.id);
        assert.ok(sectionEntry && noteEntry);
        // The subtree rooted at `a` contains: a (Раздел), b (Заметка).
        // The seed→a link has source outside the subtree, so it does not
        // contribute a link count.
        assert.equal(sectionEntry!.usage_count, 1);
        assert.equal(noteEntry!.usage_count, 1);

        // Only a→b sits fully inside the subtree → exactly one link.
        const linkEntry = data.link_types.find((l) => l.id === linkType.id);
        assert.ok(linkEntry);
        assert.equal(linkEntry!.usage_count, 1);

        // scope echo: subtree is rooted at A.
        assert.ok(data.scope);
        assert.equal(data.scope!.in_subtree_of, aId);
        assert.equal(data.scope!.thought_types_total, 2);
        assert.equal(data.scope!.link_types_total, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list with unknown in_subtree_of returns NOT_FOUND (O16)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, in_subtree_of: randomUUID() },
        });
        assert.equal(listed.isError, true);
        assert.match(toolText(listed), /NOT_FOUND/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.create resolves a thought type by name; rejects unknown/both forms (O4)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const type = createThoughtType(ndb, { name: 'Задача' }, ctx.adminId);
      // NB: do not close — shared connection with the MCP server.

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Case-insensitive match by name — батч `etn.thoughts.write` резолвит
        // имя типа тем же доменом, что удалённый `etn.thoughts.create`.
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Сделать релиз',
          type: 'задача',
        });
        const { id } = created;
        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: id },
        });
        assert.equal(toolJson<{ type_id: string | null }>(got).type_id, type.id);

        // Unknown name → NOT_FOUND.
        const unknown = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'x', thought: { title: 'Мимо кассы', type: 'нет такого типа' } },
            ],
          },
        });
        assert.equal(unknown.isError, true);
        assert.match(toolText(unknown), /NOT_FOUND/);

        // Both type_id and type at once → schema rejects.
        const both = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'y', thought: { title: 'Обе формы', type_id: type.id, type: 'Задача' } },
            ],
          },
        });
        assert.equal(both.isError, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.write resolves thought.type by name and writes a typed link property (O4)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const thoughtType = createThoughtType(ndb, { name: 'Грабли' }, ctx.adminId);
      // Свойство-связь создаётся вместе со своим типом связи; его обратная
      // сторона (`name_reverse`) адресует ребро HOME → мысль.
      const linkProp = createNetworkProperty(
        ndb,
        {
          name: 'иллюстрирует',
          value_type: 'link',
          name_forward: 'иллюстрирует',
          name_reverse: 'иллюстрируется',
        },
        ctx.adminId,
      );
      const linkTypeId = (linkProp.config as { link_type_id: string }).link_type_id;
      // NB: do not close — shared connection with the MCP server.

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Запись через `etn.thoughts.write` (замена удалённого
        // `etn.thoughts.upsert_bundle`); имя типа резолвит тот же домен.
        const bundled = await callWrite(handle.client, ctx.networkId, [
          {
            ref: 'bundle',
            thought: { title: 'Забыли про часовой пояс', type: 'грабли' },
            properties: { 'иллюстрируется': ctx.homeId },
          },
        ]);
        const { id } = bundled.items[0]!;

        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: id },
        });
        assert.equal(toolJson<{ type_id: string | null }>(got).type_id, thoughtType.id);

        const neighbors = await handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: { network_id: ctx.networkId, thought_id: id, dir: 'parents' },
        });
        const { neighbors: list } = toolJson<{
          neighbors: Array<{ id: string; link_type_id: string | null }>;
        }>(neighbors);
        const home = list.find((n) => n.id === ctx.homeId);
        assert.ok(home, 'HOME must be a parent neighbour');
        assert.equal(home.link_type_id, linkTypeId);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('auth provider rejects garbage, disabled keys and disabled users (F2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const provider = createApiKeyAuthProvider(ctx.sys);
      assert.equal(provider('not-a-key'), null);

      const extra = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: ctx.adminId,
        label: 'doomed',
        keyHash: hashApiKey(extra.key),
        keyPrefix: extra.keyPrefix,
      });
      const resolved = provider(extra.key);
      assert.notEqual(resolved, null);
      ctx.sys.disableApiKey(resolved!.keyId);
      assert.equal(provider(extra.key), null);

      // Disabled owner also rejects.
      const doomed = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: ctx.adminId,
        label: 'user-doomed',
        keyHash: hashApiKey(doomed.key),
        keyPrefix: doomed.keyPrefix,
      });
      assert.notEqual(provider(doomed.key), null);
      ctx.sys.updateUser(ctx.adminId, { displayName: 'Admin', isAdmin: true, disabled: true });
      assert.equal(provider(doomed.key), null);
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.upsert_bundle writes thought+comment+property+link+attachment ' +
    'atomically, emits one realtime event per entity and one audit row (O1)', async () => {
    const ctx = await buildMcpContext();
    try {
      const events: AnyRealtimeEvent[] = [];
      const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event) => {
        events.push(event as unknown as AnyRealtimeEvent);
      });
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Тот же сценарий, что у удалённого `etn.thoughts.upsert_bundle`,
          // через батч `etn.thoughts.write` — один элемент со всеми частями.
          const res = await callWrite(handle.client, ctx.networkId, [
            {
              ref: 'dune',
              thought: { title: 'Дюна' },
              comment: { body_md: 'Роман Фрэнка Герберта.' },
              properties: { 'Родители': ctx.homeId },
              attachments: [{ kind: 'url', url: 'https://example.com/dune' }],
            },
          ]);
          const result = res.items[0]!;
          assert.equal(result.thought_action, 'created');
          assert.equal(result.matched_on, null);
          assert.ok(result.comment !== undefined);
          assert.equal(result.properties?.['Родители']?.added?.length, 1);
          assert.equal(result.attachments?.length, 1);

          const count = openNetworkDb(ctx.dataDir, ctx.networkId)
            .prepare('SELECT COUNT(*) AS c FROM thoughts')
            .get() as { c: number };
          assert.equal(count.c, 2); // HOME + Дюна
        } finally {
          await handle.close();
        }

        const types = events.map((e) => e.type).sort();
        assert.deepEqual(types, [
          'attachment.created',
          'comment.created',
          'link.created',
          'thought.created',
        ]);
      } finally {
        unsubscribe();
      }

      // A five-entity bundle writes exactly one audit row (O1/O8: bundle = 1 record).
      const audit = ctx.sys.queryAudit({ category: 'data' });
      assert.equal(audit.length, 1);
      assert.equal(audit[0]?.action, 'etn.thoughts.write');
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.upsert_bundle: on_duplicate="fail" rejects with candidates, ' +
    'nothing is written mid-bundle (atomicity, O1)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const first = await callWrite(handle.client, ctx.networkId, [
          { ref: 't', thought: { title: 'Конкуренты 1С' } },
        ]);
        assert.equal(first.items.length, 1);

        const second = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 't2',
                thought: { title: 'Конкуренты 1С' },
                comment: { body_md: 'Не должно записаться.' },
              },
            ],
          },
        });
        assert.equal(second.isError, true);
        assert.match(toolText(second), /DUPLICATE/);

        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const thoughts = ndb
          .prepare("SELECT COUNT(*) AS c FROM thoughts WHERE title = 'Конкуренты 1С'")
          .get() as { c: number };
        assert.equal(thoughts.c, 1, 'no second thought was created');
        const comments = ndb.prepare('SELECT COUNT(*) AS c FROM comments').get() as { c: number };
        assert.equal(comments.c, 0, 'the comment must not have been written');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.upsert_bundle: a bundle costs exactly one write-budget slot ' +
    'regardless of how many entities it touches (O1/O8)', async () => {
    const ctx = await buildMcpContext();
    try {
      ctx.rawDb
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mcp.max_writes_per_minute', '2', new Date().toISOString());

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const bundleArgs = (title: string): WriteThoughtFixture[] => [
          {
            ref: 'b',
            thought: { title },
            comment: { body_md: 'x' },
            properties: { 'Родители': ctx.homeId },
            attachments: [{ kind: 'url', url: 'https://example.com/x' }],
          },
        ];

        const first = await callWrite(handle.client, ctx.networkId, bundleArgs('Раз'));
        assert.equal(first.items.length, 1);

        const second = await callWrite(handle.client, ctx.networkId, bundleArgs('Два'));
        assert.equal(second.items.length, 1);

        const third = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: { network_id: ctx.networkId, thoughts: bundleArgs('Три') },
        });
        assert.equal(third.isError, true);
        assert.match(toolText(third), /write limit|RATE_LIMITED/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('a per-key max_writes_per_minute override beats the global limit (O8)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Global limit stays at its default (60); the key itself caps writes at 1.
      const gen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: ctx.adminId,
        label: 'o8',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
        maxWritesPerMinute: 1,
      });

      const handle = await connectMcpClient(ctx, gen.key);
      try {
        const first = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Раз' });
        assert.equal(typeof first.id, 'string');

        const second = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'x', thought: { title: 'Два' } }],
          },
        });
        assert.equal(second.isError, true);
        assert.match(toolText(second), /write limit|RATE_LIMITED/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.properties.set accepts a values map, writes mixed types in one call (O2)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed a type with text/number/bool properties (direct inserts).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thought_types (id, name, version, created_at, updated_at, created_by)
           VALUES (?, 'book', 1, '2024', '2024', 'u')`,
        )
        .run(typeId);
      const props = [
        { key: 'title', value_type: 'text' },
        { key: 'year', value_type: 'number' },
        { key: 'published', value_type: 'bool' },
      ];
      for (const p of props) {
        // 0.6.5: each property is a registry row + a binding to the type.
        const propId = randomUUID();
        ndb
          .prepare(
            `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
             VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', ?, lower(?), ?, NULL, NULL, '2024', '2024')`,
          )
          .run(propId, p.key, p.key, p.value_type);
        ndb
          .prepare(
            `INSERT INTO type_properties (id, layer_id, owner_type, owner_id, property_id, required, position)
             VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', 'thought_type', ?, ?, 0, 0)`,
          )
          .run(randomUUID(), typeId, propId);
      }

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Дюна',
          type_id: typeId,
        });
        const thoughtId = created.id;

        // Карта свойств одной транзакцией — теперь через батч
        // `etn.thoughts.write` (замена удалённого `etn.properties.set`).
        const res = await callWrite(handle.client, ctx.networkId, [
          {
            thought_id: thoughtId,
            properties: { title: 'Dune', year: 1965, published: true },
          },
        ]);
        const item = res.items[0]!;
        assert.ok(item.properties?.title?.id);
        assert.ok(item.properties?.year?.id);
        assert.ok(item.properties?.published?.id);

        const count = ndb
          .prepare('SELECT COUNT(*) AS c FROM property_values WHERE owner_id = ?')
          .get(thoughtId) as { c: number };
        assert.equal(count.c, 3);

        // Перезапись одного значения тем же путём.
        const single = await callWrite(handle.client, ctx.networkId, [
          { thought_id: thoughtId, properties: { year: 2020 } },
        ]);
        assert.equal(typeof single.items[0]!.properties?.year?.id, 'string');

        // Garbage still hits the strict domain validation.
        const invalid = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, properties: { year: 'abc' } }],
          },
        });
        assert.equal(invalid.isError, true);
        assert.match(toolText(invalid), /expects a number/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops properties.remove без value удаляет значение свойства целиком (задача 82d13d13)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const propId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
           VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', 'Заметка', 'заметка', 'text', NULL, NULL, '2024', '2024')`,
        )
        .run(propId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль со скалярным свойством',
        });
        const thoughtId = created.id;
        await callWrite(handle.client, ctx.networkId, [
          { thought_id: thoughtId, properties: { 'Заметка': 'черновик' } },
        ]);
        const countRows = (): number =>
          (
            ndb
              .prepare(
                'SELECT COUNT(*) AS c FROM property_values WHERE owner_id = ? AND property_id = ?',
              )
              .get(thoughtId, propId) as { c: number }
          ).c;
        assert.equal(countRows(), 1, 'значение записано');

        // Запись null снимает значение, но строка остаётся (известная семантика).
        await callWrite(handle.client, ctx.networkId, [
          { thought_id: thoughtId, properties: { 'Заметка': null } },
        ]);
        assert.equal(countRows(), 1, 'null оставляет пустую строку');

        const removed = toolJson<{ property_id: string; deleted: boolean }>(
          await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            key: 'Заметка',
          }),
        );
        assert.equal(removed.deleted, true);
        assert.equal(removed.property_id, propId);
        assert.equal(countRows(), 0, 'строка значения удалена целиком');

        const card = toolJson<{ properties: Array<{ property_name?: string }> }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: thoughtId },
          }),
        );
        assert.equal(
          card.properties.some((p) => p.property_name === 'Заметка'),
          false,
          'в карточке свойства больше нет',
        );

        // Идемпотентность: повторный вызов — no-op без эффекта.
        const again = toolJson<{ deleted: boolean }>(
          await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: thoughtId,
            key: 'Заметка',
          }),
        );
        assert.equal(again.deleted, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops properties.remove без value: side — только адрес коллизии, на однозначном имени — 422 (микро-круг 82d13d13, 74e94948)', async () => {
    // Микро-круг 82d13d13: без `value` параметр `side` не должен молча
    // игнорироваться. С 0.17.2 (задача 74e94948, требование ce82641f) `side` —
    // технический адрес коллизии display-имён РАЗНЫХ свойств и направление не
    // выбирает: у однозначного имени отказ `details.field = "side"`, а
    // значение снимается по имени без `side`.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const propId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
           VALUES (?, '00000000-0000-4000-8000-0000000000ba5e', 'Заметка side', 'заметка side', 'text', NULL, NULL, '2024', '2024')`,
        )
        .run(propId);
      const parent = createThoughtType(ndb, { name: 'TEST 82d13d13 родитель' }, USER);
      const child = createThoughtType(
        ndb,
        { name: 'TEST 82d13d13 потомок', parent_id: parent.id },
        USER,
      );
      const linkType = createLinkType(
        ndb,
        { name_forward: 'TEST 82d13d13 связано', name_reverse: 'TEST 82d13d13 связано' },
        USER,
      );
      // Привязка source у родителя + материализованное target-зеркало у потомка
      // дают ДВЕ записи эффективного набора с одним ключом — но обе принадлежат
      // ОДНОМУ свойству: по норме 74e94948 `side` здесь адресовать нечего,
      // значение снимается по имени без `side`.
      createTypeProperty(
        ndb,
        'thought_type',
        parent.id,
        {
          key: 'TEST 82d13d13 связано',
          value_type: 'link',
          side: 'source',
          config: { link_type_id: linkType.id, allowed_target_type_ids: [child.id] },
        },
        USER,
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const peer = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'TEST 82d13d13 цель',
          type_id: child.id,
        });
        const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'TEST 82d13d13 владелец',
          type_id: child.id,
          // Типизированное ребро owner→peer — значением свойства-связи
          // (снятый `links[]` с `type_id`, задача b6c867d4).
          properties: { 'TEST 82d13d13 связано': peer.id },
        });
        await callWrite(handle.client, ctx.networkId, [
          { thought_id: owner.id, properties: { 'Заметка side': 'черновик' } },
        ]);
        const countRows = (): number =>
          (
            ndb
              .prepare(
                'SELECT COUNT(*) AS c FROM property_values WHERE owner_id = ? AND property_id = ?',
              )
              .get(owner.id, propId) as { c: number }
          ).c;
        assert.equal(countRows(), 1, 'скалярное значение записано');

        // side на скалярном свойстве — 422 адреса стороны, значение на месте
        // (прежний текст «side is set only for link properties» по норме
        // 74e94948 заменён отказом «сторона — только адрес коллизии»).
        const scalar = await callOp(handle.client, 'properties.remove', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: owner.id,
          key: 'Заметка side',
          side: 'source',
        });
        assert.equal(countRows(), 1, 'значение скаляра осталось на месте');
        assert.equal(scalar.isError, true, 'side на скаляре — отказ');
        assert.match(toolText(scalar), /side is a technical address/);
        assert.match(toolText(scalar), /"field":"side"/);

        const outTargets = (): string[] =>
          getLinkPropertyValues(ndb, 'thought', owner.id, linkType.id, 'out').map(
            (v) => v.target_id,
          );
        assert.deepEqual(outTargets(), [peer.id], 'ребро owner→peer на месте');

        // У свойства-связи с симметричным именем side тоже адресовать нечего:
        // обе записи эффективного набора принадлежат ОДНОМУ свойству.
        const wrongSide = await callOp(handle.client, 'properties.remove', {
          network_id: ctx.networkId,
          owner_type: 'thought',
          owner_id: owner.id,
          key: 'TEST 82d13d13 связано',
          side: 'target',
        });
        assert.equal(wrongSide.isError, true, 'side у однозначного имени — отказ');
        assert.match(toolText(wrongSide), /side is a technical address/);
        assert.deepEqual(outTargets(), [peer.id], 'ребро не тронуто отказом');

        // Значение целиком снимается по имени без `side`.
        const removed = toolJson<{ property_id: string; deleted: boolean }>(
          await callOp(handle.client, 'properties.remove', {
            network_id: ctx.networkId,
            owner_type: 'thought',
            owner_id: owner.id,
            key: 'TEST 82d13d13 связано',
          }),
        );
        assert.equal(removed.deleted, true, 'значение свойства-связи удалено');
        assert.deepEqual(outTargets(), [], 'цель ребра снята');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.properties.set single form coerces stringified bool/number scalars, garbage still rejected (0.5.3)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed a type with bool/number/text properties (direct inserts).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeId = createThoughtType(ndb, { name: 'Coerce' }, ctx.adminId).id;
      const boolProp = createTypeProperty(ndb, 'thought_type', typeId, {
        key: 'enabled',
        value_type: 'bool',
      }, USER);
      const numProp = createTypeProperty(ndb, 'thought_type', typeId, {
        key: 'rank',
        value_type: 'number',
      }, USER);
      const textProp = createTypeProperty(ndb, 'thought_type', typeId, {
        key: 'label',
        value_type: 'text',
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Коэрс',
          type_id: typeId,
        });
        const thoughtId = created.id;

        const setProp = (key: string, value: unknown) =>
          handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ thought_id: thoughtId, properties: { [key]: value } }],
            },
          });
        const readRow = (propertyId: string) =>
          ndb
            .prepare(
              'SELECT value_bool, value_number, value_text FROM property_values WHERE owner_id = ? AND property_id = ?',
            )
            .get(thoughtId, propertyId) as {
            value_bool: number | null;
            value_number: number | null;
            value_text: string | null;
          };

        // Real booleans and numbers keep working unchanged through the batch.
        let res = await setProp('enabled', true);
        assert.equal(res.isError, undefined, toolText(res));
        assert.equal(readRow(boolProp.property_id).value_bool, 1);

        res = await setProp('rank', 42);
        assert.equal(res.isError, undefined, toolText(res));
        assert.equal(readRow(numProp.property_id).value_number, 42);

        // Text properties keep strings as-is.
        res = await setProp('label', 'true');
        assert.equal(res.isError, undefined, toolText(res));
        assert.equal(readRow(textProp.property_id).value_text, 'true');

        // Garbage strings are rejected by the strict domain validation.
        for (const [key, value, pattern] of [
          ['enabled', 'да', /expects a boolean/],
          ['rank', 'abc', /expects a number/],
          ['rank', '', /expects a number/],
        ] as const) {
          const rejected = await setProp(key, value);
          assert.equal(rejected.isError, true);
          assert.match(toolText(rejected), pattern);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.properties.set writes and resolves multiple thought_ref values', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed a multiple thought_ref property (direct inserts).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const bookType = createThoughtType(ndb, { name: 'BookMR' }, ctx.adminId);
      const def = seedThoughtRefProperty(ndb, 'thought_type', bookType.id, 'authors', { multiple: true }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const author1 = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Автор 1',
        });
        const author2 = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Автор 2',
        });
        const a1 = author1.id;
        const a2 = author2.id;
        const book = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Книга',
          type_id: bookType.id,
        });
        const bookId = book.id;

        // Array form — accepted for config.multiple thought_ref properties
        // (через батч `etn.thoughts.write`, свойства одной картой).
        await setPropertiesViaWrite(handle.client, ctx.networkId, bookId, { authors: [a1, a2] });
        const stored = ndb
          .prepare('SELECT value_thought_ref FROM property_values WHERE owner_id = ? AND property_id = ?')
          .get(bookId, def.property_id) as { value_thought_ref: string };
        assert.deepEqual(JSON.parse(stored.value_thought_ref), [a1, a2]);

        // etn.thoughts.get resolves the array into [{id, title}] (N4).
        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: bookId },
        });
        assert.equal(got.isError, undefined);
        const card = toolJson<{ properties: Array<{ property_id: string; value: unknown }> }>(got);
        const prop = card.properties.find((p) => p.property_id === def.property_id);
        assert.deepEqual(prop?.value, [
          { id: a1, title: 'Автор 1' },
          { id: a2, title: 'Автор 2' },
        ]);

        // An array on a single-valued property is rejected.
        const personType = createThoughtType(ndb, { name: 'PersonMR' }, ctx.adminId);
        seedThoughtRefProperty(ndb, 'thought_type', personType.id, 'ref', {}, USER);
        const owner = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Владелец',
          type_id: personType.id,
        });
        const ownerId = owner.id;
        const rejected = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: ownerId, properties: { ref: [a1] } }],
          },
        });
        assert.equal(rejected.isError, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list effective properties expose registry property_id; service binding fields stay out (f14cd5f1, 0.8.3)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Two types + one registry property attached to both — confirms
      // `property_id` is the REGISTRY id, not the binding id, and that the
      // same registry property appears once per type with a stable id.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const parentType = createThoughtType(ndb, { name: 'Проект-prop' }, ctx.adminId);
      const childType = createThoughtType(
        ndb,
        { name: 'Подпроект-prop', parent_id: parentType.id },
        ctx.adminId,
      );
      const ownProp = createTypeProperty(ndb, 'thought_type', parentType.id, {
        key: 'дедлайн',
        value_type: 'date',
        required: true,
        description: 'крайний срок',
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(listed.isError, undefined, toolText(listed));
        const result = toolJson<{
          thought_types: Array<{
            id: string;
            name: string;
            properties: Array<{
              key: string;
              property_id: string;
              inherited: boolean;
              value_type: string;
              required: boolean;
              default_value: unknown;
              description: string | null;
            }>;
          }>;
        }>(listed);

        // The parent's own binding: registry id, not "inherited".
        const parentEntry = result.thought_types.find((t) => t.id === parentType.id);
        assert.ok(parentEntry, 'parent type must be listed');
        const parentOwn = parentEntry.properties.find((p) => p.key === 'дедлайн');
        assert.ok(parentOwn, 'parent must expose the deadline property');
        assert.equal(parentOwn.property_id, ownProp.property_id, 'property_id is the registry id');
        assert.equal(parentOwn.inherited, false);
        // 0.8.3: сервисные поля адресации/переопределения привязки не отдаются.
        assert.equal('defined_on' in parentOwn, false);
        assert.equal('defined_on_name' in parentOwn, false);
        assert.equal(parentOwn.value_type, 'date');
        assert.equal(parentOwn.required, true);

        // The child inherits: same registry property_id, `inherited: true`.
        const childEntry = result.thought_types.find((t) => t.id === childType.id);
        assert.ok(childEntry, 'child type must be listed');
        const childInherited = childEntry.properties.find((p) => p.key === 'дедлайн');
        assert.ok(childInherited, 'child must see the inherited property');
        assert.equal(childInherited.property_id, ownProp.property_id, 'inherited binding carries the same registry id');
        assert.equal(childInherited.inherited, true);
        assert.equal('defined_on' in childInherited, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.write пишет внетиповое свойство мысли (0.14.1, ADR cb95fb4e)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Registry has two properties: `priority` attached to `Issue`, `note`
      // attached to `Memo`. 0.14.1: запись `note` у мысли типа `Issue`
      // разрешена — значение вне типа штатно.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const issueType = createThoughtType(ndb, { name: 'Issue-prop' }, ctx.adminId);
      const memoType = createThoughtType(ndb, { name: 'Memo-prop' }, ctx.adminId);
      createTypeProperty(ndb, 'thought_type', issueType.id, {
        key: 'priority',
        value_type: 'text',
      }, USER);
      const noteProp = createTypeProperty(ndb, 'thought_type', memoType.id, {
        key: 'note',
        value_type: 'text',
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Задача',
          type_id: issueType.id,
        });
        const thoughtId = created.id;

        // Single-form: значение вне типа пишется и читается с outside_type.
        const single = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, properties: { note: 'это лишнее' } }],
          },
        });
        assert.notEqual(single.isError, true, 'внетиповое свойство должно записываться');

        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const card = toolJson<{
          properties: Array<{ property_id: string; value: unknown; outside_type?: boolean }>;
        }>(got);
        const noteValue = card.properties.find((p) => p.property_id === noteProp.property_id);
        assert.ok(noteValue !== undefined, 'значение вне типа видно в карточке');
        assert.equal(noteValue.value, 'это лишнее');
        assert.equal(noteValue.outside_type, true);

        // Правка внетипового значения разрешена.
        const edited = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, properties: { note: 'исправлено' } }],
          },
        });
        assert.notEqual(edited.isError, true);

        // Свойства нет в справочнике — 422 VALIDATION_ERROR, неявного создания нет.
        const missing = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, properties: { unknown_property: 'x' } }],
          },
        });
        assert.equal(missing.isError, true);
        assert.match(toolText(missing), /is not in the network registry/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.get exposes outside_type + property_name + value_type for orphaned values (f14cd5f1)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed a registry property, attach it to the type, write a value, then
      // detach the binding — the stored value becomes «outside type» and the
      // MCP read must surface the registry name + value_type so the agent can
      // render it (and avoid overwriting the orphan).
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const type = createThoughtType(ndb, { name: 'Issue-orphan' }, ctx.adminId);
      const propDef = createTypeProperty(ndb, 'thought_type', type.id, {
        key: 'priority',
        value_type: 'text',
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Карточка',
          type_id: type.id,
        });
        const thoughtId = created.id;

        // Write a real value while attached.
        await setPropertiesViaWrite(handle.client, ctx.networkId, thoughtId, {
          priority: 'high',
        });

        // While attached, the read is the boring case: `outside_type: false`.
        const attached = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const attachedCard = toolJson<{
          properties: Array<{
            property_id: string;
            property_name: string;
            value_type: string;
            outside_type: boolean;
            value: unknown;
          }>;
        }>(attached);
        const attachedProp = attachedCard.properties.find(
          (p) => p.property_id === propDef.property_id,
        );
        assert.ok(attachedProp, 'attached value must be present');
        assert.equal(attachedProp.outside_type, false);
        assert.equal(attachedProp.property_name, 'priority');
        assert.equal(attachedProp.value_type, 'text');
        assert.equal(attachedProp.value, 'high');

        // Detach: the value stays in storage but the type chain no longer
        // exposes the property. Next read must flag it `outside_type: true`.
        const { deleteTypeProperty } = await import(
          '../src/domain/property-service.js'
        );
        deleteTypeProperty(ndb, propDef.id, USER);

        const orphan = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const orphanCard = toolJson<{
          properties: Array<{
            property_id: string;
            property_name: string;
            value_type: string;
            outside_type: boolean;
            value: unknown;
          }>;
        }>(orphan);
        const orphanProp = orphanCard.properties.find(
          (p) => p.property_id === propDef.property_id,
        );
        assert.ok(orphanProp, 'orphan value must still be returned with its registry metadata');
        assert.equal(orphanProp.outside_type, true, 'detached value must carry outside_type=true');
        assert.equal(orphanProp.property_name, 'priority', 'registry name is required to render');
        assert.equal(orphanProp.value_type, 'text', 'registry value_type is required to render');
        assert.equal(orphanProp.value, 'high', 'value is preserved');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.create surfaces warnings when the assigned type has ' +
    'unfilled required properties (O6)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const type = createThoughtType(ndb, { name: 'Issue' }, ctx.adminId);
      const required = createTypeProperty(ndb, 'thought_type', type.id, {
        key: 'status',
        value_type: 'text',
        required: true,
      }, USER);
      // Optional property — must not appear in warnings.
      createTypeProperty(ndb, 'thought_type', type.id, { key: 'description', value_type: 'text' }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Создание через батч `etn.thoughts.write` — предупреждения
        // считает тот же домен (bundle-сервис) для каждого элемента.
        const res = await callWrite(handle.client, ctx.networkId, [
          { ref: 'card', thought: { title: 'Карточка', type_id: type.id } },
        ]);
        const result = res.items[0]!;
        assert.equal(result.version, 1);
        assert.ok(Array.isArray(result.warnings));
        assert.equal(result.warnings.length, 1);
        const w = result.warnings[0]! as {
          code: string;
          key: string;
          property_id: string;
          defined_on: string;
          value_type: string;
          inherited: boolean;
        };
        assert.equal(w.code, 'REQUIRED_PROPERTY_MISSING');
        assert.equal(w.key, 'status');
        assert.equal(w.property_id, required.property_id);
        assert.equal(w.defined_on, type.id);
        assert.equal(w.value_type, 'text');
        assert.equal(w.inherited, false);

        // A thought created without a type does not report warnings — the root
        // type intentionally has no required properties (docs/08-ui-spec.md §8.1).
        const plain = await callWrite(handle.client, ctx.networkId, [
          { ref: 'plain', thought: { title: 'Безтиповая' } },
        ]);
        assert.equal(plain.items[0]!.warnings.length, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.update returns warnings only when type_id changes (O6)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const plain = createThoughtType(ndb, { name: 'Plain' }, ctx.adminId);
      const issue = createThoughtType(ndb, { name: 'Issue' }, ctx.adminId);
      createTypeProperty(ndb, 'thought_type', issue.id, {
        key: 'priority',
        value_type: 'text',
        required: true,
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // 1) Create a typed thought with no required gaps.
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Тип сменится',
          type_id: plain.id,
        });
        const { id } = created;

        // 2) Type switch without touching the title must NOT emit warnings —
        //    the contract didn't change (`on_duplicate: 'update'` находит
        //    мысль по названию и правит только type).
        const renamed = await callWrite(handle.client, ctx.networkId, [
          { ref: 'u1', thought: { title: 'Тип сменится', type_id: plain.id }, on_duplicate: 'update' },
        ]);
        assert.equal(renamed.items[0]!.warnings.length, 0);

        // 3) Switching to a type with an unfilled required property MUST emit
        //    warnings, including the `inherited` flag for ancestors. Смена типа
        //    идёт по явному `thought_id`: гейт дублей (задача bf9f46bd)
        //    блокирует/переиспользует только точный матч ТОГО ЖЕ типа, поэтому
        //    апдейт по названию со сменой типа больше не «находит» мысль.
        const switched = await callWrite(handle.client, ctx.networkId, [
          { ref: 'u2', thought_id: id, type_id: issue.id },
        ]);
        const switchedWarnings = switched.items[0]!.warnings as Array<{
          code: string;
          key: string;
          inherited: boolean;
        }>;
        assert.ok(Array.isArray(switched.items[0]!.warnings));
        assert.equal(switchedWarnings.length, 1);
        assert.equal(switchedWarnings[0]!.code, 'REQUIRED_PROPERTY_MISSING');
        assert.equal(switchedWarnings[0]!.key, 'priority');
        assert.equal(switchedWarnings[0]!.inherited, false);

        // 4) Filling the gap and re-patching (without type change) clears warnings.
        await setPropertiesViaWrite(handle.client, ctx.networkId, id, { priority: 'high' });
        const patched = await callWrite(handle.client, ctx.networkId, [
          { ref: 'u3', thought: { title: 'Тип сменится', type_id: issue.id }, on_duplicate: 'update' },
        ]);
        assert.equal(patched.items[0]!.warnings.length, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.upsert_bundle returns warnings[] (always present) and clears them ' +
    'when the bundle supplies the missing required properties (O6)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const issue = createThoughtType(ndb, { name: 'Bug' }, ctx.adminId);
      const status = createTypeProperty(ndb, 'thought_type', issue.id, {
        key: 'status',
        value_type: 'text',
        required: true,
      }, USER);
      const owner = createTypeProperty(ndb, 'thought_type', issue.id, {
        key: 'owner',
        value_type: 'text',
        required: true,
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Incomplete bundle — `status` and `owner` are missing.
        const incomplete = await callWrite(handle.client, ctx.networkId, [
          {
            ref: 'bug',
            thought: { title: 'Баг в логине', type_id: issue.id },
            comment: { body_md: 'Не воспроизводится на stage.' },
          },
        ]);
        const incompleteResult = incomplete.items[0]!;
        const incompleteWarnings = incompleteResult.warnings as Array<{
          code: string;
          key: string;
          property_id: string;
        }>;
        const missing = incompleteWarnings.map((w) => w.key).sort();
        assert.deepEqual(missing, ['owner', 'status']);
        for (const w of incompleteWarnings) {
          assert.equal(w.code, 'REQUIRED_PROPERTY_MISSING');
        }
        assert.ok(incompleteWarnings.length > 0);

        // Complete bundle — `properties` fills both gaps; warnings is empty.
        const complete = await callWrite(handle.client, ctx.networkId, [
          { thought_id: incompleteResult.id, properties: { status: 'open', owner: 'alice' } },
        ]);
        assert.ok(Array.isArray(complete.items[0]!.warnings));
        assert.equal(complete.items[0]!.warnings.length, 0);

        // Bundle for an untyped thought reports an empty `warnings`, not an
        // absent field — callers can rely on the shape.
        const untTyped = await callWrite(handle.client, ctx.networkId, [
          { ref: 'plain', thought: { title: 'Просто мысль' } },
        ]);
        assert.ok(Array.isArray(untTyped.items[0]!.warnings));
        assert.equal(untTyped.items[0]!.warnings.length, 0);

        // Property-id echo check (use a fresh incomplete bundle).
        const again = await callWrite(handle.client, ctx.networkId, [
          { ref: 'bug2', thought: { title: 'Ещё баг', type_id: issue.id } },
        ]);
        const againWarnings = again.items[0]!.warnings as Array<{ property_id: string }>;
        const propertyIds = new Set(againWarnings.map((w) => w.property_id));
        assert.ok(propertyIds.has(status.property_id));
        assert.ok(propertyIds.has(owner.property_id));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // -------------------------------------------------------------------------
  // `etn.changes.list` — task O9, delta feed over the real-time event_log.
  // -------------------------------------------------------------------------

  it('changes.list on an empty network: empty events, null cursor, not truncated (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 });
        assert.equal(result.isError, undefined);
        const body = toolJson<McpChangesListResult>(result);
        assert.deepEqual(body.events, []);
        assert.equal(body.cursor.min_seq, null);
        assert.equal(body.cursor.max_seq, null);
        assert.equal(body.truncated, false);
        assert.equal(body.limit, 1000);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list surfaces events emitted by a mutating tool (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Конкуренты 1С',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        assert.equal(typeof created.id, 'string');

        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 });
        assert.equal(result.isError, undefined);
        const body = toolJson<McpChangesListResult>(result);
        assert.equal(body.cursor.min_seq, 1);
        assert.ok((body.cursor.max_seq ?? 0) >= 2);
        const types = body.events.map((e) => e.type).sort();
        assert.ok(types.includes('thought.created'), `types: ${types.join(',')}`);
        assert.ok(types.includes('link.created'), `types: ${types.join(',')}`);
        // Ascending seq, compact projection: only type/seq/ts/data/audience.
        for (const e of body.events) {
          assert.equal(typeof e.seq, 'number');
          assert.equal(typeof e.ts, 'string');
          assert.ok(e.audience === 'network' || e.audience === 'user');
          assert.ok(typeof e.type === 'string');
        }
        for (let i = 1; i < body.events.length; i++) {
          assert.ok(
            (body.events[i]?.seq ?? 0) > (body.events[i - 1]?.seq ?? 0),
            'events must be ascending by seq',
          );
        }
        // `thought.created` payload exposes the new thought id (sanity).
        const created_ = body.events.find((e) => e.type === 'thought.created');
        assert.ok(created_ !== undefined);
        const payload = created_!.data as { thought?: { id?: string; title?: string } };
        assert.equal(payload.thought?.title, 'Конкуренты 1С');
        assert.equal(typeof payload.thought?.id, 'string');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('событие link.created публикуется для рёбер, созданных set-записью свойства-связи (1b719d76)', async () => {
    // Симптом: рёбра, созданные записью свойства-связи через `properties`
    // (set-запись `etn.thoughts.write`), не публиковали `link.created`, тогда
    // как `etn.properties.add` — публикует; подписчики и журнал `changes.list`
    // не видели новых рёбер. Теперь путь set-записи выровнен.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const lt = createLinkType(
        ndb,
        { name_forward: 'TEST 1b719d76 затрагивает', name_reverse: 'TEST 1b719d76 затронут' },
        ctx.adminId,
      );
      const type = createThoughtType(ndb, { name: 'TEST 1b719d76 носитель' }, ctx.adminId);
      const prop = createTypeProperty(
        ndb,
        'thought_type',
        type.id,
        {
          key: 'TEST 1b719d76 затрагивает',
          value_type: 'link',
          config: { link_type_id: lt.id, direction: 'out' },
        },
        ctx.adminId,
      );
      const linkKey = (
        ndb.prepare('SELECT name FROM properties_v WHERE id = ?').get(prop.property_id) as {
          name: string;
        }
      ).name;

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'TEST 1b719d76 цель',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });

        const written = toolJson<{ items: Array<{ properties?: Record<string, { id: string | null; targets?: string[]; added?: Array<{ target_id: string; link_id: string; created: boolean; restored: boolean }> }> }> }>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                {
                  ref: 'owner',
                  thought: { title: 'TEST 1b719d76 носитель', type_id: type.id },
                  properties: { [linkKey]: target.id },
                },
              ],
            },
          }),
        );
        const echo = written.items[0]!.properties?.[linkKey];
        assert.deepEqual(echo?.targets, [target.id], `echo targets: ${JSON.stringify(echo)}`);
        assert.equal(echo?.added?.length, 1, `echo added: ${JSON.stringify(echo)}`);
        assert.equal(echo?.added?.[0]?.target_id, target.id);
        assert.equal(echo?.added?.[0]?.created, true);

        const body = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 }),
        );
        const createdLinks = body.events.filter((e) => e.type === 'link.created');
        assert.ok(
          createdLinks.length >= 1,
          `link.created must be published for the property-set edge: ${body.events.map((e) => e.type).join(',')}`,
        );
        const payload = createdLinks[createdLinks.length - 1]!.data as { link?: { id?: string } };
        assert.equal(payload.link?.id, echo?.added?.[0]?.link_id, 'event must carry the created link id');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('событие link.created публикуется для рёбер link-дефолтов при создании мысли (8655842b)', async () => {
    // Симптом: создание мысли типа с непустым link-дефолтом материализовало
    // рёбра (обе стороны привязки), но не публиковало `link.created` — ни
    // подписчики, ни журнал `changes.list` их не видели. Теперь путь создания
    // мысли выровнен со свойством-связью, set-записью свойств и
    // `etn.properties.add`.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const sourceType = createThoughtType(ndb, { name: 'TEST 8655842b источник' }, ctx.adminId);
      const targetType = createThoughtType(ndb, { name: 'TEST 8655842b назначение' }, ctx.adminId);
      const prop = createNetworkProperty(
        ndb,
        {
          name: 'TEST 8655842b дефолт',
          value_type: 'link',
          name_forward: 'TEST 8655842b дефолт',
          name_reverse: 'TEST 8655842b дефолт обратно',
        },
        ctx.adminId,
      );
      const defaultLinkTypeId = (prop.config as { link_type_id: string }).link_type_id;
      // Обе стороны привязки: сторона источника (значение — цели) и сторона
      // назначения (значение — источники) создают рёбра разными ветками
      // createThought.
      createTypeProperty(
        ndb,
        'thought_type',
        sourceType.id,
        { key: 'TEST 8655842b дефолт', value_type: 'link', side: 'source' },
        ctx.adminId,
      );
      createTypeProperty(
        ndb,
        'thought_type',
        targetType.id,
        { key: 'TEST 8655842b дефолт', value_type: 'link', side: 'target' },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Мысли-значения дефолтов создаём ДО установки override и с нужными
        // типами: сторона источника допускает в цели только тип назначения
        // (привязки свойства), а типы без default-значений создаются чисто.
        const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'TEST 8655842b цель',
          type_id: targetType.id,
        });
        const source = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'TEST 8655842b мысль-источник',
          type_id: sourceType.id,
        });
        // Цель для дефолта стороны источника, источник — для стороны назначения.
        setTypePropertyDefaultOverride(ndb, 'thought_type', sourceType.id, prop.id, [target.id], ctx.adminId);
        setTypePropertyDefaultOverride(ndb, 'thought_type', targetType.id, prop.id, [source.id], ctx.adminId);

        const written = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 's', thought: { title: 'TEST 8655842b новая-источник', type_id: sourceType.id } },
              { ref: 't', thought: { title: 'TEST 8655842b новая-назначение', type_id: targetType.id } },
            ],
          },
        });
        assert.equal(written.isError, undefined, toolText(written));
        // Эхо `default_link_ids` — живой ответный контракт: каждая новая мысль
        // называет своё дефолтное ребро (обе стороны привязки дают по одному).
        const writtenItems = toolJson<WriteToolResult>(written).items;
        assert.deepEqual(
          writtenItems.map((item) => item.default_link_ids?.length),
          [1, 1],
          `echo default_link_ids: ${JSON.stringify(writtenItems.map((item) => item.default_link_ids))}`,
        );
        const sourceEdgeIds = ndb
          .prepare(
            `SELECT id FROM links WHERE type_id = ? AND marked_for_deletion = 0
              ORDER BY source_id, target_id`,
          )
          .all(defaultLinkTypeId) as Array<{ id: string }>;
        assert.equal(
          sourceEdgeIds.length,
          2,
          `two default edges must be materialized: ${JSON.stringify(sourceEdgeIds)}`,
        );
        const defaultEdgeIds = sourceEdgeIds.map((row) => row.id);

        const body = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 }),
        );
        const publishedIds = body.events
          .filter((e) => e.type === 'link.created')
          .map((e) => (e.data as { link?: { id?: string } }).link?.id);
        for (const linkId of defaultEdgeIds) {
          assert.ok(
            publishedIds.includes(linkId),
            `link.created must be published for the default edge ${linkId}: ${publishedIds.join(',')}`,
          );
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list honours since_seq and limit (O9)', async () => {    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        for (const title of ['Раз', 'Два', 'Три']) {
          await createThoughtViaWrite(handle.client, ctx.networkId, { title });
        }
        const cursor = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 }),
        );
        const maxSeq = cursor.cursor.max_seq;
        assert.ok(maxSeq !== null && maxSeq > 1);

        // since_seq = maxSeq → no further events.
        const tail = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: maxSeq }),
        );
        assert.equal(tail.events.length, 0);
        assert.equal(tail.cursor.max_seq, maxSeq);

        // since_seq = maxSeq - 1 → exactly one event (the last).
        const one = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: maxSeq - 1 }),
        );
        assert.equal(one.events.length, 1);
        assert.equal(one.events[0]?.seq, maxSeq);

        // limit caps the response.
        const limited = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0, limit: 2 }),
        );
        assert.equal(limited.events.length, 2);
        assert.equal(limited.limit, 2);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list reports truncated when since_seq is older than the retained buffer (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Seed five `thought.created` events (no links → one event each).
        for (const title of ['Один', 'Два', 'Три', 'Четыре', 'Пять']) {
          await createThoughtViaWrite(handle.client, ctx.networkId, { title });
        }

        const before = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 }),
        );
        const minSeq = before.cursor.min_seq;
        const maxSeq = before.cursor.max_seq;
        assert.ok(minSeq !== null && minSeq >= 1);
        assert.ok(maxSeq !== null && maxSeq - minSeq >= 4);

        // Simulate retention-window prune: drop the first three rows so the
        // retained window starts at `minSeq + 3` while at least two events
        // are still around.
        const newMin = minSeq + 3;
        ctx.rawDb
          .prepare('DELETE FROM event_log WHERE network_id = ? AND seq < ?')
          .run(ctx.networkId, newMin);
        // A `since_seq` strictly older than `newMin - 1` (i.e. < newMin - 1)
        // signals a lost event and must trip `truncated: true`. Pick the
        // earliest such value that still passes zod's `min(0)`.
        const stale = Math.max(0, newMin - 2);

        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: stale });
        assert.equal(result.isError, undefined);
        const body = toolJson<McpChangesListResult>(result);
        assert.equal(body.truncated, true, 'stale since_seq must trigger truncated');

        // First call (since_seq = 0) is never truncated, even if min_seq > 1.
        const fresh = toolJson<McpChangesListResult>(
          await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 }),
        );
        assert.equal(fresh.truncated, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list filters audience:user events by actor user_id (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed two synthetic events directly: one network-audience and one
      // user-audience authored by *another* user. The caller (adminId) must
      // see the network event and not the user event.
      const otherUserId = randomUUID();
      const dataSelf = JSON.stringify({
        actor: { user_id: ctx.adminId, client_id: 'self' },
        audience: 'user',
        data: { value: 'self' },
      });
      const dataNetwork = JSON.stringify({
        actor: { user_id: ctx.adminId, client_id: 'self' },
        audience: 'network',
        data: { hello: 'world' },
      });
      const dataOther = JSON.stringify({
        actor: { user_id: otherUserId, client_id: 'other' },
        audience: 'user',
        data: { private: 'no' },
      });
      const ts = new Date().toISOString();
      ctx.sys.appendEvent(ctx.networkId, 1, 'user-preference.updated', dataSelf, ts);
      ctx.sys.appendEvent(ctx.networkId, 2, 'thought.created', dataNetwork, ts);
      ctx.sys.appendEvent(ctx.networkId, 3, 'user-preference.updated', dataOther, ts);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 });
        assert.equal(result.isError, undefined);
        const body = toolJson<McpChangesListResult>(result);
        const typesAndAudiences = body.events.map(
          (e) => `${e.type}#${e.audience}`,
        );
        assert.ok(typesAndAudiences.includes('thought.created#network'));
        assert.ok(typesAndAudiences.includes('user-preference.updated#user'));
        assert.ok(
          !typesAndAudiences.some((s) => s === 'user-preference.updated#user' && s.includes('no')),
          'no foreign-audience:user events must leak',
        );
        // All returned audience:user entries must belong to the caller.
        for (const e of body.events) {
          if (e.audience === 'user') {
            const payload = e.data as { value?: string; private?: string };
            assert.ok(
              payload.private === undefined,
              `leaked foreign user-audience event: ${JSON.stringify(payload)}`,
            );
          }
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list rejects users without membership in the target network (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Build a second user + key that has no membership in ctx.networkId.
      const strangerId = randomUUID();
      ctx.sys.createUser({
        id: strangerId,
        username: 'stranger',
        displayName: 'Stranger',
        isAdmin: false,
        isFirstUser: false,
      });
      const gen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: strangerId,
        label: 'stranger',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });

      const handle = await connectMcpClient(ctx, gen.key);
      try {
        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 });
        assert.equal(result.isError, true);
        assert.match(toolText(result), /not a member|FORBIDDEN/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('changes.list is reachable by a read-only key (O9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.readOnlyKey);
      try {
        const result = await callOp(handle.client, 'changes.list', { network_id: ctx.networkId, since_seq: 0 });
        assert.equal(result.isError, undefined);
        const body = toolJson<McpChangesListResult>(result);
        assert.equal(body.cursor.min_seq, null);
        assert.equal(body.events.length, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.search honours limit + offset and walks the full result tail (O11)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Five thoughts sharing a unique token: every match lands in
        // by_names, so `limit`/`offset` there are easy to reason about.
        const TOKEN = `paginate_o11_${randomUUID().replace(/-/g, '')}`;
        const createdIds = new Set<string>();
        for (let i = 0; i < 5; i++) {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: `${TOKEN} entry ${i}`,
          });
          createdIds.add(created.id);
        }

        // Page 1 (offset 0, limit 2): 2 hits, totals unchanged.
        const p1 = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            limit: 2,
            offset: 0,
          },
        });
        assert.equal(p1.isError, undefined, toolText(p1));
        const r1 = toolJson<{
          by_names: Array<{ thought_id: string }>;
          meta: { total_in_group: { names: number; texts: number; links: number; chronology: number } };
        }>(p1);
        assert.equal(r1.by_names.length, 2);
        assert.equal(r1.meta.total_in_group.names, 5);

        // Page 2 (offset 2, limit 2): next 2 hits, totals still 5.
        const p2 = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            limit: 2,
            offset: 2,
          },
        });
        const r2 = toolJson<{
          by_names: Array<{ thought_id: string }>;
          meta: { total_in_group: { names: number } };
        }>(p2);
        assert.equal(r2.by_names.length, 2);
        assert.equal(r2.meta.total_in_group.names, 5);

        // Pages must not overlap and together cover all five thoughts.
        const seen = new Set<string>();
        for (const h of [...r1.by_names, ...r2.by_names]) seen.add(h.thought_id);
        assert.equal(seen.size, 4, 'pages must be disjoint');
        for (const id of seen) assert.ok(createdIds.has(id), 'hits belong to the created set');

        // Page 3 (offset 4): the tail — exactly 1 hit.
        const p3 = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            limit: 2,
            offset: 4,
          },
        });
        const r3 = toolJson<{
          by_names: Array<{ thought_id: string }>;
          meta: { total_in_group: { names: number } };
        }>(p3);
        assert.equal(r3.by_names.length, 1);
        assert.equal(r3.meta.total_in_group.names, 5);

        // Page 4 (offset 5): past the end — empty page, totals still report 5.
        const p4 = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            limit: 2,
            offset: 5,
          },
        });
        const r4 = toolJson<{
          by_names: Array<{ thought_id: string }>;
          meta: { total_in_group: { names: number } };
        }>(p4);
        assert.equal(r4.by_names.length, 0);
        assert.equal(r4.meta.total_in_group.names, 5);

        // Sanity: omitting offset behaves like offset: 0.
        const defaultPage = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            limit: 2,
          },
        });
        const rd = toolJson<{
          by_names: Array<{ thought_id: string }>;
        }>(defaultPage);
        assert.deepEqual(
          rd.by_names.map((h) => h.thought_id),
          r1.by_names.map((h) => h.thought_id),
        );

        // Negative offset is rejected by the input schema.
        const bad = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: TOKEN,
            scope: 'names',
            offset: -1,
          },
        });
        assert.equal(bad.isError, true);
        assert.match(toolText(bad), /offset|VALIDATION/i);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  describe('compact response projection (task O12)', () => {
    /**
     * Seed a thought whose row has every visual/style field populated plus a
     * child link whose edge row also carries `color`/`style`/`width`
     * overrides. Returns the ids so the test can address child / grandchild.
     * Direct SQL inserts mirror the patterns the N6 catalogue test uses
     * (no MCP tool creates link types).
     */
    function seedRichGraph(ctx: McpTestContextLocal): {
      childId: string;
      grandId: string;
      linkTypeId: string;
    } {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const linkTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO link_types (id, name_forward, name_reverse, description, color, style, width,
                                   version, created_at, updated_at, created_by)
           VALUES (?, 'связан', 'связан_обратно', 'Описание типа', '#ff0000', 'dashed', 3,
                   1, '2024', '2024', 'u')`,
        )
        .run(linkTypeId);
      const childId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                 icon, icon_kind, icon_attachment_id,
                                 fg_color, bg_color,
                                 font_bold, font_italic, font_underline, font_strike,
                                 font_manual,
                                 version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Цветная мысль', 'цветная мысль', NULL, 1, 0, 0,
                   '🎨', 'emoji', NULL,
                   '#112233', '#445566',
                   1, 0, 1, 0,
                   5,  -- bit 0 (bold) + bit 2 (underline) set
                   1, '2024', 'u', '2024', 'u')`,
        )
        .run(childId);
      const grandId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                 icon, icon_kind, icon_attachment_id,
                                 fg_color, bg_color,
                                 font_bold, font_italic, font_underline, font_strike,
                                 font_manual,
                                 version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Внук', 'внук', NULL, 1, 0, 0,
                   '🔗', 'emoji', NULL,
                   NULL, NULL,
                   0, 0, 0, 0,
                   0,
                   1, '2024', 'u', '2024', 'u')`,
        )
        .run(grandId);
      // Typed edge child → grand with style overrides.
      ndb
        .prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, color, style, width,
                              version, created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, 1, '#00ff00', 'dotted', 5,
                   1, '2024', '2024', 'u', 'u')`,
        )
        .run(randomUUID(), childId, grandId, linkTypeId);
      return { childId, grandId, linkTypeId };
    }

    it('etn.thoughts.get — compact drops visual fields, full keeps them', async () => {
      const ctx = await buildMcpContext();
      try {
        const { childId } = seedRichGraph(ctx);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Default (no `view`) — must be compact.
          const compact = await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: childId },
          });
          const c = toolJson<Record<string, unknown>>(compact);
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
            'is_protected',
            'is_root',
          ]) {
            assert.equal(
              dropped in c,
              false,
              `compact get must not carry ${dropped}; got ${JSON.stringify(Object.keys(c))}`,
            );
          }
          // Kept fields.
          assert.equal(c.id, childId);
          assert.equal(c.title, 'Цветная мысль');
          assert.equal(c.icon, '🎨');
          // Пустой контейнер не пишется: synonyms сняты (0.17.2).
          assert.equal('synonyms' in c, false, 'compact get: пустые synonyms сняты');
          assert.equal(c.active, true);
          // Envelope keys preserved across views.
          assert.ok('type' in c);
          assert.ok('properties' in c);
          assert.ok('meta' in c);

          // Explicit `view: 'compact'` matches the default.
          const compactExplicit = toolJson<Record<string, unknown>>(
            await handle.client.callTool({
              name: 'etn.thoughts.get',
              arguments: { network_id: ctx.networkId, thought_id: childId, view: 'compact' },
            }),
          );
          assert.deepEqual(Object.keys(compactExplicit).sort(), Object.keys(c).sort());

          // `view: 'full'` restores every visual/service field.
          const full = toolJson<Record<string, unknown>>(
            await handle.client.callTool({
              name: 'etn.thoughts.get',
              arguments: { network_id: ctx.networkId, thought_id: childId, view: 'full' },
            }),
          );
          assert.equal(full.fg_color, '#112233');
          assert.equal(full.bg_color, '#445566');
          // font_bold + font_underline had their `font_manual` bits set in the
          // seed, so they come back as explicit booleans. italic / strike
          // inherit from the type and therefore come back as `null`.
          assert.equal(full.font_bold, true);
          assert.equal(full.font_underline, true);
          assert.equal(full.font_italic, null);
          assert.equal(full.font_strike, null);
          assert.equal(full.icon_kind, 'emoji');
          assert.equal(full.is_protected, false);
          assert.equal(full.is_root, false);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.subgraph — compact nodes drop style fields and link-types drop color/style', async () => {
      const ctx = await buildMcpContext();
      try {
        const { childId, grandId, linkTypeId } = seedRichGraph(ctx);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // Default (compact).
          const sub = toolJson<{
            nodes: Array<Record<string, unknown>>;
            link_types: Record<string, Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.subgraph',
              arguments: {
                network_id: ctx.networkId,
                seed_ids: [childId],
                radius: 1,
              },
            }),
          );
          const child = sub.nodes.find((n) => n.id === childId);
          assert.ok(child, 'subgraph must include the seeded child');
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
            'is_protected',
            'is_root',
          ]) {
            assert.equal(
              dropped in child!,
              false,
              `compact node must not carry ${dropped}`,
            );
          }
          assert.equal(child!.title, 'Цветная мысль');
          assert.equal(child!.icon, '🎨');

          // Compact link-type catalogue drops color + style.
          const compactLinkType = sub.link_types[linkTypeId];
          assert.ok(compactLinkType, 'link-type catalogue must include the seeded type');
          assert.equal(
            'color' in compactLinkType!,
            false,
            'compact link-type entry must not carry color',
          );
          assert.equal(
            'style' in compactLinkType!,
            false,
            'compact link-type entry must not carry style',
          );
          assert.equal(compactLinkType!.name_forward, 'связан');

          // view: 'full' restores visual fields on nodes and the catalogue.
          const fullSub = toolJson<{
            nodes: Array<Record<string, unknown>>;
            link_types: Record<string, Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.subgraph',
              arguments: {
                network_id: ctx.networkId,
                seed_ids: [childId],
                radius: 1,
                view: 'full',
              },
            }),
          );
          const fullChild = fullSub.nodes.find((n) => n.id === childId);
          assert.equal(fullChild?.fg_color, '#112233');
          assert.equal(fullChild?.font_bold, true);
          // 0.8.3: справочник типов связей худой в обеих проекциях —
          // визуальные поля стиля из него убраны всегда (описания и стили —
          // в `etn.types.list`).
          const fullLinkType = fullSub.link_types[linkTypeId];
          assert.equal('color' in (fullLinkType ?? {}), false);
          assert.equal('style' in (fullLinkType ?? {}), false);
          assert.equal(fullLinkType?.name_forward, 'связан');

          // Sanity: the grand-child is also returned with the compact projection.
          const grand = sub.nodes.find((n) => n.id === grandId);
          assert.ok(grand);
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
            'is_protected',
            'is_root',
          ]) {
            assert.equal(dropped in grand!, false, `compact node must not carry ${dropped}`);
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.neighbors — compact depth>1 drops visual fields from each thought, depth=1 drops link-type style', async () => {
      const ctx = await buildMcpContext();
      try {
        const { childId, grandId, linkTypeId } = seedRichGraph(ctx);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          // depth=1, default view: compact.
          const n1 = toolJson<{
            neighbors: Array<Record<string, unknown>>;
            link_types: Record<string, Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'children',
              },
            }),
          );
          assert.equal(n1.neighbors.length, 1);
          // FocusNeighbor never carried the dropped fields; the only O12 effect
          // at depth=1 is the link-type catalogue.
          assert.equal('color' in n1.link_types[linkTypeId]!, false);
          assert.equal('style' in n1.link_types[linkTypeId]!, false);

          // 0.8.3: `view: 'full'` тоже отдаёт худой справочник типов связей —
          // визуальные поля стиля из него убраны всегда.
          const n1Full = toolJson<{
            link_types: Record<string, Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'children',
                view: 'full',
              },
            }),
          );
          assert.equal('color' in (n1Full.link_types[linkTypeId] ?? {}), false);
          assert.equal('style' in (n1Full.link_types[linkTypeId] ?? {}), false);

          // depth>1 (ThoughtRef[]), compact drops ThoughtRef visual fields.
          const n2 = toolJson<{
            thoughts: Array<Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'children',
                depth: 2,
              },
            }),
          );
          const grand = n2.thoughts.find((t) => t.id === grandId);
          assert.ok(grand, 'depth>1 must walk to the grand-child');
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
          ]) {
            assert.equal(dropped in grand!, false, `compact ThoughtRef must not carry ${dropped}`);
          }
          assert.equal(grand!.title, 'Внук');
          assert.equal(grand!.icon, '🔗');

          // view: 'full' restores the ThoughtRef visual fields.
          const n2Full = toolJson<{
            thoughts: Array<Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'children',
                depth: 2,
                view: 'full',
              },
            }),
          );
          const grandFull = n2Full.thoughts.find((t) => t.id === grandId);
          assert.equal(grandFull?.icon_kind, 'emoji');
          // 'fg_color' was `NULL` for the grand-child in seedRichGraph.
          assert.equal('fg_color' in grandFull!, true);
          assert.equal(grandFull!.fg_color, null);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.usage — строка витрины не несёт визуальных полей цели', async () => {
      const ctx = await buildMcpContext();
      try {
        // Цель с полным набором визуальных полей: витрина значений отдаёт
        // адреса (`thought_id`/`link_id`/`comment_id`), а не карточку значения
        // (0.17.2, задача efb6feea; проекция `view` у витрины снята).
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const versionType = createThoughtType(ndb, { name: 'витрина-версия' }, ctx.adminId);
        const linkType = createLinkType(
          ndb,
          { name_forward: 'витрина-включает', name_reverse: 'витрина-включено' },
          ctx.adminId,
        );
        createTypeProperty(
          ndb,
          'thought_type',
          versionType.id,
          {
            key: 'витрина-включает',
            value_type: 'link',
            config: { link_type_id: linkType.id, direction: 'out' },
          },
          ctx.adminId,
        );
        const anchorId = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                   version, created_at, created_by, updated_at, updated_by)
             VALUES (?, 'Версия витрины', 'версия витрины', ?, 1, 0, 0, 1, '2024', 'u', '2024', 'u')`,
          )
          .run(anchorId, versionType.id);
        const targetId = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                   icon, icon_kind, icon_attachment_id,
                                   fg_color, bg_color,
                                   font_bold, font_italic, font_underline, font_strike,
                                   font_manual,
                                   version, created_at, created_by, updated_at, updated_by)
             VALUES (?, 'Работа с цветом', 'работа с цветом', NULL, 1, 0, 0,
                     '📕', 'emoji', NULL,
                     '#112233', '#445566',
                     1, 0, 1, 0,
                     5,  -- bit 0 (bold) + bit 2 (underline) set
                     1, '2024', 'u', '2024', 'u')`,
          )
          .run(targetId);
        ndb
          .prepare(
            `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                                created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, ?, 1, 1, '2024', '2024', 'u', 'u')`,
          )
          .run(randomUUID(), anchorId, targetId, linkType.id);

        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const page = toolJson<{ values: Array<Record<string, unknown>> }>(
            await handle.client.callTool({
              name: 'etn.thoughts.usage',
              arguments: {
                network_id: ctx.networkId,
                thought_id: anchorId,
                property: 'витрина-включает',
              },
            }),
          );
          assert.equal(page.values.length, 1);
          const row = page.values[0]!;
          assert.deepEqual(
            Object.keys(row).sort(),
            ['active', 'comment_id', 'link_id', 'marked_for_deletion', 'thought_id', 'title', 'type_id'],
            'строка витрины — только адреса и состояние цели',
          );
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon',
            'icon_kind',
            'icon_attachment_id',
          ]) {
            assert.equal(dropped in row, false, `строка витрины не несёт ${dropped}`);
          }
          assert.equal(row.thought_id, targetId);
          assert.equal(row.title, 'Работа с цветом');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.search — compact drops visual fields from by_names/by_texts hits', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const token = `compact_search_${randomUUID().replace(/-/g, '')}`;
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: `${token} с цветом`,
            link: { direction: 'parent', target_thought_id: ctx.homeId },
            comment: { body_md: `${token} в комментарии` },
          });
          // Visual style fields are set straight in the row (no MCP tool
          // writes them); the FTS index is already populated by the write.
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          ndb
            .prepare(
              `UPDATE thoughts SET fg_color = ?, bg_color = ?, font_bold = 1,
                     font_manual = 3, icon = '🎨', icon_kind = 'emoji'
               WHERE id = ?`,
            )
            .run('#112233', '#445566', created.id);

          const res = toolJson<{
            by_names: Array<Record<string, unknown>>;
            by_texts: Array<Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.search',
              arguments: { network_id: ctx.networkId, query: token, scope: 'all' },
            }),
          );
          assert.equal(res.by_names.length, 1);
          assert.equal(res.by_texts.length, 1);
          for (const hit of [res.by_names[0]!, res.by_texts[0]!]) {
            for (const dropped of [
              'fg_color',
              'bg_color',
              'font_bold',
              'font_italic',
              'font_underline',
              'font_strike',
              'icon_kind',
              'icon_attachment_id',
            ]) {
              assert.equal(dropped in hit, false, `compact search hit must not carry ${dropped}`);
            }
            assert.equal(hit.thought_id, created.id);
            assert.equal(hit.icon, '🎨');
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.resolve — compact card drops visual fields, view: full keeps them', async () => {
      const ctx = await buildMcpContext();
      try {
        const { childId } = seedRichGraph(ctx);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const compact = toolJson<{
            items: Array<Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.resolve',
              arguments: { network_id: ctx.networkId, thought_ids: [childId] },
            }),
          );
          const card = compact.items[0]!;
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
          ]) {
            assert.equal(dropped in card, false, `compact resolve card must not carry ${dropped}`);
          }
          assert.equal(card.id, childId);
          assert.equal(card.icon, '🎨');
          // Envelope keys stay in full form.
          assert.ok('type' in card);
          assert.ok('properties' in card);
          assert.ok('meta' in card);
          assert.ok('comment_preview' in card);

          const full = toolJson<{
            items: Array<Record<string, unknown>>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.resolve',
              arguments: { network_id: ctx.networkId, thought_ids: [childId], view: 'full' },
            }),
          );
          const fullCard = full.items[0]!;
          assert.equal(fullCard.fg_color, '#112233');
          assert.equal(fullCard.font_bold, true);
          assert.equal(fullCard.icon_kind, 'emoji');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.thoughts.find_duplicates — compact hits drop visual fields', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const title = `дубликат ${randomUUID().replace(/-/g, '')}`;
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, { title });
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          ndb
            .prepare(
              `UPDATE thoughts SET fg_color = ?, font_bold = 1, font_manual = 1, icon_kind = 'emoji'
               WHERE id = ?`,
            )
            .run('#112233', created.id);

          const res = await handle.client.callTool({
            name: 'etn.thoughts.find_duplicates',
            arguments: { network_id: ctx.networkId, title },
          });
          assert.equal(res.isError, undefined, toolText(res));
          const hits = toolJson<Array<Record<string, unknown>>>(res);
          assert.ok(hits.length >= 1);
          const hit = hits.find((h) => h.id === created.id) ?? hits[0]!;
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
          ]) {
            assert.equal(dropped in hit, false, `compact duplicate hit must not carry ${dropped}`);
          }
          assert.equal(hit.title, title);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('etn.trash.list — compact entries drop visual fields', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'В корзине с цветом',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          ndb
            .prepare(
              `UPDATE thoughts SET fg_color = ?, font_bold = 1, font_manual = 1, icon_kind = 'emoji'
               WHERE id = ?`,
            )
            .run('#112233', created.id);
          await callOp(handle.client, 'thoughts.trash', {
            network_id: ctx.networkId,
            thought_id: created.id,
            trashed: true,
          });

          const res = toolJson<{ thoughts: Array<Record<string, unknown>> }>(
            await callOp(handle.client, 'trash.list', { network_id: ctx.networkId }),
          );
          const entry = res.thoughts.find((t) => t.id === created.id);
          assert.ok(entry, 'trashed thought must appear in the trash list');
          for (const dropped of [
            'fg_color',
            'bg_color',
            'font_bold',
            'font_italic',
            'font_underline',
            'font_strike',
            'icon_kind',
            'icon_attachment_id',
          ]) {
            assert.equal(dropped in entry!, false, `compact trash entry must not carry ${dropped}`);
          }
          assert.ok('blocked' in entry!);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('unknown view values are rejected by the input schema', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const cases: Array<{ name: string; args: Record<string, unknown> }> = [
            {
              name: 'etn.thoughts.get',
              args: { network_id: ctx.networkId, thought_id: ctx.homeId, view: 'plaid' },
            },
            {
              name: 'etn.thoughts.neighbors',
              args: {
                network_id: ctx.networkId,
                thought_id: ctx.homeId,
                dir: 'children',
                view: 'plaid',
              },
            },
            {
              name: 'etn.thoughts.subgraph',
              args: {
                network_id: ctx.networkId,
                seed_ids: [ctx.homeId],
                radius: 0,
                view: 'plaid',
              },
            },
          ];
          for (const { name, args } of cases) {
            const bad = await handle.client.callTool({ name, arguments: args });
            assert.equal(bad.isError, true, `${name} must reject unknown view`);
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    /**
     * Bug fix: image icons (`icon_kind: 'image'`) are stored as self-contained
     * `data:image/...;base64,...` URLs (docs/02-data-model.md §3.1/§3.3, up to
     * 256 KiB) — the client needs the raw payload to render them, but every MCP
     * read tool must drop it and return {@link ICON_DATA_URL_PLACEHOLDER}
     * instead, in every `view`, since an agent can never resolve a picture.
     */
    function seedImageIconGraph(ctx: McpTestContextLocal): {
      typeId: string;
      parentId: string;
      childId: string;
    } {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeIconDataUrl = `data:image/png;base64,${'A'.repeat(64)}`;
      const typeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thought_types (id, name, icon, icon_kind, description,
                                      version, created_at, updated_at, created_by)
           VALUES (?, 'задача с картинкой', ?, 'image', 'Тип с картиночной иконкой',
                   1, '2024', '2024', 'u')`,
        )
        .run(typeId, typeIconDataUrl);

      const thoughtIconDataUrl = `data:image/svg+xml;base64,${'B'.repeat(64)}`;
      const parentId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                 icon, icon_kind,
                                 version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Мысль с картинкой', 'мысль с картинкой', ?, 1, 0, 0,
                   ?, 'image',
                   1, '2024', 'u', '2024', 'u')`,
        )
        .run(parentId, typeId, thoughtIconDataUrl);

      const childId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO thoughts (id, title, title_norm, type_id, active, is_protected, is_root,
                                 icon, icon_kind,
                                 version, created_at, created_by, updated_at, updated_by)
           VALUES (?, 'Дочерняя мысль', 'дочерняя мысль', NULL, 1, 0, 0,
                   NULL, 'emoji',
                   1, '2024', 'u', '2024', 'u')`,
        )
        .run(childId);
      ndb
        .prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                              created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, NULL, 1, 1, '2024', '2024', 'u', 'u')`,
        )
        .run(randomUUID(), parentId, childId);

      // Типизированное ребро с реестровым свойством-связью — для витрины
      // значений (0.17.2): строка витрины адресует цель, несущую `data:`-иконку.
      const linkTypeId = randomUUID();
      ndb
        .prepare(
          `INSERT INTO link_types (id, name_forward, name_reverse, description, color, style,
                                   version, created_at, updated_at, created_by)
           VALUES (?, 'картинка-источник', 'картинка-цель', 'тип связи сторожа иконок',
                   '#ff0000', 'dashed', 1, '2024', '2024', 'u')`,
        )
        .run(linkTypeId);
      ndb
        .prepare(
          `INSERT INTO links (id, source_id, target_id, type_id, active, version,
                              created_at, updated_at, created_by, updated_by)
           VALUES (?, ?, ?, ?, 1, 1, '2024', '2024', 'u', 'u')`,
        )
        .run(randomUUID(), parentId, childId, linkTypeId);

      return { typeId, parentId, childId };
    }

    it('image icons (`data:` URLs) never leak into MCP responses', async () => {
      const ctx = await buildMcpContext();
      try {
        const { typeId, parentId, childId } = seedImageIconGraph(ctx);
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const calls: Array<{ name: string; args: Record<string, unknown> }> = [
            { name: 'etn.thoughts.get', args: { network_id: ctx.networkId, thought_id: parentId } },
            {
              name: 'etn.thoughts.get',
              args: { network_id: ctx.networkId, thought_id: parentId, view: 'full' },
            },
            {
              name: 'etn.thoughts.search',
              args: { network_id: ctx.networkId, query: 'картинкой' },
            },
            {
              name: 'etn.thoughts.query',
              args: { network_id: ctx.networkId, type_id: [typeId] },
            },
            {
              name: 'etn.thoughts.neighbors',
              args: { network_id: ctx.networkId, thought_id: childId, dir: 'parents' },
            },
            {
              name: 'etn.thoughts.neighbors',
              args: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'parents',
                view: 'full',
              },
            },
            {
              name: 'etn.thoughts.neighbors',
              args: {
                network_id: ctx.networkId,
                thought_id: childId,
                dir: 'parents',
                depth: 2,
                view: 'full',
              },
            },
            {
              name: 'etn.thoughts.subgraph',
              args: { network_id: ctx.networkId, seed_ids: [parentId], radius: 1, view: 'full' },
            },
            {
              name: 'etn.thoughts.path',
              args: { network_id: ctx.networkId, from_id: parentId, to_id: childId },
            },
            {
              name: 'etn.thoughts.path',
              args: {
                network_id: ctx.networkId,
                from_id: parentId,
                to_id: childId,
                view: 'full',
              },
            },
            {
              name: 'etn.thoughts.resolve',
              args: { network_id: ctx.networkId, thought_ids: [parentId, childId] },
            },
            {
              name: 'etn.thoughts.resolve',
              args: {
                network_id: ctx.networkId,
                thought_ids: [parentId, childId],
                view: 'full',
              },
            },
            {
              name: 'etn.thoughts.usage',
              args: {
                network_id: ctx.networkId,
                thought_id: parentId,
                property: 'картинка-источник',
              },
            },
            { name: 'etn.types.list', args: { network_id: ctx.networkId } },
            {
              name: 'etn.thoughts.find_duplicates',
              args: { network_id: ctx.networkId, title: 'Мысль с картинкой' },
            },
          ];
          for (const { name, args } of calls) {
            const result = await handle.client.callTool({ name, arguments: args });
            const text = toolText(result);
            assert.equal(
              text.includes('data:image'),
              false,
              `${name} must not leak a data:image icon URL; got ${text.slice(0, 200)}...`,
            );
          }

          // Spot-check the exact replacement value on a couple of tools.
          const get = toolJson<{ icon: string | null }>(
            await handle.client.callTool({
              name: 'etn.thoughts.get',
              arguments: { network_id: ctx.networkId, thought_id: parentId },
            }),
          );
          assert.equal(get.icon, ICON_DATA_URL_PLACEHOLDER);

          const types = toolJson<{ thought_types: Array<{ id: string; icon: string | null }> }>(
            await handle.client.callTool({
              name: 'etn.types.list',
              arguments: { network_id: ctx.networkId },
            }),
          );
          const seededType = types.thought_types.find((t) => t.id === typeId);
          assert.ok(seededType, 'etn.types.list must include the seeded type');
          assert.equal(seededType!.icon, ICON_DATA_URL_PLACEHOLDER);

          const dup = toolJson<Array<{ icon: string | null }>>(
            await handle.client.callTool({
              name: 'etn.thoughts.find_duplicates',
              arguments: { network_id: ctx.networkId, title: 'Мысль с картинкой' },
            }),
          );
          assert.equal(dup[0]?.icon, ICON_DATA_URL_PLACEHOLDER);

          // The bug reported in thought fac0b769-…: `etn.thoughts.path` and
          // `etn.thoughts.resolve` previously returned the raw inline base64
          // image, contradicting every other read tool. The bulk check above
          // already guards both — this spot check pins the exact replacement
          // value so the regression is captured by name.
          const pathResp = toolJson<{
            thoughts: Array<{ id: string; icon: string | null }>;
          }>(
            await callOp(handle.client, 'thoughts.path', { network_id: ctx.networkId, from_id: parentId, to_id: childId }),
          );
          const pathParent = pathResp.thoughts.find((t) => t.id === parentId);
          assert.ok(pathParent, 'etn.thoughts.path must include the seeded parent');
          assert.equal(pathParent!.icon, ICON_DATA_URL_PLACEHOLDER);

          const resolveResp = toolJson<{
            items: Array<{ id: string; icon: string | null }>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.resolve',
              arguments: { network_id: ctx.networkId, thought_ids: [parentId, childId] },
            }),
          );
          const resolveParent = resolveResp.items.find((c) => c.id === parentId);
          assert.ok(resolveParent, 'etn.thoughts.resolve must include the seeded parent');
          assert.equal(resolveParent!.icon, ICON_DATA_URL_PLACEHOLDER);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  });
});

/** Alias used in the O12 seed helper above to keep the call sites readable. */
type McpTestContextLocal = Awaited<ReturnType<typeof buildMcpContext>>;
