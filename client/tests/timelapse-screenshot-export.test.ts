/**
 * Сценарий снимка окна (`runScreenshotExport`, `lib/screenshot.ts`, задача
 * 9ad1ea8d — волна 26, задача de752e56, требования a67559cb, 81e1bff8; ADR
 * 648922f3-c73c-47ce-b526-983e77b33772).
 *
 * Что закрепляем:
 *   • порядок каналов «буфер → диалог»: `system.capturePage` → композиция с
 *     логотипом ETN → `system.writeClipboardImage` → `system.saveBinaryFile`,
 *     причём в буфер и в файл идёт именно снимок с логотипом;
 *   • сбой буфера не отменяет диалог сохранения (порядок сохраняется);
 *   • при `composed === null` (логотип не докладывается) — отказ с
 *     уведомлением об ошибке снимка, без вызова буфера и диалога (запрет ADR:
 *     логотип ставится всегда);
 *   • single-flight: пока снимок идёт, `takeWindowScreenshot()` возвращает
 *     `false`, а `screenshotCommandAvailable()` — `false`; после завершения
 *     доступность возвращается.
 *
 * IPC-каналы подменяются фейковым `etn.system`; уведомления — перехватчиком
 * `notify`; композицию подменяем хуком `compose`, чтобы не трогать canvas/Image.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import {
  runScreenshotExport,
  screenshotCommandAvailable,
  takeWindowScreenshot,
} from '../src/renderer/lib/screenshot.js';

/** Запись уведомления, пойманного хуком `notify`. */
interface NoticeRecord {
  text: string;
  kind: string;
}

/** Устанавливает фейковый `etn.system` (мок IPC-каналов экспорта). */
function installSystem(system: {
  capturePage: () => Promise<unknown>;
  writeClipboardImage: (pngDataUrl: string) => Promise<unknown>;
  saveBinaryFile: (request: Record<string, unknown>) => Promise<unknown>;
}): void {
  (globalThis as any).etn = { system };
  const win = (globalThis as any).window as Record<string, unknown> | undefined;
  if (win !== undefined) win['etn'] = { system };
}

/** Ответ `system.capturePage` с валидным PNG data-URL. */
function pageCapture(): unknown {
  return {
    status: 'ok',
    dataUrl: 'data:image/png;base64,cGFnZQ==',
    width: 640,
    height: 480,
  };
}

describe('экспорт таймлапса: сценарий скриншота', () => {
  it('порядок буфер → диалог: capturePage → логотип → writeClipboardImage → saveBinaryFile', async () => {
    const calls: string[] = [];
    const clipboardPayloads: string[] = [];
    const saveRequests: Array<Record<string, unknown>> = [];
    const notices: NoticeRecord[] = [];
    const pageUrl = 'data:image/png;base64,cGFnZQ==';
    const composedUrl = 'data:image/png;base64,Y29tcG9zZWQ=';

    installSystem({
      capturePage: async () => {
        calls.push('capturePage');
        return pageCapture();
      },
      writeClipboardImage: async (pngDataUrl: string) => {
        calls.push('writeClipboardImage');
        clipboardPayloads.push(pngDataUrl);
        return { status: 'ok', width: 640, height: 480 };
      },
      saveBinaryFile: async (request: Record<string, unknown>) => {
        calls.push('saveBinaryFile');
        saveRequests.push(request);
        // Диалог открывается только после ответа буфера: проверяем к моменту вызова.
        assert.deepEqual(calls, ['capturePage', 'compose', 'writeClipboardImage', 'saveBinaryFile']);
        return { status: 'saved', saved_path: 'C:/out/etn-shot.png' };
      },
    });

    await runScreenshotExport({
      compose: async (dataUrl) => {
        calls.push('compose');
        assert.equal(dataUrl, pageUrl, 'композиция получает исходный снимок страницы');
        return composedUrl;
      },
      notify: (text, kind) => notices.push({ text, kind }),
    });

    assert.deepEqual(calls, ['capturePage', 'compose', 'writeClipboardImage', 'saveBinaryFile']);
    assert.deepEqual(clipboardPayloads, [composedUrl], 'в буфер идёт снимок с логотипом');
    assert.equal(saveRequests.length, 1, 'диалог сохранения вызван один раз');
    const request = saveRequests[0]!;
    assert.equal(request.dataBase64, 'Y29tcG9zZWQ=', 'в файл идёт снимок с логотипом');
    assert.deepEqual(request.extensions, ['png']);
    assert.ok(String(request.suggestedFilename).startsWith('etn-screenshot-'));
    assert.ok(String(request.suggestedFilename).endsWith('.png'));
    assert.deepEqual(request.labels, {
      title: 'Сохранить скриншот',
      filterName: 'Изображение PNG',
    });
    assert.deepEqual(notices, [
      { text: 'Скриншот скопирован в буфер обмена', kind: 'success' },
      { text: 'Файл сохранён: C:/out/etn-shot.png', kind: 'success' },
    ]);
  });

  it('сбой записи в буфер не отменяет диалог сохранения и не ломает порядок', async () => {
    const calls: string[] = [];
    const notices: NoticeRecord[] = [];

    installSystem({
      capturePage: async () => {
        calls.push('capturePage');
        return pageCapture();
      },
      writeClipboardImage: async () => {
        calls.push('writeClipboardImage');
        return { status: 'error', code: 'clipboard_unavailable' };
      },
      saveBinaryFile: async () => {
        calls.push('saveBinaryFile');
        return { status: 'saved', saved_path: 'C:/out/etn-shot.png' };
      },
    });

    await runScreenshotExport({
      compose: async () => {
        calls.push('compose');
        return 'data:image/png;base64,Y29tcG9zZWQ=';
      },
      notify: (text, kind) => notices.push({ text, kind }),
    });

    assert.deepEqual(calls, ['capturePage', 'compose', 'writeClipboardImage', 'saveBinaryFile']);
    assert.deepEqual(notices, [
      { text: 'Не удалось скопировать скриншот в буфер обмена', kind: 'error' },
      { text: 'Файл сохранён: C:/out/etn-shot.png', kind: 'success' },
    ]);
  });

  it('composed === null: отказ с ошибкой снимка, без буфера и диалога сохранения', async () => {
    const calls: string[] = [];
    const notices: NoticeRecord[] = [];

    installSystem({
      capturePage: async () => {
        calls.push('capturePage');
        return pageCapture();
      },
      writeClipboardImage: async () => {
        calls.push('writeClipboardImage');
        return { status: 'ok', width: 640, height: 480 };
      },
      saveBinaryFile: async () => {
        calls.push('saveBinaryFile');
        return { status: 'saved', saved_path: 'C:/out/etn-shot.png' };
      },
    });

    await runScreenshotExport({
      compose: async () => {
        calls.push('compose');
        return null;
      },
      notify: (text, kind) => notices.push({ text, kind }),
    });

    assert.deepEqual(calls, ['capturePage', 'compose'], 'без логотипа снимок никуда не уходит');
    assert.deepEqual(notices, [{ text: 'Не удалось снять скриншот окна', kind: 'error' }]);
  });

  it('сбой снимка capturePage: буфер и диалог не вызываются', async () => {
    const calls: string[] = [];
    const notices: NoticeRecord[] = [];

    installSystem({
      capturePage: async () => {
        calls.push('capturePage');
        return { status: 'error', code: 'capture_failed' };
      },
      writeClipboardImage: async () => {
        calls.push('writeClipboardImage');
        return { status: 'ok', width: 640, height: 480 };
      },
      saveBinaryFile: async () => {
        calls.push('saveBinaryFile');
        return { status: 'saved', saved_path: 'C:/out/etn-shot.png' };
      },
    });

    await runScreenshotExport({
      compose: async () => {
        calls.push('compose');
        return 'data:image/png;base64,Y29tcG9zZWQ=';
      },
      notify: (text, kind) => notices.push({ text, kind }),
    });

    assert.deepEqual(calls, ['capturePage']);
    assert.deepEqual(notices, [{ text: 'Не удалось снять скриншот окна', kind: 'error' }]);
  });

  it('single-flight: пока снимок идёт, повторный вызов — false, команда недоступна; после — доступна', async () => {
    // Минимальный DOM-шим: отказ снимка уведомляется тостом (`notice` →
    // `toast`), которому нужны document.body/window.setTimeout.
    const body = new ShimElement('body');
    (globalThis as any).document = {
      createElement: (tag: string) => new ShimElement(tag),
      createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
      documentElement: new ShimElement('html'),
      body,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      activeElement: null,
      querySelector: () => null,
    };
    const win = ((globalThis as any).window ??= {}) as Record<string, unknown>;
    win['setTimeout'] = () => 1;
    win['clearTimeout'] = () => undefined;
    win['addEventListener'] = () => undefined;
    win['removeEventListener'] = () => undefined;

    let resolveCapture!: (value: unknown) => void;
    let captureCalls = 0;
    let saveCalls = 0;
    installSystem({
      capturePage: () => {
        captureCalls += 1;
        return new Promise((resolve) => {
          resolveCapture = resolve;
        });
      },
      writeClipboardImage: async () => ({ status: 'ok', width: 640, height: 480 }),
      saveBinaryFile: async () => {
        saveCalls += 1;
        return { status: 'saved', saved_path: 'C:/out/etn-shot.png' };
      },
    });

    assert.equal(screenshotCommandAvailable(), true, 'до снимка команда доступна');
    assert.equal(takeWindowScreenshot(), true, 'первый вызов запускает снимок');
    assert.equal(screenshotCommandAvailable(), false, 'пока снимок идёт, команда недоступна');
    assert.equal(takeWindowScreenshot(), false, 'повторный вызов — no-op');
    assert.equal(captureCalls, 1, 'capturePage вызван один раз');
    assert.equal(saveCalls, 0, 'диалог сохранения из повторного вызова не открыт');

    resolveCapture({ status: 'error', code: 'capture_failed' });
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(screenshotCommandAvailable(), true, 'после завершения команда снова доступна');
  });
});
