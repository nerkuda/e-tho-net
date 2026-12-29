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
import { fieldInput } from './ui/field.js';
import { binding, defineKeyContext, pushKeyContext } from './keymap.js';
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

/** Редактируемая дата метаданных (волна 24б, требование 233d7c63). */
export type MetadataDateField = 'created_at' | 'updated_at';

/** Опции блока «Метаданные» (волна 24б, ошибка a1b2ea26). */
export interface MetadataBlockOptions {
  /**
   * Разрешить ручную правку «Даты создания» и «Даты изменения»: двойной клик
   * по надписи заменяет её полем `datetime-local` до секунд. Диалоги типов и
   * свойств опции не передают — там даты только для чтения.
   */
  editableDates?: boolean;
  /**
   * Сохраняет выбранную дату. `iso` — полный ISO-инстанс. `true` — сервер
   * принял (значение показывается сразу), `false` — отказ (уведомление уже
   * показал вызывающий, блок возвращается к фактическим полям).
   */
  onSaveDate?: (field: MetadataDateField, iso: string) => Promise<boolean>;
}

/** Builds the standalone «Метаданные» block; returns the root element. */
export function buildMetadataBlock(fields: MetadataFields): HTMLElement {
  return createMetadataBlock(fields).root;
}

/** Счётчик контекстов клавиатуры правки даты (уникальный id контекста). */
let dateEditContextSeq = 0;

/**
 * Builds the «Метаданные» block with an in-place updater (ошибка 46867a36):
 * a same-entity refresh (local save or realtime `thought.updated`/`link.updated`)
 * rewrites the author/date value nodes without recreating the block or the
 * rows. The `id` row is swapped only when its shape changes (null ↔ non-null);
 * the grid rows keep their nodes in that case too.
 *
 * Правка дат (волна 24б, ошибка a1b2ea26, требование 233d7c63): при
 * `options.editableDates` и `options.onSaveDate` двойной клик по надписи
 * «Дата создания»/«Дата изменения» заменяет её полем `fieldInput`
 * (`datetime-local`, шаг 1с) внутри той же ячейки; Enter/blur сохраняют,
 * Escape отменяет, пустое или неизменённое значение — просто выход. Пока поле
 * открыто, `repaint` (realtime/кэш пользователей) ячейку не переписывает.
 */
export function createMetadataBlock(
  initial: MetadataFields,
  options: MetadataBlockOptions = {},
): MetadataBlockHandle {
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

  const datesEditable =
    options.editableDates === true && typeof options.onSaveDate === 'function';
  // Открытое поле правки даты: одна ячейка за раз; в ней живёт контрол фасада.
  let editingField: MetadataDateField | null = null;
  let dateInput: HTMLInputElement | null = null;
  let releaseDateKeys: (() => void) | null = null;

  const dateCell = (field: MetadataDateField): FieldRowView =>
    field === 'created_at' ? createdAt : updatedAt;
  const currentDateValue = (field: MetadataDateField): number | string | null =>
    field === 'created_at' ? fields.createdAtMs : fields.updatedAtMs;
  const currentDateMs = (field: MetadataDateField): number | null =>
    dateValueMs(currentDateValue(field));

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
    // Ячейку с открытым полем правки не переписываем: пользователь печатает.
    if (editingField !== 'created_at') {
      createdAt.value.textContent = formatDateTime(fields.createdAtMs);
    }
    updatedBy.value.textContent = authorText(fields.updatedBy);
    if (editingField !== 'updated_at') {
      updatedAt.value.textContent = formatDateTime(fields.updatedAtMs);
    }
  };

  /** Закрывает поле правки даты и возвращает ячейке текстовый вид. */
  function closeDateEdit(): void {
    releaseDateKeys?.();
    releaseDateKeys = null;
    editingField = null;
    dateInput = null;
    repaint();
  }

  /** Отмена правки даты (Escape): `true` — правка была открыта и закрыта. */
  function cancelDateEdit(): boolean {
    if (editingField === null) return false;
    closeDateEdit();
    return true;
  }

  /** Enter в поле даты: подтвердить и закрыть контекст клавиатуры. */
  function enterDateEdit(): boolean {
    if (editingField === null) return false;
    void commitDateEdit();
    return true;
  }

  /** Сохраняет выбранную дату; отказ на сервере возвращает фактические поля. */
  async function commitDateEdit(): Promise<void> {
    const field = editingField;
    const input = dateInput;
    if (field === null || input === null) return;
    const nextMs = fromDatetimeLocalValue(input.value);
    const prevMs = currentDateMs(field);
    // Пустое или нечитаемое значение и совпадение с текущим — выход без записи.
    if (nextMs === null || nextMs === prevMs) {
      closeDateEdit();
      return;
    }
    if (nextMs > Date.now()) {
      notice(t('metadata.dateNotFuture'), 'error');
      input.focus();
      return;
    }
    if (field === 'updated_at') {
      const createdMs = currentDateMs('created_at');
      if (createdMs !== null && nextMs < createdMs) {
        notice(t('metadata.dateEarlierThanCreated'), 'error');
        input.focus();
        return;
      }
    }
    const save = options.onSaveDate;
    if (save === undefined) {
      closeDateEdit();
      return;
    }
    closeDateEdit();
    const ok = await save(field, new Date(nextMs).toISOString()).catch(() => false);
    if (ok) {
      // Сервер принял: показываем выбранное значение сразу, не дожидаясь
      // эха/перечитывания (родительский `update` затем подтвердит его DTO).
      fields =
        field === 'created_at'
          ? { ...fields, createdAtMs: nextMs }
          : { ...fields, updatedAtMs: nextMs };
    }
    // При отказе (уведомление уже показал вызывающий) repaint возвращает
    // фактические поля.
    repaint();
  }

  /** Двойной клик по надписи даты: поле ввода с календарём внутри ячейки. */
  function startDateEdit(field: MetadataDateField): void {
    if (!datesEditable || options.onSaveDate === undefined) return;
    if (editingField !== null) return;
    // Несохранённой сущности даты менять не на что: id появится после записи.
    if (fields.id === null) return;
    const cell = dateCell(field);
    const input = fieldInput({
      type: 'datetime-local',
      step: 1,
      extraClass: 'metadata-date-input',
      ariaLabel: t(
        field === 'created_at' ? 'filter.created_at.dateCreate' : 'filter.updated_at.dateChanges',
      ),
      title: t('metadata.dateEditHint'),
      value: toDatetimeLocalValue(currentDateValue(field)),
    });
    editingField = field;
    dateInput = input;
    cell.value.replaceChildren(input);
    const contextId = `metadata-date-edit-${(dateEditContextSeq += 1)}`;
    defineKeyContext({
      id: contextId,
      bindings: [
        binding('metadata.date.save', (event: KeyboardEvent) =>
          event.key === 'Enter' ? enterDateEdit() : false,
        ),
        binding('metadata.date.cancel', (event) =>
          event.key === 'Escape' ? cancelDateEdit() : false,
        ),
      ],
    });
    releaseDateKeys = pushKeyContext(contextId);
    // Уход фокуса — тоже подтверждение (как у правки заголовка хроно-записи).
    input.addEventListener('blur', () => {
      if (editingField === field) void commitDateEdit();
    });
    input.focus();
    input.select();
  }

  if (datesEditable) {
    for (const [field, view] of [
      ['created_at', createdAt],
      ['updated_at', updatedAt],
    ] as const) {
      view.value.classList.add('metadata-field-value--editable');
      setTooltip(view.value, t('metadata.dateEditHint'));
      view.value.addEventListener('dblclick', () => startDateEdit(field));
    }
  }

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
      releaseDateKeys?.();
      releaseDateKeys = null;
      editingField = null;
      dateInput = null;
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
 * Разбирает дату метаданных (unix-мс, ISO-строка или числовая строка мс) в
 * миллисекунды; `null` — пустое или нечитаемое значение.
 */
function dateValueMs(value: string | number | null): number | null {
  if (value === null || value === '') return null;
  const date =
    typeof value === 'number'
      ? new Date(value)
      : new Date(typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value);
  const ms = date.getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Formats an ISO timestamp / unix-ms as `yyyy-MM-dd hh:mm:ss` (local time,
 * second precision). The fixed shape keeps the metadata block visually
 * consistent with chronological columns and avoids locale-specific quirks
 * like Russian dots in dates.
 */
export function formatDateTime(value: string | number | null): string {
  const ms = dateValueMs(value);
  if (ms === null) return '—';
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Значение даты для `<input type="datetime-local">` (локальное время до
 * секунд, `YYYY-MM-DDTHH:mm:ss`); пустая строка — даты нет (волна 24б).
 */
export function toDatetimeLocalValue(value: string | number | null): string {
  const ms = dateValueMs(value);
  if (ms === null) return '';
  const date = new Date(ms);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

/**
 * Разбирает значение `datetime-local` (локальное время, секунды необязательны)
 * в unix-мс; `null` — пустое, нечитаемое или переполненное значение (31.02 и
 * т.п.). Обратная функция к {@link toDatetimeLocalValue} (волна 24б).
 */
export function fromDatetimeLocalValue(raw: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim());
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] === undefined ? 0 : Number(match[6]);
  const date = new Date(year, month - 1, day, hour, minute, second, 0);
  // Переполнение (31 февраля → 3 марта и т.п.) отвергаем: части должны совпасть.
  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute ||
    date.getSeconds() !== second
  ) {
    return null;
  }
  return date.getTime();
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
