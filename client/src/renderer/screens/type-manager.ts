/**
 * Type catalogue management (L6 + L21 hierarchy, 08-ui-spec.md §8.4).
 *
 * Opened from the toolbar «Вид» menu:
 *  - «Типы мыслей» / «Типы связей» — a **tree** of types (root «основной тип»
 *    always expanded, other nodes collapsed; the root has no delete mark and
 *    is not assignable to thoughts/links): icon, name rendered with the
 *    type's own colours/font, short description. Both lists carry a
 *    «Количество» column (own record count; a group type shows the sum over
 *    its subtree, task «Улучшить диалог редактирования типов мыслей и
 *    связей»), a name-search row (matches + their ancestor chains stay
 *    visible, branches auto-expand) and — thought types only, being the deep
 *    hierarchy — «Свернуть все»/«Развернуть все». «Добавить» opens the
 *    editor, each row has a delete button (the server rejects deleting the
 *    root or a type that still has subordinate types). Deleting a used type
 *    is forced: thoughts/links keep existing with `type_id = null`, and the
 *    type's property bindings are dropped server-side (stored values become
 *    values-outside-type).
 *
 * Type editors (task «Улучшить диалог редактирования типов мыслей и связей»)
 * are one and the same staged form for a NEW and an EXISTING type: icon,
 * colours/font (or line style), parent, description, comment template and
 * the own property bindings are editable right away, nothing is inert, and
 * nothing touches the server until «Применить и закрыть» is pressed.
 * «Отмена» (also Esc/×/backdrop) closes the dialog discarding the whole
 * draft. Reparenting is validated as before: the parent picker filters
 * cycles/depth client-side and the server rejects a type in use, cycles and
 * nesting past 4 levels.
 *
 * Property sections (since 0.6.5):
 *  - «Свойства типа» — the type's own BINDINGS to the network property
 *    registry, staged in a local draft (`type-property-draft.ts`): the
 *    editor attaches existing registry properties or creates new ones, and
 *    on existing bindings it toggles `required` and reorders rows with the
 *    shared row-reorder component (DnD over the whole row, Alt+↑/↓, context
 *    menu). All edits
 *    are local until the editor's «Применить и закрыть» reconciles them
 *    with the server (unbinds first, then attaches/creates, then `set-role`
 *    patches, one trailing reorder). The property's NATURE (name, value
 *    type, config, description) is NOT editable here — it is shared by every
 *    type that binds it and lives in the registry; the table's «✎» button
 *    jumps to the property manager dialog with a banner warning about the
 *    network-wide impact.
 *  - «Унаследованные свойства» — bindings inherited from the ancestors. The
 *    default value of a binding is editable right in the table (0.8.2, ADR
 *    «дефолт свойства живёт на привязке»): filled = the default of THIS
 *    binding, empty = the common value of the binding's side (tooltip in the
 *    empty cell); clearing the field resets the override. No
 *    «(общее)»/«частное»/«сбросить» modes. Черновик дефолтов пишется одним
 *    набором `setPropertyDefaultOverride` на «Применить и закрыть», как и
 *    остальные правки вкладки. The description override keeps its own small
 *    dialog with an explicit «Применить» and writes immediately.
 *    `required` is NOT editable on inherited bindings — it belongs to the
 *    type that attached the binding, the inherited view is a preview of the
 *    effective value. For a type that is still being created the section
 *    previews what the picked parent will pass down.
 *
 * Link-type editor: forward/reverse names, palette (line-style dialog, type mode —
 * a reset inherits the parent's style since L21), description and the same
 * property sections (link types gained a property table in L21).
 */

import type {
  EffectiveTypeProperty,
  IconKind,
  LinkPropertySide,
  LinkType,
  PropertyConfig,
  PropertyDefinition,
  PropertyValueType,
  ThoughtType,
  ThoughtTypeInput,
  ThoughtTypeUpdateInput,
  TypeOwnerType,
} from '@etn/shared';
import { t } from '../lib/i18n.js';
import { menuAction, showMenuAt, type MenuItem } from '../lib/menu.js';
import { buildLinkValueEditor, buildValueEditor, linkAllowedTypeIds } from '../editor/value-editor.js';
import { typeNameKey, EtnError, UI_STATE_KEY } from '@etn/shared';

import { requireNetworkId, scheduleRefresh } from '../app.js';
// Иконки превью типов — каноном общей фабрики облачка (пилюля типа — не
// мысль, но использует тот же единый канон).
import { applyThoughtIcon } from '../lib/thought-cloud.js';
import { confirmDialog, errorDialog, raiseOpenDialog, showDialog, type DialogButton } from '../lib/dialog.js';
import { div, el, errText, setTooltip, span, applyFontFlags } from '../lib/dom.js';
import { footerErrorLine, operationError, type ErrorAddress, type FooterErrorLine } from '../lib/ui/messages.js';
import { loadingState } from '../lib/ui/empty-state.js';
import { svgIcon } from '../lib/ui/icon.js';
import { etn } from '../lib/etn.js';
import {
  acquireOrShowBlocked,
  blockedByLockMessage,
  lockHandleFromOutcome,
  releaseHeld,
  subscribeForeignLockState,
  type LockHandle,
} from '../lib/lock-guard.js';
import { blockEditingSurface, unblockEditingSurface } from '../lib/lock-surface.js';
import {
  MAX_TYPE_DEPTH,
  aggregateTypeCounts,
  findRootType,
  orderedTypeRows,
  resolveLinkTypeVisual,
  resolveThoughtTypeVisual,
  subtreeTypeIds,
  typeChainOf,
  typeDepth,
  subtreeHeight,
} from '../lib/type-tree.js';
import { createTree, TREE_LABEL_CLASS, type TreeItem } from '../lib/ui/tree.js';
import { bindSearchNav } from '../lib/ui/search-nav.js';
import { createListNav, type ListNavHandle } from '../lib/ui/list.js';
import { createRowReorder, rowReorderMenuItems, type RowReorderHandle } from '../lib/row-reorder.js';
import { collapsibleSection } from '../lib/ui/collapsible.js';
import { uiSplitter } from '../lib/ui/splitter.js';
import {
  TYPE_EDITOR_SPLIT_DEFAULT,
  formDirty,
  parseTypeEditorSplit,
  splitRatioFromPx,
} from '../lib/pure.js';
import { buildEntityCombo, normalizeParentTypeId, type EntityOption } from '../lib/entity-picker.js';
// Локальные уведомления открытого редактора об изменении набора свойств типа
// (ошибка 74b94c26), самого типа (8dd5dfed) и его удаления (7dfad7d4): своё
// realtime-эхо приходит асинхронно (B1) (G8 applier).
import {
  notifyTypeChanged,
  notifyTypeDefinitionsChanged,
  typeDeletedFacts,
  typeUpdateFacts,
} from '../lib/type-definitions.js';
import {
  cacheAttachedRegistryRow,
  canReorderBinding,
  draftPropertiesFrom,
  nextDraftPropertyId,
  opToAttachInput,
  planPropertyDiff,
  reorderDraftRows,
  type DraftProperty,
} from '../lib/type-property-draft.js';
import {
  defaultLinkValues,
  emptyDefaultHint,
  isEmptyDefault,
  linkDefaultPayload,
  openPropertyManagerEditor,
  scalarDefaultPayload,
  type RegistryRow,
} from './property-manager.js';
import {
  buildPropertyList,
  buildPropertyListRows,
  ensurePropertyLinkTypes,
  rowBlockReason,
  type PropertyListRow,
} from '../lib/property-list.js';
import { buildViewsTab } from './thought-type/views-tab.js';
// Контракт панели объединённого диалога каталога (задача 979761cd) —
// импорт только типа: в рантайме цикл не возникает (композитор импортирует
// эту панель значением).
import type { CataloguePanel } from './type-catalogue.js';
import { store } from '../state.js';
import { renderNewTypeHint } from '../lib/type-editor-hints.js';
import { showIconDialog, type IconPickOutcome } from '../editor/icon-dialog.js';
import { createMarkdownField } from '../editor/markdown-field.js';
import { showThoughtStyleDialog } from '../editor/style-dialog.js';
import { renderMarkdown } from '@etn/markdown';
import { buildMetadataRows, type MetadataFields } from '../lib/metadata.js';
import { iconButton, uiButton } from '../lib/ui/button.js';
import { fieldInput, fieldTextarea } from '../lib/ui/field.js';
import { choiceControl } from '../lib/ui/choice-row.js';
import { FIELD_CLASS } from '../lib/ui/field.js';

/** Human-readable property value-type labels. */
const VALUE_TYPE_LABELS: Record<PropertyValueType, string> = {
  get text() {
    return t('valueEditor.row');
  },
  get number() {
    return t('valueEditor.number');
  },
  get date() {
    return t('valueEditor.date');
  },
  get bool() {
    return t('typeManager.bool.bulevo');
  },
  get url() {
    return t('propertyList.url.urlSaytFile');
  },
  get link() {
    return t('clipboard.link');
  },
  // Legacy (миграция 040): в живой БД таких свойств не остаётся, но в
  // типах маркер оставлен для компиляции тестов и импорта архивов.
  get thought_ref() {
    return t('typeManager.thought_ref.linkRefThoughtLegacy');
  },
  // Кросс-сетевая ссылка (задача 7849008a).
  get cross_network_ref() {
    return t('propertyList.cross_network_ref.krossSetevayaLinkRef');
  },
  // Ссылка на публикацию (0.11.1, задача f37b468d).
  get publication() {
    return t('propertyList.publication.publication');
  },
};

/** CSS-класс текущей (выделенной с клавиатуры) строки таблицы привязок. */
const BINDING_ROW_CURRENT_CLASS = 'prop-row-current';

/** Reloads the thought-type catalogue (selects and cloud styles read it). */
async function refreshThoughtTypes(): Promise<void> {
  const networkId = requireNetworkId();
  store.update({ thoughtTypes: await etn.types.listThoughtTypes(networkId) });
}

/** Applies a type's own colours/font flags to an element (list name cells). */
function applyTypeStyle(
  target: HTMLElement,
  t: Pick<ThoughtType, 'fg_color' | 'bg_color' | 'font_bold' | 'font_italic' | 'font_underline' | 'font_strike'>,
): void {
  if (t.fg_color !== null) target.style.color = t.fg_color;
  if (t.bg_color !== null) target.style.background = t.bg_color;
  applyFontFlags(target, {
    bold: t.font_bold ?? false,
    italic: t.font_italic ?? false,
    underline: t.font_underline ?? false,
    strike: t.font_strike ?? false,
  });
}

/** Shape of the staged thought-type draft — the editable fields the new-type
 *  dialog applies on «Применить и закрыть». */
export interface ThoughtTypeDraft {
  name: string;
  parent_id: string | null;
  description: string;
  icon: string | null;
  icon_kind: IconKind;
  /** Цвет символа иконки (HEX или `null`), задача 4105bd6a. */
  icon_color?: string | null;
  fg_color: string | null;
  bg_color: string | null;
  font_bold: boolean | null;
  font_italic: boolean | null;
  font_underline: boolean | null;
  font_strike: boolean | null;
}

/**
 * Builds the minimal `POST /thought-types` payload from the staged draft
 * (regression for 0ab4749b — `font_bold должен быть логическим значением`).
 *
 * The server treats `font_*` / `fg_color` / `bg_color` / `icon` as
 * `null`-or-value (`null` — inherit from parent), and `font_*` are
 * `boolean | null` on the wire. Sending `null` for an untouched field IS
 * legal, but the minimal payload keeps the create free of obvious
 * `null on first sight` noise and avoids the historical regression of
 * accidentally pushing the dialog's initial `null` defaults through the
 * route layer. Each field is included only when it differs from the
 * create-time default.
 */
export function buildCreateTypeInput(
  draft: ThoughtTypeDraft,
  descriptionRaw: string,
  nextTemplate: string | null,
): ThoughtTypeInput {
  const input: ThoughtTypeInput = { name: draft.name };
  if (draft.parent_id !== null) input.parent_id = draft.parent_id;
  const descriptionValue = descriptionRaw.trim() === '' ? null : descriptionRaw.trim();
  if (descriptionValue !== null) input.description = descriptionValue;
  if (draft.icon !== null) {
    input.icon = draft.icon;
    input.icon_kind = draft.icon_kind;
  }
  if (draft.icon_color !== undefined && draft.icon_color !== null) {
    input.icon_color = draft.icon_color;
  }
  if (draft.fg_color !== null) input.fg_color = draft.fg_color;
  if (draft.bg_color !== null) input.bg_color = draft.bg_color;
  if (draft.font_bold !== null) input.font_bold = draft.font_bold;
  if (draft.font_italic !== null) input.font_italic = draft.font_italic;
  if (draft.font_underline !== null) input.font_underline = draft.font_underline;
  if (draft.font_strike !== null) input.font_strike = draft.font_strike;
  if (nextTemplate !== null) input.comment_template_md = nextTemplate;
  return input;
}

/**
 * Builds the minimal `PATCH /thought-types/{id}` payload from the staged draft:
 * only the fields that actually differ from the last server-side state go out
 * (If-Match uses that state's version). Consistent with
 * {@link buildCreateTypeInput}: the trimmed description and the template are
 * normalised to `null` when empty, so an emptied field clears the value.
 *
 * Used by BOTH save paths of the editor — «Записать» (save, stay open) and
 * «Применить и закрыть»: the two differ only in whether the dialog closes,
 * the payload is identical.
 */
export function buildTypePatchInput(
  current: ThoughtType,
  draft: ThoughtTypeDraft,
  descriptionRaw: string,
  nextTemplate: string | null,
): ThoughtTypeUpdateInput {
  const input: ThoughtTypeUpdateInput = {};
  const name = draft.name.trim();
  if (name !== current.name) input.name = name;
  if (draft.parent_id !== (current.parent_id ?? null)) input.parent_id = draft.parent_id;
  if (draft.icon !== current.icon) {
    input.icon = draft.icon;
    input.icon_kind = draft.icon_kind;
  }
  if (draft.icon_color !== undefined && draft.icon_color !== (current.icon_color ?? null)) {
    input.icon_color = draft.icon_color;
  }
  if (draft.fg_color !== current.fg_color) input.fg_color = draft.fg_color;
  if (draft.bg_color !== current.bg_color) input.bg_color = draft.bg_color;
  if (draft.font_bold !== current.font_bold) input.font_bold = draft.font_bold;
  if (draft.font_italic !== current.font_italic) input.font_italic = draft.font_italic;
  if (draft.font_underline !== current.font_underline) input.font_underline = draft.font_underline;
  if (draft.font_strike !== current.font_strike) input.font_strike = draft.font_strike;
  const description = descriptionRaw.trim() === '' ? null : descriptionRaw.trim();
  if (description !== (current.description ?? null)) input.description = description;
  if (nextTemplate !== (current.comment_template_md ?? null)) {
    input.comment_template_md = nextTemplate;
  }
  return input;
}

/**
 * Свежая серверная версия типа мысли — для PATCH /thought-types/{id} с
 * `If-Match`. За время сессии редактора тип могли поправить извне
 * (realtime-эхо до `current` ещё не дошло) или из самого редактора
 * (вложенное создание свойства с привязкой к этому типу через диалог
 * свойства поднимает версию через `touchType`, ошибка 5bcfa04b). Прецедент
 * — `syncLinkTypeParent` в property-manager (33fdffb): GET перед PATCH;
 * снимок остаётся запасным источником, если GET не удался (сеть/race).
 * Конфликт остаётся только для реальной конкурентной правки полей извне.
 *
 * Экспортирована ради юнит-теста: регрессия 5bcfa04b должна убедиться, что
 * устаревший снимок `current.version` не перекрывает свежую серверную
 * версию.
 */
export async function readFreshTypeVersion(
  networkId: string,
  typeId: string,
  fallback: number,
): Promise<number> {
  try {
    const fresh = await etn.types.getThoughtType(networkId, typeId);
    return fresh.version;
  } catch {
    return fallback;
  }
}

/**
 * Свежий снимок типа мысли с сервера — после серии вложенных операций
 * (`props.applyChanges` мог поднять версию через `touchType` на каждый
 * attach/update/remove привязки или её дефолта). Если GET не удался — на
 * снимке остаётся прежний `current`; следующий apply всё равно прочитает
 * свежую версию через {@link readFreshTypeVersion} перед PATCH. Экспортирована
 * ради юнит-теста.
 */
export async function readFreshTypeSnapshot(
  networkId: string,
  previous: ThoughtType,
): Promise<ThoughtType> {
  try {
    return await etn.types.getThoughtType(networkId, previous.id);
  } catch {
    return previous;
  }
}

/**
 * Ids of the ancestors that must be expanded for the row of `typeId` to be
 * visible in a type tree. The edited type itself is excluded (its own row is
 * shown once its ancestors are open). Used by the type list to reveal the
 * «current row» right after a save (ошибка 51732f9b): a freshly created type
 * under a collapsed parent was otherwise invisible and had to be searched for.
 */
export function typeRowRevealIds(
  types: readonly ThoughtType[],
  typeId: string | null,
): string[] {
  return typeChainOf(types, typeId)
    .slice(1)
    .map((t) => t.id);
}

/**
 * План удаления типа мысли вместе с поддеревом (ошибка d4802371): какие типы
 * уйдут и что спросить у пользователя.
 *
 * Поддерево считается по ВСЕМУ каталогу типов, а не по прямым детям: сервер с
 * `force` уносит и внуков. Для типа-листа остаётся прежний текст подтверждения.
 */
export interface TypeDeletePlan {
  /** id поддерева, начиная с запрошенного типа. */
  ids: string[];
  /** Текст подтверждения (ключ `thoughtTypes.deleteConfirm*`). */
  message: string;
}

/** Построить {@link TypeDeletePlan} по каталогу типов. */
export function planTypeDelete(types: readonly ThoughtType[], type: ThoughtType): TypeDeletePlan {
  const ids = [...subtreeTypeIds(types, type.id)];
  const descendants = ids.length - 1;
  return {
    ids,
    message:
      descendants === 0
        ? t('thoughtTypes.deleteConfirm', type.name)
        : t('thoughtTypes.deleteConfirmWithChildren', [type.name, descendants]),
  };
}

/**
 * Удалить тип мысли с поддеревом (ошибка d4802371): подтверждение с числом
 * потомков → `DELETE …?force=1` → перечитать каталог → локально уведомить об
 * исчезновении КАЖДОГО типа поддерева (открытая сущность может иметь тип-
 * потомок; раньше уведомлялся только корень).
 *
 * Возвращает план удаления или `null`, если пользователь отказался. Ошибки
 * запроса пробрасываются — их показывает вызывающий.
 */
export async function deleteThoughtTypeSubtree(
  networkId: string,
  type: ThoughtType,
  types: readonly ThoughtType[],
): Promise<TypeDeletePlan | null> {
  const plan = planTypeDelete(types, type);
  const ok = await confirmDialog(t('thoughtTypes.delete'), plan.message, true);
  if (!ok) return null;
  await etn.types.removeThoughtType(networkId, type.id, type.version, true);
  // Каталог перечитываем ДО уведомлений: подписчики читают уже свежий store
  // без удалённых типов (`typeDeletedFacts`).
  await refreshThoughtTypes();
  for (const id of plan.ids) {
    notifyTypeChanged(typeDeletedFacts({ ownerType: 'thought_type', ownerId: id }));
  }
  return plan;
}

// ---------------------------------------------------------------------------
// Type tree rows for the catalogue dialog (L21) — единый компонент
// `lib/ui/tree.ts` над данными `lib/type-tree.ts` (задача d1c15a2d,
// требование 0086037c): своего рендера строк/каретки/отступа в экране нет.
// ---------------------------------------------------------------------------

/** Узел дерева типов для общего компонента `lib/ui/tree`. */
interface TypeTreeItem extends TreeItem {
  type: ThoughtType;
}

/** Строки дерева типов мыслей из каталога (данные `orderedTypeRows`). */
function typeTreeItems(types: readonly ThoughtType[]): TypeTreeItem[] {
  return orderedTypeRows(types).map((row) => ({
    id: row.type.id,
    parentId: row.type.parent_id,
    hasChildren: row.hasChildren,
    filterText: row.type.name,
    type: row.type,
  }));
}

// ---------------------------------------------------------------------------
// Thought types: tree list + editor
// ---------------------------------------------------------------------------

/**
 * Собирает панель списка «Типы мыслей» объединённого диалога каталога
 * (задача 979761cd, `screens/type-catalogue.ts`). До 0.10.2 это был отдельный
 * диалог (`showThoughtTypesDialog`); тело, дерево, поиск, кнопки и редактор —
 * те же, изменилась только точка монтирования: панель отдаётся вкладке и
 * получает фокус от каркаса объединённого диалога.
 */
export function buildThoughtTypesPanel(): CataloguePanel {
  const networkId = requireNetworkId();
  const tableWrap = div('admin-table-wrap');
  const body = div('form-stack list-dialog-body');

  // Правило 1 требования 11ddd910: поле горячего поиска — ПЕРВАЯ строка
  // диалога, над списком и строкой управления; плейсхолдер — из словаря.
  const searchRow = div('form-row type-list-search');
  const searchInput = fieldInput() as HTMLInputElement;
  searchInput.type = 'text';
  searchInput.placeholder = t('actions.search');
  searchRow.append(searchInput);

  // Правило 2 требования 11ddd910: строка управления НАД списком (под
  // поиском) — только допустимые для списка кнопки. «Изменить», «Удалить» и
  // «Копировать» действуют на ТЕКУЩУЮ строку и погасают без неё (см.
  // `updateButtons`); «Свернуть все»/«Развернуть все» управляют видом дерева,
  // а не элементами списка, поэтому стоят в конце ряда.
  const toolbar = div('form-row type-list-toolbar');
  const addBtn = uiButton({
    label: t('thoughtTypes.add'),
    role: 'secondary',
    size: 's',
    title: t('thoughtTypes.addHint'),
    onClick: () => showThoughtTypeEditor(null, onChanged),
  });
  const editBtn = uiButton({
    label: t('listActions.edit'),
    role: 'secondary',
    size: 's',
    title: t('listActions.editHint'),
    disabled: true,
    onClick: () => {
      const item = currentItem();
      if (item !== undefined) showThoughtTypeEditor(item.type, onChanged);
    },
  });
  const deleteBtn = uiButton({
    label: t('actions.delete'),
    role: 'secondary',
    size: 's',
    title: t('listActions.deleteHint'),
    disabled: true,
    onClick: () => {
      const item = currentItem();
      // Корневой тип неудалим (сервер отвергает) — кнопка для него погашена.
      if (item !== undefined && !item.type.is_root) void removeRow(item.type);
    },
  });
  const copyBtn = uiButton({
    label: t('listActions.copy'),
    role: 'secondary',
    size: 's',
    title: t('listActions.copyHint'),
    disabled: true,
    onClick: () => {
      tree.copyCurrent();
    },
  });
  const collapseBtn = uiButton({
    label: t('thoughtTypes.collapseAll'),
    role: 'secondary',
    size: 's',
    title: t('thoughtTypes.collapseAll'),
    onClick: () => collapseAll(),
  });
  const expandBtn = uiButton({
    label: t('thoughtTypes.expandAll'),
    role: 'secondary',
    size: 's',
    title: t('thoughtTypes.expandAll'),
    onClick: () => expandAll(),
  });
  toolbar.append(addBtn, editBtn, deleteBtn, copyBtn, collapseBtn, expandBtn);

  // Состояние загрузки/ошибки живёт рядом с деревом: сам список рисует общий
  // компонент `lib/ui/tree.ts`, а статус его скрывает на время запроса.
  const status = div('muted hidden');
  let searchQuery = '';
  // Last loaded catalogue — tree toggles/search re-render from this cache,
  // without a network round-trip and without the «Загрузка…» placeholder, so
  // expanding/collapsing/typing does not flicker or jump the scroll position.
  let cachedTypes: ThoughtType[] | null = null;
  let cachedCounts: Record<string, number> | null = null;
  // Текущий каталог и агрегированные счётчики — читаются рендером строк.
  let currentTypes: readonly ThoughtType[] = [];
  let currentAggregated: Record<string, number> = {};
  // Первичное раскрытие (root expanded, остальное свёрнуто) — один раз за диалог.
  let expansionInitialized = false;
  // «Текущая строка» списка: тип, который пользователь только что
  // отредактировал (или создал) в открытом отсюда редакторе. Строка
  // подсвечивается, её цепочка родителей разворачивается, и список
  // прокручивается к ней — иначе новый тип приходилось искать вручную
  // (ошибка 51732f9b).
  let currentRowId: string | null = null;

  // Редактор сообщает id записанного типа («Применить и закрыть» и «Записать»)
  // вторым аргументом — он и становится текущей строкой.
  const onChanged = (appliedTypeId?: string): void => {
    if (appliedTypeId !== undefined) currentRowId = appliedTypeId;
    void reload();
  };

  /** Текущий элемент дерева — на него действуют «Изменить»/«Удалить»/«Копировать». */
  function currentItem(): TypeTreeItem | undefined {
    return currentItems.find((item) => item.id === currentRowId);
  }

  /** Гасит кнопки текущей строки, когда строки нет (или это неудалимый корень). */
  function updateButtons(): void {
    const item = currentItem();
    editBtn.disabled = item === undefined;
    deleteBtn.disabled = item === undefined || item.type.is_root;
    copyBtn.disabled = item === undefined;
  }

  // Единое дерево списков (задача d1c15a2d, требование 0086037c): каретка,
  // отступ, флажок-колонки и клавиатура — его; экран задаёт данные, визуал
  // типа и действия строки. Строки — из словаря локализации.
  let currentItems: TypeTreeItem[] = [];

  /** Пункты контекстного меню строки дерева типов (правило 8 требования
   *  11ddd910): «Изменить», «Копировать», «Удалить» (кроме корня) и
   *  «Развернуть/Свернуть» у ветви. Строятся из общего словаря `lib/menu.ts`. */
  function rowMenuItems(item: TypeTreeItem): MenuItem[] {
    const items: MenuItem[] = [
      menuAction(t('listActions.edit'), () => showThoughtTypeEditor(item.type, onChanged)),
      menuAction(t('listActions.copy'), () => {
        tree.setCurrentId(item.id);
        tree.copyCurrent();
      }),
    ];
    if (!item.type.is_root) {
      items.push(
        menuAction(t('actions.delete'), () => void removeRow(item.type), { danger: true }),
      );
    }
    if (item.hasChildren ?? false) {
      const open = tree.isExpanded(item.id);
      items.push(
        menuAction(open ? t('listActions.collapse') : t('listActions.expand'), () => {
          tree.setExpanded(item.id, !open);
        }),
      );
    }
    return items;
  }

  const tree = createTree<TypeTreeItem>({
    items: () => currentItems,
    ariaLabel: t('thoughtTypes.title'),
    treeColumnHeader: t('thoughtTypes.col.name'),
    emptyText: t('thoughtTypes.empty'),
    emptyHint: t('thoughtTypes.emptyHint'),
    rowClass: (item) => (item.type.is_root ? 'type-tree-root' : undefined),
    // Правило 6 требования 11ddd910 (список, не выбор): клик только ставит
    // строку текущей, редактор открывают двойной клик и Enter (onActivate).
    onDblActivate: (item) => showThoughtTypeEditor(item.type, onChanged),
    onActivate: (item) => showThoughtTypeEditor(item.type, onChanged),
    // Текущая строка правит состояние кнопок управления (правило 2).
    onCurrentChange: (id) => {
      currentRowId = id;
      updateButtons();
    },
    // Кнопка «Копировать» и Ctrl+C: текущая строка в буфер обмена.
    copyText: (item) =>
      [item.type.name, item.type.description ?? '', String(currentAggregated[item.id] ?? 0)].join(
        '\t',
      ),
    // Правило 8 требования 11ddd910: команды над строкой доступны из её
    // контекстного меню (построчного крестика удаления в строке больше нет).
    rowMenu: (item) => rowMenuItems(item),
    columns: [
      {
        key: 'comment',
        header: t('thoughtTypes.col.comment'),
        width: '280px',
        // Полный текст отдаём подписи-ячейке: визуально строка обрезается
        // многоточием, полный — в подсказке `title` (ошибка d866bc65).
        render: (item) => item.type.description ?? '',
      },
      {
        key: 'count',
        header: t('thoughtTypes.col.count'),
        width: '6rem',
        align: 'end',
        render: (item) => String(currentAggregated[item.id] ?? 0),
      },
    ],
    renderContent: (item) => {
      // L21: the row shows the EFFECTIVE look — a subordinate type renders
      // with the icon/colours/font inherited from its ancestors.
      const visual = resolveThoughtTypeVisual(currentTypes, item.type.id);
      const icon = span('', 'mini-icon');
      applyThoughtIcon(icon, {
        icon: visual.icon,
        icon_kind: visual.icon_kind,
        type_id: null,
        icon_color: visual.icon_color,
      });
      const name = span(item.type.name, `type-list-name ${TREE_LABEL_CLASS}`);
      name.title = item.type.name;
      applyTypeStyle(name, {
        fg_color: visual.fg_color,
        bg_color: visual.bg_color,
        font_bold: visual.font_bold ?? false,
        font_italic: visual.font_italic ?? false,
        font_underline: visual.font_underline ?? false,
        font_strike: visual.font_strike ?? false,
      });
      return [icon, name];
    },
  });
  tableWrap.append(status, tree.root);
  // Правила 1–2 требования 11ddd910: поиск (первая строка), под ним
  // управление, затем список.
  body.append(searchRow, toolbar, tableWrap);

  async function reload(useCache = false): Promise<void> {
    const scrollTop = tableWrap.scrollTop;
    let types: ThoughtType[];
    let counts: Record<string, number>;
    if (useCache && cachedTypes !== null && cachedCounts !== null) {
      types = cachedTypes;
      counts = cachedCounts;
    } else {
      status.replaceChildren(el('span', 'muted', t('common.loading')));
      status.classList.remove('hidden');
      tree.root.classList.add('hidden');
      try {
        [types, counts] = await Promise.all([
          etn.types.listThoughtTypes(networkId),
          etn.types.getThoughtTypeCounts(networkId),
        ]);
      } catch (err) {
        status.replaceChildren(operationError(err));
        return;
      }
      cachedTypes = types;
      cachedCounts = counts;
    }
    currentTypes = types;
    currentAggregated = aggregateTypeCounts(types, counts);
    // L21: the root type is always expanded; everything else starts collapsed.
    if (!expansionInitialized) {
      tree.collapseAll(types.filter((t) => t.is_root).map((t) => t.id));
      expansionInitialized = true;
    }
    currentItems = typeTreeItems(types);
    status.classList.add('hidden');
    tree.root.classList.remove('hidden');
    // Поиск и данные списка — состояние общего компонента (задача d1c15a2d):
    // совпадения с цепочкой предков, автораскрытие ветвей.
    tree.setFilter(searchQuery);
    tree.setItems(currentItems);
    // Правило 7 требования 11ddd910: текущая строка (только что записанный
    // тип) обязана быть видна и список позиционируется на ней — цепочка
    // родителей раскрывается, прокрутку делает фасад (revealRow). Иначе после
    // создания типа с нестандартным родителем строку пришлось бы искать
    // вручную (ошибка 51732f9b).
    if (currentRowId !== null) tree.revealRow(currentRowId);
    else tableWrap.scrollTop = scrollTop;
    updateButtons();
  }

  /** «Развернуть все»: opens every branch of the hierarchy. */
  function expandAll(): void {
    tree.expandAll();
  }

  /** «Свернуть все»: back to just the root expanded (the initial state). */
  function collapseAll(): void {
    const roots = cachedTypes?.filter((t) => t.is_root).map((t) => t.id) ?? [];
    tree.collapseAll(roots);
  }

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    // Фильтр и автораскрытие ветвей — состояние общего компонента.
    tree.setFilter(searchQuery);
  });
  // Поиск — первая строка диалога-списка (правило 1 требования 11ddd910):
  // ↑/↓/Enter из него исполняет штатную навигацию дерева общим мостом, фокус
  // остаётся в поле (ошибка 58981cf5, стандарт b6b2821d).
  bindSearchNav(searchInput, { handleKey: (key, modifiers) => tree.handleKey(key, modifiers) });

  /**
   * Deletes a thought type with its whole subtree (forced: thoughts detached,
   * values dropped — ошибка d4802371).
   */
  async function removeRow(type: ThoughtType): Promise<void> {
    try {
      const plan = await deleteThoughtTypeSubtree(networkId, type, currentTypes);
      if (plan === null) return;
      scheduleRefresh();
      // Ни один удалённый тип не может остаться текущей строкой.
      if (currentRowId !== null && plan.ids.includes(currentRowId)) currentRowId = null;
      updateButtons();
      onChanged();
    } catch (err) {
      errorDialog(t('thoughtTypes.delete'), err);
    }
  }

  void reload();
  return {
    root: body,
    // Своего realtime-канала у списка типов мыслей нет — освобождать нечего.
    dispose: () => undefined,
    // Стартовый фокус панели — строка горячего поиска (первая строка списка,
    // правило 1 требования 11ddd910).
    focus: () => searchInput.focus(),
  };
}

// ---------------------------------------------------------------------------
// Parent picker (L21) — shared by both type editors
// ---------------------------------------------------------------------------

/**
 * The parent-picker combobox of a type editor. Options exclude the root type
 * (it is represented by the single «без родителя» entry — attaching under
 * the root is the same thing, 08-ui-spec.md §8.1), the edited type itself,
 * its descendants and any parent that would push the tree past
 * {@link MAX_TYPE_DEPTH} levels. The full tree is expanded on open; typing
 * filters it to matching rows. Rows carry the same icon/style (thoughts) or
 * line swatch (links) as the other type lists.
 */
function buildParentPicker(opts: {
  kinds: 'thought' | 'link';
  /** The edited type (null while it is being created). */
  currentId: () => string | null;
  /** Current parent id; the root id is normalized to `null` («без родителя»). */
  value: string | null;
  onChange: (parentId: string | null) => void;
}): { root: HTMLElement } {
  const { kinds, currentId, value, onChange } = opts;
  const types = (): typeof store.state.thoughtTypes | typeof store.state.linkTypes =>
    kinds === 'thought' ? store.state.thoughtTypes : store.state.linkTypes;
  const rootId = types().find((t) => t.is_root)?.id ?? null;
  const optionRows = (): EntityOption[] => {
    // Candidate parents: every type except the root, the edited one and its
    // descendants; the depth cap must hold for the resulting subtree.
    const allowed = (id: string): boolean => {
      if (id === rootId) return false;
      const selfId = currentId();
      if (selfId !== null) {
        if (id === selfId) return false;
        if (subtreeTypeIds(types(), selfId).has(id)) return false;
      }
      const subtree = selfId !== null ? subtreeHeight(types(), selfId) : 1;
      return typeDepth(types(), id) + subtree <= MAX_TYPE_DEPTH;
    };
    if (kinds === 'thought') {
      return orderedTypeRows(store.state.thoughtTypes)
        .filter((row) => allowed(row.type.id))
        .map((row) => ({
          id: row.type.id,
          title: row.type.name,
          parentId: row.type.parent_id,
          depth: row.depth - 1,
          hasChildren: row.hasChildren,
          selectable: true,
          cloud: { id: row.type.id, title: row.type.name, type_id: row.type.id },
        }));
    }
    return orderedTypeRows(store.state.linkTypes)
      .filter((row) => allowed(row.type.id))
      .map((row) => {
        const line = resolveLinkTypeVisual(store.state.linkTypes, row.type.id);
        const title = `${row.type.name_forward} / ${row.type.name_reverse}`;
        return {
          id: row.type.id,
          title,
          parentId: row.type.parent_id,
          depth: row.depth - 1,
          hasChildren: row.hasChildren,
          selectable: true,
          cloud: { id: row.type.id, title, icon: '🔗', icon_kind: 'emoji' as const },
          line: { color: line.color, style: line.style, width: line.width },
        };
      });
  };
  const combo = buildEntityCombo({
    networkId: store.state.networkId ?? '',
    kind: kinds === 'thought' ? 'thought-types' : 'link-types',
    options: optionRows,
    // Служебный корень иерархии — «без родителя», не вариант выбора.
    value: normalizeParentTypeId(value, rootId),
    placeholder: t('typeManager.placeholder.withoutParent'),
    emptyLabel: t('typeManager.placeholder.withoutParent'),
    expandAll: true,
    onChange,
  });
  return { root: combo.root };
}

/**
 * Extra options of the type editors ({@link showThoughtTypeEditor}) for the
 * quick type creation flow: the type combobox passes the typed query so the
 * new type's name starts prefilled. Редактор типа связи упразднён в 0.8.1
 * (требование 09f692ff, задача 09201bd4): пользователь создаёт тип связи
 * через единый диалог свойства (`openPropertyManagerEditor` со значением
 * `value_type='link'`).
 */
export interface TypeEditorExtras {
  /** Prefills the name of a NEW type (its forward name for link types). */
  initialName?: string;
}

/**
 * Ширина диалога редактора типа мысли (ошибка 3c7213ec) задана ролью размера
 * `l` (lib/dialog.ts, требование 13464c39: «широкие» диалоги — L/XL).
 *
 * Самое широкое содержимое — таблица «Свойства типа» на вкладке «Свойства»:
 * шесть колонок, где «По умолчанию» держит редактор значения (у
 * свойства-связи — `.link-value-wrap` с полом 220px), а последняя — кнопки
 * ✎/✕ с `nowrap`. Таблица на auto-раскладке, её ширина упирается в
 * min-content строки: замер зондом на Chromium (реальный `styles.css`, самый
 * длинный набор свойств сети ETN) даёт 688px; 900px роли L оставляют запас.
 */

/**
 * Ключ редактора ещё не созданного типа мысли (ошибка 74d9b4ed).
 *
 * Сеансовый ключ «новая сущность этого вида»: у типа, который ещё не записан,
 * id нет, но дедупликация нужна и ему — иначе повторный клик по «Добавить»
 * («Создать новый» в комбобоксе) открывает второй редактор создания с
 * независимым черновиком (тот же путь к DUPLICATE-рассинхрону 0bfd7180).
 * Один ключ на ВСЕ точки создания нового типа мысли: второй вход поднимает уже
 * открытый редактор, а не плодит свой.
 */
const NEW_THOUGHT_TYPE_DIALOG_KEY = 'thought-type:new';

/**
 * Ключ дедупликации диалога редактора типа мысли (ошибки c2d243bb, 74d9b4ed).
 *
 * Идентичность сущности для {@link raiseOpenDialog}: повторное открытие
 * редактора ЭТОГО типа поднимает уже открытый диалог, а не плодит второй
 * черновик. Тип другого id — другой ключ, открывается поверх свободно.
 *
 * `id === null` (новый тип) даёт сеансовый ключ
 * {@link NEW_THOUGHT_TYPE_DIALOG_KEY}: пока редактор создания открыт, второго
 * не будет; после закрытия ключ снимается (каркас диалогов) и следующее
 * «Добавить» открывает свежий редактор. Ключ остаётся и после «Записать» —
 * диалог не закрывается, id в черновике не меняет идентичность ключа.
 */
export function thoughtTypeDialogKey(id: string | null): string {
  return id === null ? NEW_THOUGHT_TYPE_DIALOG_KEY : `thought-type:${id}`;
}

/**
 * Классы разметки сворачиваемых групп редактора типа (ошибка 58807d03):
 * общий вид групп редактора (`.group`-семейство из `styles/editor.css` и
 * `styles/layout.css`) — тот же, что у групп панели «Свойства» редактора
 * мысли. Компонент {@link collapsibleSection} отвечает за состояние, вид —
 * за этими классами.
 */
const TYPE_EDITOR_GROUP_CLASSES = {
  root: 'group',
  header: 'group-header',
  title: 'group-title',
  caret: 'group-caret',
  body: 'group-body',
} as const;

/**
 * Opens the thought-type editor; `type === null` edits a NEW type (L6/L21).
 *
 * One and the same form for a new and an existing type (task «Улучшить диалог
 * редактирования типов мыслей и связей»): the icon, colours/font style,
 * comment template, parent and the own property definitions are editable
 * right away — nothing is inert — and nothing touches the server until a save
 * button is pressed. Two save buttons (ошибка 51732f9b): «Записать» commits
 * the draft and KEEPS the dialog open, refreshing everything that depended on
 * the write (the «Отборы» tab of a just-created type becomes live, «Метаданные»
 * shows the real id/dates, the title stops saying «Новый»), and «Применить и
 * закрыть» commits and closes. «Отмена» (also Esc/×/backdrop) closes the
 * dialog discarding the whole draft; no type is created on that path. Дефолт
 * привязки (0.8.2) правится прямо в колонке «По умолчанию» и тоже уезжает на
 * запись; override описания сохраняет свой маленький диалог.
 * Reparenting validation is unchanged: the parent picker filters
 * cycles/depth client-side and the server re-checks on apply.
 *
 * `onChanged` is called after every successful save with the id of the type
 * written in this session — the type list uses it to make that row «current».
 *
 * `extras.initialName` prefills the name of a new type (the entity combo's
 * «Создать новый» row). The returned promise resolves when the dialog closes:
 * with the id of the type created in this session, or `null` when the dialog
 * closed without creating one (also for an existing type).
 *
 * Повторное открытие редактора того же типа (двойной клик по строке списка)
 * второй диалог не создаёт: уже открытый поднимается наверх и получает фокус
 * ({@link raiseOpenDialog}, ошибка c2d243bb) — и тогда promise сразу резолвится
 * в `null`. Тип другого id открывается поверх свободно. То же — для ещё не
 * созданного типа: ключ `thought-type:new` один на все точки создания, поэтому
 * повторный клик по «Добавить»/«Создать новый» поднимает уже открытый редактор
 * создания (ошибка 74d9b4ed).
 */
export function showThoughtTypeEditor(
  type: ThoughtType | null,
  onChanged: (appliedTypeId?: string) => void,
  extras?: TypeEditorExtras,
): Promise<string | null> {
  const networkId = requireNetworkId();
  // Повторное открытие редактора ТОГО ЖЕ типа не создаёт второй диалог: уже
  // открытый поднимается наверх и получает фокус (ошибка c2d243bb). Двойной
  // клик по строке списка даёт два события click — без этой проверки
  // открывались два редактора одного типа с независимыми черновиками (один из
  // путей к DUPLICATE-рассинхрону 0bfd7180). Для НОВОГО типа (id ещё нет) ключ
  // тоже есть — `thought-type:new`, поэтому повторный клик по «Добавить»
  // поднимает уже открытый редактор создания, а не плодит второй черновик
  // (ошибка 74d9b4ed). Проверка стоит ДО захвата блокировки и сборки тела
  // диалога: второй вызов не должен ни брать замок, ни строить черновик, ни
  // создавать неразрешимый Promise. Тип другого id не дедуплицируется.
  if (raiseOpenDialog(thoughtTypeDialogKey(type?.id ?? null))) {
    return Promise.resolve(null);
  }
  // Auto-acquire the type lock for the lifetime of the dialog (task
  // 4f141756): the editor commits on «Применить и закрыть», so the lock
  // must outlive the entire edit session. For a NEW type (id is null) we
  // pass the empty string as a placeholder entity_id — the server stores
  // the type-id once create returns, and the helper no-ops on the empty
  // pair (it just returns a soft «failed» outcome which the editor ignores).
  let editLock: LockHandle | null = null;
  /** Корень диалога — нужен, чтобы перевести форму в чтение при чужом захвате. */
  let dialogRoot: HTMLElement | null = null;
  /** Заполняется при чужом захвате: вложенные диалоги тоже только для чтения. */
  let blockedMessage: string | null = null;
  // The type as last seen by the SERVER: the initial one, the freshly created
  // one, or the patched one after a successful apply (a failed apply keeps it
  // at the last consistent state so a retry re-diffs correctly).
  let current: ThoughtType | null = type;
  // The id of the type created in this session — handed to the caller when
  // the dialog closes.
  let createdId: string | null = null;
  const errorLine = footerErrorLine();

  // ---- Tabs (задача b8301c16, требование 344b8798; общий механизм a57e7998)
  // Состояние черновика живёт в замыкании выше (draft, templateMd, props…)
  // — при переключении вкладок ничего не теряется и ничего не пишется.
  // Единственная точка записи — «Применить и закрыть» в футере диалога.
  // Полоса вкладок и панели — общий механизм каркаса диалога
  // (`DialogOptions.tabs`, lib/ui/tabs.ts): панели не пересобираются, высота
  // диалога задана ролью и при переключении не меняется.
  // Панели вкладок. Идентичность типа (иконка · название · палитра и родитель)
  // живёт в постоянной шапке диалога НАД вкладками (`headerBox` ниже) — она
  // общая для всех вкладок, а не принадлежит первой (ошибка 58807d03).
  const descriptionPane = div('type-editor-pane type-editor-basic');
  const propertiesPane = div('type-editor-pane type-editor-properties');
  const viewsPane = div('type-editor-pane');
  /** Постоянная шапка: строка «иконка + название + палитра» и строка
   *  «родитель»; под ними — вкладки (каркас диалога, опция `headerExtra`). */
  const headerBox = div('type-editor-header');

  // Duplicate-name guard: type names are unique ignoring case (08-ui-spec.md
  // §8.4). The catalogue is loaded once on open; the server re-checks on apply.
  const DUP_NAME_MSG = t('typeManager.typeTakimNameAlreadySuschestvuet');
  let allTypes: ThoughtType[] = [];
  let applyBtn: HTMLButtonElement | null = null;
  let saveBtn: HTMLButtonElement | null = null;
  /** «Отмена» — тоже гаснет на время записи (ошибка 8695a68c). */
  let cancelBtn: HTMLButtonElement | null = null;
  /**
   * Идёт запись черновика (ошибка 8695a68c): «Применить и закрыть» и «Записать»
   * не запускают второй параллельный apply — двойной клик давал два PATCH с одной
   * версией (риск 409 и двойной записи), а кнопки футера на это время отключены
   * (08-ui-spec.md, панель кнопок: на busy — все disabled).
   */
  let applying = false;
  /** Отписка от кэша захватов: снятие чужого захвата возвращает редактирование. */
  let unbindLock: () => void = () => undefined;
  if (type !== null) {
    void acquireOrShowBlocked('thought_type', type.id).then((outcome) => {
      editLock = lockHandleFromOutcome('thought_type', type.id, outcome);
    });
  }
  /** Заголовок диалога — после первой записи «Новый тип мысли» становится
   *  «Тип мысли»: содержимое диалога обновилось, шапка не должна врать. */
  let dialogTitleEl: HTMLElement | null = null;

  // ---- The staged draft: every editable field, applied only on demand ----
  const draft = {
    name: type?.name ?? extras?.initialName ?? '',
    icon: type?.icon ?? null,
    icon_kind: type?.icon_kind ?? 'emoji',
    icon_color: type?.icon_color ?? null,
    fg_color: type?.fg_color ?? null,
    bg_color: type?.bg_color ?? null,
    font_bold: type?.font_bold ?? null,
    font_italic: type?.font_italic ?? null,
    font_underline: type?.font_underline ?? null,
    font_strike: type?.font_strike ?? null,
    parent_id: type !== null && type.parent_id !== null ? type.parent_id : null,
    description: type?.description ?? '',
  };
  /** Draft of the comment template (staged like everything else). */
  let templateMd = type?.comment_template_md ?? '';
  /**
   * Снимок полей формы на момент открытия — база проверки «есть несохранённые
   * изменения» (требование b58f6aad). Обновляется после успешной записи
   * (`apply`), чтобы «Записать» не оставляло форму «грязной».
   */
  let dirtyBase = { ...draft };
  let templateBase = templateMd;

  // Top row: icon · name · appearance (palette) — all active from the very start.
  const topRow = div('editor-top-row');
  const iconBox = el('button', 'editor-icon-box') as HTMLButtonElement;
  iconBox.type = 'button';
  setTooltip(iconBox, t('typeManager.iconType'));
  const renderIcon = (): void => {
    applyThoughtIcon(iconBox, {
      icon: draft.icon,
      icon_kind: draft.icon_kind,
      type_id: null,
      icon_color: draft.icon_color,
    });
  };
  renderIcon();
  iconBox.addEventListener('click', () => {
    showIconDialog({
      current: { icon: draft.icon, kind: draft.icon_kind, color: draft.icon_color ?? null },
      onPick: (result): Promise<IconPickOutcome> => {
        draft.icon = result.icon;
        draft.icon_kind = result.kind;
        draft.icon_color = result.color;
        renderIcon();
        // У типов вложений нет: картинка-файл ложится самодостаточным
        // data:-превью в сам тип, id вложения отсутствует (в историю последних
        // иконок такие картинки не пишутся — в localStorage data: не хранится).
        return Promise.resolve({ ok: true, attachmentId: null });
      },
    });
  });
  const nameInput = fieldInput();
  nameInput.type = 'text';
  nameInput.value = draft.name;
  nameInput.maxLength = 200;
  nameInput.placeholder = t('typeManager.titleTypeObyazatelno');
  const settingsBtn = iconButton({
    icon: svgIcon('palette', 14),
    title: t('common.appearance'),
    onClick: openStyle,
  });
  topRow.append(iconBox, nameInput, settingsBtn);
  headerBox.append(topRow);

  /**
   * Адрес ошибок имени: вкладка «Основное» (там живёт поле) + само поле.
   * Клик по строке ошибки в футере переключает на эту вкладку и ставит фокус
   * (требование 397c5a56).
   */
  const nameAddress = (): ErrorAddress => ({ tab: 'basic', field: () => nameInput });

  // Parent picker (L21). The root type has no parent; the picked value is
  // staged and re-checked by the server on apply (a type in use cannot be
  // reparented, no cycles, max 4 levels).
  const parentField = div(FIELD_CLASS);
  const parentLabel = el('p', 'muted', t('typeManager.parentNasledovaniePropertiesStilya'));
  parentLabel.style.margin = '8px 0 2px';
  if (type?.is_root === true) {
    const rootNote = el('p', 'muted', t('typeManager.kornevoyTypeParentNotImeet'));
    rootNote.style.margin = '0';
    parentField.append(rootNote);
  } else {
    // Ссылка `props` объявлена ниже; функция обновит превью унаследованных
    // свойств при смене родителя у НОВОГО типа.
    const picker = buildParentPicker({
      kinds: 'thought',
      currentId: () => current?.id ?? null,
      value: draft.parent_id,
      onChange: (parentId) => {
        draft.parent_id = parentId;
        if (current === null) props.refreshPreview();
      },
    });
    parentField.append(picker.root);
  }
  headerBox.append(parentField);

  // Comment (type description / usage rules) — placeholder only, no label.
  // Высота — 4 строки; растягивается по вертикали пользователем штатным
  // средством дизайн-системы (`.ui-textarea { resize: vertical }`, требование
  // b0e0e5a4) — своего ресайз-механизма не заводим.
  const descArea = fieldTextarea();
  descArea.value = draft.description;
  descArea.rows = 4;
  descArea.placeholder = t('typeManager.kommentariyDescriptionTypePravilaPrimeneniya');
  descArea.classList.add('type-editor-description');
  descriptionPane.append(descArea);

  // Строка ошибки диалога живёт в панели кнопок (футер), а не в теле вкладки:
  // сообщение о неудачной записи обязано быть видно на ЛЮБОЙ вкладке
  // (ошибка add8d09d). В футер её кладёт `footerError` в `showDialog` ниже.
  // Сюда же пишут ошибки записи стадийных свойств (`buildStagedPropertySection`)
  // и подсветка дубликата имени.

  // Шаблон постоянного комментария мысли (08-ui-spec.md §8.4, 02-data-model.md
  // §3.3). Поле — как у всех markdown-полей приложения: HTML-просмотр по
  // умолчанию, двойной клик переключает в CodeMirror-редактор, blur или
  // Ctrl+Enter сохраняет, Esc — отмена. С задачи «Улучшить диалог…» шаблон
  // тоже черновой: поле коммитит текст локально (onSave без сети), а на сервер
  // markdown уходит одним пакетом по «Применить и закрыть».
  // Ошибка 58807d03: с вкладки «Шаблон» поле переехало в сворачиваемую группу
  // «Шаблон» вкладки «Основное» (по умолчанию свёрнута), рамка — как у поля
  // описания (`.ui-textarea`).
  /** Последний markdown, зафиксированный внутри поля (Esc возвращает к нему). */
  let committedTemplateMd = templateMd;
  const templateField = createMarkdownField({
    md: templateMd,
    html: renderTemplateHtml(templateMd),
    onInput: (md) => {
      templateMd = md;
    },
    onSave: async (md) => {
      templateMd = md;
      committedTemplateMd = md;
      return renderTemplateHtml(md);
    },
    onCancel: () => {
      templateMd = committedTemplateMd;
    },
    minRows: 4,
  });
  templateField.classList.add('type-editor-template-field');
  const templateBody = div('group-body');
  templateBody.append(templateField);
  const templateGroup = collapsibleSection({
    title: t('typeEditor.group.template'),
    collapsed: true,
    caretKind: 'chevron',
    body: templateBody,
    classes: TYPE_EDITOR_GROUP_CLASSES,
  });

  // Property sections (own staged + inherited). For a new type the inherited
  // preview follows the picked parent; for an existing type the inherited
  // defaults keep their explicit per-dialog «Применить» (as before).
  // `onSave` для заглушки несохранённого типа (задача e7352642) — команда
  // кнопки «Сохранить» в подсказке «Сохраните тип, чтобы добавлять
  // свойства…»: та же `apply('stay', …)`, что и «Записать» в футере.
  // Колбэк ленив — `apply` объявлена ниже, но в момент клика уже готова.
  const props = buildStagedPropertySection({
    networkId,
    ownerType: 'thought_type',
    typeId: type?.id ?? null,
    previewParentId: () =>
      draft.parent_id ?? findRootType(store.state.thoughtTypes)?.id ?? null,
    onOverrideApplied: onChanged,
    // Ошибки записи привязок идут в общую строку панели кнопок: пользователь
    // может находиться на любой вкладке; клик по строке вернёт на «Свойства».
    errorLine,
    errorAddress: { tab: 'properties' },
    onSave: () => {
      // Эмулируем клик по «Записать» — `close` тут no-op, диалог не закрываем.
      void apply('stay', () => undefined);
    },
  });
  propertiesPane.append(props.root);

  // Группа «Метаданные» (вкладка «Основное») — автор, даты, id сущности
  // (задача 04cd9794). Для нового типа до первой записи показываем подсказку
  // «id будет присвоен при сохранении»; после «Записать» тело группы
  // перерисовывается настоящими метаданными (ошибка 51732f9b). По умолчанию
  // группа свёрнута (ошибка 58807d03).
  const metadataBody = div('group-body');
  const metadataGroup = collapsibleSection({
    title: t('typeEditor.group.metadata'),
    collapsed: true,
    caretKind: 'chevron',
    body: metadataBody,
    classes: TYPE_EDITOR_GROUP_CLASSES,
  });
  function renderMetadataPane(): void {
    metadataBody.replaceChildren(
      current !== null
        ? buildMetadataRowsFromType(current)
        : el('p', 'muted', t('typeManager.idPoyavitsyaAfterFirstRecordsType')),
    );
  }
  renderMetadataPane();
  // Порядок вкладки «Основное»: описание → группа «Шаблон» → группа
  // «Метаданные».
  descriptionPane.append(templateGroup.root, metadataGroup.root);

  // Вкладка «Отборы» — собственная подписка на realtime-события
  // (thought-type-view.{created,updated,deleted}); диалог вызывает dispose()
  // на onClose. `onSave` (задача e7352642) — та же команда «Сохранить», что
  // и в «Свойствах»/футере; передаём одну лямбду на обе вкладки.
  const viewsTab = buildViewsTab({
    networkId,
    getTypeId: () => current?.id ?? null,
    typeName: () => draft.name,
    onChanged,
    onSave: () => {
      void apply('stay', () => undefined);
    },
  });
  viewsPane.append(viewsTab.root);

  // Панели вкладок передаются каркасу диалога (см. `tabs` ниже).

  /** Existing type with the same normalized name as `name` (self excluded). */
  function nameClash(name: string): ThoughtType | null {
    const key = typeNameKey(name);
    return (
      allTypes.find((t) => t.id !== (current?.id ?? null) && typeNameKey(t.name) === key) ?? null
    );
  }

  /** Live duplicate check on the name field: warn + disable both save buttons. */
  function revalidateName(): void {
    const clash = nameClash(nameInput.value) !== null;
    if (clash) {
      errorLine.show(DUP_NAME_MSG, nameAddress());
    } else if (errorLine.textContent === DUP_NAME_MSG) {
      errorLine.clear();
    }
    // Чужой захват сильнее проверки имени (ошибка 4f18d9f5): асинхронная
    // догрузка каталога не должна снова включать кнопки записи. То же и с идущей
    // записью (ошибка 8695a68c): пока apply не вернулся, кнопки остаются
    // отключёнными, даже если проверка имени их «разрешает».
    const off = blockedMessage !== null || clash || applying;
    if (applyBtn !== null) applyBtn.disabled = off;
    if (saveBtn !== null) saveBtn.disabled = off;
  }

  /**
   * Переключает состояние «идёт запись» (ошибка 8695a68c). Включение гасит все
   * кнопки футера — включая «Отмену», как в панели кнопок настроек
   * (08-ui-spec.md: на busy — все disabled); выключение возвращает их к обычному
   * виду, поэтому после ошибки запись можно повторить.
   */
  function setApplying(value: boolean): void {
    applying = value;
    if (cancelBtn !== null) cancelBtn.disabled = value;
    revalidateName();
  }

  // Fresh catalogue for the live duplicate check (the server re-checks anyway).
  void etn.types
    .listThoughtTypes(networkId)
    .then((list) => {
      allTypes = list;
      revalidateName();
    })
    .catch(() => {});
  // Keep the staged draft in sync with the inputs on every keystroke.
  // Without these listeners `draft.name` and `draft.description` are
  // initialised once and never updated, so any payload builder that reads
  // `draft.*` (e.g. `buildCreateTypeInput` for the create path) would push a
  // stale value to the server — the regression tracked in card
  // `aa32ab49-…` («Создание типа мысли: 422 «name обязателен»…»): after
  // `f178f8f` + `e59c258` the create payload took `name` from `draft.name`
  // (= `''`) instead of the live `nameInput.value`.
  // The PATCH path of `apply()` reads `nameInput.value.trim()` directly, so
  // it does not strictly need the listener — adding it anyway keeps the
  // staged-form pattern uniform and prevents the same class of bug if a
  // future field is wired through `draft.*` only.
  nameInput.addEventListener('input', () => {
    draft.name = nameInput.value;
    revalidateName();
  });
  descArea.addEventListener('input', () => {
    draft.description = descArea.value;
  });

  /**
   * Saves the whole draft to the server.
   *
   * The payload is identical for both save buttons — `mode` only decides what
   * happens after a successful write: `'close'` («Применить и закрыть»)
   * dismisses the dialog, `'stay'` («Записать») keeps it open and refreshes
   * everything that depended on the write — the title, «Метаданные», the
   * «Отборы» tab (`getTypeId()` starts returning the id of a freshly created
   * type) and the type list's current row. A failed save keeps the dialog open
   * on both paths, showing the error.
   */
  async function apply(mode: 'close' | 'stay', close: () => void): Promise<void> {
    // Повторный клик по кнопкам записи во время уже идущего apply игнорируется
    // (ошибка 8695a68c): иначе уходили два параллельных PATCH с одной версией.
    if (applying) return;
    // Строка ошибки в панели кнопок общая для диалога: перед новой попыткой
    // гасим прошлое сообщение (иначе оно «залипает» и видно на всех вкладках).
    errorLine.clear();
    const name = nameInput.value.trim();
    if (name === '') {
      errorLine.show(t('typeManager.titleTypeObyazatelno2'), nameAddress());
      return;
    }
    if (nameClash(name) !== null) {
      errorLine.show(DUP_NAME_MSG, nameAddress());
      return;
    }
    const description = descArea.value.trim();
    const nextTemplate = templateMd.trim() === '' ? null : templateMd;
    // Поля САМОГО типа, ушедшие на сервер этой записью (ошибка 8dd5dfed): из
    // них строятся факты локального уведомления открытого редактора. При
    // создании типа уведомлять нечего — его ещё никто не показывает.
    let savedTypeFields: object | null = null;
    setApplying(true);
    try {
      if (current === null) {
        // New type: one create carries every staged field at once. The
        // server treats `font_*` / `fg_color` / `bg_color` / `icon` as
        // `null`-or-value (inherit from parent when null), and `font_*` are
        // strictly `boolean | null` — sending `null` is legal, but the
        // minimal payload (only the fields the user actually set) keeps the
        // create free of obvious "null on first sight" noise. Each field is
        // added only when it differs from the create-time default (null for
        // strings/colours/font flags, empty description, no template).
        const input = buildCreateTypeInput(draft, description, nextTemplate);
        current = await etn.types.createThoughtType(networkId, input);
        createdId = current.id;
      } else {
        // Existing type: patch only the changed fields (If-Match version).
        const input = buildTypePatchInput(current, draft, description, nextTemplate);
        if (Object.keys(input).length > 0) {
          // Серверная версия могла уйти вперёд за время сессии редактора:
          // вложенное создание свойства с привязкой к этому типу
          // (через диалог свойства, 5bcfa04b) вызывает attach у этого типа
          // и поднимает версию на сервере (`touchType`), но `current` в
          // черновике по-прежнему хранит снимок с прошлой записи. Прецедент
          // — `syncLinkTypeParent` (33fdffb): перед PATCH читаем свежую
          // версию у сервера; снимок остаётся запасным источником, если GET
          // не удался (race/сеть). Конфликт остаётся только для реальной
          // конкурентной правки полей извне.
          const freshVersion = await readFreshTypeVersion(networkId, current.id, current.version);
          try {
            current = await etn.types.updateThoughtType(
              networkId,
              current.id,
              input,
              freshVersion,
            );
          } catch (err) {
            // 0.8.2, задача 8ea1ab6a: смена parent_id у используемого типа
            // мысли требует подтверждения. Сервер сначала отдаёт 422 с
            // `details.kind === 'reparent_impact'` и счётчиком мыслей;
            // диалог подтверждения → повторный PATCH с `confirmed: true`.
            // Перед повторным PATCH снова берём свежую версию (тот же класс
            // ошибки 5bcfa04b — пользователь тратит время на подтверждение,
            // версия может снова уйти).
            if (
              err instanceof EtnError &&
              err.code === 'VALIDATION_ERROR' &&
              isReparentImpact(err.details)
            ) {
              if (
                !(await confirmReparentImpactDialog(
                  input.parent_id !== undefined && input.parent_id !== current.parent_id
                    ? (current.parent_id ?? null)
                    : null,
                  err.details.thoughts_count,
                ))
              ) {
                errorLine.show(t('typeManager.changeParentOtmenena'));
                return;
              }
              const reparentVersion = await readFreshTypeVersion(
                networkId,
                current.id,
                current.version,
              );
              current = await etn.types.updateThoughtType(
                networkId,
                current.id,
                { ...input, confirmed: true },
                reparentVersion,
              );
            } else {
              throw err;
            }
          }
          savedTypeFields = input;
        }
      }
      // Staged property definitions go after the type itself exists.
      if (!(await props.applyChanges(current.id))) return; // error shown, dialog stays
      // applyChanges мог поднять версию типа на сервере (`touchType` на каждый
      // attach/update свойства или его дефолта) — обновим снимок, чтобы
      // следующий «Записать»/«Применить и закрыть» этого же диалога не
      // конфликтовал с собой (5bcfa04b). Снимок остаётся запасным источником,
      // если GET не удался: следующий apply прочитает свежую версию через
      // readFreshTypeVersion всё равно.
      current = await readFreshTypeSnapshot(networkId, current);
      // Набор свойств типа изменился (ошибка 74b94c26): открытый редактор
      // мысли этого типа (или его потомка) обязан перечитать таблицу
      // «Свойства». Своё realtime-эхо приходит асинхронно (B1), поэтому
      // редактор уведомляется локально.
      notifyTypeDefinitionsChanged({ ownerType: 'thought_type', ownerId: current.id });
      await refreshThoughtTypes();
      scheduleRefresh();
      // Оформление и подпись САМОГО типа (ошибка 8dd5dfed): шапка открытого
      // редактора мысли этого типа резолвит их из цепочки типов, а каталог
      // перечитан строкой выше — значит, шапку можно перерисовать сразу и по
      // свежим данным. Своё realtime-эхо приходит асинхронно (B1) (G8 applier).
      if (savedTypeFields !== null) {
        notifyTypeChanged(
          typeUpdateFacts({ ownerType: 'thought_type', ownerId: current.id }, savedTypeFields),
        );
      }
      // Содержимое диалога, зависевшее от записи, обновляется: шапка,
      // «Метаданные» (у нового типа появились id/даты) и вкладка «Отборы»
      // (её getTypeId() теперь отдаёт id). Список типов получает id
      // записанного типа — строка становится текущей.
      syncDialogTitle();
      renderMetadataPane();
      void viewsTab.refresh();
      onChanged(current.id);
      // Запись успешна — обновляем базу «грязной» проверки (b58f6aad): после
      // «Записать» диалог не считается изменённым.
      dirtyBase = { ...draft };
      templateBase = templateMd;
      if (mode === 'close') close();
    } catch (err) {
      errorLine.show(errText(err));
    } finally {
      // Запись закончилась (успешно или с ошибкой) — кнопки футера снова
      // активны: после ошибки запись можно повторить (ошибка 8695a68c).
      setApplying(false);
    }
  }

  /** Шапка диалога: «Новый тип мысли» пока тип не записан, дальше — «Тип мысли». */
  function syncDialogTitle(): void {
    if (dialogTitleEl === null) return;
    dialogTitleEl.textContent = current === null ? t('typeManager.novyyTypeThought') : t('addDialog.label.typeThought');
  }

  function openStyle(): void {
    // Вложенный диалог оформления сам следит за захватом типа: снятие
    // блокировки возвращает редактирование (ошибка 2301d73d).
    showThoughtStyleDialog({
      resolved: {
        fg: draft.fg_color,
        bg: draft.bg_color,
        bold: draft.font_bold ?? false,
        italic: draft.font_italic ?? false,
        underline: draft.font_underline ?? false,
        strike: draft.font_strike ?? false,
      },
      mode: 'type',
      // Patches the local draft only; the server sees it on «Применить и
      // закрыть». `null` still means «inherit from the parent type» (L21).
      onApply: (patch) => {
        if (patch.icon !== undefined) draft.icon = patch.icon;
        if (patch.icon_color !== undefined) draft.icon_color = patch.icon_color;
        if (patch.fg_color !== undefined) draft.fg_color = patch.fg_color;
        if (patch.bg_color !== undefined) draft.bg_color = patch.bg_color;
        if (patch.font_bold !== undefined) draft.font_bold = patch.font_bold;
        if (patch.font_italic !== undefined) draft.font_italic = patch.font_italic;
        if (patch.font_underline !== undefined) draft.font_underline = patch.font_underline;
        if (patch.font_strike !== undefined) draft.font_strike = patch.font_strike;
        return Promise.resolve(true);
      },
      lock: type !== null ? { entityType: 'thought_type', entityId: type.id } : undefined,
    });
  }

  /** Markdown → HTML для просмотра шаблона. Пустой ввод — пусто. */
  function renderTemplateHtml(md: string): string {
    if (md.trim() === '') return '';
    return renderMarkdown(md);
  }

  // The promise resolves on dialog close (`onClose` fires from the backdrop's
  // remove event — Esc, × and every footer button all land there).
  return new Promise<string | null>((resolve) => {
    showDialog({
      title: type === null ? t('typeManager.novyyTypeThought') : t('addDialog.label.typeThought'),
      size: 'l',
      // Постоянная шапка над вкладками: иконка · название · палитра и родитель
      // (ошибка 58807d03). Общая для всех вкладок — на «Свойствах» и
      // «Отборах» тип тоже виден и правится.
      headerExtra: headerBox,
      // Три вкладки: «Основное» (описание + группы «Шаблон»/«Метаданные»),
      // «Свойства» (две таблицы со сплиттером) и «Отборы». Прежние отдельные
      // вкладки «Шаблон» и «Метаданные» стали группами внутри «Основного».
      tabs: [
        { id: 'basic', label: t('typeEditor.tab.basic'), content: descriptionPane },
        { id: 'properties', label: t('typeEditor.tab.properties'), content: propertiesPane },
        { id: 'views', label: t('typeEditor.tab.views'), content: viewsPane },
      ],
      // Панели вкладок строятся лениво: при чужом захвате поля новой
      // вкладки тоже нужно выключить (ошибка 4f18d9f5).
      onTabChange: () => {
        if (blockedMessage !== null && dialogRoot !== null) {
          blockEditingSurface({
            root: dialogRoot,
            message: blockedMessage,
            commitButtons: [saveBtn, applyBtn],
          });
        }
      },
      // Идентичность сущности для повторного открытия (ошибки c2d243bb,
      // 74d9b4ed): второй клик по строке этого типа — или по «Добавить» при
      // ещё не созданном типе (`thought-type:new`) — поднимает этот диалог,
      // а не плодит второй. Ключ остаётся и после «Записать»: диалог живёт до
      // закрытия.
      dedupeKey: thoughtTypeDialogKey(type?.id ?? null),
      // Ошибка записи живёт в панели кнопок, а не в теле вкладки: она должна
      // быть видна на любой вкладке диалога (ошибка add8d09d).
      footerError: errorLine,
      // Грязная форма (требование b58f6aad): Esc/крестик при изменениях
      // перехватываются подтверждением. «Сохранить» подтверждения идёт тем же
      // путём, что «Применить и закрыть»; явная «Отмена» в футере закрывает
      // молча, отбрасывая черновик.
      dirty: {
        isDirty: () =>
          formDirty(dirtyBase, draft) || templateMd !== templateBase || props.hasChanges(),
        save: (close) => void apply('close', close),
      },
      // Escape в редакторе значения привязки — отмена правки и возврат фокуса
      // на строку (работа 0d842b67). Диалог спрашивает шов ПЕРВЫМ: иначе Esc
      // закрыл бы редактор типа; вне редактора значения — прежнее поведение.
      onEscape: () => props.cancelBindingEdit(),
      buttons: [
        {
          label: t('actions.cancel'),
          ref: (btn) => {
            cancelBtn = btn;
          },
        },
        // «Записать» — запись без закрытия: диалог остаётся открытым, а его
        // содержимое обновляется (отборы нового типа становятся доступны,
        // «Метаданные» показывают id/даты) — ошибка 51732f9b.
        {
          label: t('actions.apply'),
          keepOpen: true,
          onClick: (close) => void apply('stay', close),
          ref: (btn) => {
            saveBtn = btn;
          },
        },
        {
          label: t('actions.applyClose'),
          primary: true,
          keepOpen: true,
          onClick: (close) => void apply('close', close),
          ref: (btn) => {
            applyBtn = btn;
          },
        },
      ],
      onMount: (_close, box) => {
        dialogRoot = box;
        // Шапку диалога можно переписать после первой записи: каркас отдаёт
        // бокс диалога (оба уже в DOM к моменту onMount).
        dialogTitleEl = box.querySelector<HTMLElement>('.dialog-title');
        syncDialogTitle();
        nameInput.focus();
        // Чужой захват (ошибка 4f18d9f5) и его снятие (2301d73d): форма
        // следует за кэшем захватов — чтение, затем снова редактирование,
        // без закрытия/переоткрытия диалога.
        if (type !== null) {
          unbindLock = subscribeForeignLockState('thought_type', type.id, (holder) => {
            blockedMessage = holder === null ? null : blockedByLockMessage('thought_type', holder);
            if (blockedMessage !== null) {
              blockEditingSurface({
                root: box,
                message: blockedMessage,
                commitButtons: [saveBtn, applyBtn],
              });
            } else {
              unblockEditingSurface(box);
            }
            revalidateName();
          });
        }
      },
      onClose: () => {
        unbindLock();
        props.dispose();
        viewsTab.dispose();
        void releaseHeld(editLock);
        editLock = null;
        resolve(createdId);
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Property-definition tables + property dialog (both type kinds)
// ---------------------------------------------------------------------------

/**
 * Handle of a staged property section — the type editor applies it on demand.
 */
interface StagedPropertySection {
  root: HTMLElement;
  /** Re-reads the inherited preview of a NEW type after its picked parent
   *  changed (existing types keep their own inherited list). */
  refreshPreview(): void;
  /**
   * Sends the staged own-binding changes of the draft to `typeId`; resolves
   * `false` — with the error already rendered — when the server rejected
   * something. The snapshot is updated after every applied op, so a retry
   * re-diffs only what is still missing.
   */
  applyChanges(typeId: string): Promise<boolean>;
  /**
   * Есть ли подготовленные, но не записанные изменения собственных привязок
   * (добавление/снятие/порядок/`required`) или их дефолтов — база проверки
   * «есть несохранённые изменения» редактора типа (требование b58f6aad).
   */
  hasChanges(): boolean;
  /**
   * Команда «Сохранить» из заглушки несохранённого типа (задача e7352642):
   * та же логика, что у кнопки «Записать» в футере диалога — запись без
   * закрытия, после которой у типа появляется id и секция свойств оживает
   * (через общий `reload()` из `applyChanges` и перерисовку вкладки).
   * Присутствует только когда `typeId === null`; иначе — `undefined`. */
  onSave?: () => void;
  /**
   * Escape в редакторе значения привязки (работа 0d842b67): отменить правку
   * и вернуть фокус на строку. `true` — нажатие принято (диалог остаётся
   * открытым); `false` — Esc работает как прежде (закрытие диалога).
   */
  cancelBindingEdit(): boolean;
  /** Снять слушатели row-reorder/навигации при закрытии диалога. */
  dispose(): void;
}

/**
 * Builds the staged property sections of a type editor (0.6.5, task
 * «Клиент: редактор типа подключает свойство из справочника»).
 *
 * The own-bindings table is a list of {@link DraftProperty} rows. The user
 * adds bindings via «Добавить свойство» — a dialog over the network
 * property registry (search, pick an existing one OR create a brand-new one
 * and attach in the same server-side transaction). The role of an existing
 * binding is edited locally: `required` toggle and row-reorder. The
 * property's NATURE (name, value type, config, description) is not editable
 * here — the table's «✎» button opens the property manager dialog with a
 * banner that flags the network-wide impact. «✕» unbinds with a
 * confirmation that values stay as values-outside-type.
 *
 * Reconciliation with the server happens in
 * {@link StagedPropertySection.applyChanges} on the editor's
 * «Применить и закрыть»:
 *   1. unbind removed bindings,
 *   2. attach new ones (registry rows are created through the shared
 *      property editor first),
 *   3. set-role patches for `required` toggles,
 *   4. one trailing reorder.
 *
 * The inherited section is read-only with its explicit per-dialog
 * default-override buttons applied immediately (unchanged behaviour — the
 * small dialog owns its own «Применить»). For a NEW type
 * (`typeId = null`) the own draft starts empty and the inherited section
 * is a live preview of whatever the picked parent will pass down
 * ({@link opts.previewParentId}, re-read on reparent).
 */
function buildStagedPropertySection(opts: {
  networkId: string;
  ownerType: TypeOwnerType;
  /** An existing type's id, or null while a NEW type is being edited. */
  typeId: string | null;
  /** For a new type: the type whose effective properties it will inherit. */
  previewParentId: () => string | null;
  /** Fired after an inherited default override was applied on the server. */
  onOverrideApplied?: () => void;
  /**
   * Общая строка ошибки диалога (в панели кнопок): ошибки записи привязок
   * выводятся сюда, чтобы быть видимыми на любой вкладке. Клик по строке
   * ведёт на вкладку «Свойства» (требование 397c5a56).
   */
  errorLine: FooterErrorLine;
  /** Адрес ошибок привязок — вкладка «Свойства» для перехода по клику. */
  errorAddress: ErrorAddress;
  /** Команда «Сохранить» для заглушки несохранённого типа (задача e7352642):
   *  запись без закрытия диалога; после неё секция свойств оживает (id
   *  появляется). У существующего типа — `undefined`, заглушка не нужна. */
  onSave?: () => void;
}): StagedPropertySection {
  const { networkId, ownerType, typeId, previewParentId, onOverrideApplied, errorLine, errorAddress, onSave } = opts;
  // Текущее «живое» id типа: для НОВОГО — стартует `null`, после успешного
  // `applyChanges(targetId)` обновляется до созданного id — заглушка
  // (задача e7352642) перестаёт показываться, секция оживает. У
  // существующего типа совпадает с `typeId` всё время.
  let liveTypeId: string | null = typeId;
  // Две сворачиваемые таблицы (ошибка 58807d03): унаследованные свойства —
  // сверху, собственные — снизу, между ними вертикальный сплиттер. Группы —
  // общий компонент `lib/ui/collapsible.ts`; тела постоянные (таблицы
  // перерисовываются в те же узлы, состояние формы цело).
  const box = div('te-split');
  const inheritedBody = div('group-body te-split-body');
  const ownBody = div('group-body te-split-body');
  const inheritedScroll = div('admin-table-wrap');
  const ownScroll = div('admin-table-wrap');
  // The first load often starts before the dialog mounts this box — show the
  // placeholder up front instead of a blank gap.
  inheritedScroll.append(loadingState());
  ownScroll.append(loadingState());
  // Кнопка добавления свойства (задача 298fe6f3): над таблицей СВОБСТВЕННЫХ
  // свойств, пониженной высоты (как кнопки управления списком —
  // `--list-btn-h`), с небольшими отступами по вертикали (единым правилом в
  // CSS). В списке диалога «Добавить свойство» свойство-связь показано парой
  // КОНКРЕТНЫХ имён — прямое (`name_forward`, сторона `source`) и обратное
  // (`name_reverse`, сторона `target`); выбор имени сразу задаёт сторону
  // привязки, отдельного диалога «Сторона привязки» нет. «Создать свойство» —
  // кнопка самого диалога выбора. Строки ошибки здесь нет: ошибки записи
  // уходят в футер диалога (ошибка add8d09d).
  const addRow = div('form-row type-list-toolbar type-rows-toolbar te-split-add');
  const addPropertyBtn = uiButton({
    label: t('typeEditor.addProperty'),
    role: 'secondary',
    size: 's',
    title: t('typeEditor.addPropertyHint'),
    onClick: () => void openAttachPropertyDialog(),
  });
  addRow.append(addPropertyBtn);
  ownBody.append(addRow, ownScroll);
  inheritedBody.append(inheritedScroll);

  const inheritedGroup = collapsibleSection({
    title: t('typeEditor.group.inherited'),
    collapsed: false,
    caretKind: 'chevron',
    body: inheritedBody,
    classes: TYPE_EDITOR_GROUP_CLASSES,
  });
  const ownGroup = collapsibleSection({
    title: t('typeEditor.group.own'),
    collapsed: false,
    caretKind: 'chevron',
    body: ownBody,
    classes: TYPE_EDITOR_GROUP_CLASSES,
  });

  // Пропорция сплиттера — на клиенте (L4 `ui_state`, ошибка 58807d03):
  // восстанавливается при открытии, обновляется на отпускании ручки. Само
  // значение — доля верхней таблицы (чистая логика — `lib/pure.ts`).
  let splitRatio = TYPE_EDITOR_SPLIT_DEFAULT;
  let splitActive = false;
  /** Минимальная высота таблицы при перетаскивании, px. */
  const SPLIT_MIN_PX = 60;

  const splitter = uiSplitter({
    extraClass: 'te-splitter',
    title: t('splitter.resizeHint'),
    ariaLabel: t('splitter.resizeAriaVertical'),
    // Сплиттер доступен ТОЛЬКО когда раскрыты обе группы (ошибка 58807d03):
    // `plan()` возвращает `null` в остальных состояниях, и драг/клавиатура
    // молча не начинаются.
    plan: () => {
      if (!splitActive) return null;
      const total = box.clientHeight;
      if (!Number.isFinite(total) || total <= 0) return null;
      return {
        axis: 'y',
        start: inheritedGroup.root.getBoundingClientRect().height,
        min: SPLIT_MIN_PX,
        max: Math.max(SPLIT_MIN_PX, total - SPLIT_MIN_PX),
      };
    },
    apply: (value) => {
      inheritedGroup.root.style.flex = `0 0 ${value}px`;
      ownGroup.root.style.flex = '1 1 auto';
    },
    commit: (value, _plan, moved) => {
      if (!moved) return;
      splitRatio = splitRatioFromPx(value, box.clientHeight);
      void etn.ui
        .setState(networkId, UI_STATE_KEY.TYPE_EDITOR_PROPERTY_SPLIT, String(splitRatio))
        .catch(() => undefined);
    },
  });

  /**
   * Раскладка пары групп: обе раскрыты — верхняя держит сохранённую долю,
   * нижняя добирает остаток, сплиттер активен; одна раскрыта — она занимает
   * всю свободную высоту, вторая схлопота до заголовка, сплиттер инертен
   * (ошибка 58807d03). Свёрнутость между открытиями не сохраняется.
   */
  function relayoutSplit(): void {
    const inheritedOpen = !inheritedGroup.collapsed();
    const ownOpen = !ownGroup.collapsed();
    splitActive = inheritedOpen && ownOpen;
    splitter.setAttribute('aria-disabled', splitActive ? 'false' : 'true');
    splitter.classList.toggle('disabled', !splitActive);
    if (splitActive) {
      if (!splitter.hasAttribute('tabindex')) splitter.setAttribute('tabindex', '0');
    } else {
      splitter.removeAttribute('tabindex');
    }
    if (splitActive) {
      inheritedGroup.root.style.flex = `0 0 ${splitRatio * 100}%`;
      ownGroup.root.style.flex = '1 1 auto';
    } else if (inheritedOpen) {
      inheritedGroup.root.style.flex = '1 1 auto';
      ownGroup.root.style.flex = '0 0 auto';
    } else if (ownOpen) {
      ownGroup.root.style.flex = '1 1 auto';
      inheritedGroup.root.style.flex = '0 0 auto';
    } else {
      inheritedGroup.root.style.flex = '0 0 auto';
      ownGroup.root.style.flex = '0 0 auto';
    }
  }
  inheritedGroup.root.addEventListener('etn:toggled', relayoutSplit);
  ownGroup.root.addEventListener('etn:toggled', relayoutSplit);
  relayoutSplit();
  // Восстановление сохранённой пропорции (ошибка 58807d03): нет значения —
  // остаётся стандартная доля из `relayoutSplit`.
  void etn.ui
    .getState(networkId, UI_STATE_KEY.TYPE_EDITOR_PROPERTY_SPLIT)
    .then((raw) => {
      splitRatio = parseTypeEditorSplit(raw);
      relayoutSplit();
    })
    .catch(() => undefined);

  box.append(inheritedGroup.root, splitter, ownGroup.root);

  /** Server-side snapshot of the type's OWN bindings (kept in sync after
   *  every applied op — the base the next diff is computed against). */
  let originalOwn: PropertyDefinition[] = [];
  /** The staged draft rows, in the drafted order. */
  let ownDraft: DraftProperty[] = [];
  /** Own bindings removed from the draft during this session. */
  let deletedIds: string[] = [];
  /** Inherited bindings shown below the own table (an existing type: its
   *  own inherited set; a new type: the picked parent's whole set). */
  let inherited: EffectiveTypeProperty[] = [];
  /** Whether the user has staged any own-row change — after that, reloads
   *  must not re-seed the draft from the server snapshot. */
  let draftTouched = false;
  /** Snapshot of the registry rows (id → RegistryRow) used by the attach
   *  dialog so the «Создать и подключить» path can prefill from a typed
   *  query without a second registry round-trip. */
  let registryCache: Map<string, RegistryRow> = new Map();

  /**
   * «Добавить свойство» dialog: pick an existing registry property (или
   * создать новое в общем редакторе свойства и затем выбрать его). Returns
   * the staged row the caller appends to {@link ownDraft} (or `null` when
   * the user cancelled). Строка списка — конкретное имя свойства (задача
   * 298fe6f3): у свойства-связи их две, по имени на сторону, и выбор имени
   * сразу задаёт `side` — отдельного шага «Сторона привязки» нет.
   */
  async function openAttachPropertyDialog(): Promise<void> {
    // The warning's «descendants» check needs the edited type's id and name;
    // both exist only for an already-created type.
    const editedType =
      liveTypeId === null
        ? null
        : ownerType === 'thought_type'
          ? store.state.thoughtTypes.find((t) => t.id === liveTypeId) ?? null
          : store.state.linkTypes.find((t) => t.id === liveTypeId) ?? null;
    // Занятые стороны подключённых свойств-связей (проверка дубля ИМЕНИ в
    // списке — имя однозначно определяет сторону; скаляр — пустой набор).
    const existingSides = new Map<string, Set<LinkPropertySide>>();
    for (const d of ownDraft) {
      let set = existingSides.get(d.property_id);
      if (set === undefined) {
        set = new Set<LinkPropertySide>();
        existingSides.set(d.property_id, set);
      }
      if (d.side === 'source' || d.side === 'target') set.add(d.side);
    }
    const picked = await openAttachDialog({
      networkId,
      ownerType,
      types: pickTypeList(),
      typeId: liveTypeId,
      editedTypeName:
        editedType === null
          ? null
          : 'name' in editedType
            ? editedType.name
            : editedType.name_forward,
      existingSides,
      inheritedPropertyIds: new Set(inherited.map((d) => d.property_id)),
    });
    if (picked === null) return;
    // Merge the picked property into the section's own registry snapshot
    // right away — the row may be brand-new (just created via «Добавить…»
    // inside the attach dialog) or simply absent from the snapshot taken at
    // the last `reload()`; either way `registryCache` must know it NOW so
    // the table's «✎» button can look it up without waiting for a full
    // reload (bug `da2d16c4-…`).
    cacheAttachedRegistryRow(registryCache, picked.registry);
    ownDraft = [...ownDraft, picked.draft];
    draftTouched = true;
    render();
  }

  /** The list of types that the «already bound to a descendant» warning
   *  walks through when the user picks a property the server will dedupe
   *  from the subtree. `null` while the type is being created — the editor
   *  has no id yet, so the warning would be empty anyway. */
  function pickTypeList(): ThoughtType[] | LinkType[] | null {
    if (liveTypeId === null) return null;
    return ownerType === 'thought_type' ? store.state.thoughtTypes : store.state.linkTypes;
  }

  /** Черновики дефолтов привязок (0.8.2): ключ — registry `property_id`;
   *  значения уезжают на «Применить и закрыть» одним набором
   *  `setPropertyDefaultOverride`. Живут рядом с `ownDraft` и переживают
   *  перерисовку вкладки. */
  const bindingDefaults = new Map<string, BindingDefaultDraft>();

  /** Отменяемая правка дефолта: id свойства и значение черновика до правки.
   *  Переживает перерисовку до микрозадачи — ею гасится blur-коммит снятой
   *  ячейки (Esc, работа 0d842b67). */
  let pendingDefaultCancel: { propertyId: string; value: unknown } | null = null;

  /** Ленивый черновик дефолта привязки: `initial` фиксируется при первом
   *  рендере поля и дальше не меняется — по нему считается diff при apply. */
  function bindingDefaultDraft(
    propertyId: string,
    valueType: PropertyValueType,
    initial: unknown,
  ): BindingDefaultDraft {
    let draftEntry = bindingDefaults.get(propertyId);
    if (draftEntry === undefined) {
      draftEntry = { propertyId, valueType, initial, value: initial };
      bindingDefaults.set(propertyId, draftEntry);
    }
    return draftEntry;
  }

  /**
   * Ячейка «По умолчанию» привязки (0.8.2, ADR «дефолт свойства живёт на
   * привязке»): редактор значения без режимов — заполнено = дефолт этой
   * привязки, пусто = общее значение стороны (подсказка в тултипе пустой
   * ячейки). Значение копится в черновике и пишется на «Применить и закрыть»
   * (`setPropertyDefaultOverride(значение | null)`); очистка поля снимает
   * override. Общая для собственной и унаследованной таблиц.
   */
  function buildBindingDefaultCell(opts: {
    propertyId: string;
    valueType: PropertyValueType;
    config: PropertyConfig | null;
    /** Типы противоположной стороны привязок свойства-связи
     *  (`allowed_opposite_type_ids` определения): допустимые цели
     *  дефолт-пикера. Пусто — целей не ограничиваем. */
    allowedOppositeTypeIds: readonly string[];
    /** Дефолт привязки на сервере; `null` — его нет (общее стороны). */
    initial: unknown;
  }): HTMLElement {
    const cell = div('prop-default-cell');
    const draftEntry = bindingDefaultDraft(opts.propertyId, opts.valueType, opts.initial);
    const write = async (next: unknown): Promise<boolean> => {
      // Отмена правки (Esc, работа 0d842b67): blur-коммит снятой ячейки
      // приходит микрозадачей уже после отмены — значение не принимаем,
      // черновик восстановит сама отмена.
      if (
        pendingDefaultCancel !== null &&
        pendingDefaultCancel.propertyId === opts.propertyId
      ) {
        return true;
      }
      draftEntry.value = next;
      render();
      return true;
    };
    if (opts.valueType === 'link') {
      const filterIds = linkAllowedTypeIds(opts.allowedOppositeTypeIds);
      cell.append(
        buildLinkValueEditor({
          networkId,
          // Отбор целей — по типам противоположной стороны привязки, тот же
          // хелпер, что у поля значения в редакторе мысли (иерархию
          // раскрывает сам редактор); пусто — цели любые.
          definition: {
            config: {},
            required: false,
            allowed_opposite_type_ids: filterIds,
          },
          values: defaultLinkValues(draftEntry.value),
          save: (next) => write(next),
        }),
      );
    } else {
      cell.append(
        buildValueEditor({
          networkId,
          definition: {
            value_type: opts.valueType,
            config: opts.config,
            required: false,
            default_value: null,
          },
          value: draftEntry.value ?? null,
          save: (next) => write(next),
        }),
      );
    }
    if (isEmptyDefault(draftEntry.value)) cell.append(emptyDefaultHint());
    return cell;
  }

  /** Opens the description-override dialog of an inherited property. */
  function showDescriptionOverrideDialog(def: EffectiveTypeProperty): void {
    openDescriptionOverrideDialog({
      networkId,
      ownerType,
      typeId: typeId as string,
      def,
      onDone: () => {
        onOverrideApplied?.();
        void reload();
      },
    });
  }

  /** Drops the type's description override (back to the ancestor's own). */
  async function clearDescriptionOverride(def: EffectiveTypeProperty): Promise<void> {
    try {
      await etn.types.setPropertyDescriptionOverride(networkId, ownerType, typeId as string, def.id, null);
      onOverrideApplied?.();
      await reload();
    } catch (err) {
      errorDialog(t('typeManager.resetOverrideDescription'), err);
    }
  }

  /**
   * Узлы строк собственной таблицы (ключ — id привязки). Пересобираются в
   * {@link render}: навигация и переупорядочивание работают по живым `tr`.
   */
  const ownRowNodes = new Map<
    string,
    { tr: HTMLElement; nameCell: HTMLElement; defaultCell: HTMLElement }
  >();
  let ownNav: ListNavHandle<DraftProperty> | null = null;
  let ownReorder: RowReorderHandle | null = null;

  /** Строки набора порядка: обе стороны привязки и скаляры (canReorderBinding). */
  const reorderableOwnRows = (): DraftProperty[] =>
    ownDraft.filter((row) => canReorderBinding(row));

  /**
   * Единый колбэк перестановки строк привязок: DnD, Alt+↑/↓ и пункты меню
   * (0.14.1, задача 1425457f). Порядок применяется к ЧЕРНОВИКУ и уезжает на
   * сервер только на «Применить и закрыть» — как и раньше (planPropertyDiff
   * даёт один trailing reorder).
   */
  function moveOwnRow(from: number, to: number): void {
    const ordered = reorderableOwnRows();
    const next = reorderDraftRows(ordered, from, to);
    if (next === ordered) return;
    // Нереордерируемые строки (сегодня таких нет — правило canReorderBinding
    // истинно для всех видов привязок) остаются на своих слотах.
    const slots: number[] = [];
    ownDraft.forEach((row, index) => {
      if (canReorderBinding(row)) slots.push(index);
    });
    const merged = [...ownDraft];
    slots.forEach((slot, index) => {
      const row = next[index];
      if (row !== undefined) merged[slot] = row;
    });
    ownDraft = merged;
    draftTouched = true;
    render();
  }

  /** Позиция строки для пунктов «Переместить выше/ниже» (null — не двигается). */
  function reorderSlotOf(
    rowId: string,
  ): { index: number; count: number; onMove: (from: number, to: number) => void } | null {
    const rows = reorderableOwnRows();
    const index = rows.findIndex((row) => row.id === rowId);
    if (index < 0) return null;
    return { index, count: rows.length, onMove: moveOwnRow };
  }

  /** Строка таблицы по узлу (клик/фокус): поднимаемся до `tr[data-row-id]`. */
  function ownRowOfNode(start: HTMLElement | null): DraftProperty | null {
    let node: HTMLElement | null = start;
    while (node !== null && node !== ownScroll) {
      if ((node.tagName ?? '').toLowerCase() === 'tr') {
        const id = node.getAttribute('data-row-id');
        if (id !== null) return ownDraft.find((row) => row.id === id) ?? null;
      }
      node = node.parentElement;
    }
    return null;
  }

  /** Первый редактор колонки «По умолчанию» — цель Enter-активации строки. */
  function focusOwnDefault(cell: HTMLElement): boolean {
    const editor = cell.querySelector(
      'input, textarea, select, [contenteditable="true"]',
    ) as HTMLElement | null;
    if (editor === null) return false;
    editor.focus?.();
    return true;
  }

  /**
   * Меню строки привязки: пункты порядка из общего словаря (`rowReorderMenuItems`)
   * и действия кнопок ✎/✕ (работа 0d842b67). Одна точка открытия для мыши
   * (`contextmenu` — координаты курсора) и клавиатуры (`Menu`/`Shift+F10` через
   * `onMenu` фасада списка — координаты строки).
   */
  function openOwnRowMenu(rowId: string, point?: { x: number; y: number }): boolean {
    const row = ownDraft.find((candidate) => candidate.id === rowId);
    const node = row === undefined ? undefined : ownRowNodes.get(row.id);
    const slot = reorderSlotOf(rowId);
    if (row === undefined || node === undefined || slot === null) return false;
    ownNav?.setCurrent(row);
    const rect = node.tr.getBoundingClientRect();
    showMenuAt(
      point?.x ?? rect.left,
      point?.y ?? rect.bottom,
      rowReorderMenuItems({
        index: slot.index,
        count: slot.count,
        onMove: slot.onMove,
        labels: {
          edit: t('typeManager.menu.editBinding'),
          remove: t('typeManager.menu.removeBinding'),
        },
        onEdit: () => editNature(row),
        onRemove: () => void unbind(row),
      }),
    );
    return true;
  }

  function wireOwnRowMenu(tr: HTMLElement, rowId: string): void {
    tr.addEventListener('contextmenu', (event) => {
      event.preventDefault();
      openOwnRowMenu(rowId, { x: event.clientX, y: event.clientY });
    });
  }

  /** Перепривязать навигацию и порядок к пересобранным строкам таблицы. */
  function refreshOwnRows(): void {
    ownNav?.refresh();
    ownReorder?.refresh();
  }

  /** Снять узлы строк (заглушка несохранённого типа) и обновить выделение. */
  function resetOwnRows(): void {
    ownRowNodes.clear();
    refreshOwnRows();
  }

  // Навигация ↑/↓ и Enter — общий компонент списка над ядром nav-core
  // (стандарт b6b2821d). Root — прокручиваемый контейнер таблицы.
  ownNav = createListNav<DraftProperty>(ownScroll, {
    entries: () => ownDraft,
    tokenOf: (row) => row.id,
    elementOf: (row) => ownRowNodes.get(row.id)?.tr ?? null,
    // Tab-стоп строки — ячейка имени (требование 6136196f, ошибка e13a6c24):
    // без объявления ядро списка принимало `[tabindex]`-ячейку за вложенный
    // контрол (правило 0854ecb1) и Enter строку не активировал — переход в
    // редактор значения «По умолчанию» был недостижим с клавиатуры. Roving
    // ведёт Tab-стопы сам (работа 0d842b67): таблица — одна остановка Tab.
    targetOf: (row) => ownRowNodes.get(row.id)?.nameCell ?? null,
    applyHighlight: (row) => {
      const id = row === null ? null : row.id;
      for (const [rowId, node] of ownRowNodes) {
        node.tr.classList.toggle(BINDING_ROW_CURRENT_CLASS, rowId === id);
      }
    },
    focus: (row) => ownRowNodes.get(row.id)?.nameCell.focus?.(),
    // Menu/Shift+F10 — меню строки у её координат (работа 0d842b67): тот же
    // словарь пунктов, что у мыши, своего разбора клавиши в экране нет.
    onMenu: (row) => openOwnRowMenu(row.id),
    onClick: (target) => {
      const row = ownRowOfNode(target);
      if (row === null) return;
      ownNav?.setCurrent(row);
      // Клик по редактору/кнопке не отбирает у него фокус — иначе ломаются
      // ввод дефолта и нажатия ✎/✕.
      const interactive = target.closest(
        'input, textarea, select, button, a, [contenteditable="true"]',
      );
      if (interactive === null) ownRowNodes.get(row.id)?.nameCell.focus?.();
    },
    onActivate: (row) => {
      const node = ownRowNodes.get(row.id);
      if (node === undefined) return;
      if (!focusOwnDefault(node.defaultCell)) node.nameCell.focus?.();
    },
  });

  // Переупорядочивание — общая компонента row-reorder: захват ВСЕЙ строки
  // (captureOf не сужаем), Alt+↑/↓ через nav-core, Esc и авто-прокрутка — в
  // drag-фасаде. Порядок — черновик, запись на «Применить и закрыть».
  ownReorder = createRowReorder<DraftProperty>(
    ownScroll,
    {
      rows: () =>
        reorderableOwnRows().flatMap((row) => {
          const node = ownRowNodes.get(row.id);
          return node === undefined ? [] : [{ entry: row, key: row.id, element: node.tr }];
        }),
      onMove: moveOwnRow,
    },
    {
      currentKey: () => ownNav?.token() ?? null,
      scrollHost: () => ownScroll,
    },
  );

  /** Toggles the `required` flag of a draft row (applied on «Применить и
   *  закрыть» — the table does not write the server mid-edit). */
  function setRequired(rowId: string, required: boolean): void {
    const row = ownDraft.find((d) => d.id === rowId);
    if (row === undefined || row.required === required) return;
    row.required = required;
    draftTouched = true;
    render();
  }

  /**
   * Opens the property manager dialog on the registry row that backs this
   * binding. The dialog itself warns about the network-wide impact.
   *
   * `registryCache` is normally warm (attaching a property — existing or
   * freshly created — merges it in right away, see
   * {@link openAttachPropertyDialog}), but it is still just a snapshot: a
   * miss can legitimately happen (e.g. another client created/renamed the
   * property between this dialog's last reload and the click). Rather than
   * a silent no-op (bug `da2d16c4-…` — «Править природу свойства…» did
   * nothing), fetch the row once and cache it; a genuine failure (the
   * property was deleted meanwhile) surfaces as an error dialog instead of
   * pretending the click never happened.
   */
  function editNature(row: DraftProperty): void {
    const cached = registryCache.get(row.property_id);
    if (cached !== undefined) {
      openPropertyManagerEditor(cached, () => void reload());
      return;
    }
    void etn.propertyRegistry
      .get(networkId, row.property_id)
      .then((reg) => {
        cacheAttachedRegistryRow(registryCache, reg);
        openPropertyManagerEditor(reg, () => void reload());
      })
      .catch((err) => {
        errorDialog(t('typeManager.editNatureProperties'), err);
      });
  }

  /** Stages the unbinding of one own row (persisted by «Применить и
   *  закрыть»). Values are NOT deleted — they become values-outside-type. */
  async function unbind(row: DraftProperty): Promise<void> {
    const ok = await confirmDialog(
      t('typeManager.otklyuchitProperty'),
      t('typeManager.otklyuchitPropertyTypeValuesOstanutsyaThoughts', row.key),
      true,
    );
    if (!ok) {
      // Отмена подтверждения: строка на месте, каретка и фокус — на ней
      // (меню к этому моменту закрыто; работа 0d842b67).
      ownNav?.setCurrent(row, { activate: true, focus: true });
      return;
    }
    // Сосед для каретки до пересборки: строка ниже, иначе выше.
    const index = ownDraft.findIndex((candidate) => candidate.id === row.id);
    const neighbour = ownDraft[index + 1] ?? ownDraft[index - 1] ?? null;
    if (!row.isNew) deletedIds = [...deletedIds, row.id];
    ownDraft = ownDraft.filter((d) => d.id !== row.id);
    draftTouched = true;
    render();
    if (neighbour !== null) {
      // Каретка и DOM-фокус — на соседней строке, прокрутка к ней.
      ownNav?.setCurrent(neighbour, { activate: true, focus: true, reveal: true });
    } else {
      // Удалили последнюю строку: таблица пуста и Tab её пропускает — фокус
      // на предыдущую доступную остановку (кнопка «Добавить свойство»).
      ownNav?.setCurrent(null);
      addPropertyBtn.focus?.();
    }
  }

  /** Renders the staged own table + the inherited table. */
  function render(): void {
    inheritedScroll.replaceChildren();
    ownScroll.replaceChildren();

    // Заглушка несохранённого типа (задача e7352642): свойства и отборы
    // недоступны, пока у типа нет id — «Типы источников»/«Типы назначений»
    // для нового свойства не настроить, потому что создаваемого типа ещё нет
    // в списках. Тот же подход, что на «Отборах» (уже было): единая
    // разметка-заглушка с кнопкой «Сохранить» (зелёная, та же команда, что
    // «Записать» в футере — пишет накопленный черновик без закрытия диалога,
    // после чего обе вкладки оживают). Заглушка живёт в таблице СВОБСТВЕННЫХ
    // свойств; унаследованная группа в этом состоянии пуста.
    if (liveTypeId === null) {
      ownScroll.append(
        renderNewTypeHint({
          message: t('typeManager.sohraniteTypeToDobavlyatPropertiesNovogo'),
          onSave,
        }),
      );
      inheritedScroll.append(
        el('p', 'muted', t('typeManager.propertiesPoyavyatsyaAfterSaveType')),
      );
      resetOwnRows();
      return;
    }

    if (inherited.length > 0) {
      const inhTable = el('table', 'table-list prop-table');
      const inhHead = el('thead');
      const inhHeadRow = el('tr');
      inhHeadRow.append(
        el('th', undefined, t('savedFilters.name')),
        el('th', undefined, t('attachments.label.type')),
        el('th', undefined, t('linksTab.istochnik')),
        el('th', undefined, t('typeManager.byDefault')),
        el('th'),
      );
      inhHead.append(inhHeadRow);
      inhTable.append(inhHead);
      const inhBody = el('tbody');
      for (const def of inherited) {
        const row = el('tr');
        const nameCell = el('td', undefined, def.key);
        const hint = def.mirrored === true
          ? t('typeManager.zerkalnoePropertyLinkPorozhdenoPropertyDrugogo', def.key)
          : def.description;
        if (hint !== null) {
          setTooltip(nameCell, hint);
          nameCell.append(span(' ⓘ', 'muted'));
        }
        row.append(nameCell);
        row.append(el('td', 'muted', VALUE_TYPE_LABELS[def.value_type]));
        const sourceLabel = def.mirrored === true
          ? t('typeManager.zerkalo', def.defined_on_name)
          : def.defined_on_name;
        row.append(el('td', 'muted', sourceLabel));
        // Колонка «По умолчанию» — редактор дефолта привязки (0.8.2): без
        // режимов, заполнено/пусто; пусто = общее значение стороны. У
        // зеркальной записи (mirrored) физической привязки нет — только
        // показ эффективного значения.
        const overridable = def.mirrored !== true;
        const dvCell = el('td');
        if (overridable) {
          dvCell.append(
            buildBindingDefaultCell({
              propertyId: def.property_id,
              valueType: def.value_type,
              config: def.config,
              allowedOppositeTypeIds: def.allowed_opposite_type_ids ?? [],
              initial: def.overridden_here === true ? def.default_value ?? null : null,
            }),
          );
        } else {
          dvCell.append(el('span', 'muted', formatDefault(def.default_value)));
        }
        row.append(dvCell);
        const actions = el('td');
        actions.style.whiteSpace = 'nowrap';
        // Кнопка дефолта/«сбросить» убрана (0.8.2): значение правится прямо в
        // колонке «По умолчанию», очистка поля снимает override — режимов нет.
        // Override описания сохраняет свой маленький диалог (транзитивность
        // описаний не менялась). Зеркальная запись (dde92461) не имеет
        // физической привязки — переопределять нечего.
        if (liveTypeId !== null && def.mirrored !== true) {
          actions.append(
            uiButton({
              label: t('typeManager.label.description'),
              role: 'secondary',
              size: 's',
              title: t('typeManager.title.pereopredelitDescriptionProperties'),
              onClick: () => showDescriptionOverrideDialog(def),
            }),
          );
        }
        if (liveTypeId !== null && def.description_overridden) {
          actions.append(
            uiButton({
              label: t('typeManager.label.reset'),
              role: 'secondary',
              size: 's',
              title: t('typeManager.resetOverrideDescription'),
              onClick: () => void clearDescriptionOverride(def),
            }),
          );
        }
        row.append(actions);
        inhBody.append(row);
      }
      inhTable.append(inhBody);
      inheritedScroll.append(inhTable);
    } else {
      inheritedScroll.append(el('p', 'muted', t('typeManager.unasledovannyhPropertiesNo')));
    }

    const table = el('table', 'table-list prop-table');
    const head = el('thead');
    const headRow = el('tr');
    headRow.append(
      el('th', undefined, t('savedFilters.name')),
      el('th', undefined, t('attachments.label.type')),
      el('th', undefined, t('typeManager.storona')),
      el('th', undefined, t('propertyManager.obyazatelnoe')),
      el('th', undefined, t('typeManager.byDefault')),
      el('th'),
    );
    head.append(headRow);
    table.append(head);
    const tbody = el('tbody');
    // Узлы строк для навигации/порядка собираются в этом же проходе: строки
    // пересобираются при каждом render, карта — тоже.
    ownRowNodes.clear();
    for (const row of ownDraft) {
      const tr = el('tr');
      tr.setAttribute('data-row-id', row.id);
      // Имя: для свойств-связей выводится имя соответствующей стороны
      // (`name_forward` для источника, `name_reverse` для назначения);
      // унаследованные привязки и бывшие зеркальные — также под обратным
      // именем (задача 935ec90e, требование 15b88319).
      const displayName = displayNameForSide(row);
      const nameCell = el('td', undefined, displayName);
      if (row.description !== null) {
        setTooltip(nameCell, row.description);
        nameCell.append(span(' ⓘ', 'muted'));
      }
      tr.append(nameCell);
      tr.append(el('td', 'muted', VALUE_TYPE_LABELS[row.value_type]));
      tr.append(el('td', 'muted', sideLabel(row.side)));
      const requiredCell = el('td');
      const requiredCheck = choiceControl('checkbox', {
        checked: row.required,
        onChange: (checked) => {
          setRequired(row.id, checked);
        },
      });
      requiredCell.append(requiredCheck);
      tr.append(requiredCell);
      // Колонка «По умолчанию» — тот же редактор без режимов (0.8.2):
      // значение копится в черновике и уезжает на «Применить и закрыть» (для
      // только что добавляемой привязки — после её создания).
      const dvCell = el('td');
      dvCell.append(
        buildBindingDefaultCell({
          propertyId: row.property_id,
          valueType: row.value_type,
          config: row.config,
          allowedOppositeTypeIds: row.allowedOppositeTypeIds ?? [],
          initial: row.defaultValue ?? null,
        }),
      );
      tr.append(dvCell);
      const actions = el('td');
      actions.style.whiteSpace = 'nowrap';
      // Кнопок порядка ▲/▼ больше нет (0.14.1, задача 1425457f): порядок —
      // row-reorder (перетаскивание всей строки, Alt+↑/↓, пункты меню).
      // Порядок общий для всего типа, включая привязки стороны «назначение»
      // (задача b044237d).
      actions.append(
        uiButton({
          label: '✎',
          role: 'secondary',
          size: 's',
          title: t('typeManager.editNaturePropertiesNameTypeValues'),
          onClick: () => editNature(row),
        }),
        uiButton({
          label: '✕',
          role: 'secondary',
          size: 's',
          title: t('typeManager.unsetPrivyazkuPropertiesValuesNotDeleted'),
          onClick: () => void unbind(row),
        }),
      );
      tr.append(actions);
      wireOwnRowMenu(tr, row.id);
      tbody.append(tr);
      ownRowNodes.set(row.id, { tr, nameCell, defaultCell: dvCell });
    }
    table.append(tbody);
    ownScroll.append(table);
    if (ownDraft.length === 0) {
      ownScroll.append(el('p', 'muted', t('typeManager.uTypeNoSobstvennyhProperties')));
    }
    // После пересборки строк перепривязываем навигацию и row-reorder к новым
    // узлам (набор строк читается из `ownDraft` динамически).
    refreshOwnRows();
  }

  /** Имя свойства в строке таблицы: для свойств-связей — имя стороны
   *  (`name_forward` для `source`, `name_reverse` для `target`); для
   *  скаляров и структурных — `key`. Использует кеш реестра и каталог
   *  типов связей. */
  function displayNameForSide(row: DraftProperty): string {
    if (row.value_type !== 'link' || row.side === null) return row.key;
    const linkTypeId = row.config?.link_type_id;
    if (typeof linkTypeId !== 'string' || linkTypeId === '') return row.key;
    const lt = store.state.linkTypes.find((t) => t.id === linkTypeId);
    if (lt === undefined) return row.key;
    return row.side === 'source' ? lt.name_forward : lt.name_reverse;
  }

  /** Loads (or reloads) the bindings from the server, plus the registry
   *  snapshot the «✎» button uses to jump into the property manager. */
  let everMounted = false;
  async function reload(): Promise<void> {
    // The table is built BEFORE its dialog mounts it, so the first reload runs
    // while still detached and must proceed. Skip only bodies that were
    // mounted and then discarded (the dialog closed or a newer body took over).
    if (everMounted && !box.isConnected) return;
    const sourceId = liveTypeId ?? previewParentId();
    if (sourceId === null) {
      // No catalogue at all (mid-migration) — show the empty state rather
      // than a forever-«Загрузка…» placeholder.
      render();
      return;
    }
    try {
      const [defs, registryRows] = await Promise.all([
        etn.types.listTypeProperties(networkId, ownerType, sourceId),
        // The registry powers the «✎» button (jump into the property manager);
        // it is also the source of truth for the attach dialog's «Создать и
        // подключить» suggestion when the user types a name the registry
        // already has. Cheap call (flat list).
        etn.propertyRegistry.list(networkId),
      ]);
      registryCache = new Map(registryRows.map((row) => [row.id, row]));
      if (liveTypeId !== null) {
        // An existing type: own rows seed the draft (once), inherited shown.
        // Mirrored link properties (dde92461) are synthesized by the server —
        // they have no `type_properties` binding, so they must never seed the
        // own draft (the diff planner would try to attach them); they render
        // in the inherited table with a «зеркало» source label instead.
        originalOwn = defs.filter((d) => !d.inherited && d.mirrored !== true);
        inherited = defs.filter((d) => d.inherited || d.mirrored === true);
        if (ownDraft.length === 0 && deletedIds.length === 0 && !draftTouched) {
          ownDraft = draftPropertiesFrom(originalOwn);
        }
      } else {
        // A new type: EVERYTHING the parent carries will be inherited.
        inherited = defs;
      }
    } catch (err) {
      // Ошибка чтения набора свойств — одной строкой в нижней таблице; верхняя
      // остаётся пустой, чтобы не дублировать сообщение.
      inheritedScroll.replaceChildren();
      ownScroll.replaceChildren(operationError(err));
      return;
    }
    if (box.isConnected) everMounted = true;
    render();
  }

  /**
   * Applies the staged own-binding changes to `targetId` (the created or
   * existing type). See {@link StagedPropertySection.applyChanges}. The
   * order matches the planner: unbinds first (so a freed binding never
   * collides with an attach of the same property), then
   * attaches/creates, then `set-role` patches, one trailing reorder.
   */
  async function applyChanges(targetId: string): Promise<boolean> {
    // Задача e7352642: для только что созданного типа после первой записи
    // `liveTypeId` ещё `null` (исходное значение), и `render()` показал бы
    // заглушку. Присваиваем сразу — следующий `render()` увидит реальный id
    // и нарисует живую таблицу свойств.
    liveTypeId = targetId;
    const plan = planPropertyDiff(originalOwn, ownDraft, deletedIds);
    for (const op of plan.ops) {
      try {
        if (op.kind === 'unbind') {
          await etn.types.removeTypeProperty(networkId, ownerType, targetId, op.id);
          originalOwn = originalOwn.filter((d) => d.id !== op.id);
          ownDraft = ownDraft.filter((d) => d.id !== op.id);
        } else if (op.kind === 'attach') {
          const created = await etn.types.createTypeProperty(
            networkId,
            ownerType,
            targetId,
            opToAttachInput(op),
          );
          // Bind the placeholder id to the real server id, so a retry after a
          // later failure does not try to create the same row twice.
          const row = ownDraft.find((d) => d.id === op.draftId);
          if (row !== undefined) {
            row.id = created.id;
            row.isNew = false;
            // The server returns the resolved nature in the binding payload —
            // refresh the immutable snapshot so the table keeps showing what
            // the registry now holds.
            row.property_id = created.property_id;
            row.key = created.key;
            row.value_type = created.value_type;
            row.config = created.config;
            row.description = created.description;
          }
          originalOwn = [...originalOwn, created];
        } else {
          await etn.types.updateTypeProperty(networkId, ownerType, targetId, op.id, {
            required: op.required,
          });
          originalOwn = originalOwn.map((d) =>
            d.id === op.id ? ({ ...d, required: op.required } as PropertyDefinition) : d,
          );
        }
      } catch (err) {
        errorLine.show(errText(err), errorAddress);
        render();
        return false;
      }
    }
    if (plan.needsReorder) {
      try {
        await etn.types.reorderTypeProperties(
          networkId,
          ownerType,
          targetId,
          ownDraft.map((d) => d.id),
        );
      } catch (err) {
        errorLine.show(errText(err), errorAddress);
        return false;
      }
    }
    // Дефолты привязок (0.8.2): пишутся после attach/reorder — сервер требует,
    // чтобы свойство было привязано к типу (для только что добавленных строк
    // это верно лишь сейчас). Пустое значение — сброс override.
    const attachedPropertyIds = new Set<string>([
      ...ownDraft.map((d) => d.property_id),
      ...inherited.map((d) => d.property_id),
    ]);
    for (const write of collectBindingDefaultWrites([...bindingDefaults.values()], attachedPropertyIds)) {
      try {
        await etn.types.setPropertyDefaultOverride(
          networkId,
          ownerType,
          targetId,
          write.propertyId,
          write.value,
        );
      } catch (err) {
        errorLine.show(errText(err), errorAddress);
        render();
        return false;
      }
      const draftEntry = bindingDefaults.get(write.propertyId);
      if (draftEntry !== undefined) draftEntry.initial = draftEntry.value;
    }
    deletedIds = [];
    // Черновик привязок записан — «грязного» состояния больше нет (b58f6aad):
    // следующий Esc/крестик не должен требовать подтверждения.
    draftTouched = false;
    errorLine.clear();
    render();
    // Refresh the inherited view too: reparenting on the same apply may have
    // changed what this type receives from its ancestors.
    if (liveTypeId !== null) void reload();
    return true;
  }

  /**
   * Escape в редакторе значения привязки (работа 0d842b67): набранное не
   * зафиксировано, каретка и фокус — на строке. Редакторы таблицы коммитят по
   * blur, а перерисовка снимает сфокусированный input: браузер успевает
   * прислать blur, и запланированный микрозадачей коммит записал бы ввод в
   * черновик уже после отмены. Поэтому значение черновика до правки держится в
   * `pendingDefaultCancel` — `write` такой коммит не принимает, — а микрозадача
   * после перерисовки возвращает значение и каретку. Диалог редактора типа
   * отдаёт Escape этому шву (`DialogOptions.onEscape`): иначе Esc закрыл бы
   * диалог. Вне редактора значения шов молчит — Esc работает как прежде.
   */
  function cancelBindingEdit(): boolean {
    const active = document.activeElement as HTMLElement | null;
    if (active === null) return false;
    const row = ownDraft.find((candidate) => {
      const node = ownRowNodes.get(candidate.id);
      return node !== undefined && node.defaultCell.contains(active);
    });
    if (row === undefined) return false;
    const draftEntry = bindingDefaults.get(row.property_id);
    pendingDefaultCancel = { propertyId: row.property_id, value: draftEntry?.value };
    render();
    // Микрозадача идёт после blur-коммита снятой ячейки: к этому моменту он
    // либо проглочен `write`, либо не случился — в обоих случаях возвращаем
    // значение до правки и фокус на строку (перерисовка его сбрасывает).
    queueMicrotask(() => {
      if (pendingDefaultCancel === null || pendingDefaultCancel.propertyId !== row.property_id) {
        return;
      }
      const cancel = pendingDefaultCancel;
      pendingDefaultCancel = null;
      if (draftEntry !== undefined) draftEntry.value = cancel.value;
      render();
      ownNav?.setCurrent(row, { activate: true, focus: true, reveal: true });
    });
    return true;
  }

  void reload();
  return {
    root: box,
    refreshPreview: (): void => {
      if (liveTypeId === null) void reload();
    },
    applyChanges,
    cancelBindingEdit,
    hasChanges: (): boolean => {
      // Подготовленные действия над привязками помечаются `draftTouched`
      // (добавление, снятие, порядок, `required`), дефолты — сравнением
      // черновика с загруженным снимком строки «По умолчанию».
      if (draftTouched) return true;
      for (const entry of bindingDefaults.values()) {
        if (formDirty(entry.initial, entry.value)) return true;
      }
      return false;
    },
    onSave,
    dispose: (): void => {
      ownReorder?.destroy();
      ownReorder = null;
      ownNav?.destroy();
      ownNav = null;
    },
  };
}

/** Подпись стороны привязки — колонка «Сторона» таблицы свойств типа и
 *  списка «Добавить свойство»: «источник» / «назначение» / «—» (скаляры и
 *  структурные строки). */
export function sideLabel(side: LinkPropertySide | null): string {
  if (side === 'source') return t('typeManager.istochnik');
  if (side === 'target') return t('typeManager.naznachenie');
  return '—';
}

/**
 * Result of the «Добавить свойство» dialog: a new draft row the caller
 * appends to its own-bindings list (or `null` when the user cancelled).
 * The row is fully resolved — the registry id (`property_id`) and the
 * immutable nature snapshot are both known — so the table can render it
 * without a second registry round-trip. `registry` is the source row the
 * pick came from — the caller merges it into its own `registryCache` right
 * away (bug `da2d16c4-…`: a property attached — existing or freshly created
 * via «Добавить…» — was invisible to the type editor's own `registryCache`
 * snapshot until the next full `reload()`, so the table's «✎ Править
 * природу свойства» button silently no-op'd on it).
 */
interface AttachDialogResult {
  draft: DraftProperty;
  registry: RegistryRow;
}

/**
 * «Добавить свойство» dialog (0.6.5; задача 298fe6f3; 0.8.2 — перевод на общий
 * список `lib/property-list.ts`, задача 6ebde54e).
 *
 * Список — общий компонент в режиме ПИКЕРА: строки скаляров и обеих сторон
 * свойства-связи, колонки «Имя» / «Тип значения» / «Кол-во типов», поиск по
 * имени и описанию, ↑/↓ и единая активация Enter/клик — выбор строки (у конца
 * связи выбор несёт сторону) и закрытие пикера. Уже подключённые имена этой
 * стороны заблокированы и помечены, второе имя той же связи остаётся доступным
 * (правила 0.8.2, коммиты c896aee / 6e17543). Кнопки низа: **Отмена**,
 * **Создать свойство** (общий редактор свойства — то же диалог, что у
 * менеджера) и **Выбрать** (активирует выделенную строку).
 *
 * Привязка свойства, которое кто-то из ПОТОМКОВ типа уже несёт, спрашивает
 * подтверждение заранее — с именами конкретных типов и тем, что именно
 * произойдёт (их привязки перенимаются наследованием, значения не меняются).
 */
async function openAttachDialog(opts: {
  networkId: string;
  /** The edited type's kind — scopes the usage lookup of the warning. */
  ownerType: TypeOwnerType;
  /** Catalogues used by the «already bound to a descendant» warning. `null`
   *  suppresses the check (the editor is creating a new type that has no
   *  descendants yet). */
  types: readonly ThoughtType[] | readonly LinkType[] | null;
  /** The edited type's id — roots the «descendants already carry it» check.
   *  `null` while a NEW type is being created (no descendants yet). */
  typeId: string | null;
  /** The edited type's display name for warning texts (null for a new type). */
  editedTypeName: string | null;
  /** Занятые стороны собственных привязок типа: property_id → стороны
   *  (пустой набор — скалярное свойство). Блокирует повторный выбор того же
   *  ИМЕНИ свойства-связи (имя однозначно определяет сторону). */
  existingSides: ReadonlyMap<string, ReadonlySet<LinkPropertySide>>;
  /** Property ids inherited from the type's ancestors (or the picked parent's
   *  whole set for a new type) — shown as «унаследовано», not pickable. */
  inheritedPropertyIds: ReadonlySet<string>;
}): Promise<AttachDialogResult | null> {
  const { networkId, ownerType, types, typeId, editedTypeName, existingSides, inheritedPropertyIds } = opts;
  let registryRows: RegistryRow[];
  try {
    registryRows = await etn.propertyRegistry.list(networkId);
  } catch (err) {
    errorDialog(t('properties.title.addProperty'), err);
    return null;
  }
  // Имена сторон берутся из каталога типов связей — догружаем недостающие,
  // пока диалог ещё не открыт (общий загрузчик списка свойств).
  await ensurePropertyLinkTypes(networkId, registryRows);

  return new Promise((resolve) => {
    const errorLine = footerErrorLine();
    /**
     * Идёт выбор строки: «Выбрать»/Enter/двойной клик по строке запускают
     * асинхронную проверку перенимаемых привязок, и второй выбор за время
     * первой проверки не нужен (ошибка ef89c5c8). На время проверки кнопки
     * футера disabled — правило панели кнопок «на busy все disabled».
     */
    let selecting = false;
    let selectBtn: HTMLButtonElement | null = null;
    let createBtn: HTMLButtonElement | null = null;
    let cancelBtn: HTMLButtonElement | null = null;
    const setBusy = (value: boolean): void => {
      selecting = value;
      if (selectBtn !== null) selectBtn.disabled = value;
      if (createBtn !== null) createBtn.disabled = value;
      if (cancelBtn !== null) cancelBtn.disabled = value;
    };

    /** Строки каталога по текущему снимку каталога типов связей. */
    const list = buildPropertyList({
      mode: 'picker',
      searchPlaceholder: t('actions.search'),
      callbacks: {
        rowBlocked: (row) => rowBlockReason(row, existingSides, inheritedPropertyIds),
        onActivate: (row) => void choose(row),
        onEdit: (row) =>
          openPropertyManagerEditor(
            row.registry,
            () => void refreshRegistry(null),
            (created) => void refreshRegistry(created.id),
          ),
      },
    });
    list.setRows(buildPropertyListRows(registryRows, store.state.linkTypes));

    /** Активация строки: подтверждение перенимаемых привязок потомков, затем
     *  возврат черновика привязки — выбранное имя задаёт сторону. */
    async function choose(row: PropertyListRow): Promise<void> {
      if (selecting) return;
      setBusy(true);
      try {
        errorLine.clear();
        const warning = await warnDescendantBindings(networkId, row.registry, {
          ownerType,
          types,
          typeId,
          editedTypeName,
        });
        if (warning !== null) {
          const ok = await confirmDialog(t('typeManager.podklyuchitProperty'), warning, true);
          if (!ok) return;
        }
        close();
        resolve({
          draft: attachDraftFromExisting(row.registry, row.side, row.name),
          registry: row.registry,
        });
      } catch (err) {
        // Обработчик кнопки запускается через `void`: исключение проверки или
        // подтверждения иначе ушло бы unhandled rejection, а «Выбрать» молча
        // перестала бы работать. Показываем его в футере диалога (как ошибки
        // записи вкладки) — диалог остаётся рабочим.
        errorLine.show(errText(err));
      } finally {
        // Снятие флага и восстановление кнопок — при любом исходе (ошибка
        // ef89c5c8): после исключения «Выбрать» снова работает.
        setBusy(false);
      }
    }

    /** Перечитывает реестр (после того как общий редактор создал свойство) и
     *  перерисовывает список, выделяя строку созданного свойства. */
    async function refreshRegistry(highlightPropertyId: string | null): Promise<void> {
      try {
        registryRows = await etn.propertyRegistry.list(networkId);
      } catch {
        /* оставляем старый список — редактор уже отчитался об ошибке */
      }
      await ensurePropertyLinkTypes(networkId, registryRows);
      list.setRows(buildPropertyListRows(registryRows, store.state.linkTypes));
      if (highlightPropertyId !== null) {
        // Новое свойство-связь даёт строку источника (`:source`); скаляр —
        // строку с самим id. Оба вызова безвредны: отсутствующей строки нет.
        list.selectRow(`${highlightPropertyId}:source`);
        list.selectRow(highlightPropertyId);
      }
    }

    const body = div('form-stack list-dialog-body');
    body.append(list.root);

    const close = showDialog({
      title: t('properties.title.addProperty'),
      body,
      size: 'l',
      // Высота стабильна: задана ролью, не содержимым списка (правило 9
      // требования 11ddd910, ошибка f68bb43c).
      fixedHeight: true,
      // Ошибки списка/записи — в панели кнопок (требование 397c5a56).
      footerError: errorLine,
      buttons: [
        {
          label: t('actions.cancel'),
          ref: (btn) => {
            cancelBtn = btn;
          },
        },
        {
          label: t('typeManager.label.createProperty'),
          keepOpen: true,
          ref: (btn) => {
            createBtn = btn;
          },
          onClick: () => {
            openPropertyManagerEditor(
              null,
              () => void refreshRegistry(null),
              // Выделяем свежую строку, чтобы ещё одно Enter/«Выбрать» её подключило.
              (created) => void refreshRegistry(created.id),
            );
          },
        },
        {
          label: t('actions.select'),
          primary: true,
          keepOpen: true,
          ref: (btn) => {
            selectBtn = btn;
          },
          onClick: () => {
            const row = list.selected();
            if (row !== null) void choose(row);
          },
        },
      ],
      onMount: () => list.focus(),
    });
  });
}

/** Builds the draft row for «attach existing» — `property_id` set, nature
 *  snapshot copied from the registry row. `side` — сторона привязки
 *  (`source`/`target`), заданная выбранным ИМЕНЕМ строки списка (задача
 *  298fe6f3); `null` для скаляров. `name` — имя выбранной строки (у
 *  свойства-связи — имя стороны): попадает в снимок `key`, чтобы строка
 *  таблицы верно называлась, даже если каталог типов связей ещё не догружен.
 *  Экспортирована для юнит-теста. */
export function attachDraftFromExisting(
  row: RegistryRow,
  side: LinkPropertySide | null,
  name?: string,
): DraftProperty {
  return {
    id: nextDraftPropertyId(),
    isNew: true,
    property_id: row.id,
    side,
    required: false,
    key: name ?? row.name,
    value_type: row.value_type,
    config: row.config,
    description: row.description,
  };
}

/**
 * Returns a human-readable warning when attaching `row` will take over the
 * bindings of the edited type's DESCENDANTS, or `null` when nothing like
 * that happens (the common case — most picks are warning-free).
 *
 * The server's subtree dedupe is automatic (0.6.5, 03-server-api.md §8):
 * attaching a property a descendant already carries is allowed, the
 * descendant's own binding is dropped in the same transaction, and the
 * stored values never change — from that point the descendant inherits the
 * property from the edited type. The warning names the concrete types and
 * spells out both what disappears (their own «Свойства типа» row) and what
 * never changes (the values), so the user can decide knowingly.
 *
 * Exact check (0.6.5 приёмка): the property's usage is fetched and crossed
 * with the edited type's subtree — the previous types_count-based heuristic
 * warned on EVERY property bound anywhere, even when no descendant carried
 * it.
 */
async function warnDescendantBindings(
  networkId: string,
  row: RegistryRow,
  ctx: {
    ownerType: TypeOwnerType;
    types: readonly ThoughtType[] | readonly LinkType[] | null;
    /** The edited type's id — `null` while a NEW type is being created. */
    typeId: string | null;
    /** The edited type's display name (null for a new type). */
    editedTypeName: string | null;
  },
): Promise<string | null> {
  const { ownerType, types, typeId, editedTypeName } = ctx;
  // A brand-new type has no descendants to take over.
  if (types === null || typeId === null || editedTypeName === null) return null;
  // Fast pre-filter: nobody bound the property at all — no request needed.
  if (row.types_count === 0) return null;
  const descendants = subtreeTypeIds(types, typeId);
  descendants.delete(typeId);
  if (descendants.size === 0) return null;
  let usage: Awaited<ReturnType<typeof etn.propertyRegistry.usage>>;
  try {
    usage = await etn.propertyRegistry.usage(networkId, row.id);
  } catch {
    // No usage data — do not scare the user; the server re-checks on attach.
    return null;
  }
  const names = usage.bindings
    .filter((b) => b.owner_type === ownerType && descendants.has(b.owner_id))
    .map((b) => b.owner_name);
  if (names.length === 0) return null;
  const nameList = names.map((n) => `«${n}»`).join(', ');
  return (
    t('typeManager.propertyConnectedTipamPotomkamPodklyuchitIts', [row.name, nameList, editedTypeName])
  );
}

/** Human-readable default value for a table cell. */
function formatDefault(value: unknown): string {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'boolean') return value ? t('valueEditor.da') : t('valueEditor.no');
  if (Array.isArray(value)) {
    // Дефолт свойства-связи — набор целей (bb67e546): счётчик, подписи в
    // диалоге.
    const n = value.length;
    const form = n % 10 === 1 && n % 100 !== 11 ? t('typeManager.target') : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? t('typeManager.targets') : t('typeManager.celey');
    return `${n} ${form}`;
  }
  return String(value);
}

/**
 * Тело `setPropertyDefaultOverride` для колонки «По умолчанию» привязки
 * (0.8.2, ADR «дефолт свойства живёт на привязке»): свойство-связь — набор id
 * целей (`string[]`), скаляр — значение по виду свойства; пусто — `null`
 * (override снимается, действует общее значение стороны). Чистая — юнит-тест
 * (`type-manager-default.test.ts`).
 */
export function bindingDefaultPayload(
  valueType: PropertyValueType,
  value: unknown,
): string | number | boolean | string[] | null {
  return valueType === 'link' ? linkDefaultPayload(value) : scalarDefaultPayload(value);
}

/**
 * Черновик дефолта одной привязки в редакторе типа (0.8.2): вкладка
 * «Свойства» ничего не пишет на сервер до «Применить и закрыть», поэтому
 * значение колонки «По умолчанию» копится здесь и уезжает одной пачкой
 * `setPropertyDefaultOverride`.
 */
export interface BindingDefaultDraft {
  /** Registry `property_id` привязки — сервер принимает его наравне с id
   *  самой привязки (`type_properties.id`). */
  propertyId: string;
  valueType: PropertyValueType;
  /** Снимок дефолта привязки на момент открытия редактора (для diff). */
  initial: unknown;
  /** Текущее значение поля «По умолчанию»; `null` — пусто (общее стороны). */
  value: unknown;
}

/** Запись дефолта привязки, уезжающая на «Применить и закрыть». */
export interface BindingDefaultWrite {
  propertyId: string;
  /** Тело `setPropertyDefaultOverride`: значение или `null` (сброс override). */
  value: string | number | boolean | string[] | null;
}

/**
 * Отбирает дефолты привязок, которые надо записать на «Применить и закрыть»
 * (0.8.2): только реально изменившиеся, и только для привязок, которые сейчас
 * есть в таблицах вкладки (`attached` — registry `property_id` собственных и
 * унаследованных строк). Пустое значение (`null`) — сброс override, при
 * создании мысли тогда действует общее значение стороны. Чистая — юнит-тест
 * (`type-manager-default.test.ts`).
 */
export function collectBindingDefaultWrites(
  drafts: readonly BindingDefaultDraft[],
  attached: ReadonlySet<string>,
): BindingDefaultWrite[] {
  const writes: BindingDefaultWrite[] = [];
  for (const draftEntry of drafts) {
    if (!attached.has(draftEntry.propertyId)) continue;
    const next = bindingDefaultPayload(draftEntry.valueType, draftEntry.value);
    const before = bindingDefaultPayload(draftEntry.valueType, draftEntry.initial);
    if (sameDefaultPayload(next, before)) continue;
    writes.push({ propertyId: draftEntry.propertyId, value: next });
  }
  return writes;
}

/** Одинаковы ли два тела `setPropertyDefaultOverride` (порядок набора целей
 *  значим — как его отдаёт редактор чипов). */
function sameDefaultPayload(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The description-override dialog (task «Добавить описание (description) к
 * определениям свойств типов»): sets the effective description of an inherited
 * property for this type, or resets the override. Empty field = no override.
 * Дефолт значения такой диалог больше не имеет (0.8.2): он правится прямо в
 * колонке «По умолчанию» вкладки «Свойства».
 */
function openDescriptionOverrideDialog(opts: {
  networkId: string;
  ownerType: TypeOwnerType;
  typeId: string;
  def: EffectiveTypeProperty;
  onDone: () => void;
}): void {
  const { networkId, ownerType, typeId, def, onDone } = opts;
  const errorLine = footerErrorLine();

  const area = fieldTextarea();
  area.value = def.description ?? '';
  area.rows = 5;
  area.placeholder = t('typeManager.descriptionPropertiesThisTypeEmptyNasleduetsya');

  const body = div('form-stack');
  const hint = el(
    'p',
    'muted',
    t('typeManager.propertyNasleduetsyaTypeHereZadaetsyaDescription', [def.key, def.defined_on_name]),
  );
  hint.style.margin = '0';
  body.append(hint, area);

  // Пока PATCH ждёт сервер, кнопки футера disabled (ошибка ef89c5c8): второй
  // клик отправлял второй запрос того же значения.
  let applying = false;
  let applyBtn: HTMLButtonElement | null = null;
  let resetBtn: HTMLButtonElement | null = null;
  let cancelBtn: HTMLButtonElement | null = null;
  const setBusy = (value: boolean): void => {
    applying = value;
    if (applyBtn !== null) applyBtn.disabled = value;
    if (resetBtn !== null) resetBtn.disabled = value;
    if (cancelBtn !== null) cancelBtn.disabled = value;
  };

  /** Applies the override (or clears it when the field is empty). */
  async function apply(close: () => void): Promise<void> {
    if (applying) return;
    const description = area.value.trim();
    setBusy(true);
    try {
      await etn.types.setPropertyDescriptionOverride(
        networkId,
        ownerType,
        typeId,
        def.id,
        description === '' ? null : description,
      );
      onDone();
      close();
    } catch (err) {
      errorLine.show(errText(err));
    } finally {
      setBusy(false);
    }
  }

  showDialog({
    title: t('typeManager.descriptionProperties', def.key),
    body,
    size: 's',
    // Ошибка записи — в панели кнопок (требование 397c5a56).
    footerError: errorLine,
    // Грязная форма (требование b58f6aad): Esc/крестик при правке описания
    // требуют подтверждения; «Сохранить» идёт тем же путём, что «Применить».
    dirty: {
      isDirty: () => area.value !== (def.description ?? ''),
      save: (close) => void apply(close),
    },
    buttons: [
      {
        label: t('actions.cancel'),
        ref: (btn) => {
          cancelBtn = btn;
        },
      },
      ...(def.description_overridden
        ? [
            {
              label: t('typeManager.label.resetOverride'),
              keepOpen: true,
              ref: (btn) => {
                resetBtn = btn;
              },
              onClick: (close: () => void): void => {
                if (applying) return;
                void (async () => {
                  setBusy(true);
                  try {
                    await etn.types.setPropertyDescriptionOverride(
                      networkId,
                      ownerType,
                      typeId,
                      def.id,
                      null,
                    );
                    onDone();
                    close();
                  } catch (err) {
                    errorLine.show(errText(err));
                  } finally {
                    setBusy(false);
                  }
                })();
              },
            } satisfies DialogButton,
          ]
        : []),
      {
        label: t('actions.apply'),
        primary: true,
        keepOpen: true,
        ref: (btn) => {
          applyBtn = btn;
        },
        onClick: (close) => void apply(close),
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// Метаданные (задача 04cd9794)
// ---------------------------------------------------------------------------

/** Преобразует ThoughtType DTO в плоский набор полей для блока «Метаданные». */
function buildMetadataRowsFromType(type: ThoughtType): HTMLElement {
  const fields: MetadataFields = {
    id: type.id,
    createdAtMs: type.created_at_ms ?? type.created_at,
    createdBy: type.created_by ?? null,
    updatedAtMs: type.updated_at_ms ?? type.updated_at,
    updatedBy: type.updated_by ?? null,
  };
  return buildMetadataRows(fields);
}

// ---------------------------------------------------------------------------
// Reparent confirmation (задача 8ea1ab6a, 0.8.2)
//
// Смена parent_id у используемого типа мысли проходит через двухшаговый
// сценарий: первый PATCH → 422 с details.kind = 'reparent_impact' и
// thoughts_count; UI показывает таблицу последствий и просит подтвердить;
// повторный PATCH с confirmed=true применяет правку. Ниже — узкие помощники:
// type guard на структуру details и сама модалка подтверждения. Импорт
// находится в шапке файла, чтобы не тянуть confirmDialog во все вложенные
// области.
// ---------------------------------------------------------------------------

/** Структура details, возвращаемых сервером при 422 reparent_impact. */
export interface ReparentImpactDetails {
  kind: 'reparent_impact';
  affected_type_ids: string[];
  /** Число живых мыслей, у которых поменяется эффективный набор свойств. */
  thoughts_count: number;
  requires_confirmation: true;
}

/**
 * Type guard для 422, требующего подтверждения смены родителя. Сервер
 * присылает `details.kind === 'reparent_impact'` и `requires_confirmation:
 * true`; см. задачу 8ea1ab6а (0.8.2).
 */
export function isReparentImpact(details: unknown): details is ReparentImpactDetails {
  if (typeof details !== 'object' || details === null) return false;
  const d = details as Record<string, unknown>;
  return d.kind === 'reparent_impact' && d.requires_confirmation === true;
}

/**
 * Диалог подтверждения смены родителя у типа мысли. Контракт — `confirmDialog`
 * из `lib/dialog.ts`: `true` — пользователь подтвердил, `false` — отменил
 * (Esc, ×, кнопка «Отмена»). Текст строится по правилам задачи: без
 * вопросов о визуале, по существу — что именно поменяется у живых мыслей
 * и каков риск висячих override'ов.
 */
export async function confirmReparentImpactDialog(
  _currentParentId: string | null,
  thoughtsCount: number,
): Promise<boolean> {
  const noun = thoughtsCount === 1 ? t('clipboard.thought2') : thoughtsCount < 5 ? t('clipboard.thoughts') : t('clipboard.thoughts');
  const message =
    t('typeManager.changeParentPovliyaetIzmenitsyaSostavNasleduemyh', [thoughtsCount, noun, thoughtsCount === 1 ? t('typeManager.nee') : t('typeManager.nih')]);
  return confirmDialog(t('typeManager.changeParentTypeThought'), message);
}

