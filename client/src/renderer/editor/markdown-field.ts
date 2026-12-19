/**
 * A reusable markdown view/edit field (08-ui-spec.md §6.4, §6.6).
 *
 * Shows server-rendered HTML by default; a double-click switches to a
 * CodeMirror 6 markdown editor (task M2). Leaving the field (blur) commits the
 * change through `onSave` (which returns the freshly rendered HTML) and
 * returns to the view; `Esc` cancels, restoring the previous text.
 *
 * With `sourceMapView` the view is rendered by the single `@etn/markdown`
 * renderer with source-position annotations, so a double-click enters editing
 * with the caret (and the double-clicked word's selection) at the click place
 * (task 189da39e, ADR ee4e721b).
 *
 * `onSave` may be omitted (e.g. a "new" form whose text is committed together
 * with the rest of the dialog): blur then just switches back to the view.
 */

import { EditorView } from '@codemirror/view';
import { EditorState, type Extension } from '@codemirror/state';
import type { Attachment, Comment, MentionsScanThought } from '@etn/shared';
import {
  MD_SOURCE_START_ATTR,
  parseTransclusions,
  renderMarkdown,
  sourceOffsetFromCaret,
  taskLineBodyStart,
  TRANSCLUSION_BLOCK_CLASS,
  TRANSCLUSION_DEPTH_ATTR,
  TRANSCLUSION_MARKER_PREFIX,
  TRANSCLUSION_SECTION_ATTR,
  TRANSCLUSION_SOURCE_ATTR,
  type SourceMapNode,
} from '@etn/markdown';

import { requireNetworkId } from '../app.js';
import {
  canSave,
  clearSourceDrafts,
  createSourceDraftMirror,
  findSourceDraft,
  offlineNotice,
  type DraftMirror,
} from '../drafts.js';
import { invalidateQueries, onRoutedRealtimeEvent, queryKeys } from '../lib/live/index.js';
import { div, el, errText, renderHtml } from '../lib/dom.js';
import { t } from '../lib/i18n.js';
import { etn } from '../lib/etn.js';
import { FLUSH_LIVE_EDITS_EVENT } from '../lib/field-exit.js';
import { wireCommentLinksInDom } from '../lib/hover-preview.js';
import {
  guardMenuFocus,
  showMenuAt,
  menuAction,
  MENU_SEPARATOR,
  type MenuItem,
} from '../lib/menu.js';
import {
  actionEventMatches,
  pushKeyOverlay,
  type KeyOverlayHandle,
} from '../lib/keymap.js';
import { notice } from '../lib/notice.js';
import { isInsidePopover, watchOutsideTap } from '../lib/ui/popover.js';
import { fieldLengthHint, type FieldLengthHintOptions } from '../lib/ui/field.js';
import { codePointLength } from '../lib/text.js';
import { isInsideSuggestDropdown } from '../lib/suggest-dropdown.js';
import { bindWikiCreateContext } from '../lib/wiki-create-context.js';
import {
  buildCommentMenuItems,
  buildCommentToolbar,
  buildCommentViewMenuItems,
  COMMENT_VIEW_WRITE_COMMANDS,
  commentViewMenuDisabled,
  createCommentModeActions,
  enterCommentEdit,
  pushCommentCommandHost,
  registerCommentActions,
  registerCommentCommand,
  runCommentCommand,
  type CommentCommandHost,
} from './comment-commands.js';
import { commentFieldKeymapExtension } from './comment-format.js';
import { createViewCommentCommandHost } from './comment-view-actions.js';
import { commentThoughtInsertDisabled, commentThoughtInsertMenuItems } from './comment-thought-insert.js';
import { insertPublicationMenuItem } from './comment-publication-insert.js';
import { showInsertImageDialog, type InsertResourceResult } from './insert-image-dialog.js';
import {
  collapseScopeExtension,
  commentCollapseExtension,
  commentViewSectionAt,
  createCommentCollapseState,
  decorateCommentView,
  transclusionCollapseOwnerKey,
  type CommentCollapseState,
} from './comment-collapse.js';
import { createCommentSearch } from './comment-search.js';
import { registerCommentField } from './comment-source.js';
import { createMdEditor, type MdEditor, type MdEditorSnapshot } from './md-editor.js';
import { wireTaskCheckboxes } from './task-checkbox-toggle.js';
import { markOverdueTaskItems } from './task-lines-view.js';
import type { TaskHintContext } from './md-live.js';
import { annotateMentions, resolveMentionsExcludeThoughtId } from './mentions-annotate.js';
import { renderMermaidBlocks } from './md-mermaid.js';
import {
  commitTransclusionEdit,
  dirtyBlockSaves,
  blockEditorHostExtension,
  decorateViewTransclusionChips,
  decorateViewTransclusionLocks,
  defaultTransclusionLoader,
  parseBlockEditorKey,
  reportCommitFailures,
  transclusionInternals,
  transclusionLabels,
  transclusionEventSourceId,
  TransclusionLockSet,
  transclusionSourceIds,
  wireViewTransclusionLocks,
  type TransclusionBlockSave,
} from './transclusion.js';
import { NestedEditorStore, blockEditorStoreFacet } from './transclusion-nested.js';
import { resolveWikiLinksInDom } from './wiki-link-resolver.js';
import { wireWikiLinkKeys } from './wiki-link.js';
import {
  buildCommentPasteLinks,
  getClipboard,
  systemClipboardMatchesText,
} from '../canvas/clipboard.js';
import { store } from '../state.js';
import { applyMdZoomAction, persistMdZoom, wireMdZoomWheel } from './md-zoom.js';
import { bindFocusKeyContext } from './field-keys.js';
import { MARKDOWN_ZOOM_SCOPE } from '../lib/action-registry.js';

/** Owner entity for pasted-image attachments ('thought' | 'link' | 'publication'). */
export interface AttachmentsOwner {
  ownerType: 'thought' | 'link' | 'publication';
  ownerId: string;
}

/**
 * Пункт контекстного меню «Вставить картинку…» для поля с владельцем вложений;
 * `null` — владельца нет, пункта нет (вставлять некуда). Пункт обязан нести
 * `actionId`: по нему общий словарь меню (`lib/menu.ts`) рисует колонку
 * действующего сочетания, а исполнение идёт зарегистрированной командой
 * `comment.insertImage` (ошибка eb49417c). Вынесено из сборки extras, чтобы
 * контракт пункта проверялся юнит-тестом поведенчески.
 */
export function insertImageMenuItem(host: CommentCommandHost): MenuItem | null {
  if ((host.getAttachmentsOwner?.() ?? null) === null) return null;
  return menuAction(
    t('comment.cmd.insertImage'),
    () => {
      runCommentCommand('comment.insertImage', host);
    },
    { actionId: 'comment.insertImage' },
  );
}

/**
 * Непустой шаблон комментария типа мысли-владельца либо `null` — единая точка
 * условия «Вставить текст шаблона из типа мысли» (ошибка d90a5e64): по нему
 * строятся пункт меню, обработка команды и признак доступности в палитре.
 */
export function commentInsertTemplateText(host: CommentCommandHost): string | null {
  const template = host.getInsertTemplate?.() ?? null;
  return template !== null && template.trim() !== '' ? template : null;
}

/**
 * Пункт контекстного меню «Вставить текст шаблона из типа мысли»; `null` —
 * шаблона нет, пункта нет (прежнее поведение меню). Пункт несёт `actionId`
 * (ошибка d90a5e64), исполнение — запись реестра `comment.insertTemplate`.
 */
export function insertTemplateMenuItem(host: CommentCommandHost): MenuItem | null {
  if (commentInsertTemplateText(host) === null) return null;
  return menuAction(
    t('comment.cmd.insertTemplate'),
    () => {
      runCommentCommand('comment.insertTemplate', host);
    },
    { actionId: 'comment.insertTemplate' },
  );
}

/** Internal control surface of a built field (WeakMap keyed by root). */
interface MarkdownFieldHandle {
  showEdit(md?: string): void;
  set(md: string, html: string): void;
  /**
   * Заменить ЧЕРНОВИК правки, не выдавая его за сохранённый снапшот: поле
   * остаётся «грязным», `Ctrl+Enter` сохранит содержимое. Нужно построчному
   * слиянию черновика записи с внешней правкой (0.16.1, задача `b36a3d49`).
   */
  replaceDraft(md: string): void;
  /** Текущий markdown поля: текст правки, если поле в правке, иначе снапшот. */
  value(): string;
  /**
   * Переключает поле в правку и ставит каретку: по вхождению `findText` в
   * исходнике markdown (вхождение выделяется — слово, кликнутое в ленте
   * публикаций, остаётся выделенным), а если его нет — в начало документа.
   * Нужно двойному клику по тексту публикации (задача ea1b5f14, пункт 4;
   * уточнено задачей 189da39e): точный офсет рендер-узла ленты к markdown
   * недостижим — курсор идёт по вхождению кликнутого слова.
   */
  focusAt(findText?: string): void;
  /**
   * Переключает поле в правку и ставит каретку по ТОЧНОМУ диапазону исходника
   * (задача 59774016): двойной клик по слову в ленте публикаций резолвится в
   * смещение `body_md` общим `sourceOffsetFromCaret`, поэтому вхождение под
   * кликом сохраняется даже при повторах слова (в отличие от {@link focusAt},
   * который берёт первое вхождение текста).
   */
  focusAtSelection(selection: MdSourceSelection): void;
  /**
   * Отменяет правку и возвращает просмотр (Esc из группы единой правки, когда
   * жест пришёл из заголовка записи, а не из самого поля). Ничего не делает,
   * если поле не в правке.
   */
  cancel(): void;
  /**
   * Переводит DOM-фокус в редактор УЖЕ ОТКРЫТОЙ правки, не двигая каретку и не
   * коммитя текст: вход «Перейти в комментарий», когда поле уже правится
   * (задача fd1ed139, п. 3 DoD). `false` — поле не в правке, фокусировать
   * нечего.
   */
  focusEditor(): boolean;
  /**
   * Записывает правку и возвращает просмотр (Ctrl+Enter/«Записать» из группы
   * единой правки, когда жест пришёл из заголовка). Ничего не делает, если поле
   * не в правке.
   */
  commit(): void;
  /**
   * Переводит фокус в правку и ставит каретку в НАЧАЛО документа, не
   * пересоздавая редактор (Enter в заголовке единой правки): набранный текст
   * сохраняется.
   */
  focusStart(): void;
  /**
   * Переключает поле в правку и ставит каретку в НАЧАЛО строки `lineNo`
   * (с нуля) — переход «Открыть источник» строки задачи из панели «Дневника»
   * (0.16.1, задача `cfb8cb72`, пункт 3). Номер строки адресует `body_md`
   * записи: панель и карточка знают строку задачи, а её смещение в исходнике
   * считает само поле.
   */
  focusLineStart(lineNo: number): void;
  /**
   * Переключает поле в правку и ставит каретку ПОСЛЕ маркера задачи
   * (`- [ ] `) строки `lineNo` (0.16.1, пачка 3, пункт 1): переход «Открыть
   * источник» задачи постоянного комментария — сразу к тексту задачи.
   */
  focusTaskLine(lineNo: number): void;
  /**
   * «Вставить ссылку на <мысль>» из меню авто-подсветки упоминания: заменяет
   * первое вхождение `matchedText` в исходнике на wiki-ссылку и сохраняет (см.
   * {@link insertMentionLink}). Нужно, когда меню упоминания отрисовано НЕ самим
   * полем — на статичном просмотре `body_html` (лента «Дневника», ошибка
   * `616207a9`), а запись ссылки должна идти тем же единственным путём, что и у
   * поля.
   */
  insertMentionLink(thought: MentionsScanThought, matchedText: string): void;
  /**
   * Поле снимается с документа вместе с панелью/вкладкой: отпускает
   * ГЛОБАЛЬНЫЕ слушатели поля (нажатие вне). Без этого правка, оставшаяся
   * открытой после сбоя записи, коммитила бы на КАЖДОЕ нажатие по интерфейсу
   * уже снятого поля — вечный цикл ошибки «a permanent comment already exists»
   * (ошибка ecdb2e7a).
   */
  dispose(): void;
}

/**
 * Диапазон исходника markdown, который надо выделить при входе в правку
 * (позиции каретки для CodeMirror 6). `anchor` — начало, `head` — конец.
 */
export interface MdSourceSelection {
  anchor: number;
  head: number;
}

/**
 * Вложенный блок трансклюзии внутри развёрнутого блока верхнего уровня
 * (ошибка 5ecb9f0b): диапазон в развёрнутом тексте. Любая вложенность (глубина
 * ≥ 2) целиком лежит внутри такого диапазона, поэтому глубже иерархию хранить
 * не нужно.
 */
export interface NestedChunkRange {
  expStart: number;
  expEnd: number;
}

/**
 * Один отрезок карты смещений просмотра с трансклюзиями (ошибки 0fdd8c86,
 * 5ecb9f0b). `expStart`/`expEnd` — диапазон в развёрнутом тексте (в его
 * координатах рендерер размечает позиции), `srcStart` — соответствующая позиция
 * исходника `body_md`. Для развёрнутого блока трансклюзии (`chunk: true`)
 * позиция внутри отрезка не имеет 1:1-соответствия: клик по нему входит в
 * правку на саму ссылку-трансклюзию (`srcStart` — её начало).
 *
 * `nested` — диапазоны ВЛОЖЕННЫХ блоков внутри этого блока. Их текст приходит
 * из исходника другой мысли, и позиции для него в `body_md` поля не существует
 * (позиция ссылки в исходнике контейнера невосстановима из развёртки — ссылка
 * трансклюзии в развёрнутом тексте заменена блоком). Такие позиции карта не
 * переводит: клик внутри вложенного блока не схлопывается на внешнюю ссылку.
 */
export interface ViewOffsetSegment {
  expStart: number;
  expEnd: number;
  srcStart: number;
  chunk?: boolean;
  nested?: readonly NestedChunkRange[];
}

/** Карта «развёрнутый текст просмотра → исходник body_md». */
export interface ViewOffsetMap {
  segments: readonly ViewOffsetSegment[];
}

/** Граница маркерной строки трансклюзии в развёрнутом тексте. */
const VIEW_CHUNK_MARKER_RE = new RegExp(
  `^<!--\\s*${TRANSCLUSION_MARKER_PREFIX}\\s+(begin|end|skip|missing)\\b`,
);

/** Границы развёрнутого блока трансклюзии в тексте развёртки. */
interface ChunkBounds {
  /** Конец блока (эксклюзивно), с учётом замыкающего перевода строки. */
  expEnd: number;
  /** Начало внутреннего текста блока (после строки `begin`), либо `end` для пропуска. */
  interiorStart: number;
  /** Конец внутреннего текста перед строкой `end`, либо `end` для пропуска. */
  interiorEnd: number;
}

/**
 * Границы развёрнутого блока трансклюзии, начинающегося в `start` (позиция сразу
 * после предыдущего неразвёрнутого фрагмента). Парсит уже готовые маркеры
 * `etn:transclusion` (ADR 85a7a01e), которые кладёт в текст развёртка: `begin`
 * сбалансирован парным `end` (счёт по строкам), `missing`/`skip` — одна строка.
 * Возвращает и внутренний диапазон блока (`begin`…`end`), чтобы найти внутри
 * вложенные трансклюзии (ошибка 5ecb9f0b). `null` — маркер не распознан (карту
 * строить нельзя).
 */
function transclusionChunkBounds(
  expanded: string,
  start: number,
  ref: { start: number; end: number },
  raw: string,
): ChunkBounds | null {
  let i = start;
  // wrapBlock мог вставить ведущий перевод строки, когда ссылка не на границе строки.
  if (expanded[i] === '\n') i += 1;
  const lineEnd = expanded.indexOf('\n', i);
  const line = expanded.slice(i, lineEnd === -1 ? expanded.length : lineEnd);
  const head = VIEW_CHUNK_MARKER_RE.exec(line);
  if (head === null) return null;
  // Блок маркеров не несёт завершающего перевода строки (он идёт от самого
  // исходника); исключать надо только текст маркера.
  let end = lineEnd === -1 ? expanded.length : lineEnd;
  let interiorStart = i;
  let interiorEnd = i;
  if (head[1] === 'begin') {
    interiorStart = lineEnd === -1 ? expanded.length : lineEnd + 1;
    let depth = 0;
    let pos = i;
    for (;;) {
      const le = expanded.indexOf('\n', pos);
      const at = le === -1 ? expanded.length : le;
      const marker = VIEW_CHUNK_MARKER_RE.exec(expanded.slice(pos, at));
      if (marker !== null) {
        if (marker[1] === 'begin') depth += 1;
        else if (marker[1] === 'end' && (depth -= 1) === 0) {
          end = le === -1 ? expanded.length : le;
          // Между внутренним текстом и строкой `end` стоит вставленный `\n`.
          interiorEnd = pos > 0 ? pos - 1 : 0;
          break;
        }
      }
      if (le === -1) return null;
      pos = le + 1;
    }
  }
  // wrapBlock мог вставить замыкающий перевод строки.
  if (ref.end < raw.length && raw[ref.end] !== '\n' && expanded[end] === '\n') end += 1;
  return { expEnd: end, interiorStart, interiorEnd };
}

/**
 * Диапазоны вложенных блоков трансклюзии внутри внутреннего текста блока
 * верхнего уровня (ошибка 5ecb9f0b). Возвращает ВНЕШНИЕ вложенные блоки: любой
 * блок большей глубины лежит внутри одного из них, поэтому глубже не разбираем.
 * `missing`/`skip` — одна строка (`begin` без парного `end` не встречается).
 */
function nestedChunkRanges(expanded: string, from: number, to: number): NestedChunkRange[] {
  const ranges: NestedChunkRange[] = [];
  let pos = from;
  while (pos < to) {
    const nl = expanded.indexOf('\n', pos);
    const lineEnd = nl === -1 || nl > to ? to : nl;
    const marker = VIEW_CHUNK_MARKER_RE.exec(expanded.slice(pos, lineEnd));
    if (marker !== null && marker[1] !== 'end') {
      // Внешний вложенный блок: его конец — парный `end` для `begin` или конец
      // строки для `skip`/`missing`. Блоки большей глубины лежат внутри — после
      // него продолжаем сразу за его концом, чтобы не дублировать диапазоны.
      let end = lineEnd;
      if (marker[1] === 'begin') {
        let depth = 0;
        let scan = pos;
        for (;;) {
          const le = expanded.indexOf('\n', scan);
          const at = le === -1 || le > to ? to : le;
          const inner = VIEW_CHUNK_MARKER_RE.exec(expanded.slice(scan, at));
          if (inner !== null) {
            if (inner[1] === 'begin') depth += 1;
            else if (inner[1] === 'end' && (depth -= 1) === 0) {
              end = at;
              break;
            }
          }
          if (le === -1 || le > to) break;
          scan = le + 1;
        }
      }
      ranges.push({ expStart: pos, expEnd: end });
      const after = expanded.indexOf('\n', end);
      if (after === -1 || after + 1 >= to) break;
      pos = after + 1;
      continue;
    }
    if (lineEnd >= to) break;
    pos = lineEnd + 1;
  }
  return ranges;
}

/**
 * Строит карту смещений «развёрнутый текст просмотра → исходник» (ошибки
 * 0fdd8c86, 5ecb9f0b). Развёртка трансклюзий заменяет каждую ссылку-трансклюзию
 * блоком маркеров с текстом источника; неразвёрнутые фрагменты переносятся в
 * развёрнутый текст дословно, поэтому их позиции отображаются 1:1 (со сдвигом),
 * а блоки трансклюзий — в позицию ссылки. Вложенные блоки внутрь блока верхнего
 * уровня помечаются диапазонами `nested` — их текст принадлежит другой мысли и
 * в координатах `body_md` поля позиции не имеет. `null` — трансклюзий нет либо
 * развёрнутый текст не согласован с исходником (карта не строится, поле
 * откатывается к прежнему поведению).
 */
export function buildExpandedSourceMap(raw: string, expanded: string): ViewOffsetMap | null {
  const refs = parseTransclusions(raw);
  if (refs.length === 0) return null;
  const segments: ViewOffsetSegment[] = [];
  let src = 0;
  let exp = 0;
  for (const ref of refs) {
    const run = raw.slice(src, ref.start);
    if (expanded.slice(exp, exp + run.length) !== run) return null;
    if (run.length > 0) {
      segments.push({ expStart: exp, expEnd: exp + run.length, srcStart: src });
    }
    exp += run.length;
    const bounds = transclusionChunkBounds(expanded, exp, ref, raw);
    if (bounds === null) return null;
    const nested =
      bounds.interiorEnd > bounds.interiorStart
        ? nestedChunkRanges(expanded, bounds.interiorStart, bounds.interiorEnd)
        : [];
    segments.push({
      expStart: exp,
      expEnd: bounds.expEnd,
      srcStart: ref.start,
      chunk: true,
      nested,
    });
    exp = bounds.expEnd;
    src = ref.end;
  }
  if (expanded.slice(exp) !== raw.slice(src)) return null;
  if (src < raw.length) {
    segments.push({ expStart: exp, expEnd: expanded.length, srcStart: src });
  }
  return { segments };
}

/**
 * Переводит смещение в развёрнутом тексте просмотра в позицию исходника по
 * карте (ошибки 0fdd8c86, 5ecb9f0b). Позиция вне карты или внутри ВЛОЖЕННОГО
 * блока — `null`: вложенный текст приходит из исходника другой мысли, и позиции
 * для него в `body_md` поля не существует (клик не должен схлопываться на
 * внешнюю ссылку).
 */
export function mapViewOffsetToSource(map: ViewOffsetMap, offset: number): number | null {
  for (const segment of map.segments) {
    if (offset < segment.expStart) return null;
    if (offset >= segment.expEnd) continue;
    if (segment.chunk !== true) {
      return segment.srcStart + (offset - segment.expStart);
    }
    if (segment.nested !== undefined) {
      for (const nested of segment.nested) {
        if (offset >= nested.expStart && offset < nested.expEnd) return null;
      }
    }
    return segment.srcStart;
  }
  return null;
}

/**
 * Позиция ВНЕШНЕЙ ссылки-трансклюзии в исходнике поля для клика внутри
 * ВЛОЖЕННОГО блока развёртки (ошибка `23570aef`). Вложенный текст приходит из
 * источника другой мысли, поэтому `mapViewOffsetToSource` его позиции не знает
 * (ошибка `5ecb9f0b`); но клиент может определить, что клик попал во вложенный
 * блок (диапазон `nested`), и открыть правку блока вложенного источника — на
 * месте внешней ссылки, позицию которой и даёт эта функция.
 *
 * `null` — смещение вне развёрнутого блока или во внешней его части: там
 * действует прежнее поведение (`mapViewOffsetToSource`).
 */
export function outerRefStartForNested(map: ViewOffsetMap, offset: number): number | null {
  for (const segment of map.segments) {
    if (offset < segment.expStart) return null;
    if (offset >= segment.expEnd) continue;
    if (segment.chunk === true && segment.nested !== undefined) {
      for (const nested of segment.nested) {
        if (offset >= nested.expStart && offset < nested.expEnd) return segment.srcStart;
      }
    }
    return null;
  }
  return null;
}

/** Блок трансклюзии по DOM-обёртке (атрибуты разметки единого рендерера). */
export interface ViewTransclusionBlock {
  /** Id мысли-источника блока. */
  sourceId: string;
  /** Имя раздела источника, либо `null`. */
  section: string | null;
  /** Глубина вложенности (1 — внешний блок). */
  depth: number;
}

/**
 * Читает данные блока трансклюзии с DOM-обёртки `.md-transclusion` (ошибка
 * `23570aef`): источник, раздел и глубину. `null` — элемент не обёртка блока
 * или источник не размечен.
 */
export function transclusionBlockInfo(el: Element | null): ViewTransclusionBlock | null {
  if (el === null || typeof el.getAttribute !== 'function') return null;
  const sourceId = el.getAttribute(TRANSCLUSION_SOURCE_ATTR);
  if (sourceId === null || sourceId === '') return null;
  const depth = Number.parseInt(el.getAttribute(TRANSCLUSION_DEPTH_ATTR) ?? '', 10);
  return {
    sourceId,
    section: el.getAttribute(TRANSCLUSION_SECTION_ATTR),
    depth: Number.isFinite(depth) && depth > 0 ? depth : 1,
  };
}

/**
 * Позиция внешней ссылки в исходнике поля по DOM-предку вложенного блока —
 * запасной путь к `outerRefStartForNested`, когда разметки смещений нет:
 * поднимаемся до самого внешнего `.md-transclusion` и ищем ссылку контейнера
 * по источнику и разделу. `null` — внешний блок/ссылка не найдены.
 */
function outerRefStartFromDom(nestedEl: Element, md: string): number | null {
  let cur: Element | null = nestedEl;
  let outer: Element | null = null;
  while (cur !== null) {
    if (
      typeof cur.classList?.contains === 'function' &&
      cur.classList.contains(TRANSCLUSION_BLOCK_CLASS)
    ) {
      outer = cur;
    }
    cur = cur.parentElement ?? null;
  }
  const info = transclusionBlockInfo(outer);
  if (info === null) return null;
  const ref = parseTransclusions(md).find(
    (r) => r.sourceId === info.sourceId && r.section === info.section,
  );
  return ref?.start ?? null;
}

/**
 * Переводит выделение в просмотре (узлы и смещения DOM) в диапазон исходника
 * markdown через разметку позиций единого рендерера `@etn/markdown`
 * (`sourceOffsetFromCaret`, ADR ee4e721b). `map` — карта смещений для просмотра
 * с развёрнутыми трансклюзиями (ошибка 0fdd8c86): разметка идёт в координатах
 * развёрнутого текста, карта переводит их в исходник. `null` — узлы вне
 * размеченного рендера (просмотр без `sourceMap`): вызывающий откатывается к
 * прежнему поведению. Экспортируется для юнит-тестов (задача 189da39e).
 */
export function sourceRangeFromSelection(
  anchor: { node: Node | null; offset: number },
  focus: { node: Node | null; offset: number },
  map?: ViewOffsetMap,
): MdSourceSelection | null {
  if (anchor.node === null || focus.node === null) return null;
  const from = sourceOffsetFromCaret(anchor.node as unknown as SourceMapNode, anchor.offset);
  const to = sourceOffsetFromCaret(focus.node as unknown as SourceMapNode, focus.offset);
  if (from === null || to === null) return null;
  if (map !== undefined) {
    const anchorSource = mapViewOffsetToSource(map, from);
    const focusSource = mapViewOffsetToSource(map, to);
    if (anchorSource === null || focusSource === null) return null;
    return { anchor: anchorSource, head: focusSource };
  }
  return { anchor: from, head: to };
}

/**
 * Выделение DOM-просмотра → диапазон исходника с учётом карты развёрнутых
 * трансклюзий (ошибка 0fdd8c86). Читает выделение документа просмотра,
 * проверяет, что оба его конца внутри поля, и переводит позиции картой
 * `viewMap`, построенной `renderView` (`buildExpandedSourceMap`). Пустое или
 * пробельное выделение даёт схлопнутый диапазон (каретка в месте клика без
 * выделения) — ошибка `0e39d301`. `undefined` — выделения нет, оно вне поля или
 * у разметки нет офсета: тогда вход в правку идёт без офсета (откат к каретке в
 * конец).
 *
 * Вынесено из `selectionInView` отдельной функцией-швом (задача 3e74715f):
 * иначе склейку «развёртка → `viewMap` → выделение просмотра» можно было
 * проверить только сквозным UI-пробником.
 */
export function viewSelectionToSourceRange(
  view: HTMLElement,
  viewMap: ViewOffsetMap | null,
): MdSourceSelection | undefined {
  const nodes = viewSelectionNodes(view);
  if (nodes === null) return undefined;
  const range = sourceRangeFromSelection(nodes.anchor, nodes.focus, viewMap ?? undefined);
  if (range === null) return undefined;
  // Пустое/пробельное выделение (ошибка 0e39d301): двойной клик по пробелам,
  // табам или пустым строкам браузер оформляет в выделение из одних пробельных
  // символов. Переводить его в диапазон исходника нельзя — иначе в правке
  // выделяется пустой участок. Вход в правку ставит каретку в начало выделения
  // (`anchor` — место двойного клика) БЕЗ выделения; выделение слова проходит
  // как есть.
  if (isBlankViewSelection(view)) return { anchor: range.anchor, head: range.anchor };
  return range;
}

/**
 * Диапазон ИСХОДНИКА для непустого выделения просмотра — вход действий меню
 * ПРОСМОТРА (0.17.2, задача `c410ab3c`): «Создать мысль из выделенного»,
 * «Копировать», «Копировать как текст». В отличие от
 * {@link viewSelectionToSourceRange} концы нормализуются (`from` — меньший),
 * а конец развёрнутого текста (`viewMap`) переводится в конец исходника:
 * выделение до последнего символа иначе не имело бы позиции (карта покрывает
 * `[0, length)`). `null` — выделения нет, оно пробельное/схлопнутое, концы вне
 * поля или в тексте ВЛОЖЕННОЙ трансклюзии (позиции в `body_md` не существует,
 * ошибка `5ecb9f0b`): кастомное меню не открывается, остаётся нативное.
 *
 * Выделение внутри ВЕРХНЕУРОВНЕВОЙ трансклюзии даёт НЕ `null`, а схлопнутый
 * диапазон в позицию её ссылки (`from === to`): карта переводит весь
 * развёрнутый текст блока в начало ссылки трансклюзии, а среза исходника у
 * такого выделения нет — обработчик меню по `from === to` тоже оставляет
 * нативное меню (решение 6 постановки, круг 2 задачи `c410ab3c`).
 */
export function commentViewSelectionSourceRange(
  view: HTMLElement,
  viewMap: ViewOffsetMap | null,
  sourceLength: number,
): { from: number; to: number } | null {
  if (isBlankViewSelection(view)) return null;
  const nodes = viewSelectionNodes(view);
  if (nodes === null) return null;
  const anchor = sourceOffsetFromCaret(
    nodes.anchor.node as unknown as SourceMapNode,
    nodes.anchor.offset,
  );
  const focus = sourceOffsetFromCaret(
    nodes.focus.node as unknown as SourceMapNode,
    nodes.focus.offset,
  );
  if (anchor === null || focus === null) return null;
  const expandedEnd =
    viewMap === null
      ? null
      : viewMap.segments.reduce((max, segment) => Math.max(max, segment.expEnd), 0);
  const toSource = (offset: number): number | null => {
    if (viewMap === null) return offset;
    // Конец развёрнутого текста — конец исходника: карта отрезков покрывает
    // полуинтервал, и сама граница `expEnd` позиции не даёт.
    if (expandedEnd !== null && offset === expandedEnd) return sourceLength;
    return mapViewOffsetToSource(viewMap, offset);
  };
  const fromSource = toSource(anchor);
  const toSourceEnd = toSource(focus);
  if (fromSource === null || toSourceEnd === null) return null;
  return {
    from: Math.min(fromSource, toSourceEnd),
    to: Math.max(fromSource, toSourceEnd),
  };
}

/**
 * Выделение просмотра пустое (`isCollapsed`) или состоит только из пробельных
 * символов — пробелов, табов, переводов строк (ошибка `0e39d301`). Нужно, чтобы
 * двойной клик по пустому месту не тащил в правку выделение пустого участка.
 * Если текст выделения недоступен (в DOM-шиме нет `toString`) — считается
 * непустым, прежнее поведение сохраняется.
 */
export function isBlankViewSelection(view: HTMLElement): boolean {
  const selection = view.ownerDocument.getSelection?.() ?? null;
  if (selection === null || selection.rangeCount === 0) return true;
  if (selection.isCollapsed === true) return true;
  if (typeof selection.toString !== 'function') return false;
  return selection.toString().trim() === '';
}

/**
 * Начало НЕПУСТОГО текстового выделения просмотра (задача 155b521c,
 * требование 219fbabf): при выделении через несколько разделов действия идут
 * на раздел в начале. Пустое, пробельное или внешнее выделение считается
 * отсутствующим — `null`. Сравнение концов — по порядку документа; шим без
 * `compareDocumentPosition` оставляет якорь выделения.
 */
export function commentViewSelectionStart(view: HTMLElement): Node | null {
  const doc = (view.ownerDocument ?? (globalThis as { document?: Document }).document) as
    | Document
    | undefined;
  const selection = doc?.getSelection?.() ?? null;
  if (selection === null || selection.rangeCount === 0) return null;
  if (isBlankViewSelection(view)) return null;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  if (anchor === null || focus === null) return null;
  if (!view.contains(anchor) || !view.contains(focus)) return null;
  if (anchor === focus) return anchor;
  const cmp = (anchor as unknown as { compareDocumentPosition?: (other: Node) => number })
    .compareDocumentPosition;
  const position = typeof cmp === 'function' ? cmp.call(anchor, focus) : 0;
  // DOCUMENT_POSITION_FOLLOWING (4): focus идёт после anchor — начало у anchor.
  return (position & 4) !== 0 ? anchor : focus;
}

/** Верхний/самый внешний блок трансклюзии для узла просмотра; `null` — вне блоков. */
function outermostTransclusionElement(node: Node | null): HTMLElement | null {
  if (node === null) return null;
  const start =
    node.nodeType === 1 ? (node as HTMLElement) : (node.parentElement as HTMLElement | null);
  if (start === null) return null;
  let outer: HTMLElement | null = null;
  let current: HTMLElement | null = start;
  while (current !== null) {
    if (typeof current.classList?.contains === 'function' && current.classList.contains(TRANSCLUSION_BLOCK_CLASS)) {
      outer = current;
    }
    current = current.parentElement ?? null;
  }
  return outer;
}

/**
 * Первый видимый блок просмотра (задача 155b521c, требование 2d32fa15): блок,
 * верхняя граница которого попадает в видимую часть поля; поле не видно или не
 * прокручено — первый блок. Блоки — элементы разметки единого рендерера
 * `data-md-start`; вложенный блок трансклюзии считается своим внешним блоком
 * (ошибка 23570aef) — вызывающий поднимается к нему сам. `null` — блоков нет
 * (пустой комментарий/плейсхолдер).
 */
export function firstVisibleCommentBlock(view: HTMLElement): HTMLElement | null {
  const blocks = Array.from(
    view.querySelectorAll<HTMLElement>(`[${MD_SOURCE_START_ATTR}]`),
  );
  const first = blocks[0] ?? null;
  if (first === null) return null;
  const rect = view.getBoundingClientRect();
  if (rect.height <= 0) return first;
  const win = (globalThis as { window?: { innerHeight?: number } }).window;
  const viewport = typeof win?.innerHeight === 'number' ? win.innerHeight : 0;
  const visibleTop = Math.max(rect.top, 0);
  const visibleBottom = Math.min(
    rect.top + rect.height,
    viewport > 0 ? viewport : rect.top + rect.height,
  );
  if (visibleBottom <= visibleTop) return first;
  for (const block of blocks) {
    const top = block.getBoundingClientRect().top;
    if (top >= visibleTop && top < visibleBottom) return block;
  }
  return first;
}

/**
 * Узел-каретка просмотра для Ctrl+↑/↓: начало непустого выделения; без
 * выделения — первый видимый блок (вложенная трансклюзия — её внешний блок).
 * `null` — ни выделения, ни блоков: раздел не определяется.
 */
export function commentViewSectionPoint(view: HTMLElement): Node | null {
  const start = commentViewSelectionStart(view);
  if (start !== null) return start;
  const block = firstVisibleCommentBlock(view);
  if (block === null) return null;
  return outermostTransclusionElement(block) ?? block;
}

/**
 * Позиция входа F2 «Правка на той же позиции» (требование 2d32fa15): непустое
 * выделение — диапазон исходника через `sourceMap`/`viewMap`; иначе первый
 * видимый блок — схлопнутая каретка на его позиции. Вложенный блок
 * трансклюзии даёт позицию ВНЕШНЕЙ ссылки в `md` (ошибка 23570aef). `undefined`
 * — позиции нет (пустой комментарий, разметки нет): поле входит в правку
 * прежним запасным путём (каретка в конец).
 */
export function commentViewEntrySelection(
  view: HTMLElement,
  viewMap: ViewOffsetMap | null,
  md: string,
): MdSourceSelection | undefined {
  if (commentViewSelectionStart(view) !== null) {
    const range = viewSelectionToSourceRange(view, viewMap);
    if (range !== undefined) return range;
  }
  const block = firstVisibleCommentBlock(view);
  if (block === null) return undefined;
  const outer = outermostTransclusionElement(block);
  if (outer !== null) {
    const refStart = outerRefStartFromDom(outer, md);
    return refStart === null ? undefined : { anchor: refStart, head: refStart };
  }
  const raw = block.getAttribute(MD_SOURCE_START_ATTR);
  const start = raw === null ? Number.NaN : Number.parseInt(raw, 10);
  if (!Number.isFinite(start)) return undefined;
  const source = viewMap === null ? start : mapViewOffsetToSource(viewMap, start);
  return source === null ? undefined : { anchor: source, head: source };
}

/**
 * Узлы выделения документа просмотра, оба конца которого внутри поля.
 * `null` — выделения нет или оно выходит за пределы поля.
 */
function viewSelectionNodes(
  view: HTMLElement,
): { anchor: { node: Node; offset: number }; focus: { node: Node; offset: number } } | null {
  const selection = view.ownerDocument.getSelection?.() ?? null;
  if (selection === null || selection.rangeCount === 0) return null;
  if (
    selection.anchorNode === null ||
    selection.focusNode === null ||
    !view.contains(selection.anchorNode) ||
    !view.contains(selection.focusNode)
  ) {
    return null;
  }
  return {
    anchor: { node: selection.anchorNode, offset: selection.anchorOffset },
    focus: { node: selection.focusNode, offset: selection.focusOffset },
  };
}

/**
 * Смещения выделения просмотра в координатах РАЗВЁРНУТОГО текста (`sourceMap`
 * единого рендерера), до перевода картой `viewMap` (ошибка `23570aef`). Нужны,
 * чтобы отличить клик внутри вложенного блока от клика во внешней части:
 * `mapViewOffsetToSource` для вложенного текста возвращает `null`. `null` —
 * разметки/выделения нет.
 */
export function viewSelectionOffsets(view: HTMLElement): { from: number; to: number } | null {
  const nodes = viewSelectionNodes(view);
  if (nodes === null) return null;
  const from = sourceOffsetFromCaret(
    nodes.anchor.node as unknown as SourceMapNode,
    nodes.anchor.offset,
  );
  const to = sourceOffsetFromCaret(
    nodes.focus.node as unknown as SourceMapNode,
    nodes.focus.offset,
  );
  if (from === null || to === null) return null;
  return { from, to };
}

const handles = new WeakMap<HTMLElement, MarkdownFieldHandle>();

/**
 * Живые поля с трансклюзиями: перерисовка ПРОСМОТРА при изменении источника
 * (ошибка `402a70db`). Карточка дневниковой записи НЕ перерисовывается при
 * правке ЧУЖОЙ мысли-источника (сама запись не изменилась, keyed-сверка её не
 * трогает), поэтому поле обязано само обновить развёртку, когда видит right-
 * событие о своём источнике. Реестр — на модуль, подписка одна
 * (`ensureTransclusionViewRefresh`); отключённые корни (пересобранная карточка,
 * закрытое поле) вычищаются при первом же событии.
 */
interface TransclusionViewEntry {
  /** Корень поля ещё в документе (иначе запись сирота — удаляем). */
  isAlive(): boolean;
  networkId(): string | null;
  /** Текущие мысли-источники трансклюзий документа. */
  sources(): string[];
  /** Перерисовать просмотр (в правке — no-op). */
  refresh(): void;
}

const transclusionViews = new Set<TransclusionViewEntry>();
let transclusionViewsWired = false;

/** Одна подписка на realtime: перерисовка полей под изменившийся источник. */
function ensureTransclusionViewRefresh(): void {
  if (transclusionViewsWired) return;
  transclusionViewsWired = true;
  onRoutedRealtimeEvent((evt) => {
    const sourceId = transclusionEventSourceId(evt);
    if (sourceId === null) return;
    for (const entry of [...transclusionViews]) {
      if (!entry.isAlive()) {
        transclusionViews.delete(entry);
        continue;
      }
      if (entry.networkId() !== evt.network_id) continue;
      if (!entry.sources().includes(sourceId)) continue;
      entry.refresh();
    }
  });
}

/**
 * Узел DOM ли `target` (`Window` — нет). Без `instanceof Node`: в тестовом
 * DOM-шиме глобального `Node` нет, а `root.contains` на не-узле бросает
 * `TypeError`.
 */
function isDomNode(target: EventTarget | null): target is Node {
  return target !== null && typeof (target as Node).nodeType === 'number';
}

/**
 * Лежит ли узел в постороннем слое самого поля — контекстное меню (`.menu`) или
 * модальный диалог (`.dialog-backdrop`). Оба монтируются в `body` (портал), но
 * принадлежат текущему жесту поля: клик по ним не выход из правки (иначе
 * «Вставить ссылку на публикацию…» выбивало бы поле из правки).
 */
function isInsideFieldMenuOrDialog(node: Node): boolean {
  const el = node as (Element & { closest?(selector: string): Element | null }) | null;
  if (el === null || typeof el !== 'object' || typeof el.closest !== 'function') return false;
  return el.closest('.menu') !== null || el.closest('.dialog-backdrop') !== null;
}

/**
 * Принадлежит ли узел ФОКУСНОЙ ОБЛАСТИ поля: его корню, всплывающей панели
 * `lib/ui` (`isInsidePopover` — поповер правки ссылки трансклюзии), выпадашке
 * живого поиска (`isInsideSuggestDropdown` — она порталится в `body`, вне
 * поповера) или собственному меню/диалогу поля. Экспортируется для юнит-тестов
 * (задача 045f98db).
 */
export function fieldOwnsNode(root: Node, node: EventTarget | null): boolean {
  if (!isDomNode(node)) return false;
  if (root.contains(node)) return true;
  return isInsidePopover(node) || isInsideSuggestDropdown(node) || isInsideFieldMenuOrDialog(node);
}

/**
 * Единое правило «фокус ушёл из поля НАРУЖУ» (ревизия слоя фокуса, ошибки
 * `ea9c76d3`/`e2c6c66c`/`0cb75868`). Коммит по focusout разрешён только когда
 * фокус перешёл на РЕАЛЬНЫЙ узел вне фокусной области поля:
 * - `relatedTarget === null` — фокус не перешёл никуда (снятие активного
 *   вложенного редактора из DOM при выходе из блока, программный `blur()`):
 *   это НЕ решение о выходе, коммитить нельзя (раньше это уводило поле в
 *   просмотр при навигации стрелками через блок).
 * - узел внутри корня/поповера/подсказок/меню/диалога — поле остаётся в правке
 *   (ошибка `3eb4d1d5`, поповер — `68591b8a`, портал подсказок — `0cb75868`).
 * Сам выход по явному жесту (клик вне, Tab, Ctrl+Enter, «Записать», Esc) идёт
 * своим путём и на этот предикат не опирается.
 */
export function editorBlurCommits(root: Node, related: EventTarget | null): boolean {
  if (!isDomNode(related)) return false;
  return !fieldOwnsNode(root, related);
}

/**
 * Глубина программной синхронизации документа полем: внешнее (серверное)
 * обновление текста, построчное слияние с чужой правкой, откат по Esc. Такие
 * замены приходят снаружи, а не от пользователя, и пределом длины не
 * ограничиваются — иначе сохранённое длинное значение нельзя было бы показать
 * или вернуть (задача 3e106642). Счётчик, а не флаг: вложенный вызов не
 * «отпустит» синхронизацию раньше времени. Диспатч CodeMirror синхронный,
 * поэтому окно видимости совпадает с вызовом `setValue`.
 */
let docSyncDepth = 0;

/** Заменяет текст поля вне пользовательской правки (снапшот, слияние, откат). */
function syncEditorValue(editor: MdEditor, md: string): void {
  docSyncDepth += 1;
  try {
    editor.setValue(md, true);
  } finally {
    docSyncDepth -= 1;
  }
}

/**
 * Фильтр транзакций CodeMirror, удерживающий длину значения в пределах
 * жёсткого предела (задача 3e106642, решение предполёта 14.12.2026).
 *
 * Правило границ: транзакция проходит, если её итоговая длина ≤ текущей
 * (удаление и сокращение разрешены) или ≤ предела; иначе блокируется. Значение
 * НЕ обрезается: сохранённое длинное значение остаётся видимым целиком, а
 * «900 → выделить всё → вставить 700» проходит (700 ≤ 900) — пометка предела
 * остаётся, сохранение изменённого поля отклоняет сервер. Пока длина больше
 * предела, любой рост блокируется целиком.
 *
 * Правило действует и на пользовательские команды панели: `applyEdit`
 * (`editor/md-editor.ts`) и `insertAtCaret` (картинки/ссылки) шлют транзакции
 * БЕЗ аннотации `userEvent`, поэтому прежняя проверка «нет `userEvent` —
 * пропустить» обходила предел (замечание верификатора). Программная
 * синхронизация отделена счётчиком {@link docSyncDepth}. Undo/redo история CM
 * отправляет с `filter: false` — отмена удаления возвращает прежний текст даже
 * выше предела.
 */
function markdownLengthLimitExtension(hard: number): Extension {
  return EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged) return tr;
    if (docSyncDepth > 0) return tr;
    const currentLength = codePointLength(tr.startState.doc.toString());
    const nextLength = codePointLength(tr.newDoc.toString());
    return nextLength <= currentLength || nextLength <= hard ? tr : [];
  });
}

/** Builds a markdown view/edit field. */
export function createMarkdownField(opts: {
  md: string;
  html: string;
  /** Persist the markdown; resolves the updated HTML to display. */
  onSave?: (md: string) => Promise<string>;
  /** Live text changes (e.g. to mirror a draft). */
  onInput?: (md: string) => void;
  /**
   * Fired when Esc cancels a non-empty edit — the caller may drop its draft
   * mirror of the cancelled text.
   */
  onCancel?: () => void;
  /**
   * Fired when the field switches between edit and view modes. The boolean is
   * the NEW mode (`true` = edit, `false` = view). Used by callers that need
   * to gate external content updates (e.g. realtime `comment.*` events must
   * not clobber an in-progress edit; bug 206e33a1).
   */
  onEditChange?: (editing: boolean) => void;
  /**
   * Гейт входа в правку (ошибка 132c80bd): `false` — поле остаётся в
   * просмотре (двойной клик, программный вход, команды). Нужен мягкому
   * захвату: чужой захват блокирует запись (сервер ответит 409), но НЕ
   * чтение — просмотр остаётся доступен (ADR 705fb6d3).
   */
  beforeEdit?: () => boolean;
  /**
   * When set, pasting an image from the clipboard saves it as an attachment of
   * this entity and inserts the markdown image reference at the caret.
   */
  attachmentsOwner?: AttachmentsOwner;
  /**
   * Резолвер шаблона комментария типа (08-ui-spec.md §8.1, §6.4). Когда
   * задан, контекстное меню редактора (правый клик) предлагает пункт
   * «Вставить текст шаблона из типа мысли», если колбэк возвращает
   * непустую строку. Клик вставляет её в позицию курсора через
   * `MdEditor.insertAtCaret`.
   */
  onInsertTemplate?: () => string | null;
  /**
   * Thought never offered as an auto-mention match (L24): its own name and
   * synonyms must not be underlined in its own comment text. Evaluated on
   * every view render — the chronicle desktop passes a getter because a
   * record's thought targets can change after the field is built. When the
   * getter is set it is AUTHORITATIVE: returning `undefined` means "exclude
   * nothing" and does NOT fall back to `attachmentsOwner` (a diary record is a
   * standalone feed, not a thought's own comment — bug 3ebb6512). Falls back to
   * the `attachmentsOwner` thought only when the getter is omitted; the
   * resolution itself is `resolveMentionsExcludeThoughtId`.
   */
  getMentionsExcludeThoughtId?: () => string | undefined;
  /**
   * Контекст комментария для флоу «создать отсутствующую мысль по
   * legacy-ссылке» (карточка ETN 34ffbd75): клик по неразолвленной ссылке
   * `[[имя|текст]]` открывает диалог добавления мысли с родителем-владельцем
   * комментария. Передаётся вкладками комментариев (постоянный `comments.ts`,
   * хроно `chrono-tab.ts`, экран «Дневник»); без опции клик по отсутствующей
   * цели остаётся прежним поведением (notice «не найдена»), а команды ТЗ5
   * недоступны. Владелец поля также биндится для `etnimg://`-вложений.
   */
  commentContext?: {
    ownerType: 'thought' | 'link';
    ownerId: string;
    getCommentId: () => string | null;
    /**
     * Мысли-владельцы комментария (родители новой мысли, ТЗ5): у дневниковой
     * записи — все цели-чипсы, у обычного комментария — владелец. Не задано или
     * пусто — родитель выводится из `ownerType`/`ownerId` (для связи — её
     * источник).
     */
    getParentThoughtIds?: () => readonly string[];
    /**
     * Хук привязки СОЗДАННОЙ командой мысли к контейнеру поля (0.12.2, задача
     * e36d23a3, требование `d6361b9c`): у тела дневниковой записи привязывает
     * мысль к самой записи (слот мыслей записи, прецедент «+ мысль», ошибка
     * `0c3a8b69`). Задаёт владелец поля — экран «Дневник»; у обычного
     * комментария опции нет, и привязки не происходит. Ошибку обрабатывает сам
     * хук: вставка ссылки/трансклюзии не отменяется.
     */
    attachCreatedThought?: (thoughtId: string) => void | Promise<void>;
    /**
     * Сохранён чекбокс задачи В ПРОСМОТРЕ (0.16.1, живая приёмка пачки 3, пункт 2):
     * ответ `comments.update` отдаётся владельцу поля, чтобы тот обновил свой
     * снапшот комментария (версия/HTML) и realtime-эхо СВОЕЙ правки не считалось
     * внешним изменением — поле не перерисовывается, прокрутка просмотра стоит.
     */
    onTaskSaved?: (comment: Comment) => void;
    /**
     * Своя запись чекбокса просмотра «в полёте» (0.16.1, пачка 3, пункт 2):
     * метка гасит realtime-эхо, которое сервер публикует до ответа PATCH.
     * Возвращает освобождение метки.
     */
    beginTaskSave?: (commentId: string) => () => void;
    /**
     * Запись изменённого `body_md` из действий ПРОСМОТРА (0.17.2, задача
     * `c410ab3c`): «Создать мысль из выделенного» меняет тело без входа в
     * правку. Владелец пишет штатной механикой (актуальная версия, черновики,
     * сигналы) и возвращает новое тело с готовым HTML для перерисовки
     * просмотра. Не задан — пункт создания в меню просмотра недоступен.
     */
    saveBodyMd?: (md: string) => Promise<{ body_md: string; body_html: string }>;
  };
  /**
   * Плейсхолдер для пустого комментария (задача 8ab775d9). Показывается
   * серым курсивом поверх пустого view-поля; исчезает при первом
   * редактировании или при сохранении непустого значения.
   */
  placeholder?: string;
  /**
   * Доступное имя ПРОСМОТРА поля (задача fd1ed139, п. 4 DoD). Задаётся только
   * полю постоянного комментария: переход «Перейти в комментарий» делает
   * просмотр текущим элементом, и экранный диктор обязан назвать поле. Прочие
   * потребители фабрики (сводка публикации, просмотр вложения, записи дневника)
   * имени не получают — «Текст комментария» для них неверен.
   */
  viewAriaLabel?: string;
  /**
   * Просмотр — остановка Tab (требование c3aeba74, задача d4286655). Задаётся
   * только полю постоянного комментария панели редактора: его просмотр входит в
   * Tab-обход вкладки. Прочие поля остаются фокусируемыми по клику и
   * программно, но не удлиняют Tab-обход (прежнее поведение фабрики).
   */
  viewTabStop?: boolean;
  /**
   * Контекст владельца строк для тихой подсказки задачи (ошибка f720cfff, ТЗ
   * 2026-11-17 пункт A): хроно-вкладка записи и карточка Дневника передают
   * период записи (`owner: 'chronological'`), постоянный комментарий мысли —
   * `owner: 'permanent'`. Не задано — контекст неизвестен.
   */
  taskHintContext?: TaskHintContext;
  /**
   * Просмотр рендерит сам единый рендерер `@etn/markdown` с разметкой позиций
   * (`renderMarkdown(md, { sourceMap: true })`), а не серверный HTML: узлы
   * несут диапазоны исходных смещений, поэтому двойной клик в просмотре
   * входит в правку с кареткой и выделением в месте клика (требование
   * bac754e4, ADR ee4e721b). Включать только для markdown-исходников: для
   * plain-text (просмотр вложений) — оставить выключенным.
   */
  sourceMapView?: boolean;
  minRows?: number;
  /**
   * Пределы длины значения и счётчик/пометка в подписи поля (задача 3e106642;
   * требования 8dae3d86, 275f708e, a3bcc5a1). `hard` блокирует РОСТ значения
   * через фильтр транзакций CM, не обрезая его; `recommended` только помечает
   * превышение. Счётчик/пометка собираются фасадом `lib/ui/field.ts`
   * (`fieldLengthHint`) и видны в просмотре и правке. Считается markdown
   * (`md`), не HTML.
   */
  lengthLimit?: FieldLengthHintOptions;
  /**
   * Жесты выхода из правки из реестра действий (задача cd8aac0d): id записей
   * «сохранить»/«отменить» и обработчики. Нажатие сверяется с ДЕЙСТВУЮЩИМ
   * сочетанием записи, поэтому пользовательское переопределение доходит до поля
   * и во время правки, а прежнее сочетание перестаёт срабатывать. Не задано —
   * статические `Escape`/`Mod-Enter` поля (прочие markdown-поля); поле
   * комментария получает свои записи неявно (область `comment-field`).
   *
   * Поле с этой опцией в область `comment-field` НЕ входит: жесты его выхода —
   * переданные записи. Иначе умолчания `comment.save`/`comment.cancel` (их
   * контекст лежит выше в стеке) перехватывали бы прежние `Ctrl+Enter`/`Esc`
   * даже после переопределения записей поля (блокер приёмки cd8aac0d).
   * Хост команд (тулбар, поиск, кнопки режима) остаётся активным.
   */
  exitGestures?: {
    /** Запись реестра «сохранить правку» (`comment.save`, `task-row.save`). */
    saveActionId: string;
    /** Запись реестра «отменить правку» (`comment.cancel`, `task-row.cancel`). */
    cancelActionId: string;
    /** Сохранить правку (вместо выхода в просмотр по умолчанию). */
    onSave: () => void;
    /** Отменить правку; по умолчанию — `finishEdit(true)`. */
    onCancel?: () => void;
  };
  /**
   * Узлы, удерживающие правку ГРУППЫ, а не только самого поля (ТП «Дневник без
   * псевдослота»): общий контроллер единой правки передаёт сюда карточку/
   * вкладку записи, чтобы переход фокуса между её заголовком и телом НЕ
   * закрывал правку и клик по заголовку не считался «кликом вне». `null` —
   * группа не задана, поле ведёт себя как одиночное.
   */
  editGroup?: () => Node | null;
  /**
   * Единая правка записи (ТП «Дневник без псевдослота»): предикат «во внешних
   * (соседних) полях записи есть несохранённые изменения» — например, изменён
   * заголовок. Поле тела изменения не видит, поэтому без этого сигнала коммит
   * был бы пропущен. Возвращая `true`, владелец просит записать поля одним
   * `onSave` даже при неизменном теле. Пусто/`false` — коммит только при правке
   * самого тела. Коммит при неизменных теле И внешних полях НЕ уходит: раньше
   * это давало лишний PATCH и меняло «Редактора» записи (замечание проверки
   * цикла A).
   */
  externalChanges?: () => boolean;
}): HTMLElement {
  const root = div('md-field');
  // Счётчик/пометка предела значения (задача 3e106642): строка фасада
  // `lib/ui/field.ts`, видна и в просмотре, и в правке — поэтому живёт в корне
  // поля, а не в области редактора.
  const lengthHint = opts.lengthLimit === undefined ? null : fieldLengthHint(opts.lengthLimit);
  // Регистрация источника комментария для меню date-чипа (0.16.1): поле знает
  // свой комментарий, а чип в просмотре — нет (см. `editor/comment-source.ts`).
  if (opts.commentContext !== undefined) {
    registerCommentField(root, {
      getCommentId: opts.commentContext.getCommentId,
      // Признак «полю есть к кому привязать вставленную картинку» — для
      // доступности команды в палитре (ошибка eb49417c): без владельца
      // вложений «Вставить картинку…» из палитры была бы обманом.
      hasAttachmentsOwner: opts.attachmentsOwner !== undefined,
      // Доступность вставки мыслей (ошибка d90a5e64) — то же условие, что у
      // пунктов меню: палитра спрашивает источник поля, а не повторяет предикат.
      canInsertThoughts: () => !commentThoughtInsertDisabled(commandHost),
      // Наличие шаблона типа мысли (ошибка d90a5e64): без непустого шаблона
      // пункта «Вставить текст шаблона…» нет и в меню, и в палитре.
      hasInsertTemplate: () => commentInsertTemplateText(commandHost) !== null,
    });
  }
  const view = div('md-field-view comment-view');
  // Просмотр фокусируем по клику; в Tab-обход входит только поле постоянного
  // комментария, которому владелец явно назначил остановку (требование
  // c3aeba74, задача d4286655): поле — текущий элемент для сочетаний, поэтому
  // Ctrl+F открывает поиск и в просмотре (элемент b8eabc22, требование
  // d72ea6eb). Доступное имя ставит только владелец, которому оно подходит
  // (поле постоянного комментария): переход «Перейти в комментарий» делает
  // просмотр текущим элементом, и экранный диктор обязан назвать поле (задача
  // fd1ed139, п. 4 DoD).
  view.tabIndex = opts.viewTabStop === true ? 0 : -1;
  if (opts.viewAriaLabel !== undefined) view.setAttribute('aria-label', opts.viewAriaLabel);
  const area = div('md-field-area');
  area.tabIndex = -1;
  area.setAttribute('aria-label', t('markdownField.textKommentariya'));

  let currentMd = opts.md;
  let currentHtml = opts.html;
  let cancelled = false;
  /** Guards against a focusout fired while the editor is being rebuilt. */
  let mounting = false;
  let editor: MdEditor | null = null;
  /**
   * Хранилище вложенных редакторов блоков трансклюзий текущей правки (задача
   * `73ae1d4b`): создаётся на монтаж редактора, живёт до выхода из правки.
   * Инстансы сохраняют текст правок блоков между входами/выходами.
   */
  let nestedStore: NestedEditorStore | null = null;
  /**
   * Пакетный захват мыслей-источников трансклюзий поля (задача «Единая запись»,
   * `e9dfc2df`): берётся при входе поля в правку на источники текущего
   * документа и догружается при монтировании вложенных блоков; снимается при
   * записи/отмене/выходе. `null` — поле не в правке.
   */
  let sourceLocks: TransclusionLockSet | null = null;
  /** Поле сейчас в режиме правки (для контекста сочетаний команд). */
  let editing = false;
  /**
   * Пересчитать счётчик/пометку предела по текущему markdown (задача
   * 3e106642): в правке — текст редактора, иначе снапшот просмотра. `md`
   * передаётся, когда текст уже известен (input, программная замена).
   */
  const refreshLengthHint = (md?: string): void => {
    if (lengthHint === null) return;
    lengthHint.update(codePointLength(md ?? (editing && editor !== null ? editor.getValue() : currentMd)));
  };
  /**
   * Слой `Escape` режима правки (ошибка 9ff6b606, замечание приёмки): пока поле
   * правится, `Escape` отменяет правку — это штатное поведение CM6-редактора
   * (`mdEditorExtensions`), но каркас диалога-хозяина перехватывает `Escape`
   * раньше поля. Слой в реестре диспетчера (`lib/keymap.ts`) возвращает нажатие
   * полю: диалог под ним уступает, правка отменяется, подтверждения
   * несохранённых изменений нет. Снимается при выходе из правки.
   */
  let editEscapeOverlay: KeyOverlayHandle | null = null;
  /**
   * Узел ГРУППЫ правки (`opts.editGroup`), удерживающий единую правку записи:
   * фокус/нажатие внутри группы не считаются выходом из поля. `null` — группа
   * не задана (поле одиночное).
   */
  const editGroupOwns = (node: EventTarget | null): boolean => {
    const group = opts.editGroup?.() ?? null;
    return group !== null && isDomNode(node) && group.contains(node);
  };
  /** «Узел внутри поля ИЛИ его группы правки» — фокус/нажатие остаются в правке. */
  const ownsNode = (node: EventTarget | null): boolean =>
    fieldOwnsNode(root, node) || editGroupOwns(node);
  /**
   * Коммит правки уже запущен (асинхронный `onSave`): до `showView()` поле
   * формально ещё «в правке», поэтому второй `focusout` (редактор → наружу
   * всплывает до `root`) не должен коммитить повторно — иначе два
   * `comments.update`/`comments.create` (ошибка 3eb4d1d5).
   */
  let commitPending = false;
  /**
   * Отложенная проверка «поле снято с документа в фокусе» (ошибка ceb98de2):
   * отличает уход из поля вместе с панелью от внутренней навигации с
   * `relatedTarget = null`. `null` — проверка не запланирована.
   */
  let detachCommitTimer: number | null = null;
  /** Счётчик рендеров просмотра — защита от гонок асинхронной развёртки трансклюзий (a2b68d72). */
  let renderSeq = 0;
  /** Отключение живых чекбоксов просмотра (0.16.1, задача `cfb8cb72`, п.8). */
  let detachTaskCheckboxes: (() => void) | null = null;
  /**
   * Карта смещений текущего просмотра с развёрнутыми трансклюзиями (ошибка
   * 0fdd8c86): разметка позиций идёт в координатах развёрнутого текста, карта
   * переводит клик в исходник. `null` — просмотр без развёртки (обычный
   * `sourceMap`-рендер или серверный HTML).
   */
  let viewMap: ViewOffsetMap | null = null;
  /** Снятие контекста сочетаний поля; `null` — контекст не активен. */
  let releaseCommentKeys: (() => void) | null = null;

  /**
   * Состояние свёрнутости разделов комментария (0.12.1, задача 634f1412):
   * локальное на клиенте, ключ «владелец поля + раздел». Владелец — комментарий
   * (постоянный/хроно), когда он известен, иначе сущность-владелец поля; без
   * владельца состояние живёт только в памяти поля.
   */
  const collapseOwnerKey = ((): string | undefined => {
    const cc = opts.commentContext;
    if (cc !== undefined) {
      const commentId = cc.getCommentId();
      return commentId !== null ? `comment:${commentId}` : `${cc.ownerType}:${cc.ownerId}`;
    }
    const owner = opts.attachmentsOwner;
    return owner !== undefined ? `${owner.ownerType}:${owner.ownerId}` : undefined;
  })();
  const collapseState = createCommentCollapseState(requireNetworkId(), collapseOwnerKey);

  /**
   * Ключ черновиков правок ИСТОЧНИКОВ трансклюзий — стабильный владелец-СУЩНОСТЬ
   * поля (`thought:<id>`/`link:<id>`), БЕЗ id комментария (ошибка `6d4d60ef`).
   * При создании постоянного комментария `collapseOwnerKey` меняется с
   * `thought:<ownerId>` на `comment:<id>` (виден только после пересборки поля), и
   * черновики источников, снятые до создания, осиротели бы по старому ключу.
   * Ключ по сущности-владельцу не меняется при создании комментария, поэтому
   * черновики переживают его; область действия — владелец-мысль/связь. Состояние
   * свёрнутости разделов остаётся на `collapseOwnerKey` (там id комментария
   * уместен: у одной мысли бывает несколько комментариев).
   */
  const draftOwnerKey = ((): string | undefined => {
    const cc = opts.commentContext;
    if (cc !== undefined) return `${cc.ownerType}:${cc.ownerId}`;
    const owner = opts.attachmentsOwner;
    return owner !== undefined ? `${owner.ownerType}:${owner.ownerId}` : undefined;
  })();

  /**
   * Состояние свёрнутости блока трансклюзии по пути вставки (ТП2, требование
   * e04d84f7): владелец — «владелец поля (мысль-контейнер) + путь вставки».
   * Один и тот же источник в разных контейнерах (и на разных путях вставки)
   * хранит свёрнутость разделов раздельно; на сервер не едет.
   */
  const collapseScopeFor = (path: readonly string[]): CommentCollapseState =>
    createCommentCollapseState(
      requireNetworkId(),
      collapseOwnerKey === undefined
        ? undefined
        : transclusionCollapseOwnerKey(collapseOwnerKey, path),
    );

  /**
   * Ctrl+↑/↓ в ПРОСМОТРЕ (задача 155b521c, требование 219fbabf): раздел под
   * кареткой просмотра переключается в том же состоянии `comment-collapse`,
   * что и кнопка-индикатор; повторное нажатие идемпотентно. `false` — раздела
   * нет (текст до первого заголовка, пустой комментарий): событие не
   * перехватывается. В правке сюда не приходим — там CM6-путь
   * `toggleCollapseAtCaret` под кареткой редактора.
   */
  const toggleCommentViewSection = (mode: 'fold' | 'unfold'): boolean => {
    const section = commentViewSectionAt(view, commentViewSectionPoint(view));
    if (section === null) return false;
    const next = mode === 'fold';
    if (section.state.isCollapsed(section.id) !== next) {
      section.state.setCollapsed(section.id, next);
      decorateCommentView(view, collapseState, collapseScopeFor);
    }
    return true;
  };

  /**
   * Панель поиска и замены поля (0.12.1, задача 045f98db): открывается по
   * Ctrl+F и в просмотре, и в правке, замена — только в правке.
   */
  const search = createCommentSearch({
    root,
    view,
    getEditor: () => (editing ? editor : null),
    isEditing: () => editing,
    restoreFocus: () => {
      if (editing) editor?.focus();
      else view.focus();
    },
  });

  /**
   * Снимок прокрутки просмотра на входе в правку и флаг возврата (задача
   * 155b521c, требование b8a8420f): после Ctrl+Enter/Esc просмотр обязан
   * остаться на той же экранной позиции, фокус — в поле просмотра, без
   * программного выделения. Клик вне поля (явный жест выхода) фокус не
   * возвращает — флаг ставит только `finishEdit`.
   */
  let editScrollSnapshot: { element: HTMLElement; top: number } | null = null;
  let restoreViewAfterEdit = false;

  /** Скроллер просмотра: сам `.md-field-view` в fill-оболочке либо предок. */
  const captureViewScroll = (): { element: HTMLElement; top: number } => {
    let node: HTMLElement | null = view;
    while (node !== null) {
      const computed = (globalThis as { getComputedStyle?: (el: Element) => CSSStyleDeclaration })
        .getComputedStyle;
      const overflow = computed === undefined ? '' : computed(node).overflowY;
      if (
        (overflow === 'auto' || overflow === 'scroll') &&
        node.scrollHeight > node.clientHeight
      ) {
        return { element: node, top: node.scrollTop };
      }
      node = node.parentElement;
    }
    return { element: view, top: view.scrollTop };
  };

  /**
   * Снимает выделение, оставшееся в скрытой области правки. CodeMirror после
   * `applyEdit` (Tab/Shift+Tab) оставляет выделение на изменённой строке; после
   * `showView` область скрыта, но `window.getSelection()` продолжает указывать
   * внутрь неё — возврат в просмотр обязан не оставлять программного выделения
   * (требование b8a8420f). Чужое выделение вне поля не трогаем.
   */
  const clearFieldSelection = (): void => {
    const doc = (globalThis as { document?: Document }).document;
    const selection = doc?.getSelection?.() ?? null;
    if (selection === null || selection.rangeCount === 0) return;
    const anchor = selection.anchorNode;
    if (anchor !== null && root.contains(anchor)) selection.removeAllRanges();
  };

  /**
   * Переводит фокус в просмотр без программного выделения и без прокрутки.
   * `preventScroll` обязателен: позицию восстанавливает снимок, а фокус иначе
   * подтянул бы поле к началу.
   */
  const focusViewElement = (): void => {
    clearFieldSelection();
    const target = view as HTMLElement & { focus?: (options?: FocusOptions) => void };
    if (typeof target.focus !== 'function') return;
    try {
      target.focus({ preventScroll: true });
    } catch {
      target.focus();
    }
  };

  /**
   * Возвращает прокрутку просмотра и фокус в поле (без выделения) после
   * перерисовки `paintView`. Только поле комментария: прочие markdown-поля
   * жест выхода не меняют.
   */
  const applyViewRestore = (): void => {
    if (!restoreViewAfterEdit) return;
    restoreViewAfterEdit = false;
    if (opts.commentContext === undefined) return;
    const snapshot = editScrollSnapshot;
    editScrollSnapshot = null;
    if (snapshot !== null) snapshot.element.scrollTop = snapshot.top;
    focusViewElement();
  };

  /**
   * Явный выход из правки — Ctrl+Enter, кнопка «Записать», Esc (в т.ч. из
   * вложенного блока). Единое правило (ошибки `ea9c76d3`/`e2c6c66c`/`0cb75868`):
   * решение о коммите принимается ЗДЕСЬ, а не по `focusout`; `blur()` только
   * отпускает фокус. `commitOrRevert` объявлен ниже, но вызывается уже во время
   * жеста — замыкание разрешено.
   */
  const finishEdit = (cancel: boolean): void => {
    cancelled = cancel;
    restoreViewAfterEdit = true;
    commitOrRevert();
    editor?.blur();
    // `blur()` редактора снимает фокус в body ПОСЛЕ `applyViewRestore`:
    // `commitOrRevert` уже вернул фокус в просмотр, но `contentDOM.blur()`
    // обнуляет `activeElement`. Поэтому фокус в поле возвращается ещё раз —
    // уже после отпускания редактора (требование b8a8420f).
    if (!editing && opts.commentContext !== undefined) focusViewElement();
  };

  /**
   * Жесты выхода из правки по реестру действий (задача cd8aac0d). Поле
   * комментария получает записи области `comment-field` неявно (её контекст
   * активен при правке), строка задачи передаёт записи области `task-row`
   * опцией. Без опции и без контекста комментария — статические жесты CM6
   * (прочие markdown-поля).
   */
  const exitGestures: NonNullable<typeof opts.exitGestures> | null =
    opts.exitGestures ??
    (opts.commentContext !== undefined
      ? {
          saveActionId: 'comment.save',
          cancelActionId: 'comment.cancel',
          onSave: () => finishEdit(false),
        }
      : null);

  /**
   * Хост команд поля (ТП1 «Команды редактирования комментария», задача
   * 3d6f98cb): тулбар и контекстное меню применяют команды к этому полю, а
   * команды уровня поля (поиск, отмена/сохранение) исполняет сам каркас правки.
   */
  const commandHost: CommentCommandHost = {
    getEditor: () => (editing ? editor : null),
    root,
    // Владелец комментария — родитель новых мыслей команд ТП3 (задача
    // 5f854e7a). Известен только у поля с контекстом комментария.
    getCommentOwner: () => {
      const cc = opts.commentContext;
      return cc === undefined ? null : { ownerType: cc.ownerType, ownerId: cc.ownerId };
    },
    // Владелец вложений поля — цель команды «Вставить картинку…» (ошибка
    // eb49417c): палитра исполняет её через этот хост, а тело команды берёт
    // получателя из контекста. `null` — вставлять некуда.
    getAttachmentsOwner: () => opts.attachmentsOwner ?? null,
    // Мысли-владельцы (родители новых мыслей, ТЗ5): цели-чипсы записи либо
    // владелец. `null` — вложенного списка нет, родитель выводится из владельца.
    getCommentParents: () => opts.commentContext?.getParentThoughtIds?.() ?? null,
    // Шаблон комментария типа мысли-владельца (ошибка d90a5e64): источник
    // наличия команды «Вставить текст шаблона…» для пункта меню и палитры.
    // Опция владельца поля не имеет побочных эффектов — значение читается
    // при сборке пункта меню и при снятии состояния палитрой.
    getInsertTemplate: () => opts.onInsertTemplate?.() ?? null,
    // Хук привязки созданной мысли к записи (0.12.2, задача e36d23a3): у тела
    // дневниковой записи задаётся владельцем поля; у обычного комментария — нет.
    attachCreatedThought: (thoughtId) => opts.commentContext?.attachCreatedThought?.(thoughtId),
    // Активный редактор вставки (ошибка f37ae845): если фокус в ВЛОЖЕННОМ
    // редакторе блока трансклюзии, команды вставки адресуют ЕГО документ, а не
    // внешнее поле. Фокус берём из DOM (`.cm-focused`) — единственный редактор
    // сфокусирован, а вложенный `.cm-editor` не равен `.cm-editor` поля. Цель
    // захватывается СИНХРОННО в начале команды, до диалога выбора мысли, пока
    // фокус ещё во вложенном редакторе (меню не крадёт фокус, `guardMenuFocus`).
    getActiveInsertEditor: () => {
      if (!editing || editor === null) return null;
      const focused = root.querySelector<HTMLElement>('.cm-editor.cm-focused');
      if (focused === null || focused === editor.dom) return null;
      const nestedView = EditorView.findFromDOM(focused);
      if (nestedView === null) return null;
      return {
        insert: (text: string): void => {
          const pos = nestedView.state.selection.main.head;
          nestedView.dispatch({
            changes: { from: pos, insert: text },
            selection: { anchor: pos + text.length },
          });
          nestedView.focus();
        },
      };
    },
    runFieldCommand: (command) => {
      // Поиск открывается в обоих режимах; замена — только в правке
      // (элемент b8eabc22, требование d72ea6eb).
      if (command === 'comment.find') {
        search.open('find');
        return true;
      }
      if (command === 'comment.replace') {
        if (!editing) return false;
        search.open('replace');
        return true;
      }
      if (command === 'comment.findNext') return search.next();
      if (command === 'comment.findPrevious') return search.previous();
      // Ctrl+↑/↓ в просмотре (задача 155b521c, требование 219fbabf): сворачивают
      // и разворачивают раздел под кареткой просмотра. В правке — не наша ветка:
      // CM6-путь `comment.fold`/`comment.unfold` действует под кареткой редактора.
      if (command === 'comment.fold') {
        if (editing) return false;
        return toggleCommentViewSection('fold');
      }
      if (command === 'comment.unfold') {
        if (editing) return false;
        return toggleCommentViewSection('unfold');
      }
      // «Вставить текст шаблона из типа мысли» (08-ui-spec.md §6.4; запись
      // реестра — ошибка d90a5e64): команда уровня поля действует в правке —
      // меню и палитра вне правки её не предлагают. Шаблона нет — команда не
      // обрабатывается (пункт меню и строка палитры в этом случае не строятся).
      if (command === 'comment.insertTemplate') {
        const template = commentInsertTemplateText(commandHost);
        if (template === null || !editing || editor === null) return false;
        editor.insertAtCaret(template);
        return true;
      }
      if (command === 'comment.edit') {
        // Вход в правку кнопкой под полем или F2 — один путь (элемент a0e5bc2e).
        // F2 в правке поглощается контекстом поля (`true`): иначе событие
        // проваливается в `editor.editCurrent` (требование b8a8420f).
        if (editing) return true;
        // «Та же позиция» (требование 2d32fa15): выделение или первый видимый
        // блок; пустой комментарий — прежний запасной путь (каретка в конец).
        showEdit(undefined, commentViewEntrySelection(view, viewMap, currentMd));
        return true;
      }
      if (!editing || editor === null) return false;
      if (command === 'comment.cancel') {
        // Отмена — через собственный жест выхода поля, если он объявлен
        // (`exitGestures.onCancel`): у поля комментария это тот же
        // `finishEdit(true)`, у прочих полей — их отмена.
        if (exitGestures?.onCancel === undefined) finishEdit(true);
        else exitGestures.onCancel();
        return true;
      }
      if (command === 'comment.save') {
        // Сохранение — через собственный жест выхода поля: строка задачи пишет
        // себя сама (`submit`); иначе «Сохранить» под полем закрывала бы правку
        // БЕЗ записи (замечание приёмки cd8aac0d).
        if (exitGestures === null) finishEdit(false);
        else exitGestures.onSave();
        return true;
      }
      return false;
    },
    // Состояние кнопок тулбара обновляется по изменениям выделения/текста.
    subscribe: (listener) => editor?.subscribe(listener) ?? (() => {}),
    // Сбой команды (например, буфер обмена недоступен) — тост: команды
    // просмотра используют тот же канал, что и правка (задача `c410ab3c`).
    onError: () => notice(t('comment.transclusion.menu.copyError'), 'error'),
  };

  /**
   * Кнопки режима под полем (элемент a0e5bc2e, задача 3901f07e): в просмотре —
   * всплывающая «Редактировать», в правке — «Отменить»/«Сохранить». Вид
   * переключает `showView`/`showEdit`, действия идут командой поля (тот же путь,
   * что Esc/Ctrl+Enter).
   */
  const modeActions = createCommentModeActions(commandHost);

  /**
   * Включает контекст сочетаний поля, пока поле — текущий элемент (фокус).
   * Действует и в просмотре: команды без редактора — no-op, но Ctrl+F открывает
   * панель поиска (требование d72ea6eb).
   */
  const activateFieldKeys = (): void => {
    if (releaseCommentKeys !== null) return;
    // Поле с СОБСТВЕННЫМИ записями выхода (`exitGestures`, строка задачи) в
    // область `comment-field` не входит: её умолчания `comment.save`/`comment.cancel`
    // (Ctrl+Enter/Esc) стоят в стеке выше записей поля, и после переопределения
    // `task-row.cancel` прежний Esc проваливался в `comment.cancel` — правка
    // закрывалась вопреки настройке (блокер приёмки cd8aac0d, требование
    // 64b86346). Жесты выхода такого поля идут через `exitGestures` (keymap CM6)
    // и контекст самого поля. Хост команд остаётся активным: тулбар, поиск и
    // кнопки режима по-прежнему адресуют это поле.
    releaseCommentKeys =
      opts.exitGestures !== undefined
        ? pushCommentCommandHost(commandHost)
        : enterCommentEdit(commandHost);
  };
  /** Снимает контекст сочетаний поля. */
  const deactivateFieldKeys = (): void => {
    releaseCommentKeys?.();
    releaseCommentKeys = null;
  };
  root.addEventListener('focusin', (event) => {
    const target = event.target;
    // Фокус вернулся в поле — отложенная проверка «поле снято» неактуальна:
    // живое поле в документе, уход не состоялся (ошибка ceb98de2).
    cancelDetachCommit();
    // Фокус в панели поиска — её контекст поверх: команды форматирования из
    // поля поиска срабатывать не должны.
    if (target instanceof Node && search.element.contains(target)) {
      deactivateFieldKeys();
      search.enterKeys();
      return;
    }
    search.leaveKeys();
    activateFieldKeys();
  });
  root.addEventListener('focusout', (event) => {
    const next = event.relatedTarget;
    // Фокус остался в фокусной области поля (его элементы, поповер, подсказки,
    // меню/диалог) или в группе правки записи — контекст сочетаний сохраняется.
    if (ownsNode(next)) return;
    // Фокус исчез без перехода (`relatedTarget = null`: снятие вложенного
    // редактора из DOM при выходе из блока, программный `blur()`) — это НЕ
    // решение о выходе: коммитить нельзя, иначе навигация стрелками через блок
    // уводила поле в просмотр (ошибки `ea9c76d3`/`e2c6c66c`). Контекст сочетаний
    // при этом всё равно снимается: фокуса в поле нет, и оставлять его команды
    // активными нельзя — после Alt+цифры они поглощают Tab уже на другой
    // вкладке (ошибка 8358e821). Возврат фокуса в поле снова включит контекст
    // через `focusin`.
    if (!isDomNode(next)) {
      deactivateFieldKeys();
      search.leaveKeys();
      // Уход без приёмника фокуса: откладываем проверку «поле снято с
      // документа». Живое поле (внутренняя навигация по блокам, программный
      // blur) остаётся в документе и не коммитит; снятое — это уход из поля
      // вместе с панелью/вкладкой, и правка обязана записаться (ошибка
      // ceb98de2: переключение вкладки редактора/сети теряло правку).
      if (editing) scheduleDetachCommit();
      return;
    }
    deactivateFieldKeys();
    search.leaveKeys();
    // Фокус ушёл из поля целиком на реальный внешний узел. Если правка была
    // открыта и редактор уже не в фокусе (его `focusout` пропущен — фокус
    // держала панель поиска), коммит иначе не случится. Обычный уход из
    // редактора наружу сюда уже приходит с `editing === false` (commitOrRevert
    // отработал в `onBlur` редактора) — повторного коммита нет.
    if (editing) commitOrRevert();
  });

  // Масштаб документа (M9): Ctrl+колесо над полем меняет глобальный
  // `--md-font-size` — действует на все md-поля; значение сохраняется на сеть.
  // Жест — общий помощник (`wireMdZoomWheel`), тот же у статичных просмотров.
  const networkId = requireNetworkId();
  wireMdZoomWheel(root, networkId);

  // Клавиатурный масштаб текста (требование 8866647b, задача 8572ef40):
  // Ctrl+Alt+=/Ctrl+Alt+-/Ctrl+Alt+0 (ошибка 029452f3) меняют масштаб ТОЛЬКО
  // пока каретка внутри поля — область `markdown-zoom` затеняет глобальный зум
  // холста (552da9eb), уход каретки возвращает жест холсту. Значение
  // объявляется в строке сообщений и сохраняется тем же помощником, что у
  // Ctrl+колеса.

  /** Один шаг клавиатурного масштаба: значение объявлено и сохранено. */
  const mdZoomTo = (action: 'in' | 'out' | 'reset'): boolean => {
    const next = applyMdZoomAction(action);
    persistMdZoom(networkId, next);
    notice(t('editor.command.zoomValue', [String(Math.round(next * 100))]));
    return true;
  };

  bindFocusKeyContext(MARKDOWN_ZOOM_SCOPE, root, [
    { actionId: 'markdownZoom.zoomIn', run: () => mdZoomTo('in') },
    { actionId: 'markdownZoom.zoomOut', run: () => mdZoomTo('out') },
    { actionId: 'markdownZoom.zoomReset', run: () => mdZoomTo('reset') },
  ]);

  const excludeThoughtId = (): string | undefined =>
    resolveMentionsExcludeThoughtId(
      opts.getMentionsExcludeThoughtId,
      opts.attachmentsOwner?.ownerType === 'thought' ? opts.attachmentsOwner.ownerId : undefined,
    );

  /**
   * «Вставить ссылку» (L24): replaces the first occurrence of the matched
   * plain text in the markdown source with a wiki-link and saves — or, when
   * the field has no `onSave` (e.g. a "new" form), stages the change by
   * switching into edit mode so the caller's own save flow picks it up.
   */
  const insertMentionLink = (thought: MentionsScanThought, matchedText: string): void => {
    const idx = currentMd.indexOf(matchedText);
    if (idx === -1) {
      notice(t('markdownField.notSucceededPasteLinkRefTextNot', matchedText));
      return;
    }
    const newMd =
      currentMd.slice(0, idx) +
      `[[${thought.title}|${matchedText}]]` +
      currentMd.slice(idx + matchedText.length);
    if (opts.onSave === undefined) {
      showEdit(newMd);
      return;
    }
    void opts
      .onSave(newMd)
      .then((html) => {
        currentMd = newMd;
        currentHtml = html;
        showView();
      })
      .catch((err) => {
        notice(t('markdownField.notSucceededSaveLinkRef', errText(err)), 'error');
      });
  };

  /**
   * HTML просмотра: с `sourceMapView` — единый рендерер с разметкой позиций
   * (`sourceMap`), чтобы клик в просмотре отображался в смещение исходника;
   * иначе (или при пустом/слишком большом исходнике) — серверный HTML.
   */
  const viewHtml = (): string => {
    if (opts.sourceMapView !== true || currentMd.trim() === '') return currentHtml;
    try {
      return renderMarkdown(currentMd, { sourceMap: true });
    } catch {
      return currentHtml;
    }
  };

  /** Рисует просмотр из готового HTML (общий путь обычного и трансклюзийного рендера). */
  const paintView = (html: string, transclusionTitles?: ReadonlyMap<string, string>): void => {
    view.replaceChildren();
    if (html.trim() !== '') {
      renderHtml(view, html);
      // Просроченные задачи в комментарии красным — там, где они фактически
      // записаны (0.16.1, пачка 7): тот же вид, что у строки панели, по
      // готовому DOM (date-чипы пункта, последняя дата = срок).
      markOverdueTaskItems(view);
      renderMermaidBlocks(view);
      annotateMentions(view, {
        excludeThoughtId: excludeThoughtId(),
        onInsertLink: insertMentionLink,
      });
      // ID-based wiki-links are emitted as empty <span data-wiki-id> by
      // @etn/markdown; resolve them to titles asynchronously (R7).
      void resolveWikiLinksInDom(view, networkId);
      // Ctrl+hover preview on wiki-links/file-links/URLs inside the comment
      // text (task «Предпросмотр содержимого с зажатым Ctrl», stage 2/3).
      // Marking does not need to wait for the wiki-link resolution above —
      // the wiki resolvers re-check the live DOM (title text, the
      // `wiki-link-deleted` class) lazily at hover time, well after that
      // promise settles.
      wireCommentLinksInDom(view);
      // Полуфокус ссылок и date-чипов в просмотре (требование b0be323e, задача
      // edf978c4): ссылка — точка Tab, Enter/Space = клик. Ставится после
      // разметки, до декораций; идемпотентно.
      wireWikiLinkKeys(view);
      // Сворачивание разделов комментария (0.12.1, задача 634f1412): индикаторы
      // и восстановление свёрнутости в просмотре. Блоки трансклюзий — своим
      // состоянием на путь вставки (ТП2, задача 1b405a92, требование e04d84f7).
      decorateCommentView(view, collapseState, collapseScopeFor);
      // Шапки-чипы «имя · раздел» блоков трансклюзий в просмотре (задача
      // 68591b8a): имена — из карты того же прохода развёртки, что нарисовал
      // блок. Идемпотентно (прежняя шапка снимается).
      decorateViewTransclusionChips(view, transclusionTitles ?? new Map());
      // «Замочки» чужих захватов источников трансклюзий в просмотре (ошибка
      // f60f99e0): та же карта захватов (`lock-cache`), что у правки. Разметка
      // идемпотентна (её повторяет подписка на переходы кэша), подписка одна на
      // приложение — поля пересоздаются, «подписка на поле» текла бы.
      decorateViewTransclusionLocks(view);
      wireViewTransclusionLocks();
      // Чекбоксы задач в режиме просмотра кликабельны (0.16.1, задача
      // `cfb8cb72`, пункт 8): клик переключает `- [ ]` ↔ `- [x]` в `body_md`
      // источника тем же `etn.comments.update`. Подключение повторяется на
      // каждой перерисовке просмотра (разметка пересоздаётся), прежнее —
      // снимается.
      detachTaskCheckboxes?.();
      detachTaskCheckboxes = null;
      const commentIdOfView = opts.commentContext?.getCommentId;
      if (commentIdOfView !== undefined) {
        detachTaskCheckboxes = wireTaskCheckboxes(view, () => {
          const commentId = commentIdOfView();
          if (commentId === null) return null;
          return {
            commentId,
            beginSave: (id) => opts.commentContext?.beginTaskSave?.(id) ?? (() => undefined),
            onSaved: (md, html, comment) => {
              // Снапшот просмотра — новый: следующая правка начнётся с него,
              // а разметку чекбоксов уже переключил сам клик. Версию/HTML
              // получает и владелец поля (пункт 2 пачки 3): иначе realtime-эхо
              // своей правки выглядело внешним изменением и перерисовывало
              // просмотр, сбрасывая прокрутку к первой строке.
              currentMd = md;
              currentHtml = html;
              refreshLengthHint(md);
              opts.commentContext?.onTaskSaved?.(comment);
            },
          };
        });
      }
    } else if (opts.placeholder !== undefined && opts.placeholder !== '') {
      // Пустой комментарий — показываем плейсхолдер (задача 8ab775d9).
      const ph = el('div', 'md-field-placeholder', opts.placeholder);
      view.append(ph);
    }
    // Возврат прокрутки/фокуса после явного выхода из правки (задача 155b521c):
    // делается после отрисовки, когда высоты просмотра восстановлены.
    applyViewRestore();
  };

  const renderView = (): void => {
    // Развёртка трансклюзий в просмотре (задача a2b68d72): ссылки-трансклюзии
    // разворачиваются общим механизмом `@etn/markdown`, а рендер рисует блоки с
    // фоном по уровням и плашками ошибок источника. Асинхронно (нужны тексты
    // источников) — с защитой от гонок по счётчику и режиму правки.
    //
    // Разметка позиций ведётся по РАЗВЁРНУТОМУ тексту (sourceMap), поэтому
    // смещения не совпадают с `body_md`; `buildExpandedSourceMap` строит карту
    // «развёрнутый → исходник», и двойной клик вне блока трансклюзии входит в
    // правку кареткой в месте клика (ошибка 0fdd8c86). Развёрнутый текст с
    // маркерами даёт публичный шов `transclusionInternals.expandWithLoader` —
    // тот же путь развёртки, что и у блоков в правке.
    if (opts.sourceMapView === true && parseTransclusions(currentMd).length > 0) {
      const seq = ++renderSeq;
      view.replaceChildren();
      const md = currentMd;
      void transclusionInternals
        .expandWithLoader(md, defaultTransclusionLoader(networkId))
        .then(({ text, titles }) => {
          if (seq !== renderSeq || editing) return;
          const html = renderMarkdown(text, {
            sourceMap: true,
            transclusion: { labels: transclusionLabels() },
          });
          viewMap = buildExpandedSourceMap(md, text);
          paintView(html, titles);
        })
        .catch(() => {
          if (seq === renderSeq && !editing) {
            viewMap = null;
            paintView(currentHtml);
          }
        });
      return;
    }
    renderSeq += 1;
    viewMap = null;
    paintView(viewHtml());
  };

  // Поле с трансклюзиями перерисовывает просмотр, когда realtime сообщает о
  // правке его источника (ошибка `402a70db`) — карточка «Дневника» при правке
  // ЧУЖОЙ мысли не перестраивается (keyed-сверка видит неизменную запись).
  // В правке просмотр не трогаем: блоки живут во вложенных редакторах.
  if (opts.sourceMapView === true) {
    ensureTransclusionViewRefresh();
    const entry: TransclusionViewEntry = {
      isAlive: () => root.isConnected,
      networkId: () => networkId,
      sources: () => transclusionSourceIds(currentMd),
      refresh: () => {
        if (!editing && !mounting) renderView();
      },
    };
    transclusionViews.add(entry);
  }

  /**
   * Явный жест «клик вне поля» — второе основание выхода в просмотр (единое
   * правило: выход только по явному жесту, ошибки `ea9c76d3`/`e2c6c66c`/
   * `0cb75868`). Коммит по `focusout` больше не срабатывает при
   * `relatedTarget = null`, поэтому клик по НЕфокусируемому месту (холст,
   * карточка мысли) выходил бы из правки молча; ловим его «кликом вне» —
   * ЕДИНЫМ механизмом `lib/ui` (`watchOutsideTap`, сторож `guard-ui-popover`),
   * наш слой лишь описывает, какие узлы удерживают поле. Слушатель живёт только
   * пока поле в правке.
   */
  let stopOutsideTap: (() => void) | null = null;
  const attachOutsidePointer = (): void => {
    if (stopOutsideTap !== null) return;
    if (typeof document === 'undefined') return;
    stopOutsideTap = watchOutsideTap(
      (target) => ownsNode(target),
      () => {
        if (editing && !mounting) commitOrRevert();
      },
    );
  };
  const detachOutsidePointer = (): void => {
    stopOutsideTap?.();
    stopOutsideTap = null;
  };

  /**
   * Запрос «живые правки — на запись» перед сменой поколения рабочего
   * пространства (ошибка b48d4737, класс ceb98de2). Жест клавиатурный — «клик
   * вне» не приходит; фокус может держать сосед по группе единой правки
   * (заголовок дневниковой записи), поэтому своего `focusout` у поля нет.
   * Слушатель живёт только пока поле в правке и повторяет жест «клик вне» —
   * тот же `commitOrRevert` (идемпотентен: повторной записи не будет).
   */
  const onFlushLiveEdits = (): void => {
    if (editing && !mounting) commitOrRevert();
  };
  const attachFlushListener = (): void => {
    if (typeof document === 'undefined') return;
    document.addEventListener(FLUSH_LIVE_EDITS_EVENT, onFlushLiveEdits);
  };
  const detachFlushListener = (): void => {
    if (typeof document === 'undefined') return;
    document.removeEventListener(FLUSH_LIVE_EDITS_EVENT, onFlushLiveEdits);
  };

  const showView = (): void => {
    // Явный выход в просмотр — отложенная проверка снятия больше не нужна.
    cancelDetachCommit();
    const wasEditing = editor !== null && !area.classList.contains('hidden');
    detachOutsidePointer();
    detachFlushListener();
    // Выход из правки поля закрывает вложенные редакторы блоков: их инстансы
    // живут ровно столько, сколько открыта правка (состояние правок блоков —
    // задача «Черновики», `e9dfc2df`).
    if (wasEditing) nestedStore?.dispose();
    nestedStore = null;
    // Захваты источников снимаются пакетно при записи/отмене/выходе (задача
    // «Единая запись», `e9dfc2df`).
    void sourceLocks?.release();
    sourceLocks = null;
    editing = false;
    editEscapeOverlay?.release();
    editEscapeOverlay = null;
    deactivateFieldKeys();
    root.classList.remove('md-field--editing');
    modeActions.setEditing(false);
    area.classList.add('hidden');
    view.classList.remove('hidden');
    renderView();
    search.refresh();
    refreshLengthHint();
    if (wasEditing) opts.onEditChange?.(false);
  };

  /**
   * Debounce-запись черновиков правок источников трансклюзий (задача
   * `6a085e01`, ошибка `1b5446af`): «грязный» блок зеркалится в локальное
   * хранилище черновиков тем же механизмом, что и правка комментария/заголовка
   * (`createDraftMirror`, `drafts.ts`), и переживает перезапуск. Ключ — владелец
   * поля + источник + раздел. Зеркало на блок: `settle` гасит поколение
   * (опоздавшая запись удалит себя, а не воскреснет после записи/отмены),
   * `flush` пишет финальный текст после начатых записей.
   */
  const sourceDraftMirrors = new Map<string, DraftMirror>();
  const sourceDraftMirror = (key: string): DraftMirror => {
    const existing = sourceDraftMirrors.get(key);
    if (existing !== undefined) return existing;
    const { sourceId, section } = parseBlockEditorKey(key);
    const mirror = createSourceDraftMirror({
      networkId,
      ownerKey: () => draftOwnerKey,
      sourceId,
      section,
      // Текст читается в момент записи: сигнал «блок грязный» приходит без
      // текста, а до срабатывания debounce пользователь мог напечатать ещё.
      read: () => nestedStore?.text(key) ?? null,
    });
    sourceDraftMirrors.set(key, mirror);
    return mirror;
  };
  const scheduleSourceDraft = (key: string): void => {
    sourceDraftMirror(key).schedule();
  };
  /**
   * Гасит отложенные записи черновиков (запись/отмена). Уже начавшиеся записи
   * сами удалят свою строку по возвращении id — черновик не воскреснет.
   */
  const settleSourceDraftMirrors = (): void => {
    for (const mirror of sourceDraftMirrors.values()) mirror.settle();
  };
  /** Немедленно сохраняет черновики переданных «грязных» блоков (офлайн-уход). */
  const flushSourceDrafts = (saves: readonly TransclusionBlockSave[]): void => {
    for (const save of saves) void sourceDraftMirror(save.key).flush(save.text);
  };

  /**
   * Отложенная проверка «поле сняли с документа во время правки» (ошибка
   * ceb98de2). `focusout` без `relatedTarget` — это либо внутренняя навигация
   * (снятие вложенного редактора блока трансклюзии, программный `blur()`), либо
   * уход из поля вместе с его панелью: переключение вкладки редактора/сети,
   * пересборка панели на другую сущность, смена экрана. В первом случае поле
   * остаётся в документе, во втором — снято. Различаем проверкой
   * `isConnected` следующим тиком: к этому моменту синхронная пересборка DOM
   * закончена, а переставленное живое поле снова подключено. Снятое поле
   * записывает правку ОДИН раз (это уход из поля, не Esc); контракт ошибки
   * ecdb2e7a сохраняется — за снятым полем никаких повторных коммитов нет.
   */
  const scheduleDetachCommit = (): void => {
    if (detachCommitTimer !== null) return;
    detachCommitTimer = window.setTimeout(() => {
      detachCommitTimer = null;
      if (!editing || mounting || editor === null || commitPending) return;
      if (root.isConnected !== false) return;
      commitOrRevert(true);
    }, 0);
  };
  /** Гасит отложенную проверку снятия (фокус вернулся в поле). */
  const cancelDetachCommit = (): void => {
    if (detachCommitTimer === null) return;
    window.clearTimeout(detachCommitTimer);
    detachCommitTimer = null;
  };

  const commitOrRevert = (allowDetached = false): void => {
    // Поле уже снято с документа (панель пересобрана на другую сущность, а
    // правка осталась открытой после сбоя записи): коммитить некуда — выходим,
    // НЕ отпуская слушатель. Без этого «клик вне» зависшего поля пытался
    // записать правку на КАЖДОЕ нажатие по интерфейсу, в том числе по другой
    // мысли: каждое сохранение давало «a permanent comment already exists»
    // (ошибка ecdb2e7a). Слушатель отпускает `dispose` при реальном демонтаже
    // панели; пока поле лишь отсоединено (вкладка кэширована и не показана),
    // оно вернётся в документ и продолжит работать как обычно.
    // `allowDetached` — единственное исключение: уход из поля снятием с
    // документа (ошибка ceb98de2, см. `scheduleDetachCommit`). Коммит там
    // запускается один раз и только из отложенной проверки.
    if (!allowDetached && root.isConnected === false) return;
    // Поле не в правке — коммитить нечего (идемпотентность: после выхода в
    // просмотр поздний `focusout`/повторный жест не запускают вторую запись).
    if (!editing || mounting || editor === null || commitPending) return;
    const store = nestedStore;
    const md = editor.getValue();
    if (cancelled) {
      // Esc: правка отбрасывается целиком — окружение и вложенные редакторы
      // блоков возвращаются к загруженному тексту, захваты снимаются (в
      // `showView`). Esc-отмена едина для всего поля (задача `e9dfc2df`).
      if (md !== currentMd) opts.onCancel?.();
      store?.rollbackAll();
      // Откат к сохранённому тексту — не набор пользователя: `silent`, иначе
      // `onInput` запускает debounce и пишет «мёртвый» черновик уже
      // сохранённого текста (ошибка 5726744b — источник вечного
      // `comment version mismatch` после Esc). Синхронизация вне правки —
      // пределом длины не ограничивается (`syncEditorValue`).
      syncEditorValue(editor, currentMd);
      // Отменённая правка не должна воскреснуть из черновиков источников
      // (задачи `6a085e01`, ошибка `1b5446af`): debounce гасится поколением,
      // строки владельца удаляются, опоздавшая запись удалит себя сама.
      settleSourceDraftMirrors();
      if (draftOwnerKey !== undefined) void clearSourceDrafts(networkId, draftOwnerKey);
      showView();
      return;
    }
    // Единая запись (задача `e9dfc2df`): окружение (контейнер) + все «грязные»
    // источники трансклюзий. Текст блоков живёт во вложенных редакторах и в
    // документ контейнера не попадает, поэтому источники собираются из
    // хранилища инстансов.
    const saves = store === null ? [] : dirtyBlockSaves(store);
    let envChanged = md !== currentMd;
    // Единая правка записи: текст тела мог не меняться, но коммит обязан уйти —
    // заголовок живёт рядом и пишется тем же `onSave` (см. `externalChanges`).
    // При неизменных теле И внешних полях коммит не уходит (лишний PATCH).
    if (opts.externalChanges?.() === true && opts.onSave !== undefined) envChanged = true;
    if (!envChanged && saves.length === 0) {
      showView();
      return;
    }
    // Офлайн-безопасность (задача `6a085e01`): поле с правками блоков без связи
    // уходит в просмотр БЕЗ записи — правки остаются в черновиках (записаны
    // немедленно) и восстановятся при следующем входе в правку.
    if (saves.length > 0 && !canSave()) {
      offlineNotice();
      settleSourceDraftMirrors();
      flushSourceDrafts(saves);
      showView();
      return;
    }
    const onSave = opts.onSave;
    if (envChanged && onSave === undefined) {
      // No autosave: without a client renderer we cannot preview unsaved md.
      syncEditorValue(editor, currentMd);
      showView();
      return;
    }
    // Флаг ставится СИНХРОННО: пока запись не разрешилась, `editing` ещё true,
    // и повторный коммит (см. `commitPending`) надо отсечь.
    commitPending = true;
    settleSourceDraftMirrors();
    const writeEnv = envChanged && onSave !== undefined ? () => onSave(md) : null;
    // Гарантируем, что все «грязные» блоки уже в черновиках (debounce мог не
    // сработать), и только затем пишем: успех чистит черновики уже после их
    // фактической записи, частичный сбой оставляет несохранённые.
    const flush =
      draftOwnerKey === undefined || saves.length === 0
        ? Promise.resolve()
        : Promise.all(saves.map((save) => sourceDraftMirror(save.key).flush(save.text))).then(
            () => undefined,
          );
    void flush
      .then(() => commitTransclusionEdit({ networkId, saves, writeEnv }))
      .then((result) => {
        for (const key of result.savedKeys) store?.markSaved(key);
        for (const key of result.failedKeys) store?.markError(key);
        // Записанные источники больше не черновики; сбойные строки остаются —
        // восстановятся при следующем входе в правку.
        if (draftOwnerKey !== undefined && result.savedKeys.length > 0) {
          void clearSourceDrafts(networkId, draftOwnerKey, result.savedKeys);
        }
        if (result.failedKeys.length === 0 && result.envOk) {
          if (envChanged) {
            currentMd = md;
            if (result.envHtml !== null) currentHtml = result.envHtml;
          }
          showView();
          return;
        }
        // Сбой записи: называем конкретные сбойные блоки (если они есть) и/или
        // причину сбоя окружения. Блок-специфичное сообщение не показывается при
        // нуле блоков — поле без трансклюзий получает своё сообщение об ошибке
        // записи окружения (ошибка `7399c9ec`). Редактор остаётся открытым,
        // сбойные блоки помечены (`markError`) — повторите запись.
        reportCommitFailures({
          networkId,
          result,
          notify: (message, level) => notice(message, level),
        });
      })
      .catch((err) => {
        // Неожиданный сбой самого коммита (не записи окружения/блоков).
        notice(t('comment.save.failed', errText(err)), 'error');
      })
      .finally(() => {
        commitPending = false;
      });
  };

  /** Mounts a fresh editor for the current markdown. */
  const mountEditor = (
    locate?: MdSourceSelection,
    enterBlockAt?: { position: number; findText?: string },
  ): void => {
    mounting = true;
    editor?.destroy();
    // Свежее хранилище вложенных редакторов: прежние инстансы принадлежали
    // предыдущей сборке поля.
    nestedStore?.dispose();
    nestedStore = new NestedEditorStore();
    // Отложенные записи черновиков источников прошлой сборки неактуальны
    // (поколение гасит их; опоздавшие удалят себя сами, ошибка `1b5446af`).
    settleSourceDraftMirrors();
    const store = nestedStore;
    cancelled = false;
    // Записи реестра команд комментария нужны до сборки расширений: сочетания
    // CM6-жестов (`Esc`, `Ctrl+Enter`) берутся из реестра с переопределениями.
    registerCommentActions();
    editor = createMdEditor(currentMd, {
      // Контекст владельца строк — тихая подсказка задачи (ошибка f720cfff).
      ...(opts.taskHintContext !== undefined ? { taskHintContext: opts.taskHintContext } : {}),
      onInput: (md) => {
        opts.onInput?.(md);
        refreshLengthHint(md);
      },
      onEscape: () => {
        if (exitGestures?.onCancel === undefined) finishEdit(true);
        else exitGestures.onCancel();
      },
      // Ctrl+Enter (M10): явный коммит — решение принимаем сами, а не по
      // focusout (единое правило выхода). С записями реестра обработчик даёт
      // владелец поля (строка задачи сохраняет себя сама).
      onCommit: () => {
        if (exitGestures === null) finishEdit(false);
        else exitGestures.onSave();
      },
      // Жесты CM6 следуют реестру действий: переназначение записи отмены или
      // сохранения меняет привязку и во время правки (сценарий 8c504e1c). У
      // прочих markdown-полей предикатов нет — прежние статические
      // `Escape`/`Mod-Enter`.
      ...(exitGestures !== null
        ? {
            isCancelChord: (event: KeyboardEvent) =>
              actionEventMatches(exitGestures.cancelActionId, event),
            isCommitChord: (event: KeyboardEvent) =>
              actionEventMatches(exitGestures.saveActionId, event),
          }
        : {}),
      onBlur: (event) => {
        // Фокус ушёл на элемент самого поля (панель поиска и т.п.) или в группу
        // единой правки (заголовок записи) — правка остаётся открытой; коммит
        // только при уходе фокуса наружу.
        if (isDomNode(event.relatedTarget) && !ownsNode(event.relatedTarget)) commitOrRevert();
      },
      // Точечное Prec.high-перекрытие сочетаний команд, которые иначе
      // «съедает» CM6 (Ctrl+I/U, Ctrl+Shift+K, Tab/Shift+Tab, Alt+↑/↓).
      extraExtensions: [
        // Жёсткий предел длины значения (задача 3e106642): фильтр транзакций,
        // а не обрезка — сохранённое длинное значение остаётся целиком.
        ...(opts.lengthLimit?.hard !== undefined
          ? [markdownLengthLimitExtension(Math.max(0, Math.floor(opts.lengthLimit.hard)))]
          : []),
        commentFieldKeymapExtension(),
        commentCollapseExtension(collapseState),
        // Фабрика состояний свёрнутости блоков трансклюзий (ТП2, задача
        // 1b405a92): виджеты блоков читают её и декорируют своё содержимое.
        collapseScopeExtension(collapseScopeFor),
        // Хранилище вложенных редакторов блоков (задача 73ae1d4b): виджет блока
        // берёт из него DOM активного инстанса.
        blockEditorStoreFacet.of(store),
        // Хост поля (задача «Единая запись», `e9dfc2df`): «грязный» сигнал
        // блока, единая запись по Ctrl+Enter внутри блока, отмена всей правки
        // по Esc внутри блока и догрузка захвата источника при монтировании
        // вложенного блока.
        blockEditorHostExtension({
          // «Грязный» блок зеркалится в черновик (задача `6a085e01`).
          onBlockDirty: (key) => scheduleSourceDraft(key),
          onCommitEdit: () => {
            finishEdit(false);
          },
          onCancelEdit: () => {
            finishEdit(true);
          },
          onBlockMounted: (sourceId) => {
            void sourceLocks?.acquire([sourceId]);
          },
          // Восстановление черновика правки источника при монтировании блока
          // (задача `6a085e01`): текст черновика возвращается вложенному
          // редактору вместо загруженного источника, блок встаёт «грязным».
          getBlockDraft: async (sourceId, section) => {
            if (draftOwnerKey === undefined) return null;
            const draft = await findSourceDraft(networkId, draftOwnerKey, sourceId, section);
            return draft === null ? null : draft.value;
          },
        }),
      ],
    });
    // Pasting files (screenshots / copied files) saves them as server-stored
    // attachments of the owner entity and inserts a markdown reference at the
    // caret: images embed as `![alt](etnimg:…)`, other files as a link.
    // Pasting an internal clipboard of thoughts inserts wiki-link references
    // (workplan L26) — checked first so the file path doesn't run.
    //
    // Capture phase: CodeMirror handles `paste` on its contentDOM (a child of
    // `editor.dom`), so a bubble-phase listener here would run *after* CM6
    // had already inserted the system-clipboard text — our preventDefault
    // could no longer undo that and the paste produced "text + wiki-link"
    // (bug 731a9d16). In capture we run first; CM6 skips events that are
    // already defaultPrevented, so exactly one of the two inserts happens.
    editor.dom.addEventListener(
      'paste',
      (event) => {
        if (editor === null) return;
        if (handleClipboardThoughtsPaste(event, editor)) return;
        const owner = opts.attachmentsOwner;
        if (owner === undefined) return;
        const files = event.clipboardData?.files;
        if (files === undefined || files.length === 0) return;
        event.preventDefault();
        void insertClipboardFiles(editor, owner, Array.from(files));
      },
      true,
    );
    // Drag&Drop файла-картинки в поле (задача 87c455db): тот же путь, что и
    // вставка из буфера — файл уходит вложением на владельца, в каретку
    // вставляется ссылка по id. Прочие переносимые данные (текст, мысли)
    // не перехватываем — обработчики идут только по файлам-картинкам.
    //
    // Capture-фаза, как у `paste` (ошибка приёмки): CodeMirror обрабатывает
    // файловый drop сам (на contentDOM, раньше bubble-слушателя) и для
    // ТЕКСТОВЫХ файлов вставляет их содержимое. Растровые картинки отсекает
    // его бинарный guard, но `.svg` (image/svg+xml — текстовый образ) дал бы
    // ДВОЙНУЮ вставку: сырой SVG-текст от CM6 + наша ссылка. В capture наш
    // обработчик идёт первым и `preventDefault` гасит ветку CM6; без
    // файлов-картинок управление возвращается CM6 (никакого вмешательства).
    editor.dom.addEventListener(
      'dragover',
      (event) => {
        if (opts.attachmentsOwner === undefined) return;
        if (imageFilesFrom(event.dataTransfer?.files ?? []).length === 0) return;
        event.preventDefault();
        if (event.dataTransfer !== null) event.dataTransfer.dropEffect = 'copy';
      },
      true,
    );
    editor.dom.addEventListener(
      'drop',
      (event) => {
        if (editor === null) return;
        const owner = opts.attachmentsOwner;
        if (owner === undefined) return;
        const files = imageFilesFrom(event.dataTransfer?.files ?? []);
        if (files.length === 0) return;
        event.preventDefault();
        void insertClipboardFiles(editor, owner, files);
      },
      true,
    );
    // Контекстное меню редактора: команды форматирования поля (ТП1 «Команды
    // редактирования комментария», задача 3d6f98cb) плюс «Вставить текст
    // шаблона из типа мысли» (08-ui-spec.md §6.4) и «Вставить ссылку на
    // публикацию…» (0.11.1, задача 3275fd8d, требование 7f583ef9). Раскладка
    // команд повторяет тулбар, без служебных подменю (элемент 0562e0e3).
    editor.dom.addEventListener('contextmenu', (event) => {
      if (editor === null) return;
      const items: MenuItem[] = buildCommentMenuItems(commandHost);
      const extras: MenuItem[] = [];
      // Все четыре пункта вставки — записи реестра области `comment-field`
      // (ошибка d90a5e64): сборка вынесена в функции с `actionId`, исполнение
      // идёт `runCommentCommand`, палитра видит те же команды и условия.
      const templateItem = insertTemplateMenuItem(commandHost);
      if (templateItem !== null) extras.push(templateItem);
      extras.push(insertPublicationMenuItem(commandHost));
      // ТЗ5 «Дневник без псевдослота»: рядом с «Вставить ссылку на публикацию…»
      // — «Вставить ссылку на мысль» и «Вставить трансклюзию мысли». Без
      // контекста комментария (нечего дать в родители новой мысли) недоступны.
      // «Вставить картинку…» (задача 87c455db) — диалог-адаптер resource-picker;
      // доступен полям с владельцем вложений (комментарий постоянный/дневниковый).
      // Сборка пункта — `insertImageMenuItem` (ошибка eb49417c): пункт несёт
      // `actionId`, а команда открывается только через реестр, не своей копией.
      const insertImageItem = insertImageMenuItem(commandHost);
      if (insertImageItem !== null) extras.push(insertImageItem);
      extras.push(...commentThoughtInsertMenuItems(commandHost));
      items.push(MENU_SEPARATOR, ...extras);
      event.preventDefault();
      const menuRoot = showMenuAt(event.clientX, event.clientY, items);
      // Клик по пункту меню не должен снимать фокус/выделение редактора —
      // иначе поле выйдет из правки и команда не применится к выделению.
      // Общий механизм меню: делегированный обработчик покрывает и лениво
      // построенные строки подменю (ошибка 64b18420).
      guardMenuFocus(menuRoot);
    });
    // Тулбар — верхняя панель поля; живёт внутри `area`, поэтому виден только в
    // правке (`area` скрыта в просмотре) — требование 6f8575a5. Собирается
    // после редактора: кнопки сразу отражают состояние текущего выделения.
    //
    // Документ редактора — в отдельном контейнере прокрутки `.md-field-scroll`
    // (ошибка f65add20): в ограниченном по высоте поле (оболочка комментария
    // `--fill`) прокручивается только текст. Тулбар (первый ребёнок `area`) и
    // панель кнопок режима (`.md-field-actions` — сиблинг `area` под полем)
    // остаются на месте и не уезжают вместе с текстом. В растущем поле контейнер
    // растёт по содержимому — прокрутки нет.
    const scroller = div('md-field-scroll');
    scroller.append(editor.dom);
    area.replaceChildren(buildCommentToolbar(commandHost), scroller);
    mounting = false;
    // Вход по клику в просмотре — каретка/выделение в месте клика; программный
    // вход (кнопка, восстановление черновика) — каретка в конец (как раньше).
    if (locate !== undefined) editor.setSelection(locate.anchor, locate.head);
    else editor.focusToEnd();
    // Двойной клик по слову ВНУТРИ блока трансклюзии в просмотре (ошибка
    // f3dd9fe3): вход в правку сам блок не открывал — каретка оставалась на
    // ссылке-атоме перед блоком. Открываем вложенный редактор и ставим
    // выделение по слову под кликом.
    if (enterBlockAt !== undefined && editor !== null) {
      const enteredEditor = editor;
      // Отложенно: `showEdit` после `mountEditor` ещё ставит захваты/подписки и
      // снимает флаги — вход в блок делаем следующим тиком, когда состояние
      // поля стабилизировалось (иначе плагин трансклюзий успевал пересобрать
      // декорации и снять активность блока).
      window.setTimeout(() => {
        if (editor === enteredEditor) {
          enteredEditor.enterBlockAt(enterBlockAt.position, enterBlockAt.findText);
        }
      }, 0);
    }
  };

  const showEdit = (
    md?: string,
    locate?: MdSourceSelection,
    enterBlockAt?: { position: number; findText?: string },
  ): void => {
    // Чужой захват: правка не начинается, текст остаётся доступен в просмотре.
    if (!editing && opts.beforeEdit !== undefined && !opts.beforeEdit()) return;
    if (!editing) {
      // Вход с просмотра: запоминаем экранную позицию чтения и снимаем чужой
      // флаг возврата (клик вне поля фокус не возвращает).
      editScrollSnapshot = captureViewScroll();
      restoreViewAfterEdit = false;
    }
    if (md !== undefined) currentMd = md;
    view.classList.add('hidden');
    area.classList.remove('hidden');
    editing = true;
    // `Escape` принадлежит правке: верхний слой реестра диспетчера отменяет её
    // (то же, что делает CM6, когда фокус доходит до поля). В поле комментария
    // слой уважает реестр действий: отменяет только ДЕЙСТВУЮЩЕЕ сочетание
    // `comment.cancel` (иначе переопределение не вытесняло бы умолчание — слой
    // разбирается раньше контекстов). Прочие markdown-поля не входят в область
    // `comment-field` — у них `Esc` отменяет как раньше (задача 631bf35d).
    editEscapeOverlay ??= pushKeyOverlay({
      id: 'markdown-edit',
      onEscape: (event) => {
        if (exitGestures !== null && !actionEventMatches(exitGestures.cancelActionId, event)) {
          return false;
        }
        finishEdit(true);
        return true;
      },
    });
    root.classList.add('md-field--editing');
    modeActions.setEditing(true);
    mountEditor(locate, enterBlockAt);
    // Пакетный захват всех мыслей-источников трансклюзий текста на время
    // правки поля (задача «Единая запись», `e9dfc2df`): источники берутся из
    // текущего документа; вложенные догружаются при монтировании блоков
    // (`onBlockMounted`). Чужой захват — блок только для чтения, остальные
    // редактируются (индикатор показывает `lock-cache`).
    sourceLocks = new TransclusionLockSet();
    void sourceLocks.acquire(transclusionSourceIds(currentMd));
    activateFieldKeys();
    // Явный жест выхода — клик вне фокусной области поля (см.
    // `onOutsidePointerDown`).
    attachOutsidePointer();
    attachFlushListener();
    search.refresh();
    refreshLengthHint();
    opts.onEditChange?.(true);
  };

  // Programmatic focus (e.g. the editor rebuild refocus, editor.ts) lands on
  // the wrapper and is delegated to the editor.
  area.addEventListener('focus', () => editor?.focus());
  /**
   * Выделение в просмотре → диапазон исходника (задача 189da39e): двойной
   * клик по слову переводит выделение браузера в позиции markdown через
   * разметку позиций рендерера. Для просмотра с развёрнутыми трансклюзиями
   * смещения разметки — в координатах развёрнутого текста и переводятся картой
   * `viewMap` (ошибка 0fdd8c86). `undefined` — разметки нет (просмотр без
   * `sourceMapView`) или выделение вне поля — тогда вход в правку без офсета.
   */
  const selectionInView = (): MdSourceSelection | undefined =>
    viewSelectionToSourceRange(view, viewMap);

  /**
   * Позиция ВНЕШНЕЙ ссылки-трансклюзии в `body_md` для двойного клика в
   * просмотре внутри ВЛОЖЕННОГО блока (ошибка `23570aef`): ссылки вложенного
   * источника в контейнере нет (текст приходит из источника другой мысли —
   * ошибка `5ecb9f0b`). Вход в правку ставит каретку на внешний блок — далее
   * вложенный редактор открывается входом кареткой (задача `73ae1d4b`).
   * `null` — внешний блок или вне блоков: прежнее поведение по карте смещений.
   */
  const nestedOuterRefStart = (event: MouseEvent): number | null => {
    const target = event.target as Element | null;
    const blockEl =
      target !== null && typeof target.closest === 'function'
        ? target.closest(`.${TRANSCLUSION_BLOCK_CLASS}`)
        : null;
    const block = transclusionBlockInfo(blockEl);
    // Внешний блок в просмотре — прежнее поведение (каретка на внешнюю ссылку).
    if (block === null || blockEl === null || block.depth <= 1) return null;
    let outerFrom: number | null = null;
    const offsets = viewSelectionOffsets(view);
    if (offsets !== null && viewMap !== null) {
      outerFrom = outerRefStartForNested(viewMap, offsets.from);
    }
    if (outerFrom === null) outerFrom = outerRefStartFromDom(blockEl, currentMd);
    return outerFrom;
  };

  /** Слово под двойным кликом (выделение браузера), либо пусто. */
  const wordUnderEvent = (event: MouseEvent): { findText?: string } => {
    void event;
    const word = (view.ownerDocument.getSelection?.()?.toString() ?? '').trim();
    return word === '' ? {} : { findText: word };
  };

  /**
   * Цель двойного клика — ВНЕШНИЙ блок трансклюзии в просмотре (ошибка
   * `f3dd9fe3`): позиция его ссылки в `body_md` и слово под кликом. `undefined` —
   * клик вне блока (или во вложенном: за него отвечает `nestedOuterRefStart`):
   * прежнее поведение по карте смещений.
   */
  const viewBlockTarget = (
    event: MouseEvent,
  ): { position: number; findText?: string } | undefined => {
    const target = event.target as Element | null;
    const blockEl =
      target !== null && typeof target.closest === 'function'
        ? target.closest(`.${TRANSCLUSION_BLOCK_CLASS}`)
        : null;
    const block = transclusionBlockInfo(blockEl);
    if (block === null || block.depth > 1) return undefined;
    const ref = parseTransclusions(currentMd).find(
      (r) => r.sourceId === block.sourceId && r.section === block.section,
    );
    if (ref === undefined) return undefined;
    return { position: ref.start, ...wordUnderEvent(event) };
  };

  view.addEventListener('dblclick', (event) => {
    const blockTarget = viewBlockTarget(event);
    const outerFrom = nestedOuterRefStart(event);
    if (outerFrom !== null) {
      showEdit(
        undefined,
        { anchor: outerFrom, head: outerFrom },
        { position: outerFrom, ...wordUnderEvent(event) },
      );
      return;
    }
    showEdit(undefined, selectionInView(), blockTarget);
  });

  /**
   * Точка окна для позиции ИСХОДНИКА в просмотре — анкер поповера дедупа
   * «Создать мысль из выделенного» (требование `14539728`): блок разметки
   * единого рендерера, в который попадает позиция (внутри блока трансклюзии
   * карта переводит позицию в её ссылку). Точности до блока хватает поповеру.
   */
  const viewPointAtSource = (position: number): { x: number; y: number } | null => {
    const blocks = Array.from(view.querySelectorAll<HTMLElement>(`[${MD_SOURCE_START_ATTR}]`));
    let hit: HTMLElement | null = null;
    for (const block of blocks) {
      const raw = Number.parseInt(block.getAttribute(MD_SOURCE_START_ATTR) ?? '', 10);
      if (!Number.isFinite(raw)) continue;
      const source = viewMap === null ? raw : mapViewOffsetToSource(viewMap, raw);
      if (source === null || source > position) continue;
      hit = block;
    }
    if (hit === null) return null;
    const rect = hit.getBoundingClientRect();
    return { x: rect.left, y: rect.top };
  };

  /**
   * Контекстное меню ПРОСМОТРА (0.17.2, задача `c410ab3c`): по правому клику
   * на непустом выделении — три команды создания мыслей («Создать мысль из
   * раздела», «Создать мысль из выделенного», «Разделить выделение на мысли»;
   * паритет с меню правки, круг 2) и копирование, без входа в правку. Меню
   * собирает общий словарь (`buildCommentViewMenuItems`), выделение не
   * снимается (`guardMenuFocus`), сочетания пунктам не подписываются (в
   * просмотре они не действуют). Без непустого выделения, вне поля, в
   * пробельном выделении, в тексте вложенной трансклюзии и в тексте
   * ВЕРХНЕУРОВНЕВОЙ трансклюзии (диапазон схлопывается в позицию её ссылки)
   * остаётся нативное меню: исходного markdown-среза для такого выделения нет
   * (решение 6 постановки — нативное копирование остаётся).
   */
  view.addEventListener('contextmenu', (event) => {
    if (editing || opts.commentContext === undefined) return;
    const cc = opts.commentContext;
    const range = commentViewSelectionSourceRange(view, viewMap, currentMd.length);
    if (range === null || range.from === range.to) return;
    const snapshot: MdEditorSnapshot = { text: currentMd, from: range.from, to: range.to };
    // Порт записи владельца — условие доступности создания: чужие блокировки
    // (`beforeEdit`) действуют на все три команды записи, причина — тот же
    // тост, что у входа в правку (ошибка 132c80bd).
    const canCreate = cc.saveBodyMd !== undefined;
    const blocked = canCreate && opts.beforeEdit !== undefined && !opts.beforeEdit();
    const disabled = commentViewMenuDisabled(snapshot, { canWrite: canCreate, blocked });
    /** Исполняет команду тем же телом, что в правке, — через хост-снимок. */
    const run = (command: string): void => {
      // Кэш захватов мог измениться, пока меню было открыто: перед записью
      // проверяем блокировку ещё раз (причина — тост `beforeEdit`).
      if (
        COMMENT_VIEW_WRITE_COMMANDS.has(command) &&
        canCreate &&
        opts.beforeEdit !== undefined &&
        !opts.beforeEdit()
      ) {
        return;
      }
      const live = commentViewSelectionSourceRange(view, viewMap, currentMd.length);
      if (live === null || live.from === live.to) return;
      const host = createViewCommentCommandHost({
        root,
        snapshot: { text: currentMd, from: live.from, to: live.to },
        currentText: () => currentMd,
        getCommentOwner: () => ({ ownerType: cc.ownerType, ownerId: cc.ownerId }),
        getCommentParents: () => cc.getParentThoughtIds?.() ?? null,
        attachCreatedThought: (thoughtId) => cc.attachCreatedThought?.(thoughtId),
        writeBodyMd: (md) => {
          const save = cc.saveBodyMd;
          return save === undefined
            ? Promise.reject(new Error('comment view write port is not set')) // i18n: technical — недостижимо: без порта пункт недоступен
            : save(md);
        },
        onSaved: ({ body_md, body_html }) => {
          // Поле могли снять с документа, пока шла запись: перерисовывать нечего.
          if (root.isConnected === false) return;
          setMarkdownField(root, body_md, body_html);
        },
        onError: (err) => notice(t('comment.save.failed', errText(err)), 'error'),
        onStale: () =>
          notice(t('comment.save.failed', t('workspace.conflict.changed')), 'error'),
        onClipboardError: () => notice(t('comment.transclusion.menu.copyError'), 'error'),
        pointAt: viewPointAtSource,
      });
      runCommentCommand(command, host);
    };
    const items = buildCommentViewMenuItems(
      {
        'comment.createFromSection': () => run('comment.createFromSection'),
        'comment.createFromSelection': () => run('comment.createFromSelection'),
        'comment.split': () => run('comment.split'),
        'comment.copy': () => run('comment.copy'),
        'comment.copyAsText': () => run('comment.copyAsText'),
      },
      disabled,
    );
    event.preventDefault();
    const menuRoot = showMenuAt(event.clientX, event.clientY, items);
    guardMenuFocus(menuRoot);
  });

  handles.set(root, {
    showEdit,
    insertMentionLink,
    value: () => (editing && editor !== null ? editor.getValue() : currentMd),
    set: (md, html) => {
      // Эхо/повтор с ТЕМ ЖЕ содержимым (в т.ч. событие своей правки после
      // точечного обновления снапшота) не перерисовывает просмотр: замена DOM
      // сбрасывала прокрутку длинного комментария к первой строке (0.16.1,
      // живая приёмка пачки 3, пункт 2).
      const changed = md !== currentMd || html !== currentHtml;
      currentMd = md;
      currentHtml = html;
      if (changed) {
        renderView();
        if (editor !== null && !area.classList.contains('hidden')) {
          // Внешнее (серверное) обновление текста — не правка пользователя.
          syncEditorValue(editor, md);
        }
        search.refresh();
      }
      refreshLengthHint();
    },
    replaceDraft: (md) => {
      // Текст пришёл построчным слиянием с серверной правкой: снапшот
      // (`currentMd`) остаётся последним сохранённым, поэтому поле «грязное» и
      // `Ctrl+Enter` сохранит содержимое (0.16.1, задача `b36a3d49`).
      if (editor === null || !editing) return;
      syncEditorValue(editor, md);
      search.refresh();
      refreshLengthHint(md);
    },
    focusAt: (findText) => {
      showEdit();
      if (editor === null) return;
      const needle = findText ?? '';
      const position = needle !== '' ? editor.getValue().indexOf(needle) : -1;
      // Найдено — выделяем вхождение: слово, по которому кликнули в ленте
      // публикаций, остаётся выделенным (задача 189da39e); иначе — каретка в
      // начало (вхождения нет: текст изменён форматированием).
      if (position >= 0) editor.setSelection(position, position + needle.length);
      else editor.setCaret(0);
    },
    focusAtSelection: (selection) => {
      // Точный диапазон исходника (задача 59774016): `showEdit` с `locate`
      // включает правку и выделяет ровно переданные позиции `body_md`.
      showEdit(undefined, selection);
    },
    cancel: () => {
      if (editing) finishEdit(true);
    },
    commit: () => {
      if (editing) finishEdit(false);
    },
    focusEditor: () => {
      // Только фокус: каретка и незаписанный текст остаются как есть (вход
      // «Перейти в комментарий» по уже правящемуся полю, задача fd1ed139).
      if (!editing || editor === null) return false;
      editor.focus();
      return true;
    },
    focusStart: () => {
      if (!editing || editor === null) {
        showEdit();
        if (editor === null) return;
      }
      editor.setCaret(0);
      editor.focus();
    },
    focusLineStart: (lineNo: number) => {
      if (!editing || editor === null) {
        showEdit();
        if (editor === null) return;
      }
      // Смещение начала строки в текущем исходнике: редактор держит тот же
      // `currentMd`, что и поле. Строки вне документа — каретка в начало.
      const lines = (editor.getValue() ?? '').split('\n');
      let offset = 0;
      const limit = Math.max(0, Math.min(lineNo, lines.length - 1));
      for (let i = 0; i < limit; i += 1) offset += (lines[i]?.length ?? 0) + 1;
      editor.setCaret(offset);
      editor.focus();
    },
    focusTaskLine: (lineNo: number) => {
      if (!editing || editor === null) {
        showEdit();
        if (editor === null) return;
      }
      // Переход «Открыть источник» задачи постоянного комментария (0.16.1,
      // пачка 3, пункт 1): каретка сразу ПОСЛЕ маркера `- [ ] ` — в начало
      // текста задачи. Строка без маркера задачи — каретка в начало строки.
      const lines = (editor.getValue() ?? '').split('\n');
      let offset = 0;
      const limit = Math.max(0, Math.min(lineNo, lines.length - 1));
      for (let i = 0; i < limit; i += 1) offset += (lines[i]?.length ?? 0) + 1;
      editor.setCaret(offset + (taskLineBodyStart(lines[limit] ?? '') ?? 0));
      editor.focus();
    },
    dispose: () => {
      detachOutsidePointer();
      detachFlushListener();
      // Поле снимают вместе с экраном/панелью — его контекст и хост команд не
      // должны пережить поле (иначе следующий Esc/палитра адресовали бы
      // уничтоженное поле).
      deactivateFieldKeys();
      detachTaskCheckboxes?.();
      detachTaskCheckboxes = null;
      // Поле снимают вместе с экраном/диалогом — слой `Escape` правки не должен
      // пережить его и отнимать нажатие у следующего диалога.
      editEscapeOverlay?.release();
      editEscapeOverlay = null;
    },
  });

  // Комментарийный контекст (карточка ETN 34ffbd75): владелец поля нужен флоу
  // «создать отсутствующую мысль по legacy-ссылке» и открытию `etnimg://`.
  if (opts.commentContext !== undefined) {
    const cc = opts.commentContext;
    bindWikiCreateContext(root, {
      ownerType: cc.ownerType,
      ownerId: cc.ownerId,
    });
  }

  root.append(
    search.element,
    view,
    area,
    ...(lengthHint === null ? [] : [lengthHint.element]),
    modeActions.root,
  );
  showView();
  return root;
}

/** Switches an already-built field into edit mode (e.g. to restore a draft). */
export function editMarkdownField(root: HTMLElement, md?: string): void {
  handles.get(root)?.showEdit(md);
}

/**
 * Переключает поле в правку и ставит каретку по вхождению `findText` в
 * исходнике markdown (вхождение выделяется; нет вхождения — начало
 * документа). Точка входа двойного клика по тексту публикации
 * (задача ea1b5f14, пункт 4; уточнено задачей 189da39e).
 */
export function focusMarkdownFieldAt(root: HTMLElement, findText?: string): void {
  handles.get(root)?.focusAt(findText);
}

/**
 * Переключает поле в правку и выделяет ТОЧНЫЙ диапазон исходника (задача
 * 59774016): диапазон приходит от резолвера ленты публикаций
 * (`feedSelectionFromDom` → `sourceOffsetFromCaret`) и адресует вхождение под
 * двойным кликом, а не первое вхождение слова. Точка входа двойного клика по
 * тексту публикации.
 */
export function focusMarkdownFieldSelection(root: HTMLElement, selection: MdSourceSelection): void {
  handles.get(root)?.focusAtSelection(selection);
}

/**
 * Отменяет правку поля и возвращает просмотр — жест Esc, пришедший извне поля
 * (из заголовка карточки/вкладки единой правки). No-op, если поле не в правке.
 */
export function cancelMarkdownFieldEdit(root: HTMLElement): void {
  handles.get(root)?.cancel();
}

/**
 * Записывает правку поля и возвращает просмотр — жест Ctrl+Enter/«Записать»,
 * пришедший извне поля (из заголовка записи). No-op, если поле не в правке.
 */
export function commitMarkdownField(root: HTMLElement): void {
  handles.get(root)?.commit();
}

/**
 * Переводит DOM-фокус в редактор УЖЕ ОТКРЫТОЙ правки, не двигая каретку и не
 * коммитя текст: вход «Перейти в комментарий», когда постоянный комментарий уже
 * правится (задача fd1ed139, п. 3 DoD). `false` — поле не в правке.
 */
export function focusMarkdownFieldEditor(root: HTMLElement): boolean {
  return handles.get(root)?.focusEditor() ?? false;
}

/**
 * Переводит поле в правку и ставит каретку в НАЧАЛО документа, не пересоздавая
 * редактор (Enter в заголовке единой правки): набранный текст сохраняется.
 */
export function focusMarkdownFieldStart(root: HTMLElement): void {
  handles.get(root)?.focusStart();
}

/**
 * Переводит поле в правку и ставит каретку в НАЧАЛО строки `lineNo` (с нуля) —
 * переход «Открыть источник» строки задачи из панели «Дневника» (0.16.1,
 * задача `cfb8cb72`, пункт 3): запись разворачивается в правке на своей строке.
 */
export function focusMarkdownFieldLineStart(root: HTMLElement, lineNo: number): void {
  handles.get(root)?.focusLineStart(lineNo);
}

/**
 * Переводит поле в правку и ставит каретку ПОСЛЕ маркера задачи `- [ ] `
 * строки `lineNo` (0.16.1, живая приёмка, пачка 3, пункт 1): «Открыть источник»
 * задачи из постоянного комментария мысли.
 */
export function focusMarkdownFieldTaskLine(root: HTMLElement, lineNo: number): void {
  handles.get(root)?.focusTaskLine(lineNo);
}

/** Updates an already-built field's content (e.g. after an external change). */
export function setMarkdownField(root: HTMLElement, md: string, html: string): void {
  handles.get(root)?.set(md, html);
}

/**
 * Заменить ЧЕРНОВИК правки, не выдавая его за сохранённый снапшот: поле
 * остаётся «грязным», `Ctrl+Enter` сохранит содержимое. Нужно построчному
 * слиянию черновика записи с внешней правкой (0.16.1, задача `b36a3d49`).
 */
export function replaceMarkdownFieldDraft(root: HTMLElement, md: string): void {
  handles.get(root)?.replaceDraft(md);
}

/**
 * Текущий markdown поля: текст правки, пока поле в правке, иначе снапшот
 * просмотра. Нужен строке задачи (`editor/task-row-editor.ts`): она сохраняется
 * своим основанием (`Ctrl+Enter`), а не общим коммитом поля.
 */
export function markdownFieldValue(root: HTMLElement): string {
  return handles.get(root)?.value() ?? '';
}

/**
 * Освобождает поле перед снятием с документа (жизненный цикл вкладки/панели):
 * отпускает глобальные слушатели поля — «нажатие вне». Иначе правка,
 * оставшаяся открытой после сбоя записи, продолжала бы получать нажатия по
 * интерфейсу уже снятого поля и повторять запись (ошибка ecdb2e7a).
 * Идемпотентно; для узла, не являющегося полем, — no-op.
 */
export function disposeMarkdownField(root: HTMLElement): void {
  handles.get(root)?.dispose();
}

/**
 * «Вставить ссылку на <мысль>» в уже построенное поле — точка входа для меню
 * авто-подсветки упоминания, отрисованного ВНЕ поля (статичный просмотр
 * `body_html` ленты «Дневника», ошибка `616207a9`). Делегирует единственной
 * реализации поля (`insertMentionLink`): замена первого вхождения на wiki-ссылку
 * + сохранение через `onSave`. No-op для узла, не являющегося полем.
 */
export function insertMentionLinkIntoField(
  root: HTMLElement,
  thought: MentionsScanThought,
  matchedText: string,
): void {
  handles.get(root)?.insertMentionLink(thought, matchedText);
}

/**
 * Markdown-ссылка на картинку-вложение по id (требование `5943e3e8`): форма
 * `![подпись](etnimg://attachment/<id>)` устойчива к переездам файла и видна в
 * любом слое — main-процесс резолвит id в `file_path` (ADR `7682d51e`). Форма
 * по пути для вставленных в текст картинок не используется.
 */
export function attachmentImageRef(attachmentId: string, title: string): string {
  return `![${sanitizeAlt(title)}](etnimg://attachment/${encodeURIComponent(attachmentId)})`;
}

/** Markdown-ссылка на картинку по адресу (вкладка «URL» диалога вставки). */
function urlImageRef(url: string, title = ''): string {
  return `![${sanitizeAlt(title)}](${url})`;
}

/**
 * Картинки из перетаскиваемого набора (drag&drop). Фильтр по MIME: в поле
 * комментария бросают файлы-картинки, прочие файлы путь не имеет.
 */
export function imageFilesFrom(files: ArrayLike<File>): File[] {
  const picked: File[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (file !== undefined && file.type.startsWith('image/')) picked.push(file);
  }
  return picked;
}

/**
 * Загружает вложение на сервер (файл ложится в каталог `attachments/` сети),
 * возвращает созданную запись или `null` (сбой — notice). Владелец задаётся
 * вызовом (мульти-владение, тех.проект `f9b8917c`); после загрузки гасятся
 * кэши счётчиков и списка вложений владельца.
 */
async function uploadAttachment(
  owner: AttachmentsOwner,
  input: { title: string; mime_type: string; data_base64: string },
): Promise<Attachment | null> {
  const networkId = requireNetworkId();
  let attachment: Attachment;
  try {
    attachment = await etn.attachments.uploadFile(networkId, owner.ownerType, owner.ownerId, input);
  } catch {
    notice(t('attachments.notSucceededAddAttachment'), 'error');
    return null;
  }
  invalidateQueries(queryKeys.indicators(owner.ownerId));
  // Tell the editor chrome the owner's attachment set changed: the
  // «Вложения» tab (if built) reloads its list, the tab badge re-counts —
  // without this a paste from the comment field left a stale empty list
  // until the editor target changed. Кэш-путь слоя (G4): ключ списка вложений
  // владельца гасится, подписчики (вкладка/бейдж) перечитывают список.
  invalidateQueries(queryKeys.attachments(owner.ownerType, owner.ownerId));
  return attachment;
}

/**
 * Гарантирует владение вложением объектом-владельцем комментария (требование
 * 87c455db, ADR d85e17b6): выбор чужой картинки из диалога добавляет объект
 * владельцем (`POST /attachments/{id}/owners`, идемпотентно). `true` — владение
 * подтверждено (или владельца у поля нет), `false` — сбой запроса.
 */
async function ensureAttachmentOwner(
  owner: AttachmentsOwner,
  attachmentId: string,
): Promise<boolean> {
  const networkId = store.state.networkId;
  if (networkId === null) return false;
  try {
    await etn.attachments.addOwners(networkId, attachmentId, {
      owner_type: owner.ownerType,
      owner_ids: [owner.ownerId],
    });
    return true;
  } catch (err) {
    notice(`${t('attachments.owner.add.failed')}: ${errText(err)}`, 'error');
    return false;
  }
}

/**
 * Uploads files (system paste / drag&drop) to the server — it stores them under
 * the network's `attachments/` directory next to `data.db` — and inserts
 * markdown references at the caret: a by-id image reference
 * `![alt](etnimg://attachment/<id>)` for images (требование 5943e3e8), a
 * by-path `[name](…)` link for other files.
 */
async function insertClipboardFiles(
  editor: MdEditor,
  owner: AttachmentsOwner,
  files: File[],
): Promise<void> {
  for (const file of files) {
    const dataUrl = await readFileAsDataUrl(file);
    const comma = dataUrl.indexOf(',');
    const dataBase64 = comma === -1 ? '' : dataUrl.slice(comma + 1);
    const title = file.name.trim() !== '' ? file.name.trim() : 'file';
    const mime = file.type || guessMimeFromName(file.name) || 'application/octet-stream';
    const attachment = await uploadAttachment(owner, {
      title,
      mime_type: mime,
      data_base64: dataBase64,
    });
    if (attachment === null) continue;
    if (mime.startsWith('image/')) {
      editor.insertAtCaret(attachmentImageRef(attachment.id, title));
      continue;
    }
    const filePath = attachment.file_path;
    if (filePath === null || filePath === '') continue;
    editor.insertAtCaret(`[${sanitizeAlt(title)}](${etnimgUrl(filePath)})`);
  }
}

/**
 * Вставляет выбор диалога «Вставить картинку» в позицию курсора
 * ({@link InsertResourceResult}): эмодзи — глифом, URL — картинкой по адресу,
 * существующее вложение — ссылкой по id (владелец гарантируется), новый файл —
 * загрузкой на владельца и ссылкой по id.
 */
async function insertResourceAt(
  editor: MdEditor,
  owner: AttachmentsOwner | undefined,
  result: InsertResourceResult,
): Promise<void> {
  switch (result.kind) {
    case 'emoji':
      editor.insertAtCaret(result.glyph);
      return;
    case 'url':
      editor.insertAtCaret(urlImageRef(result.url));
      return;
    case 'attachment': {
      const attachment = result.attachment;
      if (owner !== undefined && !(await ensureAttachmentOwner(owner, attachment.id))) return;
      editor.insertAtCaret(attachmentImageRef(attachment.id, attachment.title ?? ''));
      return;
    }
    case 'file': {
      if (owner === undefined) {
        notice(t('markdownField.notSucceededPasteImageFieldsNo'));
        return;
      }
      const source = result.source;
      const comma = source.dataUrl.indexOf(',');
      const dataBase64 = comma === -1 ? '' : source.dataUrl.slice(comma + 1);
      const mime = source.mime || guessMimeFromName(source.name) || 'application/octet-stream';
      const attachment = await uploadAttachment(owner, {
        title: source.name.trim() !== '' ? source.name.trim() : 'file',
        mime_type: mime,
        data_base64: dataBase64,
      });
      if (attachment === null) return;
      editor.insertAtCaret(attachmentImageRef(attachment.id, attachment.title ?? ''));
    }
  }
}

/**
 * Шов команды «Вставить картинку…» (ошибка eb49417c): диалог выбора и вставка
 * результата. Тесты подменяют его, чтобы проверить путь «реестр → диалог →
 * каретка» без GUI; боевая реализация — `showInsertImageDialog` плюс
 * {@link insertResourceAt} (меню поля больше не держит собственную копию).
 */
export interface CommentInsertImagePort {
  /** Открывает диалог; выбор возвращается в `onPick`. */
  show(onPick: (result: InsertResourceResult) => void): void;
  /** Вставляет выбор в каретку редактора; владельца вложений передаёт команда. */
  insert(
    editor: MdEditor,
    owner: AttachmentsOwner | undefined,
    result: InsertResourceResult,
  ): Promise<void>;
}

const defaultInsertImagePort: CommentInsertImagePort = {
  show: (onPick) => showInsertImageDialog({ onPick }),
  insert: (editor, owner, result) => insertResourceAt(editor, owner, result),
};

let insertImagePort: CommentInsertImagePort = defaultInsertImagePort;

/** Подменяет шов команды вставки картинки; `null` — вернуть боевой путь. */
export function setCommentInsertImagePort(port: CommentInsertImagePort | null): void {
  insertImagePort = port ?? defaultInsertImagePort;
}

// Тело команды «Вставить картинку…» (ошибка eb49417c): раньше диалог
// открывался только собственной веткой контекстного меню и в реестре действий
// отсутствовал, поэтому палитра команд его не знала. Теперь меню и палитра
// идут одним путём — реестром команд; владельца вложений команда берёт у поля
// (структурный `getAttachmentsOwner` хоста), диалог/вставку даёт шов.
registerCommentCommand('comment.insertImage', {
  run: (ctx) => {
    const owner = ctx.getAttachmentsOwner();
    insertImagePort.show((result) => {
      void insertImagePort.insert(ctx.editor, owner ?? undefined, result);
    });
    return true;
  },
});

/** Rough MIME guess for files without a type (by extension). */
export function guessMimeFromName(name: string): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const map: Record<string, string> = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    webp: 'image/webp',
    gif: 'image/gif',
    bmp: 'image/bmp',
    svg: 'image/svg+xml',
    txt: 'text/plain',
    md: 'text/markdown',
    pdf: 'application/pdf',
  };
  return map[ext] ?? null;
}

/** Reads a File into a `data:` URL. */
function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result)));
    reader.addEventListener('error', () => reject(reader.error ?? new Error('read failed')));
    reader.readAsDataURL(file);
  });
}

/**
 * Absolute server file path → `etnimg://` URL. The `etnimg` scheme is a
 * privileged protocol served by the Electron main process (works both from the
 * dev http origin and from the packaged file:// page, unlike raw file://).
 */
export function etnimgUrl(filePath: string): string {
  const segments = filePath
    .replace(/\\/g, '/')
    .split('/')
    .filter((s) => s !== '');
  const encoded = segments.map((seg, i) => {
    // A Windows drive segment ("C:") becomes the URL host — a bare letter,
    // because ':' would parse as a port separator.
    if (i === 0 && /^[a-zA-Z]:$/.test(seg)) return seg[0]!.toLowerCase();
    return encodeURIComponent(seg);
  });
  return `etnimg://${encoded.join('/')}`;
}

/** Markdown image alt text must not contain brackets. */
function sanitizeAlt(text: string): string {
  return text.replace(/[[\]]/g, '').trim() || t('markdownField.izobrazhenie');
}

/**
 * Pasting an internal clipboard of thoughts into a comment inserts a
 * comma-separated list of wiki-link references (workplan L26, task
 * bb8277f6) — the same format the comment editor already accepts.
 *
 * Bug 290a50c0 («Не работает вставка текста, скопированного из другой
 * программы»): the internal snapshot is only valid while the SYSTEM
 * clipboard still carries the wiki-links ETN wrote at copy time. The text
 * of this very paste event is compared against that string — when it
 * differs, the user copied something else later (typically in another
 * program) and the event is left alone so the editor's native paste inserts
 * that text. A file payload (screenshots) outranks the thought links.
 *
 * Returns `true` when the handler consumed the event so the caller can
 * skip the file-handling fallback.
 */
function handleClipboardThoughtsPaste(event: ClipboardEvent, editor: MdEditor): boolean {
  const networkId = store.state.networkId;
  if (networkId === null) return false;
  if (!getClipboard()) return false;
  // Only intercept when the clipboard carries no file payload — the file
  // path has higher priority (screenshots are usually intended as images).
  const files = event.clipboardData?.files;
  if (files !== undefined && files.length > 0) return false;
  // The system clipboard must still hold what our last thought copy wrote;
  // anything else means a later copy superseded the snapshot.
  const systemText = event.clipboardData?.getData('text/plain') ?? '';
  if (!systemClipboardMatchesText(systemText)) return false;
  const links = buildCommentPasteLinks(networkId);
  if (links === '') return false;
  event.preventDefault();
  editor.insertAtCaret(links);
  return true;
}

/** Test seam: the comment-paste decision of bug 290a50c0 and image-insert paths. */
export const mdFieldInternals = {
  handleClipboardThoughtsPaste,
  insertClipboardFiles,
  insertResourceAt,
  imageFilesFrom,
  attachmentImageRef,
};
