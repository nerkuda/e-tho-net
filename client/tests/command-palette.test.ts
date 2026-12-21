/**
 * Тесты палитры команд — библиотечный модуль `lib/command-palette.ts`
 * (ТП «Палитра команд» `1f6dd64f`, ADR `8eaeaa78`, элемент `659a4261`,
 * задача `b2425b36`).
 *
 * Проверяем закрытый контракт модуля на двух уровнях:
 *   • ЧИСТАЯ модель — {@link buildPaletteEntries} и {@link filterPaletteEntries}:
 *     строки берутся только из реестра, порядок — доступные первыми, точное
 *     сочетание выше частичного (ошибка 4e0ba723) и совпадение с начала
 *     названия, поиск подстрочный по названию и по виду сочетания, несколько
 *     слов — AND, локализованные псевдонимы сочетаний (`шифт+f` = `Shift+F`,
 *     ADR `1711a783`), недоступное локальное действие несёт пометку контекста;
 *   • ДИАЛОГ на каркасе `lib/dialog.ts`: поле поиска — `combobox`, строки —
 *     `option` с `aria-activedescendant` у поля, Enter на доступной строке
 *     закрывает палитру ДО исполнения (`runAction`), Enter на недоступной не
 *     исполняет и не закрывает, пустой результат — заглушка `emptyState` в той
 *     же области списка, повторный вход поднимает открытую палитру.
 *
 * DOM — шим (`./dom-shim.js`), как у тестов диалогов-списков: каркас
 * `lib/dialog.ts` в шиме не меняется.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';

import { ShimElement } from './dom-shim.js';
import { pressThroughDispatcher } from './key-press.js';

function installShim(): void {
  const html = new ShimElement('html');
  const commentField = new ShimElement('div', 'md-field');
  const bodyEl = new ShimElement('body');
  (globalThis as any).document = {
    createElement: (tag: string) => new ShimElement(tag),
    createElementNS: (_ns: string, tag: string) => new ShimElement(tag),
    documentElement: html,
    body: bodyEl,
    activeElement: bodyEl,
    activeElementTracking: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    // Область комментария для палитры: атрибут ставит
    // `editor/comment-source.ts`, режим правки — класс `md-field--editing`.
    querySelectorAll: (selector: string) => {
      if (selector === '.editor') return ((globalThis as any).__editorHosts as ShimElement[]) ?? [];
      if (selector === '.md-field') return ((globalThis as any).__mdFields as ShimElement[]) ?? [];
      if (selector !== '[data-etn-comment-field]') return [];
      const mode = (globalThis as any).__commentFieldMode as string;
      if (mode === 'none') return [];
      commentField.classList.toggle('md-field--editing', mode === 'edit');
      return [commentField];
    },
  };
  (globalThis as any).__commentFieldMode = 'view';
  // Поле области комментария наружу: тесты ставят в него фокус — поверхность
  // считается активной, только когда пользователь в ней (ошибка 79118079).
  (globalThis as any).__commentField = commentField;
  const windowListeners: Array<{ type: string; fn: (event: unknown) => void; capture: boolean }> =
    [];
  (globalThis as any).__windowListeners = windowListeners;
  (globalThis as any).window = {
    innerWidth: 1200,
    innerHeight: 800,
    addEventListener: (
      type: string,
      fn: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) => {
      const capture =
        options === true || (typeof options === 'object' && options?.capture === true);
      windowListeners.push({ type, fn, capture });
    },
    removeEventListener: (
      type: string,
      fn: (event: unknown) => void,
      options?: boolean | { capture?: boolean },
    ) => {
      const capture =
        options === true || (typeof options === 'object' && options?.capture === true);
      const index = windowListeners.findIndex(
        (listener) => listener.type === type && listener.fn === fn && listener.capture === capture,
      );
      if (index >= 0) windowListeners.splice(index, 1);
    },
  };
  (globalThis as any).HTMLElement = ShimElement;
}

installShim();

const { closeDialog, hasOpenDialog, showDialog } = await import('../src/renderer/lib/dialog.js');
const { t } = await import('../src/renderer/lib/i18n.js');
const keymap = await import('../src/renderer/lib/keymap.js');
const {
  GLOBAL_ACTION_SCOPE,
  actionRegistryInternals,
  defineActions,
  registerMechanismActions,
  registerUiKeymapActions,
} = await import('../src/renderer/lib/action-registry.js');
const {
  buildPaletteEntries,
  capturePaletteState,
  commandPaletteInternals,
  filterPaletteEntries,
  openCommandPalette,
  paletteQueryWords,
  registerPaletteActions,
} = await import('../src/renderer/lib/command-palette.js');
const { normalizeChord } = await import('../src/renderer/lib/keymap-chords.js');
const { chordLabelInternals } = await import('../src/renderer/lib/chord-label.js');
const { setPaletteSurfaceHost } = await import('../src/renderer/lib/palette-surface-host.js');
const { declarePanel, nextPanel, panelNavInternals } = await import(
  '../src/renderer/lib/ui/panel-nav.js'
);

import type { PaletteEntry, PaletteState } from '../src/renderer/lib/command-palette.js';

/** Снимок диспетчера без затенений: стек — только глобальный контекст. */
function emptyState(panel: PaletteState['panel'] = 'map'): PaletteState {
  return {
    stack: ['global'],
    editableFocus: false,
    shadows: new Map(),
    overrides: {},
    panel,
    // По умолчанию модель считает, что область комментария на поверхности есть
    // (редактор открыт), но правка не идёт; точечные кейсы меняют это.
    commentArea: true,
    commentEditing: false,
    // Владелец вложений у поля — по умолчанию нет; кейсы вставки картинки
    // включают его точечно (ошибка eb49417c).
    commentAttachments: false,
    // Вставка мыслей и шаблон типа мысли — по умолчанию неприменимы; кейсы
    // ошибки d90a5e64 включают их точечно.
    commentThoughtInsert: false,
    commentTemplate: false,
    // Поверхности команд редактора и markdown-зума: по умолчанию закрыты.
    editor: false,
    markdownArea: false,
  };
}

/** Строка палитры — независимое ожидание: заполняем только читаемые поля. */
function entry(
  id: string,
  title: string,
  options: {
    available?: boolean;
    chord?: string;
    chordForms?: string[];
    notes?: string[];
    custom?: boolean;
  } = {},
): PaletteEntry {
  return {
    id,
    title,
    chord: options.chord ?? '',
    notes: options.notes ?? [],
    custom: options.custom ?? false,
    available: options.available ?? true,
    chordForms: options.chordForms ?? [],
  };
}

/** Действия фикстуры: глобальные, локальное в поле комментария и жест лупы. */
function registerFixtures(): void {
  defineActions([
    {
      id: 'panel.jump.editor',
      titleKey: 'action.panel.jump.editor',
      scopeTitleKey: 'action.scope.global',
      scope: GLOBAL_ACTION_SCOPE,
      class: 'navigation',
      defaultChords: ['Ctrl+Shift+E'],
    },
    {
      id: 'action.app.pasteThought',
      titleKey: 'action.app.pasteThought',
      scopeTitleKey: 'action.scope.global',
      scope: GLOBAL_ACTION_SCOPE,
      class: 'text',
      defaultChords: ['Ctrl+V', 'Meta+V'],
    },
    {
      id: 'app.settings',
      titleKey: 'userMenu.settings',
      scopeTitleKey: 'action.scope.global',
      scope: GLOBAL_ACTION_SCOPE,
      class: 'navigation',
      defaultChords: ['Ctrl+,', 'Meta+,'],
    },
    {
      id: 'comment.bold',
      titleKey: 'comment.cmd.bold',
      scopeTitleKey: 'comment.scope.field',
      scope: 'comment-field',
      defaultChords: ['Ctrl+B'],
    },
    {
      id: 'imageZoom.toggle',
      titleKey: 'action.imageZoom.show',
      scopeTitleKey: 'action.scope.global',
      scope: GLOBAL_ACTION_SCOPE,
      class: 'navigation',
      defaultChords: ['Ctrl'],
      gesture: true,
    },
  ]);
}

function body(): ShimElement {
  return (globalThis as any).document.body as ShimElement;
}

/** Все подложки диалогов: верхняя — последняя. */
function backdrops(): ShimElement[] {
  return body().children.filter((c) => c.classList.contains('dialog-backdrop'));
}

function paletteBackdrop(): ShimElement {
  const all = backdrops();
  assert.equal(all.length, 1, 'палитра открыта одна');
  return all[0]!;
}

/** Поле поиска палитры — `combobox`, объявляющий текущую строку. */
function searchOf(backdrop: ShimElement): ShimElement {
  const input = backdrop
    .querySelectorAll('input')
    .find((node) => node.getAttribute('role') === 'combobox');
  assert.ok(input !== undefined, 'поле поиска — combobox');
  return input!;
}

/** Строки списка действий в порядке показа. */
function rowsOf(backdrop: ShimElement): ShimElement[] {
  return backdrop.querySelectorAll('.command-palette-row');
}

function rowOf(backdrop: ShimElement, actionId: string): ShimElement | null {
  return (
    rowsOf(backdrop).find((row) => row.getAttribute('data-key') === `action:${actionId}`) ?? null
  );
}

/** Ввод запроса тем же событием, что у живого поля. */
function typeQuery(input: ShimElement, value: string): void {
  input.value = value;
  input.emit('input', { target: input });
}

/** Нажатие из поля поиска: контекст моста кладёт `focusin` поля. */
function pressInSearch(input: ShimElement, key: string): void {
  input.emit('focusin', {});
  pressThroughDispatcher({
    key,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    target: input,
    preventDefault: () => undefined,
  });
  input.emit('focusout', {});
}

/** Подпись футера палитры: подсказка клавиш или причина отказа. */
function footerTextOf(backdrop: ShimElement): string {
  return backdrop.querySelector('[data-footer-hint]')?.textContent ?? '';
}

/** Текущий фокус документа (шим ведёт его при вызовах `focus`). */
function activeElement(): unknown {
  return (globalThis as any).document.activeElement;
}

/** Кнопка диалога по подписи. */
function footerButtonOf(backdrop: ShimElement, label: string): ShimElement {
  const button = backdrop.querySelectorAll('button').find((node) => node.textContent === label);
  assert.ok(button !== undefined, `в диалоге есть кнопка «${label}»`);
  return button!;
}

/** Поверхности палитры — для очистки реестра контейнеров между тестами. */
const PALETTE_SURFACES = [
  'map',
  'structures',
  'chronicle',
  'activity',
  'publications',
  'editor',
] as const;

/** Снять регистрации контейнеров поверхностей (реестр модульный, как каретка). */
function clearSurfaceHosts(): void {
  for (const surface of PALETTE_SURFACES) setPaletteSurfaceHost(surface, null);
}

/** Контейнер поверхности с прямоугольником, подключённый к телу документа. */
function registerSurfaceHost(
  surface: (typeof PALETTE_SURFACES)[number],
  rect: { left: number; top: number; width: number; height: number },
): ShimElement {
  const node = new ShimElement('div', `${surface} view-host`);
  node.rect = {
    left: rect.left,
    top: rect.top,
    right: rect.left + rect.width,
    bottom: rect.top + rect.height,
    width: rect.width,
    height: rect.height,
  };
  body().append(node);
  // Шим изображает HTMLElement для проверяемого кода; приведение — только в тесте.
  setPaletteSurfaceHost(surface, node as unknown as HTMLElement);
  return node;
}

/** Рамка области-источника в подложке палитры. */
function frameOf(backdrop: ShimElement): ShimElement | null {
  return backdrop.querySelector('.ui-source-frame');
}

/** Событие `resize` окна (шим копит слушателей в `__windowListeners`). */
function fireWindowResize(): void {
  const listeners =
    ((globalThis as any).__windowListeners as Array<{ type: string; fn: () => void }>) ?? [];
  for (const listener of [...listeners]) {
    if (listener.type === 'resize') listener.fn();
  }
}

/** Число наблюдений за `resize` окна (рамка источника ставит одно). */
function resizeListenerCount(): number {
  const listeners = ((globalThis as any).__windowListeners as Array<{ type: string }>) ?? [];
  return listeners.filter((listener) => listener.type === 'resize').length;
}

/**
 * Нажатие в диалоге записи: оно принимается временным window-capture-
 * слушателем (как в живом окне), а не диспетчером.
 */
function pressCapturedIn(
  capture: ShimElement,
  init: {
    key: string;
    code?: string;
    ctrlKey?: boolean;
    altKey?: boolean;
    shiftKey?: boolean;
    metaKey?: boolean;
  },
): void {
  const listeners: Array<{ type: string; capture: boolean; fn: (event: unknown) => void }> = (
    (globalThis as any).__windowListeners ?? []
  ).filter((listener: { type: string; capture: boolean }) => {
    return listener.type === 'keydown' && listener.capture;
  });
  const event = {
    type: 'keydown',
    key: init.key,
    code: init.code ?? '',
    target: activeElement(),
    repeat: false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    metaKey: init.metaKey ?? false,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      /* гашение не проверяется */
    },
  };
  for (const listener of [...listeners]) listener.fn(event);
  void capture;
}

/** Дождаться микрозадач асинхронных ветвей (запись настроек, подтверждение). */
async function settlePalette(): Promise<void> {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
}

/** Подменяет мост настроек: запись карты переназначений проходит. */
function stubPaletteSettings(): Array<{ key: string; value: unknown }> {
  const calls: Array<{ key: string; value: unknown }> = [];
  (globalThis as any).window.etn = {
    me: {
      setSetting: async (key: string, value: unknown) => {
        calls.push({ key, value });
      },
      getSettings: async () => ({}),
    },
  };
  return calls;
}

beforeEach(() => {
  installShim();
  // Реестры модулей живут дольше одного DOM-окружения: контейнеры поверхностей
  // (задача b6f37215) и панельное дерево снимаем вместе с прежним документом.
  clearSurfaceHosts();
  panelNavInternals.reset();
  for (let i = 0; i < 20; i += 1) closeDialog();
  keymap.setKeymapOverrides({});
  keymap.keymapInternals.reset();
  actionRegistryInternals.reset();
  // Память последней выполненной команды — модульная (задача fd7a27f7):
  // модуль импортируется один раз, состояние протекает между тестами.
  commandPaletteInternals.reset();
  // Действие самой палитры (F2) модуль регистрирует при загрузке; реестр
  // сбрасывается между проверками, поэтому регистрируем его здесь повторно.
  registerPaletteActions();
  // Клавиатура интерфейсных модулей (мост поиска, список, диалог) — тоже
  // регистрируется при загрузке; после сброса возвращаем её на место.
  registerUiKeymapActions();
  registerFixtures();
});

describe('command-palette: модель строк и поиск', () => {
  it('строки — только реестр: название, действующее сочетание, пометки состояния', () => {
    const entries = buildPaletteEntries('', emptyState('editor'));
    assert.deepEqual(
      entries.map((item) => item.id),
      [
        'panel.jump.editor',
        'action.app.pasteThought',
        'app.settings',
        'comment.bold',
        'imageZoom.toggle',
      ],
      'порядок — порядок реестра, своего перечня команд нет',
    );

    const jump = entries[0]!;
    assert.equal(jump.title, t('action.panel.jump.editor'), 'название — из словаря по titleKey');
    assert.equal(jump.chord, 'Ctrl+Shift+E', 'подпись действующего сочетания');
    assert.equal(jump.available, true, 'глобальное действие доступно');
    assert.deepEqual(jump.notes, [], 'пометок нет');

    // Локальное действие вне своего места: недоступно и с позитивной пометкой
    // места (ревизия элемента 659a4261, п. 1) — без слова «контекст».
    const bold = entries[3]!;
    assert.equal(bold.available, false, 'поле комментария не в стеке');
    assert.deepEqual(
      bold.notes,
      [t('commandPalette.commentEditOnly')],
      'пометка называет место, где действие доступно',
    );

    // Жест не назначается и подписью сочетания не притворяется.
    const gesture = entries[4]!;
    assert.equal(gesture.chord, '', 'у жеста подписи сочетания нет');
    assert.deepEqual(gesture.chordForms, [], 'жест не ищется по сочетанию');
  });

  it('действие без сочетания: строка есть, «Не назначено», поиск находит', () => {
    defineActions([
      {
        id: 'probe.chordless',
        titleKey: 'action.panel.jump.plex',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: [],
      } as any,
    ]);
    const entries = buildPaletteEntries('', emptyState('editor'));
    const row = entries.find((item) => item.id === 'probe.chordless');
    assert.ok(row !== undefined, 'действие без сочетания показано по составу');
    assert.equal(row!.chord, t('shortcutEditor.chord.none'), 'в колонке сочетания — «Не назначено»');
    assert.deepEqual(row!.chordForms, [], 'по сочетанию не ищется — сочетаний нет');
    assert.deepEqual(
      filterPaletteEntries(entries, t('action.panel.jump.plex')).map((item) => item.id),
      ['probe.chordless'],
      'поиск по названию находит действие',
    );

    // После назначения клавиши палитра показывает назначенное сочетание.
    keymap.setKeymapOverrides({ 'probe.chordless': 'Ctrl+Alt+Q' });
    const assigned = buildPaletteEntries('', {
      ...emptyState('editor'),
      overrides: keymap.getKeymapOverrides(),
    }).find((item) => item.id === 'probe.chordless');
    assert.equal(assigned?.chord, 'Ctrl+Alt+Q');
    assert.equal(assigned?.custom, true);
  });

  it('пользовательское сочетание помечено custom, пометки «изменено» нет', () => {
    keymap.setKeymapOverrides({ 'app.settings': 'Ctrl+Alt+F9' });
    const settings = buildPaletteEntries('', {
      ...emptyState('editor'),
      overrides: keymap.getKeymapOverrides(),
    }).find((item) => item.id === 'app.settings');
    assert.equal(settings?.chord, 'Ctrl+Alt+F9', 'действующее значение — из переопределений');
    assert.equal(settings?.custom, true, 'признак пользовательского сочетания — в строке');
    assert.deepEqual(settings?.notes, [], 'надписи «изменено» нет');
  });

  it('слова запроса — нижний регистр, несколько слов без пустых', () => {
    assert.deepEqual(paletteQueryWords('  Перейти   В  Редактор '), ['перейти', 'в', 'редактор']);
    assert.deepEqual(paletteQueryWords('   '), []);
  });

  it('пустой запрос — полный список по доступности, доступные первыми', () => {
    const entries = [
      entry('b', 'Бета', { available: false }),
      entry('a', 'Альфа'),
      entry('c', 'Вега'),
    ];
    assert.deepEqual(
      filterPaletteEntries(entries, '').map((item) => item.id),
      ['a', 'c', 'b'],
      'недоступное — после доступных',
    );
  });

  it('совпадение с начала названия идёт раньше совпадения внутри', () => {
    const entries = [entry('mid', 'Перейти в редактор'), entry('head', 'Редактор мысли')];
    assert.deepEqual(
      filterPaletteEntries(entries, 'редактор').map((item) => item.id),
      ['head', 'mid'],
    );
  });

  it('несколько слов — все обязаны найтись (AND), регистр не важен', () => {
    const entries = [entry('both', 'Вставить мысль'), entry('one', 'Вставить сочетание')];
    assert.deepEqual(
      filterPaletteEntries(entries, 'ВСТАВИТЬ МЫСЛЬ').map((item) => item.id),
      ['both'],
      'второе слово отсекает лишнее',
    );
  });

  it('поиск по сочетанию: псевдонимы модификаторов дают ту же форму', () => {
    const entries = [
      entry('fieldFind', 'Поиск', { chord: 'Ctrl+F', chordForms: ['ctrl+f'] }),
      entry('nextMatch', 'Следующее вхождение', {
        chord: 'F3',
        chordForms: ['f3'],
      }),
      entry('prevMatch', 'Предыдущее вхождение', {
        chord: 'Shift+F3',
        chordForms: ['shift+f3'],
      }),
      entry('globalSearch', 'Глобальный поиск', {
        chord: 'Ctrl+Shift+F',
        chordForms: ['ctrl+shift+f'],
      }),
      entry('plain', 'Настройки', { chord: 'Ctrl+,', chordForms: ['ctrl+,'] }),
    ];
    assert.equal(normalizeChord('шифт+f'), 'Shift+F', 'псевдоним — общая таблица разбора');
    assert.deepEqual(
      filterPaletteEntries(entries, 'шифт+f').map((item) => item.id),
      ['globalSearch', 'prevMatch'],
      '«шифт+f» находит Shift+F3 и Ctrl+Shift+F',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'shift+f').map((item) => item.id),
      filterPaletteEntries(entries, 'шифт+f').map((item) => item.id),
      '«shift+f» даёт тот же набор',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'ctrl+f').map((item) => item.id),
      ['fieldFind', 'globalSearch'],
      '«ctrl+f» находит и Ctrl+F, и Ctrl+Shift+F; точное Ctrl+F — выше частичного',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'SHIFT+CTRL+f').map((item) => item.id),
      ['globalSearch'],
      'порядок модификаторов не важен',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'ctrl+f').some((item) => item.id === 'nextMatch'),
      false,
      'частям слова обязаны найтись в одном сочетании, а не в разных',
    );
    assert.deepEqual(filterPaletteEntries(entries, 'zzz'), [], 'несовпадение — пустой список');
  });

  it('точное сочетание ранжируется выше частичного (ошибка 4e0ba723)', () => {
    const entries = [
      entry('link', 'Вставить ссылку на мысль…', {
        chord: 'Ctrl+Alt+Shift+K',
        chordForms: ['ctrl+alt+shift+k'],
      }),
      entry('transclusion', 'Вставить трансклюзию мысли…', {
        chord: 'Ctrl+Alt+Shift+T',
        chordForms: ['ctrl+alt+shift+t'],
      }),
    ];
    assert.deepEqual(
      filterPaletteEntries(entries, 'Ctrl+Alt+Shift+T').map((item) => item.id),
      ['transclusion', 'link'],
      'точное сочетание выше частичного, хотя «ссылка» идёт раньше по алфавиту',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'shift+ctrl+alt+t').map((item) => item.id),
      ['transclusion', 'link'],
      'порядок модификаторов нормализуется при точном совпадении',
    );
    assert.deepEqual(
      filterPaletteEntries(entries, 'ctrl+alt').map((item) => item.id),
      ['link', 'transclusion'],
      'частичный поиск находит оба сочетания и сохраняет порядок по названию',
    );
    assert.deepEqual(
      filterPaletteEntries(
        [
          entry('partial', 'Альфа', {
            chord: 'Ctrl+Alt+Shift+K',
            chordForms: ['ctrl+alt+shift+k'],
          }),
          entry('exact', 'Якорь', {
            chord: 'Ctrl+Alt+Shift+T',
            chordForms: ['ctrl+alt+shift+t'],
          }),
        ],
        'ctrl+alt+shift+t',
      ).map((item) => item.id),
      ['exact', 'partial'],
      'точное выше частичного, даже когда частичное первое по названию',
    );
  });

  it('нераспознанная строка ищется только по названию', () => {
    const entries = [
      entry('named', 'Перейти в панель', { chord: 'Ctrl+Shift+P', chordForms: ['ctrl+shift+p'] }),
    ];
    assert.deepEqual(filterPaletteEntries(entries, 'zzz'), [], 'по сочетанию не нашлось');
    assert.deepEqual(
      filterPaletteEntries(entries, 'ПАНЕЛЬ').map((item) => item.id),
      ['named'],
      'по названию — подстрочно и без регистра',
    );
  });
});

describe('command-palette: диалог на каркасе lib/dialog', () => {
  it('открывается списком всех действий, текущая строка объявлена полю', () => {
    (globalThis as any).__commentField.focus();
    openCommandPalette({ panel: 'editor', platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const rows = rowsOf(backdrop);
    assert.equal(rows.length, 5, 'строка на каждое действие реестра');

    const input = searchOf(backdrop);
    assert.equal(input.getAttribute('aria-expanded'), 'true', 'список раскрыт');
    const current = rows.find((row) => row.getAttribute('aria-selected') === 'true');
    assert.ok(current !== undefined, 'текущая строка выделена');
    assert.equal(
      input.getAttribute('aria-activedescendant'),
      current?.id,
      'фокус остаётся в поле, текущая строка — aria-activedescendant',
    );
    assert.equal(
      footerTextOf(backdrop),
      t('commandPalette.footerHint', ['F2']),
      'подсказки клавиш в футере (F2 — действие реестра, подпись действующая)',
    );
  });

  it('поиск фильтрует список; пустой результат — заглушка в области списка', () => {
    (globalThis as any).__commentField.focus();
    openCommandPalette({ panel: 'editor', platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);

    typeQuery(input, t('comment.cmd.bold'));
    assert.equal(rowsOf(backdrop).length, 1, 'нашлось только «Жирный»');
    assert.ok(rowOf(backdrop, 'comment.bold') !== null);
    assert.equal(
      rowOf(backdrop, 'comment.bold')?.dataset['available'],
      'false',
      'недоступное действие остаётся в списке с пометкой',
    );

    typeQuery(input, 'zzz');
    assert.equal(rowsOf(backdrop).length, 0, 'строк нет');
    const empty = backdrop.querySelector('.ui-empty');
    assert.ok(empty !== null, 'заглушка пустого результата — общий emptyState');
    assert.ok(
      (empty?.textContent ?? '').includes(t('commandPalette.emptyTitle')),
      'заголовок заглушки — из словаря',
    );
  });

  it('Enter исполняет доступное действие и закрывает палитру ДО исполнения', () => {
    const executed: string[] = [];
    openCommandPalette({
      platform: '',
      execute: (actionId) => {
        executed.push(actionId);
        assert.equal(backdrops().length, 0, 'палитра уже закрыта — модальность снята');
        return true;
      },
    });
    const backdrop = paletteBackdrop();
    typeQuery(searchOf(backdrop), t('userMenu.settings'));

    pressInSearch(searchOf(backdrop), 'Enter');

    assert.deepEqual(executed, ['app.settings'], 'исполнение — по id действия реестра');
    assert.equal(backdrops().length, 0, 'палитра закрыта');
  });

  it('Enter на действии без сочетания исполняет его', () => {
    defineActions([
      {
        id: 'probe.chordless',
        titleKey: 'action.panel.jump.plex',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: [],
      } as any,
    ]);
    const executed: string[] = [];
    openCommandPalette({
      platform: '',
      execute: (actionId) => {
        executed.push(actionId);
        return true;
      },
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('action.panel.jump.plex'));
    assert.equal(rowOf(backdrop, 'probe.chordless')?.querySelector('[data-chords]')?.textContent, t('shortcutEditor.chord.none'), 'сочетание — «Не назначено»');

    pressInSearch(input, 'Enter');

    assert.deepEqual(executed, ['probe.chordless'], 'выбор исполняет действие');
    assert.equal(backdrops().length, 0, 'палитра закрыта');
  });

  it('Enter на недоступном действии не исполняет и не закрывает палитру', () => {
    const executed: string[] = [];
    (globalThis as any).__commentField.focus();
    openCommandPalette({
      panel: 'editor',
      platform: '',
      execute: (id) => (executed.push(id), true),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('comment.cmd.bold'));

    pressInSearch(input, 'Enter');

    assert.deepEqual(executed, [], 'недоступное не исполняется');
    assert.equal(backdrops().length, 1, 'палитра остаётся открытой');
    assert.equal(
      footerTextOf(backdrop),
      t('commandPalette.enterUnavailable'),
      'причина отказа — в футере',
    );
  });

  it('поздняя пересборка не гасит доступность из-за собственной модальности (ошибка e1336b58)', () => {
    // Команда ведёт себя как `canvasZoomAvailable`: доступна, пока диалогов
    // нет. Снимок снимается ДО показа палитры — пересборка по готовности
    // раскладки идёт при открытом диалоге и обязана сохранить вердикт «после
    // закрытия», иначе первое открытие показывает команду недоступной.
    defineActions([
      {
        id: 'guard.selfModalAvailability',
        titleKey: 'userMenu.settings',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: ['Ctrl+W'],
        enabled: () => !hasOpenDialog(),
      },
    ]);
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    assert.equal(
      rowOf(backdrop, 'guard.selfModalAvailability')?.dataset['available'],
      'true',
      'при открытии — снимок «палитра закрыта»',
    );

    // Поздний ответ Keyboard API: подписи пересобираются на открытом диалоге.
    chordLabelInternals.setLayoutMap(new Map([['KeyW', 'z']]));
    try {
      const row = rowOf(backdrop, 'guard.selfModalAvailability');
      assert.equal(
        row?.querySelector('[data-chords]')?.textContent,
        'Ctrl+Z',
        'пересборка действительно прошла (подпись AZERTY)',
      );
      assert.equal(
        row?.dataset['available'],
        'true',
        'доступность осталась снимком, а не вердиктом открытого диалога',
      );
    } finally {
      chordLabelInternals.resetLayout();
    }
  });

  it('навигация из поля поиска ведёт выделение списка', () => {
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    const rows = rowsOf(backdrop);
    assert.equal(rows[0]?.getAttribute('aria-selected'), 'true', 'первая строка — текущая');

    pressInSearch(input, 'ArrowDown');

    assert.equal(rows[0]?.getAttribute('aria-selected'), 'false', 'выделение снято с первой');
    assert.equal(rows[1]?.getAttribute('aria-selected'), 'true', 'текущая — вторая строка');
  });

  it('смена запроса сбрасывает выделение на первую строку нового порядка (ошибка 4e0ba723)', () => {
    // Точное сочетание — у «Жирного» (идёт раньше по названию), частичное — у
    // «Настроек»: на частичном запросе обе строки в списке, вторая — текущая;
    // полный запрос меняет порядок, и прежняя строка остаётся в выборке —
    // текущей обязана стать первая строка нового порядка, а не прежняя.
    defineActions([
      {
        id: 'probe.exactChord',
        titleKey: 'comment.cmd.bold',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: ['Ctrl+Alt+Shift+T'],
      },
      {
        id: 'probe.partialChord',
        titleKey: 'userMenu.settings',
        scopeTitleKey: 'action.scope.global',
        scope: GLOBAL_ACTION_SCOPE,
        class: 'navigation',
        defaultChords: ['Ctrl+Alt+Shift+K'],
      },
    ]);
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);

    typeQuery(input, 'ctrl+alt');
    assert.deepEqual(
      rowsOf(backdrop).map((row) => row.getAttribute('data-key')),
      ['action:probe.exactChord', 'action:probe.partialChord'],
      'частичный запрос находит оба сочетания, первым — «Жирный»',
    );

    pressInSearch(input, 'ArrowDown');
    const before = rowsOf(backdrop).find((row) => row.getAttribute('aria-selected') === 'true');
    assert.equal(
      before?.getAttribute('data-key'),
      'action:probe.partialChord',
      'выделение ушло на вторую строку',
    );

    typeQuery(input, 'Ctrl+Alt+Shift+T');
    const rows = rowsOf(backdrop);
    assert.deepEqual(
      rows.map((row) => row.getAttribute('data-key')),
      ['action:probe.exactChord', 'action:probe.partialChord'],
      'точное сочетание ранжируется выше частичного',
    );
    const selected = rows.find((row) => row.getAttribute('aria-selected') === 'true');
    assert.equal(
      selected?.getAttribute('data-key'),
      'action:probe.exactChord',
      'текущая — первая строка нового порядка, прежняя строка не удерживает выделение',
    );
  });

  it('двойной клик по строке исполняет команду (ошибка 8c7d5990)', () => {
    const executed: string[] = [];
    openCommandPalette({
      platform: '',
      execute: (actionId) => {
        executed.push(actionId);
        return true;
      },
    });
    const backdrop = paletteBackdrop();
    const row = rowOf(backdrop, 'app.settings');
    assert.ok(row !== null, 'строка действия есть в списке');
    const list = row!.parent;
    assert.ok(list !== null, 'список палитры — родитель строки');
    // Событие подаётся контейнеру списка: шим не всплывает от строки.
    list.emit('dblclick', { target: row, preventDefault: () => undefined });

    assert.deepEqual(executed, ['app.settings'], 'двойной клик выполнил команду строки');
    assert.equal(backdrops().length, 0, 'палитра закрыта перед исполнением');
  });

  it('Escape закрывает палитру стеком диалогов, повторный вход не плодит экземпляры', () => {
    openCommandPalette({ platform: '', execute: () => true });
    pressThroughDispatcher({
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: body(),
      defaultPrevented: false,
      preventDefault: () => undefined,
    });
    assert.equal(backdrops().length, 0, 'Escape закрыл палитру');

    openCommandPalette({ platform: '', execute: () => true });
    openCommandPalette({ platform: '', execute: () => true });
    assert.equal(backdrops().length, 1, 'повторный вход поднял открытую палитру');
  });
});

/**
 * Рамка области-источника палитры (задача b6f37215, ADR «Рамка
 * области-источника палитры команд»): при открытии палитры контейнер
 * поверхности получает декоративное кольцо в подложке — поверх затемнения и под
 * окном; закрытие любой ветвью снимает его по ЗАПОМНЕННОМУ элементу.
 */
describe('command-palette: рамка области-источника (задача b6f37215)', () => {
  /** Escape через диспетчер: путь закрытия каркаса диалога. */
  function closeByEscape(): void {
    pressThroughDispatcher({
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: body(),
      defaultPrevented: false,
      preventDefault: () => undefined,
    });
  }

  it('открытие ставит рамку под окно диалога с геометрией контейнера поверхности', () => {
    registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });

    openCommandPalette({ panel: 'map', platform: '', execute: () => true });

    const backdrop = paletteBackdrop();
    const frame = frameOf(backdrop);
    assert.ok(frame !== null, 'рамка живёт в подложке палитры');
    assert.ok(frame!.parent === backdrop, 'рамка — прямой ребёнок подложки');
    const box = backdrop.querySelector('.dialog-box');
    assert.ok(box !== null, 'окно диалога смонтировано');
    assert.ok(
      backdrop.children.indexOf(frame!) < backdrop.children.indexOf(box!),
      'в подложке рамка стоит ДО окна — слой поверх затемнения и под диалогом',
    );
    assert.deepEqual(
      {
        left: frame!.style.left,
        top: frame!.style.top,
        width: frame!.style.width,
        height: frame!.style.height,
      },
      { left: '10px', top: '20px', width: '300px', height: '200px' },
      'геометрия — прямоугольник всей области вида',
    );
    assert.equal(frame!.hidden, false);
  });

  it('скрытый контейнер поверхности — рамки не видно', () => {
    registerSurfaceHost('map', { left: 0, top: 0, width: 0, height: 0 });

    openCommandPalette({ panel: 'map', platform: '', execute: () => true });

    const frame = frameOf(paletteBackdrop());
    assert.ok(frame !== null, 'слой создан');
    assert.equal(frame!.hidden, true, 'нулевая область не рисуется');
  });

  it('рамка у той поверхности, где каретка: карта и редактор зарегистрированы одновременно', () => {
    registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    registerSurfaceHost('editor', { left: 400, top: 30, width: 500, height: 400 });

    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    assert.equal(frameOf(paletteBackdrop())!.style.left, '10px', 'поверхность «Карта»');
    assert.equal(frameOf(paletteBackdrop())!.style.width, '300px');
    closeByEscape();

    openCommandPalette({ panel: 'editor', platform: '', execute: () => true });
    const frame = frameOf(paletteBackdrop());
    assert.equal(frame!.style.left, '400px', 'поверхность «Редактор»');
    assert.equal(frame!.style.top, '30px');
    assert.equal(frame!.style.width, '500px');
    assert.equal(frame!.style.height, '400px');
  });

  it('закрытие любой ветвью снимает рамку: Escape, ×, «Закрыть», Enter, execute === false', () => {
    registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    const gone = (): void => {
      assert.ok(body().querySelector('.ui-source-frame') === null, 'следов рамки нет');
    };

    // Escape.
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    assert.ok(frameOf(paletteBackdrop()) !== null, 'рамка есть до закрытия');
    closeByEscape();
    assert.equal(backdrops().length, 0);
    gone();

    // × в шапке диалога.
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    const closeIcon = paletteBackdrop()
      .querySelector('.dialog-header')!
      .querySelectorAll('button')[0];
    assert.ok(closeIcon !== undefined, 'крестик шапки отрисован');
    closeIcon!.click();
    assert.equal(backdrops().length, 0);
    gone();

    // Кнопка «Закрыть» собственного футера.
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    footerButtonOf(paletteBackdrop(), t('commandPalette.close')).click();
    assert.equal(backdrops().length, 0);
    gone();

    // Enter: палитра закрывается ДО исполнения.
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    typeQuery(searchOf(paletteBackdrop()), t('userMenu.settings'));
    pressInSearch(searchOf(paletteBackdrop()), 'Enter');
    assert.equal(backdrops().length, 0);
    gone();

    // Enter при execute === false — тот же путь закрытия.
    openCommandPalette({ panel: 'map', platform: '', execute: () => false });
    typeQuery(searchOf(paletteBackdrop()), t('userMenu.settings'));
    pressInSearch(searchOf(paletteBackdrop()), 'Enter');
    assert.equal(backdrops().length, 0);
    gone();
  });

  it('закрытие снимает слой по запомненному элементу и отпускает наблюдение resize', () => {
    registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    const before = resizeListenerCount();
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    const frame = frameOf(paletteBackdrop());
    assert.ok(frame !== null, 'рамка смонтирована');
    assert.equal(resizeListenerCount(), before + 1, 'рамка наблюдает за размером окна');

    closeByEscape();

    assert.equal(backdrops().length, 0, 'палитра закрыта');
    // Удаление подложки унесло бы слой и без явного снятия; проверяем ровно
    // снятие по ЗАПОМНЕННОМУ элементу: рамка отцеплена от подложки, а её
    // наблюдение за окном отпущено (мутация «убрать sourceFrame.remove()»).
    assert.ok(frame!.parent === null, 'рамка снята с подложки до её удаления');
    assert.equal(resizeListenerCount(), before, 'наблюдение за окном отпущено');
  });

  it('диалог поверх палитры (F2) рамку не снимает — она уходит только с палитрой', () => {
    registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    openCommandPalette({
      panel: 'map',
      platform: '',
      execute: () => true,
      configure: () => {
        showDialog({
          title: 'F2',
          size: 's',
          body: new ShimElement('div') as unknown as HTMLElement,
        });
      },
    });
    const palette = paletteBackdrop();
    typeQuery(searchOf(palette), t('userMenu.settings'));
    pressInSearch(searchOf(palette), 'F2');
    assert.equal(backdrops().length, 2, 'палитра и диалог записи поверх неё');
    assert.ok(frameOf(palette) !== null, 'рамка палитры на месте под вложенным диалогом');

    closeByEscape();
    assert.equal(backdrops().length, 1, 'закрыт только верхний диалог');
    assert.ok(frameOf(paletteBackdrop()) !== null, 'рамка палитры пережила F2');

    closeByEscape();
    assert.equal(backdrops().length, 0, 'палитра закрыта');
    assert.ok(body().querySelector('.ui-source-frame') === null, 'рамка снята вместе с палитрой');
  });

  it('панельный уровень F6 не страдает: его рамка остаётся, рамка источника — своя', () => {
    const host = registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    const panel = declarePanel({
      id: 'workspace.canvas',
      labelKey: 'panel.workspace.canvas',
      root: host as unknown as HTMLElement,
    });
    try {
      assert.equal(nextPanel(), true, 'F6 включил панельный уровень');
      assert.ok(host.classList.contains('ui-panel-current'), 'рамка панели стоит');

      openCommandPalette({ panel: 'map', platform: '', execute: () => true });
      assert.equal(panelNavInternals.levelActive(), true, 'палитра не сняла панельный уровень');
      assert.ok(
        host.classList.contains('ui-panel-current'),
        'рамка панельного уровня не подменена рамкой источника',
      );
      assert.ok(frameOf(paletteBackdrop()) !== null, 'рамка источника — свой слой в подложке');

      closeByEscape();
      assert.equal(panelNavInternals.levelActive(), true, 'после закрытия палитры уровень на месте');
      assert.ok(host.classList.contains('ui-panel-current'), 'рамка панели на месте');
    } finally {
      panel.remove();
      panelNavInternals.reset();
    }
  });

  it('рамка привязана к запомненному контейнеру: перерегистрация и снятие контейнера её не переводят', () => {
    const first = registerSurfaceHost('map', { left: 10, top: 20, width: 300, height: 200 });
    openCommandPalette({ panel: 'map', platform: '', execute: () => true });
    const frame = frameOf(paletteBackdrop());
    assert.ok(frame !== null);

    // Пока палитра открыта, рабочий стол перерегистрировал контейнер (пересборка
    // кадра вида): рамка остаётся у запомненного элемента.
    const second = new ShimElement('div', 'map view-host');
    second.rect = { left: 500, top: 50, right: 900, bottom: 450, width: 400, height: 400 };
    body().append(second);
    setPaletteSurfaceHost('map', second as unknown as HTMLElement);
    fireWindowResize();
    assert.equal(frame!.style.left, '10px', 'рамка не переехала на новый контейнер');
    assert.equal(frame!.style.width, '300px');

    // Контейнер исчез из документа: рамка скрывается, но снимается вместе с палитрой.
    first.remove();
    // Шим считает оторванный узел «подключённым» до явного флага — в браузере
    // `isConnected` у него уже `false` (та же эмуляция, что в тестах каретки).
    first.isConnected = false;
    fireWindowResize();
    assert.equal(frame!.hidden, true, 'отсоединённый контейнер скрывает кольцо');

    closeByEscape();
    assert.ok(body().querySelector('.ui-source-frame') === null, 'после закрытия следов нет');
  });
});

describe('command-palette: настройка сочетания из строки (F2)', () => {
  it('F2 открывает редактор на текущей строке и не закрывает палитру', () => {
    const configured: string[] = [];
    openCommandPalette({
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('userMenu.settings'));

    pressInSearch(input, 'F2');

    assert.deepEqual(configured, ['app.settings'], 'редактор открыт на текущем действии');
    assert.equal(backdrops().length, 1, 'палитра остаётся открытой');
  });

  it('F2 по умолчанию сразу открывает диалог записи — список сочетаний не показывается', async () => {
    const calls = stubPaletteSettings();
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('userMenu.settings'));

    pressInSearch(input, 'F2');

    const all = backdrops();
    assert.equal(all.length, 2, 'поверх палитры — диалог записи, а не редактор-список');
    const capture = all[1]!;
    assert.ok(capture.querySelector('[data-capture-chord]') !== null, 'поле нажатых клавиш есть');
    assert.ok(capture.querySelector('.shortcut-editor-row') === null, 'списка сочетаний нет');
    assert.ok(capture.querySelector('.list-dialog-body') === null, 'раскладки списка нет');
    assert.equal(
      capture.querySelector('.dialog-title')?.textContent,
      t('shortcutEditor.capture.title'),
      'заголовок — диалог записи',
    );

    // Запись сочетания и «Применить»: сохранение сразу, без «Сохранить» редактора.
    pressCapturedIn(capture, { key: 'F9', code: 'F9', ctrlKey: true, altKey: true });
    await settlePalette();
    footerButtonOf(capture, t('actions.apply')).click();
    await settlePalette();

    assert.equal(backdrops().length, 1, 'диалог записи закрыт, палитра осталась');
    assert.equal(calls.length, 1, 'карта записана сразу');
    assert.deepEqual(calls[0]?.value, { 'app.settings': 'Ctrl+Alt+F9' }, 'уехала полная карта');
    const row = rowOf(backdrop, 'app.settings');
    assert.equal(
      row?.querySelector('[data-chords]')?.textContent,
      'Ctrl+Alt+F9',
      'сочетание в строке — новое',
    );
    assert.equal(input.value, t('userMenu.settings'), 'запрос сохранён');
    assert.ok(activeElement() === input, 'фокус возвращён в поле поиска');
  });

  it('повторный F2 при открытом диалоге записи второго не создаёт', () => {
    stubPaletteSettings();
    openCommandPalette({ platform: '', execute: () => true });
    const input = searchOf(paletteBackdrop());
    typeQuery(input, t('userMenu.settings'));
    pressInSearch(input, 'F2');
    assert.equal(backdrops().length, 2, 'диалог записи открыт');

    // Фокус уже в поле диалога записи: повторное нажатие F2 не создаёт слой.
    pressInSearch(input, 'F2');
    assert.equal(backdrops().length, 2, 'второго диалога нет');
  });

  it('F2 на недоступном действии тоже открывает редактор (требование c2dde822)', () => {
    const configured: string[] = [];
    (globalThis as any).__commentField.focus();
    openCommandPalette({
      panel: 'editor',
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('comment.cmd.bold'));
    assert.equal(
      rowOf(backdrop, 'comment.bold')?.dataset['available'],
      'false',
      'действие недоступно в текущем контексте',
    );

    pressInSearch(input, 'F2');

    assert.deepEqual(configured, ['comment.bold'], 'настройка доступна и недоступному');
    assert.equal(backdrops().length, 1, 'палитра не закрыта');
  });

  it('после записи сочетания строка обновлена без сброса запроса и текущей строки', () => {
    openCommandPalette({ platform: '', execute: () => true, configure: () => undefined });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('userMenu.settings'));
    pressInSearch(input, 'F2');

    // Редактор записал переопределение и вернул фокус в поле поиска.
    keymap.setKeymapOverrides({ 'app.settings': 'Ctrl+Alt+F9' });
    input.focus();

    const row = rowOf(backdrop, 'app.settings');
    assert.equal(
      row?.querySelector('[data-chords]')?.textContent,
      'Ctrl+Alt+F9',
      'действующее сочетание — новое',
    );
    assert.equal(
      row?.dataset['custom'],
      'true',
      'пользовательское сочетание помечено data-custom — как строка редактора',
    );
    assert.deepEqual(
      row?.querySelector('[data-notes]')?.textContent,
      '',
      'надписи «изменено» нет',
    );
    assert.equal(input.value, t('userMenu.settings'), 'запрос сохранён');
    assert.equal(row?.getAttribute('aria-selected'), 'true', 'текущая строка не сброшена');
  });

  it('поздний ответ раскладки перестраивает подписи открытой палитры (задача ddaec9b0)', () => {
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const chordOf = (id: string): string =>
      rowOf(backdrop, id)?.querySelector('[data-chords]')?.textContent ?? '';

    assert.equal(chordOf('panel.jump.editor'), 'Ctrl+Shift+E', 'до раскладки — en-имя');
    try {
      // Keyboard API ответил уже после открытия палитры: подписи уточняются
      // событием готовности, без переоткрытия диалога.
      chordLabelInternals.setLayoutMap(new Map([['KeyE', 'y']]));
      assert.equal(chordOf('panel.jump.editor'), 'Ctrl+Shift+Y', 'строка перестроена');
    } finally {
      chordLabelInternals.resetLayout();
    }
  });

  it('закрытие палитры снимает подписку на готовность раскладки (задача ddaec9b0)', () => {
    const baseline = chordLabelInternals.layoutListenerCount();
    const close = openCommandPalette({ platform: '', execute: () => true });
    assert.equal(
      chordLabelInternals.layoutListenerCount(),
      baseline + 1,
      'пока палитра открыта, подписка держится',
    );
    close();
    assert.equal(
      chordLabelInternals.layoutListenerCount(),
      baseline,
      'после закрытия подписок не остаётся',
    );
  });

  it('закрытие редактора без записи не меняет строки', () => {
    openCommandPalette({ platform: '', execute: () => true, configure: () => undefined });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('userMenu.settings'));
    pressInSearch(input, 'F2');

    input.focus(); // возврат фокуса без записи

    const row = rowOf(backdrop, 'app.settings');
    assert.equal(row?.querySelector('[data-chords]')?.textContent, 'Ctrl+,');
    assert.equal(row?.querySelector('[data-notes]')?.textContent, '');
    assert.equal(input.value, t('userMenu.settings'));
    assert.equal(row?.getAttribute('aria-selected'), 'true');
  });

  it('после записи сочетания затенения пересчитываются против стека открытия', () => {
    // Локальное действие поля с тем же сочетанием, что у глобального: пока
    // контекст поля ниже палитры, глобальное перекрыто.
    defineActions([
      {
        id: 'comment.jumpEditor',
        titleKey: 'comment.cmd.italic',
        scopeTitleKey: 'comment.scope.field',
        scope: 'comment-field',
        defaultChords: ['Ctrl+Shift+E'],
      },
    ]);
    keymap.defineKeyContext({
      id: keymap.GLOBAL_CONTEXT_ID,
      bindings: [keymap.binding('panel.jump.editor', () => true)],
    });
    keymap.defineKeyContext({
      id: 'comment-field',
      bindings: [
        keymap.binding('comment.bold', () => true),
        keymap.binding('comment.jumpEditor', () => true),
      ],
    });
    const release = keymap.pushKeyContext('comment-field');

    openCommandPalette({ platform: '', execute: () => true, configure: () => undefined });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('action.panel.jump.editor'));
    const notes = (): string =>
      rowOf(backdrop, 'panel.jump.editor')?.querySelector('[data-notes]')?.textContent ?? '';
    assert.equal(
      notes(),
      t('shortcutEditor.shadow.shadowedBy', [t('comment.scope.field'), t('comment.cmd.italic')]),
      'затенение видно до записи',
    );

    pressInSearch(input, 'F2');
    keymap.setKeymapOverrides({ 'panel.jump.editor': 'Ctrl+F1' });
    input.focus();

    assert.equal(notes(), '', 'текстовых пометок нет: затенение снято');
    assert.equal(
      rowOf(backdrop, 'panel.jump.editor')?.dataset['custom'],
      'true',
      'новое сочетание помечено data-custom',
    );
    release();
  });
});

describe('command-palette: полный состав реестра к первому открытию', () => {
  it('наборы механизмов зарегистрированы при старте; механизмы — не команды панели', () => {
    actionRegistryInternals.reset();
    keymap.keymapInternals.reset();
    registerMechanismActions();

    const ids = new Set(buildPaletteEntries('', emptyState()).map((item) => item.id));
    // Команда внутренней области без каретки в ней не показывается (решение
    // заказчика 2026-12-05, ошибка a2163636): прежнее «поле заголовка мысли —
    // команда карты» отменено, недоступной строкой на карте она не висит.
    for (const id of [
      'thought.title.save',
      'synonyms.save',
      'task-row.save',
      'publication.title.save',
      'publicationDocument.back',
    ]) {
      assert.ok(!ids.has(id), `команда области ${id} без каретки в области скрыта`);
    }
    // Каретка в заголовке мысли — контекст области в стеке: команда видна.
    const inTitle = buildPaletteEntries('', {
      ...emptyState('map'),
      stack: ['global', 'thought-title'],
    });
    const titleSave = inTitle.find((item) => item.id === 'thought.title.save');
    assert.ok(titleSave !== undefined, 'каретка в области — команда видна');
    assert.equal(titleSave?.available, true, 'в своей области команда доступна');
    assert.deepEqual(titleSave?.notes, [], 'пометок о недоступности нет');
    // Клавиатура механизмов в палитру не входит (ревизия элемента 659a4261, п. 2):
    // это не команды экранной панели, а клавиши своего слоя.
    for (const id of [
      'menu.close',
      'menu.navigate',
      'strip.left',
      'dialog.close',
      'suggest.close',
      'imageZoom.show',
      'hoverPreview.show',
      'publicationDocument.back',
    ]) {
      assert.ok(!ids.has(id), `механизм ${id} в палитре карты не показывается`);
    }
  });

  it('повторная регистрация на месте использования не дублирует записи', () => {
    actionRegistryInternals.reset();
    keymap.keymapInternals.reset();
    registerMechanismActions();
    registerMechanismActions();

    const ids = buildPaletteEntries('', {
      ...emptyState('map'),
      stack: ['global', 'thought-title'],
    }).map((item) => item.id);
    assert.equal(ids.filter((id) => id === 'thought.title.save').length, 1, 'без дублей');
  });

  it('команды редактора и локального зума видны только на поверхности редактора', () => {
    actionRegistryInternals.reset();
    keymap.keymapInternals.reset();
    registerMechanismActions();

    const onMap = new Set(buildPaletteEntries('', emptyState('map')).map((item) => item.id));
    assert.ok(!onMap.has('editor.toggleActive'), 'карта — не поверхность редактора: команд нет');

    const inEditor = new Set(
      buildPaletteEntries('', { ...emptyState('editor'), editor: true }).map((item) => item.id),
    );
    for (const id of [
      'editor.focus',
      'editor.toggleTrash',
      'editor.toggleActive',
      'editor.reminder',
      'editor.link',
      'editor.preview',
      'editorGraph.zoomIn',
      'editorGraph.zoomOut',
      'editorGraph.zoomReset',
    ]) {
      assert.ok(inEditor.has(id), `${id} видна на поверхности редактора`);
    }
    assert.ok(!inEditor.has('markdownZoom.zoomIn'), 'markdown-поля нет — зум текста скрыт');

    const md = new Set(
      buildPaletteEntries('', { ...emptyState('editor'), markdownArea: true }).map(
        (item) => item.id,
      ),
    );
    assert.ok(md.has('markdownZoom.zoomReset'), 'markdown-поле активно — зум текста виден');

    const available = buildPaletteEntries('', {
      ...emptyState('editor'),
      editor: true,
      stack: ['editor', 'global'],
    }).find((item) => item.id === 'editor.toggleActive');
    assert.equal(available?.available, true, 'контекст редактора в стеке — команда доступна');

    const outside = buildPaletteEntries('', { ...emptyState('editor'), editor: true }).find(
      (item) => item.id === 'editor.toggleActive',
    );
    assert.equal(outside?.available, false, 'без контекста — недоступна');
    assert.ok(
      outside?.notes.some((note) => note.includes(t('action.scope.editor'))),
      'причина — контекст «Редактор мысли»',
    );
  });

  it('состав палитры — глобальные и команды ТЕКУЩЕЙ панели с позитивной пометкой', () => {
    defineActions([
      {
        id: 'probe.mapCommand',
        titleKey: 'action.thought.addParent',
        scopeTitleKey: 'action.scope.panelMap',
        scope: 'panel-map',
        panels: ['map'],
        defaultChords: ['Ctrl+Alt+Z'],
        enabled: () => false,
        unavailableHintKey: 'commandPalette.needsThought',
      },
      {
        id: 'probe.publicationCommand',
        titleKey: 'publications.new',
        scopeTitleKey: 'action.scope.panelPublications',
        scope: 'panel-publications',
        panels: ['publications'],
        defaultChords: ['Ctrl+Alt+Y'],
      },
    ]);

    const mapEntries = buildPaletteEntries('', emptyState('map'));
    const mapIds = mapEntries.map((item) => item.id);
    assert.ok(mapIds.includes('probe.mapCommand'), 'команда карты в палитре карты');
    assert.ok(!mapIds.includes('probe.publicationCommand'), 'чужая панель не показывается');

    // Панельная команда не исчезает, когда недоступна: остаётся с позитивной
    // подсказкой (ревизия 659a4261, п. 2).
    const mapRow = mapEntries.find((item) => item.id === 'probe.mapCommand');
    assert.equal(mapRow?.available, false, 'недоступная команда остаётся в списке');
    assert.deepEqual(mapRow?.notes, [t('commandPalette.needsThought')], 'пометка позитивная');

    const pubState = emptyState('publications');
    const pubIds = buildPaletteEntries('', pubState).map((item) => item.id);
    assert.ok(pubIds.includes('probe.publicationCommand'), 'своя панель показывает команду');
    assert.ok(!pubIds.includes('probe.mapCommand'), 'команда карты на публикациях скрыта');
  });
});

describe('command-palette: область комментария по поверхности и режиму (ошибка a0086529)', () => {
  it('без области комментария команды области скрыты полностью', () => {
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'none';
    for (const panel of ['map', 'editor'] as const) {
      const ids = buildPaletteEntries('', capturePaletteState(panel)).map((item) => item.id);
      assert.ok(
        !ids.includes('comment.bold'),
        `${panel}: команда области комментария не должна показываться без области`,
      );
    }
  });

  it('вне правки команда видна недоступной с подписью про редактирование', () => {
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'view';
    const bold = buildPaletteEntries('', capturePaletteState('editor')).find(
      (item) => item.id === 'comment.bold',
    );
    assert.ok(bold !== undefined, 'команда области видна при наличии области комментария');
    assert.equal(bold.available, false, 'вне правки команда недоступна');
    assert.deepEqual(
      bold.notes,
      [t('commandPalette.commentEditOnly')],
      'позитивная подпись «доступно только при редактировании комментария»',
    );
  });

  it('в правке команда доступна', () => {
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    const bold = buildPaletteEntries('', capturePaletteState('editor')).find(
      (item) => item.id === 'comment.bold',
    );
    assert.ok(bold !== undefined);
    assert.equal(bold.available, true, 'в правке команда доступна');
    assert.deepEqual(bold.notes, [], 'пометок нет');
  });

  it('в просмотре comment.edit доступен — это вход в правку (требование 2d32fa15)', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'view';
    const entries = buildPaletteEntries('', capturePaletteState('editor'));
    const edit = entries.find((item) => item.id === 'comment.edit');
    const bold = entries.find((item) => item.id === 'comment.bold');
    assert.ok(edit !== undefined, 'F2-команда области видна в просмотре');
    assert.equal(edit.available, true, 'вход в правку доступен из просмотра');
    assert.deepEqual(edit.notes, [], 'без пометки «только при редактировании»');
    assert.equal(bold?.available, false, 'прочие команды области в просмотре недоступны');
    assert.deepEqual(bold?.notes, [t('commandPalette.commentEditOnly')], 'у них пометка правки');
  });

  it('в правке без владельца вложений «Вставить картинку…» недоступна (ошибка eb49417c)', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    const { COMMENT_FIELD_ATTACHMENTS_ATTR } = await import(
      '../src/renderer/editor/comment-source.js'
    );
    const field = (globalThis as any).__commentField as ShimElement;
    field.removeAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR);
    field.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    const entries = buildPaletteEntries('', capturePaletteState('editor'));
    const image = entries.find((item) => item.id === 'comment.insertImage');
    assert.ok(image !== undefined, 'команда видна в правке области комментария');
    assert.equal(image.available, false, 'без владельца вложений команда недоступна');
    assert.deepEqual(
      image.notes,
      [t('commandPalette.insertImageAttachmentsOnly')],
      'позитивная подпись про вложения',
    );
    assert.equal(
      entries.find((item) => item.id === 'comment.bold')?.available,
      true,
      'прочие команды области остаются доступными',
    );
  });

  it('в правке с владельцем вложений «Вставить картинку…» доступна и показывает сочетание', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    const { COMMENT_FIELD_ATTACHMENTS_ATTR } = await import(
      '../src/renderer/editor/comment-source.js'
    );
    const field = (globalThis as any).__commentField as ShimElement;
    field.setAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR, '1');
    field.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    const image = buildPaletteEntries('', capturePaletteState('editor')).find(
      (item) => item.id === 'comment.insertImage',
    );
    assert.ok(image !== undefined, 'команда видна в правке');
    assert.equal(image.available, true, 'с владельцем вложений команда доступна');
    assert.deepEqual(image.notes, [], 'пометок нет');
    assert.equal(image.chord, 'Ctrl+Shift+B', 'показано умолчание сочетания');
  });

  it('маркер владельца вложений ставится и снимается registerCommentField, палитра это видит (ошибка eb49417c)', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    const { COMMENT_FIELD_ATTACHMENTS_ATTR, registerCommentField } = await import(
      '../src/renderer/editor/comment-source.js'
    );
    const field = (globalThis as any).__commentField as ShimElement & HTMLElement;
    field.focus();
    (globalThis as any).__commentFieldMode = 'edit';

    // Поле с владельцем вложений: registerCommentField — единственный писатель
    // маркера, палитра читает его в снимке и делает команду доступной.
    registerCommentField(field, { getCommentId: () => 'comment-1', hasAttachmentsOwner: true });
    assert.equal(
      field.getAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR),
      '1',
      'маркер владельца вложений поставлен',
    );
    const withOwner = capturePaletteState('editor');
    assert.equal(withOwner.commentAttachments, true, 'снимок палитры видит владельца вложений');
    const available = buildPaletteEntries('', withOwner).find(
      (item) => item.id === 'comment.insertImage',
    );
    assert.equal(available?.available, true, 'с владельцем команда доступна');
    assert.deepEqual(available?.notes, [], 'пометок нет');

    // Поле без владельца: маркер снят, палитра помечает команду недоступной.
    registerCommentField(field, { getCommentId: () => 'comment-1' });
    assert.equal(
      field.getAttribute(COMMENT_FIELD_ATTACHMENTS_ATTR),
      null,
      'маркер владельца вложений снят',
    );
    const withoutOwner = capturePaletteState('editor');
    assert.equal(withoutOwner.commentAttachments, false, 'снимок палитры владельца не видит');
    const unavailable = buildPaletteEntries('', withoutOwner).find(
      (item) => item.id === 'comment.insertImage',
    );
    assert.equal(unavailable?.available, false, 'без владельца команда недоступна');
    assert.deepEqual(
      unavailable?.notes,
      [t('commandPalette.insertImageAttachmentsOnly')],
      'позитивная причина про поддержку вложений',
    );
  });

  it('команды вставки остатка меню видны, доступны и с причинами как у пунктов меню (ошибка d90a5e64)', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    const { registerCommentField } = await import('../src/renderer/editor/comment-source.js');
    const field = (globalThis as any).__commentField as ShimElement & HTMLElement;
    field.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    const four = [
      ['comment.insertPublication', 'Ctrl+Alt+Shift+P'],
      ['comment.insertThoughtLink', 'Ctrl+Alt+Shift+K'],
      ['comment.insertThoughtTransclusion', 'Ctrl+Alt+Shift+T'],
      ['comment.insertTemplate', 'Ctrl+Alt+Shift+M'],
    ] as const;

    // Поле с мыслью-владельцем и непустым шаблоном: все четыре доступны.
    registerCommentField(field, {
      getCommentId: () => 'comment-1',
      canInsertThoughts: () => true,
      hasInsertTemplate: () => true,
    });
    const state = capturePaletteState('editor');
    assert.equal(state.commentThoughtInsert, true, 'снимок видит применимость вставки мыслей');
    assert.equal(state.commentTemplate, true, 'снимок видит шаблон типа мысли');
    const entries = buildPaletteEntries('', state);
    for (const [id, chord] of four) {
      const row = entries.find((item) => item.id === id);
      assert.ok(row !== undefined, `${id} видна в правке области комментария`);
      assert.equal(row.available, true, `${id} доступна`);
      assert.deepEqual(row.notes, [], `${id}: пометок нет`);
      assert.equal(row.chord, chord, `${id}: показано умолчание сочетания`);
    }

    // Без владельца/родителей и без шаблона: недоступны с положительными
    // причинами — те же условия, что у пунктов меню.
    registerCommentField(field, {
      getCommentId: () => 'comment-1',
      canInsertThoughts: () => false,
      hasInsertTemplate: () => false,
    });
    const offState = capturePaletteState('editor');
    assert.equal(offState.commentThoughtInsert, false);
    assert.equal(offState.commentTemplate, false);
    const off = buildPaletteEntries('', offState);
    for (const id of ['comment.insertThoughtLink', 'comment.insertThoughtTransclusion']) {
      const row = off.find((item) => item.id === id);
      assert.ok(row !== undefined, `${id} видна, но недоступна`);
      assert.equal(row.available, false, `${id} недоступна без мысли-владельца`);
      assert.deepEqual(
        row.notes,
        [t('commandPalette.thoughtInsertOwnerOnly')],
        `${id}: позитивная причина про мысль-владельца`,
      );
    }
    const templateOff = off.find((item) => item.id === 'comment.insertTemplate');
    assert.equal(templateOff?.available, false, 'шаблон недоступен без шаблона типа');
    assert.deepEqual(
      templateOff?.notes,
      [t('commandPalette.insertTemplateTypeOnly')],
      'позитивная причина про шаблон типа мысли',
    );
    assert.equal(
      off.find((item) => item.id === 'comment.insertPublication')?.available,
      true,
      'вставка публикации не зависит от владельца/шаблона',
    );

    // Вне правки — прежняя причина про редактирование у всех четырёх.
    (globalThis as any).__commentFieldMode = 'view';
    const view = buildPaletteEntries('', capturePaletteState('editor'));
    for (const [id] of four) {
      const row = view.find((item) => item.id === id);
      assert.ok(row !== undefined, `${id} видна и в просмотре области`);
      assert.equal(row.available, false, `${id} вне правки недоступна`);
      assert.deepEqual(row.notes, [t('commandPalette.commentEditOnly')], `${id}: причина правки`);
    }
  });

  it('три пункта подменю «Прочие блочные» видны и исполнимы в правке с условиями меню (ошибка a8ced902)', async () => {
    const { registerCommentActions } = await import('../src/renderer/editor/comment-commands.js');
    registerCommentActions();
    const field = (globalThis as any).__commentField as ShimElement & HTMLElement;
    field.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    const three = [
      ['comment.table', 'comment.cmd.table'],
      ['comment.hr', 'comment.cmd.hr'],
      ['comment.htmlComment', 'comment.cmd.htmlComment'],
    ] as const;

    const entries = buildPaletteEntries('', capturePaletteState('editor'));
    for (const [id, titleKey] of three) {
      const row = entries.find((item) => item.id === id);
      assert.ok(row !== undefined, `${id} видна в правке области комментария`);
      assert.equal(row.title, t(titleKey), `${id}: подпись пункта из словаря`);
      assert.equal(row.available, true, `${id} доступна в правке — как пункт меню`);
      assert.deepEqual(row.notes, [], `${id}: пометок нет`);
      assert.equal(row.chord, t('shortcutEditor.chord.none'), `${id}: сочетания нет (ADR fc1f92c9)`);
      assert.deepEqual(row.chordForms, [], `${id}: сочетание не ищется`);
    }

    // В просмотре меню блочных команд не показывает: палитра видит их, но
    // недоступными с той же причиной, что и прочие команды области.
    (globalThis as any).__commentFieldMode = 'view';
    const view = buildPaletteEntries('', capturePaletteState('editor'));
    for (const [id] of three) {
      const row = view.find((item) => item.id === id);
      assert.ok(row !== undefined, `${id} видна в области и в просмотре`);
      assert.equal(row.available, false, `${id}: вне правки недоступна`);
      assert.deepEqual(row.notes, [t('commandPalette.commentEditOnly')], `${id}: причина правки`);
    }

    // Вне поверхности редактора команд поля комментария нет (в т.ч. этих трёх).
    const mapIds = buildPaletteEntries('', {
      ...emptyState('map'),
      commentArea: true,
      commentEditing: true,
    }).map((item) => item.id);
    for (const [id] of three) {
      assert.ok(!mapIds.includes(id), `${id}: на карте скрыта`);
    }
  });
});

describe('command-palette: поверхность команд редактора мысли (ревизия 2026-12-03, ошибка 908ab828)', () => {
  it('команды видны только на поверхности редактора, а не по видимости DOM', () => {
    const host = new ShimElement('div', 'editor');
    host.append(new ShimElement('div', 'editor-header-row'));
    body().append(host);
    (globalThis as any).__editorHosts = [host];

    host.dataset['editorOwner'] = 'thought';
    host.focus();
    assert.equal(capturePaletteState('editor').editor, true, 'редактор мысли — поверхность есть');
    // Тот же смонтированный и даже сфокусированный редактор на плексе — чужая
    // панель: состав задаёт навигационное ядро, а не DOM (ошибка 908ab828,
    // третий круг). Старое правило «виден, значит видно» здесь краснело.
    assert.equal(capturePaletteState('map').editor, false, 'плекс: команды редактора скрыты');

    host.dataset['editorOwner'] = 'link';
    assert.equal(capturePaletteState('editor').editor, false, 'редактор связи — команд мысли нет');

    host.dataset['editorOwner'] = 'thought';
    host.classList.add('hidden');
    assert.equal(capturePaletteState('editor').editor, false, 'скрытая панель — поверхности нет');

    host.classList.remove('hidden');
    // Фокус не нужен: если каретка на поверхности редактора, редактор мысли в
    // ней показан (видимость — свойство панели, а не отдельный признак состава).
    host.blur();
    assert.equal(
      capturePaletteState('editor').editor,
      true,
      'видимый редактор мысли на своей поверхности - команды есть',
    );

    host.focus();
    (globalThis as any).__editorHosts = [];
  });

  it('смонтированные редактор и поле комментария не делают команды своими на плексе', () => {
    // Реестр уже содержит фикстуры и механизмы (beforeEach + соседняя проверка);
    // повторная регистрация идемпотентна и гарантирует editor.* на месте.
    registerMechanismActions();

    const host = new ShimElement('div', 'editor');
    host.append(new ShimElement('div', 'editor-header-row'));
    host.dataset['editorOwner'] = 'thought';
    body().append(host);
    (globalThis as any).__editorHosts = [host];
    (globalThis as any).__commentFieldMode = 'view';

    const plexus = buildPaletteEntries('', capturePaletteState('map')).map((item) => item.id);
    for (const id of plexus) {
      assert.ok(
        !id.startsWith('editor.') && !id.startsWith('editorGraph.') && !id.startsWith('comment.'),
        `плекс: чужая команда ${id} не показывается`,
      );
    }
    const editor = buildPaletteEntries('', capturePaletteState('editor')).map((item) => item.id);
    assert.ok(editor.includes('editor.toggleActive'), 'на своей поверхности команда есть');
    assert.ok(editor.includes('comment.bold'), 'поле комментария на своей поверхности видно');

    host.focus();
    (globalThis as any).__editorHosts = [];
  });
});

/**
 * Память последней выполненной команды (задача fd7a27f7, сценарий db46d086,
 * элемент 659a4261): при повторном открытии палитры с пустым запросом
 * выделение — на команде, исполненной последней в этом сеансе, строка подведена
 * в видимую область. Память меняет только действительно исполненная команда
 * (`execute` вернул `true`); стрелки, `Escape` и `F2` — нет.
 */
describe('command-palette: память последней выполненной команды (задача fd7a27f7)', () => {
  /** Выполнить команду из палитры: поиск по названию, Enter, палитра закрыта. */
  function runFromPalette(
    actionId: string,
    title: string,
    execute: (actionId: string) => boolean,
    panel: PaletteState['panel'] = null,
  ): void {
    openCommandPalette({ panel, platform: '', execute });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, title);
    assert.ok(rowOf(backdrop, actionId) !== null, `строка ${actionId} нашлась поиском`);
    pressInSearch(input, 'Enter');
    assert.equal(backdrops().length, 0, 'команда исполнена, палитра закрыта');
  }

  /** Текущая строка списка (по `aria-selected`). */
  function currentRow(backdrop: ShimElement): ShimElement | undefined {
    return rowsOf(backdrop).find((row) => row.getAttribute('aria-selected') === 'true');
  }

  it('повторное открытие выделяет последнюю исполненную команду и подводит её в видимую область', () => {
    runFromPalette('app.settings', t('userMenu.settings'), () => true);

    const revealed: string[] = [];
    const proto = ShimElement.prototype as unknown as { scrollIntoView: () => void };
    const original = proto.scrollIntoView;
    proto.scrollIntoView = function (this: ShimElement): void {
      revealed.push(this.id);
    };
    try {
      openCommandPalette({ platform: '', execute: () => true });
      const backdrop = paletteBackdrop();
      assert.notEqual(
        rowsOf(backdrop)[0]?.getAttribute('data-key'),
        'action:app.settings',
        'запомненная команда — не первая строка: выделение по памяти отличимо от прежнего',
      );
      const row = rowOf(backdrop, 'app.settings');
      assert.equal(
        row?.getAttribute('aria-selected'),
        'true',
        'выделение — на последней исполненной команде',
      );
      assert.equal(
        searchOf(backdrop).getAttribute('aria-activedescendant'),
        row?.id,
        'строка объявлена полю поиска',
      );
      assert.ok(
        revealed.includes(row?.id ?? ''),
        'строка подведена в видимую область (nav.setCurrent с reveal)',
      );
    } finally {
      proto.scrollIntoView = original;
    }
  });

  it('двойной клик тоже запоминает исполненную команду (ошибка 8c7d5990)', () => {
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    typeQuery(searchOf(backdrop), t('userMenu.settings'));
    const row = rowOf(backdrop, 'app.settings');
    assert.ok(row !== null, 'строка действия есть в списке');
    row!.parent!.emit('dblclick', { target: row, preventDefault: () => undefined });
    assert.equal(backdrops().length, 0, 'двойной клик исполнил и закрыл палитру');

    openCommandPalette({ platform: '', execute: () => true });
    assert.equal(
      currentRow(paletteBackdrop())?.getAttribute('data-key'),
      'action:app.settings',
      'выделение — на команде, исполненной двойным кликом',
    );
  });

  it('стрелки, Escape и F2 выбор не меняют', () => {
    runFromPalette('app.settings', t('userMenu.settings'), () => true);

    // Стрелки и Escape: ушли с запомненной строки и закрыли палитру.
    openCommandPalette({ platform: '', execute: () => true });
    const input = searchOf(paletteBackdrop());
    pressInSearch(input, 'ArrowDown');
    pressInSearch(input, 'ArrowDown');
    pressThroughDispatcher({
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: body(),
      defaultPrevented: false,
      preventDefault: () => undefined,
    });
    assert.equal(backdrops().length, 0, 'Escape закрыл палитру');

    // F2 на другой строке: редактор открыт и закрыт без записи.
    const configured: string[] = [];
    openCommandPalette({
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const f2Input = searchOf(paletteBackdrop());
    pressInSearch(f2Input, 'ArrowDown');
    pressInSearch(f2Input, 'F2');
    assert.equal(configured.length, 1, 'F2 открыл редактор на текущей строке');
    assert.notEqual(configured[0], 'app.settings', 'F2 был не на запомненной строке');
    f2Input.focus(); // редактор закрыт без записи — возврат фокуса
    pressThroughDispatcher({
      key: 'Escape',
      repeat: false,
      ctrlKey: false,
      metaKey: false,
      shiftKey: false,
      altKey: false,
      target: body(),
      defaultPrevented: false,
      preventDefault: () => undefined,
    });
    assert.equal(backdrops().length, 0, 'палитра закрыта');

    openCommandPalette({ platform: '', execute: () => true });
    assert.equal(
      currentRow(paletteBackdrop())?.getAttribute('data-key'),
      'action:app.settings',
      'память осталась на последней исполненной команде',
    );
  });

  it('неисполненная команда (execute вернул false) память не меняет', () => {
    runFromPalette('app.settings', t('userMenu.settings'), () => true);

    openCommandPalette({ platform: '', execute: () => false });
    const input = searchOf(paletteBackdrop());
    typeQuery(input, t('action.panel.jump.editor'));
    pressInSearch(input, 'Enter');
    assert.equal(backdrops().length, 0, 'палитра закрылась, но исполнение не состоялось');

    openCommandPalette({ platform: '', execute: () => true });
    assert.equal(
      currentRow(paletteBackdrop())?.getAttribute('data-key'),
      'action:app.settings',
      'выбор не изменился',
    );
  });

  it('запомненная команда недоступна — выделение на ней, Enter показывает причину', () => {
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    runFromPalette('comment.bold', t('comment.cmd.bold'), () => true, 'editor');

    // Контекст правки ушёл: команда осталась в списке, но стала недоступной.
    (globalThis as any).__commentFieldMode = 'view';
    openCommandPalette({ panel: 'editor', platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    const row = rowOf(backdrop, 'comment.bold');
    assert.equal(row?.dataset['available'], 'false', 'команда сейчас недоступна');
    assert.equal(row?.getAttribute('aria-selected'), 'true', 'выделение всё равно на ней');

    pressInSearch(searchOf(backdrop), 'Enter');
    assert.equal(backdrops().length, 1, 'палитра не закрыта');
    assert.equal(
      footerTextOf(backdrop),
      t('commandPalette.enterUnavailable'),
      'причина отказа — в футере',
    );
  });

  it('запомненной команды нет в списке поверхности — первая строка', () => {
    (globalThis as any).__commentField.focus();
    (globalThis as any).__commentFieldMode = 'edit';
    runFromPalette('comment.bold', t('comment.cmd.bold'), () => true, 'editor');

    // Другая поверхность: команды области комментария в списке нет вовсе.
    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    assert.ok(rowOf(backdrop, 'comment.bold') === null, 'команды нет в списке');
    assert.equal(
      currentRow(backdrop)?.getAttribute('data-key'),
      rowsOf(backdrop)[0]?.getAttribute('data-key'),
      'выделена первая строка',
    );
  });

  it('перерисовка открытой палитры не переставляет выделение по памяти (требование 9086c92d)', () => {
    runFromPalette('app.settings', t('userMenu.settings'), () => true);

    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    pressInSearch(searchOf(backdrop), 'ArrowDown');
    const before = currentRow(backdrop);
    assert.ok(before !== undefined, 'текущая строка есть');
    assert.notEqual(
      before?.getAttribute('data-key'),
      'action:app.settings',
      'пользователь ушёл с запомненной строки',
    );

    try {
      // Поздний ответ Keyboard API — пересборка строк открытой палитры.
      chordLabelInternals.setLayoutMap(new Map([['KeyE', 'y']]));
      assert.equal(
        currentRow(backdrop)?.getAttribute('data-key'),
        before?.getAttribute('data-key'),
        'перерисовка сохранила строку пользователя',
      );
    } finally {
      chordLabelInternals.resetLayout();
    }
  });

  it('сброс памяти (перезапуск клиента) — выделение на первой строке', () => {
    runFromPalette('app.settings', t('userMenu.settings'), () => true);
    commandPaletteInternals.reset();

    openCommandPalette({ platform: '', execute: () => true });
    const backdrop = paletteBackdrop();
    assert.equal(
      currentRow(backdrop)?.getAttribute('data-key'),
      rowsOf(backdrop)[0]?.getAttribute('data-key'),
      'память пуста — первая строка',
    );
  });
});

describe('command-palette: F2 на команде без переназначаемого сочетания (ошибка edfbd8c4)', () => {
  it('стандартное сочетание: причина в футере, редактор не открывается, палитра жива', () => {
    const configured: string[] = [];
    openCommandPalette({
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('action.app.pasteThought'));
    assert.ok(rowOf(backdrop, 'action.app.pasteThought') !== null, 'строка «Вставить мысль» есть');

    pressInSearch(input, 'F2');

    assert.deepEqual(configured, [], 'диалог назначения не вызывался');
    assert.equal(backdrops().length, 1, 'палитра остаётся открытой');
    assert.equal(
      footerTextOf(backdrop),
      t('commandPalette.shortcutNotEditable'),
      'футер объясняет, что сочетание этой команды изменить нельзя',
    );
  });

  it('жест — тоже «изменить нельзя», а не пустой редактор', () => {
    const configured: string[] = [];
    openCommandPalette({
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('action.imageZoom.show'));

    pressInSearch(input, 'F2');

    assert.deepEqual(configured, []);
    assert.equal(footerTextOf(backdrop), t('commandPalette.shortcutNotEditable'));
  });

  it('на переназначаемой строке F2 снова открывает редактор и снимает сообщение', () => {
    const configured: string[] = [];
    openCommandPalette({
      platform: '',
      execute: () => true,
      configure: (actionId) => configured.push(actionId),
    });
    const backdrop = paletteBackdrop();
    const input = searchOf(backdrop);
    typeQuery(input, t('action.app.pasteThought'));
    pressInSearch(input, 'F2');
    assert.equal(footerTextOf(backdrop), t('commandPalette.shortcutNotEditable'));

    typeQuery(input, t('userMenu.settings'));
    pressInSearch(input, 'F2');

    assert.deepEqual(configured, ['app.settings'], 'редактор открыт на переназначаемой команде');
    assert.equal(
      footerTextOf(backdrop),
      t('commandPalette.footerHint', ['F2']),
      'подсказка футера вернулась',
    );
  });
});
