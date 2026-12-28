/**
 * Реестр действий — единая модель клавиатурных команд клиента (ТП «Реестр
 * действий и исполнитель», ADR `be74c7f2`, задача b5f5cee9, версия 0.17.1).
 *
 * **Зачем модуль отдельный.** Метаданные команд нужны сразу трём потребителям —
 * диспетчеру (`lib/keymap.ts`), редактору сочетаний и палитре команд, — а по
 * ADR `b420b08c` диспетчер о содержимом команд не знает. Поэтому данные о
 * командах вынесены в этот модуль, а диспетчер остаётся единственным
 * исполнителем и единственной точкой перехвата.
 *
 * **Что здесь есть.** Запись действия {@link ActionDef} и функции регистрации
 * ({@link defineAction}, {@link defineActions}) и чтения ({@link getAction},
 * {@link allActions}, {@link actionsForScope}), расчёт занятости сочетаний в
 * пределах области ({@link chordConflicts}) и доступность действия по
 * состоянию ({@link isActionAvailable}).
 *
 * **Чего здесь нет и быть не может.**
 * - Пользовательских сочетаний: реестр хранит только умолчания и метаданные
 *   (требование b8253771). Значения приходят от слоя настроек и живут в
 *   диспетчере (`setKeymapOverrides`), ключ переопределения = `ActionDef.id`
 *   (требование 6b5ba293). Импортов слоя настроек, `localStorage`, БД и store
 *   в модуле нет и не должно появиться.
 * - Готовых пользовательских строк: `titleKey` и `scopeTitleKey` — ключи
 *   локализации (требования 9fbc6041, 238aa693), наличие ключей во всех
 *   локалях проверяет сторож `guard-keymap-registry.test.ts` (задача 1a12f11f),
 *   словари наполняет задача eb15ec4d. Литеральное название в записи —
 *   ошибка модели, поэтому значения с пробелами отвергаются при регистрации.
 * - Исполнения команд: `enabled` — предикат доступности ПО СОСТОЯНИЮ, без
 *   аргумента-события (требование c066e494); диспетчер проверяет его перед
 *   `run`, палитра — при отрисовке строки.
 *
 * **Модель записи.** `id` — стабильная строка вида `comment.save`: он же id
 * команды диспетчера и ключ пользовательского переопределения. `scope` —
 * {@link GLOBAL_ACTION_SCOPE} либо идентификатор контекста диспетчера
 * (`defineKeyContext`): занятость считается внутри области, совпадение
 * сочетаний разных областей — затенение, а не конфликт (требование fcdb8447).
 * `class` (`navigation` | `text`) есть только у глобальных действий: класс
 * проверяет диспетчер, а не обработчик. `defaultChords` — канонические строки
 * в порядке показа; у действия их может быть несколько, пользовательское
 * переопределение задаёт одно сочетание и вытесняет все умолчания
 * (требование 64b86346). Пустой набор — осознанное объявление действия БЕЗ
 * клавиатурного сочетания (ADR `fc1f92c9`, задача c81342e0): поле обязательное,
 * но массив может быть пустым; псевдо-сочетания (`*`, `—`, `None`, пустая
 * строка) запрещены, `gesture` и пустой набор несовместимы. `gesture` помечает
 * модификатор-онли/keyup-жесты: они назначаемыми не являются и в занятости не
 * участвуют (требования 9564a82a, fcdb8447). `event`/`phase` — тип события и
 * фаза перехвата для расширенного диспетчера (задача acb882ac).
 *
 * Канонизация сочетаний не дублируется: используется {@link normalizeChord}
 * диспетчера; конфликт форм — {@link chordsConflict} разборщика (формы
 * конфликтуют тогда и только тогда, когда существует событие, чьи кандидаты
 * содержат обе, — без транзитивного замыкания по общим key-токенам) — одна
 * семантика на весь клиент. Списка клавиш модель не держит: существование
 * клавиши проверяет не она, а диспетчер и сторож реестра; модель отвергает
 * только маркеры «сочетания нет» (ADR `fc1f92c9`).
 *
 * **Контракт регистрации и чтения.**
 * - Повторная регистрация той же записи — идемпотентна; `enabled` — исключение:
 *   новый предикат заменяет прежний (последний выигрывает), сравнение по
 *   ссылке не делается. Расхождение остальных полей с тем же `id` — падение.
 * - {@link defineActions} атомарна: набор проверяется и регистрируется целиком,
 *   падение возвращает реестр к состоянию до вызова (всё или ничего).
 * - Выдачи {@link allActions}, {@link actionsForScope}, {@link chordConflicts},
 *   как и сами записи, заморожены (`Object.freeze`): потребитель не может
 *   случайно изменить данные реестра.
 */

import {
  KEY_MODIFIERS,
  chordEventForms,
  chordsConflict,
  modifierChordVariants,
  normalizeChord,
} from './keymap-chords.js';

/* ------------------------------------------------------------------ *
 * Модель записи.
 * ------------------------------------------------------------------ */

/**
 * Идентификатор глобальной области. Совпадает с базовым контекстом диспетчера
 * (`GLOBAL_CONTEXT_ID` из `lib/keymap.ts`); совпадение проверяется тестом.
 */
export const GLOBAL_ACTION_SCOPE = 'global';

/**
 * Область действия: {@link GLOBAL_ACTION_SCOPE} либо идентификатор контекста
 * диспетчера (`defineKeyContext`). Своих реестров областей модуль не заводит —
 * источник контекстов один, `lib/keymap.ts`.
 */
export type ActionScope = string;

/** Класс глобального действия: навигационное или текстовое (требование 4cf6e0b3). */
export type ActionClass = 'navigation' | 'text';

/**
 * Экранная панель рабочего стола, к которой относится действие (решение
 * заказчика 2026-11-30, ревизия элемента `659a4261`): палитра команд показывает
 * глобальные команды и команды ТОЛЬКО текущей панели. Значения совпадают с
 * видами рабочего стола (`WorkspaceView` в `state.ts`) — один словарь панелей.
 */
export type ActionPanel =
  | 'map'
  | 'structures'
  | 'chronicle'
  | 'timelapse'
  | 'activity'
  | 'publications';

/** Все экранные панели: порядок — порядок закладок видов (проверяется тестом). */
export const ACTION_PANELS: readonly ActionPanel[] = Object.freeze([
  'map',
  'structures',
  'chronicle',
  'timelapse',
  'publications',
  'activity',
]);

/** Идентификатор контекста диспетчера для команд панели (он же область записи). */
export function panelActionScope(panel: ActionPanel): string {
  return `panel-${panel}`;
}

/** Тип события клавиатуры, на который реагирует действие. */
export type ActionEventType = 'keydown' | 'keyup';

/** Фаза перехвата события: ранняя (`capture`) или обычная (`bubble`). */
export type ActionPhase = 'capture' | 'bubble';

/** Описание действия при регистрации; необязательные поля заполняются умолчаниями. */
export interface ActionDef {
  /**
   * Стабильный идентификатор: он же id команды диспетчера и ключ
   * пользовательского переопределения (требование 6b5ba293). Переименование
   * без миграции ключей запрещено.
   */
  readonly id: string;
  /** Ключ названия действия в словарях локалей (требование 9fbc6041). */
  readonly titleKey: string;
  /** Ключ названия контекста действия в словарях локалей (требование 238aa693). */
  readonly scopeTitleKey: string;
  /** {@link GLOBAL_ACTION_SCOPE} либо идентификатор контекста диспетчера. */
  readonly scope: ActionScope;
  /** Класс глобального действия; у локального класса нет. */
  readonly class?: ActionClass;
  /**
   * Экранные панели, в палитре которых показывается действие (решение заказчика
   * 2026-11-30). Не задано — действие не является командой панели: это
   * клавиатурный механизм (диалог, меню, полоса, подсказки, лупа, предпросмотр)
   * или собственное действие палитры, в списке палитры его нет. У глобального
   * действия поле не задаётся — оно в палитре всегда.
   */
  readonly panels?: readonly ActionPanel[];
  /**
   * Показывать ли действие в палитре команд. `false` — команда-механика,
   * которая из палитры не вызывается: раскладка панелей «панель ниже/справа/
   * слева». Сочетания и контексты такой команды сохраняются — палитра не
   * является её точкой входа (ревизия состава 2026-12-03, ошибка 11f31c82).
   */
  readonly palette?: boolean;
  /**
   * Экраны, на которых ГЛОБАЛЬНАЯ команда показывается в палитре (решение
   * заказчика 2026-12-05, ошибка a2163636). Не задано — команда показывается на
   * любом экране; задано — только на перечисленных. Так ограничены команды
   * перехода к панели, существующей не на всех экранах (`panel.jump.feed`,
   * `panel.jump.filters`, `panel.jump.search`). Сочетание и исполнение не
   * меняются: доступность по состоянию остаётся за `enabled`.
   */
  readonly paletteScreens?: readonly ActionPanel[];
  /**
   * Ключ положительной подсказки, почему команда сейчас недоступна (`enabled`
   * вернул `false`): «Доступно при выбранной мысли» и подобные. Без ключа
   * палитра подсказывает место действия по названию области.
   */
  readonly unavailableHintKey?: string;
  /**
   * Сочетания по умолчанию в каноническом виде, в порядке показа. Поле
   * обязательное. Пустой массив — единственная форма объявления действия БЕЗ
   * клавиатурного сочетания (ADR `fc1f92c9`, задача c81342e0): такое действие
   * штатно исполняется палитрой, кнопкой или меню, но клавиш не перехватывает.
   * Непустой набор обязан быть каноническим и состоять из настоящих клавиш:
   * псевдо-сочетания (`*`, `—`, `None`, пустая строка) отвергаются. Жест
   * (`gesture`) обязан иметь непустой набор модификаторов.
   */
  readonly defaultChords: readonly string[];
  /**
   * Признак жеста (нажатие одной модификаторной клавиши, keyup-пара): такое
   * действие не назначается и в занятости не участвует (требование fcdb8447).
   */
  readonly gesture?: boolean;
  /** Тип события, по умолчанию `keydown`. */
  readonly event?: ActionEventType;
  /** Фаза перехвата, по умолчанию `bubble`. */
  readonly phase?: ActionPhase;
  /**
   * Доступность по состоянию, без аргумента-события (требование c066e494).
   * `undefined` — действие доступно всегда.
   */
  readonly enabled?: () => boolean;
}

/** Зарегистрированное действие: необязательные поля заполнены умолчаниями. */
export interface RegisteredAction extends ActionDef {
  readonly class?: ActionClass;
  readonly defaultChords: readonly string[];
  readonly gesture: boolean;
  readonly event: ActionEventType;
  readonly phase: ActionPhase;
}

/**
 * Конфликт занятости: ОДНО сочетание у нескольких действий одной области
 * (требование fcdb8447). Разные сочетания дают разные записи конфликтов, даже
 * если действия связаны цепочкой (`a{Ctrl+B}`, `b{Ctrl+B, Ctrl+I}`,
 * `c{Ctrl+I}` — это два конфликта, а не один).
 */
export interface ChordConflict {
  /**
   * Сочетание, по которому конфликтуют действия. При эквивалентных формах
   * клавиши (`Ctrl+Shift+8` и `Ctrl+Shift+Digit8`) — алфавитно первая из них.
   */
  readonly chord: string;
  /** Идентификаторы конфликтующих действий, по алфавиту (порядок регистрации не влияет). */
  readonly actions: readonly string[];
}

/* ------------------------------------------------------------------ *
 * Проверка и нормализация записи.
 * ------------------------------------------------------------------ */

/** Идентификатор действия: пространство имён и имя через точку (`comment.save`). */
const ACTION_ID_PATTERN = /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

/** Техническая ошибка модели записи: битая регистрация — ошибка программиста. */
function invalid(id: string, reason: string): Error {
  return new Error(`Реестр действий: действие "${id}" — ${reason}`); // i18n: technical — ошибка модели записи, не пользовательская строка
}

/**
 * Ключ локализации: ASCII-ключ вида `comment.cmd.bold`. Литеральное название
 * (в том числе русское без пробелов) ключом не является — брак модели.
 */
const I18N_KEY_PATTERN = /^[a-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9-]+)+$/;

/** Проверяет, что поле записи — ключ локализации, а не литеральная строка. */
function checkKey(id: string, field: string, value: unknown): string {
  if (typeof value !== 'string' || !I18N_KEY_PATTERN.test(value)) {
    throw invalid(id, `поле ${field} обязано быть ключом локализации вида "область.ключ"`); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  return value;
}

/**
 * Канонический вид жестового сочетания: набор модификаторов в каноническом
 * порядке (`Ctrl`, `Ctrl+Shift`). `null` — не жестовая запись.
 */
function canonicalGestureChord(chord: string): string | null {
  const tokens = chord.split('+').map((token) => token.trim());
  if (tokens.length === 0 || tokens.some((token) => token === '')) return null;
  const mods = new Set(tokens);
  if (mods.size !== tokens.length) return null;
  for (const token of mods) {
    if (!(KEY_MODIFIERS as readonly string[]).includes(token)) return null;
  }
  return KEY_MODIFIERS.filter((modifier) => mods.has(modifier)).join('+');
}

/**
 * Закрытый чёрный список маркеров «сочетания нет» — единственное, что модель
 * реестра отвергает сверх каноничности набора. Список зафиксирован в ADR
 * `fc1f92c9`: `*`, `—` (em dash), `None`, пустая строка. Проверка полной формы
 * нормализует её (`trim` + нижний регистр): `none`, `NONE`, `'None '` —
 * те же маркеры. Формы с модификаторами (`Ctrl+None` и подобные) остаются
 * допустимыми: модель не проверяет существование клавиши — это осознанная
 * граница (ADR `fc1f92c9`).
 *
 * Список — данные (массив, не Set): его полный состав закрыт и проверяется
 * тестом; добавление маркера без правки ADR — красный.
 */
export const NO_CHORD_MARKERS: readonly string[] = Object.freeze(['*', '—', 'None', '']);

/** Нормализованный вид маркера: полная форма сравнивается без регистра/пробелов. */
function normalizeMarker(chord: string): string {
  return chord.trim().toLowerCase();
}

const NO_CHORD_MARKER_SET: ReadonlySet<string> = new Set(NO_CHORD_MARKERS.map(normalizeMarker));

/** Полная форма — маркер «сочетания нет» (с нормализацией регистра и пробелов). */
function isNoChordMarker(chord: string): boolean {
  return NO_CHORD_MARKER_SET.has(normalizeMarker(chord));
}

/** Проверяет и нормализует набор умолчаний действия. */
function resolveChords(id: string, gesture: boolean, chords: unknown): readonly string[] {
  if (!Array.isArray(chords)) {
    throw invalid(id, 'defaultChords обязаны быть массивом: пустой массив — действие без сочетания, непустой — набор канонических сочетаний'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  if (gesture && chords.length === 0) {
    throw invalid(id, 'жестовое действие обязано иметь непустой набор модификаторов: пустой набор несовместим с gesture'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  const accepted: string[] = [];
  const resolved: string[] = [];
  for (const chord of chords as readonly unknown[]) {
    if (typeof chord !== 'string') throw invalid(id, 'сочетание обязано быть строкой'); // i18n: technical — ошибка модели записи, не пользовательская строка
    if (gesture) {
      const canonical = canonicalGestureChord(chord);
      if (canonical === null) {
        throw invalid(id, `жестовое сочетание "${chord}" обязано состоять из модификаторов`); // i18n: technical — ошибка модели записи, не пользовательская строка
      }
      if (canonical !== chord) {
        throw invalid(id, `жестовое сочетание "${chord}" не канонично — ожидается "${canonical}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
      }
      accepted.push(chord);
      resolved.push(chord);
      continue;
    }
    if (isNoChordMarker(chord)) {
      throw invalid(id, `сочетание "${chord}" — псевдо-сочетание: маркер «сочетания нет»; действие без сочетания объявляется пустым defaultChords`); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    const canonical = normalizeChord(chord);
    if (canonical === null) {
      // Модификатор-онли сочетание без признака жеста — это жестовая привязка
      // без флага; пустая строка или иное псевдо-значение — не сочетание.
      throw invalid(id, `сочетание "${chord}" не разбирается: нет клавиши — псевдо-сочетание запрещено (жест требует признака gesture; действие без сочетания объявляется пустым defaultChords)`); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    if (canonical !== chord) {
      throw invalid(id, `сочетание "${chord}" не канонично — ожидается "${canonical}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    // Дубль — пара форм, которую может дать ОДНО нажатие (общее событие), а не
    // совпадение токенов: `Ctrl+Period` и `Ctrl+NumpadDecimal` делят «.», но
    // таких событий два, и это разные нажатия.
    if (accepted.some((existing) => chordsConflict(existing, canonical))) {
      throw invalid(id, `сочетание "${chord}" повторяется в наборе умолчаний`); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    accepted.push(canonical);
    resolved.push(canonical);
  }
  return Object.freeze(resolved);
}

/** Строит зарегистрированную запись из описания, отвергая нарушения модели. */
function resolveAction(def: ActionDef): RegisteredAction {
  if (typeof def !== 'object' || def === null) {
    throw new Error('Реестр действий: описание действия обязано быть объектом'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  const id = def.id;
  if (typeof id !== 'string' || !ACTION_ID_PATTERN.test(id)) {
    throw invalid(String(id), 'id обязан иметь вид "пространство.имя"'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  const titleKey = checkKey(id, 'titleKey', def.titleKey);
  const scopeTitleKey = checkKey(id, 'scopeTitleKey', def.scopeTitleKey);

  const scope = def.scope;
  if (typeof scope !== 'string' || scope === '' || /\s/.test(scope)) {
    throw invalid(id, 'scope обязан быть идентификатором области без пробелов'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  const isGlobal = scope === GLOBAL_ACTION_SCOPE;
  const actionClass = def.class;
  if (actionClass !== undefined && actionClass !== 'navigation' && actionClass !== 'text') {
    throw invalid(id, `неизвестный класс действия "${String(actionClass)}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  if (isGlobal && actionClass === undefined) {
    throw invalid(id, 'глобальное действие обязано иметь класс navigation или text'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  if (!isGlobal && actionClass !== undefined) {
    throw invalid(id, 'класс задаётся только у глобального действия'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }

  const gesture = def.gesture === true;
  const defaultChords = resolveChords(id, gesture, def.defaultChords);

  const panels = def.panels ?? (isGlobal ? undefined : SCOPE_PANELS[scope]);
  if (panels !== undefined) {
    if (isGlobal) {
      throw invalid(id, 'глобальное действие показывается в палитре всегда — panels не задаётся'); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    if (!Array.isArray(panels) || panels.length === 0) {
      throw invalid(id, 'panels обязаны быть непустым списком панелей'); // i18n: technical — ошибка модели записи, не пользовательская строка
    }
    for (const panel of panels as readonly string[]) {
      if (!(ACTION_PANELS as readonly string[]).includes(panel)) {
        throw invalid(id, `неизвестная экранная панель "${panel}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
      }
    }
  }
  const paletteScreens = def.paletteScreens;
  if (paletteScreens !== undefined) {
    if (!isGlobal) {
      throw invalid(id, 'paletteScreens задаётся только у глобального действия'); // i18n: technical — ошибка модели записи
    }
    if (!Array.isArray(paletteScreens) || paletteScreens.length === 0) {
      throw invalid(id, 'paletteScreens обязан быть непустым списком экранов'); // i18n: technical — ошибка модели записи
    }
    for (const panel of paletteScreens as readonly string[]) {
      if (!(ACTION_PANELS as readonly string[]).includes(panel)) {
        throw invalid(id, `неизвестный экран в paletteScreens "${panel}"`); // i18n: technical — ошибка модели записи
      }
    }
  }
  const unavailableHintKey =
    def.unavailableHintKey === undefined
      ? undefined
      : checkKey(id, 'unavailableHintKey', def.unavailableHintKey);

  const event = def.event ?? 'keydown';
  if (event !== 'keydown' && event !== 'keyup') {
    throw invalid(id, `неизвестный тип события "${String(event)}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  const phase = def.phase ?? 'bubble';
  if (phase !== 'capture' && phase !== 'bubble') {
    throw invalid(id, `неизвестная фаза перехвата "${String(phase)}"`); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  if (def.enabled !== undefined && typeof def.enabled !== 'function') {
    throw invalid(id, 'enabled обязан быть функцией без аргументов'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }
  if (def.palette !== undefined && typeof def.palette !== 'boolean') {
    throw invalid(id, 'palette обязан быть булевым признаком'); // i18n: technical — ошибка модели записи, не пользовательская строка
  }

  return Object.freeze({
    id,
    titleKey,
    scopeTitleKey,
    scope,
    ...(actionClass === undefined ? {} : { class: actionClass }),
    defaultChords,
    gesture,
    event,
    phase,
    ...(panels === undefined
      ? {}
      : { panels: Object.freeze([...(panels as readonly ActionPanel[])]) }),
    ...(paletteScreens === undefined
      ? {}
      : { paletteScreens: Object.freeze([...(paletteScreens as readonly ActionPanel[])]) }),
    ...(unavailableHintKey === undefined ? {} : { unavailableHintKey }),
    ...(def.palette === undefined ? {} : { palette: def.palette }),
    ...(def.enabled === undefined ? {} : { enabled: def.enabled }),
  });
}

/**
 * Совпадают ли наборы экранных панелей записи. Порядок значим: он задаёт
 * порядок показа в модели, а не множество.
 */
function samePanels(
  left: readonly ActionPanel[] | undefined,
  right: readonly ActionPanel[] | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return left.length === right.length && left.every((panel, index) => panel === right[index]);
}

/**
 * Совпадают ли описания действий по всем полям модели, КРОМЕ предиката
 * `enabled`: предикат — не «данные записи», а поведение; при повторной
 * регистрации он обновляется (последний выигрывает), а не считается дублем.
 */
function sameAction(left: RegisteredAction, right: RegisteredAction): boolean {
  return (
    left.id === right.id &&
    left.titleKey === right.titleKey &&
    left.scopeTitleKey === right.scopeTitleKey &&
    left.scope === right.scope &&
    left.class === right.class &&
    left.gesture === right.gesture &&
    left.event === right.event &&
    left.phase === right.phase &&
    left.unavailableHintKey === right.unavailableHintKey &&
    left.palette === right.palette &&
    samePanels(left.panels, right.panels) &&
    samePanels(left.paletteScreens, right.paletteScreens) &&
    left.defaultChords.length === right.defaultChords.length &&
    left.defaultChords.every((chord, index) => chord === right.defaultChords[index])
  );
}

/* ------------------------------------------------------------------ *
 * Реестр.
 * ------------------------------------------------------------------ */

/** Зарегистрированные действия в порядке регистрации. */
const registry = new Map<string, RegisteredAction>();

/**
 * Кладёт нормализованную запись в реестр. Первая регистрация id — запись
 * целиком; повторная — проверка совпадения данных и обновление `enabled`
 * (последний предикат выигрывает); расхождение данных — падение.
 */
function registerResolved(resolved: RegisteredAction): RegisteredAction {
  const existing = registry.get(resolved.id);
  if (existing === undefined) {
    registry.set(resolved.id, resolved);
    return resolved;
  }
  if (!sameAction(existing, resolved)) {
    throw new Error(
      `Реестр действий: действие "${resolved.id}" уже зарегистрировано с другими данными`, // i18n: technical — ошибка модели записи, не пользовательская строка
    );
  }
  if (existing.enabled === resolved.enabled) return existing;
  // `enabled` нового описания вытесняет прежний предикат (в т.ч. его отсутствие).
  const { enabled: _previousEnabled, ...base } = existing;
  const updated: RegisteredAction = Object.freeze(
    resolved.enabled === undefined ? base : { ...base, enabled: resolved.enabled },
  );
  registry.set(resolved.id, updated);
  return updated;
}

/**
 * Регистрирует действие. Идемпотентна: повторная регистрация ТОЙ ЖЕ записи —
 * no-op (кроме `enabled`: новый предикат заменяет прежний), запись с тем же
 * id, но другими данными — падение (дубль id). Возвращает зарегистрированную
 * (нормализованную) запись.
 */
export function defineAction(def: ActionDef): RegisteredAction {
  return registerResolved(resolveAction(def));
}

/**
 * Регистрирует набор действий АТОМАРНО: сначала проверяется и нормализуется
 * весь набор, затем регистрируется; падение в любой точке возвращает реестр к
 * состоянию до вызова — регистрируется всё или ничего.
 */
export function defineActions(defs: readonly ActionDef[]): void {
  const resolved = defs.map((def) => resolveAction(def));
  const snapshot = new Map(registry);
  try {
    for (const action of resolved) registerResolved(action);
  } catch (error) {
    registry.clear();
    for (const [id, action] of snapshot) registry.set(id, action);
    throw error;
  }
}

/** Запись действия по id; `undefined` — действие не зарегистрировано. */
export function getAction(id: string): RegisteredAction | undefined {
  return registry.get(id);
}

/** Все зарегистрированные действия в порядке регистрации (неизменяемый снимок). */
export function allActions(): readonly RegisteredAction[] {
  return Object.freeze([...registry.values()]);
}

/** Действия одной области в порядке регистрации (неизменяемый снимок). */
export function actionsForScope(scope: ActionScope): readonly RegisteredAction[] {
  const scoped: RegisteredAction[] = [];
  for (const action of registry.values()) {
    if (action.scope === scope) scoped.push(action);
  }
  return Object.freeze(scoped);
}

/**
 * Конфликты занятости в пределах области (требование fcdb8447): конфликт —
 * ОДНО сочетание у двух и более действий ОДНОЙ области, поэтому каждое
 * сочетание даёт отдельную запись. Цепочка `a{Ctrl+B}`, `b{Ctrl+B, Ctrl+I}`,
 * `c{Ctrl+I}` — два конфликта (`Ctrl+B`: a, b и `Ctrl+I`: b, c), а не один
 * общий: у `c` сочетания `Ctrl+B` нет, и склеивать их нельзя.
 *
 * Совпадение сочетаний в РАЗНЫХ областях конфликтом не является — это
 * затенение, его считает диспетчер. Жестовые действия и модификатор-онли
 * сочетания в занятости не участвуют.
 *
 * Сочетания сравниваются по событийной семантике ({@link chordsConflict}):
 * формы конфликтуют ⇔ существует событие, чьи кандидаты содержат обе.
 * `Ctrl+Shift+8` и `Ctrl+Shift+Digit8` — одно нажатие, `Ctrl+Semicolon` и
 * `Ctrl+;` — тоже, а `Ctrl+Period` и `Ctrl+NumpadDecimal` — разные (общий
 * токен «.» событие не образует). Группировка — по САМОМУ НАЖАТИЮ (событию), а
 * не по компонентам связности: `Ctrl+.` принадлежит событиям обеих клавиш и
 * даёт две записи, тогда как сами code-формы между собой не конфликтуют.
 * Результат не зависит от порядка регистрации: записи отсортированы по
 * сочетанию, затем по списку действий.
 */
export function chordConflicts(
  scope: ActionScope,
  /**
   * Действующие сочетания действия. По умолчанию — умолчания реестра; редактор
   * сочетаний передаёт сюда `keymap.effectiveChords`/`chordsForAction`, чтобы
   * занятость учитывала заменённую ОСНОВНУЮ комбинацию и оставшиеся варианты
   * набора «также» (решение заказчика 2026-11-28, задача `5d756190`).
   */
  chordsOf: (action: RegisteredAction) => readonly string[] = (action) => action.defaultChords,
): readonly ChordConflict[] {
  interface ChordEntry {
    chord: string;
    actionId: string;
    events: ReadonlySet<string>;
  }
  // Все объявленные сочетания области с их событиями. У сочетания с ключом вне
  // каталога событий своего нажатия нет — оно занимает только само себя
  // (`literal`), поэтому одинаковые строки конфликтуют, разные — нет.
  const entries: ChordEntry[] = [];
  for (const action of actionsForScope(scope)) {
    if (action.gesture) continue;
    for (const chord of chordsOf(action)) {
      entries.push({ chord, actionId: action.id, events: chordEventForms(chord) });
    }
  }

  // Группа — одно нажатие (событие). Одно и то же сочетание-метка может дать
  // несколько групп, если принадлежит нескольким событиям (`Ctrl+.`).
  const groups = new Map<string, { chords: Set<string>; actions: Set<string> }>();
  for (const entry of entries) {
    const keys =
      entry.events.size > 0 ? [...entry.events] : [`literal|${entry.chord}`];
    for (const key of keys) {
      let group = groups.get(key);
      if (group === undefined) {
        group = { chords: new Set<string>(), actions: new Set<string>() };
        groups.set(key, group);
      }
      group.chords.add(entry.chord);
      group.actions.add(entry.actionId);
    }
  }

  // Слияние групп с ОДНИМ И ТЕМ ЖЕ составом действий: одно нажатие может
  // описываться несколькими событиями (Ctrl+Shift+8 и Ctrl+Shift+Digit8
  // совпадают и на Digit8, и на Numpad8) — это одна занятость, а не две.
  const merged = new Map<string, { chords: Set<string>; actions: Set<string> }>();
  for (const group of groups.values()) {
    if (group.actions.size < 2) continue;
    const actions = [...group.actions].sort();
    const key = actions.join('\u0000');
    let target = merged.get(key);
    if (target === undefined) {
      target = { chords: new Set<string>(), actions: new Set(group.actions) };
      merged.set(key, target);
    }
    for (const chord of group.chords) target.chords.add(chord);
  }

  const conflicts: ChordConflict[] = [];
  for (const group of merged.values()) {
    const chord = [...group.chords].sort()[0];
    if (chord === undefined) continue;
    conflicts.push(Object.freeze({ chord, actions: Object.freeze([...group.actions].sort()) }));
  }
  conflicts.sort((left, right) => {
    if (left.chord !== right.chord) return left.chord < right.chord ? -1 : 1;
    return left.actions.join('\u0000') < right.actions.join('\u0000') ? -1 : 1;
  });
  return Object.freeze(conflicts);
}

/**
 * Затенение сочетаний между областями (требования 552da9eb, e4e6f170; задача
 * 74ebd295): локальное действие контекста перекрывает глобальное с тем же
 * нажатием. Совпадение сочетаний РАЗНЫХ областей — не конфликт занятости
 * ({@link chordConflicts}), а затенение: сохранение оно не блокирует.
 *
 * Направление одно и задано диспетчером: локальный контекст выше глобального.
 * Между двумя локальными областями приоритет решает живой стек контекстов
 * (`keymap.shadowing`); статического направления у реестра нет, поэтому пар
 * «локальное ↔ локальное» здесь нет.
 *
 * `chordsOf` — действующие сочетания действия: редактор передаёт набор по
 * черновику (`keymap.chordsForAction`, частичная замена основной комбинации),
 * по умолчанию — умолчания реестра. Эквивалентные формы клавиши сравниваются
 * так же, как в занятости; жесты не участвуют; конкурируют только привязки
 * одного типа события и фазы (задача acb882ac). Порядок результата не зависит
 * от порядка регистрации.
 */
export interface ChordShadowing {
  /** Сочетание, по которому перекрытие (первое из набора глобального действия). */
  readonly chord: string;
  /** Глобальное действие, которое перекрыто. */
  readonly shadowedActionId: string;
  /** Локальное действие, перекрывающее глобальное. */
  readonly byActionId: string;
  /** i18n-ключ названия области перекрывающего действия (требование 238aa693). */
  readonly byScopeTitleKey: string;
}

/** Сочетание действия с множеством событий, которые его дают. */
interface ChordForms {
  readonly chord: string;
  readonly events: ReadonlySet<string>;
}

/**
 * События набора сочетаний для сравнения: строки разбираются ОДИН раз на
 * действие, а не на каждую пару «локальное ↔ глобальное» (редактор зовёт
 * запрос на каждую перерисовку). Модификатор-онли сочетание событий не даёт —
 * остаётся только его буквальная строка (пустой набор событий сравнивается по
 * равенству сочетаний).
 */
function chordFormsOf(chords: readonly string[]): ChordForms[] {
  return chords.map((chord) => ({ chord, events: chordEventForms(chord) }));
}

/** Первое сочетание из `left`, конфликтующее с каким-либо из `right`. */
function firstSharedChord(
  left: readonly ChordForms[],
  right: readonly ChordForms[],
): string | null {
  for (const chord of left) {
    for (const other of right) {
      if (chord.chord === other.chord) return chord.chord;
      for (const event of chord.events) {
        if (other.events.has(event)) return chord.chord;
      }
    }
  }
  return null;
}

/**
 * Пары затенения «локальное действие → глобальное действие» по действующим
 * сочетаниям. Единственный источник — реестр и переданный набор сочетаний;
 * собственных таблиц соответствий у потребителей нет (границы элемента
 * 2b84929e).
 */
export function chordShadowing(
  chordsOf: (action: RegisteredAction) => readonly string[] = (action) => action.defaultChords,
): readonly ChordShadowing[] {
  /** Действие с заранее разобранными формами своих сочетаний. */
  interface ShadowAction {
    readonly action: RegisteredAction;
    readonly forms: readonly ChordForms[];
  }
  const globals: ShadowAction[] = [];
  const locals: ShadowAction[] = [];
  for (const action of registry.values()) {
    if (action.gesture) continue;
    const entry: ShadowAction = { action, forms: chordFormsOf(chordsOf(action)) };
    if (action.scope === GLOBAL_ACTION_SCOPE) globals.push(entry);
    else locals.push(entry);
  }

  const shadows: ChordShadowing[] = [];
  for (const local of locals) {
    if (local.forms.length === 0) continue;
    for (const global of globals) {
      if (global.forms.length === 0) continue;
      // Привязки разных событий/фаз не конкурируют за одно нажатие.
      if (local.action.event !== global.action.event) continue;
      if (local.action.phase !== global.action.phase) continue;
      const chord = firstSharedChord(global.forms, local.forms);
      if (chord === null) continue;
      shadows.push(
        Object.freeze({
          chord,
          shadowedActionId: global.action.id,
          byActionId: local.action.id,
          byScopeTitleKey: local.action.scopeTitleKey,
        }),
      );
    }
  }

  shadows.sort((left, right) => {
    if (left.chord !== right.chord) return left.chord < right.chord ? -1 : 1;
    if (left.shadowedActionId !== right.shadowedActionId) {
      return left.shadowedActionId < right.shadowedActionId ? -1 : 1;
    }
    if (left.byActionId === right.byActionId) return 0;
    return left.byActionId < right.byActionId ? -1 : 1;
  });
  return Object.freeze(shadows);
}

/**
 * Доступность действия по состоянию (требование c066e494): `enabled` без
 * аргумента-события; нет предиката — действие доступно. Принимает запись или
 * id. Для незарегистрированного id ограничений нет (`true`): в переходный
 * период сторож f806ea75 часть команд ещё живёт вне реестра, и диспетчер не
 * должен их терять.
 */
export function isActionAvailable(action: ActionDef | string): boolean {
  const resolved = typeof action === 'string' ? registry.get(action) : action;
  if (resolved === undefined) return true;
  return resolved.enabled === undefined || resolved.enabled() !== false;
}

/* ------------------------------------------------------------------ *
 * Записи умолчаний команд поля комментария (задача 631bf35d, версия 0.17.1).
 *
 * До перевода умолчания жили таблицей `COMMENT_KEYMAP_DEFAULTS` в диспетчере;
 * теперь единственный источник — эти записи реестра, а прежняя таблица в
 * `lib/keymap.ts` выводится из них как слой совместимости для подписей команд
 * и CM6-перекрытия (диалог настройки выведен задачей de6044d4).
 *
 * Сочетания — реестр аудита `2ec4058b` как есть, плюс `comment.save`/
 * `comment.cancel` и `comment.edit` из пакета конвенций `ad2229fd`
 * (`F2` — править текущий, `Ctrl+Enter` — сохранить, `Esc` — отменить).
 * `comment.edit` до задачи c2a0a7c4 жил вне реестра: команда была, умолчания не
 * было, а «действий без клавиш» в 0.17.1 нет (требование 9564a82a).
 * ------------------------------------------------------------------ */

/** Идентификатор области (контекста диспетчера) команд поля комментария. */
export const COMMENT_ACTION_SCOPE = 'comment-field';

/** Название контекста поля комментария в словарях локалей (требование 238aa693). */
export const COMMENT_SCOPE_TITLE_KEY = 'comment.scope.field';

/**
 * Записи реестра команд поля комментария: 25 команд прежней таблицы,
 * `comment.save`/`comment.cancel` и пять команд, живших вне реестра до задачи
 * 70d8105d (создание мыслей из текста и буфер «как текст»). Порядок — порядок
 * показа в прежней таблице; пять новых вставлены после `fold`/`unfold` (перед
 * `indentList`/`find`), а `comment.save`/`comment.cancel` из пакета конвенций —
 * в конце. Три команды подменю «Прочие блочные» (`COMMENT_CHORDLESS_IDS`)
 * добавлены после таблицы — записи без сочетаний (ADR `fc1f92c9`, ошибка
 * a8ced902). Ключ названия каждой команды — существующий `comment.cmd.<имя>`.
 */
const COMMENT_ACTION_CHORDS: ReadonlyArray<readonly [string, string]> = Object.freeze([
  ['comment.bold', 'Ctrl+B'],
  ['comment.italic', 'Ctrl+I'],
  ['comment.underline', 'Ctrl+U'],
  ['comment.strike', 'Ctrl+S'],
  ['comment.inlineCode', 'Ctrl+E'],
  ['comment.highlight', 'Ctrl+Shift+H'],
  ['comment.h1', 'Ctrl+Alt+1'],
  ['comment.h2', 'Ctrl+Alt+2'],
  ['comment.h3', 'Ctrl+Alt+3'],
  ['comment.bulletList', 'Ctrl+Shift+8'],
  ['comment.orderedList', 'Ctrl+Shift+7'],
  ['comment.taskList', 'Ctrl+Shift+9'],
  ['comment.blockquote', 'Ctrl+Shift+Q'],
  ['comment.codeBlock', 'Ctrl+Shift+K'],
  ['comment.moveLineUp', 'Alt+ArrowUp'],
  ['comment.moveLineDown', 'Alt+ArrowDown'],
  ['comment.fold', 'Ctrl+ArrowUp'],
  ['comment.unfold', 'Ctrl+ArrowDown'],
  // Команды, жившие вне реестра до задачи 70d8105d (ярлыки `comment.cmd.*`
  // уже были в словарях). Конвенций для них не существовало — умолчания
  // предложены реализацией и согласованы оркестратором 2026-11-29.
  ['comment.createFromSelection', 'Ctrl+Alt+Enter'],
  ['comment.createFromSection', 'Ctrl+Alt+Shift+Enter'],
  ['comment.copyAsText', 'Ctrl+Shift+C'],
  ['comment.cutAsText', 'Ctrl+Shift+X'],
  ['comment.pasteAsText', 'Ctrl+Shift+V'],
  ['comment.indentList', 'Tab'],
  ['comment.outdentList', 'Shift+Tab'],
  ['comment.find', 'Ctrl+F'],
  ['comment.replace', 'Ctrl+H'],
  ['comment.findNext', 'F3'],
  ['comment.findPrevious', 'Shift+F3'],
  ['comment.globalSearch', 'Ctrl+Shift+F'],
  // «Вставить картинку…» (ошибка eb49417c): команда жила только пунктом
  // контекстного меню, в реестре отсутствовала. Сочетание свободно в области.
  ['comment.insertImage', 'Ctrl+Shift+B'],
  // Остаток того же меню (ошибка d90a5e64): «Вставить ссылку на публикацию…»,
  // «Вставить ссылку на мысль», «Вставить трансклюзию мысли» и «Вставить текст
  // шаблона из типа мысли» тоже были пунктами без записей реестра. Сочетания
  // свободны в реестре и в области `comment-field`; Ctrl+Alt+Shift+L занят
  // `editor.link`, поэтому ссылка на мысль — K.
  ['comment.insertPublication', 'Ctrl+Alt+Shift+P'],
  ['comment.insertThoughtLink', 'Ctrl+Alt+Shift+K'],
  ['comment.insertThoughtTransclusion', 'Ctrl+Alt+Shift+T'],
  ['comment.insertTemplate', 'Ctrl+Alt+Shift+M'],
  // Пакет конвенций `ad2229fd`: F2 — править текущий, Ctrl+Enter — сохранить,
  // Esc — отменить.
  ['comment.edit', 'F2'],
  ['comment.save', 'Ctrl+Enter'],
  ['comment.cancel', 'Escape'],
]);

/**
 * Записи области `comment-field` БЕЗ клавиатурного сочетания (ADR `fc1f92c9`,
 * ошибка a8ced902): три пункта подменю «Прочие блочные» контекстного меню поля
 * комментария — «Таблица», «Разделитель», «HTML-комментарий». Штатные записи
 * реестра: пункт меню несёт их `actionId`, палитра исполняет их в контексте
 * поля, клавиш они не перехватывают (`defaultChords: []`).
 */
const COMMENT_CHORDLESS_IDS: readonly string[] = Object.freeze([
  'comment.table',
  'comment.hr',
  'comment.htmlComment',
]);

/** Запись команды поля комментария: название и область — по id, сочетания — данные. */
function commentActionDef(id: string, defaultChords: readonly string[]): ActionDef {
  return Object.freeze({
    id,
    titleKey: `comment.cmd.${id.slice('comment.'.length)}`,
    scopeTitleKey: COMMENT_SCOPE_TITLE_KEY,
    scope: COMMENT_ACTION_SCOPE,
    // Esc — механизм отмены правки, а не команда палитры (ошибка de2d7435).
    ...(id === 'comment.cancel' ? { palette: false } : {}),
    defaultChords: Object.freeze([...defaultChords]),
  });
}

/** Записи реестра команд поля комментария (порядок — порядок показа). */
export const COMMENT_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  ...COMMENT_ACTION_CHORDS.map(([id, chord]) => commentActionDef(id, [chord])),
  ...COMMENT_CHORDLESS_IDS.map((id) => commentActionDef(id, [])),
]);

/**
 * Стандартные команды буфера поля комментария (задача 70d8105d): `comment.copy`
 * / `comment.cut` / `comment.paste` жили вне реестра. Умолчания — штатные
 * сочетания платформы; пока пользователь не переназначил действие, нажатие
 * отдаётся нативному пути: `copy`/`cut` браузера и `paste`-событие поля
 * (вставка файлов-вложений и мыслей, `markdown-field.ts`). В редактор сочетаний
 * строки НЕ выводятся: стандартные сочетания не переназначаются (решение
 * заказчика 2026-11-28, элемент `2b84929e`; согласовано 2026-11-29).
 */
export const COMMENT_CLIPBOARD_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'comment.copy',
    titleKey: 'comment.cmd.copy',
    scopeTitleKey: COMMENT_SCOPE_TITLE_KEY,
    scope: COMMENT_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+C', 'Meta+C']),
  }),
  Object.freeze({
    id: 'comment.cut',
    titleKey: 'comment.cmd.cut',
    scopeTitleKey: COMMENT_SCOPE_TITLE_KEY,
    scope: COMMENT_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+X', 'Meta+X']),
  }),
  Object.freeze({
    id: 'comment.paste',
    titleKey: 'comment.cmd.paste',
    scopeTitleKey: COMMENT_SCOPE_TITLE_KEY,
    scope: COMMENT_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+V', 'Meta+V']),
  }),
]);

/* ------------------------------------------------------------------ *
 * Записи «невидимых» обработок полей (задача cd8aac0d, версия 0.17.1).
 *
 * До перевода эти жесты жили локальными keydown-слушателями прямо в полях:
 * заголовок и синонимы мысли, заголовок публикации, сохранение строки задачи.
 * Теперь умолчания — данные реестра, контексты полей объявляют привязки через
 * `keymap.binding` (требование f806ea75), а CM6-поле строки задачи разбирает
 * действующее сочетание предикатом (как поле комментария, задача 631bf35d).
 *
 * Сочетания — по факту прежних обработчиков: `Ctrl+Enter` (+ `Meta+Enter` для
 * macOS, как принимал прежний `ctrlKey || metaKey`), `Enter` в синонимах с
 * ЛЮБЫМИ модификаторами (прежний обработчик сверял только `event.key`, поэтому
 * умолчания — `modifierChordVariants('Enter')`, прецедент `editor/chrono-tab.ts`),
 * `Escape` — отмена правки. `task-row.save` сохраняет класс «обгоняет keymap
 * CM6»: запись объявляет capture-фазу по требованию e965c36e (расширенный
 * диспетчер — задача acb882ac), а в самом CM6-поле жест разрешается раскладкой
 * `mdEditorGestureKeymap`, которая стоит выше штатных keymap CodeMirror и
 * сверяет нажатие с этой записью.
 * ------------------------------------------------------------------ */

/** Контекст заголовка мысли (область действий `thought.title.*`). */
export const THOUGHT_TITLE_ACTION_SCOPE = 'thought-title';

/** Контекст поля синонимов мысли (область действий `synonyms.*`). */
export const SYNONYMS_ACTION_SCOPE = 'synonyms';

/** Контекст заголовка карточки публикации (область `publication.title.*`). */
export const PUBLICATION_TITLE_ACTION_SCOPE = 'publication-title';

/** Контекст правки строки задачи (область действий `task-row.*`). */
export const TASK_ROW_ACTION_SCOPE = 'task-row';

/**
 * Контекст правки скалярного значения свойства (область `property.value.*`):
 * поле таблицы «Свойства» (F2 на строке), редактор типа и любое поле значения
 * с blur-коммитом (ошибка a34406af, сценарий de1c4f20 шаг 6).
 */
export const PROPERTY_VALUE_ACTION_SCOPE = 'property-value';

/** Записи реестра «невидимых» обработок полей: сохранение и отмена правки. */
export const FIELD_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'thought.title.save',
    titleKey: 'action.thoughtTitle.save',
    scopeTitleKey: 'action.scope.thoughtHeader',
    scope: THOUGHT_TITLE_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Enter', 'Meta+Enter']),
  }),
  Object.freeze({
    id: 'thought.title.cancel',
    // Отмена правки по Escape — механизм, не команда палитры
    // (решение заказчика 2026-12-05, ошибка de2d7435).
    palette: false,
    titleKey: 'action.thoughtTitle.cancel',
    scopeTitleKey: 'action.scope.thoughtHeader',
    scope: THOUGHT_TITLE_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
  }),
  Object.freeze({
    id: 'synonyms.save',
    titleKey: 'action.synonyms.save',
    scopeTitleKey: 'action.scope.thoughtHeader',
    scope: SYNONYMS_ACTION_SCOPE,
    // Прежний жест ловил Enter с любыми модификаторами — умолчаниями идут все
    // варианты; первым (показываемым) — само `Enter` (замечание приёмки cd8aac0d).
    defaultChords: Object.freeze(modifierChordVariants('Enter')),
  }),
  Object.freeze({
    id: 'synonyms.cancel',
    // Отмена правки по Escape — механизм, не команда палитры
    // (решение заказчика 2026-12-05, ошибка de2d7435).
    palette: false,
    titleKey: 'action.synonyms.cancel',
    scopeTitleKey: 'action.scope.thoughtHeader',
    scope: SYNONYMS_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
  }),
  Object.freeze({
    id: 'publication.title.save',
    titleKey: 'action.publicationTitle.save',
    scopeTitleKey: 'action.scope.publicationTitle',
    scope: PUBLICATION_TITLE_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Enter', 'Meta+Enter']),
  }),
  Object.freeze({
    id: 'publication.title.cancel',
    // Отмена правки по Escape — механизм, не команда палитры
    // (решение заказчика 2026-12-05, ошибка de2d7435).
    palette: false,
    titleKey: 'action.publicationTitle.cancel',
    scopeTitleKey: 'action.scope.publicationTitle',
    scope: PUBLICATION_TITLE_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
  }),
  Object.freeze({
    id: 'task-row.save',
    titleKey: 'action.taskRow.save',
    scopeTitleKey: 'action.scope.taskRow',
    scope: TASK_ROW_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Enter', 'Meta+Enter']),
    // Жест обязан обгонять keymap CM6 (сценарий db410632, п.1 ТЗ 2026-11-18):
    // фаза объявлена по требованию e965c36e; фактический обгон в CM6-поле —
    // Prec.high-раскладка из этой записи (диспетчер capture-фазу получит
    // задачей acb882ac).
    phase: 'capture',
  }),
  Object.freeze({
    id: 'task-row.cancel',
    // Отмена правки по Escape — механизм, не команда палитры
    // (решение заказчика 2026-12-05, ошибка de2d7435).
    palette: false,
    titleKey: 'action.taskRow.cancel',
    scopeTitleKey: 'action.scope.taskRow',
    scope: TASK_ROW_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
  }),
  Object.freeze({
    id: 'property.value.save',
    titleKey: 'action.propertyValue.save',
    scopeTitleKey: 'action.scope.propertyValue',
    scope: PROPERTY_VALUE_ACTION_SCOPE,
    // `Ctrl+Enter` + `Meta+Enter` для macOS — то же сочетание, что у остальных
    // полей с сохранением по жесту (сценарий de1c4f20, шаг 6; ошибка a34406af).
    defaultChords: Object.freeze(['Ctrl+Enter', 'Meta+Enter']),
  }),
  Object.freeze({
    id: 'property.value.cancel',
    // Отмена правки по Escape — механизм, не команда палитры
    // (решение заказчика 2026-12-05, ошибка de2d7435).
    palette: false,
    titleKey: 'action.propertyValue.cancel',
    scopeTitleKey: 'action.scope.propertyValue',
    scope: PROPERTY_VALUE_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
  }),
]);

/** Регистрирует записи «невидимых» обработок полей (идемпотентно). */
export function registerFieldActions(): void {
  defineActions(FIELD_ACTION_DEFS);
}

/* ------------------------------------------------------------------ *
 * Записи механизмов, переведённых на диспетчер (задача 103d39f5).
 *
 * До перевода capture-`Escape` слоёв, шорткаты каркаса диалога, клавиатура
 * меню/выпадашки, жесты лупы и предпросмотра, клавиши документа публикации
 * жили локальными `keydown`/`keyup`-слушателями — категория `mechanism`
 * белого списка сторожа `guard-keymap-single-point`. Теперь сочетания и
 * модификатор-онли жесты объявлены здесь (требование f806ea75), а контексты
 * диспетчера ссылаются на записи через `keymap.binding`. `phase`/`event`/
 * `gesture` — часть модели записи (требования e965c36e, 79c56a46).
 *
 * Области (`scope`) соответствуют контекстам диспетчера: 'dialog', 'menu',
 * 'suggest', 'image-zoom', 'hover-preview', 'publication-document'. Жестам
 * (`gesture: true`) назначаемое сочетание не нужно: их `chord` — канонический
 * набор модификаторов (`Ctrl`), а `event: 'keyup'` описывает парное отпускание.
 * ------------------------------------------------------------------ */

/** Область клавиатуры каркаса модального диалога. */
export const DIALOG_ACTION_SCOPE = 'dialog';

/** Область клавиатуры общего меню (включая профиль `keyboard`). */
export const MENU_ACTION_SCOPE = 'menu';

/** Область клавиатуры выпадашки подсказок. */
export const SUGGEST_ACTION_SCOPE = 'suggest';

/** Область жестов лупы Ctrl+hover. */
export const IMAGE_ZOOM_ACTION_SCOPE = 'image-zoom';

/** Область жестов Ctrl+hover-предпросмотра. */
export const HOVER_PREVIEW_ACTION_SCOPE = 'hover-preview';

/** Область клавиатуры документа публикации. */
export const PUBLICATION_DOCUMENT_ACTION_SCOPE = 'publication-document';

/**
 * Где команда осмысленна в палитре: область действия → экранные панели (решение
 * заказчика 2026-11-30, ревизия элемента `659a4261`). Заполняет `panels` записи,
 * если сама запись набор не задала. Области, которых здесь нет (каркас диалога,
 * меню, полосы, выпадашки, лупа, предпросмотр, контейнеры вкладок, сама палитра),
 * — клавиатурные механизмы: в списке палитры их нет.
 */
const SCOPE_PANELS: Readonly<Record<string, readonly ActionPanel[]>> = Object.freeze({
  // Поле комментария (COMMENT_ACTION_SCOPE) списка панелей не имеет: его
  // наличие зависит от отрисованного поля на поверхности — это проверяет
  // палитра в рантайме (ошибка a0086529).
  [THOUGHT_TITLE_ACTION_SCOPE]: Object.freeze(['map'] as ActionPanel[]),
  [SYNONYMS_ACTION_SCOPE]: Object.freeze(['map'] as ActionPanel[]),
  // Строка задачи живёт и в редакторе мыслей (карта), и в панели задач Дневника.
  [TASK_ROW_ACTION_SCOPE]: Object.freeze(['map', 'chronicle'] as ActionPanel[]),
  [PUBLICATION_TITLE_ACTION_SCOPE]: Object.freeze(['publications'] as ActionPanel[]),
  [PUBLICATION_DOCUMENT_ACTION_SCOPE]: Object.freeze(['publications'] as ActionPanel[]),
});

/**
 * Является ли область внутренней областью экрана: заголовок мысли, синонимы,
 * строка задачи, заголовок/документ публикации. Команда такой области
 * показывается в палитре, только когда активен контекст самой области — каретка
 * стоит в ней (решение заказчика 2026-12-05, ошибка a2163636). Экспорт — для
 * фильтра состава палитры; второго перечня областей нет, источник —
 * {@link SCOPE_PANELS}.
 */
export function isAreaActionScope(scope: string): boolean {
  return Object.prototype.hasOwnProperty.call(SCOPE_PANELS, scope);
}

/** Область клавиатуры горизонтальной полосы кнопок (строка меню экрана). */
export const STRIP_ACTION_SCOPE = 'strip';

/**
 * Сочетания «применить и перейти»: `Shift` + хотя бы один из `Ctrl`/`Meta`;
 * `Alt` прежний `isCtrlShiftEnterShortcut` не проверял, поэтому варианты с ним
 * тоже входят (круг доработки 103d39f5 — прежняя семантика литерального жеста).
 */
const APPLY_AND_FOCUS_CHORDS: readonly string[] = Object.freeze(
  modifierChordVariants('Enter', ['Ctrl', 'Meta', 'Shift', 'Alt']).filter(
    (chord) => chord.includes('Shift') && (chord.includes('Ctrl') || chord.includes('Meta')),
  ),
);

/** Записи клавиатуры каркаса диалога. */
export const DIALOG_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'dialog.close',
    titleKey: 'action.dialog.close',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
    // Capture: каркас обязан обогнать keymap редактора/поля под диалогом, как
    // прежний capture-слушатель `window`; приоритет слоя решает handleEscape.
    phase: 'capture',
  }),
  Object.freeze({
    id: 'dialog.confirm',
    titleKey: 'action.dialog.confirm',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Enter', 'Meta+Enter']),
  }),
  Object.freeze({
    id: 'dialog.apply',
    titleKey: 'action.dialog.apply',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    defaultChords: Object.freeze(['Shift+Enter']),
  }),
  Object.freeze({
    id: 'dialog.applyAndFocus',
    titleKey: 'action.dialog.applyAndFocus',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    defaultChords: APPLY_AND_FOCUS_CHORDS,
  }),
  Object.freeze({
    id: 'dialog.cycleFocus',
    titleKey: 'action.dialog.cycleFocus',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    defaultChords: Object.freeze(['Tab', 'Shift+Tab']),
  }),
  Object.freeze({
    id: 'dialog.moveFocus',
    titleKey: 'action.dialog.moveFocus',
    scopeTitleKey: 'action.scope.dialog',
    scope: DIALOG_ACTION_SCOPE,
    // Прежний обработчик сверял только `event.key` и отвергал Ctrl/Meta/Alt:
    // Shift+стрелка двигала фокус по кнопкам (круг доработки 103d39f5) —
    // поэтому в умолчаниях обе формы каждой стрелки.
    defaultChords: Object.freeze([
      ...modifierChordVariants('ArrowLeft', ['Shift']),
      ...modifierChordVariants('ArrowRight', ['Shift']),
      ...modifierChordVariants('ArrowUp', ['Shift']),
      ...modifierChordVariants('ArrowDown', ['Shift']),
    ]),
  }),
]);

/** Записи клавиатуры меню. */
export const MENU_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'menu.close',
    titleKey: 'action.menu.close',
    scopeTitleKey: 'action.scope.menu',
    scope: MENU_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
    phase: 'capture',
  }),
  Object.freeze({
    id: 'menu.navigate',
    titleKey: 'action.menu.navigate',
    scopeTitleKey: 'action.scope.menu',
    scope: MENU_ACTION_SCOPE,
    // ↑/↓/Enter гасятся до слушателей под меню (прежний capture-слушатель).
    // Он сверял только `event.key`, поэтому Shift+↑/↓ и Shift+Enter работали:
    // умолчания — все модификаторные варианты трёх клавиш (прецедент
    // `synonyms.save`, круг доработки 103d39f5). Профиль `keyboard` (решение
    // заказчика 2026-11-28, задача 02a99e32) добавил ←/→ (подменю) и Space
    // (выбор пункта, как Enter).
    defaultChords: Object.freeze([
      ...modifierChordVariants('ArrowUp'),
      ...modifierChordVariants('ArrowDown'),
      ...modifierChordVariants('ArrowLeft'),
      ...modifierChordVariants('ArrowRight'),
      ...modifierChordVariants('Enter'),
      ...modifierChordVariants('Space'),
    ]),
    phase: 'capture',
  }),
]);

/** Записи клавиатуры горизонтальной полосы кнопок (решение заказчика 2026-11-28, задача 02a99e32). */
export const STRIP_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'strip.left',
    titleKey: 'action.strip.left',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    defaultChords: Object.freeze(['ArrowLeft']),
  }),
  Object.freeze({
    id: 'strip.right',
    titleKey: 'action.strip.right',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    defaultChords: Object.freeze(['ArrowRight']),
  }),
  Object.freeze({
    id: 'strip.openMenu',
    titleKey: 'action.strip.openMenu',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    defaultChords: Object.freeze(['ArrowDown']),
  }),
  Object.freeze({
    id: 'strip.menu',
    titleKey: 'action.strip.menu',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    // Shift+F10/клавиша ContextMenu — меню текущей кнопки полосы (требование
    // 07ab244c): у кнопки с меню (▾N) открывается тот же состав, что кликом.
    defaultChords: Object.freeze(['Shift+F10', 'ContextMenu']),
  }),
  Object.freeze({
    id: 'strip.activate',
    titleKey: 'action.strip.activate',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    // Enter/Space на фокусируемом НЕ-кнопочном элементе полосы (облачко
    // закреплённых, `div[tabindex="0"]`): у кнопок и ссылок жест браузера уже
    // есть, их полоса не перехватывает (см. `bindStripNav`). Только голые
    // клавиши: модифицированные Enter/Space принадлежат другим действиям.
    defaultChords: Object.freeze(['Enter', 'Space']),
  }),
  Object.freeze({
    id: 'strip.close',
    titleKey: 'action.strip.close',
    scopeTitleKey: 'action.scope.strip',
    scope: STRIP_ACTION_SCOPE,
    // Delete/Backspace на элементе полосы — «закрыть» (полоса табов сетей,
    // требование `837badde`: закрытие вкладки с подтверждением). Привязку
    // заводит только полоса с обработчиком (`bindStripNav.onClose`), в
    // остальных полосах клавиши остаются чужими.
    defaultChords: Object.freeze(['Delete', 'Backspace']),
  }),
]);

/** Записи клавиатуры выпадашки подсказок. */
export const SUGGEST_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'suggest.close',
    titleKey: 'action.suggest.close',
    scopeTitleKey: 'action.scope.suggest',
    scope: SUGGEST_ACTION_SCOPE,
    defaultChords: Object.freeze(['Escape']),
    phase: 'capture',
  }),
]);

/** Записи жестов лупы (Ctrl-нажатие показывает, отпускание скрывает). */
export const IMAGE_ZOOM_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'imageZoom.show',
    titleKey: 'action.imageZoom.show',
    scopeTitleKey: 'action.scope.imageZoom',
    scope: IMAGE_ZOOM_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl']),
    gesture: true,
  }),
  Object.freeze({
    id: 'imageZoom.hide',
    titleKey: 'action.imageZoom.hide',
    scopeTitleKey: 'action.scope.imageZoom',
    scope: IMAGE_ZOOM_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl']),
    gesture: true,
    event: 'keyup',
  }),
  Object.freeze({
    id: 'imageZoom.close',
    titleKey: 'action.imageZoom.close',
    scopeTitleKey: 'action.scope.imageZoom',
    scope: IMAGE_ZOOM_ACTION_SCOPE,
    // Capture: отмена ещё не показанной лупы и закрытие показанной не должны
    // теряться, когда keymap редактора под курсором гасит Escape (ошибка
    // 9ff6b606). Чьё нажатие — решает слой реестра через `handleEscape`.
    defaultChords: Object.freeze(['Escape']),
    phase: 'capture',
  }),
]);

/** Записи жестов Ctrl+hover-предпросмотра и отмены отложенного открытия. */
export const HOVER_PREVIEW_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'hoverPreview.show',
    titleKey: 'action.hoverPreview.show',
    scopeTitleKey: 'action.scope.hoverPreview',
    scope: HOVER_PREVIEW_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl']),
    gesture: true,
  }),
  Object.freeze({
    id: 'hoverPreview.hide',
    titleKey: 'action.hoverPreview.hide',
    scopeTitleKey: 'action.scope.hoverPreview',
    scope: HOVER_PREVIEW_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl']),
    gesture: true,
    event: 'keyup',
  }),
  Object.freeze({
    id: 'hoverPreview.cancel',
    titleKey: 'action.hoverPreview.cancel',
    scopeTitleKey: 'action.scope.hoverPreview',
    scope: HOVER_PREVIEW_ACTION_SCOPE,
    // Capture: отмена отложенного открытия не должна теряться, даже если
    // редактор поля погасил Escape (прежний document-слушатель его видел).
    defaultChords: Object.freeze(['Escape']),
    phase: 'capture',
  }),
]);

/** Записи клавиатуры документа публикации. */
export const PUBLICATION_DOCUMENT_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'publicationDocument.moveBlockUp',
    titleKey: 'action.publicationDocument.moveUp',
    scopeTitleKey: 'action.scope.publicationDocument',
    scope: PUBLICATION_DOCUMENT_ACTION_SCOPE,
    // Capture: обгоняет навигацию списка документа (прежний capture-слушатель
    // на docHost), которая трактует стрелки независимо от модификаторов.
    defaultChords: Object.freeze(['Ctrl+Shift+ArrowUp']),
    phase: 'capture',
  }),
  Object.freeze({
    id: 'publicationDocument.moveBlockDown',
    titleKey: 'action.publicationDocument.moveDown',
    scopeTitleKey: 'action.scope.publicationDocument',
    scope: PUBLICATION_DOCUMENT_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Shift+ArrowDown']),
    phase: 'capture',
  }),
  Object.freeze({
    id: 'publicationDocument.back',
    titleKey: 'action.publicationDocument.back',
    scopeTitleKey: 'action.scope.publicationDocument',
    scope: PUBLICATION_DOCUMENT_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Backspace']),
  }),
]);

/* ------------------------------------------------------------------ *
 * Команды редактора мысли и локальный зум (требования 37e4e6ab, 8866647b,
 * задача 8572ef40, версия 0.17.1).
 *
 * Поверхность редактора — не экранная панель, поэтому команды живут в своей
 * области `editor`: контекст кладёт и снимает сам редактор по фокусу внутри
 * панели. В палитре команды видны, пока редактор открыт (признак поверхности
 * считает `capturePaletteState`, как для области комментария); исполняет их
 * диспетчер (`runAction` палитры идёт тем же путём), собственных слушателей у
 * редактора нет.
 *
 * Умолчания выбраны по образцу панельных команд мысли (`Ctrl+Alt+<буква>`) с
 * обязательным `Shift`: без него сочетания заняты командами панелей, и
 * палитра помечала бы каждую команду редактора затенённой. Локальный зум
 * намеренно повторяет сочетания глобального зума холста (`Ctrl+Alt+=`/
 * `Ctrl+Alt+-`/`Ctrl+Alt+0`): внутри своего контейнера локальная область
 * затеняет глобальную (требование 552da9eb), а уход каретки возвращает жест
 * холсту.
 * ------------------------------------------------------------------ */

/** Область команд открытой в редакторе мысли (контекст кладёт редактор). */
export const EDITOR_ACTION_SCOPE = 'editor';

/** Область зума мини-графа вкладки «Граф». */
export const EDITOR_GRAPH_ZOOM_SCOPE = 'editor-graph';

/** Область масштаба markdown-поля. */
export const MARKDOWN_ZOOM_SCOPE = 'markdown-zoom';

/** Команды редактора мысли: id, подпись, умолчание. */
export const EDITOR_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'editor.focus',
    titleKey: 'action.editor.focus',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+F']),
  }),
  // «Править текущий» (требование 1a4dbd86, задача d4286655): F2 исполняет
  // действие правки текущего элемента — у строк списка/таблицы то же, что
  // Enter; назначение переназначается как любая команда.
  Object.freeze({
    id: 'editor.editCurrent',
    titleKey: 'action.editor.editCurrent',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['F2']),
  }),
  Object.freeze({
    id: 'editor.toggleTrash',
    titleKey: 'action.editor.toggleTrash',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+D']),
  }),
  Object.freeze({
    id: 'editor.toggleActive',
    titleKey: 'action.editor.toggleActive',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+A']),
  }),
  Object.freeze({
    id: 'editor.reminder',
    titleKey: 'action.editor.reminder',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+R']),
  }),
  Object.freeze({
    id: 'editor.link',
    titleKey: 'action.editor.link',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+L']),
  }),
  Object.freeze({
    id: 'editor.preview',
    titleKey: 'action.editor.preview',
    scopeTitleKey: 'action.scope.editor',
    scope: EDITOR_ACTION_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+Shift+V']),
  }),
]);

/**
 * Записи локального зума и восстановления раскладки: шаг и сброс для
 * мини-графа, «Вернуть расположение» и markdown-поле. Сочетания зума — те же,
 * что у глобального зума холста; различие даёт область. У восстановления
 * сочетания нет: пустой `defaultChords` — штатная форма действия без
 * клавиатуры (ADR fc1f92c9, задача c81342e0), назначение отложено до запроса
 * заказчика (решение 08.12.2026).
 */
export const EDITOR_ZOOM_ACTION_DEFS: readonly ActionDef[] = Object.freeze([
  Object.freeze({
    id: 'editorGraph.zoomIn',
    titleKey: 'action.editorGraph.zoomIn',
    scopeTitleKey: 'action.scope.editorGraph',
    scope: EDITOR_GRAPH_ZOOM_SCOPE,
    defaultChords: Object.freeze([
      'Ctrl+Alt+=',
      'Ctrl+Alt+Shift+=',
      'Alt+Meta+=',
      'Alt+Shift+Meta+=',
    ]),
  }),
  Object.freeze({
    id: 'editorGraph.zoomOut',
    titleKey: 'action.editorGraph.zoomOut',
    scopeTitleKey: 'action.scope.editorGraph',
    scope: EDITOR_GRAPH_ZOOM_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+-', 'Alt+Meta+-']),
  }),
  Object.freeze({
    id: 'editorGraph.zoomReset',
    titleKey: 'action.editorGraph.zoomReset',
    scopeTitleKey: 'action.scope.editorGraph',
    scope: EDITOR_GRAPH_ZOOM_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+0', 'Alt+Meta+0']),
  }),
  Object.freeze({
    id: 'editorGraph.resetLayout',
    titleKey: 'action.editorGraph.resetLayout',
    scopeTitleKey: 'action.scope.editorGraph',
    scope: EDITOR_GRAPH_ZOOM_SCOPE,
    // Сочетания нет: команда исполняется кнопкой шапки и палитрой (T3, R6).
    defaultChords: Object.freeze([]),
  }),
  Object.freeze({
    id: 'markdownZoom.zoomIn',
    titleKey: 'action.markdownZoom.zoomIn',
    scopeTitleKey: 'action.scope.markdownZoom',
    scope: MARKDOWN_ZOOM_SCOPE,
    defaultChords: Object.freeze([
      'Ctrl+Alt+=',
      'Ctrl+Alt+Shift+=',
      'Alt+Meta+=',
      'Alt+Shift+Meta+=',
    ]),
  }),
  Object.freeze({
    id: 'markdownZoom.zoomOut',
    titleKey: 'action.markdownZoom.zoomOut',
    scopeTitleKey: 'action.scope.markdownZoom',
    scope: MARKDOWN_ZOOM_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+-', 'Alt+Meta+-']),
  }),
  Object.freeze({
    id: 'markdownZoom.zoomReset',
    titleKey: 'action.markdownZoom.zoomReset',
    scopeTitleKey: 'action.scope.markdownZoom',
    scope: MARKDOWN_ZOOM_SCOPE,
    defaultChords: Object.freeze(['Ctrl+Alt+0', 'Alt+Meta+0']),
  }),
]);

/** Регистрирует команды редактора мысли (идемпотентно). */
export function registerEditorActions(): void {
  defineActions(EDITOR_ACTION_DEFS);
}

/** Регистрирует локальный зум редактора и markdown-поля (идемпотентно). */
export function registerEditorZoomActions(): void {
  defineActions(EDITOR_ZOOM_ACTION_DEFS);
}

/* ------------------------------------------------------------------ *
 * Клавиатура интерфейсных модулей — записи реестра (волна fd3d84f4,
 * задача 7a262f49). Контексты диспетчера объявляют действие, обработчик и
 * условия события, но не сочетание: умолчание живёт только здесь
 * (требование f806ea75). Группы намеренно не выводятся в палитру: у записей
 * не задано panels — это клавиатурные механизмы виджетов, а не команды
 * экранных панелей (решение заказчика 2026-11-30).
 * ------------------------------------------------------------------ */

/** Записи клавиатуры интерфейсных модулей: id, область, умолчания. */
const UI_KEYMAP_ACTIONS: ReadonlyArray<readonly [string, string, readonly string[]]> =
  Object.freeze([
    ['addDialog.input.down', 'add-dialog-input', ['ArrowDown']],
    ['addDialog.input.enter', 'add-dialog-input', modifierChordVariants('Enter')],
    ['addDialog.row.enter', 'add-dialog-row', modifierChordVariants('Enter')],
    ['addDialog.row.down', 'add-dialog-row', ['ArrowDown']],
    ['addDialog.row.up', 'add-dialog-row', ['ArrowUp']],
    ['addDialog.row.escape', 'add-dialog-row', ['Escape']],
    ['canvas.drag.cancel', 'canvas-drag', ['Escape']],
    ['canvas.tab', 'canvas-nav', ['Tab']],
    ['canvas.tab.prev', 'canvas-nav', ['Shift+Tab']],
    [
      'canvas.focusCursor',
      'canvas-nav',
      modifierChordVariants('Enter').filter((c) => c.includes('Ctrl+') || c.includes('Meta+')),
    ],
    [
      'canvas.open',
      'canvas-nav',
      modifierChordVariants('Enter').filter((c) => !(c.includes('Ctrl+') || c.includes('Meta+'))),
    ],
    // Канон перестановки в зоне — Alt+←/→ (требование b6d8edc7, решение
    // заказчика 2026-12-10, задача 921ddb1c): на карте горизонтальные стрелки
    // читаются как «влево/вправо»; прежнее Ctrl+Shift+↑/↓ и вертикальные
    // Alt+↑/↓ убраны без алиаса.
    ['canvas.reorderPrev', 'canvas-nav', ['Alt+ArrowLeft']],
    ['canvas.reorderNext', 'canvas-nav', ['Alt+ArrowRight']],
    ['canvas.up', 'canvas-nav', ['ArrowUp']],
    ['canvas.down', 'canvas-nav', ['ArrowDown']],
    ['canvas.left', 'canvas-nav', ['ArrowLeft']],
    ['canvas.right', 'canvas-nav', ['ArrowRight']],
    ['canvas.home', 'canvas-nav', ['Home']],
    ['canvas.end', 'canvas-nav', ['End']],
    ['canvas.escape', 'canvas-nav', ['Escape']],
    // Карта: Space — мысль курсора в выделение (toggle); PgUp/PgDn — постраничный
    // переход по зонам в порядке обхода (требование 1008cd8f, задача e564bbf4).
    ['canvas.toggleSelection', 'canvas-nav', ['Space']],
    ['canvas.pagePrev', 'canvas-nav', ['PageUp']],
    ['canvas.pageNext', 'canvas-nav', ['PageDown']],
    ['canvas.menu', 'canvas-nav', ['Shift+F10', 'ContextMenu']],
    ['att.pick.rename.commit', 'attachment-picker', modifierChordVariants('Enter')],
    ['att.pick.rename.cancel', 'attachment-picker', ['Escape']],
    ['attachment.rename.commit', 'attachments', modifierChordVariants('Enter')],
    ['attachment.rename.cancel', 'attachments', ['Escape']],
    ['chronoTitle.enter', 'chrono-title', modifierChordVariants('Enter')],
    ['chronoTitle.cancel', 'chrono-title', ['Escape']],
    // Правка даты метаданных (волна 24б, ошибка a1b2ea26): поле
    // `datetime-local` в блоке «Метаданные» — Enter сохраняет, Escape отменяет.
    ['metadata.date.save', 'metadata-date', modifierChordVariants('Enter')],
    ['metadata.date.cancel', 'metadata-date', ['Escape']],
    ['comment.searchNext', 'comment-search', ['Enter']],
    ['comment.searchPrevious', 'comment-search', ['Shift+Enter']],
    ['comment.searchClose', 'comment-search', ['Escape']],
    ['thoughtChip.menu', 'entity-chip', ['Shift+F10', 'ContextMenu']],
    ['cloud.menu', 'entity-chip', ['Shift+F10', 'ContextMenu']],
    ['entityChip.commit', 'entity-chip', modifierChordVariants('Enter', ['Ctrl', 'Alt', 'Meta'])],
    ['filterKeywords.enter', 'filter-form', modifierChordVariants('Enter')],
    ['filterTree.moveUp', 'filter-tree', ['Alt+ArrowUp']],
    ['filterTree.moveDown', 'filter-tree', ['Alt+ArrowDown']],
    ['filterTree.outdent', 'filter-tree', ['Alt+ArrowLeft']],
    ['filterTree.intoGroup', 'filter-tree', ['Alt+ArrowRight']],
    ['calendar.year.commit', 'month-calendar', modifierChordVariants('Enter')],
    ['calendar.year.cancel', 'month-calendar', ['Escape']],
    // Каретка сетки дней (требование 6423f147, задача fd6aa128): умолчания
    // пакета конвенций (ТП ea469a22) — стрелки по дням, Home/End — края
    // недели сети, PgUp/PgDn — месяцы. Shift+стрелки расширяют период,
    // Enter выбирает день, «Сегодня» — отдельное действие. Область локальная:
    // сочетания действуют, пока фокус в сетке, и не занимают глобальных.
    ['calendar.day.left', 'month-calendar', ['ArrowLeft']],
    ['calendar.day.right', 'month-calendar', ['ArrowRight']],
    ['calendar.day.up', 'month-calendar', ['ArrowUp']],
    ['calendar.day.down', 'month-calendar', ['ArrowDown']],
    ['calendar.day.home', 'month-calendar', ['Home']],
    ['calendar.day.end', 'month-calendar', ['End']],
    ['calendar.month.prev', 'month-calendar', ['PageUp']],
    ['calendar.month.next', 'month-calendar', ['PageDown']],
    ['calendar.day.extendLeft', 'month-calendar', ['Shift+ArrowLeft']],
    ['calendar.day.extendRight', 'month-calendar', ['Shift+ArrowRight']],
    ['calendar.day.extendUp', 'month-calendar', ['Shift+ArrowUp']],
    ['calendar.day.extendDown', 'month-calendar', ['Shift+ArrowDown']],
    ['calendar.day.select', 'month-calendar', ['Enter']],
    // «Сегодня» конвенцией не назначено: действие локальное, буква T — не
    // глобальный Alt+буква меню (пакет ea469a22) и не конфликтует с ОС.
    ['calendar.today', 'month-calendar', ['Alt+T']],
    ['recordSearch.enter', 'record-search', modifierChordVariants('Enter')],
    ['recordSearch.escape', 'record-search', ['Escape']],
    ['recordSearch.first', 'record-search', ['Ctrl+ArrowUp']],
    ['recordSearch.last', 'record-search', ['Ctrl+ArrowDown']],
    ['recordSearch.up', 'record-search', ['ArrowUp']],
    ['recordSearch.down', 'record-search', ['ArrowDown']],
    ['recordSearch.panel.escape', 'record-search-panel', ['Escape']],
    ['dragList.moveUp', 'drag-list', ['Alt+ArrowUp']],
    ['dragList.moveDown', 'drag-list', ['Alt+ArrowDown']],
    ['dragList.cancel', 'drag-list', ['Escape']],
    ['dragTree.cancel', 'drag-tree', ['Escape']],
    ['list.up', 'ui-list', ['ArrowUp']],
    ['list.down', 'ui-list', ['ArrowDown']],
    ['list.left', 'ui-list', ['ArrowLeft']],
    ['list.right', 'ui-list', ['ArrowRight']],
    ['list.collapse', 'ui-list', ['Ctrl+ArrowUp']],
    ['list.expand', 'ui-list', ['Ctrl+ArrowDown']],
    ['list.home', 'ui-list', ['Home']],
    ['list.end', 'ui-list', ['End']],
    ['list.pageUp', 'ui-list', ['PageUp']],
    ['list.pageDown', 'ui-list', ['PageDown']],
    ['list.home.global', 'ui-list', ['Ctrl+Home']],
    ['list.end.global', 'ui-list', ['Ctrl+End']],
    ['list.activate', 'ui-list', modifierChordVariants('Enter', ['Ctrl', 'Shift', 'Meta'])],
    // Пробел активирует текущую строку roving-списка (ADR 53c47ec6, требование
    // 6136196f, работа 0d842b67). Отдельная запись, а не расширение
    // `list.activate`, по образцу `layers.diff.open.space`: не-roving-списки
    // пробел не получают, сочетания перенастраиваются независимо.
    ['list.activate.space', 'ui-list', ['Space']],
    ['list.tab', 'ui-list', ['Tab']],
    ['list.tab.prev', 'ui-list', ['Shift+Tab']],
    ['list.escape', 'ui-list', ['Escape']],
    ['list.moveUp', 'ui-list', ['Alt+ArrowUp']],
    ['list.moveDown', 'ui-list', ['Alt+ArrowDown']],
    ['list.menu', 'ui-list', ['Shift+F10', 'ContextMenu']],
    // Insert — стандартная команда добавления элемента в списке/таблице/дереве
    // (решение заказчика 2026-12-06, задача c2abc15f): ОДНА запись механизма,
    // привязки — в контекстах `ui-list`, `ui-table`, `ui-tree`. Не переназначается
    // в редакторе сочетаний и не показывается в палитре (panels не задан).
    ['list.add', 'ui-list', ['Insert']],
    ['listSearch.down', 'search-nav', ['ArrowDown']],
    ['listSearch.up', 'search-nav', ['ArrowUp']],
    ['listSearch.home', 'search-nav', ['Home']],
    ['listSearch.end', 'search-nav', ['End']],
    ['listSearch.pageDown', 'search-nav', ['PageDown']],
    ['listSearch.pageUp', 'search-nav', ['PageUp']],
    ['listSearch.enter', 'search-nav', ['Enter']],
    ['listSearch.collapse', 'search-nav', ['Ctrl+ArrowUp']],
    ['listSearch.expand', 'search-nav', ['Ctrl+ArrowDown']],
    // Меню текущей строки из поля поиска — единственная остановка Tab списка
    // (задача 9ccc567b, круг 2): тот же путь `onMenu`, что `Shift+F10` строки.
    ['listSearch.menu', 'search-nav', ['Shift+F10', 'ContextMenu']],
    ['splitter.commit', 'splitter', modifierChordVariants('Enter')],
    ['splitter.cancel', 'splitter', ['Escape']],
    ['splitter.left', 'splitter', ['ArrowLeft']],
    ['splitter.right', 'splitter', ['ArrowRight']],
    ['splitter.up', 'splitter', ['ArrowUp']],
    ['splitter.down', 'splitter', ['ArrowDown']],
    ['splitter.home', 'splitter', ['Home']],
    ['splitter.end', 'splitter', ['End']],
    ['table.copy', 'ui-table', ['Ctrl+C']],
    ['table.copy.meta', 'ui-table', ['Meta+C']],
    ['table.left', 'ui-table', ['ArrowLeft']],
    ['table.right', 'ui-table', ['ArrowRight']],
    ['table.up', 'ui-table', ['ArrowUp']],
    ['table.down', 'ui-table', ['ArrowDown']],
    ['table.home', 'ui-table', ['Home']],
    ['table.end', 'ui-table', ['End']],
    ['table.pageUp', 'ui-table', ['PageUp']],
    ['table.pageDown', 'ui-table', ['PageDown']],
    ['table.activate', 'ui-table', modifierChordVariants('Enter', ['Shift', 'Alt'])],
    ['table.tab', 'ui-table', ['Tab']],
    ['table.toggle', 'ui-table', ['Space']],
    ['table.menu', 'ui-table', ['Shift+F10', 'ContextMenu']],
    ['tabs.next', 'ui-tabs', ['ArrowRight']],
    ['tabs.prev', 'ui-tabs', ['ArrowLeft']],
    ['tabs.first', 'ui-tabs', ['Home']],
    ['tabs.last', 'ui-tabs', ['End']],
    ['tree.copy', 'ui-tree', ['Ctrl+C']],
    ['tree.copy.meta', 'ui-tree', ['Meta+C']],
    ['tree.up', 'ui-tree', ['ArrowUp']],
    ['tree.down', 'ui-tree', ['ArrowDown']],
    ['tree.home', 'ui-tree', ['Home']],
    ['tree.end', 'ui-tree', ['End']],
    ['tree.pageUp', 'ui-tree', ['PageUp']],
    ['tree.pageDown', 'ui-tree', ['PageDown']],
    ['tree.collapse', 'ui-tree', ['ArrowLeft']],
    ['tree.expand', 'ui-tree', ['ArrowRight']],
    ['tree.collapse.ctrl', 'ui-tree', ['Ctrl+ArrowUp']],
    ['tree.expand.ctrl', 'ui-tree', ['Ctrl+ArrowDown']],
    ['tree.toggle', 'ui-tree', ['Space']],
    ['tree.activate', 'ui-tree', modifierChordVariants('Enter')],
    ['chronicle.apply', 'chronicle-filter', ['Ctrl+Enter']],
    ['recordTitle.commit', 'record-title', modifierChordVariants('Enter')],
    ['recordTitle.cancel', 'record-title', ['Escape']],
    ['layers.diff.open', 'layers-diff', modifierChordVariants('Enter')],
    ['layers.diff.open.space', 'layers-diff', ['Space']],
    ['publications.shelf.rename.commit', 'publications', modifierChordVariants('Enter')],
    ['publications.shelf.rename.cancel', 'publications', ['Escape']],
    ['structures.tab', 'structures-nav', ['Tab']],
    ['structures.tab.prev', 'structures-nav', ['Shift+Tab']],
    ['structures.parents', 'structures-nav', ['Ctrl+ArrowUp']],
    ['structures.parents.meta', 'structures-nav', ['Meta+ArrowUp']],
    ['structures.children', 'structures-nav', ['Ctrl+ArrowDown']],
    ['structures.children.meta', 'structures-nav', ['Meta+ArrowDown']],
    ['structures.up', 'structures-nav', ['ArrowUp']],
    ['structures.down', 'structures-nav', ['ArrowDown']],
    ['structures.right', 'structures-nav', ['ArrowRight']],
    ['structures.left', 'structures-nav', ['ArrowLeft']],
    ['structures.home', 'structures-nav', ['Home']],
    ['structures.end', 'structures-nav', ['End']],
    ['structures.open', 'structures-nav', modifierChordVariants('Enter')],
    ['structures.escape', 'structures-nav', ['Escape']],
    ['structures.menu', 'structures-nav', ['Shift+F10', 'ContextMenu']],
    ['viewsTab.down', 'views-tab', ['ArrowDown']],
    ['viewsTab.up', 'views-tab', ['ArrowUp']],
    ['viewsTab.open', 'views-tab', modifierChordVariants('Enter')],
    ['search.enter', 'global-search', modifierChordVariants('Enter')],
    ['search.first', 'global-search', ['Ctrl+ArrowUp']],
    ['search.last', 'global-search', ['Ctrl+ArrowDown']],
    ['search.up', 'global-search', ['ArrowUp']],
    ['search.down', 'global-search', ['ArrowDown']],
    ['search.escape', 'global-search', ['Escape']],
    ['search.cloud.menu', 'global-search', ['Shift+F10', 'ContextMenu']],
    ['search.panel.escape', 'search-panel', ['Escape']],
  ]);

/** Записи реестра для контекстов интерфейсных модулей (порядок — показ в редакторе). */
export const UI_KEYMAP_ACTION_DEFS: readonly ActionDef[] = Object.freeze(
  UI_KEYMAP_ACTIONS.map(([id, scope, chords]) =>
    Object.freeze({
      id,
      titleKey: `action.${id}`,
      scopeTitleKey: `action.scope.${scope}`,
      scope,
      defaultChords: Object.freeze([...chords]),
    }),
  ),
);

/** Регистрирует записи клавиатуры каркаса диалога (идемпотентно). */
export function registerDialogActions(): void {
  defineActions(DIALOG_ACTION_DEFS);
}

/** Регистрирует записи клавиатуры меню (идемпотентно). */
export function registerMenuActions(): void {
  defineActions(MENU_ACTION_DEFS);
}

/** Регистрирует записи клавиатуры полосы кнопок (идемпотентно). */
export function registerStripActions(): void {
  defineActions(STRIP_ACTION_DEFS);
}

/** Регистрирует записи клавиатуры выпадашки подсказок (идемпотентно). */
export function registerSuggestActions(): void {
  defineActions(SUGGEST_ACTION_DEFS);
}

/** Регистрирует записи жестов лупы (идемпотентно). */
export function registerImageZoomActions(): void {
  defineActions(IMAGE_ZOOM_ACTION_DEFS);
}

/** Регистрирует записи жестов предпросмотра (идемпотентно). */
export function registerHoverPreviewActions(): void {
  defineActions(HOVER_PREVIEW_ACTION_DEFS);
}

/** Регистрирует записи клавиатуры документа публикации (идемпотентно). */
export function registerPublicationDocumentActions(): void {
  defineActions(PUBLICATION_DOCUMENT_ACTION_DEFS);
}

/** Регистрирует записи клавиатуры интерфейсных модулей (идемпотентно). */
export function registerUiKeymapActions(): void {
  defineActions(UI_KEYMAP_ACTION_DEFS);
}

// Записи клавиатуры интерфейсных модулей доступны с первого кадра: контексты
// виджетов объявляются при монтировании, а не после инициализации клавиатуры.
defineActions(UI_KEYMAP_ACTION_DEFS);

/**
 * Регистрирует наборы записей механизмов целиком при загрузке клиента
 * (замечание приёмки к задаче `b2425b36`): до этого `dialog.*`, `menu.*`,
 * `strip.*`, `suggest.*` и жесты попадали в реестр только при первом открытии
 * своего диалога/меню/полосы, и палитра команд показывала неполный состав.
 * Места использования продолжают звать свои `register*Actions()` при открытии —
 * повторная регистрация идемпотентна. Вызывается из `initKeyboard()` (`app.ts`).
 */
export function registerMechanismActions(): void {
  registerFieldActions();
  // Команды редактора мысли и локальный зум (задача 8572ef40): записи нужны
  // палитре и редактору сочетаний ещё до открытия редактора, а обработчики
  // объявляет контекст редактора при монтировании.
  registerEditorActions();
  registerEditorZoomActions();
  registerDialogActions();
  registerMenuActions();
  registerStripActions();
  registerSuggestActions();
  registerImageZoomActions();
  registerHoverPreviewActions();
  registerPublicationDocumentActions();
  registerUiKeymapActions();
}

/** Тестовый слой: сброс реестра между проверками. */
export const actionRegistryInternals = {
  reset(): void {
    registry.clear();
  },
};
