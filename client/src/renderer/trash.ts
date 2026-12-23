/**
 * Mark-for-deletion and trash UI (task S13, docs/08-ui-spec.md §5a).
 *
 * Two-phase deletion: the single-delete dialog refuses to "Удалить совсем" while
 * the entity is blocked, offering "Поместить в корзину" as the safe default.
 * The blocking check is layer-aware (0.5.4): the session's own layer never
 * holds, but a live base row does while working in a layer — «удалить совсем»
 * there is only a tombstone, so the dialog offers marking instead. The trash
 * dialog (`GET /trash`) lists every marked thought/link with its precomputed
 * blocking and lets the user restore, delete, or purge everything that is
 * unblocked.
 */

import {
  BASE_LAYER_ID,
  USAGE_W_DEFAULT,
  USAGE_W_MAX,
  USAGE_W_MIN,
  type Link,
  type LinkDeletionBlocking,
  type Thought,
  type ThoughtDeletionBlocking,
  type ThoughtDeletionCheckResult,
  type TrashListResult,
} from '@etn/shared';
import { t, tp } from './lib/i18n.js';
import { MENU_SEPARATOR, menuAction, type MenuItem } from './lib/menu.js';

import { onThoughtDeleted, scheduleRefresh } from './app.js';
import { invalidateRef } from './canvas/canvas.js';
// Слово вместо имени типа связи, когда тип не задан, — то же, что в тултипе
// ребра локального графа (`edgeTooltip`): подпись связи обязана читаться
// одинаково в диалоге удаления связи и в строке корзины (ошибки ce687b37,
// 009784ad).
import { untypedLinkLabel } from './editor/mini-graph-model.js';
// Мини-облачка строк группового удаления собирает общая фабрика (профиль
// `chip`): значок, цвета, начертание, бледность и метка корзины — единообразно
// со всеми остальными списками клиента.
import { createThoughtCloud } from './lib/thought-cloud.js';
// Правило 6 требования 11ddd910 в корзине уточнено (ревизия 0.13.3, задача
// d23279f6): двойной клик и Enter по строке открывают панель использования,
// а не редактор. Общий путь отражения сущностей после мутаций остаётся.
import { reflectLinkUpdate, reflectThoughtUpdate } from './editor/editor.js';
import { refreshSearchIfVisible } from './search/search.js';
import { scheduleStructuresRefresh } from './screens/structures/structures.js';
import { refreshSelectionPanel } from './selection/selection.js';
import { dropDeletedEditorTarget, patchFocusEdge, store } from './state.js';
import { errorDialog, showDialog } from './lib/dialog.js';
import { openEntityDeleteDialog } from './lib/delete-dialog.js';
import { div, el, setTooltip, span } from './lib/dom.js';
import { etn } from './lib/etn.js';
import { resolveThoughtRefs } from './lib/thought-ref-batch.js';
import { notice, noticePartial } from './lib/notice.js';
import { acquireOrShowBlocked, lockHandleFromOutcome, releaseHeld, type LockHandle } from './lib/lock-guard.js';
import { uiButton } from './lib/ui/button.js';
import { choiceControl } from './lib/ui/choice-row.js';
import { fieldInput } from './lib/ui/field.js';
import { bindSearchNav } from './lib/ui/search-nav.js';
import { createTable } from './lib/ui/table.js';
import { splitterElement, wireSplitter, type SplitterHandle } from './lib/ui/splitter.js';

/**
 * Human-readable reasons of a blocked deletion-check (bug 0.5.4: the dialog
 * used to blame «использование в свойствах» for any block). The base-layer
 * entry means «существует в основе — в рабочем слое можно только пометить»;
 * every other entry is a layer that changed the row. `noun` matches the entity.
 */
export function blockingReasons(
  noun: string,
  blocking: ThoughtDeletionBlocking | LinkDeletionBlocking,
): string[] {
  const reasons: string[] = [];
  if ('properties' in blocking && blocking.properties > 0) {
    reasons.push(t('trash.ispolzuetsyaPropertiesOtherThoughts', noun));
  }
  const layers = blocking.layers;
  if (layers.some((l) => l.id === BASE_LAYER_ID)) {
    reasons.push(t('trash.suschestvuetBaseLayerItsCanOnly', noun));
  }
  const others = layers.filter((l) => l.id !== BASE_LAYER_ID);
  if (others.length > 0) {
    reasons.push(t('trash.changedLayers', [noun, others.map((l) => `«${l.title}»`).join(', ')]));
  }
  return reasons;
}

/** Resolve the current version of a thought (for If-Match on mark/delete). */
async function thoughtVersion(networkId: string, id: string): Promise<number> {
  return (await etn.thoughts.get(networkId, id)).version;
}

/**
 * Имя типа связи «вперёд» (сторона источника) из кэша типов сети. Тип не задан
 * или не резолвится — слово-заглушка {@link untypedLinkLabel}: то же, что
 * показывает тултип ребра локального графа (`edgeTooltip`), поэтому подпись
 * связи читается одинаково во всех местах клиента.
 */
export function linkTypeForwardName(typeId: string | null): string {
  if (typeId === null) return untypedLinkLabel();
  const type = store.state.linkTypes.find((t) => t.id === typeId);
  if (type === undefined || type.name_forward.trim() === '') return untypedLinkLabel();
  return type.name_forward;
}

/**
 * Подпись связи «<источник> → <назначение> · <тип связи>» — так связь
 * называют диалог её удаления (ошибка ce687b37: спрашивали, не называя, какую
 * связь удаляют) и строка корзины (ошибка 009784ad: у ребра в `etn.trash.list`
 * есть только id концов).
 *
 * Названия концов резолвит вызывающий ({@link resolveThoughtTitles}) и отдаёт
 * картой; имя, которого в карте нет, заменяется самим id — подпись никогда не
 * остаётся пустой. Направление — фактическое (`source_id` → `target_id`), имя
 * типа — «вперёд» (свойство источника).
 */
export function linkCaption(
  link: { source_id: string; target_id: string; type_id: string | null },
  titles: ReadonlyMap<string, string>,
): string {
  const source = titles.get(link.source_id) ?? link.source_id;
  const target = titles.get(link.target_id) ?? link.target_id;
  return `${source} → ${target} · ${linkTypeForwardName(link.type_id)}`;
}

/**
 * Названия мыслей одним батчем (`POST /thoughts/resolve`, как в полосах
 * истории и закреплённых). Неудача резолва не должна ломать диалог — пустая
 * карта: подпись покажет id вместо имени.
 */
async function resolveThoughtTitles(
  networkId: string,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  try {
    const refs = await etn.thoughts.resolve(networkId, unique.slice(0, 100));
    return new Map(refs.map((ref) => [ref.id, ref.title]));
  } catch {
    return new Map();
  }
}

/**
 * Число мест использования помеченного элемента — колонка «Ссылок» корзины
 * (§5a.4, ошибка 009784ad): сколько раз на мысль ссылаются свойствами
 * (`usage.total`, 03-server-api.md §9.1). У связи использования в свойствах нет
 * (§5a.3: группа «Используется в свойствах» строится только для мыслей) —
 * соответствующий аргумент равен `null`, и колонка рисует прочерк, а не ноль;
 * прочерк же встаёт, если счёт не удалось получить.
 */
export function referencesText(total: number | null): string {
  return total === null ? '—' : String(total);
}

/**
 * Модель строки корзины (§5a.4, ошибка 009784ad) — то, что видно в первых двух
 * колонках таблицы: «что в корзине» и «сколько ссылок». Вынесено из сборки DOM,
 * потому что это и есть суть исправления (id вместо названий, непонятный счёт
 * мест использования) — проверяется юнит-тестом без DOM.
 */
export interface TrashRowView {
  /**
   * Колонка 1: название мысли либо подпись связи «источник → назначение · тип»
   * с префиксом-иконкой — только для показа в таблице.
   */
  label: string;
  /**
   * Чистое имя сущности без префикса-иконки: название мысли либо подпись
   * связи. Его получает панель использования (`.usage-target`, задача
   * d23279f6) — в шапке панели всегда «Использование», имя идёт отдельно.
   */
  title: string;
  /** Колонка 2: мест использования; `null` — показывается прочерком. */
  count: number | null;
}

/** Строка помеченной мысли: колонка 1 — название, колонка 2 — `usage.total`. */
export function thoughtTrashRow(item: { title: string }, usageTotal: number | null): TrashRowView {
  return { label: `📝 ${item.title}`, title: item.title, count: usageTotal };
}

/**
 * Строка помеченного ребра: у связи нет названия, её колонка 1 — подпись
 * «источник → назначение · тип связи» (имена концов — из `titles`), а колонка 2
 * пуста: использования в свойствах у связей нет (§5a.3). Чистое имя (`title`) —
 * та же подпись без префикса-иконки.
 */
export function linkTrashRow(
  link: { source_id: string; target_id: string; type_id: string | null },
  titles: ReadonlyMap<string, string>,
): TrashRowView {
  const caption = linkCaption(link, titles);
  return { label: `🔗 ${caption}`, title: caption, count: null };
}

/** Resolve the current version of a link (for If-Match). */
async function linkVersion(networkId: string, id: string): Promise<number> {
  return (await etn.links.get(networkId, id)).version;
}

/**
 * 0.8.1 (ошибка 8b4b7a7e): `DELETE /links/{id}` снят (требование 3ea5c6af) —
 * физическое удаление одного ребра идёт через корзину (7c226d3e): пометка
 * «marked_for_deletion» (если ещё не стоит) + точечный purge по id. Возвращает
 * false, когда purge не смог удалить строку (заблокирована удерживающим слоем).
 */
export async function purgeLinkCompletely(
  networkId: string,
  linkId: string,
  alreadyMarked: boolean,
): Promise<boolean> {
  if (!alreadyMarked) {
    await etn.links.update(
      networkId,
      linkId,
      { marked_for_deletion: true },
      await linkVersion(networkId, linkId),
    );
  }
  const { purged } = await etn.trash.purge(networkId, [linkId]);
  return purged > 0;
}

/**
 * Удаление связи из корзины точечным purge (строка уже помечена; 0.8.1,
 * `DELETE /links/{id}` снят). Если строка действительно удалена, открытая
 * цель редактора и её выделение сбрасываются общим помощником (ошибка
 * 095cbb6b), не дожидаясь realtime-эха.
 */
export async function purgeTrashedLink(networkId: string, id: string): Promise<void> {
  const { purged } = await etn.trash.purge(networkId, [id]);
  if (purged > 0) dropDeletedEditorTarget('link', id);
  scheduleRefresh();
}

/**
 * Single-delete dialog for a thought (08-ui-spec.md §5a.1). Fetches the blocking
 * check once, then offers «Удалить совсем» (disabled when blocked),
 * «Поместить в корзину» / «Вернуть из корзины», and «Отмена».
 */
export async function openThoughtDeleteDialog(
  networkId: string,
  target: { id: string; title: string },
  onDeleted?: () => void,
): Promise<void> {
  let thought: Thought;
  let check: ThoughtDeletionCheckResult;
  try {
    thought = await etn.thoughts.get(networkId, target.id);
    check = (await etn.thoughts.deletionCheck(networkId, [target.id]))[target.id] ?? {
      blocked: false,
      blocking: { properties: 0, layers: [] },
      orphaned_children: 0,
    };
  } catch (err) {
    errorDialog(t('trash.deleteThought'), err);
    return;
  }

  const alreadyMarked = thought.marked_for_deletion;
  const lines: string[] = [];
  if (check.blocked) {
    for (const reason of blockingReasons(t('clipboard.thought'), check.blocking)) {
      lines.push(t('trash.cannotDeleteSovsem', reason));
    }
  }
  if (check.orphaned_children > 0) {
    lines.push(
      t('trash.ostanetsyaWithoutParents', [check.orphaned_children, tp('plurals.child', check.orphaned_children)]),
    );
  }

  // Auto-acquire the thought lock for the lifetime of the delete dialog (task
  // 4f141756). Acquired BEFORE showDialog so the helper's BLOCKED toast
  // surfaces before the dialog paints; released on every close via onClose.
  let handle: LockHandle | null = null;
  void acquireOrShowBlocked('thought', target.id).then((outcome) => {
    handle = lockHandleFromOutcome('thought', target.id, outcome);
  });

  openEntityDeleteDialog({
    title: t('trash.deleteThought2', target.title),
    lines,
    blocked: check.blocked,
    alreadyMarked,
    // Панель использования (спека f7623077, ошибка aca92904): ссылка при
    // блокировке; ленивый импорт — панель тянет редактор, а редактор уже
    // зависит от этого модуля (цикл импортов на старте не нужен).
    usageLink: () => {
      void import('./screens/usage-panel.js').then((m) =>
        m.openUsagePanel({ kind: 'thought', id: target.id, title: target.title }),
      );
    },
    refresh: async () => {
      const next = (await etn.thoughts.deletionCheck(networkId, [target.id]))[target.id];
      if (next === undefined) return null;
      const nextLines: string[] = [];
      if (next.blocked) {
        for (const reason of blockingReasons(t('clipboard.thought'), next.blocking)) {
          nextLines.push(t('trash.cannotDeleteSovsem', reason));
        }
      }
      if (next.orphaned_children > 0) {
        nextLines.push(
          t('trash.ostanetsyaWithoutParents', [next.orphaned_children, tp('plurals.child', next.orphaned_children)]),
        );
      }
      return { lines: nextLines, blocked: next.blocked };
    },
    onPurge: async (close) => {
      try {
        await etn.thoughts.remove(
          networkId,
          target.id,
          await thoughtVersion(networkId, target.id),
        );
        close();
        await onThoughtDeleted(target.id);
        onDeleted?.();
      } catch (err) {
        errorDialog(t('trash.deleteThought'), err);
      }
    },
    onTrash: async (close) => {
      try {
        const patch = { marked_for_deletion: !alreadyMarked };
        const updated = await etn.thoughts.update(
          networkId,
          target.id,
          patch,
          await thoughtVersion(networkId, target.id),
        );
        close();
        // B1: the actor's own event arrives asynchronously — reflect the
        // fresh entity everywhere it may be shown: the focus cloud (store
        // patch), the zone clouds (invalidateRef + refresh re-resolve the
        // cached ref, so the badge and the dim style appear at once, not
        // after a focus round-trip), the editor (target passenger / focus
        // follower — trash marker in the header, struck-through title),
        // the structures list, pinned and history bars.
        reflectThoughtUpdate(updated, patch);
        notice(alreadyMarked ? t('trash.thoughtVozvraschenaTrash') : t('trash.thoughtPomeschenaTrash'));
      } catch (err) {
        errorDialog(alreadyMarked ? t('actions.restore') : t('actions.toTrash'), err);
      }
    },
    onClose: () => void releaseHeld(handle),
  });
}

/**
 * Single-delete dialog for a link (08-ui-spec.md §5a.1). Links have no property
 * usage and no children, so only the layer arm can block — the base entry when
 * the link lives in the base and the session works in a layer, or other layers
 * that changed the link.
 *
 * Диалог обязан назвать удаляемую связь (ошибка ce687b37): подпись
 * «<источник> → <назначение> · <тип связи>» идёт первой строкой тела. Имена
 * концов резолвятся батчем (`resolveThoughtTitles`), имя типа — из кэша сети
 * (`linkTypeForwardName`) — по образцу тултипа ребра локального графа.
 */
export async function openLinkDeleteDialog(
  networkId: string,
  linkId: string,
  onDeleted?: () => void,
): Promise<void> {
  let link: Link;
  let blocked: boolean;
  let blocking: LinkDeletionBlocking;
  let caption: string;
  try {
    link = await etn.links.get(networkId, linkId);
    const result = (await etn.links.deletionCheck(networkId, [linkId]))[linkId] ?? {
      blocked: false,
      blocking: { layers: [] },
    };
    blocked = result.blocked;
    blocking = result.blocking;
    caption = linkCaption(
      link,
      await resolveThoughtTitles(networkId, [link.source_id, link.target_id]),
    );
  } catch (err) {
    errorDialog(t('trash.deleteLink'), err);
    return;
  }

  const alreadyMarked = link.marked_for_deletion;
  const lines = blocked
    ? blockingReasons(t('clipboard.link'), blocking).map((reason) => t('trash.cannotDeleteSovsem', reason))
    : [];

  // Auto-acquire the link lock for the lifetime of the delete dialog (task
  // 4f141756) — see `openThoughtDeleteDialog` for the rationale.
  let handle: LockHandle | null = null;
  void acquireOrShowBlocked('link', linkId).then((outcome) => {
    handle = lockHandleFromOutcome('link', linkId, outcome);
  });

  openEntityDeleteDialog({
    title: t('trash.title.deleteLink'),
    caption,
    lines,
    blocked,
    alreadyMarked,
    // Панель использования для связи: группы свойств нет, показываются
    // удерживающие слои (спека f7623077).
    usageLink: () => {
      void import('./screens/usage-panel.js').then((m) =>
        m.openUsagePanel({ kind: 'link', id: linkId, title: caption }),
      );
    },
    refresh: async () => {
      const result = (await etn.links.deletionCheck(networkId, [linkId]))[linkId];
      if (result === undefined) return null;
      return {
        lines: result.blocked
          ? blockingReasons(t('clipboard.link'), result.blocking).map(
              (reason) => t('trash.cannotDeleteSovsem', reason),
            )
          : [],
        blocked: result.blocked,
      };
    },
    onPurge: async (close) => {
      try {
        const purged = await purgeLinkCompletely(networkId, linkId, link.marked_for_deletion);
        if (!purged) {
          // Race with a layer/deletion-check change — same picture the
          // disabled button would have shown.
          notice(t('trash.linkNotDeletedTeperZablokirovanaUderzhivayuschiy'), 'error');
          return;
        }
        patchFocusEdge({ ...link, active: false });
        dropDeletedEditorTarget('link', linkId);
        close();
        scheduleRefresh();
        onDeleted?.();
      } catch (err) {
        errorDialog(t('trash.deleteLink'), err);
      }
    },
    onTrash: async (close) => {
      try {
        const updated = await etn.links.update(
          networkId,
          linkId,
          { marked_for_deletion: !alreadyMarked },
          await linkVersion(networkId, linkId),
        );
        close();
        // Общий путь отражения связи: метка корзины и чип «+N» на графе
        // редактора не должны ждать realtime-эха (ошибка 42a7c0a1, круг 3).
        reflectLinkUpdate(updated);
        notice(alreadyMarked ? t('trash.linkVozvraschenaTrash') : t('linkValueRemoval.linkPomeschenaTrash'));
      } catch (err) {
        errorDialog(alreadyMarked ? t('actions.restore') : t('actions.toTrash'), err);
      }
    },
    onClose: () => void releaseHeld(handle),
  });
}

/**
 * Group-delete dialog for two or more thoughts (08-ui-spec.md §5a.2). One
 * `deletion-check-batch` call up front; each row defaults to «В корзину»
 * (locked to it when blocked). The dialog is a two-column table — a mini-cloud
 * of the thought (real icon/colors/fonts, dimmed with a red trash mark when
 * already in the trash) and the «Удалить»/«В корзину» radio pair in a separate
 * column. The mass toggles («все в корзину» / «удалять возможное») live in a
 * toolbar above the table; the footer carries only «Применить» and «Отмена».
 * «Применить» splits the final choice into one `trash` and one `purge` batch
 * call, then reflects the outcome in every view (canvas, selection panel,
 * history, editor, structures) — the panel selection itself stays open.
 */

/** Safe default of every group-delete row (§5a.2): «В корзину» (`purge=false`). */
function defaultChoice(ids: string[]): Map<string, boolean> {
  return new Map(ids.map((id) => [id, false]));
}

/**
 * Writes a mass toggle into the choice map (§5a.2): `all-trash` sets every row
 * to «В корзину»; `delete-possible` sets «Удалить» only where the
 * deletion-check allows it — blocked rows stay on «В корзину».
 */
function applyMassToggle(
  choice: Map<string, boolean>,
  ids: string[],
  checks: Record<string, { blocked: boolean }>,
  mode: 'all-trash' | 'delete-possible',
): void {
  for (const id of ids) {
    choice.set(id, mode === 'delete-possible' && !(checks[id]?.blocked ?? false));
  }
}

/** Splits the final row choices into the two batch-call id lists (§5a.2). */
function splitChoice(
  ids: string[],
  choice: Map<string, boolean>,
): { trashIds: string[]; purgeIds: string[] } {
  const trashIds: string[] = [];
  const purgeIds: string[] = [];
  for (const id of ids) {
    if (choice.get(id) === true) purgeIds.push(id);
    else trashIds.push(id);
  }
  return { trashIds, purgeIds };
}

/** Pure model of the group-delete dialog (08-ui-spec.md §5a.2), unit-tested. */
export const trashInternals = {
  defaultChoice,
  applyMassToggle,
  splitChoice,
  blockingReasons,
  // Подпись связи (ошибка ce687b37) — общее правило диалога удаления связи и
  // строки корзины, тоже под тестами.
  linkCaption,
  linkTypeForwardName,
  // Число мест использования в колонке «Ссылок» корзины (ошибка 009784ad).
  referencesText,
  thoughtTrashRow,
  linkTrashRow,
};

export async function openThoughtGroupDeleteDialog(
  networkId: string,
  ids: string[],
): Promise<void> {
  let checks: Record<string, ThoughtDeletionCheckResult>;
  let refs: import('@etn/shared').ThoughtRef[];
  try {
    // Выбор может быть больше серверного лимита resolve (100 id) — батчер
    // режет его на чанки и склеивает карточки.
    [checks, refs] = await Promise.all([
      etn.thoughts.deletionCheck(networkId, ids),
      resolveThoughtRefs(networkId, ids),
    ]);
  } catch (err) {
    errorDialog(t('trash.deleteVybrannogo'), err);
    return;
  }
  const refById = new Map(refs.map((r) => [r.id, r]));
  // `purge: true` means "Удалить"; `false` means "В корзину" (the safe default).
  const choice = defaultChoice(ids);

  const totalOrphaned = ids.reduce((sum, id) => sum + (checks[id]?.orphaned_children ?? 0), 0);

  const body = div('group-delete');

  // Mass-toggle toolbar («Переключить: …») — above the table, so the footer
  // stays reserved for the dialog-level actions only (§5a.2).
  const toolbar = div('group-delete-toolbar');
  toolbar.append(span(t('trash.group.toggle'), 'group-delete-toolbar-label'));
  toolbar.append(
    uiButton({
      label: t('trash.group.allToTrash'),
      role: 'secondary',
      size: 's',
      title: t('trash.allRowsTrash'),
      onClick: () => massToggle('all-trash'),
    }),
    uiButton({
      label: t('trash.group.deletePossible'),
      role: 'secondary',
      size: 's',
      title: t('trash.nezablokirovannyeRowsDeleteZablokirovannyeTrash'),
      onClick: () => massToggle('delete-possible'),
    }),
  );

  /** Sets every row at once (§5a.2 semantics) and syncs the radio inputs. */
  const massToggle = (mode: 'all-trash' | 'delete-possible'): void => {
    applyMassToggle(choice, ids, checks, mode);
    syncRadios();
  };

  /** Radio inputs per row — kept so mass toggles repaint without a rebuild. */
  const radiosById = new Map<string, { purge: HTMLInputElement; trash: HTMLInputElement }>();

  /** Updates the checked state of every row radio from {@link choice}. */
  const syncRadios = (): void => {
    for (const id of ids) {
      const pair = radiosById.get(id);
      if (pair === undefined) continue;
      const purge = choice.get(id) === true;
      pair.purge.checked = purge;
      pair.trash.checked = !purge;
    }
  };

  /**
   * Builds the mini-cloud cell: the thought's icon and title rendered with its
   * real colors/fonts by the shared cloud factory, dimmed and marked with a
   * red trash glyph when the thought is already in the trash (§2.2 marks, mini
   * version).
   */
  const buildCloudCell = (id: string): HTMLElement => {
    const ref = refById.get(id);
    const cloud = createThoughtCloud(ref ?? { id, title: id }, { profile: 'chip' });
    cloud.classList.add('group-delete-cloud');
    setTooltip(cloud, ref?.title ?? id);
    return cloud;
  };

  /** Builds the toggle cell — the «Удалить»/«В корзину» radio pair. */
  const buildToggleCell = (id: string): HTMLElement => {
    const blocked = checks[id]?.blocked ?? false;
    const toggle = div('group-delete-toggle');
    const purgeRadio = choiceControl('radio', {
      name: `gd-${id}`,
      checked: choice.get(id) === true,
      disabled: blocked,
    });
    const blockedTooltip = t('trash.cannotDeleteSovsem2', blockingReasons(
      t('trash.thought'),
      checks[id]?.blocking ?? { properties: 0, layers: [] },
    ).join('; '));
    setTooltip(purgeRadio, blocked ? blockedTooltip : t('actions.deleteForever'));
    purgeRadio.addEventListener('change', () => {
      if (purgeRadio.checked) choice.set(id, true);
    });
    const trashRadio = choiceControl('radio', {
      name: `gd-${id}`,
      checked: choice.get(id) !== true,
    });
    setTooltip(trashRadio, t('actions.toTrash'));
    trashRadio.addEventListener('change', () => {
      if (trashRadio.checked) choice.set(id, false);
    });
    const purgeLabel = el('label', 'group-delete-option');
    purgeLabel.append(
      purgeRadio,
      span(blocked ? t('trash.group.purgeBlocked') : t('actions.delete')),
    );
    const trashLabel = el('label', 'group-delete-option');
    trashLabel.append(trashRadio, span(t('trash.group.toTrash')));
    toggle.append(purgeLabel, trashLabel);
    radiosById.set(id, { purge: purgeRadio, trash: trashRadio });
    return toggle;
  };

  // Список группового удаления — единая таблица фасада `lib/ui/table.ts`
  // (задача ae76b75e, требование 93115633): текущая строка, клавиатура,
  // копирование; строки — из словаря локализации. Radio-приёмка строки
  // остаётся прежней (одна модель `choice`, массовые переключатели её правят).
  const table = createTable<string>({
    ariaLabel: t('trash.group.aria'),
    columns: [
      {
        key: 'thought',
        header: t('trash.group.col.thought'),
        text: (id) => refById.get(id)?.title ?? id,
        render: (id) => buildCloudCell(id),
      },
      {
        key: 'action',
        header: t('trash.group.col.action'),
        width: '260px',
        text: (id) => (choice.get(id) === true ? t('actions.deleteForever') : t('actions.toTrash')),
        render: (id) => buildToggleCell(id),
      },
    ],
    rows: ids,
    rowKey: (id) => id,
  });
  // Сетке нужен ограниченный контейнер (прежний лимит «10 строк + шапка»).
  table.element.style.height = 'min(50vh, 420px)';

  body.append(toolbar, table.element);
  if (totalOrphaned > 0) {
    body.append(
      el(
        'p',
        'dialog-text group-delete-warning',
        t('trash.lishitsyaParent', [totalOrphaned, tp('plurals.child', totalOrphaned)]),
      ),
    );
  }

  // Пока пакетная операция идёт на сервере, кнопки футера disabled (ошибка
  // ef89c5c8): второй клик повторял удаление/очистку (404 на уже удалённом).
  let applying = false;
  let applyBtn: HTMLButtonElement | null = null;
  let cancelBtn: HTMLButtonElement | null = null;
  const setBusy = (value: boolean): void => {
    applying = value;
    if (applyBtn !== null) applyBtn.disabled = value;
    if (cancelBtn !== null) cancelBtn.disabled = value;
  };

  showDialog({
    title: t('trash.deleteVybrannogo2', ids.length),
    size: 'l',
    body,
    buttons: [
      {
        label: t('actions.apply'),
        primary: true,
        keepOpen: true,
        ref: (btn) => {
          applyBtn = btn;
          setTooltip(btn, t('trash.applyUkazannyeDeletePomeschenieTrash'));
        },
        onClick: async (close) => {
          if (applying) return;
          const { trashIds, purgeIds } = splitChoice(ids, choice);
          setBusy(true);
          try {
            let failures = 0;
            if (trashIds.length > 0) {
              const r = await etn.thoughts.batch(networkId, { ids: trashIds, op: 'trash' });
              const failed = new Set(r.failures.map((f) => f.id));
              failures += r.failures.length;
              const markedIds = trashIds.filter((id) => !failed.has(id));
              // The batch response carries no entities — drop the cached refs
              // of the marked ids so the refreshed focus re-resolves them and
              // the trash badges / dim style appear at once (B1: own event also arrives, later
              // to the actor, 04-realtime.md §5). Then fetch the fresh rows
              // and reflect each one everywhere it may be shown: the focus
              // cloud, the zones, the editor (trash mark + struck-through
              // title), the structures list, the pinned and history bars.
              for (const id of markedIds) invalidateRef(id);
              const fresh = await Promise.all(
                markedIds.map((id) => etn.thoughts.get(networkId, id).catch(() => null)),
              );
              for (const thought of fresh) {
                if (thought !== null) reflectThoughtUpdate(thought, { marked_for_deletion: true });
              }
              // The selection panel keeps working with the marked thoughts —
              // repaint its rows so the trash marks show up there too.
              refreshSelectionPanel();
            }
            if (purgeIds.length > 0) {
              const r = await etn.thoughts.batch(networkId, { ids: purgeIds, op: 'purge' });
              const failed = new Set(r.failures.map((f) => f.id));
              failures += r.failures.length;
              // onThoughtDeleted prunes each purged id from the selection,
              // pins, history and structures individually — the selection
              // panel itself stays open with the remaining thoughts.
              for (const id of purgeIds) {
                if (!failed.has(id)) await onThoughtDeleted(id);
              }
            }
            close();
            scheduleRefresh();
            // The `trashed` filter hides marked thoughts from the structures
            // selection and the search results by default — reload both
            // alongside the canvas.
            scheduleStructuresRefresh();
            refreshSearchIfVisible();
            noticePartial(failures > 0 ? t('trash.primenenoErrors', failures) : t('trash.primeneno'), failures);
          } catch (err) {
            errorDialog(t('trash.deleteVybrannogo'), err);
          } finally {
            setBusy(false);
          }
        },
      },
      {
        label: t('actions.cancel'),
        ref: (btn) => {
          cancelBtn = btn;
        },
      },
    ],
    onClose: () => table.destroy(),
  });
}

/**
 * The trash dialog (08-ui-spec.md §5a.4; переделан по ошибке 009784ad, 0.8.2):
 * every marked thought/link with its precomputed blocking, laid out as a table
 * instead of a wrapping list — «что в корзине» (мысль — название, связь —
 * «источник → назначение · тип связи»), «Ссылок» (мест использования) и
 * кнопки-иконки «Восстановить»/«Удалить» с подсказками. «Удалить» активна
 * только у строки, которую действительно можно удалить физически (`blocked`
 * приходит из `GET /trash` вместе с `blocking`), у заблокированной её тултип
 * объясняет причину.
 *
 * Имена концов связей и число мест использования мыслей диалог догружает к
 * одному `GET /trash` — у ребра в ответе только id, а использования он не несёт.
 */
/** Строка диалога корзины — модель, которой живёт единая таблица фасада. */
interface TrashDialogRow {
  id: string;
  kind: 'thought' | 'link';
  /** Подпись для таблицы (с префиксом-иконкой). */
  label: string;
  /** Чистое имя сущности — его получает панель использования. */
  title: string;
  count: number | null;
  blocked: boolean;
  reason: string;
  onRestore: () => Promise<void>;
  onDelete: () => Promise<void>;
}

/**
 * Состояние корзины между открытиями в рамках сессии (задача d23279f6):
 * фильтр и текущая строка переживают закрытие диалога. Строка, которой больше
 * нет в списке (восстановлена/удалена), текущей не становится.
 */
const trashSession: {
  networkId: string | null;
  filter: string;
  currentId: string | null;
  /** Ширина док-панели в сессии клиента (в `window_layout` не пишется). */
  dockWidth: number;
} = {
  networkId: null,
  filter: '',
  currentId: null,
  dockWidth: USAGE_W_DEFAULT,
};

export async function openTrashDialog(networkId: string): Promise<void> {
  // Сессия корзины привязана к сети: при её смене фильтр и строка прежней
  // сети не должны прятать/подсвечивать строки новой.
  if (trashSession.networkId !== networkId) {
    trashSession.networkId = networkId;
    trashSession.filter = '';
    trashSession.currentId = null;
  }

  // Корзина модальная: при открытой ЭКРАННОЙ панели использования устаревшая
  // панель не остаётся на экране (задача d23279f6). Импорт панели — только
  // ленивый: статический даёт цикл с редактором/меню.
  const { createUsagePanel, closeUsagePanel } = await import('./screens/usage-panel.js');
  closeUsagePanel();

  // Раскладка дока: тело — `.list-dialog-body` (R9b требования 11ddd910),
  // внутри flex-row `.trash-main`: слева док-панель, шов, справа содержимое
  // корзины (поиск → тулбар → список). `min-width: 0` на всех уровнях —
  // грабли f2a047ee: иначе min-content списка распирает строку.
  const body = div('trash list-dialog-body');
  const trashMain = div('trash-main');
  const usageHost = div('usage-panel usage-panel--dock hidden');
  const dockSplitter = splitterElement('usage-dock-splitter hidden');
  const trashContent = div('trash-content');
  const listHost = div('trash-table');
  // Высоту области списка задаёт раскладка диалога-списка (`.list-dialog-body`,
  // правило 9 требования 11ddd910) — она тянется на свободную высоту роли.

  /**
   * Ширина дока — в сессии клиента (в `window_layout` не пишется) и в
   * локальной переменной экземпляра: экранная панель (`--usage-w`) не
   * затрагивается. Старт — `USAGE_W_DEFAULT`.
   */
  let dockWidth = trashSession.dockWidth;
  const applyDockWidth = (value: number): void => {
    dockWidth = value;
    trashSession.dockWidth = value;
    trashMain.style.setProperty('--usage-dock-w', `${value}px`);
  };
  applyDockWidth(dockWidth);

  // Правило 1 требования 11ddd910: поле горячего поиска — ПЕРВАЯ строка
  // диалога, над строкой управления и списком; плейсхолдер — из словаря.
  const searchRow = div('form-row type-list-search');
  const searchInput = fieldInput({ extraClass: 'trash-search' }) as HTMLInputElement;
  searchInput.type = 'text';
  searchInput.placeholder = t('actions.search');
  searchRow.append(searchInput);

  /** Ячейка «что в корзине»: подпись строки и метка блокировки (§5a.4). */
  const buildItemCell = (row: TrashDialogRow): HTMLElement => {
    const item = div('trash-item');
    item.append(span(row.label, 'trash-item-title'));
    if (row.blocked) {
      // Замок — статичная индикация блокировки: видно, не наводя курсор.
      const lock = span('🔒', 'trash-item-lock');
      setTooltip(lock, row.reason || t('trash.zablokirovanoDelete'));
      item.append(lock);
    }
    setTooltip(item, row.label);
    return item;
  };

  /** Пункты контекстного меню строки корзины (правило 8 требования 11ddd910):
   *  «Открыть использование…» (доступно и заблокированной строке — это
   *  основной смысл входа), «Вернуть из корзины» и «Удалить совсем»; у
   *  заблокированной строки удаление погашено. Словарь — `lib/i18n.ts`. */
  function trashRowMenu(row: TrashDialogRow): MenuItem[] {
    return [
      menuAction(t('usagePanel.openLink'), () => openDockUsage(row)),
      MENU_SEPARATOR,
      menuAction(t('actions.restore'), () => void row.onRestore()),
      menuAction(t('actions.deleteForever'), () => void row.onDelete(), {
        danger: true,
        disabled: row.blocked,
      }),
    ];
  }

  // Единая таблица корзины (задача ae76b75e, требование 93115633): текущая
  // строка, клавиатура, копирование; строки — из словаря локализации.
  // Правило 6 требования 11ddd910 (список, не выбор): клик делает строку
  // текущей; двойной клик и Enter открывают док-панель использования этой
  // строки (исключение из правила 6, дополнение 0.13.3, задача d23279f6).
  const table = createTable<TrashDialogRow>({
    ariaLabel: t('trash.aria'),
    columns: [
      {
        key: 'item',
        header: t('trash.col.item'),
        text: (row) => row.label,
        render: (row) => buildItemCell(row),
      },
      {
        key: 'count',
        header: t('trash.col.count'),
        width: '90px',
        align: 'end',
        text: (row) => referencesText(row.count),
        render: (row) => span(referencesText(row.count), 'trash-count'),
      },
    ],
    rows: [],
    rowKey: (row) => row.id,
    emptyText: t('trash.empty'),
    emptyHint: t('trash.emptyHint'),
    onCurrentChange: (key) => {
      trashSession.currentId = key;
      updateButtons();
    },
    // Исключение из правила 6 требования 11ddd910 (дополнение 0.13.3, ревизия
    // d23279f6): двойной клик и Enter открывают панель использования, не
    // редактор и не закрывают корзину. Фасад таблицы разводит события —
    // заданы ОБА обработчика.
    onDblActivate: (row) => openDockUsage(row),
    onActivate: (row) => openDockUsage(row),
    // Правило 8 требования 11ddd910: команды над строкой — в её контекстном
    // меню (построчных крестиков «Восстановить»/«Удалить» в строках нет).
    rowMenu: (row) => trashRowMenu(row),
  });
  listHost.append(table.element);

  // Док-панель — ОТДЕЛЬНЫЙ экземпляр панели (спека f7623077): экранная панель
  // из диалога удаления остаётся как была. Док живёт только пока открыта
  // корзина, ширина — сессионная, сплиттер — свой.
  let closingDialog = false;
  const dockPanel = createUsagePanel({
    host: usageHost,
    mode: 'dock',
    // Любая мутация в панели — корзина перечитывает строки, замок, «Ссылок»
    // и доступность кнопок тулбара без повторного открытия.
    onChanged: () => void render(),
    onClosed: () => {
      dockSplitter.classList.add('hidden');
      if (!closingDialog) table.focus();
    },
  });
  const dockSplitterHandle: SplitterHandle = wireSplitter(dockSplitter, {
    title: t('splitter.resizeHint'),
    ariaLabel: t('splitter.resizeAriaHorizontal'),
    stateHost: () => trashMain,
    stateClass: 'resizing',
    // Шов двигают мышью или стрелками (клавиатурный контракт lib/ui/splitter);
    // максимум не оставляет списку меньше ~320px.
    plan: () => {
      if (!dockPanel.isOpen()) return null;
      const max = Math.max(
        USAGE_W_MIN,
        Math.min(USAGE_W_MAX, trashMain.clientWidth - 320),
      );
      return { axis: 'x', sign: 1, start: dockWidth, min: USAGE_W_MIN, max };
    },
    apply: (value) => applyDockWidth(value),
  });

  // Правило 2 требования 11ddd910: строка управления НАД списком. «Вернуть из
  // корзины» и «Удалить совсем» действуют на ТЕКУЩУЮ строку и гаснут без неё
  // (`updateButtons`); «Удалить всё, что возможно» — массовое действие над
  // списком (прежде стояло в футере, который правило 3 оставляет решению).
  const toolbar = div('form-row type-list-toolbar trash-toolbar');
  // Вход в панель использования по текущей строке (задача d23279f6, R8:
  // построчных кнопок нет — только тулбар и меню строки). Доступен и
  // заблокированной строке; без текущей строки погашен.
  const usageBtn = uiButton({
    label: t('usagePanel.openLink'),
    role: 'secondary',
    size: 's',
    title: t('usagePanel.openFromTrashTitle'),
    disabled: true,
    onClick: () => openDockUsage(currentRow()),
  });
  const restoreBtn = uiButton({
    label: t('trash.action.restore'),
    role: 'secondary',
    size: 's',
    title: t('trash.vernutTekuschuyuLineTrash'),
    disabled: true,
    onClick: () => void currentRow()?.onRestore(),
  });
  const deleteBtn = uiButton({
    label: t('actions.deleteForever'),
    role: 'secondary',
    size: 's',
    title: t('trash.title.deleteTekuschuyuLineSovsem'),
    disabled: true,
    onClick: () => void currentRow()?.onDelete(),
  });
  const purgeAllBtn = uiButton({
    label: t('trash.label.deleteAllPossible'),
    role: 'danger',
    size: 's',
    title: t('trash.fizicheskiDeleteAllNezablokirovannyeRowsTrash'),
    onClick: () => void purgeAll(),
  });
  toolbar.append(usageBtn, restoreBtn, deleteBtn, purgeAllBtn);

  // Правила 1–2: поиск (первая строка), под ним управление, затем список —
  // внутри правой колонки дока; слева панель использования и её шов.
  trashContent.append(searchRow, toolbar, listHost);
  trashMain.append(usageHost, dockSplitter, trashContent);
  body.append(trashMain);

  // Возврат фильтра и текущей строки между открытиями в сессии (d23279f6):
  // поле поиска начинается с сохранённого запроса, строка восстанавливается
  // после загрузки списка.
  searchInput.value = trashSession.filter;

  /** Строки всей корзины до фильтра поиска (правило 1, клиентский фильтр). */
  let allRows: TrashDialogRow[] = [];

  /** Текущая строка списка — на неё действует строка управления (правило 2). */
  function currentRow(): TrashDialogRow | null {
    return table.getCurrent()?.row ?? null;
  }

  /**
   * Гасит кнопки текущей строки без неё (и «Удалить совсем» — у
   * заблокированной). «Открыть использование…» доступно и заблокированной
   * строке: ради этого вход и сделан (задача d23279f6).
   */
  function updateButtons(): void {
    const row = currentRow();
    usageBtn.disabled = row === null;
    restoreBtn.disabled = row === null;
    deleteBtn.disabled = row === null || row.blocked;
  }

  /**
   * Вход в панель использования из корзины (задача d23279f6): корзина НЕ
   * закрывается — панель встраивается слева, список остаётся справа. Док не
   * toggle-ит: повторный вход для той же строки перерисовывает панель, для
   * другой — открывает её на новой цели. Импорт панели ленивый (сделан выше).
   */
  function openDockUsage(row: TrashDialogRow | null): void {
    if (row === null) return;
    usageHost.classList.remove('hidden');
    dockSplitter.classList.remove('hidden');
    trashSession.currentId = row.id;
    table.setCurrent(row.id);
    updateButtons();
    dockPanel.open({ kind: row.kind, id: row.id, title: row.title });
  }

  /** Клиентский фильтр по подписи строки; пустой запрос — вся корзина. */
  function applyFilter(): void {
    const query = searchInput.value.trim().toLowerCase();
    trashSession.filter = searchInput.value;
    const visible =
      query === '' ? allRows : allRows.filter((row) => row.label.toLowerCase().includes(query));
    table.setEmpty(
      allRows.length === 0
        ? { title: t('trash.empty'), hint: t('trash.emptyHint') }
        : { title: t('trash.emptySearch'), hint: t('trash.emptySearchHint') },
    );
    table.setRows(visible);
    // Текущая строка переживает закрытие корзины (d23279f6): возвращаем её
    // только если она есть в отфильтрованном наборе; исчезнувшую (restore/
    // purge) забываем.
    if (trashSession.currentId !== null) {
      if (visible.some((row) => row.id === trashSession.currentId)) {
        table.setCurrent(trashSession.currentId);
      } else if (!allRows.some((row) => row.id === trashSession.currentId)) {
        trashSession.currentId = null;
      }
    }
    updateButtons();
  }
  searchInput.addEventListener('input', () => applyFilter());
  // ↑/↓/Enter из поиска (первая строка диалога, правило 1 требования
  // 11ddd910) исполняет штатную навигацию таблицы общим мостом; фокус
  // остаётся в поле, набор запроса продолжается (ошибка 58981cf5).
  bindSearchNav(searchInput, { handleKey: (key, modifiers) => table.handleKey(key, modifiers) });

  /** Полная физическая очистка корзины (массовое управление над списком). */
  async function purgeAll(): Promise<void> {
    try {
      const { purged, skipped } = await etn.trash.purge(networkId);
      scheduleRefresh();
      noticePartial(t('trash.deletedOstalosZablokirovano', [purged, skipped]), skipped);
      await render();
    } catch (err) {
      errorDialog(t('trash.clearTrash'), err);
    }
  }

  const render = async (): Promise<void> => {
    let trash: TrashListResult;
    try {
      trash = await etn.trash.list(networkId);
    } catch (err) {
      errorDialog(t('filterForm.trash'), err);
      return;
    }

    // Догрузка к одному `GET /trash`: названия концов связей (в рёбрах только
    // id) и число мест использования мыслей (`GET /thoughts/{id}/usage`).
    const titles = await resolveThoughtTitles(
      networkId,
      trash.links.flatMap((l) => [l.source_id, l.target_id]),
    );
    const usageById = new Map<string, number | null>();
    await Promise.all(
      trash.thoughts.map(async (t) => {
        try {
          usageById.set(t.id, (await etn.thoughts.usage(networkId, t.id)).total);
        } catch {
          usageById.set(t.id, null);
        }
      }),
    );

    const out: TrashDialogRow[] = [];
    for (const entry of trash.thoughts) {
      const view = thoughtTrashRow(entry, usageById.get(entry.id) ?? null);
      out.push({
        id: entry.id,
        kind: 'thought',
        label: view.label,
        title: view.title,
        count: view.count,
        blocked: entry.blocked,
        reason: blockingReasons(t('clipboard.thought'), entry.blocking).join('; '),
        onRestore: () => restoreThought(networkId, entry.id),
        onDelete: () => deleteFromTrash(networkId, entry.id),
      });
    }
    for (const l of trash.links) {
      const view = linkTrashRow(l, titles);
      out.push({
        id: l.id,
        kind: 'link',
        label: view.label,
        title: view.title,
        count: view.count,
        blocked: l.blocked,
        reason: blockingReasons(t('clipboard.link'), l.blocking).join('; '),
        onRestore: () => restoreLink(networkId, l.id),
        onDelete: () => deleteLinkFromTrash(networkId, l.id),
      });
    }
    allRows = out;
    // Обратная синхронизация (задача d23279f6): действия корзины (restore,
    // «Удалить», «Удалить всё, что возможно»), затронувшие цель панели, не
    // оставляют панель на удалённой/восстановленной сущности. Исчезнувшая
    // цель закрывает панель; текущая строка очищается в `applyFilter`.
    const openTarget = dockPanel.currentTarget();
    if (
      openTarget !== null &&
      !out.some((row) => row.id === openTarget.id && row.kind === openTarget.kind)
    ) {
      dockPanel.close();
    }
    applyFilter();
  };

  const restoreThought = async (networkId: string, id: string): Promise<void> => {
    try {
      const updated = await etn.thoughts.update(
        networkId,
        id,
        { marked_for_deletion: false },
        await thoughtVersion(networkId, id),
      );
      // Reflect the restore everywhere the thought may be shown (canvas badge
      // and dim style, editor, structures, pinned/history bars) — B1: the own
      // event also arrives, but the response entity gives instant feedback.
      reflectThoughtUpdate(updated, { marked_for_deletion: false });
      await render();
    } catch (err) {
      errorDialog(t('actions.restore'), err);
    }
  };
  const restoreLink = async (networkId: string, id: string): Promise<void> => {
    try {
      const updated = await etn.links.update(
        networkId,
        id,
        { marked_for_deletion: false },
        await linkVersion(networkId, id),
      );
      // Общий путь отражения связи (ребро фокуса, холст, открытый редактор,
      // структуры) — тот же, что у restore из панели и `saveLink`.
      reflectLinkUpdate(updated);
      await render();
    } catch (err) {
      errorDialog(t('actions.restore'), err);
    }
  };
  const deleteFromTrash = async (networkId: string, id: string): Promise<void> => {
    try {
      await etn.thoughts.remove(networkId, id, await thoughtVersion(networkId, id));
      await onThoughtDeleted(id);
      await render();
    } catch (err) {
      errorDialog(t('actions.delete'), err);
    }
  };
  const deleteLinkFromTrash = async (networkId: string, id: string): Promise<void> => {
    try {
      // 0.8.1: `DELETE /links/{id}` снят (3ea5c6af) — пер-элементная чистка
      // ребра из корзины идёт точечным purge (строка уже помечена).
      await purgeTrashedLink(networkId, id);
      await render();
    } catch (err) {
      errorDialog(t('actions.delete'), err);
    }
  };

  // Правило 3 требования 11ddd910: футер — только кнопка решения. Массовое
  // «Удалить всё, что возможно» ушло в строку управления над списком.
  showDialog({
    title: t('filterForm.trash'),
    size: 'xl',
    body,
    // Высота диалога стабильна: задана ролью, не содержимым списка/поиска
    // (правило 9 требования 11ddd910, ошибка f68bb43c).
    fixedHeight: true,
    buttons: [{ label: t('actions.close'), primary: true }],
    // Esc-слои (задача d23279f6): каркас спрашивает обработчик ДО закрытия.
    // (1) активная клавиатурная сессия сплиттера — отменить её, не закрывая
    // ничего; (2) открыта док-панель — закрыть только панель; (3) иначе —
    // обычное закрытие корзины.
    onEscape: () => {
      if (dockSplitterHandle.cancelKeyboard()) return true;
      if (dockPanel.isOpen()) {
        dockPanel.close();
        return true;
      }
      return false;
    },
    onMount: () => void render(),
    onClose: () => {
      closingDialog = true;
      dockPanel.close();
      table.destroy();
    },
  });
}
