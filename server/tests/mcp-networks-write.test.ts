/**
 * 0.7.2 — `etn.networks.write` + `etn.networks.delete` (задача ba024a45,
 * спека 26b2e83b).
 *
 * Сценарии:
 *   * создание сети без `network_id` — caller становится owner;
 *   * правка существующей (owner и admin; `member` → FORBIDDEN);
 *   * `type_roles` с известными ролями; неизвестный ключ → VALIDATION_ERROR;
 *   * удаление требует `confirm: true` (иначе VALIDATION_ERROR);
 *   * удаление: только admin; рядовой owner → FORBIDDEN;
 *   * удаление физически стирает запись сети и её каталог.
 *
 * Bootstrap — `mcp-helpers.ts`.
 */

import assert from 'node:assert/strict';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';

import { BASE_LAYER_ID } from '@etn/shared';

import {
  callOp,
  buildMcpContext,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { generateApiKey, hashApiKey } from '../src/auth/api-key.js';
import { networkDir } from '../src/paths.js';

interface NetworkCard {
  id: string;
  display_name: string;
  owner_id: string;
  description: string | null;
  when_to_use: string | null;
  conventions: string | null;
  examples: string | null;
  type_roles: Record<string, string | null>;
  has_structure: boolean;
  created_at: string;
  updated_at: string;
}

describe('etn.networks.write (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('creates a network when network_id is absent — caller becomes the owner', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handle.client, 'networks.write', {
            display_name: 'Fresh net',
            description: 'desc',
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<NetworkCard>(result);
        assert.equal(data.display_name, 'Fresh net');
        assert.equal(data.description, 'desc');
        assert.equal(data.owner_id, ctx.adminId);
        assert.deepEqual(data.type_roles, {});
        assert.equal(data.has_structure, false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('create: 601 и when_to_use отклоняются до бюджета; 600 проходит (5a5adeaa)', async () => {
    const ctx = await buildMcpContext();
    try {
      // Лимит 1 запись/мин: если отказ по пределу списывает бюджет, следующий
      // валидный вызов получит RATE_LIMITED — тест это поймает.
      ctx.rawDb
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mcp.max_writes_per_minute', '1', new Date().toISOString());
      const networksDir = path.join(ctx.dataDir, 'networks');
      const dirsBefore = readdirSync(networksDir).length;
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // when_to_use при создании не сохраняется: отклоняется с подсказкой
        // задать поле обновлением, а не отбрасывается молча.
        const when = await callOp(handle.client, 'networks.write', {
          display_name: 'With when_to_use',
          when_to_use: 'Coding tasks',
        });
        assert.equal(when.isError, true);
        const whenText = toolText(when);
        assert.match(whenText, /VALIDATION_ERROR/);
        assert.match(whenText, /"field":"when_to_use"/);
        assert.match(whenText, /update/i, 'подсказка задать поле обновлением');

        const over = '😀'.repeat(601);
        const overRes = await callOp(handle.client, 'networks.write', {
          display_name: 'Over the limit',
          description: over,
        });
        assert.equal(overRes.isError, true);
        const overText = toolText(overRes);
        assert.match(overText, /VALIDATION_ERROR/);
        assert.match(overText, /601/);
        assert.match(overText, /"field":"description"/);
        assert.ok(overText.includes(over), 'details.value — отправленное значение');

        // Отказы не списали бюджет, не создали сеть/каталог и не оставили
        // строк audit_log (ни доменных, ни агентских).
        assert.equal(ctx.sys.listNetworksForUser(ctx.adminId).length, 1, 'сеть не создана');
        assert.equal(readdirSync(networksDir).length, dirsBefore, 'orphan-каталога нет');
        assert.equal(ctx.sys.queryAudit({ category: 'network' }).length, 0);
        assert.equal(ctx.sys.queryAudit({ category: 'data' }).length, 0);

        // Бюджет цел: 600 code points проходят и сохраняются целиком.
        const exactly600 = `${'😀'.repeat(300)}${'я'.repeat(300)}`;
        const ok = await callOp(handle.client, 'networks.write', {
          display_name: 'At the limit',
          description: exactly600,
        });
        assert.equal(ok.isError, undefined, toolText(ok));
        assert.equal(toolJson<NetworkCard>(ok).description, exactly600);
        assert.equal(ctx.sys.queryAudit({ category: 'network' }).length, 1);
        assert.equal(ctx.sys.queryAudit({ category: 'data' }).length, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('update: отказ 601 не тратит бюджет и audit_log; неизменённое длинное описание правится (7faff500, K5)', async () => {
    const ctx = await buildMcpContext();
    try {
      ctx.rawDb
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mcp.max_writes_per_minute', '1', new Date().toISOString());
      // Уже сохранённое длинное значение (сеть создана до ограничения).
      const longDescription = 'я'.repeat(900);
      const current = ctx.sys.getNetworkById(ctx.networkId)!;
      ctx.sys.updateNetwork(ctx.networkId, {
        displayName: current.display_name,
        description: longDescription,
        when_to_use: null,
        conventions: current.conventions,
        examples: current.examples,
        type_roles: current.type_roles,
      });
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const over = 'ж'.repeat(601);
        const bad = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          description: over,
        });
        assert.equal(bad.isError, true);
        assert.match(toolText(bad), /VALIDATION_ERROR/);
        assert.match(toolText(bad), /"field":"description"/);
        // 0 доменных строк и 0 строк вызова: проверка до requireWriteBudget.
        assert.equal(ctx.sys.queryAudit({ category: 'network' }).length, 0);
        assert.equal(ctx.sys.queryAudit({ category: 'data' }).length, 0);
        assert.equal(
          ctx.sys.getNetworkById(ctx.networkId)?.description,
          longDescription,
          'при отказе не изменилось ни одно поле',
        );

        // Бюджет не потрачен отказом: неизменённое длинное описание +
        // правка другого поля проходит (лимит 1/мин).
        const ok = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          display_name: 'Renamed after long',
          description: longDescription,
        });
        assert.equal(ok.isError, undefined, toolText(ok));
        const card = toolJson<NetworkCard>(ok);
        assert.equal(card.display_name, 'Renamed after long');
        assert.equal(card.description, longDescription, 'значение не обрезано');

        // K5: ровно одна ДОМЕННАЯ строка network.update; агентская строка
        // `etn.networks.write` считается отдельно.
        const domainRows = ctx.sys
          .queryAudit({ category: 'network' })
          .filter((r) => r.action === 'network.update' && r.target_id === ctx.networkId);
        assert.equal(domainRows.length, 1);
        const agentRows = ctx.sys
          .queryAudit({ category: 'data' })
          .filter((r) => r.action === 'etn.networks.write');
        assert.equal(agentRows.length, 1);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('update: изменённый 601 отклоняется, изменённый ровно 600 проходит (5a5adeaa)', async () => {
    const ctx = await buildMcpContext();
    try {
      ctx.rawDb
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run('mcp.max_writes_per_minute', '2', new Date().toISOString());
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const overWhen = 'ж'.repeat(601);
        const bad = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          when_to_use: overWhen,
        });
        assert.equal(bad.isError, true);
        assert.match(toolText(bad), /VALIDATION_ERROR/);
        assert.match(toolText(bad), /"field":"when_to_use"/);
        assert.equal(ctx.sys.getNetworkById(ctx.networkId)?.when_to_use, null);

        const exactly600 = 'я'.repeat(600);
        const ok = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          description: exactly600,
        });
        assert.equal(ok.isError, undefined, toolText(ok));
        assert.equal(toolJson<NetworkCard>(ok).description, exactly600);
        assert.equal(ctx.sys.getNetworkById(ctx.networkId)?.description, exactly600);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('patches an existing network — owner can update; member is rejected', async () => {
    const ctx = await buildMcpContext();
    try {
      // Add a second user — a `member` of the existing network.
      const memberId = randomUUID();
      ctx.sys.createUser({
        id: memberId,
        username: 'member',
        displayName: 'Member',
        isAdmin: false,
        isFirstUser: false,
      });
      const memberGen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId: memberId,
        label: 'member',
        keyHash: hashApiKey(memberGen.key),
        keyPrefix: memberGen.keyPrefix,
      });
      ctx.sys.addNetworkMember(ctx.networkId, memberId, 'member', ctx.adminId);

      const handleOwner = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const result = await callOp(handleOwner.client, 'networks.write', {
            network_id: ctx.networkId,
            display_name: 'Renamed',
            conventions: 'New conventions.',
          });
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<NetworkCard>(result);
        assert.equal(data.display_name, 'Renamed');
        assert.equal(data.conventions, 'New conventions.');
        assert.equal(data.owner_id, ctx.adminId);
      } finally {
        await handleOwner.close();
      }

      const handleMember = await connectMcpClient(ctx, memberGen.key);
      try {
        const err = await callOp(handleMember.client, 'networks.write', {
            network_id: ctx.networkId,
            display_name: 'Hijacked',
          });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /FORBIDDEN/);
      } finally {
        await handleMember.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects an unknown type_role key with VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const err = await callOp(handle.client, 'networks.write', {
            network_id: ctx.networkId,
            type_roles: { mystery_role: null },
          });
        assert.equal(err.isError, true);
        assert.match(toolText(err), /VALIDATION_ERROR/);
        assert.match(toolText(err), /mystery_role/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('accepts a real type_roles.table_of_contents and rejects a stale id', async () => {
    const ctx = await buildMcpContext();
    try {
      // Create a thought type inside the existing network.
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const tt = await handle.client.callTool({
          name: 'etn.thoughts.types.list',
          arguments: { network_id: ctx.networkId },
        });
        // etн.thoughts.types.list — list empty for a fresh network; create one
        // through a different path. Use the direct DB so we don't depend on a
        // tool not exposed on the public surface.
        void tt;

        // Use createThoughtType via the system layer (test helper scope).
        const ndbModule = await import('../src/db/network-db.js');
        const ndb = ndbModule.openNetworkDb(ctx.dataDir, ctx.networkId);
        const typeId = randomUUID();
        ndb
          .prepare(
            `INSERT INTO thought_types (id, name, name_key, is_root, version,
                                        created_at, updated_at, created_by, updated_by)
             VALUES (?, 'Раздел', 'раздел', 1, 1, '2025', '2025', ?, ?)`,
          )
          .run(typeId, ctx.adminId, ctx.adminId);

        // Real id → accepted; has_structure flips true.
        const ok = await callOp(handle.client, 'networks.write', {
            network_id: ctx.networkId,
            type_roles: { table_of_contents: typeId },
          });
        assert.equal(ok.isError, undefined, toolText(ok));
        const okData = toolJson<NetworkCard>(ok);
        assert.equal(okData.type_roles.table_of_contents, typeId);
        assert.equal(okData.has_structure, true);

        // Stale id → VALIDATION_ERROR (the service validates type existence).
        const bad = await callOp(handle.client, 'networks.write', {
            network_id: ctx.networkId,
            type_roles: { table_of_contents: '00000000-0000-4000-8000-0000000000aa' },
          });
        assert.equal(bad.isError, true);
        assert.match(toolText(bad), /VALIDATION_ERROR/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('merge semantics: omitting a key preserves the existing role', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndbModule = await import('../src/db/network-db.js');
      const ndb = ndbModule.openNetworkDb(ctx.dataDir, ctx.networkId);
      const typeIdA = randomUUID();
      const typeIdB = randomUUID();
      for (const [id, name] of [
        [typeIdA, 'A'],
        [typeIdB, 'B'],
      ] as Array<[string, string]>) {
        ndb
          .prepare(
            `INSERT INTO thought_types (id, name, name_key, is_root, version,
                                        created_at, updated_at, created_by, updated_by)
             VALUES (?, ?, ?, 1, 1, '2025', '2025', ?, ?)`,
          )
          .run(id, name, name.toLowerCase(), ctx.adminId, ctx.adminId);
      }
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // First write: set both roles.
        const r1 = await callOp(handle.client, 'networks.write', {
            network_id: ctx.networkId,
            type_roles: { table_of_contents: typeIdA, instructions: typeIdB },
          });
        assert.equal(r1.isError, undefined, toolText(r1));
        // Second write: only set table_of_contents — instructions must stay.
        const r2 = await callOp(handle.client, 'networks.write', {
            network_id: ctx.networkId,
            type_roles: { table_of_contents: typeIdB },
          });
        assert.equal(r2.isError, undefined, toolText(r2));
        const data = toolJson<NetworkCard>(r2);
        assert.equal(data.type_roles.table_of_contents, typeIdB);
        assert.equal(data.type_roles.instructions, typeIdB);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('home_thought_id: назначает и переназначает HOME, отказывает неактивной и чужой мысли (1013b281)', async () => {
    const ctx = await buildMcpContext();
    try {
      const ndbModule = await import('../src/db/network-db.js');
      const ndb = ndbModule.openNetworkDb(ctx.dataDir, ctx.networkId);
      const { createThought, updateThought } = await import('../src/domain/thought-service.js');
      const one = createThought(ndb, { title: 'One' }, ctx.adminId);
      const two = createThought(ndb, { title: 'Two' }, ctx.adminId);
      const flags = (id: string): { is_root: number; is_protected: number } =>
        ndb
          .prepare('SELECT is_root, is_protected FROM thoughts WHERE id = ? AND layer_id = ?')
          .get(id, BASE_LAYER_ID) as { is_root: number; is_protected: number };

      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        // Назначение: прежняя HOME теряет признаки, новая получает.
        const assign = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          home_thought_id: one.id,
        });
        assert.equal(assign.isError, undefined, toolText(assign));
        assert.deepEqual(flags(one.id), { is_root: 1, is_protected: 1 });
        assert.deepEqual(flags(ctx.homeId), { is_root: 0, is_protected: 0 });

        // `etn.networks.structure` видит новый вход.
        const structure = await handle.client.callTool({
          name: 'etn.networks.structure',
          arguments: { network_id: ctx.networkId },
        });
        const structureData = toolJson<{ home: { id: string; title: string } | null }>(structure);
        assert.equal(structureData.home?.id, one.id);
        assert.equal(structureData.home?.title, 'One');

        // Переназначение: вход всегда один.
        const reassign = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          home_thought_id: two.id,
        });
        assert.equal(reassign.isError, undefined, toolText(reassign));
        assert.deepEqual(flags(one.id), { is_root: 0, is_protected: 0 });
        assert.deepEqual(flags(two.id), { is_root: 1, is_protected: 1 });

        // Неактивная мысль не может стать входом.
        updateThought(ndb, one.id, { active: false }, undefined, ctx.adminId);
        const inactive = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          home_thought_id: one.id,
        });
        assert.equal(inactive.isError, true);
        const inactiveText = toolText(inactive);
        assert.match(inactiveText, /VALIDATION_ERROR/);
        assert.match(inactiveText, /"reason":"inactive"/);

        // Несуществующая мысль — NOT_FOUND.
        const missing = await callOp(handle.client, 'networks.write', {
          network_id: ctx.networkId,
          home_thought_id: randomUUID(),
        });
        assert.equal(missing.isError, true);
        assert.match(toolText(missing), /NOT_FOUND/);

        // Ветка создания сети поле не принимает: у новой сети свой вход.
        const onCreate = await callOp(handle.client, 'networks.write', {
          display_name: 'With home',
          home_thought_id: two.id,
        });
        assert.equal(onCreate.isError, true);
        assert.match(toolText(onCreate), /VALIDATION_ERROR/);
        assert.match(toolText(onCreate), /new network/i);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});

describe('etn.networks.delete (0.7.2)', { skip: !nativeAvailable() }, () => {
  it('rejects a non-admin caller with FORBIDDEN', async () => {
    const ctx = await buildMcpContext();
    try {
      // The admin is the owner but not a server-level admin: even so, the
      // delete tool requires `isAdmin: true` per ADR 26b2e83b. Add a fresh
      // user with no admin role and a primary key.
      const userId = randomUUID();
      ctx.sys.createUser({
        id: userId,
        username: 'plain',
        displayName: 'Plain',
        isAdmin: false,
        isFirstUser: false,
      });
      const gen = generateApiKey();
      ctx.sys.createApiKey({
        id: randomUUID(),
        userId,
        label: 'plain',
        keyHash: hashApiKey(gen.key),
        keyPrefix: gen.keyPrefix,
      });
      const handle = await connectMcpClient(ctx, gen.key);
      try {
        const err = await callOp(handle.client, 'networks.delete', { network_id: ctx.networkId}, true);
        assert.equal(err.isError, true);
        assert.match(toolText(err), /FORBIDDEN/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('rejects a missing confirm flag with VALIDATION_ERROR', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const err = await callOp(handle.client, 'networks.delete', { network_id: ctx.networkId, confirm: false }, true);
        assert.equal(err.isError, true);
        assert.match(toolText(err), /VALIDATION_ERROR|Invalid/);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });

  it('admin can delete a network — row + per-network dir disappear', async () => {
    const ctx = await buildMcpContext();
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const dir = networkDir(ctx.dataDir, ctx.networkId);
        assert.ok(existsSync(dir), 'network dir must exist before delete');

        const result = await callOp(handle.client, 'networks.delete', { network_id: ctx.networkId}, true);
        assert.equal(result.isError, undefined, toolText(result));
        const data = toolJson<{
          deleted: boolean;
          network_id: string;
        }>(result);
        assert.equal(data.deleted, true);
        assert.equal(data.network_id, ctx.networkId);

        // Registry row is gone.
        assert.equal(ctx.sys.getNetworkById(ctx.networkId), null);
        // Directory is removed.
        assert.equal(existsSync(dir), false);
      } finally {
        await handle.close();
      }
    } finally {
      await closeMcpContext(ctx);
    }
  });
});
