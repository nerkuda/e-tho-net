# `lib/ui` — дизайн-система клиента

Единая точка доступа экранов и модулей рендерера к дизайн-системе ETN.
Каталог — тонкие **фасады** над готовыми Web Components (Web Awesome Core,
Vaadin) плюс собственный CSS-словарь классов. Спецификацию дизайн-системы
задаёт версия 0.9.1 (мыслесеть ETN, слой `0.9.1 — Дизайн-система клиентского
интерфейса`); этот файл — карта каталога и правила пользования.

Компонент в базе знаний: `lib/ui` (`f3979068`). Ключевое решение:
ADR «Основа lib/ui: готовые Web Components за фасадами» (`03eb2c61`).

## Как пользоваться

1. **Barrel — точка доступа для внешних потребителей.** Экраны (`screens/**`,
   `editor/**`, `search/**`, `canvas/**`) и прочие внешние потребители берут
   фасады из `./lib/ui/index.js` — это единая точка входа каталога. Модули
   ВНУТРИ `lib/` могут импортировать фасад файлом (`./ui/button.js`,
   `./ui/popover.js`): barrel тянет `register.ts` — регистрацию вендора
   (Web Awesome/Vaadin и их CSS), которая в обычном прогоне тестов на
   DOM-шиме не грузится; файловый импорт делает модуль тестируемым
   (прецеденты: `lib/dialog.ts`, `lib/filter-form.ts`, `lib/filter-tree.ts`).
   Сторож `guard-ui-facades.test.ts` проверяет единую точку доступа
   (реэкспорт каждого модуля из barrel), вендор только внутри `lib/ui/**` и
   каркас диалога, но путь импорта фасада из `lib/` не ограничивает.
2. **Голые вендорские элементы запрещены.** `wa-*`, `vaadin-*` и импорт
   `@awesome.me/webawesome` / `@vaadin/*` допускаются только внутри
   `lib/ui/**` (сторож `guard-ui-facades`).
3. **Один вид на все случаи.** Кнопки — словарь `BUTTON_CLASS`/`uiButton`,
   строки ошибок — `messages.ts`, поля — `field.ts`, списки — компонент
   `list.ts` (навигация) и `table.ts` (таблица), деревья — `tree.ts`,
   «пусто/грузлю/ошибка» — `empty-state.ts`. Своих дублирующих классов под
   эти роли не заводим.
4. **Прикладные правила — поверх словаря по специфичности.** При равной
   специфичности исход решает порядок в бандле, а он не контракт
   (грабли `36889dd6`): модификатор поверх словарного класса поднимай
   специфичностью (`button.entity-combo-pick`), а не порядком.
5. **Размеры/цвета — только токенами.** Числовых `px`/`em`/`rem` и hex-цветов
   в CSS `lib/ui` нет (кроме «волосяного» `1px`) — сторож `guard-ui-tokens`.
6. **Адаптивность — к контейнеру, не к окну.** `@container` вместо `@media`
   по ширине окна; жёсткая ширина без `max-width`/`clamp`/`min` запрещена
   (`guard-ui-container`, требование `a08c2c4a`).
7. **Тач-таргет ≥ `--hit-area` (24px)** у компактных контролов: визуальный
   глиф меньше, зону нажатия даёт псевдоэлемент (`guard-ui-hit-area`,
   требование `5677bc3d`).
8. **Строки UI — через i18n** (`guard-ui-i18n`), вендорские лицензии — только
   Core-пакеты (`guard-ui-licenses`).
9. **Диалоги — через `lib/dialog.ts`**, не через `lib/ui` (каркас, роли
   размера S/M/L/XL; сторож `guard-ui-dialog`, требование `13464c39`).
10. **Списки обновляются инкрементально.** Keyed-сверка `reconcileKeyed`
    (`keyed-list.ts`) вместо `replaceChildren`/`clear` всей коллекции: полная
    пересборка — только при однократном монтировании экрана и смене сущности
    (стандарт «Списки рендерятся инкрементально», сторож `guard-keyed-lists`).
    На keyed-сверке: «Дневник», «Структуры», таблица «Свойства» редактора и
    дерево `tree.ts`. Строки `table.ts` живут в вендорском Vaadin Grid
    (набор — через `items`, свой keyed-механизм); фасад лишь не пере-назначает
    набор при смене выделения (`syncSelection`).
11. **Навигация списков — только через общее ядро.** Правила клавиатурной
    навигации (клавиши, границы, Home/End, `Ctrl+↑/↓` — свёрнутость узла,
    `←/→` — соседи по колонке в многоколоночных наборах, активация, сохранение
    выделения по ключу, отсечка полей ввода) живут в `nav-core.ts` и
    используются ОБОИМИ видами — таблицей `table.ts` и списком
    `list.ts`. Свой обработчик стрелок у списочного экрана запрещён (сторож
    `guard-list-nav`, ADR `fadf99e0`). Адаптеры ленты «Дневника»
    (`screens/chronicle/feed-nav.ts`) и библиотеки «Публикаций»
    (`screens/publications/library-nav.ts`) отдают ядру лишь разметку и реакции:
    свёрнутость группы/полки/тела записи — `Ctrl+↑/↓` (прежняя роль `←/→`,
    решение пользователя 2026-10-25, стандарт `b6b2821d`); `←/→` перехватываются
    только при наличии соседа в ряду (2D-режим сетки), иначе событие остаётся
    необработанным.
    Клавиатура из поля поиска (первая строка списка) идёт тем же ядром через
    мост `search-nav.ts`: фасад списка отдаёт `handleKey`, мост передаёт ему
    ↑/↓, Home/End, PgUp/PgDn и Enter, а также `Ctrl+↑/↓` с модификаторами без
    второго разбора — фокус остаётся в поле (требование `11ddd910`, стандарт
    `b6b2821d`, задача `7d3e3818`). `←/→` из поля поиска НЕ передаются: там
    они принадлежат каретке (решение записано в карточке моста).
12. **Переупорядочивание строк — только `lib/row-reorder.ts`.** Компонента
    собирает DnD (поверх `drag-list.ts`), `Alt+↑/↓` (действия ядра) и пункты
    меню «Переместить выше/ниже» в один колбэк `onMove(from, to)`. Локальные
    DnD-обработчики и собственные Alt-обработчики перестановки запрещены
    (сторож `guard-row-reorder`, ADR `cce0ce7c`).
13. **Каретка — ровно одна на активное окно.** Состояние «текущий элемент»
    держит только `lib/ui/current-element.ts`. Контейнер каретки объявляют
    фасады `lib/ui/**` и три поверхности со своим roving-списком (панель
    «Задачи», панель выделения, `lib/month-calendar.ts`); экран не заводит
    своё состояние «текущий» (`cursorId`/`currentId`) и не ставит
    `aria-activedescendant`. Курсорная рамка `.kbd-cursor` — только карта
    (`canvas/kbd-nav.ts`) и дерево «Структур»: по ADR `d99c9d78` п. 4 на карте
    каретка ИСПОЛНЯЕТСЯ курсорной рамкой, третьего вида рамки нет (сторож
    `guard-nav-caret`, требования `0a3a15d4`, `85770e64`).
14. **Панель — регион с подписью.** `role="region"` ставит только
    `declarePanel` (`panel-nav.ts`); каждый вызов передаёт `labelKey`, подпись
    берётся из словаря. Декоративных регионов нет; заголовок группы/секции —
    кнопка disclosure, не регион; свёрнутое тело недостижимо в Tab (inert)
    (сторожа `guard-panel-nav`, `guard-screen-panels`, требование `cced8e02`).
15. **Панельный уровень — только `panel-nav.ts`.** Рамку `ui-panel-current`
    ставит и снимает только фасад, правило — одно в `panel-nav.css`;
    Enter/Space/Escape/стрелки панельного уровня и прыжки `panel.jump.*` —
    записи реестра и привязки `binding(...)`, локальных `keydown` в экранах нет
    (сторож `guard-panel-nav`, ADR `5480424c`). Рамка области-источника
    палитры (`.ui-source-frame`, `source-frame.ts`) — самостоятельный
    декоративный слой в подложке диалога, к панельному уровню и каретке не
    относится и `ui-panel-current` не использует (задача `b6f37215`).
16. **F6, Ctrl+Tab и Alt+цифры — записи реестра.** Литерал
    `F6`/`Shift+F6`/`Ctrl+Tab`/`Alt+<цифра>` встречается только в записях
    реестра (`app.ts`, `lib/action-registry.ts`) и словарях; действия
    `panel.*` и `tabs.container.*`/`tabs.switch.*` объявлены и привязаны в
    реестре и контексте (сторожа `guard-keymap-single-point`,
    `guard-panel-nav`).

## Каталог компонентов

| Модуль | Экспорт (barrel) | Назначение | Ссылки |
| --- | --- | --- | --- |
| `button.ts` / `button.css` | `uiButton`, `iconButton`, `BUTTON_CLASS`, `BUTTON_ACTIVE_CLASS`, `setButtonActive` | Единственный API кнопок: роли (`primary`/`neutral`/`danger`/`ghost`), плотности, состояния | задача `56f1dcb2`, требование `edc5faea` |
| `icon.ts` | `svgIcon`, `renderIcon`, `renderIconNode`, `ICON_NAMES`, `isIconName`, `loadIconCatalog`, `searchIconCatalog`, `iconAliases`, `renderLibraryIcon`, `ICON_CLASS` | **Единственный доступ к иконочной библиотеке Lucide**: рендер значка обвязки с размером/цветом/толщиной, каталог имён библиотеки (лениво), поиск по нему (в том числе по псевдонимам Lucide — возвращает канонические имена, ошибка `08b90470`) и отложенная отрисовка значка каталога по имени (вид `icon_kind='icon'`). Прямой импорт `lucide` вне фасада запрещён; эмодзи/картинки контента — не сюда | задача `6d8db38b`, ADR `bd224643`, требование `e52d249e` |
| `thought-default-icon.ts` | `renderDefaultThoughtIcon`, `THOUGHT_DEFAULT_ICON_VIEW_BOX`, `THOUGHT_DEFAULT_ICON_STROKE` | **Дефолтная иконка мысли** — встроенное облачко (форма v1): собственный inline-SVG значка, которым фолбэкается отсутствующая иконка мысли вместо эмодзи 💭. Контур — приглушённый серый токен `--text-dim`, наложенный инлайн-стилем элементов (`var()` в атрибутах SVG не работает); серый в обеих темах, отдельного файла тёмной темы нет. Размер наследует контекст (класс `icon`, как у значков Lucide) | задача `26006db4`, задача `54c82d64` |
| `tabs.ts` / `tabs.css` | `uiTabs` | Полоса вкладок диалогов и экранов (`.ui-tab*`) поверх `wa-tab-group` | задача `a57e7998`, требование `88a9225a` |
| `collapsible.ts` | `collapsibleSection` | Сворачиваемые секции (группы редактора, панели) | задача `a57e7998` |
| `nested-control.ts` | `isControlNode`, `isFromNestedControl` | **Общее правило «событие из вложенного контрола»**: контейнер, который сам обрабатывает `Space`/`Enter` (заголовок disclosure, корень облачка мысли, строка списка), не выполняет свой жест, если событие пришло от вложенной кнопки/поля, — клавишей владеет контрол. Контрол распознаётся по тегу, интерактивной роли, `contenteditable` и собственному `tabindex`; сам корень контролом не считается. Потребители — `collapsible.ts`, `list.ts`, фабрика облачка мысли | требования `0f4d4571-e20d-4237-a902-2ba4e2e5574b`/`0d64d860-63eb-42f7-a673-010d6982bfdf`, задача `eb0a132c-5fb7-4302-9b72-20b6e2d02306` |
| `messages.ts` / `messages.css` | `errorLine`, `fieldError`, `operationError`, `setStatusText`, `footerErrorLine`, классы `ERROR_LINE_CLASS`/`FIELD_ERROR_CLASS`/`FOOTER_ERROR_CLASS` | Единый вид сообщений и строк ошибок | задача `e20761c2`, требование `397c5a56` |
| `field.ts` / `field.css` | `fieldInput`, `fieldTextarea`, `fieldSelect`, `fieldRow`, `wrapClearable`, `setFieldDisabled`, классы `FIELD_*` | Поля ввода: базовые классы, подпись/подсказка/ошибка, clearable, выбор из закрытого списка. Обёртка `wrapClearable` сама перехватывает программную установку `value` и синхронизирует «✕» — отдельный синхронизатор не нужен | задача `f351b894`, требование `e64083b5`, задача `11055e57` |
| `choice-row.ts` / `choice-row.css` | `choiceRow`, `checkboxRow`, `radioRow`, `choiceControl`, `choiceGroup` | Строка-переключатель (флажок/радио) | задача `f351b894`, требование `e64083b5` |
| `segmented.ts` / `segmented.css` | `segmentedControl` | Сегментный переключатель (взаимоисключающие кнопки) | задача `f351b894` |
| `toggle.ts` / `toggle.css` | `toggleButton` | Тумблер — кнопка с состоянием «нажато» | требование `e64083b5` |
| `slider.ts` / `slider.css` | `SLIDER_CLASS`, `uiSlider`, типы `SliderOptions`/`SliderHandle` | **Диапазонный ползунок** — единый фасад числового регулятора: владелец задаёт границы, шаг, начальное значение, доступное имя и обработчики `onInput` (поток) и `onChange` (завершение); разметка, ARIA и показ текущего значения (подсказка и `aria-valuetext`) живут здесь, экран не собирает `<input type="range">` вручную (сторож `guard-ui-slider`). Реализация — нативный `<input type="range">` под классом `.ui-slider` (вендорского ползунка нет), вид — `slider.css` по токенам | ADR `54dc94b8-ac5e-4942-9186-1b7daf9e2ecb`, задача `ea1b5f14-420b-4aac-8e8c-b8aa21bfbed1` |
| `progress-bar.ts` / `progress-bar.css` | `PROGRESS_BAR_CLASS`, `PROGRESS_BAR_FILL_CLASS`, `PROGRESS_BAR_INDETERMINATE_CLASS`, `progressBar`, типы `ProgressBarOptions`/`ProgressBarHandle` | **Полоса прогресса** — единый фасад индикатора хода операции: `role="progressbar"`, `aria-valuemin`/`aria-valuemax`, `aria-valuenow` в определённом состоянии, доступное имя обязательно (`ariaLabel` или `ariaLabelledBy`), неопределённый ход — без `aria-valuenow` и с движущейся заливкой; экран не пишет `role="progressbar"` и не строит `<progress>` сам (сторож `guard-ui-progress-bar`). В коллекции эталонов члена не было — разработан по Q17 техпроекта; вид — `progress-bar.css` по токенам темы, движение гасится при `prefers-reduced-motion` | задача `423a4288-469d-4058-8645-b420d4ad9743`, техпроект `6d4161de-1751-4a9a-992d-4042c55c07e1` (Q17) |
| `badge.ts` / `badge.css` | `badge`, `setBadgeText` | Метка/счётчик (тоны, виды) | задача `f351b894` |
| `zoom-indicator.ts` / `zoom-indicator.css` | `ZOOM_INDICATOR_CLASS`, `zoomIndicator`, `setZoomIndicator` | **Индикатор масштаба полотна** — общий помощник (значок лупы и проценты, класс `.ui-zoom`) для строки поиска карты и строки итогов «Структур мыслей»; экраны задают только класс-модификатор раскладки, значение — доля `canvasZoom` (1 = 100%) | задача `62ad518e` |
| `file-path-field.ts` | `filePathField` | «Поле + Обзор…» | задача `f351b894` |
| `color-field.ts` | `colorField` | Поле цвета: picker + hex | задача `f351b894` |
| `popover.ts` / `popover.css` | `openPopover`, `placeUnderAnchor`, `placeAtCursor`, классы `POPOVER_*` | Общая всплывающая панель: вид, позиционирование, закрытие (клик вне/Escape/скролл/фокус) | задача `dd1f47d4`, требование `f74f1aae` |
| `comment.ts` / `comment.css` | `commentShell`, классы `COMMENT_*` | Каркас просмотра/правки комментария: рамка, панель действий, состояния, режим `data-mode` | задача `9cb87c42`, требование `24ca6770` |
| `splitter.ts` / `splitter.css` | `uiSplitter`, `wireSplitter`, `splitterElement`, `SPLITTER_CLASS` | Разделитель/ресайзер: pointer-drag и гриф; ось/знак/min/max задаёт владелец | задача `50f57b82` |
| `state.ts` | `select`, `selectMany`, `deepEqual` | Реактивные селекторы поверх store (основа списков) | задача `60fcc702`, требование `628d33ee` |
| `nav-core.ts` | `NAV_KEY_ACTIONS`, `resolveNavAction`, `nextNavIndex`, `listTargetIndex`, `pickSpatialTarget`, `shouldDrawCurrentFrame`, `isEditingTarget`, `nextCalendarDay`, `CalendarNavAction` | **Общее ядро клавиатурной навигации** таблиц, списков и календарной сетки: клавиши (включая `←/→` — колонки и `Ctrl+↑/↓` — свёрнутость), границы, Home/End, PgUp/PgDn, отсутствие выделения, выбор пространственной цели, отсечка полей ввода; движение каретки календаря — дни стрелками, Home/End — края недели сети, PgUp/PgDn — месяцы с прижатием числа | ADR `fadf99e0`, требование `93115633`, задача `7893e429`, задача `15236418`, требование `6423f147`, задача `fd6aa128` |
| `tab-order.ts` | `collectFocusables`, `isFocusableNode`, `tabStopOutside` | **Порядок обхода Tab**: единый список табулируемых остановок в нативном порядке (явный `tabindex`, видимость, фокусируемость) и ближайшая остановка за пределами контейнера в его области фокуса (диалог или документ). Общий для каркаса диалога (ловушка Tab, дефолтный фокус) и `list.ts`: с вложенного поля roving-списка Tab выводится явно — `tabindex=-1` не входит в tabbable-список `focus-trap`, и без цели фокус «заворачивал» на первый элемент диалога. Модуль только читает DOM | требование `6136196f`, работа `0d842b67`, ошибка `ed26b7a3` |
| `list.ts` | `createListNav`, `LIST_CONTENT_CHANGED_EVENT`, `notifyListContentChanged` | **Общий компонент списка**: навигация списков (лента «Дневника», библиотека «Публикаций») через ядро — ↑/↓, Home/End, PgUp/PgDn, `Ctrl+↑/↓`; разметку caller рисует keyed-сверкой. Режим roving включается `targetOf` (стоп строки): контейнер — одна Tab-остановка — `tabindex=0` у текущей строки, без каретки — у Tab-стопа первой строки (Tab входит в список на строку), у остальных строк и их фокусируемых потомков `-1`, пустой список Tab пропускается; DOM-фокус следует за кареткой, стоп строки не считается вложенным контролом. Tab/Shift+Tab из roving-списка уводят фокус наружу и гасят навигацию (перерисовка не возвращает его); с вложенного контрола цель берётся через `tabStopOutside`; пробел активирует текущую строку отдельной записью реестра `list.activate.space` (не-roving-списки пробел не получают). `ListNavHandle.handleKey` — программный вход того же обработчика для моста поля поиска. Вложенный компонент, пересобирающий DOM строки (редактор значения-связи после резолва подписи), объявляет на своём корне всплывающее `LIST_CONTENT_CHANGED_EVENT` — список переприменяет стопы без `refresh()`: новые контролы иначе возвращаются в Tab | ADR `fadf99e0-83bb-44e9-ad86-181794f07c4e`/`53c47ec6-ee6d-4eaa-bfc1-17c7695d9642`, требования `93115633-a211-4f5d-8bf0-df945d2852f7`/`6136196f-c063-4027-8b4e-55af9ad3bf1e`/`9564a82a-bf08-4614-8c19-689d293ea414`, задача `7893e429-cacf-429b-be69-3fea40f4ac86`, ошибки `be095da7-952d-4023-873c-6e46a3eea274`/`e13a6c24-255c-4da7-acdd-ab217f5ad203`, задачи `7d3e3818-e857-4461-b58e-5b7ede88b989`/`0d842b67-8ddf-410b-b1d0-b4aef3f928d5`/`9ccc567b-20c2-4839-9347-752b8f073529` |
| `search-nav.ts` | `bindSearchNav`, `SearchNavTarget`, `SEARCH_NAV_KEYS`, `SEARCH_NAV_CONTEXT_ID` | **Мост «поле поиска → навигация списка»**: ↑/↓, Home/End, PgUp/PgDn, Enter и `Ctrl+↑/↓` (с модификаторами) из первой строки поиска уходят в `handleKey` штатного списка через общеклиентский диспетчер; своих правил клавиш и локальных `keydown` нет, фокус остаётся в поле. `←/→` намеренно не передаются — каретка поля (решение — карточка моста). Наличие моста у списков с поиском проверяет `guard-list-nav`, полноту набора — `guard-search-nav-modifiers` | требование `11ddd910`, стандарт `b6b2821d`, ошибка `58981cf5`, ADR `fadf99e0`, задачи `15236418`, `7d3e3818` |
| `nav-activation.ts` | `registerNavActivation`, `unregisterNavActivation`, `activateNavAt`, `navRovingAt`, `restoreNavRoving`, типы `NavActivate`/`NavRovingHooks` | **Шов активации контейнеров каретки**: контейнер списка/таблицы регистрирует активацию своего текущего элемента — `F2` («править текущий») исполняет то же действие, что `Enter`, без второго разбора клавиш. Необязательные хуки `token()`/`restore(token)` отдают и восстанавливают roving-позицию после перерисовки (память входа в панель). Реестр — `WeakMap` по корню, снимается `unregisterNavActivation` в `destroy`; новых клавиш не объявляет | ADR `b420b08c-c538-4ec8-816c-2c8a4cafcb4d`, требования `1a4dbd86-83e5-42b3-81ad-402fcb73e0e2`/`6136196f-c063-4027-8b4e-55af9ad3bf1e`/`c3aeba74-295d-472c-8d4f-04beccd36bda`, задача `d4286655-4168-4038-a301-64a2bf8236ba` |
| `focus-anchor.ts` | `FOCUS_ANCHOR_ATTR`, `FOCUS_ANCHOR_SELECTOR` | **Якорь возврата клавиатурного фокуса списку** — единый атрибут `data-focus-anchor` на корне контейнера навигации: его несут оба фасада списков (`tree.ts`, `table.ts`), а каркас `lib/dialog.ts` по нему возвращает фокус списку после закрытия диалога (правило 10 требования). Модуль без зависимостей — одно имя атрибута на весь клиент, чтобы фасад не выпадал из механизма молча | требование `11ddd910-758c-4101-b3a8-5fb38db570ea`, ошибка `28d69bc6-ea12-4a42-b454-b1f080669f8e` |
| `current-element.ts` / `current-element.css` | `registerCaretContainer`, `unregisterCaretContainer`, `setCurrent`, `getCurrent`, `firstCaretKey`, `restoreCaret`, `releaseCaret`, `currentCaret`, `applyCaretFrame`, `clearCaret`, `onCaretChange`, `CARET_FRAME_CLASS`, `currentElementInternals`, типы `Caret*`/`SetCurrentOptions` | **Навигационная каретка — «текущий элемент окна»**: одна позиция `{containerId, key}` на активное окно, две механики контейнера (`roving` tabindex / `aria-activedescendant`), один класс рамки `.ui-caret-frame`, персист позиции per-контейнер колбэками владельца (`ui_state`, L4 / L4+tab), правило двухрамочности через `shouldDrawCurrentFrame`; в `inert`/`aria-hidden`-поддереве (тело свёрнутой панели) рамка не рисуется. Клавиш не заводит — правила в `nav-core.ts`. Зависимости и единственность класса стережёт `guard-caret-module` | ADR `d99c9d78`, element `c2e1a8d5`, требования `0a3a15d4`/`85770e64`/`b369b777`/`e45dfd2a`/`b55a1d87`/`6136196f`/`2699cf7a`/`82b1ab9b`, задачи `5246bd93`/`02a99e32` |
| `panel-nav.ts` / `panel-nav.css` | `declarePanel`, `removePanel`, `nextPanel`, `prevPanel`, `activePanel`, `canJumpToPanel`, `jumpToPanel`, `panelOrder`, `hasPanels`, `registerFilterPanelsControl`, `filterPanelsJumpAvailable`, `jumpToFilterPanels`, `onPanelEnter`, `panelNavInternals`, классы `UI_PANEL_CLASS`/`UI_PANEL_HEADER_CLASS`, типы `PanelSpec`/`PanelHandle`/`PanelTarget`/`PanelId`/`FilterPanelsControl` | **Панельное дерево рабочего стола** — единственный владелец понятия «панель экрана»: `role="region"` с подписью из i18n, pre-order обход по объявлению (`parentId`) с циклом в пределах экрана, скрытые панели вне обхода (в т.ч. под `.hidden`/`inert`/`aria-hidden`-предком), активная панель — по фокусу (`focusin`), цель входа через каретку `current-element.ts` (текущий элемент → первая строка непустого списка → заголовок → последний узел с фокусом → первый фокусируемый элемент тела, а без объявленного тела — разметки корня → сама панель), заголовок-кнопка (`aria-expanded`/`aria-controls`, Space/Enter) только у сворачиваемых панелей, тело свёрнутой — вне Tab; о программном переходе (F6/Shift+F6) подписчики узнают через `onPanelEnter` — уже после расстановки фокуса. Прямые прыжки `panel.jump.*` (требование `0c1e12f6`, задача `b2238b7c`) входят программно тем же путём, что F6+Enter: `jumpToPanel` (предикат доступности — `canJumpToPanel`), отборы — `jumpToFilterPanels` поверх рукоятки экрана `registerFilterPanelsControl` (`FilterPanelsControl`: `isAvailable`/`show`/`panelId`). Клавиш F6 не перехватывает: действия реестра класса `navigation` в `app.ts`, исполняет `lib/keymap.ts`. Группы/полки/секции панелями не объявляются | ADR `5480424c`, element `af1b8485`, требования `cced8e02`/`dbd411e1`/`7cf92fd8`/`6d842f7c`/`0f4d4571`/`80b15fe0`/`b69d1740`/`3c7e92e6`/`0c1e12f6`, задачи `59271539`/`02a99e32`/`b2238b7c` |
| `source-frame.ts` / `source-frame.css` | `SOURCE_FRAME_CLASS`, `mountSourceFrame`, `sourceFrameRect`, типы `SourceFrameHandle`/`SourceFrameRect` | **Рамка области-источника** — декоративное кольцо поверх затемнения модального диалога: элемент живёт в подложке диалога между фоном и окном (`z-index: -1`), повторяет прямоугольник запомненного контейнера поверхности, пересчитывается на `resize` окна, `pointer-events: none`, скрыт при нулевой/отсоединённой области. Не панельная рамка (`ui-panel-current`) и не каретка (`.ui-caret-frame`), фокус и клавиши не трогает | ADR «Рамка области-источника палитры команд», задача `b6f37215` |
| `strip-nav.ts` | `bindStripNav`, тип `StripNavSpec` | **Стрелки горизонтальной полосы кнопок**: ←/→ переводят фокус по кнопкам полосы (без заворота на краях), ↓ на кнопке-меню раскрывает меню штатным кликом; клавиши — записи реестра `STRIP_ACTION_DEFS` (`strip.left`/`strip.right`/`strip.openMenu`), своих `keydown` нет. Меню над полосой читает стрелки само (профиль `keyboard` в `menu.ts`) | задача `02a99e32`, элемент `af1b8485` |
| `drag-list.ts` / `drag-list.css` | `createDragList`, `dragHandle`, классы `DRAG_*` | **Общий drag-фасад ручного порядка**: сортируемый список поверх `createListNav` — pointer-драг с порогом, клон-призрак, линии вставки, авто-скролл, отмена `Escape` (`cancelOnEscape`) и клавиатурный сдвиг `Alt+↑/↓` (действия ядра `moveUp`/`moveDown`). Группа — «соседи одного родителя»; drag-логика только здесь | задача `d13fd645`, ADR `fadf99e0`, задача `223f7d50` |
| `drag-tree.ts` / `drag-tree.css` | `createDragTree`, `resolveDragTreeRowTarget`, `DRAG_TREE_OVER_EMPTY_CLASS`, интерфейсы `DragTree*` | **Общий drag-фасад кросс-группового переноса узлов дерева**: pointer-жест с порогом, клон-призрак, авто-скролл, подсветка цели (`before`/`after`/`empty`), `Shift`-признак копирования, отмена `Escape` через `lib/keymap`; цель броска (`groupId`, `index`) резолвит адаптер вызывающего. Нужен там, где контракт `drag-list` («порядок одной группы») недостаточен; цели пересчитываются по точке `pointerup` | задача `31b228f0`, ADR `442e7ff5`, ADR `e538090f` |
| `keyed-list.ts` | `reconcileKeyed`, `DEFAULT_KEY_ATTR` | Инкрементальная сверка списка по ключу (identity неизменных узлов) | задача `6952c619`, ADR keyed-обновления |
| `scroll-anchor.ts` | `preserveScroll` | Возврат позиции прокрутки при легитимной полной пересборке | задача `3bfef1f7` |
| `table.ts` / `table.css` | `createTable`, классы `TABLE_*`, `cycleSort`, `sortRows`, `cellText`, `rowsToTsv` | Единственный способ сборки списков (модель таблицы); строки — вендорский Grid, выделение синхронизируется точечно; навигация — из общего ядра `nav-core.ts` | задача `dad2b029`, требование `93115633`, задача `d59fdfb9`, задача `7893e429` |
| `table-grid.ts` | `vaadinGridAdapter` | Адаптер модели таблицы к Vaadin Grid | задача `dad2b029` |
| `tree.ts` / `tree.css` | `createTree`, классы `TREE_*`, `treeVisibleIds`, `treeFilterKeepIds` | Единое дерево списков (типы, категории); коллекция строк — на keyed-сверке | задача `d1c15a2d`, требование `0086037c`, задача `d59fdfb9` |
| `task-panel.ts` / `task-panel.css` | `mountTaskPanel`, `TaskPanelView`, `TaskPanelActions`, `shiftIso`, классы `TASK_PANEL_*` | Панель «Задачи и напоминания» над лентой «Дневника»: группы, секции, счётчики, строки (чекбокс/сырая инлайн-правка), массовые команды и подсветка «Обновить»; данные и действия — колбэками экрана | задача `64f7976a`, элементы `f76ed829`/`15f8ea2f`/`498f23e0` |
| `task-list.ts` | `mountTaskList`, `TaskListOptions`, `TaskListHandle` | **Единая компонента списка задач** обоих экранов (панель «Дневника» и зона «Задачи» карточки мысли): источник `period`/`thought`, загрузка, операции строк, массовые команды с «Отменить», устаревание и realtime-маркер «Обновить», вложенные строки и исправления; экраны — тонкие обвязки | задача `7446eb25`, требования `0e85b66e`/`e6af8b9e` |
| `task-panel-model.ts` | `taskGroupingMode`, `groupPanelRows`, `taskRowView`, `taskRowsForFilter`, `planTaskBulk`, `replaceTaskLine`, `reminderPanelRows`, `panelMarkerAdvanced`, `panelNeedsRefresh` | Чистая модель панели: пороги 1/2–14/15–50/>50, неделя сети, секции, счётчики, фильтр массовых команд и строки, маркер `max_revision`, вхождения напоминаний | задача `64f7976a`, требования `6762adb0`/`0e85b66e`/`e6af8b9e` |
| `chip-list.ts` / `chip-list.css` | `chipList`, классы `CHIP_*` | Чипы выбранных значений с крестиком и полем добавления | требование `d1cd2095` |
| `publication-cloud.ts` / `publication-cloud.css` | `createPublicationCloud`, классы `PUBLICATION_CLOUD_*` | Облачко публикации: прямые углы, значок-книга, контекстное меню (Открыть/Читать/Найти на полке) и крестик снятия владельца; единственное место показа облачка публикации | замечание Б2 приёмки задачи `b02ef1cf` |
| `empty-state.ts` / `empty-state.css` | `emptyState`, `loadingState`, `errorState`, классы `EMPTY_STATE_*`/`LOADING_STATE_CLASS`/`ERROR_STATE_CLASS` | «Пусто/грузлю/ошибка» с подсказкой и точкой входа к действию | задача `d7b7c367`, требование `e514768f` |
| `register.ts` | (side-effect импорт) | Регистрация вендора и подключение CSS в правильном порядке | задача `95dd50b9` |

## Карта токенов

Нетематические токены (шкалы типографики/отступов, геометрия, длительности,
группа `--user-*`) объявлены в `client/src/renderer/styles/tokens.css`;
тематические значения (цвета, тени, радиусы, `--focus-accent`) — в файлах тем
`client/src/renderer/lib/ui/themes/{current,blue-topaz,catppuccin,nordic,retronotes,wasp}.css`
по блоку на режим (ADR `de24adef`, требование `7cc0cdad`). Тема выбирается
атрибутом `data-theme`, режим — `data-mode` на корне документа; дефолт —
`current` (светлый блок объявлен на `:root`). Полноту набора токенов в каждой
теме и режиме и контраст пары `--accent`/`--accent-fg` (≥ 4.5:1) стережёт
`guard-ui-theme-tokens`; прямые цвета вне файлов тем запрещены.
`styles.css` — манифест модулей стилей,
см. `styles/`. Компоненты `lib/ui` ссылаются только на токены.

**Фокус-цвет** (требование `c19cbb81`, задача `136575c9`) — один семантический
токен с тремя ролями: полоса фокуса карты и рамка мысли, открытой в редакторе;
пара «основа/слой» (на основе — `--focus-accent` файла темы, в не-основном слое
— runtime `--layer-focus-stripe` из `layers.colors`; фон холста —
`var(--layer-bg, var(--bg))`); акцент выделения текущего элемента на всех
прочих экранах (отбор, таблицы, дневник, события, публикации, модалки).
Потребители берут цвет только цепочкой
`var(--layer-focus-stripe, var(--focus-accent, var(--accent)))`; мягкий фон
выделения — `color-mix` от неё. Кольца экранов (в том числе рамка
навигационной каретки `.ui-caret-frame`) — цепочкой
`var(--layer-focus-ring-screen, var(--focus-accent, var(--accent)))`.
Реестр потребителей и запрет литералов — сторож `guard-focus-color-consumers`.

**Шкалы оформления** (требование `0dddd939`, сторож `guard-ui-tokens`):

- типографика: `--font-size-3xs`…`--font-size-2xl` (10→20px),
  `--font-weight-normal|medium|semibold|bold`;
- отступы: `--space-1`…`--space-8` (2→16px);
- радиусы: `--radius-s|m|l|xl|pill` (+ алиасы `--radius-sm`, `--radius`,
  `--radius-cloud`) — имена общие для всех тем, значения задаёт файл темы;
- состояния и геометрия: `--transition-hover`, `--state-disabled-opacity`,
  `--hit-area`, `--hit-area-min`, `--tree-indent`.

**Пользовательские токены** (`--user-*`, требование `e2895c24`, сторож
`guard-ui-user-tokens`) — аспекты, которые планируется отдать пользователю
в настройках оформления; переопределяются подстановкой на корне документа:

- шрифты: `--user-font-ui`, `--user-font-mono`, `--user-font-size`;
- холст: `--user-canvas-bg`, `--user-canvas-image`, `--user-canvas-dot`;
- комментарии: `--user-comment-font-size`, `--user-comment-line-height`,
  `--user-comment-bg`, `--user-comment-color`, `--user-comment-link`.

**Маппинг на вендора** (обе карты — unlayered, поэтому перекрывают слои
вендора; одна карта красит обе темы):

- `client/src/renderer/lib/ui/tokens.css` — ETN → `--wa-*` (Web Awesome);
- `client/src/renderer/lib/ui/vaadin-tokens.css` — ETN → `--vaadin-*`
  (Vaadin Grid, задача `cf4f8f70`).

Карта `tokens.css` держит группы поверхностей/текста/фокуса, `brand`,
`success`/`warning`/`danger`/`neutral` и типографику кода. Полноту связности
проверяет `lib-ui-tokens.test.ts` (нет висячих `var(--token)`).

## Порядок CSS

Каталог — источник CSS-словаря (`.ui-btn*`, `.ui-field*`, `.ui-table` и т. д.).
`lib/ui/register.ts` подключает: стили вендора → файлы тем
(`themes/*.css`, импортом, не `@import` в `styles.css`) → `tokens.css` →
CSS фасадов. Порядок внутри `register.ts` значим (см. грабли `36889dd6` и
раздел «Как пользоваться», п. 4). Правила вида лежат в
`client/src/renderer/styles/**` (модульный CSS, задача `de23c709`).

## Сторожа

Все запреты каталога проверяются обычным `npm -w @etn/client test`:
`guard-ui-facades` (barrel, вендор, диалоги), `guard-ui-buttons`,
`guard-ui-fields`, `guard-ui-comment`, `guard-ui-popover`, `guard-ui-tables`,
`guard-ui-tree`, `guard-ui-empty-state`, `guard-ui-states`,
`guard-ui-discoverability`, `guard-ui-hit-area`, `guard-ui-container`,
`guard-ui-tokens`, `guard-ui-theme-tokens`, `guard-ui-user-tokens`, `guard-ui-i18n`,
`guard-ui-licenses`, `guard-ui-dialog`, `guard-ui-icons`, `guard-ui-slider`
(диапазонный регулятор собирается только общим фасадом `uiSlider`: экран не
строит нативный `<input type="range">` сам), `guard-ui-progress-bar` (полоса
прогресса собирается только общим фасадом `progressBar`: экран не пишет
`role="progressbar"` и не строит `<progress>` сам), `guard-keyed-lists`,
`guard-list-nav`, `guard-drag-channel`, `guard-caret-module` (навигационная
каретка: зависимости модуля `current-element.ts`, отсутствие перехвата клавиш,
единственность класса `.ui-caret-frame`), `guard-nav-caret` (единственный
владелец контейнера каретки и `aria-activedescendant`, курсорная рамка только
у карты и дерева), `guard-panel-nav` (регион и подпись панели, рамка панельного
уровня, клавиши панельного уровня и прыжки — только реестр), `guard-screen-panels`
(объявление и снятие панелей экранов), `guard-keymap-single-point` (F6/Shift+F6,
Ctrl+Tab и Alt+цифры — записи реестра; Space/Enter на заголовке панели и группы —
через диспетчер/элемент-scoped обработчик), `guard-ui-readme-map` (полнота этой
карты: каждый модуль `lib/ui/*.ts` заведён строкой каталога).
