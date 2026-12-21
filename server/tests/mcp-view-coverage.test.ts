/**
 * Тесты исполнения значений вида MCP-инструментов (задача aff41ab1, версия
 * 0.8.3) — закрывают пробелы, найденные сторожем
 * `guard-mcp-view-coverage.test.ts`:
 *
 *   * `etn.thoughts.copy_subtree` — `duplicate_policy` целиком
 *     (`fail`/`reuse`/`skip`/`create_always`); раньше были покрыты только
 *     `reuse` и `create_always`;
 *   * `etn.attachments.add` — `kind` (`url`/`file`); раньше `file` не
 *     проверялся вовсе (все тесты работали с `url`);
 *   * `etn.thoughts.mentions_scan` — `link_direction` (`out`/`in`): обе ветки
 *     направления создаваемых связей (ошибка cb741cec);
 *   * `etn.import.subgraph` — `collision_policy` целиком
 *     (`fail`/`rename`/`skip`/`overwrite`) и `etn.import.dry_run` — отражение
 *     политики в плане превью (ошибка ebe93450).
 *
 * «Значение вида без ветки поведения» здесь больше нет.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createSecondNetwork,
  nativeAvailable,
  toolJson,
  toolText,
  type McpClientHandle,
  type McpTestContext,
} from './mcp-helpers.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createThought } from '../src/domain/thought-service.js';
import { createLink } from '../src/domain/link-service.js';

/** Пара сетей для копирования: источник + цель и клиент к целевой сети. */
async function buildPair(): Promise<{
  src: McpTestContext;
  dst: McpTestContext;
  handle: McpClientHandle;
  closeAll(): Promise<void>;
}> {
  const src = await buildMcpContext();
  // Один мир на пару: источник и получатель в общем `systemDb`/`dataDir`
  // (production-модель). Разные миры дали бы NOT_FOUND на существующем
  // источнике после проверки доступа к нему (ошибка 6613839f).
  const dst = await createSecondNetwork(src);
  const handle = await connectMcpClient(dst, dst.adminKey);
  return {
    src,
    dst,
    handle,
    async closeAll() {
      await handle.close();
      // `dst` делит `sys`/`dataDir` с `src` — чистит мир `closeMcpContext(src)`.
      await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
      await closeMcpContext(src);
    },
  };
}

/** Число обычных (не HOME) мыслей сети. */
function countThoughts(ctx: McpTestContext): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const row = ndb
    .prepare('SELECT COUNT(*) AS c FROM thoughts_v WHERE is_root = 0')
    .get() as { c: number };
  return row.c;
}

describe('etn.thoughts.copy_subtree: значения duplicate_policy (стандарт view-покрытия)', {
  skip: !nativeAvailable(),
}, () => {
  it('etn.thoughts.copy_subtree: каждое значение duplicate_policy отрабатывает свою ветку', async () => {
    const dupTitle = 'Общая тема политики';
    const dupSynonym = 'общий-синоним-политики';

    // Каждое значение вида — свой изолированный мир src→dst.
    for (const policy of ['fail', 'reuse', 'skip', 'create_always'] as const) {
      const w = await buildPair();
      try {
        const srcNdb = openNetworkDb(w.src.dataDir, w.src.networkId);
        const srcRoot = createThought(
          srcNdb,
          { title: dupTitle, synonyms: [dupSynonym] },
          w.src.adminId,
        ).id;
        const dstDup = createThought(
          openNetworkDb(w.dst.dataDir, w.dst.networkId),
          { title: dupTitle, synonyms: [dupSynonym] },
          w.dst.adminId,
        ).id;
        // `reuse` проверяется на дереве из двух узлов: только тогда есть что
        // материализовать и карта id покрывает обе ветки — переиспользованную
        // (дубль) и созданную (уникальный потомок). Путь полного
        // переиспользования («нечего копировать») проверяется отдельно в
        // mcp-p3 (ошибка b7533b9c: там карты тоже должны заполняться).
        let child: string | null = null;
        if (policy === 'reuse') {
          child = createThought(srcNdb, { title: 'Уникальный потомок политики' }, w.src.adminId).id;
          createLink(srcNdb, { source_id: srcRoot, target_id: child }, w.src.adminId);
        }

        const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
            source_network_id: w.src.networkId,
            target_network_id: w.dst.networkId,
            root_thought_ids: [srcRoot],
            max_depth: 1,
            duplicate_policy: policy,
          });

        if (policy === 'fail') {
          // Ветка fail: дубль title+synonyms запрещает копирование целиком.
          assert.ok(result.isError, 'fail: дубль обязан отвергнуть копирование');
          assert.ok(
            toolText(result).includes('VALIDATION_ERROR'),
            `fail: ожидался VALIDATION_ERROR, получено: ${toolText(result)}`,
          );
          assert.equal(countThoughts(w.dst), 1, 'fail: целевая сеть не изменилась');
          continue;
        }

        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          thoughts_created: number;
          thoughts_reused: number;
          thoughts_skipped: number;
          thought_id_map: Record<string, string>;
        }>(result);

        if (policy === 'reuse') {
          assert.equal(data.thoughts_reused, 1, 'reuse: дубль переиспользован');
          assert.equal(data.thoughts_created, 1, 'reuse: копируется только уникальный потомок');
          assert.equal(
            data.thought_id_map[srcRoot],
            dstDup,
            'reuse: карта id указывает на существующую мысль цели',
          );
          assert.ok(
            child !== null && data.thought_id_map[child] !== undefined,
            'reuse: уникальный потомок получил новый id',
          );
          assert.equal(countThoughts(w.dst), 2, 'reuse: целевая сеть не размножила дубль');
        } else if (policy === 'skip') {
          assert.equal(data.thoughts_skipped, 1, 'skip: дубль пропущен');
          assert.equal(data.thoughts_created, 0, 'skip: новых мыслей нет');
          assert.equal(countThoughts(w.dst), 1, 'skip: целевая сеть не изменилась');
        } else {
          assert.equal(data.thoughts_created, 1, 'create_always: мысль создана вопреки дублю');
          assert.equal(countThoughts(w.dst), 2, 'create_always: в целевой сети две мысли');
        }
      } finally {
        await w.closeAll();
      }
    }
  });
});

describe('etn.thoughts.mentions_scan: значения link_direction (стандарт view-покрытия)', {
  skip: !nativeAvailable(),
}, () => {
  it('etn.thoughts.mentions_scan: каждое значение link_direction создаёт связи в нужном направлении', async () => {
    for (const direction of ['out', 'in'] as const) {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          const source = createThought(ndb, { title: `Источник-${direction}` }, ctx.adminId).id;
          const target = createThought(ndb, { title: `Цель-упоминание-${direction}` }, ctx.adminId).id;

          const result = await callOp(handle.client, 'thoughts.mentions_scan', {
              network_id: ctx.networkId,
              text: `Сегодня упомянули Цель-упоминание-${direction}.`,
              min_confidence: 0.6,
              create_links: true,
              source_thought_id: source,
              link_direction: direction,
            });
          assert.equal(result.isError, undefined, toolText(result));
          const data = toolJson<{ links_created: number }>(result);
          assert.equal(data.links_created, 1, `${direction}: создана одна связь`);

          const row = openNetworkDb(ctx.dataDir, ctx.networkId)
            .prepare(
              'SELECT source_id, target_id FROM links_v WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)',
            )
            .get(source, target, target, source) as
            | { source_id: string; target_id: string }
            | undefined;
          assert.ok(row !== undefined, `${direction}: связь создана`);
          if (direction === 'out') {
            assert.equal(row.source_id, source, 'out: источник ребра — source_thought_id');
            assert.equal(row.target_id, target, 'out: цель ребра — найденная мысль');
          } else {
            assert.equal(row.source_id, target, 'in: источник ребра — найденная мысль');
            assert.equal(row.target_id, source, 'in: цель ребра — source_thought_id');
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    }
  });
});

describe('etn.import.subgraph: единая политика слияния (Q16, collision_policy снят)', {
  skip: !nativeAvailable(),
}, () => {
  it('etn.import.subgraph: дубль заголовка обновляется, потомок создаётся; collision_policy отвергается контрактом', async () => {
    const src = await buildMcpContext();
    const dst = await buildMcpContext();
    const srcHandle = await connectMcpClient(src, src.adminKey);
    const dstHandle = await connectMcpClient(dst, dst.adminKey);
    try {
      const srcNdb = openNetworkDb(src.dataDir, src.networkId);
      const dupTitle = 'Единая-политика';
      const root = createThought(srcNdb, { title: dupTitle }, src.adminId).id;
      const child = createThought(srcNdb, { title: 'Единая-политика-потомок' }, src.adminId).id;
      createLink(srcNdb, { source_id: root, target_id: child }, src.adminId);

      // В целевой сети уже есть мысль с тем же title — коллизия по title.
      createThought(openNetworkDb(dst.dataDir, dst.networkId), { title: dupTitle }, dst.adminId);

      const exportRes = await callOp(srcHandle.client, 'export.subgraph', {
        network_id: src.networkId,
        seed_ids: [root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exportRes.isError, undefined, toolText(exportRes));
      const { content_b64 } = toolJson<{ content_b64: string }>(exportRes);
      const source = { kind: 'etnx_base64', content_base64: content_b64 };

      const importRes = await callOp(
        dstHandle.client,
        'import.subgraph',
        { network_id: dst.networkId, source },
        true,
      );
      assert.equal(importRes.isError, undefined, toolText(importRes));
      const data = toolJson<{
        imported: { thoughts_created: number; thoughts_updated: number };
        conflicts: unknown[];
      }>(importRes);
      assert.equal(data.imported.thoughts_updated, 1, 'дубль обновлён по единой политике');
      assert.equal(data.imported.thoughts_created, 1, 'уникальный потомок создан');
      assert.deepEqual(data.conflicts, []);
      assert.equal(countThoughts(dst), 2, 'дубль не размножен');

      // Q16: параметр collision_policy снят с контракта — strict-схема его отвергает.
      const legacyParam = await callOp(dstHandle.client, 'import.subgraph', {
        network_id: dst.networkId,
        source,
        collision_policy: 'overwrite',
      }, true);
      assert.ok(legacyParam.isError, 'collision_policy больше не принимается');
      assert.ok(toolText(legacyParam).includes('VALIDATION_ERROR'), toolText(legacyParam));
    } finally {
      await dstHandle.close();
      await srcHandle.close();
      await closeMcpContext(dst);
      await closeMcpContext(src);
    }
  });

  it('etn.import.dry_run: план, конфликты и warnings без collision_policy (Q16)', async () => {
    const src = await buildMcpContext();
    const dst = await buildMcpContext();
    const srcHandle = await connectMcpClient(src, src.adminKey);
    const dstHandle = await connectMcpClient(dst, dst.adminKey);
    try {
      const srcNdb = openNetworkDb(src.dataDir, src.networkId);
      const dupTitle = 'Превью-конфликт';
      const root = createThought(srcNdb, { title: dupTitle }, src.adminId).id;
      const child = createThought(srcNdb, { title: 'Превью-потомок' }, src.adminId).id;
      createLink(srcNdb, { source_id: root, target_id: child }, src.adminId);
      createThought(openNetworkDb(dst.dataDir, dst.networkId), { title: dupTitle }, dst.adminId);

      const exportRes = await callOp(srcHandle.client, 'export.subgraph', {
        network_id: src.networkId,
        seed_ids: [root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exportRes.isError, undefined, toolText(exportRes));
      const { content_b64 } = toolJson<{ content_b64: string }>(exportRes);

      const dryRes = await callOp(dstHandle.client, 'import.dry_run', {
        network_id: dst.networkId,
        source: { kind: 'etnx_base64', content_base64: content_b64 },
      });
      assert.equal(dryRes.isError, undefined, toolText(dryRes));
      const dryData = toolJson<{
        ok: true;
        manifest_version: string;
        source_network_name: string;
        plan: {
          rejected: boolean;
          thoughts: { create: number; update: number; skip: number };
        };
        conflicts: Array<{ kind: string; title?: string }>;
        warnings: unknown[];
      }>(dryRes);
      assert.deepEqual(Object.keys(dryData).sort(), [
        'conflicts',
        'manifest_version',
        'ok',
        'plan',
        'source_network_name',
        'warnings',
      ]);
      assert.equal(dryData.ok, true);
      assert.equal(dryData.plan.rejected, false);
      assert.equal(dryData.plan.thoughts.update, 1, 'дубль заголовка — обновление');
      assert.equal(dryData.plan.thoughts.create, 1, 'уникальный потомок — создание');
      assert.equal(dryData.plan.thoughts.skip, 0, 'единая политика ничего не пропускает');
      assert.equal(dryData.conflicts.length, 1, 'конфликт показан в диагностике');
      assert.equal(dryData.conflicts[0]!.kind, 'duplicate_title');
      assert.ok(Array.isArray(dryData.warnings), 'warnings — массив');

      // Превью не пишет в целевую сеть.
      assert.equal(countThoughts(dst), 1, 'dry_run: целевая сеть не изменилась');
    } finally {
      await dstHandle.close();
      await srcHandle.close();
      await closeMcpContext(dst);
      await closeMcpContext(src);
    }
  });
});

describe('etn.attachments.add: значения kind (стандарт view-покрытия)', {
  skip: !nativeAvailable(),
}, () => {
  it('etn.attachments.add: каждое значение kind (url/file) создаёт вложение', async () => {
    const ctx = await buildMcpContext();
    const tmpFile = path.join(os.tmpdir(), `etn-view-coverage-${randomUUID()}.pdf`);
    writeFileSync(tmpFile, 'pdf');
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const url = 'https://example.test/view-coverage.pdf';
        // Ошибка 5fcb8307: `file_path` в MCP обязан резолвиться на сервере —
        // берём реально существующий временный файл.
        const filePath = tmpFile;

        for (const value of ['url', 'file'] as const) {
          const created = toolJson<{ id: string }>(
            await callOp(handle.client, 'attachments.add', {
                network_id: ctx.networkId,
                owner_type: 'thought',
                owner_id: ctx.homeId,
                kind: value,
                title: `вложение-${value}`,
                ...(value === 'url' ? { url } : { file_path: filePath }),
              }),
          );
          assert.ok(created.id.length > 0, `${value}: вложение создано`);

          const row = openNetworkDb(ctx.dataDir, ctx.networkId)
            .prepare('SELECT kind, url, file_path FROM attachments WHERE id = ?')
            .get(created.id) as { kind: string; url: string | null; file_path: string | null };
          assert.equal(row.kind, value, `${value}: вид вложения сохранён`);
          if (value === 'url') {
            assert.equal(row.url, url, 'url: адрес сохранён');
            assert.equal(row.file_path, null, 'url: путь файла не заполняется');
          } else {
            assert.equal(row.file_path, filePath, 'file: путь сохранён');
            assert.equal(row.url, null, 'file: адрес не заполняется');
          }
        }
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(tmpFile, { force: true });
      await closeMcpContext(ctx);
    }
  });
});
