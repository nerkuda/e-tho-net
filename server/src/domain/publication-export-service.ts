/**
 * Экспорт документа публикации в Markdown/HTML (0.11.1, задача 6d87f1f2;
 * операции 1f161c74 одиночный и 074d7a97 пакетный; требования детерминизма
 * a26135ad, ссылок 888453b6, ассетов 975b159a, титула 745fdc48; ADR 06874c5d).
 *
 * Документ собирается ТЕМ ЖЕ кодом, что `/assembly` (см.
 * `buildPublicationExportDocument`): одна сборка даёт и markdown-источники, и
 * HTML-фрагменты, поэтому превью и файл не расходятся ([[#9969e586]]).
 *
 * **Zip для HTML и markdown-архива; для markdown-режима «файл» — один
 * `<slug>.md` без вложений** (задача 3335ed37, ошибка 03705143). Zip
 * стримится `archiver`'ом, одиночный документ пишется как есть; инфраструктура
 * джоб НЕ дублируется — готовый файл регистрируется в общем сторе
 * (`registerFinishedFileJob`).
 *
 * **Детерминизм** ([[#a26135ad]], [[#06874c5d]]): фиксированные метки времени
 * zip-записей, детерминированные имена (slug + суффикс `-<shortid>` при
 * коллизии; имена ассетов — от содержимого), стабильный порядок записей
 * (сортировка). В артефакты НЕ попадает время сборки.
 */

import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';

import archiver from 'archiver';

import {
  EtnError,
  type ExportJob,
  type PublicationExportEntry,
  type PublicationExportFormat,
  type PublicationExportIssue,
  type PublicationExportReport,
  type PublicationPrint,
} from '@etn/shared';
import {
  buildToc,
  codeRanges,
  renderPublicationFragment,
  renderPublicationMarkdownFragment,
  shortId,
  type TocNode,
} from '@etn/markdown';

import type { NetworkDb } from '../db/network-db.js';
import { logger } from '../logger.js';
import {
  getAttachment,
  isBoundaryDirInsideDataDir,
  isPathParentInsideDir,
  resolveStoredAttachmentPathInside,
} from './attachment-service.js';
import { getPublication, listPublications } from './publication-service.js';
import {
  buildPublicationExportDocument,
  type PublicationExportDocument,
  type PublicationExportSection,
} from './publication-assembly-service.js';
import type { AstTokenContext } from './query-service.js';
import { registerFinishedFileJob } from './export-service.js';
import {
  createBodyExpander,
  createPlainBodyExpander,
  SERVER_TRANSCLUSION_LABELS,
  type BodyExpander,
} from './transclusion-service.js';

/**
 * Потолок числа публикаций в пакетном экспорте (прецедент серверных
 * бюджетов: работа с целым графом публикаций). Явный список сверх потолка —
 * `VALIDATION_ERROR`; `active_only` усекается с предупреждением (усечение,
 * не отказ — как в отборах).
 */
export const PUBLICATION_EXPORT_BATCH_MAX = 100;

/**
 * Фиксированная метка времени всех записей zip (ADR 06874c5d). Константа, а
 * не время сборки — иначе повторный экспорт давал бы разные байты.
 */
const ZIP_ENTRY_DATE = new Date(Date.UTC(2020, 0, 1));

/** Каталог картинок-вложений внутри архива (требование 975b159a). */
const ASSETS_DIR = 'assets';

/** Размер короткого хеша содержимого ассета (hex-символов). */
const ASSET_HASH_LENGTH = 8;

/**
 * Водяной знак печатного представления публикации (0.11.2, задача 178f4921).
 * Полупрозрачный, повторяется на каждой печатной странице (CSS `position:
 * fixed`), в обычный HTML-экспорт НЕ попадает — только в печать в PDF.
 */
export const PUBLICATION_PRINT_WATERMARK = 'Документ сгенерирован в ETN';

/**
 * Потолок уровня заголовка: за H6 заголовок обезглавливается в абзац с жирным
 * текстом (требование 9969e586 п.4), а не клампится к H6. Тот же порог, что у
 * `renderPublicationFragment`/`renderPublicationMarkdownFragment`.
 */
const SECTION_HEADING_MAX_LEVEL = 6;

/** Транслитерация кириллицы для slug (детерминированная, без библиотек). */
const TRANSLIT: Record<string, string> = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z',
  и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch',
  ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/** Deterministic transliterated slug of a publication title (card 1f161c74). */
export function publicationSlug(title: string): string {
  const latin = [...title.toLowerCase()]
    .map((ch) => (Object.prototype.hasOwnProperty.call(TRANSLIT, ch) ? TRANSLIT[ch]! : ch))
    .join('');
  const slug = latin
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
  return slug === '' ? 'publication' : slug;
}

/** Escape a string for HTML text/attribute output. */
function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Dispatch a publication export builder (markdown or standalone HTML). */
function renderDocument(
  document: PublicationExportDocument,
  format: PublicationExportFormat,
  coverSrc: string | null,
  expand: BodyExpander,
  expandPlain: BodyExpander,
): string {
  return format === 'md'
    ? renderMarkdownDocument(document, coverSrc, expandPlain)
    : renderHtmlDocument(document, coverSrc, null, expand);
}

// ---------------------------------------------------------------------------
// Markdown
// ---------------------------------------------------------------------------

/**
 * Full Markdown document: title block (H1), then sections (root = H2). Each
 * block carries an explicit `<a id="pub-<shortid>">` anchor so in-document
 * `[title](#pub-…)` links stay clickable in renderers that keep raw HTML.
 */
function renderMarkdownDocument(
  document: PublicationExportDocument,
  coverSrc: string | null,
  expand: BodyExpander,
): string {
  const parts: string[] = [];
  const { title } = document;
  parts.push(`# ${title.title}`);
  if (title.subtitle !== null && title.subtitle.trim() !== '') parts.push(title.subtitle);
  if (coverSrc !== null) parts.push(`![${title.title}](${coverSrc})`);
  parts.push(`**Автор:** ${title.authorship ?? title.creator}`);
  if (title.assembly_date !== null) parts.push(`**Дата сборки:** ${title.assembly_date}`);
  // Резюме — markdown-поле: трансклюзии раскрываются ЧИСТОЙ развёрткой (без
  // маркеров etn:transclusion — в файл они попадать не должны, 3b3035cf).
  if (title.summary_md.trim() !== '') parts.push(expand(title.summary_md).trim());
  for (const section of document.sections) {
    parts.push(renderMarkdownSection(section, document.resolveLink, expand));
  }
  return `${parts.filter((p) => p.trim() !== '').join('\n\n')}\n`;
}

/** Markdown of one section (recursive over children). */
function renderMarkdownSection(
  section: PublicationExportSection,
  resolveLink: PublicationExportDocument['resolveLink'],
  expand: BodyExpander,
): string {
  const parts: string[] = [];
  parts.push(`<a id="${section.anchor}"></a>`);
  // За H6 — не решётки (в CommonMark 7+ решёток не заголовок), а абзац с
  // жирным текстом: то же обезглавливание, что делает renderPublicationFragment
  // (требование 9969e586 п.4).
  const headingLevel = section.level + 1;
  parts.push(
    headingLevel > SECTION_HEADING_MAX_LEVEL
      ? `**${section.heading}**`
      : `${'#'.repeat(headingLevel)} ${section.heading}`,
  );
  // Трансклюзии в предисловии/текстах раскрываются ПЕРЕД рендером markdown-
  // фрагмента чистой развёрткой (`markers: false`) — маркеры ADR 85a7a01e в
  // файл не утекают (ошибка 3b3035cf). Пустые поля не разворачиваем.
  if (section.preamble_md.trim() !== '') {
    const preamble = expand(section.preamble_md);
    if (preamble.trim() !== '') {
      parts.push(
        renderPublicationMarkdownFragment(preamble, {
          baseLevel: section.level + 1,
          resolveLink,
        }).markdown,
      );
    }
  }
  for (const text of section.texts) {
    parts.push(`<a id="${text.anchor}"></a>`);
    if (text.body_md.trim() !== '') {
      const body = expand(text.body_md);
      if (body.trim() !== '') {
        parts.push(
          renderPublicationMarkdownFragment(body, {
            baseLevel: section.level + 1,
            resolveLink,
          }).markdown,
        );
      }
    }
  }
  if (section.extra.length > 0) {
    const lines = ['**Дополнительные материалы**'];
    for (const group of section.extra) {
      lines.push(`- ${group.property}: ${group.targets.map((t) => t.title).join(', ')}`);
    }
    parts.push(lines.join('\n'));
  }
  for (const child of section.children) parts.push(renderMarkdownSection(child, resolveLink, expand));
  return parts.filter((p) => p.trim() !== '').join('\n\n');
}

// ---------------------------------------------------------------------------
// HTML
// ---------------------------------------------------------------------------

/**
 * Standalone printable HTML document (title, TOC, styles, sections).
 *
 * `watermark` (необязательно) добавляет полупрозрачный водяной знак на КАЖДУЮ
 * печатную страницу (элемент с `position: fixed` повторяется Chromium при
 * печати). Экспорт в файл передаёт `null`; печать в PDF — {@link
 * PUBLICATION_PRINT_WATERMARK} (0.11.2, задача 178f4921).
 */
function renderHtmlDocument(
  document: PublicationExportDocument,
  coverSrc: string | null,
  watermark: string | null = null,
  expand: BodyExpander,
): string {
  const { title } = document;
  const head = `<!doctype html>\n<html lang="ru">\n<head>\n<meta charset="utf-8">\n<title>${escapeHtml(title.title)}</title>\n<style>${PUBLICATION_HTML_STYLES}</style>\n</head>\n<body>\n`;
  const watermarkHtml =
    watermark === null
      ? ''
      : `<div class="pub-watermark" aria-hidden="true">${escapeHtml(watermark)}</div>\n`;
  const header: string[] = ['<header class="pub-title">'];
  if (coverSrc !== null) {
    header.push(`<img class="pub-cover" src="${escapeHtml(coverSrc)}" alt="">`);
  }
  header.push(`<h1>${escapeHtml(title.title)}</h1>`);
  if (title.subtitle !== null && title.subtitle.trim() !== '') {
    header.push(`<p class="pub-subtitle">${escapeHtml(title.subtitle)}</p>`);
  }
  header.push(`<p class="pub-meta">Автор: ${escapeHtml(title.authorship ?? title.creator)}</p>`);
  if (title.assembly_date !== null) {
    header.push(`<p class="pub-meta">Дата сборки: ${escapeHtml(title.assembly_date)}</p>`);
  }
  if (title.summary_md.trim() !== '') {
    // Резюме — markdown-поле: разворачиваем трансклюзии (маркеры-комментарии
    // html-comment-плагин скрывает; обёртки md-transclusion допустимы).
    header.push(
      `<div class="pub-summary">${renderPublicationFragment(expand(title.summary_md), { resolveLink: document.resolveLink, transclusion: { labels: SERVER_TRANSCLUSION_LABELS } }).html}</div>`,
    );
  }
  header.push('</header>');

  const toc = renderToc(buildToc(document.headings));
  const main = document.sections.map((s) => renderHtmlSection(s)).join('\n');

  return `${head}${watermarkHtml}${header.join('\n')}\n<nav class="pub-toc"><h2>Оглавление</h2>${toc}</nav>\n<main class="pub-body">\n${main}\n</main>\n</body>\n</html>\n`;
}

/** Nested TOC list from the flat heading tree (`buildToc`). */
function renderToc(nodes: readonly TocNode[]): string {
  if (nodes.length === 0) return '';
  const items = nodes
    .map((node) => {
      const label = escapeHtml(node.text);
      const body =
        node.anchor === null ? label : `<a href="#${escapeHtml(node.anchor)}">${label}</a>`;
      return `<li>${body}${renderToc(node.children)}</li>`;
    })
    .join('');
  return `<ul>${items}</ul>`;
}

/** HTML of one section (recursive over children); anchors are element ids. */
function renderHtmlSection(section: PublicationExportSection): string {
  const parts: string[] = [`<section id="${escapeHtml(section.anchor)}">`];
  // За H6 — абзац `<p><strong>`, а не кламп к H6 (требование 9969e586 п.4) —
  // ровно как renderPublicationFragment обезглавливает заголовки фрагментов.
  const headingLevel = section.level + 1;
  parts.push(
    headingLevel > SECTION_HEADING_MAX_LEVEL
      ? `<p><strong>${escapeHtml(section.heading)}</strong></p>`
      : `<h${headingLevel}>${escapeHtml(section.heading)}</h${headingLevel}>`,
  );
  if (section.preamble_html.trim() !== '') parts.push(section.preamble_html);
  for (const text of section.texts) {
    parts.push(`<div class="pub-text" id="${escapeHtml(text.anchor)}">${text.body_html}</div>`);
  }
  if (section.extra.length > 0) {
    const groups = section.extra
      .map(
        (group) =>
          `<dt>${escapeHtml(group.property)}</dt><dd>${group.targets.map((t) => escapeHtml(t.title)).join(', ')}</dd>`,
      )
      .join('');
    parts.push(`<aside class="pub-extra"><h3>Дополнительные материалы</h3><dl>${groups}</dl></aside>`);
  }
  for (const child of section.children) parts.push(renderHtmlSection(child));
  parts.push('</section>');
  return parts.join('\n');
}

/** Minimal self-contained stylesheet of the exported document. */
const PUBLICATION_HTML_STYLES = [
  'body{font-family:system-ui,Segoe UI,Roboto,sans-serif;line-height:1.55;max-width:52rem;margin:0 auto;padding:2rem;color:#1f2328}',
  'h1,h2,h3,h4,h5,h6{line-height:1.25}',
  '.pub-cover{max-width:100%;height:auto;border-radius:8px}',
  '.pub-subtitle{color:#57606a;font-size:1.1rem}',
  '.pub-meta{color:#57606a;font-size:.9rem;margin:.2rem 0}',
  '.pub-toc{border:1px solid #d0d7de;border-radius:8px;padding:1rem 1.5rem;margin:2rem 0}',
  '.pub-text{margin:1rem 0}',
  '.pub-extra{border-left:3px solid #d0d7de;padding-left:1rem;color:#57606a}',
  'img{max-width:100%}',
  // Водяной знак печати: fixed → Chromium повторяет его на каждой странице PDF.
  '.pub-watermark{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-30deg);font-size:3rem;font-weight:700;color:#000;opacity:.07;white-space:nowrap;pointer-events:none;z-index:2147483647}',
].join('');

// ---------------------------------------------------------------------------
// Ассеты (требование 975b159a)
// ---------------------------------------------------------------------------

/** Один файл ассета, скопированный в архив. */
interface AssetFile {
  /** Имя внутри каталога `assets/` (детерминированное). */
  name: string;
  /** Абсолютный путь исходного файла в attachments-директории сети. */
  absPath: string;
}

/** Результат сбора ассетов: карта замен URL → относительный путь и файлы. */
interface AssetCollection {
  replacements: Map<string, string>;
  files: AssetFile[];
  warnings: PublicationExportIssue[];
}

/** `etnimg://…` URL inside markdown/HTML output. */
const ETNIMG_URL_RE = /etnimg:\/\/[^\s"'<>)]+/g;

/** Абсолютный путь сети к её attachments-директории. */
function attachmentsDir(ndb: NetworkDb): string {
  return path.join(path.dirname(ndb.dbPath), 'attachments');
}

/** Сегмент «attachment» в хосте URL — признак адреса по id вложения (паритет с клиентом). */
const ETNIMG_ATTACHMENT_HOST = 'attachment';

/** id вложения: uuid-подобный (защита от мусора и path traversal), как в клиенте. */
const ETNIMG_ATTACHMENT_ID_RE = /^[0-9a-zA-Z-]{1,64}$/;

/** Причина отказа резолва `etnimg://`-адреса (машиночитаемая, ADR §4). */
type EtnimgErrorReason = 'url_unparsed' | 'attachment_not_found';

/** Отказ резолва: причина и адрес/идентификатор для `details`. */
interface EtnimgFailure {
  reason: EtnimgErrorReason;
  target: string;
}

/** Резолв `etnimg://`-адреса: абсолютный путь файла сервера либо причина отказа. */
type EtnimgResolution = { absPath: string } | { error: EtnimgFailure };

/**
 * Резолвит `etnimg://`-адрес в абсолютный путь файла на сервере (паритет с
 * клиентским `parseEtnimgTarget`). Две формы:
 *
 * 1. **По id вложения** — `etnimg://attachment/<id>` (требование 5943e3e8):
 *    id → `file_path` по `attachments_v` (владение общее, вложение может быть
 *    заведено в текущем слое сети). Так адресуются картинки, вставленные в
 *    тексты комментариев.
 * 2. **По пути** — `etnimg://<диск>/<путь…>` (Windows-диск одной латинской
 *    буквой) либо `etnimg://<первый-сегмент>/…` для POSIX-абсолютного пути
 *    (прежняя форма, inverse клиентского `etnimgUrl`).
 *
 * Нераспознанный адрес и неизвестное/нефайловое вложение дают причину —
 * вызывающий превращает её в предупреждение и не падает.
 */
function resolveEtnimgPath(ndb: NetworkDb, href: string): EtnimgResolution {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return { error: { reason: 'url_unparsed', target: href } };
  }
  if (url.protocol !== 'etnimg:') {
    return { error: { reason: 'url_unparsed', target: href } };
  }
  let host: string;
  let pathname: string;
  try {
    host = decodeURIComponent(url.hostname);
    pathname = decodeURIComponent(url.pathname);
  } catch {
    return { error: { reason: 'url_unparsed', target: href } };
  }
  const segments = pathname.split('/').filter((s) => s !== '' && s !== '.' && s !== '..');

  if (host.toLowerCase() === ETNIMG_ATTACHMENT_HOST) {
    const id = segments[0];
    if (segments.length !== 1 || id === undefined || !ETNIMG_ATTACHMENT_ID_RE.test(id)) {
      return { error: { reason: 'url_unparsed', target: href } };
    }
    const attachment = getAttachment(ndb, id);
    if (attachment === null || attachment.kind !== 'file' || attachment.file_path === null) {
      return { error: { reason: 'attachment_not_found', target: id } };
    }
    return { absPath: attachment.file_path };
  }

  if (host === '' || segments.length === 0) {
    return { error: { reason: 'url_unparsed', target: href } };
  }
  const abs = /^[a-zA-Z]$/.test(host)
    ? `${host}:\\${segments.join('\\')}`
    : `/${[host, ...segments].join('/')}`;
  return { absPath: abs };
}

/**
 * РЕАЛЬНЫЙ путь серверного файла-ассета либо `null`: реальный путь обязан
 * лежать внутри реального каталога вложений сети (единое правило
 * {@link resolveStoredAttachmentPathInside}, ошибка 378341fd). Символьная
 * ссылка или junction наружу раскрывается и отвергается; на Windows сравнение
 * регистронезависимо (внутри помощника). Возвращается реальный путь — чтение
 * идёт по нему, а не по исходной ссылке.
 */
function storedAttachmentPath(dir: string, abs: string, dataDir: string): string | null {
  if (!isBoundaryDirInsideDataDir(dir, dataDir)) return null;
  // Вход резолвится как прежде (`normalizeForCompare` делал `path.resolve`):
  // сеть с in-memory БД хранит путь вложения относительно CWD.
  return resolveStoredAttachmentPathInside(dir, path.resolve(abs));
}

/**
 * Причина отказа для пути, который не раскрылся в реальный путь каталога:
 * отсутствующий файл ВНУТРИ каталога (родитель раскрывается внутрь) — прежний
 * `file_missing`; всё остальное, включая ссылку наружу, — `outside_attachments`.
 */
function unavailableReason(
  dir: string,
  abs: string,
  dataDir: string,
): 'file_missing' | 'outside_attachments' {
  return isBoundaryDirInsideDataDir(dir, dataDir) &&
    !existsSync(abs) &&
    isPathParentInsideDir(dir, path.resolve(abs))
    ? 'file_missing'
    : 'outside_attachments';
}

/**
 * Замаскировать код-разметку: внутри код-спанов и фенсов markdown не
 * исполняется, поэтому служебный синтаксис (`etnimg://…`) там — литеральный
 * пример, а не ссылка (ошибка `780e5614`: `![](etnimg://attachment/<id>)` в
 * код-спане давал `attachment_unavailable`/`url_unparsed`). Диапазоны даёт
 * единый markdown-пакет, маскируются все символы, включая переводы строк:
 * длина сохраняется, а `ETNIMG_URL_RE` не может склеить URL через границу.
 */
function maskCodeRanges(source: string): string {
  const ranges = codeRanges(source);
  if (ranges.length === 0) return source;
  const chars = source.split('');
  for (const range of ranges) {
    for (let i = range.start; i < range.end; i += 1) chars[i] = ' ';
  }
  return chars.join('');
}

/** Extract unique `etnimg://` URLs from a set of fragment sources (outside code). */
function collectEtnimgUrls(sources: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const source of sources) {
    for (const match of maskCodeRanges(source).matchAll(ETNIMG_URL_RE)) {
      const url = match[0];
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
      }
    }
  }
  return out;
}

/** Причина недоступности картинки-вложения (машиночитаемая, ADR §4). */
type AttachmentUnavailableReason =
  | EtnimgErrorReason
  | 'outside_attachments'
  | 'file_missing'
  | 'read_failed';

/** Английский диагностический текст причины недоступности вложения. */
function attachmentUnavailableMessage(
  reason: AttachmentUnavailableReason,
  target: string,
): string {
  switch (reason) {
    case 'url_unparsed':
      return `Attachment unavailable: unrecognized etnimg URL (${target}).`;
    case 'attachment_not_found':
      return `Attachment unavailable: attachment not found (${target}).`;
    case 'outside_attachments':
      return `Attachment unavailable: the path is outside the server attachments directory (${target}).`;
    case 'file_missing':
      return `Attachment unavailable: the file is not found on the server (${target}).`;
    case 'read_failed':
      return `Attachment unavailable: the file could not be read (${target}).`;
  }
}

/**
 * Машиночитаемое предупреждение «вложение недоступно» (ADR daab6ac4 §4):
 * `code` + английский `message` + `details` (`reason`, `url`, `target`).
 */
function attachmentIssue(
  url: string,
  reason: AttachmentUnavailableReason,
  target: string,
): PublicationExportIssue {
  return {
    code: 'attachment_unavailable',
    message: attachmentUnavailableMessage(reason, target),
    details: { reason, url, target },
  };
}

/** Машиночитаемое предупреждение «обложка-вложение недоступна» (ADR §4). */
function coverAttachmentIssue(
  reason: AttachmentUnavailableReason,
  target?: string,
): PublicationExportIssue {
  const cause = attachmentUnavailableReasonText(reason);
  return {
    code: 'cover_attachment_unavailable',
    message:
      target === undefined
        ? `Cover attachment unavailable: ${cause}.`
        : `Cover attachment unavailable: ${cause} (${target}).`,
    details: target === undefined ? { reason } : { reason, target },
  };
}

/** Короткая причина недоступности вложения для текста обложки. */
function attachmentUnavailableReasonText(reason: AttachmentUnavailableReason): string {
  switch (reason) {
    case 'outside_attachments':
      return 'the path is outside the server attachments directory';
    case 'file_missing':
      return 'the file is not found on the server';
    case 'read_failed':
      return 'the file could not be read';
    case 'attachment_not_found':
      return 'attachment not found';
    case 'url_unparsed':
      return 'unrecognized etnimg URL';
  }
}

/** Замечание сборки документа — машиночитаемое предупреждение (ADR §4). */
function assemblyIssue(message: string): PublicationExportIssue {
  return { code: 'assembly_warning', message };
}

/** Deterministic asset name from file content: `<hash8><ext>`. */
function assetNameFor(absPath: string): string {
  const hash = createHash('sha1').update(readFileSync(absPath)).digest('hex').slice(0, ASSET_HASH_LENGTH);
  const ext = path.extname(absPath).toLowerCase().replace(/[^a-z0-9.]/g, '');
  return `${hash}${ext}`;
}

/**
 * Copy server-available image attachments referenced by `sources` into the
 * archive's `assets/` directory. Accepts both `etnimg://` forms — by attachment
 * id (`etnimg://attachment/<id>`) and legacy by path. Missing files,
 * client-local paths and external URLs produce a warning and leave the `src`
 * untouched — the document never fails (requirement 975b159a).
 */
function collectAssets(ndb: NetworkDb, sources: readonly string[], withAssets: boolean): AssetCollection {
  const replacements = new Map<string, string>();
  const files: AssetFile[] = [];
  const warnings: PublicationExportIssue[] = [];
  if (!withAssets) return { replacements, files, warnings };

  const dir = attachmentsDir(ndb);
  const byName = new Map<string, string>(); // name → absPath (dedup identical content)
  for (const url of collectEtnimgUrls(sources)) {
    const resolved = resolveEtnimgPath(ndb, url);
    if ('error' in resolved) {
      warnings.push(attachmentIssue(url, resolved.error.reason, resolved.error.target));
      continue;
    }
    const abs = resolved.absPath;
    const real = storedAttachmentPath(dir, abs, ndb.dataDir);
    if (real === null) {
      warnings.push(attachmentIssue(url, unavailableReason(dir, abs, ndb.dataDir), path.basename(abs)));
      continue;
    }
    let name: string;
    try {
      name = assetNameFor(real);
    } catch {
      warnings.push(attachmentIssue(url, 'read_failed', path.basename(real)));
      continue;
    }
    if (!byName.has(name)) {
      byName.set(name, real);
      files.push({ name, absPath: real });
    }
    replacements.set(url, `${ASSETS_DIR}/${name}`);
  }
  return { replacements, files, warnings };
}

/**
 * Источники для сбора ассетов — РАЗВЁРНУТЫЕ поля документа (ошибка `6ab79f3d`):
 * трансклюзии в текстах раскрываются тем же механизмом, что и при рендере,
 * поэтому картинка из источника вставки попадает в `assets/`/data-URI, а не
 * остаётся битой ссылкой в файле. Маркеры ADR `85a7a01e` на набор URL не
 * влияют, поэтому берётся чистая развёртка (`createPlainBodyExpander`).
 */
function collectAssetSources(document: PublicationExportDocument, expand: BodyExpander): string[] {
  const sources: string[] = [expand(document.title.summary_md)];
  for (const section of flattenExportSections(document.sections)) {
    sources.push(expand(section.preamble_md));
    for (const text of section.texts) sources.push(expand(text.body_md));
  }
  return sources;
}

/**
 * Диапазоны литерального кода в ГОТОВОМ тексте: в markdown — тот же
 * `codeRanges` пакета (код-спаны и фенсы), в HTML — элементы `<pre>`/`<code>`
 * единого рендерера. Служебный URL в такой разметке — пример, а не ссылка.
 */
function renderedCodeRanges(
  text: string,
  format: PublicationExportFormat,
): Array<{ start: number; end: number }> {
  if (format === 'md') return codeRanges(text);
  const ranges: Array<{ start: number; end: number }> = [];
  // `<pre><code>…</code></pre>` закрывается внешним `</pre>` (non-greedy
  // совпадение с открывающим тегом по обратной ссылке): одна пара скобок на
  // блок, вложенности внутри нет — markdown-it экранирует содержимое.
  for (const match of text.matchAll(/<(pre|code)\b[^>]*>[\s\S]*?<\/\1>/g)) {
    ranges.push({ start: match.index ?? 0, end: (match.index ?? 0) + match[0].length });
  }
  return ranges;
}

/**
 * Apply asset URL replacements to rendered text (markdown or HTML) OUTSIDE its
 * literal code. A code span/fence/`<code>` block may legitimately contain the
 * very URL of a real attachment as a syntax example (`780e5614`, замечание
 * проверки): a blind global replacement rewrote the example too, breaking the
 * «код-разметка байт-в-байт» invariant. The ranges come from the single
 * markdown pipeline, so the example and the reference are told apart exactly as
 * the renderer does.
 */
function applyAssetReplacements(
  text: string,
  replacements: Map<string, string>,
  format: PublicationExportFormat,
): string {
  if (replacements.size === 0) return text;
  const replaceIn = (chunk: string): string => {
    let out = chunk;
    for (const [from, to] of replacements) out = out.split(from).join(to);
    return out;
  };
  const ranges = renderedCodeRanges(text, format);
  if (ranges.length === 0) return replaceIn(text);
  let out = '';
  let from = 0;
  for (const range of ranges) {
    if (range.start < from) continue;
    out += replaceIn(text.slice(from, range.start));
    out += text.slice(range.start, range.end);
    from = range.end;
  }
  return out + replaceIn(text.slice(from));
}

/** MIME картинок-вложений, встраиваемых в печатный HTML как data-URI. */
const INLINE_IMAGE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};

/** data-URI картинки-вложения или `null`, если файл прочитать не удалось. */
function assetDataUri(absPath: string): string | null {
  try {
    const ext = path.extname(absPath).toLowerCase().replace('.', '');
    const mime = INLINE_IMAGE_MIME[ext] ?? 'application/octet-stream';
    return `data:${mime};base64,${readFileSync(absPath).toString('base64')}`;
  } catch {
    return null;
  }
}

/**
 * Инлайн-встраивание серверных картинок в печатный HTML: каждый `etnimg://`
 * URL из источников заменяется на data-URI (0.11.2, задача 178f4921).
 * Отличие от {@link collectAssets} — картинки не копируются в `assets/`, а
 * вклеиваются в документ, чтобы скрытое окно печати не зависело ни от схемы
 * `etnimg`, ни от файлов на диске. Недоступное вложение — предупреждение, не
 * падение (как в zip-экспорте).
 */
function collectInlineAssets(
  ndb: NetworkDb,
  sources: readonly string[],
): { replacements: Map<string, string>; warnings: PublicationExportIssue[] } {
  const replacements = new Map<string, string>();
  const warnings: PublicationExportIssue[] = [];
  const dir = attachmentsDir(ndb);
  for (const url of collectEtnimgUrls(sources)) {
    const resolved = resolveEtnimgPath(ndb, url);
    if ('error' in resolved) {
      warnings.push(attachmentIssue(url, resolved.error.reason, resolved.error.target));
      continue;
    }
    const abs = resolved.absPath;
    const real = storedAttachmentPath(dir, abs, ndb.dataDir);
    if (real === null) {
      warnings.push(attachmentIssue(url, unavailableReason(dir, abs, ndb.dataDir), path.basename(abs)));
      continue;
    }
    const uri = assetDataUri(real);
    if (uri === null) {
      warnings.push(attachmentIssue(url, 'read_failed', path.basename(real)));
      continue;
    }
    replacements.set(url, uri);
  }
  return { replacements, warnings };
}

/**
 * Обложка печатного HTML: внешний URL — как есть; вложение — data-URI (иначе
 * `null` с предупреждением). Печатный аналог {@link resolveCoverSource}.
 */
function resolveCoverDataUri(
  ndb: NetworkDb,
  document: PublicationExportDocument,
  warnings: PublicationExportIssue[],
): string | null {
  const { cover } = document.title;
  if (cover.kind === 'url') return cover.ref;
  if (cover.kind !== 'attachment' || cover.ref === null) return null;

  const attachment = getAttachment(ndb, cover.ref);
  if (attachment === null || attachment.kind !== 'file' || attachment.file_path === null) {
    warnings.push(coverAttachmentIssue('attachment_not_found'));
    return null;
  }
  const abs = attachment.file_path;
  const dir = attachmentsDir(ndb);
  const real = storedAttachmentPath(dir, abs, ndb.dataDir);
  if (real === null) {
    warnings.push(coverAttachmentIssue(unavailableReason(dir, abs, ndb.dataDir), path.basename(abs)));
    return null;
  }
  const uri = assetDataUri(real);
  if (uri === null) {
    warnings.push(coverAttachmentIssue('read_failed', path.basename(real)));
    return null;
  }
  return uri;
}

/**
 * Печатное представление публикации (0.11.2, задача 178f4921): тот же
 * самодостаточный HTML, что у HTML-экспорта {@link renderHtmlDocument}
 * (единый рендер — «превью и файл не расходятся»), плюс картинки-вложения,
 * встроенные как data-URI, и водяной знак {@link PUBLICATION_PRINT_WATERMARK}.
 * PDF формирует КЛИЕНТ скрытым окном Electron (`webContents.printToPDF`),
 * сервер печатать не умеет (ADR клиентской печати; серверный PDF вне объёма).
 *
 * @returns `html` — готовый к печати документ, `slug` — детерминированное имя
 *   файла публикации (клиент предложит `<slug>.pdf`), `warnings` — сборка.
 */
export function renderPublicationPrintHtml(
  ndb: NetworkDb,
  publicationId: string,
  userId: string,
  resolveUserName: (userId: string) => string | null,
  tokenContext?: AstTokenContext,
): PublicationPrint & { warnings: PublicationExportIssue[] } {
  const pub = getPublication(ndb, publicationId);
  if (pub === null) {
    throw new EtnError('NOT_FOUND', `publication ${publicationId} not found`, {
      entity: 'publication',
      id: publicationId,
    });
  }
  const document = buildPublicationExportDocument(
    ndb,
    publicationId,
    userId,
    resolveUserName,
    tokenContext,
  );
  const warnings = document.warnings.map(assemblyIssue);
  // Развёрнутые источники: картинки из трансклюзий вклеиваются как data-URI
  // тем же проходом, что и картинки собственных текстов (ошибка 6ab79f3d).
  const expand = createBodyExpander(ndb);
  const assets = collectInlineAssets(ndb, collectAssetSources(document, expand));
  warnings.push(...assets.warnings);
  const coverSrc = resolveCoverDataUri(ndb, document, warnings);
  const rendered = renderHtmlDocument(
    document,
    coverSrc,
    PUBLICATION_PRINT_WATERMARK,
    expand,
  );
  return {
    html: applyAssetReplacements(rendered, assets.replacements, 'html'),
    slug: publicationSlug(pub.title),
    warnings,
  };
}

// ---------------------------------------------------------------------------
// Zip
// ---------------------------------------------------------------------------

/**
 * Один файл артефакта публикации: имя внутри архива/каталога и байты. Общий
 * тип экспортного домена — одна и та же сборка даёт и zip (HTTP-джоба), и
 * каталог файлов (CLI-пересборка, операция f7824d11).
 */
export interface PublicationFile {
  name: string;
  data: Buffer | string;
}

/**
 * Shared deterministic archive for `entries`: fixed entry date and sorted order,
 * so two runs over unchanged data yield byte-identical archives (ADR 06874c5d).
 * `archiver.on('warning')` is logged, never rejecting (same pitfall as `.etnx`).
 * Both the HTTP job (`writePublicationZip`) and the MCP artifact
 * ({@link buildPublicationZipBuffer}) build from here — one archive recipe.
 */
function createPublicationArchive(entries: readonly PublicationFile[]): archiver.Archiver {
  const archive = archiver('zip', { zlib: { level: 9 } });
  archive.on('warning', (err: Error) => {
    logger.warn({ err: err.message }, 'archiver warning — non-fatal, ignoring');
  });
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of sorted) {
    archive.append(entry.data, { name: entry.name, date: ZIP_ENTRY_DATE });
  }
  return archive;
}

/** Write entries into `outputPath` as a deterministic zip; resolves its size. */
export function writePublicationZip(
  outputPath: string,
  entries: readonly PublicationFile[],
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const fileStream = createWriteStream(outputPath);
    const archive = createPublicationArchive(entries);
    let settled = false;

    fileStream.on('close', () => {
      if (settled) return;
      settled = true;
      try {
        resolve(statSync(outputPath).size);
      } catch {
        resolve(0);
      }
    });
    fileStream.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    archive.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    });

    archive.pipe(fileStream);
    void archive.finalize();
  });
}

/**
 * Build the same deterministic zip in memory and return its bytes — the MCP
 * artifact path (карточка a610c091: `etn.publications.export`/`export_batch`
 * возвращают base64-zip, а не джобу во временном файле). Детерминизм тот же,
 * что у HTTP-джобы: общий `createPublicationArchive`.
 */
export function buildPublicationZipBuffer(entries: readonly PublicationFile[]): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const archive = createPublicationArchive(entries);
    const chunks: Buffer[] = [];
    let settled = false;
    archive.on('error', (err: Error) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
    archive.on('data', (chunk: Buffer) => chunks.push(chunk));
    archive.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    void archive.finalize();
  });
}

// ---------------------------------------------------------------------------
// Сборка артефакта публикации
// ---------------------------------------------------------------------------

/** Собранные файлы одной публикации: записи zip + отчётная запись. */
export interface PublicationArtifact {
  entries: PublicationFile[];
  entry: PublicationExportEntry;
}

/**
 * Build the zip entries of one publication under `prefix` ('' for a single
 * export/CLI catalog; `<slug>/` inside a batch). Never throws for asset
 * problems — they land in the report entry's `warnings`.
 *
 * Экспортируется как общий сборщик: HTTP-джоба одиночного экспорта и CLI
 * (`etn publications rebuild`, операция f7824d11) используют ровно его —
 * второй сборки публикации в каталог нет.
 */
export function buildPublicationArtifact(
  ndb: NetworkDb,
  document: PublicationExportDocument,
  format: PublicationExportFormat,
  withAssets: boolean,
  prefix: string,
  slug: string,
): PublicationArtifact {
  // Расширители создаются ОДИН раз: тот же набор текстов идёт и в сбор
  // ассетов (развёрнутые источники трансклюзий — ошибка 6ab79f3d), и в рендер.
  const expandBlock = createBodyExpander(ndb);
  const expandPlain = createPlainBodyExpander(ndb);
  const assets = collectAssets(ndb, collectAssetSources(document, expandPlain), withAssets);
  const warnings: PublicationExportIssue[] = [
    ...document.warnings.map(assemblyIssue),
    ...assets.warnings,
  ];
  const coverSrc = resolveCoverSource(ndb, document, assets, withAssets, warnings);

  const extension = format === 'md' ? 'md' : 'html';
  const mainName = `${prefix}${slug}.${extension}`;
  // Markdown-экспорт расширяет трансклюзии ЧИСТО (markers: false), HTML —
  // блочными обёртками (ошибка 3b3035cf).
  const rendered = renderDocument(document, format, coverSrc, expandBlock, expandPlain);
  const entries: PublicationFile[] = [
    { name: mainName, data: applyAssetReplacements(rendered, assets.replacements, format) },
  ];
  const fileNames: string[] = [mainName];
  for (const file of assets.files) {
    entries.push({
      name: `${prefix}${ASSETS_DIR}/${file.name}`,
      data: readFileSync(file.absPath),
    });
    fileNames.push(`${prefix}${ASSETS_DIR}/${file.name}`);
  }

  return {
    entries,
    entry: {
      publication_id: document.publication_id,
      title: document.title.title,
      slug,
      status: 'ok',
      warnings,
      files: fileNames,
    },
  };
}

/**
 * Resolve the title cover to a source string: an external URL stays as-is; a
 * server-available attachment is copied into `assets/` and referenced
 * relatively; a placeholder (or an unavailable/omitted cover) yields `null`.
 * Требование 745fdc48: обложка-вложение в Markdown уходит в assets.
 */
function resolveCoverSource(
  ndb: NetworkDb,
  document: PublicationExportDocument,
  assets: AssetCollection,
  withAssets: boolean,
  warnings: PublicationExportIssue[],
): string | null {
  const { cover } = document.title;
  if (cover.kind === 'url') return cover.ref;
  if (cover.kind !== 'attachment' || cover.ref === null) return null;
  if (!withAssets) return null;

  const attachment = getAttachment(ndb, cover.ref);
  if (attachment === null || attachment.kind !== 'file' || attachment.file_path === null) {
    warnings.push(coverAttachmentIssue('attachment_not_found'));
    return null;
  }
  const abs = attachment.file_path;
  const dir = attachmentsDir(ndb);
  const real = storedAttachmentPath(dir, abs, ndb.dataDir);
  if (real === null) {
    warnings.push(coverAttachmentIssue(unavailableReason(dir, abs, ndb.dataDir), path.basename(abs)));
    return null;
  }
  let name: string;
  try {
    name = assetNameFor(real);
  } catch {
    warnings.push(coverAttachmentIssue('read_failed', path.basename(real)));
    return null;
  }
  if (!assets.files.some((f) => f.name === name)) assets.files.push({ name, absPath: real });
  return `${ASSETS_DIR}/${name}`;
}

/** Flat pre-order list of export sections. */
function flattenExportSections(
  sections: readonly PublicationExportSection[],
): PublicationExportSection[] {
  const out: PublicationExportSection[] = [];
  const stack: PublicationExportSection[] = [...sections].reverse();
  while (stack.length > 0) {
    const section = stack.pop()!;
    out.push(section);
    for (let i = section.children.length - 1; i >= 0; i -= 1) stack.push(section.children[i]!);
  }
  return out;
}

/** Temp zip path for a job (TTL sweep removes it after download/TTL). */
function tempZipPath(jobId: string): string {
  return path.join(os.tmpdir(), `etn-pub-export-${jobId}.zip`);
}

/** Temp path of a single-file export (same TTL sweep as zip jobs). */
function tempExportPath(jobId: string, extension: string): string {
  return path.join(os.tmpdir(), `etn-pub-export-${jobId}.${extension}`);
}

/**
 * Start a single-publication export job (operation 1f161c74). By default the
 * result is a zip containing `<slug>.<md|html>` and, with assets, an
 * `assets/` directory; `archive: false` (Markdown only, задача 3335ed37)
 * yields a single `<slug>.md` with no attachments. The returned job exposes a
 * TTL download URL and a report with warnings.
 */
export async function startPublicationExportJob(
  ndb: NetworkDb,
  publicationId: string,
  opts: { format: PublicationExportFormat; with_assets?: boolean; archive?: boolean },
  userId: string,
  resolveUserName: (userId: string) => string | null,
  tokenContext?: AstTokenContext,
): Promise<ExportJob> {
  const pub = getPublication(ndb, publicationId);
  if (pub === null) {
    throw new EtnError('NOT_FOUND', `publication ${publicationId} not found`, {
      entity: 'publication',
      id: publicationId,
    });
  }
  // Два режима markdown (задача 3335ed37): `archive: false` — один читаемый
  // .md без вложений; вложения без архива невозможны, HTML — только архив.
  const archive = opts.archive !== false;
  if (!archive && opts.format !== 'md') {
    throw new EtnError(
      'VALIDATION_ERROR',
      'A single-file export is supported for Markdown only.',
      { field: 'format' },
    );
  }
  if (!archive && opts.with_assets === true) {
    throw new EtnError(
      'VALIDATION_ERROR',
      'with_assets is supported only for archive exports.',
      { field: 'with_assets' },
    );
  }
  const document = buildPublicationExportDocument(
    ndb,
    publicationId,
    userId,
    resolveUserName,
    tokenContext,
  );
  const slug = publicationSlug(pub.title);
  const artifact = buildPublicationArtifact(
    ndb,
    document,
    opts.format,
    archive && opts.with_assets !== false,
    '',
    slug,
  );

  const jobId = randomUUID();
  const report: PublicationExportReport = {
    publications: [artifact.entry],
    warnings: [],
  };
  if (!archive) {
    const main = artifact.entries[0]!;
    const filePath = tempExportPath(jobId, 'md');
    writeFileSync(filePath, main.data);
    return registerFinishedFileJob({
      filePath,
      contentType: 'text/markdown; charset=utf-8',
      filename: main.name,
      report,
    });
  }
  const filePath = tempZipPath(jobId);
  await writePublicationZip(filePath, artifact.entries);
  return registerFinishedFileJob({
    filePath,
    contentType: 'application/zip',
    filename: `${slug}.zip`,
    report,
  });
}

/**
 * Детерминированные slug'и публикаций по их id: одинаковые названия получают
 * суффикс `-<shortid>`, поэтому имена не зависят от порядка входного списка
 * (ADR 06874c5d). Публикации, которых нет в сети, в карты не попадают.
 */
export function resolvePublicationSlugs(
  ndb: NetworkDb,
  ids: readonly string[],
): { slugById: Map<string, string>; titleById: Map<string, string> } {
  const titleById = new Map<string, string>();
  for (const id of ids) {
    const pub = getPublication(ndb, id);
    if (pub !== null) titleById.set(id, pub.title);
  }
  const slugCount = new Map<string, number>();
  for (const id of ids) {
    const title = titleById.get(id);
    if (title === undefined) continue;
    const slug = publicationSlug(title);
    slugCount.set(slug, (slugCount.get(slug) ?? 0) + 1);
  }
  const slugById = new Map<string, string>();
  const usedDirs = new Set<string>();
  for (const id of ids) {
    const title = titleById.get(id);
    if (title === undefined) continue;
    const base = publicationSlug(title);
    let slug = (slugCount.get(base) ?? 0) > 1 ? `${base}-${shortId(id)}` : base;
    while (usedDirs.has(slug)) slug = `${slug}-${shortId(id)}`;
    usedDirs.add(slug);
    slugById.set(id, slug);
  }
  return { slugById, titleById };
}

/**
 * Отобрать id актуальных публикаций сети в детерминированном порядке
 * (title, затем id), не более {@link PUBLICATION_EXPORT_BATCH_MAX}. Общий
 * помощник пакетного экспорта (`active_only`) и CLI-пересборки (f7824d11):
 * `total` — полное число актуальных в сети, чтобы вызывающий сам сформулировал
 * предупреждение об усечении по своему предмету.
 */
export function selectActivePublicationIds(ndb: NetworkDb): { ids: string[]; total: number } {
  const listed = listPublications(ndb, { active: 'true', limit: PUBLICATION_EXPORT_BATCH_MAX });
  const ids = listed.items
    .slice()
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1))
    .map((p) => p.id);
  return { ids, total: listed.total };
}

/**
 * Собрать файлы пачки публикаций (`ids` или `active_only`) без упаковки:
 * `<slug>/…` на публикацию (коллизия → суффикс), отчёт со статусами и
 * предупреждениями. Падение одной публикации — запись `status='error'`, не
 * исключение ([[#074d7a97]]). Общий сборщик HTTP-джобы и CLI (f7824d11).
 */
export function buildPublicationBatchArtifact(
  ndb: NetworkDb,
  opts: {
    ids?: string[];
    active_only?: boolean;
    format: PublicationExportFormat;
    with_assets?: boolean;
  },
  userId: string,
  resolveUserName: (userId: string) => string | null,
  tokenContext?: AstTokenContext,
): { entries: PublicationFile[]; report: PublicationExportReport } {
  const warnings: PublicationExportIssue[] = [];
  let ids: string[];
  if (Array.isArray(opts.ids) && opts.ids.length > 0) {
    if (opts.ids.length > PUBLICATION_EXPORT_BATCH_MAX) {
      throw new EtnError(
        'VALIDATION_ERROR',
        `Batch export accepts at most ${PUBLICATION_EXPORT_BATCH_MAX} publications.`,
        { field: 'ids', limit: PUBLICATION_EXPORT_BATCH_MAX },
      );
    }
    ids = [...opts.ids];
  } else if (opts.active_only === true) {
    const selected = selectActivePublicationIds(ndb);
    ids = selected.ids;
    if (selected.total > PUBLICATION_EXPORT_BATCH_MAX) {
      warnings.push({
        code: 'batch_truncated',
        message: `Batch truncated to ${PUBLICATION_EXPORT_BATCH_MAX} publications (the network has ${selected.total} active ones).`,
        details: { limit: PUBLICATION_EXPORT_BATCH_MAX, total: selected.total },
      });
    }
  } else {
    throw new EtnError(
      'VALIDATION_ERROR',
      "Provide ids (a non-empty list) or active_only: true.",
      { field: 'ids' },
    );
  }

  // Детерминированные slug'и с суффиксом -<shortid> при коллизии (ADR 06874c5d).
  const { slugById, titleById } = resolvePublicationSlugs(ndb, ids);

  const entries: PublicationFile[] = [];
  const publications: PublicationExportEntry[] = [];
  for (const id of ids) {
    const slug = slugById.get(id);
    const title = titleById.get(id);
    if (slug === undefined || title === undefined) {
      publications.push({
        publication_id: id,
        title: '',
        slug: '',
        status: 'error',
        warnings: [],
        error: {
          code: 'publication_not_found',
          message: `Publication ${id} not found.`,
          details: { publication_id: id },
        },
      });
      continue;
    }
    try {
      const document = buildPublicationExportDocument(ndb, id, userId, resolveUserName, tokenContext);
      const artifact = buildPublicationArtifact(
        ndb,
        document,
        opts.format,
        opts.with_assets !== false,
        `${slug}/`,
        slug,
      );
      entries.push(...artifact.entries);
      publications.push(artifact.entry);
    } catch (err) {
      publications.push({
        publication_id: id,
        title,
        slug,
        status: 'error',
        warnings: [],
        error: {
          code: 'build_failed',
          message: err instanceof Error ? err.message : String(err),
          details: { publication_id: id },
        },
      });
    }
  }
  return { entries, report: { publications, warnings } };
}

/**
 * Start a batch export job (operation 074d7a97): `ids` or `active_only`.
 * Result is a zip with one `<slug>/` sub-directory per publication (collision →
 * `-<shortid>` suffix). A failing publication is reported with `status='error'`
 * and does not abort the whole archive.
 */
export async function startPublicationBatchExportJob(
  ndb: NetworkDb,
  opts: { ids?: string[]; active_only?: boolean; format: PublicationExportFormat; with_assets?: boolean },
  userId: string,
  resolveUserName: (userId: string) => string | null,
  tokenContext?: AstTokenContext,
): Promise<ExportJob> {
  const { entries, report } = buildPublicationBatchArtifact(
    ndb,
    opts,
    userId,
    resolveUserName,
    tokenContext,
  );
  const jobId = randomUUID();
  const filePath = tempZipPath(jobId);
  await writePublicationZip(filePath, entries);
  return registerFinishedFileJob({
    filePath,
    contentType: 'application/zip',
    filename: 'publications-export.zip',
    report,
  });
}
