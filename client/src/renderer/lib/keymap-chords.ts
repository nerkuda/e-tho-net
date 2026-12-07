/**
 * Синтаксис сочетаний клавиш клиента — ЛИСТОВОЙ модуль без зависимостей от
 * диспетчера: канонизация строки сочетания, эквивалентные формы клавиши
 * (независимость от раскладки) и разбор события клавиатуры.
 *
 * **Зачем отдельный модуль (задача 968b24e4, версия 0.17.1).** Канонизация
 * нужна и диспетчеру (`lib/keymap.ts`), и реестру действий
 * (`lib/action-registry.ts`), который диспетчер по ADR `be74c7f2` будет читать
 * для привязок. Если бы канонизация жила в диспетчере, импорт «диспетчер ↔
 * реестр» образовал бы цикл, а записи умолчаний реестра на верхнем уровне
 * модуля падали бы на TDZ при инициализации. Поэтому правила разбора строки
 * сочетания вынесены в лист: диспетчер и реестр импортируют их отсюда, а
 * публичный API диспетчера (`lib/keymap.ts`) их реэкспортирует — потребители
 * (диалог настройки сочетаний, тесты) правок не требуют.
 *
 * Модификаторные варианты (прежняя часть модуля) остаются здесь же: прежние
 * локальные обработчики полей срабатывали на `event.key === '<клавиша>'`
 * независимо от модификаторов (задача fd3d84f4, блокер приёмки: после перевода
 * полей на диспетчер сочетаний модификаторные Enter перестали срабатывать).
 * Диспетчер сопоставляет НАБОР модификаторов точно (см. {@link chordCandidates}),
 * поэтому модификатор-независимое нажатие выражается набором привязок — по
 * одной на каждое подмножество модификаторов. Механизм диспетчера при этом не
 * меняется (ADR b420b08c).
 *
 * Например, `modifierChordVariants('Enter')` даёт `Enter`, `Ctrl+Enter`,
 * `Alt+Enter`, `Shift+Enter`, `Meta+Enter` и все их сочетания.
 */

/** Модификаторы, различаемые диспетчером; порядок — канонический. */
export const KEY_MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Meta'] as const;

export type KeyModifier = (typeof KEY_MODIFIERS)[number];

/**
 * Все сочетания «набор модификаторов + `key`» для подмножеств `modifiers`.
 * Первым идёт само `key` без модификаторов — оно и становится сочетанием по
 * умолчанию для команды (`effectiveChord` берёт первую привязку).
 */
export function modifierChordVariants(
  key: string,
  modifiers: readonly KeyModifier[] = KEY_MODIFIERS,
): string[] {
  const active = KEY_MODIFIERS.filter((modifier) => modifiers.includes(modifier));
  const chords: string[] = [];
  for (let mask = 0; mask < 1 << active.length; mask += 1) {
    const pressed = active.filter((_, index) => (mask & (1 << index)) !== 0);
    chords.push(pressed.length === 0 ? key : `${pressed.join('+')}+${key}`);
  }
  return chords;
}

/* ------------------------------------------------------------------ *
 * Канонизация сочетаний.
 * ------------------------------------------------------------------ */

const MODIFIER_ORDER = KEY_MODIFIERS;

const MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  // Локализованные псевдонимы (ADR 1711a783): общая таблица разбора, одна на
  // клиент, — поиск в палитре и ввод в редакторе сочетаний понимают русские
  // слова так же, как латинские.
  ктрл: 'Ctrl',
  контрол: 'Ctrl',
  cmd: 'Meta',
  command: 'Meta',
  meta: 'Meta',
  win: 'Meta',
  вин: 'Meta',
  super: 'Meta',
  alt: 'Alt',
  option: 'Alt',
  альт: 'Alt',
  shift: 'Shift',
  шифт: 'Shift',
};

const KEY_ALIASES: Readonly<Record<string, string>> = {
  ' ': 'Space',
  space: 'Space',
  spacebar: 'Space',
  пробел: 'Space',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  esc: 'Escape',
  эск: 'Escape',
  эскейп: 'Escape',
  del: 'Delete',
  return: 'Enter',
  ввод: 'Enter',
};

/** Канонизирует имя модификатора; неизвестное — как есть. */
function canonModifier(token: string): string {
  return MODIFIER_ALIASES[token.toLowerCase()] ?? token;
}

/** Канонизирует имя клавиши (регистр буквы, псевдонимы). */
function canonKey(token: string): string {
  if (token.length === 1) return token.toUpperCase();
  return KEY_ALIASES[token.toLowerCase()] ?? token;
}

/** Разобранное сочетание: набор модификаторов и клавиша. */
export interface ParsedChord {
  mods: Set<string>;
  key: string;
}

/** Разбирает строку сочетания в модификаторы и клавишу. */
function parseChord(chord: string): ParsedChord {
  const parts = chord.split('+');
  let key = parts.pop() ?? '';
  // Клавиша «+» даёт пустой последний токен (`Ctrl++`) — восстанавливаем её.
  if (key === '' && parts.length > 0) key = '+';
  const mods = new Set<string>();
  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed !== '') mods.add(canonModifier(trimmed));
  }
  if (key === '') key = '';
  else key = canonKey(key);
  return { mods, key };
}

/** Канонический префикс модификаторов в фиксированном порядке. */
function modifierPrefix(mods: Set<string>): string {
  return MODIFIER_ORDER.filter((m) => mods.has(m)).join('+');
}

/** Склеивает префикс и клавишу в каноническую строку. */
function composeChord(mods: Set<string>, key: string): string {
  const prefix = modifierPrefix(mods);
  return prefix === '' ? key : `${prefix}+${key}`;
}

/**
 * Эквивалентные токены клавиши: буква — `C` и `KeyC`, цифра — `8` и
 * `Digit8`, символы — их `code`-имя. Нужно для независимости от раскладки.
 */
function keyVariants(key: string): string[] {
  if (key === '') return [];
  const variants = new Set<string>([key]);
  if (/^[A-Z]$/.test(key)) variants.add(`Key${key}`);
  if (/^[0-9]$/.test(key)) variants.add(`Digit${key}`);
  if (key === '=') variants.add('Equal');
  if (key === '-') variants.add('Minus');
  if (key === '+') variants.add('Equal');
  return [...variants];
}

/** Все канонические формы сочетания (с учётом вариантов клавиши). */
export function chordCandidates(chord: string): string[] {
  const { mods, key } = parseChord(chord);
  if (key === '') return [];
  return keyVariants(key).map((variant) => composeChord(mods, variant));
}

/**
 * Приводит строку сочетания к канонической форме (`ctrl+b` → `Ctrl+B`,
 * `alt+up` → `Alt+ArrowUp`). `null` — клавиши нет (одни модификаторы/пустая
 * строка). Обратная к {@link chordFromEvent}: чем нормализует пользовательский
 * ввод, тем же видом оперирует диалог настройки сочетаний.
 */
export function normalizeChord(chord: string): string | null {
  const { mods, key } = parseChord(chord);
  if (key === '' || MODIFIER_ORDER.includes(key as KeyModifier)) return null;
  return composeChord(mods, key);
}

/* ------------------------------------------------------------------ *
 * Разбор события клавиатуры.
 * ------------------------------------------------------------------ */

const MODIFIER_KEYS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

/** Каноническое имя клавиши события; `null` — модификатор или неопознанная клавиша. */
function keyNameFromEvent(event: KeyboardEvent): string | null {
  const code = event.code ?? '';
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^Numpad[0-9]$/.test(code)) return code.slice(6);
  if (code === 'NumpadAdd') return 'Add';
  if (code === 'NumpadSubtract') return 'Subtract';
  if (code === 'NumpadMultiply') return 'Multiply';
  if (code === 'NumpadDivide') return 'Divide';
  if (code === 'Space') return 'Space';
  if (
    /^(?:F[0-9]{1,2}|Arrow(?:Up|Down|Left|Right)|Tab|Enter|Escape|Backspace|Delete|Insert|Home|End|PageUp|PageDown)$/.test(
      code,
    )
  ) {
    return code;
  }

  const key = event.key;
  if (key === undefined || key === '' || MODIFIER_KEYS.has(key)) return null;
  if (key === ' ') return 'Space';
  return canonKey(key);
}

/** Токены клавиши из `event.code` (физическая клавиша). */
function codeVariants(code: string): string[] {
  if (code === '') return [];
  if (/^Key[A-Z]$/.test(code)) return [code, code.slice(3)];
  if (/^Digit[0-9]$/.test(code)) return [code, code.slice(5)];
  if (/^Numpad[0-9]$/.test(code)) return [code, code.slice(6)];
  if (code === 'NumpadAdd') return [code, 'Add'];
  if (code === 'NumpadSubtract') return [code, 'Subtract'];
  if (code === 'NumpadMultiply') return [code, 'Multiply'];
  if (code === 'NumpadDivide') return [code, 'Divide'];
  if (code === 'Equal') return [code, '='];
  if (code === 'Minus') return [code, '-'];
  if (code === 'Space') return [code, 'Space'];
  return [code];
}

/**
 * Каноническое сочетание из события клавиатуры (для перехвата в диалоге
 * настройки). `null` — событие модификатора (Ctrl/Shift/Alt/Meta) либо клавиши
 * без имени: такое сочетание неполно и захвату не подлежит.
 *
 * Клавиша берётся прежде всего по `event.code` (физическая клавиша): сочетание
 * настраивается независимо от раскладки — на русской раскладке `Ctrl+B` даёт
 * `event.key === 'и'`, но `event.code === 'KeyB'`, и в настройку попадает `Ctrl+B`
 * (то же основание, что у диспетчера, ср. ошибка 98302e81).
 */
export function chordFromEvent(event: KeyboardEvent): string | null {
  const mods = new Set<string>();
  if (event.ctrlKey) mods.add('Ctrl');
  if (event.altKey) mods.add('Alt');
  if (event.shiftKey) mods.add('Shift');
  if (event.metaKey) mods.add('Meta');

  const key = keyNameFromEvent(event);
  if (key === null) return null;
  return composeChord(mods, key);
}

/** Все канонические формы, которые может дать событие клавиатуры. */
export function eventChordCandidates(event: KeyboardEvent): string[] {
  const mods = new Set<string>();
  if (event.ctrlKey) mods.add('Ctrl');
  if (event.altKey) mods.add('Alt');
  if (event.shiftKey) mods.add('Shift');
  if (event.metaKey) mods.add('Meta');

  const keys = new Set<string>();
  if (event.key !== undefined && !MODIFIER_KEYS.has(event.key)) {
    for (const token of keyVariants(canonKey(event.key))) keys.add(token);
  }
  if (event.code !== undefined && event.code !== '') {
    for (const token of codeVariants(event.code)) keys.add(token);
  }
  return [...keys].map((key) => composeChord(mods, key));
}

/** Внутренние помощники для диспетчера (разбор и токены события). */
export const chordInternals = {
  parseChord,
  composeChord,
  keyVariants,
  codeVariants,
};
