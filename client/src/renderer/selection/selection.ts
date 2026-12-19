/**
 * Selection panel (H16, 08-ui-spec.md §5; 09-scenarios.md E).
 *
 * - Ctrl+click toggles a cloud in the selection; Ctrl+click on an ellipse adds
 *   all parents/children of that thought;
 * - panel (left) appears while the selection is non-empty: list of titles plus
 *   a top menu bar with three menus:
 *   - «Выделение» — grow the list (children/parents of everything selected, a
 *     picked thought) and clear it;
 *   - «Действия» — focus-link operations (`link_to_focus`/`unlink_from_focus`,
 *     "focus as the only parent"), export (markdown/pdf/html via the async job
 *     API + polling download) and delete;
 *   - «Свойства» — activity, visual style, type and property values;
 * - group operations go through `thoughts.batch` unless the server API forces
 *   per-entity calls (style, "only parent", property values).
 */

import { focusFromUi, scheduleRefresh, requireNetworkId } from '../app.js';
import { t } from '../lib/i18n.js';
import {
  setAddToSelectionHook,
  setBulkSelectionHook,
  showOutOfCanvasThoughtMenu,
} from '../canvas/context-menu.js';
import { buildMultiThoughtSnapshot, type SnapshotDeps } from '../canvas/clipboard.js';
import {
  getRef,
  invalidateRef,
  onThoughtRefInvalidated,
  setSelectionClickHooks,
} from '../canvas/canvas.js';
// Строки панели выделенных рисует общая фабрика облачка мысли (профиль `chip`):
// значок, цвета, начертание, бледность и метка корзины — как в любом списке.
import { createThoughtCloud } from '../lib/thought-cloud.js';
import { registerDropActions, wireExternalDragSource } from '../canvas/drag-cloud.js';
import { pickThoughtsDialog, pickedThoughtIds } from '../canvas/add-dialog.js';
import { showThoughtStyleDialog, type ThoughtStylePatch } from '../editor/style-dialog.js';
import { showExportEtnxDialog } from '../import-export/export-dialog.js';
import { showImportEtnxDialog } from '../import-export/import-dialog.js';
import { confirmDialog, errorDialog } from '../lib/dialog.js';
import { button, div, errText, span } from '../lib/dom.js';
import {
  archiveDialogLabels,
  archiveErrorText,
  exportDialogLabels,
  saveResultFailure,
} from '../lib/main-failure.js';
import { etn } from '../lib/etn.js';
import { markThoughtCommentPreview } from '../lib/hover-preview.js';
import { MENU_SEPARATOR, showMenuAt, type MenuItem } from '../lib/menu.js';
import { notice } from '../lib/notice.js';
import { resolveThoughtTypeVisual } from '../lib/type-tree.js';
import { store } from '../state.js';
import { select } from '../lib/ui/state.js';
import { planSelectionRows, selectionRowTitles } from '../lib/pure.js';
import { pickLinkType, pickThoughtType, showSelectionPropertiesDialog } from './dialogs.js';
import { openThoughtDeleteDialog, openThoughtGroupDeleteDialog } from '../trash.js';
import {
  THOUGHT_RESOLVE_MAX_IDS,
  type ExportEtnxOptions,
  type ExportFormat,
  type ExportRequest,
  type ThoughtRef,
} from '@etn/shared';
import { uiButton } from '../lib/ui/button.js';
import { isInBaseLayer } from '../lib/layer-base.js';
import { openMergeDialog } from '../screens/layer-thought-merge.js';
import {
  applyCaretFrame,
  currentCaret,
  getCurrent,
  onCaretChange,
  registerCaretContainer,
  setCurrent,
  unregisterCaretContainer,
} from '../lib/ui/current-element.js';
import { createListNav, type ListNavHandle } from '../lib/ui/list.js';

/** Panel chrome the selection module renders into. */
let host: HTMLElement | null = null;
let listHost: HTMLElement | null = null;
/**
 * Стрелочная навигация строк (общее ядро списков `lib/ui/list.ts` →
 * `nav-core.ts`, решение заказчика 2026-11-28, задача 02a99e32). `null` —
 * панель не смонтирована.
 */
let nav: ListNavHandle<string> | null = null;
/** Rendered rows keyed by thought id; updated by difference, never rebuilt whole. */
const rows = new Map<string, SelectionRowEntry>();
/** Last rendered id order — the source of the diff plan. */
let rowOrder: string[] = [];
/**
 * Metadata of selection rows, kept across re-renders so an unresolved
 * re-resolve never blanks a name. Own cache (not the canvas one) because the
 * selection may hold thoughts outside the focus neighbourhood.
 */
const refCache = new Map<string, ThoughtRef>();
/** Last known non-empty title per id — shown while a re-resolve is in flight. */
const labelCache = new Map<string, string>();
/**
 * Поколение контекста резолва (ошибка b213cf60). Растёт на каждой внешней
 * инвалидации: монтирование панели, `invalidateAllRefs` (смена слоя),
 * точечный сброс ref-а, смена сети. Ответ прежнего поколения не публикуется —
 * иначе поздний ответ старого слоя/сети заполнил бы уже очищенный кэш.
 */
let resolveGeneration = 0;
/**
 * id → поколение запроса в полёте. Именно поколение, а не флаг: `finally`
 * старого запроса не должен снимать метку нового, иначе на один id придёт
 * второй параллельный запрос (ошибка b213cf60).
 */
const resolving = new Map<string, number>();
/**
 * id, по которым запрос в текущем поколении уже был. Отсутствие ref в
 * успешном ответе — нормальный ответ контракта (`thoughts.resolve` возвращает
 * только найденные), поэтому повторять запрос нельзя: панель крутила
 * `render → resolveRows → render` бесконечно (ошибка b213cf60).
 */
const attempted = new Set<string>();
/**
 * id, подтверждённо отсутствующие в текущем контексте (успешный ответ без
 * ref). Строка показывает «недоступна» и не переспрашивается до внешней
 * инвалидации. Отказ запроса сюда НЕ попадает: absence не подтверждено.
 */
const unavailable = new Set<string>();
/** Последняя сеть отрисовки: смена сети гасит кэши и поколение резолва. */
let renderedNetworkId: string | null = null;
/** Unsubscribe of the canvas ref-invalidation signal (re-wired on remount). */
let unsubRefInvalidation: (() => void) | null = null;
/** Coalesces multiple invalidation signals into one row repaint. */
let renderPending = false;
/** Test seam: number of entered `render()` calls (guard-selection-resolve-loop). */
let renderCount = 0;

/** One rendered selection row: its element plus the ref/title it was built from. */
interface SelectionRowEntry {
  el: HTMLElement;
  ref: ThoughtRef | null;
  title: string;
}

/** Mounts the selection panel into the workspace selection host. Returns a
 *  teardown handle that releases the narrow selection subscription — otherwise
 *  every workspace remount adds another live subscriber on the `selection`
 *  slice (ошибка 37b713de). */
export function mountSelection(
  selectionHost: HTMLElement,
  options: { caretContainerId?: string } = {},
): () => void {
  host = selectionHost;
  host.replaceChildren();

  const header = div('selection-header');
  const title = span(t('selection.selection'), 'selection-title');
  const clearButton = uiButton({
    label: '✕',
    role: 'secondary',
    size: 's',
    title: t('addDialog.title.clearList'),
    onClick: () => clearSelection(),
  });
  header.append(title, clearButton);
  const menuBar = div('selection-menu');
  const menus: Array<[string, () => MenuItem[]]> = [
    [t('selection.selection'), buildSelectionMenu],
    [t('selection.actions'), buildActionsMenu],
    [t('editor.title.properties'), buildPropertiesMenu],
  ];
  for (const [label, build] of menus) {
    const btn = button(label, () => openMenuBelow(btn, build()), 'selection-menu-btn');
    menuBar.append(btn);
  }
  listHost = div('selection-list');
  host.append(header, menuBar, listHost);

  // Каретка панели выделения (элемент af1b8485, задача 02a99e32): текущая
  // строка списка — та же позиция окна; механика `roving` — Tab входит в
  // текущую строку, корень Tab не ловит.
  const caretContainerId = options.caretContainerId ?? 'workspace.selection';
  registerCaretContainer({
    id: caretContainerId,
    mechanic: 'roving',
    root: listHost,
    keys: () => rowOrder,
    elementOf: (id) => rows.get(id)?.el ?? null,
  });
  // Стрелки по строкам: правила (↑/↓, Home/End, Enter-активация) живут в общем
  // ядре списков, здесь — только связь с кареткой окна (решение заказчика
  // 2026-11-28, задача 02a99e32; образец — панель задач).
  nav = createListNav<string>(
    listHost,
    {
      entries: () => rowOrder,
      tokenOf: (id) => id,
      elementOf: (id) => rows.get(id)?.el ?? null,
      // Подсветку строки рисует рамка каретки окна, не список.
      applyHighlight: () => undefined,
      onClick: (target) => {
        const rowEl = target.closest?.('[data-selection-id]') as HTMLElement | null;
        const id = rowEl?.dataset['selectionId'];
        if (id !== undefined) setCurrent(caretContainerId, id);
      },
      onActivate: (id) => focusFromUi(id),
    },
    {
      onCurrentChange: (id) => {
        if (id === null) return;
        // Каретка уже здесь (переход пришёл от неё же) — цикла не заводим.
        if (
          currentCaret()?.containerId === caretContainerId &&
          getCurrent(caretContainerId) === id
        ) {
          return;
        }
        setCurrent(caretContainerId, id);
      },
    },
  );
  // Каретка сменилась извне (F6, клик по строке) — список встаёт на ту же строку.
  const stopCaretSync = onCaretChange((position) => {
    if (position?.containerId !== caretContainerId) return;
    if (position.key !== null && nav !== null && nav.token() !== position.key) {
      nav.setCurrent(position.key);
    }
  });

  // A remount replaces the panel: drop the row bookkeeping of the previous host.
  rows.clear();
  rowOrder = [];
  refCache.clear();
  labelCache.clear();
  resolving.clear();
  attempted.clear();
  unavailable.clear();
  resolveGeneration += 1;
  renderedNetworkId = store.state.networkId;

  // Ctrl+click wiring (spec §5.1) and list drag-n-drop (§5.5): rows drag onto
  // canvas clouds/zones, and canvas drags can be dropped into the list.
  setAddToSelectionHook((id) => toggleSelection([id]));
  // Массовые команды зоны (задача 10f61d81) — весь состав зоны одной
  // операцией: дедупликация и игнор отсутствующих живут в самих функциях.
  setBulkSelectionHook({
    add: (ids) => addToSelection([...ids]),
    remove: (ids) => removeFromSelection([...ids]),
  });
  setSelectionClickHooks({
    onCloudClick: (id) => toggleSelection([id]),
    onEllipseClick: (id, direction) => void addNeighborsOf(id, direction),
  });
  registerDropActions({ addToSelection });

  // Панель держит собственный кэш строк, поэтому сброс ref-кэша холстом
  // (invalidateRef на правку мысли — локальную или realtime) должен обновить и
  // её строки. Сигнал точечный: перерисовка коалесцируется в микрозадачу, так
  // что цикл invalidateRef по выделению даёт один рендер.
  if (unsubRefInvalidation !== null) unsubRefInvalidation();
  unsubRefInvalidation = onThoughtRefInvalidated((id) => {
    if (id === null) {
      refCache.clear();
      labelCache.clear();
      // Смена слоя/полный сброс: разрешённое заново — в новом контексте и
      // новом поколении; подтверждённые отсутствия больше не действуют.
      attempted.clear();
      unavailable.clear();
      resolveGeneration += 1;
      scheduleRender();
      return;
    }
    if (!store.state.selection.includes(id)) return;
    refCache.delete(id);
    attempted.delete(id);
    unavailable.delete(id);
    // Поздний ответ прежнего поколения не должен вернуть старую метку.
    resolveGeneration += 1;
    scheduleRender();
  });

  // Узкая подписка: панель перерисовывается ТОЛЬКО при изменении состава
  // выделения (ошибка 3a64e680). Раньше панель подписывалась на весь store и
  // на каждое событие (ответы фокуса, догрузка длинных списков, статус
  // realtime) полностью пересобирала список — он мигал, а на время
  // асинхронного resolve имена подменялись id. Подписка немедленная: текущий
  // состав отрисовывается сразу, до первого изменения.
  const unsubscribeSelection = subscribeSelectionChanges(() => render());

  return () => {
    unsubscribeSelection();
    stopCaretSync();
    nav?.destroy();
    nav = null;
    unregisterCaretContainer(caretContainerId);
    host = null;
  };
}

// ---------------------------------------------------------------------------
// Selection state
// ---------------------------------------------------------------------------

/**
 * Узкая подписка панели выделенных на срез `selection` магазина. Экспортирована
 * ради сторожа «событие пагинации не перерисовывает панель выделенных»: тест
 * подписывается тем же путём и считает вызовы. Панель обязана реагировать
 * только на состав выделения — прочие апдейты (ответы фокуса, догрузка
 * длинных списков, статус realtime) её рисовать не должны (ошибка 3a64e680).
 */
export function subscribeSelectionChanges(fn: (ids: readonly string[]) => void): () => void {
  return select((s) => s.selection, fn);
}

/** Coalesced row repaint: several invalidation signals in one tick — one render. */
function scheduleRender(): void {
  if (renderPending) return;
  renderPending = true;
  queueMicrotask(() => {
    renderPending = false;
    if (host?.isConnected === true) render();
  });
}

/** Refreshes the panel visibility and rows from the current selection. */
function render(): void {
  if (host === null || listHost === null) return;
  renderCount += 1;
  const networkId = store.state.networkId;
  if (networkId !== renderedNetworkId) {
    // Смена сети: прежние ref-ы и подтверждённые отсутствия относятся к её
    // контексту — гасим их вместе с поколением полётных запросов.
    renderedNetworkId = networkId;
    refCache.clear();
    labelCache.clear();
    attempted.clear();
    unavailable.clear();
    resolveGeneration += 1;
  }
  const ids = store.state.selection;
  host.classList.toggle('hidden', ids.length === 0);
  if (ids.length === 0) {
    listHost.replaceChildren();
    rows.clear();
    // Пустое выделение — все прежние попытки резолва больше не актуальны:
    // повторное добавление id должно получить новую попытку (b213cf60,
    // замечание верификатора).
    forgetResolveAttempts(rowOrder);
    rowOrder = [];
    applyCaretFrame();
    nav?.refresh();
    return;
  }
  const title = host.querySelector('.selection-title');
  if (title !== null) title.textContent = t('selection.selection2', ids.length);

  // Точечное обновление по разнице: пропавшие строки убираются, существующие
  // переставляются, отсутствующие создаются, а изменившиеся (пришло новое имя
  // или оформление) пересобираются поштучно. Полная пересборка списка
  // запрещена — она и давала мигание (ошибка 3a64e680).
  const plan = planSelectionRows(rowOrder, ids);
  for (const id of plan.removed) {
    rows.get(id)?.el.remove();
    rows.delete(id);
    // Снятая с выделения мысль при возврате получает новую попытку resolve:
    // иначе после отказа строка оставалась пустой навсегда (b213cf60).
    forgetResolveAttempts([id]);
  }
  const titles = selectionRowTitles(ids, refCache, labelCache, unavailable);
  for (const id of plan.order) {
    const ref = refCache.get(id) ?? null;
    const text = titles.get(id) ?? '';
    const entry = rows.get(id);
    if (entry === undefined || entry.ref !== ref || entry.title !== text) {
      const el = buildRow(id, ref, text);
      if (entry === undefined) {
        rows.set(id, { el, ref, title: text });
      } else {
        entry.el.replaceWith(el);
        rows.set(id, { el, ref, title: text });
      }
    }
    const current = rows.get(id);
    if (current !== undefined) listHost.append(current.el);
  }
  rowOrder = [...ids];
  void resolveRows(ids);
  // Строки пересобраны (узлы новые) — каретка окна показывает рамку на текущей
  // строке панели; владелец зовёт repaint после своей отрисовки (контракт
  // `current-element.ts`, замечание приёмки 02a99e32).
  applyCaretFrame();
  // Навигация переприменяет текущую сущность по ключу после перерисовки строк.
  nav?.refresh();
}

/**
 * Forces a selection-row repaint (S13): the rows re-resolve their refs, so
 * thoughts that just moved to/from the trash repaint their marks. Called after
 * the group-delete dialog applies its batch — the panel stays open with the
 * same contents, only the per-row state (trash mark) may change.
 */
export function refreshSelectionPanel(): void {
  if (host?.isConnected !== true) return;
  // Сброс кэша: render() пересоберёт строки по разнице (ref отличается) и
  // заново разрешит свежие метки корзины/актуальности. Поколение сдвигается,
  // чтобы поздний ответ прежнего запроса не вернул старые метки, а сброшенные
  // id снова получили ровно одну попытку.
  for (const id of store.state.selection) {
    refCache.delete(id);
    attempted.delete(id);
    unavailable.delete(id);
  }
  resolveGeneration += 1;
  render();
}

/** Builds one selection row (a factory chip plus its remove button). */
function buildRow(id: string, ref: ThoughtRef | null, title: string): HTMLElement {
  // Строка — фабричное мини-облачко (профиль `chip`): значок, цвета мысли,
  // бледность неактуальной и метка корзины. Неразрешённое имя — пустая строка
  // либо прежняя подпись, но НИКОГДА не id (ошибка 3a64e680).
  const item = createThoughtCloud(ref ?? { id, title }, {
    profile: 'chip',
    // Ширина — по строке панели выбранных: имя обрезается многоточием
    // по ней, а не растягивает панель.
    width: 'container',
    actions: {
      onClick: (targetId) => {
        // Click on the row focuses the thought (canvas + editor repaint);
        // it stays in the selection. Отказ установки фокуса показывается
        // тостом единым UI-входом (ошибка 1656ef58).
        focusFromUi(targetId);
      },
      onContextMenu: (event) => {
        event.stopPropagation();
        // Та же композиция команд, что у облачка холста, без команды
        // выделения (§5.1): запись уже выделена. Строка панели — вне холста,
        // поэтому «налево» создаёт под родителем САМОЙ мысли: родителя и
        // сверку сети после ответа держит фасад (ошибка 2baa78fb).
        // Неразрешённое имя — пустая строка, никогда не id.
        void showOutOfCanvasThoughtMenu(
          { event },
          { id, title, dir: 'siblings' },
          { hideSelectionCommand: true },
        );
      },
    },
  });
  item.classList.add('selection-item');
  // Адрес строки для каретки панели выделения (`current-element.ts`).
  item.dataset['selectionId'] = id;
  // A row drags onto the canvas like a zone cloud (§5.5): link onto a
  // cloud, Ctrl for reparent, drop into parents/children to link to focus.
  wireExternalDragSource(item, id, 'selection');
  // Stage 3: no per-indicator icons in the selection list — Ctrl+hover on
  // the row shows the thought's permanent comment.
  markThoughtCommentPreview(item, id, title);
  const removeBtn = uiButton({
    label: '✕',
    role: 'secondary',
    size: 's',
    title: t('selection.title.removeSelection'),
    onClick: () => toggleSelection([id]),
  });
  // Keep the row click (focus) from firing alongside the removal.
  removeBtn.addEventListener('click', (event) => event.stopPropagation());
  item.append(removeBtn);
  return item;
}

/**
 * Resolves metadata of the given ids into the panel's ref cache and repaints the
 * rows that got a new name. Chunked (`resolve` caps at 100 ids per call) and
 * best-effort: a failed resolve leaves the previous label in place — the id is
 * never shown as a name (ошибка 3a64e680).
 *
 * Единственный вход — `render()`. Обратного ребра «resolve → render» НЕТ
 * (ошибка b213cf60): ответ применяется точечно к строкам (`applyResolvedRows`),
 * а повторный запрос для уже спрошенных id запрещён (`attempted`). Успешный
 * ответ без ref — подтверждённое отсутствие: строка «недоступна» и больше не
 * переспрашивается; отказ запроса отсутствие не подтверждает и в «недоступна»
 * не попадает.
 */
async function resolveRows(ids: readonly string[]): Promise<void> {
  const networkId = store.state.networkId;
  if (networkId === null) return;
  const generation = resolveGeneration;
  const missing = ids.filter(
    (id) => !refCache.has(id) && !attempted.has(id) && resolving.get(id) !== generation,
  );
  if (missing.length === 0) return;
  for (const id of missing) {
    attempted.add(id);
    resolving.set(id, generation);
  }
  try {
    for (let i = 0; i < missing.length; i += THOUGHT_RESOLVE_MAX_IDS) {
      const chunkIds = missing.slice(i, i + THOUGHT_RESOLVE_MAX_IDS);
      const chunk = await etn.thoughts.resolve(networkId, chunkIds);
      if (generation !== resolveGeneration || networkId !== store.state.networkId) {
        // Поздний ответ прежнего контекста (сеть/слой): не публикуем. Свои
        // метки снимаем только там, где новый запрос не успел их занять, —
        // иначе его `resolving` обнулился бы и пошёл дубль. Если отброшенный
        // id остался в выделении, для него нужен один компенсирующий запрос:
        // иначе строка навсегда останется без имени (замечание верификатора:
        // инвалидация ДРУГОГО id при полётном resolve).
        let retry = false;
        for (const id of chunkIds) {
          if (resolving.get(id) === generation) {
            resolving.delete(id);
            attempted.delete(id);
            if (store.state.selection.includes(id)) retry = true;
          }
        }
        if (retry && host !== null) void resolveRows(store.state.selection);
        return;
      }
      // Публикуем пачки по мере получения: отказ следующей не теряет уже
      // разрешённые имена. Отсутствие ref в успешной пачке — подтверждённое
      // «недоступна», а не повод спросить ещё раз.
      const returned = new Set<string>();
      for (const ref of chunk) {
        returned.add(ref.id);
        refCache.set(ref.id, ref);
        if (ref.title !== '') labelCache.set(ref.id, ref.title);
        unavailable.delete(ref.id);
      }
      for (const id of chunkIds) {
        if (!returned.has(id)) unavailable.add(id);
      }
      applyResolvedRows();
    }
  } catch {
    // Имена остаются прежними (или пустыми) — на id не подменяем. Отказ не
    // подтверждает отсутствие мысли: «недоступна» не ставим. Одна попытка на
    // поколение (`attempted` остаётся) — сетевого шторма при недоступном
    // сервере нет.
  } finally {
    for (const id of missing) {
      if (resolving.get(id) === generation) resolving.delete(id);
    }
  }
}

/**
 * Точечно применяет разрешённые имена к УЖЕ отрисованным строкам: без
 * видимости/заголовка панели и без вызова `render()` — ребро «resolve →
 * render» и было источником бесконечного цикла (ошибка b213cf60). Порядок
 * строк не меняется; пересобираются только изменившиеся записи.
 */
function applyResolvedRows(): void {
  if (host === null || listHost === null) return;
  const ids = store.state.selection;
  const titles = selectionRowTitles(ids, refCache, labelCache, unavailable);
  for (const id of ids) {
    const entry = rows.get(id);
    if (entry === undefined) continue;
    const ref = refCache.get(id) ?? null;
    const text = titles.get(id) ?? '';
    if (entry.ref === ref && entry.title === text) continue;
    const el = buildRow(id, ref, text);
    entry.el.replaceWith(el);
    rows.set(id, { el, ref, title: text });
  }
  // Пересобранные строки — новые узлы: рамка каретки возвращается на текущую
  // (тот же контракт владельца, что и у `render()`).
  applyCaretFrame();
  nav?.refresh();
}

/**
 * Точечно обновляет строку выделения после изменения мысли (переименование,
 * смена оформления/типа/актуальности): мысль в выделении — сбрасываем её кэш и
 * перерисовываем ТОЛЬКО её строку. Нужен локальным производителям (мгновенный
 * отклик) и realtime: своё событие приходит асинхронно (B1), а панель подписана
 * лишь на состав выделения (ошибка 3a64e680).
 */
export function invalidateSelectionThought(thoughtId: string): void {
  if (!store.state.selection.includes(thoughtId)) return;
  refCache.delete(thoughtId);
  attempted.delete(thoughtId);
  unavailable.delete(thoughtId);
  // Поздний ответ прежнего поколения не должен вернуть устаревшее имя.
  resolveGeneration += 1;
  scheduleRender();
}

/** Toggles the given ids in the selection (adds when missing, else removes). */
export function toggleSelection(ids: string[]): void {
  const previous = store.state.selection;
  const current = new Set(previous);
  let changed = false;
  for (const id of ids) {
    if (current.has(id)) {
      current.delete(id);
    } else {
      current.add(id);
    }
    changed = true;
  }
  const removed = previous.filter((id) => !current.has(id));
  if (removed.length > 0) forgetResolveAttempts(removed);
  if (changed) store.update({ selection: [...current] });
}

/**
 * Adds ids to the selection; duplicates — both against the list already stored
 * and inside the batch itself (a shared parent of several selected thoughts
 * arrives once per thought) — are skipped (08-ui-spec.md §5.1).
 */
export function addToSelection(ids: string[]): void {
  if (ids.length === 0) return;
  const current = new Set(store.state.selection);
  const fresh = [...new Set(ids)].filter((id) => !current.has(id));
  if (fresh.length === 0) return;
  store.update({ selection: [...store.state.selection, ...fresh] });
}

/**
 * Removes the given ids from the selection (bulk filter command «удалить из
 * выделенных», 08-ui-spec.md §15.3): absent ids are ignored, no toggle.
 */
export function removeFromSelection(ids: string[]): void {
  if (ids.length === 0) return;
  const drop = new Set(ids);
  const kept = store.state.selection.filter((id) => !drop.has(id));
  if (kept.length !== store.state.selection.length) {
    forgetResolveAttempts(store.state.selection.filter((id) => drop.has(id)));
    store.update({ selection: kept });
  }
}

/** Clears the selection list (the panel hides itself on empty). */
function clearSelection(): void {
  forgetResolveAttempts(store.state.selection);
  store.update({ selection: [] });
}

/**
 * Забывает попытки резолва для id, покинувших выделение (ошибка b213cf60,
 * замечание верификатора). Снятие и повторное добавление — новое намерение
 * пользователя: id снова получает ровно одну попытку, иначе после отказа
 * запроса строка навсегда оставалась без имени. Имя в `refCache`/`labelCache`
 * не трогаем — известная подпись показывается сразу.
 */
function forgetResolveAttempts(ids: Iterable<string>): void {
  for (const id of ids) {
    attempted.delete(id);
    unavailable.delete(id);
  }
}

// ---------------------------------------------------------------------------
// Menus
// ---------------------------------------------------------------------------

/** Opens a menu right below its menu-bar button. */
function openMenuBelow(anchor: HTMLElement, items: MenuItem[]): void {
  const rect = anchor.getBoundingClientRect();
  showMenuAt(rect.left, rect.bottom + 2, items);
}

/** «Выделение» menu: grow and clear the selection list. */
function buildSelectionMenu(): MenuItem[] {
  return [
    {
      label: t('selection.label.addPodchinennyeThought'),
      onClick: () => void addNeighborsOfAll('children'),
    },
    {
      label: t('selection.label.addRoditelskieThought'),
      onClick: () => void addNeighborsOfAll('parents'),
    },
    {
      label: t('selection.label.addThought'),
      onClick: () => void addPickedThought(),
    },
    MENU_SEPARATOR,
    {
      label: t('selection.label.clearListSelectionThoughts'),
      onClick: () => clearSelection(),
    },
  ];
}

/** «Действия» menu: focus links, export, delete. */
function buildActionsMenu(): MenuItem[] {
  const focusId = store.state.focus?.focused.id;
  const needFocus = focusId === undefined;
  const hasSelection = store.state.selection.length > 0;
  // Задача f5c363a3: «слить в основу» — только для выбранных мыслей, изменённых
  // в текущем слое изменений.
  const overridden = new Set(store.state.layerOverrides.thought_ids);
  const mergeIds = isInBaseLayer() ? [] : store.state.selection.filter((id) => overridden.has(id));
  return [
    {
      label: t('selection.label.copyThought'),
      disabled: !hasSelection,
      onClick: () => void copySelection(),
    },
    {
      label: t('selection.label.mergeBase'),
      disabled: mergeIds.length === 0,
      onClick: () =>
        openMergeDialog(
          requireNetworkId(),
          mergeIds.map((id) => ({ id, title: getRef(id)?.title ?? id })),
        ),
    },
    MENU_SEPARATOR,
    {
      label: t('selection.addThoughtFocusRoditelskim'),
      disabled: needFocus,
      onClick: () => void linkFocus('child'),
    },
    {
      label: t('selection.doThoughtFocusOnlyParent'),
      disabled: needFocus,
      onClick: () => void makeFocusOnlyParent(),
    },
    {
      label: t('selection.addThoughtFocusPodchinennym'),
      disabled: needFocus,
      onClick: () => void linkFocus('parent'),
    },
    {
      label: t('selection.isklyuchitThoughtFocusParents'),
      disabled: needFocus,
      onClick: () => void unlinkFocus('child'),
    },
    {
      label: t('selection.isklyuchitThoughtFocusPodchinennyh'),
      disabled: needFocus,
      onClick: () => void unlinkFocus('parent'),
    },
    MENU_SEPARATOR,
    {
      label: t('selection.label.export'),
      submenu: [
        { label: t('selection.label.zipArchiveEtnx'), onClick: () => void runExport('etnx') },
        { label: 'Markdown', onClick: () => void runExport('markdown') },
        { label: 'PDF', onClick: () => void runExport('pdf') },
        { label: 'HTML', onClick: () => void runExport('html') },
      ],
    },
    {
      label: t('contextMenu.import'),
      onClick: () => void runImport(),
    },
    MENU_SEPARATOR,
    {
      label: t('actions.delete'),
      danger: true,
      onClick: () => void batchDelete(),
    },
  ];
}

/** «Свойства» menu: activity, style, type, property values. */
function buildPropertiesMenu(): MenuItem[] {
  return [
    {
      label: t('selection.label.markNeaktualnymi'),
      onClick: () => void batch({ op: 'set_inactive', args: {} }),
    },
    {
      label: t('selection.label.markAktualnymi'),
      onClick: () => void batch({ op: 'set_active', args: {} }),
    },
    MENU_SEPARATOR,
    {
      label: t('selection.label.editSettings'),
      onClick: () => void openStyleDialog(),
    },
    {
      label: t('selection.label.editTypeThoughts'),
      onClick: () => void openTypeDialog(),
    },
    {
      label: t('selection.label.editValueProperties'),
      onClick: () => showSelectionPropertiesDialog(store.state.selection),
    },
  ];
}

// ---------------------------------------------------------------------------
// «Выделение» operations
// ---------------------------------------------------------------------------

/** Adds children/parents of every selected thought to the selection. */
async function addNeighborsOfAll(dir: 'children' | 'parents'): Promise<void> {
  const ids = store.state.selection;
  if (ids.length === 0) return;
  const added: string[] = [];
  for (const id of ids) {
    await collectNeighbors(id, dir, added);
  }
  addToSelection(added);
}

/** Adds children/parents of one thought to the selection (Ctrl+ellipse).
 *  Also used by the structures view tree (L15, 08-ui-spec.md §15.8). */
export async function addNeighborsOf(id: string, direction: 'parent' | 'child'): Promise<void> {
  const added: string[] = [];
  await collectNeighbors(id, direction === 'parent' ? 'parents' : 'children', added);
  addToSelection(added);
}

/** Fetches one thought's neighbours into the accumulator. */
async function collectNeighbors(
  id: string,
  dir: 'children' | 'parents',
  out: string[],
): Promise<void> {
  const networkId = requireNetworkId();
  try {
    const neighbors = await etn.thoughts.neighbors(networkId, id, dir, 200);
    for (const neighbor of neighbors) out.push(neighbor.id);
  } catch (err) {
    notice(t('selection.notSucceededPoluchitNeighbours', errText(err)), 'error');
  }
}

/** Opens the universal thought picker and adds every picked thought. */
async function addPickedThought(): Promise<void> {
  const networkId = requireNetworkId();
  const result = await pickThoughtsDialog({ networkId, allowCreate: false, allowLinkType: false });
  const ids = pickedThoughtIds(result);
  if (ids.length === 0) return;
  addToSelection(ids);
}

// ---------------------------------------------------------------------------
// «Действия» operations
// ---------------------------------------------------------------------------

/**
 * Captures every thought in the current selection into the clipboard
 * (workplan L26). The snapshot includes each thought's permanent comment,
 * property values and attachments, plus the inter-thought links that live
 * entirely inside the selection.
 *
 * Called only by the «Скопировать мысли» item of the panel's «Действия»
 * menu — deliberately NOT wired to any hotkey (bug 627a0822): Ctrl+C always
 * copies the clicked/focused thought, never the panel's contents.
 */
export async function copySelection(): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  try {
    // Resolve lightweight metadata first to know each thought's type_id (so
    // we can later look up the source property keys).
    const refs = await etn.thoughts.resolve(networkId, ids.slice(0, 100));
    // Fetch full Thought rows in parallel — `get` returns the style and
    // type_id we need for the snapshot.
    const thoughts = await Promise.all(
      refs.map(async (r) => etn.thoughts.get(networkId, r.id).catch(() => null)),
    );
    const valid = thoughts.filter((t): t is NonNullable<typeof t> => t !== null);
    if (valid.length === 0) {
      notice(t('selection.notSucceededPoluchitThoughtKopirovaniya'), 'error');
      return;
    }
    const deps = makeSelectionSnapshotDeps(networkId);
    await buildMultiThoughtSnapshot(valid, deps);
    notice(t('selection.skopirovano', [valid.length, pluraliseThoughtsRu(valid.length)]));
  } catch (err) {
    notice(t('selection.notSucceededCopy', errText(err)), 'error');
  }
}

function pluraliseThoughtsRu(n: number): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return t('clipboard.thought');
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return t('clipboard.thought2');
  return t('clipboard.thoughts');
}

/** Build a SnapshotDeps bound to the selection panel / current network.
 *  Exported so the global Ctrl+C handler in `app.ts` can build the same
 *  snapshot when the user copies the focused thought via keyboard. */
export function makeSelectionSnapshotDeps(networkId: string): SnapshotDeps {
  const typeNames = new Map<string | null, string | null>();
  for (const t of store.state.thoughtTypes) {
    typeNames.set(t.id, t.name);
  }
  const linkTypeNames = new Map<
    string | null,
    { name_forward: string | null; name_reverse: string | null }
  >();
  for (const t of store.state.linkTypes) {
    linkTypeNames.set(t.id, { name_forward: t.name_forward, name_reverse: t.name_reverse });
  }
  const sourceName = store.state.networkList.find((n) => n.id === networkId)?.display_name;

  // Same property-key cache the context menu uses — the PropertyValue DTO
  // carries only the id, so we resolve the key through the type's effective
  // property list (cached per type_id). Для мысли без типа берём весь реестр
  // свойств сети (ошибка e1b5daa0): иначе её свойства терялись в снапшоте.
  const propertyKeyCache = new Map<string, string>();
  const registryPropertyKeys = new Map<string, string>();
  let registryKeysLoaded = false;
  async function resolveRegistryPropertyKeys(): Promise<Map<string, string>> {
    if (registryKeysLoaded) return registryPropertyKeys;
    try {
      const props = await etn.propertyRegistry.list(networkId);
      for (const prop of props) registryPropertyKeys.set(prop.id, prop.name);
      registryKeysLoaded = true;
    } catch {
      // Пустая карта; getProperties подстрахует name из DTO значения.
    }
    return registryPropertyKeys;
  }
  async function resolvePropertyKeys(thought: {
    type_id: string | null;
  }): Promise<Map<string, string>> {
    if (thought.type_id === null) return resolveRegistryPropertyKeys();
    const cached = propertyKeyCache.get(thought.type_id);
    if (cached !== undefined)
      return new Map(Object.entries(JSON.parse(cached) as Record<string, string>));
    try {
      const defs = await etn.types.listTypeProperties(networkId, 'thought_type', thought.type_id);
      const map = new Map<string, string>();
      // Ключ — реестровый id свойства (`property_id`), а не id строки привязки:
      // у легаси-привязок они разошлись (баг 7d094c26), и сопоставление по
      // `def.id` теряло значения при переносе/показе свойств.
      for (const def of defs) map.set(def.property_id, def.key);
      propertyKeyCache.set(thought.type_id, JSON.stringify(Object.fromEntries(map)));
      return map;
    } catch {
      return resolveRegistryPropertyKeys();
    }
  }

  return {
    sourceNetworkId: networkId,
    ...(sourceName !== undefined ? { sourceNetworkName: sourceName } : {}),
    getThought: (id) => etn.thoughts.get(networkId, id).catch(() => null),
    getPermanentComment: async (thoughtId) => {
      const list = await etn.comments.list(networkId, 'thought', thoughtId).catch(() => []);
      const perm = list.find((c) => c.kind === 'permanent');
      if (perm === undefined) return null;
      return { title: perm.title, body_md: perm.body_md };
    },
    getProperties: async (thoughtId) => {
      const thought = await etn.thoughts.get(networkId, thoughtId).catch(() => null);
      if (thought === null) return {};
      const [values, keys] = await Promise.all([
        etn.properties.get(networkId, 'thought', thoughtId).catch(() => []),
        resolvePropertyKeys(thought),
      ]);
      const out: Record<string, unknown> = {};
      for (const v of values) {
        // Свойства-связи приходят формой LinkPropertyValues (без .value) —
        // в подстановки идут только скаляры.
        if ('values' in v) continue;
        const key =
          keys.get(v.property_id) ??
          (typeof v.property_name === 'string' && v.property_name !== ''
            ? v.property_name
            : undefined);
        if (key === undefined) continue;
        out[key] = v.value;
      }
      return out;
    },
    getAttachments: async (thoughtId) => {
      const list = await etn.attachments.list(networkId, 'thought', thoughtId).catch(() => []);
      return list.map((a) => ({
        kind: a.kind,
        url: a.url,
        file_path: a.file_path,
        file_size: a.file_size,
        mime_type: a.mime_type,
        title: a.title,
        description: a.description,
      }));
    },
    getLinksForThought: async (thoughtId) => {
      const grouped = await etn.links.listByThought(networkId, thoughtId, true).catch(() => null);
      if (grouped === null) return [];
      const all = [
        ...grouped.by_type.flatMap((g) => g.items.map((i) => i.link)),
        ...grouped.untyped_parents.map((u) => u.link),
        ...grouped.untyped_children.map((u) => u.link),
      ];
      return all.map((l) => ({
        id: l.id,
        source_id: l.source_id,
        target_id: l.target_id,
        type_id: l.type_id,
        color: l.color,
        style: l.style,
        width: l.width,
        active: l.active,
      }));
    },
    getThoughtTypeName: (typeId) => typeNames.get(typeId ?? null) ?? null,
    getLinkTypeNames: (typeId) => linkTypeNames.get(typeId ?? null) ?? null,
  };
}

/**
 * Creates focus↔selection links of the chosen type.
 * `direction: 'child'` makes the focus a parent of every selected thought;
 * `'parent'` makes it their child.
 */
async function linkFocus(direction: 'parent' | 'child'): Promise<void> {
  const focusId = store.state.focus?.focused.id;
  if (focusId === undefined) return;
  const linkTypeId = await pickLinkType(t('selection.typeLinkThoughtFocus'));
  if (linkTypeId === undefined) return;
  await batch({
    op: 'link_to_focus',
    args: { focus_thought_id: focusId, direction, link_type_id: linkTypeId },
  });
}

/**
 * Drops every focus↔selection link of any type.
 * `direction: 'child'` removes focus→selection links (focus out of parents);
 * `'parent'` removes selection→focus links (focus out of children).
 */
async function unlinkFocus(direction: 'parent' | 'child'): Promise<void> {
  const focusId = store.state.focus?.focused.id;
  if (focusId === undefined) return;
  await batch({
    op: 'unlink_from_focus',
    args: { focus_thought_id: focusId, direction },
  });
}

/**
 * Carries the existing focus→id link over to the chosen type (0.8.1,
 * 6dcd6db7): the `set_only_parents` batch op removes foreign parents and
 * creates the missing link with `link_type_id`, but deliberately leaves an
 * already linked pair untouched — the retype goes through the live
 * `PATCH /links/{id}`. Returns the number of thoughts whose retype failed.
 */
export async function retypeFocusLinks(
  networkId: string,
  focusId: string,
  ids: string[],
  linkTypeId: string | null,
): Promise<number> {
  let failed = 0;
  for (const id of ids) {
    try {
      const grouped = await etn.links.listByThought(networkId, id);
      const links = [
        ...grouped.by_type.flatMap((g) => g.items.map((i) => i.link)),
        ...grouped.untyped_parents.map((u) => u.link),
        ...grouped.untyped_children.map((u) => u.link),
      ];
      for (const link of links) {
        if (link.source_id === focusId && link.target_id === id && link.type_id !== linkTypeId) {
          await etn.links.update(networkId, link.id, { type_id: linkTypeId }, link.version);
        }
      }
    } catch {
      failed += 1;
    }
  }
  return failed;
}

/**
 * Makes the focused thought the only parent of every selected thought: all
 * other incoming links are deleted (with a confirmation), the focus link gets
 * the chosen type.
 *
 * 0.8.1 (6dcd6db7): `POST /links` and `DELETE /links/{id}` are removed — the
 * removal of foreign parents and the creation of the missing link run in ONE
 * `set_only_parents` batch operation (`link_type_id: null` — «без типа»);
 * only the retype of an existing focus link stays a per-thought PATCH.
 */
async function makeFocusOnlyParent(): Promise<void> {
  const focusId = store.state.focus?.focused.id;
  if (focusId === undefined) return;
  const ids = store.state.selection;
  if (ids.length === 0) return;
  const linkTypeId = await pickLinkType(t('selection.typeLinkThoughtFocus'));
  if (linkTypeId === undefined) return;
  const focusTitle = store.state.focus?.focused.title ?? '';
  const confirmed = await confirmDialog(
    t('selection.doOnlyParent'),
    t('selection.uSelectionThoughtsWillDeletedAll', [ids.length, focusTitle]),
    true,
  );
  if (!confirmed) return;
  const networkId = requireNetworkId();
  const failed = await retypeFocusLinks(networkId, focusId, ids, linkTypeId);
  await batch({
    op: 'set_only_parents',
    args: { parent_ids: [focusId], link_type_id: linkTypeId },
  });
  if (failed > 0) notice(t('selection.notSucceededChangeTypeLinkThoughts', failed), 'error');
  scheduleRefresh();
}

// ---------------------------------------------------------------------------
// «Свойства» operations
// ---------------------------------------------------------------------------

/**
 * Opens the shared style dialog seeded from the first selected thought
 * (its own colour overrides, else the type's font flags); every change is
 * applied to the whole selection at once.
 */
async function openStyleDialog(): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  let first: import('@etn/shared').ThoughtRef | undefined;
  try {
    const refs = await etn.thoughts.resolve(networkId, ids.slice(0, 100));
    first = refs[0];
  } catch {
    // Seed from plain defaults when resolve fails.
  }
  // L21: the type defaults resolve along the ancestor chain; a thought without
  // a type resolves the root type.
  const type = resolveThoughtTypeVisual(
    store.state.thoughtTypes,
    first?.type_id !== undefined && first.type_id !== null ? first.type_id : null,
  );
  showThoughtStyleDialog({
    resolved: {
      fg: first?.fg_color ?? null,
      bg: first?.bg_color ?? null,
      bold: first?.font_bold ?? type.font_bold ?? false,
      italic: first?.font_italic ?? type.font_italic ?? false,
      underline: first?.font_underline ?? type.font_underline ?? false,
      strike: first?.font_strike ?? type.font_strike ?? false,
    },
    onApply: (patch) => applyStyleToAll(patch),
  });
}

/** Applies a style patch to every selected thought (icons are never touched). */
async function applyStyleToAll(patch: ThoughtStylePatch): Promise<boolean> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return false;
  const { icon: _ignored, ...style } = patch;
  const results = await Promise.allSettled(
    ids.map(async (id) => {
      const thought = await etn.thoughts.get(networkId, id);
      await etn.thoughts.update(networkId, id, style, thought.version);
    }),
  );
  const failed = results.filter((r) => r.status === 'rejected').length;
  // Own event arrives asynchronously (B1) — drop the cached refs so
  // the refreshed zones re-resolve the thoughts and repaint their style.
  for (const id of ids) invalidateRef(id);
  scheduleRefresh();
  if (failed > 0) {
    errorDialog(t('selection.settingsSelection'), t('selection.notSucceededApplyThoughts', failed));
  }
  return failed === 0;
}

/** Opens the searchable type picker and batch-applies the chosen type. */
async function openTypeDialog(): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  // Seed with the type shared by every selected thought (null when mixed).
  let initial: string | null = null;
  try {
    const refs = await etn.thoughts.resolve(networkId, ids.slice(0, 100));
    const uniq = new Set(refs.map((r) => r.type_id));
    if (uniq.size === 1) initial = refs[0]?.type_id ?? null;
  } catch {
    // null seed is fine
  }
  const typeId = await pickThoughtType(initial);
  if (typeId === undefined) return;
  if (typeId === null) await batch({ op: 'clear_type', args: {} });
  else await batch({ op: 'set_type', args: { type_id: typeId } });
}

// ---------------------------------------------------------------------------
// Shared operations
// ---------------------------------------------------------------------------

/** Runs a batch operation over the current selection. */
async function batch(input: {
  op: import('@etn/shared').ThoughtBatchOp;
  args: import('@etn/shared').ThoughtBatchArgs;
}): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  try {
    const result = await etn.thoughts.batch(networkId, { ids, op: input.op, args: input.args });
    if (result.failures.length > 0) {
      notice(t('selection.notSucceededApplyThoughts', result.failures.length), 'error');
    } else {
      notice(t('structures.primenenoThoughts', result.affected));
    }
    // The batch can change type/activity — refresh the cached refs so the
    // clouds repaint with the new icon/colours/dim state right away.
    for (const id of ids) invalidateRef(id);
    scheduleRefresh();
  } catch (err) {
    errorDialog(t('selection.gruppovayaOperation'), err);
  }
}

/**
 * Delete command (08-ui-spec.md §5.3, §5a): a single selected thought opens the
 * one-off delete dialog (§5a.1); two or more open the group-delete dialog
 * (§5a.2), which handles the trash/purge split itself. Neither path clears or
 * closes the selection panel (§5a.2): physically deleted thoughts are pruned
 * one by one by `onThoughtDeleted`, marked ones stay in the list with their
 * trash marks refreshed.
 */
async function batchDelete(): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  if (ids.length === 1) {
    const id = ids[0]!;
    const title = getRef(id)?.title ?? id;
    await openThoughtDeleteDialog(networkId, { id, title });
    return;
  }
  await openThoughtGroupDeleteDialog(networkId, ids);
}

/** Starts an export job and saves the result through main process. */
async function runExport(format: ExportFormat, etnxOptions?: ExportEtnxOptions): Promise<void> {
  const networkId = requireNetworkId();
  const ids = store.state.selection;
  if (ids.length === 0) return;
  let options = etnxOptions;
  let targetPath: string | undefined;
  if (format === 'etnx' && options === undefined) {
    const dialog = await showExportEtnxDialog(ids.length);
    if (dialog.options === undefined) return; // cancelled
    if (dialog.targetPath === undefined) return; // no path picked
    options = dialog.options;
    targetPath = dialog.targetPath;
  }
  try {
    const payload: ExportRequest = {
      thought_ids: ids,
      format,
      ...(options === undefined ? {} : { etnx: options }),
    };
    const { job_id } = await etn.system.export(networkId, payload);
    notice(t('contextMenu.exportZapuschen', job_id));
    const job = await pollJob(job_id);
    if (job.status !== 'done') {
      notice(t('contextMenu.exportZavershilsyaOshibkoy'), 'error');
      return;
    }
    const suggested = format === 'etnx' ? `etnx-${job_id}` : `etnx-${job_id}.${format}`;
    const result = await etn.system.downloadExport(
      job_id,
      suggested,
      targetPath,
      exportDialogLabels(),
    );
    if (result.status === 'cancelled') return;
    const failure = saveResultFailure(result);
    if (failure !== null) {
      notice(t('contextMenu.notSucceededSaveFile', failure), 'error');
      return;
    }
    notice(t('contextMenu.exportSaved', result.status === 'saved' ? result.saved_path : ''));
  } catch (err) {
    notice(t('contextMenu.exportNotSucceeded', errText(err)), 'error');
  }
}

/** Polls the job status until done/failed (max ~60 s). */
async function pollJob(jobId: string): Promise<{ status: string }> {
  for (let attempt = 0; attempt < 60; attempt++) {
    const job = await etn.system.getJob(jobId);
    if (job.status === 'done' || job.status === 'failed') return { status: job.status };
    await new Promise<void>((resolve) => window.setTimeout(resolve, 1000));
  }
  return { status: 'failed' };
}

/**
 * Apply a `.etnx` archive under the currently focused thought. Flow:
 *   1. OS file picker → filePath
 *   2. Slice-toggles dialog (types / attachments / chronology)
 *   3. Main process reads + base64 + POST /import/commit; the route fires
 *      realtime events so the canvas/panels refresh.
 */
async function runImport(): Promise<void> {
  const networkId = requireNetworkId();
  // Attach to the focused thought — this matches the spec (P7) and gives the
  // user a natural "import into here" intent.
  const focus = store.state.focus;
  const parentId = focus?.focused.id;
  if (parentId === undefined) {
    notice(t('selection.firstSfokusiruyteThoughtOnaStanetParent'));
    return;
  }
  let picked: Awaited<ReturnType<typeof etn.system.pickArchiveFile>>;
  try {
    picked = await etn.system.pickArchiveFile(archiveDialogLabels());
  } catch (err) {
    notice(t('contextMenu.importNotSucceeded', errText(err)), 'error');
    return;
  }
  if (picked.status === 'cancel') return;
  if (picked.status === 'error') {
    notice(t('contextMenu.importNotSucceeded', archiveErrorText(picked)), 'error');
    return;
  }
  const dialog = await showImportEtnxDialog(picked.filePath);
  if (dialog.filePath === undefined || dialog.options === undefined) return;
  try {
    const result = await etn.system.importEtnx(
      networkId,
      parentId,
      dialog.filePath,
      dialog.options,
    );
    if (result.status === 'error') {
      notice(t('contextMenu.importNotSucceeded', archiveErrorText(result)), 'error');
      return;
    }
    const s = result.summary;
    notice(
      t('contextMenu.importCreatedObnovlenoNovyhLinksAttachments', [
        result.filename,
        s.thoughts_created,
        s.thoughts_updated,
        s.links_created,
        s.attachments_imported,
      ]),
    );
  } catch (err) {
    notice(t('contextMenu.importNotSucceeded', errText(err)), 'error');
  }
}

/** Internals for unit tests: the «Действия» item list. */
export const selectionMenuInternals = { buildActionsMenu };

/**
 * Тестовые швы панели выделенных: счётчик входов в `render()` — по нему
 * сторож `guard-selection-resolve-loop` доказывает, что ответ resolve не
 * запускает повторную отрисовку (ошибка b213cf60).
 */
export const selectionInternals = {
  renderCount: () => renderCount,
};
