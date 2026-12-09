/**
 * Context menus and zone sorting (H15, 08-ui-spec.md §2.6, §2.7).
 *
 * - thought context menu (right-click on a cloud): add parent/child/sibling,
 *   toggle activity, reorder (manual zones), change type, change icon, add
 *   attachment (focus + editor), open editor, find on the map (structures
 *   view, L23), add to selection (H16), copy/cut/paste (link creation),
 *   delete;
 * - zone context menu: sort by alpha/created/viewed × asc/desc and manual
 *   (parents/children only) → `thoughts.setFocusPreferences`;
 * - drag-reorder: dragging a cloud to another position switches the zone to
 *   manual order via `thoughts.setFocusOrder`.
 *
 * Registration happens through canvas hooks (`setCloudContextMenuHandler`,
 * `setZoneContextMenuHandler`, `setCloudDragHandlers`).
 *
 * The thought menu lives here, but it is not canvas-only: the single entry for
 * the FULL menu outside the canvas is `showOutOfCanvasThoughtMenu` (context
 * differences travel in `ThoughtMenuOptions`). It resolves the sibling parent
 * before opening the menu and re-checks the network after the `await`. The one
 * exception is the publication screen: its block menu embeds a SUBSET of the
 * thought commands built directly by `buildThoughtMenuItems`, with the mandatory
 * `hideAddCommand: true` and therefore no «налево (родственник)» — that exact
 * shape is held by `guard-out-of-canvas-menu` (задача c7d5b9d4). A second
 * hand-rolled menu — or a copy of that chain — outside the canvas always drifts
 * away from the canvas one (спецификация «Контекстное меню мысли», задачи
 * d8941b76/c7d5b9d4).
 */

import type { FocusDir, Link, SortKind, SortOrder } from '@etn/shared';
import { t } from '../lib/i18n.js';

import { focusFromUi, scheduleRefresh, requireNetworkId } from '../app.js';
import { getActiveMode as getStripActiveMode } from './focus-filter-strip.js';
import { openAddDialog } from './add-dialog.js';
import {
  buildSingleThoughtSnapshot,
  hasClipboard,
  pasteThoughtsTo as pasteThoughtsToClipboard,
  type SnapshotDeps,
} from './clipboard.js';
import { collectZoneFull, getRef, getZoneBulkSnapshot, invalidateRef, requestZoneAnimation } from './canvas.js';
import {
  runZoneBulkCommand,
  zoneBulkAvailability,
  type ZoneBulkSnapshot,
} from './zone-bulk.js';
import { store } from '../state.js';
import { errorDialog, promptDialog } from '../lib/dialog.js';
import { pickEntitiesModal } from '../lib/entity-picker.js';
import { etn } from '../lib/etn.js';
import {
  MENU_SEPARATOR,
  menuAction,
  menuChoice,
  menuSubmenu,
  showMenuAt,
  type MenuItem,
} from '../lib/menu.js';
import { setMenuAddressee } from '../lib/menu-addressee.js';
import { notice, toastAction } from '../lib/notice.js';
import { isPinned, togglePinned } from '../pinned/pins.js';
import {
  openThoughtInEditor,
  reflectLinkUpdate,
  reflectThoughtUpdate,
} from '../editor/editor.js';
import { applyCommentTemplateIfEmpty } from '../lib/comment-template.js';
import { errText } from '../lib/dom.js';
import { showExportEtnxDialog } from '../import-export/export-dialog.js';
import { showImportEtnxDialog } from '../import-export/import-dialog.js';
import { openLinkDeleteDialog, openThoughtDeleteDialog } from '../trash.js';
import { isInBaseLayer } from '../lib/layer-base.js';
import { setZoneOrderExplicit } from '../lib/layer-resync.js';
import { openThoughtMergeDialog } from '../screens/layer-thought-merge.js';

/** Run an `.etnx` export for a single thought (phase P, task P7). The polling
 *  loop and save flow mirror `selection.ts:runExport`; we keep a local copy
 *  to avoid coupling the context-menu to the selection panel. */
async function exportSingleThought(networkId: string, thoughtId: string): Promise<void> {
  const dialog = await showExportEtnxDialog(1);
  if (dialog.options === undefined) return;
  if (dialog.targetPath === undefined) return;
  try {
    const { job_id } = await etn.system.export(networkId, {
      thought_ids: [thoughtId],
      format: 'etnx',
      etnx: dialog.options,
    });
    notice(t('contextMenu.exportZapuschen', job_id));
    const job = await pollJob(job_id);
    if (job.status !== 'done') {
      notice(t('contextMenu.exportZavershilsyaOshibkoy'), 'error');
      return;
    }
    const result = await etn.system.downloadExport(job_id, '', dialog.targetPath);
    if (result.error !== undefined) {
      notice(t('contextMenu.notSucceededSaveFile', result.error), 'error');
      return;
    }
    notice(t('contextMenu.exportSaved', String(result.saved_path)));
  } catch (err) {
    notice(t('contextMenu.exportNotSucceeded', errText(err)), 'error');
  }
}

/**
 * Import a `.etnx` archive and attach its root thoughts as children of
 * `parentThoughtId` (phase P, task P7). Flow:
 *   1. OS file picker → filePath
 *   2. Slice-toggles dialog (types / attachments / chronology)
 *   3. Main process reads the file, base64-encodes, POSTs /import/commit;
 *      the route fires realtime events so the canvas/panels refresh.
 */
async function importToThought(networkId: string, parentThoughtId: string): Promise<void> {
  let picked: Awaited<ReturnType<typeof etn.system.pickArchiveFile>>;
  try {
    picked = await etn.system.pickArchiveFile();
  } catch (err) {
    notice(t('contextMenu.importNotSucceeded', errText(err)), 'error');
    return;
  }
  if (picked.cancelled) return;
  if (picked.error !== undefined || picked.filePath === null) {
    notice(t('contextMenu.importNotSucceeded', picked.error ?? t('contextMenu.fileNotSelected')), 'error');
    return;
  }
  const dialog = await showImportEtnxDialog(picked.filePath);
  if (dialog.filePath === undefined || dialog.options === undefined) return;
  try {
    const result = await etn.system.importEtnx(
      networkId,
      parentThoughtId,
      dialog.filePath,
      dialog.options,
    );
    if (result.cancelled) return;
    if (result.error !== undefined) {
      notice(t('contextMenu.importNotSucceeded', result.error), 'error');
      return;
    }
    const s = result.summary;
    notice(
      t('contextMenu.importCreatedObnovlenoNovyhLinksAttachments', [result.filename, s.thoughts_created, s.thoughts_updated, s.links_created, s.attachments_imported]),
    );
  } catch (err) {
    notice(t('contextMenu.importNotSucceeded', errText(err)), 'error');
  }
}

async function pollJob(jobId: string): Promise<{ status: string }> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const job = await etn.system.getJob(jobId);
    if (job.status === 'done' || job.status === 'failed') return { status: job.status };
    await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
  }
  return { status: 'failed' };
}

/** Zone direction (parents/siblings/children). */
type ZoneDir = 'parents' | 'siblings' | 'children';

/** Entry shown in a cloud menu. */
export interface CloudMenuTarget {
  id: string;
  title: string;
  dir: ZoneDir;
  /**
   * Родитель мысли — якорь команды «налево (родственник)»: новая мысль
   * создаётся ребёнком того же родителя. На холсте родитель уже есть в ответе
   * фокуса (`focus.parents[0]`, зона «Родственники»). Вне холста поле задаёт
   * единственный вне-холстовый вход `showOutOfCanvasThoughtMenu` — он резолвит
   * родителя ДО меню и сверяет сеть после `await`; вызывающий потребитель это
   * поле не заполняет. Поле не задано — работает холстовое поведение (родитель
   * фокуса); `null` — родителя нет, команда неактивна.
   */
  siblingParentId?: string | null;
  /**
   * Имя родителя-якоря «налево (родственник)»: диалог добавления обязан
   * назвать фактического родителя, а не мысль в фокусе карты (ошибка
   * 89964a9b). Вне холста имя приходит вместе с id из резолва фасада; на
   * холсте берётся из ответа фокуса. Не задано вместе с явным `siblingParentId`
   * — диалог подпишет якорь его id, но НЕ именем фокуса.
   */
  siblingParentTitle?: string;
  /**
   * Мысль помечена на удаление — подпись «Удалить/восстановить» (S13). На холсте
   * флаг берётся из фокуса/кеша облачков, вне холста кеш пуст — передаёт
   * вызывающий, у которого есть `ThoughtRef`.
   */
  trashed?: boolean;
}

/** Thought ids that may be reordered (parents/children only). */
type OrderableDir = 'parents' | 'children';

/** Hook signature: the selection module (H16) registers an adder here. */
let addToSelectionHook: ((id: string) => void) | null = null;

/** Registers the "add to selection" hook (H16). */
export function setAddToSelectionHook(next: ((id: string) => void) | null): void {
  addToSelectionHook = next;
}

/**
 * Массовые операции выделения — их регистрирует панель выделения
 * (`selection.ts`). Одиночный хук выше обслуживает команду мысли; командам
 * зоны нужен весь список id одной операцией (задача 10f61d81, требование 3).
 */
export interface BulkSelectionHook {
  add: (ids: readonly string[]) => void;
  remove: (ids: readonly string[]) => void;
}

let bulkSelectionHook: BulkSelectionHook | null = null;

/** Регистрирует массовое добавление/удаление выделения (панель выделения). */
export function setBulkSelectionHook(next: BulkSelectionHook | null): void {
  bulkSelectionHook = next;
}

/** Hook signature: the editor registers the link-settings dialog opener here. */
let linkSettingsHook: ((link: Link) => void) | null = null;

/** Registers the link settings dialog opener (editor mount does this). */
export function setLinkSettingsOpener(next: ((link: Link) => void) | null): void {
  linkSettingsHook = next;
}

/** Opens the link context menu at the event position (08-ui-spec.md §2.6). */
export function showLinkContextMenu(event: MouseEvent, linkId: string): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  showMenuAt(event.clientX, event.clientY, buildLinkMenuItems(networkId, linkId));
}

/** Builds the link menu items: properties / activity / invert / delete. */
function buildLinkMenuItems(networkId: string, linkId: string): MenuItem[] {
  return [
    menuAction(t('contextMenu.editProperties'), () => void openLinkSettings(networkId, linkId)),
    menuAction(t('contextMenu.editActive'), () => void toggleLinkActive(networkId, linkId)),
    menuAction(t('contextMenu.invert'), () => void invertLink(networkId, linkId)),
    MENU_SEPARATOR,
    menuAction(t('actions.delete'), () => void deleteLink(networkId, linkId), { danger: true }),
  ];
}

/** Opens the link settings dialog (colour/style/width + reset). */
async function openLinkSettings(networkId: string, linkId: string): Promise<void> {
  try {
    const link = await etn.links.get(networkId, linkId);
    linkSettingsHook?.(link);
  } catch (err) {
    errorDialog(t('contextMenu.editProperties'), err);
  }
}

/** Toggles the link's active flag; inactive links hide with "hide inactive". */
async function toggleLinkActive(networkId: string, linkId: string): Promise<void> {
  try {
    const link = await etn.links.get(networkId, linkId);
    const updated = await etn.links.update(
      networkId,
      linkId,
      { active: !link.active },
      link.version,
    );
    // Repaint at once (B1: own event arrives asynchronously);
    // общий путь отражения связи пересобирает окрестность И вкладку «Граф»
    // (активность влияет на состав рёбер — ошибка 42a7c0a1, круг 3).
    reflectLinkUpdate(updated);
  } catch (err) {
    errorDialog(t('contextMenu.editActive'), err);
  }
}

/**
 * Swaps the link's direction: source ⇄ target (08-ui-spec.md §2.4). The line
 * re-anchors at once; the animated refresh then reconciles the zones — the
 * former source may leave «Родители» for «Низ» and vice versa.
 */
async function invertLink(networkId: string, linkId: string): Promise<void> {
  try {
    const link = await etn.links.get(networkId, linkId);
    const updated = await etn.links.update(
      networkId,
      linkId,
      { source_id: link.target_id, target_id: link.source_id },
      link.version,
    );
    // Own event arrives asynchronously (B1) — patch locally for instant feedback. Both
    // store updates render synchronously BEFORE the animation flag is armed,
    // so the flag is consumed by the debounced zone-reconciling refresh only.
    // Общий путь также пересобирает вкладку «Граф»: инверсия меняет концы
    // рёбер, видимые на графе (ошибка 42a7c0a1, круг 3).
    reflectLinkUpdate(updated);
    requestZoneAnimation();
    notice(t('contextMenu.linkInverted'));
  } catch (err) {
    if ((err as { code?: string } | null)?.code === 'DUPLICATE') {
      notice(t('contextMenu.inObratnomNapravleniiTakayaLinkAlready'));
      return;
    }
    errorDialog(t('contextMenu.invertLink'), err);
  }
}

/**
 * Opens the two-phase delete dialog for a link (08-ui-spec.md §5a.1). Shared
 * by the canvas link menu and the editor's links group.
 */
export async function deleteLink(networkId: string, linkId: string): Promise<void> {
  await openLinkDeleteDialog(networkId, linkId);
}

/**
 * Опции контекстного меню мысли: чем контекст отличается от холста.
 *
 * Одна композиция команд на все места, где есть облачко мысли (холст, панель
 * выделения, дерево «Структур», чипы истории и закреплённых, чипы значений
 * свойств и мини-граф редактора, кнопка «Действия»). Отличия контекста
 * выражаются этими опциями, а не вторым конструктором меню — иначе меню
 * расходятся (см. спецификацию «Контекстное меню мысли»).
 */
export interface ThoughtMenuOptions {
  /**
   * Спрятать «Добавить к выделению / Убрать из выделенных»: панель выделения —
   * запись уже выделена, команда была бы бессмысленной (08-ui-spec.md §5.1).
   */
  hideSelectionCommand?: boolean;
  /** Куда открывать мысль вне холста. Без обработчика — фокус холста. */
  openHandler?: (id: string) => void;
  /**
   * Переопределить назначение «Добавить вложение». По умолчанию команда ведёт
   * единой последовательностью (ошибка c0e28ac8): мысль открывается или
   * показывается в редакторе, активна вкладка «Вложения», открыт диалог
   * добавления. Свой обработчик нужен только контексту с особым назначением.
   */
  attachmentHandler?: (id: string) => void;
  findOnMapHandler?: (id: string) => void;
  /**
   * Подпись команды открытия. На холсте — «Открыть редактор» (мысль уходит в
   * фокус, редактор следует за фокусом); в редакторе и его чипах —
   * «Открыть в редакторе» (мысль открывается в текущем редакторе, фокус холста
   * не меняется).
   */
  openLabel?: string;
  /** Спрятать команду открытия: мысль уже открыта в редакторе. */
  hideOpenCommand?: boolean;
  /**
   * Спрятать подменю «Добавить» (вверх/вниз/налево): на экране публикации
   * структурой разделов управляют собственные команды «В публикации», а не
   * общие команды мыслей (задача 7cfaba7c, п.4).
   */
  hideAddCommand?: boolean;
  /** Вставить команду «В фокус» рядом с открытием (контексты редактора). */
  focusHandler?: () => void;
  /** Команды конкретного контекста (значение свойства) — блоком перед «Удалить». */
  extraItems?: MenuItem[];
  /**
   * Мысль недоступна в сети: значение условия осталось по снапшоту имени, но
   * самой мысли нет (удалена). Из общего набора остаются только команды, которым
   * объект мысли на сервере не нужен, — «Копировать ID» и команды контекста
   * значения (`extraItems`); остальные команды упали бы 404. Урезание —
   * отличие контекста, а не второй список команд (ошибка ada6a69d, спека
   * «Контекстное меню мысли»).
   */
  unresolvable?: boolean;
}

/** Opens the thought context menu at the event position. */
export function showThoughtContextMenu(
  event: MouseEvent,
  target: CloudMenuTarget,
  opts: ThoughtMenuOptions = {},
): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  showMenuAt(event.clientX, event.clientY, buildThoughtMenuItems(networkId, target, opts));
  // Мысль под меню становится адресатом команд реестра, пока меню открыто
  // (ошибка 2029119a, требование 3cc99fb8): сочетание и пункт — на одну мысль.
  setMenuAddressee(target.id);
}

/**
 * Opens the thought menu under an anchor element (chip, header button) — the
 * same positioning the editor chips use: flush under the anchor's bottom edge.
 * Shared entry point for every cloud outside the canvas so the command set
 * cannot drift between the canvas and the editor.
 */
export function showThoughtMenuUnder(
  anchor: Element,
  target: CloudMenuTarget,
  opts: ThoughtMenuOptions = {},
): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const rect = anchor.getBoundingClientRect();
  showMenuAt(rect.left, rect.bottom + 2, buildThoughtMenuItems(networkId, target, opts));
  // Тот же адресат, что у меню по правому клику (ошибка 2029119a).
  setMenuAddressee(target.id);
}

/** Родитель-якорь «налево (родственник)»: id и имя для подписи диалога. */
export interface SiblingParent {
  id: string;
  title: string;
}

/**
 * Родитель мысли — якорь команды «налево (родственник)» — для меню вне холста:
 * мини-облачко чипа и пилюля мини-графа не живут в зоне холста, где родитель
 * приходит с ответом фокуса, поэтому его спрашивают у сервера. Возвращается
 * вместе с именем: диалог добавления обязан назвать фактического родителя, а
 * не мысль в фокусе карты (ошибка 89964a9b) — второй запрос за именем не нужен,
 * `neighbors` уже отдаёт `ThoughtRef`. Неудача — `null`: команда просто
 * неактивна (меню важнее, чем её один пункт).
 */
export async function resolveSiblingParent(
  networkId: string,
  id: string,
): Promise<SiblingParent | null> {
  try {
    const parents = await etn.thoughts.neighbors(networkId, id, 'parents', 1);
    const parent = parents[0];
    return parent === undefined ? null : { id: parent.id, title: parent.title };
  } catch {
    return null;
  }
}

/**
 * Место открытия меню мысли вне холста: точка правого клика (как у холста) или
 * якорный элемент (чип, строка списка, кнопка «Действия ▾») — тот же выбор,
 * что делают всплывающие меню в остальном клиенте. Фасад сам решает, каким
 * входом конструктора открыть меню.
 */
export type ThoughtMenuPlace = { event: MouseEvent } | { anchor: Element };

/**
 * ЕДИНСТВЕННЫЙ вход ПОЛНОГО меню мысли ВНЕ холста (полоса истории и панель
 * закреплённых, панель выделения, лента «Дневника», «Структуры», панель
 * использования, поиск, чипы редактора, локальный граф, вкладка «Связи»,
 * карточка публикации, условия отбора, попап соседей холста):
 * родитель для «налево (родственник)» — родитель САМОЙ мысли, а не мысли в
 * фокусе карты (спецификация «Контекстное меню мысли»). На холсте его знает
 * ответ фокуса; вне зон холста его приходится спрашивать у сервера ДО открытия
 * меню — конструктор без `siblingParentId` молча берёт родителя фокуса
 * (`focus.parents[0]`) и «налево» создаёт мысль не под тем родителем
 * (ошибка 2baa78fb), а без имени родителя диалог подписывает якорь именем
 * фокуса (ошибка 89964a9b). После ожидания сверяется сеть — поздний ответ не
 * должен открыть меню для мысли прежней сети (класс a3151e33).
 *
 * «Единственный» — про ПОЛНЫЙ набор команд. Оговорка: экран публикации вставляет
 * в меню блока ПОДМНОЖЕСТВО команд мысли, собранное напрямую
 * `buildThoughtMenuItems` (`screens/publications/workspace.ts`), — без подменю
 * «Добавить» (значит, и без «налево»), с обязательным `hideAddCommand: true`
 * (структурой разделов управляют команды «В публикации», задача 7cfaba7c п.4).
 * Эту форму держит сторож `guard-out-of-canvas-menu` (задача c7d5b9d4).
 *
 * Вызывающий отдаёт только цель (id/имя/контекст), место и опции меню; сеть,
 * резолв родителя, сверка и открытие меню живут здесь. Копия цепочки в
 * модуле-потребителе запрещена сторожем `guard-out-of-canvas-menu`
 * (задача d8941b76): места без холста не должны расползаться расходящимися
 * копиями правил «налево».
 */
export async function showOutOfCanvasThoughtMenu(
  place: ThoughtMenuPlace,
  target: Omit<CloudMenuTarget, 'siblingParentId' | 'siblingParentTitle'>,
  opts: ThoughtMenuOptions = {},
): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const siblingParent = await resolveSiblingParent(networkId, target.id);
  // Сверка ПОСЛЕ await: поздний ответ прежней сети не открывает меню (a3151e33).
  if (store.state.networkId !== networkId) return;
  const full: CloudMenuTarget = {
    ...target,
    siblingParentId: siblingParent?.id ?? null,
    siblingParentTitle: siblingParent?.title,
  };
  if ('event' in place) showThoughtContextMenu(place.event, full, opts);
  else showThoughtMenuUnder(place.anchor, full, opts);
}

/**
 * Builds the thought menu items (08-ui-spec.md §2.6, спецификация
 * «Контекстное меню мысли»). Единственный конструктор меню мысли: холст,
 * панель выделения, дерево «Структур», чипы редактора и кнопка «Действия»
 * зовут его же — отличия контекста передаются `ThoughtMenuOptions`.
 *
 * Прямой вызов вне этого файла разрешён только экрану публикации
 * (`screens/publications/workspace.ts`): там в меню блока вставляется
 * подмножество команд мысли — ОБЯЗАТЕЛЬНО с `hideAddCommand: true`: подменю
 * «Добавить» (вместе с «налево», которому вне холста нужен явный родитель)
 * в публикациях не показывается (задача 7cfaba7c п.4). Форму держит сторож
 * `guard-out-of-canvas-menu` (задача c7d5b9d4).
 */
export function buildThoughtMenuItems(
  networkId: string,
  target: CloudMenuTarget,
  opts: ThoughtMenuOptions = {},
): MenuItem[] {
  /** Команда «Копировать ID» — единственная, не требующая объекта мысли. */
  const copyIdItem = (): MenuItem =>
    menuAction(t('contextMenu.copyId'), () => {
      void navigator.clipboard.writeText(target.id).then(
        () => notice(t('contextMenu.idThoughtSkopirovan')),
        () => notice(t('contextMenu.notSucceededCopyId')),
      );
    });
  // Мысль недоступна в сети (значение условия осталось по снапшоту имени):
  // остальные команды упали бы 404 — урезаем набор до «Копировать ID» и команд
  // контекста значения (ошибка ada6a69d).
  if (opts.unresolvable === true) {
    return [
      copyIdItem(),
      ...(opts.extraItems !== undefined && opts.extraItems.length > 0 ? opts.extraItems : []),
    ];
  }
  const focus = store.state.focus;
  // «налево (родственник)»: на холсте — родитель фокуса (зона «Родственники»),
  // вне холста — родитель самой мысли, который резолвит вызывающий вместе с
  // именем (`resolveSiblingParent`).
  const siblingParentExplicit = target.siblingParentId !== undefined;
  const siblingParentId: string | null = siblingParentExplicit
    ? (target.siblingParentId ?? null)
    : (focus?.parents[0]?.id ?? null);
  // Якорь диалога «Добавить» — владелец вызова (08-ui-spec.md §4.1–4.2), а не
  // мысль в фокусе: диалог обязан назвать именно его (ошибка c8bd4676), а для
  // «налево» — фактического родителя (ошибка 89964a9b). Имени нет — подписываем
  // якорь его id; подставлять имя фокуса нельзя ни при каком раскладе.
  const siblingParentTitle = siblingParentExplicit
    ? (target.siblingParentTitle ?? target.siblingParentId ?? undefined)
    : focus?.parents[0]?.title;
  const canAddSibling = siblingParentId !== null;
  const inSelection = store.state.selection.includes(target.id);
  // Задача f5c363a3: команда «слить в основу» — только для мысли, изменённой в
  // текущем слое изменений (в основе перекрытий нет).
  const overriddenInLayer =
    !isInBaseLayer() && store.state.layerOverrides.thought_ids.includes(target.id);
  // Manual order is only available in the parents/children zones while the
  // active sort is «ручной» (08-ui-spec.md §2.7, docs/03-server-api.md §6.2).
  // Compute the thought's index in the zone up-front so each submenu row can
  // gate itself on its own position-based condition (not first / not last).
  const zoneSort =
    focus !== null ? focus.sorts[target.dir].sort : 'alpha';
  const canReorder =
    focus !== null &&
    (target.dir === 'parents' || target.dir === 'children') &&
    zoneSort === 'manual';
  let zoneIdx = -1;
  let zoneLen = 0;
  if (canReorder && (target.dir === 'parents' || target.dir === 'children')) {
    const order = store.state.zoneOrder[target.dir];
    zoneLen = order.length;
    zoneIdx = order.indexOf(target.id);
  }
  const isZoneFirst = canReorder && zoneIdx === 0;
  const isZoneLast = canReorder && zoneIdx === zoneLen - 1;

  // «Удалить/восстановить» for a thought already in the trash (S13): the
  // click still opens the same §5a.1 dialog, but the label signals that the
  // dialog offers «Вернуть из корзины» as well. The flag mirrors the badge
  // sources of the canvas (08-ui-spec.md §2.2): the fresh focused entity for
  // the focus cloud, the resolved ThoughtRef for the zone clouds — so the
  // label is always in step with the 🗑 badge.
  const trashed =
    target.trashed !== undefined
      ? target.trashed
      : focus !== null && focus.focused.id === target.id
        ? focus.focused.marked_for_deletion
        : getRef(target.id)?.marked_for_deletion === true;

  const selectionItem: MenuItem[] =
    opts.hideSelectionCommand === true
      ? []
      : [
          menuAction(
            inSelection ? t('contextMenu.removeSelection') : t('contextMenu.addVydeleniyu'),
            () => addToSelectionHook?.(target.id),
          ),
        ];

  return [
    ...(opts.hideAddCommand === true
      ? []
      : [
          menuSubmenu(t('addDialog.applyLabel.add'), [
            menuAction(
              t('contextMenu.upParent'),
              () =>
                openAddDialog({ anchorId: target.id, anchorTitle: target.title, direction: 'parent' }),
              { actionId: 'thought.addParent' },
            ),
            menuAction(
              t('contextMenu.downChild'),
              () =>
                openAddDialog({ anchorId: target.id, anchorTitle: target.title, direction: 'child' }),
              { actionId: 'thought.addChild' },
            ),
            menuAction(
              t('contextMenu.leftSibling'),
              () => {
                if (siblingParentId !== null) {
                  openAddDialog({
                    anchorId: siblingParentId,
                    anchorTitle: siblingParentTitle,
                    direction: 'child',
                  });
                }
              },
              { disabled: !canAddSibling },
            ),
          ]),
        ]),
    menuAction(
      t('contextMenu.editActive'),
      () => void toggleThoughtActive(networkId, target.id),
      { actionId: 'thought.toggleActive' },
    ),
    // Submenu is enabled only while the zone is sorted «ручной» (08-ui-spec.md
    // §2.7). Siblings never accept manual order (§6.2); for parents/children
    // each row self-gates on its own position condition so the user gets a
    // precise signal of what is and is not possible right now.
    menuSubmenu(
      t('contextMenu.editOrder'),
      [
        menuAction(
          t('contextMenu.doFirst'),
          () => void moveInZone(networkId, target.id, target.dir as OrderableDir, 0),
          { disabled: !canReorder || isZoneFirst },
        ),
        menuAction(
          t('contextMenu.sdvinutBack'),
          () => void moveInZone(networkId, target.id, target.dir as OrderableDir, zoneIdx - 1),
          { disabled: !canReorder || isZoneFirst },
        ),
        menuAction(
          t('contextMenu.sdvinutForward'),
          () => void moveInZone(networkId, target.id, target.dir as OrderableDir, zoneIdx + 1),
          { disabled: !canReorder || isZoneLast },
        ),
        menuAction(
          t('contextMenu.doLast'),
          () => void moveInZone(networkId, target.id, target.dir as OrderableDir, zoneLen - 1),
          { disabled: !canReorder || isZoneLast },
        ),
      ],
      { disabled: !canReorder },
    ),
    menuAction(
      t('contextMenu.editType'),
      () => void pickTypeForThought(networkId, target.id),
      { actionId: 'thought.changeType' },
    ),
    menuAction(
      t('contextMenu.editIcon'),
      () => void changeThoughtIcon(networkId, target.id),
      { actionId: 'thought.changeIcon' },
    ),
    // «Добавить вложение» — единая последовательность для всех входов команды
    // (ошибка c0e28ac8): мысль открывается/показывается в редакторе, активна
    // вкладка «Вложения», открыт диалог добавления. Прежние ветки «только фокус»
    // и «открыть без вкладки» давали разные результаты на разных поверхностях.
    menuAction(
      t('contextMenu.addAttachment'),
      () => {
        if (opts.attachmentHandler !== undefined) opts.attachmentHandler(target.id);
        else openThoughtInEditor(target.id, { tab: 'attachments', attachmentAdd: true });
      },
      { actionId: 'thought.addAttachment' },
    ),
    MENU_SEPARATOR,
    ...(opts.hideOpenCommand === true
      ? []
      : [
          // In the structures view (L15) this command opens the editor without
          // switching the canvas focus; on the canvas it focuses the thought.
          menuAction(opts.openLabel ?? t('contextMenu.openEditor'), () => {
            if (opts.openHandler !== undefined) opts.openHandler(target.id);
            else focusFromUi(target.id);
          }),
        ]),
    ...(opts.focusHandler !== undefined
      ? [menuAction(t('contextMenu.inFocus'), () => opts.focusHandler?.())]
      : []),
    // Сценарий «просмотр и обслуживание ленты «События»», шаг 3 (7a1a354b):
    // переход в ленту по выбранной сущности — вид «События» с отбором по
    // entity_id. Формулировка пункта — заказчика (ошибка 56ab2902):
    // «Смотреть события», строка только из словаря. Lazy import: active-view
    // уже тянет activity, обратный статический импорт замкнул бы цикл.
    menuAction(
      t('thoughtMenu.activityForEntity'),
      () => void showThoughtEvents(target.id, target.title),
      { actionId: 'thought.showEvents' },
    ),
    menuAction(t('contextMenu.export'), () => void exportSingleThought(networkId, target.id)),
    menuAction(t('contextMenu.import'), () => void importToThought(networkId, target.id)),
    ...(opts.findOnMapHandler !== undefined
      ? [
          // Structures-only command (L23, 08-ui-spec.md §15.8): jump to the
          // map view with this thought focused.
          menuAction(
            t('contextMenu.findMapThoughts'),
            () => opts.findOnMapHandler?.(target.id),
            { actionId: 'thought.findOnMap' },
          ),
        ]
      : []),
    // Pinned-thoughts command (L18, 08-ui-spec.md §16): available in every
    // thought menu — the canvas, the selection panel, the structures tree,
    // the history chips and the pinned panel itself.
    menuAction(
      isPinned(target.id) ? t('contextMenu.unpinThought') : t('contextMenu.pinThought'),
      () => void togglePinned(target.id),
      { actionId: 'thought.togglePinned' },
    ),
    ...selectionItem,
    menuAction(t('listActions.copy'), () => void copyThought(target, networkId)),
    menuAction(t('clipboard.paste'), () => void pasteThoughtsTo(networkId, target.id), {
      disabled: !hasClipboard(),
    }),
    copyIdItem(),
    // Задача f5c363a3: разрешение изменений мысли в слое («Отказаться» /
    // «Переписать» / «Объединить»).
    ...(overriddenInLayer
      ? [
          menuAction(t('contextMenu.mergeThoughtBase'), () =>
            openThoughtMergeDialog(networkId, target.id, target.title),
          ),
        ]
      : []),
    MENU_SEPARATOR,
    // Команды контекста (значение свойства: «Удалить связь с мыслью» /
    // «Поместить связь в корзину») — отдельным блоком перед удалением: это
    // операции над местом, откуда меню вызвано.
    ...(opts.extraItems !== undefined && opts.extraItems.length > 0
      ? [...opts.extraItems, MENU_SEPARATOR]
      : []),
    // For a thought already in the trash the label becomes
    // «Удалить/восстановить» (S13, 08-ui-spec.md §2.6) — the action is the
    // same two-phase dialog either way.
    menuAction(
      trashed ? t('contextMenu.deleteRestore') : t('actions.delete'),
      () => void deleteThought(networkId, target),
      { danger: true, actionId: 'thought.delete' },
    ),
  ];
}

/** Internals exported for unit tests. */
export const menuInternals = { buildThoughtMenuItems, buildZoneMenuItems };

/** Sentinel id строки «Без типа» в пикере — не совпадает ни с одним id (UUID). */
const CLEAR_TYPE_ID = '\u0000clear';

/**
 * «Изменить тип»: одиночный выбор типа общим пикером (значки, цвета,
 * иерархия с раскрытием, живой поиск) плюс строка «Без типа» — снять тип.
 */
export async function pickTypeForThought(networkId: string, thoughtId: string): Promise<void> {
  const picked = await pickEntitiesModal({
    networkId,
    kind: 'thought-types',
    title: t('contextMenu.editType'),
    single: true,
    allowEmpty: true,
    extraOptions: [
      {
        id: CLEAR_TYPE_ID,
        title: t('contextMenu.title.withoutType'),
        selectable: true,
        cloud: { id: CLEAR_TYPE_ID, title: t('contextMenu.title.withoutType'), icon: '∅', icon_kind: 'emoji' },
      },
    ],
  });
  const id = picked?.[0];
  if (id === undefined) return;
  await changeType(networkId, thoughtId, id === CLEAR_TYPE_ID ? null : id);
}

/** Toggles the active flag. Публичная команда: её же исполняет реестр (палитра). */
export async function toggleThoughtActive(networkId: string, id: string): Promise<void> {
  try {
    const thought = await etn.thoughts.get(networkId, id);
    if (thought.is_protected && thought.is_root) {
      notice(t('contextMenu.homeThoughtCannotDeaktivirovat'));
      return;
    }
    await etn.thoughts.update(networkId, id, { active: !thought.active }, thought.version);
    // Own event arrives asynchronously (B1) — drop the cached ref
    // so the refreshed zones re-resolve the thought and repaint the dim state.
    invalidateRef(id);
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('contextMenu.editActive'), err);
  }
}

/** Changes the thought type. */
async function changeType(networkId: string, id: string, typeId: string | null): Promise<void> {
  try {
    const thought = await etn.thoughts.get(networkId, id);
    await etn.thoughts.update(networkId, id, { type_id: typeId }, thought.version);
    // Шаблон комментария типа (08-ui-spec.md §8.1): применяется к пустому
    // постоянному комментарию ДО reconcile фокуса — scheduleRefresh ниже
    // обновляет версию мысли в store, редактор (если открыт на этой мысли)
    // перестраивается и фетчит список комментариев; без упорядочивания фетч
    // обгонял создание шаблона и поле оставалось пустым (гонка, e477173f).
    await applyCommentTemplateIfEmpty(networkId, id, typeId);
    // The type drives the cloud icon/colours — drop the stale cached ref so
    // the next refresh resolves the new style instead of the old one.
    invalidateRef(id);
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('contextMenu.editType'), err);
  }
}

/**
 * Prompts for a new emoji icon. Публичная команда: её же исполняет реестр
 * действий (палитра команд).
 */
export async function changeThoughtIcon(networkId: string, id: string): Promise<void> {
  const current = await etn.thoughts.get(networkId, id).catch(() => null);
  const value = await promptDialog(t('contextMenu.editIcon'), t('contextMenu.emodzi'), current?.icon ?? '');
  if (value === null) return;
  try {
    const thought = await etn.thoughts.get(networkId, id);
    const patch = { icon: value.trim() === '' ? null : value.trim(), icon_kind: 'emoji' as const };
    const updated = await etn.thoughts.update(networkId, id, patch, thought.version);
    // The menu is reachable from every thought representation (canvas clouds,
    // pinned chips, structures clouds, selection rows) — reflect the new icon
    // in all of them at once, not just on the canvas (fixes/045, same class
    // as the attachments-tab «Назначить иконкой мысли» command).
    reflectThoughtUpdate(updated, patch as Record<string, unknown>);
  } catch (err) {
    errorDialog(t('contextMenu.editIcon'), err);
  }
}

/**
 * Captures the thought the user clicked "Copy" on into the in-memory
 * clipboard (workplan L26). The full snapshot — title, synonyms, style,
 * type tag, permanent comment, property values, attachments — is fetched
 * lazily, so a click feels instant even on a thought with many attachments.
 */
async function copyThought(
  target: { id: string; title: string },
  networkId: string,
): Promise<void> {
  try {
    const thought = await etn.thoughts.get(networkId, target.id);
    const deps = makeSnapshotDeps(networkId);
    await buildSingleThoughtSnapshot(thought, deps);
    notice(t('app.skopirovano', thought.title));
  } catch (err) {
    errorDialog(t('listActions.copy'), err);
  }
}

/** Thin context-menu wrapper around the clipboard paste helper. */
async function pasteThoughtsTo(networkId: string, targetId: string): Promise<void> {
  void networkId; // the helper pulls the current network from store state.
  await pasteThoughtsToClipboard(targetId);
  scheduleRefresh();
}

/** Build a SnapshotDeps bound to the current renderer / network. */
function makeSnapshotDeps(networkId: string): SnapshotDeps {
  const typeNames = new Map<string | null, string | null>();
  for (const t of store.state.thoughtTypes) {
    typeNames.set(t.id, t.name);
  }
  const linkTypeNames = new Map<string | null, { name_forward: string | null; name_reverse: string | null }>();
  for (const t of store.state.linkTypes) {
    linkTypeNames.set(t.id, { name_forward: t.name_forward, name_reverse: t.name_reverse });
  }
  const sourceName = store.state.networkList.find((n) => n.id === networkId)?.display_name;

  // Cache for `property_id → key` lookups. The PropertyValue DTO carries
  // only the id, so we resolve the key through the type's effective
  // property list. Each thought type is looked up at most once.
  const propertyKeyCache = new Map<string, string>();
  async function resolvePropertyKeys(thought: { type_id: string | null }): Promise<Map<string, string>> {
    if (thought.type_id === null) return new Map();
    const cached = propertyKeyCache.get(thought.type_id);
    if (cached !== undefined) return new Map(Object.entries(JSON.parse(cached) as Record<string, string>));
    try {
      const defs = await etn.types.listTypeProperties(networkId, 'thought_type', thought.type_id);
      const map = new Map<string, string>();
      // Ключ — реестровый id свойства (`property_id`), а не id строки привязки
      // (`type_properties.id`) — у легаси-привязок они разошлись (баг 7d094c26).
      for (const def of defs) map.set(def.property_id, def.key);
      propertyKeyCache.set(thought.type_id, JSON.stringify(Object.fromEntries(map)));
      return map;
    } catch {
      return new Map();
    }
  }

  return {
    sourceNetworkId: networkId,
    ...(sourceName !== undefined ? { sourceNetworkName: sourceName } : {}),
    getThought: (id) =>
      etn.thoughts.get(networkId, id).catch(() => null),
    getPermanentComment: async (thoughtId) => {
      const list = await etn.comments.list(networkId, 'thought', thoughtId).catch(() => []);
      const perm = list.find((c) => c.kind === 'permanent');
      if (perm === undefined) return null;
      return { title: perm.title, body_md: perm.body_md };
    },
    getProperties: async (thoughtId) => {
      const thought = await etn.thoughts.get(networkId, thoughtId).catch(() => null);
      if (thought === null) return {};
      const [values, keys] = await Promise.all([
        etn.properties.get(networkId, 'thought', thoughtId).catch(() => []),
        resolvePropertyKeys(thought),
      ]);
      const out: Record<string, unknown> = {};
      for (const v of values) {
        // Свойства-связи приходят формой LinkPropertyValues (без .value) —
        // в шаблоны подставляются только скаляры.
        if ('values' in v) continue;
        const key = keys.get(v.property_id);
        if (key === undefined) continue;
        out[key] = v.value;
      }
      return out;
    },
    getAttachments: async (thoughtId) => {
      const list = await etn.attachments.list(networkId, 'thought', thoughtId).catch(() => []);
      return list.map((a) => ({
        kind: a.kind,
        url: a.url,
        file_path: a.file_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        title: a.title,
        description: a.description,
      }));
    },
    getLinksForThought: async (thoughtId) => {
      const grouped = await etn.links.listByThought(networkId, thoughtId, true).catch(() => null);
      if (grouped === null) return [];
      const all = [
        ...grouped.by_type.flatMap((g) => g.items.map((i) => i.link)),
        ...grouped.untyped_parents.map((u) => u.link),
        ...grouped.untyped_children.map((u) => u.link),
      ];
      return all.map((l) => ({
        id: l.id,
        source_id: l.source_id,
        target_id: l.target_id,
        type_id: l.type_id,
        color: l.color,
        style: l.style,
        width: l.width,
        active: l.active,
      }));
    },
    getThoughtTypeName: (typeId) => typeNames.get(typeId ?? null) ?? null,
    getLinkTypeNames: (typeId) => linkTypeNames.get(typeId ?? null) ?? null,
  };
}

/**
 * Opens the two-phase delete dialog for a thought (08-ui-spec.md §5a.1). Shared
 * by the canvas thought menu and the editor's links group.
 */
export async function deleteThought(
  networkId: string,
  target: { id: string; title: string },
): Promise<void> {
  await openThoughtDeleteDialog(networkId, target);
}

/**
 * «Смотреть события»: переход в ленту «События» с отбором по сущности
 * (сценарий 7a1a354b, шаг 3). Публичная команда — её же исполняет реестр
 * действий (палитра команд).
 */
export async function showThoughtEvents(id: string, title: string): Promise<void> {
  const { showActivityForEntity } = await import('../screens/activity/activity.js');
  // Сначала отложенный фильтр, потом переключение вида: инициализация ленты
  // иначе успела бы перезаписать его сохранённым снимком.
  showActivityForEntity(id, title);
  const { setActiveView } = await import('../screens/active-view.js');
  setActiveView('activity');
}

/**
 * Moves a thought to the given slot in its zone's manual order
 * (08-ui-spec.md §2.6, §2.7). Called by the «Изменить порядок» submenu rows
 * for the four actions — make-first, shift-back, shift-forward, make-last —
 * each of which passes the appropriate absolute `toIndex`. The caller is
 * responsible for gating on `sort=manual` and on the position condition; this
 * function bails out only when the move is a no-op or the focus is gone.
 */
async function moveInZone(
  networkId: string,
  id: string,
  dir: OrderableDir,
  toIndex: number,
): Promise<void> {
  const focus = store.state.focus;
  if (focus === null) return;
  const list = dir === 'parents' ? focus.parents : focus.children;
  const ids = [...new Set(list.map((n) => n.id))];
  const index = ids.indexOf(id);
  if (index < 0) return;
  const clamped = Math.max(0, Math.min(ids.length - 1, toIndex));
  if (clamped === index) return;
  ids.splice(index, 1);
  ids.splice(clamped, 0, id);
  try {
    // Точка согласования порядка зоны (`lib/layer-resync.ts`, ошибка 9f2bbf95):
    // явная перестановка не должна быть перезаписана отложенной инициализацией.
    await setZoneOrderExplicit(networkId, focus.focused.id, dir, ids);
    await etn.thoughts.setFocusPreferences(networkId, focus.focused.id, {
      dir,
      sort: 'manual',
      order: 'asc',
    });
    // Mirror drag-cloud.ts: arm the FLIP animation so the refreshed zone
    // shifts its clouds to their new positions instead of snapping.
    requestZoneAnimation();
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('contextMenu.editOrder'), err);
  }
}

// ---------------------------------------------------------------------------
// Zone sort menu
// ---------------------------------------------------------------------------

/** Вход сборки контекстного меню зоны — снимки, снятые при его открытии. */
export interface ZoneMenuInput {
  networkId: string;
  dir: ZoneDir;
  /** Мысль в фокусе на момент открытия: команды адресуют именно её зону. */
  focusId: string;
  focusTitle: string;
  /** Действующая сортировка зоны — пометка строки подменю (08-ui-spec.md §2.7). */
  currentSort: { sort: SortKind; order: SortOrder };
  /**
   * Нижняя зона показывает результат отбора: порядок принадлежит прогону,
   * подменю сортировки недоступно (ошибка 119b314f).
   */
  viewResultActive: boolean;
  /** Снимок состава зоны — доступность массовых команд (задача 10f61d81). */
  bulk: ZoneBulkSnapshot;
  /** Текущее выделение — вторая половина доступности массовых команд. */
  selection: readonly string[];
}

/**
 * Собирает пункты контекстного меню зоны: «Добавить мысль» (L19),
 * массовые команды выделения (задача 10f61d81) и подменю «Сортировка».
 * Чистая относительно DOM/меню — всё состояние приходит во входе, поэтому
 * доступность пунктов проверяется юнит-тестами без холста.
 */
export function buildZoneMenuItems(input: ZoneMenuInput): MenuItem[] {
  const { networkId, dir, focusId, focusTitle, currentSort, viewResultActive } = input;
  const manual = dir !== 'siblings';
  const sortItem = (
    caption: string,
    sort: 'alpha' | 'created' | 'viewed',
    order: 'asc' | 'desc',
  ): MenuItem =>
    menuChoice(
      caption,
      currentSort.sort === sort && currentSort.order === order,
      () => void setZoneSort(networkId, focusId, dir, sort, order),
    );

  // «Добавить мысль» (L19) lives only in the parents/children zones: the zone
  // itself tells the direction; the siblings zone has no unambiguous anchor.
  const addItem: MenuItem[] =
    dir === 'siblings'
      ? []
      : [
          menuAction(t('contextMenu.addThought'), () =>
            openAddDialog({
              anchorId: focusId,
              anchorTitle: focusTitle,
              direction: dir === 'parents' ? 'parent' : 'child',
            }),
          ),
        ];

  // Массовые команды зоны (задача 10f61d81): «все» — весь состав зоны по её
  // счётчику, включая недогруженные страницы. Без `actionId`: у команд нет
  // клавиатурного сочетания, а реестр действий выражает только сочетания.
  const availability = zoneBulkAvailability(input.bulk, input.selection);
  const bulkItems: MenuItem[] = [
    menuAction(
      t('contextMenu.zoneBulkAddAll'),
      () => void runZoneBulk('add', dir, focusId),
      { disabled: !availability.add },
    ),
    menuAction(
      t('contextMenu.zoneBulkRemoveAll'),
      () => void runZoneBulk('remove', dir, focusId),
      { disabled: !availability.remove },
    ),
  ];

  return [
    ...addItem,
    ...bulkItems,
    // View result owns the order (см. описание viewResultActive выше) —
    // показываем заглушку подменю, чтобы сразу было видно, что режим
    // сменился. Подменю недоступно, пока в фокусе активен отбор.
    menuSubmenu(
      t('contextMenu.sort'),
      viewResultActive
        ? [menuAction(t('contextMenu.orderZadaetsyaOtborom'), undefined, { disabled: true })]
        : [
            sortItem(t('contextMenu.byAlfavituAsc'), 'alpha', 'asc'),
            sortItem(t('contextMenu.byAlfavituDesc'), 'alpha', 'desc'),
            sortItem(t('contextMenu.byDateCreateAsc'), 'created', 'asc'),
            sortItem(t('contextMenu.byDateCreateDesc'), 'created', 'desc'),
            sortItem(t('contextMenu.byDateProsmotraAsc'), 'viewed', 'asc'),
            sortItem(t('contextMenu.byDateProsmotraDesc'), 'viewed', 'desc'),
            menuChoice(t('contextMenu.ruchnoy'), currentSort.sort === 'manual', () => {
              if (manual) void setZoneSort(networkId, focusId, dir, 'manual', 'asc');
            }, { disabled: !manual }),
          ],
      { disabled: viewResultActive },
    ),
  ];
}

/**
 * «Добавить все к выделению» / «Удалить все из выделения» (задача 10f61d81).
 *
 * Полный состав зоны собирается страницами в холсте (`collectZoneFull`,
 * all-or-nothing): ошибка любой страницы выбрасывается — тогда выделение не
 * меняется, а тост предлагает повтор. Успешный сбор запоминается холстом, и
 * пункт «Добавить все» гаснет, пока состав зоны не изменится.
 *
 * «Удалить все» снимает только id зоны — выделенное в других зонах остаётся.
 * Отмены нет, поэтому число фактически снятых мыслей сообщается в статусбаре.
 */
async function runZoneBulk(
  action: 'add' | 'remove',
  dir: ZoneDir,
  expectedFocusId: string,
): Promise<void> {
  const hook = bulkSelectionHook;
  if (hook === null) return;
  await runZoneBulkCommand(action, {
    // null — сбор отменён (сменились фокус/сеть/режим отбора) или уже идёт:
    // выделение не меняется, повторный пункт меню в это время недоступен.
    collect: () => collectZoneFull(dir, expectedFocusId),
    selection: () => store.state.selection,
    add: hook.add,
    remove: hook.remove,
    report: (message) => {
      if (message.kind === 'failed') {
        notice(
          t(
            message.action === 'add'
              ? 'contextMenu.zoneBulkAddFailed'
              : 'contextMenu.zoneBulkRemoveFailed',
            errText(message.error),
          ),
          'error',
          toastAction(t('contextMenu.zoneBulkRetry'), message.retry),
        );
        return;
      }
      notice(
        t(
          message.kind === 'added'
            ? 'contextMenu.zoneBulkAdded'
            : 'contextMenu.zoneBulkRemoved',
          message.count,
        ),
      );
    },
  });
}

/** Opens the zone context menu (add thought — L19; sorting, 08-ui-spec.md §2.7). */
export function showZoneContextMenu(event: MouseEvent, dir: ZoneDir): void {
  const networkId = store.state.networkId;
  const focus = store.state.focus;
  if (networkId === null || focus === null) return;
  // When the focus has an active view filter, the children zone shows the
  // view's run result, not real children. «Добавить мысль» stays usable
  // because adding a child of the focus is independent of the view result.
  const viewResultActive =
    dir === 'children' && getStripActiveMode().kind === 'view';
  showMenuAt(
    event.clientX,
    event.clientY,
    buildZoneMenuItems({
      networkId,
      dir,
      focusId: focus.focused.id,
      focusTitle: focus.focused.title,
      currentSort: focus.sorts[dir],
      viewResultActive,
      // Снимок состава зоны — на момент открытия меню: пока меню открыто,
      // состав мог измениться (realtime), но команда обязана отвечать на тот
      // вопрос, который пользователь видел (доступность пересчитывается при
      // следующем открытии; ход сбора сам cancellable по фокусу/сети).
      bulk: getZoneBulkSnapshot(dir),
      selection: store.state.selection,
    }),
  );
}

/** Applies a zone sort preference and refreshes the zone. */
async function setZoneSort(
  networkId: string,
  focusId: string,
  dir: ZoneDir,
  sort: 'manual' | 'alpha' | 'created' | 'viewed',
  order: 'asc' | 'desc',
): Promise<void> {
  // Manual ordering is always ascending — there is no semantic meaning to a
  // reversed manual list (08-ui-spec.md §2.7). Normalise here so accidental
  // callers (or future UI) cannot leak `desc` through to the server, which
  // would reject it with VALIDATION_ERROR.
  const effectiveOrder: 'asc' | 'desc' = sort === 'manual' ? 'asc' : order;
  try {
    // First-time switch to manual: initialise user_focus_order with the
    // currently visible order. Without this, every neighbour has
    // manual_position === null (no row in user_focus_order yet), the visual
    // indicator (.cloud-pos, 08-ui-spec.md §2.2) is hidden for all of them,
    // and the user sees no numbering at all — looking as if the feature is
    // broken. By committing the current zoneOrder up-front we get positions
    // 0..N-1 (via setFocusOrder's replace semantics, 02-data-model.md §3.10.4)
    // and the indicators appear immediately after refresh.
    if (sort === 'manual' && (dir === 'parents' || dir === 'children')) {
      const currentOrder = store.state.zoneOrder[dir];
      if (currentOrder.length > 0) {
        // Та же точка согласования, что у явных перестановок: порядок зоны
        // пишется через очередь (`lib/layer-resync.ts`, ошибка 9f2bbf95).
        await setZoneOrderExplicit(networkId, focusId, dir, currentOrder);
      }
    }
    await etn.thoughts.setFocusPreferences(networkId, focusId, {
      dir: dir as FocusDir,
      sort,
      order: effectiveOrder,
    });
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('contextMenu.sort'), err);
  }
}

// ---------------------------------------------------------------------------
// Drag-reorder (manual order)
// ---------------------------------------------------------------------------

/** Wires HTML5 drag-reorder on orderable zones (parents/children). */
export function wireCloudReorder(
  zone: HTMLElement,
  dir: OrderableDir,
  cloudEls: () => HTMLElement[],
): void {
  zone.addEventListener('dragstart', (event) => {
    const cloud = (event.target as HTMLElement).closest<HTMLElement>('.cloud');
    if (cloud === null) return;
    const id = cloud.dataset['id'];
    if (id === undefined) return;
    const transfer = event.dataTransfer;
    if (transfer !== null) {
      transfer.setData('text/plain', `${dir}:${id}`);
      transfer.effectAllowed = 'move';
    }
  });

  zone.addEventListener('dragover', (event) => {
    const transfer = event.dataTransfer;
    if (transfer !== null) {
      if (!transfer.types.includes('text/plain')) return;
      event.preventDefault();
      transfer.dropEffect = 'move';
    }
  });

  zone.addEventListener('drop', (event) => {
    const payload = event.dataTransfer?.getData('text/plain') ?? '';
    const [dirFrom, id] = payload.split(':') as [string | undefined, string | undefined];
    if (dirFrom === undefined || id === undefined || dirFrom !== dir) return;
    event.preventDefault();
    const ids = cloudEls()
      .map((cloud) => cloud.dataset['id'])
      .filter((cloudId): cloudId is string => cloudId !== undefined);
    // Dropped at the end (empty zone area) keeps the current position.
    const over = (event.target as HTMLElement).closest<HTMLElement>('.cloud');
    if (over === null) return;
    const overId = over.dataset['id'];
    if (overId === undefined) return;
    const from = ids.indexOf(id);
    const to = ids.indexOf(overId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    void commitOrder(dir, ids);
  });
}

/** Commits a manual order for a zone. */
async function commitOrder(dir: OrderableDir, ids: string[]): Promise<void> {
  const networkId = requireNetworkId();
  const focus = store.state.focus;
  if (focus === null) return;
  try {
    // Порядок зоны — через общую очередь записей (ошибка 9f2bbf95).
    await setZoneOrderExplicit(networkId, focus.focused.id, dir, ids);
    await etn.thoughts.setFocusPreferences(networkId, focus.focused.id, {
      dir,
      sort: 'manual',
      order: 'asc',
    });
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('contextMenu.editOrder'), err);
  }
}
