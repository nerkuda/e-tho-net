/**
 * Условие отбора таймлапса «мысль в иерархии <выбранная мысль> по всем типам
 * связей» (задача 9a50e758, волна 7 приёмки; решение 17 техпроекта aa432b2b).
 *
 * Единственное место сборки этого условия: пункт контекстного меню облачка
 * «Установить отбор» строит его здесь в форме wire-AST профиля `thoughts`.
 * Редактор условий читает AST общим парсером (`parseFilterAstState`), поэтому
 * модель и фраза-превью не дублируются.
 *
 * Снапшоты имён (`labels.value`/`labels.values`) кладутся в лист сразу: имя
 * выбранной мысли известно в момент клика, и панель показывает его до ответа
 * кэша имён (ошибка d17a8bfd).
 */

import { FILTER_AST_VERSION, type FilterAst, type FilterAstLeaf } from '@etn/shared';

/** Лист «Мысль в иерархии [id] по всем связям» (профиль `thoughts`). */
export function timelapseHierarchyLeaf(thoughtId: string, title?: string): FilterAstLeaf {
  const leaf: FilterAstLeaf = {
    entity: { kind: 'id' },
    operator: 'in_hierarchy',
    mode: 'all_links',
    value: [thoughtId],
  };
  const name = title?.trim() ?? '';
  if (name !== '') leaf.labels = { value: name, values: { [thoughtId]: name } };
  return leaf;
}

/** Определение отбора «мысль в иерархии выбранной по всем типам связей». */
export function timelapseHierarchyFilter(thoughtId: string, title?: string): FilterAst {
  return {
    version: FILTER_AST_VERSION,
    filter: { op: 'and', children: [timelapseHierarchyLeaf(thoughtId, title)] },
  };
}
