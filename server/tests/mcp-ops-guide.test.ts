/**
 * Сквозные тесты `etn.guide` + `etn.ops` (задача 86ef2ff4, версия 0.8.3).
 *
 * Покрывают: реестр гайда (≤ 20 КБ) и инструкцию по `topic`; диспетчер
 * `etn.ops` — неизвестное действие, confirm-отказ для деструктивных, обход по
 * группам действий (locks, attachments, activity, layers, thoughts, trash,
 * export, metrics, networks, members, changes, comments, properties/usage,
 * publications, shelves). Детальные семантики групп живут в профильных тестах
 * (`mcp-locks`, `mcp-activity`, `mcp-layers`, `mcp-p3`, `mcp-tools`,
 * `mcp-networks-write`, `mcp-publications`), переведённых на `etn.ops` тем же
 * кодмодом; здесь — сквозная проверка, что каждая группа достижима через
 * диспетчер.
 *
 * Кап реестра (0.11.1, задача 094653b6): 10 240 → 16 384 Б. Реестр `etn.guide`
 * без `topic` — ответ по запросу, а не префилл (в префилл идёт только краткое
 * `description` инструмента `etn.guide`, см. `mcp-telemetry.test.ts`); перенос
 * 25 публикационных/полочных действий добавил ~4,8 КБ строк «действие — когда
 * нужно». Кап поднят ровно под это с запасом, чтобы описания не расползлись.
 *
 * Кап реестра (0.17.3, задача 37ef3206, решение заказчика 20.12.2026):
 * 16 384 → 20 480 Б — пересмотр ADR b2eebf8b (дата 2026-12-20). Замер до
 * правки: 16 367 Б из 16 384 Б (запас 17); после сжатия вводных строк
 * реестра — 16 346 Б из 20 480 Б (запас 4 134).
 *
 * Пропускается, если нативный биндинг `better-sqlite3` недоступен.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { ThoughtCopyWarningCode } from '@etn/shared';
import { formatCrossNetworkAddress } from '@etn/shared';

import { GUIDE_TOPIC_NAMES, OPS_ACTION_NAMES } from '../src/mcp/tools/ops-catalog.js';
import { NetworkServiceImpl } from '../src/domain/network-service.js';
import { createLogger } from '../src/logger.js';
import { closeNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { updateLink } from '../src/domain/link-service.js';
import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { selfSourceAnchorSuite } from './guard-helpers.js';

describe('etn.guide + etn.ops (86ef2ff4)', { skip: !nativeAvailable() }, () => {
  it('etn.guide без topic отдаёт реестр ≤ 20 КБ и перечисляет все действия', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const res = await handle.client.callTool({ name: 'etn.guide', arguments: {} });
        assert.equal(res.isError, undefined, toolText(res));
        const text = toolText(res);
        assert.ok(
          Buffer.byteLength(text, 'utf8') <= 20_480,
          `реестр гайда ${Buffer.byteLength(text, 'utf8')} Б — превышает бюджет 20 КБ`,
        );
        for (const action of OPS_ACTION_NAMES) {
          assert.ok(text.includes(`**${action}**`), `реестр не упоминает действие ${action}`);
        }
        for (const topic of GUIDE_TOPIC_NAMES) {
          assert.ok(text.includes(`**${topic}**`), `реестр не упоминает тему ${topic}`);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('networks.list: постоянный инструмент назван в реестре, строк снятия нет (20c704a7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const registry = toolText(
          await handle.client.callTool({ name: 'etn.guide', arguments: {} }),
        );
        const line = registry.split('\n').find((row) => row.includes('**networks.list**'));
        assert.ok(line !== undefined, 'реестр не упоминает действие networks.list');
        assert.match(
          line!,
          /also tool `etn\.networks\.list`, preferred/,
          'реестр обязан называть постоянный инструмент предпочтительным',
        );
        assert.doesNotMatch(line!, /Removed from the permanent set/);

        const topic = toolText(
          await handle.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'networks.list' },
          }),
        );
        assert.match(topic, /Also a permanent tool: `etn\.networks\.list` \(preferred\)/);
        assert.match(topic, /kept for backward compatibility/);
        assert.doesNotMatch(topic, /Removed from the permanent set/);
        assert.doesNotMatch(topic, /Call only via/);

        // Для снятых действий строки снятия остаются — правило точечное.
        const removed = toolText(
          await handle.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'layers.merge' },
          }),
        );
        assert.match(removed, /Removed from the permanent set: `etn\.layers\.merge`/);
        assert.match(removed, /Call only via `etn\.ops \{ action: "layers\.merge" \}`/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
  it('export.subgraph: пометка read-only условная — с destination изменяющее (7fe66e8e)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const registry = toolText(
          await handle.client.callTool({ name: 'etn.guide', arguments: {} }),
        );
        const line = registry.split('\n').find((row) => row.includes('**export.subgraph**'));
        assert.ok(line !== undefined, 'реестр не упоминает действие export.subgraph');
        assert.match(
          line!,
          /\(read-only unless destination\)/,
          'реестр обязан помечать read-only условно при наличии destination',
        );
        assert.doesNotMatch(
          line!,
          /\(read-only\)/,
          'безусловная пометка (read-only) противоречит записи файла с destination',
        );
        // То же правило для ранее условно мутирующего mentions_scan.
        const scanLine = registry
          .split('\n')
          .find((row) => row.includes('**thoughts.mentions_scan**'));
        assert.ok(scanLine !== undefined, 'реестр не упоминает thoughts.mentions_scan');
        assert.match(scanLine!, /\(read-only unless create_links: true\)/);

        const topic = toolText(
          await handle.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'export.subgraph' },
          }),
        );
        assert.match(topic, /Read-only: yes without mutating arguments/);
        assert.doesNotMatch(topic, /^Read-only: yes\.$/m);
        assert.match(topic, /`destination` present/);
        assert.match(topic, /blocked during server maintenance \(SERVER_UPDATING\)/);
        assert.match(topic, /outside_export_dir/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('thoughts.copy_subtree: тема гайда называет все коды предупреждений (e1b5daa0)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const res = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'thoughts.copy_subtree' },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const topic = toolText(res);
        // Текст темы — контракт для агентов: перечень кодов сверяется с
        // `ThoughtCopyWarningCode` (@etn/shared) типом, удаление кода из
        // `effects` обязано краснить этот тест (мутация проверки e1b5daa0).
        const codes: Record<ThoughtCopyWarningCode, true> = {
          PROPERTY_NOT_COPIED: true,
          PERMANENT_COMMENT_NOT_COPIED: true,
          ATTACHMENT_NOT_COPIED: true,
          LINK_NOT_COPIED: true,
        };
        for (const code of Object.keys(codes)) {
          assert.ok(topic.includes(code), `тема thoughts.copy_subtree не называет код ${code}`);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('layers.discard: effects оговаривает живое владение вложения (2d9cb755)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const res = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'layers.discard' },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const topic = toolText(res);
        // Текст effects — контракт для агентов: `attachmentSurvivesDiscard`
        // считает вложение удалённым только без живой строки И без живого
        // владения (спека f518c849); оговорка обязана быть в тексте темы.
        assert.match(
          topic,
          /\(no live row left; for an attachment — also no live ownership left\)/,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.guide { topic } отдаёт инструкцию, неизвестный topic → VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const res = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'layers.merge' },
        });
        assert.equal(res.isError, undefined, toolText(res));
        const text = toolText(res);
        assert.match(text, /confirm: true/);
        assert.match(text, /tables/);
        assert.match(text, /missing_closure/);

        // 0.8.3 (задача 2bf09236): детали частых операций вынесены в темы
        // гайда — они отдаются по `topic` без бюджета префилла.
        const ontologyTopic = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'ontology.write' },
        });
        assert.equal(ontologyTopic.isError, undefined, toolText(ontologyTopic));
        assert.match(toolText(ontologyTopic), /value_type/);
        assert.match(toolText(ontologyTopic), /reparent_blocked_by_layer/);
        // 8c64fdd4: тема обязана однозначно говорить, что принимают `parent`
        // и `id`, — `parent` только id (имя не резолвится), `id` только
        // существующий элемент.
        // f14962ca: явный `parent` работает и на патче существующего типа,
        // `parent: null` — прикрепление под корневой тип.
        const ontologyText = toolText(ontologyTopic);
        assert.match(ontologyText, /Addressing and creating items/);
        assert.match(ontologyText, /`parent` — the id of an existing/);
        // 1eb2a430: `null` и `""` равнозначны («под корень»), у корневого
        // типа родителя нет — явный parent → VALIDATION_ERROR (паритет с REST).
        assert.match(ontologyText, /`null`\/`""` — attach the type/);
        assert.match(ontologyText, /a ROOT type has no parent/);
        assert.match(ontologyText, /is generated by the server/);
        // 16766f82: тема обязана говорить, что явный `parent_link_type_id`
        // работает и на патче существующего свойства-связи (`null` — под
        // корневой тип связи, пропущенный ключ родителя не трогает).
        assert.match(ontologyText, /`parent_link_type_id` also works on a patch/);
        assert.match(ontologyText, /`null` — attach under the root link type/);

        const queryTopic = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'thoughts.query' },
        });
        assert.equal(queryTopic.isError, undefined, toolText(queryTopic));
        const queryText = toolText(queryTopic);
        assert.match(queryText, /any_of/);
        // Ошибка 953e60e1: спуск `in_subtree_of` по умолчанию идёт по ВСЕМ
        // активным связям; для структурного поддерева — `link_filter
        // { include_structural: true }`. Тема обязана называть оба факта.
        assert.match(queryText, /ALL active links by default/);
        assert.match(queryText, /include_structural: true/);

        // Ошибка e05d4688: описание `etn.thoughts.write` ссылается на
        // `etn.how_to_write_batch` — тема обязана находиться в обеих формах.
        const writeTopic = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'how_to_write_batch' },
        });
        assert.equal(writeTopic.isError, undefined, toolText(writeTopic));
        // 0.17.2 (задача b6c867d4): `links[]` и `target_ref` сняты — тема
        // обязана учить записи связи значением свойства, а не техническим
        // адресом ребра.
        assert.doesNotMatch(toolText(writeTopic), /target_ref/);
        assert.doesNotMatch(toolText(writeTopic), /links\[\]/);
        assert.match(toolText(writeTopic), /properties_remove/);
        assert.match(toolText(writeTopic), /properties_replace/);
        assert.match(toolText(writeTopic), /on_duplicate/);
        assert.match(toolText(writeTopic), /MCP_MAX_THOUGHTS_PER_WRITE/);

        const writeTopicEtn = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'etn.how_to_write_batch' },
        });
        assert.equal(writeTopicEtn.isError, undefined, toolText(writeTopicEtn));
        assert.equal(toolText(writeTopicEtn), toolText(writeTopic));

        // Ошибка 5f08daee: постоянный `etn.activity.list` обязан иметь тему в
        // гайде — описание инструмента ссылается на неё, а агент ищет в
        // справочнике детали фильтров и пагинации (раньше — VALIDATION_ERROR).
        const activityTopic = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'activity.list' },
        });
        assert.equal(activityTopic.isError, undefined, toolText(activityTopic));
        const activityText = toolText(activityTopic);
        for (const marker of ['from_ms', 'to_ms', 'user_id', 'entity_type', 'entity_id', 'limit', 'offset']) {
          assert.match(activityText, new RegExp(marker), `тема activity.list не описывает «${marker}»`);
        }
        assert.match(activityText, /occurred_at_ms DESC/, 'тема обязана называть сортировку журнала');

        // Задача ad53779e: тема networks.write предупреждает заранее — предел
        // 600 знаков Unicode у самоописания сети и отклонение `when_to_use` при
        // создании (раньше агент узнавал о них только из текста ошибки).
        const networksWriteTopic = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'networks.write' },
        });
        assert.equal(networksWriteTopic.isError, undefined, toolText(networksWriteTopic));
        const networksWriteText = toolText(networksWriteTopic);
        assert.match(
          networksWriteText,
          /at most 600 Unicode code points/,
          'тема networks.write не сообщает предел 600 знаков Unicode',
        );
        assert.match(
          networksWriteText,
          /details: \{ field, value \}/,
          'тема networks.write не сообщает форму details нарушения предела',
        );
        assert.match(
          networksWriteText,
          /on creation the field is rejected/,
          'тема networks.write не сообщает, что when_to_use отклоняется при создании',
        );
        assert.match(
          networksWriteText,
          /details\.field = when_to_use/,
          'тема networks.write не называет details.field отклонённого when_to_use',
        );

        const bad = await handle.client.callTool({
          name: 'etn.guide',
          arguments: { topic: 'no.such.action' },
        });
        assert.equal(bad.isError, true);
        const badText = toolText(bad);
        assert.match(badText, /VALIDATION_ERROR/);
        // 0.17.2 (аудит): у `etn.guide` неизвестна ТЕМА, а не действие —
        // формулировка отличает гайд от ошибки исполнителя `etn.ops`.
        assert.match(badText, /Unknown topic/);
        assert.doesNotMatch(badText, /Unknown action/);
        assert.match(badText, /"field":"topic"/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops: неизвестное действие → VALIDATION_ERROR со списком допустимых', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const res = await callOp(handle.client, 'no.such.action', { network_id: ctx.networkId });
        assert.equal(res.isError, true);
        const text = toolText(res);
        assert.match(text, /VALIDATION_ERROR/);
        assert.match(text, /Unknown action/);
        assert.match(text, /locks\.acquire/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops: деструктивное без confirm → VALIDATION_ERROR, с confirm проходит', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const thought = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Кандидат на удаление',
        });

        // Без подтверждения — отказ.
        const refused = await callOp(handle.client, 'thoughts.delete', {
          network_id: ctx.networkId,
          thought_id: thought.id,
        });
        assert.equal(refused.isError, true);
        assert.match(toolText(refused), /VALIDATION_ERROR/);
        assert.match(toolText(refused), /confirm/);

        // С подтверждением — проходит.
        const ok = await callOp(
          handle.client,
          'thoughts.delete',
          { network_id: ctx.networkId, thought_id: thought.id },
          true,
        );
        assert.equal(ok.isError, undefined, toolText(ok));
        assert.equal(toolJson<{ id: string; version: number }>(ok).id, thought.id);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops: невалидные params дают каноническую VALIDATION_ERROR действия', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // `layers.create` без обязательного title — та же схема, что была у
        // снятого инструмента.
        const res = await callOp(handle.client, 'layers.create', { network_id: ctx.networkId });
        assert.equal(res.isError, true);
        assert.match(toolText(res), /VALIDATION_ERROR/);
        assert.match(toolText(res), /title/);

        // Лишний ключ верхнего уровня у params отвергается strict-схемой.
        const extra = await callOp(handle.client, 'layers.create', {
          network_id: ctx.networkId,
          title: 'X',
          bogus: 1,
        });
        assert.equal(extra.isError, true);
        assert.match(toolText(extra), /VALIDATION_ERROR/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops: каждая группа действий исполняется через диспетчер', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      const c = handle.client;
      const net = ctx.networkId;
      try {
        const thought = await createThoughtViaWrite(c, net, {
          title: 'Подопытная мысль',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });

        // ---- networks / members / changes (read) ----
        const networks = toolJson<Array<{ id: string }>>(
          await callOp(c, 'networks.list', {}, false).then((r) => {
            assert.equal(r.isError, undefined, toolText(r));
            return r;
          }),
        );
        assert.ok(networks.some((n) => n.id === net));
        assert.equal(
          (await callOp(c, 'members.list', { network_id: net })).isError,
          undefined,
        );
        const changes = toolJson<{ events: unknown[] }>(
          await callOp(c, 'changes.list', { network_id: net, since_seq: 0 }),
        );
        assert.ok(Array.isArray(changes.events));

        // ---- metrics (read) ----
        assert.equal((await callOp(c, 'metrics.reads', { network_id: net })).isError, undefined);
        assert.equal((await callOp(c, 'metrics.tools', {})).isError, undefined);

        // ---- locks ----
        const acq = toolJson<{ entity_id: string; client_id: string | null }>(
          await callOp(c, 'locks.acquire', {
            network_id: net,
            entity_type: 'thought',
            entity_id: thought.id,
          }),
        );
        assert.equal(acq.client_id, null);
        const lockList = toolJson<{ data: unknown[] }>(
          await callOp(c, 'locks.list', { network_id: net }),
        );
        assert.ok(lockList.data.length >= 1);
        const lockRow = toolJson<{ id: string }>(
          await callOp(c, 'locks.acquire', {
            network_id: net,
            entity_type: 'thought',
            entity_id: thought.id,
          }),
        );
        assert.equal(
          (await callOp(c, 'locks.release', { network_id: net, lock_id: lockRow.id })).isError,
          undefined,
        );

        // ---- attachments ----
        const att = toolJson<{ id: string }>(
          await callOp(c, 'attachments.add', {
            network_id: net,
            owner_type: 'thought',
            owner_id: thought.id,
            kind: 'url',
            url: 'https://example.org/doc',
            title: 'Документ',
          }),
        );
        const found = toolJson<{ data: unknown[] }>(
          await callOp(c, 'attachments.search', { network_id: net, q: 'example' }),
        );
        assert.ok(found.data.length >= 1);
        assert.equal(
          (
            await callOp(
              c,
              'attachments.removeOwner',
              { network_id: net, attachment_id: att.id, owner_type: 'thought', owner_id: thought.id },
              true,
            )
          ).isError,
          undefined,
        );

        // ---- activity ----
        const rolled = toolJson<{ removed: number; kept: number }>(
          await callOp(c, 'activity.rollup', { network_id: net, until_ms: 0 }),
        );
        assert.equal(typeof rolled.removed, 'number');

        // ---- layers ----
        const layer = toolJson<{ id: string }>(
          await callOp(c, 'layers.create', { network_id: net, title: 'Сквозной слой' }),
        );
        assert.equal((await callOp(c, 'layers.diff', { network_id: net, layer_id: layer.id })).isError, undefined);
        assert.equal(
          (await callOp(c, 'layers.diff_doc', { network_id: net, layer_id: layer.id })).isError,
          undefined,
        );
        const renamed = toolJson<{ title: string }>(
          await callOp(c, 'layers.update', { network_id: net, layer_id: layer.id, title: 'Сквозной слой v2' }),
        );
        assert.equal(renamed.title, 'Сквозной слой v2');
        assert.equal(
          (await callOp(c, 'layers.merge', { network_id: net, layer_id: layer.id }, true)).isError,
          undefined,
        );

        // Отдельный слой — под удаление (после merge исходного уже нет).
        const layer2 = toolJson<{ id: string }>(
          await callOp(c, 'layers.create', { network_id: net, title: 'Слой на удаление' }),
        );
        assert.equal(
          (await callOp(c, 'layers.delete', { network_id: net, layer_id: layer2.id }, true)).isError,
          undefined,
        );

        // ---- thoughts (read) ----
        assert.equal(
          (await callOp(c, 'thoughts.path', { network_id: net, from_id: ctx.homeId, to_id: thought.id }))
            .isError,
          undefined,
        );
        assert.equal(
          (await callOp(c, 'thoughts.mentions', { network_id: net, thought_id: thought.id })).isError,
          undefined,
        );
        assert.equal(
          (await callOp(c, 'thoughts.backlinks', { network_id: net, thought_id: thought.id })).isError,
          undefined,
        );
        assert.equal(
          (await callOp(c, 'thoughts.deletion_check', { network_id: net, thought_ids: [thought.id] }))
            .isError,
          undefined,
        );
        assert.equal(
          (
            await callOp(c, 'thoughts.mentions_scan', {
              network_id: net,
              text: 'текст без упоминаний',
              use_synonyms: true,
            })
          ).isError,
          undefined,
        );

        // ---- properties.remove / usage_clear ----
        // `properties.remove` по реальному свойству-связи покрыт в
        // `mcp-tools.test.ts` (переведён на `etn.ops`); здесь — `usage_clear`.
        // 0.17.2 (аудит): операция меняет чужие мысли и в физической ветке
        // необратима — деструктивная, без `confirm` отвергается.
        const noConfirmUsage = await callOp(c, 'usage_clear', {
          network_id: net,
          thought_id: thought.id,
        });
        assert.equal(noConfirmUsage.isError, true, 'usage_clear без confirm — ошибка');
        assert.match(toolText(noConfirmUsage), /confirm: true is required/);
        const cleared = toolJson<{ cleared: number }>(
          await callOp(c, 'usage_clear', { network_id: net, thought_id: thought.id }, true),
        );
        assert.equal(cleared.cleared, 0);

        // ---- export ----
        const exported = toolJson<{ format: string; content: string }>(
          await callOp(c, 'export.subgraph', { network_id: net, seed_ids: [thought.id], radius: 0 }),
        );
        assert.equal(exported.format, 'markdown');
        assert.equal(typeof exported.content, 'string');

        // ---- trash ----
        await callOp(
          c,
          'thoughts.delete',
          { network_id: net, thought_id: thought.id },
          true,
        );
        const trash = toolJson<{ thoughts: unknown[] }>(
          await callOp(c, 'trash.list', { network_id: net }),
        );
        assert.ok(Array.isArray(trash.thoughts));
        assert.equal((await callOp(c, 'trash.purge', { network_id: net }, true)).isError, undefined);

        // ---- comments.delete ----
        const withComment = await createThoughtViaWrite(c, net, {
          title: 'С комментарием',
          comment: { body_md: 'временный комментарий' },
        });
        await c.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: net, thought_id: withComment.id },
        });
        const commentId = toolJson<{ permanent: { id: string } | null }>(
          await c.callTool({
            name: 'etn.comments.get',
            arguments: { network_id: net, thought_id: withComment.id },
          }),
        ).permanent?.id;
        assert.ok(typeof commentId === 'string');
        assert.equal(
          (await callOp(c, 'comments.delete', { network_id: net, comment_id: commentId }, true)).isError,
          undefined,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops: допакованные действия d379e091 (trash / links.restore / properties.resolve / ontology.delete)', async () => {
    const ctx = await buildMcpContext();
    let net2Id: string | null = null;
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      const c = handle.client;
      const net = ctx.networkId;
      try {
        // ---- thoughts.trash: в корзину и обратно (обратимо, без confirm) ----
        const thought = await createThoughtViaWrite(c, net, {
          title: 'Корзина через ops',
          link: { direction: 'parent', target_thought_id: ctx.homeId },
        });
        assert.equal(
          (
            await callOp(c, 'thoughts.trash', {
              network_id: net,
              thought_id: thought.id,
              trashed: true,
            })
          ).isError,
          undefined,
        );
        const trash = toolJson<{ thoughts: Array<{ id: string }> }>(
          await callOp(c, 'trash.list', { network_id: net }),
        );
        assert.ok(trash.thoughts.some((t) => t.id === thought.id), 'мысль должна быть в корзине');
        assert.equal(
          (
            await callOp(c, 'thoughts.trash', {
              network_id: net,
              thought_id: thought.id,
              trashed: false,
            })
          ).isError,
          undefined,
        );

        // ---- links.restore: связь-свойство в корзину и обратно ----
        const source = await createThoughtViaWrite(c, net, { title: 'Источник связи' });
        const target = await createThoughtViaWrite(c, net, { title: 'Цель связи' });
        const linkId = toolJson<{ link_id: string }>(
          await c.callTool({
            name: 'etn.properties.add',
            arguments: {
              network_id: net,
              owner_type: 'thought',
              owner_id: source.id,
              key: 'Потомки',
              value: target.id,
            },
          }),
        ).link_id;
        // 0.14.1: корзину создаём явной командой корзины — умное удаление
        // цели в основе физическое (ADR a967d865).
        updateLink(
          openNetworkDb(ctx.dataDir, net),
          linkId,
          { marked_for_deletion: true },
          undefined,
          ctx.adminId,
        );
        assert.equal(
          (await callOp(c, 'links.restore', { network_id: net, link_id: linkId })).isError,
          undefined,
        );

        // ---- properties.resolve: служебный резолв cross_network_ref ----
        // Целевая мысль — во ВТОРОЙ сети. Значение-адрес пишем ЧЕСТНО через
        // `etn.thoughts.write` (свойство вида `cross_network_ref`, задача
        // 7849008a): запись делает живой резолв цели и заполняет снапшот имени.
        // Прямой вставки в БД больше не нужно — разделённый с чтением столбец
        // `value_text` чинится в `storageColumn` (ошибка 052c84b2). Здесь же
        // проверяется действие `properties.resolve` над записанным значением.
        const net2 = await new NetworkServiceImpl(ctx.sys, ctx.dataDir, createLogger('silent')).createNetwork(
          ctx.adminId,
          'Вторая сеть (resolve)',
        );
        net2Id = net2.id;
        const targetIn2 = await createThoughtViaWrite(c, net2.id, { title: 'Цель во второй сети' });

        // Реестр: свойство `cross_network_ref` и его привязка к типу владельца
        // (иначе `setPropertyValue` отвергнет значение как внетиповое).
        const ontol = toolJson<{ properties?: Array<{ id: string }> }>(
          await c.callTool({
            name: 'etn.ontology.write',
            arguments: {
              network_id: net,
              thought_types: [{ ref: 'xt', name: 'XRefHolder' }],
              properties: [{ ref: 'xr', name: 'кросс-ссылка', value_type: 'cross_network_ref' }],
              type_properties: [{ owner: 'thought_type', type_ref: 'xt', property_ref: 'xr' }],
            },
          }),
        );
        assert.ok(ontol.properties?.[0]?.id, 'свойство cross_network_ref не создано');

        const address = formatCrossNetworkAddress(net2.id, targetIn2.id);
        const holder = await createThoughtViaWrite(c, net, {
          title: 'Владелец ссылки',
          type: 'XRefHolder',
          properties: { 'кросс-ссылка': address },
        });

        // Чтение записанного значения: карточка владельца отдаёт разобранную
        // кросс-ссылку (адрес + снапшот имени, без вскрытия чужой базы).
        const holderCard = toolJson<{
          properties: Array<{
            property_name?: string;
            value?: Array<{ network_id?: string; thought_id?: string; unresolved?: boolean }>;
          }>;
        }>(
          await c.callTool({ name: 'etn.thoughts.get', arguments: { network_id: net, thought_id: holder.id } }),
        );
        const stored = holderCard.properties.find((p) => p.property_name === 'кросс-ссылка')?.value;
        assert.equal(stored?.length, 1, 'карточка владельца должна отдать одну кросс-ссылку');
        assert.equal(stored[0]?.network_id, net2.id);
        assert.equal(stored[0]?.thought_id, targetIn2.id);
        assert.equal(stored[0]?.unresolved, false);

        const resolvedRaw = await callOp(c, 'properties.resolve', {
          network_id: net,
          owner_type: 'thought',
          owner_id: holder.id,
          key: 'кросс-ссылка',
        });
        const resolved = toolJson<{ values: Array<{ title_snapshot: string; unresolved: boolean }> }>(
          resolvedRaw,
        );
        assert.equal(resolved.values.length, 1, 'резолв должен вернуть одно значение');
        assert.equal(resolved.values[0]!.unresolved, false, toolText(resolvedRaw));
        assert.equal(resolved.values[0]!.title_snapshot, 'Цель во второй сети');

        // ---- ontology.delete: confirm-отказ и успех с confirm ----
        const typeToDelete = toolJson<{ thought_types: Array<{ id: string }> }>(
          await c.callTool({
            name: 'etn.ontology.write',
            arguments: { network_id: net, thought_types: [{ ref: 'dt', name: 'DeleteMeType' }] },
          }),
        ).thought_types[0]!;

        const refused = await callOp(c, 'ontology.delete', {
          network_id: net,
          kind: 'thought_type',
          id: typeToDelete.id,
        });
        assert.equal(refused.isError, true, 'деструктив без confirm должен быть отвергнут');
        assert.match(toolText(refused), /VALIDATION_ERROR/);
        assert.match(toolText(refused), /confirm/);

        const deleted = await callOp(
          c,
          'ontology.delete',
          { network_id: net, kind: 'thought_type', id: typeToDelete.id },
          true,
        );
        assert.equal(deleted.isError, undefined, toolText(deleted));
        assert.equal(toolJson<{ deleted: boolean }>(deleted).deleted, true);
      } finally {
        await handle.close();
      }
    } finally {
      if (net2Id !== null) closeNetworkDb(net2Id);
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
const SELF_SOURCE_SKELETON_HASH = 'ed8851e590504da7';
const SELF_SOURCE_ANCHORS: ReadonlyArray<{ name: string; hash: string }> = [
  { name: 'etn.guide без topic отдаёт реестр ≤ 20 КБ и перечисляет все действия', hash: '4c33d1f597ec266a' },
  { name: 'networks.list: постоянный инструмент назван в реестре, строк снятия нет (20c704a7)', hash: '16e93ed9f7cf40f7' },
  { name: 'export.subgraph: пометка read-only условная — с destination изменяющее (7fe66e8e)', hash: '3e508b64b0040cff' },
  { name: 'thoughts.copy_subtree: тема гайда называет все коды предупреждений (e1b5daa0)', hash: '93d72a8d44370a2a' },
  { name: 'layers.discard: effects оговаривает живое владение вложения (2d9cb755)', hash: '708a61ef18e210b9' },
  { name: 'etn.guide { topic } отдаёт инструкцию, неизвестный topic → VALIDATION_ERROR', hash: '8057cd3953d3a0e2' },
  { name: 'etn.ops: неизвестное действие → VALIDATION_ERROR со списком допустимых', hash: 'b7035bb41fff2078' },
  { name: 'etn.ops: деструктивное без confirm → VALIDATION_ERROR, с confirm проходит', hash: '43e246cd66f1e5d5' },
  { name: 'etn.ops: невалидные params дают каноническую VALIDATION_ERROR действия', hash: '8b536de2d891b585' },
  { name: 'etn.ops: каждая группа действий исполняется через диспетчер', hash: '770398d7b720bb9c' },
  { name: 'etn.ops: допакованные действия d379e091 (trash / links.restore / properties.resolve / ontology.delete)', hash: '72d23f74c990b23a' },
];
/* self-source-anchors:end */
selfSourceAnchorSuite(import.meta.url, 'mcp-ops-guide.test.ts', SELF_SOURCE_SKELETON_HASH, SELF_SOURCE_ANCHORS);
