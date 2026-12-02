/**
 * Наборы команд панелей отбора (ошибка `9bdf8ce3`): мост между записями
 * реестра действий (`filter.apply`/`filter.clear`/`filter.save`/`filter.saved`/
 * `filter.commands`) и кнопками КОНКРЕТНОЙ панели отбора.
 *
 * **Зачем отдельный реестр.** Панели отбора трёх экранов («Структуры»,
 * «Дневник», «События») живут в разных модулях и монтируются/размонтируются
 * вместе с видом. Реестр действий статичен (id, название, панель, сочетание), а
 * тела команд обязаны звать ту же функцию, что и кнопки футера, — второго
 * экземпляра логики нет. Поэтому экран при монтаже панели кладёт сюда набор
 * «что делают кнопки моей панели», при размонтировании снимает его, а тела
 * записей в `panel-commands.ts` берут набор по текущему виду.
 *
 * **Границы.** Модуль не знает ни DOM, ни store, ни реестра действий: только
 * функции экрана. Записи команд и их сочетания объявлены в
 * `lib/panel-commands.ts` — единственном месте реестра команд панелей.
 */

import type { ActionPanel } from './action-registry.js';

/** Кнопочные команды панели отбора, доступные палитре и клавиатуре. */
export interface FilterPanelCommandSet {
  /** «Применить» — выполнить запрос по текущему отбору. */
  apply(): void;
  /** «Очистить» — снять условия отбора (правила места сохраняются). */
  clear(): void;
  /** «Сохранить» — записать текущий отбор (копией, если имя изменено). */
  save(): void;
  /** «Сохранённые отборы» — открыть общий диалог выбора. */
  openSaved(): void;
  /** «Команды ▾» массовых действий над результатами — только у «Структур». */
  commands?(): void;
}

/** Наборы смонтированных панелей по видам рабочей области. */
const sets = new Map<ActionPanel, FilterPanelCommandSet>();

/** Зарегистрировать набор кнопок панели (монтаж панели). */
export function registerFilterPanelCommands(panel: ActionPanel, set: FilterPanelCommandSet): void {
  sets.set(panel, set);
}

/** Снять набор кнопок панели (размонтирование панели). */
export function unregisterFilterPanelCommands(panel: ActionPanel): void {
  sets.delete(panel);
}

/** Набор кнопок текущей панели; `undefined` — панель отбора не смонтирована. */
export function filterPanelCommandSet(
  panel: string | null | undefined,
): FilterPanelCommandSet | undefined {
  return panel === null || panel === undefined ? undefined : sets.get(panel as ActionPanel);
}
