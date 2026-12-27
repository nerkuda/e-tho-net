/**
 * Ctrl-hover content preview engine (task «Предпросмотр содержимого с
 * зажатым Ctrl», stages 1-2/3).
 *
 * Content engine on top of the shared popover component `lib/ui/popover.ts`
 * (задача dd1f47d4, требование f74f1aae): the panel itself — appearance,
 * positioning near the anchor and viewport clamping, closing on `Escape` /
 * outside scroll / window blur, "the cursor may move into the popup" — is owned
 * by {@link openPopover}. This module keeps only what is specific to Ctrl+hover
 * previews: one delegated set of `document`-level listeners, the open debounce,
 * the per-entry independent-close chain (nesting, depth cap) and a content
 * resolver registry so new content types can register themselves without
 * touching the engine core.
 *
 * Trigger elements declare what to show via `data-hp-*` attributes (set by
 * {@link markCommentPreview}/{@link markChronoPreview}/
 * {@link markAttachmentsPreview}/{@link markThoughtCommentPreview} for
 * indicators, and by {@link wireCommentLinksInDom} for links inside rendered
 * comment text — stage 2 — or by a future caller calling
 * {@link registerHoverPreviewResolver} + setting `data-hp-kind` itself).
 *
 * Open/close model (kept as-is from the pre-component engine; the panel
 * mechanics now live in `lib/ui/popover.ts`):
 *  - opening requires Ctrl held over a trigger for the SHARED
 *    {@link CTRL_PREVIEW_OPEN_DELAY_MS} pause (not instant — Ctrl+hover is
 *    also used for other gestures, e.g. the selection panel's Ctrl+click/hover,
 *    and an instant trigger would conflict with them). The pause is owned by
 *    the neutral `lib/preview-open-delay.ts` so the engine and the magnifier
 *    («лупа», `image-zoom.ts`) share ONE value (ошибка 34e61b47); a `mousedown`
 *    (any button) cancels a not-yet-opened preview so Ctrl+click reaches the
 *    element instead of being covered by the popup;
 *  - once open, a popup no longer depends on Ctrl. Each open popup in the
 *    chain closes INDEPENDENTLY: a popup at depth `d` counts as "still
 *    hovered" while the cursor sits over its own element OR over any deeper
 *    popup opened from inside it (depth `d+1`, `d+2`, …) — so browsing a
 *    nested popup keeps every ancestor in the chain alive, but moving the
 *    cursor back onto an ancestor (or away entirely) schedules a close after
 *    300 ms for that popup and every popup deeper than it, cancelled by
 *    re-entering its own subtree before the timer fires. The depth-1 popup
 *    additionally stays alive while the cursor rests on the original root
 *    trigger element (the indicator/link that opened it). `Escape` closes
 *    only the topmost (deepest, last opened) popup, one press at a time —
 *    not the whole chain (карточка ошибки «Некорректное закрытие
 *    предпросмотров», ETN 420a1f7e) — this is the component's `closeOnEsc`;
 *    Ctrl inside an already-open popup only matters for opening the NEXT,
 *    nested level;
 *  - nesting is capped at {@link MAX_DEPTH} levels;
 *  - the preview popup sets `closeOnOutsideClick: false` (the component
 *    default is `true`): a click outside a Ctrl+hover preview has never
 *    closed it, and changing that would be a UX change, not a refactor.
 *
 * NOTE on dependency direction: this module intentionally imports only from
 * `lib/*`, `state.ts`, `screens/tabs/tab-state.ts` (пара «сеть + вкладка» —
 * страж открытия, ошибка a3151e33), shared types, `@etn/markdown` (constants
 * only) and `editor/wiki-link-resolver.ts` (which itself has no further renderer
 * dependencies). It must NOT import from `editor/markdown-field.ts`,
 * `editor/chrono-tab.ts` or `editor/attachments.ts` — those already import
 * `canvas/canvas.ts`, and `canvas.ts` imports this module to wire its
 * indicators; importing back from here would close a module cycle. A couple
 * of small pure helpers (`etnimgUrl`, attachment-thumb resolution, chrono
 * `shortText`) are therefore duplicated locally instead of imported. The
 * reverse edge is fine and used by stage 2: `editor/markdown-field.ts`
 * imports {@link wireCommentLinksInDom} from here to mark the links inside a
 * freshly rendered comment view.
 */

import type { Attachment, Comment } from '@etn/shared';
import {
  WIKI_LINK_CLASS,
  WIKI_LINK_ID_ATTR,
  WIKI_LINK_NETWORK_ATTR,
  WIKI_LINK_TARGET_ATTR,
} from '@etn/markdown';

import { div, el, fmtDate, renderHtml, span } from './dom.js';
import { etn } from './etn.js';
import { recordDisplayTitle } from './record-title.js';
import { createDelayedOpen, CTRL_PREVIEW_OPEN_DELAY_MS } from './preview-open-delay.js';
import { commentShell } from './ui/comment.js';
import { openPopover, watchOutsideTap, type PopoverHandle } from './ui/popover.js';
import { resolveWikiLinksInDom, searchLegacyWikiTarget } from '../editor/wiki-link-resolver.js';
import { currentScreenPair, isCurrentScreenPair, type ScreenPair } from '../screens/tabs/tab-state.js';
import { store } from '../state.js';
import { imageOwnsCtrlPreview } from './zoom-anchor.js';
import { binding, defineKeyContext, pushKeyContext, type KeyCommandHandler } from './keymap.js';
import { registerHoverPreviewActions } from './action-registry.js';
import { t } from './i18n.js';

/** Grace delay before closing the whole chain once the cursor leaves it, ms
 *  (task requirement: exactly 0.3 s — gives time to move the cursor into the
 *  freshly opened popup). */
const CLOSE_DELAY_MS = 300;
/** Maximum nesting depth of chained popups (task requirement). */
const MAX_DEPTH = 5;

/** Resolved preview content: a title for the popup head + a ready DOM body. */
export interface HoverPreviewContent {
  title: string;
  body: HTMLElement;
  /**
   * Overrides the popup's default `max-width` (420px, see `styles.css`),
   * in px. Used by content whose size must scale with a specific viewport
   * rather than the app window — e.g. the canvas ellipse neighbours list,
   * capped at 25% of the canvas viewport's width, which can exceed the
   * generic default on a wide window.
   */
  maxWidthPx?: number;
  /** Overrides the popup body's default `max-height` (min(420px, 60vh), see
   *  `lib/ui/popover.css`'s `.ui-popover-body`), in px — same reasoning as
   *  {@link maxWidthPx} (70% of the canvas viewport). */
  maxHeightPx?: number;
}

/** Builds the preview content for one trigger element, or `null` to show nothing
 *  (e.g. "no permanent comment" — the popup must not open at all per spec). */
export type HoverPreviewResolver = (trigger: HTMLElement) => Promise<HoverPreviewContent | null>;

const resolvers = new Map<string, HoverPreviewResolver>();

/** Registers a content resolver for a `data-hp-kind` value. Exported so later
 *  stages (wiki-links, files, URLs, other networks) can plug in without
 *  editing this module. */
export function registerHoverPreviewResolver(kind: string, resolver: HoverPreviewResolver): void {
  resolvers.set(kind, resolver);
}

// ---------------------------------------------------------------------------
// Trigger marking helpers (used by canvas.ts / structures.ts / links.ts)
// ---------------------------------------------------------------------------

/** Owner kind accepted by the built-in resolvers. */
type HoverOwnerType = 'thought' | 'link';

function markTrigger(
  trigger: HTMLElement,
  kind: string,
  ownerType: HoverOwnerType,
  ownerId: string,
  title: string,
): void {
  trigger.dataset['hpKind'] = kind;
  trigger.dataset['hpOwnerType'] = ownerType;
  trigger.dataset['hpOwnerId'] = ownerId;
  trigger.dataset['hpTitle'] = title;
}

/** Marks an element as a Ctrl-hover trigger for a permanent comment preview
 *  (📝 indicator, and — once wired at a later stage — a thought/link row with
 *  no indicators of its own). Shows nothing when the owner has no permanent
 *  comment (checked lazily by the resolver, not here). */
export function markCommentPreview(
  trigger: HTMLElement,
  ownerType: HoverOwnerType,
  ownerId: string,
  title: string,
): void {
  markTrigger(trigger, 'comment', ownerType, ownerId, title);
}

/** Marks an element as a Ctrl-hover trigger for the chronology list (📅 indicator). */
export function markChronoPreview(
  trigger: HTMLElement,
  ownerType: HoverOwnerType,
  ownerId: string,
  title: string,
): void {
  markTrigger(trigger, 'chrono', ownerType, ownerId, title);
}

/**
 * Marks the reminder indicator (⏰) of a cloud as a Ctrl-hover trigger: the
 * popup lists every reminder of the subject (dates and repeats). Resolver
 * lives in `lib/reminder-indicators.ts` — it owns the per-network reminder
 * cache the popup is built from (same dependency direction as the neighbours
 * resolver: `canvas.ts` imports both modules).
 */
export function markReminderPreview(trigger: HTMLElement, thoughtId: string, title: string): void {
  markTrigger(trigger, 'reminder', 'thought', thoughtId, title);
}

/** Marks an element as a Ctrl-hover trigger for the attachments list (📎 indicator). */
export function markAttachmentsPreview(
  trigger: HTMLElement,
  ownerType: HoverOwnerType,
  ownerId: string,
  title: string,
): void {
  markTrigger(trigger, 'attachments', ownerType, ownerId, title);
}

/**
 * Universal "show this thought's permanent comment" trigger — for a thought
 * icon/row with no indicators of its own (search results, pinned/history bar,
 * selection panel, links-tab). Not wired to any screen yet in
 * this stage (those lists are stage 3); exposed now so stage 3 only needs to
 * call it.
 */
export function markThoughtCommentPreview(trigger: HTMLElement, thoughtId: string, title: string): void {
  markCommentPreview(trigger, 'thought', thoughtId, title);
}

/**
 * Ctrl-hover триггер для мысли ДРУГОЙ сети (чип кросс-сетевой ссылки значения,
 * ошибка 9be98ae1): обычный `thought`-резолвер читает комментарий в ТЕКУЩЕЙ
 * сети (`store.state.networkId`), а здесь цель лежит в чужой — её id приходит
 * отдельным `data-hp-network`. В заголовке предпросмотра обязательно стоит имя
 * сети-источника; недоступность сети/мысли даёт сообщение вместо комментария.
 */
export function markCrossNetworkThoughtPreview(
  trigger: HTMLElement,
  networkId: string,
  thoughtId: string,
  title: string,
): void {
  markTrigger(trigger, 'thought-cross-network', 'thought', thoughtId, title);
  trigger.dataset['hpNetwork'] = networkId;
}

/**
 * Marks a canvas cloud's top/bottom ellipse as a Ctrl-hover trigger for its
 * incoming (`dir: 'parents'`, top ellipse) / outgoing (`dir: 'children'`,
 * bottom ellipse) neighbour list (task «Распространить предпросмотр с
 * зажатым Ctrl на эллипсы облачков мыслей»). The `neighbors` resolver itself
 * is registered by `canvas/canvas.ts` (via {@link registerHoverPreviewResolver})
 * rather than living here — it needs `applyCloudStyle`/`resolveCloudStyle`/
 * `applyThoughtIcon`, which live in `canvas.ts`, and `canvas.ts` already
 * imports this module (see the module doc comment on the dependency
 * direction) — importing back would close a module cycle.
 */
export function markNeighborsPreview(
  trigger: HTMLElement,
  thoughtId: string,
  dir: 'parents' | 'children',
  title: string,
): void {
  markTrigger(trigger, 'neighbors', 'thought', thoughtId, title);
  trigger.dataset['hpDir'] = dir;
}

/**
 * Ctrl-hover триггер дневниковой записи таймлапса (волна 21, ошибка
 * d6c99732, требование b7227b2b — ревизия 27.12.2026): чип полосы дневниковых
 * записей. Атрибуты `data-hp-*` ставятся через `setAttribute` (стандарт
 * имён dataset рендерера): `data-hp-kind="diary-record"`, `data-hp-owner-id` —
 * id записи, `data-hp-title` — полное имя (строка 2 всплывашки), `data-hp-period`
 * — период строкой (`formatRecordPeriodMs`) для отката, пока тело не загружено.
 * Резолвер — `etn.comments.get`, кэш тел на сеанс (см.
 * `resolveDiaryRecordContent`).
 */
export function markDiaryRecordPreview(
  trigger: HTMLElement,
  recordId: string,
  title: string,
  period: string,
): void {
  trigger.setAttribute('data-hp-kind', 'diary-record');
  trigger.setAttribute('data-hp-owner-id', recordId);
  trigger.setAttribute('data-hp-title', title);
  trigger.setAttribute('data-hp-period', period);
}

// ---------------------------------------------------------------------------
// Built-in resolvers: permanent comment / chronology / attachments
// ---------------------------------------------------------------------------

function ownerParams(trigger: HTMLElement): { ownerType: HoverOwnerType; ownerId: string } | null {
  const ownerType = trigger.dataset['hpOwnerType'];
  const ownerId = trigger.dataset['hpOwnerId'];
  if (ownerId === undefined || (ownerType !== 'thought' && ownerType !== 'link')) return null;
  return { ownerType, ownerId };
}

/**
 * Absolute server file path → `etnimg://` URL. Duplicated from
 * `editor/markdown-field.ts` (see the module doc comment for why it is not
 * imported from there).
 */
function etnimgUrl(filePath: string): string {
  const segments = filePath.replace(/\\/g, '/').split('/').filter((s) => s !== '');
  const encoded = segments.map((seg, i) => {
    if (i === 0 && /^[a-zA-Z]:$/.test(seg)) return seg[0]!.toLowerCase();
    return encodeURIComponent(seg);
  });
  return `etnimg://${encoded.join('/')}`;
}

/**
 * Оборачивает содержимое комментария в общую оболочку `lib/ui/comment.ts`
 * (задача 9cb87c42): карточка Ctrl+hover показывает комментарий тем же
 * каркасом, что и редактор/хроника. Режим — только просмотр.
 */
function commentPreviewBody(view: HTMLElement): HTMLElement {
  const shell = commentShell({ mode: 'view' });
  shell.setField(view);
  return shell.root;
}

/** Permanent comment (📝): rendered exactly like the comment view mode. */
async function resolveCommentContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const owner = ownerParams(trigger);
  const networkId = store.state.networkId;
  if (owner === null || networkId === null) return null;
  let comments: Comment[];
  try {
    comments = await etn.comments.list(networkId, owner.ownerType, owner.ownerId);
  } catch {
    return null;
  }
  const permanent = comments.find((c) => c.kind === 'permanent');
  if (permanent === undefined || permanent.body_html.trim() === '') return null;
  const view = div('comment-view');
  renderHtml(view, permanent.body_html);
  // Links inside the preview must themselves be Ctrl+hover triggers (nested
  // previews, карточка e08159c1) — same marking pass as the comment view and
  // the other body_html-rendering resolvers below.
  wireCommentLinksInDom(view);
  void resolveWikiLinksInDom(view, networkId);
  return { title: trigger.dataset['hpTitle'] ?? '—', body: commentPreviewBody(view) };
}

/**
 * Кэш тел дневниковых записей на сеанс (волна 21, ошибка d6c99732):
 * `etn.comments.get` по требованию при Ctrl+наведении на чип полосы; ключ —
 * сеть + id записи. Ошибки не кэшируются; параллельные наведения на одну
 * запись ждут один запрос.
 */
const diaryRecordBodies = new Map<string, Comment>();
const diaryRecordInflight = new Map<string, Promise<Comment | null>>();

function diaryRecordKey(networkId: string, recordId: string): string {
  return `${networkId}\u0000${recordId}`;
}

async function fetchDiaryRecord(networkId: string, recordId: string): Promise<Comment | null> {
  const key = diaryRecordKey(networkId, recordId);
  const cached = diaryRecordBodies.get(key);
  if (cached !== undefined) return cached;
  const inflight = diaryRecordInflight.get(key);
  if (inflight !== undefined) return inflight;
  const pending = etn.comments
    .get(networkId, recordId)
    .then((comment) => {
      diaryRecordBodies.set(key, comment);
      return comment;
    })
    .catch(() => null)
    .finally(() => {
      diaryRecordInflight.delete(key);
    });
  diaryRecordInflight.set(key, pending);
  return pending;
}

/**
 * Ctrl+наведение на чип полосы дневниковых записей (волна 21, требование
 * b7227b2b — ревизия 27.12.2026): шапка — имя записи; тело — строка периода
 * (из `data-hp-period` чипа, его считает модель `formatRecordPeriodMs`) +
 * отрендеренный `body_html` в оболочке `commentShell` (ссылки внутри —
 * вложенные Ctrl-предпросмотры); пустое тело — попап с именем и периодом;
 * длинное тело прокручивается штатной панелью (`min(420px, 60vh)`). Тело
 * записи — `etn.comments.get` с кэшем на сеанс.
 */
async function resolveDiaryRecordContent(
  trigger: HTMLElement,
): Promise<HoverPreviewContent | null> {
  const recordId = trigger.getAttribute('data-hp-owner-id');
  const networkId = store.state.networkId;
  if (recordId === null || recordId === '' || networkId === null) return null;
  const comment = await fetchDiaryRecord(networkId, recordId);
  if (comment === null) return null;
  // Шапка Ctrl-предпросмотра — имя записи целиком (волна 21: полная строка
  // имени из тела, без усечения ~100 символов, как во всплывашке наведения).
  const ownName = recordDisplayTitle(
    comment.title,
    comment.body_md,
    Number.POSITIVE_INFINITY,
  ).trim();
  const fallbackTitle = (trigger.getAttribute('data-hp-title') ?? '').trim();
  const title =
    ownName !== '' ? ownName : fallbackTitle !== '' ? fallbackTitle : t('diary.emptyTitle');
  const periodText = trigger.getAttribute('data-hp-period') ?? '';
  const body = div('hp-diary-record');
  body.append(el('div', 'hp-diary-period', periodText));
  if (comment.body_html.trim() !== '') {
    const view = div('comment-view');
    renderHtml(view, comment.body_html);
    wireCommentLinksInDom(view);
    void resolveWikiLinksInDom(view, networkId);
    body.append(commentPreviewBody(view));
  }
  return { title, body };
}

/** One-line preview of a comment body — duplicated from `chrono-tab.ts`'s
 *  `shortText` (see the module doc comment for why it is not imported). */
function shortText(markdown: string): string {
  const plain = markdown
    .replace(/[#*_>`[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 80 ? `${plain.slice(0, 80)}…` : plain;
}

/** Chronology (📅): title + С/По dates + a short text preview, newest first. */
async function resolveChronoContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const owner = ownerParams(trigger);
  const networkId = store.state.networkId;
  if (owner === null || networkId === null) return null;
  let comments: Comment[];
  try {
    comments = await etn.comments.list(networkId, owner.ownerType, owner.ownerId);
  } catch {
    return null;
  }
  const entries = comments
    .filter((c) => c.kind === 'chronological')
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from));
  if (entries.length === 0) return null;
  const body = div('hp-chrono-list');
  for (const entry of entries) {
    const row = div('hp-chrono-item');
    row.append(el('div', 'hp-chrono-title', entry.title ?? '—'));
    row.append(
      el(
        'div',
        'hp-chrono-dates',
        t('hoverPreview.with', [fmtDate(entry.valid_from), entry.valid_to === null ? '…' : fmtDate(entry.valid_to)]),
      ),
    );
    const text = shortText(entry.body_md);
    if (text !== '') row.append(el('div', 'hp-chrono-text', text));
    body.append(row);
  }
  return { title: trigger.dataset['hpTitle'] ?? '—', body };
}

/** True for a server-stored image file attachment. */
function isImageAttachmentFile(a: Attachment): boolean {
  return a.kind === 'file' && (a.mime_type ?? '').startsWith('image/');
}

const IMAGE_URL_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)(\?.*)?$/i;

/** An `<img>` preview falling back to a glyph when the source fails to load. */
function imgThumb(src: string, fallbackGlyph: string): HTMLElement {
  const img = el('img', 'attachment-thumb');
  img.src = src;
  img.alt = '';
  img.addEventListener('error', () => img.replaceWith(span(fallbackGlyph, 'attachment-thumb')));
  return img;
}

/** Compact preview thumbnail — same visual rules as `attachments.ts`'s
 *  `buildThumb` (duplicated locally, see the module doc comment). */
function attachmentThumb(a: Attachment): HTMLElement {
  if (isImageAttachmentFile(a) && a.file_path !== null) return imgThumb(etnimgUrl(a.file_path), '🖼');
  if (a.kind === 'url') {
    const url = a.url ?? '';
    if (IMAGE_URL_RE.test(url)) return imgThumb(url, '🔗');
    if (a.icon !== null) return imgThumb(a.icon, '🔗');
    return span('🔗', 'attachment-thumb');
  }
  return span('📄', 'attachment-thumb');
}

/** Attachments (📎): compact rows styled like `.attachment-item`. */
async function resolveAttachmentsContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const owner = ownerParams(trigger);
  const networkId = store.state.networkId;
  if (owner === null || networkId === null) return null;
  let attachments: Attachment[];
  try {
    attachments = await etn.attachments.list(networkId, owner.ownerType, owner.ownerId);
  } catch {
    return null;
  }
  if (attachments.length === 0) return null;
  const body = div('hp-attachments-list');
  for (const a of attachments) {
    const row = div('attachment-item hp-attachment-item');
    row.append(attachmentThumb(a));
    const info = div('attachment-info');
    info.append(el('div', 'att-title', a.title ?? a.url ?? a.file_path ?? '—'));
    const meta =
      a.kind === 'url'
        ? (a.url ?? '')
        : `${a.file_path ?? ''}${a.file_size !== null ? t('attachments.b', a.file_size) : ''}`;
    info.append(el('div', 'att-meta', meta));
    row.append(info);
    body.append(row);
  }
  return { title: trigger.dataset['hpTitle'] ?? '—', body };
}

registerHoverPreviewResolver('comment', resolveCommentContent);
registerHoverPreviewResolver('chrono', resolveChronoContent);
registerHoverPreviewResolver('attachments', resolveAttachmentsContent);
registerHoverPreviewResolver('diary-record', resolveDiaryRecordContent);

// ---------------------------------------------------------------------------
// Stage 2/3: links inside rendered comment text (view mode).
//
// `wireCommentLinksInDom` is the single marking pass reused everywhere a
// server-rendered comment body lands in the DOM — the top-level comment view
// (`editor/markdown-field.ts`'s `renderView`) and every nested popup built by
// this module itself (the permanent-comment preview; file-text preview
// content has no links so it needs no wiring). It must run on the SAME
// element `resolveWikiLinksInDom` was called on, in either order — the wiki
// resolvers below re-check the live `wiki-link-deleted` class at hover time
// (after the shared Ctrl+hover open delay, well past the resolver's async
// paint), not at marking time, so marking never needs to wait for that
// promise.
// ---------------------------------------------------------------------------

/** Marks every hoverable link inside a rendered comment body with the right
 *  `data-hp-kind` — `.wiki-link[data-wiki-id]` (same/other network), legacy
 *  name-only `.wiki-link[data-wiki-target]` (no stable id — the target is
 *  resolved by name at hover time) and plain `<a href>` (file/URL). Any `<a>`
 *  that wraps an `<img>` (its own Ctrl-hover belongs to `image-zoom.ts`, see
 *  the module doc comment) is left unmarked — Ctrl+hover over it does nothing.
 *  Safe to call repeatedly; idempotent (just (re)writes attributes). */
export function wireCommentLinksInDom(root: HTMLElement): void {
  const wikiLinks = root.querySelectorAll<HTMLElement>(`span.${WIKI_LINK_CLASS}[${WIKI_LINK_ID_ATTR}]`);
  for (const span of wikiLinks) {
    const id = span.getAttribute(WIKI_LINK_ID_ATTR);
    if (id === null || id === '') continue;
    span.dataset['hpKind'] = span.hasAttribute(WIKI_LINK_NETWORK_ATTR) ? 'wiki-cross-network' : 'wiki-thought';
  }
  // Legacy name form (`[[Имя мысли|текст]]` → `data-wiki-target`, no
  // `data-wiki-id`): marked with its own kind — the resolver re-resolves the
  // name at hover time (names may change after the HTML is cached, so nothing
  // is baked in here).
  const legacyLinks = root.querySelectorAll<HTMLElement>(
    `span.${WIKI_LINK_CLASS}:not([${WIKI_LINK_ID_ATTR}])`,
  );
  for (const span of legacyLinks) {
    const name = span.getAttribute(WIKI_LINK_TARGET_ATTR);
    if (name === null || name === '') continue;
    span.dataset['hpKind'] = 'wiki-legacy-name';
  }
  const anchors = root.querySelectorAll<HTMLAnchorElement>('a[href]');
  for (const a of anchors) {
    if (a.classList.contains(WIKI_LINK_CLASS)) continue; // handled above
    if (a.querySelector('img') !== null) continue; // let image-zoom own it
    a.dataset['hpKind'] = 'link';
  }
}

/** Wiki-link to a thought of the SAME network (`.wiki-link[data-wiki-id]`
 *  without `data-wiki-network`): shows the target's permanent comment. The
 *  target is re-checked live (not from a value baked in at marking time) —
 *  missing/deleted/inaccessible (the `wiki-link-deleted` class painted by
 *  `resolveWikiLinksInDom`, or a failed lookup for any other reason) → `null`
 *  per spec ("мысль отсутствует — ничего не показывать"). */
async function resolveWikiThoughtContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  if (trigger.classList.contains('wiki-link-deleted')) return null;
  const thoughtId = trigger.getAttribute(WIKI_LINK_ID_ATTR);
  const networkId = store.state.networkId;
  if (thoughtId === null || thoughtId === '' || networkId === null) return null;
  let comments: Comment[];
  try {
    comments = await etn.comments.list(networkId, 'thought', thoughtId);
  } catch {
    return null;
  }
  const permanent = comments.find((c) => c.kind === 'permanent');
  if (permanent === undefined || permanent.body_html.trim() === '') return null;
  const view = div('comment-view');
  renderHtml(view, permanent.body_html);
  wireCommentLinksInDom(view);
  void resolveWikiLinksInDom(view, networkId);
  const label = trigger.textContent?.trim();
  return { title: label !== undefined && label !== '' ? label : '—', body: commentPreviewBody(view) };
}

/** Legacy name-only wiki-link (`[[Имя мысли|текст]]`, rendered as
 *  `.wiki-link[data-wiki-target]` without `data-wiki-id`): resolves the target
 *  by name with the SAME lookup the navigation handler uses
 *  (`searchLegacyWikiTarget` in `editor/wiki-link-resolver.ts` — exact title
 *  match, else the first name hit; the lookup itself lives in that module
 *  precisely so this one does not have to import `editor/wiki-link.ts`, see
 *  the module doc comment) and previews the found thought's permanent comment,
 *  so what the preview shows is exactly what a click would open. Not found /
 *  lookup failed → `null`, no popup (same as a `wiki-link-deleted` id-link).
 *  The heading names the FOUND thought, uniform with alias-less id-links
 *  whose visible text is the resolved title (an aliased `[[#<id>|алиас]]`
 *  shows the alias); the link's own label is only the fallback when the hit
 *  carries no title. */
async function resolveWikiLegacyNameContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const name = trigger.getAttribute(WIKI_LINK_TARGET_ATTR);
  const networkId = store.state.networkId;
  if (name === null || name === '' || networkId === null) return null;
  let thoughtId: string;
  let foundTitle: string;
  try {
    const hit = await searchLegacyWikiTarget(networkId, name);
    if (hit === null) return null;
    thoughtId = hit.thoughtId;
    foundTitle = hit.title;
  } catch {
    return null;
  }
  let comments: Comment[];
  try {
    comments = await etn.comments.list(networkId, 'thought', thoughtId);
  } catch {
    return null;
  }
  const permanent = comments.find((c) => c.kind === 'permanent');
  if (permanent === undefined || permanent.body_html.trim() === '') return null;
  const view = div('comment-view');
  renderHtml(view, permanent.body_html);
  wireCommentLinksInDom(view);
  void resolveWikiLinksInDom(view, networkId);
  const label = trigger.textContent?.trim();
  return { title: foundTitle !== '' ? foundTitle : (label ?? '—'), body: commentPreviewBody(view) };
}

/** Wiki-link to a thought in ANOTHER network (`[[n:<net>#<id>]]`): shows only
 *  a badge with that network's name — no content is fetched, and (per spec)
 *  the target network's own accessibility is not checked here (the user's
 *  problem when they click through). Falls back to the raw network id when
 *  the name cannot be resolved (no access / offline — the documented edge
 *  case). */
async function resolveWikiCrossNetworkContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const netId = trigger.getAttribute(WIKI_LINK_NETWORK_ATTR);
  if (netId === null || netId === '') return null;
  let displayName = store.state.networkList.find((n) => n.id === netId)?.display_name;
  if (displayName === undefined) {
    try {
      const list = await etn.networks.list();
      store.update({ networkList: list });
      displayName = list.find((n) => n.id === netId)?.display_name;
    } catch {
      displayName = undefined;
    }
  }
  const name = displayName ?? netId;
  const body = div('hp-network-badge');
  body.append(el('div', 'hp-network-name', `🌐 ${name}`));
  const label = trigger.textContent?.trim();
  return { title: label !== undefined && label !== '' ? label : name, body };
}

/** Content-types treated as text for a file preview, on top of the byte sniff
 * in {@link looksLikeText} below (case-insensitive substring match against
 *  the response's `Content-Type`). */
const TEXT_CONTENT_TYPE_RE = /^text\/|json|xml|javascript|csv|yaml/i;

/** Cap on how much of a previewed file's text is shown (chars). */
const FILE_TEXT_PREVIEW_LIMIT = 20_000;

/** Basename of an `etnimg://` (or any) URL's path, decoded — the "full file
 *  name" the spec asks for in the fallback popup. Falls back to the raw href
 *  when the URL cannot be parsed. */
function fileNameFromUrl(href: string): string {
  try {
    const segments = decodeURIComponent(new URL(href).pathname)
      .split('/')
      .filter((s) => s !== '');
    return segments.length > 0 ? segments[segments.length - 1]! : href;
  } catch {
    return href;
  }
}

/** Cheap text/binary sniff over the first bytes of a fetched file: a NUL byte
 *  anywhere marks it binary; otherwise it's text when almost every byte is
 *  printable ASCII, a common control char, or part of a UTF-8 multibyte
 *  sequence (`>= 0x80`). Used only when the `Content-Type` header itself is
 *  missing/generic (`application/octet-stream`) — the etnimg protocol only
 *  special-cases a handful of extensions (main/index.ts's `ETNIMG_TYPES`),
 *  so this is what actually covers "код, markdown, json, csv... по эвристике
 *  текстовый/бинарный, не жёсткий список расширений" for everything else. */
function looksLikeText(buf: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buf.slice(0, 4096));
  if (bytes.length === 0) return true;
  let printable = 0;
  for (const b of bytes) {
    if (b === 0) return false;
    if ((b >= 0x20 && b < 0x7f) || b === 9 || b === 10 || b === 13 || b >= 0x80) printable++;
  }
  return printable / bytes.length > 0.95;
}

/** Full-size `<img>` for a file preview (unlike the small `imgThumb` glyph-
 *  fallback used for attachment rows — a broken image here just shows the
 *  browser's default broken-image icon, acceptable for a best-effort preview). */
function fileImagePreview(src: string): HTMLElement {
  const img = el('img', 'hp-file-image');
  img.src = src;
  img.alt = '';
  return img;
}

/** Popup showing only the file's name — the "иначе" branch for a file link
 *  whose content is not an image/text (binary, unreadable, or the fetch
 *  itself failed). */
function fileNameFallback(filename: string): HoverPreviewContent {
  const body = div('hp-file-fallback');
  body.append(el('div', 'hp-file-name', filename));
  return { title: filename, body };
}

/** Local attachment file link (`href` starting with `etnimg:`): images show
 *  inline, text-ish content shows as a scrollable `<pre>` (truncated), any
 *  other content falls back to the filename-only popup. The `etnimg` protocol
 *  is local-only (served by the Electron main process straight off disk / the
 *  active connection's own REST API for remote-server attachments, see
 *  `client/src/main/index.ts`'s `registerEtnimgProtocol`) — unlike a remote
 *  URL this fetch never leaves the app's own trust boundary. */
async function resolveFileLinkContent(href: string): Promise<HoverPreviewContent> {
  const filename = fileNameFromUrl(href);
  if (IMAGE_URL_RE.test(href)) {
    const body = div('hp-file-preview');
    body.append(fileImagePreview(href));
    return { title: filename, body };
  }
  let resp: Response;
  try {
    resp = await fetch(href);
    if (!resp.ok) throw new Error(String(resp.status));
  } catch {
    return fileNameFallback(filename);
  }
  const contentType = resp.headers.get('content-type') ?? '';
  if (contentType.startsWith('image/')) {
    const body = div('hp-file-preview');
    body.append(fileImagePreview(href));
    return { title: filename, body };
  }
  let buf: ArrayBuffer;
  try {
    buf = await resp.arrayBuffer();
  } catch {
    return fileNameFallback(filename);
  }
  const generic = contentType === '' || contentType === 'application/octet-stream';
  const isText = TEXT_CONTENT_TYPE_RE.test(contentType) || (generic && looksLikeText(buf));
  if (!isText) return fileNameFallback(filename);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(buf);
  const truncated = text.length > FILE_TEXT_PREVIEW_LIMIT;
  const body = div('hp-file-preview');
  body.append(
    el('pre', 'hp-file-text', truncated ? `${text.slice(0, FILE_TEXT_PREVIEW_LIMIT)}\n…` : text),
  );
  return { title: filename, body };
}

/** Any plain `<a href>` in comment text that is not a wiki-link: a local
 *  attachment file (`etnimg:` — case "ссылка на файл") gets its content
 *  previewed via {@link resolveFileLinkContent}; every other URL (http(s),
 *  mailto, …) is the "прочий URL" case — its content is never fetched, the
 *  popup just shows the full URL text per spec. */
async function resolveLinkContent(trigger: HTMLElement): Promise<HoverPreviewContent | null> {
  const href = trigger.getAttribute('href');
  if (href === null || href === '') return null;
  if (/^etnimg:/i.test(href)) return resolveFileLinkContent(href);
  const body = div('hp-url-body');
  body.append(el('div', 'hp-url-text', href));
  const label = trigger.textContent?.trim();
  return { title: label !== undefined && label !== '' ? label : href, body };
}

/** Имя сети-источника и признак доступности (сеть есть в каталоге сетей
 *  пользователя). Каталог освежается один раз, как в кросс-сетевом
 *  wiki-резолвере выше. */
async function crossNetworkName(netId: string): Promise<{ name: string; accessible: boolean }> {
  const cached = store.state.networkList.find((n) => n.id === netId)?.display_name;
  if (cached !== undefined && cached !== '') return { name: cached, accessible: true };
  try {
    const list = await etn.networks.list();
    if (list.length > 0) store.update({ networkList: list });
    const found = list.find((n) => n.id === netId)?.display_name;
    if (found !== undefined && found !== '') return { name: found, accessible: true };
  } catch {
    // Каталог недоступен — сеть считаем недоступной (сообщение, не комментарий).
  }
  return { name: netId, accessible: false };
}

/** Тело предпросмотра-сообщения о недоступности (сеть или мысль в ней). */
function crossNetworkUnavailableBody(name: string, message: string): HTMLElement {
  const body = div('hp-network-badge');
  body.append(el('div', 'hp-network-name', `🌐 ${name}`));
  body.append(el('div', 'muted', message));
  return body;
}

/**
 * Чип кросс-сетевой ссылки значения (`data-hp-kind="thought-cross-network"`,
 * ошибка 9be98ae1): показывает постоянный комментарий цели из ЧУЖОЙ сети
 * (id сети — в `data-hp-network`) либо — при недоступности сети или мысли —
 * сообщение об этом. В заголовке всегда имя сети-источника. Нет постоянного
 * комментария — попап не открывается (общее правило предпросмотра).
 */
async function resolveCrossNetworkThoughtContent(
  trigger: HTMLElement,
): Promise<HoverPreviewContent | null> {
  const netId = trigger.dataset['hpNetwork'];
  const thoughtId = trigger.dataset['hpOwnerId'] ?? '';
  if (netId === undefined || netId === '' || thoughtId === '') return null;
  const net = await crossNetworkName(netId);
  const title = trigger.dataset['hpTitle'] ?? '—';
  const head = `${net.name} · ${title}`;
  if (!net.accessible) {
    return {
      title: head,
      body: crossNetworkUnavailableBody(net.name, t('hoverPreview.networkUnavailableKommentariyNotRead')),
    };
  }
  try {
    await etn.thoughts.get(netId, thoughtId);
  } catch {
    return {
      title: head,
      body: crossNetworkUnavailableBody(net.name, t('hoverPreview.thoughtUnavailableNetwork')),
    };
  }
  let comments: Comment[];
  try {
    comments = await etn.comments.list(netId, 'thought', thoughtId);
  } catch {
    return {
      title: head,
      body: crossNetworkUnavailableBody(net.name, t('hoverPreview.notSucceededReadKommentariiNetwork')),
    };
  }
  const permanent = comments.find((c) => c.kind === 'permanent');
  if (permanent === undefined || permanent.body_html.trim() === '') return null;
  const view = div('comment-view');
  renderHtml(view, permanent.body_html);
  wireCommentLinksInDom(view);
  void resolveWikiLinksInDom(view, netId);
  return { title: head, body: commentPreviewBody(view) };
}

registerHoverPreviewResolver('wiki-thought', resolveWikiThoughtContent);
registerHoverPreviewResolver('wiki-legacy-name', resolveWikiLegacyNameContent);
registerHoverPreviewResolver('wiki-cross-network', resolveWikiCrossNetworkContent);
registerHoverPreviewResolver('thought-cross-network', resolveCrossNetworkThoughtContent);
registerHoverPreviewResolver('link', resolveLinkContent);

// ---------------------------------------------------------------------------
// Engine: open chain, positioning, event delegation
// ---------------------------------------------------------------------------

interface ChainEntry {
  depth: number;
  /** Панель компонента `lib/ui/popover.ts` (оформление, позиция, закрытие). */
  popover: PopoverHandle;
  /** Корневой элемент панели — для чистого решения о «живости» цепочки. */
  el: HTMLElement;
  triggerEl: HTMLElement;
  /** Per-entry close timer (task fix, ETN 420a1f7e) — each popup closes on its
   *  own schedule instead of sharing one timer for the whole chain. */
  closeTimer: number | null;
}

/** Structural subset of `HTMLElement`/`Node` used by {@link isChainEntryAlive}
 *  so the aliveness decision stays pure and testable without a real DOM. */
interface ContainerLike {
  contains(node: Node | null): boolean;
}

/** Trigger element of depth-1 popup (lives outside any popup, on the host
 *  screen — a cloud indicator, a link popover span, …). */
let rootTrigger: HTMLElement | null = null;
/** Open popups, depth 1..N, in order. */
let chain: ChainEntry[] = [];
/** Планировщик отложенного открытия с ЕДИНОЙ для всех Ctrl+предпросмотров
 *  задержкой (ошибка 34e61b47) — см. `lib/preview-open-delay.ts`. `depth`
 *  вычисляется в момент срабатывания, а не постановки в очередь. */
const openScheduler = createDelayedOpen<HTMLElement>((candidate) => {
  void doOpen(candidate, depthFor(candidate));
});
/** Bumped on every settled `doOpen` — cancels a stale in-flight fetch whose
 *  result would otherwise apply after the user moved on. */
let openGeneration = 0;
let mouseX = 0;
let mouseY = 0;
/** Подписчики движения указателя по документу — см. {@link watchPointerMove}. */
const pointerMoveListeners = new Set<(event: MouseEvent) => void>();

/**
 * Снимок «стража» открытия: поколение открытий и пара «сеть + вкладка» на
 * момент триггера. Сетевые резолверы читают данные ТЕКУЩЕЙ сети, поэтому
 * содержимое, разрешённое для одной пары, не показывается в другой (ошибка
 * a3151e33: попап с комментарием мысли сети A поверх вкладки сети B).
 */
interface OpenGuard {
  generation: number;
  pair: ScreenPair | null;
}

/**
 * Можно ли показывать контент, разрешённый для `guard` — ОДИН страж на все
 * kind резолверов (`comment`, `chrono`, `attachments`, wiki-ссылки, файлы):
 *  - поколение не перекрыто более новым открытием/отменой;
 *  - пара «сеть + вкладка», в которой снят триггер, всё ещё текущая;
 *  - триггер ещё в документе: переключение сети пересоздаёт DOM рабочего
 *    пространства (`teardownWorkspace` + `clear(root)`), и попап, открытый
 *    якорем к откреплённому узлу, повисает в чужом экране.
 * Чистая функция (без DOM и store) — юнит-тесты `hover-preview-network-switch.test.ts`.
 */
function isOpenGuardValid(
  guard: OpenGuard,
  current: { generation: number; pairIsCurrent: boolean; attached: boolean },
): boolean {
  if (guard.generation !== current.generation) return false;
  if (guard.pair === null || !current.pairIsCurrent) return false;
  return current.attached;
}

/** Ключ пары «сеть + вкладка» для сравнения «та же пара?» без объектов. */
function screenPairKey(pair: ScreenPair | null): string {
  return pair === null ? '' : `${pair.networkId}\u0000${pair.tabId ?? ''}`;
}

/**
 * Подписка движка на смену пары «сеть + вкладка»: `onChange` вызывается ровно
 * один раз на каждый переход (обычные обновления store той же пары — тишина).
 * Вынесено из {@link initHoverPreview} ради юнит-теста. Панель предпросмотра
 * монтируется в `document.body` (`lib/ui/popover.ts`) и переживает
 * `teardownWorkspace()` + `clear(root)` при смене сети, поэтому уже открытая
 * цепочка обязана закрыться здесь — страж `isOpenGuardValid` отсекает только
 * НОВЫЕ открытия (ошибка a3151e33, круг 3). Возвращает отписку.
 */
function watchScreenPairChange(onChange: () => void): () => void {
  let key = screenPairKey(currentScreenPair());
  return store.subscribe(() => {
    const next = screenPairKey(currentScreenPair());
    if (next === key) return;
    key = next;
    onChange();
  });
}

/** Отменяет ещё не открывшийся предпросмотр (сработавший таймер общей задержки
 *  или отменённый до его истечения). Уже открытая цепочка не трогается. */
function cancelPendingOpen(): void {
  openScheduler.cancel();
}

/**
 * Отменяет предпросмотр вместе с уже идущим асинхронным резолвером: результат
 * `doOpen`, пришедший после ухода курсора на картинку, которой владеет лупа,
 * не должен открыть попап (ошибка d0338c48 — иначе превью комментария
 * появится над иконкой и будет сосуществовать с лупой).
 */
function abandonPendingOpen(): void {
  cancelPendingOpen();
  openGeneration++;
}

function cancelEntryCloseTimer(entry: ChainEntry): void {
  if (entry.closeTimer !== null) {
    window.clearTimeout(entry.closeTimer);
    entry.closeTimer = null;
  }
}

/** Schedules `entry`'s own close after {@link CLOSE_DELAY_MS} (a no-op while
 *  one is already pending for it). Fires `closeEntryAndDeeper` for the
 *  entry's CURRENT index at fire time (re-read via `indexOf`, since entries
 *  shallower than it may have already closed and shifted nothing — indices
 *  are stable as long as the entry itself is still in `chain`). */
function scheduleEntryClose(entry: ChainEntry): void {
  if (entry.closeTimer !== null) return;
  entry.closeTimer = window.setTimeout(() => {
    entry.closeTimer = null;
    const idx = chain.indexOf(entry);
    if (idx === -1) return; // already removed by a full close / truncate / Esc
    closeEntryAndDeeper(idx);
  }, CLOSE_DELAY_MS);
}

/**
 * True when `node` should keep the chain entry at `index` alive: the cursor
 * sits over that entry's own element, or over any DEEPER entry (`index + 1`,
 * `index + 2`, …) — browsing a nested popup keeps every ancestor popup in the
 * chain from closing. `index === 0` additionally counts the root trigger
 * itself (the page element that opened the first popup). Pure and DOM-free
 * beyond the structural `contains` check, so it can be unit-tested with
 * plain mock containers (see `hoverPreviewInternals.isChainEntryAlive`).
 */
function isChainEntryAlive(
  entries: readonly { el: ContainerLike }[],
  index: number,
  root: ContainerLike | null,
  node: Node | null,
): boolean {
  if (index === 0 && root !== null && root.contains(node)) return true;
  for (let j = index; j < entries.length; j++) {
    if (entries[j]!.el.contains(node)) return true;
  }
  return false;
}

function closeChain(): void {
  const removed = chain;
  chain = [];
  rootTrigger = null;
  for (const entry of removed) {
    cancelEntryCloseTimer(entry);
    entry.popover.close();
  }
}

/**
 * Картинка, которой владеет лупа (`image-zoom.ts`) и которая лежит внутри
 * root-триггера открытой цепочки, забирает точку у превью: попап постоянного
 * комментария облачка должен закрыться, а не оставаться «наведённым» только
 * потому, что иконка — часть того же облачка (ошибка d0338c48). Чистая
 * функция: тестируется моками контейнеров, как {@link isChainEntryAlive}.
 */
function pictureTakesOverPoint(
  pictureOwnsPoint: boolean,
  root: ContainerLike | null,
  node: Node | null,
): boolean {
  return pictureOwnsPoint && root !== null && node !== null && root.contains(node);
}

/**
 * Closes the whole open popup chain on demand. Used by a row rendered inside
 * a popup that navigates away on click (e.g. the neighbours-preview list —
 * "open in editor" / "focus") — the popup must not linger once its content is
 * no longer what the cursor is over.
 */
export function closeHoverPreview(): void {
  cancelPendingOpen();
  closeChain();
}

/** Closes the chain entry at `index` together with every entry deeper than it
 *  (a deeper popup can never legitimately outlive the popup it was opened
 *  from — see {@link isChainEntryAlive}). Resets `rootTrigger` once the whole
 *  chain has emptied out. Used both by a fired per-entry close timer and by a
 *  component-initiated close (`Escape`, scroll, blur) reported through the
 *  popup's `onClose`. */
function closeEntryAndDeeper(index: number): void {
  const removed = chain.splice(index);
  for (const entry of removed) {
    cancelEntryCloseTimer(entry);
    entry.popover.close();
  }
  if (chain.length === 0) rootTrigger = null;
}

/** Drops every open popup deeper than `maxDepth` (a new nested open replaces
 *  whatever nested chain was open before it, like re-hovering a sibling link). */
function truncateChainTo(maxDepth: number): void {
  while (chain.length > 0 && chain[chain.length - 1]!.depth > maxDepth) {
    const entry = chain.pop()!;
    cancelEntryCloseTimer(entry);
    entry.popover.close();
  }
}

/** The depth a popup opened from `candidate` would have: 1 for a trigger
 *  outside any open popup, deepest-containing-popup depth + 1 otherwise. */
function depthFor(candidate: HTMLElement): number {
  for (let i = chain.length - 1; i >= 0; i--) {
    if (chain[i]!.el.contains(candidate)) return chain[i]!.depth + 1;
  }
  return 1;
}

function isAlreadyOpenAt(candidate: HTMLElement, depth: number): boolean {
  if (depth === 1) return rootTrigger === candidate;
  return chain.some((e) => e.depth === depth && e.triggerEl === candidate);
}

async function doOpen(candidate: HTMLElement, depth: number): Promise<void> {
  if (depth > MAX_DEPTH) return;
  // Триггер откреплён ещё до старта резолвера (сменилась сеть/вкладка, список
  // перерисован): запрос в текущую сеть за сущностью прошлого экрана не нужен.
  if (!candidate.isConnected) return;
  const kind = candidate.dataset['hpKind'];
  if (kind === undefined) return;
  const resolver = resolvers.get(kind);
  if (resolver === undefined) return;

  // Пара снимается ВМЕСТЕ с триггером, до первого await (ошибка a3151e33):
  // резолвер адресует данные текущей сети, а после ответа попап обязан
  // показываться только в той же паре и у живого триггера.
  const guard: OpenGuard = { generation: ++openGeneration, pair: currentScreenPair() };
  let content: HoverPreviewContent | null;
  try {
    content = await resolver(candidate);
  } catch {
    content = null;
  }
  if (content === null) return; // e.g. no permanent comment — show nothing
  if (
    !isOpenGuardValid(guard, {
      generation: openGeneration,
      pairIsCurrent: guard.pair !== null && isCurrentScreenPair(guard.pair),
      attached: candidate.isConnected,
    })
  ) {
    return; // пара/триггер устарели, пока шёл резолвер — содержимое не показываем
  }

  if (depth === 1) {
    closeChain();
    rootTrigger = candidate;
  } else {
    truncateChainTo(depth - 1);
  }

  // Панель строит общий компонент `lib/ui`; движок оставляет себе только
  // цепочку/таймеры. `closeOnOutsideClick: false` — поведение Ctrl+hover-
  // предпросмотра (клик вне его никогда не закрывал) сохраняется. Ссылка на
  // запись цепочки нужна обработчику `onClose` — держим её в изменяемой ячейке.
  const holder: { entry: ChainEntry | null } = { entry: null };
  const popover = openPopover({
    anchor: { element: candidate },
    content,
    dataset: { depth: String(depth) },
    closeOnOutsideClick: false,
    onClose: () => {
      // Компонент закрыл панель (Esc/прокрутка/blur) — синхронизируем цепочку.
      const entry = holder.entry;
      if (entry === null) return;
      const index = chain.indexOf(entry);
      if (index !== -1) closeEntryAndDeeper(index);
    },
  });
  holder.entry = {
    depth,
    popover,
    el: popover.element,
    triggerEl: candidate,
    closeTimer: null,
  };
  chain.push(holder.entry);
}

function tryScheduleOpen(candidate: HTMLElement): void {
  if (candidate.dataset['hpKind'] === undefined) return;
  const depth = depthFor(candidate);
  if (depth > MAX_DEPTH || isAlreadyOpenAt(candidate, depth)) return;
  openScheduler.schedule(candidate);
}

/**
 * Показать предпросмотр содержимого триггера ПО КОМАНДЕ (задача 8572ef40,
 * требование 37e4e6ab): тот же движок и та же цепочка, что у Ctrl+наведения,
 * но без задержки — команда уже является намерением пользователя. Триггер без
 * резолвера или без содержимого попап не открывает (общее правило движка).
 */
export function openHoverPreviewFor(trigger: HTMLElement): Promise<void> {
  return doOpen(trigger, depthFor(trigger));
}

/**
 * Подписка на движение указателя по документу без собственного локального
 * `mousemove`-слушателя (сторож `guard-row-reorder` разрешает движение мыши
 * только общим hover-каналам). Сам документный `mousemove` уже ведёт движок
 * предпросмотра ({@link initHoverPreview}); подписчик получает то же событие
 * до разбора предпросмотра. Возвращает функцию отписки.
 */
export function watchPointerMove(listener: (event: MouseEvent) => void): () => void {
  pointerMoveListeners.add(listener);
  return () => {
    pointerMoveListeners.delete(listener);
  };
}

let initialized = false;

/** Контекст клавиатуры движка предпросмотра (записи реестра `hoverPreview.*`). */
const HOVER_PREVIEW_CONTEXT_ID = 'hover-preview';

/** Installs the document-level hover-preview engine (idempotent; called once
 *  from boot, alongside `initImageZoom`). */
export function initHoverPreview(): void {
  if (initialized) return;
  initialized = true;

  // Панель предпросмотра живёт в `document.body` и переживает пересоздание
  // рабочего пространства при смене сети/вкладки. Содержимое открытой цепочки
  // относится к прежней паре «сеть + вкладка», поэтому смена пары закрывает её
  // и гасит резолвер в полёте (ошибка a3151e33: открытый попап висел поверх
  // чужой сети; страж `isOpenGuardValid` отсекает только новые открытия).
  // Обычные обновления store той же пары попап не трогают.
  watchScreenPairChange(() => {
    abandonPendingOpen();
    closeChain();
  });

  document.addEventListener('mousemove', (event) => {
    mouseX = event.clientX;
    mouseY = event.clientY;
    for (const listener of [...pointerMoveListeners]) listener(event);
    const target = event.target instanceof Element ? event.target : null;
    // Картинка под курсором при зажатом Ctrl принадлежит лупе: у облачка с
    // иконкой-вложением и постоянным комментарием превью комментария обязано
    // уступить точке (ошибка d0338c48). Решение принимает общий предикат
    // `zoom-anchor.ts`, чтобы движки не разошлись в том, покажет ли лупа
    // картинку.
    const pictureOwnsPoint = event.ctrlKey && imageOwnsCtrlPreview(target);
    const rootYielded = pictureTakesOverPoint(pictureOwnsPoint, rootTrigger, target);

    // Each open popup decides independently whether it is still "hovered"
    // (task fix, ETN 420a1f7e): a shallower popup stays alive while the
    // cursor sits over ANY deeper popup opened from inside it, but moving the
    // cursor back onto it (or away entirely) starts ITS OWN close timer —
    // it no longer waits for every popup in the chain to be left at once.
    // Картинка-иконка внутри root-триггера не считается «наведением» на
    // облачко: root-попап получает свой таймер закрытия (300 мс < задержка
    // лупы 500 мс, поэтому два превью не показываются одновременно).
    for (let i = 0; i < chain.length; i++) {
      const entry = chain[i]!;
      const alive =
        isChainEntryAlive(chain, i, rootTrigger, target) && !(rootYielded && i === 0);
      if (alive) cancelEntryCloseTimer(entry);
      else scheduleEntryClose(entry);
    }

    if (!event.ctrlKey) {
      cancelPendingOpen();
      return;
    }
    // Над картинкой второго предпросмотра нет — лупа покажет её сама.
    // `abandonPendingOpen` гасит и уже идущий резолвер: его результат не
    // должен открыть попап после ухода курсора на картинку.
    if (pictureOwnsPoint) {
      abandonPendingOpen();
      return;
    }
    const candidate = target?.closest<HTMLElement>('[data-hp-kind]') ?? null;
    if (candidate === null) {
      cancelPendingOpen();
      return;
    }
    tryScheduleOpen(candidate);
  });

  // Ctrl pressed while the cursor is already resting on a trigger (mirrors
  // `image-zoom.ts`'s keydown handling — no mousemove fires in that case).
  // `Escape` closing the topmost popup, scroll-outside closing and window-blur
  // closing are the shared component's job (`openPopover`); here Escape only
  // cancels a still-pending debounced open.
  //
  // Клавиатура движка — привязки контекста диспетчера (записи реестра
  // `hoverPreview.*`, задача 103d39f5). Жест Ctrl обрабатывается целиком здесь:
  // событие модификатора не даёт диспетчеру ни одного сочетания, его приносит
  // `gesture`-привязка. Обработчики возвращают `false` — тот же жест слушает
  // и лупа (`imageZoom.show`): уступку точки решает общий предикат
  // `zoom-anchor.ts` (ошибка d0338c48), поэтому жест нельзя «забирать».
  const onCtrlPressed: KeyCommandHandler = () => {
    const at = document.elementFromPoint(mouseX, mouseY);
    // Курсор уже лежит на картинке-иконке облачка — mousemove не сработает.
    // Точку забирает лупа, поэтому превью комментария закрывается сразу:
    // отложенное закрытие отменил бы следующий mousemove без Ctrl, и лупа
    // открылась бы поверх облачного попапа (ошибка d0338c48).
    if (imageOwnsCtrlPreview(at)) {
      abandonPendingOpen();
      if (pictureTakesOverPoint(true, rootTrigger, at)) closeChain();
      return false;
    }
    const candidate = at instanceof Element ? at.closest<HTMLElement>('[data-hp-kind]') : null;
    if (candidate !== null) tryScheduleOpen(candidate);
    return false;
  };
  const onCtrlReleased: KeyCommandHandler = () => {
    // Releasing Ctrl only cancels a not-yet-opened popup (the debounce is
    // still pending) — an already-open chain is unaffected (task spec).
    cancelPendingOpen();
    return false;
  };
  const onCancel: KeyCommandHandler = () => {
    cancelPendingOpen();
    // `false` — нажатие остаётся слоям выше: Escape показанного попапа
    // разрешает общий реестр всплывающих слоёв.
    return false;
  };
  registerHoverPreviewActions();
  defineKeyContext({
    id: HOVER_PREVIEW_CONTEXT_ID,
    bindings: [
      binding('hoverPreview.show', onCtrlPressed),
      binding('hoverPreview.hide', onCtrlReleased),
      binding('hoverPreview.cancel', onCancel),
    ],
  });
  pushKeyContext(HOVER_PREVIEW_CONTEXT_ID);

  // Нажатие ЛЮБОЙ кнопки мыши отменяет ещё не открывшийся предпросмотр
  // (ошибка 34e61b47): Ctrl+click по триггеру (эллипс облачка, ссылка,
  // индикатор) обязан достаться элементу, а не попапу, независимо от того,
  // как быстро пользователь навёл курсор и нажал. Уже открытая цепочка не
  // закрывается — её закрытие остаётся за уходом курсора, скроллом и Escape.
  // Механику document-level «нажатия» держит только компонент `lib/ui`
  // (сторож guard-ui-popover), поэтому берём его `watchOutsideTap` с
  // предикатом «ничего не удерживается» — срабатываем на каждое нажатие.
  watchOutsideTap(
    () => false,
    () => cancelPendingOpen(),
  );

  // A scroll elsewhere (canvas pan, a zone/tree scrolling) leaves an anchored
  // popup visually detached from its trigger — the shared component closes the
  // panel then; scrolling INSIDE one of our own popups must not (also the
  // component's rule). Only the pending-open debounce is still cancelled here
  // on window blur.
  window.addEventListener('blur', () => {
    cancelPendingOpen();
  });
}

/** Test seam. */
export const hoverPreviewInternals = {
  depthFor,
  isAlreadyOpenAt,
  isChainEntryAlive,
  isOpenGuardValid,
  screenPairKey,
  watchScreenPairChange,
  pictureTakesOverPoint,
  MAX_DEPTH,
  CTRL_PREVIEW_OPEN_DELAY_MS,
  CLOSE_DELAY_MS,
  fileNameFromUrl,
  looksLikeText,
  resolveCrossNetworkThoughtContent,
  resolveDiaryRecordContent,
  diaryRecordBodies,
};
