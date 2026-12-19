/**
 * Подсказка при отказе импорта `.etnx` в сессии небазового слоя (0.17.2,
 * задача 4d728d8e; серверный отказ — `assertEtnxImportInBaseLayer`).
 *
 * Сервер отклоняет импорт до записи: `422 VALIDATION_ERROR` с машиночитаемой
 * причиной `details.code = 'import_layer_unsupported'` и именем текущего слоя
 * (`details.layer_title`, `details.layer_id`). Общий текст кода («проверьте
 * введённые данные») не называет слой и не подсказывает переключиться на
 * основу, поэтому `errText` (`lib/dom.ts`) читает `details.code` наравне с
 * `details.reason`/`details.issue` и показывает `import.layerUnsupported` с
 * подстановкой имени слоя. Неизвестный `details.code` идёт прежним путём:
 * общий текст кода ошибки, серверный `message` не показывается (ADR daab6ac4).
 *
 * Клиентский `errText` — единственная точка перевода: main не форматирует
 * серверный отказ сам (ошибка e0c0ef0c). IPC-обработчик `system.importEtnx`
 * пробрасывает `EtnError` целым (конверт IPC сохраняет `code`/`details`),
 * рендерер восстанавливает его и зовёт `errText`. Проверка на уровне `errText`
 * покрывает тост GUI «Импорт не удался: …»; отдельный тест ниже держит сам
 * main-путь `system.importEtnx`.
 */

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';

import { EtnError } from '@etn/shared';

import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import { errText } from '../src/renderer/lib/dom.js';
import { DEFAULT_LANG, setLang, t } from '../src/renderer/lib/i18n.js';

/** Имя слоя из ответа сервера — подставляется в подсказку как есть. */
const LAYER_TITLE = 'Эксперимент августа';

/** Английский диагностический `message` сервера — пользователю не показывается. */
const SERVER_MESSAGE =
  `Importing into the layer "${LAYER_TITLE}" is not supported yet. ` +
  'Switch to the base layer and try again.';

/** Слова и идентификаторы, которых в пользовательском тексте быть не должно. */
const TECHNICAL_RE =
  /import_layer_unsupported|layer_id|layer_title|VALIDATION_ERROR|Importing|not supported|layer\s/;
const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

/** Тот же отказ, но конвертом IPC (`reviveIpcError` → `EtnError`). */
function layerUnsupportedError(): EtnError {
  return new EtnError('VALIDATION_ERROR', SERVER_MESSAGE, {
    code: 'import_layer_unsupported',
    layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
    layer_title: LAYER_TITLE,
  });
}

afterEach(() => {
  setLang(DEFAULT_LANG);
});

describe('errText: отказ импорта .etnx в небазовом слое', () => {
  it('422 с details.code и layer_title → подсказка с именем слоя, без серверного message', () => {
    const text = errText(layerUnsupportedError());
    assert.equal(text, t('import.layerUnsupported', LAYER_TITLE));
    assert.match(text, new RegExp(LAYER_TITLE), 'имя слоя подставлено');
    assert.notEqual(text, t('errors.code.VALIDATION_ERROR'), 'не общий текст кода');
    assert.doesNotMatch(text, TECHNICAL_RE, 'внутренних кодов и английского message нет');
    assert.doesNotMatch(text, UUID_RE, 'идентификатор слоя не показывается');
  });

  it('подсказка переведена во всех трёх локалях и сохраняет имя слоя', () => {
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      const text = errText(layerUnsupportedError());
      assert.equal(text, t('import.layerUnsupported', LAYER_TITLE), `язык ${lang}`);
      assert.match(text, new RegExp(LAYER_TITLE), `язык ${lang}: имя слоя на месте`);
      assert.notEqual(text, t('errors.code.VALIDATION_ERROR'), `язык ${lang}: не общий текст`);
      assert.equal(
        text.includes('\n'),
        false,
        `язык ${lang}: подсказка — одна строка без hard-wrap`,
      );
    }
  });

  it('неизвестный details.code → прежний общий текст кода', () => {
    const err = new EtnError('VALIDATION_ERROR', SERVER_MESSAGE, {
      code: 'some_future_refusal',
      layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
      layer_title: LAYER_TITLE,
    });
    const text = errText(err);
    assert.equal(text, t('errors.code.VALIDATION_ERROR'));
    assert.doesNotMatch(text, TECHNICAL_RE);
    assert.doesNotMatch(text, /some_future_refusal/);
  });

  it('details.code без имени слоя → прежний общий текст (UUID слоя не показываем)', () => {
    const err = new EtnError('VALIDATION_ERROR', SERVER_MESSAGE, {
      code: 'import_layer_unsupported',
      layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
      layer_title: null,
    });
    assert.equal(errText(err), t('errors.code.VALIDATION_ERROR'));
  });

  it('пустое или пробельное имя слоя → прежний общий текст, без подсказки с пустым именем', () => {
    for (const layerTitle of ['', '   ']) {
      const err = new EtnError('VALIDATION_ERROR', SERVER_MESSAGE, {
        code: 'import_layer_unsupported',
        layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
        layer_title: layerTitle,
      });
      assert.equal(
        errText(err),
        t('errors.code.VALIDATION_ERROR'),
        `layer_title ${JSON.stringify(layerTitle)}: общий текст, а не подсказка с пустым именем`,
      );
    }
  });

  it('конверт IPC (plain-объект после contextBridge) читается так же', () => {
    const envelope = {
      code: 'VALIDATION_ERROR',
      message: SERVER_MESSAGE,
      details: { code: 'import_layer_unsupported', layer_title: LAYER_TITLE },
    };
    assert.equal(errText(envelope), t('import.layerUnsupported', LAYER_TITLE));
  });

  it('другие детали VALIDATION_ERROR не перехватываются новым кодом', () => {
    // Прежние адресные ветки работают как раньше: роль сети и цепочка
    // `details.reason`/`details.issue` → текст причины.
    assert.equal(
      errText({ code: 'VALIDATION_ERROR', details: { role: 'table_of_contents' } }),
      t('thoughtTypes.deleteRoleBlocked', t('settings.label.uzlovoyTypeRazdela')),
    );
    assert.equal(
      errText({
        code: 'VALIDATION_ERROR',
        details: { status: 400, field: 'schedule', issue: 'no-occurrence' },
      }),
      t('errors.code.VALIDATION_ERROR.no-occurrence'),
    );
  });
});

describe('main: system.importEtnx пробрасывает серверный EtnError целым (DoD б)', () => {
  it('отказ сервера доходит до IPC с code/details без переформатирования', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-import-etnx-'));
    const file = path.join(dir, 'archive.etnx');
    writeFileSync(file, Buffer.from('PK\x03\x04'));
    const serverError = layerUnsupportedError();
    const received: unknown[][] = [];
    const fakeRest = {
      importEtnx: async (...args: unknown[]) => {
        received.push(args);
        throw serverError;
      },
    };
    const handlers = createHandlers({ getRest: () => fakeRest } as unknown as HandlerDeps);
    const handler = handlers.get('system.importEtnx');
    assert.ok(handler !== undefined, 'обработчик system.importEtnx зарегистрирован');
    try {
      await assert.rejects(
        () =>
          Promise.resolve(
            handler(['net-1', 'parent-1', file], { signal: new AbortController().signal }),
          ),
        (err: unknown) => {
          assert.ok(err instanceof EtnError, 'EtnError не завёрнут в plain-Error');
          assert.equal(err.code, 'VALIDATION_ERROR');
          assert.deepEqual(err.details, {
            code: 'import_layer_unsupported',
            layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
            layer_title: LAYER_TITLE,
          });
          assert.equal(err.message, SERVER_MESSAGE, 'сообщение не переформатировано');
          return true;
        },
      );
      assert.equal(received.length, 1, 'REST-клиент получил вызов');
      assert.equal(received[0]![0], 'net-1');
      assert.equal(received[0]![1], 'parent-1');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
