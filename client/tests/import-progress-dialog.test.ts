/**
 * Диалог прогресса импорта `.etnx` (задача 423a4288, Q17 техпроекта
 * 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Блокирующий диалог: полоса прогресса из фасада `lib/ui/progress-bar.ts`
 * (indeterminate во время импорта), текущее состояние, адрес целевого слоя,
 * список предупреждений после завершения, ошибка — строкой в панели кнопок
 * (требование 397c5a56). До завершения кнопок и × нет; Esc и клик по подложке
 * не закрывают; «Закрыть» после завершения резолвит `closed`.
 *
 * Дом — минимальный шим (конвенция `import-dialog-cancel.test.ts`).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';

import type { ImportSummary, ImportWarning } from '@etn/shared';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

const windowListeners: Array<{ type: string; listener: (event: any) => void }> = [];

function installShim(): { body: ShimElement } {
  windowListeners.length = 0;
  const body = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: new ShimElement('html'),
    body,
    activeElement: null,
  };
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (type: string, listener: (event: any) => void) => {
      windowListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (event: any) => void) => {
      const index = windowListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (index >= 0) windowListeners.splice(index, 1);
    },
  };
  return { body };
}

function pressEscape(): void {
  const event = {
    key: 'Escape',
    repeat: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    defaultPrevented: false,
    preventDefault: () => {
      event.defaultPrevented = true;
    },
  };
  pressThroughDispatcher(event);
}

installShim();

const { openImportProgressDialog } = await import(
  '../src/renderer/import-export/import-progress-dialog.js'
);
const { importWarningText } = await import('../src/renderer/import-export/import-warnings.js');
const { setLang, t, DEFAULT_LANG } = await import('../src/renderer/lib/i18n.js');

afterEach(() => {
  setLang(DEFAULT_LANG);
});

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

function backdrops(): ShimElement[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

function openBackdrop(): ShimElement {
  const list = backdrops();
  assert.equal(list.length, 1, 'диалог прогресса смонтирован');
  return list[0]!;
}

function paragraphs(backdrop: ShimElement): string[] {
  return backdrop.querySelectorAll('p').map((p) => p.textContent);
}

function dialogButton(backdrop: ShimElement, label: string): ShimElement {
  const btn = backdrop.querySelectorAll('button').find((b) => b.textContent === label);
  assert.ok(btn !== undefined, `в футере есть кнопка «${label}»`);
  return btn!;
}

async function settled(promise: Promise<void>): Promise<boolean> {
  let done = false;
  void promise.then(() => {
    done = true;
  });
  for (let i = 0; i < 3; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
  return done;
}

const sampleSummary = (warnings: ImportWarning[]): ImportSummary => ({
  thought_types_created: 0,
  thought_types_reused: 0,
  link_types_created: 0,
  link_types_reused: 0,
  properties_created: 0,
  property_definitions_created: 0,
  thoughts_created: 1,
  thoughts_updated: 0,
  thoughts_reused: 0,
  links_created: 0,
  permanent_comments_updated: 0,
  chronological_comments_added: 0,
  property_values_set: 0,
  attachments_imported: 0,
  warnings,
  manifest_version: '1.0',
});

describe('openImportProgressDialog: блокирующий прогресс импорта (Q17)', () => {
  it('открытие: полоса indeterminate, слой, файл, состояние и ни одной кнопки', async () => {
    setLang('ru');
    installShim();
    const handle = openImportProgressDialog({
      filename: 'a.etnx',
      layerTitle: 'Слой X',
    });
    const backdrop = openBackdrop();
    assert.equal(
      backdrop.querySelector('.dialog-title')?.textContent,
      t('import.progress.title'),
    );
    const progress = backdrop.querySelector('.ui-progress');
    assert.ok(progress !== null, 'полоса прогресса из фасада lib/ui');
    assert.equal(progress!.getAttribute('role'), 'progressbar');
    assert.equal(progress!.getAttribute('aria-label'), t('import.progress.barLabel'));
    assert.equal(progress!.getAttribute('aria-valuenow'), null, 'indeterminate без значения');
    assert.equal(progress!.classList.contains('ui-progress--indeterminate'), true);
    const texts = paragraphs(backdrop);
    assert.ok(texts.includes(t('import.targetLayer', 'Слой X')), 'адрес целевого слоя');
    assert.ok(texts.includes(t('import.progress.file', 'a.etnx')), 'имя файла');
    assert.equal(
      backdrop.querySelector('[role="status"]')?.textContent,
      t('import.progress.running'),
      'текущее состояние импорта',
    );
    assert.equal(backdrop.querySelectorAll('button').length, 0, 'до завершения кнопок и × нет');
    assert.equal(await settled(handle.closed), false, 'closed ещё не резолвлен');

    pressEscape();
    assert.equal(backdrops().length, 1, 'Esc не закрывает блокирующий диалог');
    assert.equal(await settled(handle.closed), false, 'Esc не резолвит closed');
    backdrop.emit('click', {
      target: backdrop,
      preventDefault: () => undefined,
      stopPropagation: () => undefined,
    });
    assert.equal(backdrops().length, 1, 'клик по подложке не закрывает диалог');
  });

  it('complete: determinate 100%, состояние «завершён», список предупреждений и «Закрыть»', async () => {
    setLang('ru');
    installShim();
    const warnings: ImportWarning[] = [
      {
        code: 'property_value_conflict',
        entity_type: 'thought',
        entity_id: 't1',
        details: { property: 'p1', existing_value: 'old', imported_value: 'new' },
      },
      {
        code: 'title_match_ambiguous',
        entity_type: 'thought',
        entity_id: 't2',
      },
    ];
    const handle = openImportProgressDialog({ filename: 'a.etnx', layerTitle: 'Слой X' });
    const backdrop = openBackdrop();
    handle.complete(sampleSummary(warnings), 'Слой из эха');

    const progress = backdrop.querySelector('.ui-progress')!;
    assert.equal(progress.getAttribute('aria-valuenow'), '100');
    assert.equal(progress.classList.contains('ui-progress--indeterminate'), false);
    const fill = progress.querySelector('.ui-progress__fill')!;
    assert.equal(fill.style.width, '100%');
    assert.equal(
      backdrop.querySelector('[role="status"]')?.textContent,
      t('import.progress.done'),
    );
    const texts = paragraphs(backdrop);
    assert.ok(texts.includes(t('import.targetLayer', 'Слой из эха')), 'адрес слоя из эха');
    assert.equal(
      backdrop.querySelector('.dialog-subhead')?.textContent,
      t('import.progress.warningsTitle', 2),
      'заголовок списка предупреждений с числом',
    );
    const items = backdrop.querySelectorAll('li').map((li) => li.textContent);
    assert.deepEqual(items, warnings.map((w) => importWarningText(w)));
    assert.equal(await settled(handle.closed), false, 'до «Закрыть» диалог открыт');

    const close = dialogButton(backdrop, t('actions.close'));
    close.click();
    assert.equal(backdrops().length, 0, '«Закрыть» снимает диалог');
    assert.equal(await settled(handle.closed), true, '«Закрыть» резолвит closed');
  });

  it('complete без предупреждений: строка «предупреждений нет» вместо списка', async () => {
    setLang('ru');
    installShim();
    const handle = openImportProgressDialog({ filename: 'a.etnx', layerTitle: 'Слой X' });
    const backdrop = openBackdrop();
    handle.complete(sampleSummary([]));
    assert.equal(backdrop.querySelectorAll('li').length, 0);
    assert.equal(
      backdrop.querySelector('.dialog-subhead')?.textContent,
      t('import.progress.noWarnings'),
      'сообщение об отсутствии предупреждений',
    );
    dialogButton(backdrop, t('actions.close')).click();
    assert.equal(await settled(handle.closed), true);
  });

  it('fail: состояние «не удался», текст ошибки в панели кнопок, полоса скрыта', async () => {
    setLang('ru');
    installShim();
    const handle = openImportProgressDialog({ filename: 'a.etnx', layerTitle: 'Слой X' });
    const backdrop = openBackdrop();
    const errorText = t('import.layerUnsupported', 'Слой X');
    handle.fail(errorText);

    const progress = backdrop.querySelector('.ui-progress')!;
    assert.equal(progress.hidden, true, 'полоса прогресса скрыта');
    assert.equal(
      backdrop.querySelector('[role="status"]')?.textContent,
      t('import.progress.failed'),
    );
    const errorLine = backdrop.querySelector('.dialog-footer-error');
    assert.ok(errorLine !== null, 'строка ошибки — в панели кнопок');
    assert.equal(errorLine!.textContent, errorText);
    assert.equal(backdrop.querySelectorAll('li').length, 0, 'списка предупреждений нет');
    assert.equal(await settled(handle.closed), false);

    dialogButton(backdrop, t('actions.close')).click();
    assert.equal(backdrops().length, 0);
    assert.equal(await settled(handle.closed), true);
  });
});
