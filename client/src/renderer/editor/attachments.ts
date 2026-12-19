/**
 * Editor tab «Вложения (N)» (H10 → L7, 08-ui-spec.md §6.5; 09-scenarios.md D3).
 *
 * Two areas separated by a splitter:
 *  - the list (at most five visible rows, vertical scroll beyond that) with the
 *    drag-and-drop zone and the «Добавить вложение» button. Click selects an
 *    attachment for viewing; double-click opens it in the OS default app;
 *    right-click opens the context menu (L1, minus «Показать» — superseded by
 *    the inline viewer).
 *  - the inline viewer below: images render scaled to the area width;
 *    text/markdown files behave like the permanent comment (HTML view,
 *    double-click edits, blur saves through `PUT …/attachments/{id}/content`);
 *    everything else shows an «Открыть в приложении по умолчанию» button.
 *
 * The tab content is built only when the tab is active; the `(N)` badge in the
 * tab title is refreshed after every change.
 */

import { EtnError } from '@etn/shared';
import type {
  Attachment,
  AttachmentCreateInput,
  AttachmentOwnerType,
  Thought,
  ThoughtUpdateInput,
} from '@etn/shared';
import { t } from '../lib/i18n.js';

import {
  commitEntity,
  invalidateQueries,
  onQueryInvalidated,
  queryKeys,
  registerQuery,
} from '../lib/live/index.js';
import { closeDialog, confirmDialog, showDialog } from '../lib/dialog.js';
import { div, el, errText, isConnectionLostError, isHttpUrl, span } from '../lib/dom.js';
import { fileDialogLabels, openResultFailure } from '../lib/main-failure.js';
import { radioRow } from '../lib/ui/choice-row.js';
import { fieldInput, fieldRow } from '../lib/ui/field.js';
import { filePathField } from '../lib/ui/file-path-field.js';
import { errorLine as panelErrorLine, footerErrorLine, operationError } from '../lib/ui/messages.js';
import { etn } from '../lib/etn.js';
import { ICON_MAX_BYTES, dataUrlBytes, makeIconPreview } from '../lib/image-preview.js';
import { menuAction, showMenuAt, type MenuItem } from '../lib/menu.js';
import { notice } from '../lib/notice.js';
import { binding, defineKeyContext, pushKeyContext } from '../lib/keymap.js';
import { requireNetworkId } from '../app.js';
import { onReconnected } from '../state.js';
import { firstPickedThoughtId, pickThoughtsDialog, pickedThoughtIds } from '../canvas/add-dialog.js';
import { etnimgUrl, createMarkdownField, guessMimeFromName } from './markdown-field.js';
import {
  refreshTabCount,
  reflectThoughtUpdate,
  registerTabContent,
  registerTabCount,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import { rowSplitter } from './splitter.js';
import { badge } from '../lib/ui/badge.js';
import { iconButton, uiButton } from '../lib/ui/button.js';
import { svgIcon } from '../lib/ui/icon.js';
import { createListNav } from '../lib/ui/list.js';
import { bindSearchNav } from '../lib/ui/search-nav.js';

/** Registers the attachments tab content and its badge counter (L7). */
export function registerAttachmentsTab(): void {
  registerTabContent('attachments', buildAttachmentsTab);
  registerTabCount('attachments', async (ctx) => {
    try {
      const items = await etn.attachments.list(
        requireNetworkId(),
        ctx.ownerType,
        ctx.ownerId,
      );
      // Записи вложений — в нормализованный кэш слоя: по ним роутер разрешает
      // владельца для событий `attachment.updated/deleted`, несущих только id.
      for (const item of items) commitEntity('attachment', item.id, item);
      registerQuery(queryKeys.attachments(ctx.ownerType, ctx.ownerId), null);
      return items.length;
    } catch {
      return undefined;
    }
  });
}

/** True for image files (server-stored or client-local). */
function isImageFile(a: Attachment): boolean {
  return a.kind === 'file' && (a.mime_type ?? '').startsWith('image/');
}

/**
 * Иконка, готовую к назначению иконкой мысли, извлекаемую из url-вложения:
 * favicon, который сервер положил в `attachment.icon` как `data:`-URL
 * (best-effort при создании ссылки, см. 03-server-api.md §11). Тот же источник
 * использует drag-and-drop интернет-ссылки в зону карты (canvas/add-dialog.ts).
 * `null` — вложение не url или favicon не извлечён; не-image `data:` отсекаем,
 * чтобы битую строку не отправили в `icon`.
 */
export function urlAttachmentIcon(a: Attachment): string | null {
  if (a.kind !== 'url') return null;
  const icon = a.icon;
  return icon !== null && icon.startsWith('data:') ? icon : null;
}

/**
 * Виден ли пункт «Назначить иконкой мысли» для вложения: либо файл-картинка
 * (иконку читает `assignAsThoughtIcon` из самого файла), либо url-ссылка с
 * извлечённой иконкой. У file-вложений и ссылок без иконки пункта нет.
 */
export function canAssignAsThoughtIcon(a: Attachment): boolean {
  return isImageFile(a) || urlAttachmentIcon(a) !== null;
}

/**
 * Ставит мысли иконку-картинку из готового `data:`-URL и разносит результат по
 * всем видам (карта, карточка, закреплённые/история) через
 * `reflectThoughtUpdate`. Общий путь для favicon url-вложения (источник как у
 * drag-and-drop) и вложения-картинки после подготовки data URL.
 */
export async function assignDataIconToThought(
  networkId: string,
  thought: Thought,
  icon: string,
  iconAttachmentId: string | null,
): Promise<Thought> {
  const patch: ThoughtUpdateInput = { icon, icon_kind: 'image' };
  if (iconAttachmentId !== null) patch.icon_attachment_id = iconAttachmentId;
  const updated = await etn.thoughts.update(networkId, thought.id, patch, thought.version);
  reflectThoughtUpdate(updated, patch as Record<string, unknown>);
  return updated;
}

/**
 * Тело `POST …/{id}/attachments` при переиспользовании найденного вложения
 * («Найти существующее», ошибка 1b4cc172). Необязательные поля со значением
 * `null` НЕ отправляются: у URL-вложения `file_size === null`, а контракт
 * `RestAttachmentCreate` (`server/src/contracts.ts`) принимает `file_size`
 * только целым числом — `null` давал 422 «значение должно быть числом.».
 * Остальные nullable-поля (`url`, `file_path`, `mime_type`, `title`,
 * `description`) контракт допускает явно, поэтому передаются как есть.
 */
export function reuseAttachmentInput(a: Attachment): AttachmentCreateInput {
  return {
    kind: a.kind,
    url: a.kind === 'url' ? a.url : null,
    file_path: a.kind === 'file' ? a.file_path : null,
    ...(a.file_size !== null ? { file_size: a.file_size } : {}),
    mime_type: a.mime_type,
    title: a.title,
    description: a.description,
  };
}

/**
 * Индекс русской формы по числу (mod 10 / mod 100): 0 — «1», 1 — «2–4»,
 * 2 — прочие. Общая арифметика подписи владельцев и итога копирования.
 */
function pluralForm(n: number): 0 | 1 | 2 {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return 0;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return 1;
  return 2;
}

/** Ключи словаря для подписи числа владельцев (единственное / 2–4 / 5+). */
const OWNER_COUNT_KEYS = [
  'attachments.owners.one',
  'attachments.owners.few',
  'attachments.owners.many',
] as const;

/** Ключи словаря для итога «Скопировано в N мыслей» (1 / 2–4 / 5+). */
const COPY_ADDED_KEYS = [
  'attachments.copy.one',
  'attachments.copy.few',
  'attachments.copy.many',
] as const;

/** Подпись числа владельцев вложения в строке списка («3 владельца»). */
function ownersCountLabel(count: number): string {
  return t(OWNER_COUNT_KEYS[pluralForm(count)], count);
}

/** Заголовок строки вложения: заголовок, иначе url/путь, иначе прочерк. */
function attachmentTitle(a: Attachment): string {
  return a.title ?? a.url ?? a.file_path ?? '—';
}

/** Подпись строки вложения: url для ссылок, путь и размер для файлов. */
function attachmentMeta(a: Attachment): string {
  return a.kind === 'url'
    ? (a.url ?? '')
    : `${a.file_path ?? ''}${a.file_size !== null ? t('attachments.b', a.file_size) : ''}`;
}

/**
 * true — сервер запретил снятие владения (409 `ATTACHMENT_OWNER_IS_ICON`):
 * объект сам держит вложение как свою иконку/обложку (требование 6b524569).
 * На проводе код ошибки — `VALIDATION_ERROR` со `details.status = 409`, а
 * именованный код лежит в `details.code` (см. server/http/errors.ts).
 */
export function isIconOwnerBlock(err: unknown): boolean {
  return (
    err instanceof EtnError &&
    typeof err.details === 'object' &&
    err.details !== null &&
    (err.details as { code?: unknown }).code === 'ATTACHMENT_OWNER_IS_ICON'
  );
}

/** True for URL attachments pointing at common image formats. */
function isImageUrl(url: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|bmp|avif)(\?.*)?$/i.test(url);
}

/**
 * Сервер не хранит файл вложения: `file_path` лежит вне каталога вложений сети,
 * а разрешение внешних путей на сервере выключено. Контракт отказа одинаков
 * для чтения и записи содержимого: `404 NOT_FOUND` с
 * `details: { field: 'file_path', reason: 'not_server_stored' }` (ошибка
 * 079163d8). Признак — машиночитаемая причина, а не серверный текст: тот
 * адресован API, и общий текст кода (`объект не найден — возможно, его
 * удалили`) здесь неверен.
 */
export function isAttachmentExternalPathNotStored(err: unknown): boolean {
  return (
    err instanceof EtnError &&
    err.code === 'NOT_FOUND' &&
    typeof err.details === 'object' &&
    err.details !== null &&
    (err.details as { reason?: unknown }).reason === 'not_server_stored'
  );
}

/** True for text/markdown files editable through the content API (L7). */
function isViewableText(a: Attachment): boolean {
  if (a.kind !== 'file') return false;
  if ((a.mime_type ?? '').startsWith('text/')) return true;
  return /\.(txt|md|markdown)$/i.test(a.file_path ?? '');
}

/** True for markdown files (server-rendered html in the viewer). */
function isMarkdownFile(a: Attachment): boolean {
  const mime = (a.mime_type ?? '').toLowerCase();
  if (mime === 'text/markdown' || mime === 'text/md') return true;
  return /\.(md|markdown)$/i.test(a.file_path ?? '');
}

/** Reads a Blob into a `data:` URL (FileReader — no Buffer in the renderer). */
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(reader.error ?? new Error('read failed')));
    reader.readAsDataURL(blob);
  });
}

/** Encodes UTF-8 text as base64 without Node's Buffer (renderer-side). */
function utf8ToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Attachment upload limit — mirrors the server's `ATTACHMENT_FILE_MAX_BYTES`. */
const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;

/**
 * Uploads a local file's content as a server-stored attachment
 * (`POST …/attachments/file`, §11). `kind='file'` through the plain
 * `POST …/attachments` only registers the path — no server copy, no
 * `mime_type`, hence no preview; uploads land in `networks/<nid>/attachments/`
 * next to `data.db` like clipboard pastes do.
 */
async function uploadLocalFile(
  networkId: string,
  ownerType: AttachmentOwnerType,
  ownerId: string,
  filePath: string,
  title: string | null,
  description: string | null,
): Promise<void> {
  let blob: Blob;
  try {
    const res = await fetch(etnimgUrl(filePath));
    if (!res.ok) throw new Error(res.status === 404 ? 'not found' : `HTTP ${res.status}`);
    blob = await res.blob();
  } catch {
    throw new Error(t('attachments.fileNotFoundUnavailablePath', filePath));
  }
  if (blob.size > ATTACHMENT_MAX_BYTES) {
    throw new Error(t('attachments.fileGreaterMbLimitAttachments', ATTACHMENT_MAX_BYTES / (1024 * 1024)));
  }
  // The etnimg protocol maps only common extensions; fall back to a guess so
  // the server keeps the right file extension when storing the copy.
  const mime =
    blob.type !== '' && blob.type !== 'application/octet-stream'
      ? blob.type
      : (guessMimeFromName(filePath) ?? 'application/octet-stream');
  const dataUrl = await blobToDataUrl(blob);
  const attachment = await etn.attachments.uploadFile(networkId, ownerType, ownerId, {
    title,
    mime_type: mime,
    data_base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
  });
  // The upload endpoint has no description field — patch it separately.
  if (description !== null) {
    await etn.attachments.update(networkId, attachment.id, { description });
  }
}

/** Minimal HTML escaping for wrapping plain text into a view block. */
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Параметры построения панели вложений для любого вида владельца. */
export interface AttachmentsPaneOptions {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  /** Мысль-владелец (пункт «Назначить иконкой мысли»); у публикации — null. */
  thought?: Thought | null;
  /** Дополнительные пункты контекстного меню (напр. «Сделать обложкой публикации»). */
  extraMenuItems?: (attachment: Attachment) => MenuItem[];
  /** Уведомление о смене числа вложений (бейдж вкладки панели мысли). */
  onCountChange?: () => void;
  /**
   * Жизненный цикл панели: вкладка панели мысли — от редактора, панель
   * публикации — от самой карточки (она снимает накопленные dispose при
   * закрытии/пересборке, замечание верификатора круга 2).
   */
  lifecycle?: TabPaneLifecycle;
}

/** Вкладка «Вложения» панели мысли: общая панель над владельцем-мыслью/связью. */
function buildAttachmentsTab(ctx: EditorContext, lifecycle: TabPaneLifecycle): HTMLElement {
  return buildAttachmentsPane({
    ownerType: ctx.ownerType,
    ownerId: ctx.ownerId,
    thought: ctx.thought,
    onCountChange: () => refreshTabCount('attachments'),
    lifecycle,
  });
}

/**
 * Открыватель диалога «Добавить вложение» СОБРАННОЙ панели «Вложения» (ошибка
 * c0e28ac8): регистрируется панелью вкладки редактора на сборке и снимается на
 * её dispose. Нужен программному входу команды `thought.addAttachment`, когда
 * вкладка уже собрана/показана, — диалог тот же (`openAddDialog` панели), без
 * повторной сборки и без второго экземпляра формы. У публикации панель тоже
 * получает lifecycle (от карточки), но программный вход ведёт только
 * мысль/связь, поэтому открыватель публикации никем не вызывается.
 */
let addDialogOpener: {
  ownerType: AttachmentOwnerType;
  ownerId: string;
  open: () => void;
} | null = null;

/** Регистрирует (`open` задан) или снимает открыватель панели этого владельца. */
function setAddDialogOpener(
  ownerType: AttachmentOwnerType,
  ownerId: string,
  open: (() => void) | null,
): void {
  if (open === null) {
    // Снимает только СВОЙ открыватель: панель прежней сборки не должна гасить
    // открыватель уже собранной новой (dispose старой идёт до её сборки).
    if (addDialogOpener?.ownerType === ownerType && addDialogOpener.ownerId === ownerId) {
      addDialogOpener = null;
    }
    return;
  }
  addDialogOpener = { ownerType, ownerId, open };
}

/**
 * Открыть диалог добавления вложения у ПОКАЗАННОЙ панели «Вложения» этого
 * владельца (ошибка c0e28ac8). `false` — панель не собрана (или собрана для
 * другого владельца): отложенный запрос остаётся ждать показа вкладки.
 */
export function openAttachmentsAddDialog(
  ownerType: AttachmentOwnerType,
  ownerId: string,
): boolean {
  const opener = addDialogOpener;
  if (opener === null || opener.ownerType !== ownerType || opener.ownerId !== ownerId) {
    return false;
  }
  opener.open();
  return true;
}

/**
 * Строит панель «Вложения» для ЛЮБОГО вида владельца (мысль / связь /
 * публикация, 0.11.1, задача b02ef1cf): общий список, drag&drop, диалог
 * добавления и встроенный просмотрщик. Мысле-специфичные пункты меню
 * («Назначить иконкой мысли») показываются только для владельца-мысли;
 * дополнительные пункты даёт вызывающий (`extraMenuItems`).
 */
export function buildAttachmentsPane(opts: AttachmentsPaneOptions): HTMLElement {
  const ownerType = opts.ownerType;
  const ownerId = opts.ownerId;
  const thought = opts.thought ?? null;
  const extraMenuItems = opts.extraMenuItems;
  const onCountChange = opts.onCountChange;
  const lifecycle = opts.lifecycle;
  const networkId = requireNetworkId();
  const root = div('attachments-tab');
  // Программный вход «Добавить вложение» (ошибка c0e28ac8): панель вкладки
  // редактора отдаёт каркасу свой открыватель — диалог тот же, что у кнопки
  // «Добавить вложение» (общий `openAddDialog` ниже). Регистрация до объявления
  // функции работает через подъём объявления.
  if (lifecycle !== undefined) setAddDialogOpener(ownerType, ownerId, openAddDialog);
  /**
   * Гаснет ключ списка вложений владельца (кэш-путь слоя, G4): подписчики —
   * эта панель и бейдж вкладки — перечитывают набор. Своего realtime-эха у
   * локальной правки нет, поэтому инвалидация — единственный сигнал.
   */
  const refreshAttachments = (): void => {
    invalidateQueries(queryKeys.attachments(ownerType, ownerId));
  };

  const top = div('attachments-top');
  const drop = div('attachments-drop');
  drop.textContent = t('attachments.peretaschiteFilesLinkRefSyuda');
  const list = div('attachments-list');
  const actions = div('attachments-actions');
  actions.append(uiButton({
    label: t('contextMenu.addAttachment'),
    role: 'secondary',
    size: 's',
    onClick: () => openAddDialog(),
  }));
  top.append(drop, list, actions);

  const bottom = div('attachment-viewer-area');
  // Resizes the list only; the drop zone and the button stay fixed. The drag
  // is remembered as the list's exact fixed height (ee745368, 4cc6248c) — it
  // never depends on the current row count.
  root.append(
    top,
    rowSplitter(() => list, { min: 48, persistKey: 'attachments' }),
    bottom,
  );

  let selectedId: string | null = null;
  /** Row elements of the current list, by attachment id. */
  const rowById = new Map<string, HTMLElement>();
  /** Текущий набор вложений — для общего ядра навигации (строки в rowById). */
  let attachments: Attachment[] = [];
  // Список — одна остановка Tab (стандарт 6136196f, задача 9ccc567b): roving
  // по строкам вложений, DOM-фокус следует за кареткой, кнопки строки выведены
  // из Tab-обхода фасадом; Enter на строке — выбор вложения, Shift+F10 — меню.
  const listNav = createListNav<Attachment>(list, {
    entries: () => attachments,
    tokenOf: (attachment) => attachment.id,
    elementOf: (attachment) => rowById.get(attachment.id) ?? null,
    targetOf: (attachment) => rowById.get(attachment.id) ?? null,
    applyHighlight: (attachment) => {
      const currentId = attachment?.id ?? attachments[0]?.id ?? null;
      for (const [id, row] of rowById) row.classList.toggle('is-current', id === currentId);
    },
    onActivate: (attachment) => selectAttachment(attachment),
    // Shift+F10/клавиша ContextMenu на текущей строке (требование 07ab244c):
    // тот же состав пунктов, что у правого клика, меню встаёт у строки.
    onMenu: (attachment) => {
      const row = rowById.get(attachment.id);
      if (row === undefined) return false;
      const rect = row.getBoundingClientRect();
      showAttachmentMenu(attachment, { clientX: rect.left, clientY: rect.bottom });
      return true;
    },
    onClick: (target) => {
      const row = target.closest?.('.attachment-item') as HTMLElement | null;
      const attachment = attachments.find((candidate) => rowById.get(candidate.id) === row);
      if (attachment !== undefined) listNav.setCurrent(attachment);
    },
  });
  /** Старт inline-переименования строки, по id вложения (пункт меню «Переименовать»). */
  const renameById = new Map<string, () => void>();
  /** Счётчик правок заголовка: уникальный id контекста клавиатуры. */
  let renameSeq = 0;
  /** Снятие контекста клавиатуры активной правки (null — правки нет). */
  let releaseRenameContext: (() => void) | null = null;

  showViewerHint(t('attachments.viewer.hint'));
  void reload();

  // Набор вложений владельца живёт под ключом слоя `attachments:@owner`:
  // роутер гасит его на чужие события `attachment.*`, производители (вставка в
  // markdown, правки на вкладке) — через `invalidateQueries`. Оба источника
  // сходятся сюда: пока вкладка подключена — перечитываем список на месте,
  // отключённую (скрытую) отпускает редактор (`editor.ts`).
  registerQuery(queryKeys.attachments(ownerType, ownerId), null);
  const layerUnsub = onQueryInvalidated((prefix) => {
    if (!root.isConnected) {
      layerUnsub();
      return;
    }
    if (prefix === queryKeys.attachmentsAll() || prefix === queryKeys.attachments(ownerType, ownerId)) {
      void reload();
    }
  });

  // --- drag & drop ----------------------------------------------------------
  drop.addEventListener('dragover', (event) => {
    event.preventDefault();
    drop.classList.add('dragover');
  });
  drop.addEventListener('dragleave', () => drop.classList.remove('dragover'));
  drop.addEventListener('drop', (event) => {
    event.preventDefault();
    drop.classList.remove('dragover');
    void handleDrop(event);
  });

  /** Handles a drop of files and/or URLs. */
  async function handleDrop(event: DragEvent): Promise<void> {
    const dt = event.dataTransfer;
    // uri-list lines may carry "#" comments; keep only real entries.
    const urls = (dt?.getData('text/uri-list') ?? '')
      .split(/[\r\n]+/)
      .map((s) => s.trim())
      .filter((s) => s !== '' && !s.startsWith('#'));
    // Fallback: some sources drop only text/plain (e.g. a bare URL string).
    if (urls.length === 0) {
      const plain = dt?.getData('text/plain')?.trim() ?? '';
      if (plain !== '' && isHttpUrl(plain)) urls.push(plain);
    }
    const files = dt?.files;
    let added = 0;
    for (const url of urls) {
      if (!isHttpUrl(url)) continue;
      try {
        await etn.attachments.add(networkId, ownerType, ownerId, { kind: 'url', url });
        added++;
      } catch {
        notice(t('attachments.notSucceededAddAttachment'), 'error');
      }
    }
    if (files !== undefined && files.length > 0) {
      for (const file of Array.from(files)) {
        // Electron exposes the OS path on dropped File objects (Electron ≤31).
        const path = (file as File & { path?: string }).path ?? file.name;
        try {
          await etn.attachments.add(networkId, ownerType, ownerId, {
            kind: 'file',
            file_path: path,
            file_size: file.size,
            mime_type: file.type || null,
            title: file.name,
          });
          added++;
        } catch {
          notice(t('attachments.notSucceededAddAttachment'), 'error');
        }
      }
    }
    if (added > 0) {
      invalidateQueries(queryKeys.indicators(ownerId));
      refreshAttachments();
      return;
    }
    // Nothing was recognised — say so instead of failing silently.
    notice(t('attachments.peretaschenyNeraspoznannyeDannyePodderzhivayutsyaFilesH'));
  }

  /** Retry watch armed while a connection-lost error is on screen (de34b35b). */
  let retryStop: (() => void) | null = null;
  let disposed = false;
  lifecycle?.onDispose(() => {
    disposed = true;
    retryStop?.();
    retryStop = null;
    listNav.destroy();
    // Открыватель принадлежал этой сборке панели (ошибка c0e28ac8).
    setAddDialogOpener(ownerType, ownerId, null);
  });

  /** Renders the attachment list. */
  async function reload(): Promise<void> {
    list.replaceChildren(el('span', 'muted', t('common.loading')));
    let items: Attachment[];
    try {
      items = await etn.attachments.list(networkId, ownerType, ownerId);
    } catch (err) {
      if (disposed) return;
      list.replaceChildren(operationError(err));
      // The pane may be detached (another tab is active) — that is not a
      // disposal; keep listening and reload once the network is back.
      if (isConnectionLostError(err)) {
        retryStop?.();
        retryStop = onReconnected(networkId, () => void reload());
      }
      return;
    }
    retryStop?.();
    retryStop = null;
    if (disposed) return;
    // Записи вложений — в нормализованный кэш слоя: по ним роутер разрешает
    // владельца событий `attachment.updated/deleted`, несущих только id.
    attachments = items;
    for (const attachment of items) commitEntity('attachment', attachment.id, attachment);
    onCountChange?.();
    // Незавершённая правка заголовка гибнет вместе со строками — снимаем её
    // контекст клавиатуры, чтобы он не остался на стеке диспетчера.
    releaseRenameContext?.();
    releaseRenameContext = null;
    list.replaceChildren();
    rowById.clear();
    renameById.clear();
    if (items.length === 0) {
      list.append(el('p', 'muted', t('attachments.attachmentsNo')));
      listNav.refresh();
      return;
    }
    for (const attachment of items) {
      const item = buildAttachmentItem(attachment);
      if (attachment.id === selectedId) item.classList.add('selected');
      rowById.set(attachment.id, item);
      list.append(item);
    }
    listNav.refresh();
  }

  /** Builds the preview square of one attachment row. */
  function buildThumb(attachment: Attachment): HTMLElement {
    // Server-stored image file → the picture itself over etnimg:.
    if (isImageFile(attachment) && attachment.file_path !== null) {
      return imgThumb(etnimgUrl(attachment.file_path), '🖼');
    }
    if (attachment.kind === 'url') {
      const url = attachment.url ?? '';
      // Image URL → the picture; otherwise the server-fetched favicon.
      if (isImageUrl(url)) return imgThumb(url, '🔗');
      if (attachment.icon !== null) return imgThumb(attachment.icon, '🔗');
      return span('🔗', 'attachment-thumb');
    }
    return span('📄', 'attachment-thumb');
  }

  /** An <img> preview falling back to a glyph when the source fails. */
  function imgThumb(src: string, fallbackGlyph: string): HTMLElement {
    const img = el('img', 'attachment-thumb');
    img.src = src;
    img.alt = '';
    img.addEventListener('error', () => {
      img.replaceWith(span(fallbackGlyph, 'attachment-thumb'));
    });
    return img;
  }

  /** Builds one attachment row (preview + heading + meta; actions; context menu). */
  function buildAttachmentItem(attachment: Attachment): HTMLElement {
    const item = div('attachment-item');
    item.append(buildThumb(attachment));
    const info = div('attachment-info');
    info.style.flex = '1';
    info.style.minWidth = '0';
    // Заголовок и бейдж числа владельцев — в одной строке; подпись (url/путь) ниже.
    const heading = div('att-heading');
    const title = el('div', 'att-title', attachmentTitle(attachment));
    title.style.overflow = 'hidden';
    title.style.textOverflow = 'ellipsis';
    title.style.whiteSpace = 'nowrap';
    title.style.flex = '1';
    heading.append(title);
    // Общее вложение (есть другие владельцы) помечается бейджем (требование 0502e045):
    // единичное владение — обычная строка без метки.
    const owners = attachment.owner_count ?? attachment.owners?.length ?? 0;
    if (owners > 1) heading.append(ownersBadge(owners));
    info.append(heading);
    info.append(el('div', 'att-meta', attachmentMeta(attachment)));
    item.append(info);
    // Действия строки: переименование (общий заголовок, PATCH title) и снятие
    // СВОЕГО владения (не удаление вложения). Клик по кнопке строку не выбирает.
    const actions = div('att-row-actions');
    actions.append(
      iconButton({
        icon: svgIcon('pencil', 14),
        title: t('attachments.row.rename'),
        role: 'ghost',
        size: 's',
        onClick: (event) => {
          event.stopPropagation();
          startRename(attachment, title);
        },
      }),
      iconButton({
        icon: svgIcon('trash', 14),
        title: t('attachments.row.remove'),
        role: 'ghost',
        size: 's',
        onClick: (event) => {
          event.stopPropagation();
          void removeOwnership(attachment);
        },
      }),
    );
    item.append(actions);
    renameById.set(attachment.id, () => startRename(attachment, title));
    item.addEventListener('click', () => selectAttachment(attachment));
    item.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      showAttachmentMenu(attachment, event);
    });
    item.addEventListener('dblclick', () => {
      // Double-click opens the default viewer like the menu does (§6.5.1).
      void openDefault(attachment);
    });
    return item;
  }

  /** Бейдж «N владельцев» для общего вложения (тихий счётчик рядом с заголовком). */
  function ownersBadge(count: number): HTMLElement {
    return badge(ownersCountLabel(count), {
      kind: 'quiet',
      title: t('attachments.owners.tooltip'),
    });
  }

  /**
   * Inline-переименование вложения (общий заголовок, требование fabc1231):
   * заголовок строки заменяется полем ввода; Enter/потеря фокуса — PATCH
   * `{title}`, Esc — отмена. Переименование меняет вложение для ВСЕХ владельцев,
   * это не операция владения. Клавиатура правки — через общеклиентский
   * диспетчер (ADR b420b08c): локальный `keydown`-слушатель запрещён сторожем
   * `guard-keymap-single-point`.
   */
  function startRename(attachment: Attachment, title: HTMLElement): void {
    // На строке зараз одна правка: незавершённую прошлую закрываем.
    releaseRenameContext?.();
    releaseRenameContext = null;
    const input = fieldInput({ maxLength: 300 });
    input.value = attachmentTitle(attachment);
    input.classList.add('att-title-input');
    title.replaceWith(input);
    let done = false;
    const finish = (): void => {
      releaseRenameContext?.();
      releaseRenameContext = null;
    };
    /** Возврат заголовка на место без записи (Esc, пустое значение). */
    const restore = (): void => {
      if (done) return;
      done = true;
      finish();
      input.replaceWith(title);
    };
    const commit = async (): Promise<void> => {
      if (done) return;
      done = true;
      finish();
      const next = input.value.trim();
      input.replaceWith(title);
      if (next === '' || next === (attachment.title ?? '')) return;
      try {
        const updated = await etn.attachments.update(networkId, attachment.id, { title: next });
        title.textContent = updated.title ?? next;
        refreshAttachments();
      } catch (err) {
        notice(`${t('attachments.rename.failed')}: ${errText(err)}`, 'error');
      }
    };
    const contextId = `attachment-rename-${(renameSeq += 1)}`;
    defineKeyContext({
      id: contextId,
      bindings: [
        binding('attachment.rename.commit', (event: KeyboardEvent) => {
            if (event.key !== 'Enter') return false;
            void commit();
            return true;
          }),
        binding('attachment.rename.cancel', (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return false;
            restore();
            return true;
          }),
      ],
    });
    releaseRenameContext = pushKeyContext(contextId);
    input.addEventListener('blur', () => void commit());
    input.focus();
    input.select();
  }

  /** Selects an attachment and shows it in the viewer area. */
  function selectAttachment(attachment: Attachment): void {
    selectedId = attachment.id;
    for (const row of rowById.values()) row.classList.remove('selected');
    rowById.get(attachment.id)?.classList.add('selected');
    showViewer(attachment);
  }

  /**
   * Opens the attachment in the OS default app / browser (L1). File
   * attachments go through `system.openAttachmentFile`: when the path is
   * missing locally (a remote server stored its own copy), the main process
   * downloads it to a temp file and opens that copy.
   */
  async function openDefault(attachment: Attachment): Promise<void> {
    try {
      if (attachment.kind === 'file' && attachment.file_path !== null) {
        const failure = openResultFailure(
          await etn.system.openAttachmentFile(attachment.file_path),
        );
        if (failure !== null) notice(t('attachments.notSucceededOpen', failure), 'error');
      } else if (attachment.kind === 'url' && attachment.url !== null) {
        const failure = openResultFailure(await etn.system.openExternal(attachment.url));
        if (failure !== null) notice(t('attachments.notSucceededOpen', failure), 'error');
      }
    } catch (err) {
      notice(t('attachments.notSucceededOpen', errText(err)), 'error');
    }
  }

  /**
   * The «open externally» button shown in the viewer — every URL attachment
   * gets one (image URLs included, on top of the inline preview), so opening
   * does not depend on the double-click/context menu being discovered.
   */
  function buildOpenDefaultButton(attachment: Attachment): HTMLElement {
    return uiButton({
      label: t('attachments.openPrilozheniiDefault'),
      role: 'secondary',
      size: 's',
      onClick: () => void openDefault(attachment),
    });
  }

  /** Shows a muted hint in the viewer area (nothing selected). */
  function showViewerHint(text: string): void {
    bottom.replaceChildren(el('p', 'muted attachment-viewer-hint', text));
  }

  /** Renders the inline viewer for the selected attachment (L7, §6.5). */
  function showViewer(attachment: Attachment): void {
    bottom.replaceChildren(el('span', 'muted', t('common.loading')));

    if (isImageFile(attachment) && attachment.file_path !== null) {
      const img = el('img', 'attachment-viewer-img');
      img.src = etnimgUrl(attachment.file_path);
      img.alt = attachment.title ?? t('attachments.attachment');
      const frame = div('attachment-view-frame');
      frame.append(img);
      bottom.replaceChildren(frame);
      return;
    }
    if (attachment.kind === 'url' && isImageUrl(attachment.url ?? '')) {
      const img = el('img', 'attachment-viewer-img');
      img.src = attachment.url ?? '';
      img.alt = attachment.title ?? t('attachments.attachment');
      const frame = div('attachment-view-frame');
      frame.append(img, buildOpenDefaultButton(attachment));
      bottom.replaceChildren(frame);
      return;
    }
    if (isViewableText(attachment)) {
      void showTextEditor(attachment);
      return;
    }
    // Everything else: open externally instead of a preview (§6.5).
    const frame = div('attachment-view-frame');
    frame.append(el('p', 'muted', t('attachments.forThisTypeAttachmentsPreviewUnavailable')));
    frame.append(buildOpenDefaultButton(attachment));
    bottom.replaceChildren(frame);
  }

  /**
   * Text/markdown viewer-editor: view shows the server-rendered html (markdown)
   * or a `<pre>` block (plain text); double-click switches to editing, blur
   * saves via `PUT …/attachments/{id}/content` and returns to the view.
   * Truncated files stay read-only — saving would lose the tail.
   */
  async function showTextEditor(attachment: Attachment): Promise<void> {
    let content: Awaited<ReturnType<typeof etn.attachments.getContent>>;
    try {
      content = await etn.attachments.getContent(networkId, attachment.id);
      if (content.text === null) throw new Error(t('attachments.notTekstovoeAttachment'));
    } catch (err) {
      // Внешний путь, который сервер не хранит: подсказка объясняет причину
      // целиком — общий «не удалось прочитать» с серверным хвостом «объект не
      // найден» здесь неверен.
      bottom.replaceChildren(
        isAttachmentExternalPathNotStored(err)
          ? panelErrorLine(t('attachments.externalPathNotStored'))
          : operationError(err, t('attachments.notSucceededReadFile')),
      );
      return;
    }
    // Another attachment may have been picked while the content loaded.
    if (selectedId !== attachment.id) return;

    if (content.truncated) {
      const frame = div('attachment-view-frame');
      frame.append(
        el(
          'p',
          'muted',
          t('attachments.filePrevyshaetLimitProsmotraPokazanyPervye'),
        ),
      );
      frame.append(el('pre', 'attachment-view-text', content.text));
      bottom.replaceChildren(frame);
      return;
    }

    const markdown = isMarkdownFile(attachment);
    // Plain text renders as an escaped <pre> block; markdown uses the
    // server-rendered html from the content response / update result.
    const plainView = (text: string): string =>
      `<pre class="attachment-view-text">${escapeHtml(text)}</pre>`;
    const viewHtml = (text: string, html: string | null): string =>
      markdown ? (html ?? '') : plainView(text);

    const widget = createMarkdownField({
      md: content.text,
      html: viewHtml(content.text, content.html),
      attachmentsOwner: { ownerType: ownerType, ownerId: ownerId },
      onSave: async (md) => {
        try {
          const result = await etn.attachments.updateContent(networkId, attachment.id, {
            data_base64: utf8ToBase64(md),
          });
          return viewHtml(md, result.html);
        } catch (err) {
          // Тот же отказ, что и на чтении (контракт одинаков для GET и PUT):
          // отдельной строки ошибки у поля нет — подсказка придёт сообщением
          // сбоя записи (тост `comment.save.failed: <подсказка>`), а не
          // серверным «файл не найден»; правка остаётся открытой.
          if (isAttachmentExternalPathNotStored(err)) {
            throw new Error(t('attachments.externalPathNotStored'));
          }
          throw err;
        }
      },
    });
    const frame = div('attachment-view-frame');
    frame.append(widget);
    bottom.replaceChildren(frame);
  }

  /**
   * «Назначить иконкой мысли» — доступно для файла-картинки и для url-ссылки с
   * извлечённой иконкой (L1, L16). У url-вложения favicon уже лежит
   * `data:`-URL в `attachment.icon` — кладём его как есть, тем же способом, что
   * drag-and-drop интернет-ссылки в зону карты. Для файла-картинки иконка должна
   * быть самодостаточным `data:image`-URL ≤256 KiB (сервер отклоняет
   * machine-local `etnimg:`-пути — другие клиенты их не разрешат), поэтому файл
   * читается обратно через etnimg-протокол и инлайнится; файлы сверх лимита
   * становятся уменьшенным превью вместо отказа. `icon_attachment_id` связывает
   * иконку с вложением — Ctrl-hover показывает полную картинку.
   */
  async function assignAsThoughtIcon(attachment: Attachment): Promise<void> {
    if (thought === null) return;

    // url-вложение с favicon: источник готов, ссылку на вложение не ставим —
    // у неё нет файла для Ctrl-hover (как и у drag-and-drop).
    const urlIcon = urlAttachmentIcon(attachment);
    if (urlIcon !== null) {
      try {
        await assignDataIconToThought(networkId, thought, urlIcon, null);
        notice(t('attachments.iconThoughtObnovlena'));
      } catch (err) {
        notice(t('attachments.notSucceededNaznachitIcon', errText(err)), 'error');
      }
      return;
    }

    if (attachment.file_path === null) return;
    let dataUrl: string;
    try {
      const res = await fetch(etnimgUrl(attachment.file_path));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const blob = await res.blob();
      dataUrl = await blobToDataUrl(blob);
    } catch {
      notice(t('attachments.notSucceededReadFileAttachments'), 'error');
      return;
    }
    if (dataUrlBytes(dataUrl) > ICON_MAX_BYTES) {
      try {
        dataUrl = await makeIconPreview(dataUrl);
      } catch {
        notice(t('attachments.notSucceededPodgotovitPrevyuIcon'), 'error');
        return;
      }
    }
    try {
      await assignDataIconToThought(networkId, thought, dataUrl, attachment.id);
      notice(t('attachments.iconThoughtObnovlena'));
    } catch (err) {
      notice(t('attachments.notSucceededNaznachitIcon', errText(err)), 'error');
    }
  }

  /**
   * «Перенести в мысль» — перенос вложения на другую мысль ОДНОЙ пользовательской
   * операцией (0.12.1, элемент d3c419a9): сначала добавить нового владельца
   * (`POST /attachments/{id}/owners`), затем снять СВОЁ владение
   * (`DELETE /attachments/{id}/owners`). Порядок принципиален: отказ добавления —
   * прежнее владение не снимаем. 409 на снятии (вложение — своя иконка/обложка)
   * оставляет добавленное владение и объясняет причину. Прежнего `PATCH owner`
   * больше нет — сервер игнорирует смену владельца в `PATCH`.
   */
  async function moveToThought(attachment: Attachment): Promise<void> {
    const result = await pickThoughtsDialog({ networkId, allowCreate: false, allowLinkType: false });
    const targetId = firstPickedThoughtId(result);
    if (targetId === null || targetId === attachment.owner_id) return;
    // 1. Новый владелец. Не удалось — ничего не снимаем.
    try {
      await etn.attachments.addOwners(networkId, attachment.id, {
        owner_type: 'thought',
        owner_ids: [targetId],
      });
    } catch (err) {
      notice(`${t('attachments.move.failed')}: ${errText(err)}`, 'error');
      return;
    }
    invalidateQueries(queryKeys.indicators(targetId));
    invalidateQueries(queryKeys.attachments('thought', targetId));
    // 2. Снять своё владение. 409 (своя иконка/обложка) — внятное сообщение,
    //    вложение у целевой мысли при этом остаётся.
    try {
      await etn.attachments.removeOwner(networkId, attachment.id, {
        owner_type: ownerType,
        owner_id: ownerId,
      });
    } catch (err) {
      if (isIconOwnerBlock(err)) {
        // Отказ сервера (409): операция не выполнена — важное, тостом.
        notice(t('attachments.move.iconBlocked'), 'error');
      } else {
        notice(`${t('attachments.move.removeFailed')}: ${errText(err)}`, 'error');
      }
      refreshAttachments();
      return;
    }
    invalidateQueries(queryKeys.indicators(ownerId));
    if (selectedId === attachment.id) {
      selectedId = null;
      showViewerHint(t('attachments.viewer.hint'));
    }
    // Вложение ушло из показанного владельца и прибыло к целевому: гасим список.
    refreshAttachments();
  }

  /**
   * «Скопировать в мысли…» — добавить вложение владельцам нескольких выбранных
   * мыслей (0.12.1, элемент d3c419a9): один вызов `POST /attachments/{id}/owners`
   * на весь список, а не `POST /copy`. Идемпотентность сервера покрывает повторы
   * (уже владеющие попадают в `skipped`); новых строк-копий вложения не создаётся.
   */
  async function copyToThoughts(attachment: Attachment): Promise<void> {
    const result = await pickThoughtsDialog({
      networkId,
      allowCreate: false,
      allowLinkType: false,
    });
    const targetIds = pickedThoughtIds(result).filter((id) => id !== attachment.owner_id);
    if (targetIds.length === 0) return;
    try {
      const addResult = await etn.attachments.addOwners(networkId, attachment.id, {
        owner_type: 'thought',
        owner_ids: targetIds,
      });
      for (const ref of addResult.added) {
        invalidateQueries(queryKeys.indicators(ref.owner_id));
        invalidateQueries(queryKeys.attachments('thought', ref.owner_id));
      }
      const created = addResult.added.length;
      const skipped = addResult.skipped.length;
      const parts: string[] = [];
      if (created > 0) parts.push(t(COPY_ADDED_KEYS[pluralForm(created)], created));
      if (skipped > 0) parts.push(t('attachments.copy.skipped', skipped));
      if (parts.length > 0) notice(parts.join(', ') + '.');
    } catch (err) {
      notice(`${t('attachments.copy.failed')}: ${errText(err)}`, 'error');
    }
  }

  /**
   * «Удалить» — снять СВОЁ владение вложением (0.12.1, требование 6b524569):
   * `DELETE /attachments/{id}/owners`, а не удаление вложения. Вложение
   * остаётся у других владельцев; после снятия последнего владельца сервер
   * удаляет само вложение (owner-cleanup). Защита 409
   * `ATTACHMENT_OWNER_IS_ICON` (своя иконка/обложка) — внятное сообщение.
   */
  async function removeOwnership(attachment: Attachment): Promise<void> {
    const name = attachmentTitle(attachment);
    const shared = (attachment.owner_count ?? 0) > 1 ? ` ${t('attachments.remove.shared')}` : '';
    const ok = await confirmDialog(
      t('attachments.remove.title'),
      t('attachments.remove.message', name) + shared,
      true,
    );
    if (!ok) return;
    try {
      await etn.attachments.removeOwner(networkId, attachment.id, {
        owner_type: ownerType,
        owner_id: ownerId,
      });
      invalidateQueries(queryKeys.indicators(ownerId));
      if (selectedId === attachment.id) {
        selectedId = null;
        showViewerHint(t('attachments.viewer.hint'));
      }
      refreshAttachments();
    } catch (err) {
      if (isIconOwnerBlock(err)) {
        // Отказ сервера (409): операция не выполнена — важное, тостом.
        notice(t('attachments.remove.iconBlocked'), 'error');
        return;
      }
      notice(`${t('attachments.remove.failed')}: ${errText(err)}`, 'error');
    }
  }

  /** Builds the attachment context menu at the cursor position (L1, L7). */
  function showAttachmentMenu(
    attachment: Attachment,
    event: { clientX: number; clientY: number },
  ): void {
    const items: MenuItem[] = [];
    const hasTarget =
      (attachment.kind === 'file' && attachment.file_path !== null) ||
      (attachment.kind === 'url' && attachment.url !== null);
    if (hasTarget) {
      items.push(
        menuAction(t('attachments.menu.openDefault'), () => void openDefault(attachment)),
      );
    }
    // Дополнительные пункты владельца (напр. «Сделать обложкой публикации»):
    // их состав задаёт вызывающий, общий список команд здесь не расширяется.
    if (extraMenuItems !== undefined) {
      items.push(...extraMenuItems(attachment));
    }
    if (ownerType === 'thought' && canAssignAsThoughtIcon(attachment)) {
      items.push(
        menuAction(t('attachments.menu.assignIcon'), () => void assignAsThoughtIcon(attachment)),
      );
    }
    items.push(
      menuAction(t('attachments.menu.rename'), () => renameById.get(attachment.id)?.()),
      menuAction(t('attachments.menu.move'), () => void moveToThought(attachment)),
      menuAction(t('attachments.menu.copy'), () => void copyToThoughts(attachment)),
      menuAction(t('attachments.menu.delete'), () => void removeOwnership(attachment), {
        danger: true,
      }),
    );
    showMenuAt(event.clientX, event.clientY, items);
  }

  /** Opens the add-attachment dialog. */
  function openAddDialog(): void {
    // --- tab switcher --------------------------------------------------------
    // «Создать новое» — the classic form (URL/path + title + description).
    // «Найти существующее» — network-wide search by title/description/url/file_path,
    // reuses an existing attachment instead of uploading a fresh copy (L25).
    const tabCreateOpt = radioRow({ label: t('attachments.label.createNovoe'), name: 'att-tab', checked: true });
    const tabSearchOpt = radioRow({ label: t('attachments.label.findSuschestvuyuschee'), name: 'att-tab' });
    const tabCreate = tabCreateOpt.input;
    const tabSearch = tabSearchOpt.input;

    // --- create panel (the classic form) ------------------------------------
    const kindUrlOpt = radioRow({ label: t('attachments.label.linkRefUrl'), name: 'att-kind', checked: true });
    const kindFileOpt = radioRow({ label: t('attachments.label.filePath'), name: 'att-kind' });
    const kindUrl = kindUrlOpt.input;
    const kindFile = kindFileOpt.input;

    const titleInput = fieldInput({ maxLength: 300 });
    const descInput = fieldInput({ maxLength: 2000 });
    const errorLine = footerErrorLine();

    // «Открыть с диска…» fills the path via the OS picker; the file reaches
    // the server only when «Добавить» is pressed (§6.5).
    const location = filePathField({
      placeholder: 'https://…',
      onPick: async () => {
        try {
          const picked = await etn.system.pickFile(fileDialogLabels());
          if (picked.status !== 'ok') return null;
          if (titleInput.value.trim() === '') titleInput.value = picked.name;
          return picked.path;
        } catch (err) {
          errorLine.show(errText(err));
          return null;
        }
      },
    });
    const locationInput = location.input;
    const pickBtn = location.button;
    const locationRow = location.root;

    const syncKind = (): void => {
      locationInput.placeholder = kindFile.checked ? t('attachments.pathFile') : 'https://…';
      pickBtn.style.display = kindFile.checked ? '' : 'none';
    };
    kindUrl.addEventListener('change', syncKind);
    kindFile.addEventListener('change', syncKind);
    syncKind();

    const kindRow = div('form-row');
    kindRow.append(kindUrlOpt.row, kindFileOpt.row);

    const createPanel = div('att-tab-panel');
    createPanel.append(
      fieldRow({ label: t('attachments.label.type'), control: kindRow }),
      fieldRow({ label: t('attachments.label.adresPath'), control: locationRow }),
      fieldRow({ label: t('attachments.label.titleOptional'), control: titleInput }),
      fieldRow({ label: t('attachments.label.kommentariyOptional'), control: descInput }),
    );
    // errorLine уходит в панель кнопок диалога (`footerError`, ошибка
    // add8d09d): сообщение о неудачном добавлении должно быть видно и на
    // вкладке «Найти существующее», а не только в теле «Создать новое».

    // --- search panel --------------------------------------------------------
    const searchInput = fieldInput({ placeholder: t('attachments.placeholder.titleFileUrlKommentariy') });
    const searchResults = div('att-search-results');
    const searchHint = el('p', 'muted att-search-hint', t('attachments.enterZaprosSearchNetwork'));
    searchResults.append(searchHint);
    const searchError = panelErrorLine();

    /**
     * Результаты поиска — строки общего списка `lib/ui/list` (ошибка 6452ea94):
     * ↑/↓ двигают текущую строку с прокруткой, Enter выбирает вложение — теми
     * же правилами ядра `nav-core`, что и прочие списки клиента (стандарт
     * b6b2821d). Раньше здесь были самодельные кликабельные `div`: с клавиатуры
     * по ним было не пройти.
     */
    let searchHits: Attachment[] = [];
    const searchRowEls = new Map<string, HTMLElement>();
    const searchNav = createListNav<Attachment>(searchResults, {
      entries: () => searchHits,
      tokenOf: (attachment) => attachment.id,
      elementOf: (attachment) => searchRowEls.get(attachment.id) ?? null,
      applyHighlight: (attachment) => {
        for (const [id, row] of searchRowEls) {
          row.classList.toggle(
            'att-search-result-current',
            attachment !== null && id === attachment.id,
          );
        }
      },
      onActivate: (attachment) => void reuseAttachment(attachment),
    });
    // Поиск — первая строка панели: ↑/↓/Enter из поля исполняют штатную
    // навигацию списка общим мостом, фокус остаётся в поле (стандарт b6b2821d).
    const unbindSearchNav = bindSearchNav(searchInput, {
      handleKey: (key, modifiers) => searchNav.handleKey(key, modifiers),
    });

    const searchPanel = div('att-tab-panel hidden');
    searchPanel.append(
      fieldRow({ label: t('attachments.label.search'), control: searchInput }),
      searchResults,
      searchError,
    );

    // Debounced search: 250 ms after the last keystroke. We remember the latest
    // request id so out-of-order replies don't overwrite newer results.
    let searchSeq = 0;
    let searchDebounce: ReturnType<typeof setTimeout> | null = null;
    function scheduleSearch(): void {
      if (searchDebounce !== null) clearTimeout(searchDebounce);
      const seq = ++searchSeq;
      const q = searchInput.value.trim();
      searchResults.replaceChildren(el('p', 'muted', t('actions.search')));
      if (q === '') {
        searchResults.replaceChildren(el('p', 'muted', t('attachments.enterZapros')));
        return;
      }
      searchDebounce = setTimeout(() => {
        void runSearch(seq, q);
      }, 250);
    }
    async function runSearch(seq: number, q: string): Promise<void> {
      try {
        const hits = await etn.attachments.search(networkId, {
          q,
          exclude_owner_type: ownerType,
          exclude_owner_id: ownerId,
        });
        if (seq !== searchSeq) return;
        renderSearchResults(hits);
      } catch (err) {
        if (seq !== searchSeq) return;
        searchError.textContent = errText(err);
        searchHits = [];
        searchRowEls.clear();
        searchResults.replaceChildren();
        searchNav.refresh();
      }
    }
    function renderSearchResults(hits: Attachment[]): void {
      searchError.textContent = '';
      searchHits = hits;
      searchRowEls.clear();
      searchResults.replaceChildren();
      if (hits.length === 0) {
        searchResults.append(el('p', 'muted', t('attachments.nichegoNotFound')));
        searchNav.refresh();
        return;
      }
      for (const attachment of hits) {
        const item = buildAttachmentItem(attachment);
        item.classList.add('att-search-result');
        // Клик делает строку текущей (выделение) и сразу переиспользует
        // вложение — прежнее поведение; клавиатура идёт общим списком.
        item.addEventListener('click', () => {
          searchNav.setCurrent(attachment);
          void reuseAttachment(attachment);
        });
        searchRowEls.set(attachment.id, item);
        searchResults.append(item);
      }
      searchNav.refresh();
    }
    /**
     * Reuses the chosen attachment: creates a new row for the current owner
     * with the same visible fields. The server does not duplicate the file —
     * a second row simply references the same `url`/`file_path`.
     */
    async function reuseAttachment(attachment: Attachment): Promise<void> {
      try {
        await etn.attachments.add(
          networkId,
          ownerType,
          ownerId,
          reuseAttachmentInput(attachment),
        );
        invalidateQueries(queryKeys.indicators(ownerId));
        closeDialog();
        refreshAttachments();
      } catch (err) {
        searchError.textContent = errText(err);
      }
    }
    searchInput.addEventListener('input', scheduleSearch);

    // --- tabs ---------------------------------------------------------------
    const tabRow = div('form-row');
    tabRow.append(tabCreateOpt.row, tabSearchOpt.row);

    const applyTabs = (): void => {
      if (tabCreate.checked) {
        createPanel.classList.remove('hidden');
        searchPanel.classList.add('hidden');
      } else {
        createPanel.classList.add('hidden');
        searchPanel.classList.remove('hidden');
        searchInput.focus();
      }
    };
    tabCreate.addEventListener('change', applyTabs);
    tabSearch.addEventListener('change', applyTabs);

    const body = div('form-stack');
    body.append(fieldRow({ label: t('attachments.label.rezhim'), control: tabRow }), createPanel, searchPanel);

    // Пока запрос добавления ждёт сервер, кнопки футера disabled (ошибка
    // ef89c5c8): второй клик отправлял второй запрос и повторный аплоад файла.
    let adding = false;
    let addBtn: HTMLButtonElement | null = null;
    let cancelBtn: HTMLButtonElement | null = null;
    const setBusy = (value: boolean): void => {
      adding = value;
      if (addBtn !== null) addBtn.disabled = value;
      if (cancelBtn !== null) cancelBtn.disabled = value;
    };

    /** Создание вложения и закрытие — общий путь кнопки и подтверждения (b58f6aad). */
    async function addNew(close: () => void): Promise<void> {
      // The «Добавить» button only applies to the «Создать новое» tab —
      // the search tab commits immediately on row click.
      if (!tabCreate.checked) return;
      if (adding) return;
      const kind = kindFile.checked ? 'file' : 'url';
      const location = locationInput.value.trim();
      if (location === '') {
        errorLine.show(t('attachments.enterAdresPath'));
        return;
      }
      setBusy(true);
      try {
        if (kind === 'file') {
          // Upload the content so the server keeps a copy (preview,
          // other clients) — a bare file_path would only register it.
          const name = location.split(/[\\/]/).pop() ?? location;
          await uploadLocalFile(
            networkId,
            ownerType,
            ownerId,
            location,
            titleInput.value.trim() || name,
            descInput.value.trim() || null,
          );
        } else {
          await etn.attachments.add(networkId, ownerType, ownerId, {
            kind,
            url: location,
            title: titleInput.value.trim() || null,
            description: descInput.value.trim() || null,
          });
        }
        invalidateQueries(queryKeys.indicators(ownerId));
        close();
        refreshAttachments();
      } catch (err) {
        errorLine.show(errText(err));
      } finally {
        setBusy(false);
      }
    }

    showDialog({
      title: t('contextMenu.addAttachment'),
      body,
      size: 'm',
      // Навигация результатов и мост поиска живут ровно столько, сколько
      // открыт диалог: снимаем слушатели и клавиатурный контекст на закрытии.
      onClose: () => {
        unbindSearchNav();
        searchNav.destroy();
      },
      // Ошибка добавления — в панели кнопок, видимой на обеих вкладках
      // (ошибка add8d09d); на вкладке «Найти существующее» своя строка
      // `searchError` для ошибок поиска (локальная операция вкладки).
      footerError: errorLine,
      // Грязная форма (требование b58f6aad): Esc/крестик при заполненной форме
      // создания вложения требуют подтверждения; «Сохранить» идёт тем же путём,
      // что «Добавить». Вкладка поиска — выбор строки, не форма.
      dirty: {
        isDirty: () =>
          tabCreate.checked &&
          (locationInput.value.trim() !== '' ||
            titleInput.value.trim() !== '' ||
            descInput.value.trim() !== ''),
        save: (close) => void addNew(close),
      },
      buttons: [
        {
          label: t('actions.cancel'),
          ref: (btn) => {
            cancelBtn = btn;
          },
        },
        {
          label: t('addDialog.applyLabel.add'),
          primary: true,
          keepOpen: true,
          ref: (btn) => {
            addBtn = btn;
          },
          onClick: (close) => void addNew(close),
        },
      ],
    });
  }

  return root;
}
