/**
 * Read-only «Метаданные» block (задача 04cd9794 «Вкладка Метаданные и
 * колонки автора в Хронике», 08-ui-spec.md §6.4 / §8.4).
 *
 * Used in three places:
 *  1. editor's «Метаданные» tab (thought + link);
 *  2. inline block at the bottom of thought-type / link-type / network-property
 *     dialogs (no tab UI there — a flat section is enough).
 *
 * Layout: a single bordered group with four rows (автор создания / дата
 * создания / редактор / дата изменения) and an `id` row at the top with a
 * copy-to-clipboard button. `id === null` — a brand-new entity — shows the
 * placeholder «id будет присвоен при сохранении» instead of an empty box.
 *
 * Author names come from the user cache (best-effort — non-admins see the
 * raw id with a faint hint when the cache misses).
 */

import { div, el, setTooltip } from './dom.js';
import { notice } from './notice.js';
import { ensureLoaded, resolve, subscribe } from './users.js';
import { uiButton } from './ui/button.js';
import { t } from './i18n.js';

/** Plain record of authorship fields used by the block. */
export interface MetadataFields {
  /** `null` for a not-yet-persisted entity (the block then renders a hint). */
  id: string | null;
  /** Unix-миллисекунды `created_at`; falls back to ISO when missing. */
  createdAtMs: number | string | null;
  createdBy: string | null;
  /** Same as above for the latest edit. */
  updatedAtMs: number | string | null;
  updatedBy: string | null;
}

/** Handle of an in-place updatable «Метаданные» block (вкладка редактора). */
export interface MetadataBlockHandle {
  /** Root `.metadata-block` node. */
  root: HTMLElement;
  /** Rewrites the displayed fields in place, keeping the row nodes. */
  update(fields: MetadataFields): void;
  /** Unsubscribes the block from the user cache. */
  dispose(): void;
}

/** Builds the standalone «Метаданные» block; returns the root element. */
export function buildMetadataBlock(fields: MetadataFields): HTMLElement {
  return createMetadataBlock(fields).root;
}

/**
 * Builds the «Метаданные» block with an in-place updater (ошибка 46867a36):
 * a same-entity refresh (local save or realtime `thought.updated`/`link.updated`)
 * rewrites the author/date value nodes without recreating the block or the
 * rows. The `id` row is swapped only when its shape changes (null ↔ non-null);
 * the grid rows keep their nodes in that case too.
 */
export function createMetadataBlock(initial: MetadataFields): MetadataBlockHandle {
  ensureLoaded();
  let fields = initial;
  const root = div('metadata-block');
  let idView = buildIdRow(() => fields.id);
  const createdBy = buildFieldRow(t('metadata.avtorCreate'));
  const createdAt = buildFieldRow(t('filter.created_at.dateCreate'));
  const updatedBy = buildFieldRow(t('metadata.lastEditor'));
  const updatedAt = buildFieldRow(t('filter.updated_at.dateChanges'));
  const grid = div('metadata-grid');
  grid.append(createdBy.row, createdAt.row, updatedBy.row, updatedAt.row);
  root.append(idView.row, grid);

  // Same two text cells are rewritten when the user cache resolves a previously
  // unknown id (or on an in-place `update`); the row nodes are untouched.
  const repaint = (): void => {
    const idIsNull = fields.id === null;
    if ((idView.code === null) !== idIsNull) {
      const next = buildIdRow(() => fields.id);
      root.replaceChild(next.row, idView.row);
      idView = next;
    } else if (idView.code !== null) {
      idView.code.textContent = fields.id ?? '';
    }
    createdBy.value.textContent = authorText(fields.createdBy);
    createdAt.value.textContent = formatDateTime(fields.createdAtMs);
    updatedBy.value.textContent = authorText(fields.updatedBy);
    updatedAt.value.textContent = formatDateTime(fields.updatedAtMs);
  };

  const unsubscribe = subscribe(repaint);
  root.addEventListener('etn:metadata-dispose', unsubscribe);
  repaint();
  return {
    root,
    update(next: MetadataFields): void {
      fields = next;
      repaint();
    },
    dispose(): void {
      unsubscribe();
    },
  };
}

interface FieldRowView {
  row: HTMLElement;
  value: HTMLElement;
}

/** One label/value row of the grid, exposing its value node for in-place updates. */
function buildFieldRow(label: string): FieldRowView {
  const row = div('metadata-field');
  row.append(el('span', 'metadata-field-label', label));
  const value = el('span', 'metadata-field-value', '');
  row.append(value);
  return { row, value };
}

/** Text of an author cell: resolved name, else the neutral `(id)` fallback. */
function authorText(userId: string | null): string {
  return userId === null || userId === '' ? '—' : resolve(userId) ?? `(${userId})`;
}

interface IdRowView {
  row: HTMLElement;
  code: HTMLElement | null;
  hint: HTMLElement | null;
}

/** The id row: a monospace id + a copy button (or the «will be assigned» hint). */
function buildIdRow(getId: () => string | null): IdRowView {
  const row = div('metadata-id-row');
  const label = el('span', 'metadata-id-label', 'id');
  const id = getId();
  if (id === null) {
    const hint = el('span', 'muted metadata-id-hint', t('metadata.willPrisvoenSohranenii'));
    row.append(label, hint);
    return { row, code: null, hint };
  }
  const value = el('code', 'metadata-id-value', id);
  setTooltip(value, t('metadata.clickToVydelit'));
  // Selectable by click — easier than picking the small text with the caret
  // when the user wants to copy manually. The button covers the explicit-copy
  // path.
  value.addEventListener('click', () => {
    const range = document.createRange();
    range.selectNodeContents(value);
    const sel = window.getSelection();
    if (sel !== null) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  });
  const copyBtn = uiButton({
    label: t('listActions.copy'),
    role: 'secondary',
    size: 's',
    title: t('metadata.copyIdBuferObmena'),
    onClick: () => {
      const currentId = getId();
      if (currentId === null) return;
      void navigator.clipboard.writeText(currentId).then(
        () => notice(t('metadata.idSkopirovan')),
        () => notice(t('contextMenu.notSucceededCopyId')),
      );
    },
  });
  row.append(label, value, copyBtn);
  return { row, code: value, hint: null };
}

/** «Автор создания» / «Последний редактор» — резолвит id через кэш пользователей. */
function buildAuthorRow(label: string, userId: string | null): HTMLElement {
  const view = buildFieldRow(label);
  view.value.textContent = authorText(userId);
  return view.row;
}

/** «Дата создания» / «Дата изменения» — формат `yyyy-MM-dd hh:mm:ss`. */
function buildDateRow(label: string, value: number | string | null): HTMLElement {
  const view = buildFieldRow(label);
  view.value.textContent = formatDateTime(value);
  return view.row;
}

/** Pads a 1- or 2-digit value to 2 digits (manual ISO-style formatting). */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/**
 * Formats an ISO timestamp / unix-ms as `yyyy-MM-dd hh:mm:ss` (local time,
 * second precision). The fixed shape keeps the metadata block visually
 * consistent with chronological columns and avoids locale-specific quirks
 * like Russian dots in dates.
 */
export function formatDateTime(value: string | number | null): string {
  if (value === null || value === '') return '—';
  const date =
    typeof value === 'number'
      ? new Date(value)
      : new Date(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Same shape as {@link buildMetadataBlock} but pre-formatted for embedding
 * inside a dialog (no surrounding `.metadata-block` wrapper — the dialog
 * already groups fields). Used by the type / property editors.
 */
export function buildMetadataRows(fields: MetadataFields): HTMLElement {
  ensureLoaded();
  const root = div('metadata-rows');
  const unsubscribe = subscribe(repaint);
  root.addEventListener('etn:metadata-dispose', unsubscribe);
  repaint();
  return root;

  function repaint(): void {
    root.replaceChildren();
    root.append(buildIdRow(() => fields.id).row);
    root.append(
      buildAuthorRow(t('metadata.avtorCreate'), fields.createdBy),
      buildDateRow(t('filter.created_at.dateCreate'), fields.createdAtMs),
      buildAuthorRow(t('metadata.lastEditor'), fields.updatedBy),
      buildDateRow(t('filter.updated_at.dateChanges'), fields.updatedAtMs),
    );
  }
}

/**
 * Compact «author / last editor» pair used in the chrono column headers and
 * rows. When the author and editor are the same id (and known), only the
 * author is shown — saving horizontal space in dense tables.
 */
export function renderAuthorPair(
  createdBy: string | null,
  updatedBy: string | null,
  updatedAtMs: number | string | null,
  createdAtMs: number | string | null,
): HTMLElement {
  const wrap = div('author-pair');
  const sameUser =
    createdBy !== null && updatedBy !== null && createdBy === updatedBy &&
    updatedAtMs !== null && updatedAtMs !== '' &&
    createdAtMs !== null && createdAtMs !== '' &&
    (typeof updatedAtMs === 'number' ? updatedAtMs : Number(updatedAtMs)) !==
      (typeof createdAtMs === 'number' ? createdAtMs : Number(createdAtMs));
  const created = createdBy === null ? '—' : resolve(createdBy) ?? `(${createdBy})`;
  const editorName = updatedBy === null ? null : resolve(updatedBy) ?? `(${updatedBy})`;
  wrap.append(el('span', 'author-primary', created));
  if (editorName !== null && sameUser) {
    const badge = el('span', 'author-edited faint', t('metadata.edit', editorName));
    wrap.append(badge);
  } else if (editorName !== null) {
    const badge = el('span', 'author-edited faint', t('metadata.edit', editorName));
    wrap.append(badge);
  }
  return wrap;
}
