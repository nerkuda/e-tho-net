/**
 * Тексты отказов и подписей нативных диалогов главного процесса (ошибка
 * e0c0ef0c, требование 0e5ff1c6 «граница процессов»).
 *
 * Main и preload пользовательский текст не собирают: ошибочные результаты
 * IPC приходят кодами (`OpenResult`, `SaveFileResult`, `PickArchiveResult`,
 * `ImportEtnxResult`), а подписи системных диалогов ОС (`DialogLabels`) —
 * параметрами из рендерера. Здесь — единственное место, где коды и подписи
 * переводятся через словарь `t()` по текущему языку интерфейса; серверные
 * `EtnError` сюда не попадают — их локализует `errText` (`lib/dom.ts`).
 */

import type {
  DialogLabels,
  ExportPdfResult,
  OpenErrorCode,
  OpenResult,
  SaveFileErrorCode,
  SaveFileResult,
} from '../../main/ipc/contract.js';
import { t, type MessageKey } from './i18n.js';

/** Код отказа «открыть» → ключ словаря. */
const OPEN_ERROR_KEYS: Readonly<Record<OpenErrorCode, MessageKey>> = {
  empty_path: 'mainFailure.emptyPath',
  empty_target: 'mainFailure.emptyTarget',
  invalid_target: 'mainFailure.invalidTarget',
  invalid_file_url: 'mainFailure.invalidFileUrl',
  invalid_url: 'mainFailure.invalidUrl',
  protocol_unsupported: 'mainFailure.protocolUnsupportedNoScheme',
  open_failed: 'mainFailure.openFailed',
  write_failed: 'mainFailure.writeFailed',
  server_log_missing: 'mainFailure.serverLogMissing',
  attachment_not_found: 'mainFailure.attachmentNotFound',
  client_log_unavailable: 'errors.clientLogUnavailable',
};

/** Код отказа сохранения файла → ключ словаря. */
const SAVE_ERROR_KEYS: Readonly<Record<SaveFileErrorCode, MessageKey>> = {
  write_failed: 'mainFailure.writeFailed',
  print_failed: 'mainFailure.printFailed',
  server_log_missing: 'mainFailure.serverLogMissing',
};

/** Текст отказа «открыть» по коду; для неподдерживаемого протокола — с его схемой. */
export function openErrorText(code: OpenErrorCode, scheme?: string): string {
  if (code === 'protocol_unsupported' && scheme !== undefined && scheme !== '') {
    return t('mainFailure.protocolUnsupported', scheme);
  }
  return t(OPEN_ERROR_KEYS[code]);
}

/** Текст отказа сохранения/печати файла по коду. */
export function saveErrorText(code: SaveFileErrorCode): string {
  return t(SAVE_ERROR_KEYS[code]);
}

/**
 * Текст отказа выбора/импорта архива `.etnx` по коду результата. Принимает
 * ошибочную ветку `PickArchiveResult`/`ImportEtnxResult` целиком.
 */
export function archiveErrorText(
  error:
    | { code: 'archive_too_large'; max_bytes: number }
    | { code: 'archive_unreadable' },
): string {
  return error.code === 'archive_too_large'
    ? t('mainFailure.archiveTooLarge', String(error.max_bytes))
    : t('mainFailure.archiveUnreadable');
}

/** Текст отказа `OpenResult`; `null` — действие выполнено. */
export function openResultFailure(result: OpenResult): string | null {
  if (result.status === 'ok') return null;
  return openErrorText(result.code, result.scheme);
}

/** Текст отказа `SaveFileResult`/`ExportPdfResult`; `null` — сохранено или отменено. */
export function saveResultFailure(
  result: SaveFileResult | ExportPdfResult,
): string | null {
  if (result.status !== 'error') return null;
  return saveErrorText(result.code);
}

// --- Подписи нативных диалогов ОС (`DialogLabels`, собираются через `t()`) --

/** Диалог сохранения экспорта публикации в PDF. */
export function pdfDialogLabels(): DialogLabels {
  return {
    title: t('dialog.savePdf.title'),
    filterName: t('dialog.savePdf.filter'),
  };
}

/** Диалог сохранения журнала сервера. */
export function serverLogDialogLabels(): DialogLabels {
  return { title: t('dialog.saveServerLog.title') };
}

/** Диалог сохранения файла экспорта (выгрузка и выбор пути заранее). */
export function exportDialogLabels(): DialogLabels {
  return { title: t('dialog.saveExport.title') };
}

/** Диалог выбора архива `.etnx` для импорта. */
export function archiveDialogLabels(): DialogLabels {
  return {
    title: t('dialog.pickArchive.title'),
    filterName: t('dialog.pickArchive.filter'),
  };
}

/** Диалог выбора изображения. */
export function imageDialogLabels(): DialogLabels {
  return {
    title: t('dialog.imagePicker.title'),
    filterName: t('dialog.imagePicker.filter'),
  };
}

/** Диалог выбора файла любого типа. */
export function fileDialogLabels(): DialogLabels {
  return { title: t('dialog.pickFile.title') };
}
