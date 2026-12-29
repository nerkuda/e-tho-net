/**
 * Чтение дневниковых подписей таймлапса: кэш, ETag и тяжёлое чтение (0.18.1,
 * волна 19, задача bf964f1d; требование `b7227b2b` «Полоса дневниковых
 * записей таймлапса»).
 *
 * Один вход для REST-маршрута `GET /networks/:networkId/timelapse-diary` —
 * по образцу чтения снимка истории (`timelapse-history-read.ts`):
 *
 *   1. Ключ кэша — (сеть, слой, соединение), поколение данных — счётчик сети
 *      плюс `PRAGMA data_version` соединения (`viewResultCacheGeneration`).
 *   2. ETag — хэш ключа и поколения; изменилась любая запись сети, слой или
 *      соединение — ETag другой.
 *   3. `If-None-Match` совпал с ETag → 304: ни кэш, ни БД, ни reader-пул не
 *      трогаются.
 *   4. Иначе — попадание в кэш `view-result-cache` (готовая JSON-строка) либо
 *      сборка через фасад тяжёлых чтений (`reader-пул` или синхронный фолбэк)
 *      и запись в кэш.
 */

import { createHash } from 'node:crypto';

import type { NetworkDb } from '../db/network-db.js';
import { matchesEtag } from '../http/etag.js';
import { timelapseDiaryJsonAsync } from './heavy-read.js';
import {
  buildTimelapseDiaryCacheKey,
  lookupTimelapseDiary,
  storeTimelapseDiary,
  viewResultCacheGeneration,
} from './view-result-cache.js';

/** Итог чтения: ETag и JSON подписей (`json: null` — отдавать 304). */
export interface TimelapseDiaryReadResult {
  /** Сильный ETag в кавычках — заголовок `ETag` ответа. */
  etag: string;
  /** JSON массива `TimelapseDiaryLabel[]`; `null` — условный запрос совпал (304). */
  json: string | null;
}

/** ETag дневниковых подписей, построенный из ключа кэша и поколения данных. */
export function timelapseDiaryEtag(cacheKey: string, generation: string): string {
  return `"${createHash('sha256').update(`${cacheKey}:${generation}`).digest('hex')}"`;
}

/**
 * Взять дневниковые подписи таймлапса в контексте слоя соединения.
 *
 * @param ndb          соединение сети в слое сессии запроса.
 * @param ifNoneMatch  заголовок `If-None-Match` запроса (если есть).
 */
export async function readTimelapseDiary(
  ndb: NetworkDb,
  ifNoneMatch?: string,
): Promise<TimelapseDiaryReadResult> {
  const cacheKey = buildTimelapseDiaryCacheKey({
    networkId: ndb.networkId,
    layerId: ndb.layerId,
    instanceId: ndb.instanceId,
  });
  const generation = viewResultCacheGeneration(ndb);
  const etag = timelapseDiaryEtag(cacheKey, generation);
  if (matchesEtag(ifNoneMatch, etag)) {
    return { etag, json: null };
  }
  const cached = lookupTimelapseDiary(cacheKey, generation);
  if (cached !== null) {
    return { etag, json: cached };
  }
  const json = await timelapseDiaryJsonAsync(ndb);
  storeTimelapseDiary(cacheKey, generation, json);
  return { etag, json };
}
