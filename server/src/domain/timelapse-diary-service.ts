/**
 * Дневниковые подписи таймлапса (0.18.1, волна 19, задача bf964f1d;
 * требование `b7227b2b` «Полоса дневниковых записей таймлапса`).
 *
 * Домен собирает лёгкую коллекцию подписей хронологических записей сети в
 * контексте слоя соединения (`comments_v`, `comment_targets_v`, `thoughts_v`,
 * `links_v`):
 *
 *   * по каждой хронологической записи, у которой есть хотя бы одна живая цель
 *     в слое (мысль или связь — тот же круг, что у строк `TimelapseHistory.diary`):
 *     `id`, `displayTitle` (по общему правилу заголовка записи, усечение до
 *     `TIMELAPSE_DIARY_TITLE_MAX`), `title`, `valid_from`, `valid_to`, `use_time`;
 *   * тел записей (`body_md`) в выдаче нет — только производный заголовок.
 *
 * Клиент индексирует выдачу по `id` и соединяет со снимком истории таймлапса
 * (там — периоды и цели записей). Порядок строк — по `id` (детерминированный
 * ответ и стабильный ETag); SQL-сортировка по первичному ключу `comments`.
 */

import { TIMELAPSE_DIARY_TITLE_MAX, type TimelapseDiaryLabel } from '@etn/shared';

import type { NetworkDb } from '../db/network-db.js';
import { recordDisplayTitle } from './record-title.js';

/** Сырая строка выборки хронологической записи. */
interface DiaryLabelRow {
  id: string;
  title: string | null;
  body_md: string;
  valid_from: string;
  valid_to: string | null;
  use_time: number;
}

/**
 * Хронологические записи видимой сети слоя, у которых есть живая цель-мысль
 * или цель-связь (тот же круг, что у `DIARY_HISTORY_SQL` снимка истории).
 * `valid_to` хронологической записи не NULL (миграция 046), COALESCE —
 * страховка для строк, вставленных в обход домена.
 */
const DIARY_LABELS_SQL = `
  SELECT c.id AS id,
         c.title AS title,
         c.body_md AS body_md,
         c.valid_from AS valid_from,
         COALESCE(c.valid_to, c.valid_from) AS valid_to,
         c.use_time AS use_time
  FROM comments_v c
  WHERE c.kind = 'chronological'
    AND (
      EXISTS (
        SELECT 1 FROM comment_targets_v t
        JOIN thoughts_v th ON th.id = t.owner_id
        WHERE t.comment_id = c.id AND t.owner_type = 'thought'
      )
      OR EXISTS (
        SELECT 1 FROM comment_targets_v t
        JOIN links_v l ON l.id = t.owner_id
        WHERE t.comment_id = c.id AND t.owner_type = 'link'
      )
    )
  ORDER BY c.id`;

/**
 * Собрать дневниковые подписи таймлапса в контексте слоя соединения.
 * Только чтение; тела записей не отдаются — только производный заголовок.
 */
export function buildTimelapseDiaryLabels(ndb: NetworkDb): TimelapseDiaryLabel[] {
  const rows = ndb.prepare(DIARY_LABELS_SQL).all() as DiaryLabelRow[];
  return rows.map((row): TimelapseDiaryLabel => ({
    id: row.id,
    displayTitle: recordDisplayTitle(row.title, row.body_md, TIMELAPSE_DIARY_TITLE_MAX),
    title: row.title,
    valid_from: row.valid_from,
    valid_to: row.valid_to ?? row.valid_from,
    use_time: row.use_time === 1,
  }));
}

/** Сериализовать подписи в JSON (массив `TimelapseDiaryLabel[]`). */
export function serializeTimelapseDiaryLabels(labels: TimelapseDiaryLabel[]): string {
  return JSON.stringify(labels);
}

/**
 * Подписи сразу в виде JSON-строки: её отдают и reader-воркер (сериализация в
 * рабочем потоке, не в главном), и синхронный фолбэк фасада.
 */
export function buildTimelapseDiaryJson(ndb: NetworkDb): string {
  return serializeTimelapseDiaryLabels(buildTimelapseDiaryLabels(ndb));
}
