/**
 * MCP smoke tests (task F1 DoD): a connected client enumerates tools,
 * resources and prompts, and can use basic read operations (F3 resources,
 * F5 prompts) through the SDK protocol over the in-memory transport.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  MCP_PROMPT_NAMES,
  MCP_TOOL_ANNOTATIONS,
  MCP_TOOL_NAMES,
} from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import {
  createThoughtType,
} from '../src/domain/thought-type-service.js';
import { createTypeProperty } from '../src/domain/property-service.js';
import { normalizeToolCallArguments } from '../src/mcp/tool-call-args.js';
import {
  callOp,
  closeMcpContext,
  buildMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';

// Test user for authorship columns (task 5ef8b5bb)

/**
 * Strip annotation fields the MCP SDK's `ToolAnnotationsSchema` does NOT
 * round-trip through the wire. Used by the canonical-registry test
 * (задача 053751b5, 0.7.2): both sides are filtered to the SDK-known keys
 * before deepEqual.
 */
function filterToSdkAnnotations(
  ann: Record<string, unknown> | undefined,
): Record<string, unknown> {
  if (ann === undefined) return {};
  const out: Record<string, unknown> = {};
  for (const key of [
    'title',
    'readOnlyHint',
    'destructiveHint',
    'idempotentHint',
    'openWorldHint',
  ]) {
    if (key in ann) out[key] = ann[key];
  }
  return out;
}
const USER = 'test-user';

describe('MCP server (F1 smoke)', { skip: !nativeAvailable() }, () => {
  it('lists all tools from the shared catalogue', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const names = tools.map((t) => t.name).sort();
        assert.deepEqual(names, [...MCP_TOOL_NAMES].sort());
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Ошибка 18d7774a: `etn.instructions` регистрировался с `z.union([...])`, и
  // MCP-SDK публиковал пустую схему (`{ type: "object", properties: {} }`) —
  // агент, следующий витрине, звал инструмент без аргументов и получал
  // `Invalid input` на обязательном `network_id`. Схема инструмента обязана
  // совпадать с фактическим контрактом.
  it('etn.instructions publishes its parameters with a required network_id', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const tool = tools.find((t) => t.name === 'etn.instructions');
        assert.ok(tool !== undefined, 'etn.instructions отсутствует в каталоге');
        const schema = tool.inputSchema as {
          properties?: Record<string, unknown>;
          required?: string[];
        };
        const properties = Object.keys(schema.properties ?? {});
        assert.ok(
          properties.includes('network_id'),
          `схема не объявляет network_id: [${properties.join(', ')}]`,
        );
        assert.deepEqual(schema.required, ['network_id']);
        for (const optional of ['instruction_id', 'keywords']) {
          assert.ok(
            properties.includes(optional),
            `схема не объявляет опциональный ${optional}`,
          );
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Общая страховка того же класса регрессий: любой инструмент, у которого
  // есть параметры, обязан объявлять их в публикуемой схеме. Пустая схема
  // допустима только для инструментов, которые параметров действительно не
  // принимают.
  it('every parameterised tool publishes a non-empty inputSchema', async () => {
    const PARAMETERLESS = new Set(['etn.networks.list']);
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const empty = tools
          .filter((t) => !PARAMETERLESS.has(t.name))
          .filter((t) => {
            const schema = t.inputSchema as { properties?: Record<string, unknown> };
            return Object.keys(schema.properties ?? {}).length === 0;
          })
          .map((t) => t.name);
        assert.deepEqual(empty, [], `инструменты с пустой схемой: ${empty.join(', ')}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('lists the 14 etn:// resources (1 static + 13 templated)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const listed = await handle.client.listResources();
        const templates = await handle.client.listResourceTemplates();
        // MCP splits static resources and URI templates into two lists.
        const uris = [
          ...listed.resources.map((r) => r.uri),
          ...templates.resourceTemplates.map((r) => r.uriTemplate),
        ].sort();
        assert.equal(uris.length, 14);
        assert.ok(uris.includes('etn://networks'));
        assert.ok(uris.includes('etn://networks/{network_id}/thoughts/{thought_id}'));
        assert.ok(uris.includes('etn://networks/{network_id}/thoughts/{thought_id}/usage'));
        assert.ok(uris.includes('etn://networks/{network_id}/thoughts/{thought_id}/backlinks'));
        assert.ok(uris.includes('etn://networks/{network_id}/thought-types/{type_id}'));
        assert.ok(uris.includes('etn://networks/{network_id}/trash'));
        // 0.11.1 (задача 46cf4bcb): вложения публикации — паритет REST.
        assert.ok(
          uris.includes('etn://networks/{network_id}/publications/{publication_id}/attachments'),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('lists the prompt templates', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { prompts } = await handle.client.listPrompts();
        const names = prompts.map((p) => p.name).sort();
        assert.deepEqual(names, [...MCP_PROMPT_NAMES].sort());
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.networks.list returns the network of the key user (permanent tool, 20c704a7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.networks.list',
          arguments: {},
        });
        assert.equal(result.isError, undefined);
        const networks = toolJson<Array<{ id: string }>>(result);
        assert.equal(networks.length, 1);
        assert.equal(networks[0]?.id, ctx.networkId);

        // Сохранённое действие `etn.ops` — для обратной совместимости и через
        // общий хелпер проекции: список тот же (20c704a7).
        const viaOps = await callOp(handle.client, 'networks.list', {});
        assert.equal(viaOps.isError, undefined);
        assert.deepEqual(toolJson(viaOps), networks);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('reads the HOME thought through the etn.thought resource (F3)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const read = await handle.client.readResource({
          uri: `etn://networks/${ctx.networkId}/thoughts/${ctx.homeId}`,
        });
        const block = read.contents[0];
        assert.ok(block !== undefined && 'text' in block);
        const thought = JSON.parse(block.text) as {
          id: string;
          title: string;
          properties: unknown[];
        };
        assert.equal(thought.id, ctx.homeId);
        assert.equal(thought.title, 'HOME');
        // Структурные «Родители»/«Потомки» присутствуют у каждой мысли (count 0);
        // скалярных свойств у HOME нет.
        const props = thought.properties as Array<{
          value_type: string;
          count?: number;
          structural?: boolean;
        }>;
        assert.deepEqual(props.filter((p) => p.value_type !== 'link'), []);
        assert.ok(props.some((p) => p.structural === true && p.count === 0));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thought resource: полный постоянный комментарий и метрика чтения — как у etn.thoughts.get (937480ca)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Мысль с длинным постоянным комментарием (> COMMENT_PREVIEW_CHARS).
        const longBody = 'z'.repeat(3000);
        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 't', thought: { title: 'С большим комментарием' }, comment: { body_md: longBody } },
            ],
          },
        });
        assert.equal(created.isError, undefined, toolText(created));
        const thoughtId = toolJson<{ items: Array<{ id: string }> }>(created).items[0]!.id;

        // Ресурс отдаёт meta.permanent в полной форме — без chars_*/truncated.
        const read = await handle.client.readResource({
          uri: `etn://networks/${ctx.networkId}/thoughts/${thoughtId}`,
        });
        const block = read.contents[0];
        assert.ok(block !== undefined && 'text' in block);
        const card = JSON.parse(block.text) as {
          id: string;
          meta: {
            permanent: { id: string; body_md: string } | null;
          };
        };
        assert.equal(card.id, thoughtId);
        assert.ok(card.meta.permanent !== null, 'permanent должен быть полным');
        assert.equal(card.meta.permanent.body_md, longBody);
        assert.equal(
          (card.meta.permanent as unknown as { truncated?: boolean }).truncated,
          undefined,
          'поле truncated отсутствует в полной форме',
        );

        // Метрика чтения: чтение ресурса увеличило счётчик мысли.
        const metrics = await callOp(handle.client, 'metrics.reads', { network_id: ctx.networkId, kind: 'top', limit: 200 });
        const items = toolJson<{ items: Array<{ thought_id: string; reads_count: number }> }>(metrics).items;
        const row = items.find((i) => i.thought_id === thoughtId);
        assert.ok(row !== undefined, 'мысль должна попасть в метрику чтения');
        assert.ok((row.reads_count ?? 0) >= 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('reads comments as Markdown through the comments resource (F3)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const read = await handle.client.readResource({
          uri: `etn://networks/${ctx.networkId}/thoughts/${ctx.homeId}/comments`,
        });
        const block = read.contents[0];
        assert.ok(block !== undefined && 'text' in block);
        assert.equal(block.mimeType, 'text/markdown');
        assert.match(block.text, /# Comments: HOME/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('getPrompt returns a parameterised text template (F5)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.getPrompt({
          name: 'etn.summarize_thought',
          arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
        });
        const message = result.messages[0];
        assert.ok(message !== undefined);
        assert.ok(message.content.type === 'text');
        assert.match(message.content.text, /etn:\/\/networks\//);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('fails a tool call whose input violates the schema', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId },
        });
        assert.equal(result.isError, true);
        assert.match(toolText(result), /ETN error|Unexpected error|Invalid/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thought-type resource returns effective (inherited) properties with registry property_id (f14cd5f1)', async () => {
    // The resource used to expose only the type's own bindings; since 0.6.5
    // it must mirror `etn.types.list` and include inherited ones — agents
    // pointed at the resource by the docs need the same shape as the tool.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const parent = createThoughtType(ndb, { name: 'ResParent' }, ctx.adminId);
      const child = createThoughtType(
        ndb,
        { name: 'ResChild', parent_id: parent.id },
        ctx.adminId,
      );
      const def = createTypeProperty(ndb, 'thought_type', parent.id, {
        key: 'status',
        value_type: 'text',
      }, USER);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const read = await handle.client.readResource({
          uri: `etn://networks/${ctx.networkId}/thought-types/${child.id}`,
        });
        const block = read.contents[0];
        assert.ok(block !== undefined && 'text' in block);
        const type = JSON.parse(block.text) as {
          id: string;
          properties: Array<{
            key: string;
            property_id: string;
            inherited: boolean;
            defined_on: string;
            value_type: string;
          }>;
        };
        assert.equal(type.id, child.id);
        // The child has no own bindings — but the resource must still list the
        // inherited property because that's what `etn.types.list` does.
        const inherited = type.properties.find((p) => p.key === 'status');
        assert.ok(inherited, 'inherited property must be present');
        assert.equal(inherited.property_id, def.property_id);
        assert.equal(inherited.inherited, true);
        assert.equal(inherited.defined_on, parent.id);
        assert.equal(inherited.value_type, 'text');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('tools/list surfaces MCP annotations from the canonical registry (O7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const byName = new Map(tools.map((t) => [t.name, t]));

        // Every tool from the catalogue must be present AND carry exactly the
        // annotations declared in `MCP_TOOL_ANNOTATIONS` — a regression
        // guard against (a) a new tool silently shipped without hints or
        // (b) a hint accidentally dropped from an existing registration.
        for (const name of MCP_TOOL_NAMES) {
          const tool = byName.get(name);
          assert.ok(tool, `tools/list must contain ${name}`);
          // Filter both sides to the SDK-known keys before deepEqual.
          const wire = filterToSdkAnnotations(tool.annotations);
          const canon = filterToSdkAnnotations(
            MCP_TOOL_ANNOTATIONS[name] as Record<string, unknown> | undefined,
          );
          assert.deepEqual(
            wire,
            canon,
            `annotations for ${name} must match the canonical registry`,
          );
        }

        // Spot-check the three hint classes against real tool entries so a
        // blanket deepEqual cannot hide a flipped boolean.
        const get = byName.get('etn.thoughts.get')!;
        assert.equal(get.annotations?.readOnlyHint, true);
        assert.equal(get.annotations?.destructiveHint, undefined);
        assert.equal(get.annotations?.idempotentHint, undefined);

        const del = byName.get('etn.ontology.delete');
        assert.equal(del, undefined, 'ontology.delete снят в etn.ops (задача d379e091)');

        const trash = byName.get('etn.thoughts.trash');
        assert.equal(trash, undefined, 'thoughts.trash снят в etn.ops (задача d379e091)');

        const restore = byName.get('etn.links.restore');
        assert.equal(restore, undefined, 'links.restore снят в etn.ops (задача d379e091)');

        const propResolve = byName.get('etn.properties.resolve');
        assert.equal(propResolve, undefined, 'properties.resolve снят в etn.ops (задача d379e091)');

        const propAdd = byName.get('etn.properties.add')!;
        assert.equal(propAdd.annotations?.idempotentHint, true);

        // Явный список инструментов БЕЗ аннотации (ошибка 736969ab): раньше
        // здесь стоял только счётчик `annotated === 25`, и новый инструмент без
        // аннотации не менял счёт — тест оставался зелёным, а гейт обслуживания
        // молча считал такой инструмент изменяющим. Теперь состав
        // неаннотированных — явный список: новый инструмент обязан либо нести
        // аннотацию, либо быть внесён сюда осознанно.
        const UNANNOTATED_TOOLS = ['etn.comments.update', 'etn.ops'];
        const annotated = MCP_TOOL_NAMES.filter(
          (n) => MCP_TOOL_ANNOTATIONS[n] !== undefined,
        ).length;
        assert.deepEqual(
          MCP_TOOL_NAMES.filter((n) => MCP_TOOL_ANNOTATIONS[n] === undefined).sort(),
          [...UNANNOTATED_TOOLS].sort(),
          'инструмент без аннотации — только явно перечисленные',
        );
        assert.equal(
          annotated,
          MCP_TOOL_NAMES.length - UNANNOTATED_TOOLS.length,
          'каждый инструмент вне явного списка обязан иметь аннотацию',
        );
        const hintReadOnly = MCP_TOOL_NAMES.filter(
          (n) => MCP_TOOL_ANNOTATIONS[n]?.readOnlyHint === true,
        ).length;
        const hintDestructive = MCP_TOOL_NAMES.filter(
          (n) => MCP_TOOL_ANNOTATIONS[n]?.destructiveHint === true,
        ).length;
        const hintIdempotent = MCP_TOOL_NAMES.filter(
          (n) => MCP_TOOL_ANNOTATIONS[n]?.idempotentHint === true,
        ).length;
        // S10 added 8 layer tools: 3 read (list, diff, diff_doc — readOnlyHint),
        // 2 destructive (delete, merge) and 2 idempotent (update, select) —
        // `create` has no hint (matches `thoughts.create`/`links.create`).
        // Task a88acf20 adds 4 object-lock tools: 1 read (`list` — readOnlyHint),
        // 2 destructive (`release`, `clear`) and 1 idempotent (`acquire`
        // продлевает свой захват).
        // Task f2eca5a4 adds 1 activity-log tool: read (`list` — readOnlyHint).
        // Task 6bcccd2b adds 2 activity-maintenance tools: rollup + truncate —
        // оба `destructiveHint: true` (необратимые операции с журналом).
        // Task 940a499d adds 1 read tool (`etn.metrics.tools` — readOnlyHint)
        // over the previous 45/27/10/8 counts.
        // Task 6d45ab37 (P1-паритет MCP↔REST) добавляет 6 инструментов:
        //   * resolve (readOnlyHint) — +1 readOnly;
        //   * bulk_update (явные destructiveHint: false + idempotentHint: false) — не считается ни в readOnly, ни в destructive/idempotent;
        //   * chronicle.query (readOnlyHint) — +1 readOnly;
        //   * members.list (readOnlyHint) — +1 readOnly;
        //   * attachments.update (idempotentHint) — +1 idempotent;
        //   * attachments.delete (destructiveHint) — +1 destructive.
        // Task ba024a45 / 0.7.2 добавляет 3 инструмента:
        //   * `etn.instructions` (readOnlyHint) — +1 readOnly;
        //   * `etn.networks.write` (idempotentHint) — +1 idempotent;
        //   * `etn.networks.delete` (destructiveHint) — +1 destructive.
        // Task 053751b5 / 0.7.2 добавляет `etn.thoughts.write` (idempotentHint)
        // — +1 annotated, +1 idempotent. P3 (задача e488f4c1): +4
        // (`copy_subtree`, `mentions_scan`, `import.dry_run`,
        // `import.subgraph`) → 67. Задача c1fa71d4 / 0.7.3: +1
        // (`etn.views.run`, readOnlyHint) → 68.
        // Задача 937480ca / 0.8.2 удаляет 6 поглощённых инструментов
        // (`etn.thoughts.create`/`update`/`set_active`/`upsert_bundle`,
        // `etn.properties.set`, `etn.comments.upsert`): −3 idempotent
        // (set_active, properties.set, upsert_bundle), −6 annotated
        // (без изменения readOnly/destructive). 0.8.3 (задача 7849008a):
        // +1 инструмент `etn.properties.resolve` с `idempotentHint: true`
        // → 61/33/13/12.
        // 0.8.3 (задача 86ef2ff4): редкие операции сняты в `etn.guide`/`etn.ops`,
        // поэтому витрина сокращена. Аннотированы 27 из 29 инструментов
        // (`etn.ops` — диспетчер без тул-уровневых подсказок; `comments.update`
        // исторически без аннотации): 17 readOnly, 1 destructive, 7 idempotent.
        // 0.8.3 (задача d379e091): ещё 4 инструмента сняты в `etn.ops` —
        // `ontology.delete` (−1 destructive), `thoughts.trash`/`links.restore`/
        // `properties.resolve` (−3 idempotent) → 23 из 25: 17 readOnly,
        // 0 destructive (витрина деструктивных инструментов пуста), 4 idempotent.
        // 0.11.1 (задача 8f6857f8, «Публикации»): +22 инструмента, все
        // аннотированы → 45. readOnly: 6 чтения + 2 экспорта (сборка без
        // записи в БД) = +8 → 25. destructive: `publications.delete` и
        // `shelves.delete` (purge) = +2 → 2. idempotent: order, exclusions,
        // trash, restore, shelves.trash, shelves.restore, shelves.assign = +7 → 11.
        // 0.11.1 (задача e754527d, круг 2): +`etn.publications.accept`
        // (MCP-двойник REST accept) — idempotent → +1: 46 аннотированных, 12 idempotent.
        // 0.11.1 (задача 00160da1): +`etn.publications.deletionCheck` и
        // `etn.shelves.deletionCheck` (MCP-паритет REST deletion-check) —
        // оба readOnly → 48 аннотированных, readOnly 25 → 27.
        // 0.11.1 (задача 094653b6): 25 инструментов `etn.publications.*` /
        // `etn.shelves.*` свёрнуты в `etn.guide` + `etn.ops` (ADR b2eebf8b/
        // 8358eea9) — из `MCP_TOOL_NAMES` и аннотаций убраны все 25. Возврат к
        // состоянию 0.8.3 (задача d379e091): 25 инструментов, аннотированы 23
        // (`etn.ops` — диспетчер без тул-уровневых подсказок; `comments.update`
        // исторически без аннотации): 17 readOnly, 0 destructive, 4 idempotent.
        // 0.14.1 (задача 769fde88): `etn.custom_views.write` — батч внетиповых
        // отборов мысли (ADR 2a758041), `destructiveHint: false` +
        // `idempotentHint: true` (прецедент `etn.ontology.write` с его
        // `type_views[].action: delete`): 26 инструментов, аннотированы 24,
        // 17 readOnly, 0 destructive, 5 idempotent.
        // 0.15.1 (задача 17ff4619): `etn.types.get` — точечное чтение одного
        // типа по id/name, `readOnlyHint: true`: 27 инструментов, аннотированы
        // 25, 18 readOnly, 0 destructive, 5 idempotent.
        // 0.17.2 (задача 20c704a7): `etn.networks.list` возвращён в постоянный
        // набор, `readOnlyHint: true`: 28 инструментов, аннотированы 26,
        // 19 readOnly, 0 destructive, 5 idempotent.
        assert.equal(annotated, 26);
        assert.equal(hintReadOnly, 19);
        assert.equal(hintDestructive, 0);
        assert.equal(hintIdempotent, 5);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('несуществующий network_id в MCP — NOT_FOUND, БД фантомной сети не создаётся (0.14.1, 2c3a42cd)', async () => {
    const ctx = await buildMcpContext();
    try {
      const unknown = randomUUID();
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Администратор — именно тот путь, что раньше молча «открывал» любую
        // сеть: пустая страница + созданная `networks/<uuid>/data.db`.
        const res = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: { network_id: unknown, limit: 1 },
        });
        assert.equal(res.isError, true, toolText(res));
        assert.match(toolText(res), /NOT_FOUND/);
        assert.match(toolText(res), new RegExp(unknown));

        // БД и каталоги не созданы — говорят файлы, а не только ответ.
        assert.equal(fs.existsSync(path.join(ctx.dataDir, 'networks', unknown)), false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Прямой тест нормализации `arguments` (ошибка 6e88635e). Через SDK-транспорт
  // выражение `=== undefined` не удержать: `null`/не-объект отвергает схема
  // запроса SDK до обёртки (грабля 6323f3e2), поэтому правило проверяется на
  // функции напрямую — мутация `??=` краснит именно этот тест.
  it('normalizeToolCallArguments: `{}` только вместо отсутствующего `arguments` (6e88635e)', () => {
    const missing = { name: 'etn.guide' };
    normalizeToolCallArguments(missing);
    assert.deepEqual(missing, { name: 'etn.guide', arguments: {} });

    const explicitUndefined = { arguments: undefined };
    normalizeToolCallArguments(explicitUndefined);
    assert.deepEqual(explicitUndefined, { arguments: {} });

    // `null` и не-объект — не повод подставлять `{}`: это ошибка типа.
    for (const args of [null, 'not-an-object', [1], 42, true]) {
      const params = { arguments: args };
      normalizeToolCallArguments(params);
      assert.equal(params.arguments, args, `arguments: ${JSON.stringify(args)} не нормализуется`);
    }

    // Объект (в том числе пустой) остаётся тем же значением.
    for (const args of [{}, { network_id: 'n' }]) {
      const params = { arguments: args };
      normalizeToolCallArguments(params);
      assert.equal(params.arguments, args);
    }
  });

  // Ошибка 6e88635e: `arguments` в `tools/call` — необязательное поле
  // протокола, но обёртка канонической валидации передавала `undefined` в
  // контракт операции, и корректный вызов беспараметрового инструмента
  // отвергался `VALIDATION_ERROR: must be an object`. Обёртка обязана
  // подставить пустой объект до валидации.
  it('беспараметровый инструмент вызывается без `arguments` (6e88635e)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Обе формы — без поля и с пустым объектом — дают один и тот же
        // результат: у беспараметрового контракта другого входа нет.
        for (const name of ['etn.networks.list', 'etn.guide']) {
          const bare = await handle.client.callTool({ name });
          const explicitEmpty = await handle.client.callTool({ name, arguments: {} });
          assert.equal(bare.isError, undefined, `${name}: ${toolText(bare)}`);
          assert.equal(explicitEmpty.isError, undefined, `${name}: ${toolText(explicitEmpty)}`);
          assert.equal(
            toolText(bare),
            toolText(explicitEmpty),
            `${name}: вызов без \`arguments\` обязан дать тот же ответ, что с \`{}\``,
          );
        }

        // `null` и не-объект не нормализуются в `{}`: это ошибка типа, как и
        // до правки. SDK отвергает их схемой запроса ещё до обёртки
        // (`MCP error -32603`, «expected record»), поэтому здесь — сам факт
        // отказа, а не текст ETN-конверта.
        for (const args of [null, 'not-an-object', [1], 42]) {
          await assert.rejects(
            handle.client.callTool({
              name: 'etn.networks.list',
              arguments: args,
            } as never),
            (e: unknown) => e instanceof Error && /record/.test(e.message),
            `arguments: ${JSON.stringify(args)} должен остаться ошибкой`,
          );
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
