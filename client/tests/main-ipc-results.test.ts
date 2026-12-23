/**
 * Кодовые результаты IPC-обработчиков main (ошибка e0c0ef0c, требование
 * 0e5ff1c6 «граница процессов»): пользовательский текст main не собирает —
 * отказы возвращаются кодами (`OpenResult`, `SaveFileResult`,
 * `ExportPdfResult`), серверные `EtnError` пробрасываются целыми.
 *
 * Electron в Node-тесте резолвится заглушкой без именованных экспортов;
 * проверяются только ветки, которые не доходят до вызова ОС (отказ
 * классификации, пустой путь, офлайн-вложение, отказ сервера до печати).
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { EtnError, NOT_CONNECTED_NETWORK_ERROR_TEXT } from '@etn/shared';

import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import type { IpcCallContext } from '../src/main/ipc/contract.js';
import {
  readWallpaperCache,
  wallpaperCacheDir,
  writeWallpaperCache,
} from '../src/main/wallpaper/wallpaper-cache.js';

const CTX: IpcCallContext = { signal: new AbortController().signal };

function makeHandlers(deps: Partial<HandlerDeps>): ReturnType<typeof createHandlers> {
  return createHandlers({
    getRest: () => null,
    getCurrentNetworkId: () => null,
    ...deps,
  } as unknown as HandlerDeps);
}

async function call(
  handlers: ReturnType<typeof createHandlers>,
  method: string,
  args: unknown[],
): Promise<unknown> {
  const handler = handlers.get(method);
  assert.ok(handler !== undefined, `обработчик ${method} зарегистрирован`);
  return await Promise.resolve(handler(args, CTX));
}

describe('main IPC: коды отказов вместо текста (e0c0ef0c)', () => {
  it('system.openPath: пустой путь → empty_path', async () => {
    const handlers = makeHandlers({});
    assert.deepEqual(await call(handlers, 'system.openPath', ['']), {
      status: 'error',
      code: 'empty_path',
    });
    assert.deepEqual(await call(handlers, 'system.openPath', ['   ']), {
      status: 'error',
      code: 'empty_path',
    });
  });

  it('system.openExternal: опасная схема и пустой адрес → код и параметры', async () => {
    const handlers = makeHandlers({});
    assert.deepEqual(await call(handlers, 'system.openExternal', ['javascript:alert(1)']), {
      status: 'error',
      code: 'protocol_unsupported',
      scheme: 'javascript',
    });
    assert.deepEqual(await call(handlers, 'system.openExternal', ['   ']), {
      status: 'error',
      code: 'empty_target',
    });
    assert.deepEqual(await call(handlers, 'system.openExternal', ['file://bad host']), {
      status: 'error',
      code: 'invalid_file_url',
    });
  });

  it('system.openAttachment: офлайн и отсутствующий локальный файл → attachment_not_found', async () => {
    const handlers = makeHandlers({ getRest: () => null, getCurrentNetworkId: () => null });
    assert.deepEqual(
      await call(handlers, 'system.openAttachment', ['C:\\definitely\\missing\\attachment.bin']),
      { status: 'error', code: 'attachment_not_found' },
    );
  });

  it('system.openClientUpdatePage: чужой адрес → invalid_url без обращения к ОС', async () => {
    const handlers = makeHandlers({});
    assert.deepEqual(
      await call(handlers, 'system.openClientUpdatePage', ['file:///C:/ETN/setup.exe']),
      { status: 'error', code: 'invalid_url' },
    );
  });

  it('publications.exportPdf: серверный EtnError пробрасывается целым', async () => {
    const serverError = new EtnError('NOT_FOUND', 'publication not found', {
      entity: 'publication',
      id: 'p-1',
    });
    const fakeRest = {
      getPublicationPrintHtml: async () => {
        throw serverError;
      },
    };
    const handlers = makeHandlers({ getRest: () => fakeRest as never });
    await assert.rejects(
      () =>
        call(handlers, 'publications.exportPdf', [
          'net-1',
          'pub-1',
          { title: 'Save PDF', filterName: 'PDF' },
        ]),
      (err: unknown) => {
        assert.ok(err instanceof EtnError, 'EtnError не переформатирован');
        assert.equal(err.code, 'NOT_FOUND');
        assert.deepEqual(err.details, { entity: 'publication', id: 'p-1' });
        return true;
      },
    );
  });

  it('publications.exportPdf: сбой печати → код print_failed без текста', async () => {
    const fakeRest = {
      getPublicationPrintHtml: async () => ({ html: '<p>hello</p>', slug: 'pub' }),
    };
    const handlers = makeHandlers({ getRest: () => fakeRest as never });
    assert.deepEqual(
      await call(handlers, 'publications.exportPdf', [
        'net-1',
        'pub-1',
        { title: 'Save PDF', filterName: 'PDF' },
      ]),
      { status: 'error', code: 'print_failed' },
    );
  });
});

const WALLPAPER_BYTES = Buffer.from([1, 2, 3]);

const WALLPAPER_PROFILE = {
  id: 'p1',
  label: 'Test',
  base_url: 'http://localhost',
  api_key_encrypted: null,
  user_id: 'u1',
  is_active: 1,
  created_at: '2026-12-20T00:00:00.000Z',
};

function seedWallpaperCache(userDataDir: string): string {
  const cacheDir = wallpaperCacheDir(userDataDir, WALLPAPER_PROFILE.id, 'u1', 'net-1');
  writeWallpaperCache(cacheDir, {
    bytes: WALLPAPER_BYTES,
    mime_type: 'image/jpeg',
    file_size: WALLPAPER_BYTES.length,
    content_hash: 'cached',
    meta: { width: 1, height: 1, avg_luminance: 0 },
    updated_at: 1,
  });
  return cacheDir;
}

describe('main IPC: удаление картинки без сервера — не успех (ошибка 1ad01102)', () => {
  it('офлайн: me.removeWallpaper бросает ошибку сети, кэш не чистится', async () => {
    const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'etn-ipc-wallpaper-'));
    const cacheDir = seedWallpaperCache(userDataDir);
    const handlers = makeHandlers({
      getRest: () => null,
      getProfile: () => WALLPAPER_PROFILE as never,
      localDb: { setMeta: () => undefined } as never,
      userDataDir,
    });
    try {
      await assert.rejects(
        () => call(handlers, 'me.removeWallpaper', ['net-1']),
        (err: unknown) => {
          assert.ok(err instanceof EtnError, 'кодовая ошибка сети, а не {status:none}');
          assert.equal(err.code, 'INTERNAL');
          assert.deepEqual(err.details, { kind: 'connection-lost' });
          return true;
        },
      );
      assert.ok(
        readWallpaperCache(cacheDir) !== null,
        'кэш не очищен: на сервере картинка осталась',
      );
    } finally {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });

  it('нет профиля (wpDeps === null): me.removeWallpaper — отказ, а не {status:none}', async () => {
    const handlers = makeHandlers({
      getRest: () => null,
      getProfile: () => null,
      localDb: {
        getActiveProfile: () => null,
        setMeta: () => undefined,
        getMeta: () => null,
      } as never,
      userDataDir: path.join(os.tmpdir(), 'etn-ipc-wallpaper-none'),
    });
    await assert.rejects(
      () => call(handlers, 'me.removeWallpaper', ['net-1']),
      (err: unknown) => {
        assert.ok(err instanceof Error);
        assert.equal(err.message, NOT_CONNECTED_NETWORK_ERROR_TEXT);
        return true;
      },
    );
  });

  it('онлайн: me.removeWallpaper удаляет картинку на сервере, чистит кэш и возвращает none', async () => {
    const userDataDir = mkdtempSync(path.join(os.tmpdir(), 'etn-ipc-wallpaper-online-'));
    const cacheDir = seedWallpaperCache(userDataDir);
    const deleted: string[] = [];
    const handlers = makeHandlers({
      getRest: () =>
        ({
          deleteWallpaper: async (networkId: string) => {
            deleted.push(networkId);
          },
        }) as never,
      getProfile: () => WALLPAPER_PROFILE as never,
      localDb: { setMeta: () => undefined } as never,
      userDataDir,
    });
    try {
      assert.deepEqual(await call(handlers, 'me.removeWallpaper', ['net-1']), {
        status: 'none',
      });
      assert.deepEqual(deleted, ['net-1'], 'DELETE ушёл на сервер для нужной сети');
      assert.equal(readWallpaperCache(cacheDir), null, 'кэш очищен после серверного удаления');
    } finally {
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
