/**
 * Уведомление о результате импорта `.etnx` (задача 423a4288, Q11 и Q17
 * техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1; требование 6679e3d3).
 *
 * Решение Q11: в уведомлении — общая статистика (все счётчики итога) и
 * пользовательские предупреждения; детали по каждой заметке остаются в
 * текстах заметок. Счётчик проблем `problems` равен числу предупреждений:
 * по нему вызывающий выбирает канал (`noticePartial` — тост при проблемах,
 * статусбар без них; сторож `notice-partial.test.ts`).
 */

import type { ImportSummary } from '@etn/shared';

import { t } from '../lib/i18n.js';
import { importWarningLines } from './import-warnings.js';

/** Сколько предупреждений уведомление показывает текстом (остальные — числом). */
export const IMPORT_NOTIFICATION_MAX_WARNINGS = 5;

/** Готовое уведомление о результате импорта. */
export interface ImportNotification {
  /** Пользовательский текст уведомления. */
  text: string;
  /** Число проблем: `0` — штатный итог, иначе — предупреждения. */
  problems: number;
  /** Полный список локализованных предупреждений (не обрезан). */
  warnings: string[];
}

/**
 * Собирает уведомление о завершённом импорте: файл и целевой слой, счётчики
 * результата, типы/свойства/публикации/полки, сводка пропусков (Q11: детали —
 * в текстах заметок) и предупреждения пользовательским текстом.
 */
export function buildImportNotification(
  filename: string,
  summary: ImportSummary,
  layerTitle: string,
): ImportNotification {
  const warnings = importWarningLines(summary.warnings);
  const parts: string[] = [
    t('import.result.head', [filename, layerTitle]),
    t('import.result.counters', [
      summary.thoughts_created,
      summary.thoughts_updated,
      summary.thoughts_reused,
      summary.links_created,
      summary.attachments_imported,
      summary.chronological_comments_added,
      summary.permanent_comments_updated,
      summary.property_values_set,
    ]),
    t('import.result.extra', [
      summary.thought_types_created,
      summary.thought_types_reused,
      summary.link_types_created,
      summary.link_types_reused,
      summary.properties_created,
      summary.property_definitions_created,
      summary.publications_created ?? 0,
      summary.publications_updated ?? 0,
      summary.shelves_created ?? 0,
      summary.shelves_updated ?? 0,
    ]),
    t('import.result.skipped', [
      summary.thoughts_skipped ?? 0,
      summary.link_duplicates ?? 0,
      summary.chronological_comments_skipped ?? 0,
      summary.chronological_link_targets_skipped ?? 0,
      summary.attachments_skipped ?? 0,
      summary.publication_order_skipped ?? 0,
    ]),
  ];
  if (warnings.length > 0) {
    const shown = warnings.slice(0, IMPORT_NOTIFICATION_MAX_WARNINGS);
    const hidden = warnings.length - shown.length;
    // Тексты предупреждений уже оканчиваются точкой/«。» — разделитель
    // только пробел: `; ` после конечной пунктуации давал «.;» (ошибка f24033f3).
    const list =
      hidden > 0 ? `${shown.join(' ')} ${t('import.result.moreWarnings', hidden)}` : shown.join(' ');
    parts.push(t('import.result.warnings', list));
  }
  return { text: parts.join(' '), problems: summary.warnings.length, warnings };
}
