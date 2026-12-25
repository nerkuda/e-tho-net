/**
 * Фильтр типов связей таймлапса (задача 9a50e758, волна 7 приёмки; решение 17
 * техпроекта aa432b2b).
 *
 * Семантика повторяет фильтр типов связей карты (`LinkTypeFilterInput` в
 * `@etn/shared`): связь проходит, если её тип (вместе с подтипами по иерархии
 * `link_types`, L21) входит в `type_ids` или она нетипизированная и
 * `include_structural === true`. Отличие от карты — дефолт: у таймлапса по
 * умолчанию видны ВСЕ типы связей (`null`), а не только `show_on_map`.
 *
 * Модуль чистый (без DOM): отбор мыслей идёт на сервере по AST, а срез связей
 * по типам — на клиенте перед построением индекса истории
 * (`filterTimelapseHistoryByLinkTypes`). `null` — фильтр не применяется.
 */

import type {
  LinkType,
  LinkTypeFilterInput,
  TimelapseHistory,
} from '@etn/shared';

/** Все типы связей (не-корневые + структурные) — дефолт таймлапса. */
export function allTimelapseLinkTypesFilter(linkTypes: readonly LinkType[]): LinkTypeFilterInput {
  const typeIds = linkTypes.filter((type) => !type.is_root).map((type) => type.id);
  return typeIds.length > 0
    ? { include_structural: true, type_ids: typeIds }
    : { include_structural: true };
}

/**
 * Раскрыть выбранные типы связей потомками по иерархии `link_types`:
 * выбранный родитель включает всех своих потомков (L21).
 */
export function expandTimelapseLinkTypeIds(
  linkTypes: readonly LinkType[],
  selectedIds: readonly string[],
): Set<string> {
  const expanded = new Set<string>(selectedIds);
  const children = new Map<string, string[]>();
  for (const type of linkTypes) {
    if (type.parent_id === null || type.parent_id === '') continue;
    const list = children.get(type.parent_id);
    if (list === undefined) children.set(type.parent_id, [type.id]);
    else list.push(type.id);
  }
  const queue = [...selectedIds];
  while (queue.length > 0) {
    const id = queue.shift() as string;
    for (const child of children.get(id) ?? []) {
      if (expanded.has(child)) continue;
      expanded.add(child);
      queue.push(child);
    }
  }
  return expanded;
}

/** Пустой/невалидный фильтр или «выбраны все типы» → `null` (все связи видны). */
export function normalizeTimelapseLinkFilter(
  filter: LinkTypeFilterInput | null | undefined,
  linkTypes: readonly LinkType[],
): LinkTypeFilterInput | null {
  if (filter === null || filter === undefined) return null;
  const typeIds = [...new Set(filter.type_ids ?? [])].filter((id) => id !== '');
  const includeStructural = filter.include_structural === true;
  if (typeIds.length === 0 && !includeStructural) return null;
  const allTypes = linkTypes.filter((type) => !type.is_root);
  if (includeStructural && allTypes.length > 0) {
    const covered = expandTimelapseLinkTypeIds(linkTypes, typeIds);
    if (allTypes.every((type) => covered.has(type.id))) return null;
  }
  return {
    include_structural: includeStructural,
    ...(typeIds.length > 0 ? { type_ids: typeIds } : {}),
  };
}

/** Активен ли фильтр (есть хотя бы один источник связей). */
export function isTimelapseLinkFilterActive(
  filter: LinkTypeFilterInput | null | undefined,
): boolean {
  if (filter === null || filter === undefined) return false;
  return (filter.type_ids?.length ?? 0) > 0 || filter.include_structural === true;
}

/** Число источников фильтра (типы + синтетическая строка «Структура»). */
export function timelapseLinkFilterSelectionCount(
  filter: LinkTypeFilterInput | null | undefined,
): number {
  if (filter === null || filter === undefined) return 0;
  return (filter.type_ids?.length ?? 0) + (filter.include_structural === true ? 1 : 0);
}

/**
 * Срез истории по фильтру типов связей: скрытые типы не попадают в `links`,
 * а дневниковые записи, привязанные к скрытым связям, — в `diary`. Мысли не
 * меняются: их отбирает панель условий отбора (серверный id-набор).
 */
export function filterTimelapseHistoryByLinkTypes(
  history: TimelapseHistory,
  filter: LinkTypeFilterInput | null,
  linkTypes: readonly LinkType[],
): TimelapseHistory {
  if (filter === null || !isTimelapseLinkFilterActive(filter)) return history;
  const includeStructural = filter.include_structural === true;
  const allowed = expandTimelapseLinkTypeIds(linkTypes, filter.type_ids ?? []);
  const removedLinkIds = new Set<string>();
  const links = history.links.filter((row) => {
    const typeId = row[7];
    const passes = typeId === null ? includeStructural : allowed.has(typeId);
    if (!passes) removedLinkIds.add(row[0]);
    return passes;
  });
  if (removedLinkIds.size === 0) return history;
  return {
    thoughts: history.thoughts,
    links,
    diary: history.diary.filter((row) => !removedLinkIds.has(row[1])),
  };
}
