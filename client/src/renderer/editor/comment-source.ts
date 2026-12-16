/**
 * Источник комментария для действий над date-чипом (0.16.1, элемент
 * интерфейса c85ca40d «Контекстное меню date-чипа»).
 *
 * Чип в ПРОСМОТРЕ не знает, какому комментарию он принадлежит: HTML собирает
 * единый рендерер, а id источника живёт в потребителе. Здесь — одна точка
 * регистрации этой связи: поле markdown (`editor/markdown-field.ts`)
 * регистрирует корень поля и геттер `getCommentId`, а меню чипа поднимается от
 * клика до `.md-field` и спрашивает id. Для ленты «Дневника» в режиме
 * просмотра роль источника играет карточка записи (`data-row-key`), её id
 * добывает сам меню.
 *
 * Модуль намеренно без зависимостей от поля/меню (только WeakMap): иначе
 * `markdown-field ↔ date-chip-menu` дал бы цикл импортов.
 */

/** Атрибут корня поля markdown — маркер «здесь живёт комментарий». */
export const COMMENT_FIELD_ATTR = 'data-etn-comment-field';

/**
 * Атрибут корня поля — у поля есть владелец вложений (`attachmentsOwner`):
 * вставляемые картинки/файлы привязываются к нему. Нужен палитре команд:
 * «Вставить картинку…» доступна только такому полю (ошибка eb49417c).
 */
export const COMMENT_FIELD_ATTACHMENTS_ATTR = 'data-etn-comment-attachments';

/** Источник комментария: текущий id (постоянного может ещё не быть — `null`). */
export interface CommentSource {
  /** id комментария в сети или `null`, если он ещё не создан. */
  getCommentId(): string | null;
  /**
   * У поля задан владелец вложений (команда «Вставить картинку…» применима).
   * Не задан — владельца нет.
   */
  hasAttachmentsOwner?: boolean;
  /**
   * Команды вставки мыслей применимы: у комментария есть владелец или список
   * мыслей-родителей (то же условие, что `commentThoughtInsertDisabled` у
   * пунктов меню; ошибка d90a5e64). Палитра спрашивает источник, а не
   * повторяет предикат. Метод — а не признак: цели-чипсы дневниковой записи
   * меняются на лету. `undefined` — источник о командах не знает.
   */
  canInsertThoughts?: () => boolean;
  /**
   * У типа мысли-владельца есть непустой шаблон комментария — команда
   * «Вставить текст шаблона из типа мысли» применима (ошибка d90a5e64).
   * `undefined` — источник о шаблоне не знает.
   */
  hasInsertTemplate?: () => boolean;
}

/** Реестр полей: корень поля → источник комментария (слабые ссылки на DOM). */
const fieldSources = new WeakMap<HTMLElement, CommentSource>();

/** Зарегистрировать поле markdown как источник комментария. */
export function registerCommentField(root: HTMLElement, source: CommentSource): void {
  root.setAttribute(COMMENT_FIELD_ATTR, '1');
  if (source.hasAttachmentsOwner === true) root.setAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR, '1');
  else root.removeAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR);
  fieldSources.set(root, source);
}

/** Источник комментария поля по корню поля или `null`. */
export function commentSourceForField(root: HTMLElement | null): CommentSource | null {
  if (root === null) return null;
  return fieldSources.get(root) ?? null;
}

/** Активный элемент внутри поля-комментария (правка или просмотр) либо `null`. */
function activeCommentField(): Element | null {
  const doc = (globalThis as { document?: Document }).document;
  const active = doc?.activeElement ?? null;
  if (active === null || typeof active.closest !== 'function') return null;
  return active.closest(`[${COMMENT_FIELD_ATTR}]`);
}

/**
 * Фокус внутри поля комментария в ЛЮБОМ режиме (просмотр и правка). Нужен
 * владельцу F2 (`editor.editCurrent`, задача 155b521c): жест принадлежит полю —
 * в просмотре `comment.edit` входит в правку, в правке поглощается. Без этого
 * контекст панели редактора, положенный выше по стеку (фокус всплывает от поля
 * к панели), забирал F2 себе и в просмотре, и в правке.
 */
export function isCommentFieldFocused(): boolean {
  return activeCommentField() !== null;
}

/**
 * Активен ли режим правки поля комментария (требование b8a8420f, задача
 * 155b521c). Предикат для записей реестра и панельной навигации: F6 и F2 в
 * правке комментария молчат. Признак — фокус внутри корня поля-комментария с
 * классом `md-field--editing`, а НЕ любой `.cm-content`: строка задачи и
 * вложенные редакторы трансклюзий не комментарии и панельную навигацию
 * сохраняют (требование 7cf92fd8).
 */
export function isCommentFieldEditing(): boolean {
  const field = activeCommentField();
  return field !== null && field.classList.contains('md-field--editing');
}
