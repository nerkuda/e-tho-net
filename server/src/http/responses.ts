/**
 * Success-response helpers wrapping the canonical `{ data, meta }` envelope
 * (03-server-api.md §2). Kept separate from {@link errors.ts} so handlers read
 * symmetrically: `sendSuccess(...)` / `sendEtnError(...)`.
 */

import type { FastifyReply } from 'fastify';

import type { ApiList, ApiSuccess, SuccessMeta } from '@etn/shared';

/**
 * Send a single-item success response `{ data }` (optional `meta`).
 *
 * @param status - HTTP status (default 200).
 */
export function sendSuccess<T>(
  reply: FastifyReply,
  data: T,
  meta?: SuccessMeta,
  status: number = 200,
): void {
  const body: ApiSuccess<T> = { data };
  if (meta !== undefined) {
    body.meta = meta;
  }
  reply.code(status).send(body);
}

/**
 * Send a list response `{ data: [...], meta: { total, offset, limit } }`.
 *
 * `total` — `null`, когда вызывающий не запросил COUNT явным флагом
 * (требование 5adebf61): тогда наличие хвоста несёт `meta.has_more`
 * (передаётся через `metaExtra`), а продолжение страницы — `meta.next_cursor`.
 *
 * @param metaExtra - Extra fields merged into `meta` (e.g. the structures
 *   query attaches `directions`, `has_more` and `next_cursor` to its page,
 *   03-server-api.md §6.10).
 */
export function sendList<T>(
  reply: FastifyReply,
  data: T[],
  total: number | null,
  offset: number,
  limit: number,
  metaExtra?: Record<string, unknown>,
): void {
  const body: ApiList<T> = { data, meta: { total, offset, limit } };
  if (metaExtra !== undefined) Object.assign(body.meta, metaExtra);
  reply.code(200).send(body);
}

/** Send a 201 with a Location-style body. Convenience over {@link sendSuccess}. */
export function sendCreated<T>(reply: FastifyReply, data: T, meta?: SuccessMeta): void {
  sendSuccess(reply, data, meta, 201);
}

/**
 * Send a single-item success response whose `data` is ALREADY a JSON string —
 * the same `{ data, meta }` envelope, without re-serialising the payload.
 *
 * Нужен для крупных снимков (таймлапс-история, операция 31f2bcdc): снимок
 * сериализуется один раз (в reader-воркере или в синхронном фолбэке) и
 * кладётся в кэш готовой строкой; здесь строка вставляется в конверт как есть.
 * `dataJson` обязан быть валидным JSON-значением (это гарантирует вызывающий
 * домен); конверт побайтово совпадает с тем, что отдал бы `sendSuccess`.
 */
export function sendSuccessJson(
  reply: FastifyReply,
  dataJson: string,
  meta?: SuccessMeta,
  status: number = 200,
): void {
  const body =
    meta === undefined
      ? `{"data":${dataJson}}`
      : `{"data":${dataJson},"meta":${JSON.stringify(meta)}}`;
  reply.code(status).header('content-type', 'application/json; charset=utf-8').send(body);
}
