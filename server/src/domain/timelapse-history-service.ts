/**
 * Снимок метаданных истории таймлапса (0.18.1, задача 3ebe4827; контракт
 * `31f2bcdc`, ADR `b1a6fe13`, требования `137a72d1`, `00ef739e`, `6fa5641a`).
 *
 * Домен собирает сырые метаданные истории одной сети в контексте слоя
 * соединения (`thoughts_v`, `links_v`, `comments_v`, `comment_targets_v`):
 *
 *   * `thoughts` — все живые мысли слоя: даты появления, правки содержимого и
 *     смены актуальности, флаги `active`/`marked_for_deletion`;
 *   * `links` — все видимые связи слоя (включая неактуальные и помеченные в
 *     корзину): дата появления, смена актуальности, флаги и визуальные
 *     свойства связи (`type_id`, переопределения `color`/`style`/`width` —
 *     ревизия 24.12.2026, ошибка `24bd993c`: линии таймлапса рисуются ими
 *     так же, как рёбра карты);
 *   * `diary` — цели хронологических записей: по строке на пару (запись,
 *     видимая цель); legacy-цели на связях (`comment_targets.owner_type =
 *     'link'`) включаются со своим `owner_id` — идентификатором связи.
 *
 * Проекцию истории (даты появления «по записи», вступление актуальности в
 * силу со следующей границы периода, давность по `content_changed_at`) делает
 * клиент: сервер отдаёт только метаданные, без текстов и без проекции.
 *
 * Все времена — UTC-миллисекунды, полученные из хранимых полных ISO-инстансов
 * (`unixepoch(..., 'subsec') * 1000` — SQLite 3.46 умеет доли секунды).
 * Пустые поля истории (`''` у строк, вставленных в обход write-path) и
 * незаполненный `valid_to` трактуются как `created_at`/`valid_from` — тот же
 * инвариант, что держат миграции 046 и 060.
 *
 * Порядок строк в массивах контрактом не нормирован (клиент индексирует их по
 * идентификаторам); SQL не сортирует — экономит проход по 300k связей.
 * Чтение идёт тремя выборками одного соединения; неизменность снимка между
 * запросами обеспечивает поколение кэша (см. `timelapse-history-read.ts`), а
 * не блокировка транзакции.
 */

import type {
  TimelapseDiaryRow,
  TimelapseHistory,
  TimelapseLinkRow,
  TimelapseThoughtRow,
} from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';

/** Сырая строка выборки мыслей. */
interface ThoughtHistoryRow {
  id: string;
  created_at_ms: number;
  content_changed_at_ms: number;
  actuality_changed_at_ms: number;
  active: number;
  marked_for_deletion: number;
}

/** Сырая строка выборки связей. */
interface LinkHistoryRow {
  id: string;
  source_id: string;
  target_id: string;
  created_at_ms: number;
  actuality_changed_at_ms: number;
  active: number;
  marked_for_deletion: number;
  type_id: string | null;
  color: string | null;
  style: string | null;
  width: number | null;
}

/** Сырая строка выборки целей дневниковых записей. */
interface DiaryHistoryRow {
  id: string;
  owner_id: string;
  valid_from_ms: number;
  valid_to_ms: number;
}

/**
 * Даты истории мысли: `created_at`, `content_changed_at`, `actuality_changed_at`
 * в UTC-миллисекундах. Пустые поля истории падают на `created_at` (миграция 060
 * бэкфиллит их тем же значением для существующих строк).
 */
const THOUGHTS_HISTORY_SQL = `
  SELECT id,
         CAST(ROUND(unixepoch(created_at, 'subsec') * 1000) AS INTEGER) AS created_at_ms,
         CAST(ROUND(unixepoch(COALESCE(NULLIF(content_changed_at, ''), created_at), 'subsec') * 1000) AS INTEGER) AS content_changed_at_ms,
         CAST(ROUND(unixepoch(COALESCE(NULLIF(actuality_changed_at, ''), created_at), 'subsec') * 1000) AS INTEGER) AS actuality_changed_at_ms,
         active,
         marked_for_deletion
  FROM thoughts_v`;

/**
 * Даты истории связи (`created_at`, `actuality_changed_at`, UTC-мс) и её
 * визуальные свойства (ревизия 24.12.2026, ошибка `24bd993c`): `type_id`,
 * переопределения `color`/`style`/`width` (NULL — наследовать от типа).
 */
const LINKS_HISTORY_SQL = `
  SELECT id,
         source_id,
         target_id,
         CAST(ROUND(unixepoch(created_at, 'subsec') * 1000) AS INTEGER) AS created_at_ms,
         CAST(ROUND(unixepoch(COALESCE(NULLIF(actuality_changed_at, ''), created_at), 'subsec') * 1000) AS INTEGER) AS actuality_changed_at_ms,
         active,
         marked_for_deletion,
         type_id,
         color,
         style,
         width
  FROM links_v`;

/**
 * Цели хронологических записей видимой сети слоя: только цель, живая в этом
 * слое (`thoughts_v`/`links_v`), иначе запись ссылалась бы на скрытую сущность.
 * `valid_to` хронологической записи не NULL (миграция 046), COALESCE — страховка
 * для строк, вставленных в обход домена.
 */
const DIARY_HISTORY_SQL = `
  SELECT c.id AS id,
         t.owner_id AS owner_id,
         CAST(ROUND(unixepoch(c.valid_from, 'subsec') * 1000) AS INTEGER) AS valid_from_ms,
         CAST(ROUND(unixepoch(COALESCE(c.valid_to, c.valid_from), 'subsec') * 1000) AS INTEGER) AS valid_to_ms
  FROM comments_v c
  JOIN comment_targets_v t ON t.comment_id = c.id
  WHERE c.kind = 'chronological'
    AND (
      (t.owner_type = 'thought' AND EXISTS (SELECT 1 FROM thoughts_v th WHERE th.id = t.owner_id))
      OR (t.owner_type = 'link' AND EXISTS (SELECT 1 FROM links_v l WHERE l.id = t.owner_id))
    )`;

/** Допустимое значение переопределения стиля линии связи. */
function normalizeLinkStyle(value: string | null): TimelapseLinkRow[9] {
  return value === 'solid' || value === 'dashed' || value === 'dotted' ? value : null;
}

/**
 * Собрать снимок метаданных истории таймлапса в контексте слоя соединения.
 * Только чтение; тексты мыслей, связей и записей не читаются.
 */
export function buildTimelapseHistory(ndb: NetworkDb): TimelapseHistory {
  const thoughtRows = ndb.prepare(THOUGHTS_HISTORY_SQL).all() as ThoughtHistoryRow[];
  const linkRows = ndb.prepare(LINKS_HISTORY_SQL).all() as LinkHistoryRow[];
  const diaryRows = ndb.prepare(DIARY_HISTORY_SQL).all() as DiaryHistoryRow[];

  const thoughts = thoughtRows.map((row): TimelapseThoughtRow => [
    row.id,
    row.created_at_ms,
    row.content_changed_at_ms,
    row.actuality_changed_at_ms,
    row.active === 1,
    row.marked_for_deletion === 1,
  ]);
  const links = linkRows.map((row): TimelapseLinkRow => [
    row.id,
    row.source_id,
    row.target_id,
    row.created_at_ms,
    row.actuality_changed_at_ms,
    row.active === 1,
    row.marked_for_deletion === 1,
    row.type_id ?? null,
    row.color ?? null,
    normalizeLinkStyle(row.style),
    typeof row.width === 'number' && Number.isFinite(row.width) ? row.width : null,
  ]);
  const diary = diaryRows.map((row): TimelapseDiaryRow => [
    row.id,
    row.owner_id,
    row.valid_from_ms,
    row.valid_to_ms,
  ]);
  return { thoughts, links, diary };
}

/** Сериализовать снимок в JSON (`data` ответа без конверта). */
export function serializeTimelapseHistory(history: TimelapseHistory): string {
  return JSON.stringify(history);
}

/**
 * Снимок сразу в виде JSON-строки: её отдают и reader-воркер (сериализация в
 * рабочем потоке, не в главном), и синхронный фолбэк фасада.
 */
export function buildTimelapseHistoryJson(ndb: NetworkDb): string {
  return serializeTimelapseHistory(buildTimelapseHistory(ndb));
}
