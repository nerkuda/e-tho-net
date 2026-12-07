/**
 * REST-маршрут предпросмотра будущих конфликтов слияния слоя (задача aef43f72,
 * требование 6f8b4f00; docs/13-layers.md §8.5):
 *
 *   GET /networks/:networkId/layers/:layerId/conflicts
 *
 * Маршрут read-only и отдаёт тот же `LayerPendingConflictsReport`, что MCP-действие
 * `etn.layers.conflicts`: `overridden` — все теневые строки слоя, `conflicts` —
 * только строки с отставшим `base_version`. Проверяется паритет с доменом (тот
 * же вызов, что у MCP), пустые конфликты при непустых перекрытиях, 404 для
 * неизвестного слоя, 422 для основы и отсутствие побочных записей.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID, type Layer, type LayerPendingConflictsReport } from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import { listPendingMergeConflicts } from '../src/domain/merge-service.js';
import {
  authHeaders,
  buildRestContext,
  clientHeaders,
  closeRestContext,
  nativeAvailable,
  type RestTestContext,
} from './rest-helpers.js';

/** Session of the layer the test edits with. */
const WORKER = 'conflicts-worker';

/** Methods used by this suite (light-my-request rejects fastify's wider union). */
type InjectMethod = 'GET' | 'POST' | 'PATCH';

/** REST call of the test network; `clientId` selects the session/layer. */
async function call(
  ctx: RestTestContext,
  method: InjectMethod,
  url: string,
  payload?: Record<string, unknown>,
  opts: { clientId?: string } = {},
) {
  return ctx.app.inject({
    method,
    url: `/api/v1/networks/${ctx.networkId}${url}`,
    headers: { ...authHeaders(ctx), ...clientHeaders(opts.clientId) },
    ...(payload !== undefined ? { payload } : {}),
  });
}

/** Create a layer (base-layer session) and return its DTO. */
async function createLayer(ctx: RestTestContext, title: string): Promise<Layer> {
  const res = await call(ctx, 'POST', '/layers', { title });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return res.json().data as Layer;
}

/** Switch a session onto a layer. */
async function selectLayer(ctx: RestTestContext, layerId: string, clientId: string): Promise<void> {
  const res = await call(ctx, 'POST', `/layers/${layerId}/select`, {}, { clientId });
  assert.equal(res.statusCode, 200, res.body?.toString());
}

/** Create a thought in the session's layer; returns its id. */
async function thought(ctx: RestTestContext, title: string, clientId?: string): Promise<string> {
  const res = await call(ctx, 'POST', '/thoughts', { title }, { clientId });
  assert.equal(res.statusCode, 201, res.body?.toString());
  return (res.json().data as { id: string }).id;
}

/** The route under test. */
async function conflicts(ctx: RestTestContext, layerId: string) {
  return call(ctx, 'GET', `/layers/${layerId}/conflicts`);
}

describe(
  'REST layers/:layerId/conflicts — предпросмотр конфликтов слоя (aef43f72)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('возвращает отчёт с конфликтом и совпадает с доменом MCP-действия', async () => {
      const ctx = await buildRestContext();
      try {
        const a = await thought(ctx, 'A');
        const layer = await createLayer(ctx, 'Конфликтный слой');
        await selectLayer(ctx, layer.id, WORKER);
        // Слой перекрывает A …
        const layerPatch = await call(
          ctx,
          'PATCH',
          `/thoughts/${a}`,
          { icon: '🧪' },
          {
            clientId: WORKER,
          },
        );
        assert.equal(layerPatch.statusCode, 200, layerPatch.body?.toString());
        // … основа правит ту же строку позже — base_version слоя отстал.
        const basePatch = await call(ctx, 'PATCH', `/thoughts/${a}`, { icon: '🌐' });
        assert.equal(basePatch.statusCode, 200, basePatch.body?.toString());

        const res = await conflicts(ctx, layer.id);
        assert.equal(res.statusCode, 200, res.body?.toString());
        const report = res.json().data as LayerPendingConflictsReport;
        assert.equal(report.layer.id, layer.id);
        assert.equal(report.target_layer.id, BASE_LAYER_ID);
        assert.equal(report.overridden, 1);
        assert.equal(report.conflicts.length, 1);
        assert.equal(report.conflicts[0]!.table, 'thoughts');
        assert.equal(report.conflicts[0]!.id, a);
        assert.deepEqual(
          report.conflicts[0]!.diff.find((entry) => entry.column === 'icon'),
          { column: 'icon', base: '🌐', layer: '🧪' },
        );

        // Паритет: тот же домен, что читает MCP `etn.layers.conflicts`.
        const domain = listPendingMergeConflicts(
          openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID),
          layer.id,
        );
        assert.deepEqual(report, domain);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('на слое без конфликтов отдаёт пустой список при непустых перекрытиях', async () => {
      const ctx = await buildRestContext();
      try {
        const a = await thought(ctx, 'A');
        const layer = await createLayer(ctx, 'Спокойный слой');
        await selectLayer(ctx, layer.id, WORKER);
        const patch = await call(
          ctx,
          'PATCH',
          `/thoughts/${a}`,
          { icon: '🧪' },
          { clientId: WORKER },
        );
        assert.equal(patch.statusCode, 200, patch.body?.toString());

        const res = await conflicts(ctx, layer.id);
        assert.equal(res.statusCode, 200, res.body?.toString());
        const report = res.json().data as LayerPendingConflictsReport;
        assert.equal(report.overridden, 1);
        assert.deepEqual(report.conflicts, []);
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('неизвестный слой — 404', async () => {
      const ctx = await buildRestContext();
      try {
        const res = await conflicts(ctx, '00000000-0000-4000-8000-0000000000ff');
        assert.equal(res.statusCode, 404, res.body?.toString());
        assert.equal(res.json().error.code, 'NOT_FOUND');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('слой-основа — 422 (симметрично /diff)', async () => {
      const ctx = await buildRestContext();
      try {
        const res = await conflicts(ctx, BASE_LAYER_ID);
        assert.equal(res.statusCode, 422, res.body?.toString());
        assert.equal(res.json().error.code, 'VALIDATION_ERROR');
      } finally {
        await closeRestContext(ctx);
      }
    });

    it('не оставляет побочных записей и событий', async () => {
      const ctx = await buildRestContext();
      try {
        const a = await thought(ctx, 'A');
        const layer = await createLayer(ctx, 'Слой без следов');
        await selectLayer(ctx, layer.id, WORKER);
        const patch = await call(
          ctx,
          'PATCH',
          `/thoughts/${a}`,
          { icon: '🧪' },
          { clientId: WORKER },
        );
        assert.equal(patch.statusCode, 200, patch.body?.toString());

        const seqBefore = ctx.app.systemDb.getMaxEventSeq(ctx.networkId) ?? 0;
        const layerNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        const layerRowsBefore = (
          layerNdb
            .prepare('SELECT COUNT(*) AS c FROM thoughts WHERE layer_id = ?')
            .get(layer.id) as {
            c: number;
          }
        ).c;
        const layersBefore = (
          ctx.ndb.prepare('SELECT COUNT(*) AS c FROM layers').get() as { c: number }
        ).c;

        const res = await conflicts(ctx, layer.id);
        assert.equal(res.statusCode, 200, res.body?.toString());

        assert.equal(ctx.app.systemDb.getMaxEventSeq(ctx.networkId) ?? 0, seqBefore, 'событий нет');
        assert.equal(
          (
            layerNdb
              .prepare('SELECT COUNT(*) AS c FROM thoughts WHERE layer_id = ?')
              .get(layer.id) as {
              c: number;
            }
          ).c,
          layerRowsBefore,
          'теневые строки слоя не изменились',
        );
        assert.equal(
          (ctx.ndb.prepare('SELECT COUNT(*) AS c FROM layers').get() as { c: number }).c,
          layersBefore,
          'резервный слой слияния не создавался',
        );
      } finally {
        await closeRestContext(ctx);
      }
    });
  },
);
