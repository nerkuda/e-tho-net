/**
 * Bulk commands over the applied structures filter (L22, 08-ui-spec.md §15.3).
 *
 * The «Команды ▾» button next to «Применить»/«Очистить» opens this menu. Every
 * command applies to ALL thoughts of the last APPLIED filter — pagination of
 * the visible tree plays no role: ids are collected through the `ids_only`
 * query (03-server-api.md §6.10) page by page. Commands act on the applied
 * filter, not on the panel draft: what the results tree shows is what the
 * command touches.
 *
 * Selection commands are client-side (the shared selection panel, §5); the
 * rest run as one `thoughts.batch` call (03-server-api.md §6.6). Link
 * commands open the picker with thought creation allowed: the chosen thought
 * type applies to the new thoughts only, the chosen link type — to the links
 * the command creates; already linked pairs keep their type. Destructive
 * commands (only parents / unlink / delete) ask for a confirmation; the
 * unlink pickers never create thoughts.
 */

import {
  STRUCTURES_QUERY_IDS_MAX_LIMIT,
  type StructureFilter,
  type ThoughtBatchArgs,
  type ThoughtBatchOp,
} from '@etn/shared';
import { t } from '../../lib/i18n.js';

import { pickThoughtsDialog } from '../../canvas/add-dialog.js';
import { errText } from '../../lib/dom.js';
import { confirmDialog, errorDialog } from '../../lib/dialog.js';
import { etn } from '../../lib/etn.js';
import { MENU_SEPARATOR, menuAction, showMenuAt, type MenuItem } from '../../lib/menu.js';
import { notice } from '../../lib/notice.js';
import { pickThoughtType } from '../../selection/dialogs.js';
import { addToSelection, removeFromSelection } from '../../selection/selection.js';
import { dropDeletedEditorTarget, store } from '../../state.js';

/** The applied filter the commands run against (owned by structures.ts). */
export interface FilterCommandsContext {
  /**
   * Применённый отбор целиком: порядок несёт он сам (плоская пара `sort`/`order`
   * из чипов панели либо `ast.sort`). Второго источника порядка нет — иначе
   * команда собирала бы id в порядке, которого пользователь не выбирал
   * (ошибка 32fd6125).
   */
  filter: StructureFilter;
  /** Runs after a server command so the results tree refetches its page. */
  refresh(): void;
}

/** Opens the command menu below the footer «Команды ▾» button. */
export function openFilterCommandsMenu(anchor: HTMLElement, ctx: FilterCommandsContext): void {
  const rect = anchor.getBoundingClientRect();
  showMenuAt(rect.left, rect.bottom + 2, buildMenu(ctx));
}

/** The «Команды» menu itself (§15.3): selection, activity/type, links, delete. */
function buildMenu(ctx: FilterCommandsContext): MenuItem[] {
  return [
    menuAction(t('structures.cmd.addSelected'), () => void cmdSelection(ctx, true)),
    menuAction(t('structures.cmd.removeSelected'), () => void cmdSelection(ctx, false)),
    MENU_SEPARATOR,
    menuAction(t('structures.cmd.setActive'), () => void cmdBatch(ctx, 'set_active', {})),
    menuAction(t('structures.cmd.setInactive'), () => void cmdBatch(ctx, 'set_inactive', {})),
    menuAction(t('structures.cmd.changeType'), () => void cmdChangeType(ctx)),
    MENU_SEPARATOR,
    menuAction(t('structures.cmd.linkParents'), () => void cmdLinkAnchors(ctx, 'parents')),
    menuAction(t('structures.cmd.onlyParents'), () => void cmdOnlyParents(ctx)),
    menuAction(t('structures.cmd.unlinkParents'), () => void cmdUnlinkAnchors(ctx, 'parents')),
    menuAction(t('structures.cmd.linkChildren'), () => void cmdLinkAnchors(ctx, 'children')),
    menuAction(t('structures.cmd.unlinkChildren'), () => void cmdUnlinkAnchors(ctx, 'children')),
    MENU_SEPARATOR,
    menuAction(t('actions.delete'), () => void cmdDelete(ctx), { danger: true }),
  ];
}

// ---------------------------------------------------------------------------
// Id collection
// ---------------------------------------------------------------------------

/** Safety cap of {@link collectAllIds} pages (2000 ids per page). */
const COLLECT_MAX_PAGES = 200;

/**
 * Collects the ids of EVERY thought matching the applied filter — the whole
 * result, not just the visible page. Continuation pages are addressed by the
 * keyset cursor from the previous response (`next_cursor`, требование
 * 3f2fdc41): `offset` stays 0, so deep pages do not degrade.
 */
async function collectAllIds(ctx: FilterCommandsContext): Promise<string[]> {
  const networkId = store.state.networkId;
  if (networkId === null) return [];
  const ids: string[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < COLLECT_MAX_PAGES; page++) {
    // Порядок — один источник: его несёт сам отбор (плоская пара у пустого
    // дерева, `ast.sort` у дерева); полей `sort`/`order` рядом с отбором нет
    // (ошибка 32fd6125).
    const result = await etn.structures.queryIds(networkId, {
      ...ctx.filter,
      limit: STRUCTURES_QUERY_IDS_MAX_LIMIT,
      offset: 0,
      ...(cursor !== null ? { cursor } : {}),
    });
    ids.push(...result.ids);
    cursor = result.next_cursor ?? null;
    if (cursor === null || result.ids.length === 0) return ids;
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Selection commands: push/remove the whole filter result (client-side). */
async function cmdSelection(ctx: FilterCommandsContext, add: boolean): Promise<void> {
  let ids: string[];
  try {
    ids = await collectAllIds(ctx);
  } catch (err) {
    errorDialog(t('structures.komandyView'), err);
    return;
  }
  if (ids.length === 0) {
    notice(t('structures.viewPustKomandaNotPrimenena'));
    return;
  }
  if (add) {
    addToSelection(ids);
    notice(t('structures.addedVydeleniyu', ids.length));
    return;
  }
  const selected = new Set(store.state.selection);
  const overlap = ids.filter((id) => selected.has(id)).length;
  removeFromSelection(ids);
  notice(overlap > 0 ? t('structures.ubranoSelection', overlap) : t('structures.selectedThoughtsVydeleniiNo'));
}

/** «Изменить тип…»: the searchable type picker, «Без типа» clears the type. */
async function cmdChangeType(ctx: FilterCommandsContext): Promise<void> {
  const typeId = await pickThoughtType(null);
  if (typeId === undefined) return; // cancelled
  if (typeId === null) await cmdBatch(ctx, 'clear_type', {});
  else await cmdBatch(ctx, 'set_type', { type_id: typeId });
}

/** Anchors of a link command after the picker (new thoughts already created). */
interface AnchorsPick {
  ids: string[];
  /** Link type for the links the command creates (`null` = untyped). */
  linkTypeId: string | null;
}

/**
 * Opens the anchor picker («Родительские»/«Подчинённые мысли»). With
 * `allowCreate` the dialog also offers creating new thoughts (the chosen
 * thought type applies to them only) and picking the link type for the links
 * the command will create; the picked new thoughts are created right here,
 * so the returned ids are all existing. `null` — cancelled or nothing picked.
 */
async function pickAnchors(
  dir: 'parents' | 'children',
  applyLabel: string,
  allowCreate: boolean,
): Promise<AnchorsPick | null> {
  const networkId = store.state.networkId;
  if (networkId === null) return null;
  const result = await pickThoughtsDialog({
    networkId,
    allowCreate,
    allowLinkType: allowCreate,
    title: dir === 'parents' ? t('filterForm.roditelskieThought') : t('structures.podchinennyeThought'),
    applyLabel,
  });
  if (result === null) return null;
  const ids: string[] = [];
  let created = 0;
  let failed = 0;
  for (const item of result.items) {
    if (item.kind === 'existing') {
      ids.push(item.id);
      continue;
    }
    try {
      // A new anchor is linked to the filter result by the batch command
      // itself — created here without an inline link.
      const thought = await etn.thoughts.create(networkId, {
        title: item.title,
        synonyms: item.synonyms,
        type_id: result.thoughtTypeId,
      });
      ids.push(thought.id);
      created++;
    } catch {
      failed++;
    }
  }
  if (failed > 0) {
    notice(t('structures.notSucceededCreateNovyhThoughtsOni', failed), 'error');
  }
  if (created > 0) notice(t('structures.createdNovyhThoughts', created));
  if (ids.length === 0) return null;
  return { ids, linkTypeId: allowCreate ? result.linkTypeId : null };
}

/** «Добавить родительские/подчинённые мысли…»: pick anchors, link them. */
async function cmdLinkAnchors(
  ctx: FilterCommandsContext,
  dir: 'parents' | 'children',
): Promise<void> {
  const anchors = await pickAnchors(dir, t('addDialog.applyLabel.add'), true);
  if (anchors === null) return;
  if (dir === 'parents') {
    await cmdBatch(ctx, 'link_parents', {
      parent_ids: anchors.ids,
      link_type_id: anchors.linkTypeId,
    });
  } else {
    await cmdBatch(ctx, 'link_children', {
      child_ids: anchors.ids,
      link_type_id: anchors.linkTypeId,
    });
  }
}

/** «Сделать единственными родителями…»: destructive, confirmed. */
async function cmdOnlyParents(ctx: FilterCommandsContext): Promise<void> {
  const anchors = await pickAnchors('parents', t('actions.select'), true);
  if (anchors === null) return;
  await cmdBatch(
    ctx,
    'set_only_parents',
    { parent_ids: anchors.ids, link_type_id: anchors.linkTypeId },
    {
      confirmTitle: t('structures.confirmTitle.doEdinstvennymiParents'),
      confirmText: (n) =>
        t('structures.uSelectedThoughtsWillDeletedAll', [n, anchors.ids.length]),
    },
  );
}

/** «Разорвать связи…»: pick anchors, drop their links, confirmed. */
async function cmdUnlinkAnchors(
  ctx: FilterCommandsContext,
  dir: 'parents' | 'children',
): Promise<void> {
  // Destructive command: no new thoughts, no type picking (§15.3.1).
  const anchors = await pickAnchors(dir, t('structures.razorvat'), false);
  if (anchors === null) return;
  const title =
    dir === 'parents' ? t('structures.razorvatLinkParents') : t('structures.razorvatLinkPodchinennymi');
  await cmdBatch(
    ctx,
    dir === 'parents' ? 'unlink_parents' : 'unlink_children',
    dir === 'parents' ? { parent_ids: anchors.ids } : { child_ids: anchors.ids },
    {
      confirmTitle: title,
      confirmText: (n) =>
        t('structures.uSelectedThoughtsWillDeletedLink', [n, anchors.ids.length]),
    },
  );
}

/** «Удалить»: confirmed batch delete (protected HOME surfaces as a failure). */
async function cmdDelete(ctx: FilterCommandsContext): Promise<void> {
  await cmdBatch(ctx, 'delete', {}, {
    confirmTitle: t('structures.confirmTitle.deleteThought'),
    confirmText: (n) => t('structures.deleteSelectedThoughts', n),
  });
}

// ---------------------------------------------------------------------------
// Execution
// ---------------------------------------------------------------------------

/** Confirmation of a destructive command: title + count-aware question. */
interface CommandConfirm {
  confirmTitle: string;
  confirmText: (count: number) => string;
}

/**
 * Runs a server batch command over the whole applied filter: collect ids,
 * confirm when destructive, one `thoughts.batch` call, report and refresh.
 */
async function cmdBatch(
  ctx: FilterCommandsContext,
  op: ThoughtBatchOp,
  args: ThoughtBatchArgs,
  confirm?: CommandConfirm,
): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  let ids: string[];
  try {
    ids = await collectAllIds(ctx);
  } catch (err) {
    errorDialog(t('structures.komandyView'), err);
    return;
  }
  if (ids.length === 0) {
    notice(t('structures.viewPustKomandaNotPrimenena'));
    return;
  }
  if (confirm !== undefined) {
    const ok = await confirmDialog(confirm.confirmTitle, confirm.confirmText(ids.length), true);
    if (!ok) return;
  }
  try {
    const result = await etn.thoughts.batch(networkId, { ids, op, args });
    // Физическое удаление (команда «Удалить» — `delete`/`purge`): открытая цель
    // редактора сбрасывается тем же помощником, что и при внешнем событии
    // (ошибка 095cbb6b), не дожидаясь realtime-эха.
    if (op === 'delete' || op === 'purge') {
      const failed = new Set(result.failures.map((f) => f.id));
      for (const id of ids) {
        if (!failed.has(id)) dropDeletedEditorTarget('thought', id);
      }
    }
    if (result.failures.length > 0) {
      // Причина — по машиночитаемому коду и `details` отказа (ADR
      // daab6ac4 §4): серверный `message` английский и в UI не показывается,
      // а `details.reason`/`details.issue` уточняют формулировку.
      const firstFailure = result.failures[0];
      const reason =
        firstFailure === undefined
          ? ''
          : errText({ code: firstFailure.code, details: firstFailure.details });
      notice(
        t('structures.notSucceededApplyThoughts', [
          result.failures.length,
          ids.length,
          reason,
        ]),
        'error',
      );
    } else {
      notice(t('structures.primenenoThoughts', result.affected));
    }
  } catch (err) {
    errorDialog(t('structures.komandyView'), t('structures.notSucceededVypolnitKomandu', errText(err)));
    return;
  }
  ctx.refresh();
}
