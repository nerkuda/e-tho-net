/**
 * Зона «Задачи» вкладки «Основное» редактора МЫСЛИ (0.16.1, задачи
 * `710b68aa`/`7446eb25`; элемент `f3893859`, элементы строки `498f23e0`,
 * требования `e6d65f51`/`e6af8b9e`/`0e85b66e`).
 *
 * **Тонкая обвязка.** Любые строки задач (`- [ ]` / `- [X]`) в записях и
 * комментариях, содержащие ID-ссылку на эту мысль, читает и ведёт единая
 * компонента `lib/ui/task-list.ts` (источник `thought`): выборка
 * `GET /tasks?thought_id=`, вложенные строки (`include_nested`), «сегодня» для
 * красной просрочки, операции строк и mass-команды по мысли, realtime-маркер
 * «Обновить». Здесь — только шапка группы (`main.tasks`), бейдж счётчиков
 * (в том числе в свёрнутой зоне) и переход к источнику строки.
 *
 * **Шапка.** Панель монтируется БЕЗ своей шапки (`headless`): заголовок
 * «Задачи», счётчики и кнопки «Обновить»/«⋮» отдаёт компонента, а зона кладёт
 * их в свою шапку. Счётчики и ошибка загрузки приходят колбэком `onCounters`
 * и публикуются ПРЯМО на корень группы: событие из тела панели не всплывает к
 * шапке, пока тело снято с экрана (группа свёрнута) — ошибка f01455ee.
 *
 * **Пустая зона.** Зона видима ВСЕГДА (уточнение к ошибке 7e99a712): нет
 * задач — панель пуста, но остаётся на месте со своей шапкой и сплиттером.
 * Скрывать/показывать группу при загрузке нельзя — это и давало прыжок
 * раскладки при смене мысли.
 */

import { div, errText } from '../lib/dom.js';
import { etn } from '../lib/etn.js';
import { t } from '../lib/i18n.js';
import { notice } from '../lib/notice.js';
import type { TaskPanelRow } from '../lib/ui/task-panel.js';
import { mountTaskList } from '../lib/ui/task-list.js';
import {
  onCaretChange,
  registerCaretContainer,
  setCurrent,
  unregisterCaretContainer,
} from '../lib/ui/current-element.js';
import { requireNetworkId } from '../app.js';
import { store } from '../state.js';
import { createEditorCaretPersist } from './caret-persist.js';
import { createTaskRowEditor } from './task-row-editor.js';
import {
  openLinkInEditor,
  openRecordInEditor,
  openThoughtCommentTaskLine,
  registerMainSection,
  showEditorMainTab,
  type EditorContext,
  type TabPaneLifecycle,
} from './editor.js';
import { createGroupCount, type GroupSpec } from './group.js';
import { renderTaskBlock } from './task-lines-view.js';
import { renderMarkdownWithWikiLinks } from './wiki-link-resolver.js';

/**
 * Идентификатор контейнера каретки строк зоны «Задачи» (элемент af1b8485).
 * Значение — прежний id панели: персист позиций строк в L4 переживает переход
 * на модель «группа внутри панели редактора». Панелью зона НЕ является
 * (требование 80b15fe0): F6 в группу не заходит, вход — Tab внутри редактора.
 */
export const EDITOR_TASKS_CARET_ID = 'workspace.editor.tasks';

/**
 * Регистрирует секцию `main.tasks` вкладки «Основное» (только мысль, только
 * после группы `permanent`). Порядок регистрации задаёт порядок зон вкладки.
 */
export function registerEditorTasksSection(): void {
  registerMainSection(createEditorTasksSection);
}

/**
 * Секция `main.tasks` как `GroupSpec` (`null` — у связи зоны задач нет).
 * Отдельная фабрика: шапку зоны (бейдж счётчиков, «Обновить», «⋮») проверяет
 * DOM-тест без монтирования всего редактора.
 */
export function createEditorTasksSection(
  ctx: EditorContext,
  lifecycle: TabPaneLifecycle,
): GroupSpec | null {
  if (ctx.ownerType !== 'thought') return null;
  const host = div('main-tasks-body');
  /** Счётчики/ошибка загрузки в бейдж шапки — прямо на корень группы. */
  const counts = createGroupCount();
  const list = mountTaskList(host, {
    onCounters: (text, error) => counts.publish(text, error),
    source: { kind: 'thought', ownerId: ctx.ownerId },
    view: {
      headless: true,
      doneSection: 'collapsed',
      inactiveRows: 'filter',
      // Облачка субъектов у строк не рисуются (0.16.1, пачка 4, пункт 1): все
      // строки зоны принадлежат самой редактируемой мысли — субъект у них один.
      rowSubjectClouds: false,
      // Панель перечитывает себя на событие комментария (0.16.1, уточнение
      // 2026-11-19, пункт 4): задача, добавленная в запись и сохранённая,
      // появляется здесь сразу — без смены мысли.
      autoRefreshOnCommentChange: true,
      renderText: (node, row) => renderEditorTaskRowText(node, row.text, requireNetworkId()),
      // Подчинённый блок строки — тем же путём, что просмотр комментария
      // (0.16.1, пачка 7): единый рендерер, вложенные списки/чекбоксы, сворачивание.
      renderBlock: (node, text) => renderTaskBlock(node, text, requireNetworkId()),
    },
    actions: {
      openRowSource: (row) => void openSource(row),
    },
    // Правка строки — компонента редактирования комментария (0.16.1, задача
    // cfb8cb72, пункт 1); реализация — в слое редактора.
    createRowEditor: createTaskRowEditor,
    // Стрелки/клик списка двигают и каретку окна: «текущая строка задач» —
    // это одна позиция модуля каретки (элемент af1b8485, задача 02a99e32).
    onCurrentRowChange: (token) => {
      if (token !== null) setCurrent(EDITOR_TASKS_CARET_ID, token);
    },
  });
  // Контейнер строк зоны: механика `roving` — единственная точка остановки Tab
  // на текущей строке, корень группы Tab не ловит. Позиция строки хранится в L4
  // (`ui_state`, требование 2699cf7a): вернулись Tab'ом в строку или
  // перезапустили клиент — каретка на прежней строке (задача 9f500b76,
  // «задачи — образец»).
  // Ключ — L4+tab: суффикс `: <tabId>` даёт `storageKeyOf` модуля каретки, а
  // вкладку передаём явно. Источник — `store.state.activeTabId`: `openNetwork`
  // публикует сеть/вкладку/экран ОДНИМ обновлением до монтирования рабочего
  // стола (`app.ts`), а смена вкладки пересобирает рабочее место (секция
  // строится заново и регистрируется с новым tabId). `null` — вкладка ещё не
  // создана (сбой списка вкладок): ключ без суффикса, позиция общая.
  const caretPersist = createEditorCaretPersist(requireNetworkId());
  caretPersist.load();
  registerCaretContainer({
    id: EDITOR_TASKS_CARET_ID,
    tabId: store.state.activeTabId,
    mechanic: 'roving',
    root: host,
    keys: () => list.caretKeys(),
    elementOf: (key) => list.caretElement(key),
    persist: caretPersist.persist,
  });
  // Вход в строку (Tab/клик в группе) ставит каретку строкой — подсветка списка подтягивается.
  const stopCaretSync = onCaretChange((position) => {
    if (position?.containerId !== EDITOR_TASKS_CARET_ID) return;
    if (position.key !== null) list.setCurrentRow(position.key);
  });
  lifecycle.onDispose(() => {
    stopCaretSync();
    unregisterCaretContainer(EDITOR_TASKS_CARET_ID);
    list.destroy();
    counts.bind(null);
  });
  return {
    id: 'main.tasks',
    title: t('editor.title.tasks'),
    // Панель раскрыта по умолчанию: свёрнутость `main.tasks` — пользовательский
    // персист (`editor_collapsed_groups`), дефолт — раскрытая зона.
    defaultCollapsed: false,
    // Бейдж шапки: счётчики и ошибку загрузки панель публикует (`onCounters`)
    // прямо на корень группы — и в свёрнутой зоне, где тело снято с экрана.
    lazyCount: true,
    onRoot: (root) => counts.bind(root),
    actions: list.headActions(),
    buildBody: () => host,
  };
}

/**
 * Открыть запись/комментарий-источник строки. Постоянный комментарий открывает
 * карточку владельца, запись — её саму (вкладка «Дневник» владельца-мысли).
 */
async function openSource(row: TaskPanelRow): Promise<void> {
  const networkId = requireNetworkId();
  try {
    // Постоянный комментарий записи «Дневника» не имеет: его источник
    // открывается карточкой владельца на вкладке «Основное», без
    // pending-записи. Запись выбирает только хроно-строка (замечание 710b68aa).
    const permanent = row.kind === 'permanent';
    if (row.ownerType === 'thought') {
      if (permanent) {
        // Постоянный комментарий: карточка владельца, вкладка «Основное»,
        // комментарий в правку, каретка после `- [ ] ` строки задачи
        // (0.16.1, пачка 3, пункт 1). Раньше команда только открывала
        // карточку — в правку не входила и строку не находила.
        openThoughtCommentTaskLine(row.ownerId, row.lineNo);
      } else {
        openRecordInEditor(row.ownerId, row.commentId);
      }
      return;
    }
    if (row.ownerType === 'link') {
      openLinkInEditor(await etn.links.get(networkId, row.ownerId));
      if (permanent) showEditorMainTab();
      return;
    }
    // Публикация: ленивый импорт — статический замкнул бы цикл экранов.
    const { openPublicationInWorkspace } = await import('../screens/active-view.js');
    await openPublicationInWorkspace(row.ownerId);
  } catch (err) {
    notice(t('tasks.errorOpenSource', [errText(err)]), 'error');
  }
}

/**
 * Нарисовать снапшот текста строки зоны «Задачи» редактора мысли: markdown +
 * кликабельные ID-ссылки. Резолв — по ГОТОВОМУ DOM (общий вход
 * `renderMarkdownWithWikiLinks`): отрендеренный markdown несёт
 * `<span class="wiki-link" data-wiki-id>`, которого резолвер строки сниппета не
 * видит (блокер 399c25d5).
 */
export function renderEditorTaskRowText(node: HTMLElement, text: string, networkId: string): void {
  renderMarkdownWithWikiLinks(node, text, networkId);
}
