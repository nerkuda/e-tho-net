/**
 * MCP-фасад: хронология у связи запрещена (ошибка 4fecb0c6, ADR 45f3d9a4,
 * решение заказчика 16.12.2026).
 *
 * У MCP нет отдельного инструмента создания комментария: хроника пишется
 * только батчем `etn.thoughts.write` (`chronicle[]`) и адресует МЫСЛЬ, а
 * единственный пишущий путь комментария ребра — `etn.ops links.comment` —
 * пишет ТОЛЬКО постоянный комментарий. Общий доменный запрет (создание и
 * привязка хроники к связи) стоит на входе `comment-service`, которым
 * пользуются оба фасада; здесь закрепляется MCP-поверхность: попытка
 * провести хронологию в комментарий ребра отклоняется, записи у связи не
 * появляются, а хроника мысли и постоянный комментарий ребра работают.
 *
 * Пропускается, если нативный биндинг `better-sqlite3` недоступен.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { openNetworkDb } from '../src/db/network-db.js';
import {
  addChronicleViaWrite,
  buildMcpContext,
  callOp,
  callWrite,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolText,
} from './mcp-helpers.js';

describe(
  'MCP: хронология у связи запрещена (ошибка 4fecb0c6)',
  nativeAvailable() ? {} : { skip: 'better-sqlite3 native binding unavailable' },
  () => {
    it('links.comment не принимает хронику; хроника мысли работает', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const a = await callWrite(handle.client, ctx.networkId, [
            { ref: 'a', thought: { title: 'MCP A' } },
          ]);
          const aId = a.items[0]!.id;
          // Структурная связь — значением свойства-связи; id ребра — в эхе.
          const b = await callWrite(handle.client, ctx.networkId, [
            { ref: 'b', thought: { title: 'MCP B' }, properties: { Родители: aId } },
          ]);
          const linkId = b.items[0]!.properties?.['Родители']?.added?.[0]?.link_id;
          assert.ok(linkId !== undefined, 'ребро создано и его id в эхе');

          // Единственный MCP-путь хроники — `chronicle[]` у мысли — работает.
          const chrono = await addChronicleViaWrite(
            handle.client,
            ctx.networkId,
            aId,
            'хроника мысли',
          );
          assert.ok(chrono.id !== '');

          // Попытка провести `kind: "chronological"` в комментарий ребра:
          // строгий контракт `links.comment` отвергает неизвестное поле, и
          // запись не создаётся.
          const attempt = await callOp(handle.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: linkId,
            body_md: 'хроно связи',
            kind: 'chronological',
          });
          assert.equal(attempt.isError, true, 'попытка создать хронику у связи отклонена');
          assert.match(toolText(attempt), /VALIDATION_ERROR/);

          // Постоянный комментарий ребра MCP пишет штатно (ADR 45f3d9a4).
          const permanent = await callOp(handle.client, 'links.comment', {
            network_id: ctx.networkId,
            link_id: linkId,
            body_md: 'зачем эта связь',
          });
          assert.equal(permanent.isError, undefined, toolText(permanent));

          const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
          try {
            const linkRows = ndb
              .prepare(
                `SELECT kind FROM comments_v
                  WHERE owner_type = 'link' AND owner_id = ? ORDER BY kind`,
              )
              .all(linkId) as Array<{ kind: string }>;
            assert.deepEqual(
              linkRows.map((r) => r.kind),
              ['permanent'],
              'у связи только постоянный комментарий — отклонённая хроника не записана',
            );
            const chronoRows = ndb
              .prepare(
                `SELECT COUNT(*) AS n FROM comments_v
                  WHERE owner_type = 'thought' AND owner_id = ? AND kind = 'chronological'`,
              )
              .get(aId) as { n: number };
            assert.equal(chronoRows.n, 1, 'хроника мысли на месте');
          } finally {
            ndb.close();
          }
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });
  },
);
