/**
 * Редактор сочетаний клавиш — библиотечный модуль клиента (ТП «Редактор
 * сочетаний клавиш» `1efb393c`, ADR `2f920753`, элемент `2b84929e`, задача
 * `5d756190`, версия 0.17.1).
 *
 * **Роль.** Самостоятельный диалог настройки сочетаний для ВСЕХ действий
 * реестра (`lib/action-registry.ts`): группа «Глобальные» и подгруппы по
 * контекстам, поиск по локализованному названию и клавиатура списка. Своего
 * перечня команд модуль не ведёт — единственный источник данных реестр
 * (ADR `be74c7f2`); значения сочетаний — слой настроек (`getKeymapOverrides`)
 * через диспетчер `lib/keymap.ts`.
 *
 * **Границы задачи-каркаса.** Здесь группы, поиск и клавиатура списка. Режим
 * записи сочетания, конфликты, затенения и сохранение полной карты — задачи
 * `665c4cca` и `74ebd295`; открытие из приложения — задача `23dc28a6`.
 * Поэтому кнопка записи и «Сохранить» пока лишь проводят событие наружу через
 * {@link ShortcutEditorOptions} (без обработчика «Сохранить» закрывает диалог),
 * а сброс строки и «Сбросить все» меняют ТОЛЬКО черновик.
 *
 * **Черновик.** Начальное состояние — копия `getKeymapOverrides()`; правки
 * (сброс) живут в локальной карте и в слой настроек не пишутся. `null` в
 * карту не пишется: сброс — это удаление записи (ADR `c4ea4ea8`).
 *
 * **Клавиатура.** Собственных обработчиков `keydown` нет (сторож
 * `guard-keymap-single-point`): ↑/↓/Enter из поля поиска передаёт мост
 * `lib/ui/search-nav.ts`, правила движения и активации — ядро
 * `lib/ui/nav-core.ts` через компонент `lib/ui/list.ts` (требование
 * `54334971`, сторож `guard-list-nav`). Фокус остаётся в поле поиска,
 * текущая строка подсвечивается и объявляется `aria-activedescendant`.
 *
 * **A11y.** Поле поиска — `combobox` (`aria-expanded`, `aria-controls` на
 * список, `aria-autocomplete`), строки — `option` в `listbox`. Строка
 * содержит кнопки записи и сброса — они достижимы `Tab`.
 *
 * **Локализация.** Названия действий и контекстов — по i18n-ключам записи
 * реестра (`titleKey`, `scopeTitleKey`, требования `9fbc6041`, `238aa693`);
 * строки диалога — из словаря. Литеральных названий в модуле нет.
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
   * Запрос записи сочетания для действия (кнопка строки или Enter на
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
  readonly isGlobal: boolean;
  readonly actionClass: ActionClass | null;
  /** Действующие сочетания в виде для показа; пустая строка — «не назначено». */
  readonly chords: string;
  /** У действия есть пользовательское переопределение в черновике. */
  readonly custom: boolean;
}

/** Заголовок группы действий. */
interface GroupModel {
  readonly kind: 'group';
  readonly key: string;
  readonly title: string;
  readonly rows: RowModel[];
}

type FlatItem = RowModel | GroupModel;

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
function rowModel(action: RegisteredAction, draft: Readonly<DraftOverrides>): RowModel {
  const chords = draftChords(action, draft);
  const isGlobal = action.scope === GLOBAL_ACTION_SCOPE;
  return {
    kind: 'row',
    key: `action:${action.id}`,
    id: action.id,
    title: t(action.titleKey as MessageKey),
    isGlobal,
    actionClass: isGlobal ? (action.class ?? null) : null,
    chords: chords.length === 0 ? '' : chords.join(', '),
    custom: Object.prototype.hasOwnProperty.call(draft, action.id),
  };
}

/**
 * Группы и строки списка: «Глобальные» первой, дальше контексты в порядке
 * появления в реестре; внутри группы — порядок реестра. Фильтр не
 * перегруппировывает строки, а пустые группы убирает.
 */
function buildModel(
  query: string,
  draft: Readonly<DraftOverrides>,
): { groups: GroupModel[]; rows: RowModel[] } {
  const words = searchWords(query);
  const order: string[] = [];
  const byScope = new Map<string, { title: string; rows: RowModel[] }>();
  for (const action of allActions()) {
    let group = byScope.get(action.scope);
    if (group === undefined) {
      group = { title: t(action.scopeTitleKey as MessageKey), rows: [] };
      byScope.set(action.scope, group);
      order.push(action.scope);
    }
    const row = rowModel(action, draft);
    if (!matchesTitle(row.title, words)) continue;
    group.rows.push(row);
  }
  const ordered = order.includes(GLOBAL_ACTION_SCOPE)
    ? [GLOBAL_ACTION_SCOPE, ...order.filter((scope) => scope !== GLOBAL_ACTION_SCOPE)]
    : order;
  const groups: GroupModel[] = [];
  const rows: RowModel[] = [];
  for (const scope of ordered) {
    const group = byScope.get(scope);
    if (group === undefined || group.rows.length === 0) continue;
    const model: GroupModel = {
      kind: 'group',
      key: `group:${scope}`,
      title: group.title,
      rows: group.rows,
    };
    groups.push(model);
    rows.push(...group.rows);
  }
  return { groups, rows };
}

/** DOM-id строки для `aria-activedescendant` (уникален в документе). */
function optionId(seq: number, actionId: string): string {
  return `shortcut-editor-${seq}-option-${actionId}`;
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
  /** Строки по id — для `elementOf` и обработки клика. */
  const rowsById = new Map<string, RowModel>();

  const rowNodeId = (row: RowModel): string => optionId(seq, row.id);

  const elementOfRow = (row: RowModel): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="${row.key}"]`);

  const adapter: ListNavAdapter<RowModel> = {
    entries: () => visibleRows,
    tokenOf: (row) => row.id,
    elementOf: (row) => elementOfRow(row),
    applyHighlight: (row) => {
      for (const node of list.children) {
        if (node.getAttribute('role') !== 'option') continue;
        const isCurrent = row !== null && node.getAttribute('data-key') === row.key;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        (node as HTMLElement).style.backgroundColor = isCurrent ? 'var(--bg-active)' : '';
      }
      if (row === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', rowNodeId(row));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, а текущая
    // строка видна и объявлена `aria-activedescendant`.
    focus: () => searchInput.focus(),
    onActivate: (row) => options.onRequestCapture?.(row.id),
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      if (node === null) return;
      const id = node.getAttribute('data-key')?.replace(/^action:/, '') ?? '';
      const row = rowsById.get(id);
      if (row !== undefined) nav.setCurrent(row);
    },
  };

  const nav: ListNavHandle<RowModel> = createListNav<RowModel>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  const renderRow = (row: RowModel): HTMLElement => {
    const node = div('form-row');
    node.dataset['key'] = row.key;
    node.id = rowNodeId(row);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    const title = span(row.title);
    title.dataset['title'] = '';
    title.style.flex = '1 1 auto';
    title.style.minWidth = '0';
    title.style.overflow = 'hidden';
    title.style.textOverflow = 'ellipsis';
    title.style.whiteSpace = 'nowrap';
    node.append(title);

    const actionClass = span(
      row.isGlobal && row.actionClass !== null
        ? t(`shortcutEditor.class.${row.actionClass}` as MessageKey)
        : '',
      'muted',
    );
    actionClass.dataset['class'] = '';
    node.append(actionClass);

    const chords = span(row.chords === '' ? t('shortcutEditor.chord.none') : row.chords, 'muted');
    chords.dataset['chords'] = '';
    node.append(chords);

    const state = span(
      row.custom ? t('shortcutEditor.chord.custom') : t('shortcutEditor.chord.default'),
      'muted',
    );
    state.dataset['state'] = '';
    node.append(state);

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
        delete draft[row.id];
        render();
      },
    });
    reset.dataset['reset'] = row.id;
    node.append(record, reset);
    return node;
  };

  const updateRowNode = (node: HTMLElement, row: RowModel): void => {
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) title.textContent = row.title;
    const actionClass = node.querySelector<HTMLElement>('[data-class]');
    if (actionClass !== null) {
      actionClass.textContent =
        row.isGlobal && row.actionClass !== null
          ? t(`shortcutEditor.class.${row.actionClass}` as MessageKey)
          : '';
    }
    const chords = node.querySelector<HTMLElement>('[data-chords]');
    if (chords !== null) {
      chords.textContent = row.chords === '' ? t('shortcutEditor.chord.none') : row.chords;
    }
    const state = node.querySelector<HTMLElement>('[data-state]');
    if (state !== null) {
      state.textContent = row.custom
        ? t('shortcutEditor.chord.custom')
        : t('shortcutEditor.chord.default');
    }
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

  const renderGroup = (group: GroupModel): HTMLElement => {
    const node = div('muted');
    node.dataset['key'] = group.key;
    node.setAttribute('role', 'presentation');
    node.style.fontWeight = 'var(--font-weight-semibold)';
    node.style.marginTop = 'var(--space-2)';
    node.textContent = group.title;
    return node;
  };

  function currentRow(): RowModel | null {
    return nav.current();
  }

  function render(): void {
    const model = buildModel(query, draft);
    visibleRows = model.rows;
    rowsById.clear();
    for (const row of model.rows) rowsById.set(row.id, row);

    const flat: FlatItem[] = [];
    for (const group of model.groups) {
      flat.push(group);
      flat.push(...group.rows);
    }
    reconcileKeyed<FlatItem>(list, flat, {
      key: (item) => item.key,
      build: (item) => (item.kind === 'group' ? renderGroup(item) : renderRow(item)),
      update: (node, item) => {
        if (item.kind === 'row') updateRowNode(node as HTMLElement, item);
        else node.textContent = item.title;
      },
      // Строка зависит от черновика и режима, а не только от названия:
      // структурного равенства недостаточно (прецедент старого диалога).
      equals: () => false,
    });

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
