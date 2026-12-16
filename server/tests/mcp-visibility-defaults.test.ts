/**
 * Умолчания видимости при чтении через MCP (0.17.2, задача 112c311e,
 * требования 4f31a33c / 36c50dab / b0b73988 / 3bf1920d; сценарий 4360dce0).
 *
 * Тест закрепляет контракт умолчаний — «следующая правка чтений не изменит
 * их молча»:
 *   * `etn.thoughts.query` — `active: "true"` и `trashed: "false"` по умолчанию;
 *   * `etn.thoughts.search` — `show_inactive: false`, корзина выключена;
 *   * `etn.thoughts.search` — паритет односетевого и веерного путей по
 *     `show_inactive` (ошибка c81c89f9): флаг одинаково доезжает до домена во
 *     всех группах (`names`/`texts`/`links`/`chronology`/`all`);
 *   * `etn.thoughts.neighbors` — неактуальные соседи и рёбра скрыты и не входят
 *     в `total` (и на `depth: 1`, и в BFS), `show_inactive: true` показывает;
 *   * `etn.thoughts.subgraph` — N15b: неактивные узлы не возвращаются, ВКЛЮЧАЯ
 *     seed; обход не проходит сквозь неактивный узел (активный потомок моста
 *     не появляется); рёбра, инцидентные скрытому узлу, отсекаются;
 *     `recordReads` не засчитывает скрытые узлы;
 *   * корзина в графовых чтениях видна с признаками `marked_for_deletion` /
 *     `link_marked_for_deletion`;
 *   * `etn.thoughts.get` по id отдаёт и неактуальную, и помеченную мысль;
 *   * запись свойства-связи на неактуальную цель допустима обоими путями
 *     (`etn.thoughts.write` и `etn.properties.add`), значение читается витриной
 *     `etn.thoughts.usage` при умолчаниях.
 *
 * Сквозной прогон через production-фабрику `createMcpServer` (как сценарий
 * на полигоне): проверяется реальная MCP-сессия, а не доменные функции.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  buildMcpContext,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
  type McpTestContext,
} from './mcp-helpers.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { createLink, updateLink } from '../src/domain/link-service.js';
import { updateThought } from '../src/domain/thought-service.js';

const skip = !nativeAvailable();

/** Мир теста: заголовок и id, созданные через `etn.thoughts.write`. */
interface World {
  ctx: McpTestContext;
  handle: Awaited<ReturnType<typeof connectMcpClient>>;
}

/** Создать мысль через MCP и вернуть id. */
async function thought(
  w: World,
  title: string,
  options: { active?: boolean; parentId?: string } = {},
): Promise<string> {
  const { id } = await createThoughtViaWrite(w.handle.client, w.ctx.networkId, {
    title,
    ...(options.active === undefined ? {} : { active: options.active }),
    ...(options.parentId === undefined
      ? {}
      : { link: { direction: 'parent' as const, target_thought_id: options.parentId } }),
  });
  return id;
}

/** Живое нетипизированное ребро `source → target` (домен, как фикстура). */
function link(w: World, sourceId: string, targetId: string): string {
  const ndb = openNetworkDb(w.ctx.dataDir, w.ctx.networkId);
  return createLink(ndb, { source_id: sourceId, target_id: targetId }, w.ctx.adminId).id;
}

/** Снять актуальность мысли (поле `active`, не корзина). */
function deactivate(w: World, thoughtId: string): void {
  updateThought(openNetworkDb(w.ctx.dataDir, w.ctx.networkId), thoughtId, { active: false }, undefined, w.ctx.adminId);
}

/** Пометить мысль на удаление (корзина). */
function trashThought(w: World, thoughtId: string): void {
  updateThought(
    openNetworkDb(w.ctx.dataDir, w.ctx.networkId),
    thoughtId,
    { marked_for_deletion: true },
    undefined,
    w.ctx.adminId,
  );
}

/** Выключить ребро (`active = 0`). */
function deactivateLink(w: World, linkId: string): void {
  updateLink(openNetworkDb(w.ctx.dataDir, w.ctx.networkId), linkId, { active: false }, undefined, w.ctx.adminId);
}

/** Пометить ребро на удаление (корзина). */
function trashLink(w: World, linkId: string): void {
  updateLink(
    openNetworkDb(w.ctx.dataDir, w.ctx.networkId),
    linkId,
    { marked_for_deletion: true },
    undefined,
    w.ctx.adminId,
  );
}

/** Запустить тест с чистым MCP-миром; мир закрывается в finally. */
async function withWorld(body: (w: World) => Promise<void>): Promise<void> {
  const ctx = await buildMcpContext();
  const handle = await connectMcpClient(ctx, ctx.adminKey);
  try {
    await body({ ctx, handle });
  } finally {
    await handle.close();
    await closeMcpContext(ctx);
  }
}

// ---------------------------------------------------------------------------
// 1. etn.thoughts.query — active/trashed по умолчанию
// ---------------------------------------------------------------------------

describe('etn.thoughts.query: умолчания active/trashed (112c311e)', { skip }, () => {
  it('без флагов — только живые; active/trashed "any" показывают историю, корзина не смешивается', async () => {
    await withWorld(async (w) => {
      const scene = await thought(w, 'Сцена отбора умолчаний');
      const live = await thought(w, 'Живая мысль сцены', { parentId: scene });
      const inactive = await thought(w, 'Неактуальная мысль сцены', {
        parentId: scene,
        active: false,
      });
      const trashed = await thought(w, 'Помеченная мысль сцены', { parentId: scene });
      trashThought(w, trashed);
      // Мысль вне сцены — доказательство того, что снятие умолчаний не
      // размывает сужение `in_subtree_of` (ошибка de30602c, задача 112c311e).
      const foreign = await thought(w, 'Мысль вне сцены отбора');

      const byDefault = toolJson<{ total: number; hits: Array<{ id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: w.ctx.networkId,
            in_subtree_of: scene,
            max_depth: 1,
            count: true,
          },
        }),
      );
      // Корень поддерева входит в выдачу (ошибка ad1551ea) — сцена и живая
      // мысль; неактуальной и помеченной нет.
      assert.deepEqual(
        byDefault.hits.map((h) => h.id).sort(),
        [scene, live].sort(),
        'по умолчанию: ни неактуальной, ни помеченной',
      );
      assert.equal(byDefault.total, 2, 'неактуальная и помеченная не входят в счётчик');

      // `active: "false"` — только неактуальные (корзина по-прежнему выключена).
      const onlyInactive = toolJson<{ hits: Array<{ id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: w.ctx.networkId,
            in_subtree_of: scene,
            max_depth: 1,
            active: 'false',
            count: true,
          },
        }),
      );
      assert.deepEqual(onlyInactive.hits.map((h) => h.id), [inactive]);

      // Оба умолчания снимаются явно — история сцены возвращается. Набор
      // критериев при этом пуст, но сужение `in_subtree_of` остаётся:
      // чужая мысль в выдачу не попадает (ошибка de30602c — до правки
      // движок в режиме пустого фильтра отдавал всю сеть).
      const any = toolJson<{ total: number; hits: Array<{ id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: w.ctx.networkId,
            in_subtree_of: scene,
            max_depth: 1,
            active: 'any',
            trashed: 'any',
            count: true,
          },
        }),
      );
      assert.deepEqual(
        any.hits.map((h) => h.id).sort(),
        [scene, live, inactive, trashed].sort(),
        'active/trashed "any" возвращает всю историю сцены и только её',
      );
      assert.equal(any.total, 4, 'счётчик — по поддереву, без мыслей вне сцены');
      assert.equal(any.hits.some((h) => h.id === foreign), false, 'сужение поддерева не теряется');
    });
  });
});

// ---------------------------------------------------------------------------
// 2. etn.thoughts.search — show_inactive и корзина по умолчанию
// ---------------------------------------------------------------------------

describe('etn.thoughts.search: show_inactive и корзина по умолчанию (112c311e)', { skip }, () => {
  it('неактуальная и помеченная не находятся без явного флага; show_inactive/ast trashed включают', async () => {
    await withWorld(async (w) => {
      // Латиница в маркерах — поиск по названиям нормализует регистр ASCII
      // предсказуемо; на смысл умолчаний это не влияет.
      const inactive = await thought(w, 'zqxinactive marker', { active: false });
      const trashed = await thought(w, 'zqxbasket marker');
      trashThought(w, trashed);

      const hidden = toolJson<{ by_names: Array<{ thought_id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: { network_id: w.ctx.networkId, query: 'marker', scope: 'names' },
        }),
      );
      const hiddenIds = hidden.by_names.map((h) => h.thought_id);
      assert.equal(hiddenIds.includes(inactive), false, 'неактуальная скрыта по умолчанию');
      assert.equal(hiddenIds.includes(trashed), false, 'корзина выключена по умолчанию');

      const withInactive = toolJson<{ by_names: Array<{ thought_id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: w.ctx.networkId,
            query: 'zqxinactive',
            scope: 'names',
            show_inactive: true,
          },
        }),
      );
      assert.deepEqual(withInactive.by_names.map((h) => h.thought_id), [inactive]);

      // Корзина — только явным отбором в `ast` профиля «мысли».
      const withTrash = toolJson<{ by_names: Array<{ thought_id: string }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: w.ctx.networkId,
            query: 'zqxbasket',
            scope: 'names',
            ast: {
              version: 1,
              filter: { entity: { kind: 'trashed' }, operator: 'eq', value: true },
            },
          },
        }),
      );
      assert.deepEqual(withTrash.by_names.map((h) => h.thought_id), [trashed]);
    });
  });
});

// ---------------------------------------------------------------------------
// 2b. etn.thoughts.search — паритет путей по show_inactive (ошибка c81c89f9)
// ---------------------------------------------------------------------------

/** Id хитов одного вызова `etn.thoughts.search` по группам (сортированы). */
interface SearchGroups {
  names: string[];
  texts: string[];
  links: string[];
  chrono: string[];
}

/** Адрес поиска: одиночная сеть либо веер с ней же. */
type SearchTarget = { network_id: string } | { network_ids: string[] };

/** Один вызов поиска; возвращает id хитов по группам. */
async function searchGroups(
  w: World,
  target: SearchTarget,
  query: string,
  scope: 'names' | 'texts' | 'links' | 'chronology' | 'all',
  showInactive?: boolean,
): Promise<SearchGroups> {
  const result = toolJson<{
    by_names: Array<{ thought_id: string }>;
    by_texts: Array<{ thought_id: string }>;
    by_links: Array<{ link_id: string }>;
    by_chrono: Array<{ owner: 'thought' | 'link'; owner_id: string }>;
  }>(
    await w.handle.client.callTool({
      name: 'etn.thoughts.search',
      arguments: {
        ...target,
        query,
        scope,
        ...(showInactive === undefined ? {} : { show_inactive: showInactive }),
      },
    }),
  );
  return {
    names: result.by_names.map((h) => h.thought_id).sort(),
    texts: result.by_texts.map((h) => h.thought_id).sort(),
    links: result.by_links.map((h) => h.link_id).sort(),
    chrono: result.by_chrono.map((h) => h.owner_id).sort(),
  };
}

/** Постоянный комментарий ребра через `etn.ops links.comment`. */
async function linkComment(w: World, linkId: string, body: string): Promise<void> {
  const res = await w.handle.client.callTool({
    name: 'etn.ops',
    arguments: {
      action: 'links.comment',
      params: { network_id: w.ctx.networkId, link_id: linkId, body_md: body },
    },
  });
  assert.equal(res.isError, undefined, toolText(res));
}

describe('etn.thoughts.search: паритет single/fan-out по show_inactive (c81c89f9)', { skip }, () => {
  it('оба пути одинаково прячут неактуальные и находят их с флагом во всех scope', async () => {
    await withWorld(async (w) => {
      // Маркер — отдельное слово в названии, постоянном комментарии, дневниковой
      // записи и комментарии ребра; латиница — предсказуемая нормализация.
      const marker = 'zqxparity';
      const live = await thought(w, `${marker} live title`);
      const dead = await thought(w, `${marker} dead title`);
      await callWrite(w.handle.client, w.ctx.networkId, [
        { thought_id: live, comment: { body_md: `${marker} live permanent text` } },
        { thought_id: dead, comment: { body_md: `${marker} dead permanent text` } },
      ]);
      await callWrite(w.handle.client, w.ctx.networkId, [
        {
          thought_id: live,
          chronicle: [{ title: `${marker} live chrono`, body_md: `${marker} live chrono` }],
        },
        {
          thought_id: dead,
          chronicle: [{ title: `${marker} dead chrono`, body_md: `${marker} dead chrono` }],
        },
      ]);
      const endpointA = await thought(w, 'Пара концов ребра А');
      const endpointB = await thought(w, 'Пара концов ребра Б');
      const liveLink = link(w, endpointA, endpointB);
      const deadLink = link(w, endpointB, endpointA);
      await linkComment(w, liveLink, `${marker} live link comment`);
      await linkComment(w, deadLink, `${marker} dead link comment`);
      // Неактуальность — после создания комментариев: проверяется чтение, а не
      // запрет записи в неактуальную мысль/ребро.
      deactivate(w, dead);
      deactivateLink(w, deadLink);

      const single: SearchTarget = { network_id: w.ctx.networkId };
      const fanout: SearchTarget = { network_ids: [w.ctx.networkId] };

      // Веер и одиночная сеть отвечают одинаково — и по умолчанию, и с флагом.
      for (const scope of ['names', 'texts', 'links', 'chronology', 'all'] as const) {
        assert.deepEqual(
          await searchGroups(w, single, marker, scope),
          await searchGroups(w, fanout, marker, scope),
          `${scope}: умолчание show_inactive=false — пути не расходятся`,
        );
        assert.deepEqual(
          await searchGroups(w, single, marker, scope, true),
          await searchGroups(w, fanout, marker, scope, true),
          `${scope}: show_inactive=true — пути не расходятся`,
        );
      }

      // Смысл флага по каждой группе: без флага неактуальная скрыта, с флагом —
      // находится тем же путём, что и веером. `scope` заполняет только свою
      // группу, `all` — все четыре.
      const hidden: SearchGroups = {
        names: [live],
        texts: [live],
        links: [liveLink],
        chrono: [live],
      };
      const shown: SearchGroups = {
        names: [dead, live].sort(),
        texts: [dead, live].sort(),
        links: [deadLink, liveLink].sort(),
        chrono: [dead, live].sort(),
      };
      const onlyGroup = (scope: string, ids: SearchGroups): SearchGroups => {
        if (scope === 'all') return ids;
        const key = scope === 'chronology' ? 'chrono' : scope;
        return {
          names: key === 'names' ? ids.names : [],
          texts: key === 'texts' ? ids.texts : [],
          links: key === 'links' ? ids.links : [],
          chrono: key === 'chrono' ? ids.chrono : [],
        };
      };
      for (const scope of ['names', 'texts', 'links', 'chronology', 'all'] as const) {
        assert.deepEqual(
          await searchGroups(w, single, marker, scope),
          onlyGroup(scope, hidden),
          `${scope}: одиночная сеть без флага скрывает неактуальную`,
        );
        assert.deepEqual(
          await searchGroups(w, single, marker, scope, true),
          onlyGroup(scope, shown),
          `${scope}: односетевой show_inactive=true находит неактуальную`,
        );
        assert.deepEqual(
          await searchGroups(w, fanout, marker, scope, true),
          onlyGroup(scope, shown),
          `${scope}: веерный show_inactive=true находит неактуальную (поведение не изменилось)`,
        );
      }
    });
  });
});

// ---------------------------------------------------------------------------
// 3. etn.thoughts.neighbors — неактуальные соседи/рёбра и total
// ---------------------------------------------------------------------------

describe('etn.thoughts.neighbors: неактуальные скрыты, корзина видна с признаками (112c311e)', { skip }, () => {
  it('depth 1: неактивные соседи и рёбра скрыты и вне total; помеченное видно с флагами', async () => {
    await withWorld(async (w) => {
      const center = await thought(w, 'Центр соседей умолчаний');
      const live = await thought(w, 'Живой сосед умолчаний');
      const inactive = await thought(w, 'Неактуальный сосед умолчаний');
      const inactiveEdge = await thought(w, 'Сосед неактивного ребра');
      const trashedNeighbor = await thought(w, 'Сосед в корзине');
      const trashedEdgeNeighbor = await thought(w, 'Сосед ребра в корзине');

      link(w, center, live);
      link(w, center, inactive);
      deactivate(w, inactive);
      const deadLink = link(w, center, inactiveEdge);
      deactivateLink(w, deadLink);
      link(w, center, trashedNeighbor);
      trashThought(w, trashedNeighbor);
      const basketLink = link(w, center, trashedEdgeNeighbor);
      trashLink(w, basketLink);

      const byDefault = toolJson<{
        total: number;
        truncated: boolean;
        neighbors: Array<{
          id: string;
          active: boolean;
          link_marked_for_deletion: boolean;
        }>;
      }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: { network_id: w.ctx.networkId, thought_id: center, dir: 'children' },
        }),
      );
      assert.equal(byDefault.total, 3, 'total считает только видимых соседей');
      assert.equal(byDefault.truncated, false);
      const ids = byDefault.neighbors.map((n) => n.id);
      assert.equal(ids.includes(inactive), false, 'неактуальный сосед скрыт');
      assert.equal(ids.includes(inactiveEdge), false, 'сосед неактивного ребра скрыт');
      assert.ok(ids.includes(live));

      // Помеченная мысль-сосед видна (графовое чтение не прячет корзину;
      // спека записи соседа несёт признак РЕБРА — `link_marked_for_deletion`).
      assert.ok(ids.includes(trashedNeighbor), 'помеченная мысль-сосед видна');
      const trashedEdgeRow = byDefault.neighbors.find((n) => n.id === trashedEdgeNeighbor);
      assert.ok(trashedEdgeRow, 'сосед ребра корзины виден');
      assert.equal(trashedEdgeRow!.link_marked_for_deletion, true, 'признак корзины у ребра');

      const shown = toolJson<{
        total: number;
        neighbors: Array<{ id: string; active: boolean }>;
      }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: {
            network_id: w.ctx.networkId,
            thought_id: center,
            dir: 'children',
            show_inactive: true,
          },
        }),
      );
      assert.equal(shown.total, 5, 'show_inactive снимает умолчание (рёбра и мысли)');
      const shownInactive = shown.neighbors.find((n) => n.id === inactive);
      assert.equal(shownInactive?.active, false, 'неактуальный сосед приходит с honest active');
    });
  });

  it('BFS depth 2: неактуальный внук скрыт и не входит в total/ids; show_inactive показывает', async () => {
    await withWorld(async (w) => {
      const center = await thought(w, 'Центр BFS умолчаний');
      const mid = await thought(w, 'Промежуточный сосед');
      const grand = await thought(w, 'Неактуальный внук');
      link(w, center, mid);
      link(w, mid, grand);
      deactivate(w, grand);

      const hidden = toolJson<{ ids: string[]; thoughts: Array<{ id: string; active: boolean }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: {
            network_id: w.ctx.networkId,
            thought_id: center,
            dir: 'children',
            depth: 2,
          },
        }),
      );
      assert.deepEqual(hidden.ids, [center, mid], 'обход не заходит в неактуальный узел');
      assert.equal(hidden.thoughts.some((t) => t.id === grand), false);

      const shown = toolJson<{ ids: string[]; thoughts: Array<{ id: string; active: boolean }> }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.neighbors',
          arguments: {
            network_id: w.ctx.networkId,
            thought_id: center,
            dir: 'children',
            depth: 2,
            show_inactive: true,
          },
        }),
      );
      assert.ok(shown.ids.includes(grand), 'show_inactive: true возвращает внука');
      assert.equal(shown.thoughts.find((t) => t.id === grand)?.active, false);
    });
  });
});

// ---------------------------------------------------------------------------
// 4. etn.thoughts.subgraph — N15b: видимость узлов, включая seed
// ---------------------------------------------------------------------------

interface SubgraphJson {
  nodes: Array<{ id: string; active?: boolean; marked_for_deletion?: boolean }>;
  edges: Array<{
    id: string;
    source_id: string;
    target_id: string;
    link_marked_for_deletion?: boolean;
  }>;
  truncated?: boolean;
}

describe('etn.thoughts.subgraph: N15b — неактивные узлы (112c311e)', { skip }, () => {
  it('неактивный seed даёт nodes: [] (radius 0 и radius 1)', async () => {
    await withWorld(async (w) => {
      const seed = await thought(w, 'Неактуальный seed подграфа', { active: false });
      const child = await thought(w, 'Живой ребёнок неактивного seed');
      link(w, seed, child);

      for (const radius of [0, 1]) {
        const result = toolJson<SubgraphJson>(
          await w.handle.client.callTool({
            name: 'etn.thoughts.subgraph',
            arguments: {
              network_id: w.ctx.networkId,
              seed_ids: [seed],
              radius,
            },
          }),
        );
        assert.deepEqual(result.nodes, [], `radius ${radius}: неактивный seed не возвращается`);
        assert.deepEqual(result.edges, [], `radius ${radius}: рёбра скрытого seed отсечены`);
      }
    });
  });

  it('обязательный тест: активный seed → неактивный мост → активный потомок (потомок не появляется)', async () => {
    await withWorld(async (w) => {
      const seed = await thought(w, 'Активный seed моста');
      const bridge = await thought(w, 'Неактуальный мост');
      const behind = await thought(w, 'Активный потомок за мостом');
      link(w, seed, bridge);
      link(w, bridge, behind);
      deactivate(w, bridge);

      const result = toolJson<SubgraphJson>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: w.ctx.networkId,
            seed_ids: [seed],
            radius: 2,
          },
        }),
      );
      assert.deepEqual(
        result.nodes.map((n) => n.id),
        [seed],
        'компонента за неактивным узлом не связана с активным seed-ом по видимым узлам',
      );
      assert.equal(
        result.nodes.some((n) => n.id === bridge),
        false,
        'неактивный промежуточный узел не возвращается',
      );
      assert.equal(result.nodes.some((n) => n.id === behind), false, 'активный потомок моста не появляется');
      assert.deepEqual(result.edges, [], 'рёбра, инцидентные скрытому узлу, отсекаются');
    });
  });

  it('смешанные seed-ы: обход идёт только от активных, неактивный seed и его ветка не попадают', async () => {
    await withWorld(async (w) => {
      const activeSeed = await thought(w, 'Активный seed смеси');
      const activeChild = await thought(w, 'Живой потомок активного seed-а');
      const inactiveSeed = await thought(w, 'Неактивный seed смеси', { active: false });
      const inactiveBranch = await thought(w, 'Ветка неактивного seed-а');
      link(w, activeSeed, activeChild);
      link(w, inactiveSeed, inactiveBranch);

      const result = toolJson<SubgraphJson>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: w.ctx.networkId,
            seed_ids: [activeSeed, inactiveSeed],
            radius: 1,
          },
        }),
      );
      const ids = result.nodes.map((n) => n.id);
      assert.deepEqual(ids, [activeSeed, activeChild], 'только активный seed и его окружение');
      assert.equal(ids.includes(inactiveSeed), false);
      assert.equal(ids.includes(inactiveBranch), false, 'ветка неактивного seed-а не обходится');
    });
  });

  it('активное ребро к неактивной цели: узел скрыт, инцидентное ребро отсечено', async () => {
    await withWorld(async (w) => {
      const seed = await thought(w, 'Seed с неактивной целью');
      const inactiveLeaf = await thought(w, 'Неактуальный лист');
      const liveEdge = link(w, seed, inactiveLeaf);
      deactivate(w, inactiveLeaf);

      const result = toolJson<SubgraphJson>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: w.ctx.networkId,
            seed_ids: [seed],
            radius: 1,
          },
        }),
      );
      assert.deepEqual(result.nodes.map((n) => n.id), [seed]);
      assert.equal(result.edges.some((e) => e.id === liveEdge), false);
    });
  });

  it('корзина видна с признаками: помеченная мысль и помеченное ребро', async () => {
    await withWorld(async (w) => {
      const seed = await thought(w, 'Seed корзины подграфа');
      const basketThought = await thought(w, 'Помеченная цель подграфа');
      const basketEdgeTarget = await thought(w, 'Цель помеченного ребра подграфа');
      link(w, seed, basketThought);
      trashThought(w, basketThought);
      const basketLink = link(w, seed, basketEdgeTarget);
      trashLink(w, basketLink);

      const result = toolJson<SubgraphJson>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: w.ctx.networkId,
            seed_ids: [seed],
            radius: 1,
          },
        }),
      );
      const byId = new Map(result.nodes.map((n) => [n.id, n]));
      assert.equal(byId.get(seed)?.marked_for_deletion, false);
      assert.equal(
        byId.get(basketThought)?.marked_for_deletion,
        true,
        'помеченная мысль видна с признаком',
      );
      assert.equal(byId.get(basketEdgeTarget)?.marked_for_deletion, false);
      const edge = result.edges.find((e) => e.id === basketLink);
      assert.ok(edge, 'помеченное ребро видно');
      assert.equal(edge!.link_marked_for_deletion, true, 'признак корзины у ребра');
    });
  });

  it('recordReads не засчитывает скрытые узлы (неактивный seed и узел за мостом)', async () => {
    await withWorld(async (w) => {
      const seed = await thought(w, 'Seed метрик чтения');
      const bridge = await thought(w, 'Мост метрик чтения');
      const behind = await thought(w, 'Потомок за мостом метрик');
      const inactiveSeed = await thought(w, 'Неактивный seed метрик', { active: false });
      link(w, seed, bridge);
      link(w, bridge, behind);
      deactivate(w, bridge);

      await w.handle.client.callTool({
        name: 'etn.thoughts.subgraph',
        arguments: {
          network_id: w.ctx.networkId,
          seed_ids: [seed, inactiveSeed],
          radius: 2,
        },
      });

      const ndb = openNetworkDb(w.ctx.dataDir, w.ctx.networkId);
      const readIds = (
        ndb
          .prepare('SELECT thought_id FROM thought_read_metrics')
          .all() as Array<{ thought_id: string }>
      ).map((row) => row.thought_id);
      assert.ok(readIds.includes(seed), 'видимый seed засчитан');
      assert.equal(readIds.includes(inactiveSeed), false, 'скрытый seed не засчитан');
      assert.equal(readIds.includes(bridge), false, 'скрытый узел моста не засчитан');
      assert.equal(readIds.includes(behind), false, 'недостигнутый потомок не засчитан');
    });
  });
});

// ---------------------------------------------------------------------------
// 5. etn.thoughts.get — прямой доступ по id не подчиняется умолчаниям
// ---------------------------------------------------------------------------

describe('etn.thoughts.get: прямой доступ к неактуальной и помеченной (112c311e)', { skip }, () => {
  it('карточка возвращается независимо от умолчаний, с honest active/marked_for_deletion', async () => {
    await withWorld(async (w) => {
      const inactive = await thought(w, 'Карточка неактуальной мысли', { active: false });
      const trashed = await thought(w, 'Карточка помеченной мысли');
      trashThought(w, trashed);

      const inactiveCard = toolJson<{ id: string; active: boolean; marked_for_deletion: boolean }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: w.ctx.networkId, thought_id: inactive },
        }),
      );
      assert.equal(inactiveCard.id, inactive);
      assert.equal(inactiveCard.active, false);

      const trashedCard = toolJson<{ id: string; active: boolean; marked_for_deletion: boolean }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: w.ctx.networkId, thought_id: trashed },
        }),
      );
      assert.equal(trashedCard.id, trashed);
      assert.equal(trashedCard.marked_for_deletion, true);
    });
  });
});

// ---------------------------------------------------------------------------
// 6. Ссылка на неактуальную мысль: оба пути записи и витрина usage
// ---------------------------------------------------------------------------

describe('ссылка на неактуальную мысль: запись и витрина usage (112c311e, 3bf1920d)', { skip }, () => {
  it('оба пути записи не отклоняются; usage читает живое ребро при умолчаниях', async () => {
    await withWorld(async (w) => {
      const ownerA = await thought(w, 'Владелец свойства A');
      const ownerB = await thought(w, 'Владелец свойства B');
      const inactiveTarget = await thought(w, 'Неактуальная цель ссылки', { active: false });

      // Свойство-связь реестра — пара имён создаётся вместе с типом связи.
      const ontology = await w.handle.client.callTool({
        name: 'etn.ontology.write',
        arguments: {
          network_id: w.ctx.networkId,
          link_types: [{ name_forward: 'ссылается на', name_reverse: 'сослано из' }],
        },
      });
      assert.equal(ontology.isError, undefined, toolText(ontology));

      // Путь 1 — `etn.thoughts.write`: `properties` (ADD) со ссылкой на неактивную цель.
      const written = await callWrite(w.handle.client, w.ctx.networkId, [
        { thought_id: ownerA, properties: { 'ссылается на': inactiveTarget } },
      ]);
      const added = written.items[0]!.properties?.['ссылается на']?.added?.[0];
      assert.ok(added, 'write создал ребро на неактуальную цель');
      assert.equal(added!.target_id, inactiveTarget);

      // Путь 2 — `etn.properties.add`: одна цель, идемпотентная запись.
      const addedTool = toolJson<{ link_id: string; created: boolean; restored: boolean }>(
        await w.handle.client.callTool({
          name: 'etn.properties.add',
          arguments: {
            network_id: w.ctx.networkId,
            owner_type: 'thought',
            owner_id: ownerB,
            key: 'ссылается на',
            value: inactiveTarget,
          },
        }),
      );
      assert.equal(addedTool.created, true, 'properties.add создал ребро на неактуальную цель');

      const ndb = openNetworkDb(w.ctx.dataDir, w.ctx.networkId);
      const edges = ndb
        .prepare(
          'SELECT id, source_id, target_id, active, marked_for_deletion FROM links_v WHERE target_id = ? ORDER BY id',
        )
        .all(inactiveTarget) as Array<{
        id: string;
        source_id: string;
        active: number;
        marked_for_deletion: number;
      }>;
      assert.equal(edges.length, 2, 'оба пути оставили по живому ребру');
      assert.deepEqual(
        edges.map((e) => [e.active, e.marked_for_deletion]),
        [
          [1, 0],
          [1, 0],
        ],
      );

      // Витрина `etn.thoughts.usage`: умолчания `active: "true"`/`trashed: "false"`
      // относятся к РЕБРУ, состояние цели — в полях строки.
      const usage = toolJson<{
        total: number;
        values: Array<{
          thought_id: string;
          active: boolean;
          marked_for_deletion: boolean;
          link_id: string;
          comment_id: string | null;
        }>;
      }>(
        await w.handle.client.callTool({
          name: 'etn.thoughts.usage',
          arguments: {
            network_id: w.ctx.networkId,
            thought_id: ownerA,
            property: 'ссылается на',
          },
        }),
      );
      assert.equal(usage.total, 1);
      assert.equal(usage.values.length, 1);
      const row = usage.values[0]!;
      assert.equal(row.thought_id, inactiveTarget, 'неактуальная цель читается при умолчаниях');
      assert.equal(row.active, false, 'состояние цели — в полях строки');
      assert.equal(row.marked_for_deletion, false);
      assert.equal(row.link_id, added!.link_id, 'строка адресует живое ребро');
      assert.equal(row.comment_id, null, 'постоянного комментария у ребра нет');
    });
  });
});
