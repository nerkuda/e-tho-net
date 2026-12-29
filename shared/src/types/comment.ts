/**
 * Comment entity (permanent / chronological).
 *
 * Field names mirror docs/02-data-model.md §3.8 and the REST contract in
 * docs/03-server-api.md §10.
 */

import type { CommentKind, CommentOwnerType } from '../enums.js';
import type { PermanentCommentPreview } from './thought.js';

/**
 * One attachment of a chronological comment to a thought or a link
 * (02-data-model.md §3.8, L20). `comments.owner_type/owner_id` keep the
 * primary (first) attachment; `comment_targets` is the full m2m set —
 * a chronological comment is visible in the list of every attached owner.
 * Permanent comments always have exactly one target.
 */
export interface CommentTarget {
  owner_type: CommentOwnerType;
  owner_id: string;
}

/**
 * Владелец комментария в данных: у публикаций (0.11.1) тоже есть комментарий,
 * хотя публичная пара типов `CommentOwnerType` покрывает только мысль и связь.
 * Читающие проекции (задачи, «связи дня») отдают владельца как есть, чтобы
 * клиент мог открыть карточку источника.
 */
export type CommentOwnerKind = CommentOwnerType | 'publication';

/** A permanent or chronological comment on a thought/link (02-data-model.md §3.8). */
export interface Comment {
  id: string;
  owner_type: CommentOwnerType;
  owner_id: string;
  /** All attachments (m2m, L20); includes the primary `owner_type/owner_id`. */
  targets: CommentTarget[];
  kind: CommentKind;
  /** Title for chronological comments; `null` for permanent. */
  title: string | null;
  /** Markdown source. */
  body_md: string;
  /** Pre-rendered HTML cached by the server. */
  body_html: string;
  /**
   * Полный UTC-инстанс ISO-8601 с миллисекундами (0.10.1, ADR времени);
   * у постоянного комментария равен `created_at`.
   */
  valid_from: string;
  /**
   * Полный UTC-инстанс ISO-8601 с миллисекундами. У хронологической записи
   * всегда заполнен (незаданный равен `valid_from`), у постоянной — `null`.
   */
  valid_to: string | null;
  /**
   * Флаг «учитывать время» (0.10.1, требование 91ba5b3f): хранение и
   * синхронизация в клиенте; на формат `valid_from`/`valid_to` не влияет.
   * Помечено `?` тем же приёмом, что `created_at_ms`: сервер всегда
   * возвращает поле, а клиентские фикстуры до этапа интеграции (T5/T6)
   * могут не задавать его.
   */
  use_time?: boolean;
  version: number;
  created_at: string;
  updated_at: string;
  created_by: string;
  updated_by: string;
  /**
   * Unix-миллисекунды момента `created_at` (02-data-model.md §3.8,
   * требование e6d4165e). Сортировка по ним дешевле парсинга ISO.
   * Сервер всегда возвращает; помечено `?` чтобы клиентские фикстуры и
   * устаревший код могли собирать объект без него до этапа 3.
   */
  created_at_ms?: number;
  /** Unix-миллисекунды `updated_at`. */
  updated_at_ms?: number;
}

/** Input accepted by `POST …/{id}/comments` (03-server-api.md §10).
 *  `valid_from`/`valid_to` are ignored for `kind = 'permanent'`.
 *
 *  `body_md` — необязателен для хронологической записи (требование 26f0aa52):
 *  её содержание может держаться на непустом `title` или привязке вне HOME.
 *  Для `kind = 'permanent'` домен по-прежнему требует непустой `body_md`. */
export interface CommentInput {
  kind: CommentKind;
  title?: string | null;
  body_md?: string;
  valid_from?: string;
  valid_to?: string | null;
  /** Флаг «учитывать время»; по умолчанию выключен (0.10.1). */
  use_time?: boolean;
  /**
   * Дата правки истории (0.18.1, задача a9928f79): у новой хронологической
   * записи задаёт valid_from; у постоянного комментария датирует
   * content_changed_at владельца.
   */
  edit_date?: string;
}

/** Input accepted by `PATCH /comments/{id}` (03-server-api.md §10). */
export interface CommentUpdateInput {
  title?: string | null;
  body_md?: string;
  valid_from?: string;
  valid_to?: string | null;
  use_time?: boolean;
  /** Дата правки истории из таймлапса (0.18.1, задача a9928f79). */
  edit_date?: string;
}

/**
 * Input accepted by `POST /networks/{nid}/comments` (03-server-api.md §10, L20):
 * a chronological comment attached to one or more owners at once.
 * `targets` must contain 1..N entries; duplicates are collapsed.
 */
export interface CommentInputWithTargets extends CommentInput {
  targets: CommentTarget[];
}

/** Превью одной хронологической записи (task N5): тело не длиннее
 * {@link COMMENT_PREVIEW_CHARS} символов с метаданными обрезки. */
export interface ChronoEntryPreview {
  id: string;
  /** Заголовок записи (02-data-model.md §3.8). */
  title: string | null;
  valid_from: string;
  valid_to: string | null;
  created_by: string;
  created_at: string;
  /** Первые {@link COMMENT_PREVIEW_CHARS} символов markdown-текста. */
  body_md: string;
  /** Сколько символов возвращено в `body_md`. */
  chars_returned: number;
  /** Полная длина тела записи. */
  chars_total: number;
  /** True, когда текст обрезан (`chars_total > chars_returned`). */
  truncated: boolean;
}

/** Превью хронологии (task N5): последние {@link CHRONO_PREVIEW_MAX_ENTRIES}
 * записей (по `valid_from` DESC) + метаданные полноты списка. */
export interface ChronologicalPreview {
  entries: ChronoEntryPreview[];
  /** Всего хронологических записей у владельца. */
  total: number;
  /** Сколько записей возвращено в `entries`. */
  returned: number;
  /** True, когда `returned < total` (список обрезан). */
  truncated: boolean;
}

/** Превью комментариев владельца (task N5, MCP `etn.thoughts.subgraph`
 * `include_comments`): постоянный — как в {@link ThoughtMeta.permanent},
 * хронология — последние записи с обрезкой тел. */
export interface CommentsPreview {
  /** Постоянный комментарий с обрезкой; `null`, когда его нет. */
  permanent: PermanentCommentPreview | null;
  chronological: ChronologicalPreview;
}
