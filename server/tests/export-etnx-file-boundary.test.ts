/**
 * Граница записи `destination.etnx_file` (ошибка 7fe66e8e, версия 0.17.3).
 *
 * `destination.etnx_file` в MCP `export.subgraph` пишет `.etnx` только в
 * реальный путь внутри каталога экспорта сервера (`<dataDir>/exports`);
 * симлинки/junction и `..` границу не обходят, `overwrite` вне каталога
 * невозможен. Внешний путь — только при явно включённой настройке
 * `ETN_ALLOW_EXTERNAL_EXPORT_PATHS`; без неё — `FORBIDDEN` с
 * `details.field = "destination.path"`, `details.reason = "outside_export_dir"`.
 * Альтернатива без записи на диск — `format: "etnx"` без `destination`
 * (`content_b64`) — продолжает работать.
 */

import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  createThoughtViaWrite,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';

/** Детали MCP-ошибки `Details: {...}` из текста ответа инструмента. */
function errorDetails(text: string): Record<string, unknown> {
  const marker = 'Details: ';
  const index = text.indexOf(marker);
  assert.ok(index >= 0, `в ошибке нет блока Details: ${text}`);
  return JSON.parse(text.slice(index + marker.length)) as Record<string, unknown>;
}

/** Временный каталог вне `<dataDir>/exports` (удаляется в finally теста). */
function makeOutsideDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'etn-export-outside-'));
}

describe(
  'MCP export.subgraph destination.etnx_file: граница каталога экспорта (7fe66e8e)',
  { skip: !nativeAvailable() },
  () => {
    it('путь вне каталога экспорта — FORBIDDEN, файл не пишется и не перезаписывается', async () => {
      const ctx = await buildMcpContext();
      const outsideDir = makeOutsideDir();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень границы экспорта',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const base = {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
          } as const;

          // Несуществующий внешний путь — отказ границы, файл не создаётся.
          const missingOutside = path.join(outsideDir, 'new.etnx');
          const refusedNew = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: missingOutside },
          });
          assert.equal(refusedNew.isError, true, toolText(refusedNew));
          const refusedNewText = toolText(refusedNew);
          assert.match(refusedNewText, /ETN error \[FORBIDDEN\]/);
          const details = errorDetails(refusedNewText);
          assert.equal(details.field, 'destination.path');
          assert.equal(details.reason, 'outside_export_dir');
          assert.equal(existsSync(missingOutside), false, 'файл вне каталога не создаётся');

          // Существующий внешний файл: без overwrite — FORBIDDEN (а не
          // VALIDATION_ERROR про конфликт имени), с overwrite: true — тоже
          // FORBIDDEN, содержимое не тронуто.
          const existingOutside = path.join(outsideDir, 'keep.etnx');
          writeFileSync(existingOutside, 'keep-me');
          const refusedNoOverwrite = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: existingOutside },
          });
          assert.equal(refusedNoOverwrite.isError, true, toolText(refusedNoOverwrite));
          assert.match(toolText(refusedNoOverwrite), /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(toolText(refusedNoOverwrite)).reason, 'outside_export_dir');

          const refusedOverwrite = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: existingOutside, overwrite: true },
          });
          assert.equal(refusedOverwrite.isError, true, toolText(refusedOverwrite));
          assert.match(toolText(refusedOverwrite), /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(toolText(refusedOverwrite)).reason, 'outside_export_dir');
          assert.equal(
            readFileSync(existingOutside, 'utf8'),
            'keep-me',
            'внешний файл не перезаписан',
          );
        } finally {
          await handle.close();
        }
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
        await closeMcpContext(ctx);
      }
    });

    it('путь с .. наружу — FORBIDDEN', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень ..',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          mkdirSync(exportDir, { recursive: true });
          const traversal = path.join(exportDir, '..', 'traversal.etnx');
          const refused = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
            destination: { kind: 'etnx_file', path: traversal },
          });
          assert.equal(refused.isError, true, toolText(refused));
          const text = toolText(refused);
          assert.match(text, /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(text).reason, 'outside_export_dir');
          assert.equal(existsSync(traversal), false, 'файл через .. не создаётся');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('файл внутри каталога экспорта пишется как прежде', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень внутри exports',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          mkdirSync(exportDir, { recursive: true });
          const target = path.join(exportDir, 'slice.etnx');
          const res = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
            destination: { kind: 'etnx_file', path: target },
          });
          assert.equal(res.isError, undefined, toolText(res));
          const data = toolJson<{
            format: string;
            path?: string;
            size?: number;
            counts?: Record<string, number>;
            content_b64?: string;
          }>(res);
          assert.equal(data.format, 'etnx');
          assert.equal(data.path, target);
          assert.equal(data.content_b64, undefined);
          assert.ok(existsSync(target), 'файл записан внутри каталога экспорта');
          assert.ok((data.size ?? 0) > 0, 'size положительный');
          assert.equal(data.size, statSync(target).size);
          assert.ok((data.counts?.thoughts ?? 0) >= 1);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('отсутствующий <dataDir>/exports создаётся для штатного экспорта', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень авто-каталога',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          assert.equal(existsSync(exportDir), false, 'каталога экспорта ещё нет');
          const target = path.join(exportDir, 'auto.etnx');
          const res = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
            destination: { kind: 'etnx_file', path: target },
          });
          assert.equal(res.isError, undefined, toolText(res));
          assert.ok(existsSync(target), 'файл записан в созданный каталог экспорта');
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('отказной вызов не создаёт <dataDir>/exports', async () => {
      const ctx = await buildMcpContext();
      const outsideDir = makeOutsideDir();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень отказного вызова',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          assert.equal(existsSync(exportDir), false, 'каталога экспорта ещё нет');
          const base = {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
          } as const;

          // Внешний путь: отказ границы не создаёт каталог экспорта.
          const outsideTarget = path.join(outsideDir, 'refused.etnx');
          const outsideRes = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: outsideTarget },
          });
          assert.equal(outsideRes.isError, true, toolText(outsideRes));
          assert.match(toolText(outsideRes), /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(toolText(outsideRes)).reason, 'outside_export_dir');
          assert.equal(existsSync(outsideTarget), false, 'внешний файл не создан');
          assert.equal(existsSync(exportDir), false, 'отказ границы не создаёт каталог экспорта');

          // Путь через .. наружу — тот же отказ и тоже без создания каталога.
          const traversal = path.join(exportDir, '..', 'traversal.etnx');
          const traversalRes = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: traversal },
          });
          assert.equal(traversalRes.isError, true, toolText(traversalRes));
          assert.match(toolText(traversalRes), /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(toolText(traversalRes)).reason, 'outside_export_dir');
          assert.equal(existsSync(exportDir), false, 'путь через .. не создаёт каталог экспорта');

          // Отсутствующая подпапка внутри каталога экспорта — прежний
          // VALIDATION_ERROR и тоже без создания каталога: путь не прошёл
          // проверку каталога назначения.
          const missingSubdirTarget = path.join(exportDir, 'nope', 'x.etnx');
          const missingRes = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: missingSubdirTarget },
          });
          assert.equal(missingRes.isError, true, toolText(missingRes));
          assert.match(toolText(missingRes), /VALIDATION_ERROR/);
          assert.equal(
            existsSync(exportDir),
            false,
            'отказ по отсутствующей подпапке не создаёт каталог экспорта',
          );
        } finally {
          await handle.close();
        }
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
        await closeMcpContext(ctx);
      }
    });

    it('overwrite внутри каталога: без флага VALIDATION_ERROR, с флагом перезапись', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень overwrite',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          mkdirSync(exportDir, { recursive: true });
          const existing = path.join(exportDir, 'exists.etnx');
          writeFileSync(existing, 'not-a-zip');
          const base = {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
          } as const;

          const clash = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: existing },
          });
          assert.equal(clash.isError, true);
          assert.match(toolText(clash), /VALIDATION_ERROR/);
          assert.equal(readFileSync(existing, 'utf8'), 'not-a-zip', 'файл не тронут');

          const overwritten = await callOp(handle.client, 'export.subgraph', {
            ...base,
            destination: { kind: 'etnx_file', path: existing, overwrite: true },
          });
          assert.equal(overwritten.isError, undefined, toolText(overwritten));
          assert.ok(statSync(existing).size > 'not-a-zip'.length);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('junction каталога из exports наружу — FORBIDDEN', async () => {
      const ctx = await buildMcpContext();
      const outsideDir = makeOutsideDir();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень junction',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const exportDir = path.join(ctx.dataDir, 'exports');
          mkdirSync(exportDir, { recursive: true });
          const linkedDir = path.join(exportDir, 'linked-out');
          symlinkSync(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
          const escaped = path.join(linkedDir, 'escaped.etnx');
          const refused = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
            destination: { kind: 'etnx_file', path: escaped },
          });
          assert.equal(refused.isError, true, toolText(refused));
          assert.match(toolText(refused), /ETN error \[FORBIDDEN\]/);
          assert.equal(errorDetails(toolText(refused)).reason, 'outside_export_dir');
          assert.equal(existsSync(escaped), false, 'через junction наружу файл не создаётся');
        } finally {
          await handle.close();
        }
      } finally {
        rmSync(outsideDir, { recursive: true, force: true });
        await closeMcpContext(ctx);
      }
    });

    it('сам каталог exports — ссылка наружу: FORBIDDEN, файл не пишется (75d37f9b)', async () => {
      const ctx = await buildMcpContext();
      const outsideDir = makeOutsideDir();
      const exportDir = path.join(ctx.dataDir, 'exports');
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень junction на exports',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          symlinkSync(outsideDir, exportDir, process.platform === 'win32' ? 'junction' : 'dir');
          const escaped = path.join(exportDir, 'escaped.etnx');
          const refused = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
            destination: { kind: 'etnx_file', path: escaped },
          });
          assert.equal(refused.isError, true, toolText(refused));
          const text = toolText(refused);
          assert.match(text, /ETN error \[FORBIDDEN\]/);
          const details = errorDetails(text);
          assert.equal(details.field, 'destination.path');
          assert.equal(details.reason, 'outside_export_dir');
          assert.equal(existsSync(path.join(outsideDir, 'escaped.etnx')), false, 'наружу файл не записан');
        } finally {
          await handle.close();
        }
      } finally {
        rmSync(exportDir, { force: true });
        rmSync(outsideDir, { recursive: true, force: true });
        await closeMcpContext(ctx);
      }
    });

    it(
      'файловый симлинк из exports наружу — FORBIDDEN',
      {
        // На Windows файловый симлинк требует привилегии SeCreateSymbolicLinkPrivilege
        // (EPERM), а junction на файл не разрешается — кейс доказывается Unix-прогоном.
        skip:
          process.platform === 'win32'
            ? 'file symlinks require a Windows privilege; a junction cannot point at a file'
            : false,
      },
      async () => {
        const ctx = await buildMcpContext();
        const outsideDir = makeOutsideDir();
        try {
          const handle = await connectMcpClient(ctx, ctx.adminKey);
          try {
            const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
              title: 'Корень symlink',
              link: { direction: 'parent', target_thought_id: ctx.homeId },
            });
            const exportDir = path.join(ctx.dataDir, 'exports');
            mkdirSync(exportDir, { recursive: true });
            const outsideFile = path.join(outsideDir, 'target.etnx');
            writeFileSync(outsideFile, 'keep-me');
            const link = path.join(exportDir, 'link.etnx');
            symlinkSync(outsideFile, link, 'file');
            const refused = await callOp(handle.client, 'export.subgraph', {
              network_id: ctx.networkId,
              seed_ids: [root.id],
              radius: 0,
              format: 'etnx',
              destination: { kind: 'etnx_file', path: link, overwrite: true },
            });
            assert.equal(refused.isError, true, toolText(refused));
            assert.match(toolText(refused), /ETN error \[FORBIDDEN\]/);
            assert.equal(readFileSync(outsideFile, 'utf8'), 'keep-me', 'цель ссылки не тронута');
          } finally {
            await handle.close();
          }
        } finally {
          rmSync(outsideDir, { recursive: true, force: true });
          await closeMcpContext(ctx);
        }
      },
    );

    it('альтернатива без записи на диск: format etnx без destination отдаёт content_b64', async () => {
      const ctx = await buildMcpContext();
      try {
        const handle = await connectMcpClient(ctx, ctx.adminKey);
        try {
          const root = await createThoughtViaWrite(handle.client, ctx.networkId, {
            title: 'Корень base64',
            link: { direction: 'parent', target_thought_id: ctx.homeId },
          });
          const res = await callOp(handle.client, 'export.subgraph', {
            network_id: ctx.networkId,
            seed_ids: [root.id],
            radius: 0,
            format: 'etnx',
          });
          assert.equal(res.isError, undefined, toolText(res));
          const data = toolJson<{ content_b64?: string; path?: string }>(res);
          assert.equal(typeof data.content_b64, 'string');
          assert.equal(data.path, undefined);
        } finally {
          await handle.close();
        }
      } finally {
        await closeMcpContext(ctx);
      }
    });

    it('ETN_ALLOW_EXTERNAL_EXPORT_PATHS=1 через HTTP /mcp разрешает внешний путь', async () => {
      const outsideDir = makeOutsideDir();
      const ctx = await buildRestContext({
        config: {
          mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
          allowExternalExportPaths: true,
        },
      });
      try {
        const created = await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/networks/${ctx.networkId}/thoughts`,
          headers: authHeaders(ctx),
          payload: { title: 'Корень внешнего экспорта' },
        });
        assert.equal(created.statusCode, 201, created.body);
        const rootId = (created.json().data as { id: string }).id;
        const outsidePath = path.join(outsideDir, 'external.etnx');

        const init = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          payload: {
            jsonrpc: '2.0',
            id: 1,
            method: 'initialize',
            params: {
              protocolVersion: '2025-03-26',
              capabilities: {},
              clientInfo: { name: 'export-boundary-test', version: '0.0.1' },
            },
          },
        });
        const sessionId = init.headers['mcp-session-id'];
        assert.equal(typeof sessionId, 'string');
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: {
            ...authHeaders(ctx),
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            'mcp-session-id': sessionId as string,
          },
          payload: {
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: {
              name: 'etn.ops',
              arguments: {
                action: 'export.subgraph',
                params: {
                  network_id: ctx.networkId,
                  seed_ids: [rootId],
                  radius: 0,
                  format: 'etnx',
                  destination: { kind: 'etnx_file', path: outsidePath },
                },
              },
            },
          },
        });
        assert.equal(res.statusCode, 200);
        const result = res.json().result as {
          content?: Array<{ text?: string }>;
          isError?: boolean;
        };
        assert.equal(result.isError, undefined, result.content?.[0]?.text ?? '');
        assert.ok(existsSync(outsidePath), 'при включённой настройке внешний файл записан');
      } finally {
        await closeRestContext(ctx);
        rmSync(outsideDir, { recursive: true, force: true });
      }
    });
  },
);
