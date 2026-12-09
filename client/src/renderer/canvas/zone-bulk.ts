/**
 * Массовые команды зоны карты «Добавить все к выделению» и «Удалить все из
 * выделения» (задача 10f61d81, версия 0.17.2).
 *
 * Чистая логика без DOM и без сети: доступность пунктов меню зоны по снимку её
 * состава и полный сбор состава зоны страницами (all-or-nothing). Запросы
 * делает холст (`canvas.ts`), сборку пунктов — `canvas/context-menu.ts`.
 *
 * Правила (постановка задачи, раздел «Требования»):
 *  - «все» — весь состав зоны по её счётчику, включая недогруженные страницы;
 *  - «Добавить все» недоступен для пустой зоны, во время сбора и когда вся
 *    зона уже выделена; «Удалить все» — когда в зоне ничего не выделено;
 *  - состав собирается страницами; ошибка любой страницы отменяет операцию
 *    целиком (all-or-nothing) — частичного результата быть не может;
 *  - фокусная мысль в выделение не добавляется.
 *
 * Снимок состава зоны:
 *  - `total` — серверный размер зоны (`-1` — ещё неизвестен);
 *  - `knownIds` — загруженные (видимые) id зоны: первая страница ответа фокуса
 *    плюс догруженные порции, для режима отбора — строки результата прогона;
 *  - `completeIds` — полный состав, если он уже собран этой командой (кэш
 *    последнего успешного «Добавить все») — по нему точно видно, что вся зона
 *    выделена;
 *  - `collecting` — идёт сбор полного состава (повторный пункт недоступен,
 *    сценарий `4e226f47`, шаг 2);
 *  - `viewUnavailable` — нижняя зона показывает отбор, который не разрешён или
 *    ещё не прогнан (сценарий `4e226f47`, «Ветвления и ошибки»).
 */

/** Режим нижней зоны: обычные соседи фокуса или результат активного отбора. */
export type ZoneBulkMode = 'neighbors' | 'view';

/** Снимок состава зоны для меню и доступности массовых команд. */
export interface ZoneBulkSnapshot {
  /** Серверный размер зоны; `-1` — счётчик ещё не прочитан. */
  total: number;
  /** Чем является зона: соседями фокуса или результатом отбора. */
  mode: ZoneBulkMode;
  /** Идёт сбор полного состава — обе команды недоступны. */
  collecting: boolean;
  /** Отбор не разрешён / не прогнан / отказал — команды недоступны. */
  viewUnavailable: boolean;
  /** Загруженные (видимые) id зоны. */
  knownIds: readonly string[];
  /** Полный состав зоны, если он уже собран командой; иначе `null`. */
  completeIds: readonly string[] | null;
}

/** Снимок зоны, о которой ещё ничего не известно (меню не должно падать). */
export const EMPTY_ZONE_BULK: ZoneBulkSnapshot = Object.freeze({
  total: -1,
  mode: 'neighbors',
  collecting: false,
  viewUnavailable: true,
  knownIds: Object.freeze([]) as readonly string[],
  completeIds: null,
});

/** Доступность пунктов меню зоны. */
export interface ZoneBulkAvailability {
  /** «Добавить все к выделению» доступен. */
  add: boolean;
  /** «Удалить все из выделения» доступен. */
  remove: boolean;
}

/**
 * Доступность обеих команд по снимку зоны и текущему выделению.
 *
 * «Вся зона уже выделена» проверяется по полному составу, если он собран;
 * иначе — только когда полный состав уже ЗАГРУЖЕН (известных id не меньше
 * счётчика): до этого утверждать «всё выделено» нельзя, и пункт остаётся
 * доступным.
 *
 * Кэш полного состава применим, только пока он ПОКРЫВАЕТ известный состав:
 * состав отбора может пересобраться при том же `total` (одна мысль вышла из
 * типа, внешняя вошла — блокер 1 круга 2 проверки 10f61d81). Тогда в зоне
 * появились id вне кэша, «вся зона выделена» — неверно, и «Добавить все»
 * обязан снова стать доступным, даже если кэш почему-то не сбросили. Штатный
 * путь сброса — обновление результата отбора и смена режима нижней зоны
 * (`canvas.ts`, `onViewResultUpdated`/`onStripModeChange`).
 *
 * Граница второго слоя: покрытие считается по ИЗВЕСТНЫМ id. Замена мысли на
 * недогруженной странице при частичном известном составе здесь не видна — в
 * снимке нет версии или подписи состава. На живом пути её закрывает
 * событийный сброс кэша: `canvas.ts` (`onQueryInvalidated`) снимает кэш ДО
 * фонового перечитывания — при событии состава отбора (прогон может не дойти
 * до `onViewResultUpdated`, если сигнатура загруженных страниц неизменна —
 * блокер круга 3 проверки 10f61d81) и при любом link-событии (правка ребра
 * меняет окрестность фокуса, а `reconcileZoneTotals` сверяет только первые
 * порции ответа `focus` — проба круга 5 той же проверки). Поведение самой
 * функции при частично известном составе зафиксировано юнит-кейсом.
 */
export function zoneBulkAvailability(
  snapshot: ZoneBulkSnapshot,
  selection: readonly string[],
): ZoneBulkAvailability {
  if (snapshot.collecting || snapshot.viewUnavailable || snapshot.total <= 0) {
    return { add: false, remove: false };
  }
  const selected = new Set(selection);
  const complete = snapshot.completeIds ?? [];
  const completeSet = new Set(complete);
  // Покрытие — по известным id; id на недогруженных страницах здесь не видны
  // (граница второго слоя — в комментарии функции выше).
  const completeCoversKnown = snapshot.knownIds.every((id) => completeSet.has(id));
  const knownLoadedAll =
    snapshot.knownIds.length > 0 && snapshot.knownIds.length >= snapshot.total;
  const allSelected = completeCoversKnown
    ? complete.length > 0 && complete.every((id) => selected.has(id))
    : knownLoadedAll && snapshot.knownIds.every((id) => selected.has(id));
  const anySelected = completeCoversKnown
    ? complete.some((id) => selected.has(id))
    : snapshot.knownIds.some((id) => selected.has(id));
  return { add: !allSelected, remove: anySelected };
}

/** Одна страница источника зоны: id строк и серверный размер набора. */
export interface ZoneBulkPage {
  items: readonly { id: string }[];
  total: number;
}

/**
 * Собирает полный состав зоны страницами (all-or-nothing).
 *
 * `fetchPage(offset, limit)` — источник: `neighborsPage` для соседей фокуса
 * или `views.run` для результата отбора. Ошибка ЛЮБОЙ страницы пробрасывается
 * вызывающему: частичный список не возвращается, поэтому вызывающий ничего не
 * добавляет и не удаляет (требование 4 постановки).
 *
 * `focusId` исключается из результата (сервер его и так не отдаёт, но правило
 * «мысль в фокусе не добавляется ни в одном случае» держится здесь).
 * Дубли между страницами схлопываются по id; порядок — порядок страниц и
 * строк (порядок зоны сохраняется).
 */
export async function collectZonePages(
  fetchPage: (offset: number, limit: number) => Promise<ZoneBulkPage>,
  pageSize: number,
  focusId: string | null = null,
): Promise<{ ids: string[]; total: number }> {
  if (!Number.isFinite(pageSize) || pageSize <= 0) {
    throw new Error('collectZonePages: pageSize must be positive');
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  let total = -1;
  let offset = 0;
  // Предохранитель от зацикливания: каждая итерация обязана продвинуть offset,
  // пустая страница считается концом набора. 10 000 страниц — заведомо больше
  // любой реальной зоны, но цикл не может стать бесконечным на битом ответе.
  for (let guard = 0; guard < 10_000; guard += 1) {
    const page = await fetchPage(offset, pageSize);
    total = Number.isFinite(page.total) && page.total > 0 ? Math.floor(page.total) : 0;
    if (page.items.length === 0) break;
    for (const item of page.items) {
      if (focusId !== null && item.id === focusId) continue;
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      ids.push(item.id);
    }
    offset += page.items.length;
    if (offset >= total) break;
  }
  return { ids, total };
}

/** Направление массовой команды зоны: добавить всё или убрать всё. */
export type ZoneBulkAction = 'add' | 'remove';

/** Куда команда применяет состав зоны: массовое выделение панели. */
export interface ZoneBulkSelection {
  add: (ids: readonly string[]) => void;
  remove: (ids: readonly string[]) => void;
}

/**
 * Применяет собранный состав зоны к текущему выделению и возвращает число
 * фактически изменённых id — его показывает уведомление.
 *
 * `ids` — ТОЛЬКО состав зоны. Поэтому «Удалить все» снимает мысли этой зоны, а
 * выделенное в других зонах остаётся (требование 5); дедупликация и игнор
 * отсутствующих — в операциях выделения (`addToSelection`/`removeFromSelection`).
 * Повторное «Добавить все» при полном выделении даёт 0 и ничего не меняет
 * (требование 4): пункт в этом состоянии уже недоступен.
 */
export function applyZoneBulk(
  action: ZoneBulkAction,
  ids: readonly string[],
  selectedBefore: readonly string[],
  selection: ZoneBulkSelection,
): number {
  const before = new Set(selectedBefore);
  if (action === 'add') {
    selection.add(ids);
    return ids.reduce((count, id) => count + (before.has(id) ? 0 : 1), 0);
  }
  selection.remove(ids);
  return ids.reduce((count, id) => count + (before.has(id) ? 1 : 0), 0);
}

/** Сообщение команды зоны: итог с числом или сбой с повтором. */
export type ZoneBulkReport =
  | { kind: 'added' | 'removed'; count: number }
  | {
      kind: 'failed';
      action: ZoneBulkAction;
      error: unknown;
      /** Повтор всей команды: заново собирает состав и применяет его. */
      retry: () => void;
    };

/** Порты команды зоны: сбор состава, выделение и канал уведомления. */
export interface ZoneBulkPorts {
  /** Полный состав зоны; `null` — сбор отменён сменой контекста. */
  collect: () => Promise<readonly string[] | null>;
  /** Текущее выделение до применения команды. */
  selection: () => readonly string[];
  add: (ids: readonly string[]) => void;
  remove: (ids: readonly string[]) => void;
  report: (message: ZoneBulkReport) => void;
}

/**
 * Полный цикл массовой команды зоны: собрать состав → применить к выделению →
 * сообщить число. Ошибка сбора НЕ применяет ничего (all-or-nothing) и уходит в
 * `report` как сбой с готовым повтором; отменённый сбор (`null`) не сообщает
 * ничего — пользователь уже сменил контекст и ждёт другого результата.
 */
export async function runZoneBulkCommand(
  action: ZoneBulkAction,
  ports: ZoneBulkPorts,
): Promise<void> {
  try {
    const ids = await ports.collect();
    if (ids === null) return;
    const count = applyZoneBulk(action, ids, ports.selection(), {
      add: ports.add,
      remove: ports.remove,
    });
    ports.report({ kind: action === 'add' ? 'added' : 'removed', count });
  } catch (error) {
    ports.report({
      kind: 'failed',
      action,
      error,
      retry: () => void runZoneBulkCommand(action, ports),
    });
  }
}
