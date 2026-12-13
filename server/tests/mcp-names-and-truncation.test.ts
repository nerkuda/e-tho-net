/**
 * MCP filter-name resolution + full permanent comment in `etn.thoughts.get`
 * (задачи d5ab1630 и 3ea09a54).
 *
 * Covers:
 *   * `etn.thoughts.query` accepts `type[]` (имена) и `property` (имя)
 *     рядом с `type_id`/`property_id`; XOR-схема отклоняет смешение, `NOT_FOUND`
 *     поднимается для несуществующих имён, ответ несёт эхо `resolved_types`/
 *     `resolved_properties`;
 *   * `etn.thoughts.search` принимает `type` (одно имя), XOR с `type_id`,
 *     `NOT_FOUND` для неизвестного имени;
 *   * `etn.thoughts.get` возвращает `meta.permanent` полностью (без
 *     `chars_*`/`truncated`); `null` для мысли без постоянного комментария.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 *
 * Setup note: `etn.types.create` через MCP-фасад сейчас не предусмотрен,
 * поэтому типы и реестровые свойства создаются напрямую через доменные
 * сервисы — единственный путь для реестра (см. mcp-telemetry.test.ts).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createSecondNetwork,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
  upsertPermanentViaWrite,
} from './mcp-helpers.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createNetworkProperty, createTypeProperty, setPropertyValue } from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { createLink } from '../src/domain/link-service.js';

describe('MCP filter names (d5ab1630)', { skip: !nativeAvailable() }, () => {
  it('etn.thoughts.query: type[] resolves names without an explicit types.list call', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed типы напрямую через домен.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      createThoughtType(ndb, { name: 'задача' }, ctx.adminId);
      createThoughtType(ndb, { name: 'ошибка' }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Создаём мысли через MCP — `type: 'задача'` резолвится в id
        // под капотом, без отдельного `etn.types.list`.
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Задача №1', type: 'задача', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Ошибка №1', type: 'ошибка', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Заметка №1', link: { direction: 'parent', target_thought_id: ctx.homeId } });

        // Одно имя — фильтр по «задача».
        const oneName = toolJson<{
          total: number;
          hits: Array<{ title: string }>;
          resolved_types?: Array<{ input: string; id: string; name: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: { network_id: ctx.networkId, count: true, type: ['задача'] },
          }),
        );
        assert.equal(oneName.total, 1, 'должна найтись ровно одна мысль типа «задача»');
        assert.equal(oneName.hits[0]?.title, 'Задача №1');
        assert.equal(oneName.resolved_types?.length, 1);
        assert.equal(oneName.resolved_types![0]!.input, 'задача');
        assert.equal(oneName.resolved_types![0]!.name, 'задача');
        // Регистр не важен — `name_key` нормализован в БД.
        const upper = toolJson<{ total: number }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: { network_id: ctx.networkId, count: true, type: ['ЗАДАЧА'] },
          }),
        );
        assert.equal(upper.total, 1);

        // Два имени — фильтр по «задача» + «ошибка» (OR-семантика типа).
        const twoNames = toolJson<{
          total: number;
          hits: Array<{ title: string }>;
          resolved_types?: Array<{ input: string; id: string; name: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: { network_id: ctx.networkId, count: true, type: ['задача', 'ошибка'] },
          }),
        );
        assert.equal(twoNames.total, 2);
        assert.equal(twoNames.resolved_types?.length, 2);
        const titles = twoNames.hits.map((h) => h.title).sort();
        assert.deepEqual(titles, ['Задача №1', 'Ошибка №1']);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query: unknown type name → NOT_FOUND', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: { network_id: ctx.networkId, type: ['несуществующий-тип'] },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.match(text, /NOT_FOUND/);
        assert.match(text, /несуществующий-тип/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query: type + type_id together → 422 (Zod XOR)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            type: ['задача'],
            type_id: ['00000000-0000-4000-8000-000000000001'],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        // Zod-валидация рубит запрос до домена: «Invalid arguments» +
        // сообщение `.refine()`. Этого достаточно — MCP-агент видит и
        // причину, и формулировку конфликта.
        assert.match(text, /ETN error \[VALIDATION_ERROR\]: provide at most one of type_id or type/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query: property (name) resolves into property_id; xor with property_id → 422', async () => {
    const ctx = await buildMcpContext();
    try {
      // Seed тип + реестровое свойство «статус».
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const задача = createThoughtType(ndb, { name: 'задача' }, ctx.adminId);
      createTypeProperty(
        ndb,
        'thought_type',
        задача.id,
        { key: 'статус', value_type: 'text' },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const a = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Задача A', type: 'задача', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        const b = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Задача B', type: 'задача', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Задача C', type: 'задача', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        setPropertyValue(ndb, 'thought', a.id, 'статус', 'в реализации', ctx.adminId);
        setPropertyValue(ndb, 'thought', b.id, 'статус', 'готово', ctx.adminId);

        // Фильтр по `property: "статус"`, `eq "в реализации"` — должна
        // найтись только Задача A.
        const filtered = toolJson<{
          total: number;
          hits: Array<{ title: string }>;
          resolved_properties?: Array<{ input: string; id: string; name: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: {
              network_id: ctx.networkId,
              count: true,
              type: ['задача'],
              properties: [{ property: 'статус', operator: 'eq', value: 'в реализации' }],
            },
          }),
        );
        assert.equal(filtered.total, 1);
        assert.equal(filtered.hits[0]?.title, 'Задача A');
        assert.equal(filtered.resolved_properties?.length, 1);
        assert.equal(filtered.resolved_properties![0]!.input, 'статус');
        assert.equal(filtered.resolved_properties![0]!.name, 'статус');

        // Регистр имени — `name_key` нормализован.
        const upper = toolJson<{ total: number }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: {
              network_id: ctx.networkId,
              count: true,
              type: ['задача'],
              properties: [{ property: 'СТАТУС', operator: 'eq', value: 'готово' }],
            },
          }),
        );
        assert.equal(upper.total, 1);

        // Одновременно `property_id` + `property` — Zod 422.
        const conflict = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            properties: [
              {
                property_id: filtered.resolved_properties![0]!.id,
                property: 'статус',
                operator: 'eq',
                value: 'готово',
              },
            ],
          },
        });
        assert.equal(conflict.isError, true);
        const text = toolText(conflict);
        assert.match(text, /ETN error \[VALIDATION_ERROR\]: provide at most one of property_id or property/);

        // Адресация по property_id даёт тот же результат, что по имени
        // (ошибка 090d0242, 0.12.1): обе формы резолвятся в одно свойство.
        const byId = toolJson<{ total: number; hits: Array<{ title: string }> }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: {
              network_id: ctx.networkId,
              count: true,
              type: ['задача'],
              properties: [
                { property_id: filtered.resolved_properties![0]!.id, operator: 'eq', value: 'в реализации' },
              ],
            },
          }),
        );
        assert.equal(byId.total, 1);
        assert.equal(byId.hits[0]?.title, 'Задача A');

        // Несуществующее имя свойства — `NOT_FOUND` с указанием поля (ошибки
        // 090d0242/f4580fff, 0.12.1; ранее — молчаливое расширение отбора,
        // затем асимметричный VALIDATION_ERROR). Код выровнен по конвенции
        // резолва имён реестровых сущностей — как у типа.
        const missing = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            properties: [
              { property: 'несуществующее-свойство', operator: 'eq', value: 'x' },
            ],
          },
        });
        assert.equal(missing.isError, true);
        assert.match(toolText(missing), /NOT_FOUND/);
        // Подсказка, какое поле не найдено.
        assert.match(toolText(missing), /несуществующее-свойство/);

        // Паритет с резолвом ИМЕНИ типа: несуществующий `type` — тот же код
        // `NOT_FOUND` (конвенция типа/свойства; ошибка f4580fff, 0.12.1).
        const missingType = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: { network_id: ctx.networkId, type: ['нет-такого-типа'] },
        });
        assert.equal(missingType.isError, true);
        assert.match(toolText(missingType), /NOT_FOUND/);

        // Несуществующий property_id — тоже `NOT_FOUND`, а не расширение
        // отбора до всей сети (ошибки 4f17cb73/f4580fff, 0.12.1).
        const unknownId = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            properties: [
              { property_id: '11111111-1111-4111-8111-111111111111', operator: 'eq', value: 'x' },
            ],
          },
        });
        assert.equal(unknownId.isError, true);
        assert.match(toolText(unknownId), /NOT_FOUND/);
        assert.match(toolText(unknownId), /11111111-1111-4111-8111-111111111111/);

        // Неизвестное поле условия БЕЗ адреса (напр. `key` вместо `property`) —
        // VALIDATION_ERROR (ошибка 090d0242, 0.12.1): условие не выпадает молча.
        const unknownField = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            properties: [
              { key: 'статус', operator: 'eq', value: 'в реализации' },
            ],
          },
        });
        assert.equal(unknownField.isError, true);
        assert.match(toolText(unknownField), /VALIDATION_ERROR/);

        // Неизвестное поле условия ПРИ валидном адресе (ошибка f4580fff,
        // 0.12.1) — тоже явная VALIDATION_ERROR, а не молчаливое вырезание:
        // лишний `key` не должен теряться, даже когда property_id разрешается.
        const unknownFieldWithAddress = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_id: ctx.networkId,
            properties: [
              {
                property_id: filtered.resolved_properties![0]!.id,
                key: 'статус',
                operator: 'eq',
                value: 'в реализации',
              },
            ],
          },
        });
        assert.equal(unknownFieldWithAddress.isError, true);
        assert.match(toolText(unknownFieldWithAddress), /VALIDATION_ERROR/);
        assert.match(toolText(unknownFieldWithAddress), /key/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query: имя пары, симметричное имя, direction и эхо resolved_properties (39e75e8f)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      // Пара имён одного свойства: Работа --запланировано в версию--> Версия.
      const planned = createNetworkProperty(
        ndb,
        {
          name: 'запланировано в версию',
          value_type: 'link',
          name_forward: 'запланировано в версию',
          name_reverse: 'включает работы',
        },
        ctx.adminId,
      );
      const plannedTypeId = (planned.config as { link_type_id?: string } | null)?.link_type_id;
      assert.ok(plannedTypeId !== undefined, 'у свойства-связи есть тип связи');
      // Симметричное свойство: имя одно, стороны две.
      const seeAlso = createNetworkProperty(
        ndb,
        {
          name: 'см. также',
          value_type: 'link',
          name_forward: 'см. также',
          name_reverse: 'см. также',
        },
        ctx.adminId,
      );
      const seeAlsoTypeId = (seeAlso.config as { link_type_id?: string } | null)?.link_type_id;
      assert.ok(seeAlsoTypeId !== undefined, 'у симметричного свойства есть тип связи');

      const version = createThought(ndb, { title: 'Версия 1' }, ctx.adminId);
      const workA = createThought(ndb, { title: 'Работа A' }, ctx.adminId);
      const workB = createThought(ndb, { title: 'Работа B' }, ctx.adminId);
      createLink(ndb, { source_id: workA.id, target_id: version.id, type_id: plannedTypeId }, ctx.adminId);
      createLink(ndb, { source_id: workB.id, target_id: version.id, type_id: plannedTypeId }, ctx.adminId);
      // Узлы X ←см. также← Y: одно ребро X → Y.
      const nodeType = createThoughtType(ndb, { name: 'узел' }, ctx.adminId);
      const x = createThought(ndb, { title: 'Узел X', type_id: nodeType.id }, ctx.adminId);
      const y = createThought(ndb, { title: 'Узел Y', type_id: nodeType.id }, ctx.adminId);
      createLink(ndb, { source_id: x.id, target_id: y.id, type_id: seeAlsoTypeId }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        type Echo = {
          input: string;
          id: string;
          name: string;
          side: 'source' | 'target' | null;
          other_name: string | null;
        };
        type QueryResult = {
          total: number | null;
          hits: Array<{ title: string }>;
          resolved_properties?: Echo[];
        };
        const query = async (args: Record<string, unknown>): Promise<QueryResult> =>
          toolJson<QueryResult>(
            await handle.client.callTool({
              name: 'etn.thoughts.query',
              arguments: { network_id: ctx.networkId, count: true, ...args },
            }),
          );

        // 1. Обратное имя — сторона цели: версия «включает работы» (owner — target).
        const reverse = await query({
          properties: [{ property: 'включает работы', operator: 'eq', value: workA.id }],
        });
        assert.deepEqual(reverse.hits.map((h) => h.title), ['Версия 1']);
        assert.deepEqual(reverse.resolved_properties, [
          {
            input: 'включает работы',
            id: planned.id,
            name: 'включает работы',
            side: 'target',
            other_name: 'запланировано в версию',
          },
        ]);

        // 2. Прямое имя — сторона источника (owner — source).
        const forward = await query({
          properties: [{ property: 'запланировано в версию', operator: 'eq', value: version.id }],
        });
        assert.deepEqual(forward.hits.map((h) => h.title).sort(), ['Работа A', 'Работа B']);
        assert.deepEqual(forward.resolved_properties, [
          {
            input: 'запланировано в версию',
            id: planned.id,
            name: 'запланировано в версию',
            side: 'source',
            other_name: 'включает работы',
          },
        ]);

        // 3. Симметричное имя без direction — обе стороны (не ошибка).
        const outSide = await query({
          properties: [{ property: 'см. также', operator: 'eq', value: y.id }],
        });
        assert.deepEqual(outSide.hits.map((h) => h.title), ['Узел X']);
        assert.deepEqual(outSide.resolved_properties, [
          { input: 'см. также', id: seeAlso.id, name: 'см. также', side: null, other_name: null },
        ]);
        const inSide = await query({
          properties: [{ property: 'см. также', operator: 'eq', value: x.id }],
        });
        assert.deepEqual(inSide.hits.map((h) => h.title), ['Узел Y'], 'обратная сторона того же имени');

        // 4. С direction — названная сторона чтения; сторона доходит до движка
        // (K4): при потере `direction` запрос 4c нашёл бы «Узел X».
        const namedOut = await query({
          properties: [{ property: 'см. также', operator: 'eq', value: y.id, direction: 'out' }],
        });
        assert.deepEqual(namedOut.hits.map((h) => h.title), ['Узел X']);
        assert.equal(namedOut.resolved_properties?.[0]?.side, 'source');
        const namedIn = await query({
          properties: [{ property: 'см. также', operator: 'eq', value: x.id, direction: 'in' }],
        });
        assert.deepEqual(namedIn.hits.map((h) => h.title), ['Узел Y']);
        assert.deepEqual(namedIn.resolved_properties, [
          { input: 'см. также', id: seeAlso.id, name: 'см. также', side: 'target', other_name: null },
        ]);
        const wrongSide = await query({
          properties: [{ property: 'см. также', operator: 'eq', value: y.id, direction: 'in' }],
        });
        assert.equal(wrongSide.total, 0, 'direction in читает входящую сторону — X не находится');

        // 5. Отрицательный оператор на симметричном имени — union обеих
        // сторон, а не OR независимых клауз: Y связан с X, поэтому `ne X` его
        // исключает, а X (связан с Y, не с X) проходит. При OR-компиляции по
        // сторонам Y ошибочно попал бы в выдачу.
        const notRelated = await query({
          type: ['узел'],
          properties: [{ property: 'см. также', operator: 'ne', value: x.id }],
        });
        assert.deepEqual(notRelated.hits.map((h) => h.title), ['Узел X']);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query веер: имя свойства-связи применяется в реестре КАЖДОЙ сети', async () => {
    // Спека `etn.thoughts.query`, «Кросс-сетевой режим»: критерии `properties`
    // применяются в каждой сети по её реестру. Если фасад, резолвнув имя в
    // первой сети, передаст в домен её `property_id`, вторая сеть — со своим
    // id того же по имени свойства — не даст попаданий. Тест различает эти
    // поведения: имя без id-переноса находит работы в обеих сетях.
    const ctx = await buildMcpContext();
    const net2 = await createSecondNetwork(ctx, 'Fanout names');
    try {
      const seed = (networkId: string): string => {
        const ndb = openNetworkDb(ctx.dataDir, networkId);
        const planned = createNetworkProperty(
          ndb,
          {
            name: 'запланировано в версию',
            value_type: 'link',
            name_forward: 'запланировано в версию',
            name_reverse: 'включает работы',
          },
          ctx.adminId,
        );
        const plannedTypeId = (planned.config as { link_type_id?: string } | null)?.link_type_id;
        assert.ok(plannedTypeId !== undefined, 'у свойства-связи есть тип связи');
        const version = createThought(ndb, { title: `Версия ${networkId.slice(0, 4)}` }, ctx.adminId);
        const work = createThought(ndb, { title: `Работа ${networkId.slice(0, 4)}` }, ctx.adminId);
        createLink(ndb, { source_id: work.id, target_id: version.id, type_id: plannedTypeId }, ctx.adminId);
        return planned.id;
      };
      const plannedId1 = seed(ctx.networkId);
      seed(net2.networkId);
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = toolJson<{
          total: number | null;
          hits: Array<{ title: string }>;
          resolved_properties?: Array<{ input: string; id: string }>;
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.query',
            arguments: {
              network_ids: [ctx.networkId, net2.networkId],
              properties: [{ property: 'запланировано в версию', operator: 'not_empty' }],
              count: true,
              limit: 20,
            },
          }),
        );
        assert.equal(result.total, 2, 'обе сети дают по одной работе');
        assert.equal(result.hits.filter((h) => h.title.startsWith('Работа ')).length, 2);
        // Эхо — по первой сети (id реестра первой сети), имя в запросе не
        // подменяется.
        assert.equal(result.resolved_properties?.[0]?.input, 'запланировано в версию');
        assert.equal(result.resolved_properties?.[0]?.id, plannedId1);
      } finally {
        await handle.close();
      }
    } finally {
      closeNetworkDb(net2.networkId);
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query веер: direction снимает коллизию имён РАЗНЫХ свойств (39325cea)', async () => {
    // Проверка задачи нашла дыру класса: веер звал доменный резолвер без
    // `direction`, и коллизия имён РАЗНЫХ свойств давала VALIDATION_ERROR даже
    // с явной стороной. Коллизию реестра сеет прямой SQL — валидация записи
    // такую сеть не создаст (сценарий старой сети/слияния слоёв).
    const ctx = await buildMcpContext();
    const net2 = await createSecondNetwork(ctx, 'Fanout collision');
    try {
      const seed = (networkId: string): { incomingPropertyId: string; outgoingPropertyId: string } => {
        const ndb = openNetworkDb(ctx.dataDir, networkId);
        const insertLinkType = (forward: string, reverse: string): string => {
          const id = randomUUID();
          ndb
            .prepare(
              `INSERT INTO link_types (id, name_forward, name_forward_key, name_reverse, name_reverse_key,
                                       version, created_at, updated_at, created_by)
               VALUES (?, ?, lower(?), ?, lower(?), 1, '2024', '2024', 'u')`,
            )
            .run(id, forward, forward, reverse, reverse);
          return id;
        };
        const insertLinkProperty = (name: string, linkTypeId: string): string => {
          const id = randomUUID();
          ndb
            .prepare(
              `INSERT INTO properties (id, layer_id, name, name_key, value_type, config, description, created_at, updated_at)
               VALUES (?, ?, ?, lower(?), 'link', ?, NULL, '2024', '2024')`,
            )
            .run(id, ndb.layerId, name, name, JSON.stringify({ link_type_id: linkTypeId }));
          return id;
        };
        // «общее имя» — обратное имя первого свойства и прямое имя второго.
        const incomingType = insertLinkType('прямое', 'общее имя');
        const incomingPropertyId = insertLinkProperty('прямое', incomingType);
        const outgoingType = insertLinkType('общее имя', 'другое');
        const outgoingPropertyId = insertLinkProperty('общее имя', outgoingType);
        // Входящая сторона: Источник → Цель; исходящая: Исход → Приёмник.
        const suffix = networkId.slice(0, 4);
        const source = createThought(ndb, { title: `Источник ${suffix}` }, ctx.adminId);
        const target = createThought(ndb, { title: `Цель ${suffix}` }, ctx.adminId);
        const outgoingOwner = createThought(ndb, { title: `Исход ${suffix}` }, ctx.adminId);
        const outgoingTarget = createThought(ndb, { title: `Приёмник ${suffix}` }, ctx.adminId);
        createLink(ndb, { source_id: source.id, target_id: target.id, type_id: incomingType }, ctx.adminId);
        createLink(ndb, { source_id: outgoingOwner.id, target_id: outgoingTarget.id, type_id: outgoingType }, ctx.adminId);
        return { incomingPropertyId, outgoingPropertyId };
      };
      const first = seed(ctx.networkId);
      seed(net2.networkId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        type FanoutResult = {
          total: number | null;
          hits: Array<{ title: string }>;
          resolved_properties?: Array<{ input: string; id: string; name: string; side: string | null; other_name: string | null }>;
        };
        const fanout = async (args: Record<string, unknown>): Promise<FanoutResult> =>
          toolJson<FanoutResult>(
            await handle.client.callTool({
              name: 'etn.thoughts.query',
              arguments: {
                network_ids: [ctx.networkId, net2.networkId],
                count: true,
                limit: 20,
                ...args,
              },
            }),
          );

        // Направление in — сторона цели первого свойства в КАЖДОЙ сети.
        const incoming = await fanout({
          properties: [{ property: 'общее имя', operator: 'not_empty', direction: 'in' }],
        });
        assert.equal(incoming.total, 2, 'обе сети: по одной цели входящей стороны');
        assert.deepEqual(
          incoming.hits.map((h) => h.title).sort(),
          ['Цель ' + ctx.networkId.slice(0, 4), 'Цель ' + net2.networkId.slice(0, 4)].sort(),
        );
        assert.deepEqual(incoming.resolved_properties, [
          { input: 'общее имя', id: first.incomingPropertyId, name: 'общее имя', side: 'target', other_name: 'прямое' },
        ]);

        // Направление out — сторона источника второго свойства.
        const outgoing = await fanout({
          properties: [{ property: 'общее имя', operator: 'not_empty', direction: 'out' }],
        });
        assert.equal(outgoing.total, 2, 'обе сети: по одному источнику исходящей стороны');
        assert.deepEqual(outgoing.resolved_properties, [
          { input: 'общее имя', id: first.outgoingPropertyId, name: 'общее имя', side: 'source', other_name: 'другое' },
        ]);

        // Без direction коллизия не проглатывается — ошибка с кандидатами.
        const ambiguous = await handle.client.callTool({
          name: 'etn.thoughts.query',
          arguments: {
            network_ids: [ctx.networkId, net2.networkId],
            count: true,
            properties: [{ property: 'общее имя', operator: 'not_empty' }],
          },
        });
        assert.equal(ambiguous.isError, true);
        const text = toolText(ambiguous);
        assert.match(text, /ETN error \[VALIDATION_ERROR\]: Property name "общее имя" is ambiguous/);
        const detailsMatch = /\nDetails: ([\s\S]+)$/.exec(text);
        const details = detailsMatch === null ? undefined : (JSON.parse(detailsMatch[1]!) as { candidates?: unknown[] });
        assert.equal(details?.candidates?.length, 2, 'без direction — два кандидата разных свойств');
      } finally {
        await handle.close();
      }
    } finally {
      closeNetworkDb(net2.networkId);
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.query: умолчание active="true", явные any/false прежние (0b3e1570)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      createThought(ndb, { title: 'Маркер zvx активный' }, ctx.adminId);
      createThought(ndb, { title: 'Маркер zvx неактивный', active: false }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        type QueryResult = { total: number | null; hits: Array<{ title: string }> };
        const query = async (args: Record<string, unknown>): Promise<QueryResult> =>
          toolJson<QueryResult>(
            await handle.client.callTool({
              name: 'etn.thoughts.query',
              arguments: { network_id: ctx.networkId, count: true, keywords: 'zvx', ...args },
            }),
          );

        // Без `active` — только актуальные; неактуальная не входит в total.
        const plain = await query({});
        assert.equal(plain.total, 1);
        assert.deepEqual(plain.hits.map((h) => h.title), ['Маркер zvx активный']);

        // Явный any — обе; false — только неактуальные (прежнее поведение).
        const any = await query({ active: 'any', trashed: 'any' });
        assert.equal(any.total, 2);
        const inactive = await query({ active: 'false' });
        assert.equal(inactive.total, 1);
        assert.deepEqual(inactive.hits.map((h) => h.title), ['Маркер zvx неактивный']);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.search: type (name) filters by type, xor with type_id → 422', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      createThoughtType(ndb, { name: 'задача' }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Ищу задачу', type: 'задача', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Ищу заметку', link: { direction: 'parent', target_thought_id: ctx.homeId } });

        // По имени типа — только мысли типа «задача».
        const ok = toolJson<{
          by_names: Array<{ title: string }>;
          resolved_type?: { input: string; id: string; name: string };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.search',
            arguments: { network_id: ctx.networkId, query: 'Ищу', type: 'задача' },
          }),
        );
        assert.equal(ok.by_names.length, 1);
        assert.equal(ok.by_names[0]?.title, 'Ищу задачу');
        assert.deepEqual(ok.resolved_type, {
          input: 'задача',
          id: ok.resolved_type!.id,
          name: 'задача',
        });

        // XOR с type_id — Zod 422.
        const conflict = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: 'Ищу',
            type: 'задача',
            type_id: '00000000-0000-4000-8000-000000000002',
          },
        });
        assert.equal(conflict.isError, true);
        const text = toolText(conflict);
        assert.match(text, /ETN error \[VALIDATION_ERROR\]: provide at most one of type_id or type/);

        // Неизвестное имя — NOT_FOUND.
        const missing = await handle.client.callTool({
          name: 'etn.thoughts.search',
          arguments: {
            network_id: ctx.networkId,
            query: 'Ищу',
            type: 'несуществующий-тип',
          },
        });
        assert.equal(missing.isError, true);
        assert.match(toolText(missing), /NOT_FOUND/);
        assert.match(toolText(missing), /несуществующий-тип/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.thoughts.get full permanent comment (3ea09a54)', { skip: !nativeAvailable() }, () => {
  it('returns the full body_md without chars_*/truncated', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // 5000 символов — больше, чем COMMENT_PREVIEW_CHARS (2000).
        const big = 'x'.repeat(5000);
        await upsertPermanentViaWrite(handle.client, ctx.networkId, ctx.homeId, big);

        const got = toolJson<{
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
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: ctx.homeId },
          }),
        );
        assert.ok(got.meta.permanent !== null, 'permanent должен быть');
        const perm = got.meta.permanent!;
        assert.equal(perm.body_md.length, 5000, 'полный текст без обрезки');
        // Превью-поля НЕ должны присутствовать в full-форме.
        assert.equal(
          (perm as unknown as { chars_returned?: number }).chars_returned,
          undefined,
          'нет поля chars_returned',
        );
        assert.equal(
          (perm as unknown as { chars_total?: number }).chars_total,
          undefined,
          'нет поля chars_total',
        );
        assert.equal(
          (perm as unknown as { truncated?: boolean }).truncated,
          undefined,
          'нет поля truncated',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('meta.permanent is null for thoughts without a permanent comment', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Свежая мысль без постоянного комментария.
        const created = await createThoughtViaWrite(handle.client, ctx.networkId, { title: 'Без постоянного', link: { direction: 'parent', target_thought_id: ctx.homeId } });
        const got = toolJson<{
          meta: { permanent: unknown };
        }>(
          await handle.client.callTool({
            name: 'etn.thoughts.get',
            arguments: { network_id: ctx.networkId, thought_id: created.id },
          }),
        );
        assert.equal(got.meta.permanent, null);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
