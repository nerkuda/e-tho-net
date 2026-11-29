/**
 * Палитра команд — библиотечный модуль клиента (ТП «Палитра команд»
 * `1f6dd64f`, ADR `8eaeaa78`, элемент `659a4261`, задача `b2425b36`,
 * версия 0.17.1).
 *
 * **Роль.** Модальный диалог поиска действия реестра по названию или сочетанию
 * и его выполнения из одного места (`Ctrl+F1`, элемент `659a4261`). Своего
 * перечня команд, индекса и кэша модуль не ведёт: данные — только реестр
 * (`lib/action-registry.ts`, ADR `be74c7f2`), исполнение — только диспетчер
 * (`lib/keymap.ts`, `runAction`), вид сочетаний, затенение и доступность — его
 * же функции (`effectiveChords`, `shadowing`, `isActionAvailable`).
 *
 * **Сборка — из фасадов** (ADR `8eaeaa78`, стандарт `a2488f05`): каркас
 * `lib/dialog.ts` (роль L, стабильные размеры, Escape — стек слоёв, возврат
 * фокуса), поле — `lib/ui/field.ts`, список и клавиатура — `lib/ui/list.ts`
 * (`createListNav`) + мост `lib/ui/search-nav.ts`, пустой результат —
 * `lib/ui/empty-state.ts`, кнопка футера — `lib/ui/button.ts`. Своих
 * `keydown`-слушателей, своего перехвата `Escape` и своих обработчиков стрелок
 * модуль не заводит (требование `885b9a12`, ADR `fadf99e0`).
 *
 * **Поиск** (требование `d9edc06e`): подстрочный без учёта регистра по
 * названию на языке интерфейса и по виду действующего сочетания; несколько слов
 * — все должны найтись; строковое сочетание нормализуется общей функцией
 * `normalizeChord` вместе с локализованными псевдонимами (`шифт`, `ктрл`,
 * `альт`, `вин`), которые живут в общей таблице разбора сочетаний
 * (`lib/keymap-chords.ts`, ADR `1711a783`), а не в палитре.
 *
 * **Порядок** (требование `308a6fc2`): доступные в текущем контексте первыми,
 * внутри — совпадение с начала названия, затем название на языке интерфейса.
 * Состояние (стек контекстов, затенения, редактируемый фокус) снимается ОДИН
 * раз при открытии: пока диалог модален, контексты не меняются, а фокус живёт в
 * поле поиска. Снимок — вход чистой модели {@link buildPaletteEntries}, поэтому
 * ранжирование и пометки покрываются юнит-тестом без GUI.
 *
 * **Границы.** Настройка сочетания из палитры (`F2`, действие контекста
 * `command-palette`) — отдельная задача `b88c22dc`: контекст палитры и его
 * привязки вводятся там. Здесь палитра не хранит переназначения, не показывает
 * справку по всем сочетаниям и не исполняет команды в обход контекстов и
 * модальности.
 */

import { etn } from './etn.js';
import { div, span } from './dom.js';
import { raiseOpenDialog, showDialog } from './dialog.js';
import { getLang, t, type MessageKey } from './i18n.js';
import {
  GLOBAL_CONTEXT_ID,
  effectiveChords,
  isEditableTarget,
  keyContextStack,
  normalizeChord,
  runAction,
  shadowing,
  type KeyShadowing,
} from './keymap.js';
import {
  allActions,
  getAction,
  isActionAvailable,
  type RegisteredAction,
} from './action-registry.js';
import { uiButton } from './ui/button.js';
import { emptyState } from './ui/empty-state.js';
import { fieldInput } from './ui/field.js';
import { bindSearchNav } from './ui/search-nav.js';
import { createListNav, type ListNavAdapter, type ListNavHandle } from './ui/list.js';
import { reconcileKeyed } from './ui/keyed-list.js';
import { displayChords, type ClientPlatform } from './shortcut-editor.js';

/* ------------------------------------------------------------------ *
 * Модель: снимок состояния и чистые функции отбора/порядка.
 * ------------------------------------------------------------------ */

/** Ключ диалога для поднятия уже открытой палитры. */
const PALETTE_DIALOG_KEY = 'command-palette';

/** Префикс DOM-id списка; номер экземпляра — для `aria-controls`. */
const LIST_ID = 'command-palette-list';

/** Снимок состояния диспетчера на момент открытия палитры. */
export interface PaletteState {
  /** Стек контекстов сочетаний до открытия (модальный диалог его не меняет). */
  readonly stack: readonly string[];
  /** Фокус в поле ввода до открытия: класс `text` там недоступен (c00c0439). */
  readonly editableFocus: boolean;
  /** Затенение действия по id (`keymap.shadowing`), снятое до открытия. */
  readonly shadows: ReadonlyMap<string, KeyShadowing | null>;
}

/** Снять состояние диспетчера ДО показа диалога. */
export function capturePaletteState(): PaletteState {
  const stack = [...keyContextStack()];
  const shadows = new Map<string, KeyShadowing | null>();
  for (const action of allActions()) shadows.set(action.id, shadowing(action.id));
  return {
    stack,
    editableFocus: isEditableTarget(document.activeElement),
    shadows,
  };
}

/** Строка палитры: данные реестра, пометки и поисковый слепок. */
export interface PaletteEntry {
  readonly id: string;
  readonly title: string;
  /** Подпись действующего сочетания; `''` — сочетание не показано (жест). */
  readonly chord: string;
  /** Текстовые пометки состояния (недоступность контекста, затенение). */
  readonly notes: readonly string[];
  /** Доступно ли действие в текущем контексте. */
  readonly available: boolean;
  /** Нормализованные формы сочетаний — вторая ось поиска. */
  readonly chordForms: readonly string[];
}

/** Имя контекста для пометки: локализованный ключ записи реестра. */
function contextTitle(titleKey: string): string {
  return t(titleKey as MessageKey);
}

/** Доступность действия в снятом состоянии — те же правила, что у диспетчера. */
function availabilityOf(
  action: RegisteredAction,
  state: PaletteState,
): { available: boolean; note: string | null } {
  if (!isActionAvailable(action)) return { available: false, note: null };
  if (action.scope === GLOBAL_CONTEXT_ID) {
    // Класс `text` в поле ввода отдаётся нативной операции (требование c00c0439):
    // показывать такое действие доступным значило бы обещать исполнение, которого
    // `runAction` не сделает.
    const blockedInField = action.class === 'text' && state.editableFocus;
    return { available: !blockedInField, note: null };
  }
  if (!state.stack.includes(action.scope)) {
    return {
      available: false,
      note: t('commandPalette.unavailable', [contextTitle(action.scopeTitleKey)]),
    };
  }
  return { available: true, note: null };
}

/** Поисковые формы сочетания: канонические варианты клавиши, нижним регистром. */
function chordFormsOf(chords: readonly string[]): readonly string[] {
  const forms = new Set<string>();
  for (const chord of chords) {
    forms.add(chord.toLowerCase());
    const normalized = normalizeChord(chord);
    if (normalized !== null) forms.add(normalized.toLowerCase());
  }
  return [...forms];
}

/**
 * Модель палитры: ВСЕ действия реестра с пометками состояния (требование
 * `308a6fc2`). Функция чистая относительно реестра и снимка — вход юнит-теста
 * ранжирования и пометок.
 */
export function buildPaletteEntries(
  platform: ClientPlatform,
  state: PaletteState,
): readonly PaletteEntry[] {
  const entries: PaletteEntry[] = [];
  for (const action of allActions()) {
    const { available, note } = availabilityOf(action, state);
    const chords = action.gesture === true ? [] : effectiveChords(action.id);
    const labels =
      action.gesture === true ? [] : displayChords(chords, platform, action.defaultChords);
    const shadow = state.shadows.get(action.id) ?? null;
    const notes: string[] = [];
    if (note !== null) notes.push(note);
    if (shadow !== null) {
      const byKey = getAction(shadow.byActionId)?.scopeTitleKey;
      const byTitle = getAction(shadow.byActionId)?.titleKey;
      notes.push(
        t('shortcutEditor.shadow.shadowedBy', [
          byKey === undefined ? shadow.byContextId : contextTitle(byKey),
          byTitle === undefined ? shadow.byActionId : t(byTitle as MessageKey),
        ]),
      );
    }
    entries.push({
      id: action.id,
      title: t(action.titleKey as MessageKey),
      chord: action.gesture === true ? '' : (labels[0] ?? t('shortcutEditor.chord.none')),
      notes,
      available,
      chordForms: action.gesture === true ? Object.freeze([]) : Object.freeze(chordFormsOf(chords)),
    });
  }
  return entries;
}

/** Слова запроса: несколько слов — все обязаны найтись (AND). */
export function paletteQueryWords(query: string): readonly string[] {
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '');
}

/**
 * Совпадение слова запроса с видом сочетания записи (требование `d9edc06e`):
 * нормализованная форма (`шифт+f` = `shift+f`, ADR `1711a783`) сравнивается
 * подстрокой; если слово состоит из нескольких частей (`ctrl+f`), каждая часть
 * обязана найтись в форме сочетания — поэтому «ctrl+f» находит и `Ctrl+F`, и
 * `Ctrl+Shift+F`, а порядок частей не важен.
 */
function wordMatchesChord(entry: PaletteEntry, word: string): boolean {
  const canonical = normalizeChord(word)?.toLowerCase() ?? word;
  const needles = canonical === word ? [word] : [word, canonical];
  if (entry.chordForms.some((form) => needles.some((needle) => form.includes(needle)))) {
    return true;
  }
  const parts = canonical.split('+').filter((part) => part !== '');
  if (parts.length < 2) return false;
  return entry.chordForms.some((form) => parts.every((part) => form.includes(part)));
}

/** Совпадение слова запроса с названием или видом сочетания записи. */
function wordMatches(entry: PaletteEntry, word: string): boolean {
  if (entry.title.toLowerCase().includes(word)) return true;
  // Сочетание ищется по нормализованной форме: «шифт+f» и «shift+f» — одно
  // нажатие (ADR 1711a783). Нераспознанная строка остаётся поиском по названию.
  return wordMatchesChord(entry, word);
}

/** Порядок результатов: доступные первыми, затем совпадение с начала названия. */
function orderOf(a: PaletteEntry, b: PaletteEntry, words: readonly string[]): number {
  if (a.available !== b.available) return a.available ? -1 : 1;
  const needle = words[0] ?? '';
  const startsA = needle !== '' && a.title.toLowerCase().startsWith(needle);
  const startsB = needle !== '' && b.title.toLowerCase().startsWith(needle);
  if (startsA !== startsB) return startsA ? -1 : 1;
  return a.title.localeCompare(b.title, getLang());
}

/**
 * Отбор и порядок строк: пустой запрос — полный список по доступности,
 * иначе — только совпадения (требования `308a6fc2`, `d9edc06e`).
 */
export function filterPaletteEntries(
  entries: readonly PaletteEntry[],
  query: string,
): readonly PaletteEntry[] {
  const words = paletteQueryWords(query);
  const matched =
    words.length === 0
      ? [...entries]
      : entries.filter((entry) => words.every((word) => wordMatches(entry, word)));
  return matched.sort((a, b) => orderOf(a, b, words));
}

/* ------------------------------------------------------------------ *
 * Показ: диалог, список, клавиатура.
 * ------------------------------------------------------------------ */

/** Что делает палитра с выбранным действием. */
export interface CommandPaletteOptions {
  /**
   * Исполнение действия по id. По умолчанию — `runAction` диспетчера: тем же
   * путём, что и с клавиатуры (критерий приёмки, задача `968b24e4`).
   */
  readonly execute?: (actionId: string) => boolean;
  /** Платформа для подписи сочетаний (тесты и встраивание). */
  readonly platform?: ClientPlatform;
}

/** Управление открытой палитрой: поднятие и закрытие из повторного входа. */
interface PaletteHandle {
  focus(): void;
  close(): void;
}

/** Открытая палитра (одна на клиент — диалог модальный). */
let activePalette: PaletteHandle | null = null;

/** Номер экземпляра: DOM-id списка уникален между открытиями. */
let paletteSeq = 0;

/** Платформа клиента, полученная из main (кэш между открытиями). */
let knownPlatform: ClientPlatform | null = null;

/** Платформа для подписи сочетаний; ошибка прокси уводит в Ctrl-форму. */
function loadPlatform(): Promise<ClientPlatform> {
  let pending: Promise<{ platform?: string }>;
  try {
    pending = etn.system.appInfo();
  } catch {
    return Promise.resolve(knownPlatform ?? '');
  }
  return pending
    .then((info) => {
      knownPlatform = info.platform ?? '';
      return knownPlatform;
    })
    .catch(() => knownPlatform ?? '');
}

/**
 * Открыть палитру команд (идемпотентно: повторный вызов поднимает открытую —
 * требование `27dbcb55` того же класса, что у редактора сочетаний).
 */
export function openCommandPalette(options: CommandPaletteOptions = {}): () => void {
  if (raiseOpenDialog(PALETTE_DIALOG_KEY)) {
    activePalette?.focus();
    return () => {
      activePalette?.close();
    };
  }
  paletteSeq += 1;
  const seq = paletteSeq;
  const listId = `${LIST_ID}-${seq}`;
  // Снимок состояния — ДО показа диалога: фокус ещё на прежнем элементе, стек
  // контекстов ещё прежний (модальный диалог переводит фокус в поле поиска).
  const state = capturePaletteState();
  const execute = options.execute ?? runAction;
  let platform: ClientPlatform = options.platform ?? knownPlatform ?? '';
  let entries = buildPaletteEntries(platform, state);
  let query = '';
  let visible: readonly PaletteEntry[] = [];
  let closed = false;

  const searchInput = fieldInput({
    placeholder: t('commandPalette.search'),
    ariaLabel: t('commandPalette.search'),
    extraClass: 'command-palette-search',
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

  const scroll = div('admin-table-wrap');
  const list = div();
  list.id = listId;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('commandPalette.list'));
  const emptyHost = div();
  emptyHost.classList.add('hidden');
  scroll.append(list, emptyHost);

  const body = div('list-dialog-body');
  body.append(searchRow, scroll);

  // Футер: подсказки клавиш слева, «Закрыть» справа. Тексты — словарные,
  // подсказка заменяется причиной отказа при Enter на недоступной строке.
  const footer = div('dialog-footer dialog-footer-with-error');
  const hint = span(t('commandPalette.footerHint'), 'muted');
  hint.dataset['footerHint'] = '';
  const handle: PaletteHandle = { focus: () => searchInput.focus(), close: () => undefined };
  const closeButton = uiButton({
    label: t('commandPalette.close'),
    role: 'secondary',
    onClick: () => handle.close(),
  });
  footer.append(hint, closeButton);

  /** Показывать подсказку футера по умолчанию (после отказа — снова она). */
  const resetHint = (): void => {
    hint.textContent = t('commandPalette.footerHint');
  };

  const rowNodeId = (entry: PaletteEntry): string => `command-palette-row-${seq}-${entry.id}`;

  const rowOf = (entry: PaletteEntry): HTMLElement | null =>
    list.querySelector<HTMLElement>(`[data-key="action:${entry.id}"]`);

  /** Строка списка: название, действующее сочетание, пометки состояния. */
  const renderRow = (entry: PaletteEntry): HTMLElement => {
    const node = div('command-palette-row');
    node.dataset['available'] = entry.available ? 'true' : 'false';
    node.id = rowNodeId(entry);
    node.setAttribute('role', 'option');
    node.setAttribute('aria-selected', 'false');

    const main = div('command-palette-main');
    const title = span(entry.title, 'command-palette-title');
    title.dataset['title'] = '';
    title.title = entry.title;
    const chord = span(entry.chord, 'command-palette-chord');
    chord.dataset['chords'] = '';
    chord.classList.toggle('muted', entry.chord === t('shortcutEditor.chord.none'));
    main.append(title, chord);

    const notes = div('command-palette-notes');
    notes.dataset['notes'] = '';
    for (const note of entry.notes) {
      notes.append(span(note, 'command-palette-note'));
    }
    notes.hidden = entry.notes.length === 0;

    node.append(main, notes);
    return node;
  };

  const updateRow = (node: HTMLElement, entry: PaletteEntry): void => {
    node.dataset['available'] = entry.available ? 'true' : 'false';
    node.id = rowNodeId(entry);
    const title = node.querySelector<HTMLElement>('[data-title]');
    if (title !== null) {
      title.textContent = entry.title;
      title.title = entry.title;
    }
    const chord = node.querySelector<HTMLElement>('[data-chords]');
    if (chord !== null) {
      chord.textContent = entry.chord;
      chord.classList.toggle('muted', entry.chord === t('shortcutEditor.chord.none'));
    }
    const notes = node.querySelector<HTMLElement>('[data-notes]');
    if (notes !== null) {
      notes.replaceChildren(...entry.notes.map((note) => span(note, 'command-palette-note')));
      notes.hidden = entry.notes.length === 0;
    }
    node.setAttribute('aria-selected', 'false');
  };

  const adapter: ListNavAdapter<PaletteEntry> = {
    entries: () => visible,
    tokenOf: (entry) => entry.id,
    elementOf: (entry) => rowOf(entry),
    applyHighlight: (entry) => {
      for (const node of list.querySelectorAll<HTMLElement>('.command-palette-row')) {
        const isCurrent = entry !== null && node.getAttribute('data-key') === `action:${entry.id}`;
        node.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
        node.classList.toggle('is-current', isCurrent);
      }
      if (entry === null) searchInput.removeAttribute('aria-activedescendant');
      else searchInput.setAttribute('aria-activedescendant', rowNodeId(entry));
    },
    // Фокус остаётся в поле поиска: набор запроса продолжается, текущая строка
    // объявлена `aria-activedescendant` (элемент 659a4261, «Доступность»).
    focus: () => searchInput.focus(),
    onActivate: (entry) => activate(entry),
    onClick: (target) => {
      const node = target.closest<HTMLElement>('[data-key]');
      const id = node?.getAttribute('data-key') ?? '';
      if (!id.startsWith('action:')) return;
      const entry = visible.find((item) => item.id === id.slice('action:'.length));
      if (entry === undefined) return;
      nav.setCurrent(entry);
      searchInput.focus();
    },
    onNavKey: () => {
      // Навигационная клавиша обработана — маршрут набора запроса продолжается
      // в поиске, как в диалогах-списках (стандарт b6b2821d). Подсказку футера
      // здесь НЕ сбрасываем: отказ «недоступно в контексте» ставится активацией,
      // а `onNavKey` вызывается уже после неё.
      searchInput.focus();
    },
  };

  const nav: ListNavHandle<PaletteEntry> = createListNav<PaletteEntry>(
    scroll as unknown as HTMLElement,
    adapter,
  );

  /**
   * Выполнить текущее действие: палитра закрывается ДО исполнения (элемент
   * `659a4261`), чтобы модальность была снята и стек контекстов восстановлен.
   * Недоступная строка не исполняется и не закрывает палитру — причина в футере.
   */
  function activate(entry: PaletteEntry): void {
    if (closed) return;
    if (!entry.available) {
      hint.textContent = t('commandPalette.enterUnavailable');
      return;
    }
    handle.close();
    execute(entry.id);
  }

  function render(): void {
    visible = filterPaletteEntries(entries, query);
    const before = nav.current();
    reconcileKeyed<PaletteEntry>(list, visible, {
      key: (entry) => `action:${entry.id}`,
      build: (entry) => renderRow(entry),
      update: (node, entry) => updateRow(node, entry),
    });

    searchInput.setAttribute('aria-expanded', visible.length > 0 ? 'true' : 'false');
    if (visible.length === 0) {
      // Заглушка в ПРЕЖНЕЙ области списка: область не схлопывается
      // (требование 13464c39).
      emptyHost.classList.remove('hidden');
      emptyHost.replaceChildren(
        emptyState({
          title: t('commandPalette.emptyTitle'),
          hint: t('commandPalette.emptyHint'),
        }),
      );
    } else {
      emptyHost.classList.add('hidden');
      emptyHost.replaceChildren();
    }

    nav.refresh();
    if (visible.length > 0 && nav.current() === null) {
      const kept = before === null ? undefined : visible.find((entry) => entry.id === before.id);
      nav.setCurrent(kept ?? visible[0] ?? null);
    }
    resetHint();
  }

  const unbindSearchNav = bindSearchNav(searchInput, {
    handleKey: (key, modifiers) => nav.handleKey(key, modifiers),
  });

  const closeSelf = showDialog({
    title: () => t('commandPalette.title'),
    size: 'l',
    fixedHeight: true,
    // Повторный Ctrl+F1 поднимает открытую палитру, второй экземпляр не создаётся.
    dedupeKey: PALETTE_DIALOG_KEY,
    body,
    customFooter: footer,
    onLangChange: () => {
      searchInput.placeholder = t('commandPalette.search');
      searchInput.setAttribute('aria-label', t('commandPalette.search'));
      list.setAttribute('aria-label', t('commandPalette.list'));
      closeButton.textContent = t('commandPalette.close');
      // Названия и пометки — из словаря: пересобираем модель на том же снимке
      // состояния (затенения и контексты не зависят от языка).
      entries = buildPaletteEntries(platform, state);
      render();
    },
    onClose: () => {
      closed = true;
      if (activePalette === handle) activePalette = null;
      unbindSearchNav();
      nav.destroy();
    },
  });

  handle.close = () => {
    if (!closed) closeSelf();
  };
  activePalette = handle;

  // Платформа приходит из main после первого кадра: до ответа — Ctrl-форма.
  void loadPlatform().then((value) => {
    if (closed || value === '' || value === platform) return;
    platform = value;
    entries = buildPaletteEntries(platform, state);
    render();
  });

  render();
  searchInput.focus();
  return handle.close;
}
