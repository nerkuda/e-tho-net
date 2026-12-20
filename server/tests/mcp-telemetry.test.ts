/**
 * MCP tool-call telemetry + progressive disclosure (task 940a499d).
 *
 * Covers:
 *   * the aggregate `mcp_tool_call_metrics` table in `_system.db` — increments
 *     on success and error, network-less rows for `etn.networks.list`,
 *     read-only keys counted the same, rows separated by (network, key);
 *   * a failed increment never breaks the call itself;
 *   * `etn.metrics.tools` aggregation and its permission cut (admin sees all,
 *     a regular member only their networks + own network-less rows);
 *   * the two procedural prompts `etn.how_to_*` (ADR b2eebf8b level 1);
 *   * the level-2 hint navigators: `details.how_to` on merge closure /
 *     conflict errors and on the blocked physical deletion;
 *   * a size guard over `tools/list` so the trimmed descriptions do not creep
 *     back (progressive disclosure, ADR b2eebf8b).
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { MCP_TOOL_NAMES } from '@etn/shared';

import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { seedThoughtRefProperty } from './seed-thought-ref.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { createLogger } from '../src/logger.js';
import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  setPropertiesViaWrite,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

/** Raw telemetry row of `_system.db`. */
interface MetricRow {
  tool_name: string;
  network_id: string | null;
  api_key_id: string;
  calls_count: number;
  errors_count: number;
}

/** All telemetry rows, ordered deterministically. */
function metricRows(ctx: Awaited<ReturnType<typeof buildMcpContext>>): MetricRow[] {
  return ctx.rawDb
    .prepare(
      'SELECT tool_name, network_id, api_key_id, calls_count, errors_count FROM mcp_tool_call_metrics ORDER BY tool_name, network_id, api_key_id',
    )
    .all() as MetricRow[];
}

/** The `api_keys.id` of a key created by the fixture, by label. */
function keyIdByLabel(
  ctx: Awaited<ReturnType<typeof buildMcpContext>>,
  label: string,
): string {
  const row = ctx.rawDb
    .prepare('SELECT id FROM api_keys WHERE label = ? LIMIT 1')
    .get(label) as { id: string } | undefined;
  assert.ok(row !== undefined, `api key ${label} must exist`);
  return row.id;
}

describe('MCP tool-call telemetry (940a499d)', { skip: !nativeAvailable() }, () => {
  it('increments calls_count on success and errors_count on error', async () => {
    const ctx = await buildMcpContext();
    try {
      const adminKeyId = keyIdByLabel(ctx, 'mcp-test');
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Success outside any network → (tool, NULL, key) row. `etn.networks.list`
        // — постоянный инструмент без параметров (0.17.2, задача 20c704a7).
        const ok = await handle.client.callTool({ name: 'etn.networks.list', arguments: {} });
        assert.equal(ok.isError, undefined);

        // Error inside a network → same-table row keyed by the network.
        const bad = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: 'no-such-thought' },
        });
        assert.equal(bad.isError, true);

        const rows = metricRows(ctx).filter((r) => r.api_key_id === adminKeyId);
        // Сеть не задана → network_id = null.
        const listRow = rows.find((r) => r.tool_name === 'etn.networks.list');
        assert.ok(listRow !== undefined, 'etn.networks.list must be counted');
        assert.equal(listRow.network_id, null);
        assert.equal(listRow.calls_count, 1);
        assert.equal(listRow.errors_count, 0);

        const getRow = rows.find((r) => r.tool_name === 'etn.thoughts.get');
        assert.ok(getRow !== undefined, 'etn.thoughts.get must be counted');
        assert.equal(getRow.network_id, ctx.networkId);
        assert.equal(getRow.calls_count, 1);
        assert.equal(getRow.errors_count, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('counts read-only keys (success and rejected mutation)', async () => {
    const ctx = await buildMcpContext();
    try {
      const roKeyId = keyIdByLabel(ctx, 'mcp-test-ro');
      const handle = await connectMcpClient(ctx, ctx.readOnlyKey);
      try {
        const ok = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
        });
        assert.equal(ok.isError, undefined);

        const rejected = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'x', thought: { title: 'RO must fail' } }],
          },
        });
        assert.equal(rejected.isError, true);

        const rows = metricRows(ctx).filter((r) => r.api_key_id === roKeyId);
        const get = rows.find((r) => r.tool_name === 'etn.thoughts.get');
        assert.ok(get !== undefined);
        assert.equal(get.calls_count, 1);
        assert.equal(get.errors_count, 0);
        const write = rows.find((r) => r.tool_name === 'etn.thoughts.write');
        assert.ok(write !== undefined, 'rejected mutation must still be counted');
        assert.equal(write.calls_count, 1);
        assert.equal(write.errors_count, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('separates rows per network and per key', async () => {
    const ctx = await buildMcpContext();
    let net2Id: string | null = null;
    try {
      const net2 = await new NetworkServiceImpl(ctx.sys, ctx.dataDir, createLogger('silent')).createNetwork(
        ctx.adminId,
        'Second Net',
      );
      net2Id = net2.id;
      const adminKeyId = keyIdByLabel(ctx, 'mcp-test');
      const roKeyId = keyIdByLabel(ctx, 'mcp-test-ro');

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      const roHandle = await connectMcpClient(ctx, ctx.readOnlyKey);
      try {
        // `etn.locks.list` is network-scoped with no entity ids, so the same
        // call works verbatim against both networks.
        for (const networkId of [ctx.networkId, net2.id]) {
          const r = await callOp(handle.client, 'locks.list', { network_id: networkId });
          assert.equal(r.isError, undefined);
        }
        await callOp(roHandle.client, 'locks.list', { network_id: ctx.networkId });

        // `etn.locks.list` снят в `etn.ops` — привязка к сети берётся из
        // вложенного `params.network_id` (0.8.3, задача 86ef2ff4).
        const rows = metricRows(ctx).filter((r) => r.tool_name === 'etn.ops');
        const combos = rows.map((r) => `${r.network_id}|${r.api_key_id}`);
        assert.ok(combos.includes(`${ctx.networkId}|${adminKeyId}`));
        assert.ok(combos.includes(`${net2.id}|${adminKeyId}`));
        assert.ok(combos.includes(`${ctx.networkId}|${roKeyId}`));
        assert.equal(rows.length, 3);
      } finally {
        await roHandle.close();
        await handle.close();
      }
    } finally {
      if (net2Id !== null) closeNetworkDb(net2Id);
      await closeMcpContext(ctx);
    }
  });

  it('a broken telemetry table never fails the tool call', async () => {
    const ctx = await buildMcpContext();
    try {
      ctx.rawDb.exec('DROP TABLE mcp_tool_call_metrics');
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.networks.list',
          arguments: {},
        });
        assert.equal(result.isError, undefined);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.metrics.tools (940a499d)', { skip: !nativeAvailable() }, () => {
  /** Seed one telemetry row directly. */
  function seed(
    ctx: Awaited<ReturnType<typeof buildMcpContext>>,
    row: MetricRow & { first?: string; last?: string },
  ): void {
    const now = row.last ?? '2026-09-07T00:00:00.000Z';
    ctx.rawDb
      .prepare(
        `INSERT INTO mcp_tool_call_metrics
           (tool_name, network_id, api_key_id, calls_count, errors_count, first_call_at, last_call_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.tool_name,
        row.network_id,
        row.api_key_id,
        row.calls_count,
        row.errors_count,
        row.first ?? now,
        now,
      );
  }

  it('aggregates by tool and cuts permissions for a regular member', async () => {
    const ctx = await buildMcpContext();
    try {
      const adminKeyId = keyIdByLabel(ctx, 'mcp-test');
      const bobId = randomUUID();
      ctx.sys.createUser({
        id: bobId,
        username: 'bob',
        displayName: 'Bob',
        isAdmin: false,
        isFirstUser: false,
      });
      const bobGen = generateApiKey();
      const bobKeyId = randomUUID();
      ctx.sys.createApiKey({
        id: bobKeyId,
        userId: bobId,
        label: 'bob-key',
        keyHash: hashApiKey(bobGen.key),
        keyPrefix: bobGen.keyPrefix,
      });
      // Bob is a member of the fixture network only.
      ctx.sys.addNetworkMember(ctx.networkId, bobId, 'member', ctx.adminId);

      const alienNet = '11111111-2222-4333-8444-555555555555';
      const alienKey = '99999999-9999-4999-8999-999999999999';
      seed(ctx, { tool_name: 'etn.thoughts.get', network_id: ctx.networkId, api_key_id: adminKeyId, calls_count: 5, errors_count: 1 });
      seed(ctx, { tool_name: 'etn.thoughts.get', network_id: alienNet, api_key_id: alienKey, calls_count: 7, errors_count: 0 });
      seed(ctx, { tool_name: 'etn.networks.list', network_id: null, api_key_id: bobKeyId, calls_count: 3, errors_count: 0 });
      seed(ctx, { tool_name: 'etn.networks.list', network_id: null, api_key_id: alienKey, calls_count: 9, errors_count: 0 });

      // Admin sees everything: two tool groups, summed across keys/networks.
      const adminHandle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(adminHandle.client, 'metrics.tools', {});
        assert.equal(result.isError, undefined);
        const data = toolJson<{ group_by: string; items: Array<{ tool_name: string; network_id: string | null; calls_count: number; errors_count: number }> }>(result);
        assert.equal(data.group_by, 'tool');
        const get = data.items.find((i) => i.tool_name === 'etn.thoughts.get');
        assert.ok(get !== undefined);
        assert.equal(get.network_id, null, 'group_by tool folds networks');
        assert.equal(get.calls_count, 12);
        assert.equal(get.errors_count, 1);
        const list = data.items.find((i) => i.tool_name === 'etn.networks.list');
        assert.ok(list !== undefined);
        assert.equal(list.calls_count, 12);
      } finally {
        await adminHandle.close();
      }

      // Bob: own network rows + own network-less rows only.
      const bobHandle = await connectMcpClient(ctx, bobGen.key);
      try {
        const result = await callOp(bobHandle.client, 'metrics.tools', { group_by: 'tool+network' });
        assert.equal(result.isError, undefined);
        const data = toolJson<{
          items: Array<{ tool_name: string; network_id: string | null; api_key_id?: string; calls_count: number }>;
        }>(result);
        assert.equal(data.items.length, 2);
        const get = data.items.find((i) => i.tool_name === 'etn.thoughts.get');
        assert.ok(get !== undefined);
        assert.equal(get.network_id, ctx.networkId);
        assert.equal(get.calls_count, 5);
        const list = data.items.find((i) => i.tool_name === 'etn.networks.list');
        assert.ok(list !== undefined);
        assert.equal(list.network_id, null);
        assert.equal(list.calls_count, 3);
      } finally {
        await bobHandle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('supports tool+key grouping and the from_ms window', async () => {
    const ctx = await buildMcpContext();
    try {
      const keyA = keyIdByLabel(ctx, 'mcp-test');
      const keyB = keyIdByLabel(ctx, 'mcp-test-ro');
      ctx.rawDb
        .prepare(
          `INSERT INTO mcp_tool_call_metrics
             (tool_name, network_id, api_key_id, calls_count, errors_count, first_call_at, last_call_at)
           VALUES
             ('etn.thoughts.search', ?, ?, 4, 0, '2026-08-01T00:00:00.000Z', '2026-08-02T00:00:00.000Z'),
             ('etn.thoughts.search', ?, ?, 6, 2, '2026-09-01T00:00:00.000Z', '2026-09-02T00:00:00.000Z')`,
        )
        .run(ctx.networkId, keyA, ctx.networkId, keyB);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handle.client, 'metrics.tools', {
            group_by: 'tool+key',
            // Window ends between the two rows: only the fresh one survives.
            to_ms: Date.parse('2026-08-15T00:00:00.000Z'),
          });
        assert.equal(result.isError, undefined);
        const data = toolJson<{
          items: Array<{ tool_name: string; api_key_id?: string; calls_count: number; errors_count: number }>;
        }>(result);
        assert.equal(data.items.length, 1);
        assert.equal(data.items[0]?.api_key_id, keyA);
        assert.equal(data.items[0]?.calls_count, 4);
        assert.equal(data.items[0]?.errors_count, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('Progressive disclosure (940a499d, ADR b2eebf8b)', { skip: !nativeAvailable() }, () => {
  it('how_to prompts return procedural instructions', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const merge = await handle.client.getPrompt({
          name: 'etn.how_to_merge_partial',
          arguments: { network_id: ctx.networkId },
        });
        const mergeText = merge.messages[0]?.content;
        assert.ok(mergeText !== undefined && mergeText.type === 'text');
        assert.match(mergeText.text, /missing_closure/);
        assert.match(mergeText.text, /reserve/i);

        const purge = await handle.client.getPrompt({
          name: 'etn.how_to_purge',
          arguments: { network_id: ctx.networkId },
        });
        const purgeText = purge.messages[0]?.content;
        assert.ok(purgeText !== undefined && purgeText.type === 'text');
        assert.match(purgeText.text, /trash\.purge/);
        assert.match(purgeText.text, /blocking/i);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('an unclosed partial merge points to etn.how_to_merge_partial (level 2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Create a layer, switch the session into it, add a thought + link
        // there, then select ONLY the link for a partial merge — its layer-only
        // endpoint is not closed → missing_closure + the how_to hint.
        const layer = toolJson<{ id: string }>(
          await callOp(handle.client, 'layers.create', { network_id: ctx.networkId, title: 'L-telemetry' }),
        );
        await handle.client.callTool({
          name: 'etn.layers.select',
          arguments: { network_id: ctx.networkId, layer_id: layer.id },
        });
        const thought = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Layer-only endpoint',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        // The link is created as part of the thought; find it via neighbors.
        const neighbors = toolJson<{ neighbors: Array<{ id: string; link_id?: string; thought_id?: string }> }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: thought.id, dir: 'parents' },
          }),
        );
        const linkId = neighbors.neighbors[0]?.link_id;
        assert.ok(typeof linkId === 'string', 'parent link must exist');

        const merge = await callOp(handle.client, 'layers.merge', { network_id: ctx.networkId, layer_id: layer.id, tables: { links: [linkId] } }, true);
        assert.equal(merge.isError, true);
        const text = toolText(merge);
        assert.match(text, /missing_closure/);
        assert.match(text, /etn\.how_to_merge_partial/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('a blocked physical deletion points to etn.how_to_purge (level 2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const type = createThoughtType(ndb, { name: 'TRefHolder' }, ctx.adminId);
      seedThoughtRefProperty(ndb, 'thought_type', type.id, 'related', {}, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const target = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Referenced target',
        });
        const holder = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Holder',
          type: 'TRefHolder',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        await setPropertiesViaWrite(handle.client, ctx.networkId, holder.id, {
          related: target.id,
        });

        const del = await callOp(handle.client, 'thoughts.delete', { network_id: ctx.networkId, thought_id: target.id }, true);
        assert.equal(del.isError, true);
        const text = toolText(del);
        assert.match(text, /blocking/);
        assert.match(text, /etn\.how_to_purge/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('tools/list stays within the 0.7.3 size budget', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        assert.equal(tools.length, MCP_TOOL_NAMES.length);
        // Guard of the progressive-disclosure ADR: before the 0.7.2 trim the
        // payload was 57 960 B for 54 tools; after the trim + etn.metrics.tools
        // it measured 50 318 B. Task 6d45ab37 (P1-паритет MCP↔REST) re-baselines
        // to 58 000 B for 60 tools: 6 новых описаний (resolve, bulk_update,
        // chronicle.query, members.list, attachments.update, attachments.delete)
        // добавляют ~7 300 B. Task ba024a45 / 0.7.2 re-baselines again to
        // 62 000 B for 63 tools: 3 новых описания (instructions,
        // networks.write, networks.delete) добавляют ~1 800 B. Задача 053751b5
        // (0.7.2) re-baselines ещё раз до 66 000 B для 64 инструментов:
        // `etn.thoughts.write` добавляет ~3 200 B (подробное описание сценария
        // батча). Задача cc9ca65e (0.7.2) re-baselines до 72 000 B для 65
        // инструментов: `etn.ontology.write` / `etn.ontology.delete` добавляют
        // ~5 000 B (подробное описание батча и каскада). Задача e488f4c1 (0.7.2
        // P3) re-baselines до 78 000 B для 67 инструментов: `copy_subtree`,
        // `mentions_scan`, `import.dry_run`, `import.subgraph` добавляют
        // ~5 500 B (длинные описания подграфных операций и dry_run/scan).
        // Задача c1fa71d4 (0.7.3) re-baselines до 84 000 B для 68
        // инструментов: `etn.views.run` добавляет ~3 500 B (длинное
        // описание контракта + описание `meta.views` в `etn.thoughts.get`).
        // Задача d7177d1d (0.8.1) re-baselines до 85 000 B: описание
        // `etn.ontology.write` дополнено стороной привязки и единым
        // жизненным циклом свойства-связи ↔ link_type.
        //
        // 0.9.1: описания НЕ раздуваются — планка 41 000 / 36 000 сохранена.
        // Контрактные уточнения 0.9.1 (`etn.thoughts.resolve` — причина
        // `meta.permanent = null`, ошибка 3d1b1ce4; `etn.comments.edit` —
        // адресуемый вводный абзац, ошибка a39046d9) добавили ~530 B, а на
        // базе ветки `descriptions+inputSchema` уже был 36 177 B (> ADR-цели
        // 36 000). Поэтому проза `etn.guide`/`etn.ops`/`etn.thoughts.write`/
        // `etn.thoughts.get`/`etn.thoughts.resolve` сжата без потери контракта:
        // 25 инструментов / ~40 580 B и ~35 815 B — обе планки соблюдены.
        const bytes = Buffer.byteLength(JSON.stringify(tools), 'utf8');
        // 0.8.3 (задача 86ef2ff4): редкие операции упакованы в `etn.guide` +
        // `etn.ops`; замер до/после — в хронике задачи. Было 66 инструментов /
        // 80 535 Б (commit cf1b54f), стало 29 / 48 978 Б.
        // 0.8.3 (задача d379e091): ещё 4 низкочастотных инструмента
        // (`thoughts.trash`, `links.restore`, `properties.resolve`,
        // `ontology.delete`) сняты тем же способом → 25 / 45 004 Б.
        // 0.8.3 (задача 2bf09236, ADR b2eebf8b): descriptions частых
        // инструментов урезаны до принципа прогрессивного раскрытия (детали
        // вынесены в темы `etn.guide`) → 25 / 40 203 Б. Бюджеты фиксируют
        // достигнутое сокращение и не дают описаниям расползтись обратно.
        //
        // 0.10.2 (ошибка 99f27451): у XOR-инструментов
        // (`etn.thoughts.search`/`query`/`find_duplicates`) обязательность сети
        // нельзя выразить через `required` (JSON Schema не умеет «хотя бы одно
        // из network_id/network_ids»), поэтому требование вынесено в описание
        // полей (`Single network. Provide either … — one is required.`). Плюс
        // описания дают ~610 Б к `inputSchema`; замер — 41 282 / 36 543 Б.
        // Планка поднята ровно под этот прирост (+контрактная ясность), с
        // малым запасом.
        // 0.10.3 (задача 75c75a2f): `attachments[]` инструмента
        // `etn.thoughts.write` принял `mime_type`/`data_base64` (загрузка файла
        // в вложение, паритет с REST `POST …/attachments/file`). Прирост —
        // только `inputSchema`: +146 Б (две пары `anyOf` для новых nullable-
        // полей; замер до/после на `etn.thoughts.write` — 4 470 → 4 616 Б,
        // суммарно `descriptions+inputSchema` 36 641 → 36 787 Б), проза не
        // менялась; планка поднята ровно под этот контракт.
        // 0.11.1 (задача 8f6857f8, «Публикации»): MCP-фасад подсистемы — 22
        // новых инструмента (карточки cab597a8 управление, f236bb22 чтение,
        // a610c091 экспорт) поверх общих с REST контрактов. Проза держится
        // принципом прогрессивного раскрытия (детали — тема
        // `etn.guide { topic: "publications" }`), но `inputSchema` — контракт
        // вызова, его резать нельзя: 25 инструментов / 41 600 Б → 47 / 60 204 Б
        // (`descriptions+inputSchema` 36 801 → 51 134 Б). Планка поднята ровно
        // под этот прирост, осознанным пересмотром ADR b2eebf8b (дата
        // 2026-10-01 — хроно-запись ADR).
        // 0.11.1 (задача e754527d, круг 2): MCP-двойник REST accept —
        // `etn.publications.accept` (+1 инструмент, `inputSchema` — контракт
        // вызова), плюс описание `etn.publications.candidates` приведено к
        // временной семантике с `breadcrumbs`. Замер: 47 / 60 204 Б →
        // 48 / 61 194 Б; D+I 51 134 → 51 910 Б. Планки подняты ровно под этот
        // прирост с малым запасом (обоснование — паритет REST/MCP по ADR 4cb17cb3).
        // 0.11.1 (задача 8c2660e6): в описание `etn.shelves.list` добавлена
        // строка о побочной записи (при отсутствии живых полок список создаёт
        // дефолтную «Полку» в основе) — агент обязан знать о записи ДО вызова.
        // Деталь контракта, а не проза-описание: вынесена в `description`
        // осознанно. Замер: +64 Б к `tools/list` (61 400 → 61 464); планка
        // поднята ровно под этот прирост (61 400 → 61 600).
        // 0.11.1 (задача 00160da1): MCP-паритет deletion-check — 2 read-only
        // инструмента (`etn.publications.deletionCheck`, `etn.shelves.deletionCheck`)
        // над теми же доменными check* (требование 4cb17cb3). Прирост —
        // `description` + `inputSchema` (контракт вызова, не режется): замер
        // 61 464 → 62 830 Б (+1 366). Планка поднята ровно под этот прирост
        // с малым запасом (61 600 → 63 000).
        // 0.11.1 (задача 094653b6): 25 инструментов `etn.publications.*` /
        // `etn.shelves.*` свёрнуты в `etn.guide` + `etn.ops` (ADR b2eebf8b/
        // 8358eea9). Замер до/после: 48 инструментов / 62 830 Б →
        // 25 / 41 939 Б; `descriptions+inputSchema` 53 135 → 37 174 Б. Бюджеты
        // НЕ подняты, а опущены под фактическое сокращение (запас оставлен
        // малым, чтобы описания не расползлись обратно). Освободившийся запас
        // не реинвестирован — это цена префилла, её не тратят заново.
        // 0.11.1 (задача 094653b6, часть 2): сторож-потолок ЧИСЛА инструментов
        // `tools/list` — защита от ползучего раздувания (методика —
        // стандарт «Расширение MCP-интерфейса — единая методика»; ориентир
        // техпроекта 22e34ba5 — 30–35 инструментов на сервер).
        // 0.13.1 (задача cb78315b, «Развитие отборов»): `etn.thoughts.query` и
        // `etn.views.run` принимают `ast`-тело отбора — параметр контракта
        // (`inputSchema` не режется) плюс упоминание тела и диагностики в
        // описаниях (тела не перечислены в прозе — детали в
        // `etn.guide { topic: "thoughts.query" }`, принцип прогрессивного
        // раскрытия). Замер с новым состоянием — 42 986 Б; планка поднята
        // ровно под этот прирост с малым запасом (42 500 → 43 400).
        // 0.13.1 (задача 4752b065, «Отбор хроники на общий AST»):
        // `etn.chronicle.query` принимает `ast`-тело профиля «хроника» —
        // параметр контракта (`inputSchema` не режется, паритет REST/MCP) плюс
        // краткое упоминание тела/грамматики в описании (детали — `etn.guide
        // { topic: "thoughts.query" }`). Замер: 43 238 → 43 598 Б (+360:
        // `inputSchema` +193, проза +167). Планка поднята ровно под прирост:
        // 43 400 → 43 700.
        // 0.13.1 (задача 2b230e8e, «Отбор событий на общий AST»): `etn.activity.list`
        // принимает `ast`-тело профиля «события» — параметр контракта (`inputSchema`
        // не режется, паритет REST/MCP) плюс краткое упоминание в описании (детали —
        // `etn.guide { topic: "activity.list" }`). Замер: 43 598 → 43 908 Б (+310).
        // Планка поднята ровно под прирост: 43 700 → 44 000.
        // 0.13.1 (задача d5e8ddc1, «AST мыслевых настроек в точке поиска»):
        // `etn.thoughts.search` принимает `ast`-тело профиля «мысли» — поле
        // контракта (`inputSchema` не режется) плюс упоминание в описании
        // (XOR с плоскими мыслевыми параметрами, `VALIDATION_ERROR` вне профиля).
        // Замер: 43 908 → 44 472 Б (+564). Планка поднята ровно под прирост с
        // малым запасом: 44 000 → 44 500.
        // 0.13.1 (задача 521aa4b9, «Описание etn.thoughts.write»): агенты дважды
        // спотыкались о правила, которых в описании инструмента НЕ было (элемент
        // с блоком `thought` обязан нести `ref`; `title`/`synonyms`/`type`/
        // `type_id` — только внутри `thought`, item-level — у существующей
        // мысли). Правила добавлены в прозу описания: агент читает `tools/list`
        // раньше, чем открывает `etn.guide { topic: "how_to_write_batch" }`
        // (там они тоже есть). Проза при этом сжата переписыванием прежних
        // формулировок, поэтому прирост умеренный: 44 472 → 44 721 Б (+249).
        // Планка поднята ровно под прирост с малым запасом: 44 500 → 44 800.
        // 0.13.1 (задача c5381a2d, «ast + link_filter»): в описании
        // `etn.thoughts.query` отмечена совместимость `link_filter` с `ast`
        // (пред-сужение поверх дерева, паритет с REST) — контрактная ясность
        // для агента, собравшего вызов под REST. Прирост — только проза:
        // 44 721 → 44 805 Б. Планка поднята ровно под прирост: 44 800 → 44 900.
        // 0.13.1 (задача 2220340b, «focus_thought_id в etn.thoughts.search»):
        // поле контракта (`inputSchema` не режется, паритет с REST) плюс строка
        // описания про мысль-фокус карты (контекст токенов `$thought*` в `ast`).
        // Замер: 44 805 → 44 997 Б (+192: `inputSchema` +~80, проза +~112).
        // Планка поднята ровно под прирост: 44 900 → 45 100.
        // 0.13.1 (задача 8eaeba9a, «first_day_of_week в networks.structure»):
        // в описание `etn.networks.structure` добавлено поле
        // `first_day_of_week` (настройка `$weekStart`/`$weekEnd`, паритет с
        // `GET /networks/:id`). Прирост — только проза: 44 997 → 45 126 Б.
        // Планка поднята ровно под прирост: 45 100 → 45 200.
        // 0.14.1 (задача 4084a108, приёмка ТП «Внетиповые свойства мысли»):
        // контрактная ясность для агента — `side` в `etn.properties.add`,
        // свободная запись любого свойства справочника в `etn.thoughts.write`,
        // эффективный порядок значений в `etn.thoughts.get`. Прирост — только
        // проза описаний: 45 126 → 45 979 Б (+853). Умное удаление
        // `properties.remove` описано в `etn.guide`/`etn.ops`, на `tools/list`
        // не влияет. Планка поднята ровно под прирост: 45 200 → 46 100.
        // 0.14.1 (задача 769fde88, `etn.custom_views.write`): новый инструмент
        // батч-записи внетиповых отборов мысли (ADR 2a758041) — 3 070 Б
        // (`description` + `inputSchema`, контракт вызова не режется) плюс
        // актуализация описаний `etn.views.run`/`etn.thoughts.get`/`resolve`/
        // `subgraph` (внетиповые отборы, `scope`/`defined_on`, `available_views`)
        // — +492 Б прозы. Замер: 46 089 → 49 651 Б. Планка поднята ровно под
        // прирост с малым запасом: 46 100 → 49 900.
        // 0.14.1 (задача f0b06700, «Раскрытие `*`-синонимов в поиске мыслей»):
        // в описания `etn.thoughts.search` и `etn.thoughts.query` добавлена
        // семантика слово-паттерна хранимого `*`-синонима (слово запроса без
        // `*` совпадает и с целым словом синонима по границам слова; слова
        // запроса независимы) — агент обязан знать её из `tools/list` ещё до
        // вызова (D10 постановки; детали — спека, тема `etn.guide { topic:
        // "thoughts.query" }`). Прирост — только проза: замер 49 651 → 50 494 Б
        // (+843). Планка поднята ровно под прирост с малым запасом:
        // 49 900 → 50 800. Дельта-правка (блокер верификатора): семантика
        // `*`-синонимов добавлена и в описание `etn.instructions` (+111 Б) —
        // итоговый замер задачи 50 605 Б, планка не менялась.
        // 0.14.1 (ошибки d47e5ba3, feb520de, 1eaf36df, 6ff9749f, 8a87586d —
        // аудит MCP-описаний): контрактные формулировки добавлены в пять
        // описаний (chronicle keywords/*-синонимы, instructions ROOT,
        // find_duplicates wild-тир, query NOT_FOUND/id-only ast, views.run якорь
        // вне выдачи). Проза `etn.thoughts.get`/`query`/`views.run` и соседних
        // строк сжата без потери контракта. Суммарный замер 50 605 → 50 714 Б
        // (+109); планка НЕ менялась — прирост уложен в запас ADR b2eebf8b.
        // 0.14.1 (задача 54573522, замечания верификатора пакета 1):
        // контрактные клаузы в трёх описаниях — `etn.instructions` (keywords
        // ищет и под-инструкции, корневой фильтр не применяется),
        // `etn.thoughts.query` (неразрешимый ast-токен → пустая страница +
        // `unresolved`), `etn.views.run` (`total` скорректирован только при
        // якоре на странице). Требуемое удлинение компенсировано сжатием прозы
        // тех же описаний без потери смысла: замер 50 714 → 50 772 Б (+58),
        // D+I 45 713 → 45 771 Б (+58). Планки НЕ менялись.
        // 0.14.1 (ошибка 40c76144, паритет операторов плоской формы):
        // `properties[].operator` получил ещё 4 значения enum (in/not_in/
        // is_empty/not_empty), `value` стал необязательным, в описании
        // `etn.thoughts.query` добавлен канон операторов и пометка «без
        // `value`». Прирост уложен сжатием прозы того же описания: замер
        // 50 772 → 50 736 Б (−36), D+I 45 771 → 45 735 Б (−36). Планки НЕ
        // менялись (запас 64 / 65 Б).
        // 0.14.1 (40c76144, замечания верификатора круга 2): `value` условия
        // свойства описан как `unknown` (форма проверяется refine'ом, presence
        // принимает любую шумовую форму), восстановлены оговорки «для имён» у
        // эха resolved_* и «поверх дерева» у link_filter. Схема стала короче
        // на ~105 Б: замер 50 736 → 50 631 Б, D+I 45 735 → 45 630 Б. Планки
        // НЕ менялись (запас 169 / 170 Б).
        // 0.14.1 (40c76144, замечание верификатора круга 3): `value` вернул
        // читаемый тип в `inputSchema` (стандарт 75f38020 §2: схема — контракт
        // вызова, не урезается): union string/number/boolean/array/object/null
        // + описание «presence игнорирует»; строгая форма сравнений осталась в
        // refine. Прирост схемы компенсирован сжатием прозы того же описания:
        // замер 50 631 → 50 760 Б (+129), D+I 45 630 → 45 759 Б. Планки НЕ
        // менялись (запас 40 / 41 Б).
        // 0.15.1 (задача 17ff4619, «Оптимизировать просмотр типов Агентами»):
        // новый самостоятельный инструмент `etn.types.get` (один тип по
        // id/name) + `keywords`/`compact` и семантика пагинации в
        // `etn.types.list` — `inputSchema` (контракт вызова) и контрактные
        // формулировки прозы. Замер: `tools/list` 50 631 → 52 212 Б (+1 581),
        // D+I 45 759 → 47 037 Б (+1 278); инструментов 26 → 27. Планки подняты
        // ровно под прирост с малым запасом: 50 800 → 52 400 и 45 800 → 47 200
        // (осознанный пересмотр ADR b2eebf8b, дата 2026-10-30).
        // 0.17.2 (задача 3c031f3d, «Костяк модели ETN и тема model»): костяк
        // модели в `description` `etn.guide` (2 110 Б прозы, 12 смысловых
        // якорей, требование fa4170e0) + заголовок инструмента
        // `MCP reference: ETN model and tool guide` + строка темы `model` в
        // реестре. Факт: `tools/list` 51 316 → 53 458 Б (+2 142: описание
        // 2 128 Б JSON, заголовок 14 Б), D+I 46 718 → 48 846 Б (+2 128);
        // реестр `etn.guide` 15 096 → 15 362 Б из 16 384 Б. Планки подняты
        // 52 400 → 54 500 и 47 200 → 50 000 (осознанный пересмотр ADR
        // b2eebf8b, дата 2026-12-15; факт + малый запас 1 042 / 1 154).
        // 0.17.3 (задача 37ef3206, «Запас бюджетов MCP критически мал»;
        // решение заказчика 20.12.2026, пересмотр ADR b2eebf8b, дата
        // 2026-12-20): планка поднята 54 500 → 59 500 одновременно со
        // сжатием формулировок. Замер до правки: `tools/list` 54 431 Б
        // (запас 69), D+I 49 660 Б (запас 340), реестр `etn.guide` 16 367 Б
        // (запас 17). После сжатия двух фраз `etn.comments.update` (−47 Б) и
        // вводных строк реестра (−21 Б): `tools/list` 54 384 Б (запас 5 116),
        // D+I 49 613 Б (запас 5 387), реестр 16 346 Б (запас 4 134).
        assert.ok(
          bytes <= 59_500,
          `tools/list JSON is ${bytes} bytes — over the 0.17.3 budget of 59500`,
        );
        // Потолок числа инструментов: фактическое 27 + запас 3 = 30 (нижняя
        // граница ориентира техпроекта 22e34ba5). Превышение — только
        // осознанным пересмотром стандарта/ADR, не молча.
        assert.ok(
          tools.length <= 30,
          `tools/list exposes ${tools.length} tools — over the ceiling of 30 ` +
            '(методика расширения MCP-интерфейса; ориентир 30–35 на сервер)',
        );
        // Отдельный бюджет на «префилл» из ADR: сумма байт `description` +
        // `inputSchema`. `inputSchema` не урезается — планка ограничивает
        // только prose (задача 2bf09236, цель ≤ 36 000 Б).
        // 0.10.3 (задача 75c75a2f): прирост `inputSchema` от
        // `attachments[].mime_type`/`data_base64` — планка поднята ровно под
        // контракт (36 700 → 36 800), проза не менялась.
        // 0.11.1 (задача f37b468d): `owner_type` вложений получил значение
        // `publication`, а `value_type` свойства — вид `publication`; прирост
        // `inputSchema` — ровно перечисления, планка поднята ровно под контракт
        // (36 800 → 36 801), проза не менялась.
        let descriptionsPlusInputSchema = 0;
        for (const tool of tools) {
          descriptionsPlusInputSchema += Buffer.byteLength(
            JSON.stringify(tool.description ?? ''),
            'utf8',
          );
          descriptionsPlusInputSchema += Buffer.byteLength(
            JSON.stringify(tool.inputSchema ?? {}),
            'utf8',
          );
        }
        // 0.14.1 (ошибка 40c76144, замечание верификатора круга 3): оговорка
        // «для имён» у эха `resolved_types`/`resolved_properties` — смысловая
        // часть контракта (эхо соответствует только адресации по имени;
        // id-адресация его не даёт). Сжатие прозы не должно её съедать:
        // удаление оговорки краснит этот сторож.
        const thoughtsQueryTool = tools.find((t) => t.name === 'etn.thoughts.query');
        assert.ok(
          thoughtsQueryTool !== undefined,
          'etn.thoughts.query обязан быть в tools/list',
        );
        assert.match(
          thoughtsQueryTool!.description ?? '',
          /`resolved_types`\/`resolved_properties` for names/,
          'в описании etn.thoughts.query пропала оговорка «для имён» у эха resolved_*',
        );
        // 0.14.1 (ошибка 40c76144, замечание верификатора круга 3): вторая
        // восстановленная в круге 2 оговорка — «пред-сужение поверх дерева»
        // у `link_filter` с `ast` (паритет с REST). Удаление фразы краснит
        // сторож: смысловая часть контракта, а не редакционная проза.
        assert.match(
          thoughtsQueryTool!.description ?? '',
          /`link_filter` \(with `ast`: pre-narrowing over the tree\)/,
          'в описании etn.thoughts.query пропала оговорка «поверх дерева» у link_filter с ast',
        );
        // 0.11.1 (задача 8f6857f8): прирост целиком от 22 новых инструментов
        // подсистемы «Публикации» — см. блок выше. Планка 36 801 → 51 200.
        // 0.11.1 (задача e754527d, круг 2): +`etn.publications.accept` и
        // обновлённое описание `candidates` (временная семантика, breadcrumbs)
        // → 51 910 Б; планка 51 200 → 52 100 (см. блок выше).
        // 0.11.1 (задача 8c2660e6): строка о побочной записи в `etn.shelves.list`
        // → 52 180 Б; планка 52 100 → 52 300 (см. блок выше, обоснование там же).
        // 0.11.1 (задача 00160da1): +2 инструмента deletionCheck → 53 135 Б;
        // планка 52 300 → 53 300 (см. блок выше, обоснование — паритет 4cb17cb3).
        // 0.11.1 (задача 094653b6): 25 публикационных/полочных инструментов
        // сняты в `etn.guide`/`etn.ops` → 37 174 Б. Планка опущена до 37 500
        // (не поднята): фиксирует фактическое сокращение, оставляя малый запас.
        // 0.12.1 (ошибка f4580fff): `QueryPropertyFields` (условие отбора по
        // свойству) обязан отвергать неизвестное поле явной VALIDATION_ERROR,
        // а не вырезать его молча. zod вырезает лишние ключи ДО проверок,
        // поэтому `refine` по `Object.keys` видит значение только с
        // `.passthrough()`; в `inputSchema` это ровно `"additionalProperties":{}`
        // (+26 Б, только `inputSchema` — контракт вызова, проза не менялась).
        // Было 37 498 / планка 37 500 (запас 2 Б) → 37 524. Планка поднята ровно
        // под контрактный прирост с малым запасом: 37 500 → 37 550.
        // 0.13.1 (задача cb78315b): `ast`-тело в `etn.thoughts.query`/
        // `etn.views.run` — прирост даёт `inputSchema` (контракт вызова, не
        // режется) и краткое упоминание тела/диагностики в описаниях. Замер с
        // новым состоянием — 38 221 Б; планка поднята ровно под прирост с малым
        // запасом: 37 550 → 38 400.
        // 0.13.1 (задача e1676e91, «Диагностика отбора»): описания
        // `etn.thoughts.query`/`etn.views.run` упоминают исходы диагностики
        // (удалённая сущность → `VALIDATION_ERROR` с `details.diagnostics`;
        // неразрешимый токен → `unresolved`; отвязанное свойство →
        // `meta.warnings`). Прирост — только проза, сжатая до конспекта
        // (детали — `etn.guide { topic: "thoughts.query" }`): `tools/list`
        // 42 986 → 43 238 Б (под планкой 43 400); D+I 38 221 → 38 473 Б.
        // 0.13.1 (задача 4752b065): см. блок выше — `ast` + описание
        // `etn.chronicle.query` дали +360 Б; D+I 38 473 → 38 833 Б.
        // Планка: 38 500 → 38 900.
        // 0.13.1 (задача 2b230e8e): см. блок выше — `ast` в `etn.activity.list`
        // дал +310 Б; D+I 38 833 → 39 143 Б. Планка: 38 900 → 39 250.
        // 0.13.1 (задача d5e8ddc1): см. блок выше — `ast` в `etn.thoughts.search`
        // дал +564 Б; D+I 39 143 → 39 707 Б. Планка: 39 250 → 39 750.
        // 0.13.1 (задача 521aa4b9): см. блок выше — два обязательных правила
        // батч-записи в описании `etn.thoughts.write` дали +249 Б; D+I
        // 39 707 → 39 956 Б. Планка: 39 750 → 40 000.
        // 0.13.1 (задача c5381a2d): см. блок выше — пометка совместимости
        // `link_filter` с `ast` в описании `etn.thoughts.query` дала +84 Б;
        // D+I 39 956 → 40 040 Б. Планка: 40 000 → 40 100.
        // 0.13.1 (задача 2220340b): см. блок выше — `focus_thought_id` в
        // `etn.thoughts.search` дал +192 Б; D+I 40 040 → 40 232 Б.
        // Планка: 40 100 → 40 300.
        // 0.13.1 (задача 8eaeba9a): см. блок выше — `first_day_of_week` в
        // описании `etn.networks.structure` дал +129 Б; D+I 40 232 → 40 361 Б.
        // Планка: 40 300 → 40 400.
        // 0.14.1 (задача bd349082/Z1): `side` в контракте `etn.properties.add`
        // (адрес стороны свойства-связи, спека 906a29c9) — прирост только
        // `inputSchema` (+15 Б), проза инструментов намеренно не менялась
        // (актуализация описаний — Z9). D+I 40 361 → 40 376 Б.
        // Планка: 40 400 → 40 450 (малый запас).
        // 0.14.1 (задача 4084a108/Z9): актуализация описаний — `side` в
        // `etn.properties.add`, свободная запись любого свойства в
        // `etn.thoughts.write`, эффективный порядок значений в
        // `etn.thoughts.get`. Прирост только прозы: D+I 40 376 → 41 214 Б
        // (+838). Планка: 40 450 → 41 400 (малый запас).
        // 0.14.1 (задача 769fde88): `etn.custom_views.write` — 2 826 Б
        // (`description` + `inputSchema` батча), плюс актуализация четырёх
        // описаний (+500 Б). D+I 41 324 → 44 650 Б (+3 326). Планка:
        // 41 400 → 44 900 (малый запас).
        // 0.14.1 (задача f0b06700): см. блок выше — семантика `*`-синонимов в
        // двух описаниях дала +843 Б прозы; D+I 44 650 → 45 493 Б. Планка:
        // 44 900 → 45 800 (малый запас). Дельта-правка добавила +111 Б
        // (`etn.instructions`) — итог задачи 45 604 Б, планка не менялась.
        // 0.15.1 (задача 17ff4619): `etn.types.get` + новые параметры
        // `etn.types.list` дали +1 278 Б (см. блок выше); D+I 45 759 →
        // 47 037 Б. Планка: 45 800 → 47 200 (малый запас).
        // 0.15.4 (ошибка bb862b8d): `conventions` в `etn.networks.structure`
        // объявлены всегда возвращаемыми, `include_conventions` убран из
        // `inputSchema`. `tools/list` 47 016 → 47 063 Б, D+I 42 424 → 42 471 Б
        // (+47: проза длиннее убранного параметра). Планки НЕ менялись.
        // 0.17.2 (задача 31d66cd6): описание `etn.networks.structure`
        // переписано под новый состав ответа (HOME, строки разделов,
        // `instructions_count`/`instructions_ref`, `layer`, `notice`; превью,
        // свойства и `thought_types` сняты) — `tools/list` 51 716 Б,
        // D+I 47 097 → 47 152 Б (+55). Планки НЕ менялись (запас 48 Б).
        // 0.17.2 (задача 31d66cd6, возврат до проверки): описание
        // `etn.networks.structure` ужато (935 → 894 Б; JSON-поле 937 → 896), из
        // описаний `etn.thoughts.get`/`neighbors`/`resolve` снята редакционная
        // проза (кросс-ссылки и рационале без контракта) — D+I 47 152 → 46 965 Б,
        // `tools/list` 51 557 Б. Планки НЕ менялись (запас 235 Б).
        // 0.17.2 (задача 31d66cd6, доработка круга 2): в `etn.thoughts.get`
        // восстановлена смысловая фраза «the same numbers are in `meta`»
        // (дублирование счётчиков структурных свойств); сторож
        // `guard-mcp-link-property-law` удерживает все 4 записи
        // `STRUCTURE_REMOVED_CLAIMS` (образец на каждую) — D+I 46 965 →
        // 46 997 Б, `tools/list` 51 589 Б, запас 203 Б. Планки НЕ менялись.
        // 0.17.2 (задача b6c867d4): снятие `links[]` и `link_*` из MCP-схемы
        // записей — факт D+I 45 248 Б, `tools/list` 49 840 Б (запас 1 952 Б).
        // Планки НЕ менялись.
        // 0.17.2 (задача 3c031f3d): см. блок выше — костяк модели дал +2 128 Б
        // JSON к D+I (46 718 → 48 846 Б). Планка поднята 47 200 → 50 000
        // (осознанный пересмотр ADR b2eebf8b, дата 2026-12-15; запас 1 154 Б).
        // 0.17.2 (задача 20c704a7): возврат `etn.networks.list` в постоянный
        // перечень — `description` (333 Б JSON), пустая strict-схема (114 Б) и
        // служебные поля инструмента (имя, заголовок, аннотация). Замер:
        // `tools/list` 53 458 → 54 064 Б (+606), D+I 48 846 → 49 293 Б (+447).
        // 0.17.2 (задача 112c311e): правка текстов описаний — факт `tools/list`
        // 54 296 Б, D+I 49 525 Б (запас 204 / 475 Б).
        // 0.17.2 (задача df30be9e): тексты обмена вложениями — факт
        // `tools/list` 54 377 Б, D+I 49 606 Б (запас 123 / 394 Б).
        // 0.17.2 (задача df30be9e, круг 1 доработки): уточнение текстов о
        // внешнем `file_path` и аннотации `attachments.download` — факт
        // `tools/list` 54 390 Б, D+I 49 619 Б (запас 110 / 381 Б).
        // 0.17.2 (задача 8cba2135): сторожа и описания MCP — `etn.comments.get`
        // (`body_md` only, no `body_html`), append-only `chronicle[]` и ссылка
        // на процедуру формой `etn.guide { topic: … }` в `etn.thoughts.write`;
        // рост прозы сжат в тех же описаниях. Факт `tools/list` 54 228 Б,
        // D+I 49 457 Б (+8 к 54 220 / 49 449 после 69bd15a9; запас 272 / 543 Б).
        // 0.17.2 (задача 8cba2135, доработка по вердикту верификатора): возврат
        // «is rejected with» в описании `etn.thoughts.write` с компенсацией
        // сжатием соседних фраз — факт `tools/list` 54 222 Б, D+I 49 451 Б
        // (запас 278 / 549 Б; бюджет не вырос). Планки НЕ менялись
        // (54 500 / 50 000).
        // 0.17.3 (задача 37ef3206, решение заказчика 20.12.2026): планка
        // поднята 50 000 → 55 000 (пересмотр ADR b2eebf8b, дата 2026-12-20);
        // замер до правки — D+I 49 660 Б (запас 340), реестр `etn.guide`
        // 16 367 Б из 16 384 Б (запас 17). После сжатия — D+I 49 613 Б (запас
        // 5 387), реестр 16 346 Б из 20 480 Б (запас 4 134); см. блок
        // `tools/list` выше.
        assert.ok(
          descriptionsPlusInputSchema <= 55_000,
          `descriptions+inputSchema is ${descriptionsPlusInputSchema} bytes — over the ADR b2eebf8b budget of 55000`,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

/* self-source-anchors:start */
/**
 * Якорь самопроверки: полный текст каждого `it(...)` удержан `SELF_SOURCE_ANCHORS`,
 * остальной код — хешем скелета `SELF_SOURCE_SKELETON_HASH` (пересчёт —
 * `npm run guard:anchors -- <путь файла>`, свежесть — `guard-anchors-fresh.test.ts`,
 * два взаимных якорных `it` — `selfSourceAnchorSuite`).
 */
const SELF_SOURCE_SKELETON_HASH = 'b56d71164ff1e2fa';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'increments calls_count on success and errors_count on error', hash: 'bf09c505d2e81e77' },
  { name: 'counts read-only keys (success and rejected mutation)', hash: '4d441dec53459e54' },
  { name: 'separates rows per network and per key', hash: '3c578289ef1c72d5' },
  { name: 'a broken telemetry table never fails the tool call', hash: 'da7571e8a3068914' },
  { name: 'aggregates by tool and cuts permissions for a regular member', hash: '12b40f239f9f63c3' },
  { name: 'supports tool+key grouping and the from_ms window', hash: 'b303b0ebfbe423eb' },
  { name: 'how_to prompts return procedural instructions', hash: '97fdf51ff7426598' },
  { name: 'an unclosed partial merge points to etn.how_to_merge_partial (level 2)', hash: '69110249e8ee8640' },
  { name: 'a blocked physical deletion points to etn.how_to_purge (level 2)', hash: '580b7dff72c8c771' },
  { name: 'tools/list stays within the 0.7.3 size budget', hash: '9c8f3ae1cec8ef86' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'mcp-telemetry.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
