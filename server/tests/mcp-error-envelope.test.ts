/**
 * Конверт ошибок MCP на проводе (задача f886ab0e, аудит 12.12.2026).
 *
 * Симптом ошибки db23eb57: ветки MCP-фасада бросали самодельный
 * `new Error('ETN error [CODE]: …')` вместо `EtnError`. `etnErrorText`
 * (`src/mcp/context.ts`) распознаёт только `EtnError`, поэтому агент видел
 * `Unexpected error: ETN error [NOT_FOUND]: …`: двойной префикс, потерянные
 * `details` и сломанный машиночитаемый код.
 *
 * Тесты гоняются против production-фасада через in-memory transport — агент
 * видит ровно тот текст, что и в живом вызове: `ETN error [CODE]`, без
 * `Unexpected error:`, `Details: {…}` с исходными полями. Покрыты обе ветки
 * задачи (`etn.comments.get` с неизвестным id, `etn.comments.edit` без
 * постоянного комментария) и подтверждённые аналоги (`etn.ops
 * comments.delete`, ресурс `etn.link`).
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  callOp,
  toolText,
} from './mcp-helpers.js';
import type { ClientCallToolResult } from './mcp-helpers.js';

/** `Details: {…}` из канонического конверта; `null` — блока нет. */
function parseDetails(text: string): Record<string, unknown> | null {
  const match = /\nDetails: (\{[^\n]*\})/.exec(text);
  return match === null ? null : (JSON.parse(match[1]!) as Record<string, unknown>);
}

/**
 * Проверить канонический конверт: код, отсутствие сырого префикса и
 * сохранённые `details`.
 */
function assertEnvelope(
  result: ClientCallToolResult,
  expectedCode: string,
  expectedDetails: Record<string, unknown>,
): void {
  assert.equal(result.isError, true, toolText(result));
  const text = toolText(result);
  assert.ok(
    text.startsWith(`ETN error [${expectedCode}]: `),
    `ожидали канонический конверт, получили: ${text}`,
  );
  assert.ok(
    !text.includes('Unexpected error'),
    `текст не должен нести сырой префикс: ${text}`,
  );
  const details = parseDetails(text);
  assert.ok(details !== null, `details потеряны: ${text}`);
  for (const [key, value] of Object.entries(expectedDetails)) {
    assert.equal(details[key], value, `details.${key} должен сохраниться: ${text}`);
  }
}

describe('MCP: конверт ошибок — EtnError на проводе (f886ab0e)', { skip: !nativeAvailable() }, () => {
  it('etn.comments.get с неизвестным comment_id → ETN error [NOT_FOUND] с details', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const unknownId = randomUUID();
        const result = await handle.client.callTool({
          name: 'etn.comments.get',
          arguments: { network_id: ctx.networkId, comment_id: unknownId },
        });
        assertEnvelope(result, 'NOT_FOUND', { comment_id: unknownId });
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.comments.edit без постоянного комментария → ETN error [NOT_FOUND] с details', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Мысль без постоянного комментария: создаётся только заголовком.
        const bare = await createThoughtViaWrite(handle.client, ctx.networkId, {
          title: 'Мысль без постоянного комментария',
        });
        const result = await handle.client.callTool({
          name: 'etn.comments.edit',
          arguments: {
            network_id: ctx.networkId,
            thought_id: bare.id,
            ops: [{ op: 'append', text: 'хвост' }],
          },
        });
        assertEnvelope(result, 'NOT_FOUND', { thought_id: bare.id });
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('etn.ops comments.delete с неизвестным comment_id → ETN error [NOT_FOUND] с details', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const unknownId = randomUUID();
        const result = await callOp(
          handle.client,
          'comments.delete',
          { network_id: ctx.networkId, comment_id: unknownId },
          true,
        );
        assertEnvelope(result, 'NOT_FOUND', { comment_id: unknownId });
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ресурс etn.link с неизвестным link_id → ETN error [NOT_FOUND] с details', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const unknownId = randomUUID();
        await assert.rejects(
          () =>
            handle.client.readResource({
              uri: `etn://networks/${ctx.networkId}/links/${unknownId}`,
            }),
          (err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            assert.match(message, /ETN error \[NOT_FOUND\]: link /, message);
            assert.ok(!message.includes('Unexpected error'), message);
            const details = parseDetails(message);
            assert.ok(details !== null, `details потеряны: ${message}`);
            assert.equal(details.link_id, unknownId);
            return true;
          },
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
