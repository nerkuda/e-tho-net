/**
 * Структура сети (type_roles.table_of_contents) — доменные чтения для
 * `etn.networks.structure` (ADR 8c93f03a, веха 7 версии 0.8.2).
 *
 * 0.17.2 (задача 31d66cd6, требование cca482ba): ответ `etn.networks.structure`
 * переработан под вход агента в сеть. Строка раздела — `{ id, title,
 * purpose, children_count }`: превью постоянного комментария (600 знаков),
 * значения свойств, справочник `thought_types` и `node_section_type` сняты —
 * они давали 54 КБ и обрезались клиентом. Полнота раздела — `etn.thoughts.get`,
 * справочник типов — `etn.types.list`.
 *
 * Здесь же живёт поиск HOME-мысли по системному признаку `is_root = 1`
 * (требование 7de2f3e0) — `getHomeThoughtId`/`getHomeThought`. Модуль
 * намеренно не зависит от `comment-service.ts` (комментарий HOME читает
 * фасад): `comment-service` переиспользует `getHomeThoughtId` для fallback
 * «комментарий переехал на HOME», и обратная зависимость замкнула бы цикл.
 */

import type { NetworkDb } from '../db/network-db.js';

/** Строка раздела оглавления в ответе `etn.networks.structure`. */
export interface TocSectionRow {
  id: string;
  title: string;
  /** Первое предложение постоянного комментария раздела (≤ 200 знаков) или `null`. */
  purpose: string | null;
  /** Живые исходящие рёбра (`links_v`, `active = 1`, `marked_for_deletion = 0`). */
  children_count: number;
}

/** HOME-мысль сети в ответе `etn.networks.structure`. */
export interface HomeThoughtRow {
  id: string;
  title: string;
}

/**
 * Id защищённой HOME-мысли сети (`is_root = 1`), или `null`, когда её нет.
 * HOME ищется системным признаком, а не обходом дерева и не по названию
 * (требование 7de2f3e0) — название пользователь может изменить.
 *
 * `ORDER BY id` (задача 31d66cd6): в норме `is_root = 1` ровно у одной мысли
 * (инвариант приложения), но при аномалии двух корней без сортировки ответ
 * недетерминирован. Сортировка закрепляет результат и делает аномалию
 * воспроизводимой в тесте.
 */
export function getHomeThoughtId(ndb: NetworkDb): string | null {
  const row = ndb
    .prepare('SELECT id FROM thoughts_v WHERE is_root = 1 ORDER BY id ASC LIMIT 1')
    .get() as { id: string } | undefined;
  return row?.id ?? null;
}

/**
 * HOME-мысль сети (`is_root = 1`) или `null`. Название читается из того же
 * слоя, что и id (`thoughts_v`); признак `is_root` слой не переопределяет.
 */
export function getHomeThought(ndb: NetworkDb): HomeThoughtRow | null {
  const id = getHomeThoughtId(ndb);
  if (id === null) return null;
  const row = ndb.prepare('SELECT id, title FROM thoughts_v WHERE id = ? LIMIT 1').get(id) as
    | { id: string; title: string }
    | undefined;
  return row === undefined ? null : { id: row.id, title: row.title };
}

/**
 * Активные мысли типа-роли `table_of_contents`, в порядке создания, с
 * назначением (`purpose`) и счётчиком детей.
 *
 * N15b (задача 31d66cd6): фильтруются и `active = 1`, и
 * `marked_for_deletion = 0`. Маркировка в корзину не сбрасывает `active`
 * (`thought-service`), поэтому прежний фильтр по одному `active` показывал
 * корзинный раздел в перечне.
 *
 * `purpose` — первое предложение постоянного комментария раздела без метки
 * «Зачем» (общий хелпер `firstSentence`, ≤ {@link FIRST_SENTENCE_MAX_CHARS});
 * трансклюзии НЕ разворачиваются: назначение — ориентир, полный текст —
 * `etn.thoughts.get`. `children_count` — тот же счётчик, что
 * `counters.children_count` карточки: живые исходящие рёбра, а не число
 * активных мыслей (два параллельных ребра к одной мысли дают 2, неактивное
 * ребро не считается). `purposeOf` передаёт фасад — модуль не зависит от
 * `comment-service.ts` (см. шапку файла).
 */
export function listTocSections(
  ndb: NetworkDb,
  sectionTypeId: string,
  purposeOf: (thoughtId: string) => string | null,
): TocSectionRow[] {
  const rows = ndb
    .prepare(
      `SELECT id, title
         FROM thoughts_v
        WHERE type_id = ? AND active = 1 AND marked_for_deletion = 0
        ORDER BY created_at ASC, id ASC`,
    )
    .all(sectionTypeId) as Array<{ id: string; title: string }>;
  if (rows.length === 0) return [];

  // Один групповой COUNT на весь перечень вместо запроса на строку.
  const placeholders = rows.map(() => '?').join(',');
  const countRows = ndb
    .prepare(
      `SELECT source_id AS id, COUNT(*) AS c
         FROM links_v
        WHERE source_id IN (${placeholders}) AND active = 1 AND marked_for_deletion = 0
        GROUP BY source_id`,
    )
    .all(...rows.map((row) => row.id)) as Array<{ id: string; c: number }>;
  const childCounts = new Map(countRows.map((row) => [row.id, row.c] as const));

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    purpose: purposeOf(row.id),
    children_count: childCounts.get(row.id) ?? 0,
  }));
}

/**
 * Пояснение к пустому ответу `etn.networks.structure` — `notice`
 * (требование cca482ba): называет причину пустоты и путь поиска. `null`,
 * когда сеть не пуста по всем признакам.
 *
 * Покрытые случаи: нет роли `table_of_contents` (`has_structure: false`);
 * роль назначена, но активных разделов нет (`has_structure: true`,
 * `sections: []`); нет HOME; HOME без постоянного комментария.
 */
export function buildStructureNotice(input: {
  hasStructure: boolean;
  sectionsCount: number;
  hasHome: boolean;
  homeBodyEmpty: boolean;
}): string | null {
  const reasons: string[] = [];
  if (!input.hasStructure) {
    reasons.push('No structure: the `table_of_contents` role is not assigned.');
  } else if (input.sectionsCount === 0) {
    reasons.push('The `table_of_contents` role is assigned, but no active sections yet.');
  }
  if (!input.hasHome) {
    reasons.push('The network has no HOME thought (`is_root = 1`).');
  } else if (input.homeBodyEmpty) {
    reasons.push('HOME has no permanent comment.');
  }
  if (reasons.length === 0) return null;
  // Подсказка поиска — только когда разделов действительно нет: при живой
  // структуре с HOME без текста агент идёт по `sections`, а не наугад.
  const hint =
    input.hasStructure && input.sectionsCount > 0
      ? ''
      : ' Explore: `etn.thoughts.search`/`etn.thoughts.query`.';
  return `${reasons.join(' ')}${hint}`;
}
