/**
 * Регресс ошибки 6b28226d (0.16.1): при заведении карточки с типизированной
 * связью в графе остаётся РОВНО одно ребро — с `type_id`.
 *
 * Диагностика 0.16.1: дефект в серверном коде не воспроизводится — батч
 * `etn.thoughts.write` пишет связи одной фазой (`thought-write-service.ts`,
 * phase 3) и передаёт тип сразу в `createLink`, безтипового довеска рядом не
 * появляется. В живой сети такие пары возникали двухшаговой записью агента
 * (structural-родитель батчем, типизированное «затрагивает» — отдельным
 * вызовом через 6–9 с). Тест-сторож фиксирует поведение сервера: если
 * безтиповое ребро снова появится рядом с типизированным — регресс.
 *
 * С 0.17.2 (задача b6c867d4) связи ставятся значением свойства-связи:
 * прямое имя (`name_forward`) даёт ребро «мысль → цель», обратное
 * (`name_reverse`) — «цель → мысль», структурное свойство «Родители» —
 * нетипизированное ребро. Поле `links[]` MCP-схемой больше не принимается.
 * Доменный путь `McpThoughtWriteParams.links` (`thought-write-service.ts`,
 * фаза 3) остаётся внутренним контрактом: направление ребра, `target_ref`,
 * постоянный комментарий и свойства ребра покрыты прямым вызовом
 * `writeThoughts` ниже.
 *
 * Skipped when the `better-sqlite3` native binding is unavailable.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

import { createInMemoryNetworkDb, openNetworkDb } from '../src/db/network-db.js';
import { listComments } from '../src/domain/comment-service.js';
import { getLink } from '../src/domain/link-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import {
  createNetworkProperty,
  createTypeProperty,
  getPropertyValues,
} from '../src/domain/property-service.js';
import { createThought } from '../src/domain/thought-service.js';
import { writeThoughts } from '../src/domain/thought-write-service.js';
import {
  buildMcpContext,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
  type McpTestContext,
  type WriteToolResult,
} from './mcp-helpers.js';

/** Актор прямых доменных вызовов (как в mcp-activity.test.ts). */
const USER = 'test-user';

interface LinkRow {
  id: string;
  source_id: string;
  target_id: string;
  type_id: string | null;
}

/** Все рёбра между парой мыслей в основе (в любом направлении). */
function linksBetween(ctx: McpTestContext, leftId: string, rightId: string): LinkRow[] {
  const ndb = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
  return ndb
    .prepare(
      `SELECT id, source_id, target_id, type_id FROM links
        WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)`,
    )
    .all(leftId, rightId, rightId, leftId) as LinkRow[];
}

describe(
  'thoughts.write: карточка с типизированной связью даёт одно ребро (6b28226d)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('свойство-связь — ровно одно ребро с type_id, прямое/обратное имя и structural', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          // Свойство-связь создаётся вместе со своим типом связи: прямое имя
          // «затрагивает» — сторона источника, обратное «затронуто в» — цель.
          const linkProp = createNetworkProperty(
            base,
            {
              name: 'затрагивает',
              value_type: 'link',
              name_forward: 'затрагивает',
              name_reverse: 'затронуто в',
            },
            USER,
          );
          const linkTypeId = (linkProp.config as { link_type_id: string }).link_type_id;

          // Цель-существующая мысль для сценария с прямым именем свойства.
          const target = await callWrite(agent.client, ctx.networkId, [
            { ref: 't', thought: { title: 'Регресс: существующая цель' } },
          ]);
          const targetId = target.items[0]!.id;

          const childCard = await callWrite(agent.client, ctx.networkId, [
            {
              ref: 's',
              thought: { title: 'Регресс: карточка child' },
              properties: { затрагивает: targetId },
            },
          ]);
          const childSourceId = childCard.items[0]!.id;
          assert.equal(
            childCard.items[0]!.properties?.['затрагивает']?.added?.length,
            1,
            'батч вернул ровно одно добавленное ребро',
          );
          const childEdges = linksBetween(ctx, childSourceId, targetId);
          assert.equal(childEdges.length, 1, 'в графе ровно одно ребро, без безтипового дубля');
          assert.equal(childEdges[0]!.type_id, linkTypeId, 'ребро несёт тип «затрагивает»');
          assert.equal(childEdges[0]!.source_id, childSourceId);
          assert.equal(childEdges[0]!.target_id, targetId);

          // Обратное имя свойства (`name_reverse`) адресует ребро от цели
          // батча к карточке — безтипового довеска рядом быть не должно.
          const parentCard = await callWrite(agent.client, ctx.networkId, [
            {
              ref: 'p',
              thought: { title: 'Регресс: карточка parent' },
              properties: { 'затронуто в': 'c' },
            },
            { ref: 'c', thought: { title: 'Регресс: родитель из батча' } },
          ]);
          const parentThoughtId = parentCard.items[0]!.id;
          const batchParentId = parentCard.items[1]!.id;
          assert.equal(
            parentCard.items[0]!.properties?.['затронуто в']?.added?.length,
            1,
            'обратное имя свойства дало одно ребро',
          );
          const parentEdges = linksBetween(ctx, parentThoughtId, batchParentId);
          assert.equal(parentEdges.length, 1, 'ребро через обратное имя тоже без дубля');
          assert.equal(parentEdges[0]!.type_id, linkTypeId);
          assert.equal(parentEdges[0]!.source_id, batchParentId);
          assert.equal(parentEdges[0]!.target_id, parentThoughtId);

          // Контроль: структурное свойство «Родители» — это structural-родитель
          // (одно ребро с `type_id: null`), а не дубль типизированного.
          const structural = await callWrite(agent.client, ctx.networkId, [
            {
              ref: 'n',
              thought: { title: 'Регресс: structural-потомок' },
              properties: { Родители: targetId },
            },
          ]);
          const structuralId = structural.items[0]!.id;
          const structuralEdges = linksBetween(ctx, structuralId, targetId);
          assert.equal(structuralEdges.length, 1, 'structural-связь ровно одна');
          assert.equal(structuralEdges[0]!.type_id, null, 'у structural-ребра типа нет');
          assert.equal(structuralEdges[0]!.source_id, targetId);
          assert.equal(structuralEdges[0]!.target_id, structuralId);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('local_refs в значении свойства-связи — тоже ровно одно ребро с type_id', async () => {
      const ctx = await buildMcpContext();
      try {
        const agent = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const base = openNetworkDb(ctx.dataDir, ctx.networkId, undefined, BASE_LAYER_ID);
          const linkProp = createNetworkProperty(
            base,
            {
              name: 'затрагивает',
              value_type: 'link',
              name_forward: 'затрагивает',
              name_reverse: 'затронуто в',
            },
            USER,
          );
          const linkTypeId = (linkProp.config as { link_type_id: string }).link_type_id;
          const anchor = await callWrite(agent.client, ctx.networkId, [
            { ref: 'anchor', thought: { title: 'Регресс: якорь local_refs' } },
          ]);
          const anchorId = anchor.items[0]!.id;

          // `local_refs` называет СУЩЕСТВУЮЩУЮ мысль; ссылка в значении
          // свойства-связи резолвится по этому имени наравне с `ref` батча.
          const res = await agent.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              local_refs: { anchor: anchorId },
              thoughts: [
                {
                  ref: 'card',
                  thought: { title: 'Регресс: карточка через local_refs' },
                  properties: { затрагивает: 'anchor' },
                },
              ],
            },
          });
          assert.equal(res.isError, undefined, toolText(res));
          const written = toolJson<WriteToolResult>(res);
          const cardId = written.items[0]!.id;
          assert.equal(
            written.items[0]!.properties?.['затрагивает']?.added?.length,
            1,
            'local_refs-связь дала одно ребро',
          );

          const edges = linksBetween(ctx, cardId, anchorId);
          assert.equal(edges.length, 1, 'в графе ровно одно ребро, безтипового дубля нет');
          assert.equal(edges[0]!.type_id, linkTypeId, 'ребро несёт тип «затрагивает»');
          assert.equal(edges[0]!.source_id, cardId);
          assert.equal(edges[0]!.target_id, anchorId);
        } finally {
          await agent.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);

/**
 * Прямой доменный тест внутреннего контракта `links[]` (замечание проверки
 * 0.17.2): MCP-схема поле больше не принимает, но `writeThoughts` продолжает
 * его исполнять — направление, `target_ref`, постоянный комментарий ребра и
 * свойства ребра обязаны оставаться покрытыми. Через MCP это не проверить:
 * здесь только домен, без сессии и фасада.
 */
describe(
  'thoughts.write (домен): links[] — направление и знание ребра (b6c867d4)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('direction parent/child, target_ref, постоянный комментарий и свойства ребра', () => {
      const ndb = createInMemoryNetworkDb();
      try {
        const lt = createLinkType(
          ndb,
          { name_forward: 'затрагивает', name_reverse: 'затронуто в' },
          USER,
        );
        createTypeProperty(ndb, 'link_type', lt.id, { key: 'вес', value_type: 'number' }, USER);
        const existing = createThought(ndb, { title: 'Существующая цель' }, USER);

        const result = writeThoughts(
          ndb,
          {
            network_id: 'in-memory',
            thoughts: [
              {
                ref: 'card',
                thought: { title: 'Карточка с ребром' },
                links: [
                  {
                    direction: 'child',
                    target_id: existing.id,
                    type_id: lt.id,
                    properties: { вес: 7 },
                    comment: { body_md: 'почему это ребро' },
                  },
                ],
              },
              {
                ref: 'newTarget',
                thought: { title: 'Новая цель' },
                links: [{ direction: 'parent', target_ref: 'card' }],
              },
            ],
          },
          USER,
        );

        const cardId = result.items[0]!.id;
        const newTargetId = result.items[1]!.id;

        // direction: child — цель становится потомком карточки, эхо ребра
        // несёт id постоянного комментария и id значения свойства.
        const childEcho = result.items[0]!.links?.[0];
        assert.ok(childEcho !== undefined, 'эхо ребра direction child отсутствует');
        const childLink = getLink(ndb, childEcho.id);
        assert.notEqual(childLink, null, 'ребро direction child не создано');
        assert.equal(childLink?.source_id, cardId, 'direction child: источник — карточка');
        assert.equal(childLink?.target_id, existing.id, 'direction child: цель — target_id');
        assert.equal(childLink?.type_id, lt.id, 'ребро несёт переданный type_id');

        const permanent = listComments(ndb, 'link', childLink!.id).find(
          (comment) => comment.kind === 'permanent',
        );
        assert.ok(permanent !== undefined, 'постоянный комментарий ребра не записан');
        assert.equal(permanent.body_md, 'почему это ребро');
        assert.equal(childEcho.comment?.id, permanent.id, 'эхо называет id комментария ребра');

        const edgeProps = getPropertyValues(ndb, 'link', childLink!.id);
        const weight = edgeProps.find((value) => value.property_name === 'вес');
        assert.ok(weight !== undefined, 'свойство ребра не записано');
        assert.equal(weight.value, 7);
        assert.equal(childEcho.properties?.['вес']?.id, weight.id, 'эхо называет id значения свойства');

        // direction: parent — карточка становится потомком цели; `target_ref`
        // разрешается в мысль того же батча, литерал не пишется.
        const parentEcho = result.items[1]!.links?.[0];
        assert.ok(parentEcho !== undefined, 'эхо ребра direction parent отсутствует');
        const parentLink = getLink(ndb, parentEcho.id);
        assert.notEqual(parentLink, null, 'ребро direction parent не создано');
        assert.equal(parentLink?.source_id, cardId, 'direction parent: источник — цель');
        assert.equal(
          parentLink?.target_id,
          newTargetId,
          'direction parent: target_ref разрешён в новую мысль батча',
        );
        assert.equal(parentLink?.type_id, null, 'без type — нетипизированное ребро');
      } finally {
        ndb.close();
      }
    });
  },
);
