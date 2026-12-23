/**
 * Блокирующий диалог прогресса импорта `.etnx` (задача 423a4288, Q17
 * техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1; требование 397c5a56).
 *
 * Пока идёт импорт, диалог блокирует работу: полоса прогресса из фасада
 * `lib/ui/progress-bar.ts` в неопределённом состоянии, текущее состояние,
 * адрес целевого слоя и файл. Кнопок и × нет, Esc и клик по подложке не
 * закрывают (`dismissible: false`). Отмена возможна только до старта
 * (выбор файла, лимит, права) — здесь отмены в процессе нет.
 *
 * По завершении `complete()` переводит полосу в определённое состояние и
 * показывает список предупреждений; `fail()` показывает текст ошибки строкой
 * в панели кнопок. Закрыть завершённый диалог можно кнопкой «Закрыть»;
 * закрытие резолвит `closed`, после чего вызывающий показывает уведомление.
 */

import type { ImportSummary } from '@etn/shared';

import { div, el } from '../lib/dom.js';
import { showDialog } from '../lib/dialog.js';
import { t } from '../lib/i18n.js';
import { uiButton } from '../lib/ui/button.js';
import { footerErrorLine } from '../lib/ui/messages.js';
import { progressBar } from '../lib/ui/progress-bar.js';
import { importWarningLines } from './import-warnings.js';

/** Параметры открытия диалога прогресса. */
export interface ImportProgressDialogOptions {
  /** Имя файла архива (без пути). */
  filename: string;
  /** Адрес целевого слоя (имя слоя или «Основа»). */
  layerTitle: string;
}

/** Дескриптор открытого диалога прогресса. */
export interface ImportProgressDialogHandle {
  /** Импорт завершён: полоса 100%, состояние и список предупреждений. */
  complete(summary: ImportSummary, layerTitle?: string | null): void;
  /** Импорт не удался: состояние и текст ошибки в панели кнопок. */
  fail(errorText: string): void;
  /** Резолвится при закрытии диалога (кнопкой «Закрыть»). */
  closed: Promise<void>;
}

/** Открывает блокирующий диалог прогресса импорта. */
export function openImportProgressDialog(
  options: ImportProgressDialogOptions,
): ImportProgressDialogHandle {
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });

  const errorLine = footerErrorLine();
  const footer = div('dialog-footer dialog-footer-with-error');
  const buttons = div('form-row');
  footer.append(errorLine, buttons);

  const layerLine = el('p', 'dialog-text');
  const showLayer = (title: string): void => {
    layerLine.textContent = t('import.targetLayer', title);
  };
  showLayer(options.layerTitle);

  const fileLine = el('p', 'dialog-text muted');
  fileLine.textContent = t('import.progress.file', options.filename);

  const progress = progressBar({
    ariaLabel: t('import.progress.barLabel'),
    indeterminate: true,
  });

  const stateLine = el('p', 'dialog-text');
  stateLine.setAttribute('role', 'status');
  stateLine.textContent = t('import.progress.running');

  const warningsTitle = el('h4', 'dialog-subhead');
  const warningsList = el('ul', 'prop-bulk-report-list');
  const warningsBox = div('form-stack');
  warningsBox.append(warningsTitle, warningsList);
  warningsBox.hidden = true;

  const body = div('form-stack');
  body.append(layerLine, fileLine, progress.root, stateLine, warningsBox);

  let closeFn: (() => void) | null = null;
  let finished = false;

  const showCloseButton = (): void => {
    buttons.replaceChildren();
    buttons.append(
      uiButton({
        label: t('actions.close'),
        role: 'primary',
        size: 'm',
        onClick: () => closeFn?.(),
      }),
    );
  };

  closeFn = showDialog({
    title: t('import.progress.title'),
    body,
    size: 'm',
    customFooter: footer,
    dismissible: false,
    onClose: () => resolveClosed(),
  });

  return {
    closed,
    complete(summary: ImportSummary, layerTitle?: string | null): void {
      if (finished) return;
      finished = true;
      if (typeof layerTitle === 'string' && layerTitle.trim() !== '') {
        showLayer(layerTitle);
      }
      progress.setIndeterminate(false);
      progress.setValue(100);
      stateLine.textContent = t('import.progress.done');
      const lines = importWarningLines(summary.warnings);
      warningsList.replaceChildren();
      if (lines.length === 0) {
        warningsTitle.textContent = t('import.progress.noWarnings');
      } else {
        warningsTitle.textContent = t('import.progress.warningsTitle', lines.length);
        for (const line of lines) {
          warningsList.append(el('li', undefined, line));
        }
      }
      warningsBox.hidden = false;
      showCloseButton();
    },
    fail(errorText: string): void {
      if (finished) return;
      finished = true;
      progress.root.hidden = true;
      stateLine.textContent = t('import.progress.failed');
      errorLine.show(errorText);
      showCloseButton();
    },
  };
}
