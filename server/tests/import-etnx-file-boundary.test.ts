/**
 * Граница чтения `etnx_file` (ошибка f4895fc1, версия 0.17.3).
 *
 * `etnx_file` в MCP `import.dry_run` / `import.subgraph` читает только файл
 * внутри каталога импорта сервера (`<dataDir>/imports`); путь вне каталога
 * при выключенной настройке `ETN_ALLOW_EXTERNAL_IMPORT_PATHS` — доменная
 * ошибка `FORBIDDEN` с `details.reason = "outside_import_dir"`, а не чтение.
 * Симлинк/junction из каталога наружу раскрывается `realpathSync.native` и
 * отвергается; `..` не обходит границу. Настройка (по умолчанию выключена)
 * разрешает внешний путь и в MCP-сервере, поднятом из конфига. `etnx_base64`
 * границей не затронут.
 */

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { describe, it } from 'node:test';

import { EtnError, ETNX_VERSION } from '@etn/shared';
import archiver from 'archiver';

import { DEFAULT_MCP_SESSION_IDLE_TTL_MS } from '../src/config.js';
import { readImportSource } from '../src/domain/import-service-mcp.js';
import {
  buildMcpContext,
  callOp,
  closeMcpContext,
  connectMcpClient,
  nativeAvailable,
  toolJson,
  toolText,
} from './mcp-helpers.js';
import { authHeaders, buildRestContext, closeRestContext } from './rest-helpers.js';

/** Собрать zip в память (без временных файлов на диске). */
async function buildZipBuffer(
  entries: Array<{ name: string; data: Buffer | string }>,
): Promise<Buffer> {
  const archive = archiver('zip', { zlib: { level: 9 } });
  const sink = new PassThrough();
  const chunks: Buffer[] = [];
  sink.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    sink.on('end', () => resolve(Buffer.concat(chunks)));
    sink.on('error', reject);
    archive.on('error', reject);
  });
  archive.pipe(sink);
  for (const entry of entries) {
    archive.append(entry.data, { name: entry.name });
  }
  await archive.finalize();
  return await done;
}

/** Минимальный валидный `.etnx`-архив (пустой граф). */
async function emptyEtnxArchive(): Promise<Buffer> {
  const manifest = {
    format: 'etnx',
    version: ETNX_VERSION,
    exported_at: new Date().toISOString(),
    source: { network_id: 'test', network_name: 'test', user_id: 'test' },
    thought_types: [],
    link_types: [],
    properties: [],
    type_properties: [],
    thoughts: [],
    thought_synonyms: [],
    links: [],
    comments: [],
    comment_targets: [],
    property_values: [],
    attachments: [],
  };
  return await buildZipBuffer([{ name: 'manifest.json', data: JSON.stringify(manifest) }]);
}

/** Детали MCP-ошибки `Details: {...}` из текста ответа инструмента. */
function errorDetails(text: string): Record<string, unknown> {
  const marker = 'Details: ';
  const index = text.indexOf(marker);
  assert.ok(index >= 0, `в ошибке нет блока Details: ${text}`);
  return JSON.parse(text.slice(index + marker.length)) as Record<string, unknown>;
}

describe('readImportSource: граница каталога импорта (f4895fc1)', () => {
  function makeWorld(): {
    root: string;
    importDir: string;
    outsideFile: string;
    insideFile: string;
    payload: Buffer;
    cleanup: () => void;
  } {
    const root = mkdtempSync(path.join(tmpdir(), 'etn-etnx-boundary-'));
    const importDir = path.join(root, 'imports');
    const outsideDir = path.join(root, 'outside');
    mkdirSync(importDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    const payload = Buffer.from(`etnx-payload-${randomUUID()}`);
    const insideFile = path.join(importDir, 'inside.etnx');
    const outsideFile = path.join(outsideDir, 'outside.etnx');
    writeFileSync(insideFile, payload);
    writeFileSync(outsideFile, payload);
    return {
      root,
      importDir,
      outsideFile,
      insideFile,
      payload,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  it('путь вне каталога импорта — FORBIDDEN с reason, содержимое не читается', () => {
    const world = makeWorld();
    try {
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: world.outsideFile }, {
            importDir: world.importDir,
            dataDir: world.root,
          }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          const details = err.details as { field?: string; reason?: string } | undefined;
          assert.equal(details?.reason, 'outside_import_dir');
          assert.equal(details?.field, 'source.path');
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('путь с .. наружу — FORBIDDEN', () => {
    const world = makeWorld();
    try {
      const traversal = path.join(world.importDir, '..', 'outside', 'outside.etnx');
      assert.throws(
        () => readImportSource({ kind: 'etnx_file', path: traversal }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => err instanceof EtnError && err.code === 'FORBIDDEN',
      );
    } finally {
      world.cleanup();
    }
  });

  it('несуществующий файл вне каталога — та же ошибка границы (существование не различается)', () => {
    const world = makeWorld();
    try {
      const missingOutside = path.join(world.root, 'outside', `missing-${randomUUID()}.etnx`);
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: missingOutside }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          assert.equal((err.details as { reason?: string } | undefined)?.reason, 'outside_import_dir');
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('файл внутри каталога импорта читается как прежде', () => {
    const world = makeWorld();
    try {
      const buf = readImportSource({ kind: 'etnx_file', path: world.insideFile }, {
        importDir: world.importDir,
        dataDir: world.root,
      });
      assert.deepEqual(buf, world.payload);
    } finally {
      world.cleanup();
    }
  });

  it('несуществующий файл внутри каталога импорта — прежний NOT_FOUND с path', () => {
    const world = makeWorld();
    try {
      const missingInside = path.join(world.importDir, `missing-${randomUUID()}.etnx`);
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: missingInside }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'NOT_FOUND');
          assert.equal((err.details as { path?: string } | undefined)?.path, missingInside);
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it(
    'несуществующий файл с Windows-префиксом длинного пути внутри каталога импорта — NOT_FOUND с path',
    { skip: process.platform === 'win32' ? false : 'Windows long-path prefix' },
    () => {
      const world = makeWorld();
      try {
        const missingInside = path.join(world.importDir, `missing-${randomUUID()}.etnx`);
        const prefixed = path.toNamespacedPath(missingInside);
        assert.notEqual(prefixed, missingInside, 'ожидали Windows-префикс длинного пути');
        assert.throws(
          () => readImportSource({ kind: 'etnx_file', path: prefixed }, { importDir: world.importDir, dataDir: world.root }),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'NOT_FOUND');
            assert.equal((err.details as { path?: string } | undefined)?.path, prefixed);
            return true;
          },
        );
      } finally {
        world.cleanup();
      }
    },
  );

  it(
    'несуществующий файл с Windows-префиксом длинного пути вне каталога импорта — FORBIDDEN',
    { skip: process.platform === 'win32' ? false : 'Windows long-path prefix' },
    () => {
      const world = makeWorld();
      try {
        const missingOutside = path.join(world.root, 'outside', `missing-${randomUUID()}.etnx`);
        const prefixed = path.toNamespacedPath(missingOutside);
        assert.notEqual(prefixed, missingOutside, 'ожидали Windows-префикс длинного пути');
        assert.throws(
          () => readImportSource({ kind: 'etnx_file', path: prefixed }, { importDir: world.importDir, dataDir: world.root }),
          (err: unknown) => {
            assert.ok(err instanceof EtnError);
            assert.equal(err.code, 'FORBIDDEN');
            assert.equal((err.details as { reason?: string } | undefined)?.reason, 'outside_import_dir');
            return true;
          },
        );
      } finally {
        world.cleanup();
      }
    },
  );

  it('несуществующий файл в отсутствующем подкаталоге импорта — NOT_FOUND с path', () => {
    const world = makeWorld();
    try {
      const missingNested = path.join(world.importDir, 'no-such-dir', 'missing.etnx');
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: missingNested }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'NOT_FOUND');
          assert.equal((err.details as { path?: string } | undefined)?.path, missingNested);
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('несуществующий файл при несозданном каталоге импорта — NOT_FOUND с path', () => {
    const world = makeWorld();
    try {
      const absentImportDir = path.join(world.root, 'imports-not-created');
      const missingInside = path.join(absentImportDir, 'missing.etnx');
      assert.throws(
        () =>
          readImportSource(
            { kind: 'etnx_file', path: missingInside },
            { importDir: absentImportDir, dataDir: world.root },
          ),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'NOT_FOUND');
          assert.equal((err.details as { path?: string } | undefined)?.path, missingInside);
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('несуществующий файл под junction наружу — FORBIDDEN (граница не ослаблена)', () => {
    const world = makeWorld();
    try {
      const linkedDir = path.join(world.importDir, 'linked-out');
      const outsideDir = path.dirname(world.outsideFile);
      symlinkSync(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
      const escapedMissing = path.join(linkedDir, `missing-${randomUUID()}.etnx`);
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: escapedMissing }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          assert.equal((err.details as { reason?: string } | undefined)?.reason, 'outside_import_dir');
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('несуществующий файл вне каталога через .. — FORBIDDEN', () => {
    const world = makeWorld();
    try {
      const traversalMissing = path.join(
        world.importDir,
        '..',
        'outside',
        `missing-${randomUUID()}.etnx`,
      );
      assert.throws(
        () =>
          readImportSource({ kind: 'etnx_file', path: traversalMissing }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          assert.equal((err.details as { reason?: string } | undefined)?.reason, 'outside_import_dir');
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });

  it('junction/симлинк каталога из импорта наружу — FORBIDDEN', () => {
    const world = makeWorld();
    try {
      const linkedDir = path.join(world.importDir, 'linked-out');
      const outsideDir = path.dirname(world.outsideFile);
      symlinkSync(outsideDir, linkedDir, process.platform === 'win32' ? 'junction' : 'dir');
      const escaped = path.join(linkedDir, path.basename(world.outsideFile));
      assert.throws(
        () => readImportSource({ kind: 'etnx_file', path: escaped }, { importDir: world.importDir, dataDir: world.root }),
        (err: unknown) => err instanceof EtnError && err.code === 'FORBIDDEN',
      );
    } finally {
      world.cleanup();
    }
  });

  it(
    'файловый симлинк из импорта наружу — FORBIDDEN',
    {
      // На Windows файловый симлинк требует привилегии SeCreateSymbolicLinkPrivilege
      // (EPERM), а junction на файл не разрешается — кейс доказывается Unix-прогоном.
      skip:
        process.platform === 'win32'
          ? 'file symlinks require a Windows privilege; a junction cannot point at a file'
          : false,
    },
    () => {
      const world = makeWorld();
      try {
        const link = path.join(world.importDir, 'link.etnx');
        symlinkSync(world.outsideFile, link, 'file');
        assert.throws(
          () => readImportSource({ kind: 'etnx_file', path: link }, { importDir: world.importDir, dataDir: world.root }),
          (err: unknown) => err instanceof EtnError && err.code === 'FORBIDDEN',
        );
      } finally {
        world.cleanup();
      }
    },
  );

  it('etnx_base64 границей не затронут', () => {
    const world = makeWorld();
    try {
      const buf = readImportSource({
        kind: 'etnx_base64',
        content_base64: world.payload.toString('base64'),
      });
      assert.deepEqual(buf, world.payload);
    } finally {
      world.cleanup();
    }
  });

  it('настройка allowExternalPaths разрешает внешний путь', () => {
    const world = makeWorld();
    try {
      const buf = readImportSource(
        { kind: 'etnx_file', path: world.outsideFile },
        { importDir: world.importDir, allowExternalPaths: true },
      );
      assert.deepEqual(buf, world.payload);
    } finally {
      world.cleanup();
    }
  });

  it('сам каталог импорта — ссылка наружу: FORBIDDEN, файл не читается (75d37f9b)', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'etn-import-link-'));
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-import-link-out-'));
    const importsDir = path.join(root, 'imports');
    const outsideFile = path.join(outsideDir, 'secret.etnx');
    writeFileSync(outsideFile, Buffer.from('outside secret bytes'));
    symlinkSync(outsideDir, importsDir, process.platform === 'win32' ? 'junction' : 'dir');
    try {
      assert.throws(
        () =>
          readImportSource(
            { kind: 'etnx_file', path: path.join(importsDir, 'secret.etnx') },
            { importDir: importsDir, dataDir: root },
          ),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          const details = err.details as { field?: string; reason?: string } | undefined;
          assert.equal(details?.field, 'source.path');
          assert.equal(details?.reason, 'outside_import_dir');
          return true;
        },
      );
    } finally {
      rmSync(importsDir, { force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('взаимный якорь: readImportSource без опций отвергает тот же файл внутри каталога', () => {
    const world = makeWorld();
    try {
      assert.throws(
        () => readImportSource({ kind: 'etnx_file', path: world.insideFile }),
        (err: unknown) => {
          assert.ok(err instanceof EtnError);
          assert.equal(err.code, 'FORBIDDEN');
          assert.equal((err.details as { reason?: string } | undefined)?.reason, 'outside_import_dir');
          return true;
        },
      );
    } finally {
      world.cleanup();
    }
  });
});

describe('MCP import: etnx_file граница каталога импорта (f4895fc1)', { skip: !nativeAvailable() }, () => {
  it('dry_run/import.subgraph: вне каталога — FORBIDDEN, внутри — план строится', async () => {
    const ctx = await buildMcpContext();
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-etnx-mcp-outside-'));
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const archive = await emptyEtnxArchive();
        const importsDir = path.join(ctx.dataDir, 'imports');
        mkdirSync(importsDir, { recursive: true });
        const insidePath = path.join(importsDir, 'inside.etnx');
        writeFileSync(insidePath, archive);
        const outsidePath = path.join(outsideDir, 'outside.etnx');
        writeFileSync(outsidePath, archive);

        const refused = await callOp(handle.client, 'import.dry_run', {
          network_id: ctx.networkId,
          source: { kind: 'etnx_file', path: outsidePath },
        });
        assert.equal(refused.isError, true, toolText(refused));
        const refusedText = toolText(refused);
        assert.match(refusedText, /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(refusedText).reason, 'outside_import_dir');

        const accepted = await callOp(handle.client, 'import.dry_run', {
          network_id: ctx.networkId,
          source: { kind: 'etnx_file', path: insidePath },
        });
        assert.equal(accepted.isError, undefined, toolText(accepted));
        const acceptedData = toolJson<{ ok?: boolean }>(accepted);
        assert.equal(acceptedData.ok, true);

        const applied = await callOp(
          handle.client,
          'import.subgraph',
          {
            network_id: ctx.networkId,
            source: { kind: 'etnx_file', path: outsidePath },
          },
          true,
        );
        assert.equal(applied.isError, true, toolText(applied));
        assert.match(toolText(applied), /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(toolText(applied)).reason, 'outside_import_dir');

        const appliedInside = await callOp(
          handle.client,
          'import.subgraph',
          {
            network_id: ctx.networkId,
            source: { kind: 'etnx_file', path: insidePath },
          },
          true,
        );
        assert.equal(appliedInside.isError, undefined, toolText(appliedInside));
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(outsideDir, { recursive: true, force: true });
      await closeMcpContext(ctx);
    }
  });

  it('dry_run/import.subgraph: сам каталог imports — ссылка наружу, FORBIDDEN (75d37f9b)', async () => {
    const ctx = await buildMcpContext();
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-etnx-mcp-link-out-'));
    const importsDir = path.join(ctx.dataDir, 'imports');
    try {
      const handle = await connectMcpClient(ctx, ctx.adminKey);
      try {
        const archive = await emptyEtnxArchive();
        writeFileSync(path.join(outsideDir, 'secret.etnx'), archive);
        symlinkSync(outsideDir, importsDir, process.platform === 'win32' ? 'junction' : 'dir');
        const viaLink = path.join(importsDir, 'secret.etnx');
        const dry = await callOp(handle.client, 'import.dry_run', {
          network_id: ctx.networkId,
          source: { kind: 'etnx_file', path: viaLink },
        });
        assert.equal(dry.isError, true, toolText(dry));
        const dryText = toolText(dry);
        assert.match(dryText, /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(dryText).field, 'source.path');
        assert.equal(errorDetails(dryText).reason, 'outside_import_dir');
        const applied = await callOp(
          handle.client,
          'import.subgraph',
          { network_id: ctx.networkId, source: { kind: 'etnx_file', path: viaLink } },
          true,
        );
        assert.equal(applied.isError, true, toolText(applied));
        const appliedText = toolText(applied);
        assert.match(appliedText, /ETN error \[FORBIDDEN\]/);
        assert.equal(errorDetails(appliedText).reason, 'outside_import_dir');
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(importsDir, { force: true });
      rmSync(outsideDir, { recursive: true, force: true });
      await closeMcpContext(ctx);
    }
  });

  it('ETN_ALLOW_EXTERNAL_IMPORT_PATHS=1 через HTTP /mcp разрешает внешний путь', async () => {
    const outsideDir = mkdtempSync(path.join(tmpdir(), 'etn-etnx-http-outside-'));
    const ctx = await buildRestContext({
      config: {
        mcp: { enabled: true, port: null, sessionIdleTtlMs: DEFAULT_MCP_SESSION_IDLE_TTL_MS },
        allowExternalImportPaths: true,
      },
    });
    try {
      const outsidePath = path.join(outsideDir, 'outside.etnx');
      writeFileSync(outsidePath, await emptyEtnxArchive());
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
            clientInfo: { name: 'import-boundary-test', version: '0.0.1' },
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
              action: 'import.dry_run',
              params: {
                network_id: ctx.networkId,
                source: { kind: 'etnx_file', path: outsidePath },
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
      const text = result.content?.[0]?.text ?? '';
      assert.match(text, /"ok":\s*true/);

      const resSubgraph = await ctx.app.inject({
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
          id: 3,
          method: 'tools/call',
          params: {
            name: 'etn.ops',
            arguments: {
              action: 'import.subgraph',
              confirm: true,
              params: {
                network_id: ctx.networkId,
                source: { kind: 'etnx_file', path: outsidePath },
              },
            },
          },
        },
      });
      assert.equal(resSubgraph.statusCode, 200);
      const resultSubgraph = resSubgraph.json().result as {
        content?: Array<{ text?: string }>;
        isError?: boolean;
      };
      assert.equal(
        resultSubgraph.isError,
        undefined,
        resultSubgraph.content?.[0]?.text ?? '',
      );
      const textSubgraph = resultSubgraph.content?.[0]?.text ?? '';
      assert.match(textSubgraph, /"manifest_version"/);
    } finally {
      await closeRestContext(ctx);
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });
});
