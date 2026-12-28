/**
 * Editor tab «Метаданные» (задача 04cd9794 «Вкладка Метаданные и колонки
 * автора в Хронике», 08-ui-spec.md §6.4).
 *
 * Read-only block listing the entity's authorship data:
 *  - id сущности (с копированием по клику);
 *  - имя автора создания (по `created_by` → кэш пользователей);
 *  - дата создания (по `created_at_ms`, секунды);
 *  - имя последнего редактора;
 *  - дата изменения (по `updated_at_ms`, секунды).
 *
 * Даты создания и изменения в редакторе мысли и связи редактируются (волна
 * 24б, ошибка a1b2ea26, требование 233d7c63): двойной клик → поле с
 * календарём; в диалогах типов/свойств блок остаётся только для чтения.
 *
 * For a not-yet-persisted entity (`ownerId` is null on the stub card) the id
 * field shows «будет присвоен при сохранении». For links the same shape is
 * used — link DTO also carries `created_by/updated_by/created_at_ms/
 * updated_at_ms` since the same authorship migration (033) covered it.
 *
 * Обновление на месте (ошибка 46867a36): после локального сохранения открытой
 * сущности и при realtime-обновлении той же сущности (`thought.updated` /
 * `link.updated`) поля блока переписываются в его же узлах; перенацеливание
 * вкладки на другую сущность того же вида тоже обновляет блок, сохраняя корень
 * `.metadata-tab` и строки (форма не меняется).
 */

import type { Link, Thought } from '@etn/shared';

import {
  createMetadataBlock,
  type MetadataBlockHandle,
  type MetadataFields,
} from '../lib/metadata.js';
import {
  registerTabContent,
  registerTabRetarget,
  saveEditorMetadataDates,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import { t } from '../lib/i18n.js';

/**
 * Extracts authorship fields from a thought DTO. The DTO marks `created_by`
 * / `updated_by` / `created_at_ms` / `updated_at_ms` optional to keep the
 * 0.7.0 fixture clients compiling — values are always present after the
 * 033 migration, but treat absence as «unknown» rather than crashing.
 */
function thoughtFields(thought: Thought): MetadataFields {
  return {
    id: thought.id,
    createdAtMs: thought.created_at_ms ?? thought.created_at ?? null,
    createdBy: thought.created_by ?? null,
    updatedAtMs: thought.updated_at_ms ?? thought.updated_at ?? null,
    updatedBy: thought.updated_by ?? null,
  };
}

/** Same extraction for a link DTO. */
function linkFields(link: Link): MetadataFields {
  return {
    id: link.id,
    createdAtMs: link.created_at_ms ?? link.created_at ?? null,
    createdBy: link.created_by ?? null,
    updatedAtMs: link.updated_at_ms ?? link.updated_at ?? null,
    updatedBy: link.updated_by ?? null,
  };
}

/** Authorship fields of the current editor context, or null for a loading placeholder. */
function fieldsOf(ctx: EditorContext): MetadataFields | null {
  if (ctx.ownerType === 'thought') {
    return ctx.thought === null ? null : thoughtFields(ctx.thought);
  }
  return ctx.link === null ? null : linkFields(ctx.link);
}

/** Mutable slot behind one built `.metadata-tab` root (survives retargets). */
interface MetadataPaneSlot {
  handle: MetadataBlockHandle | null;
  /** Владелец, для которого открыт блок: страховка от гонки перенацеливания. */
  ownerType: EditorContext['ownerType'];
  ownerId: string;
}

/** Live slots keyed by the `.metadata-tab` root node. */
const paneSlots = new WeakMap<HTMLElement, MetadataPaneSlot>();

/** Registers the «Метаданные» tab content builder and its retarget hook. */
export function registerMetadataTab(): void {
  registerTabContent('metadata', buildMetadataTab);
  // Перенацеливание вкладки на другую сущность того же вида (ошибка 46867a36):
  // без хука редактор пересобирал содержимое вкладки, а при обновлении той же
  // сущности панель вообще не трогалась.
  registerTabRetarget('metadata', retargetMetadataTab);
}

/** Builds the tab pane for the current editor context. */
function buildMetadataTab(ctx: EditorContext, lifecycle?: TabPaneLifecycle): HTMLElement {
  const root = document.createElement('div');
  root.className = 'metadata-tab';
  const slot: MetadataPaneSlot = {
    handle: null,
    ownerType: ctx.ownerType,
    ownerId: ctx.ownerId,
  };
  paneSlots.set(root, slot);
  lifecycle?.onDispose(() => {
    slot.handle?.dispose();
    slot.handle = null;
    paneSlots.delete(root);
  });
  renderMetadataContent(root, slot, ctx);
  return root;
}

/**
 * Writes the context's authorship data into the live root: the same entity (or
 * another entity of the same kind) updates the existing block in place; the
 * loading→loaded transition swaps the placeholder for the block inside the
 * same root node. The root itself never gets recreated by a retarget.
 */
function renderMetadataContent(
  root: HTMLElement,
  slot: MetadataPaneSlot,
  ctx: EditorContext,
): void {
  slot.ownerType = ctx.ownerType;
  slot.ownerId = ctx.ownerId;
  const fields = fieldsOf(ctx);
  if (fields === null) {
    slot.handle?.dispose();
    slot.handle = null;
    while (root.firstChild !== null) root.removeChild(root.firstChild);
    // The not-yet-fetched target has no entity to describe — show the placeholder
    // so the user knows the tab is functional but there is nothing to display
    // until the entity arrives.
    root.append(
      emptyState(
        ctx.ownerType === 'thought'
          ? t('metadataTab.waitLoadingThought')
          : t('metadataTab.waitLoadingLink'),
      ),
    );
    return;
  }
  if (slot.handle !== null) {
    slot.handle.update(fields);
    return;
  }
  while (root.firstChild !== null) root.removeChild(root.firstChild);
  // Даты редактируются только в редакторе мысли/связи (волна 24б, ошибка
  // a1b2ea26): сохранение идёт штатным путём шапки редактора.
  const handle = createMetadataBlock(fields, {
    editableDates: true,
    onSaveDate: (field, iso) =>
      saveEditorMetadataDates(
        slot.ownerType,
        slot.ownerId,
        field === 'created_at' ? { created_at: iso } : { updated_at: iso },
      ),
  });
  slot.handle = handle;
  root.append(handle.root);
}

/**
 * Tab retarget hook: updates the built tab for another entity of the same kind
 * without dropping the pane node (and when the form is unchanged, without
 * recreating the metadata block rows).
 */
function retargetMetadataTab(pane: HTMLElement, ctx: EditorContext): void {
  const root = pane.firstElementChild as HTMLElement | null;
  if (root === null || !root.className.split(/\s+/).includes('metadata-tab')) {
    // Неожиданная форма панели — строим содержимое заново в том же узле.
    const next = buildMetadataTab(ctx);
    while (pane.firstChild !== null) pane.removeChild(pane.firstChild);
    pane.append(next);
    return;
  }
  let slot = paneSlots.get(root);
  if (slot === undefined) {
    slot = { handle: null, ownerType: ctx.ownerType, ownerId: ctx.ownerId };
    paneSlots.set(root, slot);
  }
  renderMetadataContent(root, slot, ctx);
}

function emptyState(text: string): HTMLElement {
  const p = document.createElement('p');
  p.className = 'muted';
  p.textContent = text;
  return p;
}
