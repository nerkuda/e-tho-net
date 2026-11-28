/**
 * Редактор сочетаний клавиш — библиотечный модуль клиента (ТП «Редактор
 * сочетаний клавиш» `1efb393c`, ADR `2f920753`, элемент `2b84929e`, задача
 * `5d756190`, версия 0.17.1).
 *
 * **Роль.** Самостоятельный диалог настройки сочетаний для ВСЕХ действий
 * реестра (`lib/action-registry.ts`): группа «Глобальные» с подгруппами по
 * классам действий, затем группы контекстов; поиск по локализованному названию
 * и клавиатура списка. Своего перечня команд модуль не ведёт — единственный
 * источник данных реестр (ADR `be74c7f2`); значения сочетаний — слой настроек
 * (`getKeymapOverrides`) через диспетчер `lib/keymap.ts`.
 *
 * **Группы (визуальная проверка среза 2026-11-28).** Заголовки групп крупнее
 * строк и сворачиваемые; строятся общим компонентом `lib/ui/collapsible.ts`
 * (`collapsibleSection`): клик, Enter и Space на заголовке (WAI-ARIA
 * disclosure, требование `0f4d4571`), Ctrl+↑ на текущей строке — свёртка её
 * группы (стандарт `b6b2821d`). Подписи классов «навигационное»/«текстовое» в
 * строках убраны — это ПОДГРУППЫ «Глобальных», тоже сворачиваемые. При
 * непустом поиске группы раскрываются, иначе совпадение было бы спрятано в
 * свёрнутой группе; после очистки запроса прежняя свёрнутость возвращается.
 *
 * **Границы задачи-каркаса.** Здесь группы, поиск и клавиатура списка. Режим
 * записи сочетания, конфликты, затенения и сохранение полной карты — задачи
 * `665c4cca` и `74ebd295`; открытие из приложения — задача `23dc28a6`.
 * Поэтому кнопка назначения и «Сохранить» пока лишь проводят событие наружу
 * через {@link ShortcutEditorOptions} (без обработчика «Сохранить» закрывает
 * диалог), а сброс строки и «Сбросить все» меняют ТОЛЬКО черновик.
 *
 * **Черновик.** Начальное состояние — копия `getKeymapOverrides()`; правки
 * (сброс) живут в локальной карте и в слой настроек не пишутся. `null` в
 * карту не пишется: сброс — это удаление записи (ADR `c4ea4ea8`).
 *
 * **Клавиатура.** Собственных обработчиков `keydown` нет (сторож
 * `guard-keymap-single-point`): полный набор списка (↑/↓, Home/End, PgUp/PgDn,
 * Enter) из поля поиска передаёт мост `lib/ui/search-nav.ts`, правила движения
 * и активации — ядро `lib/ui/nav-core.ts` через компонент `lib/ui/list.ts`
 * (требование `54334971`, сторож `guard-list-nav`). Кнопка строки сама владеет
 * Enter/Space (общее правило вложенных контролов списка). Фокус остаётся в
 * поле поиска, текущая строка подсвечивается и объявляется
 * `aria-activedescendant`; после сброса строки фокус возвращается в поиск —
 * выключенная кнопка сброса иначе уронила бы его в `body`. Активация заголовка
 * группы фокус из раскрывашки не вытягивает: иначе повторный Enter уже не
 * переключил бы группу (WAI-ARIA disclosure). При непустом запросе поиска
 * `Ctrl+↑` группу не сворачивает — совпадения обязаны оставаться видимыми
 * (требование `c089b880`).
 *
 * **A11y.** Поле поиска — `combobox` (`aria-expanded`, `aria-controls` на
 * список, `aria-autocomplete`), строки — `option` в `listbox`. Строка
 * содержит кнопки назначения и сброса — они достижимы `Tab`; заголовки групп —
 * фокусируемые раскрывашки (`aria-expanded`).
 *
 * **Локализация.** Названия действий, контекстов и подгрупп классов — по
 * i18n-ключам записи реестра/каталога (`titleKey`, `scopeTitleKey`,
 * `shortcutEditor.class.*`, требования `9fbc6041`, `238aa693`); строки диалога
 * — из словаря. Литеральных названий в модуле нет.
 *
 * **Ранний визуальный срез.** Компонента новая, члена коллекции «Эталонные
 * компоненты GUI» нет: до визуальной приёмки заказчиком решение не
 * размножается. Временная точка входа для среза — `app.ts`
 * (`?shortcut-editor=1`, глобальная `__openShortcutEditor`), удаляется
 * задачей `23dc28a6`.
 */

import {
  GLOBAL_ACTION_SCOPE,
  allActions,
  type ActionClass,
  type RegisteredAction,
} from './action-registry.js';
import { showDialog } from './dialog.js';
import { div, span } from './dom.js';
import { t, type MessageKey } from './i18n.js';
import { getKeymapOverrides, type KeymapOverrides } from './keymap.js';
import { uiButton, iconButton } from './ui/button.js';
import { collapsibleSection, type CollapsibleSection } from './ui/collapsible.js';
import { emptyState } from './ui/empty-state.js';
import { fieldInput } from './ui/field.js';
import { renderIcon } from './ui/icon.js';
import { reconcileKeyed } from './ui/keyed-list.js';
import { createListNav, type ListNavAdapter, type ListNavHandle } from './ui/list.js';
import { footerErrorLine } from './ui/messages.js';
import { bindSearchNav } from './ui/search-nav.js';

/** Черновик карты переопределений: ключ — id действия, значение — сочетание. */
type DraftOverrides = Record<string, string | null>;

/** Публичные опции публичного входа редактора. */
export interface ShortcutEditorOptions {
  /**
   * Запрос назначения сочетания для действия (кнопка строки или Enter на
   * текущей строке). Поведение записи подключает задача `665c4cca`.
   */
  onRequestCapture?: (actionId: string) => void;
  /**
   * Сохранение черновика. Поведение записи карты подключает задача
   * `665c4cca`; не задано — диалог просто закрывается (каркас).
   */
  onSave?: (draft: KeymapOverrides, close: () => void) => void;
}

/** Модель строки списка: действие реестра в текущем состоянии черновика. */
interface RowModel {
  readonly kind: 'row';
  /** Ключ keyed-сверки и DOM-адрес строки. */
  readonly key: string;
  readonly id: string;
  readonly title: string;
  /** Действующие сочетания в виде для показа; пустая строка — «не назначено». */
  readonly chords: string;
  /** У действия есть пользовательское переопределение в черновике. */
  readonly custom: boolean;
  /** Группа строки (у «Глобальных» — подгруппа класса) — цель Ctrl+↑. */
  readonly groupKey: string;
}

/** Группа или подгруппа действий; строки — у листа, подгруппы — у «Глобальных». */
interface GroupModel {
  readonly kind: 'group';
  readonly key: string;
  readonly title: string;
  /** 1 — группа контекста/«Глобальные», 2 — подгруппа класса действий. */
  readonly level: 1 | 2;
  readonly groups: readonly GroupModel[];
  readonly rows: readonly RowModel[];
}

/** Порядок подгрупп класса у «Глобальных»: навигационные первыми. */
const GLOBAL_CLASS_ORDER: readonly ActionClass[] = ['navigation', 'text'];

/** Идентификатор списка в DOM — на него ссылается `aria-controls` поля. */
const LIST_ID = 'shortcut-editor-list';

/** Счётчик открытий: DOM-id строк уникальны между одновременно открытыми окнами. */
let editorSeq = 0;

/** Копия карты переопределений в изменяемый черновик. */
function copyOverrides(source: KeymapOverrides): DraftOverrides {
  const out: DraftOverrides = {};
  for (const [id, chord] of Object.entries(source)) out[id] = chord;
  return out;
}

/** Равны ли черновик и исходная карта (порядок ключей не важен). */
function sameDraft(a: Readonly<DraftOverrides>, b: Readonly<DraftOverrides>): boolean {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
}

/** Слова запроса: подстрочный поиск без учёта регистра, все слова обязательны. */
function searchWords(query: string): string[] {
  const trimmed = query.trim().toLocaleLowerCase();
  return trimmed === '' ? [] : trimmed.split(/\s+/);
}

/** Совпадает ли название действия со всеми словами запроса. */
function matchesTitle(title: string, words: readonly string[]): boolean {
  const haystack = title.toLocaleLowerCase();
  return words.every((word) => haystack.includes(word));
}

/** Действующие сочетания действия по черновику (переопределение вытесняет умолчания). */
function draftChords(action: RegisteredAction, draft: Readonly<DraftOverrides>): string[] {
  if (Object.prototype.hasOwnProperty.call(draft, action.id)) {
    const value = draft[action.id];
    return value === null || value === undefined ? [] : [value];
  }
  return [...action.defaultChords];
}

/** Модель строки действия. */
function rowModel(
  action: RegisteredAction,
  draft: Readonly<DraftOverrides>,
  groupKey: string,
): RowModel {
  const chords = draftChords(action, draft);
  return {
    kind: 'row',
    key: `action:${action.id}`,
    id: action.id,
    title: t(action.titleKey as MessageKey),
    chords: chords.length === 0 ? '' : chords.join(', '),
    custom: Object.prototype.hasOwnProperty.call(draft, action.id),
    groupKey,
  };
}

/** Подпись класса действия — она же название подгруппы «Глобальных». */
function classTitle(actionClass: ActionClass): string {
  return t(`shortcutEditor.class.${actionClass}` as MessageKey);
}

/**
 * Группы и строки списка: «Глобальные» первой (с подгруппами по классам
 * действий), дальше контексты в порядке появления в реестре; внутри группы —
 * порядок реестра. Фильтр не перегруппировывает строки, а пустые группы
 * убирает.
 */
function buildModel(
  query: string,
  draft: Readonly<DraftOverrides>,
): { groups: GroupModel[]; rows: RowModel[] } {
  const words = searchWords(query);
  const order: string[] = [];
  const byScope = new Map<string, { titleKey: string; actions: RegisteredAction[] }>();
  for (const action of allActions()) {
    let group = byScope.get(action.scope);
    if (group === undefined) {
      group = { titleKey: action.scopeTitleKey, actions: [] };
      byScope.set(action.scope, group);
      order.push(action.scope);
    }
    group.actions.push(action);
  }
  const ordered = order.includes(GLOBAL_ACTION_SCOPE)
    ? [GLOBAL_ACTION_SCOPE, ...order.filter((scope) => scope !== GLOBAL_ACTION_SCOPE)]
    : order;
  const groups: GroupModel[] = [];
  const rows: RowModel[] = [];
  for (const scope of ordered) {
    const scopeGroup = byScope.get(scope);
    if (scopeGroup === undefined) continue;
    const title = t(scopeGroup.titleKey as MessageKey);
    if (scope === GLOBAL_ACTION_SCOPE) {
      const subgroups: GroupModel[] = [];
      for (const actionClass of GLOBAL_CLASS_ORDER) {
        const subgroupKey = `group:${scope}/${actionClass}`;
        const classRows: RowModel[] = [];
        for (const action of scopeGroup.actions) {
          if (action.class !== actionClass) continue;
          const row = rowModel(action, draft, subgroupKey);
          if (!matchesTitle(row.title, words)) continue;
          classRows.push(row);
        }
        if (classRows.length === 0) continue;
        subgroups.push({
          kind: 'group',
          key: subgroupKey,
          title: classTitle(actionClass),
          level: 2,
          groups: [],
          rows: classRows,
        });
        rows.push(...classRows);
      }
      if (subgroups.length === 0) continue;
      groups.push({
        kind: 'group',
        key: `group:${scope}`,
        title,
        level: 1,
        groups: subgroups,
        rows: [],
      });
      continue;
    }
    const scopeRows: RowModel[] = [];
    for (const action of scopeGroup.actions) {
      const row = rowModel(action, draft, `group:${scope}`);
      if (!matchesTitle(row.title, words)) continue;
      scopeRows.push(row);
    }
    if (scopeRows.length === 0) continue;
    groups.push({
      kind: 'group',
      key: `group:${scope}`,
      title,
      level: 1,
      groups: [],
      rows: scopeRows,
    });
    rows.push(...scopeRows);
  }
  return { groups, rows };
}

/**
 * Видимые строки для навигации: строки свёрнутых групп (и подгрупп) скрыты.
 * При непустом запросе группы раскрыты принудительно — показываем все
 * совпадения, а не только из раскрытых групп.
 */
function visibleRowsOf(
  groups: readonly GroupModel[],
  collapsed: ReadonlySet<string>,
  filtering: boolean,
): RowModel[] {
  const out: RowModel[] = [];
  for (const group of groups) {
    if (!filtering && collapsed.has(group.key)) continue;
    out.push(...group.rows);
    for (const subgroup of group.groups) {
      if (!filtering && collapsed.has(subgroup.key)) continue;
      out.push(...subgroup.rows);
    }
  }
  return out;
}

/** DOM-id строки для `aria-activedescendant` (уникален в документе). */
function optionId(seq: number, actionId: string): string {
  return `shortcut-editor-${seq}-option-${actionId}`;
}

/** Запись построенной группы: компонент, его постоянное тело и подпись. */
interface GroupRecord {
  readonly section: CollapsibleSection;
  readonly body: HTMLElement;
  readonly title: HTMLElement | null;
}

/**
 * Открыть редактор сочетаний клавиш (публичный вход модуля). Диалог
 * модальный, роль L с фиксированной высотой (требование `13464c39`).
 */
export function openShortcutEditor(options: ShortcutEditorOptions = {}): void {
  editorSeq += 1;
  const seq = editorSeq;
  const listId = `${LIST_ID}-${seq}`;
  const initial = copyOverrides(getKeymapOverrides());
  let draft: DraftOverrides = copyOverrides(initial);
  let query = '';

  // Строка ошибки панели кнопок — требование 397c5a56: её покажет запись
  // черновика (задача 665c4cca), каркас уже отводит ей место в футере.
  const errorLine = footerErrorLine();

  const searchInput = fieldInput({
    placeholder: t('shortcutEditor.search'),
    ariaLabel: t('shortcutEditor.search'),
    onInput: (value) => {
      query = value;
      render();
    },
  });
  searchInput.setAttribute('role', 'combobox');
  searchInput.setAttribute('aria-expanded', 'true');
  searchInput.setAttribute('aria-autocomplete', 'list');
  searchInput.setAttribute('aria-controls', listId);
  searchInput.spellcheck = false;

  const searchRow = div('form-row');
  searchRow.append(searchInput);

  // Прокручиваемая область списка: `.admin-table-wrap` + `.list-dialog-body`
  // дают рамку и растяжение (существующие классы диалогов-списков).
  const scroll = div('admin-table-wrap');
  const list = div();
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('shortcutEditor.list'));
  const emptyHost = div();
  emptyHost.classList.add('hidden');
  scroll.append(list, emptyHost);

  const body = div('list-dialog-body');
  body.append(searchRow, scroll);

  /** Видимые строки текущей отрисовки — вход навигации списка. */
  let visibleRows: RowModel[] = [];
  /** Группы последней отрисовки — для пересчёта видимых строк при сворачивании. */
  let lastGroups: readonly GroupModel[] = [];
  /** Строки по id — для `elementOf` и обработки клика. */
  const rowsById = new Map<string, RowModel>();
  /** Свёрнутые группы/подгруппы (ключи `group:<scope>[/<class>]`). */
  const collapsedGroups = new Set<string>();
  /** Записи групп: корень секции → компонент, тело и узел подписи. */
  const groupRecords = new WeakMap<HTMLElement, GroupRecord>();

  const rowNodeId = (row: RowModel): string => optionId(seq, row.id);

  const elementOfRow = (row: RowModel): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${row.key}"]`);

  const groupNode = (key: string): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${key}"]`);

  const recordOf = (key: string): GroupRecord | null => {
    const node = groupNode(key);
    return node === null ? null : (groupRecords.get(node) ?? null);
  };

  /**
   * Привести тела групп к состоянию «свёрнуто/развёрнуто». При непустом
   * поиске группы раскрываются (иначе совпадение спрятано), при пустом —
   * возвращается свёрнутость, выбранная пользователем.
   */
  const applyExpansion = (groups: readonly GroupModel[], filtering: boolean): void => {
    const applyOne = (group: GroupModel): void => {
      const record = recordOf(group.key);
      if (record === null) return;
      const wantCollapsed = !filtering && collapsedGroups.has(group.key);
      if (record.section.collapsed() !== wantCollapsed) record.section.setCollapsed(wantCollapsed);
    };
    for (const group of groups) {
      applyOne(group);
      for (const subgroup of group.groups) applyOne(subgroup);
    }
  };

  /** Пересчитать видимые строки после сворачивания и переприменить выделение. */
  const syncVisibleRows = (): void => {
    visibleRows = visibleRowsOf(lastGroups, collapsedGroups, query.trim() !== '');
    rowsById.clear();
    for (const row of visibleRows) rowsById.set(row.id, row);
    nav.refresh();
  };

  /** Свернуть/развернуть группу программно (Ctrl+↑ на строке, клик по заголовку). */
  const setGroupCollapsed = (key: string, collapsed: boolean): void => {
    if (collapsed) collapsedGroups.add(key);
    else collapsedGroups.delete(key);
    const record = recordOf(key);
    if (record !== null && record.section.collapsed() !== collapsed) {
      record.section.setCollapsed(collapsed);
    }
    syncVisibleRows();
  };

  const adapter: ListNavAdapter<RowModel> = {
    entries: () => visibleRows,
    tokenOf: (row) => row.id,
    elementOf: (row) => elementOfRow(row),
    applyHighlight: (row) => {
      for (const node of list.querySelectorAll<HTMLElement>('.shortcut-editor-row')) {
        const isCurrent = row !== null && node.getAttribute('data-key') === row.key;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        node.classList.toggle('is-current', isCurrent);
      }
      if (row === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', rowNodeId(row));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, а текущая
    // строка видна и объявлена `aria-activedescendant`. Исключение — фокус на
    // заголовке группы: это фокусируемая раскрывашка (WAI-ARIA disclosure), и
    // навигация не должна вытягивать фокус из неё в поиск — иначе повторный
    // Enter/Space уже не переключит группу.
    focus: () => {
      if (document.activeElement?.closest('.group-header') != null) return;
      searchInput.focus();
    },
    onActivate: (row) => options.onRequestCapture?.(row.id),
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      if (node === null) return;
      const key = node.getAttribute('data-key') ?? '';
      if (!key.startsWith('action:')) return;
      const row = rowsById.get(key.replace(/^action:/, ''));
      if (row !== undefined) nav.setCurrent(row);
    },
    onCollapse: (row, collapsed) => {
      // Свёртка: текущая строка всегда в раскрытой группе, поэтому Ctrl+↑
      // сворачивает её группу (как свёрнутость узла дерева, стандарт b6b2821d).
      // Развернуть строкой нельзя — раскрытие делает заголовок группы
      // (клавиатурный disclosure `collapsibleSection`): событие не перехватываем.
      if (!collapsed) return false;
      // Во время поиска группы раскрыты принудительно (требование c089b880):
      // свёртка спрятала бы найденные строки, оставив навигацию по невидимым
      // узлам и `aria-activedescendant` на отсутствующем элементе. Заголовок в
      // этом режиме ведёт себя так же — отказываем, как и он.
      if (query.trim() !== '') return false;
      if (collapsedGroups.has(row.groupKey)) return false;
      setGroupCollapsed(row.groupKey, true);
      return true;
    },
  };

  const nav: ListNavHandle<RowModel> = createListNav<RowModel>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  /** Построить сворачиваемую группу на общем компоненте `collapsibleSection`. */
  const createGroupSection = (group: GroupModel): HTMLElement => {
    // Телом владеем мы: компонент только показывает/прячет этот узел, поэтому
    // строки не пересоздаются при повторном раскрытии (черновик и фокус целы).
    const bodyBox = div('shortcut-editor-group-body');
    // Ссылка на компонент для `onToggle`: во время поиска свёртка заголовка
    // не должна прятать найденные строки, поэтому она сразу отменяется.
    const sectionRef: { current: CollapsibleSection | null } = { current: null };
    const section = collapsibleSection({
      id: group.key,
      title: group.title,
      getCollapsed: () => collapsedGroups.has(group.key),
      onToggle: (collapsed) => {
        // Во время поиска совпадения всех групп обязаны быть видны: заголовок
        // остаётся раскрывашкой, но свёртка не прячет найденные строки.
        if (query.trim() !== '') {
          if (collapsed) sectionRef.current?.setCollapsed(false);
          return;
        }
        if (collapsed) collapsedGroups.add(group.key);
        else collapsedGroups.delete(group.key);
        syncVisibleRows();
      },
      classes: {
        root:
          group.level === 2
            ? 'shortcut-editor-group shortcut-editor-subgroup'
            : 'shortcut-editor-group',
        header: 'group-header',
        title: 'group-title',
        caret: 'group-caret',
        body: 'shortcut-editor-group-body',
      },
      body: bodyBox,
    });
    sectionRef.current = section;
    // Заголовок-раскрывашка — в Tab: Enter/Space сворачивает и разворачивает
    // группу (WAI-ARIA disclosure, прецедент `editor/group.ts`, задача 9f500b76).
    section.header.tabIndex = 0;
    section.root.setAttribute('role', 'group');
    section.root.setAttribute('aria-label', group.title);
    groupRecords.set(section.root, {
      section,
      body: bodyBox,
      title: section.header.querySelector<HTMLElement>('.group-title'),
    });
    return section.root;
  };

  const updateGroupNode = (node: HTMLElement, group: GroupModel): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    if (record.title !== null) record.title.textContent = group.title;
    node.setAttribute('aria-label', group.title);
  };

  /** Наполнить тело группы: подгруппы (у «Глобальных») или строки действий. */
  const renderGroupBody = (group: GroupModel, node: HTMLElement): void => {
    const record = groupRecords.get(node);
    if (record === undefined) return;
    if (group.groups.length > 0) {
      reconcileKeyed<GroupModel>(record.body, group.groups, {
        key: (subgroup) => subgroup.key,
        build: (subgroup) => createGroupSection(subgroup),
        update: (subgroupNode, subgroup) => updateGroupNode(subgroupNode, subgroup),
        equals: () => false,
      });
      for (const subgroup of group.groups) {
        const subgroupNode = record.body.querySelector<HTMLElement>(`[data-key="${subgroup.key}"]`);
        if (subgroupNode !== null) renderGroupBody(subgroup, subgroupNode);
      }
      return;
    }
    reconcileKeyed<RowModel>(record.body, group.rows, {
      key: (row) => row.key,
      build: (row) => renderRow(row),
      update: (rowNode, row) => updateRowNode(rowNode, row),
      equals: () => false,
    });
  };

  const renderRow = (row: RowModel): HTMLElement => {
    const node = div('form-row shortcut-editor-row');
    // `data-key` строке ставит `reconcileKeyed` по ключу модели — вручную не
    // дублируем, чтобы адрес строки задавался одним местом.
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    node.id = rowNodeId(row);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    const title = span(row.title, 'shortcut-editor-title');
    title.dataset['title'] = '';
    title.title = row.title;
    node.append(title);

    const chords = span('', 'shortcut-editor-chord');
    chords.dataset['chords'] = '';
    node.append(chords);

    const record = uiButton({
      label: t('shortcutEditor.record'),
      role: 'secondary',
      size: 's',
      onClick: () => options.onRequestCapture?.(row.id),
    });
    record.dataset['record'] = row.id;
    const reset = iconButton({
      icon: renderIcon('rotate-ccw'),
      title: t('shortcutEditor.resetRow'),
      role: 'ghost',
      size: 's',
      disabled: !row.custom,
      onClick: () => {
        if (!Object.prototype.hasOwnProperty.call(draft, row.id)) return;
        delete draft[row.id];
        render();
        // Кнопка сброса после перерисовки выключена, а сфокусированный
        // disabled-элемент теряет фокус (он уходит в body). Возвращаем фокус в
        // поле поиска — клавиатурный маршрут диалога продолжается оттуда
        // (замечание верификатора по кругу 1).
        searchInput.focus();
      },
    });
    reset.dataset['reset'] = row.id;
    node.append(record, reset);

    updateChords(chords, row);
    return node;
  };

  /** Текст сочетания: «не назначено» приглушено, пользовательское — жирным. */
  function updateChords(chords: HTMLElement, row: RowModel): void {
    chords.textContent = row.chords === '' ? t('shortcutEditor.chord.none') : row.chords;
    chords.classList.toggle('muted', row.chords === '');
    chords.classList.toggle('shortcut-editor-chord--custom', row.custom);
  }

  const updateRowNode = (node: HTMLElement, row: RowModel): void => {
    node.dataset['custom'] = row.custom ? 'true' : 'false';
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) {
      title.textContent = row.title;
      title.title = row.title;
    }
    const chords = node.querySelector<HTMLElement>('[data-chords]');
    if (chords !== null) updateChords(chords, row);
    const record = node.querySelector<HTMLButtonElement>('[data-record]');
    if (record !== null) record.textContent = t('shortcutEditor.record');
    const reset = node.querySelector<HTMLButtonElement>('[data-reset]');
    if (reset !== null) {
      reset.disabled = !row.custom;
      const resetTitle = t('shortcutEditor.resetRow');
      reset.title = resetTitle;
      reset.setAttribute('aria-label', resetTitle);
    }
    node.setAttribute('aria-selected', 'false');
  };

  function currentRow(): RowModel | null {
    return nav.current();
  }

  function render(): void {
    const model = buildModel(query, draft);
    lastGroups = model.groups;
    reconcileKeyed<GroupModel>(list, model.groups, {
      key: (group) => group.key,
      build: (group) => createGroupSection(group),
      update: (node, group) => updateGroupNode(node, group),
      // Подпись группы зависит от языка, строка — от черновика: структурного
      // равенства недостаточно (прецедент старого диалога).
      equals: () => false,
    });
    for (const group of model.groups) {
      const node = groupNode(group.key);
      if (node !== null) renderGroupBody(group, node);
    }
    const filtering = query.trim() !== '';
    // При поиске все совпадения обязаны быть видны — группы раскрываем.
    applyExpansion(model.groups, filtering);
    visibleRows = visibleRowsOf(model.groups, collapsedGroups, filtering);
    rowsById.clear();
    for (const row of visibleRows) rowsById.set(row.id, row);

    searchInput.setAttribute('aria-expanded', visibleRows.length > 0 ? 'true' : 'false');
    if (visibleRows.length === 0) {
      emptyHost.classList.remove('hidden');
      emptyHost.replaceChildren(
        emptyState({
          title: t('shortcutEditor.emptyTitle'),
          hint: t('shortcutEditor.emptyHint'),
        }),
      );
    } else {
      emptyHost.classList.add('hidden');
      emptyHost.replaceChildren();
    }

    const before = currentRow();
    nav.refresh();
    if (visibleRows.length > 0 && nav.current() === null) {
      const target =
        (before !== null ? visibleRows.find((row) => row.id === before.id) : undefined) ??
        visibleRows[0];
      nav.setCurrent(target ?? null);
    }
  }

  const unbindSearchNav = bindSearchNav(searchInput, {
    handleKey: (key, modifiers) => nav.handleKey(key, modifiers),
  });

  const saveDraft = (close: () => void): void => {
    if (options.onSave === undefined) {
      close();
      return;
    }
    options.onSave({ ...draft }, close);
  };

  showDialog({
    title: () => t('shortcutEditor.title'),
    size: 'l',
    fixedHeight: true,
    body,
    footerError: errorLine,
    buttons: [
      {
        label: () => t('shortcutEditor.resetAll'),
        keepOpen: true,
        onClick: () => {
          draft = {};
          render();
        },
      },
      { label: () => t('actions.cancel') },
      {
        label: () => t('actions.save'),
        primary: true,
        keepOpen: true,
        onClick: (close) => saveDraft(close),
      },
    ],
    dirty: {
      isDirty: () => !sameDraft(draft, initial),
      save: (close) => saveDraft(close),
    },
    onLangChange: () => {
      searchInput.placeholder = t('shortcutEditor.search');
      searchInput.setAttribute('aria-label', t('shortcutEditor.search'));
      list.setAttribute('aria-label', t('shortcutEditor.list'));
      render();
    },
    onClose: () => {
      unbindSearchNav();
      nav.destroy();
    },
  });

  render();
  // Начальный фокус каркас ставит в первое текстовое поле — поиск.
  searchInput.focus();
}
