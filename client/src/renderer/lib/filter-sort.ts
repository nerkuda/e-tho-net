/**
 * Секция сортировки редактора отбора (задача c74f17a0 ТП 11b2509a «Редактор:
 * базовый компонент»; элемент интерфейса 3f0bf221 «Секция сортировки отбора»;
 * требования 3e47f52a «многоуровневая, направление на каждый ключ», 8334b54a
 * «набор полей общий с конструктором»).
 *
 * Секция — список чипов `[поле ↑/↓]` и кнопка «+» добавления ключа: сортировка
 * многоуровневая, направление задаётся НА КАЖДЫЙ ключ, порядок применения —
 * порядок чипов. Сортировка — отдельное поле отбора (не узел AST): модель
 * хранит её в `FilterCriteriaState.sortKeys` (`{ key, order }`), второго
 * хранилища и второго набора сортировок нет.
 *
 * Словарь доступных полей общий с конструктором: движковые ключи даёт
 * `filterSortAstKeys()` единого набора (`FILTER_SORTS`), ключи-свойства — реестр
 * сети и обе стороны свойств-связей (тот же расширенный реестр, из которого
 * собирается список «Что» дерева). Благодаря этому «исполнитель принимает всё,
 * что позволил редактор».
 *
 * Диагностика ядра адресует ключ как `sort[i]` (требование 3e47f52a): чип с
 * удалённым/несуществующим свойством помечается красным с точной причиной —
 * секция получает записи через `issues`.
 *
 * Вид — из дизайн-системы (кнопки `uiButton`/`iconButton`, выпадающий список
 * выбора — общий `openChoiceMenu` дерева); свой CSS — только роли чипа
 * (`styles/filter-editor.css`).
 */

import {
  type FilterAstSortKey,
  type LinkType,
  type NetworkProperty,
  type PropertyValueType,
  type SortOrder,
} from '@etn/shared';

import { clear, div, el, span } from './dom.js';
import {
  filterIssuesByPath,
  filterIssueReason,
  type FilterIssue,
} from './filter-diagnostics.js';
import {
  filterOperandIconForProperty,
  linkPropertySide,
  openChoiceMenu,
  type FilterTreeChoiceGroup,
} from './filter-tree.js';
import { filterSortAstKeys, isSortOrder, withReverseLinkPropertySides } from './filter-builder.js';
import { VALUE_TYPE_LABELS } from './property-list.js';
import { iconButton, uiButton } from './ui/button.js';
import { svgIcon, type IconName } from './ui/icon.js';
import { t } from './i18n.js';

export const FILTER_SORT_SECTION_CLASS = 'fs-sort';
export const FILTER_SORT_CHIP_CLASS = 'fs-chip';

/** Глифы направления — единственное место их начертания (↑ возрастание, ↓ убывание). */
export const FILTER_SORT_ORDER_GLYPHS: Readonly<Record<SortOrder, string>> = {
  asc: '↑',
  desc: '↓',
};

/**
 * Подписи направления (подсказки кнопки чипа). Геттеры: текст берётся в
 * момент рендера (ошибка ebed42d3).
 */
export const FILTER_SORT_ORDER_LABELS: Readonly<Record<SortOrder, string>> = {
  get asc() {
    return t('filter.label.asc');
  },
  get desc() {
    return t('filter.label.desc');
  },
};

/** Одно доступное поле сортировки. */
export interface FilterSortKeyOption {
  /** Ключ AST: движковый код или адрес свойства сети. */
  key: string;
  label: string;
  /** Раздел словаря: движковые ключи / свойства реестра. */
  group: 'engine' | 'properties';
  /** Природа свойства — подпись подробности в списке выбора. */
  valueType?: PropertyValueType;
  detail?: string;
  /** Значок строки списка: вид значения либо сторона свойства-связи (п.6/п.3). */
  icon?: IconName;
}

/** Данные сети для словаря ключей (реестр свойств + типы связей). */
export interface FilterSortData {
  registry: ReadonlyMap<string, NetworkProperty>;
  linkTypes?: readonly LinkType[];
}

/** Параметры секции сортировки. */
export interface FilterSortSectionOptions {
  /** Текущие ключи — из единой модели (`FilterCriteriaState.sortKeys`). */
  getKeys: () => readonly FilterAstSortKey[];
  /** Запись ключей в модель хоста (единственный путь правки). */
  setKeys: (keys: FilterAstSortKey[]) => void;
  /** Словарь полей — функция (реестр сети живой). */
  options: () => readonly FilterSortKeyOption[];
  /** Данные сети — для подписей ключей-свойств. */
  data: FilterSortData;
  /** Заголовок секции; по умолчанию «Сортировка». */
  title?: string;
  /** Записи диагностики: красная по пути `sort[i]` помечает чип. */
  issues?: () => readonly FilterIssue[];
  /** Сообщить хосту об изменении (маркер «изменён», персист). */
  onChange?: () => void;
}

/** Рукоятка секции сортировки. */
export interface FilterSortSectionHandle {
  root: HTMLElement;
  /** Перерисовать чипы из модели. */
  rerender: () => void;
  /**
   * Перекрасить ТОЛЬКО диагностику существующих чипов (ошибка 2cf05666):
   * realtime-ответ меняет записи `sort[i]`, но DOM чипов и фокус на их кнопках
   * сохраняются. Структурное расхождение состава — повод для полного
   * `rerender`, диагностика его не требует.
   */
  refreshDiagnostics: () => void;
}

// ---------------------------------------------------------------------------
// Единый словарь ключей
// ---------------------------------------------------------------------------

/**
 * Значки движковых ключей сортировки — те же роли, что у одноимённых операндов
 * дерева («по названию» — текст, даты — дата). Поля-свойства значок берут из
 * природы значения/стороны связи (см. `filterSortKeyOptions`).
 */
const FILTER_SORT_ENGINE_ICONS: Readonly<Record<string, IconName>> = {
  title: 'value-text',
  created_at: 'value-date',
  updated_at: 'value-date',
};

/**
 * Словарь полей сортировки: движковые ключи единого набора конструктора плюс
 * свойства реестра сети и обратные стороны свойств-связей. Второго набора
 * сортировок нет (сторож `guard-filter-builder`). Каждая строка несёт значок —
 * как список левых операндов (требование заказчика 2026-10-14, п.6).
 */
export function filterSortKeyOptions(data: FilterSortData): FilterSortKeyOption[] {
  const out: FilterSortKeyOption[] = filterSortAstKeys().map((entry) => ({
    key: entry.key,
    label: entry.label,
    group: 'engine' as const,
    ...(FILTER_SORT_ENGINE_ICONS[entry.key] !== undefined
      ? { icon: FILTER_SORT_ENGINE_ICONS[entry.key] }
      : {}),
  }));
  const registry = withReverseLinkPropertySides(data.registry, data.linkTypes ?? []);
  for (const [id, entry] of registry) {
    const direct = data.registry.has(id);
    const icon = filterOperandIconForProperty(
      entry.value_type,
      linkPropertySide(entry, data.linkTypes ?? []),
    );
    out.push({
      key: id,
      label: entry.name,
      group: 'properties',
      valueType: entry.value_type,
      detail: direct
        ? VALUE_TYPE_LABELS[entry.value_type]
        : t('filterSort.obratnayaStorona', VALUE_TYPE_LABELS[entry.value_type]),
      ...(icon !== null ? { icon } : {}),
    });
  }
  return out;
}

/** Подпись ключа сортировки: движковый — из конструктора, свойство — из реестра. */
export function filterSortKeyLabel(
  key: string,
  data: FilterSortData,
  options?: readonly FilterSortKeyOption[],
): string {
  const list = options ?? filterSortKeyOptions(data);
  return list.find((entry) => entry.key === key)?.label ?? key;
}

/** Подсказка чипа: «поле · направление» (порядок применения — порядок чипов). */
export function filterSortChipTitle(key: string, order: SortOrder, label: string): string {
  return t('filterSort.orderPrimeneniyaOrderChipov', [label, FILTER_SORT_ORDER_LABELS[order]]);
}

/** Следующее направление ключа по клику (направление задаётся на каждый ключ). */
export function nextSortOrder(order: SortOrder): SortOrder {
  return order === 'asc' ? 'desc' : 'asc';
}

/** Ключи модели, очищенные до известного вида (`{ key, order }`). */
function normalizeKeys(keys: readonly FilterAstSortKey[]): FilterAstSortKey[] {
  return keys
    .filter((entry) => typeof entry.key === 'string' && entry.key !== '' && isSortOrder(entry.order))
    .map((entry) => ({ key: entry.key, order: entry.order }));
}

/**
 * Содержимое выпадающего списка добавления ключа: ТОТ ЖЕ компонент, что список
 * левых операндов (требование заказчика 2026-10-14, п.6) — живой поиск, две
 * колонки, значки строк (sticky-поиск и навигация — из общего `openChoiceMenu`).
 * Уже занятые ключи из списка убираются (уровни сортировки — различные поля),
 * разделы «поля отбора» и «свойства сети» сохраняют порядок единого словаря.
 * Вынесено отдельно, чтобы список проверялся DOM-пробой без открытия поповера.
 */
export function filterSortAddMenu(
  keys: readonly FilterAstSortKey[],
  options: readonly FilterSortKeyOption[],
): {
  title: string;
  search: boolean;
  placeholder: string;
  groups: FilterTreeChoiceGroup[];
} {
  const used = new Set(normalizeKeys(keys).map((entry) => entry.key));
  const available = options.filter((entry) => !used.has(entry.key));
  const pick = (group: FilterSortKeyOption['group']): FilterTreeChoiceGroup['items'] =>
    available
      .filter((entry) => entry.group === group)
      .map((entry) => ({
        key: entry.key,
        label: entry.label,
        ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      }));
  return {
    title: t('filterSort.title.keySort'),
    search: true,
    placeholder: t('filterSort.placeholder.searchFields'),
    groups: [
      { label: t('filterSort.label.fieldsView'), items: pick('engine'), columns: 2 },
      { label: t('filterSort.label.propertiesNetwork'), items: pick('properties'), columns: 2 },
    ].filter((group) => group.items.length > 0),
  };
}

// ---------------------------------------------------------------------------
// Сборка
// ---------------------------------------------------------------------------

/** Собрать секцию сортировки над единой моделью хоста. */
export function buildFilterSortSection(opts: FilterSortSectionOptions): FilterSortSectionHandle {
  const root = div(FILTER_SORT_SECTION_CLASS);
  root.append(el('div', 'fs-sort__head', opts.title ?? t('contextMenu.sort')));

  const chipsRow = div('fs-sort__chips');
  root.append(chipsRow);

  /** Записать ключи в модель и перерисовать (единственный путь правки). */
  const commit = (keys: FilterAstSortKey[]): void => {
    opts.setKeys(normalizeKeys(keys));
    opts.onChange?.();
    rerender();
  };

  const addKey = (key: string): void => {
    const keys = normalizeKeys(opts.getKeys());
    if (keys.some((entry) => entry.key === key)) return;
    commit([...keys, { key, order: 'asc' }]);
  };

  const openAddMenu = (anchor: HTMLElement): void => {
    openChoiceMenu(anchor, {
      ...filterSortAddMenu(opts.getKeys(), opts.options()),
      onPick: (key) => addKey(key),
    });
  };

  /**
   * Перекрасить диагностику ОДНОГО чипа по актуальной записи `sort[index]`
   * (ошибка 2cf05666): класс, `data-severity` и подсказка обновляются, DOM чипа
   * не заменяется — фокус на кнопке направления/снятия сохраняется.
   */
  function paintChip(
    chip: HTMLElement,
    entry: FilterAstSortKey,
    index: number,
    byPath: ReadonlyMap<string, FilterIssue>,
  ): void {
    const label = filterSortKeyLabel(entry.key, opts.data, opts.options());
    const issue = byPath.get(`sort[${index}]`);
    chip.classList.remove(`${FILTER_SORT_CHIP_CLASS}--error`, `${FILTER_SORT_CHIP_CLASS}--warning`);
    if (issue === undefined) {
      delete chip.dataset['severity'];
    } else {
      chip.dataset['severity'] = issue.severity;
      chip.classList.add(`${FILTER_SORT_CHIP_CLASS}--${issue.severity}`);
    }
    // Причина диагностики — тем же текстом, что у строк дерева (код ядра,
    // снапшот имени и дата): «исправить» на чипе — это его снятие или замена.
    chip.title = issue === undefined
      ? filterSortChipTitle(entry.key, entry.order, label)
      : `${filterIssueReason(issue)} (${filterSortChipTitle(entry.key, entry.order, label)})`;
  }

  function rerender(): void {
    clear(chipsRow);
    const keys = normalizeKeys(opts.getKeys());
    const byPath = filterIssuesByPath(opts.issues?.() ?? []);
    keys.forEach((entry, index) => {
      const chip = div(FILTER_SORT_CHIP_CLASS);
      chip.dataset['key'] = entry.key;
      chip.dataset['order'] = entry.order;
      paintChip(chip, entry, index, byPath);
      chip.append(span(filterSortKeyLabel(entry.key, opts.data, opts.options()), 'fs-chip__label'));
      chip.append(
        uiButton({
          label: FILTER_SORT_ORDER_GLYPHS[entry.order],
          role: 'ghost',
          size: 's',
          class: 'fs-chip__order',
          title: t('filterSort.napravlenieClickToChange', FILTER_SORT_ORDER_LABELS[entry.order]),
          onClick: () =>
            commit(
              keys.map((current, i) =>
                i === index ? { key: current.key, order: nextSortOrder(current.order) } : current,
              ),
            ),
        }),
        iconButton({
          icon: svgIcon('x'),
          title: t('filterSort.title.removeKeySort'),
          role: 'ghost',
          size: 's',
          class: 'fs-chip__remove',
          onClick: () => commit(keys.filter((_, i) => i !== index)),
        }),
      );
      chipsRow.append(chip);
    });

    const addButton = uiButton({
      label: '+',
      role: 'ghost',
      size: 's',
      class: 'fs-add',
      title: t('filterSort.title.addKeySort'),
      onClick: () => openAddMenu(addButton),
    });
    chipsRow.append(addButton);
  }

  /**
   * Обновить ТОЛЬКО диагностику чипов (ошибка 2cf05666): realtime-ответ меняет
   * серверные записи `sort[i]`, а чипы и фокус на их кнопках остаются. Состав
   * чипов сверяется с моделью: структурное расхождение — не диагностика,
   * поэтому секция пересобирается полным путём.
   */
  function refreshDiagnostics(): void {
    const keys = normalizeKeys(opts.getKeys());
    const chips = (Array.from(chipsRow.children) as HTMLElement[]).filter((node) =>
      node.classList.contains(FILTER_SORT_CHIP_CLASS),
    );
    if (chips.length !== keys.length) {
      rerender();
      return;
    }
    const byPath = filterIssuesByPath(opts.issues?.() ?? []);
    chips.forEach((chip, index) => paintChip(chip, keys[index]!, index, byPath));
  }

  rerender();
  return { root, rerender, refreshDiagnostics };
}
