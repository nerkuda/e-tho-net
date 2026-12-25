/**
 * DTO сохранённых отборов таймлапса (задача 9a50e758, волна 7 приёмки;
 * решение 17 техпроекта aa432b2b).
 *
 * Личный именованный отбор мыслей таймлапса хранится в общей таблице
 * `saved_filters` под видом `timelapse` — по образцу «Структур», «Хроники» и
 * «Событий». Определение — AST профиля `thoughts` без сортировки: отбор
 * таймлапса пересекает историю сети на клиенте по серверному id-набору
 * (`etn.structures.queryIds`), а порядок строк истории задаёт время.
 */

import type { FilterAst } from './filter-ast.js';

/** A named saved filter of the «Таймлапс» view (L3, per-user). */
export interface TimelapseSavedFilter {
  id: string;
  /** Всегда `'timelapse'` — вид отбора таймлапса. */
  view: 'timelapse';
  name: string;
  /** AST профиля `thoughts` (`{ version, filter }`); сортировки нет. */
  definition: FilterAst;
  /** ISO-8601 UTC. */
  created_at: string;
  /** ISO-8601 UTC. */
  updated_at: string;
}
