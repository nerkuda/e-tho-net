/**
 * 0.7.2 — графовые признаки для MCP-фасада (задача 327be956):
 *   * `etn.thoughts.get.meta.link_stats` — профиль влияния мысли;
 *   * флаги `has_properties` / `has_comment` на рёбрах выборок
 *     `etn.thoughts.subgraph` и `etn.thoughts.neighbors`;
 *   * `etn.thoughts.neighbors { dir: "both" }` — оба направления одним вызовом;
 *   * `etn.links.get { view: "full" }` — свойства, постоянный комментарий,
 *     превью хронологии и вложения связи.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 *
 * Доменные операции типа «создать link_type / property / value» через MCP
 * недоступны — пользуемся прямыми вызовами сервисов по образцу
 * `mcp-names-and-truncation.test.ts` / `mcp-telemetry.test.ts`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { PREF_KEY } from '@etn/shared';

import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createComment } from '../src/domain/comment-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { updateLink } from '../src/domain/link-service.js';
import {
  createTypeProperty,
  setPropertyValue,
} from '../src/domain/property-service.js';
import { seedLegacyLinkChronology } from './legacy-link-chronology.js';

/** Insert a thought directly via SQL (тестам нужны быстрые соседи без MCP). */
function insertThought(
  ndb: ReturnType<typeof openNetworkDb>,
  title: string,
  typeId: string | null,
  adminId: string,
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, icon, icon_kind,
                             icon_attachment_id, active, is_protected, is_root,
                             marked_for_deletion, version, created_at, updated_at,
                             created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, NULL, 'emoji', NULL, 1, 0, 0,
               0, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, ndb.layerId, title, title.toLowerCase(), typeId, now, now, adminId, adminId,
         Date.now(), Date.now());
  return id;
}

/** Insert a directed link directly via SQL. */
function insertLink(
  ndb: ReturnType<typeof openNetworkDb>,
  sourceId: string,
  targetId: string,
  typeId: string | null,
  adminId: string,
  options: { id?: string; active?: number } = {},
): string {
  const id = options.id ?? randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO links (id, layer_id, source_id, target_id, type_id, color, style, width,
                          position, active, marked_for_deletion, version,
                          created_at, updated_at, created_by, updated_by,
                          created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, NULL, NULL, NULL, 0, ?, 0, 1,
               ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, ndb.layerId, sourceId, targetId, typeId, options.active ?? 1, now, now, adminId, adminId,
         Date.now(), Date.now());
  return id;
}

// ===========================================================================
// meta.link_stats (etn.thoughts.get, требование описано в 85f18572)
// ===========================================================================

describe('etn.thoughts.get.meta.link_stats (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('счётчики по типам в обоих направлениях + справочник link_types', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Два типа связей с AI-описанием — попадёт в link_types.
      const depends = createLinkType(
        ndb,
        {
          name_forward: 'зависит от',
          name_reverse: 'используется в',
          description: 'жёсткая зависимость',
        },
        ctx.adminId,
      );
      const applies = createLinkType(
        ndb,
        {
          name_forward: 'применяется к',
          name_reverse: 'применяется от',
          description: 'применимость',
        },
        ctx.adminId,
      );

      // Фокус-мысль + 3 «зависит от» (входящие) + 2 «применяется к» (исходящие).
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      for (let i = 0; i < 3; i += 1) {
        const dep = insertThought(ndb, `Зависимость ${i}`, null, ctx.adminId);
        insertLink(ndb, dep, focus, depends.id, ctx.adminId);
      }
      for (let i = 0; i < 2; i += 1) {
        const target = insertThought(ndb, `Цель ${i}`, null, ctx.adminId);
        insertLink(ndb, focus, target, applies.id, ctx.adminId);
      }

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const compact = toolJson<{
          meta: { incoming_count: number; outgoing_count: number };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              view: 'compact',
            },
          }),
        );
        // 0.17.2 (задача 68e7d0ed): компактная карточка заменяет профиль
        // влияния двумя счётчиками направлений — живые рёбра всех типов.
        assert.equal('link_stats' in compact.meta, false, 'compact: link_stats снят');
        assert.equal(compact.meta.incoming_count, 3, 'compact: входящие рёбра');
        assert.equal(compact.meta.outgoing_count, 2, 'compact: исходящие рёбра');

        // `view: "full"` — прежний профиль влияния с именами типов связи.
        const full = toolJson<{
          meta: {
            link_stats: {
              stats: Array<{
                link_type_id: string | null;
                direction: 'in' | 'out';
                count: number;
                name_forward: string | null;
                name_reverse: string | null;
              }>;
            };
          };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              view: 'full',
            },
          }),
        );
        // Два направления × 2 типа = до 4 групп; здесь ровно 2 (по одному типу
        // на каждое направление).
        assert.equal(full.meta.link_stats.stats.length, 2);
        const depEntry = full.meta.link_stats.stats.find(
          (s) => s.link_type_id === depends.id && s.direction === 'in',
        );
        const appEntry = full.meta.link_stats.stats.find(
          (s) => s.link_type_id === applies.id && s.direction === 'out',
        );
        assert.ok(depEntry, 'нет группы «зависит от / in»');
        assert.equal(depEntry!.count, 3);
        assert.ok(appEntry, 'нет группы «применяется к / out»');
        assert.equal(appEntry!.count, 2);

        // 0.8.3: имена типов связи — прямо в записи счётчика (отдельного
        // справочника `link_types` внутри `link_stats` больше нет).
        assert.equal(depEntry!.name_forward, 'зависит от');
        assert.equal(depEntry!.name_reverse, 'используется в');
        assert.equal(appEntry!.name_forward, 'применяется к');
        assert.equal(appEntry!.name_reverse, 'применяется от');
        assert.equal('link_types' in full.meta.link_stats, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('связь без типа (link_type_id = null) попадает в отдельную группу', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      // Нетипизированное входящее и нетипизированное исходящее.
      const dep = insertThought(ndb, 'Нетипизированная зависимость', null, ctx.adminId);
      insertLink(ndb, dep, focus, null, ctx.adminId);
      const target = insertThought(ndb, 'Нетипизированная цель', null, ctx.adminId);
      insertLink(ndb, focus, target, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // 0.17.2 (задача 68e7d0ed): нетипизированные рёбра в компактной
        // карточке видны только счётчиками направлений; профиль влияния —
        // в `view: "full"`.
        const compact = toolJson<{ meta: { incoming_count: number; outgoing_count: number } }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: focus },
          }),
        );
        assert.equal(compact.meta.incoming_count, 1, 'compact: входящее ребро');
        assert.equal(compact.meta.outgoing_count, 1, 'compact: исходящее ребро');

        const got = toolJson<{
          meta: {
            link_stats: {
              stats: Array<{
                link_type_id: string | null;
                direction: string;
                count: number;
                name_forward: string | null;
                name_reverse: string | null;
              }>;
            };
          };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: focus, view: 'full' },
          }),
        );
        assert.equal(got.meta.link_stats.stats.length, 2);
        const inNull = got.meta.link_stats.stats.find(
          (s) => s.link_type_id === null && s.direction === 'in',
        );
        const outNull = got.meta.link_stats.stats.find(
          (s) => s.link_type_id === null && s.direction === 'out',
        );
        assert.ok(inNull, 'нет группы null/in');
        assert.equal(inNull!.count, 1);
        assert.ok(outNull, 'нет группы null/out');
        assert.equal(outNull!.count, 1);
        // Нетипизированное ребро: расшифровывать нечего — оба имени `null`.
        assert.equal(inNull!.name_forward, null);
        assert.equal(inNull!.name_reverse, null);
        assert.equal(outNull!.name_forward, null);
        assert.equal(outNull!.name_reverse, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ===========================================================================
// Флаги has_properties / has_comment на рёбрах выборок (8ab42ea8)
// ===========================================================================

describe('edge flags has_properties / has_comment (0.7.2, 8ab42ea8)', { skip: !nativeAvailable() }, () => {
  it('ребро без свойств и комментариев: оба флага false', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const a = insertThought(ndb, 'A', null, ctx.adminId);
      const b = insertThought(ndb, 'B', null, ctx.adminId);
      insertLink(ndb, a, b, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sg = toolJson<{
          edges: Array<{ has_properties: boolean; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: {
              network_id: ctx.networkId,
              seed_ids: [a],
              radius: 1,
            },
          }),
        );
        assert.equal(sg.edges.length, 1);
        assert.equal(sg.edges[0]!.has_properties, false);
        assert.equal(sg.edges[0]!.has_comment, false);
        assert.equal(sg.edges[0]!.comment_id, null, 'постоянного комментария нет');

        const nb = toolJson<{
          neighbors: Array<{
            has_properties: boolean;
            has_comment: boolean;
            comment_id: string | null;
            link_id: string;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: a,
              dir: 'children',
            },
          }),
        );
        assert.equal(nb.neighbors.length, 1);
        assert.equal(nb.neighbors[0]!.has_properties, false);
        assert.equal(nb.neighbors[0]!.has_comment, false);
        assert.equal(nb.neighbors[0]!.comment_id, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ребро со значением свойства: has_properties=true', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Подключаем свойство «статус» к root link_type — благодаря L21 оно
      // наследуется любым пользовательским типом связи, и `setPropertyValue`
      // примет значение для любого линка в сети.
      createTypeProperty(
        ndb,
        'link_type',
        await getRootLinkTypeId(ndb),
        { key: 'статус', value_type: 'text' },
        ctx.adminId,
      );

      const lt = createLinkType(
        ndb,
        { name_forward: 'связан с', name_reverse: 'связан с' },
        ctx.adminId,
      );

      const a = insertThought(ndb, 'A', null, ctx.adminId);
      const b = insertThought(ndb, 'B', null, ctx.adminId);
      const linkId = insertLink(ndb, a, b, lt.id, ctx.adminId);
      setPropertyValue(ndb, 'link', linkId, 'статус', 'открыто', ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sg = toolJson<{
          edges: Array<{ id: string; has_properties: boolean; has_comment: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: {
              network_id: ctx.networkId,
              seed_ids: [a],
              radius: 1,
            },
          }),
        );
        assert.equal(sg.edges.length, 1);
        assert.equal(sg.edges[0]!.id, linkId);
        assert.equal(sg.edges[0]!.has_properties, true);
        assert.equal(sg.edges[0]!.has_comment, false);

        const nb = toolJson<{
          neighbors: Array<{ has_properties: boolean; link_id: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: a,
              dir: 'children',
            },
          }),
        );
        assert.equal(nb.neighbors.length, 1);
        assert.equal(nb.neighbors[0]!.has_properties, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ребро с постоянным комментарием: has_comment=true, comment_id — его id', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const a = insertThought(ndb, 'A', null, ctx.adminId);
      const b = insertThought(ndb, 'B', null, ctx.adminId);
      const linkId = insertLink(ndb, a, b, null, ctx.adminId);
      const permanentId = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: linkId,
        kind: 'permanent',
        body_md: 'note',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sg = toolJson<{
          edges: Array<{ id: string; has_properties: boolean; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: {
              network_id: ctx.networkId,
              seed_ids: [a],
              radius: 1,
            },
          }),
        );
        assert.equal(sg.edges.length, 1);
        assert.equal(sg.edges[0]!.has_properties, false);
        assert.equal(sg.edges[0]!.has_comment, true);
        assert.equal(sg.edges[0]!.comment_id, permanentId, 'адрес для etn.comments.get');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ребро только с хронологическим комментарием: has_comment=true, comment_id=null', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const a = insertThought(ndb, 'A', null, ctx.adminId);
      const b = insertThought(ndb, 'B', null, ctx.adminId);
      const linkId = insertLink(ndb, a, b, null, ctx.adminId);
      const today = new Date().toISOString().slice(0, 10);
      await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: linkId,
        kind: 'chronological',
        body_md: 'хроно',
        valid_from: today,
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sg = toolJson<{
          edges: Array<{ has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: {
              network_id: ctx.networkId,
              seed_ids: [a],
              radius: 1,
            },
          }),
        );
        assert.equal(sg.edges.length, 1);
        assert.equal(sg.edges[0]!.has_comment, true);
        // `comment_id` — id ТОЛЬКО постоянного комментария; хронология даёт
        // лишь признак (равенство has_comment == (comment_id != null) снято).
        assert.equal(sg.edges[0]!.comment_id, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ===========================================================================
// dir: 'both' (etn.thoughts.neighbors)
// ===========================================================================

describe('etn.thoughts.neighbors dir=both (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('2 родителя + 3 ребёнка = 5 записей с direction in/out и корректными total/truncated', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const parentIds: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        const p = insertThought(ndb, `Родитель ${i}`, null, ctx.adminId);
        parentIds.push(p);
        insertLink(ndb, p, focus, null, ctx.adminId);
      }
      const childIds: string[] = [];
      for (let i = 0; i < 3; i += 1) {
        const c = insertThought(ndb, `Ребёнок ${i}`, null, ctx.adminId);
        childIds.push(c);
        insertLink(ndb, focus, c, null, ctx.adminId);
      }

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          dir: string;
          total: number;
          truncated: boolean;
          neighbors: Array<{ id: string; title: string; direction: 'in' | 'out'; link_id: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'both',
            },
          }),
        );
        assert.equal(got.dir, 'both');
        assert.equal(got.total, 5);
        assert.equal(got.truncated, false);
        assert.equal(got.neighbors.length, 5);
        const ins = got.neighbors.filter((n) => n.direction === 'in');
        const outs = got.neighbors.filter((n) => n.direction === 'out');
        assert.equal(ins.length, 2);
        assert.equal(outs.length, 3);
        // Направление — по ДАННЫМ: `parents` (in) — источники рёбер, `children`
        // (out) — цели. Сверяем именно состав id, а не только счётчики.
        assert.deepEqual(
          new Set(ins.map((n) => n.id)),
          new Set(parentIds),
          'in-записи — мысли, от которых идёт ребро к фокусу',
        );
        assert.deepEqual(new Set(outs.map((n) => n.id)), new Set(childIds));
        // link_id уникален у каждой записи (5 разных рёбер).
        const linkIds = new Set(got.neighbors.map((n) => n.link_id));
        assert.equal(linkIds.size, 5);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('link_types и thought_types включают использованные типы', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const lt = createLinkType(
        ndb,
        { name_forward: 'с', name_reverse: 'с' },
        ctx.adminId,
      );
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const p = insertThought(ndb, 'P', null, ctx.adminId);
      const c = insertThought(ndb, 'C', null, ctx.adminId);
      insertLink(ndb, p, focus, lt.id, ctx.adminId);
      insertLink(ndb, focus, c, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          link_types: Record<string, unknown>;
          thought_types: Record<string, unknown>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'both',
            },
          }),
        );
        assert.ok(got.link_types[lt.id], 'link_types содержит типизированную связь');
        // У нетипизированной нет ключа — справочник компактный.
        assert.equal(Object.keys(got.link_types).length, 1);
        assert.ok(got.thought_types === undefined || Object.keys(got.thought_types).length === 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// show_inactive (ошибка 6b2e79af, 0.8.3)
// ---------------------------------------------------------------------------

describe('etn.thoughts.neighbors show_inactive (0.8.3)', { skip: !nativeAvailable() }, () => {
  it('по умолчанию скрывает неактивного соседа, с show_inactive: true — показывает', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Неактивный ребёнок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId);
      ndb.prepare('UPDATE thoughts SET active = 0 WHERE id = ?').run(child);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const hidden = toolJson<{ total: number; neighbors: unknown[] }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'both' },
          }),
        );
        assert.equal(hidden.total, 0, 'без show_inactive неактивный сосед скрыт');
        assert.equal(hidden.neighbors.length, 0);

        const shown = toolJson<{ total: number; neighbors: Array<{ id: string }> }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'both',
              show_inactive: true,
            },
          }),
        );
        assert.equal(shown.total, 1, 'с show_inactive сосед виден');
        assert.equal(shown.neighbors[0]!.id, child);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Аудит чтения графа 12.12.2026: неактивные узлы BFS, флаги направлений,
// представительное ребро параллельной группы, seed и сиблинги на depth > 1
// ---------------------------------------------------------------------------

describe('etn.thoughts.neighbors depth>1 — неактивные узлы', { skip: !nativeAvailable() }, () => {
  it('неактивный внук скрыт по умолчанию и показывается с show_inactive: true', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const mid = insertThought(ndb, 'Сын', null, ctx.adminId);
      const grand = insertThought(ndb, 'Внук', null, ctx.adminId);
      insertLink(ndb, focus, mid, null, ctx.adminId);
      insertLink(ndb, mid, grand, null, ctx.adminId);
      ndb.prepare('UPDATE thoughts SET active = 0 WHERE id = ?').run(grand);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const hidden = toolJson<{
          ids: string[];
          thoughts: Array<{ id: string; active: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              depth: 2,
            },
          }),
        );
        // Ребро mid -> grand живое, но сам узел неактивен — по описанию
        // инструмента неактивные СОСЕДИ скрыты и в BFS.
        assert.deepEqual(hidden.ids, [focus, mid]);
        assert.equal(hidden.thoughts.some((t) => t.id === grand), false);

        const shown = toolJson<{
          ids: string[];
          thoughts: Array<{ id: string; active: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              depth: 2,
              show_inactive: true,
            },
          }),
        );
        assert.ok(shown.ids.includes(grand), 'show_inactive: true возвращает неактивного внука');
        assert.equal(shown.thoughts.find((t) => t.id === grand)?.active, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('неактивный seed виден явно (прямое обращение, как etn.thoughts.get), а не скрытно', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const seed = insertThought(ndb, 'Неактивный фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Живой сын', null, ctx.adminId);
      insertLink(ndb, seed, child, null, ctx.adminId);
      ndb.prepare('UPDATE thoughts SET active = 0 WHERE id = ?').run(seed);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          thought_id: string;
          ids: string[];
          thoughts: Array<{ id: string; active: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: seed,
              dir: 'children',
              depth: 2,
            },
          }),
        );
        // Seed адресован напрямую: он есть в выдаче и несёт honest `active: false`,
        // а не появляется «скрытно» среди отфильтрованных соседей.
        assert.equal(got.thought_id, seed);
        assert.equal(got.ids[0], seed);
        assert.equal(got.thoughts.find((t) => t.id === seed)?.active, false);
        assert.ok(got.ids.includes(child));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.neighbors — реальные has_incoming/has_outgoing', { skip: !nativeAvailable() }, () => {
  it('dir: both заполняет флаги по рёбрам каждого соседа, а не константой false', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const parentLeaf = insertThought(ndb, 'Родитель без входа', null, ctx.adminId);
      const parentBoth = insertThought(ndb, 'Родитель с входом', null, ctx.adminId);
      const childLeaf = insertThought(ndb, 'Потомок без выхода', null, ctx.adminId);
      const childBoth = insertThought(ndb, 'Потомок с выходом', null, ctx.adminId);
      const x = insertThought(ndb, 'Вход родителя', null, ctx.adminId);
      const y = insertThought(ndb, 'Выход потомка', null, ctx.adminId);
      insertLink(ndb, parentLeaf, focus, null, ctx.adminId);
      insertLink(ndb, x, parentBoth, null, ctx.adminId);
      insertLink(ndb, parentBoth, focus, null, ctx.adminId);
      insertLink(ndb, focus, childLeaf, null, ctx.adminId);
      insertLink(ndb, focus, childBoth, null, ctx.adminId);
      insertLink(ndb, childBoth, y, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            direction: 'in' | 'out';
            has_incoming: boolean;
            has_outgoing: boolean;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'both' },
          }),
        );
        const flags = new Map(got.neighbors.map((n) => [n.id, n]));
        assert.deepEqual(
          {
            incoming: flags.get(parentLeaf)?.has_incoming,
            outgoing: flags.get(parentLeaf)?.has_outgoing,
          },
          { incoming: false, outgoing: true },
          'родитель без входных рёбер: only outgoing',
        );
        assert.deepEqual(
          {
            incoming: flags.get(parentBoth)?.has_incoming,
            outgoing: flags.get(parentBoth)?.has_outgoing,
          },
          { incoming: true, outgoing: true },
        );
        assert.deepEqual(
          {
            incoming: flags.get(childLeaf)?.has_incoming,
            outgoing: flags.get(childLeaf)?.has_outgoing,
          },
          { incoming: true, outgoing: false },
        );
        assert.deepEqual(
          {
            incoming: flags.get(childBoth)?.has_incoming,
            outgoing: flags.get(childBoth)?.has_outgoing,
          },
          { incoming: true, outgoing: true },
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.neighbors — представительное ребро параллельной группы', { skip: !nativeAvailable() }, () => {
  it('link_id и link_type_id принадлежат одному живому ребру, а не MIN-агрегатам', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeA = createLinkType(ndb, { name_forward: 'вид A', name_reverse: 'вид A' }, ctx.adminId).id;
      const typeB = createLinkType(ndb, { name_forward: 'вид B', name_reverse: 'вид B' }, ctx.adminId).id;
      const [minType, maxType] = typeA < typeB ? [typeA, typeB] : [typeB, typeA];
      // Явные id: мин-id ребро получает МАКС тип — так MIN(l.id) и
      // MIN(l.type_id) указывают на РАЗНЫЕ рёбра (дефект аудита).
      const minLink = '11111111-1111-4111-8111-111111111111';
      const maxLink = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, maxType, ctx.adminId, { id: minLink });
      insertLink(ndb, focus, child, minType, ctx.adminId, { id: maxLink });
      // Мин-id ребро — в корзине: представитель обязан быть живым.
      updateLink(ndb, minLink, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            link_id: string;
            link_type_id: string | null;
            link_marked_for_deletion: boolean;
            has_incoming: boolean;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'параллельные рёбра схлопываются в одну строку');
        const row = got.neighbors[0]!;
        assert.equal(row.link_marked_for_deletion, false);
        // Пометка ставится только когда помечены ВСЕ рёбра группы (спека
        // etn.thoughts.neighbors), значит представитель — живое ребро.
        assert.equal(row.link_id, maxLink);
        assert.equal(row.link_type_id, minType);
        // Инвариант «одно ребро»: тип из БД у link_id совпадает с ответом.
        const stored = ndb
          .prepare('SELECT type_id, marked_for_deletion FROM links WHERE id = ?')
          .get(row.link_id) as { type_id: string | null; marked_for_deletion: number };
        assert.equal(stored.type_id, row.link_type_id);
        assert.equal(stored.marked_for_deletion, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('смешанная группа типизированное + нетипизированное: представитель — наименьший link_id по спеке', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const lt = createLinkType(ndb, { name_forward: 'вид', name_reverse: 'вид' }, ctx.adminId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      // Мин-id ребро — нетипизированное. Спека (97c82a0e): представитель
      // группы параллельных рёбер — наименьший link_id; пара
      // `link_id`/`link_type_id` обязана принадлежать одному ребру, поэтому у
      // нетипизированного представителя тип — `null`, а справочник
      // `link_types` по контракту «только реально использованные типы» пуст и
      // не сериализуется.
      const untypedId = '11111111-1111-4111-8111-111111111111';
      insertLink(ndb, focus, child, null, ctx.adminId, { id: untypedId });
      insertLink(ndb, focus, child, lt.id, ctx.adminId, {
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; link_type_id: string | null }>;
          link_types?: Record<string, { id: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1);
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, untypedId, 'представитель — минимальный link_id группы');
        assert.equal(row.link_type_id, null, 'тип берётся из того же (нетипизированного) ребра');
        assert.equal(got.link_types, undefined, 'пустой справочник типов не сериализуется');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('все рёбра группы в корзине — представитель помечен, пара полей согласована', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      const first = insertLink(ndb, focus, child, null, ctx.adminId);
      const second = insertLink(ndb, focus, child, null, ctx.adminId);
      updateLink(ndb, first, { marked_for_deletion: true }, undefined, ctx.adminId);
      updateLink(ndb, second, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; link_marked_for_deletion: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1);
        assert.equal(got.neighbors[0]!.link_marked_for_deletion, true);
        assert.ok([first, second].includes(got.neighbors[0]!.link_id));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Ошибка 16aaa252 (аудит 12.12.2026): comment_id/has_comment и пометка корзины
// считаются по всей живой группе параллельных рёбер, а не по представителю.
// Норма — действующая редакция спеки `etn.thoughts.neighbors` (97c82a0e).
// ---------------------------------------------------------------------------

/** Явные id рёбер группы: REP — наименьший (представитель), TAIL — наибольший. */
const GROUP_REP_LINK = '11111111-1111-4111-8111-111111111111';
const GROUP_MID_LINK = '88888888-8888-4888-8888-888888888888';
const GROUP_TAIL_LINK = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
/** Ещё одно невыбранное ребро второй группы (m2m-цель). */
const GROUP_TAIL2_LINK = '99999999-9999-4999-8999-999999999999';
/** Меньшее ребро группы в корзине: видимо по умолчанию, но не представитель. */
const GROUP_BASKET_LINK = '22222222-2222-4222-8222-222222222222';
/** Живое ребро с БОЛЬШИМ link_id — представитель видимой группы. */
const GROUP_LIVE_LARGE_LINK = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

describe('etn.thoughts.neighbors — группа параллельных рёбер: comment_id/has_comment/корзина', { skip: !nativeAvailable() }, () => {
  it('постоянный комментарий только на невыбранном ребре: has_comment=true, comment_id — его', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      const permanentId = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный на невыбранном ребре',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
          total: number;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'параллельные рёбра схлопываются в одну строку');
        assert.equal(got.total, 1, 'единица total для children — мысль-сосед, не ребро');
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK, 'представитель — наименьший link_id');
        assert.equal(row.has_comment, true, 'комментарий невыбранного ребра виден группе');
        assert.equal(row.comment_id, permanentId);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('хронологический комментарий только на невыбранном ребре: has_comment=true, comment_id=null', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'chronological',
        body_md: 'хроно на невыбранном ребре',
        valid_from: new Date().toISOString().slice(0, 10),
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK);
        assert.equal(row.has_comment, true, 'хронология невыбранного ребра видна группе');
        // `comment_id` — id ТОЛЬКО постоянного комментария: равенство
        // has_comment == (comment_id != null) по норме не действует.
        assert.equal(row.comment_id, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('постоянные комментарии на представителе и другом ребре: comment_id — представителя', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      const repPermanent = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_REP_LINK,
        kind: 'permanent',
        body_md: 'постоянный представителя',
      });
      await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный другого ребра',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK);
        assert.equal(row.has_comment, true);
        assert.equal(row.comment_id, repPermanent, 'постоянный представителя приоритетнее');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('представитель — живое ребро с большим link_id: comment_id представителя, не MIN по группе', async () => {
    // Блокер приёмки: прежний кейс «постоянные на представителе и другом»
    // проходил и при выборе MIN по группе — представитель там наименьший.
    // Здесь меньшее ребро лежит в корзине (по умолчанию видима), поэтому
    // представитель — живое ребро с БОЛЬШИМ link_id; MIN-выбор вернул бы
    // комментарий корзинного ребра.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_BASKET_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_LIVE_LARGE_LINK });
      updateLink(ndb, GROUP_BASKET_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);
      const basketPermanent = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_BASKET_LINK,
        kind: 'permanent',
        body_md: 'постоянный меньшего корзинного ребра',
      });
      const livePermanent = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_LIVE_LARGE_LINK,
        kind: 'permanent',
        body_md: 'постоянный живого представителя',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            link_id: string;
            has_comment: boolean;
            comment_id: string | null;
            link_marked_for_deletion: boolean;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'параллельные рёбра схлопнуты в одну строку');
        const row = got.neighbors[0]!;
        assert.equal(
          row.link_id,
          GROUP_LIVE_LARGE_LINK,
          'представитель — живое ребро, а не меньшее корзинное',
        );
        assert.equal(row.has_comment, true);
        assert.equal(
          row.comment_id,
          livePermanent,
          'comment_id — постоянный представителя, а не MIN по группе',
        );
        assert.notEqual(row.comment_id, basketPermanent);
        assert.equal(row.link_marked_for_deletion, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('несколько невыбранных рёбер с постоянным: comment_id — наименьший link_id среди них', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_MID_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      const midPermanent = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_MID_LINK,
        kind: 'permanent',
        body_md: 'постоянный среднего',
      });
      await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный наибольшего',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK);
        assert.equal(row.comment_id, midPermanent, 'меньший link_id из имеющих постоянный');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('комментариев нет: has_comment=false, comment_id=null', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        const row = got.neighbors[0]!;
        assert.equal(row.has_comment, false);
        assert.equal(row.comment_id, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('группа из одного ребра: comment_id/has_comment — по нему же', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const commented = insertThought(ndb, 'Потомок с комментарием', null, ctx.adminId);
      const silent = insertThought(ndb, 'Потомок без комментария', null, ctx.adminId);
      const commentedLink = insertLink(ndb, focus, commented, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, silent, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      const permanentId = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: commentedLink,
        kind: 'permanent',
        body_md: 'единственное ребро',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            has_comment: boolean;
            comment_id: string | null;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        const flags = new Map(got.neighbors.map((n) => [n.id, n]));
        assert.deepEqual(
          { has_comment: flags.get(commented)?.has_comment, comment_id: flags.get(commented)?.comment_id },
          { has_comment: true, comment_id: permanentId },
        );
        assert.deepEqual(
          { has_comment: flags.get(silent)?.has_comment, comment_id: flags.get(silent)?.comment_id },
          { has_comment: false, comment_id: null },
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('смешанная группа корзины (show_inactive): активное+корзинное / неактивное+некорзинное → false', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      // Представитель — активное ребро: сортировка окна сначала по `active`.
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, {
        id: GROUP_TAIL_LINK,
        active: 0,
      });
      updateLink(ndb, GROUP_REP_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; link_marked_for_deletion: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              show_inactive: true,
            },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'группа схлопнута в одну строку');
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK, 'представитель — активное ребро');
        assert.equal(
          row.link_marked_for_deletion,
          false,
          'помечены не все рёбра группы — строка не помечается',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('полностью корзинная группа (включая неактивное ребро) → true', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK, active: 0 });
      updateLink(ndb, GROUP_REP_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);
      updateLink(ndb, GROUP_TAIL_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ link_id: string; link_marked_for_deletion: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              show_inactive: true,
            },
          }),
        );
        assert.equal(got.neighbors.length, 1);
        assert.equal(got.neighbors[0]!.link_marked_for_deletion, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('dir: both — встречная пара считает группу по своему направлению', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const other = insertThought(ndb, 'Встречная мысль', null, ctx.adminId);
      // Входящее ребро — без комментария, исходящее — с постоянным.
      insertLink(ndb, other, focus, null, ctx.adminId, { id: GROUP_REP_LINK });
      const outgoingLink = insertLink(ndb, focus, other, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      const permanentId = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: outgoingLink,
        kind: 'permanent',
        body_md: 'постоянный исходящего ребра',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            direction: 'in' | 'out';
            link_id: string;
            has_comment: boolean;
            comment_id: string | null;
          }>;
          total: number;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'both' },
          }),
        );
        // Для `both` единица total — запись-направление: встречная пара даёт
        // две записи (`in` и `out`) и total = 2 (спека 97c82a0e).
        assert.equal(got.total, 2, 'встречная пара считается дважды — по записи на направление');
        assert.equal(got.neighbors.length, 2);
        const incoming = got.neighbors.find((n) => n.direction === 'in');
        const outgoing = got.neighbors.find((n) => n.direction === 'out');
        assert.ok(incoming && outgoing, 'встречная пара даёт две записи');
        assert.deepEqual(
          { has_comment: incoming!.has_comment, comment_id: incoming!.comment_id },
          { has_comment: false, comment_id: null },
          'комментарий исходящего ребра не протекает во входящую запись',
        );
        assert.deepEqual(
          { has_comment: outgoing!.has_comment, comment_id: outgoing!.comment_id },
          { has_comment: true, comment_id: permanentId },
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('siblings: группа рёбер через разных общих родителей — пометка только когда помечены все', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const parentA = insertThought(ndb, 'Общий родитель A', null, ctx.adminId);
      const parentB = insertThought(ndb, 'Общий родитель B', null, ctx.adminId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const sibling = insertThought(ndb, 'Сиблинг', null, ctx.adminId);
      insertLink(ndb, parentA, focus, null, ctx.adminId);
      insertLink(ndb, parentB, focus, null, ctx.adminId);
      // Группа строки сиблинга — оба ребра `родитель → сиблинг`.
      insertLink(ndb, parentA, sibling, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, parentB, sibling, null, ctx.adminId, { id: GROUP_TAIL_LINK, active: 0 });
      updateLink(ndb, GROUP_REP_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{ id: string; link_id: string; link_marked_for_deletion: boolean }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'siblings',
              show_inactive: true,
            },
          }),
        );
        const row = got.neighbors.find((n) => n.id === sibling);
        assert.ok(row, 'сиблинг есть в выдаче');
        assert.equal(row!.link_id, GROUP_REP_LINK, 'представитель — активное корзинное ребро');
        assert.equal(
          row!.link_marked_for_deletion,
          false,
          'ребро второго родителя не помечено — строка не помечается',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('неактивное параллельное ребро при умолчании: комментарий скрыт, корзина — по видимой группе', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      // REP — активный представитель видимой группы, TAIL неактивно и скрыто
      // умолчанием (`show_inactive` нет): его комментарий и пометка не видны.
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK, active: 0 });
      await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный на неактивном ребре',
      });
      // Корзина: в видимой группе только REP, и он помечен → true; скрытое
      // неактивное ребро не помечено и не может «разжаловать» флаг.
      updateLink(ndb, GROUP_REP_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            link_id: string;
            has_comment: boolean;
            comment_id: string | null;
            link_marked_for_deletion: boolean;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'группа схлопнута в строку видимой группы');
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK, 'представитель видимой группы — REP');
        assert.equal(row.has_comment, false, 'комментарий скрытого ребра не протекает');
        assert.equal(row.comment_id, null, 'постоянного у видимой группы нет');
        assert.equal(
          row.link_marked_for_deletion,
          true,
          'помечен единственный видимый член группы — строка помечена',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('show_inactive: true включает неактивное ребро: комментарий виден, корзина пересчитана', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK, active: 0 });
      const hiddenPermanent = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный на неактивном ребре',
      });
      updateLink(ndb, GROUP_REP_LINK, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          neighbors: Array<{
            id: string;
            link_id: string;
            has_comment: boolean;
            comment_id: string | null;
            link_marked_for_deletion: boolean;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              show_inactive: true,
            },
          }),
        );
        assert.equal(got.neighbors.length, 1, 'группа схлопнута в одну строку');
        const row = got.neighbors[0]!;
        assert.equal(row.link_id, GROUP_REP_LINK, 'представитель — активное ребро');
        assert.equal(row.has_comment, true, 'комментарий вошедшего ребра виден группе');
        assert.equal(
          row.comment_id,
          hiddenPermanent,
          'постоянный неактивного ребра — единственный в группе',
        );
        assert.equal(
          row.link_marked_for_deletion,
          false,
          'неактивное ребро вошло в группу и не помечено — флаг снят',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Требование efaa94f4 (0.17.2): группы считаются по паре (фокус, цель), ребро
// дочернего слоя входит в видимую группу, а вторичная цель комментария
// (`comment_targets`) даёт только признак.
// ---------------------------------------------------------------------------

describe('etn.thoughts.neighbors — группа по паре (фокус, цель) (efaa94f4)', { skip: !nativeAvailable() }, () => {
  it('параллельные рёбра двух целей: comment_id каждой строки — из своей пары (m2m)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const first = insertThought(ndb, 'Цель A', null, ctx.adminId);
      const second = insertThought(ndb, 'Цель B', null, ctx.adminId);
      // A: представитель REP без комментария, невыбранное MID — с постоянным.
      insertLink(ndb, focus, first, null, ctx.adminId, { id: GROUP_REP_LINK });
      insertLink(ndb, focus, first, null, ctx.adminId, { id: GROUP_MID_LINK });
      // B: представитель TAIL2 (9999… — меньший id), невыбранное TAIL — с постоянным.
      insertLink(ndb, focus, second, null, ctx.adminId, { id: GROUP_TAIL_LINK });
      insertLink(ndb, focus, second, null, ctx.adminId, { id: GROUP_TAIL2_LINK });
      const firstComment = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_MID_LINK,
        kind: 'permanent',
        body_md: 'постоянный пары A',
      });
      const secondComment = await handleUpsertComment(ctx, {
        owner_type: 'link',
        owner_id: GROUP_TAIL_LINK,
        kind: 'permanent',
        body_md: 'постоянный пары B',
      });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          total: number;
          neighbors: Array<{
            id: string;
            link_id: string;
            has_comment: boolean;
            comment_id: string | null;
          }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(got.total, 2, 'две цели — две записи, несмотря на 4 ребра');
        const byId = new Map(got.neighbors.map((n) => [n.id, n]));
        assert.deepEqual(
          {
            link_id: byId.get(first)?.link_id,
            has_comment: byId.get(first)?.has_comment,
            comment_id: byId.get(first)?.comment_id,
          },
          { link_id: GROUP_REP_LINK, has_comment: true, comment_id: firstComment },
        );
        assert.deepEqual(
          {
            link_id: byId.get(second)?.link_id,
            has_comment: byId.get(second)?.has_comment,
            comment_id: byId.get(second)?.comment_id,
          },
          { link_id: GROUP_TAIL2_LINK, has_comment: true, comment_id: secondComment },
          'fallback второй пары — её ребро; комментарий пары A не протекает',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('хронологический комментарий через comment_targets (efaa94f4)', { skip: !nativeAvailable() }, () => {
  it('вторичная цель: has_comment=true, comment_id=null (subgraph и neighbors)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const a = insertThought(ndb, 'A', null, ctx.adminId);
      const b = insertThought(ndb, 'B', null, ctx.adminId);
      const c = insertThought(ndb, 'C', null, ctx.adminId);
      const firstLink = insertLink(ndb, a, b, null, ctx.adminId);
      const secondLink = insertLink(ndb, a, c, null, ctx.adminId);
      // Одна хронологическая запись привязана к ДВУМ рёбрам (m2m-цели): у
      // второго ребра постоянного комментария нет — только признак. Запись
      // ЛЕГАСИ: домен запретил хронику у связей (ADR 45f3d9a4, ошибка
      // 4fecb0c6), поэтому строка кладётся прямой вставкой.
      seedLegacyLinkChronology(
        ndb,
        [
          { owner_type: 'link', owner_id: firstLink },
          { owner_type: 'link', owner_id: secondLink },
        ],
        {
          body_md: 'общая запись',
          valid_from: new Date().toISOString().slice(0, 10),
        },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const sg = toolJson<{
          edges: Array<{ id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: { network_id: ctx.networkId, seed_ids: [a], radius: 1 },
          }),
        );
        const edges = new Map(sg.edges.map((e) => [e.id, e]));
        for (const linkId of [firstLink, secondLink]) {
          assert.equal(edges.get(linkId)?.has_comment, true, 'привязка через comment_targets');
          assert.equal(edges.get(linkId)?.comment_id, null, 'постоянного комментария нет');
        }

        const nb = toolJson<{
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: a, dir: 'children' },
          }),
        );
        const rows = new Map(nb.neighbors.map((n) => [n.link_id, n]));
        assert.equal(rows.get(firstLink)?.has_comment, true);
        assert.equal(rows.get(firstLink)?.comment_id, null);
        assert.equal(rows.get(secondLink)?.has_comment, true);
        assert.equal(rows.get(secondLink)?.comment_id, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.neighbors — ребро дочернего слоя в видимой группе (efaa94f4)', { skip: !nativeAvailable() }, () => {
  it('комментарий ребра слоя виден группе слоя; основа его не видит', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок', null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId, { id: GROUP_REP_LINK });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const base = toolJson<{
          total: number;
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(base.total, 1);
        assert.equal(base.neighbors[0]!.has_comment, false);
        assert.equal(base.neighbors[0]!.comment_id, null);

        // Дочерний слой: новое параллельное ребро и его постоянный комментарий
        // живут только в слое.
        const layer = toolJson<{ id: string }>(
          await callOp(handle.client, 'layers.create', {
            network_id: ctx.networkId,
            title: 'Слой комментария ребра',
          }),
        );
        await handle.client.callTool({
          name: 'etn.layers.select',
          arguments: { network_id: ctx.networkId, layer_id: layer.id },
        });
        const childNdb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, layer.id);
        insertLink(childNdb, focus, child, null, ctx.adminId, { id: GROUP_TAIL_LINK });
        const layerComment = createComment(
          childNdb,
          'link',
          GROUP_TAIL_LINK,
          { kind: 'permanent', body_md: 'постоянный ребра слоя' },
          ctx.adminId,
        ).id;

        const inLayer = toolJson<{
          total: number;
          neighbors: Array<{ link_id: string; has_comment: boolean; comment_id: string | null }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'children' },
          }),
        );
        assert.equal(inLayer.total, 1, 'параллельные рёбра слоя схлопываются в одну строку');
        assert.equal(inLayer.neighbors[0]!.link_id, GROUP_REP_LINK, 'представитель — REP');
        assert.equal(inLayer.neighbors[0]!.has_comment, true, 'комментарий ребра слоя в группе');
        assert.equal(
          inLayer.neighbors[0]!.comment_id,
          layerComment,
          'comment_id — постоянный комментарий видимой группы слоя',
        );
        childNdb.close();
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('умолчания видимости MCP не читают клиентские настройки (сценарий 4360dce0)', { skip: !nativeAvailable() }, () => {
  it('showInactiveFor/showTrashFor не меняют выдачу neighbors и subgraph', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const active = insertThought(ndb, 'Активный', null, ctx.adminId);
      const inactive = insertThought(ndb, 'Неактивный', null, ctx.adminId);
      const trashed = insertThought(ndb, 'Корзина', null, ctx.adminId);
      insertLink(ndb, focus, active, null, ctx.adminId);
      insertLink(ndb, focus, inactive, null, ctx.adminId);
      const trashedLink = insertLink(ndb, focus, trashed, null, ctx.adminId);
      ndb.prepare('UPDATE thoughts SET active = 0 WHERE id = ?').run(inactive);
      updateLink(ndb, trashedLink, { marked_for_deletion: true }, undefined, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const readNeighbors = async () =>
          toolJson<{
            total: number;
            neighbors: Array<{ id: string; link_marked_for_deletion: boolean }>;
          }>(
            await handle.client.callTool({
              name: 'etn.thoughts.neighbors',
              arguments: { network_id: ctx.networkId, thought_id: focus, dir: 'both' },
            }),
          );
        const readSubgraph = async () =>
          toolJson<{ edges: Array<{ id: string; link_marked_for_deletion: boolean }> }>(
            await handle.client.callTool({
              name: 'etn.thoughts.subgraph',
              arguments: { network_id: ctx.networkId, seed_ids: [focus], radius: 1 },
            }),
          );

        const beforeNeighbors = await readNeighbors();
        const beforeSubgraph = await readSubgraph();

        // Клиентские умолчания выключены — MCP-путь их не читает: умолчания
        // берутся из контракта инструмента (сценарий 4360dce0).
        ctx.sys.setNetworkPreference(ctx.adminId, ctx.networkId, PREF_KEY.SHOW_INACTIVE, false);
        ctx.sys.setNetworkPreference(ctx.adminId, ctx.networkId, PREF_KEY.SHOW_TRASH, false);

        assert.deepEqual(
          await readNeighbors(),
          beforeNeighbors,
          'neighbors не зависят от настроек клиента',
        );
        assert.deepEqual(
          await readSubgraph(),
          beforeSubgraph,
          'subgraph не зависит от настроек клиента',
        );

        // Неактивный скрыт умолчанием; корзина видна с признаком; явный
        // `show_inactive: true` по-прежнему включает неактивного.
        assert.equal(beforeNeighbors.total, 2, 'активный + корзина, неактивный скрыт');
        assert.equal(
          beforeNeighbors.neighbors.find((n) => n.id === trashed)?.link_marked_for_deletion,
          true,
        );
        const shown = toolJson<{ total: number }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'both',
              show_inactive: true,
            },
          }),
        );
        assert.equal(shown.total, 3, 'явный show_inactive не зависит от настройки');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.neighbors depth>1 — seed и dir siblings', { skip: !nativeAvailable() }, () => {
  it('неизвестный seed при depth > 1 даёт NOT_FOUND, как при depth = 1', async () => {
    const ctx = await buildMcpContext();
    try {
      const missingId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: {
            network_id: ctx.networkId,
            thought_id: missingId,
            dir: 'children',
            depth: 2,
          },
        });
        assert.equal(result.isError, true, 'фантомный id не должен давать 200');
        assert.match(toolText(result), /NOT_FOUND/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('dir: siblings при depth > 1 — обход сиблингов через общего родителя, без подмены both', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const p1 = insertThought(ndb, 'Общий родитель', null, ctx.adminId);
      const p2 = insertThought(ndb, 'Родитель сиблинга', null, ctx.adminId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const s1 = insertThought(ndb, 'Сиблинг 1', null, ctx.adminId);
      const s2 = insertThought(ndb, 'Сиблинг 2', null, ctx.adminId);
      const t = insertThought(ndb, 'Сиблинг сиблинга', null, ctx.adminId);
      const child = insertThought(ndb, 'Потомок фокуса', null, ctx.adminId);
      insertLink(ndb, p1, focus, null, ctx.adminId);
      insertLink(ndb, p1, s1, null, ctx.adminId);
      insertLink(ndb, p1, s2, null, ctx.adminId);
      insertLink(ndb, p2, s1, null, ctx.adminId);
      insertLink(ndb, p2, t, null, ctx.adminId);
      insertLink(ndb, focus, child, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{ dir: string; ids: string[]; depth: number }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'siblings',
              depth: 2,
            },
          }),
        );
        assert.equal(got.dir, 'siblings');
        assert.equal(got.depth, 2);
        const ids = new Set(got.ids);
        // 1-й уровень — сиблинги фокуса (дети общего родителя p1).
        assert.ok(ids.has(s1) && ids.has(s2), 'прямые сиблинги в выдаче');
        // 2-й уровень — сиблинги сиблинга (через p2).
        assert.ok(ids.has(t), 'сиблинг сиблинга достигнут обходом сиблингов');
        // Молчаливый `both` вернул бы родителя и потомка фокуса.
        assert.equal(ids.has(p1), false, 'родитель не является сиблингом');
        assert.equal(ids.has(child), false, 'потомок не является сиблингом');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Ошибка 251a5c8b (аудит 12.12.2026): направления в ресурсе соседей и
// некапнутая гидратация BFS
// ---------------------------------------------------------------------------

describe('resource etn.thought.neighbors — реальные флаги направлений', { skip: !nativeAvailable() }, () => {
  it('parents/children несут has_incoming/has_outgoing по рёбрам, а не плейсхолдеры', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      const inboundOnly = insertThought(ndb, 'Только входящее', null, ctx.adminId);
      const outboundOnly = insertThought(ndb, 'Только исходящее', null, ctx.adminId);
      const both = insertThought(ndb, 'Оба направления', null, ctx.adminId);
      const tail = insertThought(ndb, 'Хвост', null, ctx.adminId);
      insertLink(ndb, focus, inboundOnly, null, ctx.adminId);
      insertLink(ndb, outboundOnly, focus, null, ctx.adminId);
      insertLink(ndb, focus, both, null, ctx.adminId);
      insertLink(ndb, both, tail, null, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const read = await handle.client.readResource({
          uri: `etn://networks/${ctx.networkId}/thoughts/${focus}/neighbors`,
        });
        const block = read.contents[0];
        assert.ok(block !== undefined && 'text' in block);
        const payload = JSON.parse(block.text) as {
          parents: Array<{ id: string; has_incoming: boolean; has_outgoing: boolean }>;
          children: Array<{ id: string; has_incoming: boolean; has_outgoing: boolean }>;
        };

        const outbound = payload.parents.find((n) => n.id === outboundOnly);
        assert.ok(outbound, 'исходящий родитель потерялся');
        assert.equal(outbound.has_incoming, false);
        assert.equal(outbound.has_outgoing, true);

        const inbound = payload.children.find((n) => n.id === inboundOnly);
        assert.ok(inbound, 'входящий ребёнок потерялся');
        assert.equal(inbound.has_incoming, true);
        assert.equal(inbound.has_outgoing, false);

        const bidirectional = payload.children.find((n) => n.id === both);
        assert.ok(bidirectional, 'двунаправленный ребёнок потерялся');
        assert.equal(bidirectional.has_incoming, true);
        assert.equal(bidirectional.has_outgoing, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.neighbors depth>1 — батч без кап 100', { skip: !nativeAvailable() }, () => {
  it('121 id обхода дают 121 мысль, а не молчаливые 100', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const focus = insertThought(ndb, 'Фокус', null, ctx.adminId);
      for (let i = 0; i < 120; i += 1) {
        const child = insertThought(ndb, `Сын ${i}`, null, ctx.adminId);
        insertLink(ndb, focus, child, null, ctx.adminId);
      }

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const got = toolJson<{
          ids: string[];
          thoughts: Array<{ id: string }>;
          truncated: boolean;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.neighbors',
            arguments: {
              network_id: ctx.networkId,
              thought_id: focus,
              dir: 'children',
              depth: 2,
            },
          }),
        );
        assert.equal(got.ids.length, 121, 'seed + 120 детей в ids');
        assert.equal(got.thoughts.length, got.ids.length, 'thoughts не капнуты до 100');
        assert.deepEqual(new Set(got.thoughts.map((t) => t.id)), new Set(got.ids));
        assert.equal(got.truncated, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Id корневого link_type — у сети всегда ровно один (L21). */
async function getRootLinkTypeId(ndb: ReturnType<typeof openNetworkDb>): Promise<string> {
  const row = ndb
    .prepare('SELECT id FROM link_types_v WHERE is_root = 1 LIMIT 1')
    .get() as { id: string } | undefined;
  assert.ok(row, 'корневой link_type не найден');
  return row.id;
}

/** Комментарий для фикстур флагов рёбер — доменом напрямую
 *  (удалённый `etn.comments.upsert` писал на связи; батч
 *  `etn.thoughts.write` умеет комментарии только на новых связях,
 *  а флаги считаются на существующих). Возвращает id созданного
 *  комментария — тесты `comment_id` сверяют его с ответом MCP. */
async function handleUpsertComment(
  ctx: Awaited<ReturnType<typeof buildMcpContext>>,
  args: {
    owner_type: 'thought' | 'link';
    owner_id: string;
    kind: 'permanent' | 'chronological';
    body_md: string;
    valid_from?: string;
  },
): Promise<string> {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  // Хронология у связи — ЛЕГАСИ (ADR 45f3d9a4, ошибка 4fecb0c6): домен такой
  // записи больше не создаёт, фикстура кладёт её прямой вставкой.
  if (args.owner_type === 'link' && args.kind === 'chronological') {
    return seedLegacyLinkChronology(
      ndb,
      [{ owner_type: 'link', owner_id: args.owner_id }],
      {
        body_md: args.body_md,
        ...(args.valid_from === undefined ? {} : { valid_from: args.valid_from }),
      },
      ctx.adminId,
    );
  }
  const comment = createComment(
    ndb,
    args.owner_type,
    args.owner_id,
    {
      kind: args.kind,
      body_md: args.body_md,
      ...(args.valid_from ? { valid_from: args.valid_from } : {}),
    },
    ctx.adminId,
  );
  return comment.id;
}
