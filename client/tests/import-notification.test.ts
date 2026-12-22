/**
 * Импорт `.etnx`: тексты предупреждений и уведомление о результате (задача
 * 423a4288, Q11 и Q17 техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1;
 * требование 6679e3d3).
 *
 * Покрыто:
 *  - каждый машинный код предупреждения получает пользовательский текст из
 *    словаря во всех трёх локалях (без сырого кода и незаполненных `%N`);
 *  - неизвестный код не роняет уведомление — нейтральный текст с кодом;
 *  - уведомление о результате: счётчики (не только четыре), extras, сводка
 *    пропусков с отсылкой к текстам заметок (Q11), предупреждения и их
 *    обрезка, `problems = warnings.length`;
 *  - поток импорта `runImportFlow`: отмена только до старта (выбор файла,
 *    лимит, диалог срезов), блокирующий диалог прогресса до завершения,
 *    уведомление после закрытия диалога, ошибка — `fail` + тост.
 *
 * Дом — минимальный шим (конвенция `import-dialog-cancel.test.ts`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import { BASE_LAYER_ID, EtnError, type ImportSummary, type ImportWarning } from '@etn/shared';

import type { ImportEtnxResult } from '../src/main/ipc/contract.js';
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
const { importWarningText, importWarningLines } = await import(
  '../src/renderer/import-export/import-warnings.js'
);
const { buildImportNotification, IMPORT_NOTIFICATION_MAX_WARNINGS } = await import(
  '../src/renderer/import-export/import-notification.js'
);
const { runImportFlow } = await import('../src/renderer/import-export/import-flow.js');

afterEach(() => {
  setLang(DEFAULT_LANG);
});

/** Набор предупреждений всех кодов контракта импорта. */
const WARNINGS: ImportWarning[] = [
  {
    code: 'property_value_conflict',
    entity_type: 'thought',
    entity_id: 't1',
    details: { property: 'p1', existing_value: 'old', imported_value: 'new' },
  },
  {
    code: 'property_value_conflict',
    entity_type: 'thought',
    entity_id: 't1',
    details: { property: 'active', existing_value: true, imported_value: false },
  },
  {
    code: 'property_value_conflict',
    entity_type: 'link',
    entity_id: 'l1',
    details: { property: 'marked_for_deletion', existing_value: false, imported_value: true },
  },
  {
    code: 'type_name_mismatch',
    entity_type: 'thought_type',
    entity_id: 'tt1',
    details: { field: 'name', existing_value: 'A', imported_value: 'B' },
  },
  {
    code: 'property_name_mismatch',
    entity_type: 'property',
    entity_id: 'p1',
    details: { field: 'value_type', existing_value: 'text', imported_value: 'number' },
  },
  {
    code: 'binding_name_mismatch',
    entity_type: 'type_property',
    entity_id: 'tp1',
    details: { field: 'required', existing_value: false, imported_value: true },
  },
  {
    code: 'chronology_link_target_skipped',
    entity_type: 'comment',
    entity_id: 'c1',
    details: { link_id: 'l1' },
  },
  {
    code: 'chronology_link_target_skipped',
    entity_type: 'comment',
    entity_id: 'c2',
    details: { link_id: null, reason: 'no_thought_target' },
  },
  {
    code: 'link_id_collision',
    entity_type: 'link',
    entity_id: 'l2',
    details: { manifest_id: 'l3' },
  },
  {
    code: 'title_match_ambiguous',
    entity_type: 'thought',
    entity_id: 't2',
  },
  {
    code: 'duplicate_title_in_archive',
    entity_type: 'thought',
    entity_id: 't3',
  },
  {
    code: 'type_property_overrides_skipped',
  },
  {
    code: 'attachment_without_binary_skipped',
    entity_type: 'attachment',
    entity_id: 'a1',
  },
  {
    code: 'link_attachment_skipped',
    entity_type: 'attachment',
    entity_id: 'a2',
    details: { link_id: 'l4' },
  },
  {
    code: 'home_thought_skipped',
    entity_type: 'thought',
    entity_id: 'home1',
  },
  {
    code: 'comment_targets_limit_exceeded',
    entity_type: 'comment',
    entity_id: 'c3',
    details: { count: 120, limit: 100 },
  },
  {
    code: 'id_tombstone_restored',
    entity_type: 'thought',
    entity_id: 't4',
  },
  {
    code: 'attachment_owner_unresolved_skipped',
    entity_type: 'attachment',
    entity_id: 'a3',
    details: { owner_type: 'thought', owner_id: 't5' },
  },
];

/** Итог импорта со всеми различимыми счётчиками. */
function summaryFixture(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    thought_types_created: 1,
    thought_types_reused: 11,
    link_types_created: 2,
    link_types_reused: 12,
    properties_created: 3,
    property_definitions_created: 4,
    thoughts_created: 3,
    thoughts_updated: 2,
    thoughts_reused: 1,
    thoughts_skipped: 0,
    link_duplicates: 1,
    links_created: 4,
    permanent_comments_updated: 5,
    chronological_comments_added: 6,
    chronological_comments_skipped: 2,
    chronological_link_targets_skipped: 3,
    property_values_set: 7,
    attachments_imported: 8,
    attachments_skipped: 1,
    publications_created: 1,
    publications_updated: 13,
    shelves_created: 2,
    shelves_updated: 14,
    publication_order_skipped: 2,
    warnings: [WARNINGS[0]!, WARNINGS[1]!],
    manifest_version: '1.0',
    ...overrides,
  };
}

describe('import.warning: тексты предупреждений по code и details (Q11)', () => {
  it('каждый код переведён во всех трёх локалях: без сырого кода и %N', () => {
    for (const lang of ['ru', 'en', 'zh'] as const) {
      assert.equal(setLang(lang), true, `язык ${lang} зарегистрирован`);
      for (const warning of WARNINGS) {
        const text = importWarningText(warning);
        assert.ok(text.length > 0, `${lang}: пустой текст для ${warning.code}`);
        assert.doesNotMatch(text, /%\d+/, `${lang}: незаполненная подстановка в ${warning.code}`);
        assert.equal(
          text.includes(warning.code),
          false,
          `${lang}: машинный код ${warning.code} не показывается пользователю`,
        );
        assert.equal(text.includes('\n'), false, `${lang}: одна строка без hard-wrap`);
      }
    }
  });

  it('ru: property_value_conflict различает значения свойств, активность и корзину', () => {
    setLang('ru');
    assert.equal(
      importWarningText(WARNINGS[0]!),
      t('import.warning.propertyValueConflict', ['old', 'new']),
    );
    const active = importWarningText(WARNINGS[1]!);
    assert.equal(active, t('import.warning.activeConflict', [t('valueEditor.da'), t('valueEditor.no')]));
    const marked = importWarningText(WARNINGS[2]!);
    assert.equal(
      marked,
      t('import.warning.markedConflict', [t('valueEditor.no'), t('valueEditor.da')]),
    );
    assert.ok(active.includes(t('valueEditor.da')) && active.includes(t('valueEditor.no')));
  });

  it('ru: идентификаторы и числа из details подставлены, null не печатается', () => {
    setLang('ru');
    const collision = importWarningText(WARNINGS[8]!);
    assert.equal(collision, t('import.warning.linkIdCollision', 'l3'));
    assert.ok(collision.includes('l3'));
    const limit = importWarningText(WARNINGS[15]!);
    assert.equal(limit, t('import.warning.commentTargetsLimitExceeded', ['120', '100']));
    assert.ok(limit.includes('120') && limit.includes('100'));
    const noTarget = importWarningText(WARNINGS[7]!);
    assert.equal(noTarget, t('import.warning.chronologyNoThoughtTarget'));
    assert.equal(noTarget.includes('null'), false, 'null не показывается');
    const linkTarget = importWarningText(WARNINGS[6]!);
    assert.equal(linkTarget, t('import.warning.chronologyLinkTargetSkipped', 'l1'));
    const linkAttachment = importWarningText(WARNINGS[13]!);
    assert.equal(linkAttachment, t('import.warning.linkAttachmentSkipped', 'l4'));
    assert.ok(linkAttachment.includes('l4'));
  });

  it('ru: attachment_owner_unresolved_skipped подставляет тип и id владельца (оба типа)', () => {
    setLang('ru');
    const thoughtText = importWarningText(WARNINGS[17]!);
    assert.equal(
      thoughtText,
      t('import.warning.attachmentOwnerUnresolvedSkipped', ['thought', 't5']),
    );
    assert.ok(thoughtText.includes('t5'));
    const publicationText = importWarningText({
      ...WARNINGS[17]!,
      details: { owner_type: 'publication', owner_id: 'p9' },
    });
    assert.equal(
      publicationText,
      t('import.warning.attachmentOwnerUnresolvedSkipped', ['publication', 'p9']),
    );
    assert.ok(publicationText.includes('p9'));
    const missing = importWarningText({ code: 'attachment_owner_unresolved_skipped' });
    assert.equal(
      missing,
      t('import.warning.attachmentOwnerUnresolvedSkipped', ['—', '—']),
    );
    assert.equal(missing.includes('undefined'), false);
  });

  it('property_value_conflict без details не падает и не печатает undefined', () => {
    setLang('ru');
    const text = importWarningText({ code: 'property_value_conflict' });
    assert.equal(text, t('import.warning.propertyValueConflict', ['—', '—']));
    assert.equal(text.includes('undefined'), false);
  });

  it('неизвестный код — нейтральный текст с кодом, без исключения и %N', () => {
    for (const lang of ['ru', 'en', 'zh'] as const) {
      setLang(lang);
      const text = importWarningText({ code: 'future_warning_code' });
      assert.equal(text, t('import.warning.unknown', 'future_warning_code'), `язык ${lang}`);
      assert.ok(text.includes('future_warning_code'));
      assert.doesNotMatch(text, /%\d+/);
    }
  });

  it('importWarningLines форматирует список в исходном порядке', () => {
    setLang('ru');
    const lines = importWarningLines([WARNINGS[11]!, WARNINGS[9]!]);
    assert.deepEqual(lines, [
      importWarningText(WARNINGS[11]!),
      importWarningText(WARNINGS[9]!),
    ]);
  });
});

describe('buildImportNotification: уведомление о результате импорта (Q11)', () => {
  it('ru: счётчики, extras, сводка пропусков и предупреждения', () => {
    setLang('ru');
    const summary = summaryFixture();
    const notification = buildImportNotification('a.etnx', summary, 'Слой X');
    assert.equal(notification.problems, summary.warnings.length);
    assert.equal(notification.warnings.length, 2);
    assert.deepEqual(notification.warnings, importWarningLines(summary.warnings));
    assert.ok(
      notification.text.includes(t('import.result.head', ['a.etnx', 'Слой X'])),
      'имя файла и целевой слой',
    );
    assert.ok(
      notification.text.includes(t('import.result.counters', [3, 2, 1, 4, 8, 6, 5, 7])),
      'счётчики мыслей, связей, вложений, хронологии, комментариев и значений свойств',
    );
    assert.ok(
      notification.text.includes(t('import.result.extra', [1, 11, 2, 12, 3, 4, 1, 13, 2, 14])),
      'типы (создано/переиспользовано), свойства, привязки, публикации и полки (создано/обновлено)',
    );
    assert.ok(
      notification.text.includes(t('import.result.skipped', [0, 1, 2, 3, 1, 2])),
      'сводка пропусков',
    );
    assert.ok(
      notification.text.includes('текстах заметок'),
      'Q11: детали — в текстах заметок',
    );
    assert.ok(notification.text.includes(importWarningText(summary.warnings[0]!)));
    assert.ok(notification.text.includes(importWarningText(summary.warnings[1]!)));
  });

  it('без предупреждений секции предупреждений нет, problems = 0', () => {
    setLang('ru');
    const summary = summaryFixture({ warnings: [] });
    const notification = buildImportNotification('a.etnx', summary, 'Основа');
    assert.equal(notification.problems, 0);
    assert.deepEqual(notification.warnings, []);
    const expected = [
      t('import.result.head', ['a.etnx', 'Основа']),
      t('import.result.counters', [3, 2, 1, 4, 8, 6, 5, 7]),
      t('import.result.extra', [1, 11, 2, 12, 3, 4, 1, 13, 2, 14]),
      t('import.result.skipped', [0, 1, 2, 3, 1, 2]),
    ].join(' ');
    assert.equal(notification.text, expected);
  });

  it('больше 5 предупреждений: первые 5 и «… и ещё N», полный список — в warnings', () => {
    setLang('ru');
    const many = Array.from({ length: IMPORT_NOTIFICATION_MAX_WARNINGS + 3 }, (_, i) => ({
      code: 'title_match_ambiguous',
      entity_type: 'thought' as const,
      entity_id: `t${i}`,
    }));
    const summary = summaryFixture({ warnings: many });
    const notification = buildImportNotification('a.etnx', summary, 'Слой X');
    assert.equal(notification.problems, many.length);
    assert.equal(notification.warnings.length, many.length);
    const shown = notification.warnings.slice(0, IMPORT_NOTIFICATION_MAX_WARNINGS);
    const list = `${shown.join(' ')} ${t('import.result.moreWarnings', 3)}`;
    assert.ok(notification.text.includes(t('import.result.warnings', list)));
    assert.equal(
      notification.text.includes(t('import.result.moreWarnings', 4)),
      false,
      'скрытых должно быть ровно 3',
    );
    assert.equal(
      notification.text.split(importWarningText(many[0]!)).length - 1,
      IMPORT_NOTIFICATION_MAX_WARNINGS,
      'в тексте ровно 5 одинаковых предупреждений',
    );
    assert.equal(notification.text.includes('..'), false, 'нет двойной точки при обрезке');
    assert.equal(notification.text.includes('.;'), false, 'нет «.;» при обрезке');
  });

  it('два и более предупреждений: без «.;» — тексты разделены пробелом (ru/en/zh)', () => {
    for (const lang of ['ru', 'en', 'zh'] as const) {
      setLang(lang);
      const summary = summaryFixture({ warnings: [WARNINGS[0]!, WARNINGS[1]!] });
      const notification = buildImportNotification('a.etnx', summary, 'Layer X');
      const [first, second] = notification.warnings as [string, string];
      assert.ok(first.length > 0 && second.length > 0, `${lang}: оба текста непустые`);
      assert.equal(
        notification.text.includes('.;'),
        false,
        `${lang}: нет «.;» между предупреждениями`,
      );
      assert.equal(
        notification.text.includes('。;'),
        false,
        `${lang}: нет «。;» между предупреждениями`,
      );
      assert.ok(
        notification.text.includes(`${first} ${second}`),
        `${lang}: тексты разделены пробелом`,
      );
      assert.equal(
        notification.text.includes(`${first}; ${second}`),
        false,
        `${lang}: нет «; » после конечной точки`,
      );
      assert.ok(
        notification.text.endsWith('.') || notification.text.endsWith('。'),
        `${lang}: уведомление заканчивается точкой`,
      );
      assert.equal(
        notification.text.includes('..') || notification.text.includes('。。'),
        false,
        `${lang}: нет двойной точки`,
      );
    }
  });

  it('все три локали: уведомление собирается без остатка %N', () => {
    const summary = summaryFixture();
    for (const lang of ['ru', 'en', 'zh'] as const) {
      setLang(lang);
      const notification = buildImportNotification('a.etnx', summary, 'Layer X');
      assert.doesNotMatch(notification.text, /%\d+/, `язык ${lang}`);
      assert.ok(notification.text.includes('a.etnx'), `язык ${lang}: имя файла`);
      assert.ok(notification.text.includes('Layer X'), `язык ${lang}: имя слоя`);
    }
  });

  it('выводит переиспользованные типы, значения свойств и обновлённые публикации/полки', () => {
    setLang('ru');
    const notification = buildImportNotification('a.etnx', summaryFixture(), 'Слой X');
    // В фикстуре все значения различны: 11 — thought_types_reused,
    // 12 — link_types_reused, 7 — property_values_set,
    // 13 — publications_updated, 14 — shelves_updated.
    for (const value of ['11', '12', '7', '13', '14']) {
      assert.ok(notification.text.includes(value), `счётчик ${value} есть в уведомлении`);
    }
  });

  it('предупреждения не дают двойной точки в конце уведомления (все три локали)', () => {
    const summary = summaryFixture();
    for (const lang of ['ru', 'en', 'zh'] as const) {
      setLang(lang);
      const notification = buildImportNotification('a.etnx', summary, 'Layer X');
      assert.equal(
        notification.text.includes('..') || notification.text.includes('。。'),
        false,
        `язык ${lang}: нет двойной точки в конце`,
      );
      assert.ok(
        notification.text.endsWith('.') || notification.text.endsWith('。'),
        `язык ${lang}: уведомление заканчивается точкой`,
      );
    }
  });

  it('одно предупреждение: раздел «Предупреждения» заканчивается ровно одной точкой', () => {
    setLang('ru');
    const summary = summaryFixture({ warnings: [WARNINGS[0]!] });
    const notification = buildImportNotification('a.etnx', summary, 'Слой X');
    const warning = importWarningText(WARNINGS[0]!);
    assert.ok(notification.text.endsWith(warning), 'текст заканчивается предупреждением');
    assert.equal(notification.text.includes('..'), false, 'двойной точки нет');
  });
});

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
    pickArchiveFile: async (labels) => {
      calls.pickLabels.push(labels);
      return { status: 'ok', filePath: 'C:\\tmp\\a.etnx' };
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
    currentLayer: () => ({ id: 'layer-1', title: 'Слой X' }),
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
    filename: 'a.etnx',
    summary: summaryFixture(),
    layer: { id: 'layer-2', title: 'Слой из эха' },
    ...over,
  };
}

/** Прокрутить очередь микрозадач. */
async function tick(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

describe('runImportFlow: блокирующий прогресс и уведомление после импорта (Q17)', () => {
  it('успех: прогресс открыт до импорта, уведомление — после закрытия диалога', async () => {
    setLang('ru');
    let resolveImport!: (value: ImportEtnxResult) => void;
    const summary = summaryFixture();
    const harness = makeHarness();
    harness.deps.importEtnx = (networkId, parentThoughtId, filePath, options) => {
      harness.calls.imports.push({ networkId, parentThoughtId, filePath, options });
      return new Promise<ImportEtnxResult>((resolve) => {
        resolveImport = resolve;
      });
    };
    const run = runImportFlow('net-1', 'parent-1', harness.deps);
    await tick();
    assert.equal(harness.calls.dialogs.length, 1);
    assert.deepEqual(harness.calls.dialogs[0], {
      filePath: 'C:\\tmp\\a.etnx',
      layerTitle: 'Слой X',
    });
    assert.equal(harness.calls.progressOpened.length, 1);
    assert.deepEqual(harness.calls.progressOpened[0], {
      filename: 'a.etnx',
      layerTitle: 'Слой X',
    });
    assert.equal(harness.calls.imports.length, 1);
    assert.deepEqual(harness.calls.imports[0], {
      networkId: 'net-1',
      parentThoughtId: 'parent-1',
      filePath: 'C:\\tmp\\a.etnx',
      options: { include_types: true, include_attachments: true, include_chronology: true },
    });
    assert.equal(harness.progress.complete.length, 0, 'диалог ещё открыт, импорт идёт');
    assert.equal(harness.calls.partials.length, 0);

    resolveImport(okResult({ summary }));
    await tick();
    assert.equal(harness.progress.complete.length, 1, 'диалог переведён в завершённое состояние');
    assert.equal(harness.progress.complete[0]!.summary, summary);
    assert.equal(
      harness.progress.complete[0]!.layerTitle,
      'Слой из эха',
      'эхо meta.layer показано в диалоге',
    );
    assert.equal(
      harness.calls.partials.length,
      0,
      'уведомление ждёт закрытия блокирующего диалога',
    );

    harness.progress.close();
    await run;
    assert.equal(harness.calls.notices.length, 0, 'уведомление об успехе — не error-тост');
    assert.equal(harness.calls.partials.length, 1);
    const partial = harness.calls.partials[0]!;
    assert.equal(partial.problems, summary.warnings.length);
    assert.ok(
      partial.text.includes(t('import.result.head', ['a.etnx', 'Слой из эха'])),
      'итог — с именем слоя из эха',
    );
    assert.ok(partial.text.includes(importWarningText(summary.warnings[0]!)));
  });

  it('слой не выбран: и диалог, и уведомление показывают «Основу»', async () => {
    setLang('ru');
    const harness = makeHarness({
      currentLayer: () => null,
      importEtnx: async () => okResult({ layer: null }),
    });
    harness.progress.close();
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.deepEqual(harness.calls.dialogs[0], {
      filePath: 'C:\\tmp\\a.etnx',
      layerTitle: t('layers.menu.base'),
    });
    assert.deepEqual(harness.calls.progressOpened[0], {
      filename: 'a.etnx',
      layerTitle: t('layers.menu.base'),
    });
    assert.equal(harness.progress.complete[0]!.layerTitle, null);
    assert.ok(
      harness.calls.partials[0]!.text.includes(t('import.result.head', ['a.etnx', t('layers.menu.base')])),
    );
  });

  it('базовый слой из стора и эха показывается локализованно (en/zh)', async () => {
    for (const lang of ['en', 'zh'] as const) {
      setLang(lang);
      const harness = makeHarness({
        currentLayer: () => ({ id: BASE_LAYER_ID, title: 'Основа' }),
        importEtnx: async () => okResult({ layer: { id: BASE_LAYER_ID, title: 'Основа' } }),
      });
      harness.progress.close();
      await runImportFlow('net-1', 'parent-1', harness.deps);
      const base = t('layers.menu.base');
      assert.equal(harness.calls.dialogs[0]!.layerTitle, base, `${lang}: диалог срезов`);
      assert.equal(harness.calls.progressOpened[0]!.layerTitle, base, `${lang}: диалог прогресса`);
      assert.equal(harness.progress.complete[0]!.layerTitle, base, `${lang}: эхо в диалоге`);
      assert.ok(
        harness.calls.partials[0]!.text.includes(t('import.result.head', ['a.etnx', base])),
        `${lang}: уведомление с локализованной основой`,
      );
      assert.equal(
        harness.calls.partials[0]!.text.includes('Основа'),
        false,
        `${lang}: сырое серверное имя основы не показывается`,
      );
    }
  });

  it('отмена выбора файла — без диалогов, прогресса и уведомлений', async () => {
    const harness = makeHarness({
      pickArchiveFile: async () => ({ status: 'cancel' }),
    });
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.equal(harness.calls.dialogs.length, 0);
    assert.equal(harness.calls.progressOpened.length, 0);
    assert.equal(harness.calls.imports.length, 0);
    assert.equal(harness.calls.notices.length, 0);
    assert.equal(harness.calls.partials.length, 0);
  });

  it('отказ до старта (лимит файла) — ошибка в notice, прогресс не открывается', async () => {
    setLang('ru');
    const max = 50 * 1024 * 1024;
    const harness = makeHarness({
      pickArchiveFile: async () => ({ status: 'error', code: 'archive_too_large', max_bytes: max }),
    });
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.equal(harness.calls.dialogs.length, 0);
    assert.equal(harness.calls.progressOpened.length, 0);
    assert.equal(harness.calls.imports.length, 0);
    assert.equal(harness.calls.partials.length, 0);
    assert.deepEqual(harness.calls.notices, [
      {
        text: t('contextMenu.importNotSucceeded', t('mainFailure.archiveTooLarge', String(max))),
        kind: 'error',
      },
    ]);
  });

  it('исключение выбора файла — ошибка в notice, прогресс не открывается', async () => {
    const harness = makeHarness({
      pickArchiveFile: async () => {
        throw new Error('picker broke');
      },
    });
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.equal(harness.calls.progressOpened.length, 0);
    assert.equal(harness.calls.imports.length, 0);
    assert.equal(harness.calls.notices.length, 1);
    assert.equal(harness.calls.notices[0]!.kind, 'error');
    assert.ok(harness.calls.notices[0]!.text.startsWith(t('contextMenu.importNotSucceeded', '')));
  });

  it('отмена в диалоге срезов — без прогресса и уведомлений', async () => {
    const harness = makeHarness({
      showImportDialog: async () => ({ filePath: undefined, options: undefined }),
    });
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.equal(harness.calls.progressOpened.length, 0);
    assert.equal(harness.calls.imports.length, 0);
    assert.equal(harness.calls.notices.length, 0);
    assert.equal(harness.calls.partials.length, 0);
  });

  it('ошибка результата (archive_unreadable): fail и тост после закрытия, без успеха', async () => {
    setLang('ru');
    const harness = makeHarness({
      importEtnx: async () => ({ status: 'error', code: 'archive_unreadable' }),
    });
    const run = runImportFlow('net-1', 'parent-1', harness.deps);
    await tick();
    assert.deepEqual(harness.progress.fail, [t('mainFailure.archiveUnreadable')]);
    assert.equal(harness.progress.complete.length, 0);
    assert.equal(harness.calls.notices.length, 0, 'тост ждёт закрытия диалога');
    harness.progress.close();
    await run;
    assert.equal(harness.calls.partials.length, 0);
    assert.deepEqual(harness.calls.notices, [
      {
        text: t('contextMenu.importNotSucceeded', t('mainFailure.archiveUnreadable')),
        kind: 'error',
      },
    ]);
  });

  it('исключение импорта: fail с errText (подсказка слоя), затем тост ошибки', async () => {
    setLang('ru');
    const layerTitle = 'Слой X';
    const err = new EtnError('VALIDATION_ERROR', 'Importing into layer is not supported', {
      code: 'import_layer_unsupported',
      layer_id: '8f0c7f2e-9a51-4a6d-9c1e-2b3d4e5f6a7b',
      layer_title: layerTitle,
    });
    const harness = makeHarness({
      importEtnx: async () => {
        throw err;
      },
    });
    const run = runImportFlow('net-1', 'parent-1', harness.deps);
    await tick();
    assert.deepEqual(harness.progress.fail, [t('import.layerUnsupported', layerTitle)]);
    assert.equal(harness.calls.notices.length, 0);
    harness.progress.close();
    await run;
    assert.equal(harness.calls.partials.length, 0);
    assert.equal(harness.calls.notices.length, 1);
    assert.equal(harness.calls.notices[0]!.kind, 'error');
    assert.equal(
      harness.calls.notices[0]!.text,
      t('contextMenu.importNotSucceeded', t('import.layerUnsupported', layerTitle)),
    );
  });

  it('успех с предупреждениями: noticePartial получает число проблем', async () => {
    setLang('ru');
    const summary = summaryFixture({ warnings: WARNINGS.slice(0, 3) });
    const harness = makeHarness({
      importEtnx: async () => okResult({ summary }),
    });
    harness.progress.close();
    await runImportFlow('net-1', 'parent-1', harness.deps);
    assert.equal(harness.calls.partials.length, 1);
    assert.equal(harness.calls.partials[0]!.problems, 3);
    assert.ok(harness.calls.partials[0]!.text.includes(importWarningText(WARNINGS[2]!)));
    assert.equal(harness.calls.notices.length, 0);
  });
});
