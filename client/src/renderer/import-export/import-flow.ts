/**
 * Поток импорта `.etnx` в GUI (задача 423a4288, Q17 техпроекта
 * 6d4161de-1751-4a9a-992d-4042c55c07e1).
 *
 * Один сценарий для панели выделенных и контекстного меню:
 *   1. выбор файла архива (`pickArchiveFile`) — отказ/отмена до старта;
 *   2. диалог срезов с адресом целевого слоя — отмена до старта;
 *   3. блокирующий диалог прогресса (`openImportProgressDialog`) на всё время
 *      импорта: в процессе отмены нет, фон не нужен (серверный вызов
 *      синхронный); при ошибке изменения откатываются сервером;
 *   4. после закрытия диалога — уведомление о результате: счётчики и
 *      предупреждения пользовательским текстом (Q11), `noticePartial` выбирает
 *      тост при предупреждениях и статусбар без них.
 *
 * Эхо слоя `meta.layer` из REST commit (контракт D) обновляет адрес слоя в
 * диалоге прогресса и в уведомлении.
 */

import { BASE_LAYER_ID, type ImportEtnxOptions, type LayerEcho } from '@etn/shared';

import type {
  DialogLabels,
  ImportEtnxResult,
  PickArchiveResult,
} from '../../main/ipc/contract.js';
import { errText } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { t } from '../lib/i18n.js';
import { archiveDialogLabels, archiveErrorText } from '../lib/main-failure.js';
import { notice, noticePartial, type NoticeKind } from '../lib/notice.js';
import { store } from '../state.js';
import { showImportEtnxDialog, type ImportDialogResult } from './import-dialog.js';
import { buildImportNotification } from './import-notification.js';
import {
  openImportProgressDialog,
  type ImportProgressDialogHandle,
  type ImportProgressDialogOptions,
} from './import-progress-dialog.js';

/** Зависимости потока импорта (подменяются в юнит-тестах). */
export interface ImportFlowDeps {
  pickArchiveFile(labels: DialogLabels): Promise<PickArchiveResult>;
  showImportDialog(filePath: string, layerTitle: string): Promise<ImportDialogResult>;
  openProgressDialog(options: ImportProgressDialogOptions): ImportProgressDialogHandle;
  importEtnx(
    networkId: string,
    parentThoughtId: string,
    filePath: string,
    options: ImportEtnxOptions,
  ): Promise<ImportEtnxResult>;
  currentLayer(): LayerEcho | null;
  notice(text: string, kind?: NoticeKind): void;
  noticePartial(text: string, problems: number): void;
}

/** Боевые зависимости: IPC-мост, диалоги, стор и уведомления. */
export function defaultImportFlowDeps(): ImportFlowDeps {
  return {
    pickArchiveFile: (labels) => etn.system.pickArchiveFile(labels),
    showImportDialog: (filePath, layerTitle) =>
      showImportEtnxDialog(filePath, {}, { layerTitle }),
    openProgressDialog: (options) => openImportProgressDialog(options),
    importEtnx: (networkId, parentThoughtId, filePath, options) =>
      etn.system.importEtnx(networkId, parentThoughtId, filePath, options),
    currentLayer: () => store.state.currentLayer,
    notice: (text, kind) => notice(text, kind),
    noticePartial: (text, problems) => noticePartial(text, problems),
  };
}

/** Имя слоя для показа: базовый слой — локализованная «Основа», иначе имя. */
function resolveLayerTitle(layer: LayerEcho | null): string {
  if (layer === null || layer.id === BASE_LAYER_ID) return t('layers.menu.base');
  return layer.title.trim() !== '' ? layer.title : t('layers.menu.base');
}

/** Имя файла архива из пути (последний сегмент). */
function archiveFilename(filePath: string): string {
  return filePath.split(/[\\/]/).pop() ?? filePath;
}

/**
 * Выполняет импорт `.etnx` под `parentThoughtId` в сеть `networkId`.
 * Отмены до старта (выбор файла, лимит, диалог срезов) не открывают диалог
 * прогресса и не показывают уведомлений; ошибка после старта — в диалоге
 * прогресса и в тосте после его закрытия.
 */
export async function runImportFlow(
  networkId: string,
  parentThoughtId: string,
  overrides: Partial<ImportFlowDeps> = {},
): Promise<void> {
  const deps: ImportFlowDeps = { ...defaultImportFlowDeps(), ...overrides };

  let picked: PickArchiveResult;
  try {
    picked = await deps.pickArchiveFile(archiveDialogLabels());
  } catch (err) {
    deps.notice(t('contextMenu.importNotSucceeded', errText(err)), 'error');
    return;
  }
  if (picked.status === 'cancel') return;
  if (picked.status === 'error') {
    deps.notice(t('contextMenu.importNotSucceeded', archiveErrorText(picked)), 'error');
    return;
  }

  const layerTitle = resolveLayerTitle(deps.currentLayer());
  const selection = await deps.showImportDialog(picked.filePath, layerTitle);
  if (selection.filePath === undefined || selection.options === undefined) return;

  const progress = deps.openProgressDialog({
    filename: archiveFilename(selection.filePath),
    layerTitle,
  });

  let result: ImportEtnxResult;
  try {
    result = await deps.importEtnx(
      networkId,
      parentThoughtId,
      selection.filePath,
      selection.options,
    );
  } catch (err) {
    const text = errText(err);
    progress.fail(text);
    await progress.closed;
    deps.notice(t('contextMenu.importNotSucceeded', text), 'error');
    return;
  }

  if (result.status === 'error') {
    const text = archiveErrorText(result);
    progress.fail(text);
    await progress.closed;
    deps.notice(t('contextMenu.importNotSucceeded', text), 'error');
    return;
  }

  const echoTitle =
    result.layer === null
      ? null
      : result.layer.id === BASE_LAYER_ID
        ? t('layers.menu.base')
        : result.layer.title.trim() !== ''
          ? result.layer.title
          : null;
  progress.complete(result.summary, echoTitle);
  await progress.closed;
  const notification = buildImportNotification(
    result.filename,
    result.summary,
    echoTitle ?? layerTitle,
  );
  deps.noticePartial(notification.text, notification.problems);
}
