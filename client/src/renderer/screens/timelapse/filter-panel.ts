/**
 * Панель условий отбора таймлапса (задача 9a50e758, волна 7 приёмки; решение 17
 * техпроекта aa432b2b).
 *
 * Отдельная панель слева поверх холста на единой фабрике редактора условий
 * (`lib/filter-editor.ts`, профиль `thoughts`) по образцу панели «Структуры
 * мыслей»: тот же каркас `lib/filter-panel-frame.ts` (`fp-panel`, `fp-splitter`,
 * `.st-filter`, `fp-side`), именованные сохранённые отборы (личные,
 * `saved_filters` вида `timelapse` — REST-обёртка `etn.timelapseFilters`), выбор
 * из сохранённых, очистка, «Применить». Панель НЕ сужает холст (холст движка
 * лежит абсолютом на всю область и остаётся под панелью); видимостью управляет
 * экран `timelapse.ts` (по умолчанию скрыта, toggle на верхней панели).
 *
 * Модель критериев — общая `FilterCriteriaState`; редактор — фабрика; своих
 * конвертеров и второго словаря условий нет (стандарт S4). «Установить отбор»
 * из контекстного меню облачка приходит сюда готовым AST
 * (`lib/timelapse/filter-condition.ts`): условия и имя сохранённого набора
 * очищаются, условие «мысль в иерархии выбранной по всем связям» применяется
 * сразу, видимость панели не меняется.
 */

import type { FilterAst } from '@etn/shared';

import { requireNetworkId } from '../../app.js';
import { div } from '../../lib/dom.js';
import { etn } from '../../lib/etn.js';
import { t } from '../../lib/i18n.js';
import {
  buildFilterAst,
  defaultFilterCriteriaState,
  defaultFilterTreeGroup,
  filterTreeHasAnyCriteria,
  parseFilterAstState,
  type FilterCriteriaState,
} from '../../lib/filter-builder.js';
import { buildFilterEditor, type FilterEditorHandle } from '../../lib/filter-editor.js';
import {
  filterSaveRequest,
  type FilterFooterButtonSpec,
} from '../../lib/filter-footer.js';
import {
  registerFilterPanelCommands,
  unregisterFilterPanelCommands,
} from '../../lib/filter-panel-commands.js';
import { matchesKeyPrefix, onQueryInvalidated, queryKeys } from '../../lib/live/index.js';
import {
  propertyCatalogueWithSides,
  reloadPropertyCatalogue,
} from '../../lib/property-catalogue.js';
import {
  createSavedFilterController,
  type SavedFilterController,
  type SavedFilterRow,
} from '../../lib/saved-filter-controller.js';
import { timelapseHierarchyFilter } from '../../lib/timelapse/filter-condition.js';
import { store } from '../../state.js';

/** Черновик отбора панели — то, что экран хранит в `timelapse_state`. */
export interface TimelapseFilterDraft {
  /** Текущие условия отбора (AST мыслей); `null` — условий нет. */
  filter: FilterAst | null;
  /** Имя в поле строки сохранённых отборов. */
  name: string;
  /** id применённого сохранённого отбора; `null` — не выбран. */
  savedId: string | null;
}

/** Колбэки экрана таймлапса. */
export interface TimelapseFilterPanelCallbacks {
  /** Черновик изменился (правка, сохранение, выбор, очистка) — экран персистит. */
  onDraftChange: (draft: TimelapseFilterDraft) => void;
  /** Применить отбор к графу (`null` — показывать все мысли). */
  onApply: (filter: FilterAst | null) => void;
}

/** Рукоятка панели отбора таймлапса. */
export interface TimelapseFilterPanelHandle {
  /** Корень панели (`.st-filter`) — каркас получает его как `fp-panel`. */
  root: HTMLElement;
  /** Сменить сеть (пересобирает редактор под её реестр и каталоги). */
  setNetwork: (networkId: string) => void;
  /** Восстановить сохранённый черновик при загрузке истории/состояния. */
  loadDraft: (draft: TimelapseFilterDraft) => void;
  /** «Установить отбор» из меню облачка: очистить и применить иерархию мысли. */
  setFilterFromThought: (thoughtId: string, title: string) => void;
  /** Перечитать вид из модели (например, после смены языка/сети). */
  refresh: () => void;
  /** Снять редактор, подписки и убрать панель из DOM. */
  destroy: () => void;
}

/** Собрать панель отбора таймлапса (скрыта до вызова экраном toggle). */
export function buildTimelapseFilterPanel(
  callbacks: TimelapseFilterPanelCallbacks,
): TimelapseFilterPanelHandle {
  // Те же классы панели, что у «Структур мыслей»: `st-filter` — вид панели,
  // `timelapse-filter-panel` — маркер экрана для стенда.
  const root = div('st-filter timelapse-filter-panel');

  let state: FilterCriteriaState = defaultFilterCriteriaState();
  let filterName = '';
  let savedFilterName: string | null = null;
  let savedFilterId: string | null = null;
  let savedDefinition: FilterAst | null = null;
  let networkId: string | null = null;
  let editor: FilterEditorHandle | null = null;
  let controller: SavedFilterController | null = null;
  let destroyed = false;

  /** Модель из AST; пустое дерево — корневая группа `И`. */
  function criteriaFromAst(filter: FilterAst | null): FilterCriteriaState {
    const next =
      filter === null
        ? defaultFilterCriteriaState()
        : parseFilterAstState(filter, { profile: 'thoughts' });
    if (next.tree === null) next.tree = defaultFilterTreeGroup('and');
    next.sortKeys = [];
    return next;
  }

  /** Текущие условия как AST без сортировки; нет условий — `null`. */
  function currentFilterAst(): FilterAst | null {
    if (!filterTreeHasAnyCriteria(state.tree ?? null)) return null;
    return buildFilterAst(state, { profile: 'thoughts', sort: false });
  }

  /** Текущие условия для сохранения (пустой отбор — пустая группа `И`). */
  function savedAst(): FilterAst {
    return buildFilterAst(state, { profile: 'thoughts', sort: false });
  }

  function draft(): TimelapseFilterDraft {
    return { filter: currentFilterAst(), name: filterName, savedId: savedFilterId };
  }

  function notifyDraft(): void {
    callbacks.onDraftChange(draft());
  }

  function refreshEditor(): void {
    editor?.refresh();
  }

  /** «Применить»: текущие условия уходят в граф. */
  function applyCurrent(): void {
    const filter = currentFilterAst();
    notifyDraft();
    callbacks.onApply(filter);
  }

  /** «Очистить»: условия, имя и выбранный набор очищаются, отбор снимается сразу. */
  function clearAll(): void {
    state = criteriaFromAst(null);
    filterName = '';
    savedFilterId = null;
    savedFilterName = null;
    savedDefinition = null;
    refreshEditor();
    notifyDraft();
    callbacks.onApply(null);
  }

  /**
   * Применить сохранённый отбор к панели и графу (выбор в диалоге «Отборы…»):
   * как в «Структурах», выбор набора применяется сразу.
   */
  function applySavedEntry(entry: SavedFilterRow): void {
    state = criteriaFromAst(entry.definition as FilterAst);
    filterName = entry.name;
    savedFilterId = entry.id;
    savedFilterName = entry.name;
    savedDefinition = currentFilterAst();
    refreshEditor();
    notifyDraft();
    callbacks.onApply(savedDefinition);
  }

  function openSavedPicker(): void {
    void ensureController().openPicker();
  }

  /** «Сохранить»: тот же запрос, что строит кнопка подвала (`filterSaveRequest`). */
  function saveCurrent(): void {
    void ensureController().save(filterSaveRequest(filterName, savedFilterName));
  }

  /** Кнопки места в строке имени — выбор сохранённого отбора (как у структур). */
  function footerExtraButtons(): FilterFooterButtonSpec[] {
    return [
      {
        id: 'saved',
        label: t('activity.label.views'),
        title: t('savedFilters.title.selectSohranennyyView'),
        place: 'name',
        onClick: () => openSavedPicker(),
      },
    ];
  }

  /** Собрать редактор заново под текущую сеть. */
  function buildEditor(): void {
    editor?.destroy();
    editor = null;
    root.replaceChildren();
    root.classList.add('st-f-layout');
    const current = networkId;
    if (current === null) return;
    editor = buildFilterEditor({
      profile: 'thoughts',
      networkId: current,
      firstDayOfWeek: () => store.state.network?.first_day_of_week,
      title: t('filterEditor.titleThoughts'),
      data: {
        registry: propertyCatalogueWithSides(current),
        linkTypes: store.state.linkTypes,
        thoughtTypes: store.state.thoughtTypes,
        contextual: ['keywords', 'type', 'link_type', 'parents', 'children'],
      },
      getState: () => state,
      touch: () => {
        notifyDraft();
        refreshEditor();
      },
      touchValue: () => {
        notifyDraft();
      },
      host: {
        apply: () => applyCurrent(),
        save: (request) => {
          void ensureController().save(request);
        },
        reset: () => clearAll(),
        getName: () => filterName,
        setName: (name) => {
          filterName = name;
          notifyDraft();
        },
        savedName: () => savedFilterName,
        baseline: () => savedDefinition,
        current: () => savedAst(),
        issues: () => [],
      },
      buttons: { extra: footerExtraButtons() },
    });
    root.append(editor.root);
    void reloadPropertyCatalogue(current, { fresh: true }).then((ok) => {
      if (ok && !destroyed && editor !== null) editor.refresh();
    });
  }

  /** Хранилище личных отборов таймлапса (вид `timelapse`, как структуры). */
  function ensureController(): SavedFilterController {
    controller ??= createSavedFilterController({
      store: {
        list: async () => etn.timelapseFilters.list(requireNetworkId()),
        create: (name, definition) =>
          etn.timelapseFilters.create(requireNetworkId(), {
            name,
            definition: definition as FilterAst,
          }),
        update: (id, patch) =>
          etn.timelapseFilters.update(requireNetworkId(), id, {
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.definition !== undefined
              ? { definition: patch.definition as FilterAst }
              : {}),
          }),
        remove: (id) => etn.timelapseFilters.remove(requireNetworkId(), id),
      },
      getName: () => filterName,
      setName: (name) => {
        filterName = name;
      },
      buildDefinition: () => savedAst(),
      applyEntry: (entry) => applySavedEntry(entry),
      getSelectedId: () => savedFilterId,
      setSelectedId: (id) => {
        savedFilterId = id;
      },
      onSaved: ({ name, definition }) => {
        filterName = name;
        savedFilterName = name;
        savedDefinition = definition as FilterAst;
      },
      onRenamed: (id, name) => {
        if (savedFilterId === id) {
          filterName = name;
          savedFilterName = name;
        }
      },
      onUnselected: () => {
        savedFilterName = null;
        savedDefinition = null;
      },
      onPersist: () => notifyDraft(),
      onRefresh: () => refreshEditor(),
    });
    return controller;
  }

  const unsubscribeLive = onQueryInvalidated((prefix) => {
    if (destroyed) return;
    if (matchesKeyPrefix(prefix, queryKeys.savedFiltersAll())) {
      void ensureController().syncRealtime();
    }
  });

  // Команды Ctrl+F1 панели отбора таймлапса (волна 23, ошибка 909ebbf3):
  // тела — прежние функции кнопок подвала; регистрация на время жизни панели,
  // снятие — в destroy().
  registerFilterPanelCommands('timelapse', {
    apply: () => applyCurrent(),
    clear: () => clearAll(),
    save: () => saveCurrent(),
    openSaved: () => openSavedPicker(),
  });

  return {
    root,
    setNetwork: (next) => {
      if (networkId === next && editor !== null) return;
      networkId = next;
      controller = null;
      state = criteriaFromAst(null);
      filterName = '';
      savedFilterId = null;
      savedFilterName = null;
      savedDefinition = null;
      buildEditor();
    },
    loadDraft: (next) => {
      if (editor === null && networkId !== null) buildEditor();
      state = criteriaFromAst(next.filter);
      filterName = next.name;
      savedFilterId = next.savedId;
      savedFilterName = next.savedId !== null && next.name !== '' ? next.name : null;
      savedDefinition = next.savedId !== null ? currentFilterAst() : null;
      refreshEditor();
    },
    setFilterFromThought: (thoughtId, title) => {
      state = criteriaFromAst(timelapseHierarchyFilter(thoughtId, title));
      filterName = '';
      savedFilterId = null;
      savedFilterName = null;
      savedDefinition = null;
      refreshEditor();
      notifyDraft();
      callbacks.onApply(currentFilterAst());
    },
    refresh: () => refreshEditor(),
    destroy: () => {
      if (destroyed) return;
      destroyed = true;
      unsubscribeLive();
      unregisterFilterPanelCommands('timelapse');
      editor?.destroy();
      editor = null;
      controller = null;
      root.remove();
    },
  };
}
