/**
 * `etn.thoughts.write` (задача 053751b5, 0.7.2) — батч-запись связанных
 * единиц знания одной транзакцией. Покрывает:
 *   * базовый сценарий — 3 мысли со связями через `ref` в значениях свойств;
 *   * цикл `A → B → A` через `ref` свойства-связи;
 *   * валидацию: неизвестный ref, повторяющийся `ref`, превышение
 *     лимита, XOR thought_id/thought;
 *   * `on_duplicate: fail | reuse | update`;
 *   * `chronicle[]` (append-only), `comment`, `properties`, `attachments`;
 *   * отказ снятому `links` (0.17.2, задача b6c867d4);
 *   * свойство-связь в ответе — `id: null`, скаляр — непустой id (5a50f906);
 *   * транзакционный откат — частичный успех невозможен;
 *   * HOME-мысль не деактивируется через `active: false`;
 *   * ключ свойства не из реестра → NOT_FOUND;
 *   * резолв `type` по имени;
 *   * одна строка `audit_log` на ВЕСЬ вызов (а не по одной на сущность);
 *   * `etn.how_to_write_batch` prompt.
 *
 * Bootstrap — `mcp-helpers.ts`.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
  MCP_MAX_THOUGHTS_PER_WRITE,
} from '@etn/shared';

import {
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { openNetworkDb } from '../src/db/network-db.js';
import { closeWritePool, configureWritePool } from '../src/db/write-pool.js';
import { getLink, updateLink } from '../src/domain/link-service.js';
import { createThoughtType } from '../src/domain/thought-type-service.js';
import { createLinkType } from '../src/domain/link-type-service.js';
import {
  createTypeProperty,
  createNetworkProperty,
  getLinkPropertyValues,
  getPropertyValues,
} from '../src/domain/property-service.js';

interface WriteItemResult {
  ref: string | null;
  thought_id: string | null;
  id: string;
  version: number;
  thought_action: 'created' | 'updated' | 'reused';
  matched_on: 'title' | 'synonym' | 'partial' | null;
  duplicate_candidates?: Array<{
    id: string;
    title: string;
    matched_on: 'title' | 'synonym' | 'partial';
    matched_synonym?: string;
    type_id: string | null;
    parent_title: string | null;
  }>;
  comment?: { id: string; version: number; action: 'created' | 'updated' };
  chronicle?: Array<{ id: string; version: number }>;
  properties?: Record<
    string,
    {
      id: string | null;
      targets?: string[];
      added?: Array<{
        target_id: string;
        link_id: string;
        comment_id: string | null;
        created: boolean;
        restored: boolean;
      }>;
      removed?: Array<{
        target_id: string;
        link_id: string;
        action: 'deleted' | 'trashed';
      }>;
    }
  >;
  links?: Array<{
    id: string;
    version: number;
    properties?: Record<string, { id: string | null }>;
    comment?: { id: string; version: number };
  }>;
  attachments?: Array<{ id: string }>;
  warnings: Array<Record<string, unknown>>;
}

interface WriteResult {
  items: WriteItemResult[];
  warnings: Array<Record<string, unknown>>;
  layer: { id: string; title: string };
  request_id?: string;
}

describe('etn.thoughts.write (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('creates 3 thoughts with links via property refs in one batch', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a',
                thought: { title: 'A — корневая мысль' },
                comment: { body_md: 'Описание A' },
                properties: { 'Потомки': 'b' },
              },
              {
                ref: 'b',
                thought: { title: 'B — подчинена A' },
                comment: { body_md: 'Описание B' },
                properties: { 'Потомки': 'c' },
              },
              {
                ref: 'c',
                thought: { title: 'C — подчинена B' },
                comment: { body_md: 'Описание C' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items.length, 3);
        assert.equal(data.items[0]?.ref, 'a');
        assert.equal(data.items[0]?.thought_action, 'created');
        assert.equal(data.items[0]?.comment?.action, 'created');
        assert.equal(data.items[1]?.thought_action, 'created');
        assert.equal(data.items[2]?.thought_action, 'created');
        // Each item carries its own link-property echo; A→B and B→C were
        // requested, so items[0] and items[1] each added one target.
        assert.equal(
          data.items[0]?.properties?.['Потомки']?.added?.length,
          1,
          'A must have 1 outgoing link',
        );
        assert.equal(
          data.items[1]?.properties?.['Потомки']?.added?.length,
          1,
          'B must have 1 outgoing link',
        );
        assert.equal(data.items[2]?.properties?.['Потомки'], undefined, 'C must have 0 outgoing links');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('ответ не проецирует внутренний канал thought_snapshots (d2b7bde8)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'snap', thought: { title: 'Форма ответа d2b7bde8' } },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<Record<string, unknown>>(result);
        assert.deepEqual(
          Object.keys(data).sort(),
          ['items', 'layer', 'request_id', 'warnings'],
          'ответ etn.thoughts.write несёт только публичные ключи',
        );
        assert.equal(
          Object.prototype.hasOwnProperty.call(data, 'thought_snapshots'),
          false,
          'внутренний канал thought_snapshots не проецируется в MCP-ответ',
        );
        assert.equal(
          toolText(result).includes('thought_snapshots'),
          false,
          'сериализованный ответ не содержит thought_snapshots',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('resolves property refs regardless of declaration order (target earlier or later)', async () => {
    // Фаза 2 создаёт все мысли батча, значения свойств-связей резолвятся в
    // фазе 2.5 — поэтому и «target объявлен позже», и «target объявлен раньше»
    // (форма воспроизведения ошибки 436ab571: первый элемент — цель,
    // последующие ссылаются на его ref) обязаны проходить.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const laterTarget = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              // source объявлен ПЕРВЫМ, target — позже по массиву.
              { ref: 'src-fwd', thought: { title: 'Fwd source' }, properties: { 'Потомки': 'dst-fwd' } },
              { ref: 'dst-fwd', thought: { title: 'Fwd target' } },
            ],
          },
        });
        assert.equal(laterTarget.isError, undefined, toolText(laterTarget));
        const fwd = toolJson<WriteResult>(laterTarget);
        assert.equal(
          fwd.items[0]?.properties?.['Потомки']?.added?.length,
          1,
          'forward ref must create the link',
        );

        const earlierTarget = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              // target объявлен ПЕРВЫМ, ссылки на него — позже (форма ошибки).
              { ref: 'dst-back', thought: { title: 'Back target' } },
              { ref: 'src-a', thought: { title: 'Back source A' }, properties: { 'Потомки': 'dst-back' } },
              { ref: 'src-b', thought: { title: 'Back source B' }, properties: { 'Родители': 'dst-back' } },
            ],
          },
        });
        assert.equal(earlierTarget.isError, undefined, toolText(earlierTarget));
        const back = toolJson<WriteResult>(earlierTarget);
        assert.equal(back.items[0]?.properties, undefined, 'target itself has no outgoing link');
        assert.equal(
          back.items[1]?.properties?.['Потомки']?.added?.length,
          1,
          'backward child ref must create the link',
        );
        assert.equal(
          back.items[2]?.properties?.['Родители']?.added?.length,
          1,
          'backward parent ref must create the link',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('resolves property refs against `local_refs` (HOME alias)', async () => {
    // Regression for error 3058c264: `local_refs` lets the caller name an
    // existing thought (e.g. HOME) once and reference it from a link property
    // value instead of pasting its uuid everywhere.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            local_refs: { home_ref: ctx.homeId },
            thoughts: [
              {
                ref: 'child_a',
                thought: { title: 'local_refs — ребёнок A' },
                properties: { 'Родители': 'home_ref' },
              },
              {
                ref: 'child_b',
                thought: { title: 'local_refs — ребёнок B' },
                properties: { 'Родители': 'home_ref' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items.length, 2);
        for (const item of data.items) {
          assert.equal(item.thought_action, 'created');
          assert.equal(
            item.properties?.['Родители']?.added?.length,
            1,
            'each child must reference HOME through its parent property',
          );
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects a local_refs key that collides with a thoughts[].ref', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            local_refs: { shared: ctx.homeId },
            thoughts: [
              {
                ref: 'shared',
                thought: { title: 'конфликт local_refs vs thoughts[].ref' },
              },
            ],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.match(text, /duplicate ref in batch/i);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('handles a cycle A→B→A via property refs without infinite recursion', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a',
                thought: { title: 'Цикл A' },
                properties: { 'Потомки': 'b' },
              },
              {
                ref: 'b',
                thought: { title: 'Цикл B' },
                properties: { 'Потомки': 'a' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]?.properties?.['Потомки']?.added?.length, 1, 'A must have 1 outgoing link');
        assert.equal(data.items[1]?.properties?.['Потомки']?.added?.length, 1, 'B must have 1 outgoing link');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects an unknown property ref before the transaction', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a',
                thought: { title: 'A' },
                properties: { 'Потомки': 'unknown' },
              },
            ],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('unknown'), `expected "unknown" in error: ${text}`);
        assert.ok(text.includes('VALIDATION_ERROR'), `expected VALIDATION_ERROR: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects an unknown top-level key (the removed links) with VALIDATION_ERROR (ea4581c5)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Симптом ошибки ea4581c5: параметр на ВЕРХНЕМ уровне вызова вместо
        // своего места — раньше давал тихий успех. С 0.17.2 (задача b6c867d4)
        // `links` снят с инструмента и как ключ элемента, и как ключ корня:
        // строгая схема обязана назвать его в `details.fields`.
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            links: [{ direction: 'child', target_id: ctx.homeId }],
            thoughts: [{ ref: 'a', thought: { title: 'A' } }],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(text.includes('links'), `expected offending field in error: ${text}`);
        assert.ok(text.includes('fields'), `expected details.fields in error: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects an unknown nested key (links inside comment) with VALIDATION_ERROR (8b76e94e)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Симптом ошибки 8b76e94e: `links` внутри `comment` молча терялись —
        // вызов успешен, `links: []`. Теперь вложенный неизвестный ключ
        // отвергается так же, как верхнеуровневый.
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a',
                thought: { title: 'Nested strict A' },
                comment: {
                  body_md: 'Текст',
                  links: [{ direction: 'child', target_id: ctx.homeId }],
                },
              },
            ],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(text.includes('links'), `expected offending nested key in error: ${text}`);
        assert.ok(text.includes('fields'), `expected details.fields in error: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('still accepts documented top-level keys (network_id/local_refs/thoughts)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            local_refs: { home_ref: ctx.homeId },
            thoughts: [
              { ref: 'a', thought: { title: 'Strict-ok A' }, properties: { 'Родители': 'home_ref' } },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const json = toolJson<{
          items: Array<{ id: string; properties?: Record<string, { added?: unknown[] }> }>;
        }>(result);
        assert.equal(json.items.length, 1);
        assert.equal(json.items[0]!.properties?.['Родители']?.added?.length, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects a duplicate ref within the batch', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'dup', thought: { title: 'A' } },
              { ref: 'dup', thought: { title: 'B' } },
            ],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.ok(text.includes('duplicate ref'), text);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Ошибка f87ca85d: `ref` новой мысли — на уровне элемента `thoughts[]`,
  // рядом с блоком `thought`. Прежняя ошибка схемы («Неизвестные поля: ref»)
  // не подсказывала правильное место, и вызовы падали дважды подряд.
  it('rejects `ref` inside the `thought` block with a correct-place hint (f87ca85d)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought: { title: 'ref внутри блока', ref: 'a' } }],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(
          text.includes('item level'),
          `expected correct-place hint for ref: ${text}`,
        );
        assert.ok(text.includes('"ref": "a"'), `expected correct example: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects a `thought` item without `ref` with a hint where to declare it (f87ca85d)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought: { title: 'Без ref' } }],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(
          text.includes('item level'),
          `expected correct-place hint for ref: ${text}`,
        );
        assert.ok(text.includes('"ref": "a"'), `expected correct example: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('informative VALIDATION_ERROR when thoughts arrives as a string (a64c66f7)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Симптом ошибки a64c66f7: крупный/экранированный payload приходил как
        // `thoughts`-строка и отвергался неинформативно. Теперь — явный
        // VALIDATION_ERROR с полем, полученным типом, лимитом и подсказкой.
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: { network_id: ctx.networkId, thoughts: '[{"ref":"a"}]' },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(text.includes('thoughts') && text.includes('array'), text);
        assert.ok(text.includes('string'), `expected received type in error: ${text}`);
        assert.ok(
          text.includes(String(MCP_MAX_THOUGHTS_PER_WRITE)),
          `expected per-batch limit in error: ${text}`,
        );
        assert.ok(text.includes('how_to_write_batch'), `expected how_to hint: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects oversize batch with VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Build (limit + 1) items, each with a thought. Zod rejects at the
        // input-schema layer (`Too big: expected array to have <=50 items`).
        const oversized = Array.from({ length: MCP_MAX_THOUGHTS_PER_WRITE + 1 }, (_, i) => ({
          ref: `r${i}`,
          thought: { title: `Oversized ${i}` },
        }));
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: { network_id: ctx.networkId, thoughts: oversized },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        // Either Zod (`Too big`) or our service-level check
        // (`exceeds the per-batch limit`) is acceptable — both are
        // VALIDATION_ERROR before the transaction.
        assert.ok(
          text.includes('Too big') || text.includes(`${MCP_MAX_THOUGHTS_PER_WRITE}`),
          text,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('on_duplicate: fail returns DUPLICATE with candidates', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Seed once
        const seed = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'seed', thought: { title: 'Уникальная мысль' } }],
          },
        });
        assert.equal(seed.isError, undefined, toolText(seed));
        // Now try with on_duplicate: fail
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'x', thought: { title: 'Уникальная мысль' }, on_duplicate: 'fail' },
            ],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.ok(text.includes('DUPLICATE') || text.includes('duplicate'), text);
        // Кандидаты — в той же compact-форме, что и `find_duplicates`: без
        // визуальных полей (мелкий дефект 0.8.3).
        const details = JSON.parse(text.slice(text.indexOf('Details: ') + 'Details: '.length)) as {
          candidates: Array<Record<string, unknown>>;
        };
        const candidate = details.candidates[0];
        assert.ok(candidate, 'в details.candidates есть кандидат');
        assert.equal(candidate.title, 'Уникальная мысль');
        for (const visual of ['fg_color', 'bg_color', 'font_bold', 'font_italic', 'font_underline', 'font_strike']) {
          assert.ok(!(visual in candidate), `кандидат не несёт визуальное поле ${visual}`);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('on_duplicate: reuse attaches to the existing thought', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const seed = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'seed', thought: { title: 'Переиспользуемая' } }],
          },
        });
        const seedData = toolJson<WriteResult>(seed);
        const seedId = seedData.items[0]!.id;
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'reuse',
                thought: { title: 'Переиспользуемая' },
                on_duplicate: 'reuse',
                comment: { body_md: 'дописанный комментарий' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]?.id, seedId);
        assert.equal(data.items[0]?.thought_action, 'reused');
        assert.equal(data.items[0]?.matched_on, 'title');
        assert.equal(data.items[0]?.comment?.action, 'created');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('on_duplicate: update patches title and synonyms', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'seed', thought: { title: 'Обновляемая', synonyms: ['старый'] } },
            ],
          },
        });
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'upd',
                thought: { title: 'Обновляемая', synonyms: ['новый'] },
                on_duplicate: 'update',
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]?.thought_action, 'updated');
        assert.ok(data.items[0]?.matched_on === 'title', 'expected matched_on=title');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Задача bf9f46bd: гейт дублей блокирует создание только при точном
  // совпадении названия/литерального синонима ТОГО ЖЕ типа; частичное и
  // wildcard-совпадение создают мысль и возвращают кандидатов.
  it('не блокирует создание по частичному совпадению — кандидат в duplicate_candidates', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const seed = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'seed', thought: { title: 'Конкуренты 1С' } }],
            },
          }),
        );
        const seedId = seed.items[0]!.id;

        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'new', thought: { title: 'Конкуренты' } }],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]!.thought_action, 'created');
        assert.notEqual(data.items[0]!.id, seedId, 'новая мысль создана, старая не тронута');
        const cand = data.items[0]!.duplicate_candidates?.[0];
        assert.ok(cand, 'кандидат присутствует в ответе');
        assert.equal(cand.id, seedId);
        assert.equal(cand.matched_on, 'partial');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('блокирует точное совпадение с синонимом того же типа; reuse работает с этой мыслью', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const seed = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                { ref: 'seed', thought: { title: 'Слои изменений', synonyms: ['слои'] } },
              ],
            },
          }),
        );
        const seedId = seed.items[0]!.id;

        const blocked = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'dup', thought: { title: 'слои' } }],
          },
        });
        assert.equal(blocked.isError, true, 'точный синоним того же типа — блокирующий дубль');

        const reused = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'reuse', thought: { title: 'слои' }, on_duplicate: 'reuse' },
            ],
          },
        });
        assert.equal(reused.isError, undefined, toolText(reused));
        const data = toolJson<WriteResult>(reused);
        assert.equal(data.items[0]!.id, seedId);
        assert.equal(data.items[0]!.thought_action, 'reused');
        assert.equal(data.items[0]!.matched_on, 'synonym');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('синоним-маска не блокирует создание (bf9f46bd)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const seed = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                { ref: 'seed', thought: { title: 'Слои изменений', synonyms: ['layer*'] } },
              ],
            },
          }),
        );
        const seedId = seed.items[0]!.id;

        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'new', thought: { title: 'layering' } }],
          },
        });
        assert.equal(result.isError, undefined, 'маска layer* не должна перехватывать ввод');
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]!.thought_action, 'created');
        assert.notEqual(data.items[0]!.id, seedId);
        const cand = data.items[0]!.duplicate_candidates?.find((c) => c.id === seedId);
        assert.ok(cand, 'маска попала в кандидаты, но не заблокировала');
        assert.equal(cand.matched_on, 'synonym');
        assert.equal(cand.matched_synonym, 'layer*');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('явный thought_id пишется всегда, даже при коллизии названия (bf9f46bd)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                { ref: 'a', thought: { title: 'Первая' } },
                { ref: 'b', thought: { title: 'Вторая' } },
              ],
            },
          }),
        );
        const bId = created.items[1]!.id;

        const renamed = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'r', thought_id: bId, title: 'Первая' }],
          },
        });
        assert.equal(renamed.isError, undefined, toolText(renamed));
        const data = toolJson<WriteResult>(renamed);
        assert.equal(data.items[0]!.id, bId, 'запись ушла в указанную мысль');
        assert.equal(data.items[0]!.thought_action, 'updated');
        assert.equal(data.items[0]!.duplicate_candidates, undefined, 'явный id — без автоподбора');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('chronicle[] appends entries without overwriting', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const first = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'hist',
                thought: { title: 'История' },
                chronicle: [{ body_md: 'запись 1' }],
              },
            ],
          },
        });
        assert.equal(first.isError, undefined, toolText(first));
        const firstData = toolJson<WriteResult>(first);
        const second = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                thought_id: firstData.items[0]!.id,
                chronicle: [{ body_md: 'запись 2' }, { body_md: 'запись 3' }],
              },
            ],
          },
        });
        assert.equal(second.isError, undefined, toolText(second));
        const secondData = toolJson<WriteResult>(second);
        assert.equal(secondData.items[0]?.chronicle?.length, 2);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects the removed item-level `links` with VALIDATION_ERROR and details.fields (0.17.2)', async () => {
    // Параметр `links[]` снят с `etn.thoughts.write` (задача b6c867d4,
    // требование 8cc693c7): связь ставится значением свойства-связи, а не
    // техническим адресом ребра. Строгая схема обязана явно назвать поле.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a',
                thought: { title: 'A с параметром links' },
                properties: { 'Потомки': 'b' },
                links: [{ direction: 'child', target_ref: 'b' }],
              },
              { ref: 'b', thought: { title: 'B' } },
            ],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(text.includes('links'), `expected offending field in error: ${text}`);
        assert.ok(text.includes('fields'), `expected details.fields in error: ${text}`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('attachments[] — creates URL and file attachments', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'with-files',
                thought: { title: 'С вложениями' },
                attachments: [
                  { kind: 'url', url: 'https://example.com/spec', title: 'спека' },
                ],
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]?.attachments?.length, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rolls back the whole batch when one item fails', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'good1', thought: { title: 'Good 1' } },
              { ref: 'good2', thought: { title: 'Good 2' } },
              {
                ref: 'bad',
                thought: { title: 'Bad' },
                properties: { 'Потомки': 'never-declared' },
              },
            ],
          },
        });
        assert.equal(result.isError, true, 'expected VALIDATION_ERROR');
        const text = toolText(result);
        assert.ok(
          text.includes('never-declared') || text.includes('VALIDATION_ERROR'),
          text,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('HOME thought cannot be deactivated via active: false', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: ctx.homeId, active: false }],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.ok(text.includes('PROTECTED'), text);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Ошибка 2a679270-75cb-41c6-9c2c-d079f85ca831: MCP-схема допускала
  // `thought_id` и `thought` вместе (refine «хотя бы одно»), а домен
  // (`validateEnvelope`) требует ровно одно. Теперь схема отвергает
  // комбинацию ДО домена — с внятным сообщением, а не неожиданным отказом.
  it('rejects thought_id + thought in one item at the schema level', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 't1', thought: { title: 'XOR-цель' } }],
          },
        });
        assert.notEqual(created.isError, true, toolText(created));
        const thoughtId = (JSON.parse(toolText(created)) as { items: Array<{ id: string }> })
          .items[0]!.id;

        const both = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, thought: { title: 'патч' } }],
          },
        });
        assert.equal(both.isError, true, 'thought_id + thought must be rejected');
        const text = toolText(both);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
        assert.ok(text.includes('exactly one of thought_id or thought'), text);

        // Ни один из двух должен быть тоже отвергнут — «ровно одно».
        const neither = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'empty' }],
          },
        });
        assert.equal(neither.isError, true, 'neither thought_id nor thought must be rejected');
        assert.ok(
          toolText(neither).includes('exactly one of thought_id or thought'),
          toolText(neither),
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Bug faf56a02-e884-488b-9b7b-39dfd5d5b275:
  // item-level `active` (absorbed from `etn.thoughts.set_active`) must
  // toggle the existing thought's `active` flag even without a nested
  // `thought` patch.
  it('item-level `active` toggles the addressed thought without a nested `thought`', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // 1. create a thought
        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 't1', thought: { title: 'Активная-через-MCP' } }],
          },
        });
        assert.notEqual(created.isError, true, toolText(created));
        const createdJson = JSON.parse(toolText(created)) as { items: Array<{ id: string }> };
        const thoughtId = createdJson.items[0]!.id;

        // 2. toggle off with item-level active: false (no nested thought)
        const off = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, active: false }],
          },
        });
        assert.notEqual(off.isError, true, toolText(off));
        const offJson = JSON.parse(toolText(off)) as {
          items: Array<{ thought_action: string }>;
        };
        assert.equal(offJson.items[0]!.thought_action, 'updated');

        // 3. verify via get
        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const gotJson = JSON.parse(toolText(got)) as { active: boolean };
        assert.equal(gotJson.active, false);

        // 4. toggle on with item-level active: true
        await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, active: true }],
          },
        });
        const got2 = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const gotJson2 = JSON.parse(toolText(got2)) as { active: boolean };
        assert.equal(gotJson2.active, true);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('item-level `title`/`synonyms` rename the addressed thought without a nested `thought`', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 't1', thought: { title: 'Имя-до-MCP', synonyms: ['старый'] } },
            ],
          },
        });
        assert.notEqual(created.isError, true, toolText(created));
        const createdJson = JSON.parse(toolText(created)) as { items: Array<{ id: string }> };
        const thoughtId = createdJson.items[0]!.id;

        // Bug 870c0c0d: item-level title/synonyms must reach the addressed
        // thought even without a nested `thought` block.
        const renamed = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ thought_id: thoughtId, title: 'Имя-после-MCP', synonyms: ['новый'] }],
          },
        });
        assert.notEqual(renamed.isError, true, toolText(renamed));
        const renamedJson = JSON.parse(toolText(renamed)) as {
          items: Array<{ thought_action: string }>;
        };
        assert.equal(renamedJson.items[0]!.thought_action, 'updated');

        const got = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: thoughtId },
        });
        const gotJson = JSON.parse(toolText(got)) as { title: string; synonyms: string[] };
        assert.equal(gotJson.title, 'Имя-после-MCP');
        assert.deepEqual(gotJson.synonyms, ['новый']);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Bug 21cbafb8-254b-42e3-a884-3832a3cf6ab5: item-level
  // title/synonyms/type_id/type are read only for a `thought_id` item. With a
  // `thought` block they must be rejected, not silently dropped.
  it('rejects item-level title/synonyms/type together with a `thought` block', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        for (const offender of [
          { title: 'B' },
          { synonyms: ['s'] },
          { type: 'ADR' },
          { type_id: null },
        ]) {
          const res = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'n1', thought: { title: 'A' }, ...offender }],
            },
          });
          assert.equal(res.isError, true, `must reject ${JSON.stringify(offender)}`);
          const text = toolText(res);
          assert.ok(text.includes('VALIDATION_ERROR'), text);
          assert.ok(text.includes('thought_id'), text);
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Bug 21cbafb8: item-level `active` stays valid together with `thought` —
  // applied to the created thought, with priority over `thought.active`.
  it('item-level `active` applies to a new thought and wins over `thought.active`', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // inactive via item-level active: false
        const off = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'n1', thought: { title: 'Неактуальная-при-создании' }, active: false },
            ],
          },
        });
        assert.notEqual(off.isError, true, toolText(off));
        const offId = (JSON.parse(toolText(off)) as { items: Array<{ id: string }> }).items[0]!.id;
        const gotOff = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: offId },
        });
        assert.equal((JSON.parse(toolText(gotOff)) as { active: boolean }).active, false);

        // item-level priority: thought.active=true, item-level active=false
        const priority = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'n2', thought: { title: 'Приоритет-item-level', active: true }, active: false },
            ],
          },
        });
        assert.notEqual(priority.isError, true, toolText(priority));
        const pid = (JSON.parse(toolText(priority)) as { items: Array<{ id: string }> }).items[0]!
          .id;
        const gotPriority = await handle.client.callTool({
          name: 'etn.thoughts.get',
          arguments: { network_id: ctx.networkId, thought_id: pid },
        });
        assert.equal(
          (JSON.parse(toolText(gotPriority)) as { active: boolean }).active,
          false,
          'item-level active must win over thought.active',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('property key not in the registry → VALIDATION_ERROR (0.14.1)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'p',
                thought: { title: 'Свойство не из реестра' },
                properties: { 'не-существующее-свойство-12345': 'значение' },
              },
            ],
          },
        });
        assert.equal(result.isError, true);
        const text = toolText(result);
        assert.ok(text.includes('VALIDATION_ERROR'), text);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('свойство-связь в ответе отдаёт id: null, а не пустую строку (5a50f906)', async () => {
    // Симптом: `items[i].properties["<связь>"].id === ""`, хотя ребро создано;
    // у скалярного свойства id заполнен. Свойство-связь — проекция рёбер, у неё
    // нет строки `property_values`, поэтому id честно `null`.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Онтология: тип-носитель + скаляр «Статус» + свойство-связь; всё одним батчем.
        const ontology = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            thought_types: [{ ref: 'bearer', name: 'TEST 0.8.4 — носитель' }],
            properties: [
              { ref: 'status', name: 'Статус', value_type: 'text' },
              {
                ref: 'rel',
                name: 'TEST 0.8.4 — фикс-связь',
                value_type: 'link',
                name_forward: 'TEST 0.8.4 связь прямая',
                name_reverse: 'TEST 0.8.4 связь обратная',
              },
            ],
            type_properties: [
              { owner: 'thought_type', type_ref: 'bearer', property_ref: 'status' },
              { owner: 'thought_type', type_ref: 'bearer', property_ref: 'rel' },
            ],
          },
        });
        assert.equal(ontology.isError, undefined, toolText(ontology));

        // Свойство-связь хранит не входной `name`, а display-имя стороны
        // типа связи (требование 38eaa15c) — ключом для записи берём
        // фактическое имя из реестра.
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const linkProp = ndb
          .prepare("SELECT name FROM properties_v WHERE value_type = 'link'")
          .get() as { name: string } | undefined;
        assert.ok(linkProp !== undefined, 'link property must be registered');
        const linkKey = linkProp.name;

        // Цель связи — обычная мысль.
        const target = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'target', thought: { title: 'TEST 0.8.4 — цель связи' } }],
            },
          }),
        );
        const targetId = target.items[0]!.id;

        // Носитель со скаляром и свойством-связью в одном ответе.
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'owner',
                thought: { title: 'TEST 0.8.4 — носитель связи', type: 'TEST 0.8.4 — носитель' },
                properties: {
                  'Статус': 'готово',
                  [linkKey]: targetId,
                },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        const props = data.items[0]?.properties ?? {};
        const ownerId = data.items[0]!.id;

        // Скаляр — id строки property_values (непустой).
        const scalarId = props['Статус']?.id;
        assert.equal(typeof scalarId, 'string', `scalar id must be a string: ${JSON.stringify(props)}`);
        assert.notEqual(scalarId, '', 'scalar property id must not be empty');

        // Свойство-связь — `null`, и точно не пустая строка.
        assert.ok(linkKey in props, `link property missing in response: ${JSON.stringify(props)}`);
        assert.equal(
          props[linkKey]?.id,
          null,
          `link property id must be null, got ${JSON.stringify(props[linkKey])}`,
        );
        // Осмысленное эхо (17cc0d54): `{id: null}` дополнен итоговым набором
        // целей, иначе нельзя убедиться, что ребро встало, без перечитывания.
        assert.deepEqual(
          props[linkKey]?.targets,
          [targetId],
          `link property targets must echo the target id, got ${JSON.stringify(props[linkKey])}`,
        );

        // Ребро действительно создано (ответ не врёт об отсутствии записи).
        // Направление ребра зависит от стороны привязки — проверяем оба конца.
        const edge = ndb
          .prepare(
            `SELECT COUNT(*) AS c FROM links_v
             WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)`,
          )
          .get(ownerId, targetId, targetId, ownerId) as { c: number };
        assert.equal(edge.c, 1, 'the link property edge must exist');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('значение свойства-связи в `properties` принимает `ref` батча (93bc46bb)', async () => {
    // Симптом: «каталог + сущность с Родителями→ref каталога» одним вызовом
    // отвергался `referenced thought cat-pub does not exist` — значения
    // `properties` трактовались как готовые id. Теперь значение свойства-связи,
    // равное объявленному ref, резолвится в фазе 2.5.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // 1) Каталог объявлен первым, сущность ссылается на его ref.
        const catFirst = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'cat-pub', thought: { title: 'TEST 93bc46bb — каталог публикаций' } },
              {
                ref: 'ent-publications',
                thought: { title: 'TEST 93bc46bb — сущность' },
                properties: { 'Родители': 'cat-pub' },
              },
            ],
          },
        });
        assert.equal(catFirst.isError, undefined, toolText(catFirst));
        const data = toolJson<WriteResult>(catFirst);
        const catId = data.items[0]!.id;
        const entId = data.items[1]!.id;
        assert.deepEqual(
          data.items[1]!.properties?.['Родители']?.targets,
          [catId],
          `link property must echo the resolved catalog id: ${JSON.stringify(data.items[1]!.properties)}`,
        );

        // 2) Обратный порядок: сущность объявлена раньше каталога (forward ref).
        const entFirst = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'ent-fwd',
                thought: { title: 'TEST 93bc46bb — сущность fwd' },
                properties: { 'Родители': 'cat-fwd' },
              },
              { ref: 'cat-fwd', thought: { title: 'TEST 93bc46bb — каталог fwd' } },
            ],
          },
        });
        assert.equal(entFirst.isError, undefined, toolText(entFirst));
        const fwd = toolJson<WriteResult>(entFirst);
        const catFwdId = fwd.items[1]!.id;
        assert.deepEqual(
          fwd.items[0]!.properties?.['Родители']?.targets,
          [catFwdId],
          `forward-ref link property must resolve too: ${JSON.stringify(fwd.items[0]!.properties)}`,
        );

        // Ребро «Родители» действительно создано (структурная связь, любой конец).
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const edge = ndb
          .prepare(
            `SELECT COUNT(*) AS c FROM links_v
              WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)`,
          )
          .get(catId, entId, entId, catId) as { c: number };
        assert.equal(edge.c, 1, 'the «Родители» edge must exist');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('properties: display-имя стороны свойства-связи + ref (93bc46bb, круг 2)', async () => {
    // Блокер круга 1: резолв ref признавал свойство-связь только по каноническому
    // имени реестра, а фаза 2 принимает её и по display-имени стороны привязки
    // (`resolveDefinition`, пути 1/3) — так ключи и отдают карточки. Значение под
    // display-ключом ref'ом не признавалось → исходный симптом.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const ontology = await handle.client.callTool({
          name: 'etn.ontology.write',
          arguments: {
            network_id: ctx.networkId,
            thought_types: [{ ref: 'bearer', name: 'TEST 93bc46bb2 — носитель' }],
            properties: [
              {
                ref: 'relT',
                name: 'TEST 93bc46bb2-T',
                value_type: 'link',
                name_forward: 'TEST 93bc46bb2-T вперед',
                name_reverse: 'TEST 93bc46bb2-T назад',
              },
              {
                ref: 'relS',
                name: 'TEST 93bc46bb2-S',
                value_type: 'link',
                name_forward: 'TEST 93bc46bb2-S вперед',
                name_reverse: 'TEST 93bc46bb2-S назад',
              },
              { ref: 'scalar', name: 'TEST 93bc46bb2 — метка', value_type: 'text' },
            ],
            type_properties: [
              { owner: 'thought_type', type_ref: 'bearer', property_ref: 'relT', side: 'target' },
              { owner: 'thought_type', type_ref: 'bearer', property_ref: 'relS', side: 'source' },
              { owner: 'thought_type', type_ref: 'bearer', property_ref: 'scalar' },
            ],
          },
        });
        assert.equal(ontology.isError, undefined, toolText(ontology));

        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'src', thought: { title: 'TEST 93bc46bb2 — источник' } },
              { ref: 'dst', thought: { title: 'TEST 93bc46bb2 — приёмник' } },
              { ref: 'label-ref', thought: { title: 'TEST 93bc46bb2 — цель метки' } },
              {
                ref: 'b',
                thought: { title: 'TEST 93bc46bb2 — носитель', type: 'TEST 93bc46bb2 — носитель' },
                properties: {
                  // side target → направление in → display-ключ = name_reverse.
                  'TEST 93bc46bb2-T назад': 'src',
                  // side source → направление out → display-ключ = name_forward.
                  'TEST 93bc46bb2-S вперед': 'dst',
                  // Скаляр, текст которого совпал с именем ref, — НЕ переписывается.
                  'TEST 93bc46bb2 — метка': 'label-ref',
                },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        const srcId = data.items[0]!.id;
        const dstId = data.items[1]!.id;
        const bearerId = data.items[3]!.id;
        const bearerProps = data.items[3]!.properties ?? {};
        assert.deepEqual(
          bearerProps['TEST 93bc46bb2-T назад']?.targets,
          [srcId],
          `target-side display key must resolve the ref: ${JSON.stringify(bearerProps)}`,
        );
        assert.deepEqual(
          bearerProps['TEST 93bc46bb2-S вперед']?.targets,
          [dstId],
          `source-side display key must resolve the ref: ${JSON.stringify(bearerProps)}`,
        );

        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        // Оба ребра созданы (направление: relT — in, relS — out; проверяем пару концов).
        for (const [a, b] of [
          [srcId, bearerId],
          [dstId, bearerId],
        ] as Array<[string, string]>) {
          const c = ndb
            .prepare(
              `SELECT COUNT(*) AS c FROM links_v
                WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)`,
            )
            .get(a, b, b, a) as { c: number };
          assert.equal(c.c, 1, `edge between ${a} and ${b} must exist`);
        }
        // Скаляр остался текстом, а не id'ом.
        const stored = ndb
          .prepare(
            `SELECT pv.value_text AS v FROM property_values_v pv
               JOIN properties_v p ON p.id = pv.property_id
              WHERE pv.owner_id = ? AND p.name = ?`,
          )
          .get(bearerId, 'TEST 93bc46bb2 — метка') as { v: string } | undefined;
        assert.equal(stored?.v, 'label-ref', 'scalar text equal to a ref name must stay verbatim');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('property ref резолвится и для существующей мысли; нерезолвимый ref — явная ошибка (2a3be0f3)', async () => {
    // Симптом (не подтвердился на текущем коде — закрепляем контракт): элемент
    // с `thought_id` и значением свойства-связи — ref'ом новой мысли батча —
    // не должен молча терять ребро; нерезолвимый ref — явная ошибка.
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const seed = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'src', thought: { title: 'TEST 2a3be0f3 — существующий источник' } }],
            },
          }),
        );
        const existingId = seed.items[0]!.id;

        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              // Источник — СУЩЕСТВУЮЩАЯ мысль, цель — ref новой мысли батча.
              {
                thought_id: existingId,
                properties: { 'Потомки': 'new-one' },
              },
              { ref: 'new-one', thought: { title: 'TEST 2a3be0f3 — новая цель' } },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]!.id, existingId);
        assert.equal(
          data.items[0]!.properties?.['Потомки']?.added?.length,
          1,
          'the link must be created, not silently dropped',
        );
        const newId = data.items[1]!.id;

        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const edge = ndb
          .prepare(
            `SELECT COUNT(*) AS c FROM links_v
              WHERE (source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?)`,
          )
          .get(existingId, newId, newId, existingId) as { c: number };
        assert.equal(edge.c, 1, 'the edge from the existing thought must exist');

        // Нерезолвимый ref на элементе-правке — явная ошибка вызова.
        const ghost = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { thought_id: existingId, properties: { 'Потомки': 'ghost' } },
            ],
          },
        });
        assert.equal(ghost.isError, true, 'an unresolvable ref must fail loudly');
        assert.match(toolText(ghost), /ghost/, 'the error must name the offending ref');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('обязательное свойство-связь, заполненное в том же вызове, не даёт ложного REQUIRED_PROPERTY_MISSING (6f5812a3)', async () => {
    // Симптом: warnings считались в фазе 2 (upsertThoughtBundle), ДО записи
    // верхнеуровневых значений свойств, поэтому обязательное свойство-связь,
    // поставленное в том же батче, считалось незаполненным. Теперь warnings
    // пересчитываются по итоговому состоянию карточки.
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const lt = createLinkType(
        ndb,
        { name_forward: 'TEST 6f5812a3 затрагивает', name_reverse: 'TEST 6f5812a3 затронут' },
        ctx.adminId,
      );
      const type = createThoughtType(ndb, { name: 'TEST 6f5812a3 грабли' }, ctx.adminId);
      createTypeProperty(
        ndb,
        'thought_type',
        type.id,
        {
          key: 'TEST 6f5812a3 затрагивает',
          value_type: 'link',
          required: true,
          config: { link_type_id: lt.id, direction: 'out' },
        },
        ctx.adminId,
      );

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const target = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ ref: 'target', thought: { title: 'TEST 6f5812a3 цель' } }],
            },
          }),
        );
        const targetId = target.items[0]!.id;

        const result = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                {
                  ref: 'g',
                  thought: { title: 'TEST 6f5812a3 грабля', type_id: type.id },
                  // Обязательное свойство заполняется в том же вызове.
                  properties: {
                    'TEST 6f5812a3 затрагивает': targetId,
                  },
                },
              ],
            },
          }),
        );
        assert.deepEqual(
          result.items[0]!.warnings,
          [],
          `no warnings expected when the required link is filled in the same call: ${JSON.stringify(result.items[0]!.warnings)}`,
        );
        assert.deepEqual(result.warnings, [], 'aggregated warnings must be empty too');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('resolves type/link type by name', async () => {
    const ctx = await buildMcpContext();
    try {
      // Use the same connection the MCP server will pick up — do not close.
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const t = createThoughtType(
        ndb,
        {
          name: 'ADR',
          icon: '📐',
          description: 'architecture decision record',
        },
        ctx.adminId,
      );
      void t;
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'adr',
                thought: { title: 'ADR by name', type: 'ADR' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('comments.upsert scenario via comment — permanent comment is created/updated', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Create + comment
        const first = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'cmt', thought: { title: 'С комментарием' }, comment: { body_md: 'v1' } },
            ],
          },
        });
        const firstData = toolJson<WriteResult>(first);
        // Update thought + comment via thought_id
        const second = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                thought_id: firstData.items[0]!.id,
                comment: { body_md: 'v2' },
              },
            ],
          },
        });
        const secondData = toolJson<WriteResult>(second);
        assert.equal(secondData.items[0]?.comment?.action, 'updated');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('через write-пул: ответ и аудит те же, запись исполнил воркер', async () => {
    // Задача c8920d04: батч `etn.thoughts.write` идёт через write-пул, когда он
    // настроен. Клиентский контракт не меняется: те же items, тот же аудит и
    // журнал, но транзакцию и журнал делает воркер, а события публикует главный
    // поток после коммита.
    const ctx = await buildMcpContext();
    const pool = configureWritePool({ size: 1, taskTimeoutMs: 30_000 });
    assert.ok(pool !== null, 'процессный пул настроен');
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const before = (
          ctx.rawDb
            .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?`)
            .get('etn.thoughts.write', ctx.networkId) as { c: number }
        ).c;
        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              { ref: 'p1', thought: { title: 'Pooled P1' } },
              {
                ref: 'p2',
                thought: { title: 'Pooled P2' },
                comment: { body_md: 'текст P2' },
                properties: { 'Потомки': 'p1' },
              },
            ],
          },
        });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items.length, 2);
        assert.ok(
          data.items.every((i) => i.thought_action === 'created'),
          'обе мысли созданы',
        );
        // Ребро отдаётся эхом свойства-связи объявившего его элемента (p2).
        assert.equal(data.items[1]?.properties?.['Потомки']?.added?.length, 1, 'связь записана');

        // Ответ вернулся командой воркера, а не главного потока.
        assert.ok(pool.stats().completed >= 1, 'задача исполнена воркером');

        const after = (
          ctx.rawDb
            .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?`)
            .get('etn.thoughts.write', ctx.networkId) as { c: number }
        ).c;
        assert.equal(after - before, 1, 'ровно одна строка аудитлога на батч');

        // Журнал активности сети заполнен воркером (data.db сети).
        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const activity = ndb
          .prepare(`SELECT COUNT(*) AS c FROM activity_log WHERE network_id = ?`)
          .get(ctx.networkId) as { c: number };
        assert.ok(activity.c >= 3, `журнал заполнен (строк: ${activity.c})`);
      } finally {
        await handle.close();
      }
    } finally {
      await closeWritePool();
      await closeMcpContext(ctx);
    }
  });

  it('через write-пул: два параллельных ADD в одно свойство не теряют цели', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      const prop = createNetworkProperty(
        ndb,
        {
          name: 'параллельный add cd67777c',
          value_type: 'link',
          name_forward: 'параллельный add cd67777c',
          name_reverse: 'параллельный add cd67777c обратно',
        },
        ctx.adminId,
      );
      const ltId = prop.config?.link_type_id as string;
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      const pool = configureWritePool({ size: 2, taskTimeoutMs: 30_000 });
      assert.ok(pool !== null, 'процессный пул настроен');
      try {
        const seed = toolJson<WriteResult>(
          await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                { ref: 'o', thought: { title: 'Пул-владелец ADD' } },
                { ref: 'a', thought: { title: 'Пул-цель ADD A' } },
                { ref: 'b', thought: { title: 'Пул-цель ADD B' } },
              ],
            },
          }),
        );
        const ownerId = seed.items[0]!.id;
        const t1 = seed.items[1]!.id;
        const t2 = seed.items[2]!.id;
        const add = (targetId: string) =>
          handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                {
                  thought_id: ownerId,
                  properties: { 'параллельный add cd67777c': targetId },
                },
              ],
            },
          });

        const [first, second] = await Promise.all([add(t1), add(t2)]);
        assert.equal(first.isError, undefined, toolText(first));
        assert.equal(second.isError, undefined, toolText(second));
        const key = 'параллельный add cd67777c';
        const firstEcho = toolJson<WriteResult>(first).items[0]!.properties?.[key];
        const secondEcho = toolJson<WriteResult>(second).items[0]!.properties?.[key];
        assert.equal(firstEcho?.added?.length, 1);
        assert.equal(secondEcho?.added?.length, 1);
        assert.equal(firstEcho?.added?.[0]?.created, true);
        assert.equal(secondEcho?.added?.[0]?.created, true);

        // ADD соседней транзакции не теряется: в живом наборе обе цели.
        assert.deepEqual(
          getLinkPropertyValues(ndb, 'thought', ownerId, ltId, 'out')
            .map((v) => v.target_id)
            .sort(),
          [t1, t2].sort(),
        );
        assert.ok(pool.stats().completed >= 2, 'обе задачи исполнены воркерами');
      } finally {
        await handle.close();
      }
    } finally {
      await closeWritePool();
      await closeMcpContext(ctx);
    }
  });

  it('writes ONE audit row for the entire batch', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // `audit_log` lives in `_system.db` (one global table per network).
        // ctx.rawDb is the raw system-DB handle exposed by buildMcpContext.
        const before = (
          ctx.rawDb
            .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?`)
            .get('etn.thoughts.write', ctx.networkId) as { c: number }
        ).c;
        await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                ref: 'a1',
                thought: { title: 'Audit A1' },
                properties: { 'Потомки': 'a2' },
              },
              {
                ref: 'a2',
                thought: { title: 'Audit A2' },
                properties: { 'Потомки': 'a3' },
              },
              { ref: 'a3', thought: { title: 'Audit A3' } },
            ],
          },
        });
        const after = (
          ctx.rawDb
            .prepare(`SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?`)
            .get('etn.thoughts.write', ctx.networkId) as { c: number }
        ).c;
        // ONE row, not three.
        assert.equal(after - before, 1, 'etn.thoughts.write must add exactly 1 audit row');
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('exposes the etn.how_to_write_batch prompt', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { prompts } = await handle.client.listPrompts();
        assert.ok(
          prompts.find((p) => p.name === 'etn.how_to_write_batch'),
          'etn.how_to_write_batch prompt must be registered',
        );
        const got = await handle.client.getPrompt({
          name: 'etn.how_to_write_batch',
          arguments: { network_id: ctx.networkId },
        });
        assert.ok(got.messages.length > 0);
        const text = got.messages[0]?.content;
        if (typeof text === 'object' && text !== null && 'text' in text) {
          const promptText = (text as { text: string }).text;
          assert.ok(promptText.includes('etn.thoughts.write'), 'prompt must mention etn.thoughts.write');
          // Контрактная формулировка `chronicle[]` (ошибка a6cbcdc3): поле
          // `use_time` обязано быть задокументировано в тексте контракта —
          // рантайм его принимает (`WriteChronicleItemSchema`, коммит a3d8168f),
          // и оно влияет на показ времени в клиенте. Гайд и промпт черпают
          // текст отсюда (`writeBatchHowToText`), поэтому рассинхрон описания
          // и кода тут не пройдёт незамеченным.
          assert.ok(
            promptText.includes('use_time'),
            'prompt must document chronicle[].use_time (contract a6cbcdc3)',
          );
        }
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Задача 521aa4b9: два правила, на которых спотыкались агенты, должны быть
  // в САМОМ описании инструмента (`tools/list`), а не только в промпте — агент
  // читает описание инструмента раньше, чем решает открыть гайд. Проверяем оба
  // правила дословно, а также что `etn.guide` отдаёт тот же текст (общий
  // источник — `writeBatchHowToText`, `ops-catalog.ts`).
  it('описание инструмента документирует ref для новой мысли и synonyms только в thought (521aa4b9)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const { tools } = await handle.client.listTools();
        const tool = tools.find((t) => t.name === 'etn.thoughts.write');
        assert.ok(tool, 'etn.thoughts.write must be registered');
        const description = tool.description ?? '';
        // Ошибка f87ca85d: прежняя формулировка «блок `thought` ОБЯЗАН нести
        // локальный `ref`» читалась как «ref лежит внутри блока» и разошлась
        // со схемой. Теперь описание обязано называть уровень элемента и
        // давать корректный пример; старую формулировку сторож не пускает.
        assert.ok(
          description.includes('at the `thoughts[]` item level'),
          'описание обязано называть уровень элемента `thoughts[]` для `ref` новой мысли (f87ca85d)',
        );
        assert.ok(
          description.includes('`{ "ref": "a", "thought": { "title": "…" } }`'),
          'описание обязано давать корректный пример элемента ref+thought (f87ca85d)',
        );
        assert.ok(
          !description.includes('the `thought` block MUST carry a local `ref`'),
          'описание не должно утверждать, что `ref` лежит внутри блока `thought` (f87ca85d)',
        );
        assert.ok(
          description.includes('INSIDE `thought`'),
          'описание обязано отправлять `synonyms` внутрь блока `thought` (521aa4b9)',
        );

        const guide = toolText(
          await handle.client.callTool({
            name: 'etn.guide',
            arguments: { topic: 'etn.how_to_write_batch' },
          }),
        );
        assert.ok(
          guide.includes('declare `ref`'),
          'etn.guide { topic: "etn.how_to_write_batch" } обязан нести правило ref (521aa4b9)',
        );
        assert.ok(
          guide.includes('at the `thoughts[]` item level'),
          'etn.guide { topic: "etn.how_to_write_batch" } обязан называть уровень `ref` (f87ca85d)',
        );
        assert.ok(
          guide.includes('together with the `thought` block are rejected'),
          'etn.guide { topic: "etn.how_to_write_batch" } обязан нести правило synonyms (521aa4b9)',
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  // Ошибка d3da79e0: для reused-мысли `continue` стоял до обработки вложенных
  // блоков — строки создавались, но событий, activity_log и WS не было.
  it('reused thought: comment/chronicle дают события, журнал и WS (d3da79e0)', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const created = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 'a', thought: { title: 'Существующая мысль' } }],
          },
        });
        assert.equal(created.isError, undefined, toolText(created));
        const thoughtId = toolJson<WriteResult>(created).items[0]!.id;

        const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
        const beforeActivity = (
          ndb
            .prepare('SELECT COUNT(*) AS c FROM activity_log WHERE network_id = ?')
            .get(ctx.networkId) as { c: number }
        ).c;
        const beforeSeq = ctx.sys.readEventsAfter(ctx.networkId, 0, 10_000).at(-1)?.seq ?? 0;

        const live: string[] = [];
        const unsubscribe = ctx.pubsub.subscribe(ctx.networkId, (event) => {
          live.push(event.type);
        });

        const result = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                thought_id: thoughtId,
                comment: { body_md: 'Обновлённое описание' },
                chronicle: [{ title: 'Запись 1', body_md: 'Тело записи' }],
              },
            ],
          },
        });
        unsubscribe();
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<WriteResult>(result);
        assert.equal(data.items[0]?.thought_action, 'reused', 'мысль должна быть reused');

        // События вложенных блоков записаны и опубликованы.
        const appended = ctx.sys.readEventsAfter(ctx.networkId, beforeSeq, 20);
        const types = appended.map((e) => e.type);
        assert.ok(
          types.filter((t) => t === 'comment.created').length >= 2,
          `permanent + chronicle обязаны дать comment.created: ${types.join(', ')}`,
        );
        assert.ok(!types.includes('thought.updated'), 'событие самой reused-мысли не эмитится');
        assert.ok(live.includes('comment.created'), 'WS-событие comment.created опубликовано');

        // Журнал активности пополнился записями комментариев.
        const afterActivity = (
          ndb
            .prepare('SELECT COUNT(*) AS c FROM activity_log WHERE network_id = ?')
            .get(ctx.networkId) as { c: number }
        ).c;
        assert.ok(
          afterActivity - beforeActivity >= 2,
          `журнал должен вырасти на 2+ записи (${beforeActivity} → ${afterActivity})`,
        );
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('владелец не найден: NOT_FOUND, без рёбер, событий и аудита (cd67777c)', async () => {
    const ctx = await buildMcpContext();
    const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
    try {
      const lt = createLinkType(
        ndb,
        { name_forward: 'cd владелец отсутствует', name_reverse: 'cd у отсутствующего' },
        ctx.adminId,
      );
      const tt = createThoughtType(ndb, { name: 'CD Владелец отсутствует' }, ctx.adminId);
      createTypeProperty(
        ndb,
        'thought_type',
        tt.id,
        {
          key: 'cd владелец отсутствует',
          value_type: 'link',
          config: { link_type_id: lt.id, direction: 'out' },
        },
        ctx.adminId,
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const createdTarget = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [{ ref: 't', thought: { title: 'CD цель владельца' } }],
          },
        });
        const targetId = toolJson<{ items: WriteItemResult[] }>(createdTarget).items[0]!.id;

        const auditBefore = (
          ctx.rawDb
            .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?')
            .get('etn.thoughts.write', ctx.networkId) as { c: number }
        ).c;
        const seqBefore = ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;

        const missing = await handle.client.callTool({
          name: 'etn.thoughts.write',
          arguments: {
            network_id: ctx.networkId,
            thoughts: [
              {
                thought_id: '00000000-0000-4000-8000-000000000999',
                properties: { 'cd владелец отсутствует': targetId },
              },
            ],
          },
        });
        assert.equal(missing.isError, true, 'несуществующий владелец обязан отвергаться');
        assert.match(toolText(missing), /NOT_FOUND/);
        assert.equal(
          (
            ndb.prepare('SELECT COUNT(*) AS c FROM links WHERE type_id = ?').get(lt.id) as {
              c: number;
            }
          ).c,
          0,
          'ребро не создано',
        );
        assert.deepEqual(
          ctx.sys
            .readEventsAfter(ctx.networkId, seqBefore, 100)
            .filter((event) => event.type.startsWith('link.')),
          [],
          'событий по рёбрам нет',
        );
        assert.equal(
          (
            ctx.rawDb
              .prepare('SELECT COUNT(*) AS c FROM audit_log WHERE action = ? AND network_id = ?')
              .get('etn.thoughts.write', ctx.networkId) as { c: number }
          ).c - auditBefore,
          0,
          'строки аудита нет',
        );
      } finally {
        await handle.close();
      }
    } finally {
      ndb.close();
      await closeMcpContext(ctx);
    }
  });

  it('replace по корзинному ребру — target-in-basket; add восстанавливает; пустой блок — no-op (cd67777c)', async () => {
    const ctx = await buildMcpContext();
    const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
    try {
      const lt = createLinkType(
        ndb,
        { name_forward: 'cd свойство матрицы', name_reverse: 'cd обратное матрицы' },
        ctx.adminId,
      );
      const tt = createThoughtType(ndb, { name: 'CD Матрица MCP' }, ctx.adminId);
      const key = 'cd свойство матрицы';
      createTypeProperty(
        ndb,
        'thought_type',
        tt.id,
        { key, value_type: 'link', config: { link_type_id: lt.id, direction: 'out' } },
        ctx.adminId,
      );
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const write = async (payload: Record<string, unknown>) =>
          handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: { network_id: ctx.networkId, ...payload },
          });
        const seeded = await write({
          thoughts: [
            { ref: 'o', thought: { title: 'CD владелец MCP', type_id: tt.id } },
            { ref: 't', thought: { title: 'CD цель MCP' } },
          ],
        });
        const seededItems = toolJson<{ items: WriteItemResult[] }>(seeded).items;
        const ownerId = seededItems[0]!.id;
        const targetId = seededItems[1]!.id;

        // create через ADD.
        const created = await write({
          thoughts: [{ thought_id: ownerId, properties: { [key]: targetId } }],
        });
        const createdEcho = toolJson<{ items: WriteItemResult[] }>(created).items[0]!.properties?.[key];
        assert.deepEqual(createdEcho?.targets, [targetId]);
        assert.equal(createdEcho?.added?.[0]?.created, true);
        const linkId = createdEcho?.added?.[0]?.link_id;
        assert.ok(linkId !== undefined);

        // Пустой блок — no-op: эхо без added/removed, событий по рёбрам нет.
        const seqBefore = ctx.sys.readEventsAfter(ctx.networkId, 0, 1000).at(-1)?.seq ?? 0;
        const empty = await write({
          thoughts: [{ thought_id: ownerId, properties: { [key]: [] } }],
        });
        const emptyEcho = toolJson<{ items: WriteItemResult[] }>(empty).items[0]!.properties?.[key];
        assert.deepEqual(emptyEcho?.targets, [targetId]);
        assert.deepEqual(emptyEcho?.added, []);
        assert.deepEqual(emptyEcho?.removed, []);
        assert.deepEqual(
          ctx.sys
            .readEventsAfter(ctx.networkId, seqBefore, 100)
            .filter((event) => event.type.startsWith('link.')),
          [],
          'пустой блок не порождает событий по рёбрам',
        );
        assert.equal(getLink(ndb, linkId)?.marked_for_deletion, false);

        // Корзина: replace отвергается явно, add восстанавливает то же ребро.
        updateLink(ndb, linkId, { marked_for_deletion: true }, undefined, ctx.adminId);
        const replaced = await write({
          thoughts: [{ thought_id: ownerId, properties_replace: { [key]: [targetId] } }],
        });
        assert.equal(replaced.isError, true, 'replace по корзинному ребру обязан отвергаться');
        assert.match(toolText(replaced), /target-in-basket/);
        assert.equal(
          getLink(ndb, linkId)?.marked_for_deletion,
          true,
          'состояние после ошибки не изменилось',
        );

        const restored = await write({
          thoughts: [{ thought_id: ownerId, properties: { [key]: targetId } }],
        });
        const restoredEcho = toolJson<{ items: WriteItemResult[] }>(restored).items[0]!.properties?.[key];
        assert.equal(restoredEcho?.added?.[0]?.link_id, linkId);
        assert.equal(restoredEcho?.added?.[0]?.created, false);
        assert.equal(restoredEcho?.added?.[0]?.restored, true);
        assert.equal(getLink(ndb, linkId)?.marked_for_deletion, false);
      } finally {
        await handle.close();
      }
    } finally {
      ndb.close();
      await closeMcpContext(ctx);
    }
  });

  it('multiple text: массив сохраняется набором и читается набором (ошибка 328189e2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      try {
        createNetworkProperty(
          ndb,
          { name: 'телефоны 328189e2', value_type: 'text', config: { multiple: true } },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const created = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                {
                  ref: 'org',
                  thought: { title: 'Организация 328189e2' },
                  properties: {
                    'телефоны 328189e2': ['+7 900 000-00-01', '+7 900 000-00-02'],
                  },
                },
              ],
            },
          });
          assert.equal(created.isError, undefined, toolText(created));
          const id = toolJson<WriteResult>(created).items[0]!.id;
          assert.deepEqual(getPropertyValues(ndb, 'thought', id)[0]!.value, [
            '+7 900 000-00-01',
            '+7 900 000-00-02',
          ]);

          // Дубликаты схлопываются.
          const dedup = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                {
                  thought_id: id,
                  properties: {
                    'телефоны 328189e2': ['+7 900 000-00-01', '+7 900 000-00-01'],
                  },
                },
              ],
            },
          });
          assert.equal(dedup.isError, undefined, toolText(dedup));
          assert.deepEqual(getPropertyValues(ndb, 'thought', id)[0]!.value, ['+7 900 000-00-01']);

          // Одиночная строка нормализуется в массив из одного.
          const single = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [
                { thought_id: id, properties: { 'телефоны 328189e2': 'только один' } },
              ],
            },
          });
          assert.equal(single.isError, undefined, toolText(single));
          assert.deepEqual(getPropertyValues(ndb, 'thought', id)[0]!.value, ['только один']);

          // Пустой массив очищает значение.
          const cleared = await handle.client.callTool({
            name: 'etn.thoughts.write',
            arguments: {
              network_id: ctx.networkId,
              thoughts: [{ thought_id: id, properties: { 'телефоны 328189e2': [] } }],
            },
          });
          assert.equal(cleared.isError, undefined, toolText(cleared));
          assert.equal(getPropertyValues(ndb, 'thought', id)[0]!.value, null);
        } finally {
          await handle.close();
        }
      } finally {
        ndb.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('multiple text: properties_replace принимает массив/строку/[] (ошибка 328189e2)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndb = openNetworkDb(ctx.dataDir, ctx.networkId);
      try {
        createNetworkProperty(
          ndb,
          { name: 'замены 328189e2', value_type: 'text', config: { multiple: true } },
          ctx.adminId,
        );
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const write = async (payload: Record<string, unknown>) =>
            handle.client.callTool({
              name: 'etn.thoughts.write',
              arguments: { network_id: ctx.networkId, ...payload },
            });
          const created = await write({
            thoughts: [{ ref: 't', thought: { title: 'Замены 328189e2' } }],
          });
          assert.equal(created.isError, undefined, toolText(created));
          const id = toolJson<WriteResult>(created).items[0]!.id;
          const value = () => getPropertyValues(ndb, 'thought', id)[0]!.value;

          const byArray = await write({
            thoughts: [
              { thought_id: id, properties_replace: { 'замены 328189e2': ['a', 'a', 'b'] } },
            ],
          });
          assert.equal(byArray.isError, undefined, toolText(byArray));
          assert.deepEqual(value(), ['a', 'b'], 'properties_replace: массив, дубликаты схлопнуты');

          const byString = await write({
            thoughts: [{ thought_id: id, properties_replace: { 'замены 328189e2': 'один' } }],
          });
          assert.equal(byString.isError, undefined, toolText(byString));
          assert.deepEqual(value(), ['один'], 'properties_replace: строка нормализуется в массив');

          const byEmpty = await write({
            thoughts: [{ thought_id: id, properties_replace: { 'замены 328189e2': [] } }],
          });
          assert.equal(byEmpty.isError, undefined, toolText(byEmpty));
          assert.equal(value(), null, 'properties_replace: [] очищает значение');
        } finally {
          await handle.close();
        }
      } finally {
        ndb.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
