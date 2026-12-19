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
import { describe, it } from 'node:test';

import { EtnError } from '@etn/shared';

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
