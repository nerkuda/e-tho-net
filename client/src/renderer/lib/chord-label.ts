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
};
