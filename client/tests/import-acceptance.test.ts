/**
 * Приёмочные клиентские тесты импорта `.etnx` версии 0.17.3 (задача ac1e7930,
 * подзадача F техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Покрытие клиентской части сценариев:
 *   * `a9b314b2` — импорт в слой сессии через GUI и отдельно в основу: пункт
 *     меню ведёт в `runImportFlow` с мыслью-родителем; диалог срезов, прогресс
 *     и уведомление показывают имя слоя сессии / локализованную «Основу»;
 *     эхо `meta.layer` доводится до уведомления; предупреждения
 *     (`home_thought_skipped`, `link_attachment_skipped`, конфликт флагов)
 *     показываются пользовательским текстом, а не машинным кодом; прогресс
 *     блокирует до завершения, уведомление — после закрытия (Q17);
 *   * `adbb198b` — импорт архива в сеть: контекстное меню и панель выделенных
 *     → выбор файла с фильтром `.etnx`/`.zip` → main читает файл и шлёт
 *     `archive_b64` + `parent_thought_id` (и срезы) на `POST /import/commit`
 *     → эхо слоя; ошибка импорта — `fail` + тост, без успешного уведомления;
 *     повтор с нулевыми `created` показывает сводку без предупреждений;
 *   * `6224c728` (клиентская граница) — файл больше 50 МиБ (`ETNX_MAX_BYTES`)
 *     не уходит на сервер: ни выбор файла, ни `system.importEtnx` его не
 *     отправляют.
 *
 * Дом — минимальный шим (конвенция `import-notification.test.ts`), файл зоны
 * `import-notification.test.ts` не меняется.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import { BASE_LAYER_ID, ETNX_MAX_BYTES, EtnError, type ImportSummary, type ImportWarning } from '@etn/shared';

import type { ImportEtnxResult, PickArchiveResult } from '../src/main/ipc/contract.js';
import { createHandlers, type HandlerDeps } from '../src/main/ipc/handlers.js';
import { RestClient } from '../src/main/net/rest-client.js';
import type { ImportProgressDialogHandle } from '../src/renderer/import-export/import-progress-dialog.js';
import type { ImportFlowDeps } from '../src/renderer/import-export/import-flow.js';
import { ShimElement } from './dom-shim.js';

function installShim(): void {
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body: new ShimElement('body'),
    activeElement: null,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
}

installShim();

const { setLang, t, DEFAULT_LANG } = await import('../src/renderer/lib/i18n.js');
const { importWarningText } = await import('../src/renderer/import-export/import-warnings.js');
const { buildImportNotification } = await import(
  '../src/renderer/import-export/import-notification.js'
);
const { runImportFlow } = await import('../src/renderer/import-export/import-flow.js');
const { errText } = await import('../src/renderer/lib/dom.js');
const { archiveDialogLabels } = await import('../src/renderer/lib/main-failure.js');

afterEach(() => {
  setLang(DEFAULT_LANG);
});

const CLIENT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readSource = (...parts: string[]): string =>
  readFileSync(path.join(CLIENT_ROOT, ...parts), 'utf8');

const CONTEXT_MENU_TS = readSource('src', 'renderer', 'canvas', 'context-menu.ts');
const SELECTION_TS = readSource('src', 'renderer', 'selection', 'selection.ts');
const HANDLERS_TS = readSource('src', 'main', 'ipc', 'handlers.ts');

const LAYER_ID = '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b';
const LAYER_TITLE = 'Слой импорта приёмки';
const PARENT_ID = 'parent-thought-acceptance';

/** Предупреждения сценария a9b314b2: HOME пропущен, вложение связи, флаг активности. */
const SCENARIO_WARNINGS: ImportWarning[] = [
  { code: 'home_thought_skipped', entity_type: 'thought', entity_id: 'home-arch' },
  {
    code: 'link_attachment_skipped',
    entity_type: 'attachment',
    entity_id: 'att-link',
    details: { link_id: 'link-1' },
  },
  {
    code: 'property_value_conflict',
    entity_type: 'thought',
    entity_id: 'thought-1',
    details: { property: 'active', existing_value: false, imported_value: true },
  },
];

function summaryFixture(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    thought_types_created: 0,
    thought_types_reused: 0,
    link_types_created: 0,
    link_types_reused: 0,
    properties_created: 0,
    property_definitions_created: 0,
    thoughts_created: 2,
    thoughts_updated: 1,
    thoughts_reused: 0,
    thoughts_skipped: 0,
    link_duplicates: 0,
    links_created: 1,
    permanent_comments_updated: 1,
    chronological_comments_added: 1,
    chronological_comments_skipped: 0,
    chronological_link_targets_skipped: 0,
    property_values_set: 0,
    attachments_imported: 1,
    attachments_skipped: 1,
    publications_created: 0,
    publications_updated: 0,
    shelves_created: 0,
    shelves_updated: 0,
    publication_order_skipped: 0,
    warnings: [],
    manifest_version: '1.2',
    ...overrides,
  };
}

interface FlowHarness {
  deps: ImportFlowDeps;
  calls: {
    pickLabels: Array<{ title?: string; filterName?: string }>;
    dialogs: Array<{ filePath: string; layerTitle: string }>;
    progressOpened: Array<{ filename: string; layerTitle: string }>;
    imports: Array<{
      networkId: string;
      parentThoughtId: string;
      filePath: string;
      options: unknown;
    }>;
    notices: Array<{ text: string; kind: string }>;
    partials: Array<{ text: string; problems: number }>;
  };
  progress: {
    complete: Array<{ summary: ImportSummary; layerTitle: string | null | undefined }>;
    fail: string[];
    close: () => void;
  };
}

function makeHarness(over: Partial<ImportFlowDeps> = {}): FlowHarness {
  const calls: FlowHarness['calls'] = {
    pickLabels: [],
    dialogs: [],
    progressOpened: [],
    imports: [],
    notices: [],
    partials: [],
  };
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const progress: FlowHarness['progress'] = {
    complete: [],
    fail: [],
    close: () => resolveClosed(),
  };
  const handle: ImportProgressDialogHandle = {
    closed,
    complete: (summary, layerTitle) => {
      progress.complete.push({ summary, layerTitle });
    },
    fail: (errorText) => {
      progress.fail.push(errorText);
    },
  };
  const deps: ImportFlowDeps = {
    pickArchiveFile: async (labels): Promise<PickArchiveResult> => {
      calls.pickLabels.push(labels);
      return { status: 'ok', filePath: 'C:\\tmp\\import-acceptance.etnx' };
    },
    showImportDialog: async (filePath, layerTitle) => {
      calls.dialogs.push({ filePath, layerTitle });
      return {
        filePath,
        options: { include_types: true, include_attachments: true, include_chronology: true },
      };
    },
    openProgressDialog: (options) => {
      calls.progressOpened.push(options);
      return handle;
    },
    importEtnx: async (networkId, parentThoughtId, filePath, options) => {
      calls.imports.push({ networkId, parentThoughtId, filePath, options });
      return okResult();
    },
    currentLayer: () => ({ id: LAYER_ID, title: LAYER_TITLE }),
    notice: (text, kind) => {
      calls.notices.push({ text, kind: kind ?? 'info' });
    },
    noticePartial: (text, problems) => {
      calls.partials.push({ text, problems });
    },
    ...over,
  };
  return { deps, calls, progress };
}

function okResult(over: Partial<Extract<ImportEtnxResult, { status: 'ok' }>> = {}): ImportEtnxResult {
  return {
    status: 'ok',
    filename: 'import-acceptance.etnx',
    summary: summaryFixture(),
    layer: { id: LAYER_ID, title: LAYER_TITLE },
    ...over,
  };
}

/** Прокрутить очередь микрозадач. */
async function tick(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Нижняя граница границы файла: зеркало `ETNX_MAX_BYTES` сервера. */
const PICK_MAX_BYTES = 50 * 1024 * 1024;

describe('приёмка импорта .etnx 0.17.3 (F, ac1e7930): GUI и main-граница', () => {
  it('adbb198b: меню мысли и панель выделенных ведут в runImportFlow с мыслью-родителем; пункт «Импорт…» переведён; фильтр и потолок файла', () => {
    assert.ok(
      /menuAction\(\s*t\('contextMenu\.import'\),\s*\(\)\s*=>\s*void importToThought\(networkId,\s*target\.id\)\s*\)/.test(
        CONTEXT_MENU_TS,
      ),
      'контекстное меню мысли: «Импорт…» → importToThought(networkId, target.id)',
    );
    assert.ok(
      /async function importToThought\([^)]*\)[\s\S]*?runImportFlow\(networkId,\s*parentThoughtId\)/.test(
        CONTEXT_MENU_TS,
      ),
      'context-menu: выбранная мысль становится родителем runImportFlow',
    );
    assert.ok(
      /label:\s*t\('contextMenu\.import'\)/.test(SELECTION_TS),
      'панель выделенных: пункт «Импорт…»',
    );
    assert.ok(
      /runImportFlow\(networkId,\s*parentId\)/.test(SELECTION_TS),
      'selection: выбранная мысль становится родителем runImportFlow',
    );

    assert.equal(ETNX_MAX_BYTES, PICK_MAX_BYTES, 'потолок сервера = зеркало клиента');
    assert.ok(
      /extensions:\s*\['etnx',\s*'zip'\]/.test(HANDLERS_TS),
      'фильтр системного диалога — .etnx / .zip',
    );
    assert.ok(
      /const PICK_ETNX_MAX_BYTES = 50 \* 1024 \* 1024;/.test(HANDLERS_TS),
      'клиентский потолок файла — 50 МиБ',
    );

    const expected: Record<'ru' | 'en' | 'zh', { item: string; base: string }> = {
      ru: { item: 'Импорт…', base: 'Основа' },
      en: { item: 'Import…', base: 'Base' },
      zh: { item: '导入…', base: '基础层' },
    };
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      assert.equal(t('contextMenu.import'), expected[lang].item, `${lang}: пункт меню`);
      assert.equal(t('layers.menu.base'), expected[lang].base, `${lang}: имя базового слоя`);
      const labels = archiveDialogLabels();
      assert.ok((labels.title ?? '').length > 0, `${lang}: заголовок диалога файла`);
      assert.ok((labels.filterName ?? '').length > 0, `${lang}: подпись фильтра диалога`);
      assert.doesNotMatch(labels.title ?? '', /%\d+/, `${lang}: без незаполненных подстановок`);
      assert.doesNotMatch(labels.filterName ?? '', /%\d+/, `${lang}: без незаполненных подстановок`);
    }
  });

  it('a9b314b2: импорт в слой сессии — диалог с именем слоя, блокирующий прогресс, эхо слоя и тексты предупреждений в уведомлении', async () => {
    setLang('ru');
    const summary = summaryFixture({ warnings: SCENARIO_WARNINGS });
    let resolveImport!: (value: ImportEtnxResult) => void;
    const harness = makeHarness();
    harness.deps.importEtnx = (networkId, parentThoughtId, filePath, options) => {
      harness.calls.imports.push({ networkId, parentThoughtId, filePath, options });
      return new Promise<ImportEtnxResult>((resolve) => {
        resolveImport = resolve;
      });
    };

    const run = runImportFlow('net-acceptance', PARENT_ID, harness.deps);
    await tick();

    // 1. Диалог выбора файла — с подписями из словаря.
    assert.equal(harness.calls.pickLabels.length, 1);
    assert.deepEqual(harness.calls.pickLabels[0], archiveDialogLabels());
    // 2. Диалог срезов показывает имя слоя сессии.
    assert.deepEqual(harness.calls.dialogs, [
      { filePath: 'C:\\tmp\\import-acceptance.etnx', layerTitle: LAYER_TITLE },
    ]);
    // 3. Блокирующий диалог прогресса открыт ДО обращения к main.
    assert.deepEqual(harness.calls.progressOpened, [
      { filename: 'import-acceptance.etnx', layerTitle: LAYER_TITLE },
    ]);
    // 4. Родитель из меню и срезы диалога дошли до main как есть.
    assert.deepEqual(harness.calls.imports, [
      {
        networkId: 'net-acceptance',
        parentThoughtId: PARENT_ID,
        filePath: 'C:\\tmp\\import-acceptance.etnx',
        options: { include_types: true, include_attachments: true, include_chronology: true },
      },
    ]);
    assert.equal(harness.progress.complete.length, 0, 'импорт ещё идёт — диалог открыт');
    assert.equal(harness.calls.partials.length, 0, 'уведомление ждёт закрытия диалога');
    assert.equal(harness.calls.notices.length, 0, 'ошибок нет');

    resolveImport(okResult({ summary }));
    await tick();

    // 5. Завершение: эхо слоя сессии уходит в диалог прогресса.
    assert.equal(harness.progress.complete.length, 1);
    assert.equal(harness.progress.complete[0]!.summary, summary);
    assert.equal(harness.progress.complete[0]!.layerTitle, LAYER_TITLE, 'эхо meta.layer — слой сессии');
    assert.equal(harness.calls.partials.length, 0, 'уведомление — только после закрытия диалога');

    harness.progress.close();
    await run;

    // 6. Уведомление: заголовок с файлом и слоем, предупреждения — текстом.
    assert.equal(harness.calls.notices.length, 0, 'успех — не error-тост');
    assert.equal(harness.calls.partials.length, 1);
    const partial = harness.calls.partials[0]!;
    const expectedText = buildImportNotification('import-acceptance.etnx', summary, LAYER_TITLE).text;
    assert.equal(partial.text, expectedText, 'уведомление потока = уведомление по сводке');
    assert.equal(partial.problems, SCENARIO_WARNINGS.length, 'problems = число предупреждений');
    assert.ok(
      partial.text.includes(t('import.result.head', ['import-acceptance.etnx', LAYER_TITLE])),
      'имя файла и слой сессии в заголовке уведомления',
    );
    for (const warning of SCENARIO_WARNINGS) {
      assert.ok(
        partial.text.includes(importWarningText(warning)),
        `предупреждение ${warning.code} показано пользовательским текстом`,
      );
      assert.equal(
        partial.text.includes(warning.code),
        false,
        `машинный код ${warning.code} не показывается`,
      );
    }
    assert.equal(partial.text.includes('home_thought_skipped'), false);
    assert.equal(partial.text.includes('link_attachment_skipped'), false);
  });

  it('a9b314b2: импорт в основу — локализованная «Основа» в диалоге, прогрессе и уведомлении во всех локалях', async () => {
    const expected: Record<'ru' | 'en' | 'zh', string> = {
      ru: 'Основа',
      en: 'Base',
      zh: '基础层',
    };
    for (const lang of ['ru', 'en', 'zh'] as const) {
      setLang(lang);
      const base = t('layers.menu.base');
      assert.equal(base, expected[lang], `${lang}: локализованное имя основы`);

      // Сценарий 1: сессия основы в сторе (id = BASE_LAYER_ID) и эхо основы.
      const fromStore = makeHarness({
        currentLayer: () => ({ id: BASE_LAYER_ID, title: 'Основа' }),
        importEtnx: async () =>
          okResult({ layer: { id: BASE_LAYER_ID, title: 'Основа' }, summary: summaryFixture() }),
      });
      fromStore.progress.close();
      await runImportFlow('net-acceptance', PARENT_ID, fromStore.deps);
      assert.equal(fromStore.calls.dialogs[0]!.layerTitle, base, `${lang}: диалог срезов (стор)`);
      assert.equal(fromStore.calls.progressOpened[0]!.layerTitle, base, `${lang}: прогресс (стор)`);
      assert.equal(fromStore.progress.complete[0]!.layerTitle, base, `${lang}: эхо (стор)`);
      const storedText = fromStore.calls.partials[0]!.text;
      assert.ok(
        storedText.includes(t('import.result.head', ['import-acceptance.etnx', base])),
        `${lang}: уведомление с локализованной основой (стор)`,
      );
      assert.equal(
        storedText.includes('Основа'),
        lang === 'ru',
        `${lang}: сырое серверное имя основы не показано (стор)`,
      );

      // Сценарий 2: сессии слоя нет (currentLayer = null), сервер эха не прислал.
      const noLayer = makeHarness({
        currentLayer: () => null,
        importEtnx: async () => okResult({ layer: null, summary: summaryFixture() }),
      });
      noLayer.progress.close();
      await runImportFlow('net-acceptance', PARENT_ID, noLayer.deps);
      assert.equal(noLayer.calls.dialogs[0]!.layerTitle, base, `${lang}: диалог срезов (null)`);
      assert.equal(noLayer.calls.progressOpened[0]!.layerTitle, base, `${lang}: прогресс (null)`);
      assert.equal(noLayer.progress.complete[0]!.layerTitle, null, `${lang}: эха нет`);
      assert.ok(
        noLayer.calls.partials[0]!.text.includes(
          t('import.result.head', ['import-acceptance.etnx', base]),
        ),
        `${lang}: уведомление с локализованной основой (null)`,
      );
    }
  });

  it('a9b314b2: эхо слоя ответа важнее слоя стора — диалог прогресса и уведомление показывают фактический слой', async () => {
    setLang('ru');
    const echoTitle = 'Слой из ответа сервера';
    const harness = makeHarness({
      currentLayer: () => ({ id: LAYER_ID, title: LAYER_TITLE }),
      importEtnx: async () =>
        okResult({
          layer: { id: 'layer-response', title: echoTitle },
          summary: summaryFixture(),
        }),
    });
    harness.progress.close();
    await runImportFlow('net-acceptance', PARENT_ID, harness.deps);
    assert.equal(harness.calls.dialogs[0]!.layerTitle, LAYER_TITLE, 'до импорта — слой сессии');
    assert.equal(harness.progress.complete[0]!.layerTitle, echoTitle, 'после импорта — эхо ответа');
    assert.ok(
      harness.calls.partials[0]!.text.includes(t('import.result.head', ['import-acceptance.etnx', echoTitle])),
      'уведомление с фактическим слоем из эха',
    );
  });

  it('adbb198b: ошибка импорта — fail в блокирующем диалоге и тост после закрытия, успешного уведомления нет', async () => {
    setLang('ru');
    const err = new EtnError('VALIDATION_ERROR', 'The archive is not a valid .etnx (zip) file or it is corrupted.', {
      reason: 'invalid_zip',
    });
    const harness = makeHarness({
      importEtnx: async () => {
        throw err;
      },
    });
    const run = runImportFlow('net-acceptance', PARENT_ID, harness.deps);
    await tick();
    const expectedFail = errText(err);
    assert.deepEqual(harness.progress.fail, [expectedFail], 'ошибка показана в диалоге прогресса');
    assert.equal(harness.progress.complete.length, 0, 'успешного завершения нет');
    assert.equal(harness.calls.notices.length, 0, 'тост ждёт закрытия блокирующего диалога');
    harness.progress.close();
    await run;
    assert.equal(harness.calls.partials.length, 0, 'уведомления об успехе нет');
    assert.deepEqual(harness.calls.notices, [
      { text: t('contextMenu.importNotSucceeded', expectedFail), kind: 'error' },
    ]);
  });

  it('adbb198b: отказ main до старта (файл не читается / больше 50 МиБ) — тост без прогресса и импорта', async () => {
    setLang('ru');
    for (const picked of [
      { status: 'error', code: 'archive_unreadable' } as const,
      { status: 'error', code: 'archive_too_large', max_bytes: ETNX_MAX_BYTES } as const,
    ]) {
      const harness = makeHarness({
        pickArchiveFile: async () => picked,
      });
      await runImportFlow('net-acceptance', PARENT_ID, harness.deps);
      assert.equal(harness.calls.dialogs.length, 0, `${picked.code}: диалог срезов не открыт`);
      assert.equal(harness.calls.progressOpened.length, 0, `${picked.code}: прогресс не открыт`);
      assert.equal(harness.calls.imports.length, 0, `${picked.code}: запрос на сервер не ушёл`);
      assert.equal(harness.calls.partials.length, 0);
      const expectedText =
        picked.code === 'archive_too_large'
          ? t('mainFailure.archiveTooLarge', String(ETNX_MAX_BYTES))
          : t('mainFailure.archiveUnreadable');
      assert.deepEqual(
        harness.calls.notices,
        [{ text: t('contextMenu.importNotSucceeded', expectedText), kind: 'error' }],
        `${picked.code}: тост с локализованным текстом`,
      );
      assert.equal(
        t('contextMenu.importNotSucceeded', expectedText).includes(picked.code),
        false,
        `${picked.code}: машинный код не показан`,
      );
    }
  });

  it('c49bb874 (клиент): повторный импорт с нулевыми created — сводка обновлений без предупреждений', async () => {
    setLang('ru');
    const repeatSummary = summaryFixture({
      thoughts_created: 0,
      thoughts_updated: 2,
      links_created: 0,
      permanent_comments_updated: 1,
      chronological_comments_added: 0,
      attachments_imported: 0,
      attachments_skipped: 1,
      warnings: [],
    });
    const harness = makeHarness({
      importEtnx: async () => okResult({ summary: repeatSummary }),
    });
    harness.progress.close();
    await runImportFlow('net-acceptance', PARENT_ID, harness.deps);
    assert.equal(harness.progress.complete.length, 1);
    const partial = harness.calls.partials[0]!;
    assert.equal(partial.problems, 0, 'предупреждений нет');
    assert.equal(partial.text, buildImportNotification('import-acceptance.etnx', repeatSummary, LAYER_TITLE).text);
    assert.ok(
      partial.text.includes(t('import.result.head', ['import-acceptance.etnx', LAYER_TITLE])),
    );
    assert.equal(partial.text.includes(t('import.result.warnings', '')), false, 'секции предупреждений нет');
  });

  it('adbb198b: main-граница — RestClient.importEtnx шлёт archive_b64, parent_thought_id и срезы, читает meta.layer', async () => {
    const summary = summaryFixture();
    const layer = { id: LAYER_ID, title: LAYER_TITLE };
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const body = JSON.stringify({ data: summary, meta: { layer } });
    const fetchStub = ((url: string, init?: RequestInit): Promise<Response> => {
      calls.push({ url, init: init ?? {} });
      const response = {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        text: () => Promise.resolve(body),
        json: () => Promise.resolve(JSON.parse(body)),
      } as unknown as Response;
      return Promise.resolve(response);
    }) as unknown as typeof fetch;
    const client = new RestClient({
      baseUrl: 'http://localhost:3000',
      getApiKey: async () => 'etn_testkey',
      getClientId: () => '11111111-1111-1111-1111-111111111111',
      clientVersion: '0.17.3',
      fetchImpl: fetchStub,
      random: () => 0,
    });

    const slices = { include_types: true, include_attachments: false, include_chronology: true };
    const result = await client.importEtnx('net-acceptance', PARENT_ID, 'UEsDBAo=', slices);
    assert.deepEqual(result, { summary, layer });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.init.method, 'POST');
    assert.match(
      String(calls[0]!.url),
      /\/api\/v1\/networks\/net-acceptance\/import\/commit$/,
      'маршрут commit для сети-приёмника',
    );
    const sent = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
    assert.deepEqual(sent, {
      archive_b64: 'UEsDBAo=',
      parent_thought_id: PARENT_ID,
      etnx: slices,
    });

    // Без срезов поле etnx не отправляется (поведение по умолчанию — все срезы).
    const { fetch: fetch2, calls: calls2 } = (() => {
      const push: Array<{ url: string; init: RequestInit }> = [];
      const f = ((url: string, init?: RequestInit): Promise<Response> => {
        push.push({ url, init: init ?? {} });
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          text: () => Promise.resolve(body),
          json: () => Promise.resolve(JSON.parse(body)),
        } as unknown as Response);
      }) as unknown as typeof fetch;
      return { fetch: f, calls: push };
    })();
    const client2 = new RestClient({
      baseUrl: 'http://localhost:3000',
      getApiKey: async () => 'etn_testkey',
      getClientId: () => '11111111-1111-1111-1111-111111111111',
      clientVersion: '0.17.3',
      fetchImpl: fetch2,
      random: () => 0,
    });
    await client2.importEtnx('net-acceptance', PARENT_ID, 'UEsDBAo=');
    const sent2 = JSON.parse(String(calls2[0]!.init.body)) as Record<string, unknown>;
    assert.equal('etnx' in sent2, false, 'без срезов etnx не передаётся');
    assert.deepEqual(sent2, { archive_b64: 'UEsDBAo=', parent_thought_id: PARENT_ID });
  });

  it('adbb198b / 6224c728: IPC system.importEtnx читает файл, передаёт base64, родителя и срезы; лимит 50 МиБ и нечитаемый файл не уходят на сервер', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'etn-import-acceptance-'));
    const bytes = Buffer.from('PK\x03\x04etnx-acceptance-bytes', 'utf8');
    const filePath = path.join(dir, 'layer-import.etnx');
    writeFileSync(filePath, bytes);
    const summary = summaryFixture();
    const layer = { id: LAYER_ID, title: LAYER_TITLE };
    const restCalls: Array<{
      networkId: string;
      parentThoughtId: string;
      archiveB64: string;
      slices: unknown;
    }> = [];
    const handlers = createHandlers({
      getRest: () =>
        ({
          importEtnx: async (
            networkId: string,
            parentThoughtId: string,
            archiveB64: string,
            slices?: unknown,
          ) => {
            restCalls.push({ networkId, parentThoughtId, archiveB64, slices });
            return { summary, layer };
          },
        }) as never,
    } as unknown as HandlerDeps);
    const handler = handlers.get('system.importEtnx');
    assert.ok(handler !== undefined, 'обработчик system.importEtnx зарегистрирован');
    const ctx = { signal: new AbortController().signal };
    const call = (...args: unknown[]): Promise<unknown> =>
      Promise.resolve(handler(args, ctx));
    try {
      const slices = { include_types: true, include_attachments: false, include_chronology: true };
      const ok = await call('net-acceptance', PARENT_ID, filePath, slices);
      assert.deepEqual(ok, {
        status: 'ok',
        filename: 'layer-import.etnx',
        summary,
        layer,
      });
      assert.equal(restCalls.length, 1);
      assert.deepEqual(restCalls[0], {
        networkId: 'net-acceptance',
        parentThoughtId: PARENT_ID,
        archiveB64: bytes.toString('base64'),
        slices,
      });

      // Нечитаемый файл — код ошибки без обращения к серверу.
      const unreadable = await call('net-acceptance', PARENT_ID, path.join(dir, 'missing.etnx'), slices);
      assert.deepEqual(unreadable, { status: 'error', code: 'archive_unreadable' });
      assert.equal(restCalls.length, 1, 'нечитаемый файл на сервер не отправлен');

      // Файл больше 50 МиБ — код ошибки без чтения в base64 и без запроса.
      const overPath = path.join(dir, 'over-limit.etnx');
      writeFileSync(overPath, Buffer.alloc(ETNX_MAX_BYTES + 1, 0x41));
      const tooLarge = await call('net-acceptance', PARENT_ID, overPath, slices);
      assert.deepEqual(tooLarge, {
        status: 'error',
        code: 'archive_too_large',
        max_bytes: ETNX_MAX_BYTES,
      });
      assert.equal(restCalls.length, 1, 'файл больше 50 МиБ на сервер не отправлен');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
