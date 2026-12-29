/**
 * Чтение снимка метаданных истории таймлапса: кэш, ETag и тяжёлое чтение
 * (0.18.1, задача 3ebe4827; контракт `31f2bcdc`, требование `00ef739e`).
 *
 * Один вход для REST-маршрута `GET /networks/:networkId/timelapse-history`:
 *
 *   1. Ключ кэша — (сеть, слой, соединение), поколение данных — счётчик сети
 *      плюс `PRAGMA data_version` соединения (`viewResultCacheGeneration`).
 *   2. ETag — хэш ключа и поколения; изменилась любая запись сети, слой или
 *      соединение — ETag другой.
 *   3. `If-None-Match` совпал с ETag → 304: ни кэш, ни БД, ни reader-пул не
 *      трогаются (требование «повторный запрос без изменений сети базу не
 *      читает»).
 *   4. Иначе — попадание в кэш `view-result-cache` (снимок лежит готовой
 *      JSON-строкой) либо сборка через фасад тяжёлых чтений (`reader-пул` или
 *      синхронный фолбэк) и запись в кэш.
 *
 * Поколение фиксируется ДО выборки и используется и для ETag, и для записи в
 * кэш: если запись сети случилась посреди чтения, следующее поколение не
 * совпадёт с сохранённым — кэш не отдаст недосчитанный снимок как актуальный.
 */

import { createHash } from 'node:crypto';

import type { NetworkDb } from '../db/network-db.js';
import { matchesEtag } from '../http/etag.js';
import { timelapseHistoryJsonAsync } from './heavy-read.js';
import {
  buildTimelapseHistoryCacheKey,
  lookupTimelapseHistory,
  storeTimelapseHistory,
  viewResultCacheGeneration,
} from './view-result-cache.js';

/** Итог чтения: ETag и JSON снимка (`json: null` — отдавать 304). */
export interface TimelapseHistoryReadResult {
  /** Сильный ETag снимка в кавычках — заголовок `ETag` ответа. */
  etag: string;
  /** JSON полезной нагрузки `data`; `null` — условный запрос совпал (304). */
  json: string | null;
}

/** ETag снимка, построенный из ключа кэша и поколения данных. */
export function timelapseHistoryEtag(cacheKey: string, generation: string): string {
  return `"${createHash('sha256').update(`${cacheKey}:${generation}`).digest('hex')}"`;
}

/**
 * Взять снимок метаданных истории таймлапса в контексте слоя соединения.
 *
 * @param ndb          соединение сети в слое сессии запроса.
 * @param ifNoneMatch  заголовок `If-None-Match` запроса (если есть).
 */
export async function readTimelapseHistory(
  ndb: NetworkDb,
  ifNoneMatch?: string,
): Promise<TimelapseHistoryReadResult> {
  const cacheKey = buildTimelapseHistoryCacheKey({
    networkId: ndb.networkId,
    layerId: ndb.layerId,
    instanceId: ndb.instanceId,
  });
  const generation = viewResultCacheGeneration(ndb);
  const etag = timelapseHistoryEtag(cacheKey, generation);
  // Условный запрос: совпавший ETag — 304 без чтения кэша и БД.
  if (matchesEtag(ifNoneMatch, etag)) {
    return { etag, json: null };
  }
  const cached = lookupTimelapseHistory(cacheKey, generation);
  if (cached !== null) {
    return { etag, json: cached };
  }
  const json = await timelapseHistoryJsonAsync(ndb);
  storeTimelapseHistory(cacheKey, generation, json);
  return { etag, json };
}
