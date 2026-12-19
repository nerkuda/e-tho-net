/**
 * 0.7.3 — `meta.views` в карточках мыслей и `etn.views.run` (задача c1fa71d4,
 * операция cb8d8e43, ADR 5c44f6a7).
 *
 * Сценарий «Увидеть работы версии» (16e8b7c3) проходит маршрутом агента
 * целиком через MCP:
 *
 *   1. Агент получает карточку версии `etn.thoughts.get` — видит в
 *      `meta.views` отбор «Работы версии» (имя, описание, тип-владелец).
 *   2. Запускает `etn.views.run { thought_id, view_name: "Работы версии" }`
 *      — получает список мыслей, попадающих под отбор.
 *   3. По каждой найденной работе может читать карточку и т. д.
 *
 * Тесты покрывают:
 *   * `meta.views` в `etn.thoughts.get`, `etn.thoughts.resolve`,
 *     `etn.thoughts.subgraph`;
 *   * `views[]` в `etn.types.list` (собственные отборы типа);
 *   * `etn.views.run` — успех, NOT_FOUND на несуществующий view_name,
 *     `meta.unresolved` при неразрешимом токене;
 *   * `etn.ontology.write` с `type_views[]` — создание / правка / удаление;
 *   * `etn.ontology.delete { kind: "type_view" }` — удаление отбора;
 *   * каскад отборов при `etn.ontology.delete { kind: "thought_type", force: true }`.
 *
 * Bootstrap — `mcp-helpers.ts` (тот же, что в `mcp-instructions.test.ts`):
 * in-memory `_system.db` + сеть с `data.db` через `NetworkService`.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import type { AnyRealtimeEvent } from '@etn/shared';

import { openNetworkDb } from '../src/db/network-db.js';
import { createThoughtCustomView } from '../src/domain/thought-custom-views-service.js';

import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';

// ---------------------------------------------------------------------------
// DTO-формы для теста
// ---------------------------------------------------------------------------

interface ThoughtMetaView {
  id: string;
  name: string;
  name_key: string;
  description: string | null;
  defined_on: string;
  scope?: 'type' | 'thought';
  inherited: boolean;
  is_default: boolean;
  /** Собственная пометка строки (0.14.1, дельта раунда 2). */
  own_default: boolean;
}

interface ThoughtGetResponse {
  id: string;
  title: string;
  type_id: string | null;
  meta: {
    incoming_count: number;
    outgoing_count: number;
    attachments_count: number;
    chrono_count: number;
    deletion_blocks: number;
    permanent: unknown;
    /** 0.17.2 (задача 68e7d0ed): запись компактной карточки — без служебных
     *  `name_key`/`description`; профиль влияния (`link_stats`) снят. */
    views: Array<Omit<ThoughtMetaView, 'name_key' | 'description'>>;
  };
}

interface ThoughtTypeViewsEntry {
  id: string;
  name: string;
  name_key: string;
  description: string | null;
  position: number;
  is_default: boolean;
}

interface TypesListThoughtTypeEntry {
  id: string;
  name: string;
  views: ThoughtTypeViewsEntry[];
}

interface TypesListResponse {
  thought_types?: TypesListThoughtTypeEntry[];
}

interface ViewsRunResponse {
  thought: { id: string; title: string };
  view: {
    id: string;
    name: string;
    name_key: string;
    description: string | null;
    defined_on: string;
    scope?: 'type' | 'thought';
    inherited: boolean;
  };
  data: Array<{ id: string; title: string; type_id: string | null }>;
  meta: {
    total: number;
    limit: number;
    offset: number;
    unresolved?: Array<{ token: string; reason: string }>;
  };
}

// ---------------------------------------------------------------------------
// DOM-хелперы: типы и мысли записываются прямо через сеть — обходим
// необходимость гонять их через MCP там, где сценарий «Увидеть работы версии»
// проверяет именно эффекты views-инфраструктуры, а не CRUD типов.
// ---------------------------------------------------------------------------

function makeThoughtType(
  ndb: ReturnType<typeof openNetworkDb>,
  name: string,
  userId: string,
  opts: { isRoot?: boolean; parentId?: string | null } = {},
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thought_types (id, name, name_key, is_root, parent_id, version,
                                  created_at, updated_at, created_by, updated_by)
       VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
    )
    .run(
      id,
      name,
      name.toLowerCase(),
      opts.isRoot ? 1 : 0,
      opts.parentId ?? null,
      now,
      now,
      userId,
      userId,
    );
  return id;
}

function makeThought(
  ndb: ReturnType<typeof openNetworkDb>,
  title: string,
  opts: { typeId: string | null; active?: number },
  userId: string,
): string {
  const id = randomUUID();
  const now = new Date().toISOString();
  ndb
    .prepare(
      `INSERT INTO thoughts (id, layer_id, title, title_norm, type_id, icon, icon_kind,
                             icon_attachment_id, active, is_protected, is_root,
                             marked_for_deletion, version, created_at, updated_at,
                             created_by, updated_by, created_at_ms, updated_at_ms)
       VALUES (?, ?, ?, ?, ?, NULL, 'emoji', NULL, ?, 0, 0,
               0, 1, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      ndb.layerId,
      title,
      title.toLowerCase(),
      opts.typeId,
      opts.active ?? 1,
      now,
      now,
      userId,
      userId,
      Date.now(),
      Date.now(),
    );
  return id;
}

// ---------------------------------------------------------------------------
// Сценарий «Увидеть работы версии»
// ---------------------------------------------------------------------------

describe('etn.views (0.7.3, c1fa71d4)', { skip: !nativeAvailable() }, () => {
  it('meta.views в etn.thoughts.get перечисляет эффективный набор отборов', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const taskTypeId = makeThoughtType(ndb, 'задача', ctx.adminId, { isRoot: false });

      // Версия, для которой ниже заведём отбор «Работы версии».
      const versionId = makeThought(ndb, '0.7.3', { typeId: versionTypeId }, ctx.adminId);
      // Задача того же типа — в её эффективный набор войдёт отбор
      // «Работы версии», определённый на типе «версия».
      const taskOnVersion = makeThought(
        ndb,
        'Поддержка отборов',
        { typeId: taskTypeId },
        ctx.adminId,
      );
      void taskOnVersion;

      // Заводим отбор через MCP `etn.ontology.write` — чтобы проверить,
      // что инфраструктура онтологии работает end-to-end.
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Отбор «Работы версии»: простая структура фильтра, без токенов —
        // задача c1fa71d4 этого не требует, definition — это просто JSON.
        const writeRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'version_works',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: 'Задачи и ошибки, запланированные на эту версию.',
                definition: JSON.stringify({
                  filters: [
                    { field: 'type', op: 'eq', value: 'задача' },
                  ],
                  sort: 'alpha',
                  order: 'asc',
                }),
                position: 0,
                is_default: true,
              },
            ],
          },
        });
        assert.equal(writeRes.isError, undefined, toolText(writeRes));
        const writeData = toolJson<{
          type_views: Array<{ id: string; action: string; ref: string | null }>;
        }>(writeRes);
        assert.equal(writeData.type_views.length, 1);
        assert.equal(writeData.type_views[0]!.action, 'created');

        // Шаг 1: читаем карточку версии — `meta.views` уже содержит отбор.
        const getRes = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: versionId },
        });
        assert.equal(getRes.isError, undefined, toolText(getRes));
        const card = toolJson<ThoughtGetResponse>(getRes);
        assert.equal(card.id, versionId);
        assert.equal(card.meta.views.length, 1);
        const view = card.meta.views[0]!;
        assert.equal(view.name, 'Работы версии');
        assert.equal('name_key' in view, false, 'компактная карточка: name_key снят');
        assert.equal('description' in view, false, 'компактная карточка: описание записи снято');
        assert.equal(view.is_default, true);
        assert.equal(view.inherited, false);
        // 0.14.1, дельта раунда 2: собственная пометка строки отдаётся рядом с
        // эффективной — агент видит, что произойдёт при переносе.
        assert.equal(view.own_default, true);

        // Шаг 2: исполняем отбор по имени — получаем пустую страницу
        // (фильтр по `type:eq=задача` отберёт задачи, но в этом тесте
        // мы завели только одну, без выполнения задачи — пусто).
        const runRes = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: {
            network_id: ctx.networkId,
            thought_id: versionId,
            view_name: 'Работы версии',
          },
        });
        assert.equal(runRes.isError, undefined, toolText(runRes));
        const run = toolJson<ViewsRunResponse>(runRes);
        assert.equal(run.thought.id, versionId);
        assert.equal(run.view.name, 'Работы версии');
        assert.deepEqual(run.meta.unresolved, undefined);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list возвращает собственные views[] для типов мыслей', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      void versionTypeId;
      // Задача тоже нужна — проверяем, что у неё `views` пустой.
      makeThoughtType(ndb, 'задача', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'version_works',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({
                  filters: [],
                  sort: 'alpha',
                  order: 'asc',
                }),
                position: 0,
                is_default: true,
              },
              {
                ref: 'version_notes',
                action: 'create',
                thought_type: 'версия',
                name: 'Заметки версии',
                description: 'Заметки о версии',
                definition: JSON.stringify({
                  filters: [],
                  sort: 'alpha',
                  order: 'asc',
                }),
                position: 1,
                is_default: false,
              },
            ],
          },
        });

        const listRes = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'thoughts' },
        });
        assert.equal(listRes.isError, undefined, toolText(listRes));
        const data = toolJson<TypesListResponse>(listRes);
        assert.ok(data.thought_types);
        const versionType = data.thought_types!.find((t) => t.name === 'версия');
        assert.ok(versionType, 'тип «версия» должен быть в каталоге');
        assert.equal(versionType!.views.length, 2);
        const names = versionType!.views.map((v) => v.name);
        assert.deepEqual(names.sort(), ['Заметки версии', 'Работы версии']);
        const defaultView = versionType!.views.find((v) => v.name === 'Работы версии');
        assert.equal(defaultView?.is_default, true);

        // Тип «задача» — без отборов: пустой `views` единый compact-сериализатор
        // не пишет вовсе (задача 6ee904ad).
        const taskType = data.thought_types!.find((t) => t.name === 'задача');
        assert.ok(taskType, 'тип «задача» должен быть в каталоге');
        assert.equal('views' in taskType!, false, 'пустой views не сериализуется');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Регресс ошибки 78fd39b7: write-фаза `type_views` безусловно требовала
  // `thought_type`/`thought_type_ref` даже для `update`/`delete`, где тип
  // выводится из адресуемого отбора (`id` XOR `ref_for_update`) и указывать
  // его не нужно.
  it('etn.ontology.write type_views: update/delete по id без thought_type (ошибка 78fd39b7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // create — тип-владелец обязателен, отбор создаётся.
        const createRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });
        assert.equal(createRes.isError, undefined, toolText(createRes));
        const created = toolJson<{
          type_views: Array<{ id: string; action: string }>;
        }>(createRes);
        assert.equal(created.type_views[0]!.action, 'created');
        const viewId = created.type_views[0]!.id;
        assert.ok(viewId);

        // update по id БЕЗ thought_type/thought_type_ref.
        const updateRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [{ action: 'update', id: viewId, name: 'Работы версии (правка)' }],
          },
        });
        assert.equal(updateRes.isError, undefined, toolText(updateRes));
        const updated = toolJson<{
          type_views: Array<{ id: string; action: string; thought_type_id: string }>;
        }>(updateRes);
        assert.equal(updated.type_views[0]!.action, 'updated');
        assert.equal(updated.type_views[0]!.id, viewId);
        assert.ok(updated.type_views[0]!.thought_type_id, 'тип-владелец выведен из отбора');
        const afterUpdate = ndb
          .prepare('SELECT name FROM thought_type_views_v WHERE id = ?')
          .get(viewId) as { name: string } | undefined;
        assert.equal(afterUpdate?.name, 'Работы версии (правка)', 'правка реально применена');

        // update по id С thought_type — тоже работает (обратная совместимость).
        const updateWithType = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              { action: 'update', id: viewId, thought_type: 'версия', description: 'с типом' },
            ],
          },
        });
        assert.equal(updateWithType.isError, undefined, toolText(updateWithType));

        // delete по id БЕЗ thought_type.
        const deleteRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [{ action: 'delete', id: viewId }],
          },
        });
        assert.equal(deleteRes.isError, undefined, toolText(deleteRes));
        const deleted = toolJson<{ type_views: Array<{ id: string; action: string }> }>(deleteRes);
        assert.equal(deleted.type_views[0]!.action, 'deleted');
        assert.equal(deleted.type_views[0]!.id, viewId);

        // create без типа — валидация сохраняется.
        const badRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                action: 'create',
                name: 'Без типа',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
              },
            ],
          },
        });
        assert.equal(badRes.isError, true, 'create без типа должен падать');
        assert.match(toolText(badRes), /thought_type/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ontology.write type_views: update/delete по ref_for_update без thought_type (ошибка 78fd39b7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // create + update в одном батче: update адресует созданный отбор
        // через `ref_for_update`, тип явно не указан.
        const updateBatch = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Черновик',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
              },
              { action: 'update', ref_for_update: 'v1', name: 'Финал' },
            ],
          },
        });
        assert.equal(updateBatch.isError, undefined, toolText(updateBatch));
        const upd = toolJson<{
          type_views: Array<{ id: string; action: string }>;
        }>(updateBatch);
        assert.equal(upd.type_views[0]!.action, 'created');
        assert.equal(upd.type_views[1]!.action, 'updated');
        assert.equal(upd.type_views[1]!.id, upd.type_views[0]!.id);
        const row = ndb
          .prepare('SELECT name FROM thought_type_views_v WHERE id = ?')
          .get(upd.type_views[0]!.id) as { name: string } | undefined;
        assert.equal(row?.name, 'Финал');

        // create + delete в одном батче: delete адресует созданный отбор
        // через `ref_for_update`, тип явно не указан.
        const deleteBatch = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v2',
                action: 'create',
                thought_type: 'версия',
                name: 'Временный',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
              },
              { action: 'delete', ref_for_update: 'v2' },
            ],
          },
        });
        assert.equal(deleteBatch.isError, undefined, toolText(deleteBatch));
        const del = toolJson<{
          type_views: Array<{ id: string; action: string }>;
        }>(deleteBatch);
        assert.equal(del.type_views[1]!.action, 'deleted');
        assert.equal(del.type_views[1]!.id, del.type_views[0]!.id);
        const gone = ndb
          .prepare('SELECT id FROM thought_type_views_v WHERE id = ?')
          .get(del.type_views[0]!.id);
        assert.equal(gone, undefined, 'отбор удалён');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Регресс ошибки ddb9ce53: `type_views[]` не проверял XOR `id` /
  // `ref_for_update` — отбор с обоими заданными применялся ДВАЖДЫ (по `id`
  // в первом проходе и по разрешённому `ref_for_update` во втором).
  it('etn.ontology.write type_views: одновременные id и ref_for_update → VALIDATION_ERROR (ошибка ddb9ce53)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Заводим «другой» отбор — его id попадёт в конфликтующий батч.
        const otherRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                action: 'create',
                thought_type: 'версия',
                name: 'Другой',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
              },
            ],
          },
        });
        assert.equal(otherRes.isError, undefined, toolText(otherRes));
        const otherId = toolJson<{ type_views: Array<{ id: string }> }>(otherRes).type_views[0]!.id;

        // Ровно сценарий ошибки: в одном батче create с `ref: "v"` и update,
        // где заданы ОБА адреса — `id` другого отбора и `ref_for_update: "v"`.
        const bad = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v',
                action: 'create',
                thought_type: 'версия',
                name: 'A',
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
              },
              { action: 'update', id: otherId, ref_for_update: 'v', name: 'B' },
            ],
          },
        });
        assert.equal(bad.isError, true, 'XOR id/ref_for_update должен падать');
        assert.match(toolText(bad), /VALIDATION_ERROR/);
        assert.match(toolText(bad), /at most one of id or ref_for_update/);

        // Ни «A» (create откатился), ни правившееся имя другого отбора.
        const names = (
          ndb
            .prepare('SELECT name FROM thought_type_views_v ORDER BY name')
            .all() as Array<{ name: string }>
        ).map((r) => r.name);
        assert.deepEqual(names, ['Другой'], 'ничего не применено дважды');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.types.list видит отборы типа, заведённые в базовом слое, при работе из дочернего слоя (ошибка 24632488)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Отбор создаётся, пока сессия сидит на базовом слое.
        await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'version_works',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: true,
              },
            ],
          },
        });

        // Создаём и выбираем дочерний слой — сессия этого ключа теперь
        // читает через него, отбор физически лежит в слое-родителе (базе).
        const layer = toolJson<{ id: string }>(
          await callOp(handle.client, 'layers.create', { network_id: ctx.networkId, title: 'Слой версии' }),
        );
        await handle.client.callTool({
          name: 'etn.layers.select',
          arguments: { network_id: ctx.networkId, layer_id: layer.id },
        });

        const listRes = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'thoughts' },
        });
        assert.equal(listRes.isError, undefined, toolText(listRes));
        const data = toolJson<TypesListResponse>(listRes);
        const versionType = data.thought_types!.find((t) => t.name === 'версия');
        assert.ok(versionType, 'тип «версия» должен быть в каталоге');
        // До фикса 24632488 здесь было `views: []` — `currentLayerOnly: true`
        // фильтровал физическую таблицу по `layer_id` дочернего слоя и не
        // видел отбор, лежащий в базе.
        assert.equal(versionType!.views.length, 1);
        assert.equal(versionType!.views[0]?.name, 'Работы версии');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.views.run возвращает NOT_FOUND со списком доступных view_name', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const versionId = makeThought(ndb, '0.7.3', { typeId: versionTypeId }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'version_works',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });

        const res = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: {
            network_id: ctx.networkId,
            thought_id: versionId,
            view_name: 'Несуществующий отбор',
          },
        });
        assert.equal(res.isError, true);
        const text = toolText(res);
        assert.match(text, /NOT_FOUND/);
        assert.match(text, /available_views/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.views.run — compact-проекция снимает визуальные поля у записей data[]', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const taskTypeId = makeThoughtType(ndb, 'задача', ctx.adminId, { isRoot: false });
      const versionId = makeThought(ndb, '0.8.3', { typeId: versionTypeId }, ctx.adminId);
      const taskId = makeThought(ndb, 'Работа с цветом', { typeId: taskTypeId }, ctx.adminId);
      // Визуальные поля ставим прямо в строку — MCP-инструмента для них нет.
      ndb
        .prepare(
          `UPDATE thoughts SET fg_color = ?, bg_color = ?, font_bold = 1, font_manual = 1,
                 icon = '🎨', icon_kind = 'emoji'
           WHERE id = ?`,
        )
        .run('#112233', '#445566', taskId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const writeRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'version_tasks',
                action: 'create',
                thought_type: 'версия',
                name: 'Задачи версии',
                description: null,
                definition: JSON.stringify({
                  filters: [{ field: 'type', op: 'eq', value: 'задача' }],
                  sort: 'alpha',
                  order: 'asc',
                }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });
        assert.equal(writeRes.isError, undefined, toolText(writeRes));

        const res = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: {
            network_id: ctx.networkId,
            thought_id: versionId,
            view_name: 'Задачи версии',
          },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const run = toolJson<{ data: Array<Record<string, unknown>> }>(res);
        const row = run.data.find((r) => r.id === taskId);
        assert.ok(row, 'отбор должен вернуть заведённую задачу');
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
          assert.equal(dropped in row, false, `compact view row must not carry ${dropped}`);
        }
        assert.equal(row.id, taskId);
        assert.equal(row.icon, '🎨');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ontology.delete { kind: type_view } удаляет отбор', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Создаём отбор.
        const writeRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });
        const created = toolJson<{
          type_views: Array<{ id: string; ref: string | null; action: string }>;
        }>(writeRes);
        const viewId = created.type_views[0]!.id;
        assert.ok(viewId);

        const received: AnyRealtimeEvent[] = [];
        const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event: AnyRealtimeEvent) =>
          received.push(event),
        );
        try {
          // Удаляем по id.
          const delRes = await callOp(
            handle.client,
            'ontology.delete',
            {
              network_id: ctx.networkId,
              kind: 'type_view',
              id: viewId,
            },
            true,
          );
          assert.equal(delRes.isError, undefined, toolText(delRes));
          const delData = toolJson<{ deleted: true; affected_counts: Record<string, number> }>(
            delRes,
          );
          assert.equal(delData.deleted, true);

          // 0.14.1, ошибка 1242f78d (в): событие несёт реальный тип-владелец и
          // полную карточку, а не `thought_type_id: ''`.
          await new Promise((r) => setImmediate(r));
          const deleted = received.find((e) => e.type === 'thought-type-view.deleted');
          assert.ok(deleted, 'thought-type-view.deleted должен уйти');
          const data = deleted!.data as {
            thought_type_id: string;
            view_id: string;
            view: { id: string; name: string; defined_on: string };
          };
          assert.equal(data.thought_type_id, versionTypeId);
          assert.equal(data.view_id, viewId);
          assert.equal(data.view.id, viewId);
          assert.equal(data.view.name, 'Работы версии');
          assert.equal(data.view.defined_on, versionTypeId);
        } finally {
          unsubscribe();
        }

        // После удаления каталог типов уже не содержит отбор.
        const listRes = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'thoughts' },
        });
        const data = toolJson<TypesListResponse>(listRes);
        const versionType = data.thought_types!.find((t) => t.name === 'версия');
        // Отбор удалён — пустой `views` не сериализуется (задача 6ee904ad).
        assert.equal(versionType !== undefined && 'views' in versionType, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ontology.delete { kind: thought_type, force } каскадит отборы', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const writeRes = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });
        const created = toolJson<{ type_views: Array<{ id: string }> }>(writeRes);
        const viewId = created.type_views[0]!.id;

        const received: AnyRealtimeEvent[] = [];
        const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event: AnyRealtimeEvent) =>
          received.push(event),
        );
        try {
          const delRes = await callOp(
            handle.client,
            'ontology.delete',
            {
              network_id: ctx.networkId,
              kind: 'thought_type',
              id: versionTypeId,
              force: true,
            },
            true,
          );
          assert.equal(delRes.isError, undefined, toolText(delRes));
          const delData = toolJson<{
            affected_counts: { type_views_count?: number };
          }>(delRes);
          assert.equal(delData.affected_counts.type_views_count, 1);

          // 0.14.1, ошибка 1242f78d (б): каскадное событие реально уходит —
          // список отборов снимается ДО удаления типа, а не после.
          await new Promise((r) => setImmediate(r));
          const cascaded = received.filter(
            (e) => e.type === 'thought-type-view.deleted',
          );
          assert.equal(cascaded.length, 1, 'ровно одно событие на отбор');
          const data = cascaded[0]!.data as {
            thought_type_id: string;
            view_id: string;
            view: { id: string; name: string; defined_on: string; inherited: boolean };
          };
          assert.equal(data.thought_type_id, versionTypeId);
          assert.equal(data.view_id, viewId);
          assert.equal(data.view.id, viewId);
          assert.equal(data.view.name, 'Работы версии');
          assert.equal(data.view.defined_on, versionTypeId);
          assert.equal(data.view.inherited, false);
        } finally {
          unsubscribe();
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.subgraph отдаёт views для seed-узлов', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const versionId = makeThought(ndb, '0.7.3', { typeId: versionTypeId }, ctx.adminId);
      const otherId = makeThought(
        ndb,
        'Соседняя мысль',
        { typeId: versionTypeId },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });

        const subRes = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [versionId],
            radius: 0,
          },
        });
        assert.equal(subRes.isError, undefined, toolText(subRes));
        const data = toolJson<{
          nodes: Array<{ id: string; views: ThoughtMetaView[] }>;
        }>(subRes);
        const seedNode = data.nodes.find((n) => n.id === versionId);
        assert.ok(seedNode, 'seed-узел должен присутствовать');
        assert.equal(seedNode!.views.length, 1);
        assert.equal(seedNode!.views[0]!.name, 'Работы версии');
        void otherId;
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.thoughts.resolve даёт meta.views для каждой карточки', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const versionId = makeThought(ndb, '0.7.3', { typeId: versionTypeId }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            type_views: [
              {
                ref: 'v1',
                action: 'create',
                thought_type: 'версия',
                name: 'Работы версии',
                description: null,
                definition: JSON.stringify({ filters: [], sort: 'alpha', order: 'asc' }),
                position: 0,
                is_default: false,
              },
            ],
          },
        });

        const res = await handle.client.callTool({
          name: 'etn.thoughts.resolve',
          arguments: {
            network_id: ctx.networkId,
            thought_ids: [versionId],
          },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const data = toolJson<{
          items: Array<{
            id: string;
            meta: { views: ThoughtMetaView[] };
          }>;
        }>(res);
        assert.equal(data.items.length, 1);
        assert.equal(data.items[0]!.meta.views.length, 1);
        assert.equal(data.items[0]!.meta.views[0]!.name, 'Работы версии');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('внетиповой отбор (0.14.1): meta.views и etn.views.run видят scope thought', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const thoughtId = makeThought(ndb, '0.14.1', { typeId }, ctx.adminId);
      const custom = createThoughtCustomView(
        ndb,
        thoughtId,
        { name: 'Мой отбор', definition: JSON.stringify({}) },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Карточка: внетиповой в meta.views со scope/defined_on.
        const getRes = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        assert.equal(getRes.isError, undefined, toolText(getRes));
        const card = toolJson<ThoughtGetResponse>(getRes);
        assert.equal(card.meta.views.length, 1);
        assert.equal(card.meta.views[0]!.scope, 'thought');
        assert.equal(card.meta.views[0]!.defined_on, thoughtId);
        assert.equal(card.meta.views[0]!.inherited, false);

        // Исполнение по имени и по id — один и тот же набор.
        for (const viewName of ['Мой отбор', custom.id]) {
          const runRes = await handle.client.callTool({
            name: 'etn.views.run',
            arguments: { network_id: ctx.networkId, thought_id: thoughtId, view_name: viewName },
          });
          assert.equal(runRes.isError, undefined, toolText(runRes));
          const run = toolJson<ViewsRunResponse>(runRes);
          assert.equal(run.view.id, custom.id);
          assert.equal(run.view.scope, 'thought');
          assert.equal(run.view.defined_on, thoughtId);
        }

        // Subgraph seed-узла и resolve — тот же scope.
        const subRes = await handle.client.callTool({
          name: 'etn.thoughts.subgraph',
          arguments: {
            network_id: ctx.networkId,
            seed_ids: [thoughtId],
            radius: 0,
          },
        });
        assert.equal(subRes.isError, undefined, toolText(subRes));
        const sub = toolJson<{ nodes: Array<{ id: string; views: ThoughtMetaView[] }> }>(subRes);
        const seed = sub.nodes.find((n) => n.id === thoughtId)!;
        assert.equal(seed.views[0]!.scope, 'thought');

        const resolveRes = await handle.client.callTool({
          name: 'etn.thoughts.resolve',
          arguments: { network_id: ctx.networkId, thought_ids: [thoughtId] },
        });
        assert.equal(resolveRes.isError, undefined, toolText(resolveRes));
        const resolved = toolJson<{
          items: Array<{ id: string; meta: { views: ThoughtMetaView[] } }>;
        }>(resolveRes);
        assert.equal(resolved.items[0]!.meta.views[0]!.scope, 'thought');

        // Инвариант редактора типа: в views[] типов внетиповых нет.
        const typesRes = await handle.client.callTool({
          name: 'etn.types.list',
          arguments: { network_id: ctx.networkId, scope: 'thoughts' },
        });
        assert.equal(typesRes.isError, undefined, toolText(typesRes));
        const types = toolJson<TypesListResponse>(typesRes);
        const typeEntry = types.thought_types?.find((t) => t.id === typeId);
        assert.ok(typeEntry);
        // Проекция MCP опускает пустые контейнеры: пустой набор views не
        // сериализуется вовсе.
        assert.equal((typeEntry!.views ?? []).length, 0);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

// ---------------------------------------------------------------------------
// Отбор с определением в форме AST (0.13.1, задача cb78315b)
// ---------------------------------------------------------------------------

/**
 * Отбор типа хранит `definition` в форме AST (wire `{version, filter, sort?}`,
 * сущность 489c394f). Глобальные токены AST раскрывает движок по `tokenContext`
 * (первый день недели сети, `$user`, часы) — плоский резолвер к AST не
 * применяется; токены КОНТЕКСТА МЫСЛИ (`$thought.*`) раскрывает сервис
 * `runViewForThought`, у которого есть эта мысль (ошибка 23c7d3e9 п. C3).
 * Путь `runViewForThought` обязан: (а) разрешить токен при переданном
 * `tokenContext`; (б) вернуть неразрешимый токен в `meta.unresolved`,
 * а не молча пустую выдачу (требование b7fdab20).
 */
describe('etn.views.run: определение отбора в форме AST (cb78315b)', { skip: !nativeAvailable() }, () => {
  async function createAstView(
    handle: { client: import('@modelcontextprotocol/sdk/client/index.js').Client },
    networkId: string,
    name: string,
    definition: Record<string, unknown>,
  ): Promise<void> {
    const res = await handle.client.callTool({
      name: 'etn.ontology.write',
      arguments: {
        network_id: networkId,
        type_views: [
          {
            action: 'create',
            thought_type: 'версия',
            name,
            definition: JSON.stringify(definition),
            position: 0,
          },
        ],
      },
    });
    assert.equal(res.isError, undefined, toolText(res));
  }

  it('$user и $thought в AST-определении разрешаются, неразрешимый токен — в meta.unresolved', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const versionTypeId = makeThoughtType(ndb, 'версия', ctx.adminId, { isRoot: false });
      const versionId = makeThought(ndb, '0.13.1', { typeId: versionTypeId }, ctx.adminId);
      // Потенциальные совпадения отбора (created_by = вызывающий).
      makeThought(ndb, 'Работа A', { typeId: versionTypeId }, ctx.adminId);
      makeThought(ndb, 'Работа B', { typeId: versionTypeId }, ctx.adminId);

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await createAstView(handle, ctx.networkId, 'AST по автору', {
          version: 1,
          filter: { entity: { kind: 'author' }, operator: 'eq', value: { token: '$user' } },
        });

        const okRes = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: { network_id: ctx.networkId, thought_id: versionId, view_name: 'AST по автору' },
        });
        assert.equal(okRes.isError, undefined, toolText(okRes));
        const ok = toolJson<ViewsRunResponse>(okRes);
        // Без `tokenContext` (мутация views.ts) `$user` неразрешим и data пуста.
        assert.ok(
          ok.data.length >= 2,
          `$user в AST-определении обязан разрешиться токен-контекстом: ${toolText(okRes)}`,
        );
        assert.deepEqual(ok.meta.unresolved, undefined);

        // Токен КОНТЕКСТА МЫСЛИ в AST-определении тоже разрешается (ошибка
        // 23c7d3e9 п. C3): «Мысль ≠ $thought» — все мысли сети, кроме
        // контекстной, значит подстановка id в условие произошла.
        await createAstView(handle, ctx.networkId, 'AST с мыслью', {
          version: 1,
          filter: { entity: { kind: 'id' }, operator: 'ne', value: { token: '$thought' } },
        });
        const thoughtRes = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: { network_id: ctx.networkId, thought_id: versionId, view_name: 'AST с мыслью' },
        });
        assert.equal(thoughtRes.isError, undefined, toolText(thoughtRes));
        const byThought = toolJson<ViewsRunResponse>(thoughtRes);
        assert.ok(
          byThought.data.length >= 2,
          `$thought в AST-определении обязан разрешиться: ${toolText(thoughtRes)}`,
        );
        assert.deepEqual(byThought.meta.unresolved, undefined);

        // А неразрешимый в сетевом контексте токен времени (профиль отбора
        // мыслей — календарный, без времени) — диагностика, не тишина.
        await createAstView(handle, ctx.networkId, 'AST со временем', {
          version: 1,
          filter: { entity: { kind: 'created_at' }, operator: 'gte', value: { token: '$now' } },
        });
        const badRes = await handle.client.callTool({
          name: 'etn.views.run',
          arguments: { network_id: ctx.networkId, thought_id: versionId, view_name: 'AST со временем' },
        });
        assert.equal(badRes.isError, undefined, toolText(badRes));
        const bad = toolJson<ViewsRunResponse>(badRes);
        assert.deepEqual(bad.data, []);
        assert.ok(
          (bad.meta.unresolved ?? []).some((u) => u.token.includes('$now')),
          `неразрешимый токен обязан попасть в meta.unresolved: ${toolText(badRes)}`,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
