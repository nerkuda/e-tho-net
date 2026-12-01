/**
 * Клавиатурные действия поля ввода из реестра (задача cd8aac0d, версия 0.17.1).
 *
 * «Невидимые» keydown-обработчики полей (заголовок и синонимы мысли, заголовок
 * публикации, строка задачи) переведены на диспетчер контекстов: сочетание
 * объявлено записью реестра (`lib/action-registry.ts`, `FIELD_ACTION_DEFS`),
 * контекст ссылается на действие через `keymap.binding` (требование f806ea75) и
 * не повторяет сочетание. Второй механизм приоритетов не вводится (ADR b420b08c):
 * контекст поля — обычный контекст стека диспетчера.
 *
 * Две формы жизни контекста: {@link bindFieldActionKeys} держит его, пока поле в
 * фокусе (заголовок/синонимы мысли, заголовок публикации), а
 * {@link holdFieldActionContext} — всё время жизни поля (строка задачи живёт
 * ровно столько, сколько открыта её правка).
 */

import {
  binding,
  defineKeyContext,
  pushKeyContext,
  type KeyCommandHandler,
} from '../lib/keymap.js';
import { registerFieldActions } from '../lib/action-registry.js';

// Записи нужны палитре и редактору сочетаний ещё до входа в поле (требование
// f806ea75): модуль привязок — общий вход всех полей с действиями, поэтому
// регистрируем реестр при его загрузке. Повторная регистрация идемпотентна.
registerFieldActions();

/** Действие поля: id записи реестра и обработчик. */
export interface FieldKeyAction {
  /** Идентификатор действия (`thought.title.save`) — он же ключ переопределения. */
  actionId: string;
  /** Обработчик: `true` — событие обработано, поиск по контекстам продолжается при `false`. */
  run: KeyCommandHandler;
}

/** Объявляет контекст `contextId` привязками {@link FieldKeyAction}. */
function defineFieldContext(contextId: string, actions: readonly FieldKeyAction[]): void {
  defineKeyContext({
    id: contextId,
    bindings: actions.map((action) => binding(action.actionId, action.run)),
  });
}

/**
 * Держит контекст `contextId` активным до вызова возвращённой функции. Нужен
 * полю, которое живёт ровно столько, сколько длится его правка (строка задачи):
 * фокус внутри поля переезжает между его частями, а контекст при этом не должен
 * мигать.
 */
export function holdFieldActionContext(
  contextId: string,
  actions: readonly FieldKeyAction[],
): () => void {
  defineFieldContext(contextId, actions);
  return pushKeyContext(contextId);
}

/**
 * Держит контекст `contextId`, пока фокус находится ВНУТРИ корня `root`:
 * `focusin` кладёт контекст, `focusout` за пределы корня — снимает. Нужен
 * поверхностям-контейнерам (панель редактора, канвас мини-графа, markdown-поле),
 * где фокус переезжает между внутренними элементами и контекст не должен
 * мигать: уход каретки за пределы возвращает сочетания слоям ниже
 * (требование 552da9eb, задача 8572ef40).
 */
export function bindFocusKeyContext(
  contextId: string,
  root: Element,
  actions: readonly FieldKeyAction[],
): () => void {
  defineFieldContext(contextId, actions);
  let release: (() => void) | null = null;
  const enter = (): void => {
    if (release !== null) return;
    release = pushKeyContext(contextId);
  };
  const drop = (): void => {
    release?.();
    release = null;
  };
  const leave = (event: FocusEvent): void => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && root.contains(next)) return;
    drop();
  };
  // `focusin`/`focusout` типизированы на `HTMLElement`, а корнем бывает и
  // SVG-канвас мини-графа: слушатели — обычные EventListener, поведение то же.
  root.addEventListener('focusin', enter as EventListener);
  root.addEventListener('focusout', leave as EventListener);
  return () => {
    root.removeEventListener('focusin', enter as EventListener);
    root.removeEventListener('focusout', leave as EventListener);
    drop();
  };
}

/**
 * Активирует контекст `contextId` на время фокуса поля и снимает по уходу
 * фокуса. Возвращает снятие (снимает слушатели и контекст, если он активен).
 */
export function bindFieldActionKeys(
  contextId: string,
  field: HTMLElement,
  actions: readonly FieldKeyAction[],
): () => void {
  let release: (() => void) | null = null;
  const enter = (): void => {
    if (release !== null) return;
    defineFieldContext(contextId, actions);
    release = pushKeyContext(contextId);
  };
  const leave = (): void => {
    release?.();
    release = null;
  };
  field.addEventListener('focus', enter);
  field.addEventListener('blur', leave);
  return () => {
    field.removeEventListener('focus', enter);
    field.removeEventListener('blur', leave);
    leave();
  };
}
