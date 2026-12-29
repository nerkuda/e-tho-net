/**
 * Глобальные команды `app.ts` живут в реестре действий (задача 95424d9c,
 * ТП «Реестр действий и исполнитель» f2c5bc5f, версия 0.17.1).
 *
 * Контракт:
 *  - глобальные команды объявлены записями реестра: `scope: 'global'`, класс
 *    `text` у копирования/вставки мысли и `navigation` у поиска карты, масштаба,
 *    переходов по экранам и настроек (задача 70d8105d); сочетания — прежние
 *    наборы, в привязках `globalKeyBindings()` литеральных сочетаний больше нет
 *    (требования f806ea75, c00c0439);
 *  - названия действий и контекста — i18n-ключи, существующие во всех трёх
 *    локалях: палитра и редактор сочетаний находят команды по названию
 *    (требования 9fbc6041, 238aa693);
 *  - под модальным диалогом глобальные команды молчат БЕЗ собственной проверки
 *    `hasOpenDialog` в обработчике — правило даёт диспетчер через
 *    `setGlobalBlockPredicate(hasOpenDialog)` (требование 4cf6e0b3).
 *
 * Тест поднимает клавиатуру продакшн-проводкой `initKeyboard()` (как
 * `main.ts`), поэтому обрыв проводки предиката или регистрации реестра краснит
 * его, а не остаётся незамеченным.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';

/** Строка поиска карты: прыжок `panel.jump.search` ставит фокус именно в неё. */
let searchInput: ShimElement | null = null;

/** Минимальное событие клавиатуры (форма — как в `keymap.test.ts`). */
interface FakeKeyEvent {
  key: string;
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  repeat: boolean;
  defaultPrevented: boolean;
  target: EventTarget | null;
  preventDefault(): void;
}

function keyEvent(init: Partial<FakeKeyEvent>): KeyboardEvent {
  const event: FakeKeyEvent = {
    key: init.key ?? '',
    code: init.code ?? '',
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    repeat: init.repeat ?? false,
    defaultPrevented: init.defaultPrevented ?? false,
    target: init.target ?? null,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
  };
  return event as unknown as KeyboardEvent;
}

/** Полная форма `Thought` — снимок буфера читает каждое поле. */
function thought(id: string): any {
  return {
    id,
    title: `Мысль ${id}`,
    type_id: null,
    icon: null,
    icon_kind: 'emoji',
    icon_attachment_id: null,
    active: true,
    is_protected: false,
    is_root: false,
    marked_for_deletion: false,
    marked_for_deletion_at: null,
    marked_for_deletion_by: null,
    fg_color: null,
    bg_color: null,
    font_bold: null,
    font_italic: null,
    font_underline: null,
    font_strike: null,
    synonyms: [],
    version: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

/** Минимальные `document`/`window`/`navigator` шимы (до первого импорта). */
function shimDom(): void {
  (globalThis as any).HTMLElement = ShimElement;
  searchInput = new ShimElement('INPUT', 'search-input');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    body: new ShimElement('body'),
    documentElement: { style: {} },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => undefined,
    querySelector: (selector: string) => (selector === '.search-input' ? searchInput : null),
    activeElement: null,
    getSelection: () => null,
  };
  const win = ((globalThis as any).window ?? ((globalThis as any).window = {})) as Record<
    string,
    unknown
  >;
  win.setTimeout = setTimeout;
  win.clearTimeout = clearTimeout;
  win.dispatchEvent = () => undefined;
  win.addEventListener = () => undefined;
  win.removeEventListener = () => undefined;
  win.etn = {
    thoughts: {
      get: async (_networkId: string, id: string) => thought(id),
      resolve: async (_networkId: string, ids: string[]) => ids.map((id) => thought(id)),
    },
    comments: { list: async () => [] },
    properties: { get: async () => [] },
    attachments: { list: async () => [] },
    links: { listByThought: async () => null },
    types: { listTypeProperties: async () => [] },
    // Зум откладывает сохранение в L4 ui_state — заглушка, чтобы таймер
    // диспетчера не падал уже после теста.
    ui: {
      getState: async () => null,
      setState: async () => undefined,
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { readText: async () => '' } },
    configurable: true,
    writable: true,
  });
}

/** Базовое состояние: рабочий стол, карта, сеть и мысль под курсором. */
function liveMapState(cursorId: string): Record<string, unknown> {
  return {
    screen: 'workspace',
    activeView: 'map',
    networkId: 'n1',
    pickerOpen: false,
    activeTabId: null,
    inaccessibleTabIds: new Set<string>(),
    selection: [],
    focus: { focused: thought(cursorId) },
  };
}

/** Продакшн-проводка клавиатуры + реальный диспетчер и реестр. */
async function installApp() {
  const keymap = await import('../src/renderer/lib/keymap.js');
  const registry = await import('../src/renderer/lib/action-registry.js');
  keymap.keymapInternals.reset();
  registry.actionRegistryInternals.reset();
  const { appInternals, initKeyboard } = await import('../src/renderer/app.js');
  initKeyboard();
  const { store } = await import('../src/renderer/state.js');
  const { hasOpenDialog } = await import('../src/renderer/lib/dialog.js');
  return {
    appInternals,
    store,
    dispatch: keymap.dispatchKeyEvent,
    runAction: keymap.runAction,
    keymap,
    registry,
    hasOpenDialog,
  };
}

/**
 * Панель строки поиска карты (требование 0c1e12f6): прыжок `panel.jump.search`
 * входит в зону и ставит фокус в поле — как F6+Enter в настоящем рабочем столе.
 *
 * Декларация — РЕАЛЬНАЯ, из `screens/workspace.ts` (задача 4c1d1fa6): дабл без
 * `firstFocusable` не поймал бы регрессию «первой целью входа стала кнопка-
 * воронка, вставленная в строку после поля».
 */
async function declareSearchPanel(): Promise<ShimElement> {
  const panels = await import('../src/renderer/lib/ui/panel-nav.js');
  panels.panelNavInternals.reset();
  const root = new ShimElement('div', 'search-row');
  const input = new ShimElement('INPUT', 'search-input');
  root.append(input);
  const { declareSearchPanelRow } = await import('../src/renderer/screens/workspace.js');
  declareSearchPanelRow(root as unknown as HTMLElement, input as unknown as HTMLInputElement);
  return input;
}

/** Открывает НАСТОЯЩИЙ модальный диалог на кнопке футера (фокус — не в поле). */
async function openModalOnButton(): Promise<() => void> {
  const { showDialog } = await import('../src/renderer/lib/dialog.js');
  const body = new ShimElement('div', 'dialog-body');
  let okButton: ShimElement | null = null;
  const close = showDialog({
    title: 'Модальный диалог',
    body: body as unknown as HTMLElement,
    buttons: [
      {
        label: 'OK',
        primary: true,
        ref: (button) => {
          okButton = button as unknown as ShimElement;
        },
      },
      { label: 'Отмена' },
    ],
  });
  assert.ok(okButton !== null, 'диалог построил кнопку «OK»');
  (okButton as any).focus();
  (globalThis as any).document.activeElement = okButton;
  return close;
}

/** Ctrl+C / Ctrl+V / Ctrl+Shift+F — глобальные команды карты. */
const COPY = { key: 'c', code: 'KeyC', ctrlKey: true } as const;
const PASTE = { key: 'v', code: 'KeyV', ctrlKey: true } as const;
const MAP_SEARCH = { key: 'f', code: 'KeyF', ctrlKey: true, shiftKey: true } as const;

/** Ожидаемые записи реестра: id, класс, сочетания (порядок — порядок показа). */
const EXPECTED = [
  { id: 'app.copyThought', actionClass: 'text', chords: ['Ctrl+C', 'Meta+C'] },
  { id: 'app.pasteThought', actionClass: 'text', chords: ['Ctrl+V', 'Meta+V'] },
  {
    id: 'panel.jump.editor',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+E', 'Shift+Meta+E'],
  },
  {
    id: 'panel.jump.plex',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+P', 'Shift+Meta+P'],
  },
  {
    id: 'panel.jump.feed',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+L', 'Shift+Meta+L'],
  },
  {
    id: 'panel.jump.search',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+F', 'Shift+Meta+F'],
  },
  // Свободный ввод на карте (задача 06c04fd7): класс `text` — в поле ввода
  // уступает нативному вводу; сочетаний нет, совпадение решает предикат
  // события (ADR eb39f13f); в палитру не входит.
  { id: 'map.freeInput', actionClass: 'text', chords: [] },
  // Свободный ввод на таймлапсе (волна 22, ошибка 9270fbc6): отдельная запись
  // той же формы — класс `text`, сочетаний нет, в палитру не входит.
  { id: 'timelapse.freeInput', actionClass: 'text', chords: [] },
  { id: 'panel.jump.filters', actionClass: 'navigation', chords: ['Ctrl+Shift+O'] },
  // Переходы к комментарию/дневнику текущей мысли (задача fd1ed139): глобальные
  // навигационные действия, сочетания — решение заказчика 2026-12-06.
  {
    id: 'thought.jumpToComment',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+M', 'Shift+Meta+M'],
  },
  {
    id: 'thought.jumpToDiary',
    actionClass: 'navigation',
    chords: ['Ctrl+Shift+D', 'Shift+Meta+D'],
  },
  {
    id: 'canvas.zoomIn',
    actionClass: 'navigation',
    // Ошибка 029452f3: Ctrl+Alt+… не конфликтует с зумом Electron.
    // Numpad покрыт формами «=»/«-»: chordsConflict связывает их с
    // NumpadAdd/NumpadSubtract как одно событие (4-й круг c81342e0),
    // отдельные Add/Subtract стали бы дублем того же нажатия.
    chords: ['Ctrl+Alt+=', 'Ctrl+Alt+Shift+=', 'Alt+Meta+=', 'Alt+Shift+Meta+='],
  },
  {
    id: 'canvas.zoomOut',
    actionClass: 'navigation',
    chords: ['Ctrl+Alt+-', 'Alt+Meta+-'],
  },
  {
    id: 'canvas.zoomReset',
    actionClass: 'navigation',
    chords: ['Ctrl+Alt+0', 'Alt+Meta+0'],
  },
  // Панельное дерево рабочего стола (ТП 5, требование b69d1740, задача 59271539):
  // F6/Shift+F6 — глобальные навигационные действия; прыжки panel.jump.* —
  // требование 0c1e12f6, задача b2238b7c.
  { id: 'panel.next', actionClass: 'navigation', chords: ['F6'] },
  { id: 'panel.prev', actionClass: 'navigation', chords: ['Shift+F6'] },
  // Закрытие активной вкладки сети (требование 837badde, задача 1dce11fd):
  // Ctrl+W — глобальное действие с подтверждением в модальном диалоге.
  { id: 'tabs.closeCurrent', actionClass: 'navigation', chords: ['Ctrl+W', 'Meta+W'] },
  // Цикл табов открытых сетей (требование d62078ac, задача 7cf99a14):
  // Ctrl+Tab/Ctrl+Shift+Tab — глобальные навигационные действия, работают и в
  // поле ввода; сети «главнее» вкладок локальных контейнеров.
  { id: 'tabs.network.next', actionClass: 'navigation', chords: ['Ctrl+Tab'] },
  { id: 'tabs.network.prev', actionClass: 'navigation', chords: ['Ctrl+Shift+Tab'] },
  // Редактор сочетаний клавиш (требование e7ff92ad, задача 23dc28a6):
  // Ctrl+F2 — глобальное навигационное действие из пакета конвенций.
  { id: 'app.shortcutEditor', actionClass: 'navigation', chords: ['Ctrl+F2'] },
  // Переходы по экранам и настройки (задача 70d8105d): умолчания пакета
  // конвенций ad2229fd — виды рабочего стола Alt+Shift+1..5, настройки Ctrl+,.
  // «Таймлапс» (задача f94af44b): новый вид — продолжение ряда Alt+Shift+6.
  { id: 'screen.map', actionClass: 'navigation', chords: ['Alt+Shift+1'] },
  { id: 'screen.structures', actionClass: 'navigation', chords: ['Alt+Shift+2'] },
  { id: 'screen.chronicle', actionClass: 'navigation', chords: ['Alt+Shift+3'] },
  { id: 'screen.timelapse', actionClass: 'navigation', chords: ['Alt+Shift+6'] },
  { id: 'screen.publications', actionClass: 'navigation', chords: ['Alt+Shift+4'] },
  { id: 'screen.activity', actionClass: 'navigation', chords: ['Alt+Shift+5'] },
  { id: 'app.settings', actionClass: 'navigation', chords: ['Ctrl+,', 'Meta+,'] },
  // Палитра команд (ТП 1f6dd64f, задача b2425b36): Ctrl+F1 — глобальное
  // навигационное действие из пакета конвенций ad2229fd, работает и в поле ввода.
  { id: 'app.commandPalette', actionClass: 'navigation', chords: ['Ctrl+F1'] },
  // Снимок окна (волна 26, задача 9ad1ea8d, решение заказчика 28.12.2026):
  // Ctrl+F3 — глобальное навигационное действие, доступно на любом экране,
  // кроме записи ролика таймлапса (предикат `screenshotCommandAvailable`).
  { id: 'app.screenshot', actionClass: 'navigation', chords: ['Ctrl+F3'] },
] as const;

/**
 * Действия панельного уровня (задача 7a3e8ded): тоже глобальные записи класса
 * `navigation` (модальность и поле ввода видит диспетчер), но привязки живут в
 * контексте `panel-level` (`panel-nav.ts`), а не в глобальном: так Escape
 * панельного уровня приоритетнее escape-перехватчиков строки поиска.
 */
const PANEL_LEVEL = [
  { id: 'panel.enter', actionClass: 'navigation', chords: ['Enter'] },
  { id: 'panel.enterTab', actionClass: 'navigation', chords: ['Tab'] },
  { id: 'panel.enterTabPrev', actionClass: 'navigation', chords: ['Shift+Tab'] },
  { id: 'panel.escape', actionClass: 'navigation', chords: ['Escape'] },
  { id: 'panel.toggle', actionClass: 'navigation', chords: ['Space'] },
  { id: 'panel.collapse', actionClass: 'navigation', chords: ['Ctrl+ArrowUp', 'Meta+ArrowUp'] },
  {
    id: 'panel.expand',
    actionClass: 'navigation',
    chords: ['Ctrl+ArrowDown', 'Meta+ArrowDown'],
  },
  { id: 'panel.move.up', actionClass: 'navigation', chords: ['ArrowUp'] },
  { id: 'panel.move.down', actionClass: 'navigation', chords: ['ArrowDown'] },
  { id: 'panel.move.left', actionClass: 'navigation', chords: ['ArrowLeft'] },
  { id: 'panel.move.right', actionClass: 'navigation', chords: ['ArrowRight'] },
] as const;

/** Все глобальные записи: контекст приложения + панельный уровень. */
const ALL_EXPECTED = [...EXPECTED, ...PANEL_LEVEL] as const;

describe('глобальные команды app.ts — записи реестра действий', () => {
  beforeEach(async () => {
    shimDom();
    await installApp();
  });

  it('сорок глобальных действий с классом и наборами сочетаний', async () => {
    const { registry } = await installApp();
    const globals = registry.actionsForScope(registry.GLOBAL_ACTION_SCOPE);
    assert.deepEqual(
      globals.map((action) => action.id).sort(),
      ALL_EXPECTED.map((item) => item.id).sort(),
      'в реестре ровно сорок глобальных действий',
    );
    for (const expected of ALL_EXPECTED) {
      const action = registry.getAction(expected.id);
      assert.ok(action !== undefined, `${expected.id} зарегистрировано`);
      assert.equal(action?.scope, 'global', `${expected.id}: глобальная область`);
      assert.equal(action?.class, expected.actionClass, `${expected.id}: класс`);
      assert.deepEqual(action?.defaultChords, [...expected.chords], `${expected.id}: сочетания`);
    }
  });

  it('переходы к ленте и отборам ограничены экранами в палитре (ошибка a2163636)', async () => {
    const { registry } = await installApp();
    assert.deepEqual(registry.getAction('panel.jump.feed')?.paletteScreens, ['chronicle']);
    assert.deepEqual(registry.getAction('panel.jump.filters')?.paletteScreens, [
      'structures',
      'chronicle',
      'activity',
    ]);
    // Строка поиска есть на «Карте» (§15.1) и на «Таймлапсе» (волна 22,
    // ошибка 9270fbc6): переход к ней ограничен этими двумя видами.
    assert.deepEqual(registry.getAction('panel.jump.search')?.paletteScreens, [
      'map',
      'timelapse',
    ]);
  });

  it('в палитре переход к строке поиска есть на Карте и Таймлапсе (волна 22)', async () => {
    await installApp();
    const { buildPaletteEntries, capturePaletteState } = await import(
      '../src/renderer/lib/command-palette.js'
    );
    const { paletteSurfaceFor } = await import('../src/renderer/lib/palette-surface.js');
    const idsOn = (
      view: 'map' | 'structures' | 'chronicle' | 'timelapse' | 'activity' | 'publications',
    ) =>
      buildPaletteEntries(
        '',
        capturePaletteState(paletteSurfaceFor('workspace.canvas', view, true)),
      ).map((entry) => entry.id);
    assert.ok(idsOn('map').includes('panel.jump.search'), 'на Карте переход к поиску есть');
    assert.ok(
      idsOn('timelapse').includes('panel.jump.search'),
      'на Таймлапсе переход к поиску есть (волна 22)',
    );
    for (const view of ['structures', 'chronicle', 'activity', 'publications'] as const) {
      assert.ok(!idsOn(view).includes('panel.jump.search'), `${view}: перехода к поиску нет`);
    }
    for (const view of [
      'map',
      'structures',
      'chronicle',
      'timelapse',
      'activity',
      'publications',
    ] as const) {
      assert.ok(
        !idsOn(view).includes('map.freeInput') && !idsOn(view).includes('timelapse.freeInput'),
        `${view}: механизм свободного ввода в палитру не входит`,
      );
    }
  });

  it('свободный ввод и поиск разведены по видам: карта ↔ таймлапс (волна 22)', async () => {
    const { store, registry } = await installApp();
    await declareSearchPanel();
    store.update(liveMapState('cursor-1') as any);
    assert.equal(registry.isActionAvailable('map.freeInput'), true, 'карта: ввод карты');
    assert.equal(registry.isActionAvailable('timelapse.freeInput'), false, 'карта: ввод таймлапса молчит');
    assert.equal(registry.isActionAvailable('panel.jump.search'), true, 'карта: поиск доступен');
    store.update({ ...liveMapState('cursor-1'), activeView: 'timelapse' } as any);
    assert.equal(registry.isActionAvailable('map.freeInput'), false, 'таймлапс: ввод карты молчит');
    assert.equal(
      registry.isActionAvailable('timelapse.freeInput'),
      true,
      'таймлапс: свободный ввод доступен',
    );
    assert.equal(
      registry.isActionAvailable('panel.jump.search'),
      true,
      'таймлапс: Ctrl+Shift+F доступен',
    );
  });

  it('в привязках нет литеральных сочетаний — только id действий реестра', async () => {
    const { appInternals } = await installApp();
    const bindings = appInternals.globalKeyBindings();
    assert.equal(bindings.length, EXPECTED.length, 'по одной привязке на действие');
    for (const binding of bindings) {
      assert.equal(binding.registry, true, `${binding.command}: сочетания из реестра`);
      assert.equal(binding.chord, undefined, `${binding.command}: литерального сочетания нет`);
      assert.ok(
        EXPECTED.some((item) => item.id === binding.command),
        `${binding.command}: id из перечня глобальных действий`,
      );
    }
  });

  it('Ctrl+F2 редактора сочетаний не конфликтует с другими глобальными привязками', async () => {
    const { registry } = await installApp();
    assert.deepEqual(
      registry.chordConflicts(registry.GLOBAL_ACTION_SCOPE),
      [],
      'занятость глобальной области без дублей: Ctrl+F2 принадлежит только app.shortcutEditor',
    );
  });

  it('названия действий и контекста есть во всех трёх локалях (палитра находит по названию)', async () => {
    const { registry } = await installApp();
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { ru } = await import('../src/renderer/lib/locales/ru.js');
    const { en } = await import('../src/renderer/lib/locales/en.js');
    const { zh } = await import('../src/renderer/lib/locales/zh.js');
    for (const expected of ALL_EXPECTED) {
      const action = registry.getAction(expected.id);
      assert.ok(action !== undefined, `${expected.id} зарегистрировано`);
      if (action === undefined) continue;
      for (const locale of [ru, en, zh] as unknown as Array<Record<string, string>>) {
        assert.ok(
          (locale[action.titleKey] ?? '').trim() !== '',
          `${expected.id}: ключ названия ${action.titleKey} есть в локали`,
        );
        assert.ok(
          (locale[action.scopeTitleKey] ?? '').trim() !== '',
          `${expected.id}: ключ контекста ${action.scopeTitleKey} есть в локали`,
        );
      }
      const titleKey = action.titleKey as Parameters<typeof t>[0];
      const scopeKey = action.scopeTitleKey as Parameters<typeof t>[0];
      assert.ok(t(titleKey).trim() !== '', `${expected.id}: название локализуется`);
      assert.ok(t(scopeKey).trim() !== '', `${expected.id}: контекст локализуется`);
    }
    // Названия fd1ed139 — дословно по заказчику (решение 2026-12-06), не
    // переформулировать: палитра и редактор сочетаний берут их из словаря.
    assert.equal(
      ru['action.thought.jumpToComment' as keyof typeof ru],
      'Перейти в комментарий',
    );
    assert.equal(
      ru['action.thought.jumpToDiary' as keyof typeof ru],
      'Перейти к дневнику текущей мысли',
    );
    assert.equal(en['action.thought.jumpToComment' as keyof typeof en], 'Go to comment');
    assert.equal(
      en['action.thought.jumpToDiary' as keyof typeof en],
      "Go to the current thought's diary",
    );
  });

  it('переходы к экранам названы «Открыть …», а не подписями закладок видов (задача ff5ce798)', async () => {
    const { registry } = await installApp();
    const { ru } = await import('../src/renderer/lib/locales/ru.js');
    const { en } = await import('../src/renderer/lib/locales/en.js');
    const { zh } = await import('../src/renderer/lib/locales/zh.js');
    // Названия подтверждены заказчиком 2026-12-06: в палитре и редакторе
    // сочетаний команда говорит, что ОТКРЫВАЕТ экран, а не повторяет ярлык
    // закладки. Ключи собственные (`action.screen.*`), сочетания и доступность
    // не меняются.
    const names: ReadonlyArray<readonly [string, string, string, string, string]> = [
      ['screen.map', 'action.screen.map', 'Открыть карту мыслей', 'Open thought map', '打开想法地图'],
      [
        'screen.structures',
        'action.screen.structures',
        'Открыть структуры мыслей',
        'Open thought structures',
        '打开想法结构',
      ],
      ['screen.chronicle', 'action.screen.chronicle', 'Открыть дневник', 'Open diary', '打开日记'],
      [
        'screen.timelapse',
        'action.screen.timelapse',
        'Открыть таймлапс',
        'Open timelapse',
        '打开时间轴',
      ],
      [
        'screen.publications',
        'action.screen.publications',
        'Открыть публикации',
        'Open publications',
        '打开出版物',
      ],
      ['screen.activity', 'action.screen.activity', 'Открыть события', 'Open events', '打开事件'],
    ];
    for (const [id, titleKey, ruText, enText, zhText] of names) {
      const action = registry.getAction(id);
      assert.ok(action !== undefined, `${id} зарегистрировано`);
      if (action === undefined) continue;
      assert.equal(action.titleKey, titleKey, `${id}: собственный ключ названия`);
      assert.ok(
        !action.titleKey.startsWith('workspace.view.'),
        `${id}: название не совпадает с ключом подписи закладки`,
      );
      assert.equal(ru[titleKey as keyof typeof ru], ruText, `${id}: ru-название`);
      assert.equal(en[titleKey as keyof typeof en], enText, `${id}: en-название`);
      assert.equal(zh[titleKey as keyof typeof zh], zhText, `${id}: zh-название`);
    }
    // Подписи закладок видов не менялись: переименованы только команды.
    assert.equal(ru['workspace.view.map' as keyof typeof ru], 'Карта мыслей');
    assert.equal(ru['workspace.view.structures' as keyof typeof ru], 'Структуры мыслей');
    assert.equal(ru['workspace.view.chronicle' as keyof typeof ru], 'Дневник');
    assert.equal(ru['workspace.view.timelapse' as keyof typeof ru], 'Таймлапс');
    assert.equal(ru['workspace.view.publications' as keyof typeof ru], 'Публикации');
    assert.equal(ru['workspace.view.activity' as keyof typeof ru], 'События');
  });
});

describe('глобальные действия из реестра молчат под модальным диалогом (требование 4cf6e0b3)', () => {
  beforeEach(async () => {
    shimDom();
    await installApp();
  });

  it('без собственной проверки: правило даёт только предикат диспетчера', async () => {
    const { store, dispatch, keymap, hasOpenDialog } = await installApp();
    const { setCursor } = await import('../src/renderer/canvas/kbd-nav.js');
    store.update(liveMapState('cursor-1') as any);
    setCursor('cursor-1');
    const close = await openModalOnButton();
    try {
      // С предикатом (как в приложении) команды молчат.
      assert.equal(dispatch(keyEvent(COPY)), false, 'Ctrl+C под диалогом не перехвачен');
      assert.equal(dispatch(keyEvent(PASTE)), false, 'Ctrl+V под диалогом не перехвачен');
      assert.equal(
        dispatch(keyEvent(MAP_SEARCH)),
        false,
        'Ctrl+Shift+F под диалогом не перехвачен',
      );
      assert.equal(searchInput?.focused, false, 'поиск карты не получил фокус за подложкой');

      // Без предиката тот же обработчик исполняется — значит собственной
      // проверки `hasOpenDialog` в нём нет: модальность даёт диспетчер.
      keymap.setGlobalBlockPredicate(null);
      assert.equal(dispatch(keyEvent(COPY)), true, 'обработчик сам диалог не проверяет');
      keymap.setGlobalBlockPredicate(hasOpenDialog);
    } finally {
      close();
      setCursor(null);
      store.update({ selection: [], focus: null } as any);
    }
  });

  it('после закрытия диалога глобальные команды снова работают', async () => {
    const { store, dispatch } = await installApp();
    const { setCursor } = await import('../src/renderer/canvas/kbd-nav.js');
    store.update(liveMapState('cursor-1') as any);
    setCursor('cursor-1');
    const input = await declareSearchPanel();
    const close = await openModalOnButton();
    close();
    try {
      assert.equal(dispatch(keyEvent(COPY)), true, 'Ctrl+C снова перехвачен');
      assert.equal(dispatch(keyEvent(MAP_SEARCH)), true, 'Ctrl+Shift+F снова перехвачен');
      assert.equal(input.focused, true, 'прыжок снова ставит фокус в строку поиска карты');
    } finally {
      setCursor(null);
      store.update({ selection: [], focus: null } as any);
    }
  });
});

describe('условия состояния — в enabled записей, а не в when/обработчике (требование c066e494)', () => {
  beforeEach(async () => {
    shimDom();
    await installApp();
  });

  it('runAction вне карты отказывает зуму и копированию — палитра видит недоступность', async () => {
    const { store, runAction, registry } = await installApp();
    store.update({ ...liveMapState('cursor-1'), activeView: 'chronicle' } as any);
    assert.equal(runAction('canvas.zoomIn'), false, 'зум на Дневнике не исполняется');
    assert.equal(store.state.canvasZoom, 1, 'масштаб не изменился');
    assert.equal(runAction('app.copyThought'), false, 'копирование на Дневнике недоступно');
    assert.equal(runAction('app.pasteThought'), false, 'вставка на Дневнике недоступна');
    assert.equal(
      runAction('panel.jump.search'),
      false,
      'поиск вне карты и таймлапса недоступен (волна 22)',
    );
    assert.equal(runAction('timelapse.freeInput'), false, 'свободный ввод таймлапса вне таймлапса недоступен');
    assert.equal(registry.isActionAvailable('timelapse.freeInput'), false);
    assert.equal(
      registry.isActionAvailable('canvas.zoomIn'),
      false,
      'палитра видит действие недоступным',
    );
    assert.equal(registry.isActionAvailable('app.copyThought'), false);
  });

  it('переходы к комментарию/дневнику мысли доступны только при текущей мысли, панельный уровень снимают', async () => {
    const { store, registry, runAction } = await installApp();
    const panels = await import('../src/renderer/lib/ui/panel-nav.js');
    const JUMPS = ['thought.jumpToComment', 'thought.jumpToDiary'] as const;

    store.update({ ...liveMapState('cursor-1'), focus: null } as any);
    for (const id of JUMPS) {
      assert.equal(registry.isActionAvailable(id), false, `${id}: без мысли недоступен`);
      assert.equal(runAction(id), false, `${id}: нажатие не перехвачено`);
      const action = registry.getAction(id);
      assert.equal(
        action?.unavailableHintKey,
        'commandPalette.needsThought',
        `${id}: в палитре причина отказа`,
      );
      assert.equal(action?.paletteScreens, undefined, `${id}: глобальная видна на всех экранах`);
    }

    // В редакторе связь, активной каретки нет — текущей мысли нет (6267e254).
    store.update({
      ...liveMapState('cursor-1'),
      editorTarget: { kind: 'link', id: 'l1', link: { id: 'l1' } },
    } as any);
    assert.equal(
      registry.isActionAvailable('thought.jumpToComment'),
      false,
      'редактор со связью — адресата нет',
    );

    store.update({ ...liveMapState('cursor-1'), editorTarget: null } as any);
    for (const id of JUMPS) {
      assert.equal(registry.isActionAvailable(id), true, `${id}: мысль карты — адресат есть`);
    }

    // Панельный уровень F6 снимается тем же путём, что в `jumpToPanel`: иначе
    // рамка панели перехватывает Enter после перехода (п. 3 DoD fd1ed139).
    panels.panelNavInternals.reset();
    const root = new ShimElement('div', 'editor-panel');
    panels.declarePanel({
      id: 'workspace.editor',
      labelKey: 'action.scope.global',
      root: root as unknown as HTMLElement,
      caretContainerId: null,
    });
    assert.equal(panels.nextPanel(), true, 'панельный уровень включён');
    assert.equal(panels.isPanelLevelActive(), true);
    assert.equal(runAction('thought.jumpToComment'), true, 'переход к комментарию исполнен');
    assert.equal(panels.isPanelLevelActive(), false, 'панельный уровень снят до перехода');
    assert.equal(runAction('thought.jumpToDiary'), true, 'переход к дневнику исполнен');
  });

  it('F6/Shift+F6 молчат в правке комментария и остаются глобальными в строке задачи (b8a8420f)', async () => {
    const { registry, runAction } = await installApp();
    const panels = await import('../src/renderer/lib/ui/panel-nav.js');
    panels.panelNavInternals.reset();
    const root = new ShimElement('div', 'editor-panel');
    panels.declarePanel({
      id: 'workspace.editor',
      labelKey: 'action.scope.global',
      root: root as unknown as HTMLElement,
      caretContainerId: null,
    });
    const doc = (globalThis as any).document as Record<string, unknown>;
    const body = doc['body'] as ShimElement;

    assert.equal(registry.isActionAvailable('panel.next'), true, 'на панелях F6 доступен');
    assert.equal(registry.isActionAvailable('panel.prev'), true, 'и Shift+F6 доступен');

    // Правка постоянного комментария: корень поля помечен реестром источника
    // (`data-etn-comment-field`) и классом правки; активен его CM6-редактор.
    const comment = new ShimElement('div', 'md-field md-field--editing');
    comment.setAttribute('data-etn-comment-field', '1');
    const commentContent = new ShimElement('div', 'cm-content');
    comment.append(commentContent);
    body.append(comment);
    doc['activeElement'] = commentContent;
    assert.equal(registry.isActionAvailable('panel.next'), false, 'в правке комментария F6 снят');
    assert.equal(registry.isActionAvailable('panel.prev'), false, 'Shift+F6 снят');
    assert.equal(runAction('panel.next'), false, 'нажатие не перехвачено — жест остаётся полю');

    // Строка задачи — тоже md-поле в правке, но БЕЗ атрибута реестра: признак
    // режима не должен строиться по `.cm-content`/`.md-field--editing`.
    const task = new ShimElement('div', 'md-field md-field--editing');
    const taskContent = new ShimElement('div', 'cm-content');
    task.append(taskContent);
    body.append(task);
    doc['activeElement'] = taskContent;
    assert.equal(registry.isActionAvailable('panel.next'), true, 'строка задачи не снимает F6');
    assert.equal(runAction('panel.next'), true, 'F6 снова перехвачен панельным уровнем');

    doc['activeElement'] = null;
    assert.equal(registry.isActionAvailable('panel.next'), true, 'без фокуса — по панелям');
  });

  it('панель выбора сети и заглушка «нет доступа» закрывают зум, на карте — исполняют', async () => {
    const { store, runAction } = await installApp();
    store.update({ ...liveMapState('cursor-1'), pickerOpen: true } as any);
    assert.equal(runAction('canvas.zoomIn'), false, 'панель выбора сети накрывает холст');
    assert.equal(store.state.canvasZoom, 1);

    store.update({
      ...liveMapState('cursor-1'),
      activeTabId: 't1',
      inaccessibleTabIds: new Set(['t1']),
    } as any);
    assert.equal(runAction('canvas.zoomIn'), false, 'заглушка «Нет доступа» накрывает холст');

    store.update(liveMapState('cursor-1') as any);
    assert.equal(runAction('canvas.zoomIn'), true, 'на видимой карте зум исполняется');
    assert.ok(store.state.canvasZoom > 1, `масштаб вырос: ${store.state.canvasZoom}`);
  });

  it('клавиатура: зум работает на «Структурах» и молчит на «Дневнике», поиск карты — только карта', async () => {
    const { store, dispatch } = await installApp();
    const zoomIn = { key: '=', code: 'Equal', ctrlKey: true, altKey: true } as const;
    const structures = { ...liveMapState('cursor-1'), activeView: 'structures' } as Record<
      string,
      unknown
    >;
    store.update(structures as any);
    // «Структуры» рисуются от того же canvasZoom, что и карта: зум — своё
    // действие поверхности (ошибка e1336b58), доступное и из палитры.
    assert.equal(dispatch(keyEvent(zoomIn)), true, 'зум в Структурах перехвачен');
    assert.ok(store.state.canvasZoom > 1, `масштаб дерева вырос: ${store.state.canvasZoom}`);
    assert.equal(dispatch(keyEvent(MAP_SEARCH)), false, 'Ctrl+Shift+F в Структурах молчит');
    // Ctrl+C в Структурах поддерживается (supportsThoughtCopy).
    assert.equal(dispatch(keyEvent(COPY)), true, 'Ctrl+C в Структурах работает');

    // Дневник: копирование мысли не поддерживается — нативное поведение,
    // масштаб холста не исполняется (ошибка 63967c21).
    store.update({ ...liveMapState('cursor-1'), activeView: 'chronicle' } as any);
    assert.equal(dispatch(keyEvent(COPY)), false, 'Ctrl+C на Дневнике не перехвачен');
    assert.equal(dispatch(keyEvent(PASTE)), false, 'Ctrl+V на Дневнике не перехвачен');
    assert.equal(dispatch(keyEvent(zoomIn)), false, 'зум на Дневнике молчит');
  });
});

describe('вкладки активного контейнера: Alt+цифры (требование 31980c9d)', () => {
  beforeEach(async () => {
    shimDom();
    await installApp();
  });

  /** Таб сети минимальной формы: циклу Ctrl+Tab нужны id и порядок. */
  function networkTab(tabId: string, slot: number): Record<string, unknown> {
    return { tab_id: tabId, slot_idx: slot, network_id: `n-${tabId}` };
  }

  /** Зарегистрированный контейнер с фокусом внутри: корень + ребёнок. */
  async function installContainer(count: number) {
    const containers = await import('../src/renderer/lib/tab-containers.js');
    containers.tabContainerInternals.reset();
    const root = new ShimElement('div', 'probe-container');
    const child = new ShimElement('div', 'probe-child');
    root.append(child);
    const calls: number[] = [];
    let current = count;
    containers.registerTabContainer({
      root: () => root as unknown as HTMLElement,
      count: () => current,
      activate: (index) => calls.push(index),
    });
    (globalThis as any).document.activeElement = child;
    containers.tabContainerInternals.sync();
    return {
      containers,
      root,
      child,
      calls,
      setCount: (next: number): void => {
        current = next;
      },
    };
  }

  it('девять записей: Alt+1…Alt+9, область контейнеров, без класса, локали', async () => {
    const { registry } = await installApp();
    const { t } = await import('../src/renderer/lib/i18n.js');
    const { ru } = await import('../src/renderer/lib/locales/ru.js');
    const { en } = await import('../src/renderer/lib/locales/en.js');
    const { zh } = await import('../src/renderer/lib/locales/zh.js');
    for (let slot = 1; slot <= 9; slot += 1) {
      const action = registry.getAction(`tabs.container.${slot}`);
      assert.ok(action !== undefined, `tabs.container.${slot} зарегистрировано`);
      assert.equal(action?.scope, 'tabs-container', 'область — контейнеры вкладок');
      assert.equal(action?.class, undefined, 'класс — только у глобальных действий');
      assert.deepEqual(action?.defaultChords, [`Alt+${slot}`], 'сочетание по номеру');
      for (const locale of [ru, en, zh] as unknown as Array<Record<string, string>>) {
        assert.ok(
          (locale[action!.titleKey] ?? '').trim() !== '',
          `tabs.container.${slot}: ключ названия ${action!.titleKey} есть в локали`,
        );
        assert.ok(
          (locale[action!.scopeTitleKey] ?? '').trim() !== '',
          `tabs.container.${slot}: ключ области ${action!.scopeTitleKey} есть в локали`,
        );
      }
      assert.ok(
        t(action!.titleKey as Parameters<typeof t>[0]).trim() !== '',
        'название локализуется',
      );
    }
  });

  it('Alt+2 переключает вторую вкладку контейнера под фокусом, Alt+9 — последнюю', async () => {
    const { dispatch } = await installApp();
    const { calls } = await installContainer(3);

    assert.equal(dispatch(keyEvent({ key: '2', code: 'Digit2', altKey: true })), true);
    assert.deepEqual(calls, [1], 'вторая вкладка — индекс 1');

    assert.equal(dispatch(keyEvent({ key: '9', code: 'Digit9', altKey: true })), true);
    assert.deepEqual(calls, [1, 2], 'Alt+9 — последняя вкладка набора');
  });

  it('вне контейнера и в контейнере с одной вкладкой — молчит', async () => {
    const { dispatch } = await installApp();
    const single = await installContainer(1);

    const alt1 = { key: '1', code: 'Digit1', altKey: true } as const;
    assert.equal(dispatch(keyEvent(alt1)), false, 'одна вкладка — не перехватывается');

    single.setCount(2);
    (globalThis as any).document.activeElement = new ShimElement('div', 'outside');
    single.containers.tabContainerInternals.sync();
    assert.equal(dispatch(keyEvent(alt1)), false, 'фокус вне контейнера — не перехватывается');
  });

  it('модальный диалог глушит Alt+цифры: фокус уходит из контейнера', async () => {
    const { dispatch } = await installApp();
    const { containers } = await installContainer(3);
    const close = await openModalOnButton();
    try {
      containers.tabContainerInternals.sync();
      assert.equal(dispatch(keyEvent({ key: '1', code: 'Digit1', altKey: true })), false);
    } finally {
      close();
    }
  });

  it('Ctrl+Tab при одном табе не перехватывается, при двух — перехватывается', async () => {
    const { dispatch, store, registry } = await installApp();
    store.update({
      screen: 'workspace',
      tabs: [networkTab('t1', 0)],
      activeTabId: 't1',
    } as any);
    assert.equal(registry.isActionAvailable('tabs.network.next'), false, 'один таб — недоступно');

    store.update({
      tabs: [networkTab('t1', 0), networkTab('t2', 1)],
    } as any);
    assert.equal(registry.isActionAvailable('tabs.network.next'), true, 'два таба — доступно');
    assert.equal(dispatch(keyEvent({ key: 'Tab', code: 'Tab', ctrlKey: true })), true);
    assert.equal(
      dispatch(keyEvent({ key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })),
      true,
    );
  });
});
