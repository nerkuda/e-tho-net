/**
 * Дерево условий отбора — рендер-слой редактора (задача ТП 11b2509a «Редактор:
 * базовый компонент», требование-элемент fc65b647; требования 5ef1bce1
 * «тонированная вложенность и маркер НЕ», 502f1922 «сгруппированные списки
 * операторов»; ADR 30ff83bb «дерево — развитие одного конструктора», ADR
 * 4154811f «два библиотечных модуля: filter-tree и filter-value»).
 *
 * Слой рисует и ведёт ТОЛЬКО представление: группы-блоки (рамка с селектором
 * коннекции и НЕ-переключателем в заголовке), строки-условия
 * `[Что][Оператор][Значение]`, бледные связаторы «И»/«ИЛИ»-индикаторы,
 * тонированную вложенность, сворачивание групп и крестики удаления, кнопки
 * «+ условие» / «+ группа».
 *
 * **Данные и состояние — единая модель `lib/filter-builder.ts`**
 * (`FilterCriteriaState.tree`, типы `FilterTreeGroup`/`FilterTreeLeaf`).
 * Второй модели состояния, второго конвертера в wire и второго словаря
 * операторов здесь нет (ADR 23fab347/30ff83bb, сторож `guard-filter-builder`):
 * состав операторов спрашивается у реестра профилей `@etn/shared`
 * (`filterProfileOperators`), подписи кодов — из словаря конструктора
 * (`astOperatorLabel`), тона — из токенов темы (`styles/tokens.css`).
 *
 * **Значение листа** редактирует виджет ячейки значения следующей задачи
 * (`lib/filter-value.ts`); до него слот рисует заглушку с видом значения.
 * Точка расширения — `ctx.renderValue`.
 *
 * **Диагностика строк** (элемент интерфейса 4e634c9a) приходит готовым списком
 * (`ctx.issues` из `lib/filter-diagnostics.ts`): красная запись подсвечивает
 * строку и запрещает применение, жёлтая — только подсвечивает; у каждой строки
 * видна точная причина, а переход/автоправка срабатывает по клику на сам текст
 * причины (отдельной кнопки «исправить» нет — п.10). Записи без адреса строки
 * дерево не показывает — их место в тултипе превью футера.
 *
 * **Вид** — из дизайн-системы (фасады `lib/ui` — файловыми импортами, как в
 * `lib/filter-form.ts`: barrel тянет регистрацию вендора и не грузится в
 * DOM-шиме юнит-тестов): кнопки `uiButton`/`iconButton`, сегменты
 * `segmentedControl`, тумблер `toggleButton`, поле `fieldInput`, всплывающая
 * панель `openPopover`. Свой CSS-модуль (`styles/filter-tree.css`) несёт только
 * роли, которых в дизайн-системе нет: рамка группы, связатор, тон вложенности,
 * строка диагностики. Класс строки диагностики — `FILTER_TREE_ISSUE_CLASS`
 * (`ft-issue`).
 *
 * **Профиль контекста — параметр** (`ctx.profile`): он задаёт состав операндов
 * списка «Что», набор операторов и подпись целевой сущности в заголовке. Сам
 * каркас от профиля не зависит.
 *
 * **Фокус строк — roving** (стандарт 6136196f, задача 9ccc567b): дерево —
 * одна остановка Tab. Каретка живёт на `.ft-item`, DOM-фокус следует за ней,
 * внутренние контролы (поля, кнопки) и фраза диагностики выведены из
 * Tab-обхода и достижимы после входа в строку Enter/Space. Ход по строкам и
 * Home/End/PgUp/PgDn — правила `lib/ui/nav-core` через фасад списка
 * (`lib/ui/list.ts`); своего разбора стрелок дерево не заводит. Команды
 * переноса `Alt+↑/↓/←/→` не меняются.
 */

import {
  AST_OPERATOR_DESCRIPTIONS,
  FILTER_LINK_EDGE_STATE_LABELS,
  FILTER_LINK_EDGE_STATE_UI_DEFAULT,
  FILTER_LINK_EDGE_STATES,
  getFilterProfile,
  typeNameKey,
  type FilterAstEntity,
  type FilterAstEntityKind,
  type FilterAstGroupOp,
  type FilterAstOperator,
  type FilterProfileId,
  type LinkType,
  type NetworkProperty,
  type PropertyValueType,
  type ThoughtType,
} from '@etn/shared';

import { clear, div, el, setTooltip, span } from './dom.js';
import { binding, defineKeyContext, pushKeyContext, undefineKeyContext } from './keymap.js';
import { registerThoughtDropField } from './thought-drop.js';
import type { ThoughtDropPayload } from './thought-drop-pure.js';
import {
  createDragTree,
  resolveDragTreeRowTarget,
  type DragTreeDropEvent,
  type DragTreeDropPosition,
  type DragTreeItem,
  type DragTreeTarget,
} from './ui/drag-tree.js';
import {
  astOperatorLabel,
  defaultFilterTreeGroup,
  defaultFilterTreeLeaf,
  FILTER_COLLECTION_PREDICATE_KINDS,
  filterLeafDefaultValue,
  filterLeafImplicitOperator,
  filterOperandDefaultOperator,
  filterOperandLabel,
  filterProfileOperands,
  filterProfileOperators,
  normalizeFilterTreeRoot,
  OPERAND_KIND_LABELS,
  withReverseLinkPropertySides,
  type FilterCriteriaState,
  type FilterTreeGroup,
  type FilterTreeLeaf,
  type FilterTreeNode,
  type FilterTreeOperand,
  type FilterTreeValue,
} from './filter-builder.js';
// Диагностика строк (элемент 4e634c9a): записи ядра и проверки конструктора
// сведены одним модулем — дерево только раскладывает их по адресам строк.
import {
  filterIssueForNode,
  filterIssueNodePath,
  filterIssueReason,
  sameFilterIssues,
  type FilterIssue,
} from './filter-diagnostics.js';
import { VALUE_TYPE_LABELS, valueTypeIconName } from './property-list.js';
// Подтверждение сброса собранной под-выборки при смене свойства строки: правило
// живёт в модуле модального слоя (`lib/filter-subquery.ts`, элемент f5005daa).
import { confirmFilterSubqueryReset } from './filter-subquery.js';
// Панель списка монтируется в `document.body` — вне модального диалога; в
// модальном хосте её надо взять в фокус-ловушку верхнего диалога (ошибка a08eea45).
import { holdTopDialogFocusContainer } from './dialog.js';
// Фасады дизайн-системы — из файлов каталога, как в соседнем `lib/filter-form.ts`:
// barrel `lib/ui/index.ts` тянет за собой регистрацию вендора (webawesome/vaadin)
// и не грузится в юнит-тестах и на клиентском DOM-шиме. Правила `lib/ui`
// (без голого вендора, единый вид) соблюдены — используются только фасады.
import { uiButton, iconButton } from './ui/button.js';
import { checkboxRow, choiceGroup } from './ui/choice-row.js';
import { fieldInput, wrapClearable } from './ui/field.js';
import { svgIcon, type IconName } from './ui/icon.js';
import { openPopover, type PopoverHandle } from './ui/popover.js';
import { toggleButton } from './ui/toggle.js';
import { createListNav, type ListNavHandle } from './ui/list.js';
import { t } from './i18n.js';
import { captureFocusWithin } from './focus-keep.js';

// ---------------------------------------------------------------------------
// Тона вложенности (требование 5ef1bce1)
// ---------------------------------------------------------------------------

/**
 * Точек палитры в цикле тонированной вложенности. Четыре — минимум требования
 * «цикл не менее 4 тонов»: соседние уровни не совпадают по тону, пятый уровень
 * снова первый тон. Значения тонов — токены темы `--ft-tone-N`
 * (`styles/tokens.css`, обе темы), хардкода hex в модуле и его CSS нет.
 */
export const FILTER_TREE_TONE_COUNT = 4;

/** Классы тонов — порядок совпадает с циклом глубины. */
const TONE_CLASSES: readonly string[] = ['ft-tone-1', 'ft-tone-2', 'ft-tone-3', 'ft-tone-4'];

/** Индекс тона для глубины: цикл палитры (0 — корневая группа). */
export function filterTreeToneIndex(depth: number): number {
  const d = Number.isFinite(depth) ? Math.max(0, Math.trunc(depth)) : 0;
  return d % FILTER_TREE_TONE_COUNT;
}

/** Класс тона для глубины группы. */
export function filterTreeToneClass(depth: number): string {
  return TONE_CLASSES[filterTreeToneIndex(depth)]!;
}

// ---------------------------------------------------------------------------
// Адресация узлов модели путём (индексы детей от корня)
// ---------------------------------------------------------------------------

/**
 * Путь узла: индексы детей от корня (`[]` — сама корневая группа). Та же
 * адресация, что в `FilterTreeIssue.path` модели, — второй схемы нет.
 */
export type FilterTreePath = readonly number[];

/** Ключ пути для карт представления (свёрнутые группы и т. п.). */
export function filterTreePathKey(path: FilterTreePath): string {
  return path.join('.');
}

/** Узел по пути; `null` — путь не ведёт к узлу. */
export function filterTreeNodeAt(root: FilterTreeNode, path: FilterTreePath): FilterTreeNode | null {
  let node: FilterTreeNode = root;
  for (const index of path) {
    if (node.kind !== 'group') return null;
    const child: FilterTreeNode | undefined = node.children[index];
    if (child === undefined) return null;
    node = child;
  }
  return node;
}

/** Путь ведёт к группе? */
export function filterTreeGroupAt(root: FilterTreeNode, path: FilterTreePath): FilterTreeGroup | null {
  const node = filterTreeNodeAt(root, path);
  return node !== null && node.kind === 'group' ? node : null;
}

/**
 * Заменить узел по пути результатом `update` (мутация модели на месте, как у
 * плоских панелей: состояние живёт в `FilterCriteriaState`). `false` — путь не
 * ведёт к узлу. Корень заменяется по месту вызова (root возвращается отдельно).
 */
export function filterTreeUpdateAt(
  root: FilterTreeNode,
  path: FilterTreePath,
  update: (node: FilterTreeNode) => FilterTreeNode,
): FilterTreeNode | null {
  if (path.length === 0) return update(root);
  const parent = filterTreeNodeAt(root, path.slice(0, -1));
  if (parent === null || parent.kind !== 'group') return null;
  const index = path[path.length - 1]!;
  const child = parent.children[index];
  if (child === undefined) return null;
  parent.children[index] = update(child);
  return root;
}

/** Дописать ребёнка в группу по пути (в конец). `false` — путь не группа. */
export function filterTreeAppendChildAt(
  root: FilterTreeNode,
  path: FilterTreePath,
  child: FilterTreeNode,
): boolean {
  const group = filterTreeGroupAt(root, path);
  if (group === null) return false;
  group.children.push(child);
  return true;
}

/**
 * Удалить узел по пути. Корневая группа НЕ удаляется (элемент интерфейса
 * fc65b647: «корневая группа не удаляется») — для `[]` возвращается `false`.
 */
export function filterTreeRemoveAt(root: FilterTreeNode, path: FilterTreePath): boolean {
  if (path.length === 0) return false;
  const parent = filterTreeNodeAt(root, path.slice(0, -1));
  if (parent === null || parent.kind !== 'group') return false;
  const index = path[path.length - 1]!;
  if (parent.children[index] === undefined) return false;
  parent.children.splice(index, 1);
  return true;
}

// ---------------------------------------------------------------------------
// Перемещение и копирование узлов (задача 31b228f0, этап 1)
// ---------------------------------------------------------------------------

/**
 * Контракт индекса вставки для {@link filterTreeInsertAt} и
 * {@link filterTreeMoveNode}.
 *
 * `index` считается по массиву детей ГРУППЫ-ПРИЁМНИКА ДО операции: `0` — перед
 * текущим первым ребёнком, `children.length` — в конец. При переносе внутри
 * одной группы источник сначала удаляется, и позиция цели сдвигается на одну
 * единицу (классическая ошибка): `move([0] → 2)` в `[a,b,c]` даёт `[b,a,c]`
 * (узел встаёт перед `c`, а не после него). Внутренняя реализация учитывает
 * сдвиг сама — вызывающий передаёт индекс в координатах исходного массива.
 */

/** `true`, если пути совпадают поэлементно. */
function isSamePath(a: FilterTreePath, b: FilterTreePath): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/** `true`, если путь `path` лежит СТРОГО ниже узла `ancestor`. */
function filterTreePathInside(path: FilterTreePath, ancestor: FilterTreePath): boolean {
  if (path.length <= ancestor.length) return false;
  for (let i = 0; i < ancestor.length; i += 1) {
    if (path[i] !== ancestor[i]) return false;
  }
  return true;
}

/**
 * Вставить готовый узел в группу по пути на позицию `index`
 * ({@link FilterTreePath} — контракт индекса выше). Мутация атомарна: при
 * недопустимом пути/индексе модель НЕ меняется и возвращается `false`.
 *
 * Арность `НЕ` (элемент fc65b647): группа `not` всегда имеет ровно одного
 * ребёнка, поэтому вставка в `not`-группу, где ребёнок уже есть, запрещена
 * (иначе модель получила бы двух детей). В пустую `not`-группу вставка
 * допустима — она восстанавливает инвариант.
 */
export function filterTreeInsertAt(
  root: FilterTreeNode,
  path: FilterTreePath,
  index: number,
  child: FilterTreeNode,
): boolean {
  const group = filterTreeGroupAt(root, path);
  if (group === null) return false;
  if (!Number.isInteger(index) || index < 0 || index > group.children.length) return false;
  if (group.op === 'not' && group.children.length > 0) return false;
  group.children.splice(index, 0, child);
  return true;
}

/**
 * Атомарно перенести узел из пути `fromPath` в группу `toGroupPath` на позицию
 * `index` ({@link FilterTreePath} — контракт индекса, включая сдвиг при
 * переносе внутри одной группы). Возврат `false` — перенос недопустим, модель
 * НЕ изменена (никаких частичных мутаций: все проверки идут до `splice`).
 *
 * Недопустимы:
 * - корень (`fromPath === []`) и несуществующий путь/группа/индекс;
 * - вложение группы в саму себя (`toGroupPath === fromPath`) или в своего
 *   потомка (цикл); перенос ВНУТРИ группы (`[0,0] → [0]`) допустим;
 * - перенос ЕДИНСТВЕННОГО ребёнка из `not`-группы (осталась бы пустая `not`);
 * - вставка в `not`-группу, у которой уже есть ребёнок (было бы два ребёнка).
 *
 * Перенос внутри `not`-группы с единственным ребёнком — допустимый no-op:
 * арность не меняется, модель остаётся прежней. Перенос внутри одной группы с
 * `index === sourceIndex` или `index === sourceIndex + 1` также ничего не
 * меняет по смыслу, но считается допустимым (`true`).
 */
export function filterTreeMoveNode(
  root: FilterTreeNode,
  fromPath: FilterTreePath,
  toGroupPath: FilterTreePath,
  index: number,
): boolean {
  if (fromPath.length === 0) return false;
  const sourceParent = filterTreeGroupAt(root, fromPath.slice(0, -1));
  if (sourceParent === null) return false;
  const sourceIndex = fromPath[fromPath.length - 1]!;
  const node = sourceParent.children[sourceIndex];
  if (node === undefined) return false;
  const target = filterTreeGroupAt(root, toGroupPath);
  if (target === null) return false;
  if (!Number.isInteger(index) || index < 0 || index > target.children.length) return false;
  // Цикл: группу нельзя вложить в саму себя (`toGroupPath` равен её пути) или
  // в своего потомка. Перенос ВНУТРИ группы — это когда совпадают родители, а
  // не пути: `[0,0] → [0]` допустим, `[0] → [0]` — цикл.
  if (filterTreePathInside(toGroupPath, fromPath) || isSamePath(toGroupPath, fromPath)) return false;

  const sameGroup = sourceParent === target;
  if (sameGroup) {
    // Арность `НЕ` при переносе внутри группы не меняется. У одиночного ребёнка
    // любая позиция — no-op, модель не трогаем.
    if (sourceParent.op === 'not' && sourceParent.children.length === 1) return true;
  } else {
    if (sourceParent.op === 'not' && sourceParent.children.length === 1) return false;
    if (target.op === 'not' && target.children.length > 0) return false;
  }

  sourceParent.children.splice(sourceIndex, 1);
  const insertAt = sameGroup && sourceIndex < index ? index - 1 : index;
  target.children.splice(insertAt, 0, node);
  return true;
}

/**
 * Глубокий клон узла дерева для `Shift`-копирования (критерий 3 карточки
 * 31b228f0): у модели нет идентификаторов (адресация только путём), поэтому
 * копия — полная независимая структура. Клонируются и вложенные группы, и
 * значения листьев (скаляры/списки/токены/под-выборки), снапшоты подписей и
 * набор типов связей «в иерархии»: изменение копии не меняет оригинал (и
 * наоборот; поле `link_types` необязательное — копирование проверяет тест,
 * задача 98d81a46).
 */
export function filterTreeCloneNode(node: FilterTreeNode): FilterTreeNode {
  if (node.kind === 'group') {
    return { kind: 'group', op: node.op, children: node.children.map(filterTreeCloneNode) };
  }
  const clone: FilterTreeLeaf = {
    kind: 'leaf',
    entity: cloneFilterTreeOperand(node.entity),
    operator: node.operator,
    value: cloneFilterTreeValue(node.value),
    ...(node.labels !== undefined ? { labels: cloneFilterTreeLabels(node.labels) } : {}),
    ...(node.mode !== undefined ? { mode: node.mode } : {}),
    ...(node.link_types !== undefined
      ? { link_types: cloneFilterAstLinkTypes(node.link_types) }
      : {}),
  };
  return clone;
}

/** Клон операнда листа (массивы `scope`/`states` — новые). */
function cloneFilterTreeOperand(entity: FilterTreeOperand): FilterTreeOperand {
  if (entity.kind === 'keywords' && entity.scope !== undefined) {
    return { ...entity, scope: [...entity.scope] };
  }
  if (
    (entity.kind === 'incoming_links' || entity.kind === 'outgoing_links') &&
    entity.states !== undefined
  ) {
    return { ...entity, states: [...entity.states] };
  }
  return { ...entity };
}

/** Клон значения листа (списки, токены и под-выборка — независимые). */
function cloneFilterTreeValue(value: FilterTreeValue): FilterTreeValue {
  switch (value.kind) {
    case 'none':
      return { kind: 'none' };
    case 'scalar':
      return { kind: 'scalar', value: value.value };
    case 'token':
      return { kind: 'token', token: value.token };
    case 'list':
      return {
        kind: 'list',
        items: value.items.map((item) =>
          typeof item === 'object' && item !== null ? { ...item } : item,
        ),
      };
    case 'subquery':
      return {
        kind: 'subquery',
        operator: value.operator,
        node: filterTreeCloneNode(value.node),
      };
  }
}

/** Клон снапшотов подписей (карта значений — новый объект). */
function cloneFilterTreeLabels(labels: NonNullable<FilterTreeLeaf['labels']>): NonNullable<FilterTreeLeaf['labels']> {
  return {
    ...labels,
    ...(labels.values !== undefined ? { values: { ...labels.values } } : {}),
  };
}

/** Клон набора типов связей: массив ids — новый (копия не делит модель). */
function cloneFilterAstLinkTypes(linkTypes: NonNullable<FilterTreeLeaf['link_types']>): NonNullable<FilterTreeLeaf['link_types']> {
  if ('all' in linkTypes) return { all: true };
  return { type_ids: [...linkTypes.type_ids], include_untyped: linkTypes.include_untyped };
}

// ---------------------------------------------------------------------------
// Группа глазами вида: коннектор, отрицание, тело
// ---------------------------------------------------------------------------

/**
 * Группа в представлении. Модель знает три вида группы (`and`/`or`/`not`), а
 * интерфейс — рамку с селектором коннекции И/ИЛИ и НЕ-переключателем, поэтому
 * «отрицающая» группа — это узел `not` вокруг группы-коннектора:
 *
 * ```
 * { kind: 'group', op: 'not', children: [ { kind: 'group', op: 'or', … } ] }
 * ```
 *
 * Вид показывает её ОДНОЙ рамкой: коннектор берётся у внутренней группы,
 * НЕ-переключатель — у обёртки. Так «НЕ» не теряет выбранный И/ИЛИ (и наоборот)
 * и не заводит поля модели, которого в AST нет.
 */
export interface FilterTreeGroupView {
  /** Путь ВИДИМОЙ группы в модели (по нему — удаление всей группы). */
  modelPath: FilterTreePath;
  /** Путь узла, чей `op` меняет селектор коннекции (И ↔ ИЛИ). */
  opPath: FilterTreePath;
  /** Путь группы, в `children` которой дописываются условия и вложенные группы. */
  bodyPath: FilterTreePath;
  /** Путь узла, к которому применяется НЕ-переключение. */
  notPath: FilterTreePath;
  /** Коннектор — `and` или `or` (у `not` коннектора нет). */
  op: 'and' | 'or';
  /** Включено ли отрицание (узел `not` в модели). */
  negated: boolean;
  children: readonly FilterTreeNode[];
}

function isConnectorOp(op: FilterAstGroupOp): op is 'and' | 'or' {
  return op === 'and' || op === 'or';
}

/** Разбор группы модели в представление (см. {@link FilterTreeGroupView}). */
export function filterTreeGroupView(
  root: FilterTreeNode,
  path: FilterTreePath,
): FilterTreeGroupView | null {
  const node = filterTreeGroupAt(root, path);
  if (node === null) return null;
  if (node.op === 'not') {
    const inner = node.children[0];
    const innerPath = [...path, 0];
    if (inner !== undefined && inner.kind === 'group' && isConnectorOp(inner.op)) {
      return {
        modelPath: path,
        opPath: innerPath,
        bodyPath: innerPath,
        notPath: path,
        op: inner.op,
        negated: true,
        children: inner.children,
      };
    }
    return {
      modelPath: path,
      opPath: path,
      bodyPath: path,
      notPath: path,
      op: 'and',
      negated: true,
      children: node.children,
    };
  }
  return {
    modelPath: path,
    opPath: path,
    bodyPath: path,
    notPath: path,
    op: node.op,
    negated: false,
    children: node.children,
  };
}

/**
 * НЕ-переключатель группы. Включение отрицания оборачивает группу в `not`
 * (коннектор сохраняется внутри), выключение — снимает обёртку. Результат —
 * всегда ГРУППА: у `not` с одиночным листом обёртка снимается в группу `И` с
 * этим листом (лист на месте группы в модели недопустим).
 */
export function filterTreeToggleNotAt(root: FilterTreeNode, path: FilterTreePath): FilterTreeGroup | null {
  const view = filterTreeGroupView(root, path);
  if (view === null) return null;
  const node = filterTreeNodeAt(root, path)!;
  if (node.kind !== 'group') return null;
  if (view.negated) {
    const inner = node.children[0];
    const unwrapped: FilterTreeGroup =
      inner !== undefined && inner.kind === 'group'
        ? inner
        : { kind: 'group', op: 'and', children: inner === undefined ? [] : [inner] };
    return filterTreeUpdateAt(root, path, () => unwrapped) as FilterTreeGroup | null;
  }
  return filterTreeUpdateAt(root, path, () => ({
    kind: 'group',
    op: 'not',
    children: [node],
  })) as FilterTreeGroup | null;
}

// ---------------------------------------------------------------------------
// Сгруппированные списки операторов (требование 502f1922)
// ---------------------------------------------------------------------------

/** Ячейка сетки операторов: код, подпись, колонка «утверждение/отрицание» и
 *  краткое описание назначения (тултип — требование заказчика 2026-10-14, п.7в). */
export interface FilterTreeOperatorMenuCell {
  op: FilterAstOperator;
  label: string;
  side: 'yes' | 'no';
  description: string;
}

/** Одна строка сетки — до двух колонок (утверждение | отрицание). */
export interface FilterTreeOperatorMenuRow {
  cells: FilterTreeOperatorMenuCell[];
}

/** Секция списка — «способ задания множества» (требование 502f1922). */
export interface FilterTreeOperatorMenuSection {
  key: string;
  title: string;
  rows: FilterTreeOperatorMenuRow[];
}

/**
 * Секции списка операторов (требование 502f1922). Группы «ЗНАЧЕНИЕ»,
 * «НЕСКОЛЬКО» и «ИЕРАРХИЯ» сведены в ОДНУ «СРАВНЕНИЕ» (требование заказчика
 * 2026-10-14, ошибка 4258e694, п.7а): равенство, подстрока, сравнения, «между»,
 * списки и иерархия идут одной группой. Пары подобраны так, что правая колонка —
 * ОТРИЦАНИЕ левой (`равно|не равно`, `в списке|не в списке`…); «между» и
 * «заполнено» стоят в своих секциях. Для датовых операндов пары заданы отдельно
 * ({@link OPERATOR_MENU_SECTIONS}[0].dateRows): «больше|меньше»,
 * «больше или равно|меньше или равно», «между|не между» (п.8). Состав — подмножество
 * этого словаря, отобранное реестром профиля.
 *
 * Секции «Выборка» (`any_of`/`all_of`/`none_of`) здесь НЕТ (требование заказчика
 * 2026-10-14, ошибка 696b3c3b п.7): набор значений задаёт переключатель
 * «список ↔ выборка» на `in`/`not_in`/`in_hierarchy`/`not_in_hierarchy`
 * (`lib/filter-subquery.ts`), а эти операторы дублировали бы его. Серверная
 * поддержка операторов сохранена (wire-совместимость старых сохранённых отборов,
 * реестр профилей `@etn/shared` не тронут) — новые отборы их не создают.
 */
const OPERATOR_MENU_SECTIONS: ReadonlyArray<{
  key: string;
  title: string;
  rows: ReadonlyArray<{ yes: readonly FilterAstOperator[]; no: readonly FilterAstOperator[] }>;
  /** Пары датовых операндов — СВОЙ порядок границ (п.8). */
  dateRows?: ReadonlyArray<{ yes: readonly FilterAstOperator[]; no: readonly FilterAstOperator[] }>;
}> = [
  {
    key: 'compare',
    get title() {
      return t('filterTree.title.sravnenie');
    },
    rows: [
      { yes: ['eq'], no: ['ne'] },
      { yes: ['contains'], no: ['not_contains'] },
      { yes: ['gt'], no: ['lte'] },
      { yes: ['gte'], no: ['lt'] },
      { yes: ['between'], no: ['not_between'] },
      { yes: ['in'], no: ['not_in'] },
      { yes: ['in_hierarchy'], no: ['not_in_hierarchy'] },
    ],
    // Датовые пары — «больше|меньше», «больше или равно|меньше или равно»,
    // «между|не между» (п.8): границы диапазона читаются парами «мин|макс».
    dateRows: [
      { yes: ['eq'], no: ['ne'] },
      { yes: ['gt'], no: ['lt'] },
      { yes: ['gte'], no: ['lte'] },
      { yes: ['between'], no: ['not_between'] },
    ],
  },
  {
    key: 'state',
    get title() {
      return t('filterTree.title.state');
    },
    rows: [{ yes: ['not_empty'], no: ['is_empty'] }],
  },
  {
    key: 'words',
    get title() {
      return t('filterTree.title.slova');
    },
    rows: [{ yes: ['matches'], no: [] }],
  },
  {
    key: 'property',
    get title() {
      return t('filterTree.title.property');
    },
    rows: [{ yes: ['has'], no: ['not_has'] }],
  },
];

/** Подпись оператора в дереве (словарь спецификации из конструктора). */
export function filterTreeOperatorLabel(op: FilterAstOperator): string {
  return astOperatorLabel(op);
}

// ---------------------------------------------------------------------------
// Быстрые периоды подменю «между» (элемент интерфейса 69ac9ff8, требование
// 17dcd2fb: матрица [текущий/прошлый/следующий] × [день/неделя/месяц/год])
// ---------------------------------------------------------------------------

/** Ячейка матрицы быстрых периодов: подпись и канонические границы-токены. */
export interface FilterTreeQuickPeriod {
  /** Ключ ячейки меню (устойчив для тестов и данных кнопки). */
  key: string;
  /** Подпись ячейки («прошлый месяц»). */
  label: string;
  /** Раздел матрицы (строка «текущий/прошлый/следующий»). */
  row: 'current' | 'previous' | 'next';
  /** Токен нижней границы («С»). */
  from: string;
  /** Токен верхней границы («По»). */
  to: string;
}

/** Единицы матрицы быстрых периодов (столбцы). */
interface QuickPeriodUnit {
  key: string;
  /**
   * Подписи ячейки по строкам матрицы, в порядке [текущий, прошлый, следующий]:
   * род прилагательного у каждой гранулярности свой («текущая неделя», но
   * «текущий месяц»), поэтому подписи заданы явно, а не склейкой.
   */
  forms: readonly [string, string, string];
  /** Опора «С» и «По» без сдвига. */
  from: string;
  to: string;
  /** Сдвиг строки (текущий — '', прошлый — '-1<unit>', следующий — '+1<unit>'). */
  shiftUnit: string;
}

const QUICK_PERIOD_UNITS: readonly QuickPeriodUnit[] = [
  {
    key: 'day',
    get forms(): readonly [string, string, string] {
      return [t('filterTree.currentDen'), t('filterTree.proshlyyDen'), t('filterTree.sleduyuschiyDen')];
    },
    from: '$today',
    to: '$today',
    shiftUnit: 'd',
  },
  {
    key: 'week',
    get forms(): readonly [string, string, string] {
      return [t('filterTree.currentWeek'), t('filterTree.proshlayaWeek'), t('filterTree.sleduyuschayaWeek')];
    },
    from: '$weekStart',
    to: '$weekEnd',
    shiftUnit: 'w',
  },
  {
    key: 'month',
    get forms(): readonly [string, string, string] {
      return [t('filterTree.currentMonth'), t('filterTree.proshlyyMonth'), t('filterTree.sleduyuschiyMonth')];
    },
    from: '$monthStart',
    to: '$monthEnd',
    shiftUnit: 'mo',
  },
  {
    key: 'year',
    get forms(): readonly [string, string, string] {
      return [t('filterTree.currentYear'), t('filterTree.proshlyyYear'), t('filterTree.sleduyuschiyYear')];
    },
    from: '$yearStart',
    to: '$yearEnd',
    shiftUnit: 'y',
  },
];

/** Строки матрицы: текущий / прошлый / следующий период (индекс — выбор подписи). */
const QUICK_PERIOD_ROWS: readonly { key: FilterTreeQuickPeriod['row']; sign: string }[] = [
  { key: 'current', sign: '' },
  { key: 'previous', sign: '-' },
  { key: 'next', sign: '+' },
];

/** Токен опоры со сдвигом на `sign` 1 единицу (пустой знак — без сдвига). */
function shiftedToken(token: string, sign: string, unit: string): string {
  return sign === '' ? token : `${token}${sign}1${unit}`;
}

/**
 * Матрица быстрых периодов подменю «между» (элемент 69ac9ff8): три строки
 * [текущий/прошлый/следующий] × четыре столбца [день/неделя/месяц/год]. Выбор
 * ячейки создаёт обычное условие «между» с ВИДИМЫМИ границами-токенами —
 * период не держится скрытым состоянием условия (требование 69ac9ff8).
 */
export function filterTreeQuickPeriods(): readonly FilterTreeQuickPeriod[] {
  const out: FilterTreeQuickPeriod[] = [];
  for (const [rowIndex, row] of QUICK_PERIOD_ROWS.entries()) {
    for (const unit of QUICK_PERIOD_UNITS) {
      out.push({
        key: `period:${row.key}:${unit.key}`,
        label: unit.forms[rowIndex] ?? unit.forms[0],
        row: row.key,
        from: shiftedToken(unit.from, row.sign, unit.shiftUnit),
        to: shiftedToken(unit.to, row.sign, unit.shiftUnit),
      });
    }
  }
  return out;
}

/** Значение-границы выбранной ячейки быстрого периода (пара токенов). */
export function filterTreeQuickPeriodValue(period: FilterTreeQuickPeriod): FilterTreeValue {
  return { kind: 'list', items: [{ token: period.from }, { token: period.to }] };
}

/**
 * Датовая ли природа листа: датовые операторы (дата создания/изменения, время
 * записи/события) либо свойство вида «дата» — только у них «между» получает
 * подменю быстрых периодов.
 */
export function filterTreeIsDateLeaf(leaf: FilterTreeLeaf, valueType?: PropertyValueType): boolean {
  if (valueType === 'date') return true;
  const kind = leaf.entity.kind;
  return (
    kind === 'created_at' ||
    kind === 'updated_at' ||
    kind === 'record_time' ||
    kind === 'occurred_at' ||
    // «Дата напоминания» — датовый операнд (0.16.1, задача 4cfc6257):
    // датовые пары границ и подменю быстрых периодов как у прочих дат.
    kind === 'reminder_at'
  );
}

/** Ключ пункта «Задать вручную…» подменю периодов (обычный выбор оператора). */
export const FILTER_TREE_PERIOD_MANUAL_KEY = 'between:manual';

/**
 * Подменю «между» для датового операнда (элемент 69ac9ff8): пункт «Задать
 * вручную…» плюс матрица «период × гранулярность» — 3 строки
 * [текущий/прошлый/следующий] × 4 столбца [день/неделя/месяц/год]. Матрица
 * задана раскладкой в четыре колонки (`columns`).
 */
export function filterTreePeriodMenu(): {
  title: string;
  groups: FilterTreeChoiceGroup[];
} {
  return {
    title: t('datePeriod.label.period'),
    groups: [
      {
        label: t('datePeriod.label.period'),
        items: [
          { key: FILTER_TREE_PERIOD_MANUAL_KEY, label: t('filterTree.label.zadatVruchnuyu') },
          ...filterTreeQuickPeriods().map((period) => ({ key: period.key, label: period.label })),
        ],
        columns: 4,
      },
    ],
  };
}

/** Ключ ячейки матрицы, которой соответствуют ТЕКУЩИЕ границы листа (или null). */
export function filterTreePeriodKeyOf(leaf: FilterTreeLeaf): string | null {
  if (leaf.value.kind !== 'list' || leaf.value.items.length !== 2) return null;
  const [from, to] = leaf.value.items;
  if (typeof from !== 'object' || typeof to !== 'object') return null;
  const period = filterTreeQuickPeriods().find((p) => p.from === from.token && p.to === to.token);
  return period?.key ?? null;
}

/**
 * Применить выбор подменю периодов к листу: оператор — «между», значение —
 * ВИДИМЫЕ границы-токены выбранной ячейки (период не хранится скрытым
 * состоянием — 69ac9ff8). «Задать вручную…» оставляет границы как есть
 * (пользователь правит их в ячейке значения). Неизвестный ключ не меняет лист.
 */
export function filterTreeApplyPeriod(leaf: FilterTreeLeaf, periodKey: string): FilterTreeQuickPeriod | null {
  if (periodKey === FILTER_TREE_PERIOD_MANUAL_KEY) {
    leaf.operator = 'between';
    return null;
  }
  const period = filterTreeQuickPeriods().find((p) => p.key === periodKey);
  if (period === undefined) return null;
  leaf.operator = 'between';
  leaf.value = filterTreeQuickPeriodValue(period);
  return period;
}

/**
 * Выбор в списке операторов (элемент 69ac9ff8): «между» у ДАТОВОГО операнда
 * раскрывает подменю периодов (в него передаётся {@link filterTreePeriodMenu}),
 * прочие выборы сразу ставят оператор листу. Возвращает `true`, если открыто
 * подменю, — вызывающему не нужно перерисовывать строку (это закрыло бы панель).
 * «Не между» остаётся обычным пунктом — подменю раскрывает только «между».
 */
export function filterTreeOperatorChoice(
  leaf: FilterTreeLeaf,
  key: string,
  valueType: PropertyValueType | undefined,
  openPeriod: (menu: ReturnType<typeof filterTreePeriodMenu>) => void,
): boolean {
  if (key === 'between' && filterTreeIsDateLeaf(leaf, valueType)) {
    openPeriod(filterTreePeriodMenu());
    return true;
  }
  leaf.operator = key as FilterAstOperator;
  return false;
}

/**
 * Список операторов операнда в профиле контекста, сгруппированный по способу
 * задания множества (требование 502f1922; группы «значение/несколько/иерархия»
 * сведены в «Сравнение» — п.7а). Состав берётся у реестра профилей `@etn/shared`
 * — редактор не имеет своего мнения о допустимых операторах (ADR 23fab347:
 * «исполнитель принимает всё, что конструктор позволил»).
 *
 * `valueType` — природа свойства: у датовых операндов пары границ берутся из
 * `dateRows` («больше|меньше»… — п.8). Каждая ячейка несёт краткое описание
 * назначения оператора (тултип — п.7в, словарь `@etn/shared`).
 */
export function filterTreeOperatorMenu(
  profile: FilterProfileId,
  kind: FilterAstEntityKind,
  valueType?: PropertyValueType,
): FilterTreeOperatorMenuSection[] {
  const allowed = new Set<FilterAstOperator>(filterProfileOperators(profile, kind, valueType));
  // Операторы, которые исполнитель принимает, но редактор не предлагает
  // (ошибка 609deba0 п.5): `matches` у текстовых операндов записи — «Найти слова»
  // строит живая строка поиска панели, в списке строки оно не нужно. Список —
  // данные профиля (`hidden_menu_operators`), профиле-специфичных веток здесь нет.
  for (const op of getFilterProfile(profile).hidden_menu_operators?.[kind] ?? []) allowed.delete(op);
  const out: FilterTreeOperatorMenuSection[] = [];
  for (const section of OPERATOR_MENU_SECTIONS) {
    const sourceRows =
      valueType === 'date' && section.dateRows !== undefined ? section.dateRows : section.rows;
    const rows: FilterTreeOperatorMenuRow[] = [];
    for (const row of sourceRows) {
      const cells: FilterTreeOperatorMenuCell[] = [];
      for (const op of row.yes) {
        if (allowed.has(op)) {
          cells.push({ op, label: astOperatorLabel(op), side: 'yes', description: AST_OPERATOR_DESCRIPTIONS[op] });
        }
      }
      for (const op of row.no) {
        if (allowed.has(op)) {
          cells.push({ op, label: astOperatorLabel(op), side: 'no', description: AST_OPERATOR_DESCRIPTIONS[op] });
        }
      }
      if (cells.length > 0) rows.push({ cells });
    }
    if (rows.length === 0) continue;
    out.push({ key: section.key, title: section.title, rows });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Список «Что»: операнды сети (профиль — параметр)
// ---------------------------------------------------------------------------

/** Строка списка «Что»: готовый операнд модели и его место в списке. */
export interface FilterTreeOperandEntry {
  /** Ключ строки (id свойства, вид операнда, имя обратной стороны). */
  key: string;
  label: string;
  /** Раздел списка: контекстные — первыми, ниже реестр (требование fc65b647). */
  group: 'context' | 'operands' | 'properties';
  entity: FilterAstEntity;
  /** Вторая строка: тип значения свойства, сторона связи, вид операнда. */
  detail?: string;
  /** Природа свойства — для списка операторов строки. */
  valueType?: PropertyValueType;
  /** Значок строки: вид значения (свойства) либо смысловой (реквизиты/сущности). */
  icon?: IconName;
}

/** Раздел списка «Что» — человекочитаемая подпись (пусто — без заголовка).
 *  Геттеры: подписи берутся в момент рендера (ошибка ebed42d3). */
export const FILTER_TREE_OPERAND_GROUPS: Readonly<Record<FilterTreeOperandEntry['group'], string>> = {
  // Первая группа (контекстные операнды места) идёт БЕЗ заголовка — заголовок
  // «В этом месте» убран по требованию заказчика (2026-10-13).
  context: '',
  get operands() {
    return t('filterTree.operands.harakteristiki');
  },
  get properties() {
    return t('editor.title.properties');
  },
};

/**
 * Смысловые значки реквизитов и сущностей верхней группы (требование заказчика
 * 2026-10-13): у свойства — значок вида значения (как в списке «Свойства мыслей»),
 * у служебных операндов — смысловой (дата, строка, мысль, связь…).
 */
const OPERAND_ICONS: Readonly<Record<string, IconName>> = {
  // «Мысль» — значок «ссылка на мысль» (не `hash`: ID пользователь не видит,
  // задача a577875b).
  id: 'value-ref',
  type: 'layers',
  link_type: 'link-edit',
  // «Родители» — стрелка ВНИЗ, «Потомки» — стрелка ВВЕРХ (родители на карте
  // выше; требование заказчика 2026-10-14, ошибка 4258e694, п.1).
  parents: 'arrow-down',
  children: 'arrow-up',
  // Наличие рёбер любого типа (требование 60db9614): входящие — «приходит в
  // мысль» (вниз), исходящие — «уходит из мысли» (вверх).
  incoming_links: 'arrow-down',
  outgoing_links: 'arrow-up',
  attachments: 'copy-text',
  chronology: 'quote',
  comment: 'html-comment',
  // Задачи и напоминания мысли (0.16.1): задачи — флажок списка,
  // напоминание — календарь (ближайшее вхождение), дата — датовый реквизит.
  tasks: 'list-task',
  reminders: 'calendar-month',
  reminder_at: 'value-date',
  active: 'check-check',
  trashed: 'trash',
  keywords: 'search',
  author: 'user',
  editor: 'user',
  created_at: 'value-date',
  updated_at: 'value-date',
  properties: 'list-ordered',
  targets: 'focus',
  record_time: 'calendar-month',
  record_title: 'value-text',
  record_body: 'value-text',
  record_author: 'user',
  record_editor: 'user',
  occurred_at: 'calendar-month',
  action: 'activity',
  entity_type: 'layers',
  entity_title: 'value-text',
  entity_id: 'hash',
  user: 'user',
  name: 'value-text',
  kind: 'filter',
  mime_type: 'value-text',
  owner: 'user',
  size: 'value-number',
};

/** Сторона свойства-связи по ИМЕНИ записи реестра: `source` — имя совпадает с
 *  `name_forward`, `target` — с `name_reverse`; `null` — не связь/тип неизвестен.
 *  Так же сторону видит эталонный список «Свойства мыслей» (задача 88def930). */
export function linkPropertySide(
  entry: NetworkProperty,
  linkTypes: readonly LinkType[],
): 'source' | 'target' | null {
  if (entry.value_type !== 'link') return null;
  const config = entry.config ?? {};
  if (config.structural === true) return null;
  const linkTypeId = typeof config.link_type_id === 'string' ? config.link_type_id : '';
  if (linkTypeId === '') return null;
  const linkType = linkTypes.find((lt) => lt.id === linkTypeId);
  if (linkType === undefined) return null;
  const own = typeNameKey(entry.name);
  if (own === typeNameKey(linkType.name_forward)) return 'source';
  if (own === typeNameKey(linkType.name_reverse)) return 'target';
  return null;
}

/**
 * Значок строки свойства в списках редактора отбора (требование заказчика
 * 2026-10-14, ошибка 4258e694, п.3): у свойства-связи — сторона как в списке
 * «Мыслесеть → Свойства мыслей» (источник — стрелка ВНИЗ, назначение — ВВЕРХ),
 * у скаляра — значок вида значения. `null` — значка нет.
 */
export function filterOperandIconForProperty(
  valueType: PropertyValueType,
  side: 'source' | 'target' | null,
): IconName | null {
  if (valueType === 'link') return side === 'target' ? 'arrow-up' : 'arrow-down';
  return valueTypeIconName(valueType);
}

/** Данные сети для списка «Что» и подписей строк. */
export interface FilterTreeData {
  /** Реестр свойств сети: id → строка реестра (как у каркаса формы отбора). */
  registry: ReadonlyMap<string, NetworkProperty>;
  /** Типы связей сети — нужны для обратных сторон свойств-связей. */
  linkTypes?: readonly LinkType[];
  /** Типы мыслей сети (профили мыслей) — для подписи операнда «Тип». */
  thoughtTypes?: readonly ThoughtType[];
  /**
   * Контекстные операнды места применения — идут первыми строками списка:
   * ключи строк (`property:<id>`, `type`, `keywords`…). Пусто — только реестр.
   */
  contextual?: readonly string[];
}

/** Собрать список «Что» для профиля: характеристики + реестр свойств сети. */
export function filterTreeOperandCatalogue(
  profile: FilterProfileId,
  data: FilterTreeData,
): FilterTreeOperandEntry[] {
  const operands = filterProfileOperands(profile);
  const contextual = new Set(data.contextual ?? []);
  const out: FilterTreeOperandEntry[] = [];

  // 1. Характеристики целевой сущности (кроме «Свойство» — его строки даёт реестр).
  for (const kind of operands) {
    if (kind === 'property') continue;
    const label = OPERAND_KIND_LABELS[kind];
    if (label === undefined) continue;
    const entity = defaultEntityForKind(kind);
    out.push({
      key: kind,
      label,
      // «Мысль» (id) — всегда в ВЕРХНЕЙ группе без заголовка: это базовая
      // характеристика места, а не рядовая «Характеристика» (решение заказчика
      // 2026-10-14, задача a577875b); прочие операнды — контекстные по месту.
      group: kind === 'id' || contextual.has(kind) ? 'context' : 'operands',
      entity,
      ...(OPERAND_ICONS[kind] !== undefined ? { icon: OPERAND_ICONS[kind] } : {}),
    });
  }

  // 2. Свойства сети: скаляры и обе стороны свойств-связей (требование fc65b647:
  // «структурные и обратные стороны — в общем списке»). Обратные стороны даёт
  // единый помощник конструктора — второго словаря сторон нет.
  if (operands.includes('property')) {
    const registry = withReverseLinkPropertySides(data.registry, data.linkTypes ?? []);
    for (const [id, entry] of registry) {
      // Прямая запись реестра адресуется `property_id`; обратная сторона живёт
      // под своим ИМЕНЕМ (её в исходном реестре нет) — адрес `property` + сторона.
      const direct = data.registry.has(id);
      const entity: FilterAstEntity = direct
        ? { kind: 'property', property_id: id }
        : { kind: 'property', property: id, direction: 'in' };
      const detail = direct
        ? VALUE_TYPE_LABELS[entry.value_type]
        : t('filterSort.obratnayaStorona', VALUE_TYPE_LABELS[entry.value_type]);
      out.push({
        key: `property:${id}`,
        label: entry.name,
        group: contextual.has(`property:${id}`) ? 'context' : 'properties',
        entity,
        valueType: entry.value_type,
        detail,
        ...(() => {
          const icon = filterOperandIconForProperty(
            entry.value_type,
            linkPropertySide(entry, data.linkTypes ?? []),
          );
          return icon !== null ? { icon } : {};
        })(),
      });
    }
  }

  return out;
}

/** Операнд-вид без адреса свойства: тип/связь/структурные/служебные виды. */
function defaultEntityForKind(kind: FilterAstEntityKind): FilterAstEntity {
  switch (kind) {
    case 'keywords': {
      const scope: ('title' | 'synonyms' | 'comment')[] = ['title', 'synonyms', 'comment'];
      return { kind, scope } as FilterAstEntity;
    }
    case 'incoming_links':
    case 'outgoing_links':
      // UI-дефолт пишется в `states` ЯВНО: wire-дефолт (нет поля) — ВСЕ
      // состояния, а редактор по умолчанию корзину не учитывает (требование
      // 60db9614).
      return { kind, states: [...FILTER_LINK_EDGE_STATE_UI_DEFAULT] };
    default:
      return { kind } as FilterAstEntity;
  }
}

/** Поиск в списке «Что»: подстрока по подписи/подробности, без регистра. */
export function filterTreeFilterOperands(
  entries: readonly FilterTreeOperandEntry[],
  query: string,
): FilterTreeOperandEntry[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...entries];
  return entries.filter(
    (entry) =>
      entry.label.toLowerCase().includes(needle) ||
      (entry.detail ?? '').toLowerCase().includes(needle),
  );
}

/** Подпись операнда листа (что показывать в ячейке «Что»). */
export function filterTreeOperandLabel(leaf: FilterTreeLeaf, data: FilterTreeData): string {
  // Словарь подписей — в едином конструкторе (`filter-builder.filterOperandLabel`):
  // его же использует композер фразы-превью (`lib/filter-phrase.ts`).
  return filterOperandLabel(leaf, data);
}

/** Природа свойства листа (для списка операторов строки). */
export function filterTreeLeafValueType(leaf: FilterTreeLeaf, data: FilterTreeData): PropertyValueType | undefined {
  if (leaf.entity.kind !== 'property') return undefined;
  const ref = leaf.entity.property_id ?? leaf.entity.property ?? '';
  const direct = data.registry.get(ref);
  if (direct !== undefined) return direct.value_type;
  // Обратная сторона свойства-связи адресована ИМЕНЕМ — ищем её в том же
  // расширенном реестре, что и список «Что» (второго словаря сторон нет).
  return withReverseLinkPropertySides(data.registry, data.linkTypes ?? []).get(ref)?.value_type;
}

/**
 * Природа значения для СПИСКА ОПЕРАТОРОВ строки: у свойства — из реестра, у
 * датовых ОПЕРАНДОВ (дата создания/изменения, время записи/события) — `date`
 * («датовые пары границ» — требование заказчика 2026-10-14, п.8).
 */
export function filterTreeOperatorValueType(
  leaf: FilterTreeLeaf,
  data: FilterTreeData,
): PropertyValueType | undefined {
  const valueType = filterTreeLeafValueType(leaf, data);
  if (valueType !== undefined) return valueType;
  return filterTreeIsDateLeaf(leaf, valueType) ? 'date' : undefined;
}

// ---------------------------------------------------------------------------
// Подписи служебных элементов
// ---------------------------------------------------------------------------

/** Подпись коннектора группы: «все условия (И)» / «любое из условий (ИЛИ)». */
export function filterTreeConnectorLabel(op: 'and' | 'or'): string {
  return op === 'and' ? t('filterTree.allConditions') : t('filterTree.lyuboeConditions');
}

/** Подпись связатора-индикатора перед строкой (менять коннекцию нельзя — это индикатор). */
export function filterTreeConnectorIndicator(op: 'and' | 'or'): string {
  return op === 'and' ? t('filterTree.and') : t('filterTree.or');
}

/**
 * Пункты списка коннекции группы (требование заказчика 2026-10-13): заголовок
 * группы — ВЫПАДАЮЩИЙ СПИСОК «все условия (И)» / «любое из условий (ИЛИ)», а не
 * сегмент-переключатель. Ключ пункта — код коннектора модели (`and`/`or`).
 * Функция: подписи берутся в момент открытия меню (ошибка ebed42d3).
 */
export function filterTreeConnectorChoices(): ReadonlyArray<{ key: 'and' | 'or'; label: string }> {
  return [
    { key: 'and', label: filterTreeConnectorLabel('and') },
    { key: 'or', label: filterTreeConnectorLabel('or') },
  ];
}

/** Тип целевой сущности профиля — для заголовка «Показать <сущность> по условиям:». */
const PROFILE_TARGET_LABELS: Readonly<Record<string, string>> = {
  get thought() {
    return t('clipboard.thought2');
  },
  get chronicle_record() {
    return t('filterTree.chronicle_record.recordsDnevnika');
  },
  get activity() {
    return t('filterTree.activity.events');
  },
  get attachment() {
    return t('filterTree.attachment.attachments');
  },
  get link() {
    return t('clipboard.link2');
  },
  get publication() {
    return t('filterTree.publication.publication');
  },
};

/** Заголовок редактора: «Показать <сущность> по условиям:» (элемент fc65b647). */
export function filterTreeTitle(profile: FilterProfileId): string {
  const target = getFilterProfile(profile).target;
  return t('filterTree.showUsloviyam', PROFILE_TARGET_LABELS[target] ?? target);
}

// ---------------------------------------------------------------------------
// Вид значения-заглушки (слот следующей задачи — lib/filter-value.ts)
// ---------------------------------------------------------------------------

/** Вид значения листа — подпись заглушки слота. */
export function filterTreeValueKindLabel(value: FilterTreeValue): string {
  switch (value.kind) {
    case 'none':
      return t('filter.valueNotTrebuetsya');
    case 'scalar':
      return String(value.value);
    case 'token':
      return value.token;
    case 'list':
      return value.items
        .map((item) => (typeof item === 'object' ? item.token : String(item)))
        .join(', ');
    case 'subquery':
      return t('filterTree.podSelection', value.operator);
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Сборка дерева
// ---------------------------------------------------------------------------

/** API слота значения: виджет значения переписывает значение листа (модель). */
export interface FilterTreeValueSlotApi {
  /**
   * Переписать значение листа моделью. Правка значения НЕ пересобирает дерево
   * (ошибка 7d36f439): поле ввода сохраняет фокус и каретку, хост получает
   * персист и обновление фразы футера (`onValueEdit`), диагностика строки
   * перекрашивается точечно. Годится всем виджетам, которые сами отражают новое
   * значение в своей разметке (текст/число, чипы, перечисления, ссылки).
   */
  setValue: (value: FilterTreeValue) => void;
  /**
   * Переписать значение листа ТАК, что вид ячейки/оператор меняется (переход
   * «список ↔ под-выборка», переключение предиката-оператора): обычной правки
   * значения мало — строка и её ячейка пересобираются из модели полной
   * перерисовкой. Виджету, который сам перерисовывает свою часть, не нужен.
   */
  setStructuralValue?: (value: FilterTreeValue) => void;
  /**
   * Стабильный адрес слота значения — `<редактор>-<путь строки>` (`5-0.1`):
   * не меняется между перерисовками ОДНОГО дерева (редактор нумеруется один
   * раз при сборке, путь строки — часть модели). Нужен потребителям значения,
   * которые живут дольше разметки строки: структурная правка значения или
   * внешний `refresh()` хоста пересобирают дерево ЦЕЛИКОМ, а всплывающая панель
   * (чеклист значения) остаётся в `document.body` и обязана перепривязаться к
   * НОВОМУ узлу поля (ошибка 50d9bf4e, п. C2/C3).
   */
  readonly slotKey?: string;
  /**
   * Приёмник перетаскиваемого значения для ВСЕЙ строки условия (этап 3 задачи
   * 31b228f0): виджет значения решает совместимость вида и пишет значение тем
   * же путём, что ручной ввод. Каркас вешает его на `.ft-item` — строка
   * побеждает приёмник панели «Структур» (ближайший предок, критерий 6).
   * Не задан — строка значения не принимает (и бросок идёт хосту панели).
   */
  acceptDrop?: (payload: ThoughtDropPayload) => boolean;
}

/** Контекст сборки дерева: профиль — параметр, данные и модель — снаружи. */
export interface FilterTreeContext {
  /** Профиль контекста точки применения (состав операндов/операторов, подпись). */
  profile: FilterProfileId;
  /** Живая модель отбора — дерево лежит в `state.tree` (второй модели нет). */
  getState: () => FilterCriteriaState;
  /** Данные сети для списка «Что». */
  data: FilterTreeData;
  /** Сообщить хосту об изменении (персист состояния, маркер «изменён»). */
  touch?: () => void;
  /** Заголовок редактора; по умолчанию — «Показать <сущность> по условиям:». */
  title?: string;
  /** Слот значения (виджет следующей задачи); по умолчанию — заглушка. */
  renderValue?: (leaf: FilterTreeLeaf, api: FilterTreeValueSlotApi) => HTMLElement;
  /**
   * Диагностика строк (элемент интерфейса 4e634c9a): записи приходят из
   * `lib/filter-diagnostics.ts` — красные (сущность удалена, применение
   * запрещено) и жёлтые (свойство отвязано, отбор исполняется) плюс проверки
   * конструктора. Адрес записи — `filter.children[0]…` ({@link filterIssueNodePath});
   * записи без адреса дерево не показывает (их место — тултип превью футера).
   * Список перечитывается при каждой отрисовке: получив диагностику, хост зовёт
   * `rerender()`.
   */
  issues?: () => readonly FilterIssue[];
  /** Хост узнаёт, что пользователь нажал «исправить» у узла с этим адресом. */
  onFixPath?: (path: string) => void;
  /**
   * Правка ЗНАЧЕНИЯ условия (набор текста в поле значения): модель уже
   * обновлена, структура дерева НЕ менялась. Хост персистит состояние и
   * обновляет фразу-превью футера, но НЕ пересобирает дерево — DOM строки с
   * полем ввода сохраняется, фокус и каретка не теряются (ошибка 7d36f439).
   * Диагностику строки каркас обновляет точечно сам. Не задан — правка значения
   * идёт общим путём `touch` (полная перерисовка, хост не различает случаи).
   */
  onValueEdit?: () => void;
  /**
   * Подтверждение сброса СОБРАННОЙ под-выборки при смене свойства строки
   * (элемент интерфейса f5005daa): получает действие «сменить операнд и
   * сбросить значение» и решает, выполнять ли его. Не задан — спрашивает
   * `confirmFilterSubqueryReset` (`lib/filter-subquery.ts`).
   */
  confirmSubqueryReset?: (apply: () => void) => void;
  /**
   * Лист НЕУДАЛЯЕМ (ошибка 609deba0 п.2): крестик строки не рисуется. Хост
   * помечает обязательные условия места — например, «Период записи» панели
   * «Дневника», которым управляет календарь.
   */
  isLeafLocked?: (leaf: FilterTreeLeaf) => boolean;
}

/** Дескриптор построенного дерева. */
export interface FilterTreeHandle {
  root: HTMLElement;
  /** Перерисовать дерево из модели (после правок хоста). */
  rerender: () => void;
  /**
   * Перекрасить ТОЛЬКО диагностику по существующим строкам (ошибка 2cf05666):
   * записи перечитываются (`ctx.issues`), классы строк и строки причин
   * обновляются точечно — DOM строк, полей ввода и чипов НЕ заменяется, фокус
   * и открытая выпадашка живого поиска сохраняются. Полная перерисовка
   * (`rerender`) остаётся для структурных правок модели.
   */
  refreshDiagnostics: () => void;
  /**
   * Перевести фокус в строку с диагностикой по её адресу (тот же переход, что у
   * кнопки «исправить» в строке) — общая точка для сообщения о запрете в футере
   * (требования 0fd1dc5d, 44d61c8a). Адрес не отрисован (нет записи/строка
   * внутри свёрнутой группы) — ничего не делается.
   */
  focusIssue: (path: string) => void;
  /**
   * Размонтировать дерево: снять слушатели фокуса, drag-фасад и объявление
   * клавиатурного контекста сборки. Обязательна при пересборке/удалении
   * редактора — без неё реестр `lib/keymap` накапливает `ui-drag-tree-N`
   * (замечание независимой проверки этапа 2 задачи 31b228f0).
   */
  destroy: () => void;
}

/** Классы вида — единственная точка их имён (адресуются тестами и CSS). */
export const FILTER_TREE_CLASS = 'ft';
export const FILTER_TREE_GROUP_CLASS = 'ft-group';
export const FILTER_TREE_GROUP_BODY_CLASS = 'ft-group__body';
export const FILTER_TREE_ITEM_CLASS = 'ft-item';
export const FILTER_TREE_ROW_CLASS = 'ft-row';
export const FILTER_TREE_CONNECTOR_CLASS = 'ft-connector';
/** Строка диагностики узла: причина + кнопка «исправить» (элемент 4e634c9a). */
export const FILTER_TREE_ISSUE_CLASS = 'ft-issue';
/** Сообщение об отказе переноса (цикл/арность `НЕ`): видно, затем снимается. */
export const FILTER_TREE_DROP_REJECT_CLASS = 'ft-drop-reject';
/** Класс подсветки строки, чей перенос отклонён моделью. */
export const FILTER_TREE_DROP_REJECTED_CLASS = 'ft-item--drop-rejected';

/**
 * Клавиатурный контекст дерева условий: объявление на КАЖДУЮ сборку (ADR
 * b420b08c, единая точка перехвата `lib/keymap`), идентификатор —
 * `ui-filter-tree-N`. Маршрутизация к конкретному дереву — по ближайшему корню
 * `.ft` от элемента в фокусе: на странице могут быть несколько деревьев
 * (под-выборка в модале), и каждое получает только свои команды. Уникальный
 * идентификатор нужен `destroy`: снятие объявления не затрагивает другие
 * деревья и не оставляет записей в реестре при пересборках.
 */
export const FILTER_TREE_KEY_CONTEXT_ID = 'ui-filter-tree';

/** Счётчик сборок: номер в идентификаторе клавиатурного контекста дерева. */
let filterTreeKeyContextSeq = 0;

/** Команды переноса без мыши (критерий доступности 7 карточки 31b228f0). */
export type FilterTreeKeyAction = 'moveUp' | 'moveDown' | 'outdent' | 'intoGroup';

const FILTER_TREE_KEY_ACTIONS: Readonly<Record<string, FilterTreeKeyAction>> = {
  'filterTree.moveUp': 'moveUp',
  'filterTree.moveDown': 'moveDown',
  'filterTree.outdent': 'outdent',
  'filterTree.intoGroup': 'intoGroup',
};

/** Маршрутизатор команд конкретного дерева. */
type FilterTreeKeyRouter = (action: FilterTreeKeyAction, event: KeyboardEvent) => boolean;

const filterTreeKeyRouters = new WeakMap<HTMLElement, FilterTreeKeyRouter>();

/** Ближайший предок (включая сам узел) с классом — DOM и DOM-шим. */
function closestElementWithClass(
  node: Element | null | undefined,
  className: string,
): HTMLElement | null {
  let current = (node ?? null) as HTMLElement | null;
  while (current !== null) {
    if (current.classList?.contains(className) === true) return current;
    current =
      (current as unknown as { parentElement?: HTMLElement | null }).parentElement ??
      (current as unknown as { parent?: HTMLElement | null }).parent ?? null;
  }
  return null;
}

/** Ближайший корень дерева условий (для маршрутизации клавиатуры/адресации). */
function closestFilterTreeRoot(node: Element | null | undefined): HTMLElement | null {
  return closestElementWithClass(node, FILTER_TREE_CLASS);
}

/** Объявить контекст переноса клавиатурой для ОДНОЙ сборки дерева. */
function defineFilterTreeKeyContext(contextId: string): void {
  defineKeyContext({
    id: contextId,
    bindings: [
      binding('filterTree.moveUp', (event) => runFilterTreeKey('filterTree.moveUp', event)),
      binding('filterTree.moveDown', (event) => runFilterTreeKey('filterTree.moveDown', event)),
      binding('filterTree.outdent', (event) => runFilterTreeKey('filterTree.outdent', event)),
      binding('filterTree.intoGroup', (event) => runFilterTreeKey('filterTree.intoGroup', event)),
    ],
  });
}

/** Разослать команду дереву, которому принадлежит элемент в фокусе. */
function runFilterTreeKey(command: string, event: KeyboardEvent): boolean {
  const action = FILTER_TREE_KEY_ACTIONS[command];
  if (action === undefined) return false;
  const target = (event.target ?? null) as Element | null;
  const root = closestFilterTreeRoot(target);
  const router = root === null ? undefined : filterTreeKeyRouters.get(root);
  return router?.(action, event) ?? false;
}

/** Ключ пути → путь. Пустой ключ — корневая группа. */
export function parseFilterTreePathKey(key: string): FilterTreePath {
  if (key === '') return [];
  return key.split('.').map((part) => Number(part));
}

/** `true`, если путь `path` лежит в `ancestor` (включая совпадение). */
function filterTreePathWithin(path: FilterTreePath, ancestor: FilterTreePath): boolean {
  if (path.length < ancestor.length) return false;
  for (let index = 0; index < ancestor.length; index += 1) {
    if (path[index] !== ancestor[index]) return false;
  }
  return true;
}

/** Данные перетаскивания узла дерева (кладёт {@link filterTreeDragItems}). */
interface FilterTreeDragData {
  path: FilterTreePath;
  kind: 'leaf' | 'group';
}

/** Видимые узлы-строки дерева: обёртка `.ft-item` + точная ручка-индикатор. */
function filterTreeDragItems(root: HTMLElement): DragTreeItem[] {
  const items = Array.from(
    root.querySelectorAll(`.${FILTER_TREE_ITEM_CLASS}`),
  ) as HTMLElement[];
  const out: DragTreeItem[] = [];
  for (const element of items) {
    // Вложенное дерево (под-выборка в модале) — не наше: его узлы адресуются
    // своим корнем и в родительское дерево не входят.
    if (closestFilterTreeRoot(element) !== root) continue;
    const key = element.dataset['path'];
    if (key === undefined) continue;
    const handle = Array.from(element.children as ArrayLike<Element>).find(
      (child) => child.classList?.contains(FILTER_TREE_CONNECTOR_CLASS) === true,
    ) as HTMLElement | undefined;
    const kind: FilterTreeDragData['kind'] =
      element.dataset['kind'] === 'group' ? 'group' : 'leaf';
    out.push({
      key,
      element,
      ...(handle !== undefined ? { handle } : {}),
      data: { path: parseFilterTreePathKey(key), kind } satisfies FilterTreeDragData,
    });
  }
  return out;
}

/** Цель броска в дереве: группа-приёмник и индекс вставки. */
export interface FilterTreeDropTarget {
  groupPath: FilterTreePath;
  index: number;
  position: DragTreeDropPosition;
  element: HTMLElement;
}

/**
 * Резолв цели броска по точке. Приёмник — ближайшее тело группы
 * (`.ft-group__body`); индекс — по вертикали между видимыми строками
 * (`.ft-item`), пустая группа — `empty` с индексом `0`. Точка вне тела —
 * `null` (жест отменяется). `document.elementFromPoint` — основной путь;
 * без него (DOM-шим юнит-тестов) — по прямоугольникам тел, самое глубокое.
 */
export function resolveFilterTreeDropTarget(
  root: HTMLElement,
  clientX: number,
  clientY: number,
): FilterTreeDropTarget | null {
  const bodies = (
    Array.from(root.querySelectorAll(`.${FILTER_TREE_GROUP_BODY_CLASS}`)) as HTMLElement[]
  ).filter((candidate) => closestFilterTreeRoot(candidate) === root);

  let body: HTMLElement | null = null;
  const ownerDocument = (globalThis as { document?: Document }).document;
  const hit = ownerDocument?.elementFromPoint?.(clientX, clientY) as HTMLElement | null | undefined;
  if (hit !== null && hit !== undefined) {
    const found = closestElementWithClass(hit, FILTER_TREE_GROUP_BODY_CLASS);
    if (found !== null && closestFilterTreeRoot(found) === root) body = found;
  }
  if (body === null) {
    let best: { body: HTMLElement; depth: number; area: number } | null = null;
    for (const candidate of bodies) {
      const rect = candidate.getBoundingClientRect();
      if (clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) {
        continue;
      }
      const key = candidate.dataset['groupPath'] ?? '';
      const depth = parseFilterTreePathKey(key).length;
      const area = rect.width * rect.height;
      if (
        best === null ||
        depth > best.depth ||
        (depth === best.depth && area < best.area)
      ) {
        best = { body: candidate, depth, area };
      }
    }
    body = best?.body ?? null;
  }
  if (body === null) return null;

  const groupPath = parseFilterTreePathKey(body.dataset['groupPath'] ?? '');
  const rows = Array.from(body.children as ArrayLike<Element>)
    .filter((child) => child.classList?.contains(FILTER_TREE_ITEM_CLASS) === true)
    .map((element) => ({
      key: (element as HTMLElement).dataset['path'] ?? '',
      element: element as HTMLElement,
    }));
  const rowTarget = resolveDragTreeRowTarget(rows, clientY);
  return {
    groupPath,
    index: rowTarget.index,
    position: rowTarget.position,
    element: rowTarget.row?.element ?? body,
  };
}

/** Данные жеста: из `data` адаптера, с запасным чтением `data-path`. */
function filterTreeDragDataOf(item: DragTreeItem): FilterTreeDragData | null {
  const data = item.data as Partial<FilterTreeDragData> | undefined;
  if (data !== undefined && Array.isArray(data.path) && (data.kind === 'leaf' || data.kind === 'group')) {
    return { path: data.path, kind: data.kind };
  }
  const key = item.element.dataset['path'];
  if (key === undefined) return null;
  return {
    path: parseFilterTreePathKey(key),
    kind: item.element.dataset['kind'] === 'group' ? 'group' : 'leaf',
  };
}

/**
 * Причина отказа переноса — для видимого объяснения (критерий 4 карточки
 * 31b228f0). Сами правила — в модели (`filterTreeMoveNode`); здесь только
 * формулировка для пользователя.
 */
export function filterTreeMoveRejectionReason(
  root: FilterTreeNode,
  fromPath: FilterTreePath,
  toGroupPath: FilterTreePath,
): string {
  if (fromPath.length === 0) return t('filterTree.kornevuyuGroupPerenositCannot');
  const sourceParent = filterTreeGroupAt(root, fromPath.slice(0, -1));
  const target = filterTreeGroupAt(root, toGroupPath);
  if (sourceParent === null) return t('filterTree.ishodnoeConditionNotFound');
  if (target === null) return t('filterTree.groupPriemnikNotFound');
  if (filterTreePathWithin(toGroupPath, fromPath)) {
    return t('filterTree.groupCannotVlozhitSamuSebyaIts');
  }
  if (sourceParent.op === 'not' && sourceParent.children.length === 1) {
    return t('filterTree.fromGroupsNotCannotRemoveEdinstvennoe');
  }
  if (target.op === 'not' && target.children.length > 0) {
    return t('filterTree.inGroupNotCanVlozhitOnly');
  }
  return t('filterTree.moveNevozmozhen');
}

/** Причина отказа `Shift`-копирования: исходник остаётся, важна только арность `НЕ`. */
function filterTreeCloneRejectionReason(root: FilterTreeNode, toGroupPath: FilterTreePath): string {
  const target = filterTreeGroupAt(root, toGroupPath);
  if (target === null) return t('filterTree.groupPriemnikNotFound');
  if (target.op === 'not' && target.children.length > 0) {
    return t('filterTree.inGroupNotCanVlozhitOnly');
  }
  return t('filterTree.copyImpossible');
}

/**
 * Операнды, у которых ячейка ОПЕРАТОРА в редакторе скрыта (требование заказчика
 * 2026-10-13): «Найти слова» и наличие коллекций/свойств — вид значения сам
 * задаёт семантику, а оператор AST перезаписывается из ячейки значения.
 */
export const FILTER_TREE_OPERATOR_HIDDEN_KINDS: ReadonlySet<string> = new Set([
  'keywords',
  // Наличие коллекций — перечень из единого словаря редактора
  // (`lib/filter-builder.ts`): вид «(да) (нет)» и скрытие оператора — об одном
  // наборе операндов (ошибка 23c7d3e9 п. D1).
  ...FILTER_COLLECTION_PREDICATE_KINDS,
  'properties',
]);

/**
 * Класс переключателя режима обхода «в иерархии» в ячейке значения
 * (`FILTER_VALUE_MODE_CLASS` модуля `lib/filter-value.ts`, строка `fv-mode`).
 * Каркас строки знает его для правила п.3: у ТИПОВ мысли/связи режим
 * единственный (структурный) — переключатель не рисуется (ошибка f4e99090).
 */
const FILTER_VALUE_MODE_HOOK = 'fv-mode';

/**
 * Операнд с ЕДИНСТВЕННЫМ структурным режимом обхода под иерархическим
 * оператором: типы мысли/связи (уточнение требования aa7a2aea, ошибка f4e99090
 * п.3). «Мысль» и «Цели записи» с задачи 98d81a46 режим ВЫБИРАЮТ: третий режим
 * допустим у всех операндов серверного набора `HIERARCHY_MODE_OPERANDS`
 * (ADR 421dc47d п.13), прежнее структурное ограничение a577875b снято. Для
 * таких листьев переключатель режимов не рисуется и режим в модели не
 * выставляется.
 */
function isStructuralOnlyHierarchyOperand(leaf: FilterTreeLeaf): boolean {
  const kind = leaf.entity.kind;
  if (kind !== 'type' && kind !== 'link_type') return false;
  return leaf.operator === 'in_hierarchy' || leaf.operator === 'not_in_hierarchy';
}

/**
 * Счётчик сборок деревьев: `editorSerial` в адресе слота значения
 * ({@link FilterTreeValueSlotApi.slotKey}). Сборка одна на редактор, поэтому
 * номер различает слоты разных редакторов на странице и не меняется между
 * перерисовками одного дерева.
 */
let filterTreeEditorSerial = 0;

/**
 * Собрать дерево условий над единой моделью. Возвращает корневой узел и
 * `rerender` — повторную отрисовку из модели (дерево перерисовывается целиком:
 * редактору нужна целостная картина ветки, а не инкрементальная лента).
 */
export function buildFilterTree(ctx: FilterTreeContext): FilterTreeHandle {
  const root = div(FILTER_TREE_CLASS);
  /** Номер сборки дерева — различает адреса слотов значений разных редакторов. */
  const editorSerial = (filterTreeEditorSerial += 1);
  /** Свёрнутые группы — ключи путей (представление, не модель). */
  const collapsed = new Set<string>();

  const ensureTree = (): FilterTreeGroup => {
    const state = ctx.getState();
    const current = state.tree;
    if (current === undefined || current === null) {
      state.tree = defaultFilterTreeGroup('and');
      return state.tree;
    }
    // Одиночный лист-корень (определение с РОВНО одним условием) НЕ выбрасываем:
    // каркас работает с корнем-группой, поэтому оборачиваем лист в группу `И` —
    // иначе условие молча пропадало бы (см. `normalizeFilterTreeRoot`).
    const root = normalizeFilterTreeRoot(current);
    if (root !== current) state.tree = root;
    return root;
  };

  const touch = (): void => {
    ctx.touch?.();
    render();
  };

  /**
   * Зафиксировать в модели то, что виджет показывает ПОУМОЛЧАНИЮ при пустом
   * условии (ошибка 609deba0 п.3, пункт A3 в редакции части 5; возврат A3
   * части 6 — ошибка 23c7d3e9): булевы триады «Актуальность»/«Помечено на
   * удаление» рисуют «да», ячейка даты (датовый операнд/свойство) — опору
   * «$today», а вид «(да) (нет)» наличия коллекции («Есть комментарий» и др.)
   * показывает «да» своим ОПЕРАТОРОМ (`not_empty`). Пока лист наличия
   * коллекции несёт оператор, требующий значение (`eq`), модель расходится с
   * видимым «да» — подпись «условие без значения» висит при видимом значении.
   * Зовётся на любой правке условия (смена операнда/оператора) до перерисовки.
   * Природа листа (для датового свойства) — из реестра через
   * {@link filterTreeOperatorValueType}.
   */
  const normalizeLeafValue = (leaf: FilterTreeLeaf): void => {
    const implicitOperator = filterLeafImplicitOperator(leaf);
    if (implicitOperator !== null) {
      // Вид «(да) (нет)» значение не держит: устаревшее (например, из
      // сохранённого определения с `eq <литерал>`) сбрасываем.
      leaf.operator = implicitOperator;
      leaf.value = { kind: 'none' };
      return;
    }
    const defaultValue = filterLeafDefaultValue(leaf, filterTreeOperatorValueType(leaf, ctx.data));
    if (defaultValue !== null) leaf.value = defaultValue;
  };

  /**
   * Лист условия, готовый встать в модель при ДОБАВЛЕНИИ («+ условие»/
   * «+ группу»): к заготовке применяется та же {@link normalizeLeafValue}, что и
   * при смене операнда/оператора (ошибка a1100e0c). Без неё ячейка даты рисует
   * «$today», а модель держит `none`, — подпись «не задано значение условия»
   * висит при видимом значении; наличие коллекции показывало «да» при
   * операторе `eq`, не выражающем выбор.
   */
  const newLeaf = (entity: FilterTreeOperand): FilterTreeLeaf => {
    const leaf = defaultFilterTreeLeaf(entity);
    normalizeLeafValue(leaf);
    return leaf;
  };

  /**
   * Полоса чекбоксов состояний РЕБРА под строкой условия «Есть входящие
   * связи»/«Есть исходящие связи» (требование 60db9614). Подписи и порядок —
   * общий словарь `@etn/shared`; контролы — фасады `lib/ui`
   * (`choiceGroup`/`checkboxRow`), своих чекбоксов нет. Снятие всех флагов —
   * пустой `states`: по контракту это «все состояния»; после перечитывания
   * пустой набор нормализуется во все отмеченные.
   */
  const renderEdgeStatesRow = (leaf: FilterTreeLeaf): HTMLElement => {
    const entity = leaf.entity;
    const group = choiceGroup('ft-link-states');
    if (entity.kind !== 'incoming_links' && entity.kind !== 'outgoing_links') return group;
    const selected = new Set(entity.states ?? []);
    for (const state of FILTER_LINK_EDGE_STATES) {
      const row = checkboxRow({
        label: FILTER_LINK_EDGE_STATE_LABELS[state],
        checked: selected.has(state),
        onChange: (checked) => {
          const current = new Set(entity.states ?? []);
          if (checked) current.add(state);
          else current.delete(state);
          entity.states = FILTER_LINK_EDGE_STATES.filter((value) => current.has(value));
          touch();
        },
      });
      row.input.classList.add('ft-link-states__check');
      group.append(row.row);
    }
    return group;
  };

  const model = (): FilterTreeGroup => ensureTree();

  // -----------------------------------------------------------------------
  // Перенос условий и групп (задача 31b228f0, этап 2)
  // -----------------------------------------------------------------------

  /** Адрес строки, которой вернуть фокус после полной перерисовки. */
  let pendingItemFocusPath: string | null = null;

  /** Элемент `.ft-item` по пути модели. */
  const itemElementAt = (path: FilterTreePath): HTMLElement | null => {
    const key = filterTreePathKey(path);
    const items = Array.from(
      root.querySelectorAll(`.${FILTER_TREE_ITEM_CLASS}`),
    ) as HTMLElement[];
    return items.find((node) => node.dataset['path'] === key) ?? null;
  };

  /** Снять временные сообщения об отказе переноса. */
  const clearDropRejections = (): void => {
    const lines = Array.from(
      root.querySelectorAll(`.${FILTER_TREE_DROP_REJECT_CLASS}`),
    ) as HTMLElement[];
    for (const line of lines) line.remove?.();
    const marked = Array.from(
      root.querySelectorAll('[data-drop-rejected]'),
    ) as HTMLElement[];
    for (const node of marked) {
      node.classList?.remove?.(FILTER_TREE_DROP_REJECTED_CLASS);
      node.removeAttribute?.('data-drop-rejected');
    }
  };

  /**
   * Визуально объяснить отказ модели (цикл/арность `НЕ`): подсветка строки и
   * текст причины. Модель при отказе не меняется, поэтому сообщение живёт
   * отдельно и снимается по таймеру или на следующем фокусе/перерисовке.
   */
  const rejectDrop = (element: HTMLElement | null, reason: string): void => {
    if (element === null) return;
    clearDropRejections();
    element.classList?.add?.(FILTER_TREE_DROP_REJECTED_CLASS);
    element.setAttribute?.('data-drop-rejected', '1');
    setTooltip(element, reason);
    const line = el('div', FILTER_TREE_DROP_REJECT_CLASS, reason);
    element.append(line);
    const windowTimer = (globalThis as {
      window?: { setTimeout?: (fn: () => void, ms: number) => unknown };
    }).window?.setTimeout;
    const timer =
      windowTimer ??
      (globalThis as { setTimeout: (fn: () => void, ms: number) => unknown }).setTimeout;
    timer(() => {
      line.remove?.();
      element.classList?.remove?.(FILTER_TREE_DROP_REJECTED_CLASS);
      element.removeAttribute?.('data-drop-rejected');
    }, 2400);
  };

  /** Сдвиг узла на соседа внутри его группы (`Alt+↑/↓`). */
  const moveWithinGroup = (path: FilterTreePath, delta: -1 | 1): boolean => {
    if (path.length === 0) return false;
    const parentPath = path.slice(0, -1);
    const parent = filterTreeGroupAt(model(), parentPath);
    if (parent === null) return false;
    const index = path[path.length - 1]!;
    // Индекс модели — в координатах ДО операции: чтобы узел встал после
    // следующего соседа, цель — «перед соседом через один».
    const targetIndex = delta === 1 ? index + 2 : index - 1;
    if (targetIndex < 0 || targetIndex > parent.children.length) return false;
    if (filterTreeMoveNode(model(), path, parentPath, targetIndex)) {
      pendingItemFocusPath = filterTreePathKey([...parentPath, index + delta]);
      touch();
      return true;
    }
    rejectDrop(itemElementAt(path), filterTreeMoveRejectionReason(model(), path, parentPath));
    return true;
  };

  /** Вынести узел из группы на уровень выше — сразу после родителя (`Alt+←`). */
  const moveToParentGroup = (path: FilterTreePath): boolean => {
    // Прямой ребёнок корня выносить некуда.
    if (path.length < 2) return false;
    const parentPath = path.slice(0, -1);
    const grandparentPath = path.slice(0, -2);
    const parentIndex = parentPath[parentPath.length - 1]!;
    const targetIndex = parentIndex + 1;
    if (filterTreeMoveNode(model(), path, grandparentPath, targetIndex)) {
      pendingItemFocusPath = filterTreePathKey([...grandparentPath, targetIndex]);
      touch();
      return true;
    }
    rejectDrop(
      itemElementAt(path),
      filterTreeMoveRejectionReason(model(), path, grandparentPath),
    );
    return true;
  };

  /** Вложить узел в соседнюю группу — предыдущую, иначе следующую (`Alt+→`). */
  const moveIntoAdjacentGroup = (path: FilterTreePath): boolean => {
    if (path.length === 0) return false;
    const parentPath = path.slice(0, -1);
    const parent = filterTreeGroupAt(model(), parentPath);
    if (parent === null) return false;
    const sourceIndex = path[path.length - 1]!;
    let siblingIndex = -1;
    for (let index = sourceIndex - 1; index >= 0; index -= 1) {
      if (parent.children[index]?.kind === 'group') {
        siblingIndex = index;
        break;
      }
    }
    if (siblingIndex < 0) {
      for (let index = sourceIndex + 1; index < parent.children.length; index += 1) {
        if (parent.children[index]?.kind === 'group') {
          siblingIndex = index;
          break;
        }
      }
    }
    if (siblingIndex < 0) return false;
    const sibling = parent.children[siblingIndex] as FilterTreeGroup;
    const siblingPath = [...parentPath, siblingIndex];
    const appendIndex = sibling.children.length;
    if (filterTreeMoveNode(model(), path, siblingPath, appendIndex)) {
      // После удаления источника индексы соседей справа сдвигаются на один.
      const siblingNewIndex = siblingIndex - (sourceIndex < siblingIndex ? 1 : 0);
      pendingItemFocusPath = filterTreePathKey([...parentPath, siblingNewIndex, appendIndex]);
      touch();
      return true;
    }
    rejectDrop(itemElementAt(path), filterTreeMoveRejectionReason(model(), path, siblingPath));
    return true;
  };

  /** Команда переноса без мыши для элемента в фокусе. */
  const runFilterTreeKeyboard = (
    action: FilterTreeKeyAction,
    event: KeyboardEvent,
  ): boolean => {
    const target = (event.target ?? null) as HTMLElement | null;
    const item = closestElementWithClass(target, FILTER_TREE_ITEM_CLASS);
    const key = item?.dataset['path'];
    if (key === undefined) return false;
    const path = parseFilterTreePathKey(key);
    switch (action) {
      case 'moveUp':
        return moveWithinGroup(path, -1);
      case 'moveDown':
        return moveWithinGroup(path, 1);
      case 'outdent':
        return moveToParentGroup(path);
      case 'intoGroup':
        return moveIntoAdjacentGroup(path);
    }
  };

  // Контекст объявляется на сборку и снимается в `destroy`; маршрутизация —
  // по ближайшему `.ft`.
  const keyContextId = `${FILTER_TREE_KEY_CONTEXT_ID}-${(filterTreeKeyContextSeq += 1)}`;
  defineFilterTreeKeyContext(keyContextId);
  filterTreeKeyRouters.set(root, runFilterTreeKeyboard);

  // Контекст на вершине стека, пока фокус внутри этого дерева (ADR b420b08c).
  let releaseKeyContext: (() => void) | null = null;
  const onFocusIn = (): void => {
    clearDropRejections();
    releaseKeyContext ??= pushKeyContext(keyContextId);
  };
  const onFocusOut = (event: FocusEvent): void => {
    const next = event.relatedTarget as Node | null;
    if (next !== null && root.contains?.(next)) return;
    releaseKeyContext?.();
    releaseKeyContext = null;
  };
  root.addEventListener('focusin', onFocusIn as EventListener);
  root.addEventListener('focusout', onFocusOut as EventListener);

  /** Бросок из общего drag-фасада: перенос либо `Shift`-копия. */
  const applyDragDrop = ({ source, target, modifiers }: DragTreeDropEvent): void => {
    const data = filterTreeDragDataOf(source);
    if (data === null) return;
    const targetGroupPath = parseFilterTreePathKey(target.groupId);
    if (modifiers.shift) {
      const node = filterTreeNodeAt(model(), data.path);
      if (node === null) return;
      // Копия — глубокий клон поддерева; исходник остаётся на месте.
      if (filterTreeInsertAt(model(), targetGroupPath, target.index, filterTreeCloneNode(node))) {
        touch();
      } else {
        rejectDrop(source.element, filterTreeCloneRejectionReason(model(), targetGroupPath));
      }
      return;
    }
    if (filterTreeMoveNode(model(), data.path, targetGroupPath, target.index)) {
      touch();
    } else {
      rejectDrop(
        source.element,
        filterTreeMoveRejectionReason(model(), data.path, targetGroupPath),
      );
    }
  };

  // Кросс-групповой канал — общий фасад `lib/ui` (ADR 442e7ff5): модуль дерева
  // отдаёт ему пути/ключи групп и получает готовый дроп, своих pointer-событий
  // перетаскивания не заводит (сторож `guard-drag-channel`).
  const dragTree = createDragTree(
    root,
    {
      items: () => filterTreeDragItems(root),
      resolveTarget: ({ clientX, clientY }): DragTreeTarget | null => {
        const found = resolveFilterTreeDropTarget(root, clientX, clientY);
        if (found === null) return null;
        return {
          groupId: filterTreePathKey(found.groupPath),
          index: found.index,
          position: found.position,
          element: found.element,
        };
      },
      onDrop: applyDragDrop,
    },
    { handleSelector: `.${FILTER_TREE_CONNECTOR_CLASS}` },
  );

  // -----------------------------------------------------------------------
  // Фокус строк: одна остановка Tab (стандарт 6136196f, задача 9ccc567b)
  // -----------------------------------------------------------------------

  /** Строки ЭТОГО дерева в порядке DOM (вложенные деревья не входят). */
  const rovingItems = (): HTMLElement[] =>
    (Array.from(root.querySelectorAll(`.${FILTER_TREE_ITEM_CLASS}`)) as HTMLElement[]).filter(
      (item) => closestFilterTreeRoot(item) === root,
    );

  /** Живая строка по ключу пути; `null` — строки уже нет в DOM. */
  const rovingItemByKey = (key: string | null): HTMLElement | null =>
    key === null ? null : (rovingItems().find((item) => item.dataset['path'] === key) ?? null);

  /** Ближайшая строка-предок элемента, принадлежащая этому дереву. */
  const rovingItemOf = (node: Element | null): HTMLElement | null => {
    const item = closestElementWithClass(node, FILTER_TREE_ITEM_CLASS);
    return item !== null && closestFilterTreeRoot(item) === root ? item : null;
  };

  /**
   * Фокусируемые контролы ОДНОЙ строки в порядке DOM (контролы вложенных
   * строк не входят): первый — точка входа Enter, остальные — ход Tab внутри
   * строки до её конца.
   */
  const rowFocusables = (item: HTMLElement): HTMLElement[] => {
    const nodes = Array.from(
      item.querySelectorAll(
        'a[href], button, input, select, textarea, [contenteditable="true"], [tabindex]',
      ),
    ) as HTMLElement[];
    return nodes.filter((node) => {
      if (node.classList?.contains(FILTER_TREE_ITEM_CLASS) === true) return false;
      if ((node as HTMLButtonElement).disabled === true) return false;
      return closestElementWithClass(node, FILTER_TREE_ITEM_CLASS) === item;
    });
  };

  /** Подсветить каретку: `is-current` на строке (фокус может быть в контроле). */
  const highlightRovingRow = (entry: HTMLElement | null): void => {
    const key = entry?.dataset['path'] ?? null;
    for (const item of rovingItems()) {
      if (key !== null && item.dataset['path'] === key) item.classList?.add?.('is-current');
      else item.classList?.remove?.('is-current');
    }
  };

  /**
   * Фасад списка ведёт roving дерева: строки — сущности в порядке DOM, ключ —
   * путь модели. Заданный `targetOf` включает режим «одна остановка Tab»:
   * `tabindex` строк пересогласует фасад, внутренние фокусируемые получают
   * `-1` (стандарт 6136196f). Enter/Space на строке — вход в неё (первый
   * контрол строки), Tab из контрола идёт по контролам этой же строки.
   */
  let rowList: ListNavHandle<HTMLElement> | null = null;
  rowList = createListNav<HTMLElement>(root, {
    entries: rovingItems,
    tokenOf: (entry) => entry.dataset['path'] ?? '',
    elementOf: (entry) => rovingItemByKey(entry.dataset['path'] ?? null),
    targetOf: (entry) => rovingItemByKey(entry.dataset['path'] ?? null),
    applyHighlight: highlightRovingRow,
    onActivate: (entry) => {
      // Правка условия достижима с клавиатуры (стандарт b0be323e, ревизия
      // 2026-12-09): Enter/Space на строке переводит фокус в первый
      // фокусируемый контрол строки. Фраза диагностики — последний контрол:
      // достигается ходом Tab из вошедшей строки.
      const item = rovingItemByKey(entry.dataset['path'] ?? null);
      if (item !== null) rowFocusables(item)[0]?.focus?.();
    },
    onClick: (target) => {
      const clicked = rovingItemOf(target);
      // Перерисовка могла заменить узел (клик по «свернуть»): каретка — по ключу.
      const live = clicked === null ? null : rovingItemByKey(clicked.dataset['path'] ?? null);
      if (live !== null) rowList?.setCurrent(live, { activate: true });
    },
    onKey: (key, event) => {
      // Tab из КОНТРОЛА строки идёт по контролам этой же строки (включая фразу
      // диагностики) и только с последнего покидает дерево: одна остановка Tab
      // на контейнер сохраняется, правка условия и переход по фразе достижимы.
      if (key !== 'Tab') return false;
      const target = (event.target ?? null) as HTMLElement | null;
      const item = rovingItemOf(target);
      if (item === null || item === target) return false;
      const focusables = rowFocusables(item);
      const index = focusables.indexOf(target as HTMLElement);
      if (index < 0) return false;
      const next = focusables[index + (event.shiftKey === true ? -1 : 1)];
      if (next === undefined) return false;
      event.preventDefault?.();
      next.focus?.();
      return true;
    },
  });

  /** Записи диагностики — перечитываются на каждой отрисовке дерева. */
  let issueMap: FilterIssue[] = [];
  /**
   * Адрес записи → переход к её строке. Собирается при отрисовке вместе со
   * строками диагностики; кнопка «исправить» в футере зовёт тот же переход
   * (`focusIssue`), поэтому логика перехода живёт в ОДНОМ месте — каркасе
   * дерева, а не в экране (требования 0fd1dc5d, 44d61c8a).
   */
  const fixers = new Map<string, () => void>();

  /**
   * Строка диагностики узла (элемент 4e634c9a): точная причина (снапшот имени и
   * дата — из записи ядра). Отдельной кнопки «исправить» нет (требование
   * заказчика 2026-10-14, п.10): переход/автоправка срабатывает ПО КЛИКУ НА САМ
   * ТЕКСТ ошибки, а запись без адреса строки (недоступная автоправка) остаётся
   * просто текстом — она в строку не локализуется и здесь не рисуется.
   */
  const buildIssueLine = (issue: FilterIssue, focus: () => void): HTMLElement => {
    // Тот же переход доступен футеру по адресу записи (сообщение о запрете).
    fixers.set(issue.path, focus);
    const line = div(FILTER_TREE_ISSUE_CLASS);
    line.dataset['severity'] = issue.severity;
    line.dataset['code'] = issue.code;
    line.dataset['path'] = issue.path;
    const text = span(filterIssueReason(issue), 'ft-issue__text');
    // Клик по тексту причины = переход к строке (доступная автоправка), и тот же
    // переход доступен с клавиатуры (требование b0be323e, задача edf978c4):
    // фраза — контрол roving-строки. Отдельной остановкой Tab она не служит
    // (стандарт 6136196f, ревизия 2026-12-09): Tab-стоп у строки один, фраза
    // достигается после входа в строку (Enter) ходом Tab по её контролам;
    // Enter и Space на самой фразе исполняют то же, что клик. Обработчик
    // привязан к самому элементу (категория «element» сторожа
    // `guard-keymap-single-point`), глобальных keydown-перехватов нет.
    text.classList.add('ft-issue__text--action');
    setTooltip(text, t('filterTree.pereytiRowOshibkoy'));
    const activate = (): void => {
      focus();
      ctx.onFixPath?.(issue.path);
    };
    text.tabIndex = -1;
    text.setAttribute('tabindex', '-1');
    text.setAttribute('role', 'button');
    text.addEventListener('click', activate);
    text.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      event.preventDefault();
      event.stopPropagation();
      activate();
    });
    line.append(text);
    return line;
  };

  /** Пометить узел по диагностике (класс + `data-severity`); `null` — чисто. */
  const applyIssue = (node: HTMLElement, path: FilterTreePath): FilterIssue | null => {
    const issue = filterIssueForNode(issueMap, filterIssueNodePath(path));
    if (issue === null) return null;
    node.classList.add(`ft-node--${issue.severity}`);
    node.dataset['severity'] = issue.severity;
    return issue;
  };

  /**
   * Сохранить/восстановить фокус в поле ввода чип-значения при перерисовке:
   * хост пересобирает редактор после записи чипа, и без этого фокус теряется
   * (замечание п.6г — второй чип не набрать сразу).
   */
  const chipsInputPathBeforeRender = (): string | null => {
    const active = (globalThis as { document?: { activeElement?: unknown } }).document?.activeElement as
      | (Element & { classList?: { contains(c: string): boolean } })
      | null
      | undefined;
    if (active == null || !root.contains(active as Node)) return null;
    if (active.classList?.contains('value-chips-input') !== true) return null;
    const row = active.closest?.('.ft-row') as HTMLElement | null;
    return row?.dataset['path'] ?? null;
  };

  const restoreChipsInputFocus = (path: string | null): void => {
    if (path === null) return;
    const rows = Array.from(root.querySelectorAll(`.${FILTER_TREE_ROW_CLASS}`)) as HTMLElement[];
    const target = rows.find((node) => node.dataset['path'] === path);
    const input = target?.querySelector('.value-chips-input') as HTMLElement | null;
    input?.focus();
  };

  const render = (): void => {
    const focusPath = chipsInputPathBeforeRender();
    // Полная перерисовка не должна выбрасывать каретку (ошибка 81b328ce):
    // живой справочник свойств обновляет дерево в фоне, и без снимка фокус
    // уходил в body — прыжок Ctrl+Shift+O «не срабатывал», набор в строке
    // условия обрывался. Частные случаи ниже (чип значения, перенос строки
    // клавиатурой) ставят фокус точнее и потому идут после.
    const restoreFocus = captureFocusWithin(root);
    clear(root);
    fixers.clear();
    issueMap = [...(ctx.issues?.() ?? [])];
    const title = ctx.title ?? filterTreeTitle(ctx.profile);
    root.append(el('div', 'ft-title', title));
    root.append(renderGroup([], 0));
    // Согласовать Tab-стопы roving-строк с кареткой — ДО восстановления каретки
    // (стандарт 6136196f): при взведённой навигации `refresh` переводит фокус на
    // саму СТРОКУ (roving-стоп). Если он идёт после `restoreFocus`, фокус с
    // контрола строки теряется: после выбора в списке «Что» каретка уезжала на
    // строку, и Tab покидал её вместо обхода контролов строки (ошибка a08eea45).
    rowList?.refresh();
    restoreFocus?.();
    restoreChipsInputFocus(focusPath);
    // Клавиатурный перенос: вернуть фокус строке на её новом месте.
    if (pendingItemFocusPath !== null) {
      const key = pendingItemFocusPath;
      pendingItemFocusPath = null;
      const target = rovingItemByKey(key);
      if (target !== null) {
        // Каретка фасада переезжает вместе со строкой: путь модели сменился,
        // прежний ключ указывал бы на соседа, занявшего старый индекс.
        rowList?.setCurrent(target, { activate: true });
        target.focus?.();
      }
    }
    // Перепривязать ручки И/ИЛИ к новым `.ft-item` после полной перерисовки.
    dragTree.refresh();
  };

  /**
   * Исходный Tab-стоп узла до подавления диагностикой (ошибка 2cf05666).
   * Строка/группа с записью получает `tabindex=-1`; при снятии записи узел
   * обязан вернуть прежнее состояние, иначе теряет остановку Tab. Запись
   * хранится с момента ПЕРВОГО подавления, чтобы повторные refresh с записью
   * не затирали исходное значение.
   */
  const suppressedTabStops = new WeakMap<HTMLElement, { had: boolean; value: number }>();

  /**
   * Перекрасить диагностику ОДНОГО узла (строки/группы) по актуальному
   * `issueMap`: снять прежнюю запись (класс, `data-severity`, строку причины,
   * адрес перехода) и поставить новую. DOM самого узла и его контролов не
   * заменяется — фокус и открытая выпадашка живут.
   */
  const repaintNodeDiagnostics = (
    node: HTMLElement,
    path: FilterTreePath,
    previous: readonly FilterIssue[],
  ): void => {
    const nodePath = filterIssueNodePath(path);
    const before = filterIssueForNode(previous, nodePath);
    const after = filterIssueForNode(issueMap, nodePath);
    if (sameFilterIssues(before === null ? [] : [before], after === null ? [] : [after])) {
      return;
    }
    // Адрес перехода «исправить» мог смениться/исчезнуть — старую запись
    // снимаем, чтобы клик по фразе не вёл в никуда.
    if (before !== null) fixers.delete(before.path);
    node.classList.remove('ft-node--error', 'ft-node--warning');
    delete node.dataset['severity'];
    // Строка причины принадлежит ЭТОМУ узлу: у группы `querySelector` нашёл бы
    // и строку вложенного условия, поэтому снимаем только прямого ребёнка.
    const ownLine = Array.from(node.children).find((child) =>
      child.classList.contains(FILTER_TREE_ISSUE_CLASS),
    );
    ownLine?.remove();
    const issue = applyIssue(node, path);
    if (issue === null) {
      // Запись снята — вернуть узлу исходный Tab-стоп (ошибка 2cf05666):
      // `tabindex=-1`, поставленный диагностикой, иначе остаётся навсегда.
      const saved = suppressedTabStops.get(node);
      if (saved !== undefined) {
        node.tabIndex = saved.value;
        // Атрибута не было — не заводим его и при восстановлении (в реальном
        // DOM без атрибута узел не Tab-стоп; в DOM-шиме значение — `saved.value`).
        if (!saved.had) node.removeAttribute('tabindex');
        suppressedTabStops.delete(node);
      }
      return;
    }
    if (!suppressedTabStops.has(node)) {
      suppressedTabStops.set(node, { had: node.hasAttribute('tabindex'), value: node.tabIndex });
    }
    node.tabIndex = -1;
    node.append(
      buildIssueLine(issue, () => {
        node.scrollIntoView();
        node.focus();
      }),
    );
  };

  /**
   * Перекрасить диагностику ВСЕГО дерева без пересборки (ошибка 2cf05666):
   * realtime-ответ обновляет серверные записи, но строки, поля ввода и чипы
   * остаются теми же узлами. Обходятся существующие `.ft-row` и `.ft-group`;
   * адреса, которых больше нет, уходят из карты переходов.
   */
  const refreshDiagnostics = (): void => {
    const restoreFocus = captureFocusWithin(root);
    const previous = issueMap;
    issueMap = [...(ctx.issues?.() ?? [])];
    const nodes = Array.from(
      root.querySelectorAll(`.${FILTER_TREE_ROW_CLASS}, .${FILTER_TREE_GROUP_CLASS}`),
    ) as HTMLElement[];
    for (const node of nodes) {
      const key = node.dataset['path'];
      if (key === undefined) continue;
      const path = key === '' ? [] : key.split('.').map((part) => Number(part));
      repaintNodeDiagnostics(node, path, previous);
    }
    // Снятая запись не должна остаться адресом перехода «исправить».
    for (const path of [...fixers.keys()]) {
      if (!issueMap.some((issue) => issue.path === path)) fixers.delete(path);
    }
    // Если снятая строка причины всё-таки держала каретку — вернуть её в дерево
    // (обычно фокус стоит на строке/поле, и восстановление не требуется).
    const active = (globalThis as { document?: { activeElement?: unknown } }).document
      ?.activeElement as Node | null | undefined;
    if (
      restoreFocus !== null &&
      (active === null || active === undefined || !root.contains(active))
    ) {
      restoreFocus();
    }
  };

  /**
   * Точечно перекрасить диагностику ОДНОЙ строки после правки её значения
   * (ошибка 7d36f439): дерево НЕ пересобирается — DOM строки с полем ввода
   * сохраняется, фокус и каретка не теряются, — но класс строки и её строка
   * диагностики обязаны поспеть за моделью без отставания на рендер (проверка
   * «условие без значения» зависит от значения, `lib/filter-diagnostics.ts`).
   * Записи перечитываются, как в {@link render}, меняется только эта строка.
   */
  const refreshRowDiagnostics = (path: FilterTreePath): void => {
    const previous = issueMap;
    issueMap = [...(ctx.issues?.() ?? [])];
    const rows = Array.from(root.querySelectorAll(`.${FILTER_TREE_ROW_CLASS}`)) as HTMLElement[];
    const row = rows.find((node) => node.dataset['path'] === filterTreePathKey(path));
    if (row === undefined) return;
    repaintNodeDiagnostics(row, path, previous);
  };

  /**
   * Правка ЗНАЧЕНИЯ условия (ошибка 7d36f439): модель уже обновлена, структура
   * дерева не менялась — перерисовки нет. Хост получает персист и обновление
   * фразы футера без пересборки дерева (`ctx.onValueEdit`); диагностика
   * редактируемой строки перекрашивается точечно ПОСЛЕ него (хост снимает
   * серверную диагностику прежнего запроса — она уже не относится к строке).
   */
  const applyValueEdit = (path: FilterTreePath): void => {
    if (ctx.onValueEdit === undefined) {
      // Хост не различает правку значения и структуры — прежнее поведение.
      touch();
      return;
    }
    ctx.onValueEdit();
    refreshRowDiagnostics(path);
  };

  /** Группа-блок с заголовком-рамкой и телом (адресация — путём в модели). */
  const renderGroup = (path: FilterTreePath, depth: number): HTMLElement => {
    const treeRoot = model();
    const atPath = filterTreeNodeAt(treeRoot, path);
    const view = filterTreeGroupView(treeRoot, path);
    const group = view ?? {
      modelPath: path,
      opPath: path,
      bodyPath: path,
      notPath: path,
      op: 'and' as const,
      negated: false,
      children: atPath !== null && atPath.kind === 'group' ? atPath.children : [],
    };
    const isRoot = path.length === 0;
    const key = filterTreePathKey(group.modelPath);
    const isCollapsed = collapsed.has(key);

    const section = el('section', `${FILTER_TREE_GROUP_CLASS} ${filterTreeToneClass(depth)}`);
    section.dataset['path'] = key;
    section.dataset['op'] = group.op;
    if (group.negated) section.dataset['negated'] = '1';
    if (isCollapsed) section.dataset['collapsed'] = '1';

    // --- Заголовок-рамка: свёртка, коннектор, НЕ, удаление ----------------
    const head = div('ft-group__head');
    // Корневая группа НЕ сворачивается (требование заказчика 2026-10-13):
    // стрелка-каретка есть только у вложенных групп.
    if (!isRoot) {
      const caret = uiButton({
        label: isCollapsed ? '▸' : '▾',
        role: 'ghost',
        size: 's',
        title: isCollapsed ? t('filterTree.expandGroup') : t('filterTree.collapseGroup'),
        class: 'ft-group__caret',
        onClick: () => {
          if (isCollapsed) collapsed.delete(key);
          else collapsed.add(key);
          render();
        },
      });
      caret.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
      head.append(caret);
    }

    // Коннектор группы — ВЫПАДАЮЩИЙ СПИСОК «все условия (И)» / «любое из
    // условий (ИЛИ)» (требование заказчика 2026-10-13), а не сегмент-тогглер.
    const connector = uiButton({
      prefix: span(filterTreeConnectorLabel(group.op), 'ft-group__connector-label'),
      role: 'ghost',
      size: 's',
      title: t('filterTree.title.konnekciyaGroups'),
      class: 'ft-group__connector',
    });
    connector.append(span('▾', 'ft-picker__caret'));
    connector.addEventListener('click', () => {
      openChoiceMenu(connector, {
        title: t('filterTree.title.konnekciyaGroups'),
        groups: [{ label: '', items: filterTreeConnectorChoices().map((c) => ({ ...c })) }],
        activeKey: group.op,
        onPick: (id) => {
          if (id !== 'and' && id !== 'or') return;
          // Коннекцию меняет СЕЛЕКТОР ГРУППЫ; связаторы перед строками — только
          // индикаторы. У корневой группы путь пуст — замена идёт в само поле
          // дерева модели (иначе клик по коннектору корня был бы no-op).
          const next = filterTreeUpdateAt(model(), group.opPath, (current) =>
            current.kind === 'group' ? { ...current, op: id } : current,
          );
          if (next !== null && next.kind === 'group' && group.opPath.length === 0) {
            ctx.getState().tree = next;
          }
          touch();
        },
      });
    });
    head.append(connector);

    if (!isRoot) {
      const not = toggleButton({
        label: t('filterTree.label.not'),
        title: group.negated ? t('filterTree.unsetNotGroups') : t('filterTree.otricatGroup'),
        pressed: group.negated,
        extraClass: 'ft-group__not',
        onChange: () => {
          const next = filterTreeToggleNotAt(model(), group.notPath);
          if (next !== null && group.notPath.length === 0) ctx.getState().tree = next;
          touch();
        },
      });
      head.append(not.root);
    } else if (group.negated) {
      // «НЕ» на корне не предлагается (элемент fc65b647): показываем маркер,
      // но переключение заблокировано.
      const marker = toggleButton({
        label: t('filterTree.label.not'),
        title: t('filterTree.notKornevoyGroupsNotPredlagaetsya'),
        pressed: true,
        extraClass: 'ft-group__not',
        disabled: true,
        onChange: () => undefined,
      });
      head.append(marker.root);
    }

    if (!isRoot) {
      head.append(
        iconButton({
          icon: svgIcon('x'),
          title: t('filterTree.title.deleteGroup'),
          role: 'ghost',
          size: 's',
          class: 'ft-group__remove',
          onClick: () => {
            if (filterTreeRemoveAt(model(), group.modelPath)) {
              collapsed.delete(key);
              touch();
            }
          },
        }),
      );
    }

    section.append(head);
    // Диагностика группы (пустая группа) видна и в свёрнутом виде — строка идёт
    // сразу под заголовком-рамкой.
    const groupIssue = applyIssue(section, path);
    if (groupIssue !== null) {
      section.tabIndex = -1;
      section.append(
        buildIssueLine(groupIssue, () => {
          section.scrollIntoView();
          section.focus();
        }),
      );
    }
    if (isCollapsed) return section;

    // --- Тело: связаторы-индикаторы слева ПЕРЕД каждым условием, дети, кнопки --
    const body = div(FILTER_TREE_GROUP_BODY_CLASS);
    // Адрес группы-приёмника для hit-test перетаскивания (задача 31b228f0).
    body.dataset['groupPath'] = filterTreePathKey(group.bodyPath);
    if (group.children.length === 0) {
      body.append(el('div', 'ft-group__empty', t('filterDiagnostics.groupPustaDobavteConditionGroup')));
    } else {
      group.children.forEach((child, index) => {
        const childPath = [...group.bodyPath, index];
        // Индикатор И/ИЛИ — левый столбец ПЕРЕД строкой (требование заказчика
        // 2026-10-13), а не между строками: связатор меняет селектор группы.
        // Это же ручка перетаскивания (задача 31b228f0): тянется ровно то, что
        // стоит за индикатором, — условие или группа со всем содержимым.
        const item = div(FILTER_TREE_ITEM_CLASS);
        item.dataset['path'] = filterTreePathKey(childPath);
        item.dataset['kind'] = child.kind;
        // Строка — каретка дерева и его Tab-стоп (стандарт 6136196f): roving-синк
        // фасада списка (`rowList`) оставляет `0` ровно на одной строке, а без
        // мыши условие/группу переносят команды Alt+↑/↓/←/→ (критерий
        // доступности 7, сторож обнаружимости).
        item.tabIndex = 0;
        item.setAttribute('tabindex', '0');
        item.setAttribute('aria-label', child.kind === 'group' ? t('filterTree.groupConditions') : t('filterTree.conditionView'));
        const indicator = span(filterTreeConnectorIndicator(group.op), FILTER_TREE_CONNECTOR_CLASS);
        // Индикатор — ручка указателя; клавиатурный путь ведёт строка (`item`),
        // поэтому сам индикатор остаётся декоративным для скринридера.
        indicator.setAttribute('aria-hidden', 'true');
        setTooltip(indicator, t('filterTree.peretaschitConditionGroup'));
        item.append(indicator);
        item.append(
          child.kind === 'group' ? renderGroup(childPath, depth + 1) : renderRow(child, childPath, item),
        );
        body.append(item);
      });
    }
    const actions = div('ft-group__actions');
    actions.append(
      uiButton({
        label: t('filterTree.label.condition'),
        role: 'ghost',
        size: 's',
        class: 'ft-add-condition',
        onClick: () => {
          const first = filterTreeOperandCatalogue(ctx.profile, ctx.data)[0];
          if (first === undefined) return;
          filterTreeAppendChildAt(model(), group.bodyPath, newLeaf(first.entity));
          touch();
        },
      }),
      uiButton({
        label: t('filterTree.label.group'),
        role: 'ghost',
        size: 's',
        class: 'ft-add-group',
        onClick: () => {
          // Группу добавляют ради условия: сразу кладём внутрь слот пустого
          // условия (требование заказчика 2026-10-13).
          const first = filterTreeOperandCatalogue(ctx.profile, ctx.data)[0];
          const children = first === undefined ? [] : [newLeaf(first.entity)];
          filterTreeAppendChildAt(model(), group.bodyPath, {
            kind: 'group',
            op: 'and',
            children,
          });
          touch();
        },
      }),
    );
    body.append(actions);
    section.append(body);
    return section;
  };

  /** Строка-условие: [Что][Оператор][Значение][×] (+ строка диагностики снизу). */
  const renderRow = (leaf: FilterTreeLeaf, path: FilterTreePath, item?: HTMLElement): HTMLElement => {
    const row = div(FILTER_TREE_ROW_CLASS);
    row.dataset['path'] = filterTreePathKey(path);
    const rowIssue = applyIssue(row, path);

    const valueType = filterTreeOperatorValueType(leaf, ctx.data);
    const entries = filterTreeOperandCatalogue(ctx.profile, ctx.data);
    const activeEntryKey = entryKeyOf(leaf);
    const activeEntry = entries.find((entry) => entry.key === activeEntryKey);
    row.append(
      buildPickerButton({
        cls: 'ft-row__what',
        value: filterTreeOperandLabel(leaf, ctx.data),
        title: t('filterTree.title.chtoSelect'),
        ...(activeEntry?.icon !== undefined ? { icon: activeEntry.icon } : {}),
        onOpen: (anchor) => {
          openChoiceMenu(anchor, {
            title: t('filterTree.title.chto'),
            search: true,
            placeholder: t('filterTree.placeholder.searchProperties'),
            groups: groupEntries(entries),
            activeKey: activeEntryKey,
            onPick: (key) => {
              const entry = entries.find((item) => item.key === key);
              if (entry === undefined) return;
              const apply = (): void => {
                const previous = leaf.entity;
                // Копия, а не объект каталога: строка вправе менять `states`, не
                // задевая заготовки списка «Что».
                leaf.entity = { ...entry.entity };
                // Оба операнда наличия рёбер делят один набор состояний:
                // переключение «входящие ↔ исходящие» флаги НЕ сбрасывает
                // (требование 60db9614).
                if (
                  (previous.kind === 'incoming_links' || previous.kind === 'outgoing_links') &&
                  (leaf.entity.kind === 'incoming_links' || leaf.entity.kind === 'outgoing_links')
                ) {
                  leaf.entity.states = previous.states === undefined ? undefined : [...previous.states];
                }
                // Смена операнда сбрасывает значение: прежнее к новому операнду
                // не относится (то же правило, что у плоской панели).
                leaf.value = { kind: 'none' };
                const ops = filterProfileOperators(ctx.profile, entry.entity.kind, entry.valueType);
                if (ops.length > 0 && !ops.includes(leaf.operator)) {
                  leaf.operator = filterOperandDefaultOperator(entry.entity.kind, ops) ?? ops[0]!;
                }
                // Неявное значение предиката («Актуальность» «= да») — в модель,
                // иначе подпись «условие без значения» останется висеть (п.3).
                normalizeLeafValue(leaf);
                touch();
              };
              // Собранную под-выборку молча терять нельзя: сброс подтверждаем
              // (элемент f5005daa, ADR 4396ca00). Хост может подменить
              // подтверждение (`ctx.confirmSubqueryReset`) — тесты и экраны.
              if (leaf.value.kind === 'subquery') {
                (ctx.confirmSubqueryReset ?? ((run) => confirmFilterSubqueryReset(run)))(apply);
                return;
              }
              apply();
            },
          });
        },
      }),
    );

    // Оператор в редакторе НЕ показывается у операндов со «связанным» видом
    // значения (требование заказчика 2026-10-13): «Найти слова» (в AST остаётся
    // `matches`) и наличие коллекций/свойств («Есть вложения», «Есть дневниковые
    // записи», «Есть комментарий», «Есть свойства») — вид «(да)(нет)» либо чип-поле
    // сами перезаписывают оператор AST (`not_empty`/`is_empty`/`has`).
    if (!FILTER_TREE_OPERATOR_HIDDEN_KINDS.has(leaf.entity.kind)) {
      row.append(
        buildPickerButton({
          cls: 'ft-row__op',
          value: filterTreeOperatorLabel(leaf.operator),
          title: t('filterTree.title.operatorConditions'),
          onOpen: (anchor) => {
            const sections = filterTreeOperatorMenu(ctx.profile, leaf.entity.kind, valueType);
            openChoiceMenu(anchor, {
              title: t('filterTree.title.operator'),
              grid: true,
              groups: sections.map((section) => ({
                label: section.title,
                items: section.rows.flatMap((menuRow) =>
                  menuRow.cells.map((cell) => ({
                    key: cell.op,
                    label: cell.label,
                    side: cell.side,
                    title: cell.description,
                  })),
                ),
              })),
              activeKey: leaf.operator,
              onPick: (key, close) => {
                // «Между» у датового операнда раскрывается в подменю быстрых
                // периодов (элемент 69ac9ff8): матрица [текущий/прошлый/следующий] ×
                // [день/неделя/месяц/год] + «Задать вручную…». Выбор периода
                // создаёт обычное условие с ВИДИМЫМИ границами-токенами.
                const opened = filterTreeOperatorChoice(leaf, key, valueType, (menu) => {
                  close();
                  openChoiceMenu(anchor, {
                    title: menu.title,
                    groups: menu.groups,
                    activeKey: filterTreePeriodKeyOf(leaf) ?? undefined,
                    onPick: (periodKey) => {
                      filterTreeApplyPeriod(leaf, periodKey);
                      touch();
                    },
                  });
                });
                if (!opened) {
                  // Смена оператора тоже перепроверяет условие: неявное значение
                  // предиката фиксируем в модели (п.3), подпись снимается/ставится
                  // по факту.
                  normalizeLeafValue(leaf);
                  touch();
                }
              },
            });
          },
        }),
      );
    }

    const valueBox = div('ft-row__value');
    const api: FilterTreeValueSlotApi = {
      setValue: (value) => {
        leaf.value = value;
        // Правка значения не пересобирает дерево (ошибка 7d36f439): поле ввода
        // сохраняет фокус и каретку между нажатиями.
        applyValueEdit(path);
      },
      // Правка значения, меняющая ВИД ячейки/оператор: строка пересобирается.
      setStructuralValue: (value) => {
        leaf.value = value;
        touch();
      },
      // Адрес слота — редактор (`editorSerial`) + путь строки: стабилен между
      // перерисовками дерева, поэтому виджет значения может дать его владельцу
      // как ключ перепривязки всплывающей панели (п. C2/C3 ошибки 50d9bf4e).
      slotKey: `${editorSerial}-${filterTreePathKey(path)}`,
    };
    valueBox.append(
      ctx.renderValue !== undefined
        ? ctx.renderValue(leaf, api)
        : buildValuePlaceholder(leaf),
    );
    // У операндов с единственным структурным режимом обхода «в иерархии» (типы
    // мысли/связи — п.3 ошибки f4e99090) переключатель режимов в ячейке не
    // рисуется и режим в модели не выставляется. «Мысль» и «Цели записи» режим
    // выбирают (задача 98d81a46, ADR 421dc47d п.13) — их каркас не трогает.
    // Ячейку собирает `lib/filter-value.ts` правилом `filterHierarchyModeApplicable`;
    // здесь — страховка от сохранённого режима у листа без режимов.
    if (isStructuralOnlyHierarchyOperand(leaf)) {
      delete leaf.mode;
      valueBox.querySelector(`.${FILTER_VALUE_MODE_HOOK}`)?.remove();
    }
    row.append(valueBox);

    // Состояния РЕБРА — второй полосой под условием (требование 60db9614):
    // флаги относятся только к ребру, не к мысли на другом конце.
    if (leaf.entity.kind === 'incoming_links' || leaf.entity.kind === 'outgoing_links') {
      row.append(renderEdgeStatesRow(leaf));
    }

    // Приёмник перетаскиваемого значения на ВСЕЙ строке условия (этап 3 задачи
    // 31b228f0): ближайший зарегистрированный предок побеждает приёмник панели
    // «Структур», поэтому бросок в «Что»/оператор строки тоже не добавляет
    // корень отбора. Совместимость и запись — виджета значения (`acceptDrop`),
    // каркас лишь передаёт payload.
    if (item !== undefined && api.acceptDrop !== undefined) {
      const acceptDrop = api.acceptDrop;
      registerThoughtDropField(item, {
        kind: 'filter',
        accept: (id: string): boolean => acceptDrop({ kind: 'thought', id }),
        acceptPayload: acceptDrop,
      });
    }

    // Обязательное условие места (например, «Период записи» панели «Дневника»)
    // удалить нельзя — крестик не рисуется (ошибка 609deba0 п.2).
    if (ctx.isLeafLocked?.(leaf) !== true) {
      row.append(
        iconButton({
          icon: svgIcon('x'),
          title: t('filterTree.title.deleteCondition'),
          role: 'ghost',
          size: 's',
          class: 'ft-row__remove',
          onClick: () => {
            if (filterTreeRemoveAt(model(), path)) touch();
          },
        }),
      );
    }
    if (rowIssue !== null) {
      row.tabIndex = -1;
      row.append(
        buildIssueLine(rowIssue, () => {
          row.scrollIntoView();
          row.focus();
        }),
      );
    }
    return row;
  };

  /** `destroy` идемпотентен: повторный вызов ничего не делает. */
  let destroyed = false;
  const destroy = (): void => {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('focusin', onFocusIn as EventListener);
    root.removeEventListener('focusout', onFocusOut as EventListener);
    releaseKeyContext?.();
    releaseKeyContext = null;
    filterTreeKeyRouters.delete(root);
    // Снимает и собственный контекст `ui-drag-tree-N` (реестр `lib/keymap`).
    dragTree.destroy();
    // Roving-каретка: снять контекст клавиатуры списка и шов F2.
    rowList?.destroy();
    rowList = null;
    undefineKeyContext(keyContextId);
  };

  render();
  return {
    root,
    rerender: render,
    refreshDiagnostics,
    focusIssue: (path: string): void => fixers.get(path)?.(),
    destroy,
  };
}

/** Ключ строки «Что», соответствующей листу (для подсветки текущего операнда). */
function entryKeyOf(leaf: FilterTreeLeaf): string {
  const entity = leaf.entity;
  if (entity.kind === 'property') {
    const ref = entity.property_id ?? entity.property ?? '';
    return `property:${ref}`;
  }
  return entity.kind;
}

/** Разложить строки «Что» по разделам списка (контекстные — первыми, без заголовка). */
function groupEntries(
  entries: readonly FilterTreeOperandEntry[],
): Array<{ label: string; items: Array<FilterTreeChoiceItem>; columns?: number }> {
  const order: FilterTreeOperandEntry['group'][] = ['context', 'operands', 'properties'];
  const out: Array<{ label: string; items: FilterTreeChoiceItem[]; columns?: number }> = [];
  for (const group of order) {
    const items = entries
      .filter((entry) => entry.group === group)
      .map((entry) => ({
        key: entry.key,
        label: truncateOperandLabel(entry.detail === undefined ? entry.label : `${entry.label} — ${entry.detail}`),
        ...(entry.icon !== undefined ? { icon: entry.icon } : {}),
      }));
    if (items.length > 0) out.push({ label: FILTER_TREE_OPERAND_GROUPS[group], items, columns: 2 });
  }
  return out;
}

/** Предел длины пункта списка операндов: длиннее — обрезается многоточием. */
export const FILTER_TREE_OPERAND_LABEL_MAX = 60;

/** Обрезка длинной подписи пункта списка (требование заказчика 2026-10-13). */
export function truncateOperandLabel(label: string, max = FILTER_TREE_OPERAND_LABEL_MAX): string {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/** Кнопка-ячейка «Что»/«Оператор»: значок (необязательно) + значение + список. */
function buildPickerButton(opts: {
  cls: string;
  value: string;
  title: string;
  icon?: IconName;
  onOpen: (anchor: HTMLElement) => void;
}): HTMLElement {
  const button = uiButton({
    ...(opts.icon !== undefined ? { prefix: operandIconNode(opts.icon) } : {}),
    label: opts.value,
    role: 'secondary',
    size: 's',
    title: opts.title,
    class: `ft-picker ${opts.cls}`,
  });
  button.append(span('▾', 'ft-picker__caret'));
  button.addEventListener('click', () => opts.onOpen(button));
  return button;
}

/** Значок строки списка (svg-иконка малого размера, класс роли списка). */
function operandIconNode(name: IconName): SVGSVGElement {
  const icon = svgIcon(name, 14);
  icon.classList.add('ft-picker__icon');
  return icon;
}

/** Заглушка значения: виджет значения — следующая задача (`lib/filter-value.ts`). */
function buildValuePlaceholder(leaf: FilterTreeLeaf): HTMLElement {
  const box = div('ft-value');
  box.dataset['kind'] = leaf.value.kind;
  const needsValue = leaf.operator !== 'is_empty' && leaf.operator !== 'not_empty';
  // Значение не требуется («заполнено»/«не заполнено»): поле правого операнда
  // НЕ рисуется (требование заказчика 2026-10-14, п.9).
  if (!needsValue) return box;
  box.append(
    span(
      leaf.value.kind === 'none' ? t('filterTree.zadayteValue') : filterTreeValueKindLabel(leaf.value),
      'ft-value__text',
    ),
  );
  setTooltip(box, t('filterTree.vidzhetValuesSleduyuschayaZadachaEditor'));
  return box;
}

/** Элемент списка выпадающей панели. */
export interface FilterTreeChoiceItem {
  key: string;
  label: string;
  side?: 'yes' | 'no';
  /** Значок строки (иконка свойства либо смысловая иконка операнда). */
  icon?: IconName;
  /** Тултип строки (краткое описание назначения оператора — п.7в). */
  title?: string;
}

/** Раздел выпадающего списка. */
export interface FilterTreeChoiceGroup {
  label: string;
  items: FilterTreeChoiceItem[];
  /**
   * Число колонок раздела: задано — раздел раскладывается матрицей по N кнопок
   * в ряд (матрица быстрых периодов 4×3 у подменю «между», элемент 69ac9ff8).
   */
  columns?: number;
}

/** Опции выпадающего списка выбора (общее для «Что» и «Оператор»). */
export interface FilterTreeChoiceOptions {
  title: string;
  groups: readonly FilterTreeChoiceGroup[];
  /** Поле поиска над списком (список «Что», требование fc65b647). */
  search?: boolean;
  placeholder?: string;
  /** Двухколоночная сетка «утверждение | отрицание» (список операторов). */
  grid?: boolean;
  activeKey?: string;
  /** Выбор строки; `close` закрывает панель списка. */
  onPick: (key: string, close: () => void) => void;
}

export const FILTER_TREE_CHOICE_CLASS = 'ft-choice';

/**
 * Тело выпадающего списка — чистая сборка (без панели): поиск, разделы, строки.
 * Вынесено отдельно, чтобы список проверялся DOM-пробой без открытия поповера.
 */
export function buildChoiceMenuBody(
  opts: Omit<FilterTreeChoiceOptions, 'onPick'> & { onPick: (key: string) => void },
): {
  root: HTMLElement;
  setQuery: (query: string) => void;
  /** Перевести курсор в поле живого поиска (зовётся ПОСЛЕ монтирования панели). */
  focusSearch: () => void;
} {
  const root = div(FILTER_TREE_CHOICE_CLASS);
  if (opts.grid === true) root.classList.add(`${FILTER_TREE_CHOICE_CLASS}--grid`);
  let query = '';

  const list = div('ft-choice__list');
  /** Выделенная клавиатурой строка (индекс среди отрисованных кнопок). */
  let cursor = -1;
  /** Кнопки текущей отрисовки — порядок совпадает с видимым списком. */
  let renderedButtons: HTMLElement[] = [];
  /**
   * Раскладка строк для клавиатурной навигации многоколоночного списка
   * (требование заказчика 2026-10-14, п.4): раздел, номер строки в разделе и
   * число колонок раздела. Параллельно `renderedButtons`.
   */
  let layout: Array<{ g: number; i: number; cols: number }> = [];
  /** Число строк и колонок каждого РАЗДЕЛА (индекс — среди видимых разделов). */
  let groupSizes: number[] = [];
  let groupCols: number[] = [];
  /** Смещение раздела в плоском списке кнопок. */
  let groupStart: number[] = [];
  /** Строк на страницу при PgUp/PgDn, если раскладка недоступна (юнит-тесты). */
  const PAGE_ROWS_FALLBACK = 10;

  const setCursor = (index: number): void => {
    const buttons = renderedButtons;
    if (buttons.length === 0) {
      cursor = -1;
      return;
    }
    cursor = Math.max(0, Math.min(buttons.length - 1, index));
    buttons.forEach((button, i) => button.classList.toggle('ft-choice__item--cursor', i === cursor));
    buttons[cursor]?.scrollIntoView?.({ block: 'nearest' });
  };

  /** Плоский индекс кнопки по (раздел, номер в разделе). */
  const flatOf = (group: number, index: number): number => groupStart[group]! + index;

  /**
   * Вертикальный шаг навигации (↓/↑): строка меняется, КОЛОНКА — та же (не
   * перескакивать в другой столбец — п.4). За границей раздела — первый/последний
   * ряд соседнего раздела той же колонки. `from` — плоский индекс, `dir` — 1/–1.
   */
  const vertical = (from: number, dir: 1 | -1): number => {
    const pos = layout[from];
    if (pos === undefined) return from;
    const { g, cols } = pos;
    const row = Math.floor(pos.i / cols);
    const col = pos.i % cols;
    if (dir === 1) {
      const next = (row + 1) * cols + col;
      if (next < groupSizes[g]!) return flatOf(g, next);
      for (let gg = g + 1; gg < groupSizes.length; gg += 1) {
        const size = groupSizes[gg]!;
        if (size === 0) continue;
        return flatOf(gg, Math.min(col, groupCols[gg]! - 1));
      }
      return from;
    }
    if (row > 0) {
      const prev = (row - 1) * cols + col;
      if (prev >= 0 && prev < groupSizes[g]!) return flatOf(g, prev);
    }
    for (let gg = g - 1; gg >= 0; gg -= 1) {
      const size = groupSizes[gg]!;
      if (size === 0) continue;
      const gc = groupCols[gg]!;
      const col2 = Math.min(col, gc - 1);
      const lastRow = Math.floor((size - 1) / gc);
      return flatOf(gg, Math.min(lastRow * gc + col2, size - 1));
    }
    return from;
  };

  /** Текущая позиция курсора либо стартовый индекс направления (курсора нет). */
  const origin = (fallbackLast: boolean): number =>
    cursor >= 0 ? cursor : fallbackLast ? renderedButtons.length - 1 : 0;

  /** Строк на страницу: из видимой высоты списка, иначе запасное значение. */
  const pageRows = (): number => {
    const listHeight = Number(list.clientHeight ?? 0);
    const rowHeight = Number(renderedButtons[0]?.getBoundingClientRect?.().height ?? 0);
    if (listHeight > 0 && rowHeight > 0) return Math.max(1, Math.floor(listHeight / rowHeight));
    return PAGE_ROWS_FALLBACK;
  };

  const paint = (): void => {
    clear(list);
    cursor = -1;
    renderedButtons = [];
    layout = [];
    groupSizes = [];
    groupCols = [];
    groupStart = [];
    const needle = query.trim().toLowerCase();
    let rendered = 0;
    for (const group of opts.groups) {
      const items =
        needle === ''
          ? group.items
          : group.items.filter((item) => item.label.toLowerCase().includes(needle));
      if (items.length === 0) continue;
      // Первый раздел без подписи идёт без заголовка (заголовок «В этом месте» убран).
      if (group.label !== '') list.append(el('div', 'ft-choice__group', group.label));
      const rows = div('ft-choice__rows');
      const columns = group.columns ?? (opts.grid === true ? 2 : 1);
      if (group.columns !== undefined) {
        // Раздел-матрица (быстрые периоды «между», элемент 69ac9ff8): число
        // колонок — параметр раздела, раскладка задаётся в разметке. Ширина не
        // меньше 320px, чтобы колонки не сжимались в переносы строк.
        rows.dataset['columns'] = String(group.columns);
        rows.style.setProperty('display', 'grid');
        rows.style.setProperty('grid-template-columns', `repeat(${group.columns}, minmax(0, 1fr))`);
        rows.style.setProperty('gap', 'var(--space-1)');
        rows.style.setProperty('min-width', '320px');
      }
      const g = groupSizes.length;
      groupStart[g] = renderedButtons.length;
      groupSizes[g] = items.length;
      groupCols[g] = columns;
      for (const [index, item] of items.entries()) {
        const button = uiButton({
          ...(item.icon !== undefined ? { prefix: operandIconNode(item.icon) } : {}),
          ...(item.title !== undefined ? { title: item.title } : {}),
          label: item.label,
          role: item.key === opts.activeKey ? 'secondary' : 'ghost',
          size: 's',
          class: `ft-choice__item${item.side === 'no' ? ' ft-choice__item--no' : ''}`,
          onClick: () => opts.onPick(item.key),
        });
        button.dataset['key'] = item.key;
        if (item.side !== undefined) button.dataset['side'] = item.side;
        rows.append(button);
        renderedButtons.push(button);
        layout.push({ g, i: index, cols: columns });
        rendered += 1;
      }
      list.append(rows);
    }
    if (rendered === 0) list.append(el('div', 'ft-choice__empty', t('filterTree.nichegoNotFound')));
  };

  // Живой поиск: поле закреплено СВЕРХУ (sticky, CSS) и не прокручивается со
  // списком, есть крестик быстрой очистки и автофокус при открытии (требование
  // заказчика 2026-10-13); навигация ←/→ ↑/↓ и Enter — по списку.
  let searchInput: HTMLInputElement | null = null;
  if (opts.search === true) {
    const field = fieldInput({
      type: 'search',
      placeholder: opts.placeholder ?? t('actions.search'),
      ariaLabel: t('filterTree.ariaLabel.searchList'),
      extraClass: 'ft-choice__search',
      onInput: (value) => {
        query = value;
        paint();
      },
    });
    searchInput = field;
    const clearSearch = (): void => {
      query = '';
      field.value = '';
      paint();
      field.focus();
    };
    const wrap = div('ft-choice__search-wrap');
    wrap.append(wrapClearable(field, clearSearch));
    root.append(wrap);
  }

  // Клавиатура списка (п.4): ↑/↓ — по вертикали ВНУТРИ столбца (колонка не
  // меняется), ←/→ — к соседу слева/справа В СВОЁМ ряду (стандарт b6b2821d,
  // решение пользователя 2026-10-25: у крайней колонки соседа нет — событие
  // не гасим и курсор не перескакивает на соседнюю строку), Home/End —
  // начало/конец, PgUp/PgDn — выделение на страницу (а не прокрутка без
  // выделения), Enter — выбор.
  const onKeydown = (event: KeyboardEvent): void => {
    const key = event.key;
    const count = renderedButtons.length;
    if (count === 0) return;
    // Пока в живом поиске набран текст, ←/→/Home/End/PgUp/PgDn остаются полю
    // (каретка, прокрутка) — навигация списка включается, как только курсор
    // списка активирован (↓/↑) либо поиск пуст; ↑/↓ — всегда по списку.
    const typing = searchInput !== null && searchInput.value !== '';
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight';
    const edge = key === 'Home' || key === 'End' || key === 'PageUp' || key === 'PageDown';
    if ((horizontal || edge) && typing && cursor < 0) return;
    if (key === 'ArrowDown') {
      event.preventDefault?.();
      // Первое ↓ при отсутствии выделения выбирает первый пункт, дальше — вниз.
      setCursor(cursor < 0 ? origin(false) : vertical(cursor, 1));
      return;
    }
    if (key === 'ArrowUp') {
      event.preventDefault?.();
      setCursor(cursor < 0 ? origin(true) : vertical(cursor, -1));
      return;
    }
    if (horizontal) {
      // Соседа нет (нет курсора, край ряда, одноколоночный раздел) — событие
      // остаётся необработанным: каретка/скролл владельца не ломаются.
      if (cursor < 0) return;
      const pos = layout[cursor];
      if (pos === undefined) return;
      const rowStart = Math.floor(pos.i / pos.cols) * pos.cols;
      const next = key === 'ArrowRight' ? pos.i + 1 : pos.i - 1;
      if (next < rowStart || next >= rowStart + pos.cols || next >= groupSizes[pos.g]!) return;
      event.preventDefault?.();
      setCursor(flatOf(pos.g, next));
      return;
    }
    if (key === 'Home') {
      event.preventDefault?.();
      setCursor(0);
      return;
    }
    if (key === 'End') {
      event.preventDefault?.();
      setCursor(count - 1);
      return;
    }
    if (key === 'PageDown') {
      event.preventDefault?.();
      let index = cursor < 0 ? origin(false) : cursor;
      for (let step = 0; step < pageRows(); step += 1) index = vertical(index, 1);
      setCursor(index);
      return;
    }
    if (key === 'PageUp') {
      event.preventDefault?.();
      let index = cursor < 0 ? origin(true) : cursor;
      for (let step = 0; step < pageRows(); step += 1) index = vertical(index, -1);
      setCursor(index);
      return;
    }
    if (key === 'Enter' && !event.shiftKey && !event.altKey && !event.metaKey) {
      const index = cursor >= 0 ? cursor : 0;
      const target = renderedButtons[index];
      if (target !== undefined) {
        event.preventDefault?.();
        target.click?.();
      }
    }
  };
  root.addEventListener('keydown', onKeydown as EventListener);

  paint();
  root.append(list);
  return {
    root,
    setQuery: (value) => {
      query = value;
      paint();
    },
    // Автофокус поля поиска делается вызывающим ПОСЛЕ монтирования панели:
    // focus() на ещё не подключённом узле не срабатывает (блокер п.14).
    focusSearch: () => searchInput?.focus?.(),
  };
}

/**
 * Открыть выпадающий список у якоря. Панель — общий фасад `lib/ui/popover`;
 * содержимое — {@link buildChoiceMenuBody}. Выбор строки закрывает панель.
 * Экспортируется: тем же списком набирает ключ сортировки секция сортировки
 * (`lib/filter-sort.ts`) — второй реализации выпадающего списка нет.
 */
export function openChoiceMenu(anchor: HTMLElement, opts: FilterTreeChoiceOptions): void {
  let popover: PopoverHandle | null = null;
  /** Снятие панели с контейнеров фокус-ловушки верхнего диалога. */
  let releaseDialogFocus: (() => void) | null = null;
  const built = buildChoiceMenuBody({
    ...opts,
    onPick: (key) => {
      popover?.close();
      // Фокус — на якорь ДО выбора (ошибка a08eea45): `onPick` перерисовывает
      // строку/дерево, а перерисовка сохраняет каретку внутри себя
      // (`captureFocusWithin`) — так фокус остаётся на кнопке-ячейке новой
      // строки, и Tab продолжает обход контролов диалога, а не уходит на строку.
      anchor.focus();
      opts.onPick(key, () => popover?.close());
    },
  });
  popover = openPopover({
    anchor: { element: anchor },
    content: { title: opts.title, body: built.root, maxHeightPx: 360 },
    extraClass: 'ft-choice-popover',
    // Панель закрыта (выбор, Esc, клик вне, закрытие диалога) — снимаем hold;
    // без диалога снятие — no-op.
    onClose: () => {
      releaseDialogFocus?.();
      releaseDialogFocus = null;
    },
  });
  popover.element.dataset['ft'] = opts.title;
  // Панель в `document.body` вне `.dialog-box`. В модальном хосте фокус-ловушка
  // верхнего диалога возвращала фокус из поля поиска на кнопку-якорь — набрать
  // текст было нельзя (ошибка a08eea45). В панельных хостах диалога нет, hold —
  // no-op. Берём ДО автофокуса: фокус поля поиска должен попасть в ловушку.
  releaseDialogFocus = holdTopDialogFocusContainer(popover.element);
  // Автофокус поля живого поиска — ПОСЛЕ монтирования панели (блокер п.14):
  // на не подключённом к DOM узле focus() игнорируется браузером.
  built.focusSearch();
}
