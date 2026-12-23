/**
 * P3 MCP-инструменты (задача e488f4c1, версия 0.7.2):
 *   * `etn.thoughts.copy_subtree`
 *   * `etn.thoughts.mentions_scan`
 *   * `etn.import.dry_run`
 *   * `etn.import.subgraph`
 *   * `etn.export.subgraph { format: "etnx" }`
 *
 * Bootstrap — `mcp-helpers.ts`. Каждый тест строит изолированный мир и
 * подключает MCP-клиента через production-фабрику `createMcpServer` — то
 * же, что делают остальные тесты 0.7.2.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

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
import { createThought, updateThought } from '../src/domain/thought-service.js';
import { createLink } from '../src/domain/link-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import { createAttachment, createAttachmentFile, listAttachments } from '../src/domain/attachment-service.js';
import { createComment, updateComment } from '../src/domain/comment-service.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';
import {
  createNetworkProperty,
  createTypeProperty,
  getPropertyValues,
  setPropertyValue,
} from '../src/domain/property-service.js';

// ---------------------------------------------------------------------------
// Вспомогательные хелперы — отдельные сети, типы, простые деревья.
// ---------------------------------------------------------------------------

interface Worlds {
  src: McpTestContext;
  dst: McpTestContext;
  handle: McpClientHandle;
  srcHandle: McpClientHandle;
  closeAll(): Promise<void>;
}

async function buildPair(): Promise<Worlds> {
  // Один мир на пару: сеть-источник и сеть-получатель живут в ОДНОМ
  // `systemDb`/`dataDir` (production-модель). Разные миры давали бы
  // `NOT_FOUND` на существующей сети-источнике теперь, когда `copy_subtree`
  // проверяет доступ к ней (ошибка 6613839f).
  const src = await buildMcpContext();
  const dst = await createSecondNetwork(src);
  const handle = await connectMcpClient(dst, dst.adminKey);
  const srcHandle = await connectMcpClient(src, src.adminKey);
  return {
    src,
    dst,
    handle,
    srcHandle,
    async closeAll() {
      await srcHandle.close();
      await handle.close();
      // `dst` делит `sys`/`dataDir` с `src` — закрываем только его соединение,
      // очистку мира делает `closeMcpContext(src)`.
      await closeMcpContext(dst, { systemDb: src.sys, dataDir: src.dataDir });
      await closeMcpContext(src);
    },
  };
}

/** Создать пользовательский тип мысли в обеих сетях. */
function makeType(ctx: McpTestContext, name: string): string {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const type = createThoughtType(ndb, { name }, ctx.adminId);
  // НЕ закрываем соединение — closeMcpContext сделает это при тирдауне.
  // На Windows + SQLite WAL закрытие-открытие внутри одного теста приводит
  // к EBUSY при rmSync temp-каталога.
  return type.id;
}

/** Создать дерево `родитель → ребёнок` в указанной сети. */
function makeTree(
  ctx: McpTestContext,
  titles: string[],
): { root: string; children: string[] } {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const ids: string[] = [];
  for (const t of titles) {
    ids.push(createThought(ndb, { title: t }, ctx.adminId).id);
  }
  for (let i = 1; i < ids.length; i++) {
    createLink(ndb, { source_id: ids[0]!, target_id: ids[i]! }, ctx.adminId);
  }
  return { root: ids[0]!, children: ids.slice(1) };
}

function countThoughts(ctx: McpTestContext): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const row = ndb
    .prepare("SELECT COUNT(*) AS c FROM thoughts_v WHERE is_root = 0")
    .get() as { c: number };
  return row.c;
}

function countLinks(ctx: McpTestContext): number {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
  const row = ndb
    .prepare("SELECT COUNT(*) AS c FROM links_v WHERE active = 1")
    .get() as { c: number };
  return row.c;
}

interface ActivityDbRow {
  action: string;
  entity_type: string;
  entity_id: string;
  entity_title: string;
  user_id: string;
  layer_id: string | null;
}

/** Строки журнала активности в порядке записи (для дельт вокруг операции). */
function activityRows(ndb: ReturnType<typeof openNetworkDb>): ActivityDbRow[] {
  return ndb
    .prepare(
      'SELECT action, entity_type, entity_id, entity_title, user_id, layer_id FROM activity_log ORDER BY rowid ASC',
    )
    .all() as ActivityDbRow[];
}

// ===========================================================================
// Тесты
// ===========================================================================

describe('etn.thoughts.copy_subtree (0.7.2 P3)', { skip: !nativeAvailable() }, () => {
  it('копирует простое дерево из src в dst: новые id, связи, id_remap заполнен', async () => {
    const w = await buildPair();
    try {
      const tree = makeTree(w.src, ['A — корень', 'A.1 — потомок 1', 'A.2 — потомок 2']);

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
          source_network_id: w.src.networkId,
          target_network_id: w.dst.networkId,
          root_thought_ids: [tree.root],
          max_depth: 5,
          duplicate_policy: 'create_always',
        });
      assert.equal(result.isError, undefined, toolText(result));

      const data = toolJson<{
        thoughts_created: number;
        links_created: number;
        thought_id_map: Record<string, string>;
        link_id_map: Record<string, string>;
      }>(result);
      assert.equal(data.thoughts_created, 3, 'должно скопироваться 3 мысли');
      assert.equal(data.links_created, 2, 'должно скопироваться 2 связи');
      assert.equal(Object.keys(data.thought_id_map).length, 3);
      // id_remap по умолчанию true.
      for (const [, newId] of Object.entries(data.thought_id_map)) {
        assert.ok(typeof newId === 'string' && newId.length > 0, 'id должен быть непустой');
      }

      // Целевая сеть не должна содержать исходные id'ы — это копия, не алиасы.
      for (const srcId of [tree.root, ...tree.children]) {
        const mapped = data.thought_id_map[srcId];
        assert.ok(mapped !== undefined, 'для каждой src-мысли есть новый id');
        assert.notEqual(mapped, srcId, 'новый id не равен исходному');
      }
      assert.equal(countThoughts(w.dst), 3);
      assert.equal(countLinks(w.dst), 2);
    } finally {
      await w.closeAll();
    }
  });

  it('неизвестная сеть-источник — NOT_FOUND, БД фантомной сети не создаётся (6613839f)', async () => {
    const w = await buildPair();
    try {
      const phantom = randomUUID();
      const phantomDir = path.join(w.dst.dataDir, 'networks', phantom);
      assert.equal(existsSync(phantomDir), false, 'до вызова каталога нет');
      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: phantom,
        target_network_id: w.dst.networkId,
        root_thought_ids: [w.dst.homeId],
        duplicate_policy: 'create_always',
      });
      assert.ok(result.isError, 'вызов обязан отвергнуться');
      assert.ok(toolText(result).includes('NOT_FOUND'), toolText(result));
      assert.equal(
        existsSync(phantomDir),
        false,
        'каталог и data.db несуществующей сети не создаются',
      );
      assert.equal(countThoughts(w.dst), 0, 'в получателе ничего не создано');
    } finally {
      await w.closeAll();
    }
  });

  it('duplicate_policy=reuse переиспользует существующую мысль', async () => {
    const w = await buildPair();
    try {
      // Создаём в src и в dst одинаковую мысль.
      const srcRoot = createThought(
        openNetworkDb(w.src.dataDir, w.src.networkId),
        { title: 'Общая тема', synonyms: ['синоним-общий'] },
        w.src.adminId,
      );
      const dstPre = createThought(
        openNetworkDb(w.dst.dataDir, w.dst.networkId),
        { title: 'Общая тема', synonyms: ['синоним-общий'] },
        w.dst.adminId,
      );
      void srcRoot;
      void dstPre;

      // Дерево в src.
      const childId = createThought(
        openNetworkDb(w.src.dataDir, w.src.networkId),
        { title: 'Дочерняя общая' },
        w.src.adminId,
      ).id;

      // Связь в src.
      const ndb = openNetworkDb(w.src.dataDir, w.src.networkId);
      createLink(ndb, { source_id: srcRoot.id, target_id: childId }, w.src.adminId);

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
          source_network_id: w.src.networkId,
          target_network_id: w.dst.networkId,
          root_thought_ids: [srcRoot.id],
          max_depth: 3,
          duplicate_policy: 'reuse',
        });
      assert.equal(result.isError, undefined, toolText(result));
      const data = toolJson<{
        thoughts_created: number;
        thoughts_reused: number;
        thought_id_map: Record<string, string>;
      }>(result);

      // «Общая тема» должна быть переиспользована.
      assert.equal(data.thoughts_reused, 1, 'одна мысль reuse');
      assert.equal(data.thoughts_created, 1, 'одна мысль создана (дочерняя)');
      assert.equal(data.thought_id_map[srcRoot.id], dstPre.id, 'reuse-id указывает на существующую мысль в dst');
    } finally {
      await w.closeAll();
    }
  });

  // Ошибка 11f14a81: `duplicate_policy` — защита от дублей при копировании,
  // а не живой поиск. Слово из середины чужого названия не делает мысли
  // дублями; иначе `reuse`/`skip`/`fail` срабатывали бы на другой сущности.
  it('reuse: partial из середины чужого названия не переиспользуется (dedupe)', async () => {
    const w = await buildPair();
    try {
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const ndbDst = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const srcRoot = createThought(ndbSrc, { title: 'Владимир' }, w.src.adminId).id;
      const dstPerson = createThought(
        ndbDst,
        { title: 'Беберашвили Владимир' },
        w.dst.adminId,
      ).id;

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [srcRoot],
        max_depth: 1,
        duplicate_policy: 'reuse',
      });
      assert.equal(result.isError, undefined, toolText(result));
      const data = toolJson<{
        thoughts_created: number;
        thoughts_reused: number;
        thought_id_map: Record<string, string>;
      }>(result);
      assert.equal(data.thoughts_reused, 0, 'слово из середины чужого названия — не дубль');
      assert.equal(data.thoughts_created, 1, 'копия создана');
      assert.notEqual(data.thought_id_map[srcRoot], dstPerson, 'копия не связана с персоной');
      assert.equal(countThoughts(w.dst), 2, 'в целевой сети две разные мысли');
    } finally {
      await w.closeAll();
    }
  });

  // Ошибка 11f14a81: в dedupe частичный кандидат чужого типа отбрасывается —
  // копия без типа не должна «прилипать» к типизированному городу с похожим
  // названием. Точное совпадение названия по-прежнему остаётся конфликтом.
  it('reuse: partial чужого типа не переиспользуется (typeId в dedupe)', async () => {
    const w = await buildPair();
    try {
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const ndbDst = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const srcRoot = createThought(ndbSrc, { title: 'Владимир' }, w.src.adminId).id;
      const placeType = makeType(w.dst, 'место');
      const dstCity = createThought(
        ndbDst,
        { title: 'Владимир (город)', type_id: placeType },
        w.dst.adminId,
      ).id;

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [srcRoot],
        max_depth: 1,
        duplicate_policy: 'reuse',
      });
      assert.equal(result.isError, undefined, toolText(result));
      const data = toolJson<{
        thoughts_created: number;
        thoughts_reused: number;
        thought_id_map: Record<string, string>;
      }>(result);
      assert.equal(data.thoughts_reused, 0, 'partial чужого типа отброшен');
      assert.equal(data.thoughts_created, 1, 'копия создана');
      assert.notEqual(data.thought_id_map[srcRoot], dstCity, 'копия не связана с городом');
      assert.equal(countThoughts(w.dst), 2, 'город и копия — разные мысли');
    } finally {
      await w.closeAll();
    }
  });

  // Регресс ошибки 0a30c5e4: фасад `thoughts.copy_subtree` эмитил
  // `thought.created`/`link.created` по ПОЛНЫМ картам id, включая
  // переиспользованные сущности, — realtime/журнал сообщали о «создании»
  // того, чего никто не создавал.
  it('reuse: события и журнал только по реально созданным сущностям (ошибка 0a30c5e4)', async () => {
    const w = await buildPair();
    try {
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const ndbDst = openNetworkDb(w.dst.dataDir, w.dst.networkId);

      // Одинаковые мысль+связь в обеих сетях → полное переиспользование.
      const srcRoot = createThought(ndbSrc, { title: 'Общий корень' }, w.src.adminId).id;
      const srcChild = createThought(ndbSrc, { title: 'Общий потомок' }, w.src.adminId).id;
      createLink(ndbSrc, { source_id: srcRoot, target_id: srcChild }, w.src.adminId);

      const dstRoot = createThought(ndbDst, { title: 'Общий корень' }, w.dst.adminId).id;
      const dstChild = createThought(ndbDst, { title: 'Общий потомок' }, w.dst.adminId).id;
      createLink(ndbDst, { source_id: dstRoot, target_id: dstChild }, w.dst.adminId);

      const reused = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [srcRoot],
        max_depth: 3,
        duplicate_policy: 'reuse',
      });
      assert.equal(reused.isError, undefined, toolText(reused));
      const rd = toolJson<{ thoughts_reused: number; thoughts_created: number }>(reused);
      assert.equal(rd.thoughts_reused, 2);
      assert.equal(rd.thoughts_created, 0);

      const changes = await callOp(w.handle.client, 'changes.list', {
        network_id: w.dst.networkId,
        since_seq: 0,
      });
      assert.equal(changes.isError, undefined, toolText(changes));
      const evs = toolJson<{ events: Array<{ type: string; data: unknown }> }>(changes).events;
      const falseThoughtEvents = evs
        .filter((e) => e.type === 'thought.created')
        .map((e) => (e.data as { thought: { id: string } }).thought.id)
        .filter((id) => id === dstRoot || id === dstChild);
      assert.deepEqual(
        falseThoughtEvents,
        [],
        'нет ложных thought.created для переиспользованных мыслей',
      );
      assert.equal(
        evs.filter((e) => e.type === 'link.created').length,
        0,
        'нет ложного link.created при полном reuse',
      );
    } finally {
      await w.closeAll();
    }
  });

  // Ошибка af4f6568: политика `reuse` обещает «копируются только связи/
  // свойства/вложения, которых у существующей мысли ещё нет», но код их не
  // докопировал. Проверяем докопирование и идемпотентность повтора.
  it('reuse докопирует отсутствующие связи/свойства/вложения идемпотентно (ошибка af4f6568)', async () => {
    const w = await buildPair();
    try {
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const ndbDst = openNetworkDb(w.dst.dataDir, w.dst.networkId);

      // Одноимённое свойство, привязанное к корневому типу мысли (id
      // корневого типа един во всех сетях) — тогда оно доступно типовым
      // мыслям и в src, и в dst.
      const rootTypeId = (
        ndbSrc.prepare('SELECT id FROM thought_types_v WHERE is_root = 1 LIMIT 1').get() as {
          id: string;
        }
      ).id;
      createTypeProperty(
        ndbSrc,
        'thought_type',
        rootTypeId,
        { key: 'Ключ', value_type: 'text' },
        w.src.adminId,
      );
      createTypeProperty(
        ndbDst,
        'thought_type',
        rootTypeId,
        { key: 'Ключ', value_type: 'text' },
        w.dst.adminId,
      );

      const srcRoot = createThought(ndbSrc, { title: 'Корень докопирования' }, w.src.adminId).id;
      const srcChild = createThought(ndbSrc, { title: 'Потомок докопирования' }, w.src.adminId).id;
      createLink(ndbSrc, { source_id: srcRoot, target_id: srcChild }, w.src.adminId);
      setPropertyValue(ndbSrc, 'thought', srcRoot, 'Ключ', 'значение', w.src.adminId);
      createAttachment(
        ndbSrc,
        'thought',
        srcRoot,
        { kind: 'url', url: 'https://example.org/dokopirovanie' },
        w.src.adminId,
      );

      // В целевой — те же мысли, но без связи, свойства и вложения.
      const dstRoot = createThought(ndbDst, { title: 'Корень докопирования' }, w.dst.adminId).id;
      const dstChild = createThought(ndbDst, { title: 'Потомок докопирования' }, w.dst.adminId).id;

      const first = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [srcRoot],
        max_depth: 3,
        duplicate_policy: 'reuse',
      });
      assert.equal(first.isError, undefined, toolText(first));
      const fd = toolJson<{
        thoughts_reused: number;
        thoughts_created: number;
        links_created: number;
      }>(first);
      assert.equal(fd.thoughts_reused, 2, 'обе мысли переиспользованы');
      assert.equal(fd.thoughts_created, 0);
      assert.equal(fd.links_created, 1, 'докопирована отсутствующая связь');
      assert.ok(
        ndbDst
          .prepare('SELECT 1 FROM links_v WHERE source_id = ? AND target_id = ? AND active = 1')
          .get(dstRoot, dstChild) !== undefined,
        'связь появилась в целевой сети',
      );
      const props = getPropertyValues(ndbDst, 'thought', dstRoot).filter(
        (p) => p.property_name === 'Ключ',
      );
      assert.equal(props.length, 1, 'свойство докопировано');
      assert.equal(props[0]!.value, 'значение');
      const atts = listAttachments(ndbDst, 'thought', dstRoot);
      assert.equal(atts.length, 1, 'вложение докопировано');
      assert.equal(atts[0]!.url, 'https://example.org/dokopirovanie');

      // Повторное копирование идемпотентно — ничего не дублируется.
      const second = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [srcRoot],
        max_depth: 3,
        duplicate_policy: 'reuse',
      });
      assert.equal(second.isError, undefined, toolText(second));
      assert.equal(
        toolJson<{ links_created: number }>(second).links_created,
        0,
        'повтор не создаёт связей',
      );
      assert.equal(
        getPropertyValues(ndbDst, 'thought', dstRoot).filter((p) => p.property_name === 'Ключ')
          .length,
        1,
        'повтор не дублирует свойство',
      );
      assert.equal(listAttachments(ndbDst, 'thought', dstRoot).length, 1, 'повтор не дублирует вложение');
    } finally {
      await w.closeAll();
    }
  });

  it('онтология целевой сети не покрывает подграф → VALIDATION_ERROR', async () => {
    const w = await buildPair();
    try {
      // В src создаём пользовательский тип мысли и мысль этого типа.
      const typeId = makeType(w.src, 'src-only-type');
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const thought = createThought(
        ndbSrc,
        { title: 'Типизированная мысль', type_id: typeId },
        w.src.adminId,
      );

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
          source_network_id: w.src.networkId,
          target_network_id: w.dst.networkId,
          root_thought_ids: [thought.id],
          duplicate_policy: 'create_always',
        });
      assert.ok(result.isError, 'должна быть ошибка');
      // Контент ошибки приходит в `content[0].text` JSON-RPC ответа.
      const blocks = (result as { content?: Array<{ type?: string; text?: string }> }).content;
      const text = blocks?.[0]?.text ?? '';
      assert.ok(
        text.includes('VALIDATION_ERROR') || text.includes('missing'),
        `неожиданный текст ошибки: ${text}`,
      );
    } finally {
      await w.closeAll();
    }
  });

  // Открытый пункт предыдущего обхода: пока импорт .etnx терял типы (ошибка
  // e7d1b27a), покрытие онтологии `copy_subtree` падало missing_*_types.
  // Сквозной сценарий: экспорт из src → импорт в dst (создаёт онтологию) →
  // copy_subtree src→dst проходит, duplicate_policy/id_remap/target_parent
  // работают.
  it('после импорта .etnx copy_subtree сквозь сети проходит (онтология покрыта)', async () => {
    const w = await buildPair();
    try {
      // Два РАЗНЫХ пользовательских типа мысли — именно этот случай ломался:
      // импорт оставлял только первый тип, второй терялся, и покрытие
      // онтологии `copy_subtree` падало missing_thought_types.
      const typeA = makeType(w.src, 'сквозной-тип-A');
      const typeB = makeType(w.src, 'сквозной-тип-B');
      const ndbSrc = openNetworkDb(w.src.dataDir, w.src.networkId);
      const linkTypeId = createLinkType(
        ndbSrc,
        { name_forward: 'сквозная-связь', name_reverse: 'сквозная-связь' },
        w.src.adminId,
      ).id;

      const root = createThought(
        ndbSrc,
        { title: 'Сквозной корень', type_id: typeA },
        w.src.adminId,
      ).id;
      const child = createThought(
        ndbSrc,
        { title: 'Сквозной потомок', type_id: typeB },
        w.src.adminId,
      ).id;
      createLink(ndbSrc, { source_id: root, target_id: child, type_id: linkTypeId }, w.src.adminId);

      // 1) Экспорт .etnx из src с типами и поддеревом.
      const exported = await callOp(w.srcHandle.client, 'export.subgraph', {
        network_id: w.src.networkId,
        seed_ids: [root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_types: true, include_subtree: true, subtree_depth: 2 },
      });
      assert.equal(exported.isError, undefined, toolText(exported));
      const etnx = toolJson<{ format: string; content_b64: string }>(exported);
      assert.equal(etnx.format, 'etnx');

      // 2) Импорт в dst — пользовательские типы мысли и связи должны появиться.
      const imported = await callOp(
        w.handle.client,
        'import.subgraph',
        {
          network_id: w.dst.networkId,
          source: { kind: 'etnx_base64', content_base64: etnx.content_b64 },
        },
        true,
      );
      assert.equal(imported.isError, undefined, toolText(imported));
      const imp = toolJson<{
        imported: { thought_types_created: number; link_types_created: number };
      }>(imported);
      assert.ok(
        imp.imported.thought_types_created >= 2,
        'оба пользовательских типа мысли импортированы (не только первый)',
      );
      assert.ok(imp.imported.link_types_created >= 1, 'пользовательский тип связи импортирован');

      // 3) copy_subtree с duplicate_policy=reuse: покрытие онтологии проходит,
      // обе импортированные копии переиспользуются, id_remap заполнен.
      const reused = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [root],
        max_depth: 3,
        duplicate_policy: 'reuse',
        target_parent_thought_id: w.dst.homeId,
      });
      assert.equal(reused.isError, undefined, toolText(reused));
      const rd = toolJson<{
        thoughts_reused: number;
        thoughts_created: number;
        thought_id_map: Record<string, string>;
        link_id_map: Record<string, string>;
      }>(reused);
      assert.equal(rd.thoughts_reused, 2, 'обе импортированные копии переиспользованы');
      assert.equal(rd.thoughts_created, 0);
      // Регресс ошибки b7533b9c: при полном переиспользовании карты тоже
      // заполняются — «куда легли» переиспользованные мысли и связи.
      assert.equal(
        Object.keys(rd.thought_id_map).length,
        2,
        'thought_id_map заполнен при полном reuse',
      );
      assert.equal(
        typeof rd.thought_id_map[root],
        'string',
        'переиспользованному корню сопоставлен id в целевой сети',
      );
      assert.equal(
        rd.thought_id_map[root],
        root,
        'id переиспользованной мысли — существующая копия с UUID архива (Q4, d4625178)',
      );
      assert.ok(
        Object.keys(rd.link_id_map).length >= 1,
        'link_id_map отражает переиспользованную связь',
      );
      // Карта непуста и указывает на РЕАЛЬНЫЕ живые сущности целевой сети.
      const ndbDstCheck = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      for (const [, tgtId] of Object.entries(rd.thought_id_map)) {
        assert.ok(
          ndbDstCheck.prepare('SELECT 1 FROM thoughts_v WHERE id = ?').get(tgtId) !== undefined,
          `id ${tgtId} из thought_id_map существует в целевой сети`,
        );
      }
      for (const [, linkId] of Object.entries(rd.link_id_map)) {
        assert.ok(
          ndbDstCheck.prepare('SELECT 1 FROM links_v WHERE id = ?').get(linkId) !== undefined,
          `id ${linkId} из link_id_map существует в целевой сети`,
        );
      }

      // 4) create_always + target_parent_thought_id: новый корень подвешен к HOME целевой сети.
      const created = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [root],
        max_depth: 1,
        duplicate_policy: 'create_always',
        target_parent_thought_id: w.dst.homeId,
      });
      assert.equal(created.isError, undefined, toolText(created));
      const cd = toolJson<{ thought_id_map: Record<string, string>; thoughts_created: number }>(created);
      assert.equal(cd.thoughts_created, 2);
      assert.equal(Object.keys(cd.thought_id_map).length, 2, 'id_remap заполнен при create_always');
      const newRoot = cd.thought_id_map[root];
      assert.ok(newRoot !== undefined && newRoot !== root, 'корень копии получил новый id');
      const ndbDst = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const attached = ndbDst
        .prepare('SELECT 1 FROM links_v WHERE source_id = ? AND target_id = ? AND active = 1 LIMIT 1')
        .get(w.dst.homeId, newRoot);
      assert.ok(attached !== undefined, 'корень копии подвешен к target_parent_thought_id');
    } finally {
      await w.closeAll();
    }
  });

  it('HOME-мысль как корень → VALIDATION_ERROR', async () => {
    const w = await buildPair();
    try {
      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
          source_network_id: w.src.networkId,
          target_network_id: w.dst.networkId,
          root_thought_ids: [w.src.homeId],
          duplicate_policy: 'create_always',
        });
      assert.ok(result.isError, 'должна быть ошибка');
      assert.ok(toolText(result).includes('HOME'));
    } finally {
      await w.closeAll();
    }
  });
});

describe('etn.thoughts.mentions_scan (0.7.2 P3)', { skip: !nativeAvailable() }, () => {
  it('находит упоминание точного названия с высокой confidence', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createThought(ndb, { title: 'Электромобиль' }, ctx.adminId);
        createThought(ndb, { title: 'Велосипед' }, ctx.adminId);

        const result = await callOp(handle.client, 'thoughts.mentions_scan', {
            network_id: ctx.networkId,
            text: 'Сегодня видел новый Электромобиль на улице.',
            min_confidence: 0.6,
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          matches: Array<{ thought_id: string; title: string; confidence: number }>;
        }>(result);
        assert.ok(data.matches.length >= 1);
        const ev = data.matches.find((m) => m.title === 'Электромобиль');
        assert.ok(ev !== undefined, 'Электромобиль должен быть в matches');
        assert.ok(ev.confidence >= 0.9, `confidence должна быть ≥ 0.9, получено ${ev.confidence}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('находит упоминание по синониму с пониженной confidence', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        createThought(
          ndb,
          { title: 'Квантовый компьютер', synonyms: ['квантовая машина'] },
          ctx.adminId,
        );

        const result = await callOp(handle.client, 'thoughts.mentions_scan', {
            network_id: ctx.networkId,
            text: 'Расскажи мне про квантовая машина.',
            min_confidence: 0.5,
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          matches: Array<{ thought_id: string; title: string; confidence: number }>;
        }>(result);
        const ev = data.matches.find((m) => m.title === 'Квантовый компьютер');
        assert.ok(ev !== undefined, 'мысль должна быть в matches');
        assert.ok(ev.confidence >= 0.7, `confidence должна быть ≥ 0.7, получено ${ev.confidence}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('create_links=true создаёт связи от source_thought_id к найденным', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const source = createThought(
          ndb,
          { title: 'Источник-заметка' },
          ctx.adminId,
        );
        createThought(ndb, { title: 'TargetOne' }, ctx.adminId);
        createThought(ndb, { title: 'TargetTwo' }, ctx.adminId);

        const result = await callOp(handle.client, 'thoughts.mentions_scan', {
            network_id: ctx.networkId,
            text: 'Видел TargetOne и TargetTwo сегодня.',
            min_confidence: 0.6,
            create_links: true,
            source_thought_id: source.id,
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          matches: Array<{ thought_id: string; confidence: number }>;
          links_created: number;
        }>(result);
        assert.ok(data.matches.length >= 2);
        assert.ok(data.links_created >= 2, `должно создаться ≥ 2 связи, получено ${data.links_created}`);

        // В сети должны появиться две новые связи.
        const ndb2 = openNetworkDb(ctx.dataDir, ctx.networkId);
        const linksCount = (ndb2
          .prepare(
            `SELECT COUNT(*) AS c FROM links_v WHERE source_id = ? AND target_id != ?`,
          )
          .get(source.id, source.id) as { c: number }).c;
        assert.equal(linksCount, 2);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('min_confidence=0.9 отсекает низкоуверенные совпадения', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        // Синоним с шаблоном `*` даст низкую confidence.
        createThought(
          ndb,
          { title: 'Обычное название', synonyms: ['вы*'] },
          ctx.adminId,
        );

        const result = await callOp(handle.client, 'thoughts.mentions_scan', {
            network_id: ctx.networkId,
            text: 'Просто выходной день.',
            min_confidence: 0.9,
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{ matches: Array<{ confidence: number }> }>(result);
        // Все совпадения либо отсутствуют, либо ≥ 0.9.
        for (const m of data.matches) {
          assert.ok(m.confidence >= 0.9, `confidence ≥ 0.9: получено ${m.confidence}`);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.import.* + etn.export.subgraph { format: "etnx" } (0.7.2 P3)', {
  skip: !nativeAvailable(),
}, () => {
  it('round-trip: экспорт подграфа → импорт в другую сеть восстанавливает мысли и связи', async () => {
    const w = await buildPair();
    try {
      const tree = makeTree(w.src, ['RT-1', 'RT-2', 'RT-3']);
      // Связь уже создана в makeTree; дополнительно дадим каждой мысли комментарий.
      const ndb = openNetworkDb(w.src.dataDir, w.src.networkId);
      createComment(
        ndb,
        'thought',
        tree.root,
        { kind: 'permanent', title: null, body_md: 'описание RT-1' },
        w.src.adminId,
      );

      const beforeThoughts = countThoughts(w.src);
      const beforeLinks = countLinks(w.src);

      // Экспорт из src.
      const exportRes = await callOp(w.srcHandle.client, 'export.subgraph', {
          network_id: w.src.networkId,
          seed_ids: [tree.root],
          radius: 2,
          format: 'etnx',
          etnx_options: { include_attachments: false },
        });
      assert.equal(exportRes.isError, undefined, toolText(exportRes));
      const exportData = toolJson<{ format: string; content_b64: string; size: number }>(exportRes);
      assert.equal(exportData.format, 'etnx');
      assert.ok(exportData.content_b64.length > 0);
      assert.ok(exportData.size > 0);

      // Импорт в dst.
      const importRes = await callOp(w.handle.client, 'import.subgraph', {
          network_id: w.dst.networkId,
          source: { kind: 'etnx_base64', content_base64: exportData.content_b64 },
        }, true);
      assert.equal(importRes.isError, undefined, toolText(importRes));
      const importData = toolJson<{
        imported: {
          thoughts_created: number;
          links_created: number;
          link_duplicates?: number;
          publication_order_skipped?: number;
          chronological_comments_skipped?: number;
          properties_created?: number;
          property_definitions_created?: number;
          publications_created?: number;
          publications_updated?: number;
          shelves_created?: number;
          shelves_updated?: number;
          manifest_version?: string;
          warnings?: unknown[];
        };
        conflicts?: unknown[];
        layer?: { id: string; title: string };
        manifest_version?: string;
        request_id?: string;
        ok?: unknown;
        warnings?: unknown;
      }>(importRes);
      // Верхний уровень ответа (требование 6679e3d3): imported, conflicts,
      // manifest_version, layer, request_id — без ok и без дубля warnings.
      assert.deepEqual(
        Object.keys(importData).sort(),
        ['conflicts', 'imported', 'layer', 'manifest_version', 'request_id'],
      );
      assert.equal(importData.ok, undefined, 'поля ok у import.subgraph нет');
      assert.equal(importData.warnings, undefined, 'warnings на верхнем уровне не дублируется');
      assert.deepEqual(importData.conflicts, []);
      assert.equal(typeof importData.layer?.id, 'string');
      assert.equal(importData.manifest_version, importData.imported.manifest_version);
      assert.equal(importData.imported.thoughts_created, beforeThoughts);
      // Внутренние связи архива + одна корневая связь HOME → корень подграфа
      // (ошибка e1082889: раньше корень оставался без привязки к родителю,
      // и тест закреплял дефектное поведение).
      assert.equal(importData.imported.links_created, beforeLinks + 1);
      // Счётчики пропуска — числовой сигнал агенту через MCP (12г ошибки
      // 9be614c4): REST отдаёт ImportSummary целиком, MCP обязан не отставать.
      assert.equal(importData.imported.link_duplicates, 0, 'link_duplicates в MCP-ответе');
      assert.equal(
        importData.imported.publication_order_skipped,
        0,
        'publication_order_skipped в MCP-ответе',
      );
      // Пропуск хронологии без мысли-владельца (12г ошибки 07f44e0b).
      assert.equal(
        importData.imported.chronological_comments_skipped,
        0,
        'chronological_comments_skipped в MCP-ответе',
      );
      // Полный паритет ImportSummary: поля, которых не хватало MCP до задачи D.
      assert.equal(importData.imported.properties_created, 0);
      assert.equal(importData.imported.property_definitions_created, 0);
      assert.equal(importData.imported.publications_created, 0);
      assert.equal(importData.imported.publications_updated, 0);
      assert.equal(importData.imported.shelves_created, 0);
      assert.equal(typeof importData.imported.shelves_updated, 'number');
      assert.ok(Array.isArray(importData.imported.warnings), 'warnings — массив в imported');
      assert.equal(typeof importData.imported.manifest_version, 'string');
    } finally {
      await w.closeAll();
    }
  });

  it('dry_run без побочных эффектов', async () => {
    const w = await buildPair();
    try {
      const tree = makeTree(w.src, ['DR-1', 'DR-2']);
      const ndb = openNetworkDb(w.src.dataDir, w.src.networkId);
      createComment(
        ndb,
        'thought',
        tree.root,
        { kind: 'permanent', title: null, body_md: 'dry-run заметка' },
        w.src.adminId,
      );

      const exportRes = await callOp(w.srcHandle.client, 'export.subgraph', {
          network_id: w.src.networkId,
          seed_ids: [tree.root],
          radius: 2,
          format: 'etnx',
        });
      assert.equal(exportRes.isError, undefined, toolText(exportRes));
      const { content_b64 } = toolJson<{ content_b64: string }>(exportRes);

      const beforeDstThoughts = countThoughts(w.dst);
      const beforeDstLinks = countLinks(w.dst);

      const dryRes = await callOp(w.handle.client, 'import.dry_run', {
          network_id: w.dst.networkId,
          source: { kind: 'etnx_base64', content_base64: content_b64 },
        });
      assert.equal(dryRes.isError, undefined, toolText(dryRes));
      const dryData = toolJson<{
        ok: boolean;
        manifest_version: string;
        source_network_name: string;
        plan: {
          rejected: boolean;
          thoughts: { create: number; update: number; reuse: number; skip: number; restore: number };
          links: { create: number; update: number; reuse: number; skip: number; restore: number };
          comments: { create: number; update: number; skip: number; restore: number };
          attachments: { create: number; skip: number };
          thought_types: { create: number; reuse: number };
          link_types: { create: number; reuse: number };
          properties: { create: number; reuse: number };
          type_properties: { create: number; reuse: number };
          publications: { create: number; update: number; reuse: number };
          shelves: { create: number; update: number; reuse: number };
        };
        conflicts: unknown[];
        warnings: unknown[];
      }>(dryRes);
      // Верхний уровень dry_run (требование 6679e3d3): ok: true,
      // manifest_version, source_network_name, plan, conflicts, warnings.
      assert.deepEqual(
        Object.keys(dryData).sort(),
        [
          'conflicts',
          'manifest_version',
          'ok',
          'plan',
          'source_network_name',
          'warnings',
        ],
      );
      assert.equal(dryData.ok, true);
      assert.equal(dryData.plan.rejected, false);
      assert.ok(dryData.plan.thoughts.create >= 2);
      assert.ok(dryData.plan.links.create >= 1);
      assert.ok(dryData.plan.comments.create >= 1);
      assert.ok(Array.isArray(dryData.conflicts), 'conflicts — массив');
      assert.ok(Array.isArray(dryData.warnings), 'warnings — массив');
      assert.equal(dryData.source_network_name, 'Test Net');

      // dst не изменился.
      assert.equal(countThoughts(w.dst), beforeDstThoughts);
      assert.equal(countLinks(w.dst), beforeDstLinks);
    } finally {
      await w.closeAll();
    }
  });

  it('коллизия по title: dry_run показывает запись conflicts, subgraph применяет единую политику (Q16)', async () => {
    const w = await buildPair();
    try {
      // Архив с деревом; в приёмнике уже есть мысль с тем же title, но другим
      // id — коллизия «по title» (коллизия «по id» наступила бы раньше).
      const tree = makeTree(w.src, ['Конфликт-1', 'Конфликт-2']);
      const exportRes = await callOp(w.srcHandle.client, 'export.subgraph', {
        network_id: w.src.networkId,
        seed_ids: [tree.root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exportRes.isError, undefined, toolText(exportRes));
      const { content_b64 } = toolJson<{ content_b64: string }>(exportRes);
      const dstDb = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const existing = createThought(dstDb, { title: 'Конфликт-1' }, w.dst.adminId);

      const source = { kind: 'etnx_base64', content_base64: content_b64 };
      const dry = await callOp(w.handle.client, 'import.dry_run', {
        network_id: w.dst.networkId,
        source,
      });
      assert.equal(dry.isError, undefined, toolText(dry));
      const dryData = toolJson<{
        ok: boolean;
        conflicts: Array<Record<string, unknown>>;
        plan: { thoughts: { create: number; update: number } };
        warnings: unknown[];
      }>(dry);
      const dryConflicts = dryData.conflicts;
      const recordKeys = ['existing_id', 'id', 'kind', 'reason', 'title'];
      assert.equal(dryConflicts.length, 1, 'одна коллизия по title');
      assert.deepEqual(Object.keys(dryConflicts[0]!).sort(), recordKeys, 'превью: полный набор полей');
      assert.equal(dryConflicts[0]!.kind, 'duplicate_title');
      assert.equal(dryConflicts[0]!.existing_id, existing.id);
      assert.equal(typeof dryConflicts[0]!.reason, 'string');
      assert.equal(dryData.plan.thoughts.update, 1, 'дубль заголовка обновляет существующую мысль');
      assert.equal(dryData.plan.thoughts.create, 1, 'уникальный потомок создаётся');
      assert.ok(Array.isArray(dryData.warnings), 'warnings в dry_run — массив');

      // Q16: collision_policy снят — единая политика слияния, конфликт не отвергает импорт.
      const applied = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source },
        true,
      );
      assert.equal(applied.isError, undefined, toolText(applied));
      const appliedData = toolJson<{
        conflicts: unknown[];
        imported: { thoughts_created: number; thoughts_updated: number };
      }>(applied);
      assert.deepEqual(appliedData.conflicts, [], 'применение отдаёт пустой conflicts');
      assert.equal(appliedData.imported.thoughts_updated, 1, 'существующая мысль обновлена');
      assert.equal(appliedData.imported.thoughts_created, 1, 'новая мысль создана');
    } finally {
      await w.closeAll();
    }
  });

  it('коллизия по id: dry_run отдаёт duplicate_id с existing_id === id, subgraph идемпотентен (Q16)', async () => {
    const w = await buildPair();
    try {
      const tree = makeTree(w.src, ['Ид-конфликт-1', 'Ид-конфликт-2']);
      const exported = await callOp(w.srcHandle.client, 'export.subgraph', {
        network_id: w.src.networkId,
        seed_ids: [tree.root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exported.isError, undefined, toolText(exported));
      const { content_b64 } = toolJson<{ content_b64: string }>(exported);

      // Архив импортируется обратно в сеть-источник: id архива уже живут
      // там, поэтому коллизия — по id (эта проверка идёт раньше title).
      const source = { kind: 'etnx_base64', content_base64: content_b64 };
      const dry = await callOp(w.handle.client, 'import.dry_run', {
        network_id: w.src.networkId,
        source,
      });
      assert.equal(dry.isError, undefined, toolText(dry));
      const dryData = toolJson<{
        conflicts: Array<Record<string, unknown>>;
        plan: { thoughts: { create: number; update: number }; links: { reuse: number } };
      }>(dry);
      const dryConflicts = dryData.conflicts;
      const recordKeys = ['existing_id', 'id', 'kind', 'reason', 'title'];
      assert.equal(dryConflicts.length, 2, 'обе мысли архива коллидируют по id');
      const byId = new Map(dryConflicts.map((conflict) => [String(conflict.id), conflict]));
      for (const id of [tree.root, ...tree.children]) {
        const conflict = byId.get(id);
        assert.ok(conflict !== undefined, `коллизия по id для ${id}`);
        assert.deepEqual(Object.keys(conflict).sort(), recordKeys, 'id: полный набор полей');
        assert.equal(conflict.kind, 'duplicate_id');
        assert.equal(conflict.existing_id, id, 'existing_id совпадает с id манифеста');
        assert.equal(typeof conflict.reason, 'string');
        assert.match(
          String(conflict.reason),
          /id already exists/,
          'reason коллизии по id отличается от title-версии',
        );
      }
      assert.equal(dryData.plan.thoughts.update, 2, 'коллизия по id — обновление существующих');
      assert.equal(dryData.plan.thoughts.create, 0, 'новых мыслей нет');
      assert.equal(dryData.plan.links.reuse, 1, 'ребро совпадает по id и тройке');

      // Q16: применение вместо отказа — идемпотентное обновление.
      const before = countThoughts(w.src);
      const applied = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.src.networkId, source },
        true,
      );
      assert.equal(applied.isError, undefined, toolText(applied));
      const appliedData = toolJson<{
        conflicts: unknown[];
        imported: { thoughts_updated: number; thoughts_created: number; links_created: number };
      }>(applied);
      assert.deepEqual(appliedData.conflicts, []);
      assert.equal(appliedData.imported.thoughts_updated, 2);
      assert.equal(appliedData.imported.thoughts_created, 0);
      assert.equal(appliedData.imported.links_created, 0);
      assert.equal(countThoughts(w.src), before, 'сеть не размножила мысли');
    } finally {
      await w.closeAll();
    }
  });

  it('import.subgraph без confirm → VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handle.client, 'import.subgraph', {
            network_id: ctx.networkId,
            source: { kind: 'etnx_base64', content_base64: Buffer.from('not-a-zip').toString('base64') },
            // confirm не задан → zod-refine отвергнет на стадии парсинга.
          }, true);
        assert.ok(result.isError, 'должна быть ошибка без confirm');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('import.subgraph: thought.updated, activity thought updated, updated_thought_ids; отказ без политики не публикует события (969f0955)', async () => {
    const w = await buildPair();
    try {
      const tree = makeTree(w.src, ['UPD-1', 'UPD-2']);
      const srcNdb = openNetworkDb(w.src.dataDir, w.src.networkId);
      const srcPermanent = createComment(
        srcNdb,
        'thought',
        tree.root,
        { kind: 'permanent', title: null, body_md: 'описание UPD-1' },
        w.src.adminId,
      );
      const exported = await callOp(w.srcHandle.client, 'export.subgraph', {
        network_id: w.src.networkId,
        seed_ids: [tree.root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exported.isError, undefined, toolText(exported));
      const { content_b64 } = toolJson<{ content_b64: string }>(exported);
      const source = { kind: 'etnx_base64', content_base64: content_b64 };

      const first = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source },
        true,
      );
      assert.equal(first.isError, undefined, toolText(first));
      const dstNdb = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const dstRows = dstNdb
        .prepare("SELECT id, title FROM thoughts_v WHERE title IN ('UPD-1', 'UPD-2')")
        .all() as Array<{ id: string; title: string }>;
      assert.equal(dstRows.length, 2, 'обе мысли созданы в приёмнике');
      const expectedIds = dstRows.map((r) => r.id).sort();

      // Повторный импорт по тем же id обновляет мысли и публикует thought.updated.
      const seqBefore = w.dst.sys.getMaxEventSeq(w.dst.networkId) ?? 0;
      const actBeforeSecond = activityRows(dstNdb).length;
      const second = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source },
        true,
      );
      assert.equal(second.isError, undefined, toolText(second));
      const secondData = toolJson<{
        imported: { thoughts_updated: number; updated_thought_ids?: string[] };
      }>(second);
      assert.equal(secondData.imported.thoughts_updated, 2);
      assert.deepEqual(
        [...(secondData.imported.updated_thought_ids ?? [])].sort(),
        expectedIds,
        'обновлённые id в imported',
      );
      const updateEvents = w.dst.sys
        .readEventsAfter(w.dst.networkId, seqBefore, 200)
        .filter((e) => e.type === 'thought.updated');
      assert.equal(updateEvents.length, expectedIds.length, 'по событию на обновлённую мысль');
      for (const event of updateEvents) {
        const payload = event.data as unknown as Record<string, unknown>;
        assert.deepEqual(
          Object.keys(payload).sort(),
          ['changes', 'id', 'updated_at', 'updated_at_ms', 'updated_by', 'version'],
          'payload thought.updated как у REST',
        );
        assert.ok(expectedIds.includes(payload.id as string), 'id из обновлённых мыслей');
        assert.equal(payload.version, 2);
        assert.equal(payload.updated_by, w.dst.adminId);
      }
      // Журнал активности: строка `thought updated` на каждую обновлённую мысль
      // (мутация m4 — без неё тест обязан краснеть).
      const thoughtActs = activityRows(dstNdb)
        .slice(actBeforeSecond)
        .filter((r) => r.entity_type === 'thought' && r.action === 'updated');
      assert.equal(thoughtActs.length, expectedIds.length, 'activity thought updated на мысль');
      for (const row of thoughtActs) {
        assert.ok(expectedIds.includes(row.entity_id), 'activity: id обновлённой мысли');
        assert.equal(row.user_id, w.dst.adminId);
        assert.equal(row.layer_id, BASE_LAYER_ID);
      }

      // Отказ без collision_policy: меняем заголовок источника, а в приёмнике
      // переносим постоянник root на другую мысль — его id занят чужим
      // владельцем → import_conflict на шаге комментариев, транзакция
      // откатывает правку мысли; события и журнал не растут.
      // (По Q4 тот же id архива обновляет ту же мысль, и без переноса
      // коллизии по владельцу не было бы — постоянник сливался бы по норме 2.3.)
      updateThought(srcNdb, tree.root, { title: 'UPD-1 — изменённый' }, undefined, w.src.adminId);
      const dstRootRow = dstNdb
        .prepare("SELECT id FROM thoughts_v WHERE title = 'UPD-1' LIMIT 1")
        .get() as { id: string };
      const dstOtherRow = dstNdb
        .prepare("SELECT id FROM thoughts_v WHERE title = 'UPD-2' LIMIT 1")
        .get() as { id: string };
      dstNdb
        .prepare('UPDATE comments SET owner_id = ? WHERE id = ? AND layer_id = ?')
        .run(dstOtherRow.id, srcPermanent.id, BASE_LAYER_ID);
      dstNdb
        .prepare('UPDATE comment_targets SET owner_id = ? WHERE comment_id = ? AND layer_id = ?')
        .run(dstOtherRow.id, srcPermanent.id, BASE_LAYER_ID);
      const exportedV3 = await callOp(w.srcHandle.client, 'export.subgraph', {
        network_id: w.src.networkId,
        seed_ids: [tree.root],
        radius: 2,
        format: 'etnx',
        etnx_options: { include_attachments: false },
      });
      assert.equal(exportedV3.isError, undefined, toolText(exportedV3));
      const { content_b64: contentV3 } = toolJson<{ content_b64: string }>(exportedV3);
      const sourceV3 = { kind: 'etnx_base64', content_base64: contentV3 };
      const seqBeforeFail = w.dst.sys.getMaxEventSeq(w.dst.networkId) ?? 0;
      const eventsBeforeFail = w.dst.sys.readEventsAfter(w.dst.networkId, 0, 500).length;
      const actsBeforeFail = activityRows(dstNdb).length;
      const thoughtsBeforeFail = countThoughts(w.dst);
      const failed = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source: sourceV3 },
        true,
      );
      assert.equal(failed.isError, true, 'конфликт комментария отвергает импорт');
      assert.ok(toolText(failed).includes('import_conflict'), toolText(failed));
      assert.equal(
        w.dst.sys.getMaxEventSeq(w.dst.networkId) ?? 0,
        seqBeforeFail,
        'отказ не добавил записей в журнал событий',
      );
      assert.equal(
        w.dst.sys.readEventsAfter(w.dst.networkId, 0, 500).length,
        eventsBeforeFail,
        'отказ не опубликовал события',
      );
      assert.equal(activityRows(dstNdb).length, actsBeforeFail, 'отказ не добавил строк активности');
      assert.equal(countThoughts(w.dst), thoughtsBeforeFail, 'транзакция не создала лишних мыслей');
      const rootAfterFail = dstNdb
        .prepare('SELECT title FROM thoughts_v WHERE id = ? LIMIT 1')
        .get(dstRootRow.id) as { title: string } | undefined;
      assert.equal(
        rootAfterFail?.title,
        'UPD-1',
        'транзакция откатила правку мысли (заголовок остался прежним)',
      );
    } finally {
      await w.closeAll();
    }
  });

  it('импорт постоянника: comment.updated и activity comment updated — паритет REST/MCP (969f0955)', async () => {
    const w = await buildPair();
    const restDst = await buildRestContext();
    try {
      const srcNdb = openNetworkDb(w.src.dataDir, w.src.networkId);
      const root = createThought(srcNdb, { title: 'Комментарий-источник' }, w.src.adminId).id;
      const perm = createComment(
        srcNdb,
        'thought',
        root,
        { kind: 'permanent', title: null, body_md: 'комментарий v1' },
        w.src.adminId,
      );

      const exportArchive = async (): Promise<string> => {
        const exported = await callOp(w.srcHandle.client, 'export.subgraph', {
          network_id: w.src.networkId,
          seed_ids: [root],
          radius: 2,
          format: 'etnx',
          etnx_options: { include_attachments: false },
        });
        assert.equal(exported.isError, undefined, toolText(exported));
        return toolJson<{ content_b64: string }>(exported).content_b64;
      };
      const restCommit = async (archiveB64: string) =>
        restDst.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${restDst.networkId}/import/commit`,
          headers: { ...authHeaders(restDst), 'content-type': 'application/json' },
          payload: Buffer.from(
            JSON.stringify({ archive_b64: archiveB64, parent_thought_id: restDst.homeId }),
          ),
        });

      const b64v1 = await exportArchive();
      const sourceV1 = { kind: 'etnx_base64', content_base64: b64v1 };
      const firstMcp = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source: sourceV1 },
        true,
      );
      assert.equal(firstMcp.isError, undefined, toolText(firstMcp));
      const firstRest = await restCommit(b64v1);
      assert.equal(firstRest.statusCode, 200, firstRest.body);

      // Правка постоянного комментария в источнике → повторный импорт.
      updateComment(srcNdb, perm.id, { body_md: 'комментарий v2' }, perm.version, w.src.adminId);
      const b64v2 = await exportArchive();
      const sourceV2 = { kind: 'etnx_base64', content_base64: b64v2 };

      const dstNdb = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const mcpSeq = w.dst.sys.getMaxEventSeq(w.dst.networkId) ?? 0;
      const mcpActBefore = activityRows(dstNdb).length;
      const secondMcp = await callOp(
        w.handle.client,
        'import.subgraph',
        { network_id: w.dst.networkId, source: sourceV2 },
        true,
      );
      assert.equal(secondMcp.isError, undefined, toolText(secondMcp));
      const secondMcpData = toolJson<{ imported: { permanent_comments_updated: number } }>(secondMcp);
      assert.equal(secondMcpData.imported.permanent_comments_updated, 1, 'MCP обновил постоянник');
      const mcpEvents = w.dst.sys.readEventsAfter(w.dst.networkId, mcpSeq, 200);
      const mcpCommentEvents = mcpEvents.filter((e) => e.type === 'comment.updated');
      assert.equal(mcpCommentEvents.length, 1, 'MCP публикует comment.updated');

      const restSeq = restDst.sys.getMaxEventSeq(restDst.networkId) ?? 0;
      const restActBefore = activityRows(restDst.ndb).length;
      const secondRest = await restCommit(b64v2);
      assert.equal(secondRest.statusCode, 200, secondRest.body);
      const restBody = JSON.parse(secondRest.body) as {
        data?: { permanent_comments_updated?: number };
      };
      assert.equal(restBody.data?.permanent_comments_updated, 1, 'REST обновил постоянник');
      const restEvents = restDst.sys.readEventsAfter(restDst.networkId, restSeq, 200);
      const restCommentEvents = restEvents.filter((e) => e.type === 'comment.updated');
      assert.equal(restCommentEvents.length, 1, 'REST публикует comment.updated');

      const mcpPayload = mcpCommentEvents[0]!.data as unknown as Record<string, unknown>;
      const restPayload = restCommentEvents[0]!.data as unknown as Record<string, unknown>;
      assert.deepEqual(
        Object.keys(mcpPayload).sort(),
        Object.keys(restPayload).sort(),
        'поля comment.updated как у REST',
      );
      assert.equal(mcpPayload.id, restPayload.id);
      assert.equal(mcpPayload.owner_type, restPayload.owner_type);
      assert.equal(mcpPayload.kind, restPayload.kind);
      assert.equal(mcpPayload.version, restPayload.version);
      assert.deepEqual(mcpPayload.changes, restPayload.changes);
      const changes = mcpPayload.changes as Record<string, unknown>;
      assert.equal(
        changes.body_md,
        'комментарий v1\n\nкомментарий v2',
        'постоянник сливается дописыванием в конец (норма 2.3, d4625178)',
      );
      assert.equal(changes.title, null);
      assert.equal(typeof changes.body_html, 'string');
      assert.equal(
        mcpEvents.filter((e) => e.type === 'thought.updated').length,
        restEvents.filter((e) => e.type === 'thought.updated').length,
        'thought.updated: паритет REST/MCP',
      );

      const mcpCommentActs = activityRows(dstNdb)
        .slice(mcpActBefore)
        .filter((r) => r.entity_type === 'comment' && r.action === 'updated');
      assert.equal(mcpCommentActs.length, 1, 'MCP пишет activity comment updated');
      const restCommentActs = activityRows(restDst.ndb)
        .slice(restActBefore)
        .filter((r) => r.entity_type === 'comment' && r.action === 'updated');
      assert.equal(restCommentActs.length, 1, 'REST пишет activity comment updated');
      assert.equal(mcpCommentActs[0]!.entity_id, mcpPayload.id);
      assert.equal(mcpCommentActs[0]!.user_id, w.dst.adminId);
      assert.equal(mcpCommentActs[0]!.layer_id, BASE_LAYER_ID);
      assert.equal(restCommentActs[0]!.entity_id, restPayload.id);
      assert.equal(restCommentActs[0]!.user_id, restDst.adminId);
      assert.equal(restCommentActs[0]!.layer_id, BASE_LAYER_ID);
      assert.equal(
        mcpCommentActs[0]!.entity_title,
        restCommentActs[0]!.entity_title,
        'снимок заголовка activity совпадает',
      );
      assert.match(mcpCommentActs[0]!.entity_title, /комментарий v2/);
    } finally {
      await closeRestContext(restDst);
      await w.closeAll();
    }
  });

  it('export.subgraph format=markdown всё ещё работает (без регрессии)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const id = createThought(ndb, { title: 'Документ-источник' }, ctx.adminId).id;

        const result = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [id],
            radius: 0,
            format: 'markdown',
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{ format: string; content: string }>(result);
        assert.equal(data.format, 'markdown');
        assert.ok(data.content.includes('Документ-источник'));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// Регресс ошибки b83a7d89: при межсетевом копировании подграфа файл вложения
// должен физически переноситься в сеть-получатель (MCP-путь copy_subtree).
describe('etn.thoughts.copy_subtree — вложения (b83a7d89)', { skip: !nativeAvailable() }, () => {
  it('переносит файл вложения в целевую сеть', async () => {
    const w = await buildPair();
    try {
      const srcNdb = openNetworkDb(w.src.dataDir, w.src.networkId);
      const root = createThought(srcNdb, { title: 'Вложение-корень' }, w.src.adminId).id;
      const stored = createAttachmentFile(
        srcNdb,
        'thought',
        root,
        { title: 'Файл', mime_type: 'text/plain', data_base64: Buffer.from('subtree bytes').toString('base64') },
        w.src.adminId,
      );
      assert.ok(existsSync(stored.file_path!));

      const result = await callOp(w.handle.client, 'thoughts.copy_subtree', {
        source_network_id: w.src.networkId,
        target_network_id: w.dst.networkId,
        root_thought_ids: [root],
        max_depth: 1,
        duplicate_policy: 'create_always',
        include: ['thought', 'attachments'],
      });
      assert.equal(result.isError, undefined, toolText(result));

      const dstNdb = openNetworkDb(w.dst.dataDir, w.dst.networkId);
      const dstId = toolJson<{ thought_id_map: Record<string, string> }>(result).thought_id_map[root]!;
      const atts = listAttachments(dstNdb, 'thought', dstId);
      assert.equal(atts.length, 1);
      const copied = atts[0]!;
      assert.notEqual(copied.file_path, stored.file_path);
      assert.equal(path.dirname(copied.file_path!), path.join(w.dst.dataDir, 'networks', w.dst.networkId, 'attachments'));
      assert.ok(existsSync(copied.file_path!), 'файл копии должен существовать');
      assert.equal(readFileSync(copied.file_path!).toString(), 'subtree bytes');
    } finally {
      await w.closeAll();
    }
  });
});

// Touch the randomUUID import — used by future helpers if any.
void randomUUID;
void createNetworkProperty;
void createAttachment;
void after;