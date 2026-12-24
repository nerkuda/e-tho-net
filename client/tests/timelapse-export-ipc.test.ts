/**
 * IPC-обработчики экспорта таймлапса (задача de752e56, требования a67559cb,
 * 81e1bff8, 1f905f29): `system.capturePage`, `system.writeClipboardImage`,
 * `system.saveBinaryFile`.
 *
 * Как и `main-ipc-results.test.ts`, проверяются ветки, не доходящие до вызова
 * ОС/Electron: нет окна или пустой снимок → код `capture_failed`, мусор →
 * `invalid_image` / `invalid_data`, пользовательского текста main не собирает.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import type { IpcCallContext } from '../src/main/ipc/contract.js';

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

describe('IPC экспорта таймлапса: system.capturePage', () => {
  it('нет окна → capture_failed', async () => {
    const handlers = makeHandlers({ getWindow: () => null });
    assert.deepEqual(await call(handlers, 'system.capturePage', []), {
      status: 'error',
      code: 'capture_failed',
    });
  });

  it('окно есть → снимок отдаётся PNG data-URL с размерами', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2]);
    const win = {
      webContents: {
        capturePage: async () => ({
          isEmpty: () => false,
          getSize: () => ({ width: 640, height: 480 }),
          toPNG: () => png,
        }),
      },
    };
    const handlers = makeHandlers({ getWindow: () => win as never });
    assert.deepEqual(await call(handlers, 'system.capturePage', []), {
      status: 'ok',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      width: 640,
      height: 480,
    });
  });

  it('пустой снимок или сбой capturePage → capture_failed', async () => {
    const emptyWin = {
      webContents: {
        capturePage: async () => ({
          isEmpty: () => true,
          getSize: () => ({ width: 0, height: 0 }),
          toPNG: () => Buffer.alloc(0),
        }),
      },
    };
    assert.deepEqual(
      await call(makeHandlers({ getWindow: () => emptyWin as never }), 'system.capturePage', []),
      { status: 'error', code: 'capture_failed' },
    );
    const failingWin = {
      webContents: { capturePage: () => Promise.reject(new Error('hidden')) },
    };
    assert.deepEqual(
      await call(makeHandlers({ getWindow: () => failingWin as never }), 'system.capturePage', []),
      { status: 'error', code: 'capture_failed' },
    );
  });
});

describe('IPC экспорта таймлапса: system.writeClipboardImage', () => {
  it('не PNG data-URL → invalid_image без обращения к Electron', async () => {
    const handlers = makeHandlers({});
    assert.deepEqual(await call(handlers, 'system.writeClipboardImage', ['not-a-png']), {
      status: 'error',
      code: 'invalid_image',
    });
    assert.deepEqual(
      await call(handlers, 'system.writeClipboardImage', ['data:image/png;base64,AAAA']),
      { status: 'error', code: 'invalid_image' },
    );
  });
});

describe('IPC экспорта таймлапса: system.saveBinaryFile', () => {
  it('пустые и некорректные base64 → invalid_data без диалога', async () => {
    const handlers = makeHandlers({});
    const labels = { title: 'Save screenshot', filterName: 'PNG' };
    for (const dataBase64 of ['', 'AAA', '!!!', 'AQID\n']) {
      assert.deepEqual(
        await call(handlers, 'system.saveBinaryFile', [
          { suggestedFilename: 'shot.png', dataBase64, extensions: ['png'], labels },
        ]),
        { status: 'error', code: 'invalid_data' },
        `dataBase64=${JSON.stringify(dataBase64)}`,
      );
    }
  });
});
