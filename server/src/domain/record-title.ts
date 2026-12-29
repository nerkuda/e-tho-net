/**
 * Производный заголовок дневниковой записи на сервере (0.18.1, волна 19,
 * задача bf964f1d; требование `b7227b2b` «Полоса дневниковых записей
 * таймлапса»).
 *
 * Повтор общего правила клиента (`client/src/renderer/lib/record-title.ts`,
 * задача 8e4a965f): заголовок записи — поле `title`; когда оно пусто, берётся
 * первая непустая строка тела со снятием ведущих markdown-маркеров и
 * разэкранированием HTML-сущностей, снятием чужого хвостового «…» и обрезкой
 * по максимальной длине с многоточием. Сервер считает `displayTitle` для
 * выдачи дневниковых подписей таймлапса (усечение до 100 символов —
 * `TIMELAPSE_DIARY_TITLE_MAX` из `@etn/shared`), чтобы клиенту не требовалось
 * тянуть тела записей.
 *
 * Модуль чистый, без БД и сети.
 */

/** Ведущие markdown-маркеры строки: `#`, `-`/`*`/`+`, номера списков, `>`. */
const LEADING_MD_MARKER_RE = /^(#{1,6}\s+|[-*+]\s+|\d+[.)]\s+|>\s*)/;

/** Разэкранирование HTML-сущностей серверной выжимки `snippet`. */
const HTML_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&#39;': "'",
  '&#x27;': "'",
};

function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|#x27);/g, (m) => HTML_ENTITIES[m] ?? m);
}

/**
 * Первая непустая строка текста записи со снятием ведущих markdown-маркеров и
 * разэкранированием HTML-сущностей (без обрезки). `''` — тело пустое.
 */
export function recordTitleFromBody(bodyText: string): string {
  for (const raw of bodyText.split(/\r?\n/)) {
    let text = decodeHtmlEntities(raw.replace(/<[^>]*>/g, '')).trim();
    if (text === '') continue;
    // Снимаем маркеры повторно: «> - пункт» даёт вложенную разметку.
    for (let guard = 0; guard < 8; guard += 1) {
      const next = text.replace(LEADING_MD_MARKER_RE, '').trim();
      if (next === text) break;
      text = next;
    }
    if (text !== '') return text;
  }
  return '';
}

/**
 * Отображаемый заголовок записи: поле `title`, а при его отсутствии — первая
 * непустая строка тела со снятием разметки, снятием чужого хвостового «…» и
 * обрезкой по `maxLength` с многоточием. `''` — ни заголовка, ни тела.
 */
export function recordDisplayTitle(
  title: string | null | undefined,
  bodyText: string,
  maxLength: number,
): string {
  const own = (title ?? '').trim();
  if (own !== '') return own;
  const line = recordTitleFromBody(bodyText).replace(/…+$/, '').trimEnd();
  return line.length > maxLength ? `${line.slice(0, maxLength)}…` : line;
}
