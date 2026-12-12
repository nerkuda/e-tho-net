/**
 * The single Markdown → HTML pipeline shared by the server (cached `body_html`
 * of comments, HTML export) and the client (live-preview widgets), so both
 * sides always agree on the markup (task M1).
 *
 * Publication-aware rendering (heading shift, decapitation, anchors, TOC,
 * numbering, `[[#pub:…]]` links, title substitution) lives in
 * {@link renderPublicationFragment}; it goes through the same single pipeline
 * and is opt-in per call, so plain {@link renderMarkdown} output is unchanged.
 */

import { DEFAULT_MAX_LENGTH, getRenderer } from './renderer.js';
import type { TransclusionRenderOptions } from './transclusion-block.js';

export { parseAltSize } from './image.js';
export { isSafeUrl } from './url.js';
export { DEFAULT_MAX_LENGTH } from './renderer.js';
export {
  MD_SOURCE_START_ATTR,
  MD_SOURCE_END_ATTR,
  MD_SOURCE_AFTER_ATTR,
  MD_SOURCE_LEAF_ATTR,
  MD_SOURCE_SHIFT_ATTR,
  TEXT_NODE,
  ELEMENT_NODE,
  computeLineStarts,
  parseSourceRange,
  nearestSourceRange,
  sourceOffsetFromCaret,
} from './source-map.js';
export type { SourceRange, SourceMapNode } from './source-map.js';
export {
  WIKI_LINK_CLASS,
  WIKI_LINK_TARGET_ATTR,
  WIKI_LINK_ID_ATTR,
  WIKI_LINK_NETWORK_ATTR,
  WIKI_LINK_MISSING_CLASS,
  WIKI_LINK_DATE_CLASS,
  WIKI_LINK_DATE_ATTR,
  WIKI_LINK_TIME_ATTR,
  formatDateLinkLabel,
  parseDateLinkTarget,
  remapSameNetworkLinks,
} from './wiki-link.js';
export type {
  DateLinkParts,
  WikiLinkRef,
  WikiLinkResolution,
  WikiLinkResolver,
} from './wiki-link.js';
export {
  TRANSCLUSION_MAX_DEPTH,
  TRANSCLUSION_MARKER_PREFIX,
  codeRanges,
  formatTransclusionRef,
  parseTransclusions,
  extractSection,
  expandTransclusions,
} from './transclusion.js';
export { parseSelectionUnits } from './selection.js';
export type { MarkdownUnit, MarkdownUnitKind } from './selection.js';
export { parseTaskLines } from './task-lines.js';
export type { TaskLine, TaskLineDate } from './task-lines.js';
export { findDateLinkSpans } from './date-links.js';
export type { DateLinkSpan } from './date-links.js';
export {
  addTaskLineMarker,
  isCanonicalTaskText,
  isTaskLineMarker,
  removeTaskLineDates,
  removeTaskLineMarker,
  setTaskLineDone,
  taskLineBodyStart,
} from './task-line-edit.js';
export { TASK_MARKER_PATTERN, TASK_MARKER_PREFIX } from './task-list.js';
export { BLANK_LINE_CLASS, blankLinesPlugin } from './blank-lines.js';
export { extractHeadings, formatHeading } from './headings.js';
export type { MarkdownHeading } from './headings.js';
export {
  TRANSCLUSION_BLOCK_CLASS,
  TRANSCLUSION_MISSING_CLASS,
  TRANSCLUSION_SKIPPED_CLASS,
  TRANSCLUSION_DEPTH_ATTR,
  TRANSCLUSION_SOURCE_ATTR,
  TRANSCLUSION_SECTION_ATTR,
  transclusionBlockPlugin,
} from './transclusion-block.js';
export type { TransclusionLabels, TransclusionRenderOptions } from './transclusion-block.js';
export type {
  TransclusionRef,
  TransclusionResolution,
  TransclusionResolver,
  ExpandTransclusionsOptions,
} from './transclusion.js';
export {
  PUB_ANCHOR_PREFIX,
  shortId,
  publicationAnchor,
  formatSectionNumber,
  buildToc,
  renderPublicationFragment,
  renderPublicationMarkdownFragment,
} from './publication.js';
export type {
  NumberingRange,
  PublicationHeading,
  HeadingAnchorContext,
  HeadingAnchorProvider,
  PublicationRenderOptions,
  PublicationRenderResult,
  PublicationMarkdownOptions,
  PublicationMarkdownResult,
  TocNode,
} from './publication.js';

/**
 * Marker of the rendering pipeline version. The server re-renders the cached
 * `body_html` of every comment once when this value differs from the stored
 * one (see `markdown-sweep.ts`).
 *
 * `markdown-it/4`: ID-form wiki-links with an alias (`[[#<id>|алиас]]`) render
 * the alias as the span body — cached `body_html` (rendered by v3 with empty
 * bodies) must re-render so the alias becomes visible in view mode.
 *
 * `markdown-it/5`: no renderer change. Bumped by migration 040 (0.8.1,
 * thought_ref → свойства-связи): the migration edits `body_md` of comments
 * moved from links to thoughts (a transfer note is prepended) and folds
 * on-link property values into permanent comments, leaving `body_html` stale
 * on purpose — the sweep re-renders every comment after the migration.
 *
 * `markdown-it/6`: publication toolkit (0.11.1). Plain `renderMarkdown` output
 * is byte-for-byte unchanged (every publication rule is gated on the per-render
 * `env`), but the pinning invariant of the export determinism ADR
 * ([[#06874c5d]]) requires the version to move with the pipeline.
 *
 * `markdown-it/7`: `breaks: true` — a single newline renders as `<br>` so the
 * view matches the editor (задача 5de0332d, п. 3). Cached `body_html` must
 * re-render.
 *
 * `markdown-it/8`: ТП1 (задача 2fc28fa2) — task-списки (`- [ ]` / `- [x]`),
 * выделение `==…==`, подчёркивание `<u>…</u>` и скрытие HTML-комментариев
 * (`<!-- … -->`) в просмотре/публикациях. Cached `body_html` must re-render
 * so existing comments lose the previously escaped comments and gain the new
 * constructs.
 *
 * `markdown-it/9`: автолинк голых http(s)-URL (`linkify: true`, только явные
 * схемы) — паритет режимов просмотра и правки (ошибка 37458cbc, круг 1).
 * Автолинкует ТОЛЬКО внутристрочное правило: ядровое `linkify` выключено
 * (круг 2), поэтому protocol-relative адреса (`//example.com/x`) остаются
 * текстом, как до фикса. Cached `body_html` must re-render so existing comments
 * turn bare URLs into links.
 *
 * `markdown-it/10`: автолинк схем БЕЗ `//` — `mailto:` (ошибка 37458cbc, круг 3:
 * ядровое правило выключено с круга 2, а встроенное внутристрочное ловит только
 * `://`, поэтому `mailto:` перестал быть ссылкой). Cached `body_html` must
 * re-render so `mailto:`-строки снова становятся ссылками.
 *
 * `markdown-it/11`: пустые строки исходника (ошибка 7f017ce1) — каждая пустая
 * строка просмотра становится блоком `<div class="md-blank-line">` (число
 * `<br>` = число пустых строк). Раньше серия пустых строк схлопывалась в один
 * разрыв абзацев, а между пунктами списка, ведущие и хвостовые пустые строки
 * исчезали полностью — правка показывает их построчно. Cached `body_html` must
 * re-render so existing comments keep their empty lines in view, hover-preview
 * и лентах, рисующих серверный HTML.
 *
 * `markdown-it/12`: пустые строки на границе контейнера и следующего блока
 * (ошибка 7f017ce1, круг 2) — маркер ставится ПОСЛЕ закрытия контейнера
 * (`</ul>`, `</ol>`, `</blockquote>`), а не внутри него. Иначе к пустой строке
 * после списка добавлялся ещё и `margin-block-end` списка, и она считалась
 * дважды (1 пустая строка = 40.3px вместо 20.15px). Cached `body_html` must
 * re-render: в кеше круга 1 маркер лежит внутри `<li>`.
 *
 * `markdown-it/13`: date-ссылки (0.16.1, ТП «Даты, задачи и напоминания») —
 * `[[YYYY-MM-DD]]` / `[[YYYY-MM-DD HH:MM]]` разбираются как date-ссылка и
 * рендерятся чипом `wiki-link wiki-link-date` с ISO в `data-wiki-date`
 * (`data-wiki-time`) и подписью `dd.MM.yyyy[ HH:MM]`. Меняется сам HTML:
 * раньше такая строка была legacy-ссылкой на мысль с именем-датой
 * (`data-wiki-target="2026-11-02" data-legacy-link="true"`), поэтому кеш
 * `body_html` обязан перерисоваться (markdown-sweep, настройка
 * `md.render_version`).
 */
export const MD_RENDER_VERSION = 'markdown-it/13';

/** Options for {@link renderMarkdown}. */
export interface RenderOptions {
  /** Maximum input length in characters before rendering is refused. */
  maxLength?: number;
  /**
   * Annotate the rendered nodes with their source character ranges
   * (`data-md-start` / `data-md-end`, see `source-map.ts`). Off by default, so
   * the plain render output is byte-for-byte unchanged.
   */
  sourceMap?: boolean;
  /**
   * Блочные обёртки развёрнутых трансклюзий (ТП2, задача `a2b68d72`): каждый
   * вставленный фрагмент оборачивается в `<div class="md-transclusion">` с
   * атрибутом глубины, а маркеры ошибок/пропуска — в контейнер с подписью.
   * Требует готовых маркеров `etn:transclusion` (выход `expandTransclusions`).
   * Без опции маркеры скрываются, как раньше, и вывод не меняется.
   */
  transclusion?: TransclusionRenderOptions;
}

/**
 * Render a Markdown source string into safe HTML.
 *
 * @throws when `source` is not a string or exceeds the configured length cap.
 */
export function renderMarkdown(source: unknown, opts: RenderOptions = {}): string {
  if (typeof source !== 'string') {
    throw new Error('renderMarkdown: source must be a string');
  }
  const maxLength = opts.maxLength ?? DEFAULT_MAX_LENGTH;
  if (source.length > maxLength) {
    throw new Error(`renderMarkdown: source exceeds ${maxLength} characters`);
  }
  return getRenderer().render(source, {
    sourceMap: opts.sourceMap === true,
    sourceMapSource: opts.sourceMap === true ? source : undefined,
    transclusionLabels: opts.transclusion?.labels,
  });
}
