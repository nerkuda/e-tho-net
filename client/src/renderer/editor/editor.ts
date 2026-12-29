/**
 * Editor shell (H8–H12, 08-ui-spec.md §6): header + tabs (L7).
 *
 * H8 ships the shell and the header:
 *  - position switcher (left/right/top/bottom/hidden → L4 `editor_position`);
 *  - thought header (3 строки, задача 8ab775d9): иконка/заголовок, синонимы,
 *    тип ▾ + «актуально» + подменю «Действия» + «Оформление (цвета и стили)»
 *    (палитра); все правки сохраняются через `thoughts.update` с `If-Match`;
 *  - link header (when a link is picked): type + active via `links.update`.
 *
 * L7 turns the group stack below the header into tabs (08-ui-spec.md §6.3).
 * The set depends on the edited entity (0.8.1, задача 95775cfd): у мысли —
 * «Комментарий», «Свойства», «Вложения (N)», «Упоминания», «Дневник (N)»,
 * «Граф», «Метаданные»; у связи — «Комментарий», «Мысли», «Метаданные». A tab's
 * content is built lazily on first activation and
 * cached for the lifetime of one editor render (a signature change rebuilds
 * everything). The active tab survives focus changes (persisted to L4
 * `UI_STATE_KEY.EDITOR_ACTIVE_TAB`). Modules register tab content builders
 * (`registerTabContent`), tab badge counters (`registerTabCount`) and
 * «Комментарий» sections (`registerMainSection` — без обёртки-группы: секция
 * выводится на всю высоту вкладки).
 *
 * Если все табы не помещаются по ширине — справа появляется кнопка `▾N`,
 * открывающая выпадающий список со скрытыми табами (повторное использование
 * overflow-логики из `screens/tabs/tab-overflow.ts`).
 *
 * **Инкрементальная смена сущности (задача 90b2256e).** Скелет панели —
 * заголовок панели, кнопка положения, полоса вкладок с кнопками, хост вкладок и
 * overflow-механика — строится один раз (`renderFull`) и переиспользуется при
 * переходе на другую сущность того же вида (`renderRetarget`): шапка той же
 * формы обновляет ЗНАЧЕНИЯ полей на месте (`headerRetarget`), а содержимое уже
 * построенных вкладок перечитывается под нового владельца без сброса кэша
 * (вкладки с хуком `registerTabRetarget` — на месте, например «Свойства» через
 * keyed-сверку; остальные — внутри того же узла вкладки). Полная пересборка
 * остаётся для смены вида сущности (мысль ↔ связь), типа, дока, слоя и первой
 * отрисовки после маунта.
 *
 * **Прокрутка при смене сущности не сохраняется** — сознательное решение: у
 * другой сущности другой контент, заякорить прокрутку не на что, а визуального
 * мигания каркаса теперь нет, поэтому сброс `scrollTop` к началу не «дёргает»
 * панель. Прокрутка ВНУТРИ одной сущности (правка шапки/версии) сохраняется —
 * этот путь (`patchHeader`) не трогает вкладки вовсе.
 */

import {
  EtnError,
  UI_STATE_KEY,
  dateChangeStamps,
  type AnyRealtimeEvent,
  type Link,
  type LinkUpdateInput,
  type Thought,
  type ThoughtUpdateInput,
} from '@etn/shared';

import { refreshFocus, requireNetworkId, scheduleRefresh } from '../app.js';
import { invalidateRef } from '../canvas/canvas.js';
// Канон значка и стиля мысли живёт в общей фабрике облачка: иконка-кнопка
// заголовка редактора рисуется им же, а сид диалога настроек читает
// разрешённый стиль через resolveCloudStyle (редактор полей, не представление).
import { applyThoughtIcon, resolveCloudStyle } from '../lib/thought-cloud.js';
import { setLinkSettingsOpener } from '../canvas/context-menu.js';
import { setLinkEditorOpener } from '../canvas/links.js';
import { noteThoughtWillOpen } from '../history.js';
import { inNeighbourhood } from '../lib/focus-neighbourhood.js';
import { getEntity } from '../lib/live/entities.js';
import { reloadTypeCatalogues } from '../lib/type-catalogues.js';
import { invalidateHistoryBar } from '../screens/history-bar.js';
import { invalidateSelectionThought } from '../selection/selection.js';
import { scheduleStructuresRefresh } from '../screens/structures/structures.js';
import {
  canSave,
  clearDraft,
  clearDraftsFor,
  createDraftMirror,
  findDraft,
  offlineNotice,
  withDraftFieldWrite,
} from '../drafts.js';
import { clear, div, el, errText, setTooltip, span } from '../lib/dom.js';
import { buildEntityCombo, pickEntitiesModal } from '../lib/entity-picker.js';
import { etn } from '../lib/etn.js';
import { svgIcon } from '../lib/ui/icon.js';
import { menuAction, showMenuAt, type MenuItem } from '../lib/menu.js';
import { createReminderFlag, type ReminderFlagHandle } from './reminder-flag.js';
import { notice } from '../lib/notice.js';
import { logUiEvent } from '../lib/ui-log.js';
import { resolveLinkTypeVisual, typeChainOf } from '../lib/type-tree.js';
import {
  linkChangeAffectsGraph,
  linkPatchAffectsGraph,
  thoughtChangesAffectGraph,
} from './mini-graph-model.js';
// Набор ВЛОЖЕНИЙ показанной сущности (ошибки 05bd8809, abd25adb): изменения
// приходят кэш-путём слоя — роутер гасит ключ `attachments:@owner`, локальные
// производители зовут `invalidateQueries` того же ключа. Локальный канал
// `etn:attachments-changed` и индекс показанных вложений снесены (G4).
import {
  asRealtimeCause,
  commitEntity,
  commitEntityRemoval,
  invalidateQueries,
  onQueryInvalidated,
  onRoutedRealtimeEvent,
  queryKeys,
  signalThoughtSaved,
  signalThoughtUpdated,
  type LocalMutationSignal,
} from '../lib/live/index.js';
// Набор свойств показанной сущности зависит от определений свойств её типа
// (ошибка 74b94c26): realtime-события `property-definition.*` и локальные
// уведомления редактора типа/менеджера свойств обязаны перечитать вкладку
// «Свойства» — гейт по цепочке типов живёт в lib/type-definitions.ts.
import {
  definitionChangeAffectsShown,
  definitionChangeFacts,
  isDefinitionEventType,
  isTypeChangeEventType,
  markTypeDeleted,
  onPropertyRegistryChanged,
  onTypeChanged,
  onTypeDefinitionsChanged,
  typeChangeFacts,
  type DefinitionChangeFacts,
  type DefinitionOwner,
  type ShownTypeChain,
  type TypeChangeFacts,
} from '../lib/type-definitions.js';
import {
  applyFocusPatch,
  beginLinkRepoint,
  endLinkRepoint,
  patchFocusEdge,
  store,
} from '../state.js';
import {
  groupSection,
  getGroupHandle,
  rebindGroupBody,
  setCollapseChangeHandler,
  setGroupActions,
  type GroupSpec,
} from './group.js';
import { rowSplitter } from './splitter.js';
import { applyTabGroupClamp, setClampRoot } from './list-heights.js';
import { registerCommentSections } from './comments.js';
import { isCommentFieldFocused } from './comment-source.js';
import { registerEditorTasksSection } from './tasks-panel.js';
import { openAttachmentsAddDialog, registerAttachmentsTab } from './attachments.js';
import { registerPropertiesGroup } from './properties.js';
import { registerLinksTab } from './links-tab.js';
import { registerTabContainer } from '../lib/tab-containers.js';
import { registerGraphTab } from './graph-tab.js';
import { registerMetadataTab } from './metadata-tab.js';
import {
  buildOverflowButton,
  recomputeOverflow,
  type StripElements,
} from '../screens/tabs/tab-overflow.js';
import { showIconDialog, type IconPickOutcome, type IconPickResult } from './icon-dialog.js';
import {
  commitMarkdownField,
  editMarkdownField,
  focusMarkdownFieldAt,
  focusMarkdownFieldEditor,
  focusMarkdownFieldSelection,
  focusMarkdownFieldTaskLine,
  type MdSourceSelection,
} from './markdown-field.js';
import { commentFocusStep } from './comment-focus.js';
import { bindFieldActionKeys, bindFocusKeyContext } from './field-keys.js';
import { EDITOR_ACTION_SCOPE, registerEditorActions } from '../lib/action-registry.js';
import { isEditableTarget } from '../lib/keymap.js';
import { hasOpenDialog } from '../lib/dialog.js';
import { activateNavAt, navRovingAt, restoreNavRoving } from '../lib/ui/nav-activation.js';
import { openHoverPreviewFor } from '../lib/hover-preview.js';
import { ensureLink, throwOnFailures } from '../lib/link-ops.js';
import { SYNONYMS_ACTION_SCOPE, THOUGHT_TITLE_ACTION_SCOPE } from '../lib/action-registry.js';
import { showLinkStyleDialog, showThoughtStyleDialog } from './style-dialog.js';
import { showThoughtTypeEditor } from '../screens/type-manager.js';
import { openPropertyManagerEditor } from '../screens/property-manager.js';
import { applyCommentTemplateIfEmpty } from '../lib/comment-template.js';
import { iconButton, uiButton } from '../lib/ui/button.js';
import { fieldInput } from '../lib/ui/field.js';
import { checkboxRow } from '../lib/ui/choice-row.js';
import { fieldTextarea } from '../lib/ui/field.js';
import {
  acquireOrShowBlocked,
  foreignLockBlocksEdit,
  foreignLockHeld,
  lockHandleFromOutcome,
  releaseHeld,
  subscribeLockCache,
  type LockHandle,
} from '../lib/lock-guard.js';
import { disposePublicationCard, showPublicationTarget } from './publication-card.js';
import { createDebouncedWriter } from '../lib/debounced-writer.js';
import { t } from '../lib/i18n.js';

/** What the editor currently edits. */
export interface EditorContext {
  ownerType: 'thought' | 'link';
  ownerId: string;
  thought: Thought | null;
  link: Link | null;
}

/** Editor tab ids (08-ui-spec.md §6.3, задача 8ab775d9). */
export type EditorTabId =
  'main' | 'properties' | 'attachments' | 'links' | 'chrono' | 'graph' | 'metadata';

/**
 * Lifecycle of ONE cached editor pane. A pane is detached from the DOM while
 * another tab is active (the editor keeps only the active pane in
 * `paneHostEl`) — that is NOT disposal. The editor calls the registered
 * callbacks when the pane is really evicted: its cache entry is dropped
 * (`invalidatePanes`), it is rebuilt for another entity (`stalePanes`) or the
 * whole editor is remounted. Tabs register their store subscriptions here so
 * a hidden pane keeps listening and reloads its data after reconnect, while a
 * rebuilt pane drops the old subscriptions (defect de34b35b, verifier
 * blocker: inactive tabs stayed on the connection error).
 */
export interface TabPaneLifecycle {
  /** Registers a cleanup callback for this pane; safe to call after mount. */
  onDispose(callback: () => void): void;
  /**
   * Registers a «pane shown again» callback. Fired when a CACHED pane is
   * re-attached to the tab host after being detached — the user came back to
   * its tab. NOT fired on the first build (the builder reads its own data) and
   * not on a retarget of an already-shown pane (its content is updated in
   * place). Tabs that skip reads while hidden keep a dirty flag and refresh
   * here (ошибка 9667b75c: скрытая «Свойства» не перечитывала значение,
   * изменённое другим клиентом).
   */
  onShow(callback: () => void): void;
}

/** Builds the content of one tab for the current entity. */
export type TabContentBuilder = (ctx: EditorContext, lifecycle: TabPaneLifecycle) => HTMLElement;

/** Resolves a tab's `(N)` badge count for the current entity. */
export type TabCountLoader = (ctx: EditorContext) => Promise<number | undefined>;

/** Builds one collapsible group of the «Комментарий» tab (or null to skip). */
export type MainSectionBuilder = (
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
) => GroupSpec | null;

/** Static tab bar definition; badges come from registered count loaders. */
interface EditorTabDef {
  id: EditorTabId;
  title: string;
  counted: boolean;
}

/**
 * Tab set of the thought editor — the full set, порядок фиксирован
 * (08-ui-spec.md §6.3). Не менять порядок: на него опираются тесты вёрстки.
 * Подписи — геттеры: текст берётся в момент рендера (ошибка ebed42d3).
 */
const TABS_THOUGHT: EditorTabDef[] = [
  {
    id: 'main',
    get title() {
      return t('editor.title.main');
    },
    counted: false,
  },
  {
    id: 'properties',
    get title() {
      return t('editor.title.properties');
    },
    counted: false,
  },
  {
    id: 'attachments',
    get title() {
      return t('editor.title.attachments');
    },
    counted: true,
  },
  {
    id: 'links',
    get title() {
      return t('editor.title.mentions');
    },
    counted: false,
  },
  {
    id: 'chrono',
    get title() {
      return t('editor.title.dnevnik');
    },
    counted: true,
  },
  {
    id: 'graph',
    get title() {
      return t('editor.title.graph');
    },
    counted: false,
  },
  {
    id: 'metadata',
    get title() {
      return t('editor.title.metadata');
    },
    counted: false,
  },
];

/**
 * Tab set of the link editor (задача 95775cfd, 08-ui-spec.md §6.3): у одиночного
 * ребра нет собственных свойств, вложений, хроники и локального графа, а два
 * его конца живут на вкладке «Мысли» (id `links` — тот же, что у «Упоминаний»
 * мысли, чтобы предпочтение активной вкладки не сбрасывалось).
 */
const TABS_LINK: EditorTabDef[] = [
  {
    id: 'main',
    get title() {
      return t('editor.title.main');
    },
    counted: false,
  },
  {
    id: 'links',
    get title() {
      return t('editor.title.thought');
    },
    counted: false,
  },
  {
    id: 'metadata',
    get title() {
      return t('editor.title.metadata');
    },
    counted: false,
  },
];

/**
 * Набор вкладок зависит от редактируемой сущности (0.8.1, задача 95775cfd):
 * у связи — только её три вкладки, у мысли — полный набор.
 */
function tabsFor(ctx: EditorContext): EditorTabDef[] {
  return ctx.ownerType === 'link' ? TABS_LINK : TABS_THOUGHT;
}

/** Id, входящие в любой из наборов вкладок (валидация предпочтения из L4). */
function isKnownTabId(id: string): id is EditorTabId {
  return TABS_THOUGHT.some((t) => t.id === id) || TABS_LINK.some((t) => t.id === id);
}

/**
 * Нижняя граница ширины кнопки вкладки редактора, px.
 *
 * Ширины вкладок адаптивные — по длине заголовка (со счётчиком «(N)»), поэтому
 * константа задаёт только пол: короткие заголовки («Граф») не выглядят
 * огрызками, а длинные («Комментарий») получают столько, сколько нужно.
 * Не поместившиеся вкладки уходят в `[▾N]` вместо сжатия — при фиксированной
 * ширине 110/80 (как было до этого) «Комментарий» в сжатой кнопке не
 * помещался и вылезал за её пределы.
 */
const EDITOR_TAB_MIN_W_PX = 80;

const tabContentBuilders = new Map<EditorTabId, TabContentBuilder>();
const tabCountLoaders = new Map<EditorTabId, TabCountLoader>();
const mainSectionBuilders: MainSectionBuilder[] = [];

/** The active tab — module-level so it survives focus/entity changes (L7).
 *  Initial value is loaded from the persisted L4 `EDITOR_ACTIVE_TAB` slot
 *  (задача 8ab775d9), so reopening the editor restores the same tab the
 *  user was on. The module-level shadow stays in sync with `persistActiveTab`. */
let activeTab: EditorTabId = 'main';
/** What is actually shown right now. Differs from `activeTab` when the saved
 *  preference is absent from the current entity's set (e.g. «Хроника» on a
 *  link → «Комментарий» is displayed while the preference stays untouched). */
let shownTab: EditorTabId = 'main';
let activeTabLoaded = false;

/** Loads the persisted active tab id once. Safe to call repeatedly. */
async function loadActiveTab(): Promise<void> {
  if (activeTabLoaded) return;
  activeTabLoaded = true;
  const networkId = store.state.networkId;
  if (networkId === null) return;
  try {
    const raw = await etn.ui.getState(networkId, UI_STATE_KEY.EDITOR_ACTIVE_TAB);
    // Принимаем id, входящие в любой из наборов: предпочтение одно на весь
    // редактор, и «Хроника» мысли не должна сбрасываться, пока открыта связь.
    if (typeof raw === 'string' && isKnownTabId(raw)) {
      activeTab = raw;
    }
  } catch {
    // Ошибка чтения (нет сети, нет значения) — оставляем дефолт 'main'.
  }
}

// Сеть и payload захватываются в момент планирования (ошибка b48d4737, класс
// ceb98de2): уход Ctrl+Tab в другую вкладку сети иначе записывает вкладку в
// чужую сеть, а в своей теряет.
const persistActiveTabWriter = createDebouncedWriter((networkId, payload) => {
  void etn.ui.setState(networkId, UI_STATE_KEY.EDITOR_ACTIVE_TAB, payload).catch(() => undefined);
}, 200);

/** Persists the active tab id to the local DB (debounced). */
function persistActiveTab(): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  persistActiveTabWriter.schedule(networkId, activeTab);
}

/** Registers a tab content builder (L7). */
export function registerTabContent(id: EditorTabId, builder: TabContentBuilder): void {
  tabContentBuilders.set(id, builder);
}

/** Registers a tab badge counter (L7). */
export function registerTabCount(id: EditorTabId, loader: TabCountLoader): void {
  tabCountLoaders.set(id, loader);
}

/** Registers a collapsible section of the «Комментарий» tab (L7). */
export function registerMainSection(builder: MainSectionBuilder): void {
  mainSectionBuilders.push(builder);
} /** Opens a link in the editor without changing the focus (H6/H11). */
export function openLinkInEditor(link: Link): void {
  logUiEvent('ui.editor.opened', { id: link.id, kind: 'link' });
  store.update({ editorTarget: { kind: 'link', id: link.id, link } });
}

/**
 * Opens a thought in the editor without changing the canvas focus (§2.2.4 —
 * a single cloud click / Enter). The editor target switches at once (so the
 * canvas halo and the visit history follow the click immediately); the full
 * entity rides along as soon as it loads. While it is in flight `render()`
 * HOLDS the previously shown entity instead of dropping to a loading
 * placeholder — the same visual result the structures/chronicle views get by
 * fetching the entity themselves before switching (error 253505a6). The
 * focused thought itself needs no target (editorTarget=null → follow focus).
 *
 * Bug fix (editor shaking on a repeat click of the same thought): this used
 * to unconditionally overwrite `editorTarget` — even when the click landed on
 * the thought already shown in the editor. Re-assigning `{ kind: 'thought',
 * id }` drops the already-loaded `thought` payload, so `render()`'s signature
 * (which reads `ctx.thought?.version`) changes and forces a full DOM rebuild
 * with stale/fallback content; the redundant `etn.thoughts.get` refetch then
 * resolves and forces a second rebuild once the entity comes back — two
 * visible re-renders back to back for a click that changed nothing. A repeat
 * click on the thought already targeted (loaded or still in flight) is now a
 * no-op: same for re-clicking the focused thought while the editor already
 * follows the focus.
 *
 * Опции открытия (задача 3054fe86, ошибка c0e28ac8) применяются и к мысли,
 * которая уже показана: команда «Добавить вложение» переводит на «Вложения» и
 * открывает диалог даже у уже открытой мысли (прежний no-op не оставляет её
 * без видимого результата).
 */
export function openThoughtInEditor(id: string, options: ThoughtEditorOpenOptions = {}): void {
  openThoughtTarget(id, { force: false }, options);
}

/**
 * Отложенный выбор записи «Дневника» программного входа «открыть привязку с
 * записью» (0.15.4, тех.проект 43329662, требование ce121e09, задача 666d1d00).
 */
export interface PendingRecord {
  /** id записи, которую надо выбрать в таблице «Дневника». */
  commentId: string;
  /**
   * ОТКРЫВАЕМАЯ мысль (цель навигации), а не обязательно владелец записи:
   * pending действует только на «Дневник» этой мысли.
   */
  thoughtId: string;
}

/**
 * Отложенный выбор записи — МУТАБЕЛЬНОЕ состояние каркаса (не поле
 * `EditorContext`: тот пересобирается `currentEditorContext()` на каждый render,
 * и поле жило бы один render). Живёт до применения вкладкой «Дневник» либо до
 * сброса каркасом (смена владельца, teardown, маунт).
 *
 * Читает его вкладка ЖИВЫМ аксессором {@link takePendingRecord}, а не снимком
 * из контекста: снимок на момент сборки панели навязал бы выбор повторно при
 * следующей перезагрузке списка (нарушение правил авто-выбора, задача 41ed99ab).
 */
let pendingRecord: PendingRecord | null = null;

/**
 * Забирает отложенный выбор записи для указанной мысли: чтение и сброс ОДНИМ
 * вызовом (задача 666d1d00). Pending чужой мысли не отдаётся и не сбрасывается —
 * его снимет смена владельца каркаса ({@link resetPendingRecord}).
 */
export function takePendingRecord(thoughtId: string): PendingRecord | null {
  if (pendingRecord === null || pendingRecord.thoughtId !== thoughtId) return null;
  const pending = pendingRecord;
  pendingRecord = null;
  return pending;
}

/**
 * Сбрасывает отложенный выбор записи. `keepOwnerId` — владелец, переход
 * которого выбор НЕ отменяет: доставка payload той же мысли
 * (loading→loaded, `renderRetarget`) пересобирает панель, и выбор должен
 * примениться уже в сборке из загруженного контекста.
 */
function resetPendingRecord(keepOwnerId: string | null = null): void {
  if (pendingRecord !== null && keepOwnerId !== null && pendingRecord.thoughtId === keepOwnerId) {
    return;
  }
  pendingRecord = null;
}

/**
 * Сбрасывает отложенный выбор записи, если он принадлежит указанной мысли.
 * Нужен НЕУДАЧНОМУ открытию (замечание приёмки П2, задача 666d1d00): вход не
 * состоялся — «нависший» pending применился бы при следующем штатном заходе в
 * «Дневник» этой мысли. Pending другой мысли не трогаем: его ведёт свой вход.
 */
function dropPendingRecordFor(thoughtId: string): void {
  if (pendingRecord !== null && pendingRecord.thoughtId === thoughtId) pendingRecord = null;
}

/**
 * Программный вход «открыть привязку с записью» (0.15.4, требование ce121e09,
 * задача 666d1d00): открывает редактор ОТКРЫВАЕМОЙ мысли, активирует вкладку
 * «Дневник» и выбирает в её таблице строку записи.
 *
 * `thoughtId` — ЦЕЛЬ навигации (выбранная привязка-мысль из чипов/списка; при
 * нуле видимых привязок — владелец-мысль записи), НЕ обязательно владелец
 * записи: список комментариев отдаёт записи и по владельцу, и по m2m-цели
 * (`comment-service.ts`, listComments — byOwner ∪ byTarget), поэтому запись
 * чужого владельца, привязанная к открываемой мысли, находится в её «Дневнике».
 *
 * Порядок шагов — «открыть → pending → инвалидация → активация»:
 *  * открытие идёт с обходом ОБОИХ молчаливых no-op {@link openThoughtInEditor}
 *    (`force`): иначе повторный вход по ДРУГОЙ записи уже открытой мысли молча
 *    вышел бы и выбор не изменился;
 *  * отложенный выбор ставится ПОСЛЕ открытия: смена владельца в render
 *    сбрасывает прежний pending, и новый не должен быть съеден этим сбросом;
 *  * инвалидация вкладки «Дневник» — ДО активации: `invalidatePanes` при уже
 *    показанной вкладке пересобирает её немедленно, поэтому порядок «активация
 *    → инвалидация» строил бы панель ДВАЖДЫ (два конкурирующих reload: первый
 *    применил бы pending и сбросил его, второй сделал бы авто-выбор) —
 *    применение «ровно один раз» перестало бы быть детерминированным;
 *  * активация — каналом отображения (`displayTab`), БЕЗ персистенции слота
 *    `EDITOR_ACTIVE_TAB`: клик по записи не должен навсегда переводить
 *    редактор на «Дневник» для всех мыслей.
 *
 * Фокус холста вход не меняет (ce121e09). Один канал доставки — инвалидация
 * панели «Дневник» (не `onShow`-хук и не `patchHeader`). Вход односетевой:
 * адресат — хит текущей сети, сеть параметром не передаётся.
 */
export function openRecordInEditor(thoughtId: string, commentId: string): void {
  openThoughtTarget(thoughtId, { force: true });
  pendingRecord = { commentId, thoughtId };
  invalidatePanes(['chrono']);
  displayTab('chrono');
}

/**
 * Показывает вкладку «Основное» каналом отображения, НЕ записывая предпочтение
 * пользователя (0.16.1, замечание приёмки 710b68aa): «Открыть источник»
 * постоянного комментария ведёт в карточку владельца — записи «Дневника» у
 * такого комментария нет, и pending-запись там не нашлась бы.
 */
export function showEditorMainTab(): void {
  displayTab('main');
}

/**
 * Поставить отложенные переходы по опциям открытия мысли (задача 3054fe86,
 * ошибка c0e28ac8). Один источник для {@link openThoughtTarget} и
 * {@link setThoughtEditorTarget}: без `tab`/`revealPropertyId` обычный заход
 * снимает переходы другого действия; `attachmentAdd` без `tab` выбирает
 * «Вложения».
 */
function armOpenOptions(ownerId: string, options: ThoughtEditorOpenOptions): void {
  const attachmentAdd = options.attachmentAdd === true;
  pendingEditorReveal = {
    ownerId,
    tab: options.tab ?? (attachmentAdd ? 'attachments' : 'properties'),
  };
  pendingPropertyReveal =
    options.revealPropertyId !== undefined
      ? { ownerType: 'thought', ownerId, propertyId: options.revealPropertyId }
      : null;
  pendingAttachmentAdd = attachmentAdd ? { ownerType: 'thought', ownerId } : null;
}

/**
 * Применить опции открытия к УЖЕ показанной мысли (no-op-пути входа): переход
 * на вкладку и диалог добавления вложения обязаны состояться даже когда цель
 * не менялась (ошибка c0e28ac8). Загруженность контекста и показ вкладки
 * проверяет сам {@link applyPendingAttachmentAdd}; при мысли в загрузке запрос
 * доживёт до отрисовки payload.
 */
function applyOpenOptionsNow(): void {
  const live = currentEditorContext();
  if (live === null || live.ownerType !== 'thought') return;
  applyPendingEditorReveal(live);
  applyPendingAttachmentAdd(live);
}

/**
 * Общее тело {@link openThoughtInEditor} и программного входа
 * {@link openRecordInEditor}. `force` обходит ОБА молчаливых no-op повторного
 * открытия (фокус и уже открытая та же мысль); публичный
 * `openThoughtInEditor` сохраняет прежнее no-op-поведение.
 *
 * `openOptions` — разовые действия после показа мысли (вкладка, строка свойства,
 * диалог добавления вложения, задача 3054fe86 / ошибка c0e28ac8). Они ставятся
 * отложенными ДО смены цели и применяются отрисовкой загруженного контекста;
 * no-op-пути применяют их к уже показанной мысли сразу — иначе команда по
 * открытой мысли молчала бы.
 */
function openThoughtTarget(
  id: string,
  options: { force: boolean },
  openOptions: ThoughtEditorOpenOptions = {},
): void {
  const { force } = options;
  const optionsGiven =
    openOptions.tab !== undefined ||
    openOptions.revealPropertyId !== undefined ||
    openOptions.attachmentAdd === true;
  if (optionsGiven) armOpenOptions(id, openOptions);
  const focusId = store.state.focus?.focused.id ?? null;
  // Программный вход по уже открытой мысли: переустановка цели сбросила бы её
  // payload и запустила лишнее перечитывание сущности, а с ним — пересборку
  // содержимого вкладок; входу остаётся работа ПОСЛЕ открытия (выбор записи).
  if (force) {
    const live = currentEditorContext();
    if (
      live !== null &&
      live.ownerType === 'thought' &&
      live.ownerId === id &&
      live.thought !== null
    ) {
      if (store.state.selectedLinkId !== null) store.update({ selectedLinkId: null });
      if (optionsGiven) applyOpenOptionsNow();
      return;
    }
  }
  if (!force && id === focusId) {
    if (
      store.state.editorTarget === null &&
      store.state.selectedLinkId === null &&
      store.state.structuresActiveThoughtId === null
    ) {
      // Намеренный no-op: мысль уже в фокусе и уже открыта в редакторе.
      // Метка в журнале нужна, чтобы такой клик не путали с зависанием
      // (ошибка 1656ef58: «клик без ответа» не имел пояснения).
      logUiEvent('ui.focus.noop', { id });
      if (optionsGiven) applyOpenOptionsNow();
      return;
    }
    // Following the focus again: the halo/current-thought pointer is the
    // focus itself everywhere — drop the (possibly stale) override so
    // structures/chronicle screens stop highlighting a thought that is no
    // longer "current" (task «Переделать историю посещения мыслей»).
    store.update({
      editorTarget: null,
      selectedLinkId: null,
      structuresActiveThoughtId: null,
      structuresActiveThought: null,
    });
    if (optionsGiven) applyOpenOptionsNow();
    return;
  }
  const current = store.state.editorTarget;
  if (!force && current !== null && current.kind === 'thought' && current.id === id) {
    if (store.state.selectedLinkId !== null) store.update({ selectedLinkId: null });
    if (optionsGiven) applyOpenOptionsNow();
    return;
  }
  // Visit history (0.5.5): the thought that WAS current leaves for the front
  // of the unified history now — must run before the store update below, on
  // the pre-change state. Fire-and-forget here (this call site is
  // synchronous, unlike `setFocus`) — the history panel re-renders once the
  // write lands (`setHistoryChangeListener`).
  void noteThoughtWillOpen(id);
  logUiEvent('ui.editor.opened', { id, kind: 'thought' });
  // Snapshot the pre-click state: the editor HOLDS the previously shown entity
  // while the new payload is in flight (see `render()`), and a failed fetch
  // must not leave that hold pointing at the new halo forever — the catch
  // below restores this snapshot.
  const previous = {
    editorTarget: store.state.editorTarget,
    selectedLinkId: store.state.selectedLinkId,
    structuresActiveThoughtId: store.state.structuresActiveThoughtId,
    structuresActiveThought: store.state.structuresActiveThought,
  };
  store.update({
    editorTarget: { kind: 'thought', id },
    selectedLinkId: null,
    // Cross-screen halo (task requirement): any screen that opens a thought
    // becomes the source of truth for "current thought" everywhere — the
    // structures/chronicle views read these same fields for their own halo.
    structuresActiveThoughtId: id,
    structuresActiveThought: null,
  });
  const networkId = store.state.networkId;
  if (networkId === null) return;
  void etn.thoughts
    .get(networkId, id)
    .then((thought) => {
      const target = store.state.editorTarget;
      if (target?.kind === 'thought' && target.id === id) {
        store.update({
          editorTarget: { kind: 'thought', id, thought },
          structuresActiveThought: thought,
        });
      }
    })
    .catch(() => {
      // The entity never arrived (deleted, lost access, network hiccup). Drop
      // the payload-less target back to the pre-click state — but only if it is
      // still the one this call set (a newer click/selection wins).
      const live = store.state.editorTarget;
      if (live?.kind === 'thought' && live.id === id && live.thought === undefined) {
        // Вход не состоялся — отложенный выбор ЭТОЙ мысли снимается вместе с
        // целью: иначе «нависший» pending применился бы при следующем штатном
        // заходе в её «Дневник» (замечание приёмки П2, задача 666d1d00).
        dropPendingRecordFor(id);
        // Так же снимаются разовые опции открытия этой мысли (ошибка
        // c0e28ac8): иначе диалог вложения всплыл бы при следующем заходе.
        dropPendingAttachmentAddFor(id);
        if (pendingEditorReveal !== null && pendingEditorReveal.ownerId === id) {
          pendingEditorReveal = null;
        }
        if (pendingPropertyReveal !== null && pendingPropertyReveal.ownerId === id) {
          pendingPropertyReveal = null;
        }
        store.update(previous);
      }
    });
}

/**
 * Applies an already-fetched thought as the editor target from the
 * structures/chronicle views (which do their own fetch to keep their
 * existing error notices — 08-ui-spec.md §15.7/§17) and records it in the
 * unified visit history. Mirrors what {@link openThoughtInEditor} does for
 * the canvas, so every screen feeds the same "current thought" state.
 */
/** Дополнительные действия при открытии мысли (задача 3054fe86). */
export interface ThoughtEditorOpenOptions {
  /**
   * Вкладка, которую показать вместе с мыслью: клик по подписи свойства в
   * «Связях дня» открывает «Свойства», а не вкладку прошлого просмотра.
   */
  tab?: EditorTabId;
  /**
   * Строка свойства, к которой прокрутить и которую выделить (вкладка
   * «Свойства»). Показ завершает собственное перечитывание строк панели.
   */
  revealPropertyId?: string;
  /**
   * Открыть штатный диалог добавления вложения после показа вкладки «Вложения»
   * (ошибка c0e28ac8, решение заказчика 2026-12-05). Без `tab` вкладка
   * выбирается «Вложения». Это единая последовательность команды
   * `thought.addAttachment` для всех её входов: палитра, меню облачка карты,
   * дерево «Структур», меню шапки редактора.
   */
  attachmentAdd?: boolean;
}

/** Отложенный программный переход на вкладку (задача 3054fe86). */
let pendingEditorReveal: { ownerId: string; tab: EditorTabId } | null = null;

/**
 * Отложенный программный запрос диалога «Добавить вложение» (ошибка c0e28ac8).
 * Снимается вкладкой «Вложения» после показа загруженного владельца (открыватель
 * регистрирует сама панель, `attachments.ts`), неудачным открытием или уходом к
 * другой сущности — иначе «нависший» запрос открыл бы диалог при следующем
 * заходе в эту мысль.
 */
let pendingAttachmentAdd: { ownerType: 'thought' | 'link'; ownerId: string } | null = null;

/** Снять отложенный запрос диалога вложения, если он принадлежит этой мысли. */
function dropPendingAttachmentAddFor(ownerId: string): void {
  if (pendingAttachmentAdd !== null && pendingAttachmentAdd.ownerId === ownerId) {
    pendingAttachmentAdd = null;
  }
}

/**
 * Отложенный показ строки свойства (задача 3054fe86): его забирает таблица
 * «Свойства» после отрисовки строк своего владельца. Запрос снимается ТОЛЬКО
 * при показе строки: пока строки читаются, он должен пережить перечитывание.
 */
let pendingPropertyReveal: {
  ownerType: 'thought' | 'link';
  ownerId: string;
  propertyId: string;
} | null = null;

/**
 * Свойство, к строке которого нужно перейти у этого владельца (или null).
 * Читает панель «Свойства» (client/src/renderer/editor/properties.ts).
 */
export function pendingPropertyRevealFor(
  ownerType: 'thought' | 'link',
  ownerId: string,
): string | null {
  const pending = pendingPropertyReveal;
  if (pending === null || pending.ownerType !== ownerType || pending.ownerId !== ownerId) {
    return null;
  }
  return pending.propertyId;
}

/** Снять запрос показа строки свойства — строка найдена и показана. */
export function clearPendingPropertyReveal(): void {
  pendingPropertyReveal = null;
}

export async function setThoughtEditorTarget(
  thought: Thought,
  options: ThoughtEditorOpenOptions = {},
): Promise<void> {
  await noteThoughtWillOpen(thought.id);
  // Опции ставятся ПОСЛЕ ожидания истории и ДО смены цели: render, случившийся
  // на ожидании, ещё показывает прежнюю сущность и снял бы запрос вложения как
  // «чужой» (ошибка c0e28ac8); между постановкой и store.update паузы нет.
  if (
    options.tab !== undefined ||
    options.revealPropertyId !== undefined ||
    options.attachmentAdd === true
  ) {
    armOpenOptions(thought.id, options);
  } else {
    // Обычный заход в мысль снимает отложенный переход другого действия.
    pendingEditorReveal = null;
    pendingPropertyReveal = null;
    pendingAttachmentAdd = null;
  }
  logUiEvent('ui.editor.opened', { id: thought.id, kind: 'thought' });
  store.update({
    editorTarget: { kind: 'thought', id: thought.id, thought },
    structuresActiveThought: thought,
    structuresActiveThoughtId: thought.id,
    selectedLinkId: null,
  });
  // Мысль уже показана: дешёвый гейт store-подписки в mountEditor пропустит
  // render(), поэтому отложенный переход применяем здесь.
  if (
    liveRenderedKey !== null &&
    liveRenderedKey.ownerId === thought.id &&
    String(liveRenderedKey.version ?? '') === String(thought.version)
  ) {
    const ctx = currentEditorContext();
    applyPendingEditorReveal(ctx);
    applyPendingAttachmentAdd(ctx);
  }
}

/** Current editor context: a picked thought/link, else the focused thought. */
export function currentEditorContext(): EditorContext | null {
  const target = store.state.editorTarget;
  // Третий вариант цели — публикация (0.11.1, ADR eb687eea): карточку рисует
  // отдельный модуль `publication-card.ts`, контекст мысли/связи здесь не
  // строится (иначе render() показал бы мысль фокуса вместо карточки).
  if (target !== null && target.kind === 'publication') return null;
  if (target !== null && target.kind === 'link') {
    return { ownerType: 'link', ownerId: target.id, thought: null, link: target.link };
  }
  if (target !== null && target.kind === 'thought') {
    // Opened by a canvas click/Enter: the entity rides in the target itself.
    if (target.thought !== undefined) {
      return { ownerType: 'thought', ownerId: target.id, thought: target.thought, link: null };
    }
    // Opened from the structures view (L15): the full entity rides along in
    // the store; until it arrives the editor shows a loading placeholder.
    const thought = store.state.structuresActiveThought;
    if (thought !== null && thought.id === target.id) {
      return { ownerType: 'thought', ownerId: target.id, thought, link: null };
    }
    // Neither payload has arrived yet (etn.thoughts.get / structures fetch in
    // flight): a loading placeholder for the *target* thought, not a fallback
    // to the focused thought — falling back here used to flash the focused
    // thought's content for a frame before the real payload replaced it.
    return { ownerType: 'thought', ownerId: target.id, thought: null, link: null };
  }
  const focus = store.state.focus;
  if (focus === null) return null;
  return { ownerType: 'thought', ownerId: focus.focused.id, thought: focus.focused, link: null };
}

// Сеть и карта захватываются в момент планирования (ошибка b48d4737): иначе
// уход Ctrl+Tab записывает свёрнутость групп в чужую сеть.
const persistCollapsedWriter = createDebouncedWriter((networkId, payload) => {
  void etn.ui
    .setState(networkId, UI_STATE_KEY.EDITOR_COLLAPSED_GROUPS, payload)
    .catch(() => undefined);
}, 300);

/** Persists the collapsed-groups map to the local DB (debounced). */
function persistCollapsed(): void {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  persistCollapsedWriter.schedule(networkId, JSON.stringify(store.state.collapsedGroups));
}

let host: HTMLElement | null = null;
let scrollBox: HTMLElement | null = null;
/** Отписка контейнера вкладок редактора от реестра Alt+цифр (задача 7cf99a14). */
let releaseTabContainer: (() => void) | null = null;
let positionButton: HTMLButtonElement | null = null;
let titleEl: HTMLElement | null = null;
let lastSignature = '';
/** Подпись отрисовки карточки публикации (третий EditorTarget, ADR eb687eea). */
let lastPublicationSignature = '';

/** Удаляет детей узла (без `replaceChildren`/`clear` — сторож keyed-списков). */
function emptyChildren(node: HTMLElement): void {
  while (node.firstChild !== null) node.removeChild(node.firstChild);
}

/**
 * Identity part of the render signature (bug 6b757336; задача 90b2256e):
 * `ownerType|editorPosition|layerId`, WITHOUT the entity id and version. A full
 * DOM rebuild (`renderFull`) is only warranted when the KIND of entity or the
 * dock changes — not when another thought of the same kind is opened, nor on a
 * new version of the same entity. Kept separate from `lastSignature` (which
 * adds the entity id/version/type and still guards the "nothing changed at
 * all" exit) so an entity switch can reuse the skeleton (`renderRetarget`) and
 * a version-only change the cheaper `patchHeader` path.
 */
let lastIdentitySignature = '';

/**
 * Live DOM handles of the current render, kept at module scope (not local to
 * `render()`) so `patchHeader` can replace just the header and leave the tab
 * bar / pane cache alone on a version-only change of the same entity. Reset
 * on every full rebuild.
 */
let headerEl: HTMLElement | null = null;
let tabBarEl: HTMLElement | null = null;
let paneHostEl: HTMLElement | null = null;
let tabButtons = new Map<EditorTabId, HTMLButtonElement>();
let builtPanes = new Map<EditorTabId, HTMLElement>();
/**
 * Cleanup callbacks of the cached panes, one set per tab id. Registered by the
 * pane builders through {@link TabPaneLifecycle.onDispose} and fired only when
 * the pane is really evicted or rebuilt — never when it is merely detached
 * because another tab is active.
 */
const paneDisposers = new Map<EditorTabId, Set<() => void>>();
/**
 * «Pane shown again» callbacks, one set per tab id, registered through
 * {@link TabPaneLifecycle.onShow}. Fired by `displayTab` only when a cached
 * pane is re-attached after being detached; a fresh build re-registers them
 * (ошибка 9667b75c).
 */
const paneShowCallbacks = new Map<EditorTabId, Set<() => void>>();

/** Runs and forgets the cleanup callbacks of one pane (best-effort). */
function disposePane(id: EditorTabId): void {
  const callbacks = paneDisposers.get(id);
  paneDisposers.delete(id);
  // The pane's «shown» callbacks belong to the build that is being evicted too.
  paneShowCallbacks.delete(id);
  if (callbacks === undefined) return;
  for (const callback of callbacks) {
    try {
      callback();
    } catch {
      // One failing cleanup must not block the rest of the eviction.
    }
  }
}

/** Notifies one pane that it has been re-attached to the tab host (best-effort). */
function notifyPaneShown(id: EditorTabId): void {
  const callbacks = paneShowCallbacks.get(id);
  if (callbacks === undefined) return;
  for (const callback of callbacks) {
    try {
      callback();
    } catch {
      // One failing «shown» hook must not block the rest of the panes.
    }
  }
}

/**
 * Parent element of a pane node. Real DOM exposes `parentElement`; the test
 * DOM shim only has `parent` (see `publication-card.ts` for the same idiom).
 */
function paneParentOf(node: HTMLElement): HTMLElement | null {
  const withParent = node as HTMLElement & { parent?: HTMLElement | null };
  return node.parentElement ?? withParent.parent ?? null;
}

/** Runs and forgets the cleanup callbacks of every cached pane. */
function disposeAllPanes(): void {
  for (const id of [...paneDisposers.keys()]) disposePane(id);
}
/**
 * Сколько раз строилась вкладка за время жизни модуля. Нужен только
 * регрессионному тесту ошибки 786bcd69 («редактор обязан перечитать набор
 * свойств при смене типа»): кэш вкладок снаружи не наблюдаем.
 */
const paneBuildCounts = new Map<EditorTabId, number>();

/**
 * Re-runs the tab-strip overflow layout of the CURRENT skeleton. Set by
 * `renderFull` (the only place the strip is built) and cleared on teardown, so
 * `renderRetarget` can reflow after the reused strip's counts settle
 * (task 90b2256e).
 */
let reflowOverflow: (() => void) | null = null;

/**
 * Построенные вкладки, содержимое которых принадлежит ПРЕДЫДУЩЕЙ сущности
 * (задача 90b2256e). При смене сущности того же типа скрытые вкладки не
 * пересобираются эагерно — только помечаются здесь и пересобираются в СВОЁМ
 * узле (`displayTab`) при следующей активации, так что identity узла вкладки
 * сохраняется, а лишних чтений на переключение мысли нет. Показанная вкладка и
 * вкладки с хуком `registerTabRetarget` обновляются сразу.
 */
let stalePanes = new Set<EditorTabId>();

/**
 * Хук перепривязки ЖИВОЙ шапки к другой сущности того же вида: обновляет
 * значения полей НА МЕСТЕ, не пересоздавая узлы (задача 90b2256e, круг 1 —
 * замечание проверки «поля шапки при том же типе — patchHeader»). Регистрирует
 * конструктор боевой шапки (`buildThoughtHeader` / `buildLinkHeader`); у
 * загрузочного плейсхолдера хука нет (`null`) — там шапка структурно другая и
 * пересобирается законно. Сбрасывается при демонтаже/полной пересборке.
 */
let headerRetarget: ((ctx: EditorContext) => void) | null = null;
/**
 * Форма живой шапки: `ownerType|typeId` (у загруженной сущности) — перепривязка
 * допустима только при совпадении формы, иначе состав полей иной и нужна
 * пересборка (мысль ↔ связь, смена типа, loading ↔ loaded).
 */
let headerShapeKey: string | null = null;

/**
 * Пересчёт блокировки «живой» шапки по кэшу захватов. Регистрирует конструктор
 * шапки (мысль или связь); вызывается не только при сборке/перепривязке/
 * фокусе, но и на каждый переход кэша захватов (ошибка 201233ba): без этого
 * снятие чужого захвата другим клиентом оставляло поля `readOnly` до смены
 * фокуса.
 */
let headerLockSync: (() => void) | null = null;
/** Отписка от кэша захватов; живёт ровно столько же, сколько «живая» шапка. */
let headerLockUnsubscribe: (() => void) | null = null;

/**
 * Привязать пересчёт блокировки шапки к кэшу захватов. Повторный вызов
 * заменяет прежнюю подписку — в редакторе одновременно живёт одна шапка.
 */
function bindHeaderLockSync(sync: () => void): void {
  headerLockUnsubscribe?.();
  headerLockSync = sync;
  headerLockUnsubscribe = subscribeLockCache(() => {
    headerLockSync?.();
  });
}

/** Отпустить подписку шапки: шапка пересобирается или редактор демонтируется. */
function releaseHeaderLockSync(): void {
  headerLockUnsubscribe?.();
  headerLockUnsubscribe = null;
  headerLockSync = null;
}

/**
 * Эпоха рендера: инкрементируется на каждом пути, привязывающем полосу вкладок
 * к (возможно) новой сущности. Асинхронные загрузчики счётчиков «(N)» захватывают
 * её и отбрасывают устаревший результат — при переиспользованной полосе вкладок
 * позднее разрешение загрузчика ПРЕДЫДУЩЕЙ сущности не должно перезаписать
 * счётчик новой (задача 90b2256e, круг 1 — замечание проверки «гонка счётчиков»).
 */
let renderEpoch = 0;

/**
 * Хуки перепривязки построенного содержимого вкладки к другой сущности того же
 * вида БЕЗ пересборки узла вкладки. Регистрирует модуль вкладки, если умеет
 * обновлять содержимое на месте (пример — «Свойства»: keyed-сверка строк по
 * ключам привязок). Для вкладок без хука `renderRetarget` пересобирает
 * содержимое в том же узле вкладки. Хук может вернуть `false` — «этот
 * владелец/случай не мой»: тогда редактор применяет к панели прежний путь без
 * хука (пересборка показанной/отложенная сборка скрытой) — так общий id `links`
 * обслуживает и связь («Мысли» перецеливает концы), и мысль («Упоминания»
 * хук не меняет).
 */
const tabRetargets = new Map<
  EditorTabId,
  (pane: HTMLElement, ctx: EditorContext) => boolean | void
>();

/** Registers an in-place content retarget hook for a tab (task 90b2256e). */
export function registerTabRetarget(
  id: EditorTabId,
  retarget: (pane: HTMLElement, ctx: EditorContext) => boolean | void,
): void {
  tabRetargets.set(id, retarget);
}

/**
 * Сколько раз строился скелет редактора (полоса вкладок + хост вкладок).
 * Регрессионный шов задачи 90b2256e: переход loading→loaded не должен
 * собирать каркас повторно — счётчик обязан вырасти на единицу.
 */
let skeletonBuildCount = 0;

/**
 * Guards the one-time module registrations (sections, tabs, the document
 * listener). `mountEditor` runs again on every network open — `showScreen`
 * rebuilds the whole workspace — and re-registering would append duplicate
 * sections of the «Комментарий» tab for each open.
 */
let registrationsDone = false;

/** Unsubscribes the store subscription of the previous editor mount. */
let storeUnsubscribe: (() => void) | null = null;
/**
 * Cache of the last (open entity id + layer + version) for the cheap
 * store-subscribe gate in `mountEditor`. Compared against the live
 * `currentEditorContext()` and `store.state.currentLayer` — when all three
 * match, the store update is for canvas-only state and the editor is left
 * alone (bug 206e33a1 «Бессмысленное обновление редактора при получении
 * внешних событий»). The `layerId` leg matters on its own: a layer switch
 * must re-render even when the focused thought is the same id+version in
 * both layers — its properties can differ through shadow overrides, and
 * ETN error dc4e0c07 made the editor keep the old layer's header + a
 * raw 404 in the property list. The render signature guard is still the
 * authoritative filter for an actual rebuild. The `typeId` leg (ETN error
 * 94b28014) covers a type detached server-side (its type was deleted): the
 * thought's version does not change, but its type — and with it the header
 * and the «Свойства» table — does. The `authorship` leg (ошибка 46867a36)
 * covers a same-version update of the authorship fields: a property-value write
 * touches `updated_at`/`updated_by` without bumping the version, and the
 * «Метаданные» tab must refresh from that change.
 */
let liveRenderedKey: {
  ownerId: string;
  layerId: string | null;
  version: string | number;
  typeId: string | null;
  authorship: string;
} | null = null;

/** Badge spans of the current render, per counted tab (for refreshTabCount). */
const tabCountSpans = new Map<EditorTabId, HTMLElement>();
/** The context of the current render (for refreshTabCount). */
let renderCtx: EditorContext | null = null;

/**
 * Re-resolves one tab's badge count after an in-tab mutation (e.g. an
 * attachment was added) and updates the tab title at once.
 */
export function refreshTabCount(id: EditorTabId): void {
  const badge = tabCountSpans.get(id);
  const loader = tabCountLoaders.get(id);
  if (badge === undefined || loader === undefined || renderCtx === null) return;
  const epoch = renderEpoch;
  void Promise.resolve(loader(renderCtx)).then((n) => {
    if (epoch !== renderEpoch) return;
    if (n !== undefined) badge.textContent = `(${n})`;
  });
}

/** Mounts the editor into the workspace editor host. */
export function mountEditor(editorHost: HTMLElement): void {
  host = editorHost;
  // Адресат команды «Напоминание» — флаг шапки текущей панели: перемонтирование
  // оставляет прежний флаг в оторванном DOM (задача 8572ef40).
  headerReminderFlag = null;
  host.replaceChildren();
  // Alt+цифры: вкладки редактора — контейнер вкладок (требование 31980c9d,
  // задача 7cf99a14). Перерегистрация на каждое монтирование: корень — новый
  // host, отписка прежнего снимается, чтобы реестр не копил мёртвые корни.
  releaseTabContainer?.();
  releaseTabContainer = registerTabContainer({
    root: () => host,
    count: () => (renderCtx === null ? 0 : tabsFor(renderCtx).length),
    activate: activateEditorTabByIndex,
  });

  const header = div('editor-header');
  titleEl = span('', 'editor-title');
  positionButton = uiButton({
    label: '',
    size: 's',
    title: t('editor.title.polozhenieEditor'),
    onClick: () => void openPositionMenu(),
  });
  positionButton.append(svgIcon('chevron-down', 12));
  positionButton.setAttribute('aria-label', t('editor.title.polozhenieEditor'));
  header.append(titleEl, positionButton);
  scrollBox = div('editor-scroll');
  // Carries the saved list max-heights as --clamp-* variables (ee745368).
  setClampRoot(scrollBox);
  host.append(header, scrollBox);
  // Команды открытой в редакторе мысли (задача 8572ef40, требование 37e4e6ab):
  // область `editor` активна, пока фокус внутри панели; уход каретки за её
  // пределы возвращает сочетания глобальным действиям (552da9eb). Корень
  // перемонтирования — новый host, поэтому прежняя привязка снимается.
  releaseEditorCommands?.();
  releaseEditorCommands = bindEditorCommands(host);

  // `mountEditor` re-runs on every network open (`showScreen` rebuilds the
  // whole workspace) and replaces `scrollBox` with a brand-new element every
  // time. The module-level DOM handles `patchHeader` relies on (`headerEl` /
  // `tabBarEl` / `paneHostEl`) would otherwise still point at nodes belonging
  // to the PREVIOUS `scrollBox` — if the next render happens to compute the
  // same identity signature as before the remount, `canPatch` could try to
  // `replaceChild` a node that is not a child of the new `scrollBox`
  // (bug 6b757336 fix). Resetting them — and the signatures that gate the
  // patch path — guarantees the first `render()` after any mount always takes
  // the full-rebuild branch, which populates them fresh.
  headerEl = null;
  tabBarEl = null;
  paneHostEl = null;
  tabButtons = new Map();
  disposeAllPanes();
  builtPanes = new Map();
  reflowOverflow = null;
  // Новый каркас не наследует отложенный выбор записи прежнего (задача 666d1d00).
  resetPendingRecord();
  // Память входа принадлежит прежнему каркасу: его узлы откреплены.
  tabEntryMemory.clear();
  headerRetarget = null;
  headerShapeKey = null;
  releaseHeaderLockSync();
  stalePanes = new Set();
  lastSignature = '';
  lastIdentitySignature = '';
  lastPublicationSignature = '';
  disposePublicationCard();

  // The collapse state is global per group id (ee745368): it survives entity
  // changes and restarts, so switching to another thought does not restore
  // the default expansion of a group the user collapsed.
  setCollapseChangeHandler((groupId, collapsed) => {
    store.update({
      collapsedGroups: { ...store.state.collapsedGroups, [groupId]: collapsed },
    });
    persistCollapsed();
  });

  // Clicking a link line on the canvas opens the link here (H6 ↔ H8) and marks
  // it as the sticky canvas selection.
  setLinkEditorOpener((link) => {
    store.update({ editorTarget: { kind: 'link', id: link.id, link }, selectedLinkId: link.id });
  });

  // The link context menu ("Изменить свойства") opens the same settings dialog
  // as the editor's appearance (palette) button.
  setLinkSettingsOpener(openLinkSettings);

  // Editor sections and tabs (H9–H12, L7). Registered once: mountEditor runs
  // again per network open, and the section registry is an append-only list.
  if (!registrationsDone) {
    registrationsDone = true;
    registerPropertiesGroup();
    registerCommentSections();
    // Панель «Задачи» — вторая зона вкладки «Основное» (0.16.1, задача 710b68aa).
    registerEditorTasksSection();
    // «Основное» перепривязывается к новой мысли без пересборки зон (ошибка
    // 7e99a712): панели «Комментарий»/«Задачи» и сплиттер остаются на месте.
    registerTabRetarget('main', retargetMainPane);
    registerAttachmentsTab();
    registerLinksTab();
    registerGraphTab();
    registerMetadataTab();

    // Внешнее realtime-обновление ОТКРЫТОЙ сущности доходит до снимка
    // `editorTarget` (ошибка 5e2ea541). Снимок — единственный источник шапки,
    // когда редактор открыт по явной цели: локальные правки обновляют его
    // через `reflectThoughtUpdate`/`reflectLinkUpdate`, а событие слоя лишь
    // патчит кэш и гасит ключи — снимок оставался прежним, гейт подписки
    // стора сравнивал его версию и пропускал `render()`. Дальше срабатывает
    // штатный путь той же сущности: `retargetHeader` (форма та же) или
    // `patchHeader` (смена типа — с перечитыванием типозависимых вкладок).
    // Подписка живёт всё время жизни приложения (регистрация один раз).
    onRoutedRealtimeEvent(applyRealtimeToEditorTarget);

    // Локальная активность владельца (ошибка 90d40f50): после локального
    // сохранения комментария/хроно-записи/задачи/свойства фасад `lib/etn.ts`
    // эмитит сигнал `ownerActivity`; показанный в редакторе владелец
    // перечитывает поля авторства тем же путём, что после внешнего события
    // (refreshEditorOwnerMeta). Чужих владельцев отсекает проверка контекста
    // внутри refreshEditorOwnerMeta, поэтому лишних GET нет.
    onQueryInvalidated((prefix, _keys, cause) => {
      if (prefix !== queryKeys.ownerActivity()) return;
      const signal = cause as LocalMutationSignal | undefined;
      if (signal?.local !== 'owner-activity') return;
      const ownerType = signal.data?.['owner_type'];
      const ownerId = signal.data?.['owner_id'];
      if (
        (ownerType === 'thought' || ownerType === 'link') &&
        typeof ownerId === 'string' &&
        ownerId !== ''
      ) {
        void refreshEditorOwnerMeta(ownerType, ownerId);
      }
    });

    // Изменение НАБОРА ВЛОЖЕНИЙ владельца обновляет и счётчик, и список вкладки
    // «Вложения». Оба источника (локальные правки и чужие realtime-события)
    // сходятся в одном ключе слоя `attachments:@ownerType:@ownerId`: роутер гасит
    // его на события `attachment.*`, производители — через `invalidateQueries`.
    // Гейт по показанной сущности — по префиксу ключа (чужой владелец не
    // задевает вкладку). Показанная вкладка перечитывает список на месте, скрытая
    // — сбрасывает кэш (см. `invalidateAttachmentsPanes`, ошибка 05bd8809).
    // Подписка живёт всё время жизни приложения (регистрация вкладок — один раз),
    // как и прежний документный слушатель; отписка не требуется.
    onQueryInvalidated((prefix) => {
      const ctx = renderCtx;
      if (ctx === null) return;
      if (
        prefix !== queryKeys.attachmentsAll() &&
        prefix !== queryKeys.attachments(ctx.ownerType, ctx.ownerId)
      ) {
        return;
      }
      refreshTabCount('attachments');
      invalidateAttachmentsPanes();
    });

    // Изменение ОПРЕДЕЛЕНИЙ СВОЙСТВ типа показанной сущности перечитывает
    // вкладку «Свойства» (ошибки 74b94c26 и 98aa0889). Два источника:
    //  * realtime — другой клиент или MCP `etn.ontology.write`: события
    //    `property-definition.*` (привязка свойства у типа) и
    //    `property-registry.*` (само свойство реестра);
    //  * локальный — правка в редакторе типа / менеджере свойств: своё
    //    realtime-эхо приходит асинхронно (B1: сервер шлёт событие и автору,
    //    G8 applier пропускает его в рендерер), поэтому производители
    //    уведомляют сами — владельцем (типом) либо id реестрового свойства.
    // Гейт по цепочке типов показанной сущности — в lib/type-definitions.ts.
    // Чужой путь идёт через СЛОЙ (G5): роутер гасит `types-catalog` на
    // `property-definition.*`/`property-registry.*`/`thought-type.*`/`link-type.*`,
    // причина инвалидации — само realtime-событие. Своего `onRealtimeEvent` у
    // редактора больше нет.
    onQueryInvalidated((prefix, _keys, cause) => {
      if (prefix !== queryKeys.typesCatalog()) return;
      const evt = asRealtimeCause(cause);
      if (evt === null) return;
      // Чужие сети: событие приходит на открытый сокет соседней вкладки, но к
      // показанной сущности этой сети не относится.
      if (evt.network_id !== store.state.networkId) return;
      if (isDefinitionEventType(evt.type)) {
        applyDefinitionChange(definitionChangeFacts(evt.type, evt.data));
        return;
      }
      // Изменение самого ТИПА показанной сущности (ошибки 94b28014 — тип
      // мысли, 34a9ef10 — тип связи): смена родителя сдвигает наследование,
      // удаление убирает тип из цепочки, а подпись/оформление типа видны в
      // шапке.
      if (!isTypeChangeEventType(evt.type)) return;
      const facts = typeChangeFacts(evt.type, evt.data);
      if (facts === null) return;
      if (facts.deleted) markTypeDeleted(facts.owner);
      applyTypeChange(facts);
    });
    onTypeDefinitionsChanged((owner) => {
      applyDefinitionChange({ owner, allowedTypeIds: null, coverageBoundaryUnknown: false });
    });
    // Реестровое свойство адресуется только своим id — владельца показанного
    // набора находит индекс определений внутри `registryChangeFacts`.
    onPropertyRegistryChanged((facts) => {
      applyDefinitionChange(facts);
    });
    // Локальная правка САМОГО типа (ошибки 8dd5dfed, 7dfad7d4): редактор типа
    // в этом же клиенте перечитывает каталог сам и уведомляет подписчиков —
    // шапка открытого редактора перерисовывается сразу. Удаление типа (тип
    // мыслей или тип связи вместе со свойством-связью) приходит тем же каналом
    // с `deleted: true` — помечаем тип исчезнувшим, как и realtime-путь.
    onTypeChanged((facts) => {
      if (facts.deleted) markTypeDeleted(facts.owner);
      applyLocalTypeChange(facts);
    });
  }

  // Re-mounting replaces the host — drop the previous mount's subscription
  // before adding the new one (mountEditor runs again per network open).
  storeUnsubscribe?.();
  // Cheap store gate (bug 206e33a1): the editor's open entity didn't change,
  // so the store update is for canvas-only state (focus edges, indicators,
  // pin list, structures/chronicle tabs etc.) that have their own
  // subscriptions. Skip the `render()` call entirely — `render()`'s
  // signature guard would also no-op, but reading `currentEditorContext()`
  // and computing the key on every store tick is wasted work.
  storeUnsubscribe = store.subscribe(() => {
    if (host?.isConnected !== true) return;
    const ctx = currentEditorContext();
    if (ctx === null) {
      // No target: nothing to compare against — defer to render()'s own
      // signature guard (it also handles the null→null fast path).
      void render();
      return;
    }
    const liveVersion = ctx.ownerType === 'thought' ? ctx.thought?.version : ctx.link?.version;
    const liveLayerId = store.state.currentLayer?.id ?? null;
    if (
      liveRenderedKey !== null &&
      liveRenderedKey.ownerId === ctx.ownerId &&
      liveRenderedKey.layerId === liveLayerId &&
      liveRenderedKey.version === (liveVersion ?? '') &&
      liveRenderedKey.typeId === ctxTypeId(ctx) &&
      liveRenderedKey.authorship === ctxAuthorshipStamp(ctx)
    ) {
      return;
    }
    void render();
  });
  // Restore the persisted active tab id (задача 8ab775d9) before the first
  // render so the user lands on the tab they left on, not always «Комментарий».
  void loadActiveTab().then(() => {
    if (host?.isConnected === true && paneHostEl !== null) {
      // Guarded draw: если сохранённой вкладки нет в наборе текущей сущности,
      // показываем «Комментарий», само предпочтение не перезаписываем.
      const ctx = currentEditorContext();
      displayInitialTab(ctx === null ? TABS_THOUGHT : tabsFor(ctx));
    }
  });
  void render();
}

/* ------------------------------------------------------------------ *
 * Команды редактора мысли в реестре действий (задача 8572ef40, требования
 * 37e4e6ab «команды редактора исполняются через реестр» и 8866647b «локальный
 * зум»). Собственных слушателей у редактора нет: контекст `editor` объявлен
 * привязками записей реестра, а действия исполняет диспетчер (`lib/keymap.ts`)
 * — и с клавиатуры, и из палитры (`runAction` идёт тем же путём).
 * ------------------------------------------------------------------ */

/** Снятие контекста команд с прежнего корня (перемонтирование редактора). */
let releaseEditorCommands: (() => void) | null = null;

/** Флаг напоминаний открытой шапки — адресат команды «Напоминание». */
let headerReminderFlag: ReminderFlagHandle | null = null;

/** Последний элемент редактора, получавший фокус — «текущий элемент» команд. */
let lastEditorFocus: HTMLElement | null = null;

/**
 * Цель входа в панель по вкладкам (требование c3aeba74, задача d4286655):
 * последний активный элемент активной вкладки. Память живёт до смены сущности
 * (пересборка каркаса) и переживает перерисовку вкладки: живой узел входа
 * проверяется на экране, откреплённый восстанавливается позицией roving или
 * заголовком свёрнутой группы, иначе — поле наименования.
 */
interface EditorEntryMemory {
  /** Узел, державший фокус (живая ссылка — пока он на экране). */
  element: HTMLElement | null;
  /** Группа ближайшего предка шапки/тела — для ветви «тело свёрнуто». */
  groupId: string | null;
  /** Позиция roving контейнера: корень и ключ текущей строки. */
  roving: { root: HTMLElement; token: string } | null;
}

/** Память входа по вкладкам редактора. */
const tabEntryMemory = new Map<EditorTabId, EditorEntryMemory>();

/** Ближайшая группа (её корень несёт `data-group-id`), `null` — вне группы. */
function entryGroupIdOf(node: HTMLElement | null): string | null {
  const root = node?.closest('[data-group-id]') ?? null;
  return root?.getAttribute('data-group-id') ?? null;
}

/** Запомнить элемент фокуса активной вкладки (память входа в панель). */
function rememberEditorFocus(node: HTMLElement): void {
  tabEntryMemory.set(shownTab, {
    element: node,
    groupId: entryGroupIdOf(node),
    roving: navRovingAt(node),
  });
}

/** Текущая мысль-адресат команд редактора; `null` — адресовать нечего. */
function editorCommandTarget(): { networkId: string; thought: Thought } | null {
  const networkId = store.state.networkId;
  const ctx = currentEditorContext();
  if (networkId === null || ctx === null || ctx.ownerType !== 'thought') return null;
  if (ctx.thought === null) return null;
  return { networkId, thought: ctx.thought };
}

/**
 * «В фокус»: мысль редактора становится фокусом холста и показывается карта
 * (тот же путь, что у пункта меню «Действия ▾» — `focusOnMapFromMenu`).
 */
function editorCommandFocus(): boolean {
  const target = editorCommandTarget();
  if (target === null) return false;
  void import('../screens/active-view.js')
    .then(({ focusThoughtOnMap }) => focusOnMapFromMenu(focusThoughtOnMap, target.thought.id))
    .catch((error: unknown) => {
      // Тот же отказ, что у меню: штатный отказ показывает помощник, сбой
      // загрузки экрана — этот обработчик (ошибка 53d21e82).
      console.error('[editor] не удалось открыть карту мыслей', error); // i18n: technical — диагностика для разработчика
      notice(t('editor.focusOnMapFailed', errText(error)), 'error');
    });
  return true;
}

/**
 * «Пометка удаления»: двухфазный диалог пометки/восстановления — тот же, что у
 * пункта меню мысли (S13). Диалог грузится лениво: `trash.ts` уже импортирует
 * этот модуль (`reflectThoughtUpdate`), статический импорт замкнул бы цикл.
 */
function editorCommandTrash(): boolean {
  const target = editorCommandTarget();
  if (target === null) return false;
  if (!canSave()) {
    offlineNotice();
    return true;
  }
  void import('../trash.js').then(({ openThoughtDeleteDialog }) =>
    openThoughtDeleteDialog(target.networkId, {
      id: target.thought.id,
      title: target.thought.title,
    }),
  );
  return true;
}

/**
 * «Пометка актуальности»: тот же путь сохранения, что у отметки «Актуально» в
 * шапке (`saveThought`), поэтому состояние видно сразу и версия сверяется.
 */
function editorCommandActive(): boolean {
  const target = editorCommandTarget();
  if (target === null) return false;
  if (target.thought.is_protected && target.thought.is_root) {
    notice(t('contextMenu.homeThoughtCannotDeaktivirovat'));
    return true;
  }
  void saveThought({ active: !target.thought.active });
  return true;
}

/** «Напоминание»: редактор существующего расписания или создание первого. */
function editorCommandReminder(): boolean {
  // Адресат — флаг шапки ОТКРЫТОЙ мысли: без контекста мысли команде нечего
  // открывать (связь и пустая панель напоминаний не имеют).
  const flag = editorCommandTarget() === null ? null : headerReminderFlag;
  if (flag === null) return false;
  flag.openEditor();
  return true;
}

/** Sentinel «без типа» второго шага «связать с…» (не совпадает с UUID типа). */
const LINK_NO_TYPE_ID = '\u0000no-link-type';

/**
 * «Связать с…»: общий пикер сущностей выбирает мысль, затем тип связи (со
 * строкой «Без типа»); ребро source→target создаётся пакетной операцией
 * `link_parents` без drag (сценарий 379fe3e6, шаг 6).
 */
async function linkWithPicker(target: { networkId: string; thought: Thought }): Promise<void> {
  const picked = await pickEntitiesModal({
    networkId: target.networkId,
    kind: 'thoughts',
    title: t('editor.command.linkTitle'),
    single: true,
    allowEmpty: false,
  });
  const targetId = picked?.[0];
  if (targetId === undefined) return;
  if (targetId === target.thought.id) {
    notice(t('editor.command.linkSelf'));
    return;
  }
  const types = await pickEntitiesModal({
    networkId: target.networkId,
    kind: 'link-types',
    title: t('editor.command.linkTypeTitle'),
    single: true,
    allowEmpty: true,
    extraOptions: [{ id: LINK_NO_TYPE_ID, title: t('editor.command.linkNoType') }],
  });
  if (types === null) return;
  const typeId = types[0] === LINK_NO_TYPE_ID ? null : (types[0] ?? null);
  try {
    throwOnFailures(await ensureLink(target.networkId, target.thought.id, targetId, typeId));
    notice(t('editor.command.linkCreated'), 'success');
    // Своё realtime-эхо приходит асинхронно (B1): состав связей, граф и
    // счётчики вкладки обновляем сразу.
    scheduleRefresh();
    invalidateGraphTab();
  } catch (err) {
    notice(t('editor.command.linkFailed', errText(err)), 'error');
  }
}

/** Обработчик «Связать с…»: запускает пикер и сразу освобождает клавиатуру. */
function editorCommandLink(): boolean {
  const target = editorCommandTarget();
  if (target === null) return false;
  void linkWithPicker(target);
  return true;
}

/**
 * «Предпросмотр текущего элемента»: попап содержимого элемента с фокусом
 * (Tab-стопы комментария и списков — облачка, ссылки, date-чипы, упоминания).
 * Где показывать нечего — строка сообщений с причиной (требование 37e4e6ab).
 */
function editorCommandPreview(): boolean {
  const active = document.activeElement;
  // Сначала фокус, затем последний элемент, державший фокус в панели: команду
  // исполняют и из палитры, где фокус уже в её поле поиска.
  const candidates: Array<Element | null> = [
    active instanceof Element && host !== null && host.contains(active) ? active : null,
    lastEditorFocus,
  ];
  for (const candidate of candidates) {
    const trigger = candidate?.closest<HTMLElement>('[data-hp-kind]') ?? null;
    if (trigger === null) continue;
    void openHoverPreviewFor(trigger);
    return true;
  }
  notice(t('editor.command.previewNone'));
  return true;
}

/** Поле ввода/выбора — F2 в нём ничего не переключает (оно уже в правке). */
function isEditorInputField(node: HTMLElement | null): boolean {
  if (node === null) return false;
  if (isEditableTarget(node)) return true;
  return (node.tagName ?? '').toLowerCase() === 'select';
}

/**
 * «Править текущий» (требование 1a4dbd86, задача d4286655): F2 исполняет
 * действие правки элемента с фокусом. Строки списков и таблиц активируются
 * швом контейнера (`activateNavAt` — то же, что Enter); поля ввода уже в правке,
 * заголовок группы и кнопка вкладки живут Space/Enter. Нажатие всегда
 * поглощается, чтобы не уйти глобальным командам; под модальным диалогом команда
 * молчит (`false` — событие не гасится).
 */
function editorCommandEditCurrent(): boolean {
  // Модальность: действие локальное, `modalBlocked` диспетчера его не ловит.
  if (hasOpenDialog()) return false;
  // F2 внутри поля комментария — собственное назначение поля (требования
  // b8a8420f и 2d32fa15): в просмотре `comment.edit` входит в правку «на той же
  // позиции», в правке поглощается. Признак — фокус в поле-комментарии ЛЮБОГО
  // режима, а не только правки: фокус всплывает от поля к панели редактора, и её
  // контекст ложится выше по стеку — без уступки F2 проваливается сюда.
  if (isCommentFieldFocused()) return false;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  if (active === null) return false;
  if (isEditorInputField(active)) return true;
  if (active.closest('.group-header') !== null) return true;
  if (active.closest('.editor-tab') !== null) return true;
  activateNavAt(active);
  return true;
}

/** Тела команд редактора: id записи реестра → исполнение. */
const EDITOR_COMMAND_HANDLERS: Readonly<Record<string, () => boolean>> = Object.freeze({
  'editor.focus': editorCommandFocus,
  'editor.editCurrent': editorCommandEditCurrent,
  'editor.toggleTrash': editorCommandTrash,
  'editor.toggleActive': editorCommandActive,
  'editor.reminder': editorCommandReminder,
  'editor.link': editorCommandLink,
  'editor.preview': editorCommandPreview,
});

/**
 * Объявляет контекст `editor` и держит его, пока фокус внутри панели. Записи
 * реестра нужны палитре и редактору сочетаний ещё до входа в панель, поэтому
 * регистрация идёт здесь же (идемпотентно).
 */
function bindEditorCommands(root: HTMLElement): () => void {
  registerEditorActions();
  root.addEventListener('focusin', (event) => {
    const target = event.target;
    if (target instanceof HTMLElement) {
      lastEditorFocus = target;
      rememberEditorFocus(target);
    }
  });
  return bindFocusKeyContext(
    EDITOR_ACTION_SCOPE,
    root,
    Object.entries(EDITOR_COMMAND_HANDLERS).map(([actionId, run]) => ({ actionId, run })),
  );
}

/**
 * Тестовый шов команд редактора (задача 8572ef40): карта «id записи → тело» и
 * привязка контекста, без монтирования всей панели.
 */
export const editorCommandInternals = {
  handlers: EDITOR_COMMAND_HANDLERS,
  bind: bindEditorCommands,
};

/**
 * Начало жизни тела вкладки: сбрасывает подписки предыдущей сборки. Вынесено
 * из {@link buildTabPane}, потому что перепривязка «Основного» собирает новые
 * тела на месте, не пересобирая сам узел вкладки.
 */
function beginPaneLifecycle(id: EditorTabId): TabPaneLifecycle {
  disposePane(id);
  const disposers = new Set<() => void>();
  paneDisposers.set(id, disposers);
  const showCallbacks = new Set<() => void>();
  paneShowCallbacks.set(id, showCallbacks);
  return {
    onDispose: (callback) => {
      disposers.add(callback);
    },
    onShow: (callback) => {
      showCallbacks.add(callback);
    },
  };
}

/** Секции вкладки «Основное» для контекста — общий путь сборки и перепривязки. */
function buildMainSpecs(ctx: EditorContext, lifecycle: TabPaneLifecycle): GroupSpec[] {
  return mainSectionBuilders
    .map((section) => section(ctx, lifecycle))
    .filter((spec): spec is GroupSpec => spec !== null);
}

/**
 * Смена содержимого тела группы с короткой анимацией (ошибка 7e99a712):
 * пользователь видит плавную замену, а не мигание «очистилось → собралось».
 * Класс снимается по таймеру; `prefers-reduced-motion` гасит анимацию в CSS.
 */
function animateBodySwap(body: HTMLElement): void {
  body.classList.remove('group-body-swap');
  body.classList.add('group-body-swap');
  window.setTimeout(() => body.classList.remove('group-body-swap'), 200);
}

/**
 * Построенное состояние вкладки «Основное»: раскладка зон и перепривязка
 * содержимого при смене мысли. Группы, сплиттер и их свёрнутость НЕ
 * пересобираются — меняются только тела (ошибка 7e99a712).
 */
interface MainPaneState {
  /** Перепривязать вкладку к новой сущности; `false` — раскладка не совпала. */
  retarget(ctx: EditorContext, lifecycle: TabPaneLifecycle): boolean;
}

const mainPaneStates = new WeakMap<HTMLElement, MainPaneState>();

/**
 * Хук перепривязки «Основного»: в отличие от остальных вкладок, здесь нельзя
 * заменять содержимое целиком — панели «Комментарий»/«Задачи» должны остаться
 * на месте в своём состоянии (свёрнутость, высота, сплиттер).
 */
function retargetMainPane(pane: HTMLElement, ctx: EditorContext): void {
  const state = mainPaneStates.get(pane);
  if (state === undefined) {
    pane.replaceChildren(...buildTabPane('main').children);
    return;
  }
  const lifecycle = beginPaneLifecycle('main');
  if (!state.retarget(ctx, lifecycle)) {
    pane.replaceChildren(...buildTabPane('main').children);
  }
}

/**
 * Builds one tab's pane content against the CURRENT `renderCtx` (not a
 * closure-captured one — `invalidateMainPane` may rebuild the «Комментарий» pane
 * from a `patchHeader` call that ran after the original full render, when a
 * newer `ctx` is already current).
 */
function buildTabPane(id: EditorTabId): HTMLElement {
  const ctx = renderCtx;
  // Every build starts a fresh lifecycle: a rebuild of the same tab (stale
  // pane, invalidatePanes) must not keep the previous pane's subscriptions.
  const lifecycle = beginPaneLifecycle(id);
  const pane = div('tab-pane fixed');
  paneBuildCounts.set(id, (paneBuildCounts.get(id) ?? 0) + 1);
  if (ctx === null) return pane;
  if (id === 'main') {
    // Структура вкладки (задача 8ab775d9): вкладка целиком занята постоянным
    // комментарием сущности, без обёртки-группы. Свойства переехали в
    // отдельную вкладку «Свойства». Если когда-то здесь снова зарегистрируют
    // верхние секции (как было до 0.8.1), вернётся прежняя компоновка
    // «top + splitter + bottom»; сейчас — одиночная секция (комментарий) на
    // всю высоту.
    const specs = buildMainSpecs(ctx, lifecycle);
    if (specs.length === 0) {
      pane.append(el('p', 'muted', t('editor.noSoderzhimogo')));
      return pane;
    }
    if (specs.length === 1) {
      // Одиночная секция (постоянный комментарий) занимает всю высоту
      // вкладки напрямую — без сворачиваемой группы и её шапки. Обёртка
      // `main-full` обеспечивает flex-растяжение и собственную прокрутку
      // содержимого.
      const wrap = div('main-full');
      const body = specs[0]!.buildBody();
      if (body instanceof Promise) {
        void body.then((el) => wrap.append(el));
      } else {
        wrap.append(body);
      }
      pane.append(wrap);
      let generation = 0;
      mainPaneStates.set(pane, {
        retarget: (nextCtx, nextLifecycle): boolean => {
          const next = buildMainSpecs(nextCtx, nextLifecycle);
          if (next.length !== 1) return false;
          generation += 1;
          const mine = generation;
          const content = next[0]!.buildBody();
          void Promise.resolve(content).then((node) => {
            // Поколение: устаревшая сборка прошлой цели не должна лечь в живое
            // тело. Скрытая вкладка обновляется тоже — иначе при показе она
            // осталась бы с содержимым прежней мысли.
            if (mine !== generation) return;
            wrap.replaceChildren(node);
            animateBodySwap(wrap);
          });
          return true;
        },
      });
      return pane;
    }
    // «Основное» мысли (0.16.1, элемент 6083ab57): две сворачиваемые зоны —
    // комментарий и зона «Задачи» (`main.tasks`), между ними вертикальный
    // сплиттер. Сплиттер и фиксированная высота действуют, ТОЛЬКО когда обе
    // зоны раскрыты (пустая зона «Задачи» при этом остаётся видимой);
    // единственная раскрытая зона занимает вкладку целиком. У связи сюда не
    // попадаем: у неё одна секция (комментарий) и группы задач нет.
    const root = div('main-tab');
    const groups = specs.map((spec) => groupSection(spec));
    const bodyOf = (group: HTMLElement): HTMLElement | null =>
      group.querySelector(':scope > .group-body') as HTMLElement | null;
    const clampKeys = specs.map((spec, index) =>
      index === 0 ? 'main.comment' : `main.${spec.id}`,
    );
    const splitters: HTMLElement[] = [];
    groups.forEach((group, index) => {
      if (index > 0) {
        const previous = groups[index - 1]!;
        // Разделитель бездействует, пока раскрыты не ОБЕ соседние зоны
        // (ошибка a869edd7): цель драга — тело верхней зоны, но если нижняя
        // свёрнута, делить нечего — иначе перетаскивание меняло высоту
        // «Комментария» и писало её в L4 при отсутствующем разделителе.
        // CSS-контракт `.ui-splitter[hidden]` убирает полосу из наведения и
        // Tab; эта проверка закрывает программный/клавиатурный путь.
        const splitter = rowSplitter(() => {
          const previousBody = bodyOf(previous);
          return previousBody !== null && bodyOf(group) !== null ? previousBody : null;
        }, {
          min: 50,
          persistKey: clampKeys[index - 1]!,
        });
        splitters.push(splitter);
        root.append(splitter);
      }
      root.append(group);
    });
    const relayout = (): void => {
      const allOpen = groups.every((group) => !group.hidden && bodyOf(group) !== null);
      groups.forEach((group, index) => applyTabGroupClamp(group, clampKeys[index]!, allOpen));
      for (const splitter of splitters) splitter.hidden = !allOpen;
    };
    for (const group of groups) group.addEventListener('etn:toggled', () => relayout());
    relayout();
    // Перепривязка «Основного» к другой мысли: группы, сплиттер, свёрнутость и
    // высоты остаются на месте, подменяются только тела зон (ошибка 7e99a712).
    // Быстрые клики по мыслям отменяют незавершённую подмену прошлой мысли —
    // поколение тела не даёт устаревшему содержимому лечь в живую зону.
    let bodyGeneration = 0;
    mainPaneStates.set(pane, {
      retarget: (nextCtx, nextLifecycle): boolean => {
        const next = buildMainSpecs(nextCtx, nextLifecycle);
        if (next.length !== groups.length) return false;
        bodyGeneration += 1;
        const generation = bodyGeneration;
        next.forEach((spec, index) => {
          const group = groups[index];
          if (group === undefined) return;
          rebindGroupBody(group, spec);
          setGroupActions(group, spec.actions ?? []);
          const handle = getGroupHandle(group);
          const body = handle?.body ?? null;
          // Свёрнутая зона ничего не строит: новое тело соберётся из
          // перепривязанного построителя при раскрытии.
          if (body === null) return;
          const content = spec.buildBody();
          void Promise.resolve(content).then((node) => {
            if (generation !== bodyGeneration) return;
            // Тело могло быть пересобрано сворачиванием/раскрытием, пока шла
            // сборка: кладём содержимое только в то тело, для которого строили.
            if (handle?.body !== body) return;
            body.replaceChildren(node);
            animateBodySwap(body);
          });
        });
        relayout();
        return true;
      },
    });
    pane.append(root);
    return pane;
  }
  const builder = tabContentBuilders.get(id);
  pane.append(
    builder !== undefined ? builder(ctx, lifecycle) : el('p', 'muted', t('editor.noSoderzhimogo')),
  );
  return pane;
}

/**
 * Displays a tab without touching the saved preference: highlights its button,
 * (re)builds its pane on first activation, caches it and swaps the pane host
 * content. Used both for a user pick (through {@link activateEditorTab}) and
 * for the guarded initial draw when the saved tab is absent from the entity's
 * set (тогда показываем «Комментарий», предпочтение не перезаписываем).
 */
function displayTab(id: EditorTabId): void {
  if (paneHostEl === null) return;
  shownTab = id;
  for (const [tabId, tab] of tabButtons) {
    tab.classList.toggle('active', tabId === id);
  }
  const cached = builtPanes.get(id);
  let pane: HTMLElement;
  let rebuilt = false;
  if (cached === undefined) {
    pane = buildTabPane(id);
    builtPanes.set(id, pane);
  } else {
    pane = cached;
    if (stalePanes.has(id)) {
      // Content belongs to the previous entity — rebuild it inside the SAME pane
      // node (identity survives the entity switch, task 90b2256e).
      stalePanes.delete(id);
      pane.replaceChildren(...buildTabPane(id).children);
      rebuilt = true;
    }
  }
  // A cached pane that is not in the host right now is being shown again: its
  // own `onShow` hooks get a chance to refresh what they had to skip while
  // hidden (ошибка 9667b75c). A fresh build and a stale rebuild read their own
  // data — nothing to refresh there.
  const reattached = cached !== undefined && paneParentOf(pane) !== paneHostEl;
  paneHostEl.replaceChildren(pane);
  if (reattached && !rebuilt) notifyPaneShown(id);
}

/** Picks the tab the editor should draw first (saved preference, else «Комментарий»). */
function displayInitialTab(tabs: EditorTabDef[]): void {
  const initial = tabs.some((t) => t.id === activeTab) ? activeTab : 'main';
  displayTab(initial);
}

/** User-activated tab: remembers the preference, then displays it. */
function activateEditorTab(id: EditorTabId): void {
  const changed = activeTab !== id;
  activeTab = id;
  displayTab(id);
  if (changed) persistActiveTab();
}

/**
 * Alt+цифра: вкладка редактора по номеру (требование 31980c9d, задача 7cf99a14).
 * Набор вкладок — текущей сущности (у связи три, у мысли семь), поэтому номера
 * за пределами набора молчат. Фокус и проверки — `lib/tab-containers.ts`;
 * каретка после перехода — первый фокусируемый элемент открывшейся вкладки
 * (то же правило цели входа, что у клавиатурной активации кнопки вкладки).
 */
function activateEditorTabByIndex(index: number): void {
  if (renderCtx === null) return;
  const def = tabsFor(renderCtx)[index];
  if (def === undefined) return;
  activateEditorTab(def.id);
  focusFirstElementInActivePane();
}

/**
 * Применить отложенный программный переход (задача 3054fe86) ПОСЛЕ отрисовки
 * вкладок нужного владельца: «Свойства» нельзя собирать под прежнюю сущность.
 * Кэш вкладки сбрасывается, чтобы её перечитывание увидело запрос строки
 * (pendingPropertyRevealFor) и прокрутило к ней. Сохранённое предпочтение
 * вкладки не переписывается — это разовый переход.
 */
function applyPendingEditorReveal(ctx: EditorContext | null): void {
  const pending = pendingEditorReveal;
  if (pending === null) return;
  if (ctx === null || ctx.ownerType !== 'thought' || ctx.ownerId !== pending.ownerId) return;
  pendingEditorReveal = null;
  if (pendingPropertyReveal !== null) invalidatePanes(['properties']);
  activeTab = pending.tab;
  displayTab(pending.tab);
}

/**
 * Применить отложенный запрос диалога «Добавить вложение» ПОСЛЕ показа вкладки
 * «Вложения» нужного владельца (ошибка c0e28ac8). Диалог открывает сама
 * собранная панель вложений (её открыватель), поэтому запрос снимается только
 * при успехе; ждём ЗАГРУЖЕННЫЙ контекст — диалог должен встать над карточкой
 * мысли, а не над плейсхолдером загрузки. Уход к другой сущности отменяет
 * запрос: «нависший» диалог не должен всплыть при следующем заходе.
 */
function applyPendingAttachmentAdd(ctx: EditorContext | null): void {
  const pending = pendingAttachmentAdd;
  if (pending === null || ctx === null) return;
  if (ctx.ownerType !== pending.ownerType || ctx.ownerId !== pending.ownerId) {
    pendingAttachmentAdd = null;
    return;
  }
  if (!ctxLoaded(ctx) || shownTab !== 'attachments') return;
  if (!openAttachmentsAddDialog(pending.ownerType, pending.ownerId)) return;
  pendingAttachmentAdd = null;
}

/**
 * Drops the given cached panes so they rebuild from the current `ctx` on next
 * activation. If the shown tab was dropped it is re-displayed right away, so
 * the user sees the new content without switching tabs. Panes outside the list
 * keep their cache — and their CodeMirror instances.
 */
function invalidatePanes(ids: readonly EditorTabId[]): void {
  const shownWasDropped = ids.includes(shownTab) ? builtPanes.delete(shownTab) : false;
  for (const id of ids) {
    // The cache entry dies here — release its subscriptions before the pane
    // node is forgotten (verifier blocker de34b35b).
    disposePane(id);
    builtPanes.delete(id);
    stalePanes.delete(id);
  }
  if (shownWasDropped) displayTab(shownTab);
}

/**
 * Пересобрать вкладку «Граф» из свежих данных (ошибка 42a7c0a1, круг 3).
 *
 * Панель графа строит снимок соседей/связей один раз и не подписана на
 * мутации сама; после изменения состава рёбер (корзина, свойства-связи,
 * realtime) её кэш устаревает — метка корзины, чип «+N», подсказка и счётчик
 * шапки остаются прежними. Граф пересобирается ТОЛЬКО когда вызывающий уже
 * решил, что изменение видно на графе (см. `mini-graph-model`); зум/панорама
 * и позиции узлов переживают пересборку (`readMiniGraphView`).
 */
export function invalidateGraphTab(): void {
  invalidatePanes(['graph']);
}

/**
 * Drops the panes whose content depends on the owner's TYPE so they rebuild
 * from the current `ctx` on next activation (bug 6b757336; ошибка 786bcd69).
 *
 * A type change swaps the owner's property set and can add/remove the
 * type-template comment, so two cached tabs can no longer be trusted:
 *   * «Комментарий» (`main`) — sections are rebuilt against the new type
 *     (the template-comment create/read ordering of e477173f relies on it);
 *   * «Свойства» (`properties`) — the in-type table is resolved from the new
 *     type's effective property definitions (задача 8ab775d9 moved properties
 *     out of the «Комментарий» pane; before that they shared `main`, and the
 *     `main`-only invalidation silently left the old type's property set on
 *     screen — ошибка 786bcd69).
 *
 * The remaining tabs (attachments/chrono/links/graph/metadata) do not depend
 * on the type and keep their cache. Runs only on an actual type change, not on
 * every header save.
 */
function invalidateTypeDependentPanes(): void {
  invalidatePanes(['main', 'properties']);
}

/**
 * Перечитывает набор свойств открытого редактора, когда изменились
 * ОПРЕДЕЛЕНИЯ СВОЙСТВ типа показанной сущности (ошибка 74b94c26): таблица
 * «Свойства» держит эффективный набор привязок типа и всех предков, а
 * realtime-событие `property-definition.*`/локальная правка в редакторе типа
 * версию САМОЙ мысли не меняют — гейт редактора («владелец + слой + версия»)
 * такую правку не пропускает, и прежняя таблица живёт до смены сущности.
 *
 * Сбрасывается только вкладка «Свойства»: определения свойств не касаются
 * постоянного комментария («Комментарий» держит его CodeMirror, а его
 * разрушение — это bug 206e33a1 «Бессмысленное обновление редактора»).
 */
function invalidateDefinitionDependentPanes(): void {
  invalidatePanes(['properties']);
}

/**
 * Сбрасывает кэш вкладки «Вложения» после изменения набора вложений владельца
 * (ошибка 05bd8809: вставка картинки в комментарий увеличивала счётчик вкладки,
 * но её список оставался прежним до переоткрытия мысли).
 *
 * Изменение набора приходит кэш-путём слоя (G4 тех.проекта 269016e2): роутер
 * гасит ключ `attachments:@ownerType:@ownerId` на чужие события `attachment.*`,
 * локальные производители (вставка файла в поле markdown, «Назначить иконкой
 * мысли» из файла) зовут `invalidateQueries` того же ключа. Гейт по владельцу —
 * по префиксу ключа (см. подписку на инвалидации в `registerAllTabs`).
 *
 * Почему именно сброс кэша:
 *  * вкладка кэшируется в `builtPanes` и переживает переход на «Комментарий»;
 *    её собственный слушатель инвалидаций при отключении от DOM
 *    самоотписывается (защита от утечки, attachments.ts) и список не
 *    перечитывает — именно так появлялся устаревший список;
 *  * следующая активация собирает вкладку заново и читает список с сервера —
 *    вложение из вставки в комментарий видно сразу, без переоткрытия мысли.
 *
 * ПОКАЗАННУЮ вкладку не пересобираем: свой список она перечитывает на месте
 * тем же слушателем, а пересборка уничтожила бы встроенный просмотрщик-редактор
 * текстового вложения (CodeMirror) вместе с несохранённой правкой. Вкладка
 * вложений типонезависима, поэтому инвалидация точечная — «Комментарий» со
 * своим CodeMirror не затрагивается.
 */
function invalidateAttachmentsPanes(): void {
  if (shownTab === 'attachments') return;
  invalidatePanes(['attachments']);
}

// Правка реестрового свойства (ошибка 98aa0889) идёт тем же путём: сеть/слой
// фильтрует realtime-транспорт, гейт — по цепочке типов показанной сущности и
// спискам покрытия свойства-связи, сброс кэша — только «Свойства».

/**
 * Цепочка типов показанной сущности (сам тип + предки) для вида владельца
 * `ownerType`; `null` — сущности этого вида в редакторе нет. Мысль без типа
 * показывает свойства корневого типа (L21) — `typeChainOf` с `null` даёт его
 * цепочку.
 */
function shownTypeChainFor(ownerType: DefinitionOwner['ownerType']): ShownTypeChain | null {
  const ctx = renderCtx;
  if (ctx === null) return null;
  if ((ctx.ownerType === 'thought' ? 'thought_type' : 'link_type') !== ownerType) return null;
  // Каталоги разные по типу — цепочка каждого вида считается своим вызовом.
  if (ownerType === 'thought_type') {
    const chain = typeChainOf(store.state.thoughtTypes, ctx.thought?.type_id ?? null);
    return { ownerType, ids: new Set(chain.map((t) => t.id)) };
  }
  const chain = typeChainOf(store.state.linkTypes, ctx.link?.type_id ?? null);
  return { ownerType, ids: new Set(chain.map((t) => t.id)) };
}

/** Применяет изменение определений свойств к открытому редактору: касается
 *  цепочки типов показанной сущности — вкладка «Свойства» перечитывается. */
function applyDefinitionChange(facts: DefinitionChangeFacts): void {
  const ctx = renderCtx;
  if (ctx === null) return;
  // Цепочка строится от показанной сущности; чужой вид владельца
  // (мысль ↔ связь) гейт отсекает сам.
  const shown = shownTypeChainFor(ctx.ownerType === 'thought' ? 'thought_type' : 'link_type');
  if (shown === null) return;
  if (!definitionChangeAffectsShown(facts, shown)) return;
  invalidateDefinitionDependentPanes();
}

/**
 * Применяет изменение ТИПА показанной сущности (ошибки 94b28014 — тип мысли,
 * 34a9ef10 — тип связи).
 *
 *  - смена родителя (`setChanged`) сдвигает наследование — таблица «Свойства»
 *    перечитывается; свой тип сущности по-прежнему валиден, и набор резолвит
 *    сервер (вкладка запрашивает определения по нему). У связи вкладки
 *    «Свойства» нет, поэтому там смена родителя видимого эффекта не имеет:
 *    вид линии резолвится по цепочке (`resolveLinkTypeVisual`) на каждом
 *    построении списка выбора типа и диалога оформления (палитра);
 *  - удаление типа (`deleted`) — {@link markTypeDeleted} уже отметил его как
 *    исчезнувший, поэтому вкладка прочитает набор по корневому типу (L21), а не
 *    по удалённому; если удалён СОБСТВЕННЫЙ тип показанной сущности, её нужно
 *    перечитать (см. {@link refreshShownEntityAfterTypeDetach});
 *  - правка подписи/оформления (`visualChanged`) видна в шапке редактора — она
 *    резолвит значок, цвета и подпись типа по цепочке типов; пересобирается
 *    только шапка, кэш вкладок (и CodeMirror «Комментария») не трогается.
 */
function applyTypeChange(facts: TypeChangeFacts): void {
  const ctx = renderCtx;
  if (ctx === null || !typeChangeAffectsShown(facts)) return;
  const ownTypeId = ctxTypeId(ctx);
  // Удалён собственный тип показанной сущности: сервер отвязал саму сущность
  // (`type_id = NULL`, `version + 1`), но события о ней не прислал — снимок в
  // store устарел, и шапка (после перезагрузки каталога) показала бы сырой id
  // исчезнувшего типа вместо «без типа».
  if (facts.deleted && ownTypeId !== null && ownTypeId === facts.owner.ownerId) {
    refreshShownEntityAfterTypeDetach();
  }
  if (facts.setChanged) invalidateDefinitionDependentPanes();
  // Шапка резолвит подпись и оформление типа из КАТАЛОГА типов, а он приезжает
  // в store асинхронно (realtime-ui перечитывает его этим же событием):
  // перерисовка сразу после применения фактов повторила бы прежний вид. Ждём
  // тот же перезапрос (параллельные вызовы делят один запрос) — `setChanged`
  // и пометка удалённого типа применены выше и от каталога не зависят.
  if (facts.visualChanged) void reloadTypeCatalogues().then(() => repaintEditorHeader());
}

/**
 * Касается ли изменение типа показанной сущности: изменённый тип обязан быть в
 * цепочке её типов (сам тип или предок). Дополнительно сверяется СОБСТВЕННЫЙ
 * тип сущности: при удалении типа каталог store ещё может его содержать
 * (перезагружается асинхронно), и цепочка на момент события строится по
 * устаревшему каталогу.
 */
function typeChangeAffectsShown(facts: TypeChangeFacts): boolean {
  const ctx = renderCtx;
  if (ctx === null) return false;
  const shown = shownTypeChainFor(facts.owner.ownerType);
  if (shown === null) return false;
  return shown.ids.has(facts.owner.ownerId) || ctxTypeId(ctx) === facts.owner.ownerId;
}

/**
 * Локальная правка/удаление типа ЭТИМ клиентом (ошибки 8dd5dfed, 7dfad7d4,
 * канал `lib/type-definitions.ts` → `onTypeChanged`): производитель уведомляет
 * подписчиков после того, как сам перечитал каталог типов, поэтому шапка
 * перерисовывается сразу и по свежим данным — в отличие от realtime-пути
 * ({@link applyTypeChange}), который обновлённого каталога дожидается. Состав
 * реакции тот же, кроме этого ожидания: смена родителя перечитывает
 * «Свойства», удаление собственного типа перечитывает отвязанную сущность,
 * правка оформления перерисовывает шапку.
 */
function applyLocalTypeChange(facts: TypeChangeFacts): void {
  const ctx = renderCtx;
  if (ctx === null || !typeChangeAffectsShown(facts)) return;
  const ownTypeId = ctxTypeId(ctx);
  // Удалён собственный тип показанной сущности: сервер отвязал саму сущность
  // (`type_id = NULL`, `version + 1`) без отдельного события о ней — снимок в
  // store устарел (см. {@link refreshShownEntityAfterTypeDetach}).
  if (facts.deleted && ownTypeId !== null && ownTypeId === facts.owner.ownerId) {
    refreshShownEntityAfterTypeDetach();
  }
  if (facts.setChanged) invalidateDefinitionDependentPanes();
  if (facts.visualChanged) repaintEditorHeader();
}

/**
 * Перечитывает с сервера сущность, у которой удалили её СОБСТВЕННЫЙ тип
 * (ошибки 94b28014, 34a9ef10). Удаление типа отвязывает ссылающиеся мысли и
 * связи серверным `type_id = NULL` с бампом версии, но отдельных событий
 * (`thought.updated` / `link.updated`) на каждую из них не шлёт: сервер
 * сообщает только о самом типе. Сущность, показанная из `editorTarget`,
 * держится в store снимком и фокус-рефрешем не обновляется, поэтому её
 * перечитываем сами — свежие `type_id` и `version` (версия важна и для
 * следующего сохранения с `If-Match`). Мысль в фокусе (без `editorTarget`)
 * обновляет штатный `refreshFocus` по тому же событию (realtime-ui), поэтому
 * здесь не трогается.
 */
function refreshShownEntityAfterTypeDetach(): void {
  const networkId = store.state.networkId;
  const target = store.state.editorTarget;
  if (networkId === null || target === null) return;
  if (target.kind === 'link') {
    void etn.links
      .get(networkId, target.id)
      .then((link) => {
        const live = store.state.editorTarget;
        if (live !== null && live.kind === 'link' && live.id === link.id) {
          store.update({ editorTarget: { kind: 'link', id: link.id, link } });
        }
      })
      .catch(() => undefined);
    return;
  }
  void etn.thoughts
    .get(networkId, target.id)
    .then((thought) => {
      const live = store.state.editorTarget;
      if (live !== null && live.kind === 'thought' && live.id === thought.id) {
        store.update({
          editorTarget: { kind: 'thought', id: thought.id, thought },
          structuresActiveThought: thought,
          structuresActiveThoughtId: thought.id,
        });
      }
    })
    .catch(() => undefined);
}

/**
 * Перерисовывает шапку редактора тем же путём, что и сохранение поля сущности
 * (`patchHeader`): заново резолвятся значок, цвета и подпись типа из цепочки
 * типов каталога. Кэш вкладок при этом не сбрасывается — оформление типа их
 * содержимого не меняет. Живую сущность берём из store, а не из `renderCtx`:
 * событие могло прийти между обновлениями store.
 */
function repaintEditorHeader(): void {
  const prev = renderCtx;
  if (headerEl === null || prev === null) return;
  const live = currentEditorContext();
  if (live === null || live.ownerType !== prev.ownerType || live.ownerId !== prev.ownerId) return;
  patchHeader(live);
}

/**
 * Метка корзины в заголовке панели редактора (задача ff991fb2, 0.8.2).
 *
 * Помеченную мысль можно открыть явной навигацией (wiki-ссылка, deep-link) и
 * при выключенной настройке «Показывать содержимое корзины»: ссылки не должны
 * умирать молча. Поэтому у признака есть команды — клик открывает тот же
 * диалог восстановления/удаления, что на карте (`openThoughtDeleteDialog`).
 *
 * Импорт ленивый: `trash.ts` статически тянет `editor.ts` (`reflectThoughtUpdate`),
 * статический импорт замкнул бы цикл.
 */
function buildTrashTitleMark(thought: Thought): HTMLElement {
  const mark = el('button', 'editor-trash-mark') as HTMLButtonElement;
  mark.type = 'button';
  mark.append(svgIcon('trash', 14));
  setTooltip(mark, t('editor.thoughtTrashClickRestoreDelete'));
  mark.addEventListener('click', (event) => {
    event.stopPropagation();
    const networkId = store.state.networkId;
    if (networkId === null) return;
    void import('../trash.js').then(({ openThoughtDeleteDialog }) =>
      openThoughtDeleteDialog(networkId, { id: thought.id, title: thought.title }),
    );
  });
  return mark;
}

/** Updates the panel title text + trash marker for the current context. */
function updateTitleEl(ctx: EditorContext | null): void {
  if (titleEl === null) return;
  // Владелец панели для правил видимости палитры (задача 8572ef40): команды
  // редактора мысли не должны попадать в палитру редактора связи — там другой
  // набор вкладок и этих команд нет. Признак ставится в единственной точке, где
  // известен контекст панели.
  if (host !== null) host.dataset['editorOwner'] = ctx === null ? '' : ctx.ownerType;
  clear(titleEl);
  if (ctx !== null && ctx.ownerType === 'thought' && ctx.thought?.marked_for_deletion === true) {
    titleEl.append(buildTrashTitleMark(ctx.thought));
  }
  titleEl.append(
    ctx === null ? '' : ctx.ownerType === 'link' ? t('editor.link') : t('editor.thought'),
  );
}

/**
 * Builds the header for the current context — the real header when the entity
 * is loaded, the lightweight loading placeholder otherwise. Shared by the full
 * rebuild and by {@link replaceHeader} so both render the same shape.
 *
 * The loading placeholder matters for a freshly-targeted thought whose full
 * entity has not arrived yet (`etn.thoughts.get` in flight): the icon slot
 * shows a preloader instead of the previous thought's icon, and the id sits in
 * the title placeholder. Mirrors the real header's top-row structure so the
 * swap to the loaded header is visually seamless (no height jump, no extra
 * row).
 */
function buildHeaderFor(ctx: EditorContext): HTMLElement {
  if (ctx.ownerType === 'thought' && ctx.thought !== null) return buildThoughtHeader(ctx.thought);
  if (ctx.ownerType === 'link' && ctx.link !== null) return buildLinkHeader(ctx.link);
  if (ctx.ownerType === 'thought') return buildThoughtHeaderLoading(ctx.ownerId);
  return buildLinkHeaderLoading(ctx.ownerId);
}

/**
 * Replaces just the header — the small, cheap, effectively stateless part of
 * the editor — and leaves the tab bar, the pane cache and their DOM (in
 * particular the comment's CodeMirror instance, scroll position and collapsed
 * groups) untouched. Used for a version-only change of the SAME loaded entity
 * (bug 6b757336) and, through {@link renderRetarget}, for an entity switch that
 * keeps the skeleton (task 90b2256e). Deliberately does NO pane invalidation:
 * the caller decides what stale content to drop.
 */
function replaceHeader(ctx: EditorContext): void {
  if (scrollBox === null || headerEl === null) return;
  // Body-mounted widgets (entity-combo type dropdowns) anchored to the OLD
  // header nodes must close before those nodes are replaced.
  window.dispatchEvent(new Event('etn:editor-rebuild'));

  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const refocus = activeEl !== null && headerEl.contains(activeEl) ? activeEl : null;

  renderCtx = ctx;
  updateTitleEl(ctx);

  const newHeader = buildHeaderFor(ctx);
  scrollBox.replaceChild(newHeader, headerEl);
  headerEl = newHeader;

  if (refocus !== null) restoreEditorFocus(refocus, scrollBox);
}

/**
 * Patches the editor for a change of the SAME entity (bug 6b757336): replaces
 * just the header and, on a type change, drops the type-dependent panes so
 * they rebuild from the current context (ошибка 786bcd69). Every other header
 * field (title/synonyms/icon/active/style) leaves the property set and the
 * comment untouched, so no pane invalidation happens for them — the comment's
 * CodeMirror must survive (bug 206e33a1).
 */
function patchHeader(ctx: EditorContext): void {
  const prevCtx = renderCtx;
  replaceHeader(ctx);
  const typeChanged = prevCtx !== null && ctxTypeId(prevCtx) !== ctxTypeId(ctx);
  if (typeChanged) invalidateTypeDependentPanes();
}

/**
 * Type id of the entity the context shows (`null` — untyped or no entity):
 * part of the render signature and of the store-gate key (ETN error 94b28014).
 */
function ctxTypeId(ctx: EditorContext): string | null {
  if (ctx.ownerType === 'thought') return ctx.thought?.type_id ?? null;
  return ctx.link?.type_id ?? null;
}

/** Whether the context's full entity is loaded (not a loading placeholder). */
function ctxLoaded(ctx: EditorContext | null): boolean {
  if (ctx === null) return false;
  return ctx.ownerType === 'thought' ? ctx.thought !== null : ctx.link !== null;
}

/**
 * Authorship stamp of the context's loaded entity (`updated_at_ms`/`updated_at`
 * and `updated_by`). Part of both the render signature and the store-subscribe
 * gate (ошибка 46867a36): a property-value write updates the owner's authorship
 * WITHOUT bumping its version, so the version legs alone would swallow the
 * fresh metadata.
 */
function ctxAuthorshipStamp(ctx: EditorContext): string {
  const entity = ctx.ownerType === 'thought' ? ctx.thought : ctx.link;
  if (entity === null || entity === undefined) return '';
  const updatedAt = entity.updated_at_ms ?? entity.updated_at ?? '';
  const updatedBy = entity.updated_by ?? '';
  return `${updatedAt}|${updatedBy}`;
}

/**
 * Shape key of the header for a context: same owner kind + same type (or both a
 * loading placeholder) means the field set is identical, so the header can be
 * retargeted in place instead of rebuilt (task 90b2256e). A loaded entity and a
 * placeholder never share a shape — their headers are structurally different.
 */
function headerShapeOf(ctx: EditorContext): string {
  return `${ctx.ownerType}|${ctxLoaded(ctx) ? (ctxTypeId(ctx) ?? '') : '@loading'}`;
}

/**
 * Retargets the LIVE header to another entity of the same shape, updating field
 * values in place (task 90b2256e). Returns `false` when no compatible live
 * header exists — the caller then rebuilds it with {@link replaceHeader}.
 *
 * Body-mounted widgets (entity-combo dropdowns) anchored to the old values are
 * closed first; the header nodes themselves survive, so a field focused across
 * the switch keeps its node and its focus.
 */
function retargetHeader(ctx: EditorContext): boolean {
  if (headerRetarget === null || headerShapeKey === null) return false;
  if (headerShapeKey !== headerShapeOf(ctx)) return false;
  if (scrollBox === null || headerEl === null) return false;
  window.dispatchEvent(new Event('etn:editor-rebuild'));
  renderCtx = ctx;
  updateTitleEl(ctx);
  headerRetarget(ctx);
  return true;
}

/**
 * Renders the editor for the current target (signature-guarded).
 *
 * Three paths, cheapest first (задача 90b2256e). The skeleton — panel title,
 * position button, tab bar with its buttons, pane host and the overflow
 * machinery — is built once by {@link renderFull} and then reused:
 *
 *  • same open entity, new version → {@link retargetHeader} in place (header
 *    nodes survive, values only; ошибка e75e66c8); the same-entity path falls
 *    back to {@link patchHeader} (header rebuilt, tab cache kept) only when the
 *    header shape changed — a type change (spot-обновление шапки, not a full
 *    rebuild);
 *  • another entity of the SAME kind/dock, or the loading→loaded transition →
 *    {@link renderRetarget} (header + tab CONTENT rebuilt, skeleton kept);
 *  • another entity of the same kind whose full payload has not arrived yet
 *    (the target id was set ahead of `etn.thoughts.get`) → HOLD: the previous
 *    loaded entity stays on screen untouched until the payload lands, then the
 *    single retarget runs (error 253505a6 — no loading-placeholder teardown);
 *  • another kind/dock/layer, or no skeleton yet → {@link renderFull}.
 *
 * The dock position and the session layer stay in the identity signature
 * (6b757336, dc4e0c07): a dock move rebuilds the panel, and a layer switch must
 * re-read shadowed properties. The entity's TYPE belongs to `fullSignature`
 * only (94b28014): a server-side detach changes `type_id` without bumping the
 * version, and the header plus the «Свойства» set must follow it — but a type
 * change on the SAME entity must not tear the panel down: the same-owner branch
 * of {@link render} sees the shape mismatch in {@link retargetHeader} and
 * rebuilds only the header via {@link patchHeader} with type-dependent pane
 * invalidation (206e33a1), so the type must NOT enter `identitySignature`. The
 * entity ID is likewise out
 * of `identitySignature` (90b2256e): switching to another thought of the same
 * kind must reuse the skeleton, not tear the panel down.
 */
async function render(): Promise<void> {
  if (host === null || scrollBox === null || positionButton === null || titleEl === null) return;

  // Третий вариант цели — карточка публикации (0.11.1, ADR eb687eea). Она
  // рисуется отдельным модулем `publication-card.ts` в том же хосте панели;
  // канв-специфичные механики редактора (история, halo, выделение) не
  // применяются — их отключает `currentEditorContext()` (возвращает null).
  const pubTarget = store.state.editorTarget;
  if (pubTarget !== null && pubTarget.kind === 'publication') {
    // Версия публикации в подписи НЕ участвует (ошибка 82aada28): карточка
    // хранит актуальный снимок сама и обновляется на месте, а смена версии на
    // каждом сохранении пересобирала бы панель и теряла фокус.
    const pubSignature = `publication|${pubTarget.id}|${store.state.editorPosition}`;
    if (pubSignature !== lastPublicationSignature) {
      // Хост очищаем только при ВХОДЕ в карточку публикации. Переключение
      // публикация→публикация идёт переадресацией внутри уже стоящего узла
      // (`showPublicationTarget` → `retargetPublicationCard`), панель не мигает
      // (замечание 7 приёмки 5de0332d).
      const entering = lastPublicationSignature === '';
      lastPublicationSignature = pubSignature;
      if (entering) emptyChildren(scrollBox);
      // Карточка публикации рисуется отдельным модулем и НЕ является контекстом
      // мысли/связи: гасим кэш последней отрисованной сущности и `renderCtx`.
      // Иначе при переходе от карточки к мысли дешёвый гейт store-подписки
      // (`liveRenderedKey`) может счесть мысль «уже отрисованной» и пропустить
      // перерисовку — панель остаётся карточкой, а `focusEditorComment`
      // навсегда ждёт поле комментария (замечание 2 приёмки 5de0332d).
      liveRenderedKey = null;
      renderCtx = null;
    }
    titleEl.textContent = t('publication.card.title');
    showPublicationTarget({ scrollBox }, pubTarget.id, pubTarget.publication);
    return;
  }
  if (lastPublicationSignature !== '') {
    // Уходим с карточки публикации на мысль/связь: отпустить её подписки,
    // очистить хост и сбросить подписи, чтобы следующий render пошёл полным
    // путём.
    lastPublicationSignature = '';
    lastSignature = '';
    lastIdentitySignature = '';
    disposePublicationCard();
    emptyChildren(scrollBox);
  }

  const ctx = currentEditorContext();

  const layerId = store.state.currentLayer?.id ?? '';
  const identitySignature =
    ctx === null ? 'null' : `${ctx.ownerType}|${store.state.editorPosition}|${layerId}`;
  const fullSignature =
    ctx === null
      ? 'null'
      : `${identitySignature}|${ctx.ownerId}|${ctx.thought?.version ?? ''}|${ctx.link?.version ?? ''}|${ctxTypeId(ctx) ?? ''}|${ctxAuthorshipStamp(ctx)}`;
  if (fullSignature === lastSignature) {
    // Цель та же: дешёвый путь. Отложенный переход (задача 3054fe86) обязан
    // примениться и здесь — например, повторный клик по тому же свойству.
    applyPendingEditorReveal(ctx);
    applyPendingAttachmentAdd(ctx);
    return;
  }

  const prevCtx = renderCtx;
  const identitySame = identitySignature === lastIdentitySignature;
  const skeletonLive = headerEl !== null && tabBarEl !== null && paneHostEl !== null;
  const sameOwner =
    ctx !== null &&
    prevCtx !== null &&
    ctx.ownerType === prevCtx.ownerType &&
    ctx.ownerId === prevCtx.ownerId;

  // A thought→thought switch through `openThoughtInEditor` (canvas click,
  // kbd-nav, links tab, mini-graph, value-editor): the target id arrives
  // BEFORE the full entity (`etn.thoughts.get` in flight). Do NOT tear the
  // header and the panes down into a loading placeholder and rebuild them
  // again when the entity lands — that double rebuild is the "editor clears
  // and redraws on every cloud click" jitter of error 253505a6, while the
  // structures/chronicle views (which pass the already-fetched entity) stay
  // smooth. Keep the previously shown loaded entity on screen, exactly as
  // those views do while they fetch the target themselves; the store tick
  // that delivers the entity re-enters `render()` and retargets ONCE (in
  // place when the type matches, via `replaceHeader` otherwise). The render
  // signatures are deliberately NOT advanced here, so that delivery is not
  // swallowed by the "nothing changed" fast path.
  const awaitingSameKindEntity =
    identitySame &&
    skeletonLive &&
    ctx !== null &&
    !ctxLoaded(ctx) &&
    prevCtx !== null &&
    ctxLoaded(prevCtx) &&
    ctx.ownerType === prevCtx.ownerType;
  if (awaitingSameKindEntity) return;

  lastSignature = fullSignature;
  lastIdentitySignature = identitySignature;
  // Remember the live open entity so the cheap store-subscribe gate in
  // `mountEditor` can skip unrelated updates (canvas-only state, indicators,
  // pin list, etc.). Cleared here on every rebuild so the next store tick
  // re-reads the live context. The `layerId` leg is what makes a layer
  // switch force a rebuild (ETN error dc4e0c07) — same thought in two
  // layers is still a different render target for the editor.
  liveRenderedKey =
    ctx === null
      ? null
      : {
          ownerId: ctx.ownerId,
          layerId: store.state.currentLayer?.id ?? null,
          version:
            ctx.ownerType === 'thought' ? (ctx.thought?.version ?? '') : (ctx.link?.version ?? ''),
          typeId: ctxTypeId(ctx),
          authorship: ctxAuthorshipStamp(ctx),
        };

  if (ctx === null || !identitySame || !skeletonLive) {
    renderFull(ctx);
    return;
  }
  // A change of the SAME open entity (version bump, server-side type detach):
  // retarget the LIVE header in place when its shape (owner kind + type) is
  // unchanged — nodes/inputs survive the update (ошибка e75e66c8: «поля
  // редактора мысли мигают при обновлении»). A type change (shape mismatch)
  // rebuilds the header and drops the type-dependent panes. The tab cache — and
  // with it the comment's CodeMirror — survives either way (bug 6b757336 /
  // 206e33a1). `headerEl`/`tabBarEl`/`paneHostEl` are non-null here by
  // `skeletonLive`, and `mountEditor` resets them on every (re)mount, so they
  // can only belong to the CURRENT `scrollBox` — no DOM containment check.
  if (sameOwner && ctxLoaded(prevCtx) && ctxLoaded(ctx)) {
    if (!retargetHeader(ctx)) patchHeader(ctx);
    refreshMetadataPane(ctx);
    refreshLinksPane(ctx);
    applyPendingEditorReveal(ctx);
    applyPendingAttachmentAdd(ctx);
    return;
  }
  // Another entity of the same kind, or the loading→loaded transition of the
  // same target: reuse the skeleton, rebuild only the content.
  renderRetarget(ctx);
}

/**
 * Switches the editor to ANOTHER entity of the same kind WITHOUT tearing down
 * the skeleton (задача 90b2256e): the panel title, position button, tab bar,
 * its buttons, the pane host and the overflow machinery are entity-independent
 * and stay in place. Only the header and the tab CONTENT change.
 *
 * Also used for the loading→loaded transition of the same target: the skeleton
 * was already built from the loading placeholder by `renderFull`, so the card
 * is no longer rebuilt twice (loading, then loaded). A same-shape header is
 * retargeted in place; a placeholder's header is structurally different and is
 * rebuilt. Built panes are retargeted in place (hook) or rebuilt inside their
 * existing node, never dropped from the cache.
 *
 * Scroll is NOT preserved here — a different entity is different content and
 * there is nothing to anchor to (see the module doc). The reset happens on the
 * reused `scrollBox`, so the panel does not "flash" while doing it.
 */
function renderRetarget(ctx: EditorContext): void {
  if (scrollBox === null) return;
  // Отложенный выбор записи принадлежит ОТКРЫВАЕМОЙ мысли (задача 666d1d00):
  // при переходе на другого владельца он не протекает в чужой «Дневник».
  // Переход loading→loaded ТОЙ ЖЕ мысли выбор сохраняет — панель, собранная до
  // доставки payload, его ещё не применяла; применяет сборка из загруженного
  // контекста (этот же retarget её и делает).
  resetPendingRecord(ctx.ownerId);
  // Другая сущность — другая память входа (требование c3aeba74).
  tabEntryMemory.clear();
  // A new binding for the reused tab strip: bump the epoch so any count loader
  // still in flight for the PREVIOUS entity drops its result (task 90b2256e).
  renderEpoch += 1;
  // A pane field focused in the old content must get the focus back on the
  // freshly built field (same marker classes); a header field is handled by
  // `replaceHeader` itself.
  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const refocus = activeEl !== null && scrollBox.contains(activeEl) ? activeEl : null;

  const prevCtx = renderCtx;
  const typeChanged = prevCtx !== null && ctxTypeId(prevCtx) !== ctxTypeId(ctx);

  // Same-shape headers are retargeted in place (fields reused); a different
  // shape (kind/type change, loading→loaded) is rebuilt as before.
  if (!retargetHeader(ctx)) replaceHeader(ctx);

  // A type change swaps the owner's property set — the type-dependent panes
  // legitimately rebuild from the new context (bug 786bcd69). Panes that do not
  // depend on the type keep their cache and are retargeted in place below.
  if (typeChanged) invalidateTypeDependentPanes();
  retargetBuiltPanes(ctx);

  refreshTabCounts(ctx);
  displayTab(shownTab);
  applyPendingEditorReveal(ctx);
  applyPendingAttachmentAdd(ctx);

  // Different entity → different content: no scroll to preserve.
  scrollBox.scrollTop = 0;

  reflowOverflow?.();
  if (refocus !== null) restoreEditorFocus(refocus, scrollBox);
}

/**
 * Binds the content of the built tab panes to the new owner WITHOUT dropping
 * the pane cache (task 90b2256e, круг 1): resetting `builtPanes` on an entity
 * switch destroyed the «Свойства» table and the keyed reconciliation never ran
 * in the target scenario. A tab that registered a {@link registerTabRetarget}
 * hook updates its content in place (живут строки по ключам, открытые редакторы
 * значений и фокус); the SHOWN tab without a hook rebuilds its content inside
 * the SAME pane node now; a hidden one is only marked {@link stalePanes} and
 * rebuilds in its own node on next activation — no eager fetch/build, and the
 * pane identity survives either way.
 */
function retargetBuiltPanes(ctx: EditorContext): void {
  for (const [id, pane] of [...builtPanes]) {
    const hook = tabRetargets.get(id);
    // `false` — хук отказался (например, `links` для владельца-мысли):
    // применяем прежний путь вкладки без хука.
    if (hook !== undefined && hook(pane, ctx) !== false) {
      continue;
    }
    // The shown tab must update now; a hidden one is only marked stale and
    // rebuilds in its own node on next activation (no eager fetch/build).
    if (id === shownTab) {
      pane.replaceChildren(...buildTabPane(id).children);
      stalePanes.delete(id);
    } else {
      stalePanes.add(id);
    }
  }
}

/**
 * Обновляет построенную вкладку «Метаданные» на месте при изменении ТОЙ ЖЕ
 * открытой сущности (ошибка 46867a36). Локальное сохранение заголовка/типа/
 * полей связи поднимает версию, а запись значения свойства и свежее авторство
 * из ответа/фокуса — подпись авторства; обе дороги приходят в ветку той же
 * сущности `render()`. Остальные панели не трогаются: строки свойств, поле
 * комментария и прочие вкладки живут в своём кэше без пересборки.
 */
function refreshMetadataPane(ctx: EditorContext): void {
  const pane = builtPanes.get('metadata');
  if (pane === undefined) return;
  tabRetargets.get('metadata')?.(pane, ctx);
}

/**
 * Обновляет построенную вкладку «Мысли» редактора связи при изменении ТОЙ ЖЕ
 * открытой связи (ошибка 2ad817d8): внешний `link.updated` с
 * `source_id`/`target_id` патчит снимок `editorTarget.link` и поднимает версию,
 * но вкладка держит концы в слотах сборки. Хук `links` перецеливает концы на
 * месте (скрытая вкладка копит dirty до показа); владелец-мысль сюда не
 * попадает — «Упоминания» живут своей realtime-подпиской.
 */
function refreshLinksPane(ctx: EditorContext): void {
  if (ctx.ownerType !== 'link' || ctx.link === null) return;
  const pane = builtPanes.get('links');
  if (pane === undefined) return;
  tabRetargets.get('links')?.(pane, ctx);
}

/**
 * Re-resolves the `(N)` badges of every counted tab for the given context and
 * reflows the tab strip once their (async) widths settle. Needed because the
 * tab bar is REUSED across entity switches (задача 90b2256e): its counters must
 * follow the new entity, and the counter width feeds the overflow layout.
 */
function refreshTabCounts(ctx: EditorContext): void {
  const epoch = renderEpoch;
  for (const [id, badge] of tabCountSpans) {
    const loader = tabCountLoaders.get(id);
    if (loader === undefined) continue;
    void Promise.resolve(loader(ctx)).then((n) => {
      // The strip may have been retargeted to another entity while this loader
      // was in flight — a stale count must not overwrite the new entity's badge.
      if (epoch !== renderEpoch) return;
      if (n === undefined) {
        badge.classList.add('hidden');
        reflowOverflow?.();
        return;
      }
      if (!badge.isConnected) return;
      badge.textContent = `(${n})`;
      badge.classList.remove('hidden');
      reflowOverflow?.();
    });
  }
}

/**
 * Full teardown + rebuild of the editor skeleton: used for the first render
 * after a (re)mount, a change of the entity KIND (мысль ↔ связь), a dock move,
 * a layer switch, or "no target". An entity switch of the same kind does NOT
 * come here — see {@link renderRetarget}.
 */
function renderFull(ctx: EditorContext | null): void {
  if (host === null || scrollBox === null || positionButton === null) return;
  // The strip is about to be rebuilt — drop the stale reflow hook until the
  // new one is in place.
  reflowOverflow = null;
  // A full rebuild rebinds every badge: in-flight count loaders of the previous
  // strip must not write into the new one (task 90b2256e).
  renderEpoch += 1;

  // --- full teardown + rebuild (different entity kind, dock move, or first load)

  // Panel title reflects what is selected (08-ui-spec.md §6.2). A thought in
  // the trash (S13) additionally shows the bright-red trash marker before the
  // word «Мысль» — the editor must state the trashed state explicitly, not
  // only the canvas badge.
  updateTitleEl(ctx);

  // Remember what had the focus: the rebuild destroys the old DOM, and a
  // field focused at that moment (e.g. the type picker reached by Tab from
  // the title) must get the focus back on the fresh render — otherwise the
  // caret is lost and its dropdown stays closed.
  const activeEl = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const refocus = activeEl !== null && scrollBox.contains(activeEl) ? activeEl : null;

  // Body-mounted widgets (entity-combo type dropdowns) must close before the old
  // DOM is destroyed — otherwise their fixed-position lists stay behind as
  // ghosts that neither Escape nor an outside click can dismiss (e.g. Tab
  // from an edited title into the type field opens the list, then a dock
  // move re-renders the editor).
  window.dispatchEvent(new Event('etn:editor-rebuild'));

  clear(scrollBox);
  // Каркас собран заново — цель входа прежних вкладок больше не на экране.
  tabEntryMemory.clear();
  tabCountSpans.clear();
  headerEl = null;
  tabBarEl = null;
  paneHostEl = null;
  // Teardown каркаса: отложенный выбор записи не переживает пересборку панели
  // (задача 666d1d00) — вкладка «Дневник» нового каркаса сделала бы авто-выбор,
  // а «призрачный» pending применился бы к другой сущности.
  resetPendingRecord();
  tabButtons = new Map();
  disposeAllPanes();
  builtPanes = new Map();
  // A fresh header is about to be built; the old retarget hook must not survive
  // (the builder re-registers it). Placeholders leave it null.
  headerRetarget = null;
  headerShapeKey = null;
  releaseHeaderLockSync();
  stalePanes = new Set();
  renderCtx = ctx;

  if (ctx === null) {
    const empty = div('editor-empty');
    empty.textContent = t('editor.selectThoughtLink');
    scrollBox.append(empty);
    return;
  }

  skeletonBuildCount += 1;
  headerEl = buildHeaderFor(ctx);
  scrollBox.append(headerEl);

  // --- tab bar (L7) ---------------------------------------------------------
  // Набор вкладок зависит от сущности: у связи — свои три, у мысли — полный.
  const tabs = tabsFor(ctx);
  const tabBar = div('editor-tabs');
  tabBarEl = tabBar;
  for (const def of tabs) {
    const tab = el('button', 'editor-tab') as HTMLButtonElement;
    tab.type = 'button';
    tab.append(span(def.title, 'editor-tab-title'));
    if (def.counted) {
      const badge = span('', 'editor-tab-count hidden');
      tab.append(badge);
      tabCountSpans.set(def.id, badge);
      const loader = tabCountLoaders.get(def.id);
      if (loader !== undefined) {
        const epoch = renderEpoch;
        void Promise.resolve(loader(ctx)).then((n) => {
          // The strip may have been retargeted while the count was in flight —
          // a stale loader must not write into the new entity's badge.
          if (epoch !== renderEpoch) return;
          if (n !== undefined && tab.isConnected) {
            badge.textContent = `(${n})`;
            badge.classList.remove('hidden');
            // Счётчик расширил кнопку — раскладка по содержимому должна узнать
            // об этом (иначе вкладка останется обрезанной или зря скрытой).
            // Вызов асинхронный: к этому моменту `reflowEditorOverflow` уже
            // определён ниже в этой же сборке редактора.
            reflowEditorOverflow();
          }
        });
      }
    }
    tab.addEventListener('click', (event) => {
      activateEditorTab(def.id);
      // Tab+Enter/Space на кнопке вкладки (замечание заказчика 2026-11-28,
      // задача 9f500b76): вкладка открывается, а фокус уходит на её первый
      // элемент — на кнопке вкладки он не остаётся. Ветка только для
      // клавиатурной активации: у неё `detail === 0` и кнопка в фокусе;
      // программный `.click()` (переходы редактора) фокус не перехватывает,
      // указатель — тоже (своя ветка ниже по DOM-порядку не нужна).
      if (event.detail === 0 && document.activeElement === tab) {
        focusFirstElementInActivePane();
      }
    });
    tabButtons.set(def.id, tab);
    tabBar.append(tab);
  }

  // Кнопка `[▾N]` для табов, не поместившихся в строку. По умолчанию скрыта
  // через атрибут `hidden=true`; `recomputeOverflow` сбрасывает его, когда
  // что-то не влезает. CSS-класс `hidden` НЕ ставим — общий
  // `.hidden { display: none !important }` (styles.css) принудительно прячет
  // элемент по классу и перебивает `hidden=false`, из-за чего кнопка остаётся
  // невидимой даже когда `recomputeOverflow` уже решил её показать (баг
  // проявился в DevTools: `class="tab-overflow hidden" hidden=""` при
  // `textContent="▾3"`).
  const overflowBtn = el('button', 'tab-overflow') as HTMLButtonElement;
  overflowBtn.type = 'button';
  overflowBtn.hidden = true;
  tabBar.append(overflowBtn);

  // Следим за шириной контейнера: при ресайзе окна / панели переразмечаем
  // видимый набор и текст кнопки.
  const stripElements: StripElements<EditorTabDef> = {
    root: tabBar,
    visible: Array.from(tabButtons.values()),
    hidden: [],
    reserveButton: null,
    overflowButton: overflowBtn,
  };
  // Один раз вешаем обработчик клика через `buildOverflowButton` — он делает
  // `cloneNode + replaceWith`, после чего оригинальная нода отсоединена.
  // Дёргать его в observer нельзя: ссылка `overflowBtn` после первого вызова
  // указывает на отсоединённую ноду, второй вызов привязал бы обработчик к
  // невидимому клону. Observer ограничиваем только пересчётом раскладки —
  // `recomputeOverflow` сам обновляет видимость и текст `[▾N]`.
  function reflowEditorOverflow(): void {
    // Раскладка по содержимому: ширина кнопки — по заголовку (см.
    // EDITOR_TAB_MIN_W_PX). Счётчик «(N)» приходит асинхронно и расширяет
    // кнопку — его загрузчик выше (см. `tabCountLoaders`) зовёт пересчёт
    // повторно. Объявлено функцией, а не константой: вызов из загрузчика идёт
    // из замыкания, заведённого раньше по коду.
    recomputeOverflow(stripElements, tabs, {
      kind: 'content',
      minWidth: EDITOR_TAB_MIN_W_PX,
    });
  }
  // Reusable hook for `renderRetarget` (task 90b2256e): the strip is now built,
  // so an entity switch can reflow it after the counters settle.
  reflowOverflow = reflowEditorOverflow;
  const overflowObserver = new ResizeObserver(reflowEditorOverflow);
  overflowObserver.observe(tabBar);
  // Первый маунт: `ResizeObserver` сработает только при изменении размера,
  // а табы могут уже не помещаться в момент открытия редактора. Прогоняем
  // разметку сразу, чтобы `▾N` появился без ресайза окна. `buildOverflowButton`
  // возвращает живую ноду-клона (исходная отсоединяется через replaceWith) —
  // сохраняем ссылку, чтобы последующие `recomputeOverflow` обновляли
  // именно DOM-кнопку. Передаём getter `() => stripElements.hidden`, а не
  // сам массив: на момент первого вызова tabBar ещё не в DOM, `clientWidth=0`
  // → recomputeOverflow early-return → `hidden=[]`. ResizeObserver потом
  // заполнит `hidden` реальными элементами, и обработчик должен читать их
  // на момент клика, а не пустой снимок из замыкания.
  reflowEditorOverflow();
  stripElements.overflowButton = buildOverflowButton(overflowBtn, () => stripElements.hidden, {
    // Строки `▾N` — пункты общего меню (`lib/menu.ts`): стрелки ↑/↓, Enter/Space,
    // ARIA-роли и закрытие по уходу фокуса приходят из одного места. Прежний
    // самодельный дропдаун клавиатурой не управлялся — заказчик сообщил
    // «стрелками по меню не переместиться» (задача c9961d7d).
    toMenuItem: (item) => menuAction(item.title, () => activateEditorTab(item.id)),
  });

  // --- tab panes (lazily built, cached for this render) ---------------------
  const paneHost = div('tab-pane-root');
  paneHostEl = paneHost;

  scrollBox.append(tabBar, paneHost);
  // Первый `reflowEditorOverflow` выше отработал на отсоединённой `tabBar`
  // (clientWidth=0 → early return). `ResizeObserver` должен вызвать свой
  // callback, когда `tabBar` получает реальный размер после append, но на
  // практике initial observe не всегда срабатывает синхронно в Electron —
  // гарантируем расчёт через `requestAnimationFrame`, иначе в узком окне
  // кнопка `▾N` появится с задержкой в кадр.
  requestAnimationFrame(reflowEditorOverflow);
  // Guarded initial draw: сохранённая вкладка, которой нет в наборе текущей
  // сущности (например «Хроника» у связи), уступает «Основному» — само
  // предпочтение в L4 не перезаписывается.
  displayInitialTab(tabs);
  applyPendingEditorReveal(ctx);
  applyPendingAttachmentAdd(ctx);

  if (refocus !== null) restoreEditorFocus(refocus, scrollBox);
}

/** Field classes the editor can refocus after a rebuild (specific, not generic). */
const REFOCUS_MARKERS = new Set([
  'editor-title-input',
  'synonyms-input',
  'entity-combo-input',
  'editor-icon-box',
  'md-field-area',
  'chrono-meta-input',
]);

/** Re-focuses the freshly built field that had the focus before the rebuild. */
function restoreEditorFocus(prev: HTMLElement, root: HTMLElement): void {
  const marker = [...prev.classList].find((c) => REFOCUS_MARKERS.has(c));
  if (marker === undefined) return;
  // The header fields live outside the tab panes; tab content matches within
  // the (single) active pane so a links-tab combobox does not steal the focus
  // from the header one (and vice versa).
  const pane = prev.closest('.tab-pane');
  const scope = pane !== null ? (root.querySelector<HTMLElement>('.tab-pane') ?? root) : root;
  const next = scope.querySelector<HTMLElement>(`.${marker}`);
  if (next === null || next.isConnected === false) return;
  if (next.classList.contains('hidden')) return;
  next.focus();
}

/** Селектор фокусируемых узлов тела вкладки (первый элемент при Tab+Enter). */
const PANE_FOCUSABLE_SELECTOR =
  'a[href], button, input, select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/**
 * Первый доступный фокусируемый узел активной вкладки редактора. Нужен
 * клавиатурной активации вкладки (Tab+Enter/Space): фокус переходит с кнопки
 * вкладки на её первый элемент (замечание заказчика 2026-11-28, задача
 * 9f500b76). Скрытые и `inert`-узлы пропускаются — Tab в них не ведёт.
 */
function focusFirstElementInActivePane(): void {
  const pane = paneHostEl?.querySelector<HTMLElement>(':scope > .tab-pane') ?? null;
  if (pane !== null) {
    for (const node of Array.from(pane.querySelectorAll<HTMLElement>(PANE_FOCUSABLE_SELECTOR))) {
      if (node.tabIndex < 0) continue;
      if (node.hasAttribute('disabled') || node.hasAttribute('inert')) continue;
      if (node.hidden || node.closest('.hidden') !== null || node.closest('[inert]') !== null) {
        continue;
      }
      node.focus();
      return;
    }
  }
  // У открывшейся вкладки нет остановок Tab — каретка остаётся на её кнопке,
  // чтобы Tab продолжал обход панели (ошибка 8358e821).
  tabButtons.get(shownTab)?.focus();
}

/**
 * Цель входа F6 в панель редактора (замечание заказчика 2026-11-28, задача
 * 9f500b76; память по вкладкам — требование c3aeba74, задача d4286655).
 * Экран передаёт колбэк панели (`declarePanel.firstFocusable`), сама панель
 * порядок ветвей не меняет. Порядок:
 *  1) память активной вкладки: позиция roving её контейнера (переживает
 *     перерисовку строк) или тот же живой узел на экране;
 *  2) тело свёрнутой группы, где был фокус → её заголовок;
 *  3) поле наименования;
 *  4) редактор связи без наименования → первый фокусируемый заголовок группы.
 * `null` — панель выберет первый фокусируемый узел своим порядком.
 */
export function editorPanelEntryTarget(): HTMLElement | null {
  if (scrollBox === null) return null;
  const pane = activeEditorPane();
  const memory = tabEntryMemory.get(shownTab) ?? null;
  if (memory !== null) {
    const remembered = rememberedEntryTarget(memory, pane);
    if (remembered !== null) return remembered;
  }
  const title = visibleEditorTitle();
  if (title !== null) return title;
  return firstGroupHeaderInPane(pane);
}

/** Тело активной вкладки редактора (первый `.tab-pane` хоста вкладок). */
function activeEditorPane(): HTMLElement | null {
  return paneHostEl?.querySelector<HTMLElement>(':scope > .tab-pane') ?? null;
}

/** Поле наименования мысли на экране (`null` — редактор связи или скрыто). */
function visibleEditorTitle(): HTMLElement | null {
  if (scrollBox === null) return null;
  const title = scrollBox.querySelector<HTMLElement>('.editor-title-input');
  if (title === null || title.isConnected === false) return null;
  if (title.hidden || title.closest('.hidden') !== null) return null;
  return title;
}

/** Узел на экране: подключён, не скрыт и не в `inert`-поддереве. */
function isEntryNodeVisible(node: HTMLElement): boolean {
  if (node.isConnected === false) return false;
  if (node.hidden === true) return false;
  if (node.closest('.hidden') !== null) return false;
  if (node.closest('[inert]') !== null) return false;
  if (node.closest('[aria-hidden="true"]') !== null) return false;
  return true;
}

/** Узел отключён: `disabled` или `aria-disabled` — остановкой Tab не является. */
function isEntryNodeDisabled(node: HTMLElement): boolean {
  return node.hasAttribute('disabled') || node.getAttribute('aria-disabled') === 'true';
}

/** Узел может принять вход: виден, не отключён и является остановкой Tab. */
function canEnterNode(node: HTMLElement | null): node is HTMLElement {
  return (
    node !== null &&
    isEntryNodeVisible(node) &&
    !isEntryNodeDisabled(node) &&
    node.tabIndex >= 0
  );
}

/** Корень группы с `groupId` в активной вкладке (свёрнутая группа тоже в DOM). */
function groupRootInPane(pane: HTMLElement | null, groupId: string): HTMLElement | null {
  if (pane === null) return null;
  for (const node of Array.from(pane.querySelectorAll<HTMLElement>('[data-group-id]'))) {
    if (node.getAttribute('data-group-id') === groupId) return node;
  }
  return null;
}

/** Первый фокусируемый заголовок группы активной вкладки (редактор связи). */
function firstGroupHeaderInPane(pane: HTMLElement | null): HTMLElement | null {
  if (pane === null) return null;
  for (const node of Array.from(pane.querySelectorAll<HTMLElement>('.group-header'))) {
    if (canEnterNode(node)) return node;
  }
  return null;
}

/**
 * Цель входа по памяти вкладки. Позиция roving восстанавливается у того же
 * контейнера (получает текущую строку и её Tab-стоп); живой узел входа
 * проверяется на экране; фокус из тела свёрнутой группы ведёт на её заголовок.
 * `null` — восстановить нечего, вызывающий откатывается к полю наименования.
 */
function rememberedEntryTarget(
  memory: EditorEntryMemory,
  pane: HTMLElement | null,
): HTMLElement | null {
  const roving = memory.roving;
  if (roving !== null && roving.root.isConnected !== false) {
    // Контейнер перерисован внутри той же вкладки: строка могла смениться, но
    // шапка/панель та же — принимаем любой живой корень.
    if (pane === null || pane.contains(roving.root)) {
      const restored = restoreNavRoving(roving.root, roving.token);
      if (canEnterNode(restored)) return restored;
    }
  }
  if (canEnterNode(memory.element)) return memory.element;
  if (memory.groupId !== null) {
    const groupRoot = groupRootInPane(pane, memory.groupId);
    const handle = groupRoot === null ? null : getGroupHandle(groupRoot);
    if (handle !== null && handle.collapsed() && canEnterNode(handle.header)) {
      return handle.header;
    }
  }
  return null;
}

/** id мысли, открытой в редакторе (override редактора, иначе фокус). */
function shownThoughtId(): string {
  const target = store.state.editorTarget;
  if (target !== null && target.kind === 'thought') return target.id;
  return store.state.focus?.focused.id ?? '';
}

/**
 * Поле постоянного комментария вкладки «Основное» у ОТРИСОВАННОЙ мысли
 * (`.main-tab .ui-comment .md-field`). Вкладка «Дневник» тоже несёт поле
 * комментария — тело записи (`chrono-tab.ts`), поэтому запрос ограничен
 * «Основным»: иначе готовность новой цели увидела бы чужое поле (задача
 * fd1ed139). Ступени ищутся по отдельности — одна простая форма селектора.
 */
function mainCommentField(): HTMLElement | null {
  if (scrollBox === null) return null;
  const mainTab = scrollBox.querySelector<HTMLElement>('.main-tab');
  if (mainTab === null) return null;
  const shell = mainTab.querySelector<HTMLElement>('.ui-comment');
  if (shell === null) return null;
  const field = shell.querySelector<HTMLElement>('.md-field');
  return field !== null && field.isConnected !== false ? field : null;
}

/**
 * Таблица записей вкладки «Дневник» (обёртка `.ui-table`) у отрисованной мысли:
 * текущий элемент входа «Перейти к дневнику текущей мысли», в том числе при
 * отсутствии записей — пустое состояние живёт ВНУТРИ видимой обёртки (решение
 * заказчика 2026-12-06, п. 5 DoD fd1ed139).
 */
function diaryTableOfRenderedThought(): HTMLElement | null {
  if (scrollBox === null) return null;
  const chrono = scrollBox.querySelector<HTMLElement>('.chrono-tab');
  if (chrono === null) return null;
  const table = chrono.querySelector<HTMLElement>('.ui-table');
  return table !== null && table.isConnected !== false ? table : null;
}

/** Что делает вход в редактор в момент готовности цели. */
interface EditorRevealHooks {
  /** Цель смонтирована у отрисованной мысли (поле/таблица). */
  ready: () => boolean;
  /** Показать вкладку/развернуть группу; `false` — сейчас не вышло, повторить. */
  activate: () => boolean;
  /** Поставить DOM-фокус на цель. */
  focus: () => void;
}

/**
 * Общее ожидание входа в редактор (задача fd1ed139, п. 4 и 7 DoD): тот же
 * порядок шагов, что у фокусировки постоянного комментария, — сверка ВЛАДЕЛЬЦА
 * отрисованной панели (`editor/comment-focus.ts`; дефекты холодной смены мысли
 * ea1b5f14/77cce0ba), затем активация вкладки/группы, затем готовность цели.
 * Ожидание идёт по состоянию панели: новый вход отменяется, когда редактор уже
 * ведёт к другой сущности (`cancelled`) — без молчаливого тайм-аута. `deadlineMs`
 * сохранён только для прежнего входа {@link focusEditorComment}: его публичное
 * поведение не меняется.
 */
function waitForEditorReveal(
  thoughtId: string,
  hooks: EditorRevealHooks,
  options: { deadlineMs?: number; cancelled?: () => boolean } = {},
): void {
  const deadline = options.deadlineMs === undefined ? null : Date.now() + options.deadlineMs;
  let activated = false;
  const tick = (): void => {
    if (scrollBox === null) return;
    if (options.cancelled?.() === true) return;
    // Владелец ОТРИСОВАННОЙ панели (не `editorTarget`): при холодной смене
    // мысли панель держит предыдущую сущность, пока грузится новая, и цель
    // старой мысли не должна приниматься за целевую (блокер 4 ea1b5f14).
    const renderedOwnerId =
      renderCtx !== null && renderCtx.ownerType === 'thought' ? renderCtx.ownerId : null;
    const step = commentFocusStep({
      renderedOwnerId,
      thoughtId,
      hasField: hooks.ready(),
      activated,
    });
    if (step === 'wait') {
      if (deadline === null || Date.now() < deadline) window.setTimeout(tick, 50);
      return;
    }
    if (step === 'activate') {
      if (hooks.activate()) activated = true;
      // Активация вкладки/группы могла пересобрать панель — даём тик и
      // перезапрашиваем цель уже у подтверждённой мысли.
      window.setTimeout(tick, 0);
      return;
    }
    hooks.focus();
  };
  window.setTimeout(tick, 0);
}

/**
 * Moves the caret into the permanent-comment field of the «Комментарий» tab —
 * the continuation after a type created from the header type picker was
 * applied (карточка ETN «Быстрое создание типа из поля ввода»): the user
 * goes on writing the comment. Activates the tab and expands the collapsed
 * comment group if needed, waits for the field to mount (the editor
 * re-render rebuilds the comment section, whose fetch is asynchronous) and
 * switches it into edit mode — CodeMirror mounts focused with the caret at
 * the end.
 *
 * Ожидание и активация — общее ядро {@link waitForEditorReveal}; прежний вход
 * сохраняет свой путь активации (клик по первой кнопке вкладки, запись
 * предпочтения) и предельное время ожидания.
 */
function focusEditorComment(
  thoughtId: string,
  findText?: string,
  selection?: MdSourceSelection,
  taskLine?: number,
): void {
  /** Поле, подтверждённое последней проверкой готовности. */
  let field: HTMLElement | null = null;
  waitForEditorReveal(
    thoughtId,
    {
      ready: () => {
        field = scrollBox?.querySelector<HTMLElement>('.ui-comment .md-field') ?? null;
        return field !== null && field.isConnected !== false;
      },
      activate: () => {
        if (scrollBox === null) return false;
        let activated = false;
        if (shownTab !== 'main') {
          // The first tab button is «Комментарий» — click reuses the regular lazy
          // pane activation instead of duplicating it here. Пока панель занята
          // карточкой публикации, кнопок вкладок нет — НЕ помечаем активацию
          // выполненной, чтобы повторить попытку после отрисовки мысли (иначе
          // вкладка «Свойства» не переключилась бы, задача 77cce0ba, п.3).
          const commentTab = scrollBox.querySelector<HTMLButtonElement>('.editor-tab');
          if (commentTab !== null) {
            activated = true;
            commentTab.click();
          }
        } else {
          activated = true;
        }
        // The comment group is the bottom section of the tab; when collapsed,
        // expand it (a click toggles — click only when persisted state says so).
        if (activated && store.state.collapsedGroups['permanent'] === true) {
          scrollBox
            .querySelector<HTMLElement>(
              '.main-tab > .group[data-group-id="permanent"] > .group-header',
            )
            ?.click();
        }
        return activated;
      },
      focus: () => {
        if (field === null) return;
        // step === 'focus': поле нужной мысли смонтировано. С точным диапазоном
        // — `focusMarkdownFieldSelection` сам включает правку и выделяет
        // переданный диапазон источника (двойной клик в ленте публикаций,
        // задача 59774016); с текстом — вход по вхождению (задача 189da39e);
        // без офсета — обычный вход в правку (каретка в конец).
        if (taskLine !== undefined) focusMarkdownFieldTaskLine(field, taskLine);
        else if (selection !== undefined) focusMarkdownFieldSelection(field, selection);
        else if (findText !== undefined && findText !== '') focusMarkdownFieldAt(field, findText);
        else editMarkdownField(field);
      },
    },
    { deadlineMs: 8000 },
  );
}

/**
 * Показывает скрытый настройкой редактор в последней видимой позиции
 * (`lastEditorPosition`, через `setEditorPosition`) до перехода команд
 * «Перейти в комментарий»/«Перейти к дневнику» (решение заказчика 2026-12-06,
 * п. 3 DoD fd1ed139). Экран не переключается.
 */
function showEditorIfHidden(): void {
  if (store.state.editorPosition !== 'hidden') return;
  void setEditorPosition(store.state.lastEditorPosition);
}

/**
 * Завершает штатным жестом незакрытые правки панели, если отрисована ДРУГАЯ
 * мысль, чем адресат перехода (п. 6 DoD fd1ed139). Текст правки уходит в запись
 * ДО смены сущности: пересборка панели под нового владельца потеряла бы поле
 * вместе с незаписанным текстом. Тем же жестом закрывается и правка тела записи
 * «Дневника» — класс дефекта общий.
 */
function finishOpenEditorEditsBeforeSwitch(thoughtId: string): void {
  if (renderCtx !== null && renderCtx.ownerType === 'thought' && renderCtx.ownerId === thoughtId) {
    return;
  }
  if (scrollBox === null) return;
  for (const field of scrollBox.querySelectorAll<HTMLElement>('.md-field--editing')) {
    commitMarkdownField(field);
  }
}

/**
 * Ожидание перехода ещё ведёт к этой мысли? Отмена по СОСТОЯНИЮ редактора:
 * пользователь открыл другую сущность или фокус ушёл — владелец, которого ждёт
 * цикл, уже не появится (п. 4 DoD fd1ed139 — ожидание без молчаливого
 * тайм-аута).
 */
function editorRevealStillWanted(thoughtId: string): boolean {
  const target = store.state.editorTarget;
  if (target !== null) return target.kind === 'thought' && target.id === thoughtId;
  return (store.state.focus?.focused.id ?? null) === thoughtId;
}

/**
 * «Перейти в комментарий» (задача fd1ed139, п. 3–4 DoD). Панельный уровень F6
 * снимает вызывающий (`app.ts`, тем же путём, что `jumpToPanel`). Здесь:
 * открывается мысль, при скрытом редакторе он показывается в последней видимой
 * позиции, вкладка «Основное» активируется каналом отображения БЕЗ записи
 * `EDITOR_ACTIVE_TAB` (разовый переход, прецедент `openRecordInEditor`),
 * свёрнутая группа «Комментарий» разворачивается, текущим элементом становится
 * поле просмотра постоянного комментария. В правку вход не переводит; уже
 * открытую правку не отменяет и не коммитит, каретку не двигает — фокус уходит
 * в её редактор.
 */
export function revealThoughtCommentInEditor(id: string): void {
  finishOpenEditorEditsBeforeSwitch(id);
  showEditorIfHidden();
  openThoughtInEditor(id);
  waitForEditorReveal(
    id,
    {
      ready: () => mainCommentField() !== null,
      activate: () => {
        if (scrollBox === null || paneHostEl === null) return false;
        if (shownTab !== 'main') {
          // Разовый переход: канал отображения, предпочтение вкладки не пишется.
          displayTab('main');
        }
        // Группа «Комментарий» — нижняя секция вкладки; свёрнутую разворачиваем
        // (клик переключает — жмём только по сохранённому состоянию).
        if (store.state.collapsedGroups['permanent'] === true) {
          scrollBox
            .querySelector<HTMLElement>(
              '.main-tab > .group[data-group-id="permanent"] > .group-header',
            )
            ?.click();
        }
        return true;
      },
      focus: () => {
        const field = mainCommentField();
        if (field === null) return;
        // Уже открытая правка: фокус — в её редактор, без отмены/коммита и без
        // переноса каретки (п. 3 DoD).
        if (focusMarkdownFieldEditor(field)) return;
        // Просмотр: режим редактирования НЕ включается; кольцо каретки рисует
        // правило `.ui-comment .md-field-view:focus` (п. 4 DoD).
        field.querySelector<HTMLElement>('.md-field-view')?.focus();
      },
    },
    { cancelled: () => !editorRevealStillWanted(id) },
  );
}

/**
 * «Перейти к дневнику текущей мысли» (задача fd1ed139, п. 5 DoD): открывает
 * мысль, при скрытом редакторе показывает его в последней видимой позиции и
 * активирует вкладку «Дневник» без записи `EDITOR_ACTIVE_TAB`. Текущий элемент —
 * таблица записей `.ui-table` (та же и при отсутствии записей). Запись, открытая
 * в правке, фокус не теряет.
 */
export function revealThoughtDiaryInEditor(id: string): void {
  finishOpenEditorEditsBeforeSwitch(id);
  showEditorIfHidden();
  openThoughtInEditor(id);
  waitForEditorReveal(
    id,
    {
      ready: () => diaryTableOfRenderedThought() !== null,
      activate: () => {
        if (paneHostEl === null) return false;
        if (shownTab !== 'chrono') displayTab('chrono');
        return true;
      },
      focus: () => {
        if (shownTab !== 'chrono') return;
        // Запись уже правится — фокус не перехватываем, правка продолжается.
        const chrono = scrollBox?.querySelector<HTMLElement>('.chrono-tab') ?? null;
        if (chrono !== null && chrono.querySelector('.md-field--editing') !== null) {
          return;
        }
        diaryTableOfRenderedThought()?.focus();
      },
    },
    { cancelled: () => !editorRevealStillWanted(id) },
  );
}

/**
 * Переход к конкретной записи дневника из полосы дневниковых записей
 * таймлапса (волна 19, задача bf964f1d): как {@link revealThoughtDiaryInEditor}
 * (штатное закрытие незакрытых правок другой мысли, раскрытие скрытого
 * редактора в последней видимой позиции), затем выбор строки записи во вкладке
 * «Дневник» — {@link openRecordInEditor}. В отличие от «Перейти к дневнику»,
 * фокус остаётся на холсте таймлапса: панельный переход и кольцо фокуса не
 * трогаем.
 */
export function revealRecordInEditor(thoughtId: string, commentId: string): void {
  finishOpenEditorEditsBeforeSwitch(thoughtId);
  showEditorIfHidden();
  openRecordInEditor(thoughtId, commentId);
}

/**
 * Открывает мысль в редакторе, активирует вкладку «Комментарий», включает режим
 * правки постоянного комментария и ставит курсор. Приоритет источника позиции:
 * точный диапазон `selection` (задача 59774016 — двойной клик по тексту
 * публикации, резолвится в смещение `body_md`), иначе вхождение `findText`
 * (вхождение выделяется, задача 189da39e), иначе каретка в конец.
 */
export function openThoughtCommentEditor(
  id: string,
  findText?: string,
  selection?: MdSourceSelection,
): void {
  openThoughtInEditor(id);
  focusEditorComment(id, findText, selection);
}

/**
 * «Открыть источник» задачи из ПОСТОЯННОГО комментария мысли (0.16.1, живая
 * приёмка, пачка 3, пункт 1): открывает карточку владельца, вкладку «Основное»,
 * переводит постоянный комментарий в правку и ставит каретку после маркера
 * `- [ ] ` строки `lineNo` (номер строки `body_md`, с нуля). Маршрут ожидания
 * поля/активации вкладки — общий с `openThoughtCommentEditor`.
 */
export function openThoughtCommentTaskLine(id: string, lineNo: number): void {
  openThoughtInEditor(id);
  focusEditorComment(id, undefined, undefined, lineNo);
}

// ---------------------------------------------------------------------------
// Position switcher
// ---------------------------------------------------------------------------

/** Opens the editor position dropdown. */
async function openPositionMenu(): Promise<void> {
  if (positionButton === null) return;
  const positions: Array<{ value: 'left' | 'right' | 'top' | 'bottom' | 'hidden'; label: string }> =
    [
      { value: 'right', label: t('editor.label.sprava') },
      { value: 'left', label: t('editor.label.sleva') },
      { value: 'top', label: t('editor.label.sverhu') },
      { value: 'bottom', label: t('editor.label.snizu') },
      { value: 'hidden', label: t('editor.label.hide') },
    ];
  const items: MenuItem[] = positions.map((p) => ({
    label: p.label,
    checked: store.state.editorPosition === p.value,
    onClick: () => void setEditorPosition(p.value),
  }));
  const rect = positionButton.getBoundingClientRect();
  // Якорь — кнопка позиции (ошибка b0a80a89): правый край меню по правому краю
  // кнопки, зазор 4 px задаёт middleware фабрики. Литерал `rect.right - 140`
  // выравнивал меню только при его ширине 140 px.
  showMenuAt(rect.left, rect.bottom, items, {
    anchor: { element: positionButton, align: 'end' },
  });
}

/** Sets the editor position and persists it (L4). */
export async function setEditorPosition(
  position: 'left' | 'right' | 'top' | 'bottom' | 'hidden',
): Promise<void> {
  // Remember the last *visible* dock so un-hiding the editor restores it.
  if (position === 'hidden') {
    store.update({ editorPosition: 'hidden' });
  } else {
    store.update({ editorPosition: position, lastEditorPosition: position });
  }
  const networkId = store.state.networkId;
  if (networkId !== null) {
    await etn.ui.setState(networkId, UI_STATE_KEY.EDITOR_POSITION, position).catch(() => undefined);
  }
}

/**
 * Toggles the editor visibility: shows it at its last dock when hidden, or hides
 * it when visible. Backed by the toolbar "View" menu — the only way back once
 * the editor (and its own header dropdown) is hidden.
 */
export async function toggleEditorVisibility(): Promise<void> {
  if (store.state.editorPosition === 'hidden') {
    await setEditorPosition(store.state.lastEditorPosition);
  } else {
    await setEditorPosition('hidden');
  }
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

/** True when the error is an `If-Match` version conflict. */
function isVersionConflict(err: unknown): boolean {
  return err instanceof EtnError && err.code === 'VERSION_CONFLICT';
}

/**
 * Reflects a successfully updated thought in every place it may currently be
 * shown: the canvas focus cloud / zone clouds, the editor (the focus follower
 * or a picked target), the structures results list, the pinned bar and the
 * history bar. B1: the acting client receives its own events too, asynchronously
 * (04-realtime.md §5), so the REST response is the only immediate feedback —
 * without this the old icon/title/style would stay until the next focus fetch.
 *
 * Used by `saveThought` (header edits) and the attachments-tab command
 * «Назначить иконкой мысли» (attachments.ts) — both mutate the same visual
 * fields of a thought the actor may see in several views at once.
 */
export function reflectThoughtUpdate(
  updated: Thought,
  changes: Record<string, unknown> = {},
): void {
  const id = updated.id;
  // Общий путь слоя (ошибка 4b3d1940): REST-ответ кладём в нормализованный кэш
  // и гасим те же слой-ключи, что роутер на `thought.updated` — прежде всего
  // `focus:@id`. Без этого мысль, видимая строкой отбора холста «не в фокусе»
  // (не сосед фокуса), не перерисовывалась до собственного realtime-эха, а
  // кэш-потребители (закреплённые, wiki-заголовки) не видели свежую сущность.
  signalThoughtUpdated(updated, changes);
  const focus = store.state.focus;
  if (focus !== null) {
    if (focus.focused.id === id) {
      // The editor (focus follower) and the focus cloud repaint from the store.
      // Через `applyFocusPatch`: кэш `focus:@id` получает тот же объект, иначе
      // уведомление `loading` после инвалидации (`signalThoughtUpdated` идёт
      // первым) принесло бы прежний ответ и откатило правку (ошибка c5bfd043).
      applyFocusPatch({ ...focus, focused: updated });
    } else if (inNeighbourhood(id)) {
      // The thought is visible on the canvas as a focus neighbour — refetch
      // the focus so its icon/type/colours repaint right away. The actor gets
      // own event arrives asynchronously, so the stale cached ref must go first.
      invalidateRef(id);
      scheduleRefresh();
    }
  }
  const target = store.state.editorTarget;
  if (target?.kind === 'thought' && target.id === id) {
    // Refresh whichever passenger carries the entity: the canvas click keeps
    // it inside the target, the structures/chronicle views — in
    // `structuresActiveThought`.
    store.update({
      ...(target.thought !== undefined
        ? { editorTarget: { kind: 'thought' as const, id, thought: updated } }
        : {}),
      structuresActiveThought: updated,
      structuresActiveThoughtId: id,
    });
  }
  // The structures results list is server-rendered; reload it so the saved
  // icon/title/type appear right away.
  scheduleStructuresRefresh();
  // Панель закреплённых читает метаданные чипа из нормализованного кэша слоя
  // (G5): свежая сущность и срез `pins` уже погашены общим путём
  // (`signalThoughtUpdated`) — отдельного вызова здесь не нужно.
  invalidateHistoryBar();
  // Панель выделенных держит свой кэш строк и подписана лишь на состав
  // выделения: переименование/смена оформления выделенной мысли обновляет её
  // строку точечно (ошибка 3a64e680).
  invalidateSelectionThought(id);
  // Вкладка «Граф» показывает пилюлю и соседей этой мысли: правка заголовка,
  // значка, типа, «актуально» или корзины видна на графе. Остальные поля
  // (комментарий, синонимы, версия) граф не пересобирают — иначе панель
  // мигала бы на каждое сохранение (ошибка 42a7c0a1, круг 3).
  if (thoughtChangesAffectGraph(changes)) invalidateGraphTab();
}

/**
 * Переносит локальные ссылки на связь после смены её концов в рабочем слое
 * (ошибка 92618488): сервер отвечает новой связью с новым `id` (`version: 1`),
 * прежний id мёртв. Мигрируем цель открытого редактора (если открыта именно
 * эта связь), выделение, ребро фокуса (замена на месте, без дубля id) и
 * нормализованный кэш с его проекцией: старую запись убираем, новую кладём.
 * В базовом слое `id` не меняется — помощник не вызывается/не делает ничего.
 */
export function migrateRepointedLink(previousId: string, updated: Link): void {
  if (previousId === updated.id) return;
  commitEntityRemoval('link', previousId);
  commitEntity('link', updated.id, updated);
  patchFocusEdge(updated, previousId);
  const st = store.state;
  const target = st.editorTarget;
  const patch: Record<string, unknown> = {};
  if (target !== null && target.kind === 'link' && target.id === previousId) {
    patch.editorTarget = { kind: 'link' as const, id: updated.id, link: updated };
  }
  if (st.selectedLinkId === previousId) patch.selectedLinkId = updated.id;
  if (Object.keys(patch).length > 0) store.update(patch);
  // Смена концов видна на вкладке «Граф» всегда — даже если link.created уже
  // успел положить новую связь в кэш и `reflectLinkUpdate` не увидел разницы.
  invalidateGraphTab();
}

/**
 * Отражение обновлённой связи во всех местах, где она может быть видна —
 * зеркало {@link reflectThoughtUpdate} для ссылок (задача d23279f6: restore
 * связи из панели использования/корзины). Своё realtime-эхо приходит
 * асинхронно (04-realtime §5), поэтому обновляем из ответа PATCH, не дожидаясь
 * его: ребро фокуса, холст (стиль/метка корзины), открытый редактор связи
 * (снимок `editorTarget.link` — иначе шапка и вкладки живут на старом
 * объекте), список структур и вкладку «Граф».
 *
 * «Граф» пересобирается только когда обновление видно на нём (концы, тип,
 * оформление, `active`, метка корзины): правка прочих полей не должна мигать
 * панелью. Прежнее состояние берём из нормализованного кэша; если записи нет
 * (restore из корзины мимо кэша), изменение считается значимым — иначе
 * устаревшая метка корзины остаётся на графе (блокер круга 3).
 */
export function reflectLinkUpdate(updated: Link): void {
  const before = getEntity<Link>('link', updated.id);
  patchFocusEdge(updated);
  // Связь могла сменить `marked_for_deletion`/`active` — зоны и связки
  // пересобираются с сервера, как при `saveLink`.
  scheduleRefresh();
  const target = store.state.editorTarget;
  if (target !== null && target.kind === 'link' && target.id === updated.id) {
    store.update({ editorTarget: { kind: 'link', id: updated.id, link: updated } });
  }
  // Список структур обновляет серверную выборку; смена метки связи видна в
  // счётчиках/строках редактора, поэтому перечитываем тем же путём, что
  // `saveLink`.
  scheduleStructuresRefresh();
  if (linkChangeAffectsGraph(before, updated)) invalidateGraphTab();
}

/** Поля авторства последней правки сущности (часть DTO мысли/связи). */
type OwnerAuthorship = Partial<Pick<Thought, 'updated_at' | 'updated_at_ms' | 'updated_by'>>;

/**
 * Отбирает присутствующие поля авторства из DTO или события: отсутствующие
 * ключи не попадают в патч (сервер прежней версии/фикстура без полей — поведение
 * прежнее).
 */
function authorshipPatchOf(source: {
  updated_at?: string;
  updated_at_ms?: number;
  updated_by?: string;
}): OwnerAuthorship {
  const patch: OwnerAuthorship = {};
  if (source.updated_at !== undefined) patch.updated_at = source.updated_at;
  if (source.updated_at_ms !== undefined) patch.updated_at_ms = source.updated_at_ms;
  if (source.updated_by !== undefined) patch.updated_by = source.updated_by;
  return patch;
}

/** Есть ли в патче хотя бы одно поле авторства. */
function hasAuthorship(patch: OwnerAuthorship): boolean {
  return (
    patch.updated_at !== undefined ||
    patch.updated_at_ms !== undefined ||
    patch.updated_by !== undefined
  );
}

/** Копия сущности со свежими полями авторства (та же ссылка, если нечего менять). */
function withAuthorship<T extends Thought | Link>(entity: T, patch: OwnerAuthorship): T {
  if (!hasAuthorship(patch)) return entity;
  const next = { ...entity, ...patch };
  if (
    next.updated_at === entity.updated_at &&
    next.updated_at_ms === entity.updated_at_ms &&
    next.updated_by === entity.updated_by
  ) {
    return entity;
  }
  return next;
}

/**
 * Разносит свежие поля авторства по всем снимкам открытой сущности в store
 * (фокус, цель-снимок `editorTarget`, пассажир «Структур»). Версия сущности
 * при этом не меняется — редактор перерисует метаданные по подписи авторства
 * (`ctxAuthorshipStamp`), не пересоздавая шапку и панели.
 */
function applyOwnerAuthorship(
  ownerType: 'thought' | 'link',
  ownerId: string,
  patch: OwnerAuthorship,
): void {
  if (!hasAuthorship(patch)) return;
  const st = store.state;
  if (ownerType === 'thought') {
    const focus = st.focus;
    if (focus !== null && focus.focused.id === ownerId) {
      const updated = withAuthorship(focus.focused, patch);
      if (updated !== focus.focused) applyFocusPatch({ ...focus, focused: updated });
    }
  }
  const storePatch: Record<string, unknown> = {};
  const target = st.editorTarget;
  if (ownerType === 'thought') {
    if (target !== null && target.kind === 'thought' && target.id === ownerId) {
      if (target.thought !== undefined) {
        const updated = withAuthorship(target.thought, patch);
        if (updated !== target.thought) {
          storePatch.editorTarget = { kind: 'thought' as const, id: ownerId, thought: updated };
        }
      }
      const active = st.structuresActiveThought;
      if (active !== null && active.id === ownerId) {
        const updated = withAuthorship(active, patch);
        if (updated !== active) {
          storePatch.structuresActiveThought = updated;
          storePatch.structuresActiveThoughtId = ownerId;
        }
      }
    }
  } else if (target !== null && target.kind === 'link' && target.id === ownerId) {
    const updated = withAuthorship(target.link, patch);
    if (updated !== target.link) {
      storePatch.editorTarget = { kind: 'link' as const, id: ownerId, link: updated };
    }
  }
  if (Object.keys(storePatch).length > 0) store.update(storePatch);
}

/**
 * Токен текущей макрозадачи (ошибка 90d40f50, круг 1; e8a8ca12): сигнал фасада
 * одного сохранения и явный вызов 7064b22b, стоящий сразу после `await` записи
 * (comments.ts до `clearDraft`, chrono-tab.ts, properties.ts), идут через
 * микрозадачи одного тика и должны дать один GET. Вызов после макрозадачного
 * await (например, IPC черновиков) — уже следующая макрозадача: он ставит
 * отложенный повтор. Сигнал следующего сохранения также приходит в следующей
 * макрозадаче и ставит отложенный повтор.
 */
let ownerMetaRefreshTick = 0;
let ownerMetaRefreshTickTimer: ReturnType<typeof setTimeout> | null = null;

function currentOwnerMetaRefreshTick(): number {
  if (ownerMetaRefreshTickTimer === null) {
    ownerMetaRefreshTickTimer = setTimeout(() => {
      ownerMetaRefreshTickTimer = null;
      ownerMetaRefreshTick += 1;
    }, 0);
  }
  return ownerMetaRefreshTick;
}

/** Состояние GET-перечитывания авторства одного владельца в полёте. */
interface OwnerMetaRefreshState {
  promise: Promise<void>;
  /** Токен макрозадачи, в которой начат текущий GET. */
  tick: number;
  /** Пришёл сигнал следующей макрозадачи, пока GET в полёте. */
  pending: boolean;
}

/**
 * GET-перечитывания авторства в полёте по ключу `ownerType:ownerId` (ошибка
 * 90d40f50): сигналы одного тика (включая явный вызов 7064b22b и фасадный
 * сигнал одного сохранения) схлопываются в один запрос. Сигнал следующего
 * сохранения, пришедший во время полёта, ставит `pending`: устаревший ответ не
 * применяется, а после завершения полёта запускается свежий GET владельца.
 */
const ownerMetaRefreshInFlight = new Map<string, OwnerMetaRefreshState>();

/**
 * Обновляет поля авторства ОТКРЫТОЙ в редакторе сущности после локальной
 * записи, которая не возвращает DTO владельца (значение свойства: сервер
 * поднимает `updated_at`/`updated_by` без инкремента версии, а REST отвечает
 * значением, не сущностью — ошибка 46867a36). Один GET владельца, если редактор
 * показывает именно его; патчим ТОЛЬКО поля авторства, чтобы не затереть более
 * свежие локальные правки полей. Best-effort: ошибка чтения не всплывает.
 * In-flight коалессинг: пока GET по ключу не завершён, повторный вызов из того
 * же тика возвращает тот же промис; вызов следующей макрозадачи ставит
 * `pending` — устаревший ответ не применяется, после завершения запускается
 * свежий GET (ошибка 90d40f50).
 */
export function refreshEditorOwnerMeta(
  ownerType: 'thought' | 'link',
  ownerId: string,
): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return Promise.resolve();
  const ctx = currentEditorContext();
  if (
    ctx === null ||
    ctx.ownerType !== ownerType ||
    ctx.ownerId !== ownerId ||
    !ctxLoaded(ctx)
  ) {
    return Promise.resolve();
  }
  const key = `${ownerType}:${ownerId}`;
  const tick = currentOwnerMetaRefreshTick();
  const inFlight = ownerMetaRefreshInFlight.get(key);
  if (inFlight !== undefined) {
    if (tick !== inFlight.tick) inFlight.pending = true;
    return inFlight.promise;
  }
  const state: OwnerMetaRefreshState = {
    promise: Promise.resolve(),
    tick,
    pending: false,
  };
  const task = (async (): Promise<void> => {
    try {
      const fresh: Thought | Link =
        ownerType === 'thought'
          ? await etn.thoughts.get(networkId, ownerId)
          : await etn.links.get(networkId, ownerId);
      // Пока GET летел, пришёл сигнал следующей записи: этот снимок уже
      // устарел — не применяем его, свежий GET запустит `finally`.
      if (state.pending) return;
      if (fresh.id !== ownerId) return;
      const ctxAfter = currentEditorContext();
      if (
        ctxAfter === null ||
        ctxAfter.ownerType !== ownerType ||
        ctxAfter.ownerId !== ownerId ||
        !ctxLoaded(ctxAfter)
      ) {
        return;
      }
      applyOwnerAuthorship(ownerType, ownerId, authorshipPatchOf(fresh));
    } catch {
      // Перечитать не удалось — метаданные обновятся следующим сохранением или
      // realtime-событием; сама запись значения уже прошла.
    }
  })();
  const tracked = task.finally(() => {
    // Пока полёт в карте, новый вызов получает этот же промис; удаление
    // открывает путь следующему запросу только после завершения.
    if (ownerMetaRefreshInFlight.get(key) === state) {
      ownerMetaRefreshInFlight.delete(key);
    }
    if (state.pending) {
      state.pending = false;
      void refreshEditorOwnerMeta(ownerType, ownerId);
    }
  });
  state.promise = tracked;
  ownerMetaRefreshInFlight.set(key, state);
  return tracked;
}

/**
 * Владельцы, у которых активность двигает `updated_at`/`updated_by` БЕЗ
 * отдельного `thought.updated`/`link.updated`: значение свойства (`touchOwner`)
 * и комментарий (`touchOwnerActivity`). Событие несёт только факт изменения,
 * полей авторства в нём нет — свежий штамп берётся однократным GET владельца
 * тем же путём `refreshEditorOwnerMeta`, что у локальной записи (ошибка
 * 46867a36). Вызывается только для показанного в редакторе владельца — чужие
 * события GET не запускают (проверка внутри `refreshEditorOwnerMeta`).
 */
function refreshEditorOwnerForActivityEvent(evt: AnyRealtimeEvent): void {
  const refs: Array<{ ownerType: 'thought' | 'link'; ownerId: string }> = [];
  const push = (ownerType: unknown, ownerId: unknown): void => {
    if (
      (ownerType === 'thought' || ownerType === 'link') &&
      typeof ownerId === 'string' &&
      ownerId !== ''
    ) {
      refs.push({ ownerType, ownerId });
    }
  };
  if (evt.type === 'property-value.set' || evt.type === 'property-value.deleted') {
    push(evt.data.owner_type, evt.data.owner_id);
  } else if (evt.type === 'comment.created') {
    const comment = evt.data.comment;
    if (Array.isArray(comment.targets) && comment.targets.length > 0) {
      for (const target of comment.targets) push(target.owner_type, target.owner_id);
    } else {
      push(comment.owner_type, comment.owner_id);
    }
  } else if (evt.type === 'comment.updated' || evt.type === 'comment.deleted') {
    push(evt.data.owner_type, evt.data.owner_id);
  }
  for (const ref of refs) void refreshEditorOwnerMeta(ref.ownerType, ref.ownerId);
}

/**
 * Внешнее realtime-обновление открытой сущности применяется к снимку
 * `editorTarget` (ошибка 5e2ea541). Событие слоя несёт только изменившиеся
 * поля (`changes`) и новую версию; кэш и окрестность роутер уже обновил, а
 * снимок цели живёт в store сам по себе — его обновляют лишь локальные
 * ответы REST (`reflectThoughtUpdate`/`reflectLinkUpdate`). Патчим снимок тем
 * же `changes` (входной `parent_id` — не поле мысли, а команда перемещения:
 * его отбрасываем). Версия снимка продвигается, поэтому гейт подписки стора
 * пускает `render()`, и шапка обновляется существующим путём той же
 * сущности: `retargetHeader` (узлы живы, черновики защищены `applyThought`)
 * либо `patchHeader` при смене типа. Устаревшее событие (версия не выше
 * снимка) и событие чужой сети игнорируются.
 */
function applyRealtimeToEditorTarget(evt: AnyRealtimeEvent): void {
  if (evt.network_id !== store.state.networkId) return;
  if (
    evt.type === 'property-value.set' ||
    evt.type === 'property-value.deleted' ||
    evt.type === 'comment.created' ||
    evt.type === 'comment.updated' ||
    evt.type === 'comment.deleted'
  ) {
    // События без полей авторства, но меняющие авторство владельца: штамп
    // перечитывается однократным GET (см. `refreshEditorOwnerForActivityEvent`).
    refreshEditorOwnerForActivityEvent(evt);
    return;
  }
  const target = store.state.editorTarget;
  if (target === null) return;
  if (evt.type === 'thought.updated') {
    if (target.kind !== 'thought' || target.id !== evt.data.id) return;
    // Снимок открытой мысли живёт в `editorTarget.thought`: все пути открытия
    // кладут мысль туда (на время загрузки `thought` ещё нет — событие
    // пропускаем, свежий ответ `etn.thoughts.get` придёт сам). Цели без
    // payload не бывает; `structuresActiveThought` — дублирующий пассажир той
    // же мысли для экранов «Структур», обновляем его вместе со снимком цели.
    const snapshot = target.thought;
    if (snapshot === undefined) return;
    if (snapshot.version >= evt.data.version) return;
    const { parent_id: _parentId, ...fields } = evt.data.changes;
    // Ручная правка дат (волна 24б, ошибка a1b2ea26): событие несёт ISO
    // `created_at`/`updated_at` в `changes` — достраиваем миллисекундные
    // штампы, иначе вкладка «Метаданные» взяла бы старые `*_ms` снимка.
    const dateStamps = dateChangeStamps(fields);
    // Поля авторства приходят в событии рядом с `changes` (сервер 0.17.3+,
    // ошибка 046cd76a); у старого сервера их нет — прежнее поведение.
    const updated: Thought = withAuthorship(
      { ...snapshot, ...dateStamps, ...fields, version: evt.data.version },
      authorshipPatchOf(evt.data),
    );
    store.update({
      editorTarget: { kind: 'thought' as const, id: target.id, thought: updated },
      ...(store.state.structuresActiveThought?.id === target.id
        ? { structuresActiveThought: updated, structuresActiveThoughtId: target.id }
        : {}),
    });
    return;
  }
  if (evt.type === 'link.updated') {
    if (target.kind !== 'link' || target.id !== evt.data.id) return;
    if (target.link.version >= evt.data.version) return;
    const updated: Link = withAuthorship(
      {
        ...target.link,
        ...dateChangeStamps(evt.data.changes),
        ...evt.data.changes,
        version: evt.data.version,
      },
      authorshipPatchOf(evt.data),
    );
    store.update({ editorTarget: { kind: 'link', id: target.id, link: updated } });
  }
}

/**
 * Saves thought header fields. On success the change is reflected everywhere
 * through {@link reflectThoughtUpdate}; on a version conflict the focus is
 * refetched and the user is notified (09-scenarios.md F2). Resolves `true` on
 * success.
 */
async function saveThought(patch: ThoughtUpdateInput): Promise<boolean> {
  const networkId = requireNetworkId();
  const ctx = currentEditorContext();
  if (ctx === null || ctx.ownerType !== 'thought' || ctx.thought === null) return false;
  try {
    const updated = await etn.thoughts.update(networkId, ctx.ownerId, patch, ctx.thought.version);
    // Шаблон комментария типа (08-ui-spec.md §8.1): применяется к пустому
    // постоянному комментарию ДО отражения обновления в UI. Следующий ниже
    // `reflectThoughtUpdate` меняет версию мысли в store — редактор
    // перестраивается, и группа «Комментарий» фетчит список комментариев;
    // без упорядочивания этот фетч обгонял `comments.create` и поле
    // оставалось пустым до переоткрытия карточки (гонка, e477173f).
    // Хелпер никогда не бросает — отражение не блокируется ошибкой шаблона.
    if (patch.type_id !== undefined) {
      await applyCommentTemplateIfEmpty(networkId, ctx.ownerId, patch.type_id);
    }
    // Reflect the change wherever the entity is shown (see the helper) — the
    // actor's own event arrives asynchronously, so the stores are patched from the save
    // response. `patch` уточняет условные ключи слоя (вход/выход из отбора).
    reflectThoughtUpdate(updated, patch as Record<string, unknown>);
    // Своя правка полей мысли: открытый документ публикации помечает живой
    // текст устаревшим (заголовок влияет на отбор) / правит заголовок блока —
    // сигнал слоя-ускоритель (с B1 своё realtime-эхо тоже приходит, но
    // асинхронно).
    signalThoughtSaved(ctx.ownerId, patch as Record<string, unknown>);
    // A type change re-skins the focus cloud (type icon/colours) — reconcile
    // the whole focus from the server so nothing lags behind the patch.
    if (patch.type_id !== undefined) {
      scheduleRefresh();
    }
    return true;
  } catch (err) {
    if (isVersionConflict(err)) {
      await refreshFocus().catch(() => undefined);
      notice(t('editor.thoughtChangedDrugimPolzovatelemDannyeObnovleny'), 'error');
    } else {
      notice(t('chronoTab.notSucceededSave', errText(err)), 'error');
    }
    return false;
  }
}

/**
 * Saves link header fields (type/style/colour/width/active). Resolves `true`
 * on success — the quick type creation flow uses it to move the caret into
 * the comment field only after the new type really stuck.
 */
async function saveLink(link: Link, patch: LinkUpdateInput): Promise<boolean> {
  const networkId = requireNetworkId();
  const endpointsChanging =
    patch.source_id !== undefined || patch.target_id !== undefined;
  if (endpointsChanging) beginLinkRepoint(link.id);
  let ok = false;
  try {
    const updated = await etn.links.update(networkId, link.id, patch, link.version);
    if (updated.id !== link.id) migrateRepointedLink(link.id, updated);
    ok = true;
    // Repaint the line at once — the actor's own event arrives asynchronously
    // (04-realtime.md §5), so the focus edges are patched from the response.
    patchFocusEdge(updated);
    if (patch.active !== undefined || updated.id !== link.id) {
      // Activity changes the neighbour zones too — reconcile from server truth.
      scheduleRefresh();
    }
    const target = store.state.editorTarget;
    if (target !== null && target.kind === 'link' && target.id === link.id) {
      store.update({ editorTarget: { kind: 'link', id: updated.id, link: updated } });
    }
    // The structures results list is server-rendered; reload it so the saved
    // link type/style show up right away (the actor's own event arrives later).
    scheduleStructuresRefresh();
    // «Граф» рисует тип/оформление/активность связи — правим только те поля,
    // что реально изменились (правка прочих панель не пересобирает).
    if (linkPatchAffectsGraph(link, patch as Readonly<Record<string, unknown>>)) {
      invalidateGraphTab();
    }
    return true;
  } catch (err) {
    if (isVersionConflict(err)) {
      notice(t('editor.linkChangedDrugimPolzovatelem'), 'error');
    } else {
      notice(t('chronoTab.notSucceededSave', errText(err)), 'error');
    }
    return false;
  } finally {
    if (endpointsChanging) endLinkRepoint(link.id, ok);
  }
}

/**
 * Сохраняет ручные даты метаданных открытой сущности (волна 24б, ошибка
 * a1b2ea26, требование 233d7c63): правка «Даты создания»/«Даты изменения» с
 * вкладки «Метаданные» идёт тем же путём, что и поля шапки редактора
 * (валидация формата и порядка — на сервере, уведомление об отказе — там же).
 * `ownerType`/`ownerId` страхуют от гонки перенацеливания: вкладка помнит
 * владельца, для которого открыта. Успех — `true`.
 */
export async function saveEditorMetadataDates(
  ownerType: 'thought' | 'link',
  ownerId: string,
  patch: Pick<ThoughtUpdateInput, 'created_at' | 'updated_at'>,
): Promise<boolean> {
  const ctx = currentEditorContext();
  if (ctx === null || ctx.ownerType !== ownerType || ctx.ownerId !== ownerId) return false;
  if (ownerType === 'thought') return saveThought(patch);
  if (ctx.link === null) return false;
  return saveLink(ctx.link, patch);
}

// ---------------------------------------------------------------------------
// Thought header
// ---------------------------------------------------------------------------

/** Parses the comma-separated synonyms field into a trimmed, non-empty list. */
function parseSynonymsField(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '');
}

/** Order-sensitive equality of two synonym lists. */
function synonymsEqual(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

/**
 * Builds the thought header form (08-ui-spec.md §6.2.1).
 *
 * Структура — три строки (задача 8ab775d9):
 *   1. иконка · заголовок · палитра («Оформление (цвета и стили)»)
 *   2. синонимы
 *   3. тип ▾ · «актуально» · подменю «Действия»
 *
 * Bug fix (editor shaking on Tab after a title edit): `blur` on the synonyms
 * field used to save unconditionally, even when the field was untouched.
 * Renaming a thought via Tab triggers an async `saveThought` that, on
 * success, bumps the entity version in the store and forces a full editor
 * re-render (`render()`'s signature guard). Rebuilding the DOM removes the
 * still-focused (but unedited) synonyms input — and removing a focused
 * element fires a synchronous native `blur` on it. That blur used to save
 * synonyms again (a no-op write that still bumps the version), triggering
 * another re-render, another forced blur, another save — an infinite
 * rebuild/save loop the user saw as "shaking", until a real click/Tab moved
 * the focus away mid-loop and the in-flight save above lost the version race
 * (`VERSION_CONFLICT`). The title field already guarded against saving an
 * unchanged value (see `commitTitle` below); the synonyms field now does too.
 */
function buildThoughtHeader(initial: Thought): HTMLElement {
  // The header is RETARGETED in place on an entity switch of the same type
  // (task 90b2256e): every handler below reads the current `thought`, and
  // `applyThought` mutates it together with the field VALUES. Rebuilding the
  // header nodes is what the switch must avoid.
  let thought = initial;
  const initialId = initial.id;
  const box = div('editor-fields');
  const networkId = requireNetworkId();

  // --- Строка 1: иконка · заголовок · палитра («Оформление») --------------
  const topRow = div('editor-top-row');

  const iconBox = el('button', 'editor-icon-box') as HTMLButtonElement;
  iconBox.type = 'button';
  applyThoughtIcon(iconBox, thought);
  setTooltip(iconBox, t('contextMenu.editIcon'));
  iconBox.addEventListener('click', () => void changeThoughtIcon(thought));

  const titleArea = fieldTextarea({
    extraClass: 'editor-title-input',
    bare: true,
  }) as HTMLTextAreaElement;
  titleArea.value = thought.title;
  titleArea.maxLength = 400;
  titleArea.rows = 1;
  titleArea.placeholder = t('chronoTab.title');
  // A trashed thought shows its title struck-through (S13, 08-ui-spec.md
  // §6.2.1): the field stays fully editable — only the rendering is crossed
  // out, mirroring the dimmed canvas cloud.
  if (thought.marked_for_deletion) titleArea.classList.add('title-strike');
  const resizeTitle = (): void => {
    titleArea.style.height = 'auto';
    // CSS caps the visible height at ~5 lines (max-height + overflow).
    titleArea.style.height = `${titleArea.scrollHeight}px`;
  };

  // Draft mirroring (H19): the in-progress title is saved locally and cleared
  // after a successful send; an existing draft restores the unsaved value.
  // The mirror invalidates late writes after a commit: a row that lands after
  // the blur save used to survive with a stale base version (ошибка 5726744b).
  let titleDraftId: string | null = null;
  const titleDraftMirror = createDraftMirror({
    target: () => ({
      networkId,
      entityType: 'thought',
      entityId: thought.id,
      field: 'title',
      baseVersion: thought.version,
    }),
    onWritten: (id) => {
      titleDraftId = id;
    },
  });
  titleArea.addEventListener('input', () => {
    resizeTitle();
    titleDraftMirror.schedule(titleArea.value);
  });
  void findDraft(networkId, 'thought', thought.id).then((hit) => {
    // The header may have been retargeted to another thought while the draft
    // lookup was in flight — an old thought's draft must not clobber the field.
    if (thought.id !== initialId) return;
    if (hit === null) return;
    if (hit.value === thought.title) {
      // The debounced draft fired after the blur save — the text is already
      // on the server; drop the stale draft instead of restoring it.
      void clearDraft(hit.id);
      return;
    }
    if (hit.baseVersion !== null && hit.baseVersion !== thought.version) {
      // The thought was saved since the draft was taken (by this client or
      // another) — the draft is stale and must not overwrite the field; the
      // retry loop still surfaces it on reconnect (09-scenarios.md J1).
      return;
    }
    if (titleArea.value !== thought.title) {
      // The user has already typed a newer value into this field — the draft
      // is an older snapshot of the same edit; drop it instead of clobbering.
      void clearDraft(hit.id);
      return;
    }
    titleArea.value = hit.value;
    titleDraftId = hit.id;
    resizeTitle();
    notice(t('editor.vosstanovlenNesohranennyyChernovikTitle'));
  });

  const commitTitle = (): void => {
    // The commit settles the edit — the pending debounce must not mirror it
    // into a stale draft afterwards, and an in-flight write must drop its row
    // when it returns (ошибка 5726744b).
    titleDraftMirror.settle();
    const value = titleArea.value.trim();
    if (value === '' || value === thought.title) {
      titleArea.value = thought.title;
      resizeTitle();
      // Nothing to send: the mirrored text of this edit is dead.
      void clearDraft(titleDraftId);
      titleDraftId = null;
      return;
    }
    if (!canSave()) {
      offlineNotice();
      return;
    }
    // Пока PATCH заголовка летит, волна досыла не должна отправлять его
    // pending-строку: второй PATCH с той же base_version дал бы ложный
    // VERSION_CONFLICT (ошибка 351068ed, блокер п.1). Регистрация обязана
    // жить до конца очистки черновиков: снятие сразу после `.then` оставляло
    // окно «PATCH завершился, строка ещё pending» — второй PATCH при медленной
    // `draftDelete` (ошибка f537f56b). `withDraftFieldWrite` держит ключ, пока
    // `run` не завершит `await` очистки.
    void withDraftFieldWrite(
      { networkId, entityType: 'thought', entityId: thought.id, field: 'title' },
      async () => {
        if (!(await saveThought({ title: value }))) return;
        await clearDraft(titleDraftId);
        // Sweep by key (all statuses): a debounce whose id arrived late (or
        // never) and a conflict draft of the field are superseded by this save.
        await clearDraftsFor(networkId, 'thought', thought.id);
      },
    );
  };
  titleArea.addEventListener('blur', commitTitle);
  // Ctrl/Cmd+Enter — сохранить (blur-коммит), Esc — отменить правку заголовка.
  // Жест объявлен записью реестра (`thought.title.save`/`thought.title.cancel`),
  // контекст активен, пока поле в фокусе (задача cd8aac0d).
  bindFieldActionKeys(THOUGHT_TITLE_ACTION_SCOPE, titleArea, [
    {
      actionId: 'thought.title.save',
      run: () => {
        titleArea.blur();
        return true;
      },
    },
    {
      actionId: 'thought.title.cancel',
      run: () => {
        // Отмена: вернуть сохранённый заголовок и выйти. Blur-коммит увидит
        // равенство и не отправит PATCH (черновик поля снимается им же).
        titleArea.value = thought.title;
        resizeTitle();
        titleArea.blur();
        return true;
      },
    },
  ]);

  const settingsBtn = iconButton({
    icon: svgIcon('palette', 14),
    title: t('common.appearance'),
    onClick: () => openThoughtSettings(thought),
  });

  topRow.append(iconBox, titleArea, settingsBtn);
  box.append(topRow);

  // --- Строка 2: синонимы -------------------------------------------------
  const synonymsInput = fieldInput({ extraClass: 'synonyms-input' });
  synonymsInput.type = 'text';
  synonymsInput.value = thought.synonyms.join(', ');
  synonymsInput.placeholder = t('editor.synonymsViaZapyatuyu');
  const commitSynonyms = (): void => {
    const synonyms = parseSynonymsField(synonymsInput.value);
    if (synonymsEqual(synonyms, thought.synonyms)) return;
    if (!canSave()) {
      offlineNotice();
      return;
    }
    void saveThought({ synonyms });
  };
  synonymsInput.addEventListener('blur', commitSynonyms);
  // Enter — сохранить синонимы (blur-коммит), Esc — отменить правку. Записи
  // реестра `synonyms.save`/`synonyms.cancel`, контекст — на время фокуса.
  bindFieldActionKeys(SYNONYMS_ACTION_SCOPE, synonymsInput, [
    {
      actionId: 'synonyms.save',
      run: () => {
        synonymsInput.blur();
        return true;
      },
    },
    {
      actionId: 'synonyms.cancel',
      run: () => {
        // Отмена: вернуть сохранённый список; blur-коммит увидит равенство.
        synonymsInput.value = thought.synonyms.join(', ');
        synonymsInput.blur();
        return true;
      },
    },
  ]);
  box.append(synonymsInput);

  /**
   * Чужой захват (ошибка 4f18d9f5): заголовок и синонимы — только чтение,
   * как и запись, которую всё равно отклонит сервер. Значения остаются
   * видимыми — чтение не блокируется (ADR 705fb6d3). Состояние синхронизируется
   * с кэшем захватов при сборке, смене мысли, попытке входа в поле и на каждый
   * переход кэша (realtime): снятие захвата другим клиентом разблокирует поля
   * сразу, без смены фокуса (ошибка 201233ba). При холодном кэше запись
   * отсекает обычный путь ошибки.
   */
  const syncThoughtHeaderLock = (): void => {
    const blocked = foreignLockHeld('thought', thought.id);
    titleArea.readOnly = blocked;
    synonymsInput.readOnly = blocked;
  };
  syncThoughtHeaderLock();
  bindHeaderLockSync(syncThoughtHeaderLock);
  const guardHeaderEdit = (field: HTMLInputElement | HTMLTextAreaElement): void => {
    syncThoughtHeaderLock();
    if (foreignLockBlocksEdit('thought', thought.id)) field.blur();
  };
  titleArea.addEventListener('focus', () => guardHeaderEdit(titleArea));
  synonymsInput.addEventListener('focus', () => guardHeaderEdit(synonymsInput));

  // --- Строка 3: тип ▾ · «актуально» · подменю «Действия» -----------------
  const row = div('editor-header-row');

  // Searchable type picker (L6/L21): the type tree without the hierarchy
  // root (the root is only managed in «Типы мыслей»); rows carry the type's
  // icon and style.
  // Quick type creation (карточка «Быстрое создание типа из поля ввода»):
  // a query without matches grows a «Создать новый» row opening the
  // thought-type editor with the name prefilled; the created type is applied
  // when the dialog closes — the same save path as a regular pick — and the
  // caret then moves into the comment field.
  let focusCommentAfterTypeSave = false;
  const typeCombo = buildEntityCombo({
    networkId,
    kind: 'thought-types',
    value: thought.type_id,
    placeholder: t('addDialog.placeholder.withoutType'),
    emptyLabel: t('addDialog.placeholder.withoutType'),
    onChange: (typeId) => {
      void saveThought({ type_id: typeId }).then((ok) => {
        const focusComment = focusCommentAfterTypeSave;
        focusCommentAfterTypeSave = false;
        if (ok && focusComment) focusEditorComment(shownThoughtId());
      });
    },
    onCreateNew: async (query) => {
      const id = await showThoughtTypeEditor(null, () => undefined, { initialName: query });
      if (id === null) return null;
      focusCommentAfterTypeSave = true;
      return id;
    },
  });

  const activeRow = checkboxRow({ label: t('editor.label.aktualno'), checked: thought.active });
  const activeLabel = activeRow.row;
  const activeCheck = activeRow.input;
  activeCheck.disabled = thought.is_protected && thought.is_root; // HOME always active
  activeCheck.addEventListener('change', () => {
    void saveThought({ active: activeCheck.checked });
  });

  // Подменю «Действия» — задача 8ab775d9. Команды зеркалят контекстное меню
  // облачка: «В фокус», toggle выделения, toggle закрепления. Меню открывается
  // и с клавиатуры (Enter/Space).
  const actionsBtn = uiButton({
    label: t('editor.label.actions'),
    role: 'secondary',
    size: 's',
    onClick: () => void openThoughtActionsMenu(thought, actionsBtn),
  });
  actionsBtn.type = 'button';

  // Флаг напоминаний (0.16.1, элемент 24ad3735): человекочитаемый повтор рядом
  // с отметкой «Актуально»; клик — меню действий по напоминаниям мысли.
  const reminderFlag = createReminderFlag({
    networkId: requireNetworkId(),
    thoughtId: thought.id,
    thoughtTitle: thought.title,
  });
  // Адресат команды реестра «Напоминание» (задача 8572ef40): команда открывает
  // тот же редактор, что и меню флага, — второго пути создания нет.
  headerReminderFlag = reminderFlag;

  row.append(typeCombo.root, activeLabel, reminderFlag.root, actionsBtn);
  box.append(row);

  /**
   * Applies another thought of the SAME type to the live header: updates the
   * icon and the field values in place, without recreating a single node (task
   * 90b2256e, круг 1). Drops the previous entity's pending title draft so it
   * cannot resurface on the reused field.
   *
   * Обновление версии ТОЙ ЖЕ мысли (ошибка e75e66c8) не затирает недописанный
   * черновик: поле меняется только если в нём показано прежнее серверное
   * значение; набранный пользователем текст остаётся, а `thought` уже несёт
   * новую версию для сравнения при blur-коммите.
   */
  const applyThought = (next: Thought): void => {
    const sameEntity = next.id === thought.id;
    const previousTitle = thought.title;
    const previousSynonymsText = thought.synonyms.join(', ');
    thought = next;
    if (!sameEntity) {
      // The previous entity's pending title mirror is settled (its debounce is
      // cancelled): the text belongs to another thought and must not be written
      // under the new target's key. A late in-flight write deletes its own row.
      titleDraftMirror.settle();
      titleDraftId = null;
    }
    applyThoughtIcon(iconBox, next);
    if (titleArea.value !== next.title) {
      const titleDirty =
        sameEntity &&
        titleArea.value !== previousTitle &&
        titleArea.value.trim() !== next.title;
      if (!titleDirty) {
        titleArea.value = next.title;
        resizeTitle();
      }
    }
    titleArea.classList.toggle('title-strike', next.marked_for_deletion === true);
    const nextSynonymsText = next.synonyms.join(', ');
    if (synonymsInput.value !== nextSynonymsText) {
      const synonymsDirty =
        sameEntity &&
        synonymsInput.value !== previousSynonymsText &&
        !synonymsEqual(parseSynonymsField(synonymsInput.value), next.synonyms);
      if (!synonymsDirty) {
        synonymsInput.value = nextSynonymsText;
      }
    }
    typeCombo.setValue(next.type_id);
    activeCheck.checked = next.active;
    activeCheck.disabled = next.is_protected && next.is_root;
    syncThoughtHeaderLock();
    // Живая шапка переживает смену мысли — флаг переходит на новую цель.
    if (!sameEntity || next.title !== previousTitle) {
      reminderFlag.setTarget(next.id, next.title);
    }
  };
  headerRetarget = (ctx): void => {
    if (ctx.ownerType === 'thought' && ctx.thought !== null) applyThought(ctx.thought);
  };
  headerShapeKey = `thought|${initial.type_id ?? ''}`;

  // The title height depends on layout; size it once mounted.
  queueMicrotask(resizeTitle);
  return box;
}

/**
 * «В фокус» из меню «Действия ▾»: `focusThoughtOnMap` показывает отказ
 * установки фокуса тостом сам и не отклоняет промис, но отказ ленивого
 * импорта `active-view.js` (сбой загрузки чанка) промис отклоняет. Обработчик
 * меню вызывается без ожидания, поэтому rejection гасится здесь тостом и
 * записью в журнал — иначе клик по команде молча ничего не делает
 * (ошибка 53d21e82). Второго тоста на штатный отказ фокуса нет: его уже
 * показал помощник.
 */
function focusOnMapFromMenu(focusOnMap: (id: string) => Promise<void>, thoughtId: string): void {
  if (!canSave()) {
    offlineNotice();
    return;
  }
  void focusOnMap(thoughtId).catch((error: unknown) => {
    console.error('[editor] не удалось открыть карту мыслей', error); // i18n: technical — диагностика для разработчика
    notice(t('editor.focusOnMapFailed', errText(error)), 'error');
  });
}

/**
 * Меню «Действия ▾» в шапке редактора: тот же набор команд, что у облачка
 * мысли в значениях свойств и на холсте (спецификация «Контекстное меню
 * мысли»), — единый конструктор `canvas/context-menu.ts`, без второго списка
 * команд. Отличия контекста:
 *
 * - команды открытия нет — мысль уже открыта в редакторе;
 * - «Добавить вложение» ведёт на вкладку «Вложения» этой мысли и сразу
 *   открывает диалог добавления — та же последовательность, что у палитры,
 *   меню облачка и дерева «Структур» (ошибка c0e28ac8);
 * - «В фокус» ставит мысль в фокус холста И показывает экран «Карта мыслей»
 *   (общий помощник `focusThoughtOnMap`) — иначе команда с другого экрана
 *   («Структуры», «Хроника», «События») не даёт видимого результата.
 *
 * Меню вызывается и с клавиатуры (Enter/Space на кнопке «Действия ▾»).
 */
async function openThoughtActionsMenu(thought: Thought, anchor: HTMLButtonElement): Promise<void> {
  // Импортируем лениво, чтобы не тащить холст в редактор и не плодить
  // циклические зависимости (canvas ↔ editor ↔ canvas/context-menu).
  const { showOutOfCanvasThoughtMenu } = await import('../canvas/context-menu.js');
  const { focusThoughtOnMap } = await import('../screens/active-view.js');
  // Мысль не в зоне холста: родителя для «налево (родственник)» резолвит фасад
  // меню вне холста — вместе с именем, чтобы диалог назвал якорь, а не мысль в
  // фокусе (ошибки 2baa78fb/89964a9b), и со сверкой сети после ответа.
  await showOutOfCanvasThoughtMenu(
    { anchor },
    {
      id: thought.id,
      title: thought.title,
      dir: 'siblings',
      trashed: thought.marked_for_deletion,
    },
    {
      hideOpenCommand: true,
      focusHandler: () => focusOnMapFromMenu(focusThoughtOnMap, thought.id),
      // «Добавить вложение» — та же последовательность, что у всех входов
      // команды (ошибка c0e28ac8): мысль показывается в редакторе, активна
      // вкладка «Вложения», открыт диалог добавления. Для уже открытой мысли
      // это делает no-op-путь `openThoughtInEditor` с опциями.
      attachmentHandler: (id) =>
        openThoughtInEditor(id, { tab: 'attachments', attachmentAdd: true }),
    },
  );
}

/** Opens the thought settings dialog (colours + font style + reset). */
function openThoughtSettings(thought: Thought): void {
  // Auto-acquire the thought lock for the lifetime of the dialog (task
  // 4f141756): every control commits its change immediately, so the lock
  // outlives the dialog itself. The helper handles LOCKED with a toast;
  // `onClose` releases on any close path (Save / Reset / Cancel / × / Esc).
  let handle: LockHandle | null = null;
  const style = resolveCloudStyle(thought);
  // Чужой захват: диалог открывается для чтения, а после его снятия сам
  // возвращается в редактирование (ошибки 4f18d9f5, 2301d73d).
  showThoughtStyleDialog({
    resolved: {
      fg: style.fg,
      bg: style.bg,
      bold: style.bold,
      italic: style.italic,
      underline: style.underline,
      strike: style.strike,
    },
    onApply: (patch) => saveThought(patch),
    onClose: () => void releaseHeld(handle),
    lock: { entityType: 'thought', entityId: thought.id },
  });
  void acquireOrShowBlocked('thought', thought.id).then((outcome) => {
    handle = lockHandleFromOutcome('thought', thought.id, outcome);
  });
}

/**
 * Opens the icon picker (Emoji/File/URL, 08-ui-spec.md §6.8). The picked value
 * is saved through `saveThought`; «Очистить» nulls the icon so the type default
 * shows through. A File pick (L16) first uploads the original into the
 * thought's attachments — the icon becomes a ≤256 KiB preview and
 * `icon_attachment_id` points at the stored attachment so Ctrl-hover shows the
 * full picture.
 */
function changeThoughtIcon(thought: Thought): void {
  void showIconDialog({
    current: {
      icon: thought.icon,
      kind: thought.icon_kind,
      color: thought.icon_color ?? null,
      attachmentId: thought.icon_attachment_id ?? null,
    },
    // Выбор чужой картинки-вложения добавляет ЭТУ мысль владельцем
    // (тех.проект f9b8917c, ошибка c37981b7).
    owner: { type: 'thought', id: thought.id },
    onPick: (result) => savePickedIcon(thought, result),
  });
}

/** Persists a picked icon; file picks store the original as an attachment (L16). */
async function savePickedIcon(
  thought: Thought,
  result: IconPickResult,
): Promise<boolean | IconPickOutcome> {
  const networkId = requireNetworkId();
  // Применение текущего вложения-иконки без изменений сохраняет его id
  // (ошибка 846c426a); новый файл перезапишет его ниже после загрузки.
  let attachmentId: string | null = result.attachmentId ?? null;
  if (result.source !== undefined) {
    const comma = result.source.dataUrl.indexOf(',');
    const dataBase64 = comma === -1 ? '' : result.source.dataUrl.slice(comma + 1);
    try {
      const attachment = await etn.attachments.uploadFile(networkId, 'thought', thought.id, {
        title: result.source.name.trim() !== '' ? result.source.name.trim() : 'file',
        mime_type: result.source.mime,
        data_base64: dataBase64,
      });
      attachmentId = attachment.id;
    } catch (err) {
      notice(t('editor.notSucceededLoadFileAttachments', errText(err)), 'error');
      return false;
    }
    // The attachments tab (if built) reloads and the 📎 indicator repaints —
    // same notification path as a paste from the comment field.
    invalidateQueries(queryKeys.indicators(thought.id));
    invalidateQueries(queryKeys.attachments('thought', thought.id));
  }
  // `icon_attachment_id: null` clears a stale link on emoji/URL/clear picks.
  const ok = await saveThought({
    icon: result.icon,
    icon_kind: result.kind,
    icon_color: result.color,
    icon_attachment_id: attachmentId,
  });
  // id созданного вложения — для истории последних иконок (задача 0fc95a2b).
  return ok ? { ok: true, attachmentId } : false;
}

/**
 * Placeholder header shown while a freshly-targeted thought is loading
 * (`etn.thoughts.get` in flight). The icon slot becomes a spinning preloader
 * so the user gets a visible "still working" cue on heavy thoughts that may
 * take up to a few seconds to fully resolve. The thought id sits in the
 * title placeholder — it is the only reliable identifier until the entity
 * arrives, and it also matches the chrome of the focused-thought placeholder
 * the editor shows when the canvas has no network open.
 *
 * Mirrors `buildThoughtHeader`'s top-row structure so the transition to the
 * real header is visually seamless (no height jump, no extra row).
 */
function buildThoughtHeaderLoading(thoughtId: string): HTMLElement {
  // A placeholder has no retarget hook: its header is structurally different
  // from a loaded one, so the loading→loaded transition rebuilds it (task
  // 90b2256e).
  headerRetarget = null;
  headerShapeKey = 'thought|@loading';
  const box = div('editor-fields');
  const topRow = div('editor-top-row');

  const iconBox = el('span', 'editor-icon-box editor-icon-loading');
  iconBox.setAttribute('aria-label', t('editor.loadingThought'));
  iconBox.append(svgIcon('loader', 18));
  topRow.append(iconBox);

  const titleArea = fieldTextarea({
    extraClass: 'editor-title-input',
    bare: true,
  }) as HTMLTextAreaElement;
  titleArea.value = t('editor.loading', thoughtId.slice(0, 8));
  titleArea.maxLength = 400;
  titleArea.rows = 1;
  titleArea.readOnly = true;
  titleArea.placeholder = t('chronoTab.title');
  titleArea.style.height = 'auto';
  titleArea.style.height = `${titleArea.scrollHeight}px`;
  topRow.append(titleArea);

  box.append(topRow);
  // The loading state has no editable metadata yet — render an empty rows
  // container so the header height matches the loaded one (no jump on swap).
  box.append(div('editor-header-row'));
  return box;
}

/**
 * Placeholder header for a link whose entity has not been fetched yet.
 * Currently unused (links always arrive inline from the click handler) but
 * kept for symmetry — the editor's `currentEditorContext()` already returns
 * `link: null` for a freshly-targeted link until the first render, and a
 * future entry point (deep link, paste-id) may need it.
 */
function buildLinkHeaderLoading(linkId: string): HTMLElement {
  headerRetarget = null;
  headerShapeKey = 'link|@loading';
  const box = div('editor-fields');
  const row = div('editor-header-row');
  const placeholder = el(
    'span',
    'muted editor-icon-loading',
    t('editor.loadingLink', linkId.slice(0, 8)),
  );
  row.append(placeholder);
  box.append(row);
  return box;
}

/** Builds the link header form (type + active). */
function buildLinkHeader(initial: Link): HTMLElement {
  // Команда «Напоминание» адресует флаг шапки мысли: в редакторе связи его
  // нет, и прежний адресат не должен пережить смену сущности (задача 8572ef40).
  headerReminderFlag = null;
  // Same in-place retarget contract as the thought header (task 90b2256e):
  // handlers read the current `link`, `applyLink` mutates values only.
  let link = initial;
  const networkId = requireNetworkId();
  const box = div('editor-fields');

  // Single row: link type + appearance (palette) + active toggle
  // (08-ui-spec.md §6.2.2).
  const row = div('editor-header-row');

  // Searchable type picker (L6/L21): the link-type tree without the root;
  // rows show forward/reverse names and the resolved line look.
  // Quick type creation (карточка «Быстрое создание типа из поля ввода»):
  // a query without matches grows a «Создать новый» row opening the
  // unified «Свойство / связь» dialog with the forward name prefilled; the
  // created type is applied when the dialog closes and the caret moves into
  // the comment field — same flow as in the thought header.
  let focusCommentAfterTypeSave = false;
  const typeCombo = buildEntityCombo({
    networkId,
    kind: 'link-types',
    value: link.type_id,
    placeholder: t('addDialog.placeholder.withoutType'),
    emptyLabel: t('addDialog.placeholder.withoutType'),
    onChange: (typeId) => {
      void saveLink(link, { type_id: typeId }).then((ok) => {
        const focusComment = focusCommentAfterTypeSave;
        focusCommentAfterTypeSave = false;
        if (ok && focusComment) focusEditorComment(shownThoughtId());
      });
    },
    onCreateNew: async (_query) => {
      // Создание типа связи теперь идёт через единый диалог свойства
      // (требование 09f692ff, задача 09201bd4): пользователь выбирает
      // `value_type = 'link'`, вводит имена сторон, сервер автоматически
      // создаёт связанный link_type. `query` подсказывает имя в поле
      // «Имя в источнике» как начальное значение.
      return new Promise<string | null>((resolve) => {
        openPropertyManagerEditor(
          null,
          () => undefined,
          (created) => {
            focusCommentAfterTypeSave = true;
            resolve(created.id);
          },
          // initialName от вызывающей стороны; в новой форме — это имя
          // первой стороны (name_forward).
          { initialSide: 'source' },
        );
      });
    },
  });

  const settingsBtn = iconButton({
    icon: svgIcon('palette', 14),
    title: t('common.appearance'),
    onClick: () => openLinkSettings(link),
  });

  const activeRow = checkboxRow({ label: t('editor.label.aktualno'), checked: link.active });
  const activeLabel = activeRow.row;
  const activeCheck = activeRow.input;
  activeCheck.addEventListener('change', () => {
    void saveLink(link, { active: activeCheck.checked });
  });

  row.append(typeCombo.root, settingsBtn, activeLabel);
  box.append(row);

  /**
   * Чужой захват связи (ошибка 4f18d9f5): выбор типа и «актуально» — только
   * чтение, как и запись, которую отклонит сервер. Кнопка оформления остаётся:
   * она открывает диалог, который сам переходит в режим чтения.
   */
  const syncLinkHeaderLock = (): void => {
    const blocked = foreignLockHeld('link', link.id);
    typeCombo.setDisabled(blocked);
    activeCheck.disabled = blocked;
  };
  syncLinkHeaderLock();
  bindHeaderLockSync(syncLinkHeaderLock);

  /** Applies another link of the same type to the live header, values only. */
  const applyLink = (next: Link): void => {
    link = next;
    typeCombo.setValue(next.type_id);
    activeCheck.checked = next.active;
    syncLinkHeaderLock();
  };
  headerRetarget = (ctx): void => {
    if (ctx.ownerType === 'link' && ctx.link !== null) applyLink(ctx.link);
  };
  headerShapeKey = `link|${initial.type_id ?? ''}`;

  return box;
}

/** Opens the link settings dialog (line colour/style/width + reset). */
function openLinkSettings(link: Link): void {
  // Auto-acquire the link lock (task 4f141756) — see `openThoughtSettings`.
  let handle: LockHandle | null = null;
  // L21: the type line style resolves along the ancestor chain; an untyped
  // link resolves the root type.
  const type = resolveLinkTypeVisual(store.state.linkTypes, link.type_id);
  // Чужой захват — диалог только для чтения с обратным переходом при снятии
  // (ошибки 4f18d9f5, 2301d73d).
  showLinkStyleDialog({
    resolved: {
      color: link.color ?? type.color,
      style: link.style ?? type.style,
      width: link.width ?? type.width,
    },
    onApply: (patch) => saveLink(link, patch).then(() => undefined),
    onClose: () => void releaseHeld(handle),
    lock: { entityType: 'link', entityId: link.id },
  });
  void acquireOrShowBlocked('link', link.id).then((outcome) => {
    handle = lockHandleFromOutcome('link', link.id, outcome);
  });
}

/** Test hooks (renderer editor-mount regression test); not part of the app API. */
export const editorInternals = {
  /** Registered «Комментарий» sections — must not grow per `mountEditor` call. */
  mainSectionCount: (): number => mainSectionBuilders.length,
  /**
   * «В фокус» из меню «Действия ▾» (ошибка 53d21e82): тест подаёт
   * отклоняющий `focusOnMap` и проверяет, что rejection погашен тостом, а не
   * уходит в unhandled.
   */
  focusOnMapFromMenu,
  /** Comma-separated synonyms field parser (editor-shaking regression). */
  parseSynonymsField,
  /** Order-sensitive synonym list equality (editor-shaking regression). */
  synonymsEqual,
  /** Loader-only thought header for in-flight entity tests (bug 9d1d27c9 §4). */
  buildThoughtHeaderLoading,
  /** Loader-only link header (kept for symmetry with the thought header). */
  buildLinkHeaderLoading,
  /**
   * Подписка «живой» шапки на кэш захватов (ошибка 201233ba): тест проверяет,
   * что переход кэша (снятие чужого захвата) пересчитывает поля без смены
   * фокуса, а `releaseHeaderLockSync` снимает подписку при пересборке.
   */
  bindHeaderLockSync,
  releaseHeaderLockSync,
  /**
   * Метка корзины в заголовке панели (задача ff991fb2): тест проверяет, что
   * помеченная мысль открывается с кликабельным признаком корзины, ведущим в
   * общий диалог восстановления/удаления.
   */
  buildTrashTitleMark,
  /**
   * `saveThought` (template-vs-render ordering regression, карточка
   * e477173f): тест мокает `window.etn` и подписывается на store, проверяя,
   * что шаблонный комментарий создаётся ДО отражения апдейта в store.
   */
  saveThought,
  /**
   * `saveLink` (ошибка 92618488): тест проверяет перенос цели/выделения/ребра
   * фокуса на новый id, когда ответ PATCH вернул новую связь (рабочий слой).
   */
  saveLink,
  /**
   * Сколько раз строилась вкладка за время жизни модуля (ошибка 786bcd69:
   * смена типа обязана перечитать набор свойств — вкладка «Свойства» должна
   * быть построена заново). Кэш вкладок снаружи не наблюдаем, поэтому тест
   * читает счётчик.
   */
  paneBuildCount: (id: EditorTabId): number => paneBuildCounts.get(id) ?? 0,
  /**
   * Сколько раз собирался СКЕЛЕТ редактора (полоса вкладок + хост вкладок)
   * за время жизни модуля (задача 90b2256e: переход loading→loaded не должен
   * пересобирать каркас — прирост ровно на единицу).
   */
  skeletonBuildCount: (): number => skeletonBuildCount,
  /**
   * Активирует вкладку так же, как клик по её кнопке (ошибка 05bd8809):
   * тест строит вкладку «Вложения», уводит фокус на другую вкладку, шлёт
   * событие и проверяет, что возврат на «Вложения» пересобирает вкладку и
   * перечитывает список. Кнопки вкладок снаружи недоступны.
   */
  activateTab: (id: EditorTabId): void => activateEditorTab(id),
  /**
   * Тестовый шов входов «Перейти в комментарий»/«Перейти к дневнику текущей
   * мысли» (задача fd1ed139): подменяет DOM-корень панели, владельца
   * отрисованной сущности, хост вкладок и показанную вкладку, не монтируя весь
   * каркас рабочего стола. `null` — сброс в пустое состояние. Нужен юнит-кейсам
   * режимных условий входа (скрытый редактор, вкладка без записи
   * `EDITOR_ACTIVE_TAB`, фокус просмотра/таблицы, несохранённая правка);
   * реальный путь монтирования проверяет сценарий стенда.
   */
  setRevealPanelForTest: (
    slice: {
      scrollBox: HTMLElement | null;
      renderCtx: EditorContext | null;
      paneHost: HTMLElement | null;
      shownTab: EditorTabId;
    } | null,
  ): void => {
    if (slice === null) tabEntryMemory.clear();
    scrollBox = slice?.scrollBox ?? null;
    renderCtx = slice?.renderCtx ?? null;
    paneHostEl = slice?.paneHost ?? null;
    shownTab = slice?.shownTab ?? 'main';
  },
};
