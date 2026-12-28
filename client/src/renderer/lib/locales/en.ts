/**
 * Каталог английского языка клиента (задача d08c422d, тех.проект 3690fc8f
 * «Локализация ETN: английский и китайский языки»).
 *
 * Полный перевод ключей исходного каталога `ru.ts`: набор ключей совпадает
 * с `ru`, формы плюрализации — категории `one`/`other` по CLDR
 * (`Intl.PluralRules('en')`). Терминология — строго по таблицам требования
 * fc00129d «Единая терминология надписей интерфейса»; орфография
 * американская, регистр — sentence case. Непереводимые имена (ETN, MCP, API,
 * URL, ID, Markdown, PDF, имена типов и свойств данных) остаются как есть;
 * данные мыслесетей не переводятся. Подстановки `%1`, `%2`, … — тот же набор
 * и номера, что в `ru.ts`; порядок слов перевода может отличаться.
 */

import type { PluralCatalog } from '../plural.js';

/** Словарь английского языка: ключ → текст. */
export const en = {
  // -- Общие действия ------------------------------------------------------
  /** Закрытие без изменений; также заголовок кнопки Esc. */
  'actions.cancel': 'Cancel',
  /** «Отмена» с подсказкой горячей клавиши: `t('actions.cancelShortcut', 'Esc')`. */
  'actions.cancelShortcut': 'Cancel (%1)',
  /** Главное подтверждающее действие; унифицирует прежние OK/ОК/Сохранить/Записать. */
  'actions.apply': 'Apply',
  'actions.applyShortcut': 'Apply (%1)',
  /** Применить без закрытия диалога (особая семантика, не синоним «Применить»). */
  'actions.applyClose': 'Apply and close',
  'actions.applyCloseShortcut': 'Apply and close (%1)',
  /** Ответ на вопрос-подтверждение (диалог `confirmDialog`). */
  'actions.confirm': 'Confirm',
  /** Закрытие информационного диалога и заголовок крестика. */
  'actions.close': 'Close',
  'actions.closeShortcut': 'Close (%1)',
  /** Сброс значений контрола/формы. */
  'actions.reset': 'Clear',
  /** Выбор файла на диске (единая подпись). */
  'actions.browse': 'Browse…',
  /** Единый плейсхолдер строки поиска. */
  'actions.search': 'Search…',
  /** Плейсхолдер поиска с подсказкой горячей клавиши: `t('actions.searchShortcut', 'Ctrl+Shift+F')`. */
  'actions.searchShortcut': 'Search… (%1)',
  /** Пометить сущность на удаление (в корзину). */
  'actions.delete': 'Delete',
  /** Edit an existing entity (generic menu action). */
  'actions.edit': 'Edit',
  /** Окончательное удаление (минуя корзину). */
  'actions.deleteForever': 'Delete permanently',
  'actions.toTrash': 'Move to basket',
  'actions.restore': 'Restore from basket',
  /** Решение диалога-списка в режиме выбора: применить текущую строку и закрыть. */
  'actions.select': 'Select',
  /** Запись изменений и закрытие редактора (кнопка подтверждения «грязного» закрытия). */
  'actions.save': 'Save',

  // -- Keyboard dispatcher (task 968b24e4) -------------------------------
  /** Programmatic run of a `text`-class action while focus is in an input: the action is not executed. */
  'keymap.actionUnavailableInField': 'The action is unavailable in a text field.',

  // -- Key and modifier labels for chords (task eb15ec4d) ----------------
  /** Modifiers in human-readable form (`lib/chord-label.ts`). */
  'keymap.mod.ctrl': 'Ctrl',
  'keymap.mod.alt': 'Alt',
  'keymap.mod.shift': 'Shift',
  'keymap.mod.meta': 'Meta',
  /** Named keys: the label comes from this dictionary; printable keys use the layout or the canonical name. */
  'keymap.key.enter': 'Enter',
  'keymap.key.escape': 'Esc',
  'keymap.key.tab': 'Tab',
  'keymap.key.space': 'Space',
  'keymap.key.backspace': 'Backspace',
  'keymap.key.delete': 'Delete',
  'keymap.key.insert': 'Insert',
  'keymap.key.home': 'Home',
  'keymap.key.end': 'End',
  'keymap.key.pageUp': 'PgUp',
  'keymap.key.pageDown': 'PgDn',
  'keymap.key.arrowUp': '↑',
  'keymap.key.arrowDown': '↓',
  'keymap.key.arrowLeft': '←',
  'keymap.key.arrowRight': '→',
  'keymap.key.f1': 'F1',
  'keymap.key.f2': 'F2',
  'keymap.key.f3': 'F3',
  'keymap.key.f4': 'F4',
  'keymap.key.f5': 'F5',
  'keymap.key.f6': 'F6',
  'keymap.key.f7': 'F7',
  'keymap.key.f8': 'F8',
  'keymap.key.f9': 'F9',
  'keymap.key.f10': 'F10',
  'keymap.key.f11': 'F11',
  'keymap.key.f12': 'F12',

  // -- Action registry: global commands (task 95424d9c) ------------------
  /** "Global" action scope name in the registry (shortcut editor, command palette). */
  'action.scope.global': 'Global',
  /** "Panel level" action scope name (panel selection keys after F6). */
  'action.scope.panelLevel': 'Panel level',
  // Panel commands (task d08bb4b0): scope names in the command palette.
  /** "Thought map" panel. */
  'action.scope.panelMap': 'Thought map',
  /** "Structures" panel. */
  'action.scope.panelStructures': 'Structures',
  /** "Diary" panel. */
  'action.scope.panelChronicle': 'Diary',
  /** "Timelapse" panel (task f94af44b). */
  'action.scope.panelTimelapse': 'Timelapse',
  /** "Publications" panel. */
  'action.scope.panelPublications': 'Publications',
  /** "Events" panel. */
  'action.scope.panelActivity': 'Events',
  'action.filter.apply': 'Apply filter',
  'action.filter.clear': 'Clear filter',
  'action.filter.save': 'Save filter',
  'action.filter.saved': 'Saved filters',
  'action.filter.commands': 'Bulk filter commands',
  /** Action name "add a parent thought" (palette, map). */
  'action.thought.addParent': 'Add parent thought',
  /** Action name "add a child thought" (palette, map). */
  'action.thought.addChild': 'Add child thought',
  /** Action name "pin or unpin the thought" (thought menu). */
  'action.thought.togglePinned': 'Pin or unpin thought',
  /** Action name "paste thought" (Ctrl+V on the map and in structures). */
  'action.app.pasteThought': 'Paste thought',
  /** Action name "open the keyboard shortcuts editor" (Ctrl+F2). */
  'action.app.shortcutEditor': 'Keyboard shortcuts editor',
  /** Action name "open the command palette" (Ctrl+F1, project 1f6dd64f). */
  'action.app.commandPalette': 'Command palette',
  /** Action name "take a window screenshot" (Ctrl+F3, wave 26). */
  'action.app.screenshot': 'Take screenshot',
  /** Action name "configure the shortcut of the current action" (F2). */
  'action.palette.configureShortcut': 'Configure shortcut',
  /** Action name "zoom the canvas in". */
  'action.canvas.zoomIn': 'Zoom in',
  /** Action name "zoom the canvas out". */
  'action.canvas.zoomOut': 'Zoom out',
  /** Action name "reset the canvas zoom" (100 %). */
  'action.canvas.zoomReset': 'Reset zoom',
  /** Action name "next panel" (F6 — panel tree of the workspace). */
  'action.panel.next': 'Next panel',
  /** Action name "previous panel" (Shift+F6 — panel tree of the workspace). */
  'action.panel.prev': 'Previous panel',
  /** Action name "jump to the editor" (Ctrl+Shift+E, F6+Enter equivalent). */
  'action.panel.jump.editor': 'Go to the editor',
  /** Action name "jump to the central area of the screen" (Ctrl+Shift+P). */
  'action.panel.jump.plex': 'Go to the central area',
  /** Action name "jump to the record feed" (Ctrl+Shift+L). */
  'action.panel.jump.feed': 'Go to the record feed',
  /** Action name "jump to the search" (Ctrl+Shift+F; map and timelapse, wave 22). */
  'action.panel.jump.search': 'Go to search',
  /** Action name "free typing on the map" — a printable key starts a query (task 06c04fd7). */
  'action.map.freeInput': 'Start search with the typed character',
  /** Action name "free typing on the timelapse" — a printable key starts a query (wave 22, bug 9270fbc6). */
  'action.timelapse.freeInput': 'Start search with the typed character',
  /** Action name "jump to the filters" (Ctrl+Shift+O). */
  'action.panel.jump.filters': 'Go to the filters',
  /** Action name "go to the comment" (Ctrl+Shift+M, task fd1ed139). */
  'action.thought.jumpToComment': 'Go to comment',
  /** Action name "go to the current thought's diary" (Ctrl+Shift+D, task fd1ed139). */
  'action.thought.jumpToDiary': "Go to the current thought's diary",
  /** Action name "open the thought map" (Alt+Shift+1, task ff5ce798). */
  'action.screen.map': 'Open thought map',
  /** Action name "open the thought structures" (Alt+Shift+2, task ff5ce798). */
  'action.screen.structures': 'Open thought structures',
  /** Action name "open the diary" (Alt+Shift+3, task ff5ce798). */
  'action.screen.chronicle': 'Open diary',
  /** Action name "open the timelapse" (Alt+Shift+6, task f94af44b). */
  'action.screen.timelapse': 'Open timelapse',
  /** Action name "open the publications" (Alt+Shift+4, task ff5ce798). */
  'action.screen.publications': 'Open publications',
  /** Action name "open the events" (Alt+Shift+5, task ff5ce798). */
  'action.screen.activity': 'Open events',
  /** Action name "enter the highlighted panel" (Enter on the panel level). */
  'action.panel.enter': 'Enter panel',
  /** Action name "enter the panel from the start of its tab order" (Tab on the panel level). */
  'action.panel.enterTab': 'Enter panel from start',
  /** Action name "enter the panel from the end of its tab order" (Shift+Tab on the panel level). */
  'action.panel.enterTabPrev': 'Enter panel from end',
  /** Action name "return focus into the highlighted panel" (Escape on the panel level). */
  'action.panel.escape': 'Return to panel',
  /** Action name "collapse or expand the highlighted panel" (Space on the panel level). */
  'action.panel.toggle': 'Collapse or expand panel',
  /** Action name "collapse the highlighted panel" (Ctrl+↑ on the panel level). */
  'action.panel.collapse': 'Collapse panel',
  /** Action name "expand the highlighted panel" (Ctrl+↓ on the panel level). */
  'action.panel.expand': 'Expand panel',
  /** Action name "move the panel frame up". */
  'action.panel.move.up': 'Panel above',
  /** Action name "move the panel frame down". */
  'action.panel.move.down': 'Panel below',
  /** Action name "move the panel frame left". */
  'action.panel.move.left': 'Panel to the left',
  /** Action name "move the panel frame right". */
  'action.panel.move.right': 'Panel to the right',
  /** "Thought header" action scope name (thought title and synonyms fields). */
  'action.scope.thoughtHeader': 'Thought header',
  /** "Publication title" action scope name (publication card). */
  'action.scope.publicationTitle': 'Publication title',
  /** "Task row" action scope name (task row editing in text). */
  'action.scope.taskRow': 'Task row',
  /** "Property value" action scope name (value editing in the properties table). */
  'action.scope.propertyValue': 'Property value',
  /** Action name "save the thought title" (Ctrl+Enter). */
  'action.thoughtTitle.save': 'Save title',
  /** Action name "cancel the thought title edit" (Esc). */
  'action.thoughtTitle.cancel': 'Cancel title edit',
  /** Action name "save the thought synonyms" (Enter). */
  'action.synonyms.save': 'Save synonyms',
  /** Action name "cancel the thought synonyms edit" (Esc). */
  'action.synonyms.cancel': 'Cancel synonyms edit',
  /** Action name "save the publication title" (Ctrl+Enter). */
  'action.publicationTitle.save': 'Save publication title',
  /** Action name "cancel the publication title edit" (Esc). */
  'action.publicationTitle.cancel': 'Cancel publication title edit',
  /** Action name "save the task row" (Ctrl+Enter). */
  'action.taskRow.save': 'Save task row',
  /** Action name "cancel the task row edit" (Esc). */
  'action.taskRow.cancel': 'Cancel task row edit',
  /** Action name "save the property value" (Ctrl+Enter). */
  'action.propertyValue.save': 'Save property value',
  /** Action name "cancel the property value edit" (Esc). */
  'action.propertyValue.cancel': 'Cancel property value edit',

  // -- Action registry: dispatcher-backed mechanics (task 103d39f5) -------
  /** "Dialog" action scope name (modal dialog frame keyboard). */
  'action.scope.dialog': 'Dialog',
  /** "Menu" action scope name (shared menu keyboard). */
  'action.scope.menu': 'Menu',
  /** "Button strip" action scope name (arrows along the screen menu row). */
  'action.scope.strip': 'Button strip',
  /** "Dropdown suggestions" action scope name. */
  'action.scope.suggest': 'Dropdown suggestions',
  /** "Magnifier" action scope name (Ctrl+hover image zoom). */
  'action.scope.imageZoom': 'Magnifier',
  /** "Preview" action scope name (Ctrl+hover content preview). */
  'action.scope.hoverPreview': 'Preview',
  /** "Publication document" action scope name. */
  'action.scope.publicationDocument': 'Publication document',
  /** "Command palette" action scope name (the palette's own F2 action). */
  'action.scope.commandPalette': 'Command palette',
  /** Action name "close the dialog" (Esc). */
  'action.dialog.close': 'Close dialog',
  /** Action name "confirm the dialog" (Ctrl+Enter). */
  'action.dialog.confirm': 'Confirm',
  /** Action name "apply without closing" (Shift+Enter). */
  'action.dialog.apply': 'Apply without closing',
  /** Action name "apply and move on" (Ctrl+Shift+Enter). */
  'action.dialog.applyAndFocus': 'Apply and move on',
  /** Action name "cycle dialog elements" (Tab/Shift+Tab). */
  'action.dialog.cycleFocus': 'Cycle dialog elements',
  /** Action name "move between dialog buttons" (arrow keys). */
  'action.dialog.moveFocus': 'Move between dialog buttons',
  /** Action name "close the menu" (Esc). */
  'action.menu.close': 'Close menu',
  /** Action name "navigate the menu" (↑/↓/Enter). */
  'action.menu.navigate': 'Navigate the menu',
  /** Action name "previous strip button" (←). */
  'action.strip.left': 'Previous strip button',
  /** Action name "next strip button" (→). */
  'action.strip.right': 'Next strip button',
  /** Action name "open the strip button menu" (↓). */
  'action.strip.openMenu': 'Open the button menu',
  'action.strip.menu': 'Context menu of the current button',
  /** Action name "open the current strip item" (Enter/Space). */
  'action.strip.activate': 'Open the current strip item',
  /** Action name "close the strip item" (Delete/Backspace, tab strip). */
  'action.strip.close': 'Close the network tab',
  /** Global action name "close the active tab" (Ctrl+W). */
  'action.tabs.closeCurrent': 'Close the active network tab',
  /** Scope name "container tabs" (Alt+digits inside the focused container). */
  'action.scope.tabContainer': 'Container tabs',

  // -- Interface module keyboard (task 7a262f49, wave fd3d84f4) ----------
  'action.scope.add-dialog-input': 'Add dialog: input',
  'action.scope.add-dialog-row': 'Add dialog: candidates',
  'action.scope.canvas-nav': 'Canvas navigation',
  'action.scope.canvas-drag': 'Canvas dragging',
  'action.scope.attachment-picker': 'Attachment picker',
  'action.scope.attachments': 'Attachments panel',
  'action.scope.chrono-title': 'Chronicle record title',
  'action.scope.metadata-date': 'Metadata date',
  'action.scope.comment-search': 'Comment search',
  'action.scope.entity-chip': 'Entity chip',
  'action.scope.filter-form': 'Filter field',
  'action.scope.filter-tree': 'Filter tree',
  'action.scope.month-calendar': 'Month calendar',
  'action.scope.record-search': 'Record search',
  'action.scope.record-search-panel': 'Record search panel',
  'action.scope.drag-list': 'Drag list',
  'action.scope.drag-tree': 'Drag tree',
  'action.scope.ui-list': 'List',
  'action.scope.search-nav': 'List search',
  'action.scope.splitter': 'Panel splitter',
  'action.scope.ui-table': 'Data table',
  'action.scope.ui-tabs': 'Interface tabs',
  'action.scope.ui-tree': 'Tree',
  'action.scope.chronicle-filter': 'Chronicle filter',
  'action.scope.record-title': 'Record title',
  'action.scope.layers-diff': 'Layer comparison',
  'action.scope.publications': 'Publications',
  'action.scope.structures-nav': 'Structures navigation',
  'action.scope.views-tab': 'Thought type views',
  'action.scope.global-search': 'Global search',
  'action.scope.search-panel': 'Global search panel',
  'action.addDialog.input.down': 'Down',
  'action.addDialog.input.enter': 'Confirm',
  'action.addDialog.row.enter': 'Confirm',
  'action.addDialog.row.down': 'Down',
  'action.addDialog.row.up': 'Up',
  'action.addDialog.row.escape': 'Cancel',
  'action.canvas.drag.cancel': 'Cancel',
  'action.canvas.tab': 'Next element',
  'action.canvas.tab.prev': 'Previous element',
  'action.canvas.focusCursor': 'Focus cursor',
  'action.canvas.open': 'Open',
  'action.canvas.reorderPrev': 'Move left',
  'action.canvas.reorderNext': 'Move right',
  'action.canvas.up': 'Up',
  'action.canvas.down': 'Down',
  'action.canvas.left': 'Left',
  'action.canvas.right': 'Right',
  'action.canvas.home': 'Start',
  'action.canvas.end': 'End',
  'action.canvas.escape': 'Leave',
  /** Space: toggle the canvas cursor cloud in the selection. */
  'action.canvas.toggleSelection': 'Add/remove the thought from the selection',
  /** PageUp/PageDown: page-wise zone transition on the map. */
  'action.canvas.pagePrev': 'Previous map zone',
  'action.canvas.pageNext': 'Next map zone',
  'action.canvas.menu': 'Context menu of the current cloud',
  'action.att.pick.rename.commit': 'Confirm',
  'action.att.pick.rename.cancel': 'Cancel',
  'action.attachment.rename.commit': 'Confirm',
  'action.attachment.rename.cancel': 'Cancel',
  'action.chronoTitle.enter': 'Confirm',
  'action.chronoTitle.cancel': 'Cancel',
  'action.metadata.date.save': 'Save date',
  'action.metadata.date.cancel': 'Cancel date edit',
  'action.comment.searchNext': 'Next match',
  'action.comment.searchPrevious': 'Previous match',
  'action.comment.searchClose': 'Close search',
  'action.thoughtChip.menu': 'Context menu',
  'action.cloud.menu': 'Context menu of the current cloud',
  'action.entityChip.commit': 'Confirm',
  'action.filterKeywords.enter': 'Confirm',
  'action.filterTree.moveUp': 'Move up',
  'action.filterTree.moveDown': 'Move down',
  'action.filterTree.outdent': 'Outdent',
  'action.filterTree.intoGroup': 'Move into group',
  'action.calendar.year.commit': 'Confirm',
  'action.calendar.year.cancel': 'Cancel',
  'action.calendar.day.left': 'Previous day',
  'action.calendar.day.right': 'Next day',
  'action.calendar.day.up': 'Day above (week back)',
  'action.calendar.day.down': 'Day below (week forward)',
  'action.calendar.day.home': 'First day of the week',
  'action.calendar.day.end': 'Last day of the week',
  'action.calendar.month.prev': 'Previous month',
  'action.calendar.month.next': 'Next month',
  'action.calendar.day.extendLeft': 'Extend period left',
  'action.calendar.day.extendRight': 'Extend period right',
  'action.calendar.day.extendUp': 'Extend period up',
  'action.calendar.day.extendDown': 'Extend period down',
  'action.calendar.day.select': 'Select day',
  'action.calendar.today': 'Today',
  'action.recordSearch.enter': 'Confirm',
  'action.recordSearch.escape': 'Leave',
  'action.recordSearch.first': 'First',
  'action.recordSearch.last': 'Last',
  'action.recordSearch.up': 'Up',
  'action.recordSearch.down': 'Down',
  'action.recordSearch.panel.escape': 'Cancel',
  'action.dragList.moveUp': 'Move up',
  'action.dragList.moveDown': 'Move down',
  'action.dragList.cancel': 'Cancel',
  'action.dragTree.cancel': 'Cancel',
  'action.list.up': 'Up',
  'action.list.down': 'Down',
  'action.list.left': 'Left',
  'action.list.right': 'Right',
  'action.list.collapse': 'Collapse',
  'action.list.expand': 'Expand',
  'action.list.home': 'Start',
  'action.list.end': 'End',
  'action.list.pageUp': 'Page up',
  'action.list.pageDown': 'Page down',
  'action.list.home.global': 'First in list',
  'action.list.end.global': 'Last in list',
  'action.list.activate': 'Select',
  'action.list.activate.space': 'Select',
  'action.list.tab': 'Next element',
  'action.list.tab.prev': 'Previous element',
  'action.list.escape': 'Leave',
  'action.list.moveUp': 'Move up',
  'action.list.moveDown': 'Move down',
  'action.list.menu': 'Context menu of the current item',
  'action.list.add': 'Add list item',
  'action.listSearch.down': 'Down',
  'action.listSearch.up': 'Up',
  'action.listSearch.home': 'Start',
  'action.listSearch.end': 'End',
  'action.listSearch.pageDown': 'Page down',
  'action.listSearch.pageUp': 'Page up',
  'action.listSearch.enter': 'Select',
  'action.listSearch.collapse': 'Collapse',
  'action.listSearch.expand': 'Expand',
  'action.listSearch.menu': 'Row menu',
  'action.splitter.commit': 'Confirm',
  'action.splitter.cancel': 'Cancel',
  'action.splitter.left': 'Left',
  'action.splitter.right': 'Right',
  'action.splitter.up': 'Up',
  'action.splitter.down': 'Down',
  'action.splitter.home': 'Start',
  'action.splitter.end': 'End',
  'action.table.copy': 'Copy',
  'action.table.copy.meta': 'Copy',
  'action.table.left': 'Left',
  'action.table.right': 'Right',
  'action.table.up': 'Up',
  'action.table.down': 'Down',
  'action.table.home': 'Start',
  'action.table.end': 'End',
  'action.table.pageUp': 'Page up',
  'action.table.pageDown': 'Page down',
  'action.table.activate': 'Select',
  'action.table.tab': 'Next element',
  'action.table.toggle': 'Toggle',
  'action.table.menu': 'Context menu of the current row',
  'action.tabs.next': 'Next',
  'action.tabs.prev': 'Previous',
  'action.tabs.first': 'First',
  'action.tabs.last': 'Last',
  'action.tree.copy': 'Copy',
  'action.tree.copy.meta': 'Copy',
  'action.tree.up': 'Up',
  'action.tree.down': 'Down',
  'action.tree.home': 'Start',
  'action.tree.end': 'End',
  'action.tree.pageUp': 'Page up',
  'action.tree.pageDown': 'Page down',
  'action.tree.collapse': 'Collapse',
  'action.tree.expand': 'Expand',
  'action.tree.collapse.ctrl': 'Collapse',
  'action.tree.expand.ctrl': 'Expand',
  'action.tree.toggle': 'Toggle',
  'action.tree.activate': 'Select',
  'action.chronicle.apply': 'Apply',
  'action.recordTitle.commit': 'Confirm',
  'action.recordTitle.cancel': 'Cancel',
  'action.layers.diff.open': 'Open',
  'action.layers.diff.open.space': 'Open',
  'action.publications.shelf.rename.commit': 'Confirm',
  'action.publications.shelf.rename.cancel': 'Cancel',
  'action.structures.tab': 'Next element',
  'action.structures.tab.prev': 'Previous element',
  'action.structures.parents': 'To parents',
  'action.structures.parents.meta': 'To parents',
  'action.structures.children': 'To children',
  'action.structures.children.meta': 'To children',
  'action.structures.up': 'Up',
  'action.structures.down': 'Down',
  'action.structures.right': 'Right',
  'action.structures.left': 'Left',
  'action.structures.home': 'Start',
  'action.structures.end': 'End',
  'action.structures.open': 'Open',
  'action.structures.escape': 'Leave',
  'action.structures.menu': 'Context menu of the current node',
  'action.viewsTab.down': 'Down',
  'action.viewsTab.up': 'Up',
  'action.viewsTab.open': 'Open',
  'action.search.enter': 'Confirm',
  'action.search.first': 'First',
  'action.search.last': 'Last',
  'action.search.up': 'Up',
  'action.search.down': 'Down',
  'action.search.escape': 'Leave',
  'action.search.cloud.menu': 'Context menu',
  'action.search.panel.escape': 'Cancel',
  // -- Editor thought commands and local zoom (task 8572ef40) ----------------
  /** Context title «Thought editor» (commands of the thought open in the editor). */
  'action.scope.editor': 'Thought editor',
  /** Context title «Editor graph» (zoom of the mini-graph on the «Graph» tab). */
  'action.scope.editorGraph': 'Editor graph',
  /** Context title «Markdown field» (markdown text scale). */
  'action.scope.markdownZoom': 'Markdown field',
  /** Command title «focus the thought» (activate the thought). */
  'action.editor.focus': 'Focus the thought',
  /** Command title «edit the current element» (F2). */
  'action.editor.editCurrent': 'Edit the current element',
  /** Command title «deletion mark» (toggle). */
  'action.editor.toggleTrash': 'Deletion mark',
  /** Command title «actuality mark» (toggle). */
  'action.editor.toggleActive': 'Actuality mark',
  /** Command title «reminder» (create or edit the schedule). */
  'action.editor.reminder': 'Reminder',
  /** Command title «link with…» (thought and link type picker). */
  'action.editor.link': 'Link with…',
  /** Command title «preview the current element's content». */
  'action.editor.preview': 'Preview current element',
  /** Command title «zoom the graph in». */
  'action.editorGraph.zoomIn': 'Zoom graph in',
  /** Command title «zoom the graph out». */
  'action.editorGraph.zoomOut': 'Zoom graph out',
  /** Command title «reset the graph zoom» (100 %). */
  'action.editorGraph.zoomReset': 'Reset graph zoom',
  /** Command title «restore the fan layout and fit the graph». */
  'action.editorGraph.resetLayout': 'Restore graph layout',
  /** Command title «zoom the text in». */
  'action.markdownZoom.zoomIn': 'Zoom text in',
  /** Command title «zoom the text out». */
  'action.markdownZoom.zoomOut': 'Zoom text out',
  /** Command title «reset the text zoom» (100 %). */
  'action.markdownZoom.zoomReset': 'Reset text zoom',
  /** Action name "next network tab" (Ctrl+Tab). */
  'action.tabs.networkNext': 'Next network tab',
  /** Action name "previous network tab" (Ctrl+Shift+Tab). */
  'action.tabs.networkPrev': 'Previous network tab',
  /** Action name "first tab of the active container" (Alt+1). */
  'action.tabs.container1': 'Container tab 1',
  /** Action name "second tab of the active container" (Alt+2). */
  'action.tabs.container2': 'Container tab 2',
  /** Action name "third tab of the active container" (Alt+3). */
  'action.tabs.container3': 'Container tab 3',
  /** Action name "fourth tab of the active container" (Alt+4). */
  'action.tabs.container4': 'Container tab 4',
  /** Action name "fifth tab of the active container" (Alt+5). */
  'action.tabs.container5': 'Container tab 5',
  /** Action name "sixth tab of the active container" (Alt+6). */
  'action.tabs.container6': 'Container tab 6',
  /** Action name "seventh tab of the active container" (Alt+7). */
  'action.tabs.container7': 'Container tab 7',
  /** Action name "eighth tab of the active container" (Alt+8). */
  'action.tabs.container8': 'Container tab 8',
  /** Action name "last tab of the active container" (Alt+9). */
  'action.tabs.containerLast': 'Last container tab',
  /** Action name "close the suggestions" (Esc). */
  'action.suggest.close': 'Close suggestions',
  /** Gesture name "show the magnifier" (Ctrl press). */
  'action.imageZoom.show': 'Show magnifier',
  /** Gesture name "hide the magnifier" (Ctrl release). */
  'action.imageZoom.hide': 'Hide magnifier',
  /** Action name "close/cancel the magnifier" (Esc). */
  'action.imageZoom.close': 'Close magnifier',
  /** Gesture name "show the preview" (Ctrl press). */
  'action.hoverPreview.show': 'Show preview',
  /** Gesture name "hide the preview" (Ctrl release). */
  'action.hoverPreview.hide': 'Hide preview',
  /** Gesture name "cancel the pending preview" (Esc). */
  'action.hoverPreview.cancel': 'Cancel preview',
  /** Action name "move the block up" (Ctrl+Shift+↑). */
  'action.publicationDocument.moveUp': 'Move block up',
  /** Action name "move the block down" (Ctrl+Shift+↓). */
  'action.publicationDocument.moveDown': 'Move block down',
  /** Action name "go back to the publication list" (Ctrl+Backspace). */
  'action.publicationDocument.back': 'Back to publications',

  // -- Подтверждение закрытия редактора с изменениями (требование b58f6aad) -
  /** Заголовок подтверждения при закрытии редактора с несохранёнными изменениями. */
  'dialog.unsaved.title': 'Unsaved changes',
  /** Вопрос подтверждения закрытия редактора (Esc/крестик при изменениях). */
  'dialog.unsaved.message': 'Data has been changed. Save changes?',
  /** Кнопка «Сохранить»: записать изменения и закрыть редактор. */
  'dialog.unsaved.save': 'Save',
  /** Кнопка «Не сохранять»: закрыть без записи, изменения отбрасываются. */
  'dialog.unsaved.discard': "Don't save",
  /** Кнопка «Отменить закрытие»: ничего не делать, редактор остаётся открытым. */
  'dialog.unsaved.stay': 'Cancel closing',

  // -- Строка управления диалогов-списков (требование 11ddd910) ------------
  /** Кнопка «Изменить» строки управления: редактор ТЕКУЩЕЙ строки списка. */
  'listActions.edit': 'Edit',
  /** Подсказка кнопки «Изменить». */
  'listActions.editHint': 'Open the current row in the editor',
  /** Подсказка кнопки «Удалить» (подпись — `actions.delete`). */
  'listActions.deleteHint': 'Delete the current row',
  /** Кнопка «Копировать» строки управления: текущая строка в буфер обмена. */
  'listActions.copy': 'Copy',
  /** Подсказка кнопки «Копировать». */
  'listActions.copyHint': 'Copy the current row to clipboard',
  /** Пометить все строки (чек-режим множественного выбора). */
  'listActions.checkAll': 'Check all',
  /** Снять все пометки (чек-режим множественного выбора). */
  'listActions.uncheckAll': 'Uncheck all',
  /** Пункт контекстного меню строки-ветви: раскрыть ветвь (правило 8). */
  'listActions.expand': 'Expand',
  /** Пункт контекстного меню строки-ветви: свернуть ветвь (правило 8). */
  'listActions.collapse': 'Collapse',
  /** Пустое состояние списка, когда поиск не нашёл совпадений (правило 1). */
  'list.emptySearch': 'Nothing found',
  /** Подсказка пустого состояния списка по поиску. */
  'list.emptySearchHint': 'Change the query or clear the search.',

  // -- Общие тексты --------------------------------------------------------
  'common.loading': 'Loading…',
  /** Кнопка оформления мысли/связи/типа (задача 54fa326b): палитра в шапке. */
  'common.appearance': 'Appearance (colors and styles)',

  // -- Пустые состояния и загрузка (lib/ui/empty-state.ts) -----------------
  /** Заголовок пустого состояния по умолчанию: данных нет. */
  'state.emptyTitle': 'Nothing here yet',
  /** Подсказка пустого состояния по умолчанию — что сделать. */
  'state.emptyHint': 'Data will appear here once it is added.',

  // -- Таблица списков -----------------------------------------------------
  /** Пустое состояние таблицы, когда строк нет (фасад `lib/ui/table.ts`). */
  'table.empty': 'No rows yet',
  /** Подсказка пустого состояния таблицы по умолчанию. */
  'table.emptyHint': 'Data will appear as soon as it is added.',

  // -- Общий список свойств (lib/property-list.ts) -------------------------
  /** Заголовок колонки «Имя» общего списка свойств. */
  'propertyList.col.name': 'Name',
  /** Заголовок колонки «Тип значения». */
  'propertyList.col.valueType': 'Value type',
  /** Заголовок колонки «Кол-во типов». */
  'propertyList.col.typesCount': 'Type count',
  /** ARIA-подпись таблицы свойств. */
  'propertyList.aria': 'Network property list',
  /** Кнопка добавления свойства (режим менеджера). */
  'propertyList.add': 'Add',
  /** Подсказка кнопки добавления. */
  'propertyList.addHint': 'Create property',
  /** Пункт меню строки — открыть редактор свойства. */
  'propertyList.menu.edit': 'Edit',
  /** Пустое состояние списка без строк. */
  'propertyList.empty': 'No properties yet',
  /** Подсказка пустого состояния списка без строк. */
  'propertyList.emptyHint': 'Add the first property with the Add button.',
  /** Пустое состояние при поиске без совпадений. */
  'propertyList.emptySearch': 'Nothing found',
  /** Подсказка пустого состояния при поиске без совпадений. */
  'propertyList.emptySearchHint': 'Change the query or clear the search.',
  /** Пометка системной структурной строки «Родители»/«Потомки». */
  'propertyList.structuralMark': '🔒 (structural)',
  /** Подсказка системной структурной строки. */
  'propertyList.structuralHint':
    'System link property for untyped “Родители/Потомки” edges. It cannot be edited or deleted from this dialog.',

  // -- Поле выбора свойства-связи (lib/entity-picker.ts) -------------------
  /** Пустое значение поля свойства-связи: подпись поля и пункт снятия выбора
   *  (по аналогии с «без типа»; требование fc00129d, ошибка a7abe50e). */
  'linkProperty.empty': 'no property',
  /** Заголовок диалога выбора свойства-связи (кнопка «…»). */
  'linkProperty.pickerTitle': 'Select link property',

  // -- Перетаскивание мыслей (задача d144ef71, lib/thought-drop.ts) --------
  /** Подпись поля выбора свойства-связи при дропе мысли на облачко. */
  'thoughtDrop.linkPropertyLabel': 'Link property',
  /** Заголовок диалога выбора свойства-связи при дропе мысли на облачко. */
  'thoughtDrop.linkPropertyTitle': 'Select a link property for this link',
  /** Подсказка: в диалоге дропа свойство-связь не выбрано. */
  'thoughtDrop.pickProperty': 'Select a link property.',
  /** Неудача записи связи при дропе на облачко. */
  'thoughtDrop.linkFailed': 'Failed to create link',

  // -- Панель отбора (lib/filter-form.ts) ---------------------------------
  /** Пустое состояние панели условий отбора. */
  'filterForm.empty': 'No conditions',
  /** Подсказка пустого состояния панели условий отбора. */
  'filterForm.emptyHint': 'Add a view condition.',

  // -- Единый редактор отбора (lib/filter-tree.ts, filter-diagnostics.ts,
  //    screens/structures/filter-panel.ts, screens/thought-type/filter-dialog.ts)
  /** Заголовок редактора условий панели отбора мыслей (экран «Структуры»). */
  'filterEditor.titleThoughts': 'Thought view:',
  /** Заголовок редактора условий зоны настроек строки поиска карты (задача 4b1cc3d4). */
  'filterEditor.titleSearch': 'Thought view for search:',
  /** Заголовок секции условий в диалоге отбора типа мысли. */
  'filterEditor.conditionsTitle': 'View conditions:',
  /** Заголовок диалога правки существующего отбора типа (подстановка — имя типа). */
  'filterEditor.dialogTitleEdit': 'View of type “%1”',
  /** Заголовок диалога создания нового отбора типа (подстановка — имя типа). */
  'filterEditor.dialogTitleCreate': 'Create a view of type “%1”',
  /** Заголовок диалога правки внетипового отбора мысли (0.14.1; имя мысли). */
  'filterEditor.dialogTitleEditThought': 'View of thought “%1”',
  /** Заголовок диалога создания внетипового отбора мысли (имя мысли). */
  'filterEditor.dialogTitleCreateThought': 'Create a view of thought “%1”',
  /** Предупреждение в диалоге типового отбора: эффект на все мысли типа. */
  'filterEditor.typeViewWarning':
    'The view is shared across the network: all members will see it in all thoughts of this type.',
  /** Предупреждение в диалоге внетипового отбора: виден всем, действует у мысли. */
  'filterEditor.thoughtViewWarning':
    'The view is visible to all network members (not personal) but applies only to this thought.',
  /** Подпись поля описания отбора. */
  'filterEditor.descriptionLabel': 'Description',
  /** Подсказка поля описания отбора. */
  'filterEditor.descriptionPlaceholder': 'Description (read by both humans and agents)',
  /** Флажок «отбор открывается сам при переводе мысли в фокус». */
  'filterEditor.openByDefault': 'Open by default',
  /** Сообщение валидации: имя отбора не заполнено. */
  'filterEditor.nameRequired': 'Enter a view name.',
  /** Ошибка длины имени (параметры — предел и текущая длина). */
  'filterEditor.nameTooLong': 'Name must not exceed %1 characters (currently %2).',
  /** Ошибка длины описания (параметры — предел и текущая длина). */
  'filterEditor.descriptionTooLong': 'Description must not exceed %1 characters (currently %2).',
  /** Сообщение валидации: пустой отбор без единого условия. */
  'filterEditor.noCriteria': 'Specify at least one view condition.',
  /** Сообщение валидации: в отборе есть красная диагностика. */
  'filterEditor.blockingIssues': 'The view contains errors — fix them before saving.',
  /** Гейт сохранения: правка отборов доступна только в Основе (0.14.1). */
  'filterEditor.baseLayerGuard': 'Views can only be edited in Base. Switch to Base and try again.',
  /** Не удалось открыть диалог отбора (параметр — причина). */
  'filterEditor.openFailed': 'Failed to open the view dialog: %1',
  /** Диагностика: реестр свойств не прочитан, условия по свойствам могут ждать повтора. */
  'filterEditor.registryPending':
    'The network property registry has not been read — property conditions may not be displayed. Retrying the read.',
  /** Запрет сохранения: реестр не прочитан и перезапись потеряет условия по свойствам. */
  'filterEditor.registryPendingSave':
    'The network property registry has not been read: saving will overwrite the view without property conditions. Wait for the connection to recover or reopen the dialog.',
  /**
   * Запрет сохранения: реестр прочитан, но правка шла без него — условия по
   * свойствам из сохранённого определения в форму не восстановлены (071acfc2).
   */
  'filterEditor.conditionsLostSave':
    'Property conditions were not restored after the registry read: an edit made before it will replace the view without those conditions. Close the dialog without saving and reopen the view.',
  /** Строка диагностики условия, которому оператор требует значение, а его нет. */
  'filterEditor.conditionWithoutValue': 'condition value is not set',

  // -- Полоса отборов под фокусом (canvas/focus-filter-strip.ts, спека
  //    df84de22, 0.14.1) -----------------------------------------------------
  /** Подпись тулбара полосы отборов. */
  'strip.ariaLabel': 'View strip',
  /** Первая кнопка полосы — обычное содержимое нижней зоны. */
  'strip.children': 'Children',
  /** Тултип кнопки «⋯» — отборы, не поместившиеся в полосу. */
  'strip.overflowTitle': 'Views that did not fit',
  /** Пустой список в меню «⋯». */
  'strip.noViews': 'No views',
  /** Пометка внетипового отбора в меню «⋯». */
  'strip.outOfTypeMark': '(out of type)',
  /** Пометка унаследованного типового отбора в меню «⋯». */
  'strip.inheritedMark': '(inherited)',
  /** Тултип кнопки «+» — добавить отбор. */
  'strip.addView': 'Add view',
  /** Гейт «+»: добавление отборов только в Основе. */
  'strip.addBaseLayerOnly': 'Switch to Base to add views.',
  /** Пункт меню «+»: новый отбор типа мысли. */
  'strip.addTypeView': 'New thought type view',
  /** Пункт меню «+»: новый внетиповой отбор мысли. */
  'strip.addThoughtView': 'New out-of-type view',
  /** Тултип кнопки-воронки: фильтр типов связей на карте. */
  'strip.linkFilter': 'Link type filter on the map',
  /** Контекстное меню чипа: правка отбора. */
  'strip.menuEdit': 'Edit view',
  /** Контекстное меню чипа: снять пометку «по умолчанию». */
  'strip.menuClearDefault': 'Clear default',
  /** Контекстное меню чипа: пометить отбор «по умолчанию». */
  'strip.menuMakeDefault': 'Make default view',
  /** Контекстное меню внетипового чипа: перенос владельца в отборы типа. */
  'strip.menuMoveToType': 'Move view to type views',
  /** Контекстное меню типового чипа: перенос владельца на мысль. */
  'strip.menuMoveToThought': 'Remove view from type views',
  /** Контекстное меню чипа: удалить отбор. */
  'strip.menuDelete': 'Delete view',
  /** Гейт правки/удаления отбора: только Основа. */
  'strip.editBaseLayerOnly': 'Switch to Base to edit the view.',
  /** Гейт удаления отбора: только Основа. */
  'strip.deleteBaseLayerOnly': 'Switch to Base to delete the view.',
  /** Тост: отбор помечен «по умолчанию». */
  'strip.defaultSet': 'The view is marked as default.',
  /** Тост: пометка «по умолчанию» снята. */
  'strip.defaultCleared': 'The default mark has been cleared.',
  /** Ошибка изменения пометки «по умолчанию». */
  'strip.defaultFailed': 'Failed to change the mark.',
  /** Заголовок подтверждения переноса «вне типа → тип». */
  'strip.transferToTypeTitle': 'Move view to type views',
  /** Текст подтверждения переноса в тип (параметры — имя отбора, имя типа). */
  'strip.transferToTypeConfirm':
    'View “%1” will be shared by type “%2”: all thoughts of this type will see it.',
  /** Заголовок подтверждения переноса «тип → вне». */
  'strip.transferToThoughtTitle': 'Remove view from type views',
  /** Текст подтверждения переноса на мысль (отбор, тип, мысль). */
  'strip.transferToThoughtConfirm':
    'View “%1” will disappear from all thoughts of type “%2” and become an out-of-type view of thought “%3”.',
  /** Дополнение для унаследованного отбора (параметр — тип-владелец). */
  'strip.transferInheritedNote':
    'The view is inherited from type “%1” — it will also disappear from all descendant types of “%1”.',
  /** Дополнение при занятом собственном дефолте получателя. */
  'strip.transferDefaultNote':
    'The recipient already has a default view — the moved view will keep no default mark.',
  /** Тост: перенос выполнен. */
  'strip.transferDone': 'View moved.',
  /** Ошибка переноса отбора. */
  'strip.transferFailed': 'Failed to move the view.',
  /** Заголовок подтверждения удаления отбора. */
  'strip.deleteTitle': 'Delete view',
  /** Удаление типового отбора (имя отбора, имя типа-владельца). */
  'strip.deleteTypeConfirm':
    'Delete view “%1” of type “%2”? It will disappear from all thoughts of this type. This action cannot be undone.',
  /** Удаление внетипового отбора (имя отбора, имя мысли-владельца). */
  'strip.deleteThoughtConfirm': 'Delete view “%1” of thought “%2”? This action cannot be undone.',
  /** Тост: отбор удалён. */
  'strip.deleted': 'View deleted.',
  /** Ошибка удаления отбора. */
  'strip.deleteFailed': 'Failed to delete the view.',
  /** Ошибка исполнения отбора. */
  'strip.runFailed': 'Failed to run the view.',

  // -- Диалог добавления/выбора мыслей (canvas/add-dialog.ts) --------------
  /** Заголовок списка найденных кандидатов-дублей. */
  'addDialog.candidatesHeader': 'Matching thoughts:',
  /** Точность совпадения кандидата: точное имя. */
  'addDialog.matchExact': 'exact name',
  /** Точность совпадения кандидата: синоним (текст синонима — параметр). */
  'addDialog.matchSynonym': 'synonym “%1”',
  /** Точность совпадения кандидата: частичное. */
  'addDialog.matchPartial': 'partial match',

  // -- Контекстное меню мысли (canvas/context-menu.ts) ---------------------
  /**
   * Переход к ленте «События» с отбором по выбранной мысли (ошибка 56ab2902).
   * Формулировка заказчика — «Смотреть события» (было «Что происходило с этой
   * сущностью»).
   */
  'thoughtMenu.activityForEntity': 'View events',

  // -- Чип-лист мультивыбора (lib/ui/chip-list.ts, users.ts) ---------------
  /** Пустое состояние чип-листа — ничего не выбрано. */
  'chipList.empty': 'Nothing selected',
  /** Подсказка пустого состояния чип-листа. */
  'chipList.emptyHint': 'Add a value using the field below.',
  /** Первый (пустой) пункт поля добавления чип-листа. */
  'chipList.addPlaceholder': '+ add…',
  /** Подсказка кнопки снятия чипа. */
  'chipList.remove': 'Remove',
  /** Первый пункт поля добавления участника (мультивыбор пользователей). */
  'userMulti.addPlaceholder': '+ add user…',

  // -- Экран «События» (activity.ts) --------------------------------------
  /** ARIA-подпись ленты активности. */
  'activity.aria': 'Event feed',
  'activity.col.time': 'Time',
  'activity.col.author': 'Author',
  'activity.col.action': 'Action',
  'activity.col.entity': 'Entity',
  'activity.col.layer': 'Layer',
  /** Пустое состояние ленты. */
  'activity.empty': 'No events yet',
  /** Подсказка пустого состояния ленты. */
  'activity.emptyHint': 'Entries will appear once members start changing network data.',
  /** Метки действий журнала (код действия — английский). */
  'activity.action.created': 'created',
  'activity.action.updated': 'updated',
  'activity.action.deleted': 'deleted',
  'activity.action.trashed': 'marked for deletion',
  'activity.action.restored': 'restored',
  /** Метки типов сущностей (код — английский). */
  'activity.entity.thought': 'thought',
  'activity.entity.link': 'link',
  'activity.entity.thought_type': 'thought type',
  'activity.entity.link_type': 'link type',
  'activity.entity.property': 'property',
  'activity.entity.comment': 'comment',
  'activity.entity.attachment': 'attachment',
  'activity.entity.layer': 'layer',

  // -- Корзина и групповое удаление (trash.ts) ----------------------------
  /** ARIA-подпись таблицы корзины. */
  'trash.aria': 'Basket',
  'trash.col.item': 'In basket',
  'trash.col.count': 'References',
  'trash.col.actions': 'Actions',
  /** Пустое состояние корзины. */
  'trash.empty': 'The basket is empty',
  /** Подсказка пустого состояния корзины. */
  'trash.emptyHint': 'Thoughts and links marked for deletion end up here.',
  /** Пустое состояние корзины, когда поиск не нашёл совпадений. */
  'trash.emptySearch': 'Nothing found',
  /** Подсказка пустого состояния корзины по поиску. */
  'trash.emptySearchHint': 'Change the query or clear the search.',
  /** ARIA-подпись таблицы группового удаления. */
  'trash.group.aria': 'Bulk deletion',
  'trash.group.col.thought': 'Thought',
  'trash.group.col.action': 'Action',

  // -- Сохранённые отборы (saved-filter-bar.ts) ---------------------------
  /** ARIA-подпись диалога сохранённых отборов. */
  'savedFilters.aria': 'Saved views',
  /** Заголовок диалога выбора сохранённого отбора. */
  'savedFilters.title': 'Saved views',
  'savedFilters.col.name': 'Name',
  /** Пустое состояние: сохранённых отборов нет. */
  'savedFilters.empty': 'No saved views yet',
  /** Подсказка пустого состояния: сохранённых отборов нет. */
  'savedFilters.emptyHint': 'Configure a view and save it — it will appear in this list.',
  /** Пустое состояние при поиске без совпадений. */
  'savedFilters.emptySearch': 'Nothing found',
  /** Подсказка пустого состояния при поиске без совпадений. */
  'savedFilters.emptySearchHint': 'Change the query or clear the search.',
  'savedFilters.menu.rename': 'Rename',
  'savedFilters.menu.copy': 'Copy',
  /** Метка предопределённого набора в списке сохранённых отборов. */
  'savedFilters.predefined': 'predefined',
  /** Подсказка метки предопределённого набора. */
  'savedFilters.predefinedHint':
    'The set ships with the panel and is restored when the list is opened if deleted.',
  /** Пункт выбора «текущий пользователь» (значение-токен $user) в поле автора. */
  'userSelect.currentUser': 'current user ($user)',

  // -- Админ-панель (admin.ts) --------------------------------------------
  'admin.users.aria': 'Members (users)',
  'admin.networks.aria': 'Networks',
  'admin.audit.aria': 'Audit log',
  'admin.col.user': 'User',
  'admin.col.role': 'Role',
  'admin.col.status': 'Status',
  'admin.col.created': 'Created',
  'admin.col.createdF': 'Created',
  'admin.col.actions': 'Actions',
  'admin.col.network': 'Network',
  'admin.col.owner': 'Owner',
  'admin.col.time': 'Time',
  'admin.col.who': 'Who',
  'admin.col.category': 'Category',
  'admin.col.action': 'Action',
  'admin.col.target': 'Target',
  'admin.role.admin': 'admin',
  'admin.role.user': 'user',
  'admin.status.active': 'active',
  'admin.status.disabled': 'disabled',
  // Строка управления над таблицами админ-панели (требование 11ddd910,
  // правило 2): действия над ТЕКУЩЕЙ строкой.
  /** Сгенерировать/перевыпустить API-ключ текущего пользователя. */
  'admin.user.key': 'Key',
  /** Включить текущую учётную запись. */
  'admin.user.enable': 'Enable',
  /** Отключить текущую учётную запись. */
  'admin.user.disable': 'Disable',
  /** Удалить текущую сеть. */
  'admin.network.delete': 'Delete network',
  /** Пустое состояние списка участников. */
  'admin.users.empty': 'No users yet',
  /** Подсказка пустого состояния списка участников. */
  'admin.users.emptyHint': 'Create the first user with the Add user button.',
  /** Пустое состояние списка сетей. */
  'admin.networks.empty': 'No networks yet',
  /** Подсказка пустого состояния списка сетей. */
  'admin.networks.emptyHint': 'Create the first network — it will appear in this list.',
  /** Пустое состояние журнала аудита. */
  'admin.audit.empty': 'No entries',
  /** Подсказка пустого состояния журнала аудита. */
  'admin.audit.emptyHint': 'Change the filter or extend the date range.',

  // -- Комментарий ---------------------------------------------------------
  /** Тело оболочки комментария, когда комментарий пуст. */
  'comment.empty': 'The comment is empty.',
  /** Хроника: комментарий не выбран. */
  'comment.emptySelection': 'Select a comment from the list or click Add.',
  /** Ошибка загрузки комментария (оболочка `lib/ui/comment.ts`); к ней
   *  добавляется дружелюбная причина: «Невозможно загрузить: нет соединения
   *  с сервером». */
  'comment.loadError': 'Unable to load',

  // -- Команды поля комментария (0.12.1, задача 3d6f98cb, ТП1) --------------
  /** Доступное имя тулбара команд поля комментария. */
  'comment.toolbar.label': 'Comment formatting commands',
  /** Подменю тулбара «прочие внутристрочные» команды. */
  'comment.tb.inlineMore': 'More inline',
  /** Подменю тулбара «прочие блочные» команды. */
  'comment.tb.blockMore': 'More block',
  /** Команда «жирный». */
  'comment.cmd.bold': 'Bold',
  /** Команда «курсив». */
  'comment.cmd.italic': 'Italic',
  /** Команда «подчёркнутый». */
  'comment.cmd.underline': 'Underline',
  /** Команда «зачёркнутый». */
  'comment.cmd.strike': 'Strikethrough',
  /** Команда «выделение». */
  'comment.cmd.highlight': 'Highlight',
  /** Команда «инлайн-код». */
  'comment.cmd.inlineCode': 'Inline code',
  /** Команда «маркированный список». */
  'comment.cmd.bulletList': 'Bulleted list',
  /** Команда «нумерованный список». */
  'comment.cmd.orderedList': 'Numbered list',
  /** Команда «список задач». */
  'comment.cmd.taskList': 'Task list',
  /** Команда «сдвиг списка вправо». */
  'comment.cmd.indentList': 'Indent',
  /** Команда «сдвиг списка влево». */
  'comment.cmd.outdentList': 'Outdent',
  /** Команда «заголовок 1». */
  'comment.cmd.h1': 'Heading 1',
  /** Команда «заголовок 2». */
  'comment.cmd.h2': 'Heading 2',
  /** Команда «заголовок 3». */
  'comment.cmd.h3': 'Heading 3',
  /** Команда «цитата». */
  'comment.cmd.blockquote': 'Quote',
  /** Команда «блок кода». */
  'comment.cmd.codeBlock': 'Code block',
  /** Команда «таблица». */
  'comment.cmd.table': 'Table',
  /** Команда «разделитель». */
  'comment.cmd.hr': 'Divider',
  /** Команда «HTML-комментарий». */
  'comment.cmd.htmlComment': 'HTML comment',
  /** Команда «копировать». */
  'comment.cmd.copy': 'Copy',
  /** Команда «копировать как текст». */
  'comment.cmd.copyAsText': 'Copy as text',
  /** Команда «вырезать». */
  'comment.cmd.cut': 'Cut',
  /** Команда «вырезать как текст». */
  'comment.cmd.cutAsText': 'Cut as text',
  /** Команда «вставить». */
  'comment.cmd.paste': 'Paste',
  /** Команда «вставить как текст». */
  'comment.cmd.pasteAsText': 'Paste as text',
  /** Команда «поиск в поле». */
  'comment.cmd.find': 'Search',
  /** Команда «разделение выделения» (ТП3, задача 578c8525). */
  'comment.cmd.split': 'Split selection into thoughts',
  /** Команда «создать мысль из раздела» (ТП3, задача 5f854e7a). */
  'comment.cmd.createFromSection': 'Create thought from section',
  /** Команда «создать мысль из выделенного» (ТП3, задача 5f854e7a). */
  'comment.cmd.createFromSelection': 'Create thought from selection',
  /** Команда «вставить ссылку на мысль» (ТЗ5, «Дневник без псевдослота»). */
  'comment.cmd.insertThoughtLink': 'Insert thought link…',
  /** Команда «вставить трансклюзию мысли» (ТЗ5, «Дневник без псевдослота»). */
  'comment.cmd.insertThoughtTransclusion': 'Insert thought transclusion…',
  /**
   * Команда контекстного меню «вставить картинку» (0.12.1, задача 87c455db):
   * открывает диалог выбора ресурса для вставки эмодзи/картинки-вложения/URL
   * в позицию курсора.
   */
  'comment.cmd.insertImage': 'Insert image…',
  /** "Insert publication link…" command (error d90a5e64: action registry entry). */
  'comment.cmd.insertPublication': 'Insert publication link…',
  /** "Paste the template text from the thought type" command (error d90a5e64). */
  'comment.cmd.insertTemplate': 'Paste the template text from the thought type',
  /** Ошибка создания мысли из выделения (ТП3, задача 5f854e7a). */
  'comment.create.error': 'Failed to create thought',
  /** Не найден родитель для новой мысли (ТП3, задача 5f854e7a). */
  'comment.create.noParent': 'parent is not defined',
  /** "Edit current comment" command (F2 — conventions package ad2229fd). */
  'comment.cmd.edit': 'Edit',
  /** Команда «отмена правки». */
  'comment.cmd.cancel': 'Cancel',
  /** Команда «сохранить правку». */
  'comment.cmd.save': 'Save',
  /** Команда «замена в поле». */
  'comment.cmd.replace': 'Replace',
  /** Команда «следующее вхождение». */
  'comment.cmd.findNext': 'Next match',
  /** Команда «предыдущее вхождение». */
  'comment.cmd.findPrevious': 'Previous match',
  /** Команда «глобальный поиск». */
  'comment.cmd.globalSearch': 'Global search',
  /** Команда «переместить строку выше» (сочетание подставляет `commandTitle`). */
  'comment.cmd.moveLineUp': 'Move line up',
  /** Команда «переместить строку ниже» (сочетание подставляет `commandTitle`). */
  'comment.cmd.moveLineDown': 'Move line down',
  /** Команда «свернуть раздел под кареткой» (задача 558cac34). */
  'comment.cmd.fold': 'Collapse section under cursor',
  /** Команда «развернуть раздел под кареткой» (задача 558cac34). */
  'comment.cmd.unfold': 'Expand section under cursor',
  /** Подсказка иконочной кнопки входа в правку в углу поля (элемент a0e5bc2e). */
  'comment.action.editTooltip': 'Edit text',

  // -- Сворачивание разделов комментария (634f1412) ------------------------
  /** Подсказка индикатора свёрнутого раздела. */
  'comment.collapse.expand': 'Expand section',
  /** Подсказка индикатора развёрнутого раздела. */
  'comment.collapse.collapse': 'Collapse section',

  // -- Трансклюзии комментариев (ТП2, задача f72a9134) ---------------------
  /** Подсказка чипа-шапки блока «имя · раздел» (68591b8a). */
  'comment.transclusion.chip.tooltip': 'Transclusion link',
  /** Заголовок поповера правки ссылки (68591b8a). */
  'comment.transclusion.popover.title': 'Transclusion link',
  /** Первая команда центра: применить ссылку без раздела (aa309fb7). */
  'comment.transclusion.popover.allSections': 'All comment sections',
  /** Подсказка команды «Все разделы комментария» (aa309fb7). */
  'comment.transclusion.popover.allSectionsTooltip': 'Show all sections of the thought comment',
  /** Плейсхолдер живого поиска по разделам источника (aa309fb7). */
  'comment.transclusion.popover.sectionSearch': 'Search section…',
  /** Плашка блока: мысль-источник недоступна или удалена. */
  'comment.transclusion.noSource': 'No transclusion source',
  /** Плашка блока: раздел не найден в источнике. */
  'comment.transclusion.noSection': 'No section in the transclusion source',
  /** Плашка блока: ссылка не раскрыта (цикл или предел глубины 5). */
  'comment.transclusion.skipped': 'Link not expanded',
  /** Имя ссылки, когда мысль ещё не разрешена. */
  'comment.transclusion.untitled': 'Untitled',
  /** Частичный сбой записи блоков-источников: %1 — список «имя · раздел» (7399c9ec). */
  'comment.transclusion.savePartial':
    'Some edits were not saved: %1. Fix the marked blocks and retry saving',
  /** Сбой записи комментария (окружения): %1 — причина (7399c9ec). */
  'comment.save.failed': 'Failed to save the comment: %1',
  /** Сбой записи комментария без внятной причины (7399c9ec). */
  'comment.save.failedUnknown': 'Failed to save the comment — retry saving.',
  /** «Замочек» блока: источник захвачен другим участником (f59d24e1). */
  'comment.transclusion.locked': '%1 is editing the source',

  // -- Контекстное меню блока трансклюзии (ТП2, задача 955478e8) -----------
  /** Пункт: открыть мысль-источник в редакторе. */
  'comment.transclusion.menu.open': 'Open link',
  /** Пункт: перейти на карту мыслей с фокусом на источнике. */
  'comment.transclusion.menu.focus': 'Focus',
  /** Пункт: скопировать ссылку трансклюзии. */
  'comment.transclusion.menu.copy': 'Copy',
  /** Пункт: скопировать id мысли-источника. */
  'comment.transclusion.menu.copyId': 'Copy ID',
  /** Поповер чипа: удалить блок трансклюзии одной транзакцией (c11b82ee). */
  'comment.transclusion.menu.delete': 'Delete block',
  /** Уведомление: ссылка трансклюзии скопирована. */
  'comment.transclusion.menu.copied': 'Transclusion link copied.',
  /** Уведомление: id источника скопирован. */
  'comment.transclusion.menu.copiedId': 'Source ID copied.',
  /** Ошибка копирования в буфер обмена. */
  'comment.transclusion.menu.copyError': 'Failed to copy.',

  // -- Панель поиска и замены поля комментария (045f98db) ------------------
  /** Плейсхолдер поля «Найти». */
  'comment.search.findPlaceholder': 'Find',
  /** Плейсхолдер поля «Заменить». */
  'comment.search.replacePlaceholder': 'Replace',
  /** Доступное имя поля «Найти». */
  'comment.search.findLabel': 'Find in comment',
  /** Доступное имя поля «Заменить». */
  'comment.search.replaceLabel': 'Replace in comment',
  /** Кнопка «следующее вхождение». */
  'comment.search.next': 'Next match',
  /** Кнопка «предыдущее вхождение». */
  'comment.search.previous': 'Previous match',
  /** Кнопка закрытия панели поиска. */
  'comment.search.close': 'Close search',
  /** Кнопка «заменить текущее вхождение». */
  'comment.search.replace': 'Replace',
  /** Кнопка «заменить все вхождения». */
  'comment.search.replaceAll': 'Replace all',
  /** Счётчик вхождений: «%1 из %2». */
  'comment.search.count': '%1 of %2',
  /** Счётчик при отсутствии вхождений. */
  'comment.search.none': 'No matches',

  /** "Comment field" action scope name in the registry (palette, shortcut editor). */
  'comment.scope.field': 'Comment field',

  // -- Редактор сочетаний клавиш (ТП 3, задача 5d756190) -------------------
  /** Заголовок диалога редактора сочетаний клавиш. */
  'shortcutEditor.title': 'Keyboard shortcuts editor',
  /** Плейсхолдер и доступное имя поля поиска: название действия или сочетание. */
  'shortcutEditor.search': 'Search by action name or shortcut',
  /** Доступное имя списка действий редактора. */
  'shortcutEditor.list': 'Actions',
  /** Группа «Навигация по панелям» (решение заказчика 2026-11-28). */
  'shortcutEditor.group.panelJumps': 'Panel navigation',
  /** Группа «Переходы к мысли» (задача fd1ed139). */
  'shortcutEditor.group.thoughtJumps': 'Jumps to the thought',
  /** Группа «Масштаб карты». */
  'shortcutEditor.group.canvasZoom': 'Map zoom',
  /** Группа «Комментарий: оформление». */
  'shortcutEditor.group.commentFormat': 'Comment: formatting',
  /** Группа «Комментарий: заголовки и блоки». */
  'shortcutEditor.group.commentBlocks': 'Comment: headings and blocks',
  /** Группа «Комментарий: строки и разделы». */
  'shortcutEditor.group.commentLines': 'Comment: lines and sections',
  /** Группа «Комментарий: мысли из текста» (задача 70d8105d). */
  'shortcutEditor.group.commentThoughts': 'Comment: thoughts from text',
  /** Группа «Комментарий: буфер как текст» (задача 70d8105d). */
  'shortcutEditor.group.commentTextClipboard': 'Comment: clipboard as text',
  /** Group "Insert into comment" (error eb49417c). */
  'shortcutEditor.group.commentInsert': 'Insert into comment',
  /** Группа «Переключение вкладок» (ревизия 2026-11-28, п. 8). */
  'shortcutEditor.group.tabs': 'Switch tabs',
  /** Группа «Экраны и настройки» (задача 70d8105d). */
  'shortcutEditor.group.screens': 'Screens and settings',
  /** Группа «Текст публикации» (ревизия 2026-11-28, п. 4). */
  'shortcutEditor.group.publicationDocument': 'Publication text',
  /** Группа «Создание мыслей» (задача d08bb4b0). */
  'shortcutEditor.group.thoughtCreate': 'Creating thoughts',
  /** Группа «Текущая мысль» (задача d08bb4b0). */
  'shortcutEditor.group.thoughtEdit': 'Current thought',
  /** Группа «Обслуживание мысли» (задача d08bb4b0). */
  'shortcutEditor.group.thoughtView': 'Thought maintenance',
  /** Группа «Отборы карты» (задача d08bb4b0). */
  'shortcutEditor.group.mapViews': 'Map views',
  /** Группа «Публикации» (задача d08bb4b0). */
  'shortcutEditor.group.publications': 'Publications',
  /** Diary group (task d08bb4b0). */
  'shortcutEditor.group.chronicle': 'Diary',
  /** Events group (task d08bb4b0). */
  'shortcutEditor.group.activity': 'Events',
  /** Timelapse group (wave 23, issue 909ebbf3). */
  'shortcutEditor.group.timelapse': 'Timelapse',
  /** Application group (wave 26, task 9ad1ea8d). */
  'shortcutEditor.group.app': 'Application',
  /** Group «editor commands» (требование 1a4dbd86, задача d4286655). */
  'shortcutEditor.group.editor': 'Editor commands',
  /** Подписи строк вкладок: «Tab N»; реестр и палитра остаются на «контейнере». */
  'shortcutEditor.tab.1': 'Tab 1',
  'shortcutEditor.tab.2': 'Tab 2',
  'shortcutEditor.tab.3': 'Tab 3',
  'shortcutEditor.tab.4': 'Tab 4',
  'shortcutEditor.tab.5': 'Tab 5',
  'shortcutEditor.tab.6': 'Tab 6',
  'shortcutEditor.tab.7': 'Tab 7',
  'shortcutEditor.tab.8': 'Tab 8',
  'shortcutEditor.tab.last': 'Last tab',
  /** Подстрока остальных вариантов набора сочетаний строки. */
  'shortcutEditor.also': 'also:',
  /** Заглушка отсутствующего сочетания. */
  'shortcutEditor.chord.none': 'Not assigned',
  /** Кнопка строки, начинающая назначение сочетания. */
  'shortcutEditor.record': 'Assign',
  /** Подсказка диалога записи: следующее нажатие станет сочетанием. */
  'shortcutEditor.captureHint': 'Press the shortcut you want. Esc to cancel',
  /** Заголовок диалога записи сочетания. */
  'shortcutEditor.capture.title': 'Assign a shortcut',
  /** Доступное имя поля с нажатой комбинацией. */
  'shortcutEditor.capture.field': 'Pressed keys',
  /** Заглушка поля, пока комбинация не нажата. */
  'shortcutEditor.capture.waiting': 'Press the keys…',
  /** Подсказка выключенной кнопки «Применить»: комбинация ещё не нажата. */
  'shortcutEditor.capture.applyHint': 'Press a shortcut first',
  /** Заголовок предупреждения о занятости сочетания. */
  'shortcutEditor.conflict.title': 'Shortcut already in use',
  /** Предупреждение: кто владелец сочетания и что даст перезапись. */
  'shortcutEditor.conflict.message':
    'Shortcut %1 is already assigned to “%2” in this scope. Overwrite? The previous owner will revert to its default shortcut.',
  /** Кнопка подтверждения перезаписи сочетания. */
  'shortcutEditor.conflict.overwrite': 'Overwrite',
  /** Отказ: сочетание держится умолчанием владельца, перезапись не поможет. */
  'shortcutEditor.conflict.blocked':
    'Shortcut %1 is held by the default shortcut of “%2” — it cannot be overwritten. Choose another shortcut.',
  /** Уведомление об успешной записи карты переопределений. */
  'shortcutEditor.saved': 'Shortcuts saved',
  /** Подсказка кнопки сброса сочетания строки. */
  'shortcutEditor.resetRow': 'Reset to default',
  /** Кнопка сброса всех переопределений в черновике. */
  'shortcutEditor.resetAll': 'Reset all',
  /** Массовая кнопка: свернуть все группы (ревизия 2026-11-28, п. 3). */
  'shortcutEditor.collapseAll': 'Collapse all',
  /** Массовая кнопка: развернуть все группы. */
  'shortcutEditor.expandAll': 'Expand all',
  /** Заголовок пустого результата поиска. */
  'shortcutEditor.emptyTitle': 'Nothing found',
  /** Подсказка пустого результата поиска. */
  'shortcutEditor.emptyHint': 'Change the query or clear the search field.',

  // -- Command palette (project 1f6dd64f, task b2425b36) -------------------
  /** Заголовок диалога палитры команд. */
  'commandPalette.title': 'Command palette',
  /** Поле поиска палитры: ищет по названию и по сочетанию. */
  'commandPalette.search': 'Find an action or shortcut',
  /** Доступное имя списка действий палитры. */
  'commandPalette.list': 'Actions',
  /** Кнопка футера палитры. */
  'commandPalette.close': 'Close',
  /** Подсказка клавиш в футере палитры; `%1` — действующее сочетание «Настроить». */
  'commandPalette.footerHint': '↑↓ select · Enter run · %1 configure shortcut · Esc close',
  /** Причина отказа: Enter на недоступном действии. */
  'commandPalette.enterUnavailable': 'The action is currently unavailable',
  /** Причина отказа: F2 на команде, чьё сочетание переназначить нельзя (edfbd8c4). */
  'commandPalette.shortcutNotEditable': 'The shortcut for this command cannot be changed',
  /**
   * Positive note for a local action outside its place (revision 659a4261, p. 1).
   * The word “context” is not shown to the user.
   */
  'commandPalette.availableOnly': 'Available only in the “%1” area',
  'commandPalette.commentEditOnly': 'Available only while editing the comment',
  /** Reason for unavailable image insert: the field has no attachments owner (error eb49417c). */
  'commandPalette.insertImageAttachmentsOnly': 'Available in a comment that supports attachments',
  /** Reason for unavailable thought insert: the comment has no owning thought (error d90a5e64). */
  'commandPalette.thoughtInsertOwnerOnly': 'Available in a comment with an owning thought',
  /** Reason for unavailable template insert: the thought type has no comment template (d90a5e64). */
  'commandPalette.insertTemplateTypeOnly': 'Available when the thought type has a comment template',
  /** Positive note for thought commands: a thought must be selected. */
  'commandPalette.needsThought': 'Available with a selected thought',
  /** Positive note for a typed filter: the selected thought needs a type. */
  'commandPalette.needsThoughtType': 'Available with a thought that has a type',
  /** Заголовок заглушки пустого результата палитры. */
  'commandPalette.emptyTitle': 'Nothing found',
  /** Подсказка заглушки пустого результата палитры. */
  'commandPalette.emptyHint': 'Try another name or shortcut.',
  /** Пометка перекрытого глобального действия: контекст и перекрывающее действие. */
  'shortcutEditor.shadow.shadowedBy': 'shadowed by the “%1” area (action “%2”)',
  /** Пометка локального действия, перекрывающего глобальное. */
  'shortcutEditor.shadow.shadows': 'shadows the global action “%1”',

  // -- Сплиттер ------------------------------------------------------------
  /** Подсказка горизонтального разделителя, меняющего высоту области. */
  'splitter.resizeHint': 'Drag to change the height',
  /** Доступное имя горизонтального разделителя (стрелки + перетаскивание). */
  'splitter.resizeAriaVertical':
    'Splitter: use arrow keys or dragging to change the height, Enter to apply, Esc to cancel',
  /** Доступное имя вертикального разделителя (стрелки + перетаскивание). */
  'splitter.resizeAriaHorizontal':
    'Splitter: use arrow keys or dragging to change the width, Enter to apply, Esc to cancel',

  // -- Ошибки --------------------------------------------------------------
  /** Префикс строки ошибки операции: `<префикс>: <сообщение>`. */
  'errors.prefix': 'Error',
  /** Ошибка с `details.kind === 'connection-lost'` (ошибка de34b35b). */
  'errors.connectionLost': 'no connection to the server',
  /** `INTERNAL` и сырые сетевые ошибки (fetch/ECONN/ETIMEDOUT). */
  'errors.serverUnavailable': 'server is unavailable, try again later',
  /**
   * Canonical `INTERNAL` with `request_id`: the server answered but failed the
   * request (defect df6ce440). "Unavailable" would be a lie — the code is for
   * support.
   */
  'errors.serverInternal':
    'internal server error (code %1) — try again; if it repeats, report the code to the developers',
  /** HTTP 413 (body/file cap) from the server or a proxy (defect df6ce440). */
  'errors.payloadTooLarge': 'the file exceeds the size allowed by the server',
  /**
   * `503 SERVER_UPDATING` (задача 479e37ed): сервер штатно обновляется — это НЕ
   * «недоступен». `%1` — рекомендованная пауза `retry_after`, целые секунды.
   */
  'errors.serverUpdating': 'server is updating, try again in about %1 s',
  /** `503 SERVER_UPDATING` без пригодного `retry_after`. */
  'errors.serverUpdatingNoRetry': 'server is updating, try again later',
  /** Пользовательская отмена операции (не сетевой сбой). */
  'errors.actionCancelled': 'action canceled',
  /**
   * `in hierarchy` traversal budget exceeded by node count (defect d7334ead):
   * `details.reason === 'hierarchy_budget'`, `cause = 'max_nodes'`.
   * `%1` — `collected`, `%2` — `limit`.
   */
  'errors.hierarchyBudget':
    'The filter is too large: %1 thoughts found (limit %2). Narrow it down — limit the link types or choose a smaller root',
  /**
   * `in hierarchy` traversal budget exceeded by time (`cause = 'timeout'`,
   * defect d7334ead). `%1` — limit in seconds, `%2` — `collected`.
   */
  'errors.hierarchyBudgetTimeout':
    'The filter is too large: the hierarchy traversal did not fit in %1 s (%2 thoughts collected). Narrow it down — limit the link types or choose a smaller root',
  /** `hierarchy_budget` from a server without numbers (`collected`/`cause`). */
  'errors.hierarchyBudgetGeneric':
    'The filter is too large. Narrow it down — limit the link types or choose a smaller root',
  /**
   * Свойство-связь: имя адресует обе стороны, обе живые, а сторона не указана
   * (`details.reason === 'side-required'`, ошибка d9bc6012). Серверный текст
   * говорит `side`/`source`/`target` — пользователю это не показываем.
   */
  'errors.propertySideRequired': 'the property has links on both sides — select a side',
  /**
   * Свойство-связь: при удалении/очистке с указанной стороны связей нет, а с
   * противоположной есть (`details.reason === 'side-mismatch'`, ошибка
   * d9bc6012) — данные уже изменились.
   */
  'errors.propertySideMismatch':
    'no links on the selected side — the value has already been changed, refresh the card',
  /**
   * Запись свойства по имени: display-имя принадлежит нескольким разным
   * свойствам сети и выбрать одно не удалось даже по стороне
   * (`details.reason === 'property-ambiguous'`, ошибка d9bc6012). Серверный
   * текст для API/агентов не показываем; внутренних терминов здесь нет.
   */
  'errors.propertyNameAmbiguous':
    'property name is ambiguous — it is used by several network properties',
  /**
   * Запись свойства-связи: значение не того типа, который допускает привязка
   * целевой стороны (`details.reason === 'target-type-mismatch'`, ошибка
   * d9bc6012, круг 3). Серверный текст уже русский; словарная формулировка
   * короче и не повторяет имя строки.
   */
  'errors.propertyTargetType': 'value type is not allowed by the property',
  /**
   * Link property write: a thought is being linked to itself
   * (`details.reason === 'self-link'`, issue 884919f6). The bulk-change report
   * must show this concrete reason instead of the generic validation text.
   */
  'errors.propertySelfLink': 'a thought cannot link to itself — choose another target',
  /**
   * Server errors — user-facing text by code (ADR daab6ac4, §4):
   * `error.message` is English and never shown. Refining reasons
   * (`details.reason`/`details.issue`) use `errors.code.<code>.<token>` keys;
   * an unknown code or reason falls back to the generic text.
   */
  /**
   * Precise reasons for a failed property write (ошибка 0033ea14, DoD 3):
   * the server names the field in `details.field`, the dialog says what is
   * wrong. Ids are not shown — only the field and the user's next step.
   */
  'errors.propertyAllowedTargetTypeMissing':
    'the "Target types" restriction points to a type that no longer exists — pick the types again',
  'errors.propertyAllowedSourceTypeMissing':
    'the "Source types" restriction points to a type that no longer exists — pick the types again',
  /** Deleted type in a restriction row (bug eb3afd06): the server addresses the
   *  row via `details.field = "type_property.owner_id"` and names the type. */
  'errors.propertyBindingTypeMissing':
    'the type “%1” in the “%2” row no longer exists — pick another type and retry',
  'errors.propertyLinkTypeMissing':
    'the property link type was not found — choose the link type again',
  'errors.propertyDefaultTargetInvalid':
    'the default value for targets is invalid — check the selected thoughts',
  /** Strict request-body check: the server lists unknown fields (`details.fields`). */
  'errors.propertyUnknownFields': 'the server does not accept these request fields: %1',
  /**
   * The remaining fields of a failed property write (verification of
   * 0033ea14): `PROPERTY_FIELD_ERROR_KEYS` covers every field the server
   * really returns in `details.field` (`property-service.ts`, registry and
   * binding contracts). Ids and internal names are never shown.
   */
  'errors.propertyNameInvalid': 'the property name is invalid — enter a non-empty name',
  'errors.propertyValueTypeInvalid': 'the value type is invalid — choose the type again',
  'errors.propertyDescriptionInvalid': 'the description is invalid — check the text',
  'errors.propertyDirectionInvalid': 'the link direction is invalid — choose the direction again',
  'errors.propertyRefInvalid': 'the property is invalid or ambiguous — choose it again',
  'errors.propertyValueInvalid': 'the value is invalid — check the selection',
  'errors.propertyOwnerTypeInvalid': 'the type kind is invalid — update the client and retry',
  'errors.propertyModeInvalid': 'the data shape did not match — update the client and retry',
  'errors.propertyLinkDecorationInvalid':
    'the link decoration is invalid — choose the color, style and width again',
  'errors.propertyLinkParentInvalid': 'the parent link type is invalid — choose it again',
  'errors.propertyBindingFieldInvalid': 'the binding options are invalid — open the type and retry',
  'errors.propertyOrderPositionInvalid':
    'the property order is invalid — a position must be a non-negative number',
  'errors.propertyOrderPropertyInvalid':
    'the order names a property that cannot be ordered now (it is set by the thought type or the thought has no value for it) — reload the order list',
  'errors.propertyOrderSideInvalid':
    'the link side in the order is invalid — choose the side again',
  'errors.code.VALIDATION_ERROR': 'check the entered data',
  /** Refinement of `400 VALIDATION_ERROR` for an unreachable series (`details.issue`). */
  'errors.code.VALIDATION_ERROR.no-occurrence':
    'with this interval there will be no occurrences: the chosen date never exists in the months or years of this series - change the date or the step',
  'errors.code.BAD_REQUEST': 'the request cannot be completed',
  'errors.code.UNAUTHORIZED': 'sign-in is required',
  'errors.code.FORBIDDEN': 'not enough permissions for this action',
  'errors.code.NOT_FOUND': 'the object was not found — it may have been deleted',
  'errors.code.VERSION_CONFLICT': 'the data has changed — refresh and try again',
  /** Refinements of `409 VERSION_CONFLICT` when applying an update (`details.reason`). */
  'errors.code.VERSION_CONFLICT.docker':
    'automatic updates are not available in a Docker container — update the image using the server instruction',
  'errors.code.VERSION_CONFLICT.downgrade':
    'the target version is not newer than the current one — downgrade is not allowed',
  'errors.code.VERSION_CONFLICT.version-mismatch':
    'the available version has changed — check for updates again',
  'errors.code.DUPLICATE': 'such a record already exists',
  'errors.code.LOCKED': 'another member is editing the object',
  'errors.code.LOCK_NOT_FOUND': 'the object lock was not found',
  'errors.code.RATE_LIMITED': 'too many requests — try again later',
  'errors.code.PROTECTED_ENTITY': 'the object is protected from changes',
  'errors.code.CLIENT_VERSION_UNSUPPORTED':
    'the client version is not supported — update the client',
  /** Refinements of `426 CLIENT_VERSION_UNSUPPORTED` by `details.reason`. */
  'errors.code.CLIENT_VERSION_UNSUPPORTED.version-missing':
    'the server did not receive the client version — update the client',
  'errors.code.CLIENT_VERSION_UNSUPPORTED.version-invalid':
    'the server could not parse the client version — update the client',
  'errors.code.CLIENT_VERSION_UNSUPPORTED.version-out-of-range':
    'the client version is not supported by the server — update the client',
  'errors.code.UPDATE_INSTALLER_FAILED': 'failed to start the update installer',
  /** Refinements of `502 UPDATE_INSTALLER_FAILED` by `details.reason`. */
  'errors.code.UPDATE_INSTALLER_FAILED.installer-target':
    'the server rejected the update target version',
  'errors.code.UPDATE_INSTALLER_FAILED.installer-download':
    'failed to download the update installer',
  'errors.code.UPDATE_INSTALLER_FAILED.installer-hash':
    'the downloaded installer failed the checksum verification',
  'errors.code.UPDATE_INSTALLER_FAILED.installer-launch': 'the update installer did not start',
  'errors.unknownCode': 'the action could not be completed',

  // -- Отказы main и подписи его системных диалогов (ошибка e0c0ef0c) ------
  /** Безопасное хранилище ОС недоступно (main: details.kind=safe-storage-unavailable). */
  'errors.safeStorageUnavailable': 'secure storage is unavailable',
  /** Клиентский журнал не инициализирован (main: details.kind=client-log-unavailable). */
  'errors.clientLogUnavailable': 'client log is unavailable',
  /** Отказ валидации адреса сервера при добавлении подключения. */
  'errors.serverAddressInvalid': 'the server address must start with http:// or https://',
  /** Отказ валидации пустого API-key при добавлении подключения. */
  'errors.apiKeyEmpty': 'API key must not be empty',
  /** Отказ действия main: пустой путь к файлу. */
  'mainFailure.emptyPath': 'empty file path',
  'mainFailure.emptyTarget': 'empty target',
  'mainFailure.invalidTarget': 'invalid target',
  'mainFailure.invalidFileUrl': 'invalid file:// URL',
  'mainFailure.invalidUrl': 'invalid link URL',
  /** Подстановка — схема протокола без двоеточия. */
  'mainFailure.protocolUnsupported': 'unsupported protocol “%1:”',
  'mainFailure.protocolUnsupportedNoScheme': 'unsupported protocol',
  'mainFailure.openFailed': 'the system could not open the item',
  'mainFailure.writeFailed': 'file write error',
  'mainFailure.invalidData': 'invalid file data',
  'mainFailure.printFailed': 'PDF preparation error',
  'mainFailure.serverLogMissing': 'No server log files found.',
  'mainFailure.attachmentNotFound': 'file not found on this computer and no server is connected',
  /** Подстановка — предельный размер файла в байтах. */
  'mainFailure.archiveTooLarge': 'the file is larger than %1 bytes',
  'mainFailure.archiveUnreadable': 'could not read the archive file',
  // Подписи системных диалогов ОС (DialogLabels: заголовок и подпись фильтра).
  'dialog.savePdf.title': 'Save PDF',
  'dialog.savePdf.filter': 'PDF',
  'dialog.saveServerLog.title': 'Save server log',
  'dialog.saveExport.title': 'Save export',
  'dialog.saveScreenshot.title': 'Save screenshot',
  'dialog.saveScreenshot.filter': 'PNG image',
  'dialog.saveVideo.title': 'Save video',
  'dialog.saveVideo.filter': 'Video file',
  'dialog.pickArchive.title': 'Select .etnx archive',
  'dialog.pickArchive.filter': 'ETN export (.etnx, .zip)',
  'dialog.imagePicker.title': 'Select image',
  'dialog.imagePicker.filter': 'Images',
  'dialog.pickFile.title': 'Select file',

  // -- Подключение к серверу (ошибка 390e9746) -----------------------------
  /** Отказ подключения к сохранённому серверу: «метка» + адрес + причина. */
  'connect.failed.withLabel': 'Failed to connect to server “%1” (%2): %3',
  /** Отказ подключения без отдельной метки (метка совпадает с адресом). */
  'connect.failed.address': 'Failed to connect to server %1: %2',
  /** Причина: соединение отклонено — сервер не запущен или порт закрыт. */
  'connect.reason.refused': 'connection refused — the server is not running or the port is closed',
  /** Причина: ответ не пришёл за отведённое время. */
  'connect.reason.timeout': 'the server did not respond in time',
  /** Причина: адрес сервера не разрешился (DNS). */
  'connect.reason.dns': 'address not found — check the host name',
  /** Причина: сеть или хост недоступны. */
  'connect.reason.unreachable':
    'the server is unreachable over the network — check your connection',
  /** Причина: установленное соединение сброшено другой стороной. */
  'connect.reason.reset': 'connection reset by the server',
  /** Причина: сервер отклонил API-key. */
  'connect.reason.unauthorized': 'the server rejected the API key — check the key',
  /** Причина: сервер запретил доступ этому пользователю. */
  'connect.reason.forbidden': 'the server denied access — check user permissions',
  /** Причина: слишком много неудачных попыток входа (HTTP 429). */
  'connect.reason.rateLimited': 'too many failed sign-in attempts — try again later',
  /** Причина не распознана: честно сообщаем об этом, а не выдумываем её. */
  'connect.reason.other': 'could not determine the reason for refusal',
  /**
   * Отказ подключения из-за несовместимых версий (0afec967): `%1` — причина
   * по словарю `CLIENT_VERSION_ERROR_REASON`/статусу, `%2` — строка версий
   * `compatibility.facts`. Раньше здесь показывался технический текст main.
   */
  'connect.reason.compatibility': 'versions are incompatible — %1 %2',

  // -- Несовместимость версий: блокирующий диалог (8623b9ff, 0afec967) -----
  /** Заголовок блокирующего диалога несовместимости. */
  'compatibility.dialog.title': 'Client and server versions are incompatible',
  /** Причина: сервер старше встроенного диапазона клиента. */
  'compatibility.reason.serverOutdated':
    'The server is older than the client — this server cannot be used.',
  /** Причина: клиент вне диапазона сервера (причина от сервера не пришла). */
  'compatibility.reason.clientOutdated':
    'The client does not match the server — this server cannot be used.',
  /** `426`, `details.reason = version-missing`: сервер не получил версию клиента. */
  'compatibility.reason.versionMissing': 'The server did not receive the client version.',
  /** `426`, `details.reason = version-invalid`: версия клиента не разобрана. */
  'compatibility.reason.versionInvalid': 'The server could not parse the client version sent.',
  /** `426`, `details.reason = version-out-of-range`: клиент вне диапазона сервера. */
  'compatibility.reason.versionOutOfRange':
    'The client version is outside the range allowed by the server.',
  /** Строка версий: клиент, сервер, требуемый диапазон. */
  'compatibility.facts': 'Client %1, server %2, required %3',
  /** Неизвестная версия/диапазон в строке версий. */
  'compatibility.value.unknown': 'unknown',
  /** Роль не подтверждена или пользователь не администратор (8623b9ff). */
  'compatibility.contactAdmin': 'Contact your server administrator.',
  /** Кнопка копирования версий для передачи администратору. */
  'compatibility.copyVersions': 'Copy versions',
  /** Подтверждение копирования версий. */
  'compatibility.copied': 'Versions copied',
  /** Копирование версий не удалось (буфер обмена недоступен). */
  'compatibility.copyFailed': 'Failed to copy versions.',
  /** Повтор проверки не удался: `%1` — причина отказа подключения. */
  'compatibility.retryFailed': 'Retry failed: %1',
  /** Страница релиза не открылась: `%1` — причина от системы. */
  'compatibility.openFailed': 'Failed to open the release page: %1',
  /** Нет страницы релиза (`download_url`) — открыть нечего. */
  'compatibility.downloadUnavailable':
    'The server did not provide a release page — download the client from the project website.',
  /** Кнопка открытия страницы релиза клиента (без автозагрузки). */
  'compatibility.action.updateClient': 'Update client',
  /** Кнопка диалога обновления сервера — только администратору (ca26c59d). */
  'compatibility.action.updateServer': 'Update server',
  /** Повторная проверка совместимости тем же подключением. */
  'compatibility.action.retry': 'Retry',

  // -- Диалог обновления сервера (c9c96e5c, задача ca26c59d) ---------------
  /** Заголовок диалога обновления сервера. */
  'serverUpdate.title': 'Server update',
  /** Пункт меню пользователя для администратора. */
  'userMenu.serverUpdate': 'Server update',
  /** Текущая версия сервера: `%1` — версия. */
  'serverUpdate.current': 'Current version: %1',
  /** Доступная версия: `%1` — версия. */
  'serverUpdate.available': 'Available version: %1',
  /** Обновлений нет (доступная версия не предложена). */
  'serverUpdate.noUpdate': 'No updates',
  /** Канал проверки: `%1` — подпись канала. */
  'serverUpdate.channel': 'Channel: %1',
  /** Подпись канала `stable`. */
  'serverUpdate.channel.stable': 'stable',
  /** Подпись канала `prerelease`. */
  'serverUpdate.channel.prerelease': 'prerelease',
  /** Время последней проверки: `%1` — дата и время. */
  'serverUpdate.checkedAt': 'Checked: %1',
  /** Проверок ещё не было. */
  'serverUpdate.neverChecked': 'No checks yet',
  /** Ошибка последней проверки фида (данные кеша, не сбой действия). */
  'serverUpdate.checkError': 'The last check failed: %1',
  /** Режим развёртывания сервера: `%1` — подпись режима. */
  'serverUpdate.deployment': 'Server mode: %1',
  /** Подпись режима «служба Windows». */
  'serverUpdate.deployment.windowsService': 'Windows service',
  /** Подпись режима «обычный процесс». */
  'serverUpdate.deployment.standalone': 'standalone process (not a service)',
  /** Подпись режима Docker. */
  'serverUpdate.deployment.docker': 'Docker (container)',
  /** Кнопка принудительной проверки обновлений. */
  'serverUpdate.check': 'Check',
  /** Кнопка запуска обновления сервера. */
  'serverUpdate.apply': 'Update server',
  /** Проверка обновлений идёт (наш запрос). */
  'serverUpdate.checking': 'Checking for updates…',
  /** `429`: проверка уже идёт — состояние, а не ошибка. */
  'serverUpdate.checkAlreadyRunning': 'A check is already running — wait for its result.',
  /** Проверка не удалась: `%1` — причина. */
  'serverUpdate.checkFailed': 'Failed to check for updates: %1',
  /** Этап «подготовка» (сервер записал его сам). */
  'serverUpdate.stage.preparing': 'Preparing the job…',
  /** Этап «резервное копирование БД» (сервер записал его сам). */
  'serverUpdate.stage.backingUp': 'Backing up the database…',
  /**
   * Нетерминальный этап, который сервер записать не может (installing,
   * health-check, rolling-back): общая строка без выдуманного имени.
   */
  'serverUpdate.stage.running': 'Update in progress…',
  /** Итог: задание завершено успешно. */
  'serverUpdate.stage.done': 'Update completed',
  /** Итог: задание провалилось. */
  'serverUpdate.stage.failed': 'Update failed',
  /** Ожидание задания на сервере сразу после запуска (пока /progress пуст). */
  'serverUpdate.progress.waiting': 'Waiting for the update job on the server…',
  /** Идёт вызов apply: скачивание установщика и проверка SHA-256 (до 10 минут). */
  'serverUpdate.progress.downloading':
    'The server is downloading the installer and verifying SHA-256 — this may take up to 10 minutes…',
  /** Связь прервана во время обновления — сервер останавливается установщиком. */
  'serverUpdate.progress.disconnected':
    'Connection to the server was interrupted — this is expected during an update. Waiting for the server to restart.',
  /** После перезапуска сервер вернётся на новой версии. */
  'serverUpdate.progress.reconnect':
    'After the restart, the client will reconnect automatically and continue working on the new version.',
  /** Причина сбоя задания: `%1` — локализованный текст по `reason`. */
  'serverUpdate.failure.reason': 'Reason: %1',
  /** Журнал установщика: `%1` — путь. */
  'serverUpdate.failure.journal': 'Installer log: %1',
  /**
   * Установщик завершился ненулевым кодом: `%1` — код возврата. Откат
   * выполняется только при сбое после замены файлов, поэтому текст не
   * утверждает его, а отсылает за итогом в журнал.
   */
  'serverUpdate.failure.installerExit':
    'the installer exited with code %1; the rollback runs only if the failure happened after files were replaced - the installer log has the outcome',
  /** The installer exited without an exit code (signal/abnormal termination). */
  'serverUpdate.failure.installerExitNoCode':
    'the installer terminated abnormally; the rollback runs only if the failure happened after files were replaced - the installer log has the outcome',
  /** Exit code 20: the installer requires manual mode. */
  'serverUpdate.failure.installerPrecondition':
    'the installer requires manual mode — run the update manually and check the installer log',
  /** The installer timed out and was left running. */
  'serverUpdate.failure.installerTimeout':
    'the installer did not finish within the time limit and was left running — wait for it and check the log',
  /** The server is not a Windows service — automatic update is impossible. */
  'serverUpdate.failure.notAService':
    'the server is not running as a Windows service — automatic update is impossible: stop the server manually and run the installer, or install ETN as a Windows service',
  /** Recovered job: the server restarted before completion; `%1` — stage. */
  'serverUpdate.failure.interrupted':
    'the server restarted before the update job completed (stage "%1"); the job is not resumed automatically',
  /** Recovered job without a saved stage. */
  'serverUpdate.failure.interruptedNoStage':
    'the server restarted before the update job completed; the job is not resumed automatically',
  /** Unexpected internal job error. */
  'serverUpdate.failure.internal': 'the update job failed with an internal error',
  /** A newer server reported a reason this client does not know. */
  'serverUpdate.failure.unknown': 'the update failed for an unknown reason',
  /**
   * No reason reported: a job from server 0.15.1 or older, saved before the
   * `reason` field existed. The log path, when present, is shown separately.
   */
  'serverUpdate.failure.noReason': 'the update failed; see the server log for details',
  /** Архив базы данных: `%1` — путь (сервер пока присылает `null`). */
  'serverUpdate.backupPath': 'Database backup: %1',
  /** Кнопка копирования пути. */
  'serverUpdate.copyPath': 'Copy path',
  /** Подтверждение копирования пути. */
  'serverUpdate.pathCopied': 'Path copied',
  /** Копирование пути не удалось. */
  'serverUpdate.pathCopyFailed': 'Failed to copy the path.',
  /** Заголовок подтверждения обновления: `%1` — целевая версия. */
  'serverUpdate.confirm.title': 'Update the server to version %1?',
  /**
   * Честное описание последствий (элемент c9c96e5c): остановка сервера,
   * бэкап БД, 503/1012 у клиентов, автопереподключение.
   */
  'serverUpdate.confirm.message':
    'The server will be stopped, the database will be backed up, the installer will replace the program and start the new version. During the update, clients receive “server is updating” responses (503/1012) and reconnect automatically. Do not turn off the server computer until the update completes.',
  /** Кнопка подтверждения обновления. */
  'serverUpdate.confirm.action': 'Update server',
  /** Пояснение к отказу установщика (`502`, `retryable: false`) — без автоповтора. */
  'serverUpdate.installerFailedNote':
    'The server keeps running on the current version. A retry is not offered — check the installer log.',
  /** Docker: автообновление из клиента недоступно (инструкция — полем `instruction`). */
  'serverUpdate.dockerNote':
    'The server is deployed in Docker — client-side auto-update is unavailable.',
  /** Инструкция обновления от сервера (Docker). */
  'serverUpdate.instruction': 'Update instruction: %1',
  /** Кнопка копирования команды из инструкции обновления. */
  'serverUpdate.copyInstruction': 'Copy command',
  /** Подтверждение копирования команды. */
  'serverUpdate.instructionCopied': 'Command copied',
  /** Копирование команды не удалось. */
  'serverUpdate.instructionCopyFailed': 'Failed to copy the command.',
  /** Отказ запуска обновления: `%1` — причина. */
  'serverUpdate.applyFailed': 'Failed to start the update: %1',
  /** Причина отказа не пришла от сервера. */
  'serverUpdate.reasonUnknown': 'reason not reported',
  /** Состояние загрузки кеша проверки. */
  'serverUpdate.loading': 'Reading update state…',
  /** Не удалось прочитать состояние обновлений: `%1` — причина. */
  'serverUpdate.loadFailed': 'Failed to read update state: %1',

  // -- Баннер рекомендованной версии клиента (ed068706, b57910b5) ----------
  /** Основная строка баннера: `%1` — рекомендованная сервером версия. */
  'updateBanner.available': 'Version %1 is available',
  /** Вторая строка баннера: `%1` — установленная версия клиента. */
  'updateBanner.current': 'Client %1 is currently running',
  /**
   * Нейтральное состояние `unknown`: проверка не удалась. Это НЕ «обновлений
   * нет» — отсутствие ответа не равно отсутствию обновлений (DoD b57910b5).
   */
  'updateBanner.unknown':
    'Failed to check compatibility with the server — a new client version may be available. Work continues.',
  /** Кнопка «Позже»: скрыть напоминание до следующего подключения/вердикта. */
  'updateBanner.dismiss': 'Later',

  // -- Редактор типа -------------------------------------------------------
  /** Подсказка кнопки записи несохранённого типа: диалог остаётся открытым. */
  'typeEditor.saveHint': 'Save the type without closing the dialog',

  // -- Панель «Свойства» (ошибка d720265c) ---------------------------------
  /** Отказ чтения значений: строки сохраняют прежние значения, отказ виден. */
  'properties.valuesReadFailed':
    'Failed to read property values — previous values are shown if they were loaded.',
  /** Значение строки не прочитано: прежних значений ещё нет. */
  'properties.valueUnreadable': 'could not be read',

  // -- Язык и настройки ----------------------------------------------------
  'lang.ru': 'Russian',
  /** Отображаемое имя английского языка (каталог `en.ts`, задача d08c422d). */
  'lang.en': 'English',
  /** Отображаемое имя китайского языка (каталог `zh.ts`, задача f7dba88c). */
  'lang.zh': 'Chinese',
  /** Заголовок объединённого диалога настроек (все разделы). */
  'settings.title': 'All settings',
  'settings.language': 'Application language',
  'settings.languageHint': 'Interface language. Applies to this client only.',
  'settings.languageHintAllDevices':
    'Interface language. Applies to all your clients on this server.',
  'settings.languageInherit': 'Use network languages',
  'settings.languageEffective': 'Current: %1 (%2)',
  'settings.languageSource.user': 'chosen in profile',
  'settings.languageSource.network': 'network language',
  'settings.languageSource.server': 'server language',
  'settings.languageLocalOnly':
    'The server does not store the language in the profile: the choice applies to this client only.',
  'settings.languageSyncDeferred':
    'Could not save the language to the profile. The choice was applied on this client; synchronization will retry on connect.',
  'settings.networkLanguage': 'Network language',
  'settings.networkLanguageInherit': 'Use server language',
  'settings.networkLanguageHint':
    'Interface language for members whose application language is “use network languages”.',
  /**
   * Эффективный язык недоступен в сборке (задача e6374cd1): интерфейс уже
   * показан на исходном `ru`, сообщение объясняет почему. Подстановка — код
   * запрошенного языка.
   */
  'settings.langUnavailable':
    'The “%1” language catalog is unavailable in this build. The interface is shown in Russian.',

  // -- Оформление: тема и режим (элемент edc921ab, задача 0e4a52cd) ---------
  /** Заголовок раздела «Оформление» в разделе «Клиент». */
  'settings.appearance': 'Appearance',
  /** Подпись поля выбора набора значений токенов. */
  'settings.uiTheme': 'Interface theme',
  /** Подпись переключателя тёмного/светлого варианта темы. */
  'settings.uiMode': 'Mode',
  'settings.uiMode.dark': 'Dark',
  'settings.uiMode.light': 'Light',
  /** Фон карты мыслей — вариант оформления (задача ad682693, 0.17.3). */
  'settings.canvasBackground': 'Map background',
  'settings.canvasBackground.none': 'No background',
  'settings.canvasBackground.image': 'Background image',
  'settings.canvasBackground.color': 'Background color',
  'settings.canvasBackground.top': 'Top sector',
  'settings.canvasBackground.middle': 'Middle sector',
  'settings.canvasBackground.bottom': 'Bottom sector',
  'settings.canvasBackground.angle': 'Sector tilt angle',
  /** Кнопка сброса угла наклона секторов (задача 683e2468, 0.17.3). */
  'settings.canvasBackground.angleReset': 'Reset',
  'settings.canvasBackground.angleResetTitle': 'Reset sector tilt angle',
  'settings.canvasBackground.previewAlt': 'Map background preview',
  'settings.wallpaper': 'Map background image',
  'settings.wallpaperUpload': 'Upload…',
  'settings.wallpaperRemove': 'Remove image',
  'settings.wallpaperPreviewAlt': 'Current map background image',
  'settings.wallpaperHint': 'Each user can set their own image for each network.',
  'settings.wallpaperHintNoNetwork': 'Open a network: the image is chosen for the current one.',
  'settings.wallpaperErrorTooLargeSource':
    'The file is larger than %1 MB — choose a smaller image.',
  /** Потолок ИСХОДНОГО файла при системном выборе картинки (код из main). */
  'settings.wallpaperErrorSourceLimit': 'The file is larger than %1 MB — limit.',
  'settings.wallpaperErrorNotImage': 'The file could not be read as an image.',
  'settings.wallpaperErrorTooLargeResult':
    'After preparation the image is still larger than %1 MB — choose another one.',
  'settings.wallpaperErrorFileSize':
    'The server rejected the image: the file exceeds the 5 MB limit.',
  'settings.wallpaperErrorServer': 'The server rejected the image: check the format and file size.',
  'settings.wallpaperRestoreFailed': 'Could not restore the previous image.',
  /** Выбор хранится в профиле пользователя (требование 219d030c). */
  'settings.uiThemeHintAllDevices':
    'Stored in your user profile and applied to all your clients on this server.',
  /** Старый сервер не хранит выбор темы в профиле. */
  'settings.uiThemeLocalOnly':
    'The server does not store the interface theme in the profile: the choice applies to this client only.',
  /** Запись на сервер не удалась — применено локально, повтор при подключении. */
  'settings.uiThemeSyncDeferred':
    'Could not save the choice on the server. It is applied on this client; synchronization will retry on the next connection.',
  /** Сервер хранит неизвестную этой сборке тему: %1 — значение сервера. */
  'settings.uiThemeUnknown':
    'The server stores theme “%1”, which is not available in this client version. “Default” is applied; the server value is left unchanged.',
  'settings.theme.current': 'Default',
  'settings.theme.blueTopaz': 'Blue Topaz',
  'settings.theme.catppuccin': 'Catppuccin',
  'settings.theme.nordic': 'Nordic',
  'settings.theme.retronotes': 'Retro Notes',
  'settings.theme.wasp': 'Wasp',

  // -- «О программе» -------------------------------------------------------
  /** Заголовок раздела сторонних компонентов. */
  'about.thirdParty': 'Third-party components',
  /** Подпись ссылки на сайт библиотеки. */
  'about.website': 'Website',
  /** Пояснение, где лежит полный перечень с текстами лицензий. */
  'about.thirdPartyHint':
    'The full list with license texts is in the THIRD-PARTY-NOTICES.txt file.',
  /** Дисклеймер к названиям тем интерфейса (задача 3cac16cc). */
  'about.themesDisclaimer':
    'Theme names are used descriptively; ETN is not affiliated with or endorsed by the theme authors. All rights belong to their respective owners.',
  /** Пометка темы, собранной по палитре без связи с её авторами. */
  'about.themeUnofficial': 'unofficial theme',

  // -- Дерево списков (lib/ui/tree.ts) -------------------------------------
  /** Пустое состояние дерева, когда видимых строк нет. */
  'tree.empty': 'Nothing found',
  /** Подсказка пустого состояния дерева. */
  'tree.emptyHint': 'Change the filter query.',
  /** Подсказка каретки раскрытия/сворачивания ветви дерева. */
  'tree.toggle': 'Expand/collapse',

  // -- Объединённый каталог типов и свойств (screens/type-catalogue.ts) ----
  /** Заголовок объединённого диалога каталога (задача 979761cd). */
  'catalogue.title': 'Thought network types and properties',
  /** Подпись вкладки списка типов мыслей. */
  'catalogue.tab.thoughtTypes': 'Thought types',
  /** Подпись вкладки списка свойств мыслей. */
  'catalogue.tab.properties': 'Thought properties',
  /** Подпись вкладки списка типов связей. */
  'catalogue.tab.linkTypes': 'Link types',

  // -- Дерево типов мыслей (screens/type-manager.ts) -----------------------
  /** Заголовок диалога «Типы мыслей». */
  'thoughtTypes.title': 'Thought types',
  /** Заголовок древовидной колонки списка типов мыслей. */
  'thoughtTypes.col.name': 'Type',
  /** Заголовок колонки комментария типа. */
  'thoughtTypes.col.comment': 'Comment',
  /** Заголовок колонки количества мыслей типа. */
  'thoughtTypes.col.count': 'Count',
  /** Кнопка создания типа. */
  'thoughtTypes.add': 'Add',
  /** Подсказка кнопки создания типа. */
  'thoughtTypes.addHint': 'Create type',
  /** Свернуть всю иерархию типов. */
  'thoughtTypes.collapseAll': 'Collapse all',
  /** Развернуть всю иерархию типов. */
  'thoughtTypes.expandAll': 'Expand all',
  /** Пустое состояние списка типов мыслей. */
  'thoughtTypes.empty': 'No types yet',
  /** Подсказка пустого состояния списка типов мыслей. */
  'thoughtTypes.emptyHint': 'Create the first type with the Add button.',
  /** Подсказка кнопки удаления типа. */
  'thoughtTypes.delete': 'Delete type',
  /** Вопрос подтверждения удаления типа (подстановка — имя типа). */
  'thoughtTypes.deleteConfirm':
    'Delete type “%1”? Thoughts of this type will remain and become untyped; property values of this type will be deleted.',
  /** Подтверждение удаления типа ВМЕСТЕ с поддеревом (ошибка d4802371):
   *  `%1` — имя типа, `%2` — число дочерних типов (всё поддерево). */
  'thoughtTypes.deleteConfirmWithChildren':
    'Delete type “%1” together with its child types (%2)? Thoughts of these types will remain and become untyped; property values will be deleted.',
  /** Отказ удаления, когда тип (или потомок поддерева) занят ролью сети
   *  (ошибка d4802371): `%1` — человекочитаемое имя роли. */
  'thoughtTypes.deleteRoleBlocked':
    'The type is used by the network in the “%1” role; remove the role in the network settings first.',

  // -- Редактор типа мысли (screens/type-manager.ts) -----------------------
  /** Первая вкладка редактора типа: имя/родитель вынесены в шапку, здесь —
   *  описание, шаблон комментария и метаданные. */
  'typeEditor.tab.basic': 'General',
  /** Вкладка со свойствами типа (собственными и унаследованными). */
  'typeEditor.tab.properties': 'Properties',
  /** Вкладка отборов типа. */
  'typeEditor.tab.views': 'Views',
  /** Сворачиваемая группа шаблона постоянного комментария. */
  'typeEditor.group.template': 'Template',
  /** Сворачиваемая группа метаданных типа. */
  'typeEditor.group.metadata': 'Metadata',
  /** Сворачиваемая группа свойств, унаследованных от родительских типов. */
  'typeEditor.group.inherited': 'Properties inherited from parent types',
  /** Сворачиваемая группа свойств, принадлежащих самому типу. */
  'typeEditor.group.own': 'Properties owned by this type',
  /** Кнопка подключения свойства к типу. */
  'typeEditor.addProperty': 'Add property…',
  /** Подсказка кнопки подключения свойства. */
  'typeEditor.addPropertyHint':
    'Attach a property from the network property registry (a new one is created with the Create property button in the picker dialog)',

  // -- Дерево типов связей (screens/property-manager.ts) -------------------
  /** Заголовок диалога «Типы связей». */
  'linkTypes.title': 'Link types',
  /** Заголовок древовидной колонки списка типов связей. */
  'linkTypes.col.name': 'Name (from source to target / reverse)',
  /** Заголовок колонки подключения типа связи к типам. */
  'linkTypes.col.connected': 'Attached to types',
  /** Пустое состояние списка типов связей. */
  'linkTypes.empty': 'No link types yet',
  /** Подсказка пустого состояния списка типов связей. */
  'linkTypes.emptyHint': 'Create the first link type with the Add button.',
  /** Кнопка добавления (создаёт свойство-связь с парой имён сторон). */
  'linkTypes.add': 'Add',
  /** Подсказка кнопки добавления. */
  'linkTypes.addHint': 'Create link property',
  /** Метка строки типа связи без зарегистрированного свойства. */
  'linkTypes.noProperty': 'no property',

  // -- Меню «Мыслесеть» (screens/workspace-menus.ts) -----------------------
  // Терминология (требование fc00129d): «мыслесеть» вместо «сеть» в пунктах
  // меню; счётчики — подстановкой из уже загруженных данных store.
  /** Участники мыслесети — диалог состава. */
  'netMenu.members': 'Thought network members',
  /** Выйти из мыслесети (не владелец). */
  'netMenu.leave': 'Leave thought network',
  /** Дерево типов мыслей с числом типов (подстановка — счётчик). */
  'netMenu.thoughtTypes': 'Thought types (%1)',
  /** Дерево типов связей с числом типов (подстановка — счётчик). */
  'netMenu.linkTypes': 'Link types (%1)',
  /** Общий список свойств мыслей с числом свойств (подстановка — счётчик). */
  'netMenu.properties': 'Thought properties (%1)',
  /** Корзина с числом помеченных сущностей (подстановка — счётчик). */
  'netMenu.trash': 'Basket (%1)',
  /** Раздел «Мыслесеть» объединённого диалога настроек. */
  'netMenu.settings': 'Thought network settings',
  /** Статистика мыслесети — сводка по открытой мыслесети. */
  'netMenu.statistics': 'Thought network statistics',
  /** Показать скрытый редактор мысли. */
  'netMenu.showEditor': 'Show thought editor',
  /** Скрыть показанный редактор мысли. */
  'netMenu.hideEditor': 'Hide thought editor',
  /** Take a window screenshot (wave 26, task 9ad1ea8d). */
  'netMenu.screenshot': 'Take screenshot',

  // -- Пользовательское меню (screens/workspace-menus.ts) ------------------
  /** Админ-панель (только для админа). */
  'userMenu.admin': 'Administration',
  /** Вернуться к списку мыслесетей (команда уровня пользователя, a9cb53dd). */
  'userMenu.openNetwork': 'Open thought network (list)',
  /** Создать новую мыслесеть (команда уровня пользователя, a9cb53dd). */
  'userMenu.createNetwork': 'Create thought network',
  /** Объединённый диалог настроек на вкладке «Пользователь». */
  'userMenu.settings': 'Settings',
  /** Редактор сочетаний клавиш (ревизия 2026-11-28, п. 9). */
  'userMenu.shortcuts': 'Keyboard shortcuts',
  /** Информационный диалог «О программе» (восстановлен, ошибка 0e623d4c). */
  'userMenu.about': 'About',
  /** Отключиться от сервера. */
  'userMenu.disconnect': 'Disconnect',

  // -- Меню слоёв (screens/layers.ts) --------------------------------------
  /** Base layer label and the merge/diff target when the parent is unknown.
   *  Always the name itself: templates put it after the word “layer”
   *  (bug dd081c7d). */
  'layers.menu.base': 'Base',
  /** Создать новый слой изменений. */
  'layers.menu.create': 'Create new layer…',
  /** Свойства базового слоя. */
  'layers.menu.propsBase': 'Base properties…',
  /** Свойства текущего (не базового) слоя. */
  'layers.menu.propsLayer': 'Layer properties…',
  /** Дифф слоя (подстановка — имя целевого слоя). */
  'layers.menu.diff': 'Diff from layer “%1”…',
  /** Слияние слоя (подстановки — имя слоя, имя цели). */
  'layers.menu.merge': 'Merge layer “%1” into layer “%2”…',
  /** Удаление слоя (подстановка — имя слоя). */
  'layers.menu.delete': 'Delete layer “%1”…',

  // -- Меню строки и чипов хроники (screens/chronicle/chronicle.ts) --------
  /** Добавить новую запись хроники. */
  'chrono.menu.add': 'Add',
  /** Скопировать запись хроники. */
  'chrono.menu.copy': 'Copy',
  /** Открыть сущность чипа. */
  'chrono.menu.open': 'Open',
  /** Открыть запись на экране «Дневник» (вкладка редактора). */
  'chrono.menu.openInDiary': 'Open in diary',
  /** Отвязать чип от записи. */
  'chrono.menu.detach': 'Unlink',
  /** Привязать мысль к записи. */
  'chrono.menu.attach': 'Link to…',
  /** Заголовок колонки «действует с». */
  'chrono.col.from': 'From',
  /** Заголовок колонки «действует по». */
  'chrono.col.to': 'To',
  /** Заголовок колонки заголовка записи. */
  'chrono.col.title': 'Title',
  /** Заголовок колонки привязок (мысли и связи). */
  'chrono.col.targets': 'Thoughts/links',
  /** Заголовок колонки автора записи. */
  'chrono.col.author': 'Author',
  /** Заголовок колонки даты создания. */
  'chrono.col.created': 'Created',
  /** Заголовок колонки даты изменения. */
  'chrono.col.updated': 'Updated',
  /** Заголовок колонки краткого текста. */
  'chrono.col.snippet': 'Summary',
  /** Заголовок колонки периода записи (вкладка «Дневник» редактора). */
  'chrono.col.period': 'Period',
  /** Заголовок колонки редактора записи (последний изменивший). */
  'chrono.col.editor': 'Editor',
  /** Пустое состояние нижней области вкладки (ничего не выделено). */
  'chrono.emptyEditor': 'No diary entries. Click Add to create a new entry.',
  /** Пустое состояние таблицы хроники. */
  'chrono.empty': 'No chronological comments',
  /** Подсказка пустого состояния таблицы хроники. */
  'chrono.emptyHint': 'Add the first entry with the Add command.',
  /** ARIA-подпись таблицы хроники. */
  'chrono.aria': 'Chronological comments',
  /** Диапазон видимых записей хроники (подстановки — от, до, всего). */
  'chrono.pager.range': 'Entries %1–%2 of %3',

  // -- Экран «Дневник» (screens/chronicle/chronicle.ts, 0.10.1) -------------
  /** Кнопка «Добавить запись дневника» в sticky-панели. */
  'diary.addRecord': 'Add diary entry',
  /** Пустое состояние ленты дневника. */
  'diary.feedEmpty': 'No diary entries. Add the first one.',
  /** Индикатор остатка ленты (подстановки — показано, всего). */
  'diary.moreLeft': '%1 of %2 shown — scroll to load more.',
  /** Плейсхолдер заголовка записи. */
  'diary.titlePlaceholder': 'Title',
  /** Пустая запись: приглашение войти в правку двойным кликом (0.10.1, приёмка №2). */
  'diary.emptyRecordHint': 'The entry text is empty — double-click to add.',
  /** Заголовок записи без названия и без текста (0.10.2, задача 41ed99ab). */
  'diary.emptyTitle': 'Empty entry',
  /** Подсказка заголовка записи: вход в правку двойным кликом (0.10.2). */
  'diary.titleEditHint': 'Double-click to edit the title',
  /** Кнопки сворачивания групп дат ленты и записей («Развернуть все»/«Свернуть все»). */
  'diary.expandAll': 'Expand all',
  'diary.collapseAll': 'Collapse all',
  /** Команды контекстного меню группы дня: свернуть/развернуть записи дня (0.10.2). */
  'diary.collapseDayRecords': 'Collapse day entries',
  'diary.dayLinksOwner': 'Open source',
  'diary.expandDayRecords': 'Expand day entries',
  /** Не удалось загрузить запись (подстановка — причина). */
  'diary.loadFailed': 'Failed to load the entry: %1',
  /** Не удалось сохранить запись (подстановка — причина). */
  'diary.saveFailed': 'Failed to save: %1',
  /** Не удалось создать запись (подстановка — причина). */
  'diary.createFailed': 'Failed to create the entry: %1',
  /** Не удалось загрузить маркеры календаря месяца (подстановка — причина). */
  'diary.markersFailed': 'Failed to load calendar markers: %1',
  /** Заголовок подтверждения удаления записи. */
  'diary.deleteTitle': 'Delete entry',
  /** Вопрос подтверждения удаления записи. */
  'diary.deleteQuestion': 'Delete the diary entry?',
  /** Не удалось удалить запись (подстановка — причина). */
  'diary.deleteFailed': 'Failed to delete: %1',
  /** Не удалось дублировать запись (подстановка — причина). */
  'diary.duplicateFailed': 'Failed to duplicate the entry: %1',
  /** Заголовок подтверждения снятия последней привязки. */
  'diary.detachTitle': 'Unlink',
  /** Вопрос подтверждения снятия последней привязки. */
  'diary.detachQuestion': 'The entry will remain in the diary without links to thoughts.',
  /** Не удалось снять привязку (подстановка — причина). */
  'diary.detachFailed': 'Failed to unlink: %1',
  /** Не удалось привязать мысль (подстановка — причина). */
  'diary.attachFailed': 'Failed to link the thought: %1',
  /** Мысль уже привязана к записи. */
  'diary.alreadyAttached': 'The thought is already linked to this entry.',
  // -- Строка поиска дневниковых записей (lib/record-search.ts, 0.10.1) ------
  /** Плейсхолдер строки поиска записей. */
  'recordSearch.placeholder': 'Search entries: report* -draft*',
  /** Доступное имя строки поиска записей. */
  'recordSearch.aria': 'Search diary entries',
  /** Кнопка настроек строки поиска записей. */
  'recordSearch.settings': 'Search settings',
  /** Опция настроек: показывать записи, привязанные к неактуальным мыслям. */
  'recordSearch.includeInactive': 'include inactive thoughts',
  /** Опция настроек: показывать записи, привязанные к мыслям из корзины. */
  'recordSearch.includeTrashed': 'include basket',
  /** Подсказка при коротком запросе (подстановка — минимум символов). */
  'recordSearch.tooShort': 'Enter a query (at least %1 characters).',
  /** Ошибка поиска записей (подстановка — причина). */
  'recordSearch.failed': 'Entry search failed',
  /** Пустой результат поиска записей. */
  'recordSearch.empty': 'Nothing found.',
  /** Заголовок списка найденных записей. */
  'recordSearch.results': 'Matching entries',
  /** Запись без заголовка в результатах. */
  'recordSearch.untitled': 'Entry',
  /** Client render cap of record rows (0.15.4, задача 33ed043c): «N of M shown». */
  'records.more': '%1 of %2 shown',

  // -- «Tasks and reminders» panel above the diary feed (0.16.1, 64f7976a) --
  /** Panel title. */
  'tasks.panelTitle': 'Tasks and reminders',
  /** Undo the last bulk command. */
  'tasks.undo': 'Undo',
  'tasks.panelHeightHint': 'Panel height',
  'tasks.panelHeightAria': 'Resize the tasks and reminders panel',
  /** The only panel button: re-read all lists from entries. */
  'tasks.refresh': 'Refresh',
  /** Title of the period tasks group. */
  'tasks.groupTitle': 'Tasks',
  /** Completed rows section of the editor tasks panel. */
  'tasks.doneGroup': 'Completed tasks',
  /** Bulk commands of the editor panel: open rows of this thought. */
  'tasks.cancelAllThought': 'Cancel all open of this thought',
  'tasks.moveAllThought': 'Move all open of this thought to…',
  /** Title of the period reminders group. */
  'tasks.remindersGroupTitle': 'Reminders of the period',
  /**
   * Task group counters (open, done). Brackets are part of the string: the group
   * header reads as “Tasks (n open · n done)” (spec E, review note).
   */
  'tasks.counters': '(%1 open · %2 done)',
  /** Show completed tasks toggle. */
  'tasks.showDone': 'Show completed',
  /** Bulk commands for the whole period. */
  'tasks.cancelAllPeriod': 'Cancel all open in the period',
  'tasks.moveAllPeriod': 'Move all open in the period to…',
  'tasks.undateAllPeriod': 'Make all in the period undated',
  /** Bulk commands for cross-period sections. */
  'tasks.cancelAllOverdue': 'Cancel all overdue',
  'tasks.cancelAllUndated': 'Cancel all without a due date',
  /** Bulk commands for one group. */
  'tasks.cancelAllGroup': 'Cancel all open in this group',
  'tasks.moveAllGroup': 'Move all open in this group to…',
  'tasks.undateAllGroup': 'Make open in this group undated',
  /** Bulk command of the thought editor panel. */
  'tasks.undateAllThought': 'Make all open of this thought undated',
  /** Date shift options. */
  'tasks.shiftToday': 'today',
  'tasks.shiftDay': 'the next day',
  'tasks.shiftWeek': 'in a week',
  'tasks.shiftMonth': 'in a month',
  'tasks.moveDate': 'on a date…',
  /** Task row commands. */
  'tasks.openSource': 'Open source',
  'tasks.moveRow': 'Move to…',
  'tasks.undateRow': 'Make undated',
  'tasks.cancelRow': 'Cancel task',
  /** Reminder occurrence commands. */
  'tasks.openSubject': 'Open subject',
  'tasks.moreSubjects': 'More related thoughts: %1',
  'tasks.subjectUnavailable': '(unavailable)',
  'tasks.dismissReminder': 'Dismiss',
  'tasks.snoozeReminder': 'Snooze…',
  'tasks.snoozeToday': 'today',
  'tasks.snoozeDateTime': 'date and time…',
  'tasks.snoozeDateTimeTitle': 'Snooze reminder',
  'tasks.createTask': 'Create a task for today',
  'tasks.createdForToday': 'Task created for %1',
  /** Menu button tooltips. */
  'tasks.rowCommands': 'Row commands',
  'tasks.groupCommands': 'Group commands',
  'tasks.rowChildren': 'Nested lines',
  'tasks.editLineAria': 'Edit task line (raw markdown)',
  /** Accessible name of the block-edit field (task + its nested lines). */
  'tasks.editBlockAria': 'Edit task block with nested lines (raw markdown)',
  'tasks.pickDateTitle': 'Move to date',
  /** Task section titles. */
  'tasks.sectionMain': 'In this period',
  'tasks.sectionOverdue': 'Overdue',
  'tasks.sectionUndated': 'No due date',
  /** "Urgent" section — flat list of dated rows (item 6). */
  'tasks.sectionUrgent': 'Urgent',
  /** Reminder section titles. */
  'tasks.remindersOverdue': 'Overdue',
  'tasks.remindersToday': 'Today',
  'tasks.remindersPeriod': 'Period',
  /** Groups without subject and without date. */
  'tasks.groupNoThought': 'No thought',
  'tasks.groupNoDate': 'No date',
  /** Week range (start and end). */
  'tasks.weekRange': 'week %1 — %2',
  /** Snoozed occurrence badge. */
  'tasks.badgeSnoozed': 'snoozed',
  /** Reminder repeat labels. */
  'tasks.repeatOnce': 'once',
  'tasks.repeatWeekdays': 'on weekdays',
  'tasks.repeatEveryDays': 'every %1 days',
  'tasks.repeatWeekdayOfMonth': 'by weekday of the month',
  'tasks.repeatDayOfMonth': 'day %1 every %2 months',
  'tasks.repeatYearly': 'yearly on %1.%2',
  'tasks.repeatLastDayOfMonth': 'last day of the month every %2 months',

  // -- Reminder labels: flag, cloud tooltip and editor (173f1540) -------------
  'reminder.once': 'once',
  'reminder.onceAt': 'once on %1',
  'reminder.weekdays': 'on %1',
  'reminder.everyDay': 'every day',
  'reminder.everyNDays': 'every %1 days',
  'reminder.weekdayOfMonth': '%1 — occurrence %2 of the month',
  'reminder.weekdayOfMonthLast': '%1 — last occurrence of the month',
  'reminder.dayOfMonth': 'every %1st',
  'reminder.dayOfMonthEvery': 'day %1 every %2 months',
  'reminder.yearly': 'yearly on %1',
  'reminder.yearlyEvery': 'yearly on %1 every %2 years',
  'reminder.weekdaysEvery': 'every %1 weeks: %2',
  'reminder.weekdayOfMonthEvery': '%1 — occurrence %2 every %3 months',
  'reminder.weekdayOfMonthLastEvery': '%1 — last occurrence every %2 months',
  'reminder.skipWeekendsSuffix': ' (weekdays only)',
  'reminder.lastDayOfMonth': 'last day of the month',
  'reminder.lastDayOfMonthEvery': 'last day of the month every %1 months',
  'reminder.nextAt': 'next: %1',
  'reminder.createTitle': 'New reminder',
  'reminder.editTitle': 'Reminder schedule',
  'reminder.command': 'Remind',
  'reminder.cmdNotRemind': "don't remind",
  'reminder.cmdOnce': 'once',
  'reminder.cmdEveryDays': 'every day',
  'reminder.cmdWeekdays': 'every week',
  'reminder.cmdDayOfMonth': 'every month on the day',
  'reminder.cmdWeekdayOfMonth': 'every month on the weekday',
  'reminder.cmdYearly': 'every year on the date',
  'reminder.anchorDate': 'Date',
  'reminder.anchorTime': 'Time',
  'reminder.startFrom': 'Starting from',
  'reminder.everyDays': 'Every N days, N',
  'reminder.everyWeeks': 'Every N weeks, N',
  'reminder.dayField': 'Day of the month',
  'reminder.dayLast': 'last day of the month',
  'reminder.everyMonthsField': 'Every N months, N',
  'reminder.everyYears': 'Every N years, N',
  'reminder.skipWeekends': 'Skip weekends',
  'reminder.weekdayField': 'Weekday',
  'reminder.nthField': 'Occurrence in the month',
  'reminder.nthLast': 'last',
  'reminder.monthField': 'Month',
  'reminder.dayNumberField': 'Day',
  'reminder.preview': 'Next %1 reminders',
  'reminder.previewEmpty': 'No occurrences yet',
  'reminder.save': 'Save',
  'reminder.cancel': 'Cancel',
  'reminder.saveFailed': 'Could not save the reminder: %1',
  'reminder.flagTitle': 'Reminders',
  /** Flag with no reminders — ghost command to create the first one. */
  'reminder.addFlag': 'Remind me…',
  'reminder.create': 'Create reminder…',
  'reminder.editSchedule': 'Change schedule…',
  'reminder.dismissOccurrence': 'Dismiss this occurrence',
  'reminder.snoozeOccurrence': 'Snooze…',
  'reminder.remove': 'Delete reminder',
  'reminder.actionFailed': 'Reminder action failed: %1',
  'reminder.todayBadge': 'Reminders today and overdue: %1',
  'reminder.groupDismiss': 'Dismiss all reminders of this group',
  'reminder.groupDismissQuestion': 'Dismiss all occurrences of the reminders in group "%1"?',
  'reminder.groupDismissDone': 'Occurrences dismissed: %1',
  'reminder.skipOverdue': 'Skip all overdue…',
  'reminder.skipOverdueQuestion': 'Skip all overdue reminder occurrences? Overdue occurrences: %1.',
  'reminder.skipOverdueDone': 'Occurrences skipped: %1',
  /** Bulk command confirmation. */
  'tasks.bulkTitle': 'Bulk command',
  'tasks.bulkCancelQuestion': 'Cancel tasks in lines: %1? The lines become plain text.',
  'tasks.bulkMoveQuestion': 'Move the dates of lines: %1?',
  'tasks.bulkUndateQuestion': 'Remove all dates from lines: %1? The tasks become undated.',
  'tasks.bulkEmpty': 'The group has no open tasks.',
  'tasks.bulkPartial': 'Some lines were not changed: %1.',
  'tasks.bulkFailed': 'Bulk command failed: %1',
  'tasks.undoFailed': 'Could not undo the command: %1',
  /** Status line: the picked date matched the anchor — nothing to move. */
  'tasks.moveNotNeeded': 'Nothing to move',
  /** Task row operation errors. */
  'tasks.errorLineNotFound': 'Line not found in the source entry.',
  'tasks.errorNotATask': 'The line is no longer a task.',
  'tasks.errorCommentNotFound': 'Source entry not found.',
  'tasks.errorUndated': 'The line has no dates to move.',
  'tasks.errorChronicleUndate':
    'A task from a record takes the period of the record — its dates cannot be removed.',
  'tasks.errorGeneric': 'The row operation failed.',
  'tasks.errorToggle': 'Could not toggle the task: %1',
  'tasks.errorEdit': 'Could not save the line: %1',
  'tasks.errorRowCommand': 'Row command failed: %1',
  'tasks.errorOpenSource': 'Could not open the source: %1',
  'tasks.reminderActionFailed': 'Reminder action failed: %1',

  // -- Общее выделение -----------------------------------------------------
  /** Добавить мысль к выделению (меню чипов хроники). */
  'selection.add': 'Add to selection',
  /** Убрать мысль из выделенного. */
  'selection.remove': 'Remove from selection',
  /** Строка панели выделенных для подтверждённо отсутствующей мысли (b213cf60). */
  'selection.unavailable': 'unavailable',

  // -- Диалоги панели выделения (0.14.1, задача 6ebcd8d6) ------------------
  /** Пикер «без типа» (тип связи/мысли). */
  'selection.picker.noType': 'No type',
  /** Заголовок диалога выбора типа мысли. */
  'selection.thoughtType.title': 'Change thought type',
  /** Общий заголовок пикера строки (кнопка «Выбрать»). */
  'selection.picker.select': 'Select',
  /** Заголовок диалога массового изменения значений свойств. */
  'selection.properties.title': 'Property values of selected thoughts',
  /** Строка загрузки данных диалога. */
  'selection.properties.loading': 'Loading…',
  /** Кнопка «+ свойство» — добавить строку из справочника сети. */
  'selection.properties.add': '+ property',
  /** Подсказка кнопки «+ свойство». */
  'selection.properties.addHint': 'Add a property from the network property registry',
  /** Заголовок пикера свойства. */
  'selection.properties.addTitle': 'Add property',
  /** Пустая таблица: у выделенных нет значений свойств. */
  'selection.properties.empty': 'Selected thoughts have no property values — add one (+)',
  /** Усечение выделения до предела обработки (обработаны первые %1 из %2). */
  'selection.properties.truncated': 'The first %1 of %2 selected thoughts were processed',
  /** Колонка имени свойства. */
  'selection.properties.columnProperty': 'Property',
  /** Колонка значения свойства. */
  'selection.properties.columnValue': 'Value',
  /** Счётчик присутствия свойства у выделенных (K из N). */
  'selection.properties.present': 'present in %1 of %2',
  /** Подпись поля, когда наличные значения различаются. */
  'selection.properties.different': 'different values',
  /** Подпись строки без галочки: введённое не применится. */
  'selection.properties.notApplied': 'will not be applied',
  /** Пометка отмеченной пустой строки: значение будет очищено у K мыслей. */
  'selection.properties.willClear': 'will be cleared in %1',
  /** Заголовок подтверждения очистки. */
  'selection.properties.clearTitle': 'Clear values',
  /** Вопрос подтверждения очистки (K мыслей). */
  'selection.properties.clearMessage': 'Clear values in %1 thoughts?',
  /** Кнопка подтверждения очистки. */
  'selection.properties.clearConfirm': 'Clear',
  /** Итог применения: применено операций. */
  'selection.properties.applied': 'Operations applied: %1',
  /** Итог применения: не удалось. */
  'selection.properties.failed': 'failed: %1',
  /** Заголовок списка причин отказа. */
  'selection.properties.applyFailed': 'Failed to change property values',
  /** Одна причина отказа: мысль, свойство «…», причина. */
  'selection.properties.failureLine': '%1, property “%2”: %3',
  /** Хвост списка причин (ещё N строк). */
  'selection.properties.failureMore': '…and %1 more',
  /** Заголовок подтверждения закрытия формы с неприменёнными правками. */
  'selection.properties.dirtyTitle': 'Unapplied changes',
  /** Вопрос подтверждения закрытия: семантика диалога — «применить», не «сохранить». */
  'selection.properties.dirtyMessage': 'Apply changes?',
  /** Кнопка «Не применять»: закрыть форму, отбросив правки. */
  'selection.properties.dirtyDiscard': "Don't apply",
  /** Пустой план: выделенные мысли не прочитаны — применять не к кому. */
  'selection.properties.nothingToApplyNoThoughts':
    'Nothing to apply: selected thoughts were not read. Close and reopen the dialog.',
  /** Пустой план: ни одна строка не отмечена. */
  'selection.properties.nothingToApplyNoRows':
    'Nothing to apply: no row is checked. Check the property you need.',
  /** Пустой план: отмеченные строки пусты, очищать нечего (молчаливый no-op). */
  'selection.properties.nothingToApplyEmpty':
    'Nothing to apply: checked rows have no values and there is nothing to clear. Enter a value or uncheck the row.',
  /** Отмеченные строки без значения, когда очищать нечего: их не применили. */
  'selection.properties.skippedCount': 'rows skipped: %1',
  /** Заголовок списка отмеченных строк без значения. */
  'selection.properties.skippedTitle': 'Rows without a value',
  /** Строка отчёта: свойство без значения и без данных для очистки. */
  'selection.properties.skippedLine': '“%1”: value is not set and there is nothing to clear',

  // -- Меню команд отбора (screens/structures/commands.ts) -----------------
  'structures.cmd.addSelected': 'Add to selection',
  'structures.cmd.removeSelected': 'Remove from selection',
  'structures.cmd.setActive': 'Make active',
  'structures.cmd.setInactive': 'Make inactive',
  'structures.cmd.changeType': 'Change thought type…',
  'structures.cmd.linkParents': 'Add parent thoughts…',
  'structures.cmd.onlyParents': 'Make only parents…',
  'structures.cmd.unlinkParents': 'Unlink from parents…',
  'structures.cmd.linkChildren': 'Add child thoughts…',
  'structures.cmd.unlinkChildren': 'Unlink from children…',

  // -- Меню вложений (editor/attachments.ts) ------------------------------
  /** Открыть вложение программой по умолчанию. */
  'attachments.menu.openDefault': 'Open in default app',
  /** Назначить вложение иконкой мысли. */
  'attachments.menu.assignIcon': 'Set as thought icon',
  /** Переименовать вложение (общий заголовок, доступно всем владельцам). */
  'attachments.menu.rename': 'Rename…',
  /** Перенести вложение в другую мысль. */
  'attachments.menu.move': 'Move to thought…',
  /** Скопировать вложение в другие мысли. */
  'attachments.menu.copy': 'Copy to thoughts…',
  /** Снять своё владение вложением (не удаление самого вложения). */
  'attachments.menu.delete': 'Delete…',

  // -- Строка списка вложений: действия, владельцы, снятие (0.12.1) ---------
  /** Кнопка-иконка «Переименовать» в строке списка вложений. */
  'attachments.row.rename': 'Rename',
  /** Кнопка-иконка «Снять владение» в строке списка вложений. */
  'attachments.row.remove': 'Remove ownership',
  /** Ошибка переименования вложения. */
  'attachments.rename.failed': 'Failed to rename',
  /** Диалог снятия владения: заголовок. */
  'attachments.remove.title': 'Remove ownership',
  /** Диалог снятия владения: вопрос (подстановка — название вложения). */
  'attachments.remove.message': 'Remove attachment “%1” from this object?',
  /** Дополнение к диалогу, если у вложения есть другие владельцы. */
  'attachments.remove.shared': 'The attachment has other owners — it will remain with them.',
  /** Запрет снятия (409): вложение — своя иконка/обложка объекта. */
  'attachments.remove.iconBlocked':
    'The attachment is used as the icon (or cover) of this object. Change or clear the icon first, then retry the removal.',
  /** Ошибка снятия владения вложением. */
  'attachments.remove.failed': 'Failed to remove ownership',
  /** Ошибка добавления владельца вложению при выборе чужой картинки (0.12.1). */
  'attachments.owner.add.failed': 'Failed to add the attachment owner',
  /** Запрет снятия (409) в диалоге обложки: вложение — своя обложка. */
  'publication.cover.removeOwnerBlocked':
    'The attachment is the cover of this publication. Change or clear the cover first, then retry the removal.',
  /** Бейдж общего вложения: единственный владелец. */
  'attachments.owners.one': '1 owner',
  /** Бейдж общего вложения: 2–4 владельца. */
  'attachments.owners.few': '%1 owners',
  /** Бейдж общего вложения: 5 и более владельцев. */
  'attachments.owners.many': '%1 owners',
  /** Подсказка бейджа владельцев. */
  'attachments.owners.tooltip': 'The attachment belongs to several objects',
  /** Подсказка просмотрщика вложения, когда ничего не выбрано. */
  'attachments.viewer.hint': 'Select an attachment to preview.',
  /** Ошибка добавления владельца при переносе вложения в другую мысль. */
  'attachments.move.failed': 'Failed to move',
  /** Перенос: добавлено новому владельцу, но снять прежнее владение не удалось. */
  'attachments.move.removeFailed':
    'The attachment was added to the new thought, but the previous ownership could not be removed',
  /** Перенос: 409 — вложение является иконкой (обложкой) текущего объекта. */
  'attachments.move.iconBlocked':
    'The attachment is the icon (or cover) of this object. It was added to the new thought but not removed from the current object. Change or clear the icon first, then retry the move.',
  /** Ошибка копирования вложения в другие мысли. */
  'attachments.copy.failed': 'Failed to copy',
  /** Итог копирования: ровно одна мысль. */
  'attachments.copy.one': 'Copied to 1 thought',
  /** Итог копирования: 2–4 мысли. */
  'attachments.copy.few': 'Copied to %1 thoughts',
  /** Итог копирования: 5 и более мыслей. */
  'attachments.copy.many': 'Copied to %1 thoughts',
  /** Итог копирования: сколько мыслей уже владели вложением. */
  'attachments.copy.skipped': 'already in %1',

  // -- Общий компонент выбора вложения (editor/attachment-picker.ts) --------
  /** Поле поиска вложений. */
  'attachments.picker.search': 'Search attachments',
  /** Кнопка загрузки вложения из файла. */
  'attachments.picker.upload': 'Upload from file',
  /** Подсказка пустого предпросмотра. */
  'attachments.picker.preview': 'Preview',
  /** Пустой список вложений-картинок. */
  'attachments.picker.empty': 'No image attachments found.',
  /** Кнопка догрузки следующей страницы списка. */
  'attachments.picker.more': 'Show more',
  /** Ошибка чтения файла-вложения при превращении в иконку. */
  'attachments.picker.readError': 'Failed to read the attachment file.',

  // -- Строки списочных экранов этапа 2 (остатки) --------------------------
  /** Кнопка обслуживания журнала: свёртка до даты. */
  'activity.toolbar.rollup': 'Roll up to date…',
  /** Кнопка обслуживания журнала: обрезка до даты. */
  'activity.toolbar.truncate': 'Truncate to date…',
  /** Пустое состояние постраничной навигации ленты. */
  'activity.pager.empty': 'No events',
  /** Диапазон видимых записей ленты (подстановки — от, до, всего). */
  'activity.pager.range': 'Entries %1–%2 of %3',
  /** Подпись тулбара массового переключения в диалоге группового удаления. */
  'trash.group.toggle': 'Switch:',
  /** Массовый переключатель: все строки в корзину. */
  'trash.group.allToTrash': 'all to basket',
  /** Массовый переключатель: удалять возможное, остальное в корзину. */
  'trash.group.deletePossible': 'delete where possible',
  /** Подпись radio-приёмки строки: поместить в корзину. */
  'trash.group.toTrash': 'To basket',
  /** Подпись radio-приёмки заблокированной строки: удалить нельзя. */
  'trash.group.purgeBlocked': 'Delete (unavailable)',
  /** Кнопка строки корзины: вернуть из корзины. */
  'trash.action.restore': 'Restore from basket',
  /** Вкладка админ-панели: участники (пользователи). */
  'admin.tab.users': 'Users',
  /** Вкладка админ-панели: сети. */
  'admin.tab.networks': 'Networks',
  /** Вкладка админ-панели: журнал аудита. */
  'admin.tab.audit': 'Audit',
  'admin.tab.server': 'Server',
  'admin.serverLanguage': 'Default server language',
  'admin.serverLanguageHint':
    'Lowest level of the interface language inheritance: used by networks and users without their own language. Does not affect API, MCP or CLI response language.',
  'admin.serverLanguageUnsupported': 'The server does not support language settings.',
  'admin.serverLanguageSaved': 'Server language saved.',

  // -- Диалог «Статистика мыслесети» (screens/network-stats.ts) -------------
  /** Заголовок диалога и пункта меню «Мыслесеть». */
  'stats.title': 'Thought network statistics',
  /** ARIA-подпись таблицы статистики. */
  'stats.table.aria': 'Thought network metrics',
  /** Колонка «Показатель». */
  'stats.col.indicator': 'Metric',
  /** Колонка «Количество всего». */
  'stats.col.total': 'Total count',
  /** Колонка «Актуальных». */
  'stats.col.active': 'Active',
  /** Колонка «Не актуальных». */
  'stats.col.inactive': 'Inactive',
  /** Колонка «В корзине». */
  'stats.col.trashed': 'In basket',
  /** Строка «Типы мыслей». */
  'stats.row.thoughtTypes': 'Thought types',
  /** Строка «Типы связей». */
  'stats.row.linkTypes': 'Link types',
  /** Строка «Свойства мыслей». */
  'stats.row.properties': 'Thought properties',
  /** Строка «Мысли». */
  'stats.row.thoughts': 'Thoughts',
  /** Строка «Связи». */
  'stats.row.links': 'Links',
  /** Строка «Публикации». */
  'stats.row.publications': 'Publications',
  /** Строка «Дневниковые записи» (0.17.3, задача ab38af1f). */
  'stats.row.diaryEntries': 'Diary entries',
  /** Строка «Задачи» (0.16.1). */
  'stats.row.tasks': 'Tasks',
  /** Строка «Напоминания» (0.16.1). */
  'stats.row.reminders': 'Reminders',
  /** Строка «Полки». */
  'stats.row.shelves': 'Shelves',
  /** Строка «Слои». */
  'stats.row.layers': 'Layers',
  /** Итог по вложениям (подстановки — всего, файлов, размер). */
  'stats.attachments': 'Attachments: %1, files %2, total size %3',

  // -- Публикации: библиотека (0.11.1, задача a3cfc018) ---------------------
  /** Заголовок экрана и вида. */
  'publications.title': 'Publications',
  /** Плейсхолдер поиска по библиотеке. */
  'publications.search': 'Search by title…',
  /** Кнопка создания публикации. */
  'publications.new': 'Publication',
  /** Кнопка создания полки. */
  'publications.newShelf': 'Shelf',
  /** Подсказка кнопки создания полки (задача 55ee3c85). */
  'publications.newShelfHint': 'Create a new shelf',
  /** Подсказка кнопки создания публикации (задача 55ee3c85). */
  'publications.newHint': 'Create a publication with the wizard',
  /** Заголовок диалога создания полки (ошибка 87ad669a). */
  'publications.shelf.create': 'New shelf',
  /** Подпись поля имени новой полки. */
  'publications.shelf.name': 'Shelf name',
  /** Пустое состояние полки без публикаций (ошибка 87ad669a). */
  'publications.shelf.empty': 'No publications on the shelf yet',
  /** Сегмент вида «полки». */
  'publications.view.shelves': 'Shelves',
  /** Сегмент вида «список». */
  'publications.view.list': 'List',
  /** Подпись кнопки сортировки. */
  'publications.sort': 'Sort',
  /** Подсказка сортировки: что именно сортируется (задача 55ee3c85). */
  'publications.sort.hint':
    'Sort publications within shelves; the order of shelves themselves is custom',
  'publications.sort.manual': 'Manual',
  'publications.sort.title': 'By title',
  'publications.sort.date': 'By assembly date',
  'publications.sort.author': 'By author',
  /** Кнопка панели фильтров. */
  'publications.filters': 'Filters',
  'publications.active.true': 'Active',
  'publications.active.false': 'Inactive',
  'publications.active.any': 'All',
  /** Пункт «показать все полки». */
  'publications.shelf.all': 'All shelves',
  /** Полка публикаций, не входящих в полки (вид «список»/«полки»). */
  'publications.shelf.none': 'No shelf',
  /** Пустое состояние библиотеки. */
  'publications.empty': 'No publications yet',
  'publications.emptyHint': 'Create the first publication with the wizard.',
  /** Пустое состояние поиска/фильтра. */
  'publications.emptySearch': 'Nothing found',
  /** Ошибка загрузки списка. */
  'publications.error': 'Failed to load publications',
  /** Бейдж «+N новых» (подстановка — число). */
  'publications.newBadge': '+%1 new',
  /** Пагинация списка. */
  'publications.prev': 'Back',
  'publications.next': 'Next',
  'publications.page': '%1–%2 of %3',
  /** Контекстное меню публикации. */
  'publications.menu.export': 'Export',
  'publications.menu.exportMdFile': 'Export to Markdown (file)',
  'publications.menu.exportMdArchive': 'Export to Markdown (archive)',
  'publications.menu.exportHtml': 'Export to HTML',
  'publications.menu.exportPdf': 'Export to PDF',
  // Тост-уведомления экспорта (задача 77cce0ba, п.4): успех с путём и сбой с
  // причиной — по образцу прочих тостов клиента.
  'publications.export.saved': 'Publication saved: %1',
  'publications.export.saveFailed': 'Failed to save the file: %1',
  'publications.export.failed': 'Export failed.',
  'publications.export.failedReason': 'Export failed: %1',
  /** Пункты контекстного меню публикации (задачи 00160da1, b51dbca4):
   *  открыть карточку, удалить, читать, экспортировать. */
  'publications.menu.open': 'Open',
  'publications.menu.read': 'Read',
  'publications.menu.delete': 'Delete',
  /** Контекстное меню полки и inline-переименование. */
  'publications.shelf.rename': 'Rename shelf',
  /** Команда меню полки: создать публикацию с предвыбранной полкой (задача 55ee3c85). */
  'publications.menu.addPublication': 'Add publication',
  /** Диалог удаления публикации/полки (задача 00160da1). */
  'publications.delete.publicationTitle': 'Deleting publication “%1”',
  'publications.delete.shelfTitle': 'Deleting shelf “%1”',
  'publications.delete.reasonProperties':
    'Cannot delete permanently — the publication is used in properties (%1).',
  'publications.delete.reasonBase':
    'Cannot delete permanently — the publication exists in Base: in a layer it can only be moved to the basket.',
  'publications.delete.reasonLayers':
    'Cannot delete permanently — the publication is changed in layers: %1.',
  'publications.delete.reasonShelfBase':
    'Cannot delete permanently — the shelf exists in Base: in a layer it can only be moved to the basket.',
  /** Мастер создания публикации. */
  'publications.wizard.title': 'New publication',
  'publications.wizard.meta': 'Title',
  'publications.wizard.recipe': 'Header selection',
  'publications.wizard.texts': 'Text properties',
  'publications.wizard.create': 'Create',
  'publications.wizard.fTitle': 'Title',
  'publications.wizard.fSubtitle': 'Subtitle',
  'publications.wizard.fAuthor': 'Author',
  'publications.wizard.fShelf': 'Shelf',
  'publications.wizard.noShelf': 'No shelf',
  'publications.wizard.fTextsHint':
    'Comments of the thoughts in these properties form the section text. This step can be skipped.',
  'publications.wizard.titleRequired': 'Enter a publication title.',

  // -- Публикации: рабочая область открытой публикации (0.11.1, задача 4f03b9d5) --
  /** Кнопка возврата в библиотеку (шапка рабочей области). */
  'publications.ws.back': 'Back',
  'publications.ws.rebuild': 'Rebuild',
  /** Подсветка «Пересобрать»: живой текст устарел (замечание А2 приёмки b02ef1cf). */
  'publications.ws.rebuildStale': 'Live text is outdated — rebuild the document',
  'publications.ws.export': 'Export',
  /** Кликабельный заголовок публикации (задача b51dbca4). */
  'publications.ws.openCard': 'Open publication card',
  /** Кнопки тулбара «Свернуть все»/«Развернуть все» по разделам. */
  'publications.ws.collapseAll': 'Collapse all',
  'publications.ws.expandAll': 'Expand all',
  /** Каретка-экспандер раздела в теле документа. */
  'publications.ws.sectionCollapse': 'Collapse section',
  'publications.ws.sectionExpand': 'Expand section',
  /** Оглавление документа. */
  'publications.ws.toc': 'Table of contents',
  'publications.ws.tocCollapse': 'Collapse table of contents',
  'publications.ws.tocExpand': 'Expand table of contents',
  /** Подпись строки текста раздела в оглавлении (подстановка — номер текста). */
  'publications.ws.text': 'Text %1',
  /** Пометки раздела. */
  'publications.ws.repeat': 'Repeated occurrence',
  'publications.ws.cycle': 'Cycle break',
  /** Ручной порядок: ручка-аффорданс и подсказка про клавиатуру (d13fd645). */
  'publications.ws.dragHandle': 'Drag to reorder',
  'publications.ws.dragKeyboardHint': 'Drag with the mouse or move with Alt+↑/↓',
  /** Контекстное меню раздела/текста. */
  'publications.ws.openThought': 'Open thought',
  'publications.ws.exclude': 'Exclude',
  'publications.ws.restore': 'Restore',
  'publications.ws.createSection': 'Create subsection',
  'publications.ws.createText': 'Create text',
  /** Плашка новых кандидатов (подстановка — число). */
  'publications.ws.candidates': '+%1 new thoughts matching the view',
  'publications.ws.candidatesEmpty': 'No new candidates found',
  /** Действия над кандидатом: расставить в конец / скрыть (исключить). */
  'publications.ws.place': 'Place (at the end)',
  'publications.ws.hide': 'Hide',
  /** Блок «дополнительные материалы». */
  'publications.ws.extra': 'Additional materials',
  /** Пагинация разделов (подстановки — с, по, всего). */
  'publications.ws.prev': 'Previous',
  'publications.ws.next': 'Next',
  'publications.ws.page': 'Sections %1–%2 of %3',
  /** Состояния и предупреждения документа. */
  'publications.ws.loadError': 'Failed to load the document',
  'publications.ws.retry': 'Retry',
  'publications.ws.noTextSources': 'The publication has no text properties configured.',
  // Пустой отбор заголовков (задача 7cfaba7c, п.2): сервер отдаёт пустую сборку
  // с предупреждением — документ показывает это состояние, а не пустую страницу.
  'publications.ws.emptyRecipe':
    'The recipe has no conditions — add view conditions to the recipe.',
  'publications.ws.createMiss': 'The thought was created but did not match the publication view.',
  /** Ширина колонки текста документа — подсказка ползунка (ea1b5f14, п. 5). */
  'publications.ws.textWidth': 'Text width',
  /** Контекстное меню блока документа (ea1b5f14, п. 3). */
  'publications.block.menu': 'In publication',
  'publications.block.moveUp': 'Move up',
  'publications.block.moveDown': 'Move down',
  // Пункты меню общего переупорядочивания строк (0.14.1, задача 223f7d50).
  'rowReorder.moveUp': 'Move up',
  'rowReorder.moveDown': 'Move down',
  // Демо-стенд компоненты row-reorder (временный, только по хэшу).
  'rowReorderDemo.title': 'row-reorder — component prototype',
  'rowReorderDemo.hint':
    'Drag a row by its name, use Alt+↑/↓ or the name context menu. Esc cancels dragging.',
  'rowReorderDemo.statusInitial': 'Order: initial.',
  'rowReorderDemo.status': 'Order: %1.',
  'rowReorderDemo.foot':
    'Demo stand: the order is stored only on the page, the server is not called.',
  'rowReorderDemo.value': 'value %1',
  'rowReorderDemo.name.1': 'Alpha',
  'rowReorderDemo.name.2': 'Beta',
  'rowReorderDemo.name.3': 'Gamma',
  'rowReorderDemo.name.4': 'Delta',
  'rowReorderDemo.name.5': 'Epsilon',
  'rowReorderDemo.name.6': 'Zeta',
  'publications.block.moveToSection': 'Move to section…',
  // Раздельные команды добавления раздела (задача 7cfaba7c, п.4): родитель
  // подставляется по команде — родитель блока либо сам блок.
  'publications.block.addSectionSibling': 'Add section at this level…',
  'publications.block.addSectionChild': 'Add child section…',
  'publications.block.addText': 'Add section text…',
  'publications.block.exclude': 'Exclude from publication',
  'publications.block.include': 'Include',
  'publications.block.open': 'Open thought in editor',
  'publications.block.moveToSectionTitle': 'Move to section',
  'publications.block.moveToSectionEmpty': 'There are no other sections in the publication',
  'publications.block.moveFailed': 'Failed to determine the text property for the move.',
  'publications.block.moveCycle': 'A section cannot be moved into its own subsection.',

  // -- Публикации: карточка в панели редактора (0.11.1, задача a3cfc018) ----
  /** Заголовок панели редактора для цели publication. */
  'publication.card.title': 'Publication',
  'publication.tab.meta': 'Metadata',
  'publication.tab.summary': 'Summary',
  'publication.tab.recipe': 'Recipe',
  'publication.tab.attachments': 'Attachments',
  // Шапка редактора публикации (задача b02ef1cf): настройки, меню «Действия».
  'publication.settings': 'Settings',
  'publication.settings.title': 'Publication settings',
  'publication.settings.shelves': 'Shelves',
  'publication.settings.author': 'Author',
  'publication.actions': 'Actions',
  'publication.action.changeCover': 'Change cover',
  'publication.action.findOnShelf': 'Find on shelf',
  'publication.action.rebuild': 'Rebuild',
  'publication.action.copy': 'Copy',
  'publication.action.copyId': 'Copy ID',
  'publication.copy.linkDone': 'Publication link copied.',
  'publication.copy.idDone': 'Publication ID copied.',
  'publication.copy.failed': 'Failed to copy.',
  'publication.status.active': 'active',
  'publication.field.titlePlaceholder': 'Publication title',
  'publication.field.subtitlePlaceholder': 'Subtitle',
  // Рецепт публикации: крупные группы с подсказками (задача b02ef1cf).
  'publication.recipe.group.select': 'SECTION SELECTION',
  'publication.recipe.group.selectHint':
    'Specify parent thoughts — their subtrees provide publication sections; other conditions refine the composition.',
  'publication.recipe.group.texts': 'PROPERTIES WITH SECTION CONTENT',
  'publication.recipe.group.textsHint':
    'Specify which properties of the selected sections provide their texts.',
  'publication.recipe.group.extras': 'ADDITIONAL MATERIALS',
  'publication.recipe.group.extrasHint':
    'Specify properties whose values should be included in the publication as additional materials.',
  'publication.recipe.group.numbering': 'SECTION NUMBERING',
  // Иерархия разделов публикации (0.17.2, задача dea01588).
  'publication.recipe.group.hierarchy': 'SECTION HIERARCHY',
  'publication.recipe.group.hierarchyHint':
    'Choose which links build the section tree: structural parents, all links, or selected link types.',
  'publication.recipe.hierarchy.copyFromRecipe': 'Take hierarchy from recipe',
  'publication.recipe.hierarchy.copyFromRecipeHint':
    'Copy the “in hierarchy” condition from the title recipe into the section setting.',
  'publication.recipe.hierarchy.copyUnavailable':
    'The recipe has no “in hierarchy” condition that defines links.',
  'publication.recipe.hierarchy.emptyNotSaved':
    'The link-type set is empty — the setting was not saved. Pick a link type or “Untyped link”.',
  // Диалог обложки публикации (задача b02ef1cf).
  'publication.cover.title': 'Cover',
  'publication.cover.tab.attachments': 'Attachments',
  'publication.cover.tab.url': 'Link (URL)',
  'publication.cover.upload': 'Upload from file',
  'publication.cover.apply': 'Apply and close',
  'publication.cover.previewHint': 'Preview',
  'publication.cover.empty': 'No image attachments found.',
  'publication.cover.urlPlaceholder': 'Image URL',
  'publication.cover.ownerThought': 'thought',
  'publication.cover.ownerPublication': 'publication',
  'publication.cover.ownerLink': 'link',
  /** Крестик снятия владельца-публикации с вложения (замечание Б2 b02ef1cf). */
  'publication.cover.ownerRemove': 'Remove owner',
  /** Подтверждение удаления последнего владельца (замечание Б2 b02ef1cf). */
  'publication.cover.removeLastOwner.title': 'Deleting attachment',
  'publication.cover.removeLastOwner.body':
    'If the last owner of the attachment is removed, the attachment will be deleted. Delete?',
  /** Ошибка снятия владельца вложения. */
  'publication.cover.removeOwner': 'Remove owner',
  'publication.cover.setDone': 'The publication cover has been updated.',
  'publication.cover.cleared': 'The cover has been cleared.',
  'publication.attachments.makeCover': 'Make publication cover',
  'publication.field.title': 'Title',
  'publication.field.subtitle': 'Subtitle',
  'publication.field.author': 'Author',
  /** Placeholder автора: пустое авторство показывается создателем (c3e44cab). */
  'publication.field.authorPlaceholder': 'creator',
  /** Ошибка настройки рецепта: свойство и в текстах, и в доп. материалах. */
  'publication.recipe.overlap':
    'A property cannot be both a text source and an additional material.',
  /** Рецепт ждёт реестр свойств: чтение не удалось, повтор на восстановлении связи. */
  'publication.recipe.registryPending':
    'The network property registry has not been read — the recipe will appear once the connection recovers.',
  /** Действие публикации прервано: реестр свойств сети не прочитан. */
  'publications.registryUnreadable':
    'The network property registry has not been read — retry when the connection recovers.',
  /** Управление порядком публикации внутри полки (вкладка «Полки и статус»). */
  'publication.orderUp': 'Move up',
  'publication.orderDown': 'Move down',
  /** Рецепт заголовков: ключевые слова. */
  'publication.recipe.keywordsPlaceholder': 'Keywords…',
  'publication.recipe.keywordsTooltip':
    'Space-separated words, all required; * matches any characters; -word excludes. Example: report* -draft*',
  'publication.recipe.types': 'Thought types',
  'publication.recipe.typesPlaceholder': 'Type name…',
  'publication.recipe.parentsTooltip':
    'Limit the view to thoughts that are children of the specified ones',
  'publication.recipe.parentsTitle': 'Parent thoughts',
  'publication.recipe.pickThoughts': 'Select thoughts…',
  'publication.recipe.pickTypes': 'Select types…',
  'publication.field.summary': 'Summary',
  'publication.summary.placeholder':
    'Publication summary… (double-click to edit, Ctrl+Enter to save)',
  'publication.field.cover': 'Cover',
  'publication.field.assembly': 'Assembly date',
  'publication.field.numberingFrom': 'Number from level',
  'publication.field.numberingTo': 'to level',
  'publication.field.texts': 'Text properties',
  'publication.field.extras': 'Additional materials',
  'publication.shelves': 'Shelves',
  'publication.inactive': 'Inactive',
  'publication.toTrash': 'To basket',
  'publication.restore': 'Restore from basket',
  'publication.rebuild': 'Rebuild',
  /** Прелоадер пересборки в карточке (ошибка c2dec45c). */
  'publication.rebuilding': 'Rebuilding…',
  /** Подтверждение успешной пересборки (ошибка c2dec45c). */
  'publication.rebuilt.ready': 'Document rebuilt',
  'publication.save': 'Save',
  'publication.cover.none': 'No cover',
  'publication.cover.url': 'Cover URL',
  'publication.cover.pick': 'Select attachment…',
  'publication.error': 'Failed to save the publication',

  // -- Публикации: поле свойства, упоминания, ссылки (0.11.1, задача 3275fd8d) --
  /** Поле значения свойства вида `publication`: заголовок пикера. */
  'publications.field.pickerTitle': 'Select publication',
  /** Приглашение пустого поля значения-публикации. */
  'publications.field.placeholder': 'Publication title…',
  /** Приглашение непустого поля значения-публикации. */
  'publications.field.addPlaceholder': '+ another publication',
  /** Группа «Публикации» на вкладке «Упоминания» карточки мысли. */
  'publications.mentions.title': 'Publications',
  /** Загрузка списка публикаций-упоминаний. */
  'publications.mentions.loading': 'Searching publications…',
  /** Пустое состояние группы. */
  'publications.mentions.empty': 'This thought is not part of any publication.',
  /** Роль мысли-раздела (подстановка — хлебные крошки раздела). */
  'publications.mentions.roleSection': 'section: %1',
  /** Роль мысли-текста (подстановка — название раздела). */
  'publications.mentions.roleText': 'text of section “%1”',
  /** Роль прямой ссылки свойством (подстановка — имя свойства). */
  'publications.mentions.roleDirect': 'property “%1”',
  /** Строка усечения списка (подстановки — показано, всего). */
  'publications.mentions.more': '%1 of %2 shown',
  /** Пометка ссылки на удалённую публикацию (рендер, как у мыслей). */
  'publications.link.deleted': 'deleted',

  // -- Диалог выбора иконки: вкладка «Библиотека» (0.12.1, задача 4b80a1b3) --
  /** Подпись вкладки библиотеки иконок (следующая за «Эмодзи»). */
  'icons.library.tab': 'Library',
  /** Плейсхолдер живого поиска по каталогу имён значков. */
  'icons.library.search': 'Search icon…',
  /** Подсказка, пока ленивый каталог значков ещё грузится. */
  'icons.library.loading': 'Loading icons…',
  /** Подсказка, когда поиск не нашёл ни одного значка. */
  'icons.library.empty': 'No icons found.',
  /** Подпись тумблера «свой цвет символа» на вкладке «Библиотека». */
  'icons.library.color': 'Custom symbol color',
  /** Заголовок строки последних выбранных иконок над вкладками (0.12.1, задача 0fc95a2b). */
  'icons.recent.title': 'Recent icons',
  /** Подпись ячейки строки последних иконок (клик применяет иконку). */
  'icons.recent.apply': 'Apply icon',
  // -- Диалог выбора иконки: вставка из буфера (0.12.1, задача 78eaf07a) --
  /** Подпись кнопки футера «Вставить из буфера». */
  'icons.clipboard.paste': 'Paste from clipboard',
  // -- Диалог вставки картинки в текст (0.12.1, задача 87c455db) ----------
  /** Заголовок диалога вставки картинки/эмодзи/ссылки в текст комментария. */
  'insertImage.title': 'Insert image',
  /** Подпись нижней кнопки диалога — вставить выбранное в позицию курсора. */
  'insertImage.apply': 'Insert',
  /** Подсказка вкладки «Иконки мыслей», когда у типов нет эмодзи-иконок. */
  'insertImage.iconsEmpty': 'Thought types have no emoji icons.',
  /** Плейсхолдер поля адреса на вкладке «URL» диалога вставки. */
  'insertImage.urlPlaceholder': 'Image URL',
  /** Подпись предпросмотра на вкладке «URL» диалога вставки. */
  'insertImage.preview': 'Preview',

  // -- Зона настроек строки поиска карты (search/search.ts, задача 4b1cc3d4) --
  /** Кнопка подвала зоны: очистить условия основной группы отбора. */
  'search.clearConditions': 'Clear',
  /** Подсказка кнопки «Очистить». */
  'search.clearConditionsTitle': 'Clear view conditions',
  /** Кнопка подвала зоны: подменю быстрых команд отбора. */
  'search.addFilter': 'Add view…',
  /** Подсказка кнопки «Добавить отбор…». */
  'search.addFilterTitle': 'Quick view commands',
  /** Команда: мысль в иерархии мысли-фокуса карты. */
  'search.cmdParentInFocus': 'By parent in focus',
  /** Команда: только актуальные мысли. */
  'search.cmdOnlyActive': 'Only active',
  /** Команда: только не помеченные на удаление. */
  'search.cmdOnlyNotTrashed': 'Only not marked',
  /** Подсказка команды «По родителю в фокусе», когда мысль в фокусе не задана. */
  'search.focusRequired': 'First select a thought in the map focus, then repeat the command.',
  /** Заголовок диагностики неразрешённых токенов в результатах поиска. */
  'search.unresolvedTokens': 'Some view conditions could not be resolved:',
  /**
   * Тост при отказе открытия хита-связи (ошибка 53d21e82): сетевой/серверный
   * отказ не должен выглядеть «зависшим» кликом. Stale-хит (404) — тишина,
   * сюда не попадает.
   */
  'search.hitOpenFailed': 'Failed to open the link: %1',

  // -- Меню «Действия ▾» редактора (editor/editor.ts, ошибка 53d21e82) ------
  /**
   * Тост, когда «В фокус» не смог открыть карту мыслей (сбой загрузки экрана
   * или импорта `active-view.js`); штатный отказ фокуса показывает тостом сам
   * помощник, поэтому второй тост здесь не появляется.
   */
  'editor.focusOnMapFailed': 'Failed to open the thought map: %1',
  /** Dialog title «link with…» (thought picker). */
  'editor.command.linkTitle': 'Link with…',
  /** Second step title of «link with…» — the type of the new link. */
  'editor.command.linkTypeTitle': 'Link type',
  /** «No type» row in the link type picker. */
  'editor.command.linkNoType': 'No type',
  /** Confirmation of the created link. */
  'editor.command.linkCreated': 'Link created.',
  /** Link creation failure of the «link with…» command. */
  'editor.command.linkFailed': 'Failed to create the link: %1',
  /** Refusal: a thought cannot be linked to itself. */
  'editor.command.linkSelf': 'A thought cannot be linked to itself.',
  /** Preview refusal: no element with content under the caret. */
  'editor.command.previewNone': 'Nothing to preview: the caret is not on an element with content.',
  /** Zoom value in the message line (graph and markdown text zoom). */
  'editor.command.zoomValue': 'Zoom: %1 %',

  // -- Панель использования (спека f7623077, ошибка aca92904) ---------------
  /** Заголовок панели. */
  'usagePanel.title': 'Usage',
  /** Подсказка/aria кнопки закрытия панели. */
  'usagePanel.close': 'Close the usage panel',
  /** Ошибка загрузки, когда сеть не открыта. */
  'usagePanel.noNetwork': 'No network is open.',
  /** Состояние загрузки панели. */
  'usagePanel.loading': 'Loading usage…',
  /** Кнопка повтора после ошибки загрузки. */
  'usagePanel.retry': 'Retry',
  /** Заголовок группы «Используется в свойствах». */
  'usagePanel.properties.title': 'Used in properties',
  /** Пустое состояние группы свойств. */
  'usagePanel.properties.empty': 'No property references this thought.',
  /** Кнопка «Очистить все свойства». */
  'usagePanel.properties.clearAll': 'Clear all properties',
  /** Пункт меню строки: очистить одно свойство. */
  'usagePanel.properties.clearOne': 'Clear property',
  /** Тост после очистки одного свойства. */
  'usagePanel.properties.cleared': 'Property cleared.',
  /** Заголовок подтверждения «Очистить все свойства». */
  'usagePanel.properties.clearAllTitle': 'Clear all properties',
  /** Текст подтверждения необратимой очистки всех свойств. */
  'usagePanel.properties.clearAllMessage':
    'All references to this thought via properties will be removed. This action is irreversible and affects other thoughts.',
  /** Кнопка подтверждения очистки всех свойств. */
  'usagePanel.properties.clearAllConfirm': 'Clear',
  /** Тост после очистки всех свойств (подстановка — число ссылок). */
  'usagePanel.properties.clearedCount': 'References cleared: %1.',
  /** Тост, когда очищать было нечего. */
  'usagePanel.properties.nothingCleared': 'There were no references.',
  /** Заголовок группы «Используется в слоях». */
  'usagePanel.layers.title': 'Used in layers',
  /** Пустое состояние группы слоёв. */
  'usagePanel.layers.empty': 'No layer holds the entity.',
  /** Кнопка строки слоя: удалить слой. */
  'usagePanel.layers.delete': 'Delete layer',
  /** Причина, почему у строки «Основа» нет действия purge в рабочем слое. */
  'usagePanel.layers.baseHint':
    'The entity exists in Base: in a working layer it can only be marked for deletion; Delete permanently is available in Base.',
  /** Ссылка из диалога удаления: открыть панель использования. */
  'usagePanel.openLink': 'Open usage…',
  /** Подсказка кнопки/команды «Открыть использование…» в корзине. */
  'usagePanel.openFromTrashTitle': 'Show where the current basket row is used',
  /** Подсказка действия «Вернуть из корзины» в шапке панели. */
  'usagePanel.restoreTitle': 'Unmark this entity for deletion',
  /** Сообщение, когда снимать пометку уже нечего. */
  'usagePanel.restoreNotMarked': 'The entity is no longer marked for deletion.',
  /** Подсказка действия «Удалить совсем» в шапке панели. */
  'usagePanel.purgeTitle': 'Delete the entity permanently (cannot be restored)',
  /** Заголовок подтверждения «Удалить совсем». */
  'usagePanel.purgeConfirmTitle': 'Delete permanently',
  /** Текст подтверждения (подстановка — имя сущности). */
  'usagePanel.purgeConfirmMessage': 'Delete “%1” permanently?',
  // Предупреждение об осиротевших потомках — форма выбирается через `tp`
  // (`plurals.orphanedChildren` ниже): `%1` — число.
  /** Гонка с удерживающим слоем: purge не удалил строку. */
  'usagePanel.purgeRace':
    'The entity was not deleted: a layer holds it. The list has been reloaded.',
  /** Гонка: сущность восстановили из корзины до подтверждения удаления. */
  'usagePanel.purgeAlreadyRestored':
    'The entity has already been restored from the basket — deletion canceled.',

  // -- Статус realtime-соединения (ошибка de34b35b) -------------------------
  // Подписи и тултипы — по таблице заказчика после проверки GUI: короткая
  // подпись в статус-баре, имя сервера — только в тултипе.
  /** Зелёный индикатор; сокет открыт и кадры приходят. */
  'realtime.status.connected': 'Server: OK',
  /** Первое подключение (жёлтый). */
  'realtime.status.connecting': 'Server: ???',
  /** Проверка живости: зонд отправлен, ждём любой кадр (жёлтый). */
  'realtime.status.suspect': 'Server: ???',
  /** Идёт попытка переподключения (жёлтый). */
  'realtime.status.reconnecting': 'Server: ???',
  /** Сервер штатно закрыл сокет кадром 1001 `server shutdown` (жёлтый). */
  'realtime.status.serverRestart': 'Server: ???',
  /** Сервер обслуживается: 503/кадр `maintenance`/close 1012 (жёлтый, 479e37ed). */
  'realtime.status.serverMaintenance': 'Server: update',
  /** Красный индикатор: ~60 с безуспешных попыток. */
  'realtime.status.offline': 'No connection',
  /** Серый индикатор: ни одна сеть не открыта — не авария. */
  'realtime.status.idle': 'Server: —',
  /** Тултип зелёного индикатора; `%1` — имя сервера (метка профиля). */
  'realtime.tip.connected': 'Connected to %1',
  /** Тултип зелёного индикатора, если имя сервера неизвестно. */
  'realtime.tip.connectedGeneric': 'Connected to the server',
  /** Тултип жёлтого индикатора на первом подключении; `%1` — имя сервера. */
  'realtime.tip.connecting': 'Connecting to %1…',
  /** Тултип жёлтого индикатора на первом подключении без имени сервера. */
  'realtime.tip.connectingGeneric': 'Connecting to the server…',
  /** Тултип жёлтого индикатора при проверке/восстановлении; `%1` — имя сервера. */
  'realtime.tip.recovering': 'Trying to restore the connection to %1…',
  /** Тултип жёлтого индикатора при проверке/восстановлении без имени сервера. */
  'realtime.tip.recoveringGeneric': 'Trying to restore the connection to the server…',
  /** Тултип красного индикатора. */
  'realtime.tip.offline': 'No connection to the server. Data is read-only',
  /** Тултип нейтрального индикатора (сеть не открыта). */
  'realtime.tip.idle': 'No network is open',

  // -- Обслуживание сервера (задача 479e37ed) -------------------------------
  // Единственный источник фразы «сервер обновляется» — пара ключей ниже:
  // собирает её только `lib/server-maintenance-text.ts`. Дубли в блоке
  // `realtime.tip.*` (maintenance/maintenanceNoRetry) сняты замечанием
  // приёмки — вторая фраза разъезжается при первой правке текста.
  /** Единый текст обслуживания с известным сроком; `%1` — секунды. */
  'realtime.maintenance.waiting': 'The server is updating and will be back in about %1 s',
  /** Текст обслуживания без пригодного `retry_after`. */
  'realtime.maintenance.noRetry': 'The server is updating, waiting for recovery',

  // -- Уведомления о связи и черновики (ошибка de34b35b) --------------------
  'realtime.link.lostSuspect':
    'Checking the connection to the server — changes are not sent, the edit is saved as a draft.',
  'realtime.link.lostReconnecting':
    'Reconnecting to the server — changes are not sent, the edit is saved as a draft.',
  'realtime.link.lostOffline': 'Connection lost — edits are saved as drafts.',
  'realtime.link.lost':
    'No connection — the edit is saved as a draft and will be sent once the connection recovers.',
  'realtime.link.recovered': 'Connection restored.',
  'drafts.offline.suspect':
    'Checking the connection… The edit is saved as a draft and will be sent once the connection recovers.',
  'drafts.offline.reconnecting':
    'Reconnecting… The edit is saved as a draft and will be sent once the connection recovers.',
  'drafts.offline.offline':
    'No connection to the server. The edit is saved as a draft and will be sent once the connection recovers.',
  'drafts.offline.default':
    'The edit is saved as a draft and will be sent once the connection recovers.',
  'drafts.retry.failed': 'The draft was not sent: %1',
  /**
   * Ретраибельный отказ сервера (4xx, кроме распознанных словарём в `errText`,
   * 351068ed п.7): серверное сообщение английское и адресовано API — в тосте
   * показываем русскую формулировку, текст черновика сохранён.
   */
  'drafts.retry.rejected': 'the server rejected the change',
  // Форма слова «черновик» для счётчиков (fb9d6058) — `plurals.draft` ниже,
  // выбор формы делает `tp` по правилам `Intl.PluralRules`.
  /**
   * Одно агрегированное сообщение на волну досылки (fb9d6058): цель черновика
   * недостижима навсегда (`NOT_FOUND`), строка переведена в терминальный
   * `failed` и больше не ретраится. Без UUID и серверного английского; не
   * обещаем ни просмотра, ни «замены при следующей правке» — текст живёт
   * локально до закрытия клиента и удаляется при следующем запуске.
   * `%1` — счётчик, `%2` — слово «черновик» в нужной форме.
   */
  'drafts.failed.unavailable':
    'Not sent: %1 %2 — the entry is unavailable (deleted or in another layer).',
  /**
   * Локальный дефект черновика (битый JSON-конверт/неизвестный тип, 351068ed
   * п.8): ретрай не поможет, строка терминальна (`failed`). Одно сообщение на
   * волну, без технического английского. `%1` — счётчик, `%2` — слово
   * «черновик» в нужной форме.
   */
  'drafts.failed.unusable': 'Not sent: %1 %2 — the edit is corrupted or its type is not supported.',
  /**
   * Стартовое сообщение о чистке черновиков прошлых запусков (fb9d6058,
   * решение пользователя 2026-10-29). Показывается один раз, `%1` — счётчик,
   * `%2` — слово «черновик» в нужной форме.
   */
  'drafts.startup.purged':
    'Removed at startup: %1 %2 from the previous session — unsaved edits are not carried over to a new client run.',
  /**
   * Одна попытка на конфликтный черновик — дальше он ждёт следующей правки.
   * Формулировка честная (5726744b, дополнено fb9d6058): слияния нет — upsert
   * следующей правки ПЕРЕЗАПИШЕТ текст черновика, а не отправит его вместе с
   * новой версией; при перезапуске клиента черновик удаляется чисткой старта,
   * поэтому «до закрытия клиента» сказано явно.
   */
  'drafts.conflict.kept':
    'The draft was not sent: the entry was changed elsewhere. The draft text is kept locally until the client closes and will be replaced on the next edit of this field.',

  // -- Каркас рабочего стола (screens/workspace.ts) -------------------------
  'workspace.netMenu.title': 'Thought network menu',
  'workspace.networkLabel': 'Thought network',
  'workspace.view.map': 'Thought map',
  'workspace.view.structures': 'Thought structures',
  'workspace.view.chronicle': 'Diary',
  'workspace.view.timelapse': 'Timelapse',
  'workspace.view.activity': 'Events',
  'workspace.view.publications': 'Publications',
  'workspace.searchPlaceholder': 'Search the network',
  'workspace.userMenu.title': 'User menu',
  'workspace.eventArea.resize': 'Resize the event area width',
  'workspace.conflict.changed': 'changed by another user',
  'workspace.conflict.show': 'show',
  'workspace.tab.close': 'Close tab',
  'workspace.tab.noAccess': 'No access to the network',
  'workspace.tab.noAccessWithId': 'No access to network %1',
  'workspace.tab.inaccessible':
    'The network opened in this tab is no longer available (you were removed from members or the network was deleted).',
  // Рабочие панели (элемент af1b8485, задача 02a99e32): подписи регионов.
  'panel.workspace.topRow': 'Top bar',
  'panel.workspace.toolbar': 'Screen switcher bar',
  'panel.workspace.search': 'Search row',
  'panel.workspace.selection': 'Selected thoughts',
  'panel.workspace.canvas': 'Canvas',
  'panel.workspace.editor': 'Editor',
  'panel.workspace.statusBar': 'Bottom bar',
  // Центральные области экранов (af1b8485 п. 8, задача d0b7f292).
  'panel.structures': 'Structures',
  'panel.chronicle': 'Diary',
  'panel.timelapse': 'Timelapse',
  'panel.publications': 'Publications',
  'panel.publicationsReader': 'Publication reading',
  'panel.activity': 'Activity',
  'panel.filters': 'Filters',
  // Timelapse view parts (wave 23, issue 909ebbf3).
  'panel.timelapse.toolbar': 'Timelapse toolbar',
  'panel.timelapse.diary': 'Diary entries strip',
  'panel.timelapse.timeline': 'Time strip',
  // «Timelapse» view (task f94af44b, wave 1 of techn. project aa432b2b; wave 3 —
  // task 17938f0d: time strip, settings, search, Start/Stop).
  'timelapse.stub.title': 'Network timelapse',
  'timelapse.stub.hint':
    'The network history graph will appear here. Press "Start" to begin playback from the start of the range.',
  'timelapse.empty.title': 'Network history is empty',
  'timelapse.empty.hint': 'There are no thoughts in the network yet — there is nothing to show in the timelapse.',
  'timelapse.retry': 'Retry',
  'timelapse.strip.slider': 'Position on the time strip',
  'timelapse.strip.date': 'Date on the time strip',
  'timelapse.strip.skipping': 'Skipping…',
  'timelapse.strip.start': 'Go to start',
  'timelapse.strip.end': 'Go to end',
  'timelapse.month.1': 'Jan',
  'timelapse.month.2': 'Feb',
  'timelapse.month.3': 'Mar',
  'timelapse.month.4': 'Apr',
  'timelapse.month.5': 'May',
  'timelapse.month.6': 'Jun',
  'timelapse.month.7': 'Jul',
  'timelapse.month.8': 'Aug',
  'timelapse.month.9': 'Sep',
  'timelapse.month.10': 'Oct',
  'timelapse.month.11': 'Nov',
  'timelapse.month.12': 'Dec',
  'timelapse.search.placeholder': 'Find a thought…',
  'timelapse.search.ariaLabel': 'Search for a thought in the timelapse',
  'timelapse.search.header': 'Thoughts',
  'timelapse.settings.button': 'Timelapse settings',
  'timelapse.settings.title': 'Timelapse settings',
  'timelapse.settings.groupScale': 'Scale and limits',
  'timelapse.settings.groupGraph': 'Graph settings',
  'timelapse.settings.groupPlayback': 'Playback settings',
  'timelapse.settings.minNameWidth': 'Minimum thought size for text display',
  'timelapse.settings.maxNameWidth': 'Maximum thought label width',
  'timelapse.settings.px': 'px',
  'timelapse.settings.scale': 'Timeline strip detail',
  'timelapse.settings.speed': 'Speed',
  'timelapse.settings.speedUnit': 'days per second',
  'timelapse.settings.quality': 'Video quality',
  'timelapse.settings.linkFilter': 'Show link types:',
  'timelapse.settings.linkFilterAll': 'all types',
  'timelapse.settings.linkFilterReset': 'Reset to all types',
  'timelapse.settings.linkFilterDialogTitle': 'Timelapse link type filter',
  'timelapse.settings.period': 'Displayed period',
  'timelapse.settings.periodFrom': 'Start',
  'timelapse.settings.periodTo': 'End',
  'timelapse.settings.periodBoundUnbounded': 'No limit',
  'timelapse.settings.periodBoundToday': 'Current date',
  'timelapse.settings.periodBoundDate': 'Specified date',
  'timelapse.settings.periodDateTitle': 'Period boundary date',
  'timelapse.settings.hideInactive': 'Hide inactive thoughts',
  'timelapse.settings.showDiary': 'Show diary entries',
  'timelapse.settings.previewNew': 'Preview new thoughts',
  'timelapse.filterPanel.toggle': 'Thought filter conditions',
  'timelapse.filterPanel.setFilter': 'Set filter',
  'timelapse.scale.day': 'Day',
  'timelapse.scale.week': 'Week',
  'timelapse.scale.month': 'Month',
  'timelapse.quality.720p': '720p',
  'timelapse.quality.1080p': 'Full HD',
  'timelapse.quality.4k': '4K',
  'timelapse.action.start': 'Start',
  'timelapse.action.stop': 'Stop',
  'timelapse.action.fitNetwork': 'Fit network',
  'timelapse.filter.failed': 'Failed to load the thought filter: %1',
  'timelapse.engine.unavailable': 'The timelapse engine failed to start.',
  'timelapse.record.label': 'Record',
  'timelapse.record.toggle': 'Record video during playback',
  'timelapse.export.saveFailed': 'Could not save the file: %1',
  'timelapse.export.saved': 'File saved: %1',
  'timelapse.export.recordStartFailed': 'Could not start video recording',
  'timelapse.export.recordFailed': 'Could not record the video',
  'action.timelapse.play': 'Timelapse start/stop',
  'action.timelapse.jumpStart': 'Jump to range start',
  'action.timelapse.jumpEnd': 'Jump to range end',
  'action.timelapse.recordToggle': 'Toggle video recording',
  'action.timelapse.settings': 'Open timelapse settings',
  'action.timelapse.fitNetwork': 'Fit network to canvas',
  'action.timelapse.toggleHideInactive': 'Hide or show inactive thoughts',
  'action.timelapse.toggleShowDiary': 'Show or hide diary entries',
  // Window screenshot — global command `app.screenshot` (wave 26, task 9ad1ea8d).
  'screenshot.copied': 'Screenshot copied to clipboard',
  'screenshot.clipboardFailed': 'Could not copy the screenshot to clipboard',
  'screenshot.captureFailed': 'Could not capture the window screenshot',
  'screenshot.saveFailed': 'Could not save the file: %1',
  'screenshot.saved': 'File saved: %1',

  // ------------------------------------------------------------------------
  // Литералы экранов, панелей и меню (задача 3c9f23dc)
  // ------------------------------------------------------------------------
  // -- admin -------------------------------------------------------------
  'admin.key': 'key',
  'admin.sgenerirovatApiKey': 'Generate API key',
  'admin.vklyuchit': 'enable',
  'admin.otklyuchit': 'disable',
  'admin.delete': 'delete',
  'admin.title.sgenerirovatApiKeyTekuschemuUser': 'Generate an API key for the current user',
  'admin.title.vklyuchitOtklyuchitTekuschuyuUchetnuyuRecord': 'Enable/disable the current account',
  'admin.title.deleteTekuschegoUser': 'Delete the current user',
  'admin.placeholder.otobrazhaemoeName': 'Display name',
  'admin.label.admin': 'admin',
  'admin.label.addUser': 'Add user',
  'admin.placeholder.servernyyLimit': 'server limit',
  'admin.emptyServernyyLimit': 'empty — server limit',
  'admin.limitRecordsMcpMin': 'MCP write limit (min)',
  'admin.label.create': 'Create',
  'admin.generaciyaKey': 'Key generation',
  'admin.limitMustBytPolozhitelnymCelymChislom': 'The limit must be a positive integer.',
  'admin.keyPokazanOdinRazSohranitePeredayte':
    'The key is shown only once. Save it and give it to the user — it will be unavailable after closing.',
  'admin.keySkopirovan': 'Key copied.',
  'admin.notSucceededCopyKey': 'Failed to copy the key.',
  'admin.title.apiKeyPokazanOdinRaz': 'API key (shown once)',
  'admin.uchetnayaRecordObnovlena': 'Account updated.',
  'admin.editUser': 'Edit user',
  'admin.deleteUser': 'Delete user',
  'admin.delete2': 'Delete “%1”?',
  'admin.userDeleted': 'User deleted.',
  'admin.deleteNetwork': 'delete network',
  'admin.title.deleteTekuschuyuNetwork': 'Delete the current network',
  'admin.deleteNetwork2': 'Delete network',
  'admin.deleteNetwork3': 'Delete network “%1”?',
  'admin.networkDeleted': 'Network deleted.',
  'admin.allKategorii': 'All categories',
  'admin.kategoriya': 'Category:',
  'admin.with': 'from',
  'admin.by': 'to',
  'admin.label.show': 'Show',
  'admin.vsegoRecords': 'Total entries: %1',

  // -- app ---------------------------------------------------------------
  'app.networkNotOpen': 'No network is open.',
  'app.notSelectedThoughtKopirovaniyaSelectThought':
    'No thought is selected for copying. Select a thought on the map or in structures.',
  'app.skopirovano': 'Copied: “%1”',
  'app.notSelectedThoughtPasteKlikniteThought':
    'No thought is selected for pasting. Click a thought on the map or select one.',
  'app.notSucceededReadSistemnyyBufer': 'Failed to read the system clipboard: %1',

  // -- addDialog ---------------------------------------------------------
  'addDialog.applyLabel.add': 'Add',
  'addDialog.createdSvyazanoErrors': 'Created/linked: %1, errors: %2',
  'addDialog.gotovo': 'Done: %1.',
  'addDialog.label.odna': 'one',
  'addDialog.label.neskolko': 'several',
  'addDialog.enterTitleVstavteList': 'Enter a title or paste a list…',
  'addDialog.enterTitleSearch': 'Enter a title to search…',
  'addDialog.placeholder.withoutType': 'no type',
  'addDialog.label.typeThought': 'Thought type',
  'addDialog.label.typeLink': 'Link type',
  'addDialog.label.propertyLink': 'Link property',
  'addDialog.enterAddListCtrlEnterApply':
    'Enter adds to the list, Ctrl+Enter applies. In “several” mode, clicking a found thought adds it to the list.',
  'addDialog.selectOnlySuschestvuyuschihThoughtsEnterKlik':
    'Selection from existing thoughts only: Enter or a click on a found thought adds it to the list, Ctrl+Enter applies.',
  'addDialog.searchIdetVsemVashimSetyamThought':
    'Search runs across all your networks; thoughts of the current network are unavailable — select a thought from another network.',
  'addDialog.cannotSvyazatThoughtSamoySoboy': 'A thought cannot be linked to itself.',
  'addDialog.thoughtUkazannymIdOtsutstvuet': 'A thought with the specified ID does not exist.',
  'addDialog.sovpadeniyNoCreateNovyhThoughtsOtklyucheno':
    'No matches — creating new thoughts is disabled.',
  'addDialog.etaThoughtAlreadyList': 'This thought is already in the list.',
  'addDialog.selected': 'Selected: %1',
  'addDialog.title.clearList': 'Clear list',
  'addDialog.suschestvuyuschayaThoughtTypeThoughtNotMenyaetsya':
    'Existing thought — the thought type does not change',
  'addDialog.willCreatedNovayaThought': 'A new thought will be created',
  'addDialog.title.deleteLine': 'Delete row',
  'addDialog.listThoughtsPust': 'The thought list is empty.',
  'addDialog.up': 'up to “%1”',
  'addDialog.down': 'down to “%1”',
  'addDialog.addThought': 'Add thoughts',
  'addDialog.addThought2': 'Add thought (%1)',
  'addDialog.selectThoughts': 'Thought selection',
  'addDialog.notSucceededCreateThought': 'Failed to create thought: %1',

  // -- canvas ------------------------------------------------------------
  'canvas.noOtkrytoyNetwork': 'No network is open',
  'canvas.youRedaktiruete': 'you are editing',
  'canvas.youRedaktirueteEtuThought': 'You are editing this thought.',
  'canvas.redaktiruet': '%1 is editing',
  'canvas.thoughtChangedTekuschemLayerItsEdit':
    'The thought is changed in the current layer — its edit will go to Base on merge',
  'canvas.incomingLink': 'Incoming links: %1',
  'canvas.outgoingLink': 'Outgoing links: %1',
  'canvas.vliyayuschihThoughtsNoDvoynoyKlikAdd': 'No influencing thoughts. Double-click to add',
  'canvas.siblings.rodstvennyhThoughtsNo': 'No sibling thoughts',
  'canvas.podchinennyhThoughtsNoDvoynoyKlikAdd': 'No child thoughts. Double-click to add',
  'canvas.notSucceededVypolnitViewTokenNot': 'Failed to run the view: the token was not resolved.',
  'canvas.prichinaNotUkazana': 'reason not specified',
  'canvas.viewVernulEmptyRezultatTokenNot':
    'The view returned an empty result: token “%1” was not resolved (%2).',
  'canvas.hasIncomingLink': 'Has incoming links',
  'canvas.incomingLinksNo': 'No incoming links',
  'canvas.hasOutgoingLink': 'Has outgoing links',
  'canvas.outgoingLinksNo': 'No outgoing links',
  'canvas.poziciyaZone': 'Position in zone: %1',
  'canvas.dialogAddThoughtsMoreNotGotov': 'The add thoughts dialog is not ready yet.',
  'canvas.takayaLinkAlreadySuschestvuet': 'Such a link already exists.',
  'canvas.linkCreated': 'Link created.',
  'canvas.notSucceededCreateLink': 'Failed to create link: %1',

  // -- clipboard ---------------------------------------------------------
  'clipboard.thought': 'thought',
  'clipboard.thought2': 'thoughts',
  'clipboard.thoughts': 'thoughts',
  'clipboard.from': ' from “%1”',
  'clipboard.buferObmenaPust': 'The clipboard is empty.',
  'clipboard.vstavleno': 'Pasted: %1 %2',
  'clipboard.propertiesNotCopied': 'Could not copy properties: %1',
  'clipboard.partsNotCopied': 'Could not copy: %1',
  'clipboard.notCopiedComment': 'permanent comment',
  'clipboard.notCopiedAttachment': 'attachment',
  'clipboard.notCopiedLink': 'link',
  'clipboard.paste': 'Paste',
  'clipboard.notSucceededPaste': 'Failed to paste “%1”: %2',
  'clipboard.vstavleno2': 'Pasted: %1 %2, %3 %4.',
  'clipboard.notSucceededPasteNiOdnoyRows': 'Failed to paste any row.',
  'clipboard.link': 'link',
  'clipboard.link2': 'links',
  'clipboard.links': 'links',

  // -- contextMenu -------------------------------------------------------
  'contextMenu.exportZapuschen': 'Export started (%1)…',
  'contextMenu.exportZavershilsyaOshibkoy': 'Export failed.',
  'contextMenu.notSucceededSaveFile': 'Failed to save the file: %1',
  'contextMenu.exportSaved': 'Export saved: %1',
  'contextMenu.exportNotSucceeded': 'Export failed: %1',
  'contextMenu.importNotSucceeded': 'Import failed: %1',
  'contextMenu.editProperties': 'Edit properties',
  'contextMenu.editActive': 'Change active status',
  'contextMenu.invert': 'Invert',
  'contextMenu.linkInverted': 'Link inverted.',
  'contextMenu.inObratnomNapravleniiTakayaLinkAlready':
    'Such a link already exists in the opposite direction.',
  'contextMenu.invertLink': 'Invert link',
  'contextMenu.copyId': 'Copy ID',
  'contextMenu.idThoughtSkopirovan': 'Thought ID copied.',
  'contextMenu.notSucceededCopyId': 'Failed to copy ID.',
  'contextMenu.removeSelection': 'Remove from selection',
  'contextMenu.addVydeleniyu': 'Add to selection',
  'contextMenu.upParent': 'up (parent)',
  'contextMenu.downChild': 'down (child)',
  'contextMenu.leftSibling': 'left (sibling)',
  'contextMenu.editOrder': 'Change order',
  'contextMenu.doFirst': 'make first',
  'contextMenu.sdvinutBack': 'move left',
  'contextMenu.sdvinutForward': 'move right',
  'contextMenu.doLast': 'make last',
  'contextMenu.editType': 'Change type',
  'contextMenu.editIcon': 'Change icon',
  'contextMenu.addAttachment': 'Add attachment',
  'contextMenu.openEditor': 'Open editor',
  'contextMenu.inFocus': 'Focus',
  'contextMenu.export': 'Export…',
  'contextMenu.import': 'Import…',
  'contextMenu.findMapThoughts': 'Find on thought map',
  'contextMenu.unpinThought': 'Unpin thought',
  'contextMenu.pinThought': 'Pin thought',
  'contextMenu.mergeThoughtBase': 'Merge thought into Base…',
  'contextMenu.deleteRestore': 'Delete/restore',
  'contextMenu.title.withoutType': 'No type',
  'contextMenu.homeThoughtCannotDeaktivirovat': 'The HOME thought cannot be deactivated.',
  'contextMenu.emodzi': 'Emoji',
  'contextMenu.addThought': 'Add thought',
  'contextMenu.sort': 'Sort',
  'contextMenu.orderZadaetsyaOtborom': 'order is set by the view',
  'contextMenu.zoneBulkAddAll': 'Add all to selection',
  'contextMenu.zoneBulkRemoveAll': 'Remove all from selection',
  'contextMenu.zoneBulkAdded': 'Added to selection: %1.',
  'contextMenu.zoneBulkRemoved': 'Removed from selection: %1.',
  'contextMenu.zoneBulkAddFailed': 'Could not add all thoughts of the zone: %1',
  'contextMenu.zoneBulkRemoveFailed': 'Could not remove all thoughts of the zone: %1',
  'contextMenu.zoneBulkRetry': 'Retry',
  'contextMenu.byAlfavituAsc': 'alphabetically (asc)',
  'contextMenu.byAlfavituDesc': 'alphabetically (desc)',
  'contextMenu.byDateCreateAsc': 'by creation date (asc)',
  'contextMenu.byDateCreateDesc': 'by creation date (desc)',
  'contextMenu.byDateProsmotraAsc': 'by view date (asc)',
  'contextMenu.byDateProsmotraDesc': 'by view date (desc)',
  'contextMenu.ruchnoy': 'manual',
  'contextMenu.fileNotSelected': 'no file selected',

  // -- dragCloud ---------------------------------------------------------
  'dragCloud.uporyadochivanieRabotaetSortirovkeZonyRuchnoyPravyy':
    'Reordering works when the zone sort is “manual” (right-click a zone → order).',
  'dragCloud.createLink': 'Create link',
  'dragCloud.peremestitThought': 'Move thought',
  'dragCloud.peremestitPodchinenie': 'Move under parent',

  // -- linkFilter --------------------------------------------------------
  'linkFilter.strukturaParentsChildren': 'Structure (Родители/Потомки)',
  'linkFilter.notSucceededLoadFiltrTypesLinks': 'Failed to load the link type filter.',
  'linkFilter.filtrTypesLinksMap': 'Link type filter on the map',
  'linkFilter.title.vernutUmolchaniya': 'Restore defaults',
  'linkFilter.ostavteHotyaOdinTypeLink': 'Leave at least one link type.',
  'linkFilter.notSucceededSaveFiltrTypesLinks': 'Failed to save the link type filter.',

  // -- canvasLinks -------------------------------------------------------
  'canvasLinks.inTrash': ' (in basket)',
  'canvasLinks.linkTrash': 'Link in basket',
  'canvasLinks.youRedaktirueteEtuLink': 'You are editing this link',
  'canvasLinks.linkTrashClickToRestore': 'Link in basket — click to restore',
  'canvasLinks.inTrash2': ' · in basket',
  'canvasLinks.linkWithoutType': 'Link without a type',

  // -- attachments -------------------------------------------------------
  'attachments.b': ' · %1 B',
  'attachments.fileNotFoundUnavailablePath': 'File not found or unavailable at path: %1',
  'attachments.fileGreaterMbLimitAttachments':
    'The file is larger than %1 MB — the attachment limit.',
  'attachments.peretaschiteFilesLinkRefSyuda': 'Drag files or links here',
  'attachments.notSucceededAddAttachment': 'Failed to add the attachment.',
  'attachments.peretaschenyNeraspoznannyeDannyePodderzhivayutsyaFilesH':
    'Unrecognized data was dropped. Files and http(s) links are supported.',
  'attachments.attachmentsNo': 'No attachments.',
  'attachments.notSucceededOpen': 'Failed to open: %1',
  'attachments.openPrilozheniiDefault': 'Open in the default app',
  'attachments.attachment': 'Attachment',
  'attachments.forThisTypeAttachmentsPreviewUnavailable':
    'Preview is unavailable for this attachment type.',
  'attachments.notTekstovoeAttachment': 'not a text attachment',
  'attachments.notSucceededReadFile': 'Failed to read the file',
  'attachments.externalPathNotStored':
    'This file is not stored in the knowledge base: its content is available only on a local installation that allows access to external files.',
  'attachments.filePrevyshaetLimitProsmotraPokazanyPervye':
    'The file exceeds the preview limit — the first 200,000 characters are shown, editing is disabled.',
  'attachments.iconThoughtObnovlena': 'Thought icon updated.',
  'attachments.notSucceededNaznachitIcon': 'Failed to set the icon: %1',
  'attachments.notSucceededReadFileAttachments': 'Failed to read the attachment file.',
  'attachments.notSucceededPodgotovitPrevyuIcon': 'Failed to prepare the icon preview.',
  'attachments.label.createNovoe': 'Create new',
  'attachments.label.findSuschestvuyuschee': 'Find existing',
  'attachments.label.linkRefUrl': 'Link (URL)',
  'attachments.label.filePath': 'File (path)',
  'attachments.pathFile': 'File path',
  'attachments.label.type': 'Type',
  'attachments.label.adresPath': 'Address / path',
  'attachments.label.titleOptional': 'Title (optional)',
  'attachments.label.kommentariyOptional': 'Comment (optional)',
  'attachments.placeholder.titleFileUrlKommentariy': 'Name, file, URL, comment…',
  'attachments.enterZaprosSearchNetwork': 'Enter a query to search the network.',
  'attachments.label.search': 'Search',
  'attachments.enterZapros': 'Enter a query.',
  'attachments.nichegoNotFound': 'Nothing found.',
  'attachments.label.rezhim': 'Mode',
  'attachments.enterAdresPath': 'Specify an address or path.',

  // -- chronoTab ---------------------------------------------------------
  'chronoTab.notSucceededCreateRecord': 'Failed to create the entry: %1',
  'chronoTab.title.dateRecords': 'Entry date',
  'chronoTab.title': 'Title',
  'chronoTab.notSucceededSave': 'Failed to save: %1',
  'chronoTab.notSucceededDelete': 'Failed to delete: %1',

  // -- comment -----------------------------------------------------------
  'comment.title.kommentariy': 'Comment',
  'comment.placeholder.enterKommentariy': 'Enter a comment…',

  // -- deepLink ----------------------------------------------------------
  'deepLink.notSucceededOpenLinkRef': 'Failed to open the link: %1',
  'deepLink.networkUnavailable': 'Network unavailable: %1',
  'deepLink.publicationDeletedUnavailable': 'The publication is deleted or unavailable: %1',
  'deepLink.thoughtDeletedUnavailable': 'The thought is deleted or unavailable: %1',
  'deepLink.notMoguOpenNeaktualnuyuThoughtNeaktualnye':
    'Cannot open an inactive thought — inactive thoughts are not displayed.',
  'deepLink.notSucceededOpenThought': 'Failed to open the thought: %1',

  // -- editor ------------------------------------------------------------
  'editor.title.main': 'Main',
  'editor.title.tasks': 'Tasks',
  'editor.title.properties': 'Properties',
  'editor.title.attachments': 'Attachments',
  'editor.title.mentions': 'Mentions',
  'editor.title.dnevnik': 'Diary',
  'editor.title.graph': 'Graph',
  'editor.title.metadata': 'Metadata',
  'editor.title.thought': 'Thoughts',
  'editor.title.polozhenieEditor': 'Editor position',
  'editor.noSoderzhimogo': 'No content.',
  'editor.thoughtTrashClickRestoreDelete':
    'The thought is in the basket. Click to restore or delete',
  'editor.link': 'Link',
  'editor.thought': 'Thought',
  'editor.selectThoughtLink': 'Select a thought or link.',
  // Тихая подсказка разбора строки задачи (элемент 8773d9df).
  'editor.taskHint.task': 'task',
  'editor.taskHint.done': 'task completed',
  'editor.taskHint.checklist': 'checklist item',
  'editor.taskHint.period': 'period %1–%2',
  'editor.taskHint.due': 'due %1',
  'editor.taskHint.recordPeriod': 'record period %1',
  'editor.taskHint.undatedAllPeriods': 'no due date, the task is shown in all periods',
  'editor.taskHint.appearsPeriod': 'will appear in “Tasks”',
  'editor.label.sprava': 'Right',
  'editor.label.sleva': 'Left',
  'editor.label.sverhu': 'Top',
  'editor.label.snizu': 'Bottom',
  'editor.label.hide': 'Hide',
  'editor.thoughtChangedDrugimPolzovatelemDannyeObnovleny':
    '⚠ The thought was changed by another user — data updated.',
  'editor.linkChangedDrugimPolzovatelem': '⚠ The link was changed by another user.',
  'editor.vosstanovlenNesohranennyyChernovikTitle': 'An unsaved title draft has been restored.',
  'editor.settingsThought': 'Thought settings',
  'editor.synonymsViaZapyatuyu': 'Synonyms (comma-separated)',
  'editor.label.aktualno': 'active',
  'editor.label.actions': 'Actions ▾',
  'editor.notSucceededLoadFileAttachments': 'Failed to upload the file as an attachment: %1',
  'editor.loadingThought': 'Loading thought',
  'editor.loading': '…loading %1',
  'editor.loadingLink': '…loading link %1',

  // -- graphTab ----------------------------------------------------------
  'graphTab.loadingGraph': 'Loading graph…',
  'graphTab.graphUnavailableThoughtMoreZagruzhaetsya':
    'The graph is unavailable — the thought is still loading.',
  'graphTab.notSucceededLoadGraph': 'Failed to load the graph: %1',
  'graphTab.uThoughtNoPryamyhLinks': 'The thought has no direct links.',
  /** Screen-reader label of the mini-graph canvas (focusable zoom stop). */
  'graphTab.zoomCanvasLabel': 'Link graph: keyboard zoom',

  // -- iconDialog --------------------------------------------------------
  'iconDialog.title.icon': 'Icon',
  'iconDialog.placeholder.urlIzobrazheniya': 'Image URL',
  'iconDialog.previewHint.preview': 'Preview',

  // -- linkValueRemoval --------------------------------------------------
  'linkValueRemoval.linkPomeschenyTrash': 'Links moved to the basket (%1).',
  'linkValueRemoval.linkPomeschenaTrash': 'Link moved to the basket.',
  'linkValueRemoval.chastLinksZablokirovanaOstalasTrash':
    'Some links are blocked and remain in the basket.',
  'linkValueRemoval.notSucceededDeleteLinkSovsem': 'Failed to delete the link permanently: %1',
  'linkValueRemoval.linkDeleted': 'Links deleted (%1).',
  'linkValueRemoval.linkDeleted2': 'Link deleted.',

  // -- linksTab ----------------------------------------------------------
  'linksTab.title.linkRefThought': 'Links to the thought',
  'linksTab.title.mentionsTekstah': 'Mentions in texts',
  'linksTab.koncyLinkNotFoundPossibleThought':
    'Link endpoints not found — the thoughts may have been deleted.',
  'linksTab.istochnik': 'Source',
  'linksTab.naznachenie': 'Target',
  'linksTab.searchSsylokThought': 'Search links to the thought…',
  'linksTab.niktoNotSsylaetsyaEtuThoughtVia': 'No one references this thought via [[#<id>]]. ',
  'linksTab.searchUpominaniy': 'Search mentions…',
  'linksTab.titleNigdeNotUpominaetsya': 'The title is not mentioned anywhere.',

  // -- markdownField -----------------------------------------------------
  'markdownField.textKommentariya': 'Comment text',
  'markdownField.notSucceededPasteLinkRefTextNot':
    'Failed to insert the link: the text “%1” was not found in the source (changed by formatting).',
  'markdownField.notSucceededSaveLinkRef': 'Failed to save the link: %1',
  'markdownField.notSucceededPasteImageFieldsNo':
    'Failed to insert the image: the field has no owner.',
  'markdownField.izobrazhenie': 'image',

  // -- mentions ----------------------------------------------------------
  'mentions.pereyti': 'Go to “%1”',
  'mentions.notSucceededOpen': 'Failed to open “%1”: %2',
  'mentions.pasteLinkRef': 'Insert a link to “%1”',

  // -- metadataTab -------------------------------------------------------
  'metadataTab.waitLoadingThought': 'Wait for the thought to load.',
  'metadataTab.waitLoadingLink': 'Wait for the link to load.',

  // -- miniGraph ---------------------------------------------------------
  'miniGraph.inTrash': '(in basket)',
  'miniGraph.outgoing': 'outgoing',
  'miniGraph.incoming': 'incoming',
  'miniGraph.neighbours': 'Neighbours: %1',
  'miniGraph.allPryamyeNeighboursThoughtStrukturnyeParents':
    'All direct neighbours of the thought: structural parents and children, plus typed links in both directions. The graph always shows all thought links — thought map filters do not affect it.',
  'miniGraph.hiddenThoughts': 'Hidden thoughts: %1',
  'miniGraph.hiddenThoughtsTooltip':
    'Unique thoughts hidden by collapsed balls. A thought visible through another expanded property or as a structural neighbour is not hidden and is not counted; one thought in two collapsed balls counts once. Expand a ball to see its thoughts.',
  'miniGraph.ballTooltip':
    'Ball “%1”: %2 thoughts, %3 live links. Click to collapse or expand.',
  'miniGraph.kolesoZumLevayaKnopkaPustomuMestu':
    'Wheel zooms, left button on empty space pans, nodes can be dragged. Hover a link to see its type and highlight. Ctrl+hover for preview.',
  'miniGraph.openLabel.openEditor': 'Open in editor',
  'miniGraph.resetLayout': 'Restore layout',
  'miniGraph.resetLayoutTooltip':
    'Reset manual positions of thoughts and balls and fit the whole fan. Data and ball collapse state are unchanged; resetting zoom to 100% is Ctrl+Alt+0.',
  'miniGraph.ballTrashHint': 'Links in the basket: %1.',
  'miniGraph.ballTrashBadge': 'Open the basket: links in the basket — %1',

  // -- properties --------------------------------------------------------
  'properties.propertyNotFoundSpravochnikeNetwork':
    'The property was not found in the network property registry.',
  'properties.editProperty': 'Edit property',
  'properties.pomechennyhLinksThisPropertiesNo': 'There are no marked links of this property.',
  'properties.vosstanovlenoLinks': 'Links restored: %1.',
  'properties.linkRestored': 'Link restored.',
  'properties.propertyMovedTipovye': 'The property was moved to typed properties.',
  'properties.perenestiTipovyeProperties': 'Move to typed properties',
  'properties.rowZerkalnayaPrivyazkaPropertiesZhivetDrugom':
    'This row is mirrored: the property binding lives on another type — remove it there.',
  'properties.privyazkaPropertiesNotFound': 'The property binding was not found.',
  'properties.propertyIsklyuchenoTypes': 'The property was excluded from types: %1.',
  'properties.propertyIsklyuchenoTipovyh': 'The property was excluded from typed properties.',
  'properties.isklyuchitTipovyhProperties': 'Exclude from typed properties',
  'properties.propertiesNedostupnyNoPodhodyaschegoType':
    'Properties are unavailable — there is no suitable type.',
  'properties.title.propertiesType': 'Type properties',
  'properties.title.addProperty': 'Add property',
  'properties.title.propertiesVneType': 'Out-of-type properties',
  'properties.propertiesNedostupny': 'Properties are unavailable.',
  'properties.label.createNovoe': 'Create new…',
  'properties.notSucceededSaveOrderProperties': 'Failed to save the property order: %1',
  'properties.noValuesVneType': 'No out-of-type values.',
  'properties.propertyLinkNotConnectedTipuOwner':
    'The link property is not attached to the owner type — values are edited here; attaching the property to the type will return them to the main table.',
  'properties.typeLinkNotImeetPropertiesReestre':
    'The link type has no property in the registry — the link appears as an out-of-type property; it can be deleted by the side display name.',
  'properties.propertyGreaterNotConnectedTipuOwner':
    'The property is no longer attached to the owner type — the value is kept for history only.',
  'properties.propertyLinkNotConnectedTipuOwner2':
    'The link property is not attached to the owner type — enter values here; attaching the property to the type will return them to the main table.',
  'properties.propertyNotConnectedTipuOwnerEnter':
    'The property is not attached to the owner type — enter the value here; attaching the property to the type will return it to the main table.',
  'properties.notSucceededDeleteValue': 'Failed to delete the value: %1',
  'properties.deleteValue': 'Delete value',
  'properties.uTypeNoProperties': 'The type has no properties.',
  'properties.notSucceededSave': 'Failed to save “%1”: %2',
  'properties.label.open': 'Open',
  'properties.title.openSistemnomObrabotchike': 'Open in the system handler',
  'properties.noNetwork': '(no network)',
  'properties.nerezolvleno': ' (unresolved)',
  'properties.lastZhivoyRezolvOtkazalNetworkTarget':
    'The last live resolution failed — the network or target was deleted. Click Refresh name in the main table.',

  // -- resourcePicker ----------------------------------------------------
  'resourcePicker.label.iconThoughts': 'Thought icons',
  'resourcePicker.typesThoughtsIkonkamiNotZadany': 'Thought types with icons are not set.',
  'resourcePicker.iconType': 'Icon of type “%1”',

  // -- styleDialog -------------------------------------------------------
  'styleDialog.text': 'Text',
  'styleDialog.fon': 'Background',
  'styleDialog.zh': 'B',
  'styleDialog.zhirnyy': 'Bold',
  'styleDialog.n': 'I',
  'styleDialog.kursiv': 'Italic',
  'styleDialog.p': 'U',
  'styleDialog.podcherknutyy': 'Underline',
  'styleDialog.z': 'S',
  'styleDialog.strikethrough': 'Strikethrough',
  'styleDialog.settingsTypeThought': 'Thought type settings',
  'styleDialog.cvetLinii': 'Line color',
  'styleDialog.sploshnaya': 'solid',
  'styleDialog.shtrihi': 'dashed',
  'styleDialog.tochki': 'dotted',
  'styleDialog.stil': 'Style',
  'styleDialog.tolschina': 'Width',
  'styleDialog.settingsTypeLink': 'Link type settings',
  'styleDialog.settingsLink': 'Link settings',

  // -- valueEditor -------------------------------------------------------
  'valueEditor.uprazdneno': 'deprecated',
  'valueEditor.valuePublicationListStartEnterTitle':
    'The value is a publication from the list: start typing a title and select a row',
  'valueEditor.valueNotAddedSelectPublicationList':
    'Value not added: select a publication from the list.',
  'valueEditor.obnovlenieNameDostupnoOnlyPropertiesThoughts':
    'Name refresh is available only for thought properties.',
  'valueEditor.snapshotyObnovleny': 'Snapshots updated.',
  'valueEditor.obnovlenoNerezolvleno': 'Updated %1 of %2; %3 unresolved.',
  'valueEditor.notSucceededObnovitName': 'Failed to refresh the name: %1',
  'valueEditor.label.obnovitName': 'Refresh name',
  'valueEditor.label.deleteValues': 'Remove from value',
  'valueEditor.nerezolvleno': '%1 — %2 (unresolved)',
  'valueEditor.titleThoughtOtherNetwork': 'Thought title in another network…',
  'valueEditor.valueThoughtListStartEnterTitle':
    'The value is a thought from the list: start typing a title and select a row',
  'valueEditor.header.thoughtOtherNetworks': 'Thoughts from other networks',
  'valueEditor.valueNotAddedSelectThoughtList': 'Value not added: select a thought from the list.',
  'valueEditor.selectThoughtOtherNetwork': 'Select a thought from another network',
  'valueEditor.thoughtOtherNetworkNotSelectedKross':
    'No thought from another network is selected — a cross-network link to the same network is not allowed.',
  'valueEditor.selectThoughtOtherNetwork2': 'Select a thought from another network…',
  'valueEditor.clearValue': 'Clear value',
  'valueEditor.moreOdnuThought': '+ another thought',
  'valueEditor.row': 'row',
  'valueEditor.number': 'number',
  'valueEditor.date': 'date',
  'valueEditor.daNo': 'yes/no',
  'valueEditor.httpsPathFile': 'https://… or a file path',
  'valueEditor.moreOdnoValue': '+ another value',
  'valueEditor.urlPathFile': 'URL or file path',
  'valueEditor.header.varianty': 'Options',
  'valueEditor.title.selectValueList': 'Select a value from the list',
  'valueEditor.da': 'yes',
  'valueEditor.no': 'no',
  'valueEditor.label.deleteLinkThought': 'Unlink from the thought',
  'valueEditor.label.pomestitLinkTrash': 'Move link to basket',
  'valueEditor.rebroVnetipovoyLinkDeleteLinkDostupno':
    '%1 — an out-of-type link edge; the link can be deleted from the context menu.',
  'valueEditor.rebraThisTypeLinkNotRedaktiruyutsya':
    '%1 — edges of this link type are not edited via properties (the link type has no property in the registry).',
  'valueEditor.title.selectCreateThought': 'Select or create thoughts',
  'valueEditor.notSucceededCreate': 'Failed to create “%1”: %2',
  'valueEditor.titleThoughtObyazatelno': 'Thought title… (required)',
  'valueEditor.titleThought': 'Thought title…',

  // -- wikiLink ----------------------------------------------------------
  'wikiLink.notSucceededOpredelitParentNovoyThought':
    'Failed to determine the parent for the new thought: %1',
  'wikiLink.notSucceededObnovitLinkRef': 'Failed to update the link: %1',
  'wikiLink.notSucceededFindThoughtPerevodaId':
    'Failed to find the thought “%1” to convert to [[#<id>]].',
  'wikiLink.obnovitFormatId': 'Update the format to [[#<id>]] (%1)',
  'wikiLink.notSucceededOpredelitPoziciyuLinkRefDokumente':
    'Failed to determine the link position in the document.',
  'wikiLink.label.openThought': 'Open thought',
  'wikiLink.firstOpenNetwork': 'Open a network first.',
  'wikiLink.pokazanyPervyeUtochniteName': 'The first %1 are shown, refine the name.',
  'wikiLink.foundNeskolkoThoughts': 'Several thoughts found: “%1”',
  'wikiLink.networkUnavailableLinkRefThoughtOtherNetwork':
    'Network unavailable: %1. A link to a thought in another network cannot be opened.',
  // Date chip menu (element c85ca40d) and date autocomplete (element f9da2100).
  'wikiLink.dateMenu.openDay': 'Open day',
  'wikiLink.dateMenu.changeDate': 'Change date…',
  'wikiLink.dateMenu.moveTomorrow': 'Move to tomorrow',
  'wikiLink.dateMenu.moveWeek': 'Move by a week',
  'wikiLink.dateMenu.moveMonth': 'Move by a month',
  'wikiLink.dateMenu.noSource': 'Could not determine the date source to edit.',
  'wikiLink.dateMenu.stale': 'The record was changed in another window — refresh it and retry.',
  'wikiLink.dateMenu.failed': 'Failed to change the date: %1',
  'wikiLink.dateMenu.undated': 'The line has no dates to move.',
  'wikiLink.dateMenu.notTask': 'The line is not a task — only the link can be moved.',
  'wikiLink.dateSuggest.dates': 'Dates',
  'wikiLink.dateSuggest.thoughts': 'Thoughts',
  'wikiLink.dateSuggest.today': 'Today',
  'wikiLink.dateSuggest.tomorrow': 'Tomorrow',
  'wikiLink.dateSuggest.typed': 'Typed date',
  'wikiLink.dateSuggest.formatHint': '%1 → ISO %2',

  // -- importExport ------------------------------------------------------
  'importExport.label.nameFile': 'File name',
  'importExport.vklyuchitTypesThoughtsLinks': 'Include thought and link types',
  'importExport.vklyuchitAttachmentsFilesVnutriArchive':
    'Include attachments (files inside the archive)',
  'importExport.label.vklyuchitHronologicheskieKommentarii': 'Include chronological comments',
  'importExport.label.vklyuchitPodchinennyeThought': 'Include child thoughts',
  'importExport.glubinaPodchinennosti': 'Child depth (1..%1)',
  'importExport.chtoVklyuchitArchive': 'What to include in the archive',
  'importExport.willEksportirovanoThoughts': 'Thoughts to export: %1.',
  'importExport.title.exportEtnx': 'Export to .etnx',
  'importExport.label.eksportirovat': 'Export',
  'importExport.importirovatTypesThoughtsLinks': 'Import thought and link types',
  'importExport.importirovatAttachmentsFilesVnutriArchive':
    'Import attachments (files inside the archive)',
  'importExport.label.importirovatHronologicheskieKommentarii': 'Import chronological comments',
  'importExport.label.fileArchive': 'Archive file',
  'importExport.chtoImportirovat': 'What to import',
  'importExport.hintMergePolicy':
    'Import merges data with existing thoughts: by id, then by title, synonyms and structural parents; if several matches are found, a new thought is created. Divergences and skipped items are reported as warnings. Once started, the import cannot be cancelled; on error, changes are rolled back.',
  'importExport.title.importEtnx': 'Import from .etnx',
  'importExport.label.importirovat': 'Import',

  /**
   * Import progress and result (task 423a4288, Q17/Q11 of tech design
   * 6d4161de-1751-4a9a-992d-4042c55c07e1). Warning texts are built from the
   * machine `code` and `details` of `ImportSummary.warnings`; the code itself
   * is never shown to the user.
   */
  'import.targetLayer': 'Target layer: %1.',
  'import.progress.title': 'Import .etnx',
  'import.progress.file': 'File: %1',
  'import.progress.running': 'Import in progress…',
  'import.progress.done': 'Import completed.',
  'import.progress.failed': 'Import failed.',
  'import.progress.warningsTitle': 'Warnings: %1',
  'import.progress.noWarnings': 'No warnings.',
  'import.progress.barLabel': 'Import progress',
  'import.result.head': 'Import %1 completed; target layer — “%2”.',
  'import.result.counters':
    'Thoughts created: %1, updated: %2, reused: %3; links created: %4; attachments imported: %5; chronology entries added: %6; comments updated: %7; property values set: %8.',
  'import.result.extra':
    'Thought types created: %1, reused: %2; link types created: %3, reused: %4; properties created: %5, bindings: %6; publications created: %7, updated: %8; shelves created: %9, updated: %10.',
  'import.result.skipped':
    'Skipped: thoughts %1, duplicate links %2, chronology entries %3, chronology link targets %4, attachments %5, publication order items %6. See note texts and warnings for details.',
  'import.result.warnings': 'Warnings: %1',
  'import.result.moreWarnings': '… and %1 more.',
  'import.warning.propertyValueConflict':
    'Property value was not overwritten: in the network “%1”, in the archive “%2”.',
  'import.warning.activeConflict':
    'Active status was not changed: in the network “%1”, in the archive “%2”.',
  'import.warning.markedConflict':
    'Trash mark was not changed: in the network “%1”, in the archive “%2”.',
  'import.warning.typeNameMismatch':
    'Type matched by name: its local attributes were not overwritten and differ from the archive (in the network “%1”, in the archive “%2”).',
  'import.warning.propertyNameMismatch':
    'Property matched by name: its local attributes were not overwritten and differ from the archive (in the network “%1”, in the archive “%2”).',
  'import.warning.bindingNameMismatch':
    'Type-property binding matched by name: its local attributes were not overwritten and differ from the archive (in the network “%1”, in the archive “%2”).',
  'import.warning.chronologyLinkTargetSkipped':
    'Chronology entry skipped: its owner is link %1.',
  'import.warning.chronologyNoThoughtTarget':
    'Chronology entry skipped: it has no target thought.',
  'import.warning.linkIdCollision':
    'Archive link (%1) was created with a new ID: its ID is already taken by another link.',
  'import.warning.titleMatchAmbiguous':
    'Several thoughts matched by title — a new thought was created.',
  'import.warning.duplicateTitleInArchive':
    'Several thoughts in the archive share the same title — the second was created as a new thought.',
  'import.warning.typePropertyOverridesSkipped':
    'Type property overrides from the archive were not imported.',
  'import.warning.attachmentWithoutBinarySkipped':
    'Attachment skipped: its file is missing from the archive.',
  'import.warning.linkAttachmentSkipped':
    'Attachment on link %1 skipped: link attachments are not imported.',
  'import.warning.attachmentOwnerUnresolvedSkipped':
    'Attachment skipped: owner not found (type %1, id %2).',
  'import.warning.homeThoughtSkipped':
    'The archive home thought was not applied: the network HOME does not change.',
  'import.warning.commentTargetsLimitExceeded':
    'Chronology entry was imported in full although it has %1 target thoughts (limit %2).',
  'import.warning.idTombstoneRestored': 'Entity restored from the layer trash.',
  'import.warning.unknown': 'Import warning: %1.',

  // -- cloud -------------------------------------------------------------
  'cloud.hasPostoyannyyKommentariy': 'Has a permanent comment',
  'cloud.postoyannogoKommentariyaNo': 'No permanent comment',
  'cloud.hronologicheskihKommentariev': 'Chronological comments: %1',
  'cloud.attachments': 'Attachments: %1',

  // -- dateField ---------------------------------------------------------
  'dateField.placeholder.ggggMmDd': 'YYYY-MM-DD',
  'dateField.title.dateFormateGgggMmDd': 'Date in YYYY-MM-DD format',
  'dateField.title.selectDateKalendare': 'Select a date in the calendar',
  'dateField.title.clearDate': 'Clear date',

  // -- datePeriod --------------------------------------------------------
  'datePeriod.label.date': 'Date',
  'datePeriod.label.period': 'Period',
  'datePeriod.ariaLabel.rezhimDatesPeriod': 'Date or period mode',
  'datePeriod.label.withUkazaniemTime': 'Include time',
  'datePeriod.showUchityvatTimeSutok': 'Show and use the time of day',
  'datePeriod.dateStart': 'Start date',
  'datePeriod.dateOkonchaniya': 'End date',
  'datePeriod.timeStart': 'Start time',
  'datePeriod.timeOkonchaniya': 'End time',
  'datePeriod.datePeriod': 'Date/period',
  'datePeriod.label.ok': 'Apply',

  // -- emoji -------------------------------------------------------------
  'emoji.name.smilesEmotions': 'Smileys and emotions',
  'emoji.name.peopleBody': 'People and body',
  'emoji.name.animalsNature': 'Animals and nature',
  'emoji.name.foodDrinks': 'Food and drinks',
  'emoji.name.travelPlaces': 'Travel and places',
  'emoji.name.activities': 'Activities',
  'emoji.name.objects': 'Objects',
  'emoji.name.symbols': 'Symbols',
  'emoji.name.flags': 'Flags',

  // -- entityPicker ------------------------------------------------------
  'entityPicker.nichegoNotSelected': 'Nothing selected.',
  'entityPicker.addValue': 'Add value…',
  'entityPicker.selectTypeThought': 'Select thought type',
  'entityPicker.selectTypeLink': 'Select link type',
  'entityPicker.thoughts.selectThought': 'Select thought',
  'entityPicker.createNovyy': 'Create new “%1”',

  // -- etnimg ------------------------------------------------------------
  'etnimg.notSucceededOpenFileLinkRefVne':
    'Failed to open the file: the link is outside the comment field — the attachment owner is unknown.',
  'etnimg.notSucceededRazobratPathAttachment': 'Failed to parse the path in the attachment: %1',
  'etnimg.notSucceededOpenFileAttachments': 'Failed to open the attachment file: %1',
  'etnimg.attachmentLinkRefNotFoundOwnerKommentariya':
    'No attachment at this link was found for the comment owner.',

  // -- filter ------------------------------------------------------------
  'filter.label.contains': 'contains',
  'filter.label.equal': 'equals',
  'filter.label.inList': 'in list',
  'filter.label.notList': 'not in list',
  'filter.label.zapolneno': 'is set',
  'filter.label.notZapolneno': 'is not set',
  'filter.label.greater': 'greater than',
  'filter.label.less': 'less than',
  'filter.label.notEqual': 'does not equal',
  'filter.label.containsLyuboy': 'contains any of',
  'filter.label.containsAll': 'contains all of',
  'filter.notContainsNiOdnogo': 'contains none of',
  'filter.label.byTitle': 'by title',
  'filter.label.byDateCreate': 'by creation date',
  'filter.label.byProsmotru': 'by view',
  'filter.label.byDateChanges': 'by modification date',
  'filter.label.asc': 'ascending',
  'filter.label.desc': 'descending',
  'filter.eq.equal': 'equals',
  'filter.ne.notEqual': 'does not equal',
  'filter.parents.parents': 'Parents',
  'filter.children.children': 'Children',
  'filter.attachments.hasAttachments': 'Has attachments',
  'filter.chronology.hasDnevnikovyeRecords': 'Has diary entries',
  'filter.comment.hasKommentariy': 'Has a comment',
  'filter.tasks.hasTasks': 'Has tasks',
  'filter.reminders.hasReminders': 'Has a reminder',
  'filter.reminder_at.dateReminder': 'Reminder date',
  'filter.active.active': 'Active status',
  'filter.trashed.markedDelete': 'Marked for deletion',
  'filter.keywords.findSlova': 'Find words',
  'filter.author.avtor': 'Author',
  'filter.editor.editor': 'Editor',
  'filter.created_at.dateCreate': 'Creation date',
  'filter.updated_at.dateChanges': 'Modification date',
  'filter.properties.hasProperties': 'Has properties',
  'filter.targets.targetsRecords': 'Entry targets',
  'filter.record_time.periodRecords': 'Entry period',
  'filter.record_title.titleRecords': 'Entry title',
  'filter.record_body.textRecords': 'Entry text',
  'filter.record_author.avtorRecords': 'Entry author',
  'filter.record_editor.editorRecords': 'Entry editor',
  'filter.record_tasks.hasTasks': 'Has tasks',
  'filter.occurred_at.timeEvents': 'Event time',
  'filter.action.typeActions': 'Action type',
  'filter.entity_type.vidSuschnosti': 'Entity kind',
  'filter.entity_title.titleSuschnosti': 'Entity title',
  'filter.entity_id.suschnost': 'Entity',
  'filter.user.avtorEvents': 'Event author',
  'filter.name.nameAttachments': 'Attachment name',
  'filter.kind.vidAttachments': 'Attachment kind',
  'filter.mime_type.mimePodtip': 'MIME subtype',
  'filter.owner.owners': 'Owners',
  'filter.size.razmer': 'Size',
  'filter.valueNotTrebuetsya': 'value is not required',
  'filter.groupNotObyazanaImetRovnoOdnogo':
    'the “not” group must have exactly one child (currently %1)',
  'filter.operandUnavailableProfile': 'operand “%1” is unavailable in profile “%2”',
  'filter.operatorUnavailableOperandaProfile':
    'operator “%1” is unavailable for operand “%2” in profile “%3”',
  'filter.viewNotSootvetstvuetProfilyu': 'The view does not match profile “%1”: %2',
  'filter.sohranennoeOpredelenieViewNotChitaetsyaNeizvestnyy':
    'the saved view definition cannot be read (unknown operand or operator) — conditions are not shown',
  'filter.sohranennoeOpredelenieViewPovrezhdenoNotChitaetsya':
    'the saved view definition is corrupted and cannot be read',
  'filter.conditionPropertyNotRaspoznanoOtbrosheno':
    'the property condition was not recognized and was dropped',
  'filter.conditionPropertyOtbroshenoPropertiesGreaterNo':
    'the condition on property “%1” was dropped: the property no longer exists in the network',
  'filter.sortProsmotruEditorNotVyrazhaetsyaKey':
    'the “by view” sort cannot be expressed in the editor — the key is not shown',
  'filter.not_contains.notContains': 'does not contain',
  'filter.gte.greaterEqual': 'greater than or equal',
  'filter.lte.lessEqual': 'less than or equal',
  'filter.between.between': 'between',
  'filter.not_between.notBetween': 'not between',
  'filter.in.in': 'in',
  'filter.not_in.not': 'not in',
  'filter.any_of.lyuboy': 'any of',
  'filter.all_of.all': 'all of',
  'filter.none_of.niOdnogo': 'none of',
  'filter.matches.hasSlova': 'has words',
  'filter.in_hierarchy.inIerarhii': 'in hierarchy',
  'filter.not_in_hierarchy.notIerarhii': 'not in hierarchy',
  'filter.has.imeetProperty': 'has property',
  'filter.not_has.notImeetProperty': 'does not have property',

  // -- filterDiagnostics -------------------------------------------------
  'filterDiagnostics.groupPustaDobavteConditionGroup':
    'the group is empty — add a condition or a group',
  'filterDiagnostics.conditionsTrebuyutOdnovremennogoZapolnenoNotZapolneno':
    'conditions require both “is set” and “is not set” — no thought will match',
  'filterDiagnostics.nizhnyayaGranicaDiapazonaNotLessVerhney':
    'the lower bound is not less than the upper bound — no thought will match',
  'filterDiagnostics.editZamenitSohranennoeOpredelenie':
    '%1. Editing will replace the saved definition.',
  'filterDiagnostics.value': 'value “%1”',
  'filterDiagnostics.deleted': '%1 deleted',
  'filterDiagnostics.linkTypesEmpty': 'no link types selected — the condition does not apply',
  /**
   * Core diagnostics and unresolved tokens — text by machine-readable
   * `code`/`reason` (ADR daab6ac4, §4): the server `message` is English and
   * never shown; `filterIssueReason` appends the name/value/date.
   */
  'filterDiagnostics.server.entityDeleted':
    'a condition entity was deleted from the network — the view cannot be applied',
  'filterDiagnostics.server.propertyDetached':
    'the property is no longer part of this type’s property set',
  'filterDiagnostics.server.unknown': 'the condition is no longer applicable',
  'filterDiagnostics.server.tokenUnknown': 'token “%1” could not be resolved',
  'filterDiagnostics.server.tokenTimeContext': 'token “%1” requires a thought context',
  'filterDiagnostics.server.tokenIncompatible':
    'the operation is incompatible with the condition value type',
  'filterDiagnostics.server.tokenUnknownProperty':
    'the property was not found in the network registry',
  'filterDiagnostics.server.tokenEmptyValue': 'the value cannot be parsed as a date',
  'filterDiagnostics.server.tokenUnresolved': 'condition “%1” could not be resolved',

  // -- filterEditor ------------------------------------------------------

  // -- filterFooter ------------------------------------------------------
  'filterFooter.clickTextToPereytiRowOshibkoy': 'Click the text to jump to the row with the error',
  'filterFooter.title.writeSettingsView': 'Save view settings',
  'filterFooter.placeholder.nameView': 'view name',
  'filterFooter.ariaLabel.nameView': 'View name',
  'filterFooter.viewChangedMomentaSave': 'the view has changed since it was saved',
  'filterFooter.title.applyView': 'Apply view',
  'filterFooter.title.clearConditionsView': 'Clear view conditions',

  // -- filterForm --------------------------------------------------------
  'filterForm.klyuchevyeSlova': 'Keywords',
  'filterForm.schetVod': 'report* -draft*',
  'filterForm.label.naimenovanie': 'title',
  'filterForm.label.synonyms': 'synonyms',
  'filterForm.label.kommentariy': 'comment',
  'filterForm.roditelskieThought': 'Parent thoughts',
  'filterForm.conditionProperty': '+ property condition',
  'filterForm.property': '— property —',
  'filterForm.placeholder.yyyyMmDdTokenToday7d': 'YYYY-MM-DD or a token ($today+7d)…',
  'filterForm.label.notVazhno': 'any',
  'filterForm.vklyuchayaMarkedDelete': 'Including marked for deletion',
  'filterForm.trash': 'Basket',
  'filterForm.dopolnitelno': 'Additional',
  'filterForm.hasValueProperties': 'Has property value',
  'filterForm.hasHronologiya': 'Has chronology',
  'filterForm.onlyAktualnye': 'Only active',
  'filterForm.yes.aktualnye': 'active',
  'filterForm.no.notAktualnye': 'inactive',
  'filterForm.avtorEditor': 'Author / Editor',
  'filterForm.placeholder.yyyyMmDdToken': 'YYYY-MM-DD or a token…',
  'filterForm.from': 'from',
  'filterForm.to': 'to',
  'filterForm.label.created': 'Created',
  'filterForm.label.changed': 'Changed',
  'filterForm.dates': 'Dates',

  // -- filterPanel -------------------------------------------------------
  'filterPanel.hidePanelView': 'Hide view panel',
  'filterPanel.showPanelView': 'Show view panel',

  // -- filterPhrase ------------------------------------------------------
  'filterPhrase.withoutTitle': 'untitled',
  'filterPhrase.withoutName': 'unnamed',
  'filterPhrase.title.inImenah': 'in names',
  'filterPhrase.comment.inKommentarii': 'in comment',
  'filterPhrase.diary.inDnevnikah': 'in diaries',
  'filterPhrase.in.inSelection': 'in selection',
  'filterPhrase.not_in.notSelection': 'not in selection',
  'filterPhrase.all_in.allSelection': 'all in selection',
  'filterPhrase.and.and': ' AND ',
  'filterPhrase.or.or': ' OR ',
  'filterPhrase.not.not': 'NOT ',
  'filterPhrase.d': 'd',
  'filterPhrase.w': 'w',
  'filterPhrase.mo': 'mo',
  'filterPhrase.g': 'y',
  'filterPhrase.ch': 'h',
  'filterPhrase.min': 'min',
  'filterPhrase.oblastiNotSelected': 'no areas selected',
  'filterPhrase.and': ' and ',
  'filterPhrase.andMore': '%1 and %2 more',
  'filterPhrase.byVsemLinks': ' (all links)',
  'filterPhrase.linkTypes': ' (by link types: %1)',
  'filterPhrase.untypedLink': 'untyped link',
  'filterPhrase.linkTypesEmpty': ' (no link types selected)',
  'filterPhrase.link': ' (links: %1)',
  'filterPhrase.desc': '%1 (desc)',
  'filterPhrase.sort': 'sort: %1',

  // -- filterSort --------------------------------------------------------
  'filterSort.obratnayaStorona': '%1 · reverse side',
  'filterSort.orderPrimeneniyaOrderChipov': '%1 · %2 · application order — chip order',
  'filterSort.title.keySort': 'Sort key',
  'filterSort.placeholder.searchFields': 'Search field…',
  'filterSort.label.fieldsView': 'View fields',
  'filterSort.label.propertiesNetwork': 'Network properties',
  'filterSort.napravlenieClickToChange': 'direction: %1 — click to change',
  'filterSort.title.removeKeySort': 'Remove sort key',
  'filterSort.title.addKeySort': 'Add sort key',

  // -- filterSubquery ----------------------------------------------------
  'filterSubquery.withoutConditions': 'no conditions',
  'filterSubquery.not': 'NOT (%1)',
  'filterSubquery.clickToOpenSelectionModalnomLayer':
    '%1\n\nclick to open the selection in a modal layer',
  'filterSubquery.title.removeSelectionValues': 'Remove the selection from the value',
  'filterSubquery.selection': 'Selection',
  'filterSubquery.label.gotovo': 'Done',
  'filterSubquery.changePropertyRows': 'Change the row property?',
  'filterSubquery.inRowSobranaPodSelectionSmene':
    'The row contains a sub-selection — it will be reset when the property changes.',
  'filterSubquery.label.list': 'List',
  'filterSubquery.title.perechislitValuesRow': 'List the values in the row',
  'filterSubquery.sobratPodSelectionModalnomLayer': 'Build a sub-selection in a modal layer',
  'filterSubquery.ariaLabel.vidValuesConditions': 'Condition value kind',
  'filterSubquery.changeVidValues': 'Change the value kind?',
  'filterSubquery.inRowSobranaPodSelectionPerehode':
    'The row contains a sub-selection — it will be reset when switching to the list.',

  // -- filterTokens ------------------------------------------------------
  'filterTokens.thoughtKontekstView': 'view context thought',
  'filterTokens.titleThoughtKonteksta': 'context thought title',
  'filterTokens.synonymsThoughtOdnoyStrokoy': 'thought synonyms on one line',
  'filterTokens.typeThoughtKonteksta': 'context thought type',
  'filterTokens.activeThoughtKonteksta': 'context thought activity',
  'filterTokens.avtorThoughtKonteksta': 'context thought author',
  'filterTokens.lastEditorThought': 'last thought editor',
  'filterTokens.dateCreateThought': 'thought creation date',
  'filterTokens.dateChangesThought': 'thought modification date',
  'filterTokens.valueProperties': '%1%2 — value of property “%3”, %4',
  'filterTokens.label.todaySegodnya': '$today — today',
  'filterTokens.section.globalnye': 'Global',
  'filterTokens.label.nowCurrentMoment': '$now — current moment',
  'filterTokens.fieldsThought': 'Thought fields',
  'filterTokens.label.userCurrentUser': '$user — current user',
  'filterTokens.header.tokensKonteksta': 'Context tokens',

  // -- filterTree --------------------------------------------------------
  'filterTree.title.sravnenie': 'Comparison',
  'filterTree.title.state': 'State',
  'filterTree.title.slova': 'Words',
  'filterTree.title.property': 'Property',
  'filterTree.currentDen': 'current day',
  'filterTree.proshlyyDen': 'previous day',
  'filterTree.sleduyuschiyDen': 'next day',
  'filterTree.currentWeek': 'current week',
  'filterTree.proshlayaWeek': 'previous week',
  'filterTree.sleduyuschayaWeek': 'next week',
  'filterTree.currentMonth': 'current month',
  'filterTree.proshlyyMonth': 'previous month',
  'filterTree.sleduyuschiyMonth': 'next month',
  'filterTree.currentYear': 'current year',
  'filterTree.proshlyyYear': 'previous year',
  'filterTree.sleduyuschiyYear': 'next year',
  'filterTree.label.zadatVruchnuyu': 'Set manually…',
  'filterTree.operands.harakteristiki': 'Characteristics',
  'filterTree.allConditions': 'all conditions (AND)',
  'filterTree.lyuboeConditions': 'any condition (OR)',
  'filterTree.and': 'AND',
  'filterTree.or': 'OR',
  'filterTree.chronicle_record.recordsDnevnika': 'diary entries',
  'filterTree.activity.events': 'events',
  'filterTree.attachment.attachments': 'attachments',
  'filterTree.publication.publication': 'publications',
  'filterTree.showUsloviyam': 'Show %1 by conditions:',
  'filterTree.podSelection': 'sub-selection (%1)',
  'filterTree.kornevuyuGroupPerenositCannot': 'The root group cannot be moved',
  'filterTree.ishodnoeConditionNotFound': 'Source condition not found',
  'filterTree.groupPriemnikNotFound': 'Target group not found',
  'filterTree.groupCannotVlozhitSamuSebyaIts':
    'A group cannot be nested into itself or its descendant',
  'filterTree.fromGroupsNotCannotRemoveEdinstvennoe':
    'The only condition cannot be removed from a NOT group',
  'filterTree.inGroupNotCanVlozhitOnly': 'Only one condition can be nested into a NOT group',
  'filterTree.moveNevozmozhen': 'Move is not possible',
  'filterTree.copyImpossible': 'Copy is not possible',
  'filterTree.pereytiRowOshibkoy': 'Go to the row with the error',
  'filterTree.expandGroup': 'Expand group',
  'filterTree.collapseGroup': 'Collapse group',
  'filterTree.title.konnekciyaGroups': 'Group connection',
  'filterTree.label.not': 'NOT',
  'filterTree.unsetNotGroups': 'Clear group negation',
  'filterTree.otricatGroup': 'Negate group',
  'filterTree.notKornevoyGroupsNotPredlagaetsya': 'Negating the root group is not offered',
  'filterTree.title.deleteGroup': 'Delete group',
  'filterTree.groupConditions': 'Condition group',
  'filterTree.conditionView': 'View condition',
  'filterTree.peretaschitConditionGroup': 'Drag a condition or group',
  'filterTree.label.condition': '+ condition',
  'filterTree.label.group': '+ group',
  'filterTree.title.chtoSelect': 'What to select',
  'filterTree.title.chto': 'What',
  'filterTree.placeholder.searchProperties': 'Search property…',
  'filterTree.title.operatorConditions': 'Condition operator',
  'filterTree.title.operator': 'Operator',
  'filterTree.title.deleteCondition': 'Delete condition',
  'filterTree.zadayteValue': 'set a value',
  'filterTree.vidzhetValuesSleduyuschayaZadachaEditor': 'Value widget — the next editor task',
  'filterTree.nichegoNotFound': 'nothing found',
  'filterTree.ariaLabel.searchList': 'Search in list',

  // -- filterValue -------------------------------------------------------
  'filterValue.label.file': 'File',
  'filterValue.label.linkRef': 'Link',
  'filterValue.type.type': 'type',
  'filterValue.string.line': 'string',
  'filterValue.date.date': 'date',
  'filterValue.thisConditionNotPrinimaetItsValue':
    'This condition does not accept %1: its value has a different kind',
  'filterValue.parents': 'parents',
  'filterValue.children': 'children',
  'filterValue.attachments': 'attachments',
  'filterValue.dnevnikovyhRecords': 'diary entries',
  'filterValue.values': 'values',
  'filterValue.header.opory': 'Anchors',
  'filterValue.ariaLabel.valuePredikata': 'Predicate value',
  'filterValue.ariaLabel.valueConditions': 'Condition value',
  'filterValue.placeholder.addProperty': 'Add property…',
  'filterValue.optionsHeader.values': 'Values',
  'filterValue.placeholder.slova': 'words…',
  'filterValue.tochnayaDate': 'Exact date',
  'filterValue.otnositelnyeDates': 'RELATIVE DATES',
  'filterValue.sdvigOpory': 'Anchor offset: +30, −30 or 0',
  'filterValue.title.resetSegodnya': 'Reset to “today, 0”',
  'filterValue.label.d': 'd',
  'filterValue.label.w': 'w',
  'filterValue.label.mo': 'mo',
  'filterValue.label.year': 'y',
  'filterValue.label.chas': 'h',
  'filterValue.label.min': 'min',
  'filterValue.removeValuesConditions': 'Remove from the condition value',
  'filterValue.placeholder.select': 'select…',
  'filterValue.label.byStrukture': 'by structure',
  'filterValue.label.byVsemLinks': 'by all links',
  'filterValue.label.byVydelennymTipamSvyazey': 'by selected link types',
  'filterValue.label.linkWithoutType': 'Untyped link',
  'filterValue.placeholder.linkType': 'link type…',
  'filterValue.ariaLabel.rezhimObhodaIerarhii': 'Hierarchy traversal mode',

  // -- hoverPreview ------------------------------------------------------
  'hoverPreview.with': 'From %1 · To %2',
  'hoverPreview.networkUnavailableKommentariyNotRead':
    'Network unavailable — the comment cannot be read.',
  'hoverPreview.thoughtUnavailableNetwork': 'The thought is unavailable in this network.',
  'hoverPreview.notSucceededReadKommentariiNetwork': 'Failed to read comments of this network.',

  // -- imagePreview ------------------------------------------------------
  'imagePreview.notSucceededUzhatImageLimitIcon': 'failed to shrink the image to the icon limit',

  // -- keymap ------------------------------------------------------------

  // -- layerResync -------------------------------------------------------
  'layerResync.notSucceededFindKornevuyuThoughtNetwork':
    'Failed to find the root thought of this network.',

  // -- lockGuard ---------------------------------------------------------
  'lockGuard.notSucceededPostavitZahvat': 'Failed to set the lock: %1',
  'lockGuard.redaktiruetFieldsZablokirovany': '%2 is editing %1 — fields are locked.',
  'lockGuard.etuThought': 'this thought',
  'lockGuard.etuLink': 'this link',
  'lockGuard.etotTypeThought': 'this thought type',
  'lockGuard.etotTypeLink': 'this link type',
  'lockGuard.thisProperty': 'this property',
  'lockGuard.etoVlozhenie': 'this attachment',
  'lockGuard.etotKommentariy': 'this comment',
  'lockGuard.obekt': 'an object',

  // -- metadata ----------------------------------------------------------
  'metadata.avtorCreate': 'Created by',
  'metadata.lastEditor': 'Last editor',
  'metadata.willPrisvoenSohranenii': 'will be assigned on save',
  'metadata.clickToVydelit': 'Click to select',
  'metadata.copyIdBuferObmena': 'Copy ID to clipboard',
  'metadata.idSkopirovan': 'ID copied.',
  'metadata.edit': '(edited: %1)',
  'metadata.dateEditHint': 'Double-click to edit the date',
  'metadata.dateNotFuture': 'The date cannot be in the future.',
  'metadata.dateEarlierThanCreated': 'The modification date cannot be earlier than the creation date.',

  // -- calendar ----------------------------------------------------------
  'calendar.pn': 'Mon',
  'calendar.vt': 'Tue',
  'calendar.sr': 'Wed',
  'calendar.cht': 'Thu',
  'calendar.pt': 'Fri',
  'calendar.sb': 'Sat',
  'calendar.vs': 'Sun',
  'calendar.yanvar': 'January',
  'calendar.fevral': 'February',
  'calendar.mart': 'March',
  'calendar.aprel': 'April',
  'calendar.may': 'May',
  'calendar.iyun': 'June',
  'calendar.iyul': 'July',
  'calendar.avgust': 'August',
  'calendar.sentyabr': 'September',
  'calendar.oktyabr': 'October',
  'calendar.noyabr': 'November',
  'calendar.dekabr': 'December',
  'calendar.yanv': 'Jan',
  'calendar.fev': 'Feb',
  'calendar.mar': 'Mar',
  'calendar.apr': 'Apr',
  'calendar.may2': 'May',
  'calendar.iyun2': 'Jun',
  'calendar.iyul2': 'Jul',
  'calendar.avg': 'Aug',
  'calendar.sen': 'Sep',
  'calendar.okt': 'Oct',
  'calendar.noya': 'Nov',
  'calendar.dek': 'Dec',
  'calendar.title.selectMonth': 'Select month',
  'calendar.title.editYear': 'Edit year',
  'calendar.title.predyduschiyMonth': 'Previous month',
  'calendar.title.pereytiTekuscheyDate': 'Go to the current date',
  'calendar.title.sleduyuschiyMonth': 'Next month',
  'calendar.ariaLabel.year': 'Year',
  'calendar.title.month': 'Month',
  'calendar.week': 'Week %1: %2 — %3',
  'calendar.marker.records': 'Records',
  'calendar.marker.plans': 'Tasks and reminders',
  'calendar.marker.facts': 'Date facts and date links',
  'calendar.marker.overdue': 'Overdue tasks',
  /** Day content popup (refinement 2026-11-19, item 7). */
  'calendar.dayInfo.title': 'Day content %1',
  'calendar.dayInfo.records': 'Entries',
  'calendar.dayInfo.tasks': 'Tasks',
  'calendar.dayInfo.reminders': 'Reminders',
  'calendar.dayInfo.facts': 'Dates and facts',
  'calendar.dayInfo.overdue': 'Overdue',

  // -- periodEditor ------------------------------------------------------
  'periodEditor.label.today1dZavtra': '$today+1d — tomorrow',
  'periodEditor.label.today1dVchera': '$today-1d — yesterday',
  'periodEditor.label.weekstartStartWeek': '$weekStart — start of week',
  'periodEditor.label.weekendEndWeek': '$weekEnd — end of week',
  'periodEditor.weekstart1wStartProshloyWeek': '$weekStart-1w — start of last week',
  'periodEditor.weekstart1wStartBuduscheyWeek': '$weekStart+1w — start of next week',
  'periodEditor.label.monthstartStartMonth': '$monthStart — start of month',
  'periodEditor.label.monthendEndMonth': '$monthEnd — end of month',
  'periodEditor.monthstart1moStartProshlogoMonth': '$monthStart-1mo — start of last month',
  'periodEditor.monthend1moEndBuduschegoMonth': '$monthEnd+1mo — end of next month',
  'periodEditor.label.yearstartStartYear': '$yearStart — start of year',
  'periodEditor.label.yearendEndYear': '$yearEnd — end of year',
  'periodEditor.yearstart1yStartProshlogoYear': '$yearStart-1y — start of last year',
  'periodEditor.yearend1yEndBuduschegoYear': '$yearEnd+1y — end of next year',
  'periodEditor.label.today7dViaWeek': '$today+7d — in a week',
  'periodEditor.label.today7dWeekBack': '$today-7d — a week ago',
  'periodEditor.label.today30dViaMonth': '$today+30d — in a month',
  'periodEditor.label.today30dMonthBack': '$today-30d — a month ago',
  'periodEditor.notTokenPeriodDostupnyTodayNow':
    '“%1” is not a period token: $today/$now, $weekStart/$weekEnd, $monthStart/$monthEnd, $yearStart/$yearEnd and arithmetic ±Nd/±Nw/±Nmo/±Ny are available (legacy dotted spellings are accepted; $thought.* tokens require a thought context).',
  'periodEditor.by': 'to %1',
  'periodEditor.with': 'from %1',
  'periodEditor.tokensDatesFieldOtklyuchenyEnterDate':
    'Date tokens are disabled in this field — specify a date.',
  'periodEditor.ozhidaetsyaGgggMmDdPolnyyIso':
    '“%1” — expected YYYY-MM-DD, a full ISO instant or a token ($today/$now, week/month/year boundaries ± arithmetic).',
  'periodEditor.periodNotZadan': 'Period not set',
  'periodEditor.label.dateTime': 'Date and time',
  'periodEditor.label.diapazon': 'Range',
  'periodEditor.label.presety': 'Presets',
  'periodEditor.label.segodnya': 'today',
  'periodEditor.label.seychas': 'now',
  'periodEditor.label.startWeek': 'start of week',
  'periodEditor.label.endWeek': 'end of week',
  'periodEditor.label.startMonth': 'start of month',
  'periodEditor.label.endMonth': 'end of month',
  'periodEditor.label.startYear': 'start of year',
  'periodEditor.label.endYear': 'end of year',
  'periodEditor.label.years': 'years',
  'periodEditor.ariaLabel.rezhimPeriod': 'Period mode',
  'periodEditor.rezhimPeriodPresetyDates': 'Period mode: presets or dates',
  'periodEditor.ggggMmDdToday': 'YYYY-MM-DD or $today…',
  'periodEditor.header.tokens': 'Tokens',
  'periodEditor.date': '%1 — date',
  'periodEditor.time': '%1 — time',
  'periodEditor.timeOptional': '%1 — time (optional)',
  'periodEditor.title.editPeriod': 'Edit period',
  'periodEditor.title.clearPeriod': 'Clear period',
  'periodEditor.uchityvatTime': 'Include time',
  'periodEditor.start': 'Start',
  'periodEditor.end': 'End',
  'periodEditor.bazovyyPreset': '%1 — base preset',
  'periodEditor.smeschenieCanOtricatelnoe': '%1 — offset (may be negative)',
  'periodEditor.edinicaSmescheniya': '%1 — offset unit',
  'periodEditor.header.bazovyePresety': 'Base presets',
  'periodEditor.showListPresetov': 'Show preset list',

  // -- propertyList ------------------------------------------------------
  'propertyList.url.urlSaytFile': 'URL (website or file)',
  'propertyList.linkRefThoughtLegacyUnavailable': 'thought link (legacy, unavailable)',
  'propertyList.cross_network_ref.krossSetevayaLinkRef': 'cross-network link',
  'propertyList.publication.publication': 'publication',
  'propertyList.unasledovano': 'inherited',
  'propertyList.connected': 'attached',
  'propertyList.link': 'link (%1 - %2)',
  'propertyList.propertyAlreadyNasleduetsyaThisTipomPredka':
    'The property is already inherited by this type from an ancestor',
  'propertyList.thisNameStoronyPropertiesLinkAlready':
    'This link-property side name is already attached — the other (reverse) name can be attached.',
  'propertyList.propertyAlreadyConnectedEtomuTipu': 'The property is already attached to this type',

  // -- events ------------------------------------------------------------
  'events.createdThought': 'thought created',
  'events.changedThought': 'thought changed',
  'events.deletedThought': 'thought deleted',
  'events.changedOrderThoughts': 'thought order changed',
  'events.changedOrderProperties': 'property order changed',
  'events.createdLink': 'link created',
  'events.changedLink': 'link changed',
  'events.deletedLink': 'link deleted',
  'events.createdTypeThoughts': 'thought type created',
  'events.changedTypeThoughts': 'thought type changed',
  'events.deletedTypeThoughts': 'thought type deleted',
  'events.createdTypeLinks': 'link type created',
  'events.changedTypeLinks': 'link type changed',
  'events.deletedTypeLinks': 'link type deleted',
  'events.addedPropertyType': 'type property added',
  'events.changedPropertyType': 'type property changed',
  'events.deletedPropertyType': 'type property deleted',
  'events.addedProperty': 'property added',
  'events.changedProperty': 'property changed',
  'events.deletedProperty': 'property deleted',
  'events.addedKommentariy': 'comment added',
  'events.changedKommentariy': 'comment changed',
  'events.deletedKommentariy': 'comment deleted',
  'events.addedAttachment': 'attachment added',
  'events.changedAttachment': 'attachment changed',
  'events.deletedAttachment': 'attachment deleted',
  'events.uAttachmentsAddedOwner': 'attachment owner added',
  'events.uAttachmentsUnsetOwner': 'attachment owner removed',
  'events.changedNetwork': 'network changed',
  'events.networkDeleted': 'network deleted',
  'events.addedMemberNetwork': 'network member added',
  'events.memberPokinulNetwork': 'member left the network',
  'events.changedRolMember': 'member role changed',
  'events.memberPodklyuchilsya': 'member connected',
  'events.memberOtklyuchilsya': 'member disconnected',
  'events.memberSmenilFocus': 'member changed focus',
  'events.obnovlenySettings': 'settings updated',
  'events.obnovlenaSortZon': 'zone sort updated',
  'events.obnovlenOrderZony': 'zone order updated',
  'events.obnovlenProsmotr': 'view updated',
  'events.savedView': 'view saved',
  'events.changedView': 'view changed',
  'events.deletedView': 'view deleted',
  'events.obnovlenyZakreplennye': 'pinned items updated',
  'events.mergedLayer': 'layer merged',
  'events.zahvachenObekt': 'object locked',
  'events.unsetZahvat': 'lock removed',
  'events.sbroshenZahvat': 'lock reset',
  'events.addedViewType': 'type view added',
  'events.changedViewType': 'type view changed',
  'events.deletedViewType': 'type view deleted',
  'events.ispolnenView': 'view executed',
  'events.addedViewThought': 'thought view added',
  'events.changedViewThought': 'thought view changed',
  'events.deletedViewThought': 'thought view deleted',
  'events.changedPublication': 'publication changed',
  'events.changedOrderPublication': 'publication order changed',
  'events.changedIsklyucheniyaPublication': 'publication exclusions changed',
  'events.publicationPeresobrana': 'publication rebuilt',
  'events.publicationTrash': 'publication in basket',
  'events.publicationRestored': 'publication restored',
  'events.publicationDeleted': 'publication deleted',
  'events.changedShelf': 'shelf changed',
  'events.shelfDeleted': 'shelf deleted',
  'events.reminderChanged': 'reminder changed',
  'events.incomingLink': 'Incoming links',
  'events.outgoingLink': 'Outgoing links',
  'events.copy': '%1 (copy)',
  'events.copy2': '%1 (copy %2)',
  'events.b': 'B',
  'events.kb': 'KB',
  'events.mb': 'MB',
  'events.gb': 'GB',
  'events.tb': 'TB',
  'events.base': 'Base',

  // -- savedFilters ------------------------------------------------------
  'savedFilters.title.deleteSettingsView': 'Delete view settings',
  'savedFilters.title.selectSohranennyyView': 'Select a saved view',
  'savedFilters.enterNameView': 'Enter a view name',
  'savedFilters.saveView': 'Save view',
  'savedFilters.viewSaved': 'View “%1” saved',
  'savedFilters.viewTakimNameNotFound': 'No view with this name found',
  'savedFilters.deleteView': 'Delete view',
  'savedFilters.deleteSohranennyyView': 'Delete saved view “%1”?',
  'savedFilters.pereimenovatView': 'Rename view',
  'savedFilters.name': 'Name',
  'savedFilters.copyView': 'Copy view',

  // -- suggest -----------------------------------------------------------
  'suggest.poslednieValues': 'Recent values',

  // -- thoughtCloud ------------------------------------------------------
  'thoughtCloud.thoughtNahoditsyaTrashClickDeleteRestore':
    'The thought is in the basket. Click to delete/restore',
  'thoughtCloud.thoughtOtherNetwork': 'Thought from another network: %1',
  'thoughtCloud.removeValues': 'Remove from value',

  // -- userSelect --------------------------------------------------------
  'userSelect.neizvestnyyMember': 'unknown member',
  'userSelect.lyuboy': 'any',

  // -- main --------------------------------------------------------------
  'main.notSucceededZapustitPrilozhenie': 'Failed to start the application.',

  // -- pinned ------------------------------------------------------------
  'pinned.title.zakreplennyeThought': 'Pinned thoughts',
  'pinned.pinCanNotMoreThoughtsFirst':
    'No more than %1 thoughts can be pinned. First unpin extra thoughts from the pinned panel.',
  'pinned.notSucceededEditZakreplennye': 'Failed to change pinned items: %1',
  'pinned.zakrepiteThought': 'pin a thought',
  'pinned.zakreplennyeSkryty': 'pinned hidden',
  'pinned.ostalnyeZakreplennye': 'Other pinned',

  // -- about -------------------------------------------------------------
  'about.inZaycevAkaNerkuda': '© 2026 V. Zaytsev (aka Nerkuda)',
  'about.label.novoeVersion': "What's new in the version",
  'about.label.sobrannyeRelizy': 'Built releases',
  'about.label.textLicenzii': 'License text',
  'about.version': 'Version …',
  'about.theEndlessThoughtNetworkSelfHosted':
    'The Endless Thought Network — self-hosted thought graph',
  'about.licenziya': '%1 · License %2',
  'about.title.oProgramme': 'About',
  'about.version2': 'Version %1',
  'about.serverNoPodklyucheniya': 'Server: no connection',
  'about.server': 'server',
  'about.serverVersion': 'Server: %1 · version %2',

  // -- activity ----------------------------------------------------------
  'activity.label.views': 'Views…',
  'activity.conditionPrezhnegoViewNotVyrazhaetsyaProfilem':
    'A condition of the previous view cannot be expressed by the “Events” profile and was dropped: %1.',
  'activity.forThisTypeLinkMoreNo':
    'This link type has no property in the registry yet — editing is not possible.',
  'activity.openPropertyLink': 'Open link property',
  'activity.suschnostDeletedUnavailableSnapshotLog':
    'The entity is deleted or unavailable. Snapshot from the log:',
  'activity.name.action': 'Action',
  'activity.name.title': 'Title',
  'activity.name.kogda': 'When',
  'activity.name.layer': 'Layer',
  'activity.name.idSuschnosti': 'entity id',
  'activity.title.snapshotEvents': 'Event snapshot',
  'activity.title.collapseLogDates': 'Roll the log up to a date',
  'activity.deletedRecords': 'Records deleted: %1.',
  'activity.deletedOstavleno': 'Deleted %1, kept %2.',
  'activity.title.obrezatLogDates': 'Truncate the log to a date',
  'activity.buttonLabel.obrezat': 'Truncate',
  'activity.allRecordsLogDatesWillZatronuty': 'All log records up to this date will be affected.',
  'activity.label.dateVklyuchitelno': 'Date (inclusive)',
  'activity.operationNeobratimaRecordsWillDeletedWithout':
    'The operation is irreversible — records will be deleted without the possibility of recovery.',
  'activity.allRecordsLogAktivnostiVybrannoyDates':
    '%1 all activity log records up to the selected date? The action is irreversible.',
  'activity.label.typeThought': 'thought type',
  'activity.label.typeLink': 'link type',
  'activity.label.property': 'property',
  'activity.label.attachment': 'attachment',
  'activity.label.layer': 'layer',

  // -- chrono ------------------------------------------------------------
  'chrono.dateTitle.periodDnevnikovoyRecords': 'Diary entry period',
  'chrono.title.actionsDnevnikovoyRecord': 'Diary entry actions',
  'chrono.title.unsetPrivyazku': 'Unlink',
  'chrono.name.moiRecordsZaWeek': 'My entries for the week',
  'chrono.name.recordsZaDney': 'Entries for 30 days',
  'chrono.record': 'Entry',
  'chrono.header.naydennyeRecords': 'Matching entries',
  'chrono.title.searchZapisyam': 'Search entries',
  'chrono.slovaViaProbelAllObyazatelnyLyubye':
    'Space-separated words, all required; * matches any characters; -word excludes. The condition searches an entry in two ways (OR): by the entry body and title, and by target thoughts in the selected areas. The “Matching entries” hint opens an entry by navigating (period from the entry, scrolling and highlighting).',
  'chrono.label.firstStarye': 'Oldest first',
  'chrono.label.firstNovye': 'Newest first',
  'chrono.ariaLabel.napravlenieSort': 'Sort direction',
  'chrono.label.thought': '+ thought',

  // -- history -----------------------------------------------------------
  'history.noPredyduschihThoughts': 'no previous thoughts',
  'history.ostalnayaIstoriya': 'Other history',

  // -- layerMerge --------------------------------------------------------
  // The layer name is always the nominative/user-given form: the word “layer”
  // before the quotes carries the grammatical role (bug dd081c7d).
  'layerMerge.thought': 'thought “%1”',
  'layerMerge.vybrannyhThoughtsIzmenennyhLayer': '%1 selected thoughts changed in the layer',
  'layerMerge.editsLayerRazreshayutsyaOtnosheniyu':
    'Edits of %1 in layer “%2” are resolved against layer “%3”.',
  'layerMerge.notSucceededReadOtlichiyaThoughtVariant':
    'Failed to read thought differences — the “Merge changes” option is unavailable.',
  'layerMerge.otkazatsyaChanges': 'Discard changes',
  'layerMerge.allEditsLayerWillDeletedVernetsya':
    'All edits in the layer will be deleted — the version from layer “%1” will return. This cannot be undone.',
  'layerMerge.polnostyuPerepisatThoughtBase': 'Overwrite the thought in Base completely',
  'layerMerge.versionLayerPerenositsyaCelikomChangesThis':
    'The layer version is carried over entirely; changes in layer “%1” to these thoughts are overwritten.',
  'layerMerge.mergeChanges': 'Merge changes',
  'layerMerge.postoyannyyKommentariyObedinyaetsyaBaseMarkeryKonflikto':
    'The permanent comment is merged with Base (git-style conflict markers); links, properties and synonyms are taken from the layer.',
  'layerMerge.mergeThought': 'Merge the thought into layer “%1”?',
  'layerMerge.mergeVybrannyeThought': 'Merge the selected thoughts into layer “%1”?',
  'layerMerge.label.vypolnit': 'Execute',
  'layerMerge.otkazatsyaChanges2': 'Discard changes?',
  'layerMerge.allEditsLayerWillDeletedBezvozvratno':
    'All edits of %1 in the layer will be deleted irrevocably. Base will not change.',
  'layerMerge.changesDeletedLayer': 'Changes of %1 deleted from the layer.',
  'layerMerge.mergedThoughtsKommentariyObedinenKonfliktnyhBlokov':
    'Thoughts merged: %1. The comment was merged, conflict blocks: %2.',
  'layerMerge.merged': 'Merged into layer “%1”: %2.',
  'layerMerge.notSucceededRazreshitChanges': 'Failed to resolve changes',

  // -- layers ------------------------------------------------------------
  'layers.propertiesLayer': 'Layer properties',
  'layers.layerNotFound': 'Layer %1 not found',
  'layers.dark': 'dark',
  'layers.light': 'light',
  'layers.polosaFocus': 'Focus strip',
  'layers.fonHolsta': 'Canvas background',
  'layers.cvetaTemyVtoroyVariantVychislyaetsyaInversiey':
    'Colors for the %1 theme; the second variant is fitted to the second theme backdrop.',
  'layers.notSucceededSaveLayer': 'Failed to save the layer',
  'layers.propertiesBase': 'Base properties',
  'layers.propertiesLayer2': 'Properties of layer “%1”',
  'layers.placeholder.naprimerEditsAvgusta': 'For example: August edits',
  'layers.zachemLayerToSleduyuschiyAgentPonyal':
    'Why this layer exists — so the next person (or agent) understands without asking',
  'layers.placeholder.vetkaGitOptional': 'git branch (optional)',
  'layers.editsOstanutsyaLayerBaseNotIzmenitsya':
    'Edits will remain in the layer. Base will not change until you merge the layer.',
  'layers.novyyLayerPoluchitSobstvennyeCvetaMap':
    'The new layer will get its own map colors (focus strip and background) so it is visible; they can be changed in “Layer properties”.',
  'layers.label.vetkaGit': 'Git branch',
  'layers.notSucceededCreateLayer': 'Failed to create the layer',
  'layers.title.novyyLayerChanges': 'New change layer',
  'layers.layerWillDeletedVmesteDochernimiLayers':
    'The layer will be deleted along with %1 child layers: %2.',
  'layers.deleteLayerNotMenyaetBaseTenevye':
    "Deleting a layer does not change Base: the layer's shadow edits will be lost, everything else stays as is.",
  'layers.deleteLayer': 'Delete layer “%1”?',
  'layers.label.deleteLayer': 'Delete layer',
  'layers.notSucceededDeleteLayer': 'Failed to delete the layer',
  'layers.allEditsLayerWillMovedKonflikte':
    'All layer edits will be moved to layer “%1”. On a conflict (a row changed in Base after the layer was created) the merge will not run — you will see a list of differences.',
  'layers.merge': 'Merge layer “%1” into layer “%2”?',
  'layers.label.merge': 'Merge',
  'layers.mergeRejected': 'Merge rejected',
  'layers.movedRows': 'Rows moved:',
  'layers.orderLinksChangedThoughtsSvernuto': 'Link order changed for %1 thoughts (collapsed).',
  'layers.linkIscheznuvshimKoncomPropuscheny': 'Links with a vanished end were skipped: %1.',
  'layers.beforeSliyaniemCreatedRezervnyyLayerRuchnogo':
    'A reserve layer was created before the merge for manual rollback.',
  'layers.rezervnyyLayerNotNeeded': 'The reserve layer was not needed.',
  'layers.title.layerMerged': 'Layer merged',
  'layers.loadingListOtlichiy': 'Loading the list of differences…',
  'layers.title.otlichiyNo': 'No differences',
  'layers.layerNotMenyaetBaseSravnivatNechego':
    'The layer does not change Base — there is nothing to compare.',
  'layers.notSucceededLoadOtlichiya': 'Failed to load differences: %1',
  'layers.notSucceededDogruzitOtlichiya': 'Failed to load more differences: %1',
  'layers.label.povtorit': 'Retry',
  'layers.otlichiya': 'Diff of layer “%1” against layer “%2”',
  'layers.dobavlennyeLink': 'Added links',
  'layers.udalennyeLink': 'Deleted links',
  'layers.izmenennyyTypeLink': 'Changed link type',
  'layers.izmenennyyOrderLinks': 'Changed link order',
  'layers.smenennyyParent': 'Changed parent',
  'layers.izmenennyeThought': 'Changed thoughts',
  'layers.izmenennyeLink': 'Changed links',
  'layers.showPostrochnyyDiff': 'Show line-by-line diff',
  'layers.link': '≈ link %1',
  'layers.link2': 'link %1',
  'layers.loadingTekstovogoDiffa': 'Loading text diff…',
  'layers.notSucceededLoadTekstovyyDiff': 'Failed to load the text diff: %1',
  'layers.editsThought': 'Edits of thought “%1”',
  'layers.synonyms.synonyms': 'Synonyms',
  'layers.comment.postoyannyyKommentariy': 'Permanent comment',
  'layers.thoughtLayerSovpadaetBase': 'The thought in the layer matches Base.',
  'layers.layer': 'layer',

  // -- networks ----------------------------------------------------------
  'networks.owner': 'owner',
  'networks.member': 'member',
  'networks.mysleseti': 'Thought networks',
  'networks.label.createNetwork': 'Create network',
  'networks.label.otklyuchitsya': 'Disconnect',
  'networks.podklyucheny': 'Connected as %1',
  'networks.uVasPokaNoNetworksSozdayte': 'You have no networks yet. Create the first one!',
  'networks.owner2': 'Owner: %1',
  'networks.vernutsyaEkranuPodklyucheniya': 'Return to the connection screen?',
  'networks.label.titleNetwork': 'Network name',
  'networks.label.descriptionOptional': 'Description (optional)',
  'networks.enterTitleNetwork': 'Enter a network name.',
  'networks.title.createMysleset': 'Create thought network',

  // -- onboarding --------------------------------------------------------
  'onboarding.selfHostedGraphThoughtsPodklyuchitesSvoemu':
    'Self-hosted thought graph. Connect to your ETN server to get started.',
  'onboarding.sohranennyeServery': 'Saved servers',
  'onboarding.novoePodklyuchenie': 'New connection',
  'onboarding.moyServerOptional': 'My server (optional)',
  'onboarding.label.adresServer': 'Server address',
  'onboarding.label.podklyuchitsya': 'Connect',
  'onboarding.deleteServerAktivnoePodklyuchenieWillRazorvano':
    'Delete server “%1” (%2)? The active connection will be terminated, and local data (tabs, drafts, history) will be deleted. This action is irreversible.',
  'onboarding.deleteServerLokalnyeDannyeThisProfilya':
    'Delete server “%1” (%2)? Local data of this profile will be deleted. This action is irreversible.',
  'onboarding.deleteSohranennyyServer': 'Delete saved server',
  'onboarding.enterAdresServerNaprimerHttpLocalhost':
    'Enter the server address, for example http://localhost:3000',
  'onboarding.enterApiKey': 'Enter the API key.',

  // -- propertyManager ---------------------------------------------------
  'propertyManager.connected': 'attached to %1 %2',
  'propertyManager.zapolneno': 'set in %1 %2',
  'propertyManager.deleteProperty': 'Delete property',
  'propertyManager.propertyCannotDeleteFirstOtklyuchiteIts':
    'Property “%1” cannot be deleted: %2. First detach it from all types and clear values in the “Out-of-type properties” group.',
  'propertyManager.deletePropertyLink2etoActionIrreversible':
    'Delete link property %1? %2This action is irreversible.',
  'propertyManager.deletePropertyThisActionIrreversible':
    'Delete property “%1”? This action is irreversible.',
  'propertyManager.deletedStrukturnymiParentsChildren':
    'Deleted. %1 %2 %3 structural “Родители/Потомки”.',
  'propertyManager.propertyDeleted': 'Property deleted.',
  'propertyManager.valueDefaultAllTypes': 'Default value for all types',
  'propertyManager.valueDefaultIstochnikovLyubyhTypesCan':
    'Default value for sources of any types. It can be overridden by values in the table rows above',
  'propertyManager.valueDefaultNaznacheniyLyubyhTypesCan':
    'Default value for targets of any types. It can be overridden by values in the table rows above',
  'propertyManager.descriptionPropertiesOnoZnachitKakomFormate':
    'Property description: what it means and what format the value has (a hint in the thought editor and for AI agents)',
  /** Rolling back a just-created property when its bindings fail (0033ea14). */
  'propertyManager.createRollbackFailed':
    'the type restrictions were not saved, and the created property could not be rolled back — delete it in the property list. Reason: %1',
  'propertyManager.propertyTakimNameAlreadyHas': 'A property with this name already exists.',
  'propertyManager.label.vidValues': 'Value kind',
  'propertyManager.label.description': 'Description',
  'propertyManager.risovatLinkMapDefault': 'draw the link on the map by default',
  'propertyManager.zapolnennayaLinkRefBlokiruetDeleteTargets':
    'a filled link blocks deletion of the target',
  'propertyManager.skalyarnoeProperty': 'Scalar property',
  'propertyManager.titlePropertiesObyazatelno': 'Property title (required)',
  'propertyManager.label.nameProperties': 'Property name',
  'propertyManager.label.valueDefault': 'Default value',
  'propertyManager.propertyLink': 'Link property',
  'propertyManager.fromIstochnikaNaznacheniyu': 'From source to target',
  'propertyManager.fromNaznacheniyaIstochniku': 'From target to source',
  'propertyManager.label.nameIstochnike': 'Name on the source',
  'propertyManager.label.nameNaznachenii': 'Name on the target',
  'propertyManager.placeholder.withoutParent': 'No parent',
  'propertyManager.label.oformlenie': 'Appearance…',
  'propertyManager.label.roditelskiyTypeLink': 'Parent link type',
  'propertyManager.typesIstochnikov': 'Source types',
  'propertyManager.typesNaznacheniy': 'Target types',
  'propertyManager.typesThoughts': 'Thought types',
  'propertyManager.label.addType': 'Add type',
  'propertyManager.addPrivyazkuPropertiesTipuThought':
    'Add a property attachment to a thought type',
  'propertyManager.obyazatelnoe': 'Required',
  'propertyManager.noPrivyazokClickAddType': 'No attachments. Click Add type.',
  'propertyManager.title.otmetitAll': 'Check all',
  'propertyManager.metadataPoyavyatsyaAfterSave': 'Metadata will appear after saving.',
  'propertyManager.changeKategoriyuSkalyarLinkCannotValues':
    'The category (scalar ↔ link) cannot be changed: link values live as edges, not in the values table.',
  'propertyManager.enterNamesObeihStoron': 'Specify names for both sides.',
  'propertyManager.titlePropertiesObyazatelno2': 'The property name is required.',
  'propertyManager.changeTypeValues': 'Change value type',
  'propertyManager.changeTypeValuesPropertiesValuesAll':
    'Change the value type of property “%1”? Values in all elements will be converted to the new type; incompatible ones will be cleared.',
  'propertyManager.zhditeVypolnyaetsyaObrabotkaValues': 'Wait: values are being processed…',
  'propertyManager.obrabotkaVypolnenaPreobrazovanoDeleted':
    'Processing completed: converted %1, deleted %2.',
  'propertyManager.obrabotkaVypolnena': 'Processing completed.',
  'propertyManager.novoeProperty': 'New property',
  'propertyManager.property': 'Property — “%1”',
  'propertyManager.emptySozdaniiThoughtIspolzuetsyaObscheeValue':
    'Empty — when a thought is created, the shared value of the attachment side is used.',
  'propertyManager.variantyValuesOdnomuRow': 'Value options — one per line',
  'propertyManager.label.vybiratList': 'choose from list',
  'propertyManager.label.neskolkoValues': 'multiple values',
  'propertyManager.tipu': 'to type',
  'propertyManager.tipam': 'to types',
  'propertyManager.types': 'types',
  'propertyManager.value': 'value',
  'propertyManager.values': 'values',
  'propertyManager.ispolzovanie': 'Usage',
  'propertyManager.valuesType': 'Values in the type',
  'propertyManager.propertyNiChemuNotConnected': 'The property is not attached to anything.',
  'propertyManager.title.openType': 'Open type',
  'propertyManager.vsegoValuesTypeVneType': 'Total values in the type: %1. Out of type: %2.',
  'propertyManager.forThisTypeLinkMoreNo':
    'This link type has no property in the registry yet. A link type without a property is useless — create a property via “Add”.',
  'propertyManager.stanutStrukturnymiParentsChildrenPoyavyatsyaIerarhii':
    '%1 %2 become structural “Родители/Потомки” and will appear in the thought hierarchy. ',
  'propertyManager.stalo': 'became',
  'propertyManager.stali': 'became',

  // -- settingsLogs ------------------------------------------------------
  'settingsLogs.client': 'Client',
  'settingsLogs.fileLogClientDiagnosticsToggleApply':
    'Client file log for diagnostics. The toggle applies immediately; ERROR records are always written.',
  'settingsLogs.label.loggingClient': 'Client logging',
  'settingsLogs.loggingClientEnabled': 'Client logging enabled.',
  'settingsLogs.loggingClientDisabled': 'Client logging disabled.',
  'settingsLogs.title.openFileLog': 'Open the log file',
  'settingsLogs.deleteAllFilesLogClient': 'Delete all client log files',
  'settingsLogs.currentFileLog': 'Current log file:',
  'settingsLogs.deleteLogsClient': 'Delete client logs?',
  'settingsLogs.allFilesLogClientWillDeleted':
    'All client log files will be deleted, and the current daily file will be cleared. This action is irreversible.',
  'settingsLogs.deletedFilesCurrentFileUsechen':
    'Files deleted: %1; the current file was truncated.',
  'settingsLogs.server': 'Server',
  'settingsLogs.upravlenieLogServerDostupnoAdminPodklyuchennom':
    'Server log management is available to the administrator when a server is connected.',
  'settingsLogs.fileLogServerDiagnosticsFlagZhivet':
    'Server file log for diagnostics. The flag lives in server memory and resets on restart; the toggle applies immediately.',
  'settingsLogs.label.loggingServer': 'Server logging',
  'settingsLogs.loggingServerEnabled': 'Server logging enabled.',
  'settingsLogs.loggingServerDisabled': 'Server logging disabled.',
  'settingsLogs.filesLogServerMoreNo': 'There are no server log files yet.',
  'settingsLogs.label.download': 'Download…',
  'settingsLogs.title.downloadFileLogServer': 'Download a server log file',
  'settingsLogs.openCurrentFileLogServer': 'Open the current server log file',
  'settingsLogs.deleteAllFilesLogServer': 'Delete all server log files',
  'settingsLogs.katalogLogServerHranenieD': 'Server log directory (kept for %1 days):',
  'settingsLogs.filesLogSelectFileSkachivaniya': 'Log files (select a file to download):',
  'settingsLogs.saved': 'Saved: %1',
  'settingsLogs.deleteLogsServer': 'Delete server logs?',
  'settingsLogs.allFilesLogServerWillDeleted':
    'All server log files will be deleted, and the current daily file will be cleared. This action is irreversible.',
  'settingsLogs.filesLogServerDeleted': 'Server log files deleted.',
  'settingsLogs.noPravAdminUpravlenieLogServer':
    'No administrator rights: server log management is available to the administrator only.',
  'settingsLogs.serverUnavailablePoprobuytePozzhe': 'Server unavailable, try again later.',
  'settingsLogs.notSucceededPoluchitStateLogServer': 'Failed to get the server log state: %1',
  'settingsLogs.b': '%1 B',
  'settingsLogs.kb': '%1 KB',
  'settingsLogs.mb': '%1 MB',

  // -- settings ----------------------------------------------------------
  'settings.user.user': 'User',
  'settings.network.mysleset': 'Thought network',
  'settings.logs.logging': 'Logging',
  'settings.when_to_use.kogdaUse': 'When to use',
  'settings.conventions.pravila': 'Rules',
  'settings.examples.examples': 'Examples',
  'settings.naznachenieNetworkOdnomDvuhAbzacahUvidit':
    'The purpose of the network in one or two paragraphs. Seen by both humans and AI agents when choosing a network.',
  'settings.kogdaAgentuObraschatsyaNetworkKazhdogoUse':
    'When an agent should consult this network. For each use case — which other network fields to read.\n\nExample:\n- Coding → conventions, structure\n- Project retrospective → examples, conventions',
  'settings.pravilaRecordsFormatHronologiyPometkaActive':
    'Recording rules: chronology format, active flag, naming, references to types and templates.',
  'settings.examplesHoroshihPlohihRecordsToAgent':
    'Examples of good and bad entries — so the agent does not invent the form.',
  'settings.label.ponedelnik': 'Monday',
  'settings.label.vtornik': 'Tuesday',
  'settings.label.sreda': 'Wednesday',
  'settings.label.chetverg': 'Thursday',
  'settings.label.pyatnica': 'Friday',
  'settings.label.subbota': 'Saturday',
  'settings.label.voskresene': 'Sunday',
  'settings.shiftEnterApplyCtrlEnterApply': 'Shift+Enter — apply, Ctrl+Enter — apply and close',
  'settings.profileNotLoaded': 'Profile not loaded.',
  'settings.notZadano': 'Not set',
  'settings.profileUser': 'User profile',
  'settings.label.nameOtobrazheniya': 'Display name',
  'settings.label.login': 'Login',
  'settings.nameOtobrazhaetsyaTulbareOtherMestahInterfeysa':
    'The name is displayed in the toolbar and other parts of the interface. The login is set when the account is created.',
  'settings.emptyLabel.notZadano': '— not set —',
  'settings.placeholder.typeThought': 'Thought type…',
  'settings.showNeaktualnyeThoughtLinkNetwork': 'Show inactive thoughts and links in this network',
  'settings.showSoderzhimoeTrashNetwork': 'Show basket contents in this network',
  'settings.theseFieldsZadaetOwnerNetworkAdmin':
    'These fields are set by the network owner or the server administrator; changes are saved for all members.',
  'settings.theseFieldsZadaetOwnerNetworkAdmin2':
    'These fields are set by the network owner or the server administrator. You can view them but cannot change them.',
  'settings.settingsNetwork': 'Network settings',
  'settings.label.firstDenWeek': 'First day of week',
  'settings.commonSettingAllCalendarVidzhetovNetwork':
    'A common setting for all calendar widgets of the network and the $weekStart/$weekEnd calendar tokens. When a network is created, the value is taken from the server OS locale.',
  'settings.samoopisanieNetworkLyudeyAiAgentsMarkdown':
    'Self-description of the network for people and AI agents. Markdown: links, lists, images. In the “When to use” tab, list the scenarios this network suits.',
  'settings.uzlovoyTypeRazdelaOpredelyaetStrukturuNetwork':
    'The section root type defines the network structure (read via `etn.networks.structure`). All active thoughts of the selected type become sections. The type selected here cannot be deleted until the reference is removed.',
  'settings.label.uzlovoyTypeRazdela': 'Section root type',
  'settings.typeInstructionAgentsZadaetKakieThought':
    'The agent instruction type defines which thoughts are served by `etn.instructions`. Without a selection, the showcase returns an empty list. The type selected here is protected from deletion just like the root type.',
  'settings.label.typeInstructionAgents': 'Agent instruction type',
  'settings.vidimost': 'Visibility',
  'settings.commonSettingAllVashihKlientovNetwork':
    'A common setting for all your clients in this network.',
  'settings.razmerOblachka': 'Bubble size',
  'settings.shirinaOblachkaPx': 'Bubble width, px (%1–%2)',
  'settings.otstupBetweenOblachkamiPx': 'Spacing between bubbles, px (%1–%2)',
  'settings.hranitsyaOnlyClient': 'Stored on this client only.',
  'settings.settingsSaved': 'Settings saved.',
  'settings.unsaved.title': 'Unapplied changes',
  'settings.unsaved.message': 'Changes have not been applied. Apply them before closing?',

  // -- structures --------------------------------------------------------
  'structures.komandyView': 'View commands',
  'structures.viewPustKomandaNotPrimenena': 'The view is empty — the command was not applied.',
  'structures.addedVydeleniyu': 'Added to selection: %1.',
  'structures.ubranoSelection': 'Removed from selection: %1.',
  'structures.selectedThoughtsVydeleniiNo': 'There are no selected thoughts in the selection.',
  'structures.podchinennyeThought': 'Child thoughts',
  'structures.notSucceededCreateNovyhThoughtsOni':
    'Failed to create %1 new thoughts — they were skipped.',
  'structures.createdNovyhThoughts': 'New thoughts created: %1.',
  'structures.confirmTitle.doEdinstvennymiParents': 'Make only parents',
  'structures.uSelectedThoughtsWillDeletedAll':
    'All incoming links of %1 selected thoughts will be deleted except links to the selected thoughts (%2). Continue?',
  'structures.razorvat': 'Unlink',
  'structures.razorvatLinkParents': 'Unlink from parents',
  'structures.razorvatLinkPodchinennymi': 'Unlink from children',
  'structures.uSelectedThoughtsWillDeletedLink':
    'Links to the selected thoughts (%2) will be deleted for %1 selected thoughts. Continue?',
  'structures.confirmTitle.deleteThought': 'Delete thoughts',
  'structures.deleteSelectedThoughts': 'Delete %1 selected thoughts?',
  'structures.notSucceededApplyThoughts': 'Failed to apply to %1 of %2 thoughts (%3).',
  'structures.primenenoThoughts': 'Applied to %1 thoughts.',
  'structures.notSucceededVypolnitKomandu': 'Failed to execute the command: %1',
  'structures.label.komandy': 'Commands ▾',
  'structures.komandyNadVsemiThoughtsViewWithout':
    'Commands over all thoughts of the view (ignoring pagination)',
  'structures.name.sirotskieThoughtWithoutParents': 'Orphan thoughts (no parents)',
  'structures.name.createdWeek': 'Created this week',
  'structures.name.createdZaDney': 'Created in the last 30 days',
  'structures.name.markedDelete': 'Marked for deletion',
  'structures.errorView': 'View error: %1',
  'structures.notSucceededRaskryt': 'Failed to expand: %1',
  'structures.notSucceededLoadMore': 'Failed to load more: %1',
  'structures.notSucceededOpenLink': 'Failed to open the link: %1',
  'structures.nichegoNotFoundIzmeniteKriteriiView': 'Nothing found — change the view criteria',
  'structures.showMore': 'Show more',
  'structures.pokazano': '%1 of %2 shown',
  'structures.toBottom': 'Down',
  'structures.link': 'Link: %1',

  // -- tabs --------------------------------------------------------------
  'tabs.openNetwork': 'Open network',
  'tabs.selectNetworkSozdayteNovuyuCloseLyuboy':
    'Select a network or create a new one. Close — any other tab.',
  'tabs.label.createNetwork': '+ Create network',
  'tabs.more': '%1 more',
  'tabs.aktivirovat': 'Activate',
  'tabs.closeTab': 'Close tab',
  'tabs.networkUnavailable': 'Network unavailable',
  /** Accessible name of the network tab strip (requirement 837badde). */
  'tabs.listLabel': 'Open network tabs',
  /** Keyboard close confirmation for a tab (Delete/Backspace, Ctrl+W). */
  'tabs.closeConfirmTitle': 'Close the network tab %1?',
  'tabs.closeConfirmMessage':
    'The tab will close and the network will be disconnected in this window.',

  // -- thoughtTypes ------------------------------------------------------
  'thoughtTypes.viewsPublikuyutKnopkiPolosyPodThought':
    'Views are published by the buttons of the strip under the thought in focus',
  'thoughtTypes.label.view': '+ view',
  'thoughtTypes.title.createView': 'Create view',
  'thoughtTypes.sohraniteTypeToDobavlyatViewsNovogo':
    'Save the type to add views — a new type has no id yet.',
  'thoughtTypes.viewsDostupnyOnlyBase': 'Views are available in Base only.',
  'thoughtTypes.uTypePokaNoViews': 'The type has no views yet.',
  'thoughtTypes.umloch': 'default',
  'thoughtTypes.otkryvaetsyaDefault': 'Opens by default',
  'thoughtTypes.alreadyFirstAboveNowhere': 'Already first — cannot move up',
  'thoughtTypes.above': 'Up',
  'thoughtTypes.alreadyLastBelowNowhere': 'Already last — cannot move down',
  'thoughtTypes.below': 'Down',
  'thoughtTypes.unsetPriznakDefault': 'Clear the default mark',
  'thoughtTypes.doOtboromDefault': 'Make default view',
  'thoughtTypes.forAddViewsPereklyuchitesBase': 'Switch to Base to add views.',
  'thoughtTypes.firstSohraniteTypeToDobavlyatViews': 'First save the type to add views.',
  'thoughtTypes.forChangesViewPereklyuchitesBase': 'Switch to Base to edit the view.',
  'thoughtTypes.forDeleteViewPereklyuchitesBase': 'Switch to Base to delete the view.',
  'thoughtTypes.deleteViewThisActionIrreversible': 'Delete view “%1”? This action is irreversible.',
  'thoughtTypes.perestavitView': 'Reorder view',

  // -- typeManager -------------------------------------------------------
  'typeManager.menu.editBinding': 'Edit binding',
  'typeManager.menu.removeBinding': 'Remove binding',
  'typeManager.bool.bulevo': 'boolean',
  'typeManager.thought_ref.linkRefThoughtLegacy': 'thought link (legacy)',
  'typeManager.placeholder.withoutParent': 'no parent',
  'typeManager.typeTakimNameAlreadySuschestvuet': 'A type with this name already exists.',
  'typeManager.iconType': 'Type icon',
  'typeManager.titleTypeObyazatelno': 'Type name (required)',
  'typeManager.parentNasledovaniePropertiesStilya': 'Parent (property and style inheritance)',
  'typeManager.kornevoyTypeParentNotImeet': 'Root type — has no parent.',
  'typeManager.kommentariyDescriptionTypePravilaPrimeneniya':
    'Comment: type description, usage rules…',
  'typeManager.idPoyavitsyaAfterFirstRecordsType':
    'The id will appear after the type is saved for the first time.',
  'typeManager.titleTypeObyazatelno2': 'The type name is required.',
  'typeManager.changeParentOtmenena': 'The parent change was canceled.',
  'typeManager.novyyTypeThought': 'New thought type',
  'typeManager.resetOverrideDescription': 'Reset description override',
  'typeManager.editNatureProperties': 'Edit property nature',
  'typeManager.otklyuchitProperty': 'Detach property',
  'typeManager.otklyuchitPropertyTypeValuesOstanutsyaThoughts':
    'Detach property “%1” from the type? Values will remain with thoughts and links and will be shown in the “Out-of-type properties” group.',
  'typeManager.sohraniteTypeToDobavlyatPropertiesNovogo':
    'Save the type to add properties — a new type has no id yet.',
  'typeManager.propertiesPoyavyatsyaAfterSaveType':
    'Properties will appear after the type is saved.',
  'typeManager.byDefault': 'By default',
  'typeManager.zerkalnoePropertyLinkPorozhdenoPropertyDrugogo':
    'Mirrored link property: generated by property “%1” of another type via the target type restriction. The link type and direction are not edited here.',
  'typeManager.zerkalo': 'mirror · %1',
  'typeManager.label.description': 'description…',
  'typeManager.title.pereopredelitDescriptionProperties': 'Override the property description',
  'typeManager.label.reset': 'reset ◆',
  'typeManager.unasledovannyhPropertiesNo': 'No inherited properties.',
  'typeManager.storona': 'Side',
  'typeManager.editNaturePropertiesNameTypeValues':
    'Edit property nature (name, value type, description) — applies to all types at once',
  'typeManager.unsetPrivyazkuPropertiesValuesNotDeleted':
    'Detach the property attachment — values are not deleted',
  'typeManager.uTypeNoSobstvennyhProperties': 'The type has no own properties.',
  'typeManager.istochnik': 'source',
  'typeManager.naznachenie': 'target',
  'typeManager.podklyuchitProperty': 'Attach property',
  'typeManager.label.createProperty': 'Create property',
  'typeManager.propertyConnectedTipamPotomkamPodklyuchitIts':
    "Property “%1” is attached to descendant types %2. If it is attached to type “%3”, the descendants' own attachments of this property will be removed (they will inherit it from your type). Property values in thoughts and links will not change.",
  'typeManager.target': 'target',
  'typeManager.targets': 'targets',
  'typeManager.celey': 'targets',
  'typeManager.descriptionPropertiesThisTypeEmptyNasleduetsya':
    'Property description for this type (empty — inherited from the parent)',
  'typeManager.propertyNasleduetsyaTypeHereZadaetsyaDescription':
    'Property “%1” is inherited from type “%2”. The description is set here for this type only (and its descendants until they override it themselves).',
  'typeManager.descriptionProperties': 'Property description — “%1”',
  'typeManager.label.resetOverride': 'Reset override',
  'typeManager.changeParentPovliyaetIzmenitsyaSostavNasleduemyh':
    'Changing the parent will affect %1 %2: the set of inherited properties will change for %3 (attachments will appear or disappear), and default and description overrides may become dangling — values will be kept as “out-of-type” and shown read-only. Continue?',
  'typeManager.changeParentTypeThought': 'Change thought type parent',
  'typeManager.nee': 'it',
  'typeManager.nih': 'them',

  // -- workspaceMenus ----------------------------------------------------
  'workspaceMenus.rol': 'Role',
  'workspaceMenus.unsetBlokirovki': 'Clear locks (%1)',
  'workspaceMenus.unsetBlokirovki2': 'Clear locks',
  'workspaceMenus.doVladelcem': 'Make owner',
  'workspaceMenus.isklyuchit': 'Exclude',
  'workspaceMenus.peredachaVladeniya': 'Ownership transfer',
  'workspaceMenus.peredatVladenieNetworkUser': 'Transfer network ownership to user “%1”?',
  'workspaceMenus.isklyuchitMember': 'Exclude member',
  'workspaceMenus.isklyuchitNetwork': 'Exclude “%1” from the network?',
  'workspaceMenus.selectUser': '— select a user —',
  'workspaceMenus.idUser': 'User ID',
  'workspaceMenus.title.membersNetwork': 'Network members',
  'workspaceMenus.unsetAllBlokirovki': 'Clear all locks',
  'workspaceMenus.unsetAllBlokirovkiMemberActionIrreversible':
    'Clear all locks of member “%1”? This action is irreversible.',
  'workspaceMenus.unsetBlokirovok': 'Locks cleared: %1.',
  'workspaceMenus.notSucceededUnsetBlokirovki': 'Failed to clear locks: %1',
  'workspaceMenus.vyytiNetwork': 'Leave network',
  'workspaceMenus.youPokineteNetworkPoteryaeteNeyAccess':
    'You will leave the network and lose access to it.',

  // -- search ------------------------------------------------------------
  'search.title.settingsSearch': 'Search settings',
  'search.errorSearch': 'Search error',
  'search.thoughtId': 'Thought by ID (%1)',
  'search.enterZaprosMinimumSimvola': 'Enter a query (at least 3 characters).',
  'search.title.foundImenam': 'Found by names',
  'search.title.foundTekstam': 'Found by texts',
  'search.title.foundLinks': 'Found links',
  'search.title.foundHronologii': 'Found in diaries',
  'search.placesSearch': 'Search areas:',
  'search.hroniki': 'diaries',

  // -- selection ---------------------------------------------------------
  'selection.selection': 'Selection',
  'selection.actions': 'Actions',
  'selection.selection2': 'Selection (%1)',
  'selection.title.removeSelection': 'Remove from selection',
  'selection.label.addPodchinennyeThought': 'Add child thoughts',
  'selection.label.addRoditelskieThought': 'Add parent thoughts',
  'selection.label.addThought': 'Add thought…',
  'selection.label.clearListSelectionThoughts': 'Clear the list of selected thoughts',
  'selection.label.copyThought': 'Copy thoughts',
  'selection.label.mergeBase': 'Merge into Base…',
  'selection.addThoughtFocusRoditelskim': 'Add the thought in focus to parents…',
  'selection.doThoughtFocusOnlyParent': 'Make the thought in focus the only parent…',
  'selection.addThoughtFocusPodchinennym': 'Add the thought in focus to children…',
  'selection.isklyuchitThoughtFocusParents': 'Exclude the thought in focus from parents',
  'selection.isklyuchitThoughtFocusPodchinennyh': 'Exclude the thought in focus from children',
  'selection.label.export': 'Export',
  'selection.label.zipArchiveEtnx': 'zip archive (.etnx)…',
  'selection.label.markNeaktualnymi': 'Mark inactive',
  'selection.label.markAktualnymi': 'Mark active',
  'selection.label.editSettings': 'Change settings…',
  'selection.label.editTypeThoughts': 'Change thought type…',
  'selection.label.editValueProperties': 'Change property value…',
  'selection.notSucceededPoluchitNeighbours': 'Failed to get neighbours: %1',
  'selection.notSucceededPoluchitThoughtKopirovaniya': 'Failed to get thoughts for copying.',
  'selection.skopirovano': 'Copied %1 %2.',
  'selection.notSucceededCopy': 'Failed to copy: %1',
  'selection.typeLinkThoughtFocus': 'Link type to the thought in focus',
  'selection.doOnlyParent': 'Make the only parent',
  'selection.uSelectionThoughtsWillDeletedAll':
    'All incoming links of %1 selected thoughts will be deleted except the link to thought “%2”. Continue?',
  'selection.notSucceededChangeTypeLinkThoughts': 'Failed to change the link type for %1 thoughts.',
  'selection.settingsSelection': 'Selection settings',
  'selection.notSucceededApplyThoughts': 'Failed to apply to %1 thoughts.',
  'selection.gruppovayaOperation': 'Bulk operation',
  'selection.firstSfokusiruyteThoughtOnaStanetParent':
    'First focus a thought — it will become the parent of the imported graph.',

  // -- trash -------------------------------------------------------------
  'trash.ispolzuetsyaPropertiesOtherThoughts': '%1 is used in properties of other thoughts',
  'trash.suschestvuetBaseLayerItsCanOnly':
    '%1 exists in Base — in a layer it can only be marked for deletion',
  'trash.changedLayers': '%1 is changed in layers: %2',
  'trash.deleteThought': 'Delete thought',
  'trash.cannotDeleteSovsem': 'Cannot delete permanently — %1.',
  'trash.ostanetsyaWithoutParents': '%1 %2 will be left without parents.',
  'trash.deleteThought2': 'Deleting thought “%1”',
  'trash.thoughtVozvraschenaTrash': 'The thought was restored from the basket.',
  'trash.thoughtPomeschenaTrash': 'The thought was moved to the basket.',
  'trash.deleteLink': 'Delete link',
  'trash.title.deleteLink': 'Deleting link',
  'trash.linkNotDeletedTeperZablokirovanaUderzhivayuschiy':
    'The link was not deleted: it is now blocked (holding layer).',
  'trash.linkVozvraschenaTrash': 'The link was restored from the basket.',
  'trash.deleteVybrannogo': 'Delete selected',
  'trash.allRowsTrash': 'All rows — “To basket”',
  'trash.nezablokirovannyeRowsDeleteZablokirovannyeTrash':
    'Unblocked rows — “Delete”, blocked rows — “To basket”',
  'trash.cannotDeleteSovsem2': 'Cannot delete permanently — %1',
  'trash.lishitsyaParent': '%1 %2 will lose their parent.',
  'trash.deleteVybrannogo2': 'Delete selected (%1)',
  'trash.applyUkazannyeDeletePomeschenieTrash': 'Apply the specified deletion / move to basket',
  'trash.primenenoErrors': 'Applied, errors: %1.',
  'trash.primeneno': 'Applied.',
  'trash.zablokirovanoDelete': 'blocked from deletion',
  'trash.vernutTekuschuyuLineTrash': 'Restore the current row from the basket',
  'trash.title.deleteTekuschuyuLineSovsem': 'Delete the current row permanently',
  'trash.label.deleteAllPossible': 'Delete everything possible',
  'trash.fizicheskiDeleteAllNezablokirovannyeRowsTrash':
    'Physically delete all unblocked basket rows',
  'trash.deletedOstalosZablokirovano': 'Deleted %1, still blocked %2.',
  'trash.clearTrash': 'Clear basket',
  'trash.thought': 'thought',

  // -- self-description markdown length limits (task 3e106642) ------------
  'fieldLength.overHard':
    'limit exceeded — %1 characters (changes to this field will not be saved while the length is greater than %1)',
  'fieldLength.overRecommended': 'above the recommended size — %1 characters',
  'settings.networkFieldTooLong': '%1: no more than %2 characters',
} as const;

/** Ключи английского языка — основа типа `MessageKey`-паритета с `ru`. */
export type EnMessageKey = keyof typeof en;

/**
 * Формы плюрализации английского языка (задача d08c422d): ключ → формы,
 * которые выбирает `Intl.PluralRules('en')` — `one` (1), `other` (0, 2+,
 * дробные). Каталог рядом с текстами языка — по типу `PluralCatalog`
 * (`lib/plural.ts`); паритет категорий проверяет сторож
 * `tests/guard-plural-categories.test.ts`.
 */
export const enPlurals = {
  /** Потомок мысли — предупреждения корзины и панели использования. */
  'plurals.child': {
    one: 'child',
    other: 'children',
  },
  /** Черновик — счётчик неотправленных правок (fb9d6058). */
  'plurals.draft': {
    one: 'draft',
    other: 'drafts',
  },
  /** Связь — счётчик скрытых рёбер вкладки «Граф» (42a7c0a1). */
  'plurals.link': {
    one: 'link',
    other: 'links',
  },
  /** Условие отбора — подпись подзапроса (фраза отбора). */
  'plurals.condition': {
    one: 'condition',
    other: 'conditions',
  },
  /** Предупреждение панели использования об осиротевших потомках (aca92904). */
  'plurals.orphanedChildren': {
    one: 'Warning: %1 child will be left without parents.',
    other: 'Warning: %1 children will be left without parents.',
  },
  /** Reminder occurrences counter of the period reminders group. */
  'plurals.reminderOccurrence': {
    one: '%1 occurrence',
    other: '%1 occurrences',
  },
  /** Timelapse link type filter indicator "n types of <total>" (wave 15). */
  'plurals.timelapseLinkFilterCount': {
    one: '%1 type of %2',
    other: '%1 types of %2',
  },
} satisfies PluralCatalog;
