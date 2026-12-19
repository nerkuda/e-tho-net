/**
 * Действия над выделением в ПРОСМОТРЕ комментария (0.17.2, задача `c410ab3c`):
 * «Создать мысль из раздела», «Создать мысль из выделенного», «Разделить
 * выделение на мысли», «Копировать», «Копировать как текст» без входа в
 * правку. Три команды создания — паритет с меню правки над выделением
 * (расширение круга 2, замечание заказчика 2026-12-10).
 *
 * Модуль — «снимок выделения просмотра» как редактор команд: тело команды
 * правки (`comment-thought-create.ts`, `comment-format.ts`) не дублируется, а
 * исполняется через обычный `runCommentCommand` с хостом, у которого
 * `getEditor()` отдаёт {@link ViewSelectionEditor}. Снимок фиксируется в момент
 * открытия меню: диалог создания уводит фокус и сбрасывает DOM-выделение, а
 * команды перепрокладывают позиции по «актуальному» снимку (ошибка `da5e74b0`)
 * — поэтому снимок обязан быть стабильным, пока документ не изменился.
 *
 * Запись изменённого текста — порт владельца {@link ViewCommentActionOptions.writeBodyMd}
 * (штатная механика комментария: версия, черновики, сигналы), а перерисовку
 * просмотра делает поле по {@link ViewCommentActionOptions.onSaved} — внутренности
 * поля не трогаются. Документ изменился, пока шёл диалог/запись, — запись НЕ
 * выполняется (`onStale`): чужая правка не затирается.
 *
 * Модуль не собирает меню (это `buildCommentViewMenuItems` в
 * `comment-commands.ts`) и не слушает клавиатуру (ADR `b420b08c`).
 */

import type { CommentCommandHost, CommentOwnerRef } from './comment-commands.js';
import type { MdEditor, MdEditorChange, MdEditorEdit, MdEditorSnapshot } from './md-editor.js';

/** Результат записи тела комментария из просмотра. */
export interface ViewBodySaveResult {
  /** Сохранённый `body_md` (сервер мог нормализовать). */
  body_md: string;
  /** Готовый HTML нового тела для перерисовки просмотра. */
  body_html: string;
}

/** Зависимости хоста команд просмотра. */
export interface ViewCommentActionOptions {
  /** Корень поля — `dom` псевдоредактора и адрес меню. */
  root: HTMLElement;
  /** Зафиксированный снимок: текст поля и диапазон исходника `[from, to)`. */
  snapshot: MdEditorSnapshot;
  /** Текущий текст поля — защита от подмены документа во время диалога. */
  currentText(): string;
  /** Владелец комментария (родитель новых мыслей). */
  getCommentOwner(): CommentOwnerRef | null;
  /** Мысли-владельцы комментария (дневниковая запись — её чипсы). */
  getCommentParents(): readonly string[] | null;
  /** Привязка созданной мысли к контейнеру поля (дневниковая запись). */
  attachCreatedThought?(thoughtId: string): void | Promise<void>;
  /** Запись `body_md` владельцем комментария. */
  writeBodyMd(md: string): Promise<ViewBodySaveResult>;
  /** Новое тело записано — поле перерисовывает просмотр. */
  onSaved(result: ViewBodySaveResult): void;
  /** Ошибка записи (версия/сеть/валидация) — поле показывает тост. */
  onError(error: unknown): void;
  /** Документ изменился, пока готовилась запись, — правка отменена. */
  onStale(): void;
  /** Ошибка буфера обмена (её показывает поле). */
  onClipboardError?(error: unknown): void;
  /** Координата позиции исходника — анкер поповера дедупа. */
  pointAt?(position: number): { x: number; y: number } | null;
}

/**
 * Применяет правки к тексту (чистая функция; порядок/пересечения нормализуются
 * так же, как у CodeMirror: правки идут слева направо, `to` не меньше `from`).
 */
export function applyViewChanges(
  text: string,
  changes: readonly MdEditorChange[],
): string {
  const sorted = [...changes].sort(
    (a, b) => a.from - b.from || (a.to ?? a.from) - (b.to ?? b.from),
  );
  let out = '';
  let pos = 0;
  for (const change of sorted) {
    const from = Math.max(pos, Math.min(change.from, text.length));
    const to = Math.max(from, Math.min(change.to ?? from, text.length));
    out += text.slice(pos, from);
    out += change.insert ?? '';
    pos = to;
  }
  return out + text.slice(pos);
}

/** Псевдоредактор просмотра: реализует контракт `MdEditor`, пишет только текст. */
function viewSelectionEditor(
  options: ViewCommentActionOptions,
): MdEditor {
  const noop = (): void => undefined;
  const applyEdit = (edit: MdEditorEdit): void => {
    const changes: readonly MdEditorChange[] = Array.isArray(edit.changes)
      ? (edit.changes as readonly MdEditorChange[])
      : [edit.changes as MdEditorChange];
    const next = applyViewChanges(options.snapshot.text, changes);
    if (next === options.snapshot.text) return;
    // Документ подменился (realtime-правка), пока шёл диалог/подготовка:
    // запись отменяется, чужая редакция не затирается.
    if (options.currentText() !== options.snapshot.text) {
      options.onStale();
      return;
    }
    void options.writeBodyMd(next).then(
      (result) => options.onSaved(result),
      (error) => options.onError(error),
    );
  };
  return {
    dom: options.root,
    getValue: () => options.snapshot.text,
    setValue: noop,
    insertAtCaret: noop,
    setCaret: noop,
    setSelection: noop,
    enterBlockAt: noop,
    focus: noop,
    focusToEnd: noop,
    blur: noop,
    destroy: noop,
    snapshot: () => options.snapshot,
    applyEdit,
    ...(options.pointAt === undefined ? {} : { pointAt: options.pointAt }),
    subscribe: () => () => undefined,
    setSearchHighlight: noop,
    selectMatch: noop,
    toggleCollapseAtCaret: () => false,
  };
}

/**
 * Хост команд поля для действий ПРОСМОТРА: тот же `runCommentCommand`, что у
 * правки, но редактор — {@link viewSelectionEditor}. Ошибки буфера отдаются
 * полю (`onClipboardError`), создание мысли использует штатные порты
 * (`CommentThoughtCreatePort`).
 */
export function createViewCommentCommandHost(
  options: ViewCommentActionOptions,
): CommentCommandHost {
  const editor = viewSelectionEditor(options);
  return {
    getEditor: () => editor,
    root: options.root,
    getCommentOwner: () => options.getCommentOwner(),
    getCommentParents: () => options.getCommentParents(),
    attachCreatedThought: (thoughtId) => options.attachCreatedThought?.(thoughtId),
    onError: (error) => (options.onClipboardError ?? options.onError)(error),
  };
}
