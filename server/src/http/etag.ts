/**
 * Условные запросы по ETag (`If-None-Match` → `304 Not Modified`).
 *
 * Общий разбор заголовка для ресурсов, отдающих ETag: байты фоновой картинки
 * (`routes/user-files.ts`, операция 31ef478a) и снимок метаданных истории
 * таймлапса (`routes/timelapse-history.ts`, операция 31f2bcdc). Заголовок —
 * список тегов через запятую; `*` совпадает с любым, `W/` — слабый тег того же
 * содержимого (RFC 9110 §13.1.2: слабое сравнение для `If-None-Match`).
 */

/** `If-None-Match` совпал с ETag ресурса (в т. ч. `*` или слабый тег `W/`)? */
export function matchesEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  if (ifNoneMatch === undefined) return false;
  return ifNoneMatch
    .split(',')
    .map((part) => part.trim())
    .some((part) => part === '*' || part === etag || part === `W/${etag}`);
}
