/**
 * Cycle-safe graph traversal helpers (task C11,
 * docs/11-settings-and-state.md §5).
 *
 * The ETN graph is an arbitrary directed graph — cycles (A→B→C→A) are legal
 * data, so every traversal must be bounded. Two mechanisms coexist:
 *
 *   * SQL path: recursive CTE with `UNION` row deduplication — at most one
 *     row per `(id, depth)`, so the working set is bounded by
 *     `|thoughts| × max_depth`. Used by the search service for
 *     `in_subtree_of` and the chronicle service for the subtree filter (a
 *     `path`-string guard was rejected: it enumerates simple paths, which
 *     is exponential on cyclic graphs and froze the synchronous SQLite
 *     loop — see `search-service.ts`);
 *   * application level: BFS with a `Set<string>` visited-set — this module,
 *     used for subgraph extraction and path finding where per-node post-
 *     processing (filters, truncation) is needed in TypeScript.
 *
 * All traversals honour `maxDepth` (default `TRAVERSAL_DEFAULTS.MAX_DEPTH`) and
 * `maxNodes` (default `MCP_DEFAULTS.MAX_NODES_PER_SUBGRAPH`) and return a
 * `truncated` flag instead of walking forever (docs/11-settings-and-state.md
 * §5.3).
 */

import {
  HIERARCHY_SUBTREE_MAX_NODES,
  MCP_DEFAULTS,
  TRAVERSAL_DEFAULTS,
  type FilterAstLeaf,
  type FilterAstLinkTypes,
  type LinkTypeFilterInput,
  type SubgraphEdge,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { expandTypeIdsToSubtree, linkTypeFilterClause } from './type-hierarchy.js';

/** Which edge direction BFS steps through. */
export type TraverseDirection = 'parents' | 'children' | 'siblings' | 'both';

/** Common bounds for all traversal helpers. */
export interface TraversalBounds {
  /** Maximum edge distance from the seeds. Default `TRAVERSAL_DEFAULTS.MAX_DEPTH`. */
  maxDepth?: number;
  /** Maximum number of nodes to collect. Default `MCP_DEFAULTS.MAX_NODES_PER_SUBGRAPH`. */
  maxNodes?: number;
  /**
   * Whether INACTIVE (`active=0`) LINKS are walked (and, for `subgraph`,
   * returned as edges). Default `false`.
   *
   * Фильтрация узлов по `thoughts.active` — отдельный флаг
   * {@link hideInactiveThoughts}: исторические потребители (`etnx-format`,
   * `thought-subtree-copy-service`) экспортируют/копируют и неактуальные
   * мысли, поэтому смена поведения по умолчанию недопустима (задача
   * 112c311e, аудит 12.12.2026).
   */
  showInactive?: boolean;
  /**
   * Hide INACTIVE (`active=0`) thoughts among the WALKED neighbours (seeds are
   * always kept — direct access, as `etn.thoughts.get`). Default `false` —
   * прежнее поведение экспорта/копирования; MCP `etn.thoughts.neighbors`
   * включает фильтр, когда `show_inactive` не задан (аудит 12.12.2026).
   */
  hideInactiveThoughts?: boolean;
  /**
   * Traversal link-type filter (задача c965ad03, 0.8.1): restrict the edges
   * the walk steps through — typed ids expand to their `link_types` subtrees,
   * untyped (structural) links join only with `include_structural: true`.
   * Absent — every edge walks, the historical behaviour. For `siblings` both
   * edges of the path (focus↔parent and parent↔sibling) must pass the filter.
   */
  linkFilter?: LinkTypeFilterInput;
}

/** Result of a bounded traversal. */
export interface TraversalResult {
  /** Collected thought ids in breadth-first order (seeds first). */
  ids: string[];
  /** True when the walk stopped early on a bound. */
  truncated: boolean;
  /** Why truncation happened, for API `meta` payloads. */
  reason?: 'max_depth' | 'max_nodes';
}

/**
 * Collect a thought's neighbours along `direction` in breadth-first order,
 * bounded by `maxDepth`/`maxNodes`. Each node is visited once — diamonds
 * (two paths into one node) are fine, cycles terminate naturally.
 *
 * `direction: 'siblings'` walks the «common source» relation: a sibling is a
 * target of another link leaving one of the node's sources (the same rule as
 * the depth-1 `getNeighbors` siblings zone). One BFS step = one sibling hop.
 *
 * Seeds are always part of the result: they are addressed directly (like
 * `etn.thoughts.get`) even when inactive. При `hideInactiveThoughts` неактивные
 * СОСЕДИ отсекаются до постановки в очередь — узел не попадает в `ids` и его
 * рёбра не продлевают обход (аудит 12.12.2026).
 */
export function traverse(
  ndb: NetworkDb,
  seedIds: string[],
  direction: TraverseDirection,
  bounds: TraversalBounds = {},
): TraversalResult {
  const maxDepth = bounds.maxDepth ?? TRAVERSAL_DEFAULTS.MAX_DEPTH;
  const maxNodes = bounds.maxNodes ?? MCP_DEFAULTS.MAX_NODES_PER_SUBGRAPH;
  const showInactive = bounds.showInactive === true ? 1 : 0;
  // Задача c965ad03: ограничение рёбер обхода по типам связей. Условие
  // дописывается в WHERE каждого соседнего запроса; без фильтра — прежний
  // обход по всем рёбрам. Для `siblings` фильтруются ОБА ребра пути
  // (фокус↔родитель `lf` и родитель↔сиблинг `s`) — как в depth-1 зоне.
  const edgeFilter = (alias: string): { sql: string; params: unknown[] } => {
    const clause = linkTypeFilterClause(ndb, bounds.linkFilter, alias);
    return clause === null ? { sql: '', params: [] } : { sql: ` AND ${clause.sql}`, params: clause.params };
  };
  const lEdge = edgeFilter('l');
  const lfEdge = edgeFilter('lf');
  const sEdge = edgeFilter('s');

  const baseSql =
    direction === 'parents'
      ? `SELECT l.source_id AS nid FROM links_v l WHERE l.target_id = ? AND (l.active = 1 OR ?)${lEdge.sql}`
      : direction === 'children'
        ? `SELECT l.target_id AS nid FROM links_v l WHERE l.source_id = ? AND (l.active = 1 OR ?)${lEdge.sql}`
        : direction === 'siblings'
          ? `SELECT DISTINCT s.target_id AS nid
               FROM links_v lf
               JOIN links_v s ON s.source_id = lf.source_id
              WHERE lf.target_id = ? AND s.target_id <> ?
                AND (lf.active = 1 OR ?)${lfEdge.sql}
                AND (s.active = 1 OR ?)${sEdge.sql}`
          : `SELECT CASE WHEN l.source_id = ? THEN l.target_id ELSE l.source_id END AS nid
               FROM links_v l WHERE (l.source_id = ? OR l.target_id = ?) AND (l.active = 1 OR ?)${lEdge.sql}`;

  // Неактивные мысли-соседи отсекаются подзапросом по `thoughts_v` (слой
  // учитывается той же вьюхой, что и выборки мыслей). Seeds сюда не попадают:
  // они адресованы напрямую и остаются в выдаче.
  const neighborSql =
    bounds.hideInactiveThoughts === true
      ? `SELECT q.nid AS nid FROM (${baseSql}) q
          WHERE EXISTS (SELECT 1 FROM thoughts_v tn WHERE tn.id = q.nid AND tn.active = 1)`
      : baseSql;
  const neighborOf = ndb.prepare(neighborSql);

  const visited = new Set<string>();
  const queue: Array<{ id: string; depth: number }> = seedIds.map((id) => ({ id, depth: 0 }));
  const order: string[] = [];
  let truncated = false;
  let reason: TraversalResult['reason'];

  while (queue.length > 0) {
    const { id, depth } = queue.shift() as { id: string; depth: number };
    if (visited.has(id)) continue;

    if (order.length >= maxNodes) {
      truncated = true;
      reason = 'max_nodes';
      break;
    }
    visited.add(id);
    order.push(id);

    if (depth >= maxDepth) continue;

    const rows = (
      direction === 'both'
        ? neighborOf.all(id, id, id, showInactive, ...lEdge.params)
        : direction === 'siblings'
          ? neighborOf.all(id, id, showInactive, ...lfEdge.params, showInactive, ...sEdge.params)
          : neighborOf.all(id, showInactive, ...lEdge.params)
    ) as Array<{ nid: string }>;
    for (const { nid } of rows) {
      if (!visited.has(nid)) {
        queue.push({ id: nid, depth: depth + 1 });
      }
    }
  }

  return { ids: order, truncated, reason };
}

/**
 * Фильтр рёбер иерархического обхода «в иерархии» (требование ad129d4c, ADR
 * 421dc47d п.9): `type_ids` — типы связей ПОСЛЕ раскрытия с подтипами;
 * `include_untyped` — идут ли нетипизированные (структурные) рёбра. `null` —
 * все живые рёбра, включая структурные (режим `all_links`, набор `{ all: true }`).
 */
export interface HierarchyEdgeFilter {
  type_ids: readonly string[];
  include_untyped: boolean;
}

/** Форма набора «все живые рёбра» (`{ all: true }`). */
function isAllLinkTypes(spec: FilterAstLinkTypes): spec is { all: true } {
  return (spec as { all?: unknown }).all === true;
}

/**
 * Развернуть режим листа «в иерархии» в фильтр рёбер (требование ad129d4c,
 * ADR 421dc47d п.3/п.4/п.9). Единая точка перевода `mode`/`link_types` в
 * исполнимый фильтр — для всех потребителей (отбор мыслей, поиск, «Цели»
 * хроники, «Владельцы» вложений), чтобы второго словаря не было.
 *
 *   * `structural` (и отсутствие `mode`) → только нетипизированные рёбра;
 *   * `all_links` → `null` (любое живое ребро);
 *   * `link_types` → набор из `link_types`: типы раскрываются с подтипами
 *     здесь, на исполнении (новый подтип подхватывается без пересохранения).
 *
 * Направление обхода от этого не зависит: источник ребра — родитель, цель —
 * потомок (как в `all_links`).
 */
export function resolveHierarchyEdgeFilter(
  ndb: NetworkDb,
  leaf: FilterAstLeaf,
): HierarchyEdgeFilter | null {
  const mode = leaf.mode ?? 'structural';
  if (mode === 'all_links') return null;
  if (mode === 'link_types') {
    const spec = leaf.link_types;
    // Форму гарантирует parseFilterAst; страховка `type_ids ?? []` держит
    // прямой вызов исполнения с ненормализованным AST (замечание 60021b4f:
    // `{include_untyped:true}` без `type_ids` падал в expandTypeIdsToSubtree).
    if (spec === undefined || isAllLinkTypes(spec)) return null;
    return {
      type_ids: expandTypeIdsToSubtree(ndb, 'link_types', spec.type_ids ?? []),
      include_untyped: spec.include_untyped,
    };
  }
  return { type_ids: [], include_untyped: true };
}

/**
 * Нормализованный ключ набора типов связей для кэша поддеревьев (ADR 421dc47d
 * п.9): `mode` + `type_ids` + `include_untyped` + `all`. Без него два листа с
 * одними корнями и разными наборами делили бы чужое поддерево — тихо неверный
 * отбор. `type_ids` сортируются и дедуплицируются: порядок выбора в редакторе
 * не создаёт разных ключей.
 */
export function hierarchyEdgeFilterKey(leaf: FilterAstLeaf): string {
  const mode = leaf.mode ?? 'structural';
  if (mode !== 'link_types') return mode;
  const spec = leaf.link_types;
  if (spec === undefined) return `${mode}|missing`;
  if (isAllLinkTypes(spec)) return `${mode}|all`;
  const ids = [...new Set(spec.type_ids)].sort();
  return `${mode}|${ids.join(',')}|${spec.include_untyped ? 'untyped' : 'typed_only'}`;
}

/**
 * SQL-предикат фильтра рёбер над `links_v <alias>` (без ведущего `AND`):
 * `1=1` — все рёбра; `0` — ни одного (набор опустел после раскрытия);
 * иначе `(type_id IN (…) [OR type_id IS NULL])`.
 */
export function hierarchyEdgeFilterClause(
  filter: HierarchyEdgeFilter | null,
  alias: string,
): { sql: string; params: unknown[] } {
  if (filter === null) return { sql: '1=1', params: [] };
  const parts: string[] = [];
  const params: unknown[] = [];
  if (filter.type_ids.length > 0) {
    parts.push(`${alias}.type_id IN (${filter.type_ids.map(() => '?').join(',')})`);
    params.push(...filter.type_ids);
  }
  if (filter.include_untyped) parts.push(`${alias}.type_id IS NULL`);
  if (parts.length === 0) return { sql: '0', params: [] };
  return { sql: `(${parts.join(' OR ')})`, params };
}

/** Результат обхода поддерева «в иерархии». */
export interface HierarchySubtreeResult {
  /** Собранные id, начиная с корней (узлы дедуплицированы, до `maxDepth`). */
  ids: string[];
  /** Обход остановлен бюджетом (узлы/время) — вызывающий обязан дать ошибку, не усекать молча. */
  truncated: boolean;
  /** Причина остановки — для пояснения в ошибке исполнения. */
  reason?: 'max_nodes' | 'timeout';
}

/**
 * Обход поддерева ВНИЗ от `rootIds` одним запросом на шаг по целевому индексу
 * связей (ADR 588be3f3) — обход от корней, а не пофайловый отбор «кто мой
 * родитель» (запрет ADR; грабли «Отбор по родителю выполняется слишком долго»,
 * ошибка 6d78ccab).
 *
 * Гарантии: visited-set (цикл графа не зацикливает обход), глубина ≤
 * `maxDepth` (по умолчанию 20), рёбра — живые (`active = 1`), не помеченные на
 * удаление и прошедшие фильтр рёбер {@link HierarchyEdgeFilter} (требование
 * ad129d4c, ADR 421dc47d п.9: вместо бинарного режима — набор типов связей с
 * подтипами и флаг нетипизированных; `null` — все рёбра). Ресурсные
 * предохранители: число узлов и время; при исчерпании возвращается
 * `truncated: true` (вызывающий даёт явную ошибку — ADR 58b501d8 запрещает молча
 * усекать отбор).
 */
export function collectHierarchySubtree(
  ndb: NetworkDb,
  rootIds: readonly string[],
  edgeFilter: HierarchyEdgeFilter | null,
  bounds: { maxDepth?: number; maxNodes?: number; timeoutMs?: number } = {},
): HierarchySubtreeResult {
  const maxDepth = bounds.maxDepth ?? TRAVERSAL_DEFAULTS.MAX_DEPTH;
  const maxNodes = bounds.maxNodes ?? HIERARCHY_SUBTREE_MAX_NODES;
  const timeoutMs = bounds.timeoutMs ?? TRAVERSAL_DEFAULTS.QUERY_TIMEOUT_MS;
  const startedAt = Date.now();
  // Фильтр рёбер: структурный режим — только нетипизированные, `all_links` —
  // любые живые, `link_types` — набор выбранных типов (с подтипами) плюс, при
  // `include_untyped`, нетипизированные.
  const edge = hierarchyEdgeFilterClause(edgeFilter, 'l');
  const childrenOf = ndb.prepare(
    `SELECT l.target_id AS nid FROM links_v l
      WHERE l.source_id = ? AND l.active = 1 AND l.marked_for_deletion = 0 AND ${edge.sql}`,
  );

  const visited = new Set<string>();
  const ids: string[] = [];
  const queue: Array<{ id: string; depth: number }> = rootIds.map((id) => ({ id, depth: 0 }));
  let truncated = false;
  let reason: HierarchySubtreeResult['reason'];

  while (queue.length > 0) {
    const { id, depth } = queue.shift() as { id: string; depth: number };
    if (visited.has(id)) continue;
    if (ids.length >= maxNodes) {
      truncated = true;
      reason = 'max_nodes';
      break;
    }
    if (Date.now() - startedAt > timeoutMs) {
      truncated = true;
      reason = 'timeout';
      break;
    }
    visited.add(id);
    ids.push(id);
    if (depth >= maxDepth) continue;
    const rows = childrenOf.all(id, ...edge.params) as Array<{ nid: string }>;
    for (const { nid } of rows) {
      if (!visited.has(nid)) queue.push({ id: nid, depth: depth + 1 });
    }
  }
  return { ids, truncated, reason };
}

/**
 * Машиночитаемые `details` ошибки превышения бюджета обхода «в иерархии»
 * (ошибка d7334ead): единый контракт всех исполнителей (`query-service`,
 * `chronicle-service`, `attachment-service`) и клиента.
 *
 *   * `reason: 'hierarchy_budget'` — признак класса отказа;
 *   * `cause` — исчерпанный ресурс: `'max_nodes'` (лимит узлов) или
 *     `'timeout'` (время обхода);
 *   * `collected` — сколько узлов успели собрать до остановки;
 *   * `limit` — исчерпанный предел: для `max_nodes` —
 *     {@link HIERARCHY_SUBTREE_MAX_NODES} узлов, для `timeout` —
 *     {@link TRAVERSAL_DEFAULTS.QUERY_TIMEOUT_MS} миллисекунд.
 *
 * Клиент строит по этим полям дружелюбный текст с числами и не разбирает
 * английский `message` (ADR daab6ac4).
 */
export function hierarchyBudgetDetails(
  res: HierarchySubtreeResult,
  field: string,
): {
  field: string;
  reason: 'hierarchy_budget';
  cause: 'max_nodes' | 'timeout';
  collected: number;
  limit: number;
} {
  const cause = res.reason === 'timeout' ? 'timeout' : 'max_nodes';
  return {
    field,
    reason: 'hierarchy_budget',
    cause,
    collected: res.ids.length,
    limit: cause === 'timeout' ? TRAVERSAL_DEFAULTS.QUERY_TIMEOUT_MS : HIERARCHY_SUBTREE_MAX_NODES,
  };
}

/**
 * Extract a radius-bounded subgraph around `seedIds` as `{nodes, edges}`.
 * Nodes are thoughts reachable within `radius` edges (both directions by
 * default — the MCP subgraph semantics, 05-mcp-server.md §4.1); edges are the
 * links between collected nodes.
 *
 * `showInactive` is applied symmetrically (аудит 12.12.2026): the walk steps
 * through inactive links AND the edges query returns them, so an inactive edge
 * between two collected nodes is never lost. Activity of THOUGHTS is filtered
 * only for WALKED neighbours by `hideInactiveThoughts` (such a node is neither
 * returned nor traversed); seeds are always kept — direct access, as
 * `etn.thoughts.get`. The MCP subgraph, which must hide inactive nodes
 * including seeds, filters seeds by activity at its own layer before the walk
 * (требование N15b, задача 112c311e).
 */
export function subgraph(
  ndb: NetworkDb,
  seedIds: string[],
  radius: number,
  bounds: TraversalBounds = {},
): {
  nodes: string[];
  edges: SubgraphEdge[];
  truncated: boolean;
} {
  const { ids, truncated } = traverse(ndb, seedIds, 'both', {
    maxDepth: radius,
    maxNodes: bounds.maxNodes,
    showInactive: bounds.showInactive,
    hideInactiveThoughts: bounds.hideInactiveThoughts,
    linkFilter: bounds.linkFilter,
  });

  if (ids.length === 0) {
    return { nodes: [], edges: [], truncated };
  }

  // Задача c965ad03: с фильтром обхода рёбра других типов не попадают в
  // выдачу — обход их "не видит", и линия между узлами подграфа не должна
  // появляться из ниоткуда.
  const typeClause = linkTypeFilterClause(ndb, bounds.linkFilter, 'l');
  const typeSql = typeClause === null ? '' : ` AND ${typeClause.sql}`;
  const typeParams = typeClause === null ? [] : typeClause.params;

  const placeholders = ids.map(() => '?').join(',');
  // `l.marked_for_deletion` (ошибка 355319d4): ребро, помеченное на удаление,
  // остаётся в подграфе (помеченную сущность не прячем), но ответ несёт
  // признак корзины — `link_marked_for_deletion`, единый для всех DTO с рёбрами.
  //
  // `showInactive` (аудит 12.12.2026): запрос рёбер обязан видеть те же рёбра,
  // по которым прошёл обход. Раньше здесь жёстко стояло `l.active = 1` — при
  // `showInactive: true` узел неактивного ребра попадал в `nodes`, а ребро
  // молча исчезало из `edges`.
  const showInactive = bounds.showInactive === true ? 1 : 0;
  const edges = ndb
    .prepare(
      `SELECT l.id, l.source_id, l.target_id, l.type_id,
              l.marked_for_deletion AS link_marked_for_deletion
         FROM links_v l
        WHERE (l.active = 1 OR ?)
          AND l.source_id IN (${placeholders})
          AND l.target_id IN (${placeholders})${typeSql}`,
    )
    .all(showInactive, ...ids, ...ids, ...typeParams) as Array<{
    id: string;
    source_id: string;
    target_id: string;
    type_id: string | null;
    link_marked_for_deletion: number;
  }>;

  return {
    nodes: ids,
    edges: edges.map((row) => ({
      id: row.id,
      source_id: row.source_id,
      target_id: row.target_id,
      type_id: row.type_id,
      link_marked_for_deletion: row.link_marked_for_deletion === 1,
    })),
    truncated,
  };
}

/**
 * Shortest path from `fromId` to `toId` through directed parent/child edges
 * (direction-agnostic step: each hop may go source→target or target→source),
 * bounded by `maxDepth`. Returns the id sequence (inclusive) or `null` when no
 * path exists within the bound.
 */
export function findPath(
  ndb: NetworkDb,
  fromId: string,
  toId: string,
  maxDepth: number = TRAVERSAL_DEFAULTS.MAX_DEPTH,
  linkFilter?: LinkTypeFilterInput,
): string[] | null {
  if (fromId === toId) return [fromId];

  // Задача c965ad03: путь ищется только по рёбрам, прошедшим фильтр типов.
  const typeClause = linkTypeFilterClause(ndb, linkFilter, 'l');
  const typeSql = typeClause === null ? '' : ` AND ${typeClause.sql}`;
  const typeParams = typeClause === null ? [] : typeClause.params;

  const visited = new Set<string>([fromId]);
  const queue: Array<{ id: string; path: string[] }> = [{ id: fromId, path: [fromId] }];

  const neighborsOf = ndb.prepare(
    `SELECT CASE WHEN l.source_id = ? THEN l.target_id ELSE l.source_id END AS nid
       FROM links_v l WHERE (l.source_id = ? OR l.target_id = ?) AND l.active = 1${typeSql}`,
  );

  while (queue.length > 0) {
    const { id, path } = queue.shift() as { id: string; path: string[] };
    if (path.length - 1 >= maxDepth) continue;

    const neighbors = neighborsOf.all(id, id, id, ...typeParams) as Array<{ nid: string }>;

    for (const { nid } of neighbors) {
      if (visited.has(nid)) continue;
      if (nid === toId) return [...path, nid];
      visited.add(nid);
      queue.push({ id: nid, path: [...path, nid] });
    }
  }
  return null;
}
