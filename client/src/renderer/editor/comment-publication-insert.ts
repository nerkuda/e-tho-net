/**
 * Команда «Вставить ссылку на публикацию…» поля комментария (ошибка d90a5e64).
 *
 * До этой работы пункт контекстного меню жил замыканием прямо в
 * `markdown-field.ts` и записи реестра не имел, поэтому палитра команд
 * (`Ctrl+F1`) его не видела — при том что элемент интерфейса «Контекстное меню
 * поля комментария» (`0562e0e3`) требует: каждый пункт меню соответствует
 * записи реестра области `comment-field`. Здесь — тело команды, порт «диалог +
 * заголовок публикации» (тестовый шов по образцу `setCommentThoughtInsertPort`)
 * и пункт меню с `actionId`.
 *
 * Конструкция ссылки — прежняя (`[[#pub:<id>|<title>]]`), вставка — в позицию
 * каретки того же редактора поля; поведение ошибок прежнее — молчаливое.
 */

import { requireNetworkId } from '../lib/network-id.js';
import { etn } from '../lib/etn.js';
import { t } from '../lib/i18n.js';
import { pickEntitiesModal } from '../lib/entity-picker.js';
import { menuAction, type MenuItem } from '../lib/menu.js';
import {
  registerCommentCommand,
  runCommentCommand,
  type CommentCommandContext,
  type CommentCommandHost,
} from './comment-commands.js';

/** Идентификатор команды «Вставить ссылку на публикацию…». */
export const INSERT_PUBLICATION_COMMAND = 'comment.insertPublication';

/* ------------------------------------------------------------------ *
 * Порт вставки (тестовый шов).
 * ------------------------------------------------------------------ */

/**
 * Диалог выбора публикации и её заголовок. Разделено по шагам сценария, чтобы
 * юнит-тест проверял вставку/отмену без GUI и сети.
 */
export interface CommentPublicationInsertPort {
  /** Открывает одиночный пикер публикаций; `null` — отменено. */
  pick(networkId: string): Promise<string | null>;
  /** Заголовок публикации по id — для подписи ссылки. */
  publicationTitle(networkId: string, id: string): Promise<string>;
}

const defaultPublicationInsertPort: CommentPublicationInsertPort = {
  pick: async (networkId) => {
    const ids = await pickEntitiesModal({
      networkId,
      kind: 'publications',
      title: t('publications.field.pickerTitle'),
      single: true,
    });
    return ids?.[0] ?? null;
  },
  publicationTitle: async (networkId, id) => {
    const publication = await etn.publications.get(networkId, id);
    return publication.title;
  },
};

let insertPort: CommentPublicationInsertPort = defaultPublicationInsertPort;

/** Подменяет шов команды вставки публикации; `null` — вернуть боевой путь. */
export function setCommentPublicationInsertPort(
  port: CommentPublicationInsertPort | null,
): void {
  insertPort = port ?? defaultPublicationInsertPort;
}

/* ------------------------------------------------------------------ *
 * Тело команды.
 * ------------------------------------------------------------------ */

/** Ссылка на публикацию: `[[#pub:<id>|<заголовок>]]`. */
export function publicationLinkRef(id: string, title: string): string {
  return `[[#pub:${id}|${title}]]`;
}

/**
 * Открывает диалог и вставляет ссылку на публикацию в позицию каретки.
 * Экспорт — тело команды и тестовый шов (await-проверка без DOM-диалога).
 * Ошибки диалога/сети прежнее поведение меню — молча пропускает выбор.
 */
export async function runCommentPublicationInsert(ctx: CommentCommandContext): Promise<void> {
  // Цель вставки фиксируем СИНХРОННО, до первого `await`: меню/тулбар не крадут
  // фокус (`guardMenuFocus`), поэтому если каретка во ВЛОЖЕННОМ редакторе блока
  // трансклюзии — ссылка идёт в его документ, а не в конец внешнего поля
  // (ошибка f37ae845, как у команд вставки мысли). Диалог выбора публикации
  // ниже фокус уже уведёт.
  const insertTarget = ctx.getActiveInsertEditor?.() ?? null;
  try {
    const networkId = requireNetworkId();
    const id = await insertPort.pick(networkId);
    if (id === null) return; // отмена — ничего не меняется
    const title = await insertPort.publicationTitle(networkId, id);
    const ref = publicationLinkRef(id, title);
    if (insertTarget !== null) insertTarget.insert(ref);
    else ctx.editor.insertAtCaret(ref);
  } catch {
    // Прежний пункт меню глушил ошибки выбора/загрузки публикации
    // (`.catch(() => undefined)` в `markdown-field.ts`): поведение не меняем.
  }
}

/**
 * Пункт контекстного меню «Вставить ссылку на публикацию…». Пункт обязан нести
 * `actionId` (ошибка d90a5e64): по нему общий словарь меню рисует колонку
 * действующего сочетания, а исполнение идёт зарегистрированной командой.
 * Вынесено из сборки extras, чтобы контракт пункта проверялся юнит-тестом.
 */
export function insertPublicationMenuItem(host: CommentCommandHost): MenuItem {
  return menuAction(
    t('comment.cmd.insertPublication'),
    () => {
      runCommentCommand(INSERT_PUBLICATION_COMMAND, host);
    },
    { actionId: INSERT_PUBLICATION_COMMAND },
  );
}

/** Регистрирует тело команды (идемпотентно). */
export function installCommentPublicationInsertCommand(): void {
  registerCommentCommand(INSERT_PUBLICATION_COMMAND, {
    run: (ctx) => {
      void runCommentPublicationInsert(ctx);
      return true;
    },
  });
}

// Самоустановка при загрузке модуля: команда доступна полю без явного вызова
// (модуль подключается из `markdown-field.ts`).
installCommentPublicationInsertCommand();
