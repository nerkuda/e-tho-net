/**
 * Общеклиентский диспетчер контекстов сочетаний клавиш (ADR
 * «Диспетчер контекстов сочетаний клавиш — общеклиентский библиотечный модуль
 * lib/keymap.ts», `b420b08c`; задачи e7bf87e3 и 968b24e4, ТП1 «Команды
 * редактирования комментария», ТП «Реестр действий и исполнитель»).
 *
 * Модуль владеет семью вещами:
 *  1. **Реестр контекстов и привязок** «команда — сочетание — контекст»
 *     ({@link defineKeyContext}). Диспетчер не знает о содержимом команд — он
 *     лишь исполняет зарегистрированные обработчики.
 *  2. **Стек активных контекстов.** «Текущий элемент» = вершина стека. Экран
 *     или поле вызывает {@link pushKeyContext} при получении фокуса и снимает
 *     контекст возвращённой функцией; диалог кладёт свой контекст поверх, и его
 *     сочетания выигрывают у нижележащих (в т.ч. у поля внутри диалога —
 *     поле-вершина перекрывает контекст диалога-хозяина).
 *  3. **Реестр всплывающих слоёв, которым принадлежит `Escape`**
 *     ({@link pushKeyOverlay}, {@link resolveEscapeOverlay}). Диалоги, меню,
 *     поповер, выпадашка, лупа и панель поиска регистрируются здесь при
 *     открытии и образуют ОДИН стек по порядку открытия: закрыть `Escape` может
 *     только верхний слой (ошибка 9ff6b606). Второго механизма приоритетов
 *     нет — ADR `b420b08c`.
 *  4. **Разрешение пользовательских переопределений сочетаний**
 *     ({@link setKeymapOverrides}): значения приходят от слоя настроек, сам
 *     модуль их не хранит.
 *  5. **Единственную точку перехвата клавиатуры** ({@link installKeymap}):
 *     по слушателю на пару «тип события (`keydown`/`keyup`) × фаза
 *     (`capture`/`bubble`)». Локальный перехват и сравнение сочетаний в экранах
 *     и модулях в обход диспетчера запрещены (ADR `b420b08c`).
 *  6. **Привязки действий реестра** ({@link binding}): сочетание берётся из
 *     `defaultChords` действия, контекст объявляет только обработчик и условия
 *     события (требование f806ea75). Правила модальности
 *     ({@link setGlobalBlockPredicate}), классов `navigation`/`text` и
 *     доступности (`enabled`) проверяет диспетчер, а не обработчики
 *     (требования 4cf6e0b3, c00c0439, c066e494).
 *  7. **Программный запуск действия** ({@link runAction}) и **запрос затенения**
 *     ({@link shadowing}) — для палитры команд и редактора сочетаний
 *     (требования 552da9eb).
 *
 * Модуль не хранит пользовательские сочетания (уровень настроек, ADR 3a829d25)
 * и не содержит второго механизма контекстов/приоритетов (ADR b420b08c).
 * Синтаксис сочетаний (канонизация, эквивалентные формы, разбор события)
 * вынесен в листовой `lib/keymap-chords.ts` и реэкспортируется отсюда: его
 * импортирует и реестр действий, иначе «диспетчер ↔ реестр» образовал бы цикл.
 *
 * Сопоставление сочетаний независимо от раскладки: помимо `event.key`
 * учитывается `event.code` (`Ctrl+Shift+8` на любой раскладке совпадает с
 * `Digit8`, `Ctrl+C` — с `KeyC`; ср. ошибка 98302e81). Это требование аудита
 * `2ec4058b`.
 */

/* Канонизация сочетаний и разбор события живут в листовом
 * `lib/keymap-chords.ts` (задача 968b24e4): их импортирует и реестр действий,
 * иначе «диспетчер ↔ реестр» дал бы цикл модулей. Публичный API диспетчера
 * прежний — имена реэкспортируются отсюда. */
import { COMMENT_ACTION_DEFS, getAction, isActionAvailable } from './action-registry.js';
import {
  KEY_MODIFIERS,
  chordCandidates,
  chordInternals,
  chordsConflict,
  eventChordCandidates,
} from './keymap-chords.js';
import { t } from './i18n.js';
import { notice } from './notice.js';

export {
  chordCandidates,
  chordFromEvent,
  eventChordCandidates,
  isPrintableKeyEvent,
  normalizeChord,
} from './keymap-chords.js';

/** Обработчик команды. `false` — команда отказалась обработать событие,
 *  поиск продолжается по нижележащим контекстам; любое другое значение —
 *  событие обработано (диспетчер зовёт `preventDefault`). */

/** Тип события клавиатуры, на котором исполняется привязка. */
export type KeyEventType = 'keydown' | 'keyup';

/** Фаза перехвата события: ранняя (до слушателей элементов) или обычная. */
export type KeyPhase = 'capture' | 'bubble';

export type KeyCommandHandler = (event: KeyboardEvent) => boolean | void;

/**
 * Общая часть привязки: команда, обработчик и условия события. Различитель
 * «откуда сочетание» — в {@link KeyBindingDef}.
 */
interface KeyBindingCommon {
  /**
   * Идентификатор команды; у привязки из реестра действий ({@link binding}) —
   * `ActionDef.id` (требование 6b5ba293).
   */
  readonly command: string;
  /** Обработчик команды. */
  readonly run: KeyCommandHandler;
  /** Дополнительное условие применимости; `false` — привязка пропускается. */
  readonly when?: (event: KeyboardEvent) => boolean;
  /**
   * Признак жеста: нажатие одной модификаторной клавиши (`chord: 'Ctrl'`) или
   * парное `keyup`-событие. Жест не назначается пользователем и в занятости не
   * участвует (требования 9564a82a, 79c56a46). У привязки из реестра берётся из
   * записи действия.
   */
  readonly gesture?: boolean;
  /**
   * Тип события, по умолчанию `keydown`. У привязки из реестра читается из
   * записи действия (задача acb882ac).
   */
  readonly event?: KeyEventType;
  /**
   * Фаза перехвата, по умолчанию `bubble`. `capture` обгоняет слушателей
   * элементов (keymap CM6, каркас диалога). У привязки из реестра читается из
   * записи действия.
   */
  readonly phase?: KeyPhase;
}

/**
 * Привязка «команда — сочетание — контекст».
 *
 * Дискриминированное объединение (замечание верификации 968b24e4): совпадение
 * берётся ЛИБО из реестра действий по сочетаниям (`registry: true`, фабрика
 * {@link binding}), ЛИБО из реестра по ПРЕДИКАТУ события (`predicate`, фабрика
 * {@link predicateBinding} — свободный ввод, ADR eb39f13f), ЛИБО задано
 * литерально переходным периодом (`chord`). Формы «ни того, ни другого» в типе
 * нет — раньше такая привязка молча принималась и никогда не срабатывала;
 * `defineKeyContext` отклоняет её и на уровне рантайма.
 */
export type KeyBindingDef =
  | (KeyBindingCommon & {
      /** Совпадение решает предикат события; сочетания у действия может не быть. */
      readonly predicate: (event: KeyboardEvent) => boolean;
      /** Предикат — форма привязки реестра. */
      readonly registry: true;
      /** У привязки-предиката литерального сочетания нет. */
      readonly chord?: never;
    })
  | (KeyBindingCommon & {
      /** Сочетания берутся из реестра действий по `command`. */
      readonly registry: true;
      /** Предикатная форма объявляется только через {@link predicateBinding}. */
      readonly predicate?: never;
      /** У привязки из реестра литерального сочетания нет. */
      readonly chord?: never;
    })
  | (KeyBindingCommon & {
      /** Литеральное сочетание переходного периода, напр. `Ctrl+Shift+8`. */
      readonly chord: string;
      readonly registry?: false;
      /** Литеральное сочетание и предикат взаимоисключающие. */
      readonly predicate?: never;
    });

/**
 * Привязка действия реестра: сочетания берутся из записи действия
 * (`defaultChords`), команда = id действия (требования f806ea75, 6b5ba293).
 * Контекст объявляет действие, обработчик и условия СОБЫТИЯ, но не сочетание;
 * тип события и фаза перехвата тоже читаются из записи (`event`, `phase`,
 * задача acb882ac) — привязка их не повторяет. Пользовательское
 * переопределение (ровно одно) вытесняет все умолчания действия (требование
 * 64b86346). Незарегистрированное действие просто не срабатывает — это
 * переходный период до перевода команд в реестр.
 */
export function binding(
  actionId: string,
  run: KeyCommandHandler,
  when?: (event: KeyboardEvent) => boolean,
): KeyBindingDef {
  return when === undefined
    ? { command: actionId, registry: true, run }
    : { command: actionId, registry: true, run, when };
}

/**
 * Привязка действия реестра по ПРЕДИКАТУ СОБЫТИЯ вместо сочетания (свободный
 * ввод, требование b2ac6837, ADR eb39f13f): совпадение решает функция над
 * событием, поэтому действие может не иметь сочетаний вовсе (`defaultChords:
 * []`). Команда = id действия; `when` — только условия события (открытые слои).
 * Доступность (`enabled`), модальность и класс `text` проверяет диспетчер — как
 * и у обычной привязки реестра.
 *
 * Форма только для реестра: литеральное сочетание и предикат — взаимоисключающие
 * способы совпадения, объявление обоих отвергает {@link defineKeyContext}.
 */
export function predicateBinding(
  actionId: string,
  predicate: (event: KeyboardEvent) => boolean,
  run: KeyCommandHandler,
  when?: (event: KeyboardEvent) => boolean,
): KeyBindingDef {
  return when === undefined
    ? { command: actionId, registry: true, predicate, run }
    : { command: actionId, registry: true, predicate, run, when };
}

/** Объявление контекста сочетаний. */
export interface KeyContextDef {
  /** Идентификатор контекста, напр. `global`, `dialog`, `comment-field`. */
  id: string;
  /** Привязки контекста в порядке приоритета внутри контекста. */
  bindings: KeyBindingDef[];
}

/** Пользовательские переопределения: команда → сочетание или `null` (снято). */
export type KeymapOverrides = Readonly<Record<string, string | null>>;

/** Идентификатор базового (глобального) контекста — всегда дно стека. */
export const GLOBAL_CONTEXT_ID = 'global';

/* ------------------------------------------------------------------ *
 * Умолчания команд редактирования комментария — СОВМЕСТИМОСТЬ.
 *
 * Единственный источник умолчаний — записи реестра действий
 * (`COMMENT_ACTION_DEFS`, задача 631bf35d): из них строятся привязки контекста
 * `comment-field` и сочетания CM6-жестов поля. Эта карта лишь повторяет форму
 * прежней таблицы и остаётся слоем совместимости для подписей команд поля
 * (`comment-commands.ts`) и CM6-перекрытия (`comment-format.ts`). Второго
 * источника данных нет — карта выведена из реестра.
 * ------------------------------------------------------------------ */

/** Команда → умолчание (вид совместимости; источник — реестр действий). */
export const COMMENT_KEYMAP_DEFAULTS: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(
    COMMENT_ACTION_DEFS.map((action) => [action.id, action.defaultChords[0] ?? '']),
  ),
);

/* ------------------------------------------------------------------ *
 * Состояние диспетчера.
 * ------------------------------------------------------------------ */

interface StackEntry {
  id: string;
  token: symbol;
}

const contexts = new Map<string, KeyContextDef>();
const stack: StackEntry[] = [];
let overrides: KeymapOverrides = {};
/** Предикат блокировки глобальной области (модальный диалог) — ставит `app.ts`. */
let globalBlockPredicate: (() => boolean) | null = null;

/* ------------------------------------------------------------------ *
 * Реестр всплывающих слоёв, которым принадлежит `Escape`.
 *
 * **Проблема.** Каркас диалога (`lib/dialog.ts`) — самый ранний перехватчик
 * `Escape` в capture-фазе на `window`: слой, открытый ПОЗЖЕ диалога, до него
 * своим слушателем уже не дотягивается. Без общего реестра диалог закрывался
 * (или звал подтверждение несохранённых изменений) тем же нажатием, которым
 * должен был закрыться верхний слой, — и наоборот, меню глушило `Escape`,
 * не сверяясь с панелью над ним (ошибка 9ff6b606).
 *
 * **Решение.** Открываясь, слой регистрирует здесь свой обработчик `Escape`;
 * диспетчер спрашивает ВЕРХНИЙ слой ({@link resolveEscapeOverlay}) и гасит
 * событие. Диалог — такой же слой: он регистрируется при показе и снимается при
 * закрытии, поэтому порядок открытия однозначен для всех участников. Стек
 * строгий (LIFO): слой, открытый ПОЗЖЕ, всегда выше открытого раньше — диалог,
 * открытый поверх меню, получает `Escape` первым, а меню под ним не трогается.
 * Слои с ранним capture-перехватом (меню, выпадашка, лупа, сам диалог) решают
 * чьё это нажатие через {@link KeyOverlayHandle.handleEscape}, а не порядком
 * собственных слушателей.
 *
 * Регистрировать слой обязаны только те, кто ГАРАНТИРОВАННО закрывается по
 * `Escape` (поповер с `closeOnEsc: false` — не регистрируется): иначе диалог
 * уступил бы нажатие слою, который его проигнорирует.
 * ------------------------------------------------------------------ */

/** Обработчик `Escape` всплывающего слоя. `false` — слой нажатие не принял. */
export type KeyOverlayEscapeHandler = (event: KeyboardEvent) => boolean | void;

/** Всплывающий слой, регистрирующий свой `Escape` в диспетчере. */
export interface KeyOverlayDef {
  /** Имя слоя для отладки и тестов: `dialog`, `menu`, `popover`, `suggest`, `image-zoom`, … */
  id: string;
  /**
   * Закрытие слоя по `Escape`. Диспетчер зовёт его, только когда слой —
   * верхний из открытых. `false` — слой нажатие не принял.
   */
  onEscape: KeyOverlayEscapeHandler;
}

/** Дескриптор зарегистрированного слоя. */
export interface KeyOverlayHandle {
  /** Идентификатор слоя ({@link KeyOverlayDef.id}). */
  readonly id: string;
  /** Снимает слой с реестра; повторный вызов — no-op. */
  release(): void;
  /** Лежит ли слой на вершине реестра — выше никто не открыт. */
  isTop(): boolean;
  /**
   * Обрабатывает `Escape`, только если слой верхний. `true` — нажатие принято
   * (событие помечено `defaultPrevented`); `false` — нажатие принадлежит слою
   * выше либо слоёв нет.
   *
   * Нужен слоям с ранним capture-перехватом (меню, выпадашка, лупа): они
   * по-прежнему должны опередить редактор/диалог, но решает, чьё это нажатие,
   * реестр диспетчера, а не порядок их собственных слушателей.
   */
  handleEscape(event: KeyboardEvent): boolean;
}

interface OverlayEntry {
  id: string;
  token: symbol;
  onEscape: KeyOverlayEscapeHandler;
}

/** Открытые слои в порядке открытия (вершина — последняя). */
const overlays: OverlayEntry[] = [];

/** Регистрирует открытый всплывающий слой; {@link KeyOverlayHandle.release} — при закрытии. */
export function pushKeyOverlay(def: KeyOverlayDef): KeyOverlayHandle {
  const token = Symbol(def.id);
  overlays.push({ id: def.id, token, onEscape: def.onEscape });
  let released = false;
  const isTop = (): boolean => !released && overlays[overlays.length - 1]?.token === token;
  return {
    id: def.id,
    release: () => {
      if (released) return;
      released = true;
      const index = overlays.findIndex((entry) => entry.token === token);
      if (index >= 0) overlays.splice(index, 1);
    },
    isTop,
    handleEscape: (event) => {
      if (!isTop()) return false;
      if (def.onEscape(event) === false) return false;
      event.preventDefault();
      return true;
    },
  };
}

/**
 * Единственная точка разрешения приоритета всплывающих слоёв: отдаёт `Escape`
 * верхнему из них. `true` — слой принял нажатие (событие помечено
 * `defaultPrevented`); `false` — слоёв нет или верхний отказался.
 */
export function resolveEscapeOverlay(event: KeyboardEvent): boolean {
  const top = overlays[overlays.length - 1];
  if (top === undefined) return false;
  if (top.onEscape(event) === false) return false;
  event.preventDefault();
  return true;
}

/**
 * Открыт ли хотя бы один всплывающий слой (меню, поповер, подсказка, лупа,
 * диалог). Реестр слоёв — тот же, что решает приоритет `Escape` (ADR b420b08c):
 * второго перечня «что считается открытым» нет. Нужен действиям, которые не
 * должны отбирать нажатие у открытого слоя (свободный ввод на карте,
 * требование b2ac6837).
 */
export function hasOpenKeyOverlay(): boolean {
  return overlays.length > 0;
}

function isKnownContext(id: string): boolean {
  return id === GLOBAL_CONTEXT_ID || contexts.has(id);
}

/** Объявляет (или заменяет) контекст сочетаний. Базовый контекст
 *  ({@link GLOBAL_CONTEXT_ID}) объявляется так же и всегда разрешается последним.
 *
 *  Привязки проверяются на форму (замечание верификации 968b24e4): сочетание
 *  обязано прийти ЛИБО из реестра (`registry: true`), ЛИБО из литерального
 *  `chord`. Привязка без обоих полей раньше принималась молча и никогда не
 *  срабатывала — теперь это ошибка объявления, как и оба поля сразу. */
export function defineKeyContext(def: KeyContextDef): void {
  for (const binding of def.bindings) assertBindingShape(def.id, binding);
  contexts.set(def.id, { id: def.id, bindings: [...def.bindings] });
}

/** Текст ошибки формы привязки; `null` — форма допустима. */
function bindingShapeError(binding: KeyBindingDef): string | null {
  const hasRegistry = binding.registry === true;
  const hasChord = typeof binding.chord === 'string' && binding.chord.trim() !== '';
  const hasPredicate = binding.predicate !== undefined;
  if (hasRegistry && binding.chord !== undefined) {
    return 'сочетание задано и реестром (registry), и литерально (chord)'; // i18n: technical — ошибка объявления для разработчика
  }
  if (hasPredicate && !hasRegistry) {
    return 'предикат события задан у литеральной привязки (нужен registry)'; // i18n: technical — ошибка объявления для разработчика
  }
  if (!hasRegistry && !hasChord) {
    return 'нет ни записи реестра (registry), ни литерального сочетания (chord)'; // i18n: technical — ошибка объявления для разработчика
  }
  return null;
}

/** Падает, если привязка не сможет совпасть ни с одним нажатием. */
function assertBindingShape(contextId: string, binding: KeyBindingDef): void {
  const problem = bindingShapeError(binding);
  if (problem === null) return;
  throw new Error(
    `Контекст "${contextId}", привязка "${binding.command}": ${problem}`, // i18n: technical — ошибка программиста, не пользовательская строка
  );
}

/** Убирает объявление контекста и все его активации. */
export function undefineKeyContext(id: string): void {
  contexts.delete(id);
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i]?.id === id) stack.splice(i, 1);
  }
}

/**
 * Кладёт контекст на вершину стека (текущий элемент). Возвращает функцию
 * снятия; повторный вызов функции идемпотентен.
 */
export function pushKeyContext(id: string): () => void {
  if (!isKnownContext(id)) {
    throw new Error(`Контекст "${id}" не объявлен через defineKeyContext`); // i18n: technical — ошибка программиста, не пользовательская строка
  }
  const token = Symbol(id);
  stack.push({ id, token });
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    const index = stack.findIndex((entry) => entry.token === token);
    if (index >= 0) stack.splice(index, 1);
  };
}

/** Снимает верхнее вхождение контекста (идемпотентно). */
export function removeKeyContext(id: string): void {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    if (stack[i]?.id === id) {
      stack.splice(i, 1);
      return;
    }
  }
}

/** Идентификатор контекста на вершине стека, либо `null` (только глобальный). */
export function currentKeyContext(): string | null {
  return stack.length === 0 ? null : (stack[stack.length - 1]?.id ?? null);
}

/** Снимок стека от дна к вершине (без глобального контекста). */
export function keyContextStack(): readonly string[] {
  return stack.map((entry) => entry.id);
}

/**
 * Устанавливает пользовательские переопределения сочетаний. Значения —
 * сочетание или `null` (команда без сочетания). Полностью заменяет набор.
 */
export function setKeymapOverrides(next: KeymapOverrides): void {
  overrides = { ...next };
}

/** Текущие пользовательские переопределения (копия). */
export function getKeymapOverrides(): KeymapOverrides {
  return { ...overrides };
}

/**
 * Ставит предикат блокировки глобальной области (требование 4cf6e0b3): пока он
 * возвращает `true` (в приложении — открыт модальный диалог), глобальный
 * контекст не исполняется ЦЕЛИКОМ, локальные контексты работают. Новое
 * глобальное действие наследует правило автоматически. Предикат передаёт
 * `app.ts` (`hasOpenDialog`); `null` — блокировки нет.
 */
export function setGlobalBlockPredicate(predicate: (() => boolean) | null): void {
  globalBlockPredicate = predicate;
}

/** Подписчики «началось новое нажатие» (`keydown`) — снимают одноразовые состояния. */
const keydownActivityListeners = new Set<() => void>();

/**
 * Уведомление о новом нажатии (`keydown`) ДО разбора привязок. Диспетчер —
 * единственная точка перехвата (ADR b420b08c): подписчик не перехватывает
 * событие и не может его погасить, а лишь узнаёт, что началось новое нажатие
 * (например, чтобы снять одноразовую защиту от повторного ввода символа,
 * требование b2ac6837). Возвращает функцию отписки.
 */
export function onKeydownActivity(listener: () => void): () => void {
  keydownActivityListeners.add(listener);
  return () => {
    keydownActivityListeners.delete(listener);
  };
}

/**
 * Эффективные сочетания команды: пользовательское переопределение —
 * ЧАСТИЧНАЯ замена набора ({@link chordsForAction}), иначе — умолчания действия
 * реестра (`defaultChords`), иначе — литеральное сочетание привязки переходного
 * периода. Пустой набор — команда без сочетаний.
 */
export function effectiveChords(command: string): readonly string[] {
  if (getAction(command) !== undefined) return chordsForAction(command, overrides);
  const override = overrideChord(command);
  if (override !== undefined) return override === null ? [] : [override];
  for (const context of contexts.values()) {
    for (const binding of context.bindings) {
      if (binding.command === command && binding.chord !== undefined) return [binding.chord];
    }
  }
  return [];
}

/**
 * Сочетания действия реестра по карте переопределений — семантика ЧАСТИЧНОЙ
 * замены (решение заказчика 2026-11-28, задача `5d756190`): пользователь
 * заменяет только ОСНОВНУЮ комбинацию — первую в `defaultChords`; остальные
 * варианты набора продолжают работать как есть. `null` (команда без основной)
 * оставляет остальные варианты; отсутствие записи — весь набор умолчаний.
 *
 * Формат хранения карты не менялся (`id → одно сочетание`): запись адресует
 * основную комбинацию, сброс строки удаляет запись и возвращает основную к
 * умолчанию. Старые карты (`comment_hotkeys`, миграция `9230c527`) читаются
 * этой же семантикой: прежнее «вытеснить всё» стало «заменить основную».
 */
export function chordsForAction(
  actionId: string,
  overridesMap: KeymapOverrides,
): readonly string[] {
  const action = getAction(actionId);
  if (action === undefined) return [];
  if (!Object.prototype.hasOwnProperty.call(overridesMap, actionId)) {
    return [...action.defaultChords];
  }
  const rest = action.defaultChords.slice(1);
  const value = overridesMap[actionId];
  if (value === null || value === undefined || value === '') return rest;
  return [value, ...rest];
}

/**
 * Эффективное сочетание команды (первое из набора) — для показа в интерфейсе.
 * У действия с несколькими умолчаниями полный набор отдаёт
 * {@link effectiveChords}. `null` — сочетаний нет либо они сняты.
 */
export function effectiveChord(command: string): string | null {
  return effectiveChords(command)[0] ?? null;
}

/**
 * Совпадает ли событие с ДЕЙСТВУЮЩИМ сочетанием действия: пользовательское
 * переопределение вытесняет умолчания реестра (требование 64b86346), поэтому
 * предикат спрашивают на каждом нажатии. Нужен жестам, которые живут не в
 * контексте диспетчера, а в keymap CodeMirror (CM6-поля): Esc/Ctrl+Enter поля
 * комментария (задача 631bf35d) и строка задачи (задача cd8aac0d).
 */
export function actionEventMatches(actionId: string, event: KeyboardEvent): boolean {
  const chords = effectiveChords(actionId);
  if (chords.length === 0) return false;
  const pressed = new Set(eventChordCandidates(event));
  return chords.some((chord) => chordCandidates(chord).some((candidate) => pressed.has(candidate)));
}

/** Пользовательское переопределение команды; `undefined` — не задано. */
function overrideChord(command: string): string | null | undefined {
  if (!Object.prototype.hasOwnProperty.call(overrides, command)) return undefined;
  return overrides[command] ?? null;
}

/**
 * Тип события привязки: у привязки реестра — поле записи действия, иначе
 * `keydown` (задача acb882ac).
 */
function bindingEvent(binding: KeyBindingDef): KeyEventType {
  if (binding.event !== undefined) return binding.event;
  if (binding.registry === true) return getAction(binding.command)?.event ?? 'keydown';
  return 'keydown';
}

/** Фаза перехвата привязки: у привязки реестра — поле записи действия. */
function bindingPhase(binding: KeyBindingDef): KeyPhase {
  if (binding.phase !== undefined) return binding.phase;
  if (binding.registry === true) return getAction(binding.command)?.phase ?? 'bubble';
  return 'bubble';
}

/** Признак жеста: у привязки реестра — поле записи действия. */
function bindingGesture(binding: KeyBindingDef): boolean {
  if (binding.gesture === true) return true;
  return binding.registry === true && getAction(binding.command)?.gesture === true;
}

/**
 * Эффективные сочетания конкретной привязки. У привязки из реестра — набор
 * действия реестра с ЧАСТИЧНОЙ заменой основной комбинации
 * ({@link chordsForAction}, требование 64b86346 / решение 2026-11-28); у
 * литеральной привязки переходного периода — её сочетание, вытесняемое
 * переопределением целиком.
 */
function bindingChords(binding: KeyBindingDef): readonly string[] {
  if (binding.registry === true) return chordsForAction(binding.command, overrides);
  const override = overrideChord(binding.command);
  if (override !== undefined) return override === null ? [] : [override];
  return [binding.chord];
}

/** Пересекаются ли сочетания привязки с нажатием (по эквивалентным формам). */
function bindingMatches(binding: KeyBindingDef, candidates: ReadonlySet<string>): boolean {
  return bindingChords(binding).some((chord) =>
    chordCandidates(chord).some((candidate) => candidates.has(candidate)),
  );
}

/**
 * Порядок разрешения контекстов: от вершины стека к глобальному.
 *
 * `stackIds` — снимок стека для оценки «в состоянии на момент снимка» (палитра
 * команд после записи сочетания пересчитывает затенения против стека, в котором
 * она открыта, а не против собственных слоёв диалога). Не задан — живой стек.
 */
function resolutionOrder(stackIds?: readonly string[]): KeyContextDef[] {
  const order: KeyContextDef[] = [];
  if (stackIds === undefined) {
    for (let i = stack.length - 1; i >= 0; i -= 1) {
      const id = stack[i]?.id;
      if (id === undefined) continue;
      const context = contexts.get(id);
      if (context !== undefined) order.push(context);
    }
  } else {
    for (let i = stackIds.length - 1; i >= 0; i -= 1) {
      const id = stackIds[i];
      // Глобальный контекст — не слой стека: он добавляется последним.
      if (id === undefined || id === GLOBAL_CONTEXT_ID) continue;
      const context = contexts.get(id);
      if (context !== undefined) order.push(context);
    }
  }
  const global = contexts.get(GLOBAL_CONTEXT_ID);
  if (global !== undefined) order.push(global);
  return order;
}

/**
 * Причина пропуска привязки: `none` — можно исполнять; `modal` — глобальная
 * область закрыта модальным диалогом; `unavailable` — действие недоступно по
 * состоянию (`enabled`); `textInField` — действие класса `text` при фокусе в
 * поле ввода уступает нативному поведению (требование c00c0439).
 */
type BindingBlock = 'none' | 'modal' | 'unavailable' | 'textInField';

/** Окружение проверки: контекст привязки, модальность, редактируемая цель. */
interface BlockContext {
  readonly isGlobal: boolean;
  readonly modalBlocked: boolean;
  readonly editable: boolean;
}

/**
 * Единственный источник «действие глобальное» — запись реестра (`action.scope`),
 * как и в {@link runAction} (замечание верификации 968b24e4): раньше
 * `bindingBlock` смотрел на контекст привязки, и глобальное действие,
 * объявленное в локальном контексте, расходилось с программным вызовом —
 * модальность и класс его не видели. Литеральная привязка переходного периода
 * записи не имеет: для неё решает контекст (прежнее поведение).
 */
function bindingIsGlobal(binding: KeyBindingDef, context: BlockContext): boolean {
  if (binding.registry === true) return getAction(binding.command)?.scope === GLOBAL_CONTEXT_ID;
  return context.isGlobal;
}

/** Проверки диспетчера перед исполнением привязки: модальность, `enabled`, класс. */
function bindingBlock(binding: KeyBindingDef, context: BlockContext): BindingBlock {
  const isGlobal = bindingIsGlobal(binding, context);
  if (isGlobal && context.modalBlocked) return 'modal';
  if (binding.registry !== true) return 'none';
  const action = getAction(binding.command);
  if (action === undefined) return 'none';
  if (!isActionAvailable(action)) return 'unavailable';
  if (isGlobal && context.editable && action.class === 'text') return 'textInField';
  return 'none';
}

/** Имя модификатора события для клавиши-модификатора. */
const MODIFIER_BY_KEY: Readonly<Record<string, string>> = {
  Control: 'Ctrl',
  Shift: 'Shift',
  Alt: 'Alt',
  Meta: 'Meta',
};

/**
 * Сочетание-жест «нажата одна модификаторная клавиша»: канонический набор
 * удерживаемых модификаторов. `null` — событие не модификатор-онли (требование
 * 79c56a46).
 *
 * На `keyup` собственный модификатор уже снят с флагов события, поэтому
 * возвращаем его в набор: отпускание `Ctrl` описывается тем же жестом `Ctrl`,
 * что и нажатие, — парный gesture-жест.
 */
function modifierOnlyChord(event: KeyboardEvent): string | null {
  const self = MODIFIER_BY_KEY[event.key];
  if (self === undefined) return null;
  const mods = new Set<string>([self]);
  if (event.ctrlKey) mods.add('Ctrl');
  if (event.altKey) mods.add('Alt');
  if (event.shiftKey) mods.add('Shift');
  if (event.metaKey) mods.add('Meta');
  return KEY_MODIFIERS.filter((modifier) => mods.has(modifier)).join('+');
}

/**
 * Совпадает ли gesture-привязка с модификатор-онли событием (требование
 * 79c56a46). Жест из ОДНОГО модификатора сверяется с нажатой/отпущенной
 * клавишей, а не с полным набором удержанных: отпускание `Ctrl` при зажатом
 * `Shift` остаётся жестом `Ctrl` (хвост приёмки acb882ac — задача 103d39f5).
 * Жест из нескольких модификаторов требует точного набора.
 */
function gestureBindingMatches(
  binding: KeyBindingDef,
  event: KeyboardEvent,
  gestureChord: string | null,
): boolean {
  if (gestureChord === null || event.repeat || !bindingGesture(binding)) return false;
  const trigger = MODIFIER_BY_KEY[event.key];
  return bindingChords(binding).some((chord) => {
    if (chord === gestureChord) return true;
    return trigger !== undefined && !chord.includes('+') && chord === trigger;
  });
}

/**
 * Разрешает событие клавиатуры по стеку контекстов. Возвращает `true`, если
 * команда обработана (тогда диспетчер зовёт `preventDefault`). Чистая функция
 * без DOM — тестовый слой для {@link installKeymap}.
 *
 * `phase` — фаза, в которой пришло событие (задача acb882ac): `capture`
 * исполняет только привязки фазы `capture`, `bubble` — только `bubble`.
 * Программный вызов по умолчанию — `bubble`, как и раньше. Тип события берётся
 * из `event.type`: `keyup`-привязка не исполняется на `keydown` и наоборот.
 *
 * Правила уровня диспетчера (не обработчиков): под открытым модальным диалогом
 * глобальная область пропускается целиком; глобальное действие класса `text`
 * уступает полю ввода; недоступное по состоянию действие не исполняется.
 */
export function dispatchKeyEvent(event: KeyboardEvent, phase: KeyPhase = 'bubble'): boolean {
  // Нажатие уже обработано вышестоящим слушателем (capture-перехват каркаса
  // диалога, keymap CodeMirror): диспетчер его не повторяет. `installKeymap`
  // проверяет это до вызова; сам диспетчер обязан соблюдать тот же контракт —
  // его зовут и напрямую (тестовый слой, программные проверки).
  if (event.defaultPrevented) return false;
  const eventType: KeyEventType = event.type === 'keyup' ? 'keyup' : 'keydown';
  // Новое нажатие: подписчики снимают одноразовые состояния ввода ДО разбора
  // привязок (защита от эха стендового `char`, требование b2ac6837). Уведомление
  // не перехватывает событие — оно лишь сообщает о нём.
  if (eventType === 'keydown') {
    for (const listener of [...keydownActivityListeners]) listener();
  }
  // `Escape` принадлежит верхнему всплывающему слою (меню, поповер, выпадашка,
  // лупа, панель поиска) — реестр слоёв решает приоритет ДО контекстов
  // (ошибка 9ff6b606). Слои закрываются нажатием: `keyup` их не трогает.
  if (
    phase === 'bubble' &&
    eventType === 'keydown' &&
    event.key === 'Escape' &&
    !event.repeat &&
    resolveEscapeOverlay(event)
  ) {
    return true;
  }
  const candidates = new Set(eventChordCandidates(event));
  const gestureChord = modifierOnlyChord(event);
  // Раннего выхода «событие не даёт ни одного сочетания» больше нет: привязка
  // может совпадать предикатом события, у которого сочетания нет вовсе
  // (свободный ввод, ADR eb39f13f).
  const editable = isEditableTarget(event.target);
  const modalBlocked = globalBlockPredicate !== null && globalBlockPredicate();
  for (const context of resolutionOrder()) {
    if (context.id === GLOBAL_CONTEXT_ID && modalBlocked) continue;
    const block: BlockContext = {
      isGlobal: context.id === GLOBAL_CONTEXT_ID,
      modalBlocked,
      editable,
    };
    for (const binding of context.bindings) {
      if (bindingEvent(binding) !== eventType) continue;
      if (bindingPhase(binding) !== phase) continue;
      if (binding.predicate !== undefined) {
        // Предикат заменяет сочетание целиком: жест и токены не участвуют.
        if (!binding.predicate(event)) continue;
      } else if (
        !gestureBindingMatches(binding, event, gestureChord) &&
        !bindingMatches(binding, candidates)
      ) {
        continue;
      }
      if (binding.when !== undefined && !binding.when(event)) continue;
      if (bindingBlock(binding, block) !== 'none') continue;
      const handled = binding.run(event);
      if (handled === false) continue;
      // Обработчик мог погасить событие сам (например, слой Escape через
      // `handleEscape`) — повторный вызов `preventDefault` не нужен.
      if (!event.defaultPrevented) event.preventDefault();
      return true;
    }
  }
  return false;
}

/**
 * Привязка действия и её контекст в текущем стеке (по приоритету контекстов).
 * `stackIds` — снимок стека (см. {@link resolutionOrder}).
 */
function findBinding(
  actionId: string,
  stackIds?: readonly string[],
): { binding: KeyBindingDef; contextId: string } | undefined {
  for (const context of resolutionOrder(stackIds)) {
    for (const binding of context.bindings) {
      if (binding.command === actionId) return { binding, contextId: context.id };
    }
  }
  return undefined;
}

/** Активный элемент документа; `null` — вне браузерного окружения. */
function activeElement(): Element | null {
  if (typeof document === 'undefined') return null;
  return document.activeElement;
}

/** Минимальное событие программного вызова: всё, что читают обработчики действий. */
interface SyntheticActionEvent {
  type: 'keydown';
  key: string;
  code: string;
  target: Element | null;
  repeat: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

/**
 * Синтетическое событие программного вызова: нажатия нет, но есть цель
 * (`document.activeElement`) и безопасный `preventDefault`. Так обработчик
 * действия пишется один — и для клавиатуры, и для палитры команд.
 */
function syntheticActionEvent(): KeyboardEvent {
  const event: SyntheticActionEvent = {
    type: 'keydown',
    key: '',
    code: '',
    target: activeElement(),
    repeat: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    metaKey: false,
    defaultPrevented: false,
    preventDefault(): void {
      event.defaultPrevented = true;
    },
    stopPropagation(): void {
      // Событию нечего всплывать: оно не проходит через DOM.
    },
  };
  return event as unknown as KeyboardEvent;
}

/**
 * Программное исполнение действия реестра по id — тем же путём, что и с
 * клавиатуры: проверяются доступность по состоянию (требование c066e494),
 * предикат модальности (4cf6e0b3) и класс `text` (c00c0439; цель проверки —
 * `document.activeElement`), затем исполняется привязка действия из текущего
 * стека контекстов. Условия СОБЫТИЯ (`when` привязки) к программному вызову не
 * применяются: события, о котором они говорят, нет.
 *
 * `false` — действие не исполнено: неизвестный id, недоступно по состоянию,
 * закрыто модальностью, привязки нет в текущем стеке контекстов либо действие
 * класса `text` вызвано при фокусе в поле ввода (тогда дополнительно сообщение
 * в строку статуса — программный вызов не «тихий», решение проработки).
 *
 * Порядок «закрыть диалог → исполнить» соблюдает вызывающий: палитра команд
 * закрывается (снимает модальность и восстанавливает стек контекстов) ДО
 * вызова `runAction` (элемент 659a4261, критерий К7).
 */
export function runAction(actionId: string): boolean {
  const action = getAction(actionId);
  if (action === undefined) return false;
  if (!isActionAvailable(action)) return false;
  const editable = isEditableTarget(activeElement());
  if (action.scope === GLOBAL_CONTEXT_ID) {
    if (globalBlockPredicate !== null && globalBlockPredicate()) return false;
    if (action.class === 'text' && editable) {
      notice(t('keymap.actionUnavailableInField'), 'info');
      return false;
    }
  }
  const found = findBinding(actionId);
  if (found === undefined) return false;
  const block: BlockContext = {
    isGlobal: found.contextId === GLOBAL_CONTEXT_ID,
    modalBlocked: globalBlockPredicate !== null && globalBlockPredicate(),
    editable,
  };
  if (bindingBlock(found.binding, block) !== 'none') return false;
  const handled = found.binding.run(syntheticActionEvent());
  return handled !== false;
}

/** Кто перекрывает действие в текущем стеке контекстов (требование 552da9eb). */
export interface KeyShadowing {
  /** Контекст, перекрывающий действие: его приоритет выше. */
  readonly byContextId: string;
  /** Действие (id команды), перекрывающее данное. */
  readonly byActionId: string;
}

/**
 * Затенение действия: локальное действие перекрывает глобальное, а не теряется
 * молча (требование 552da9eb). Идём по стеку контекстов от вершины: первая
 * привязка с пересекающимся сочетанием, встреченная ДО привязки самого
 * действия, и есть перекрывающая. `null` — действие выше всех (или сочетаний у
 * него нет, или оно не объявлено в текущем стеке).
 *
 * `stackIds` — снимок стека для оценки в состоянии «на момент снимка» (палитра
 * команд): её собственные слои (контекст палитры и контекст диалога) в расчёт
 * не входят, поэтому пометки совпадают с тем, что увидит пользователь после
 * закрытия палитры. Не задан — живой стек.
 */
export function shadowing(actionId: string, stackIds?: readonly string[]): KeyShadowing | null {
  const own = effectiveChords(actionId);
  if (own.length === 0) return null;
  const ownBinding = findBinding(actionId, stackIds)?.binding;
  if (ownBinding === undefined) return null;
  // Жест не назначается и в занятости не участвует (требование fcdb8447).
  if (bindingGesture(ownBinding)) return null;
  const ownEvent = bindingEvent(ownBinding);
  const ownPhase = bindingPhase(ownBinding);
  for (const context of resolutionOrder(stackIds)) {
    for (const binding of context.bindings) {
      if (binding.command === actionId) return null;
      // Привязки разных фаз/типов события не конкурируют за одно нажатие
      // (задача acb882ac): затенение считается только внутри фазы и типа.
      if (bindingEvent(binding) !== ownEvent || bindingPhase(binding) !== ownPhase) continue;
      const chords = bindingChords(binding);
      // Конфликт форм — общее событие (семантика `chordsConflict`), а не
      // совпадение key-токенов: Period и NumpadDecimal делят «.», но нажатия
      // разные. Мутации этой ветки валидны только при снятии семантики с ОБЕИХ
      // сторон сравнения — помощник один и симметричен.
      if (!chords.some((chord) => own.some((ownChord) => chordsConflict(ownChord, chord)))) {
        continue;
      }
      return { byContextId: context.id, byActionId: binding.command };
    }
  }
  return null;
}

/**
 * Единственная точка перехвата клавиатуры в клиенте. Ставит на `target` (по
 * умолчанию `window`) по ОДНОМУ слушателю на пару «тип события × фаза»
 * (требование e965c36e, задача acb882ac): `keydown`/`keyup` × `capture`/`bubble`,
 * и снимает их одной функцией. Слушатели сами маршрутизируют событие в
 * {@link dispatchKeyEvent} со своей фазой — порядок внутри фазы решает стек
 * контекстов, второй механизм приоритетов не вводится (ADR b420b08c).
 *
 * Событие, уже помеченное `defaultPrevented` вышестоящим слушателем (например,
 * capture-обработчиком каркаса диалога или keymap CodeMirror), диспетчер не
 * трогает — так сохраняется прежний порядок «съеденного» нажатия. Возвращает
 * функцию снятия всех слушателей.
 */
export function installKeymap(target: EventTarget = window): () => void {
  const listener =
    (phase: KeyPhase) =>
    (event: Event): void => {
      const keyEvent = event as KeyboardEvent;
      if (keyEvent.defaultPrevented) return;
      dispatchKeyEvent(keyEvent, phase);
    };
  const onKeydownCapture = listener('capture');
  const onKeydownBubble = listener('bubble');
  const onKeyupCapture = listener('capture');
  const onKeyupBubble = listener('bubble');
  target.addEventListener('keydown', onKeydownCapture, true);
  target.addEventListener('keydown', onKeydownBubble);
  target.addEventListener('keyup', onKeyupCapture, true);
  target.addEventListener('keyup', onKeyupBubble);
  return () => {
    target.removeEventListener('keydown', onKeydownCapture, true);
    target.removeEventListener('keydown', onKeydownBubble);
    target.removeEventListener('keyup', onKeyupCapture, true);
    target.removeEventListener('keyup', onKeyupBubble);
  };
}

/**
 * Целевой элемент — поле ввода или выбора: input, textarea, contenteditable,
 * CM6 и `<select>`. Поле-выбор считается полем не потому, что в нём есть текст
 * для правки, а потому, что клавиатура принадлежит ему: печать — нативному
 * подбору по первым буквам, стрелки/PageUp/PageDown — смене варианта. Глобальное
 * действие класса `text` в такой цели уступает (требование b2ac6837: свободный
 * ввод на карте не отбирает печать у полей отборов и настроек открытой панели
 * поиска); проверки целей навигационных команд видят в поле-выборе то же
 * «не место для глобальной команды», что и в текстовом поле.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (target === null || typeof target !== 'object') return false;
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return true;
  // `<select>` (поля отборов и настроек): нативные подбор и стрелки — его.
  if (target.tagName === 'SELECT') return true;
  if (target.isContentEditable) return true;
  // CodeMirror 6 puts its editable element inside `.cm-content`.
  if (target.closest('.cm-content') !== null) return true;
  return false;
}

/** Тестовый слой: сброс состояния между тестами. */
export const keymapInternals = {
  reset(): void {
    contexts.clear();
    stack.length = 0;
    overlays.length = 0;
    overrides = {};
    globalBlockPredicate = null;
    keydownActivityListeners.clear();
  },
  /** Разбор сочетания — для проверок нормализации. */
  parseChord: chordInternals.parseChord,
  codeVariants: chordInternals.codeVariants,
  /** Идентификаторы объявленных контекстов — для проверок утечки объявлений. */
  contextIds(): string[] {
    return [...contexts.keys()];
  },
  /** Копия привязок объявленного контекста — для проверок «только из реестра». */
  bindingsOf(contextId: string): KeyBindingDef[] {
    return [...(contexts.get(contextId)?.bindings ?? [])];
  },
  /** Идентификаторы открытых слоёв — для проверок регистрации/снятия. */
  overlayIds(): string[] {
    return overlays.map((entry) => entry.id);
  },
};
