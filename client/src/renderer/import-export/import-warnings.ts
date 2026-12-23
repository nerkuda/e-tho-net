/**
 * Пользовательские тексты машинных предупреждений импорта `.etnx` (задача
 * 423a4288, Q11 техпроекта 6d4161de-1751-4a9a-992d-4042c55c07e1; требование
 * 6679e3d3).
 *
 * Сервер отдаёт `ImportSummary.warnings` без готового текста: стабильный
 * `code`, адрес сущности (`entity_type`/`entity_id`) и машинные `details`.
 * Единственная точка перевода — этот модуль: рендерер собирает строку по
 * словарю локалей (`t()`), машинный код пользователю не показывается.
 * Неизвестный (будущий) код не роняет показ — даёт нейтральный текст с кодом.
 */

import type { ImportWarning } from '@etn/shared';

import { t } from '../lib/i18n.js';

/** Значение из `details` для подстановки в текст: `null` — прочерк. */
export function formatImportDetailValue(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? t('valueEditor.da') : t('valueEditor.no');
  if (typeof value === 'string') return value.trim() === '' ? '—' : value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  try {
    return JSON.stringify(value) ?? '—';
  } catch {
    return String(value);
  }
}

/** Текст одного предупреждения по `code` и `details`. */
export function importWarningText(warning: ImportWarning): string {
  const details = warning.details ?? {};
  const existing = formatImportDetailValue(details['existing_value']);
  const imported = formatImportDetailValue(details['imported_value']);
  switch (warning.code) {
    case 'property_value_conflict': {
      const property = details['property'];
      if (property === 'active') return t('import.warning.activeConflict', [existing, imported]);
      if (property === 'marked_for_deletion') {
        return t('import.warning.markedConflict', [existing, imported]);
      }
      return t('import.warning.propertyValueConflict', [existing, imported]);
    }
    case 'type_name_mismatch':
      return t('import.warning.typeNameMismatch', [existing, imported]);
    case 'property_name_mismatch':
      return t('import.warning.propertyNameMismatch', [existing, imported]);
    case 'binding_name_mismatch':
      return t('import.warning.bindingNameMismatch', [existing, imported]);
    case 'chronology_link_target_skipped': {
      const linkId = details['link_id'];
      if (details['reason'] === 'no_thought_target' || linkId === null || linkId === undefined) {
        return t('import.warning.chronologyNoThoughtTarget');
      }
      return t('import.warning.chronologyLinkTargetSkipped', formatImportDetailValue(linkId));
    }
    case 'link_id_collision':
      return t('import.warning.linkIdCollision', formatImportDetailValue(details['manifest_id']));
    case 'title_match_ambiguous':
      return t('import.warning.titleMatchAmbiguous');
    case 'duplicate_title_in_archive':
      return t('import.warning.duplicateTitleInArchive');
    case 'type_property_overrides_skipped':
      return t('import.warning.typePropertyOverridesSkipped');
    case 'attachment_without_binary_skipped':
      return t('import.warning.attachmentWithoutBinarySkipped');
    case 'link_attachment_skipped':
      return t('import.warning.linkAttachmentSkipped', formatImportDetailValue(details['link_id']));
    case 'attachment_owner_unresolved_skipped':
      return t('import.warning.attachmentOwnerUnresolvedSkipped', [
        formatImportDetailValue(details['owner_type']),
        formatImportDetailValue(details['owner_id']),
      ]);
    case 'home_thought_skipped':
      return t('import.warning.homeThoughtSkipped');
    case 'comment_targets_limit_exceeded':
      return t('import.warning.commentTargetsLimitExceeded', [
        formatImportDetailValue(details['count']),
        formatImportDetailValue(details['limit']),
      ]);
    case 'id_tombstone_restored':
      return t('import.warning.idTombstoneRestored');
    default:
      return t('import.warning.unknown', warning.code);
  }
}

/** Тексты списка предупреждений в исходном порядке. */
export function importWarningLines(warnings: readonly ImportWarning[]): string[] {
  return warnings.map(importWarningText);
}
