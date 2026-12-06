/**
 * «Человеческий» вид сочетания клавиш — единственная точка отображения
 * (требования f681fb4f «Формат отображения сочетания: порядок модификаторов,
 * раскладка и подписи клавиш» и 6f4c3220 «Человекочитаемый вид сочетания —
 * одна общая функция отображения клиента»;
 * ADR «Отображение сочетаний — отдельный модуль lib/chord-label.ts; разбор
 * остаётся в lib/keymap.ts», задача ddaec9b0).
 *
 * **Что здесь.** `formatChord(chord, platform)` — порядок модификаторов `Ctrl` →
 * `Alt` → `Shift` → `Meta`, разделитель `+`, клавиша последней. Именованные
 * клавиши и названия модификаторов берутся из словаря (`keymap.key.*`,
 * `keymap.mod.*` в `ru`/`en`/`zh`, задача eb15ec4d); подпись печатной клавиши —
 * из раскладки пользователя (`navigator.keyboard.getLayoutMap()` по `event.code`),
 * читаемой лениво и ОДИН раз за сессию. Раскладки нет (или кода в ней нет) —
 * подпись по каноническому en-имени: без ошибки и без пустой строки. Знаки и
 * numpad показываются человекочитаемо (`Ctrl++`, `Ctrl+−`, `Ctrl+Num +`), а на
 * macOS модификатор `Meta` — как `Cmd` (решение заказчика 2026-11-28/30).
 *
 * **Чего здесь нет.** Разбора пользовательского ввода: строка приводится
 * `normalizeChord` из `lib/keymap.ts`, собственной таблицы псевдонимов модуль не
 * держит (ADR 1711a783). Раскладка влияет только на ПОДПИСЬ: сопоставление
 * нажатия идёт по `event.code` (требование cc83a31f), поэтому показанная на
 * AZERTY `Ctrl+Z` срабатывает той же физической клавишей, что `Ctrl+W` на
 * QWERTY.
 *
 * **Жесты.** Привязка-жест (одна модификаторная клавиша, keyup-пара) назначаемым
 * сочетанием не является (требование 79c56a46) — `formatChord` возвращает для
 * неё пустую строку: `normalizeChord` такого ввода не даёт.
 *
 * **Чистота.** Модуль без DOM; единственный побочный эффект — однократный
 * запрос раскладки при первом форматировании. В окружении без `navigator`
 * (генератор документации, юнит-тесты) он не выполняется вовсе.
 */

import { etn } from './etn.js';
import { t, type MessageKey } from './i18n.js';
import { normalizeChord } from './keymap.js';
import { KEY_MODIFIERS, chordInternals } from './keymap-chords.js';

/** Словарный ключ подписи модификатора. */
const MODIFIER_KEYS: Readonly<Record<string, MessageKey>> = {
  Ctrl: 'keymap.mod.ctrl',
  Alt: 'keymap.mod.alt',
  Shift: 'keymap.mod.shift',
  Meta: 'keymap.mod.meta',
};

/**
 * Словарные ключи именованных клавиш (`keymap.key.*`). Канонические имена —
 * те же, что отдаёт разбор (`normalizeChord`): `Escape`, `ArrowUp`, `PageUp`…
 */
const NAMED_KEY_KEYS: Record<string, MessageKey> = {
  Enter: 'keymap.key.enter',
  Escape: 'keymap.key.escape',
  Tab: 'keymap.key.tab',
  Space: 'keymap.key.space',
  Backspace: 'keymap.key.backspace',
  Delete: 'keymap.key.delete',
  Insert: 'keymap.key.insert',
  Home: 'keymap.key.home',
  End: 'keymap.key.end',
  PageUp: 'keymap.key.pageUp',
  PageDown: 'keymap.key.pageDown',
  ArrowUp: 'keymap.key.arrowUp',
  ArrowDown: 'keymap.key.arrowDown',
  ArrowLeft: 'keymap.key.arrowLeft',
  ArrowRight: 'keymap.key.arrowRight',
};
for (let index = 1; index <= 12; index += 1) {
  NAMED_KEY_KEYS[`F${index}`] = `keymap.key.f${index}` as MessageKey;
}

/** Печатная клавиша → коды, под которыми её знает `KeyboardLayoutMap`. */
const PRINTABLE_CODES: Readonly<Record<string, readonly string[]>> = {
  '=': ['Equal'],
  '-': ['Minus'],
  ',': ['Comma'],
  '.': ['Period'],
  '/': ['Slash'],
  ';': ['Semicolon'],
  "'": ['Quote'],
  '[': ['BracketLeft'],
  ']': ['BracketRight'],
  '\\': ['Backslash'],
  '`': ['Backquote'],
  Add: ['NumpadAdd'],
  Subtract: ['NumpadSubtract'],
  Multiply: ['NumpadMultiply'],
  Divide: ['NumpadDivide'],
};

/** Раскладка, прочитанная в этой сессии; `null` — ещё нет либо недоступна. */
let layoutMap: ReadonlyMap<string, string> | null = null;
/** Запрос раскладки уже сделан (повторно не обращаемся ни при ответе, ни при отказе). */
let layoutRequested = false;
/** Подписчики готовности раскладки: первый показ мог уйти на fallback. */
const layoutListeners = new Set<() => void>();

/** Сообщить потребителям, что подписи клавиш уточнились по раскладке. */
function notifyLayoutReady(): void {
  for (const listener of layoutListeners) listener();
}

/**
 * Запросить раскладку один раз за сессию. Отсутствие Keyboard API и отказ
 * промиса — не ошибка, а режим fallback: подписи остаются каноническими.
 */
function requestLayoutOnce(): void {
  if (layoutRequested) return;
  layoutRequested = true;
  const keyboard = (
    globalThis as unknown as {
      navigator?: { keyboard?: { getLayoutMap?: () => Promise<ReadonlyMap<string, string>> } };
    }
  ).navigator?.keyboard;
  if (keyboard === undefined || typeof keyboard.getLayoutMap !== 'function') return;
  try {
    void keyboard
      .getLayoutMap()
      .then((map) => {
        layoutMap = map;
        notifyLayoutReady();
      })
      .catch(() => {
        // Отказ/неполнота — штатный fallback, повторно не запрашиваем.
      });
  } catch {
    // Синхронное исключение платформы — тот же fallback.
  }
}

/** Коды физической клавиши для поиска подписи в раскладке. */
function codeCandidates(key: string): readonly string[] {
  if (/^[A-Z]$/.test(key)) return [`Key${key}`];
  if (/^[0-9]$/.test(key)) return [`Digit${key}`];
  return PRINTABLE_CODES[key] ?? [];
}

/** Словарная подпись; ключа нет в словаре — `null` (вызывающий даёт fallback). */
function dictionaryLabel(i18nKey: MessageKey): string | null {
  const text = t(i18nKey);
  return text === i18nKey || text === '' ? null : text;
}

/** Человекочитаемая подпись знаков и numpad: как на клавише, а не служебным именем. */
const FIXED_KEY_LABELS: Readonly<Record<string, string>> = Object.freeze({
  '=': '+',
  '-': '−',
  Add: 'Num +',
  Subtract: 'Num −',
});

/** Подпись одной клавиши: словарь → раскладка → каноническое en-имя. */
function keyLabel(key: string): string {
  const fixed = FIXED_KEY_LABELS[key];
  if (fixed !== undefined) return fixed;
  const named = NAMED_KEY_KEYS[key];
  if (named !== undefined) {
    const text = dictionaryLabel(named);
    if (text !== null) return text;
  }
  if (layoutMap !== null) {
    for (const code of codeCandidates(key)) {
      const value = layoutMap.get(code);
      if (value === undefined || value === '') continue;
      // Раскладка отдаёт строчную букву (`z` на AZERTY) — на клавише она
      // подписана заглавной, как и каноническое en-имя (`W`).
      return value.length === 1 ? value.toUpperCase() : value;
    }
  }
  return key;
}

/** Подпись модификатора: словарь, при отсутствии ключа — каноническое имя. */
function modifierLabel(modifier: string): string {
  const i18nKey = MODIFIER_KEYS[modifier];
  if (i18nKey === undefined) return modifier;
  return dictionaryLabel(i18nKey) ?? modifier;
}

/**
 * Готовая для показа строка сочетания: `Ctrl+Shift+O`, `Alt+Пробел`,
 * `Ctrl+Z` на AZERTY. `platform` — ОС клиента (`darwin`/`win32`/`linux`): на
 * macOS `Meta` показывается как `Cmd`, вторая платформенная форма в строку не
 * попадает (её отбор — `platformChords` редактора). Пустая строка — жестовое/
 * пустое сочетание: показывать нечего (требование 79c56a46).
 */
export function formatChord(chord: string, platform = ''): string {
  const canonical = normalizeChord(chord);
  if (canonical === null) return '';
  requestLayoutOnce();
  const { mods, key } = chordInternals.parseChord(canonical);
  const prefix = KEY_MODIFIERS.filter((modifier) => mods.has(modifier))
    .map((modifier) =>
      platform === 'darwin' && modifier === 'Meta' ? 'Cmd' : modifierLabel(modifier),
    )
    .join('+');
  const label = keyLabel(key);
  return prefix === '' ? label : `${prefix}+${label}`;
}

/** Подписка на уточнение раскладки: перерисовать показанные сочетания. */
export function onChordLabelLayoutReady(listener: () => void): () => void {
  layoutListeners.add(listener);
  return () => {
    layoutListeners.delete(listener);
  };
}

/* ------------------------------------------------------------------ *
 * Платформа клиента и наборы сочетаний
 * ------------------------------------------------------------------ */

/** Платформа клиента — `process.platform` из main (`'darwin'`, `'win32'`, …). */
export type ClientPlatform = string;

/**
 * Последняя известная платформа клиента: общий кэш палитры команд, редактора
 * сочетаний и пунктов меню (ошибка 2029119a). Своего API платформы у renderer
 * нет — источник один, `etn.system.appInfo()` (ошибка b0a80a89, решение
 * 2026-11-28). До ответа считается «не-macOS» (Ctrl); потребители,
 * показывающие сочетания, перерисовываются по готовности промиса.
 */
let platformValue: ClientPlatform | null = null;
/** Запрос платформы в полёте; `null` — ещё не спрашивали или ответил отказом. */
let platformPending: Promise<ClientPlatform> | null = null;

/** Известная платформа без запроса (пустая строка — ответа ещё нет). */
export function clientPlatform(): ClientPlatform {
  return platformValue ?? '';
}

/**
 * Спросить платформу у main ОДИН раз и запомнить. Отказ (мост не поднят,
 * тестовая среда без preload) не кэшируется: следующий вызов попробует снова и
 * до ответа вернёт известное значение.
 */
export function loadClientPlatform(): Promise<ClientPlatform> {
  if (platformPending !== null) return platformPending;
  let pending: Promise<{ platform?: string }>;
  try {
    pending = etn.system.appInfo();
  } catch {
    platformPending = null;
    return Promise.resolve(platformValue ?? '');
  }
  platformPending = pending
    .then((info) => {
      platformValue = info.platform ?? '';
      return platformValue;
    })
    .catch(() => {
      platformPending = null;
      return platformValue ?? '';
    });
  return platformPending;
}

/** Пара «модификаторы (Ctrl/Meta сведены в MOD) + клавиша» для сравнения форм. */
function neutralParts(chord: string): { mods: readonly string[]; key: string } {
  const { mods, key } = chordInternals.parseChord(chord);
  return {
    mods: [...mods]
      .map((modifier) => (modifier === 'Ctrl' || modifier === 'Meta' ? 'MOD' : modifier))
      .sort(),
    key,
  };
}

/** Одна ли это комбинация с точностью до платформенного модификатора. */
function sameNeutralChord(a: string, b: string): boolean {
  const left = neutralParts(a);
  const right = neutralParts(b);
  return (
    left.key === right.key &&
    left.mods.length === right.mods.length &&
    left.mods.every((modifier, index) => modifier === right.mods[index])
  );
}

/**
 * Парная форма другого модификатора: на Windows/Linux двойник `Ctrl` для
 * `Meta`-сочетания (и наоборот на macOS). Такие записи описывают ОДНО нажатие
 * на разных ОС — в подписи остаётся платформенная, вторая не дублируется.
 */
function hasOtherPlatformTwin(
  chord: string,
  chords: readonly string[],
  platform: ClientPlatform,
): boolean {
  const platformModifier = platform === 'darwin' ? 'Meta' : 'Ctrl';
  const foreignModifier = platform === 'darwin' ? 'Ctrl' : 'Meta';
  const { mods } = chordInternals.parseChord(chord);
  if (!mods.has(foreignModifier) || mods.has(platformModifier)) return false;
  return chords.some(
    (other) =>
      other !== chord &&
      sameNeutralChord(other, chord) &&
      chordInternals.parseChord(other).mods.has(platformModifier),
  );
}

/**
 * Канонические сочетания без парных форм другой ОС (порядок сохранён).
 * `baseline` — полный набор действия: если переопределение заменило основную,
 * парная форма всё равно опознаётся по умолчанию (иначе `Meta+=` без `Ctrl+=`
 * в действующем наборе выглядел бы отдельной комбинацией).
 */
export function platformChords(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[] = chords,
): readonly string[] {
  return chords.filter((chord) => !hasOtherPlatformTwin(chord, baseline, platform));
}

/**
 * Подписи действующего набора: первая — основная, дальше «также». Парные формы
 * другой ОС (сверяются с полным набором умолчаний `baseline`) и повторы одной
 * подписи убираются. Вид каждой подписи — {@link formatChord}.
 */
export function displayChords(
  chords: readonly string[],
  platform: ClientPlatform,
  baseline: readonly string[] = chords,
): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const chord of platformChords(chords, platform, baseline)) {
    const label = formatChord(chord, platform);
    if (seen.has(label)) continue;
    seen.add(label);
    out.push(label);
  }
  return out;
}

/**
 * Внутренние входы для тестов: подменить раскладку (или снять её), пометить
 * чтение выполненным и прочитать подпись без запроса к платформе.
 */
export const chordLabelInternals = {
  setLayoutMap(map: ReadonlyMap<string, string> | null): void {
    layoutMap = map;
    layoutRequested = true;
    notifyLayoutReady();
  },
  resetLayout(): void {
    layoutMap = null;
    layoutRequested = false;
  },
  /** Число действующих подписок: тесты проверяют отписку диалогов. */
  layoutListenerCount(): number {
    return layoutListeners.size;
  },
  /** Подменить платформу без запроса к main (тесты подписей win32/darwin). */
  setPlatform(platform: ClientPlatform | null): void {
    platformValue = platform;
    platformPending = null;
  },
};
