/**
 * Разбор и валидация JSON-сценария для `client/scripts/ui-probe.mjs`
 * (задача 5c5b30e2, стенд UI-проверок).
 *
 * Модуль намеренно не тянет Electron, сеть и CDP: это чистая функция
 * «JSON → нормализованные шаги», чтобы её можно было проверить
 * юнит-тестами без запущенного клиента (`tests/ui-probe-scenario.test.ts`).
 * Раннер (`ui-probe.mjs`) исполняет уже проверенный набор шагов.
 *
 * Формат сценария:
 * {
 *   "name": "diary-smoke",            // необязательно
 *   "timeout": 8000,                  // необязательно, мс на шаг по умолчанию
 *   "serverLog": {                    // необязательно, проверяет СТЕНД
 *     "absent": ["<regex>"],          //   (`ui-probe-stand.mjs`): шаблон не
 *     "present": ["<regex>"],         //   должен / обязан встретиться в логе
 *     "atMost": [{ pattern, max }],   //   сервера за прогон; atMost — верхняя
 *     "atOnly": [{ pattern, step, count }] // граница, atOnly — ровно count
 *   },                                //   совпадений в окне времени шага step
 *   "stand": {                        // необязательно, применяет СТЕНД до
 *     "muteWsEvent": "<подстрока>"    //   запуска клиента; явный флаг CLI
 *   },                                //   перекрывает объявление
 *   "steps": [ <шаг>, … ]             // непустой массив
 * }
 *
 * Шаг — объект ровно с одним действием (плюс необязательные `name`/`timeout`):
 *   { "key": "ArrowDown", "modifiers": ["shift"] }   — нажатие клавиши
 *   { "key": "F6" }                                   — спецклавиши (стрелки,
 *     Enter, Escape, Tab, F1–F12…) задаются строкой
 *   { "key": { "key": "a", "code": "KeyA" } }         — явный код/скан-код
 *   { "click": "#sel" } | { "click": { "selector": "#sel", "at": [4, 4] } }
 *     | { "click": [640, 400] } | { "click": { "x": 10, "y": 20 } }
 *     | { "click": { "selector": "#sel", "count": 2 } } — `count` задаёт число
 *       последовательных нажатий (2 — настоящий двойной клик, `click.detail=2`);
 *       `allowMismatch: true` (только с `selector`) разрешает нажать в точку,
 *       которая не попадает в элемент-якорь. По умолчанию промах после
 *       перемеров ВАЛИТ шаг, и нажатие не выполняется (ошибка af96d388).
 *   { "hover": "#sel" } | { "hover": { "selector": "#sel", "at": [4, 4] } }
 *     | { "hover": [640, 400] } | { "hover": { "x": 10, "y": 20 } }
 *     — навести курсор на точку/элемент БЕЗ клика: синтезирует `mouseMoved`,
 *     включает CSS `:hover` (проверка hover-видимости действий; форма точки —
 *     как у `click`, полей `count`/`allowMismatch` НЕТ). Точка наведения
 *     сверяется с целью `elementFromPoint`; промах валит шаг, и событие не
 *     отправляется (ошибка af96d388): наведение обязано попадать в свой
 *     элемент, «наведение по пустой точке» стенду не нужно.
 *   { "drag": { "from": "#handle", "to": { "selector": "#row", "at": [10, 2] },
 *               "expect": "#row", "steps": 8, "duration": 120,
 *               "modifiers": ["shift"], "targetTimeout": 2000 } }
 *     — составной жест: pointerdown в `from`, `steps` промежуточных
 *     `mouseMoved`, ожидание попадания `document.elementFromPoint` в `expect`
 *     и pointerup в `to`. `expect` обязателен: промах координат ПРОВАЛИВАЕТ
 *     шаг, а не даёт молчаливое «ok» (грабли 7c521541). Источник `from` тоже
 *     сверяется с целью ДО первого события: промах валит шаг, нажатия и
 *     перемещений нет (ошибка af96d388). `modifiers` — Shift для
 *     копирования; `duration` — мс на серию перемещений.
 *   { "text": "строка" }                              — ввод текста
 *   { "waitFor": "expr" } | { "waitFor": { "expression": "…", "frames": 2 } }
 *     | { "waitFor": { "frames": 2 } } | { "waitFor": 2 }
 *   { "probe": "expr" } | { "probe": { "name": "rows", "expression": "…" } }
 *     К шагу пробы добавляется `"expect": <значение>`: раннер сверит факт с
 *     ожиданием и покажет пару «факт/ожидание» в отчёте. Вместо литерала
 *     допустим `"expectFrom": "<имя шага>"` — ожиданием станет значение,
 *     прочитанное ранее выполненным шагом `probe`/`api` с этим именем (снимок
 *     «до» ↔ проверка «после»: например, паритет заголовков до и после правки).
 *     ВАЖНО: `expect`/`expectFrom` — СОСЕДИ действия, т.е. поля объекта ШАГА,
 *     а не поля внутри `probe`/`api`: `{ "probe": "…", "expect": true }` верно,
 *     `{ "probe": { "expression": "…", "expect": true } }` — ошибка валидации
 *     (неизвестное поле `probe.expect`).
 *   { "shot": "01.png" } | { "shot": { "file": "01.png", "clip": "#sel" } }
 *     clip: селектор | [x, y, w, h] | { x, y, width, height }
 *   { "assert": { "region": "#sel" | [x,y,w,h] | {x,y,width,height},
 *                 "checks": [ <проверка>, … ], "evidence": false } }
 *     — программный растровый ассерт: кроп региона, проверки по пикселям,
 *     результат ТЕКСТОМ (PNG до модели не доходит; `evidence: true` сохранит
 *     PNG — только как доказательство ошибки). Проверки:
 *       { "kind": "notBlank", "minRatio": 0.02, "tolerance": 16 }
 *       { "kind": "colorAt", "at": [dx, dy], "color": "#rrggbb", "tolerance": 8 }
 *       { "kind": "hasColor", "color": "#rrggbb", "tolerance": 8, "minPixels": 1 }
 *       { "kind": "distinct", "minColors": 2 }
 *   { "api": { "name": "…", "method": "GET", "path": "/networks/…",
 *              "expression": "data.body_md", "expect": "…" } }
 *     — HTTP-запрос к серверу стенда ИЗ РАННЕРА (не из рендерера): так
 *     проверяется эффект на сервере/в БД (грабли aa5cf162 — CDP не видит
 *     трафик main-процесса). `expression` вычисляется от распарсенного тела
 *     (обёртка `data` разворачивается); `expect` — необязательное ожидание,
 *     `expectFrom` — ожидание из значения ранее выполненного шага (см. `probe`).
 *   { "eval": "expr" } | { "eval": { "name": "focus", "expression": "…" } }
 *     — побочное действие без записи значения в отчёт (фокус, скролл, ввод).
 *   { "fileLog": { "file": "<путь-к-JSONL>", "expect": [ <запись>, … ] } }
 *     — прочитать JSON-lines журнал стенда (например, `{{dialogLog}}` стаба
 *     main или `{{shellLog}}`) и сверить записи ПО ПОРЯДКУ: число записей
 *     равно длине `expect`, у каждой записи проверяются указанные поля.
 *     Поле `filterNames: ["Images"]` сверяет имена фильтров диалога
 *     (`filters[].name`), `filters: [...]` — полный массив фильтров; прочие
 *     поля (`kind`, `title`, `target`, `result`, …) сверяются глубоким
 *     равенством. Файл должен существовать (журнал создаёт стаб); битый JSON
 *     строки — ошибка шага с номером строки.
 *
 * В строковых полях поддерживаются подстановки `{{имя}}` — значения задаются
 * раннеру через `--var имя=значение` (стенд подставляет id засеянных сущностей).
 *
 * Язык интерфейса в сценарии не зашивается. Подписи, которые сценарий ищет или
 * ожидает (пункты меню, заголовки групп, подсказки, тосты), описываются
 * словарём ожиданий `texts`: `"texts": { "<ключ>": { "ru": "…", "en": "…" } }`,
 * а в шагах ставится подстановка `{{text:<ключ>}}`. Значение выбирает раннер по
 * ФАКТИЧЕСКОМУ языку интерфейса (`document.documentElement.lang`) в момент
 * выполнения шага: точное совпадение тега, иначе его базовая часть
 * (`en-US` → `en`). Языка нет в словаре — ошибка шага, а не тихий пропуск.
 */

/** Мс на шаг, если ни шаг, ни сценарий не задали свой предел. */
export const DEFAULT_STEP_TIMEOUT = 8000;

/**
 * Клавиши, у которых код и виртуальный скан-код не выводятся из имени.
 * F1–F12 — полный ряд функциональных клавиш: `key` = `code` = `Fn`,
 * виртуальный keyCode 112…123 (задача 9243e6d4). Сценарии задают их строкой;
 * объектная форма `{key, code, keyCode}` остаётся для клавиш вне карты.
 */
const SPECIAL_KEYS = {
  F1: { code: 'F1', keyCode: 112 },
  F2: { code: 'F2', keyCode: 113 },
  F3: { code: 'F3', keyCode: 114 },
  F4: { code: 'F4', keyCode: 115 },
  F5: { code: 'F5', keyCode: 116 },
  F6: { code: 'F6', keyCode: 117 },
  F7: { code: 'F7', keyCode: 118 },
  F8: { code: 'F8', keyCode: 119 },
  F9: { code: 'F9', keyCode: 120 },
  F10: { code: 'F10', keyCode: 121 },
  F11: { code: 'F11', keyCode: 122 },
  F12: { code: 'F12', keyCode: 123 },
  ArrowUp: { code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { code: 'ArrowRight', keyCode: 39 },
  Enter: { code: 'Enter', keyCode: 13 },
  NumpadEnter: { code: 'NumpadEnter', keyCode: 13 },
  Escape: { code: 'Escape', keyCode: 27 },
  Esc: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Tab: { code: 'Tab', keyCode: 9 },
  Backspace: { code: 'Backspace', keyCode: 8 },
  Delete: { code: 'Delete', keyCode: 46 },
  Home: { code: 'Home', keyCode: 36 },
  End: { code: 'End', keyCode: 35 },
  PageUp: { code: 'PageUp', keyCode: 33 },
  PageDown: { code: 'PageDown', keyCode: 34 },
  Space: { key: ' ', code: 'Space', keyCode: 32 },
  ' ': { key: ' ', code: 'Space', keyCode: 32 },
};

/** Имена действий шага: ровно одно на шаг. */
export const STEP_ACTION_KEYS = [
  'key',
  'click',
  'hover',
  'drag',
  'text',
  'waitFor',
  'probe',
  'shot',
  'assert',
  'api',
  'eval',
  'fileLog',
];

/** Виды растровых проверок региона (шаг `assert`). */
export const REGION_CHECK_KINDS = ['notBlank', 'colorAt', 'hasColor', 'distinct'];

/** Метаключи шага, допустимые вместе с любым действием. */
const STEP_META_KEYS = ['name', 'timeout', 'expect', 'expectFrom'];

/** Дополнительные поля шага, допустимые только у конкретного действия. */
const STEP_EXTRA_KEYS = { key: ['modifiers', 'code', 'keyCode'] };

/** Имена модификаторов → битовая маска CDP (alt|ctrl|meta|shift). */
const MODIFIER_BITS = { alt: 1, ctrl: 2, control: 2, meta: 4, cmd: 4, shift: 8 };

/** Ошибка разбора/валидации сценария — отдельный тип, чтобы раннер её узнавал. */
export class ScenarioError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScenarioError';
  }
}

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message) {
  throw new ScenarioError(message);
}

function asString(value, where) {
  if (typeof value !== 'string' || value === '') fail(`${where}: ожидается непустая строка`);
  return value;
}

function asPositiveInt(value, where) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) {
    fail(`${where}: ожидается целое число больше нуля`);
  }
  return value;
}

/** Физический код клавиши для одиночного символа (KeyA / Digit1 / сам символ). */
function physicalCode(ch) {
  if (/[a-zA-Z]/.test(ch)) return `Key${ch.toUpperCase()}`;
  if (/[0-9]/.test(ch)) return `Digit${ch}`;
  return ch;
}

/** Имя действия шага; бросает, если действий ноль или больше одного. */
export function stepKind(step) {
  if (!isPlainObject(step)) fail('шаг должен быть объектом');
  const found = STEP_ACTION_KEYS.filter((key) => step[key] !== undefined);
  if (found.length === 0) {
    fail(`не задано действие — ожидается одно из: ${STEP_ACTION_KEYS.join(', ')}`);
  }
  if (found.length > 1) {
    fail(`задано несколько действий (${found.join(', ')}) — допустимо ровно одно`);
  }
  return found[0];
}

/** Нормализовать модификаторы: массив имён или готовую битовую маску 0..15. */
export function normalizeModifiers(mods) {
  if (mods === undefined || mods === null) return 0;
  if (typeof mods === 'number') {
    if (!Number.isInteger(mods) || mods < 0 || mods > 15) {
      fail('modifiers: число должно быть целым в диапазоне 0..15');
    }
    return mods;
  }
  if (!Array.isArray(mods)) fail('modifiers: ожидается массив имён или число');
  let bits = 0;
  for (const name of mods) {
    if (typeof name !== 'string') fail('modifiers: имена должны быть строками');
    const lower = name.toLowerCase();
    // Только собственные ключи маски: `constructor`/`__proto__` из прототипа —
    // не модификаторы (задача b4bfb0b0, тот же класс, что SPECIAL_KEYS).
    if (!Object.hasOwn(MODIFIER_BITS, lower)) fail(`modifiers: неизвестный модификатор «${name}»`);
    bits |= MODIFIER_BITS[lower];
  }
  return bits;
}

/**
 * Привести описание клавиши к `{ key, code, keyCode, modifiers }`.
 * Строка — имя клавиши или одиночный символ; объект позволяет задать
 * `code`/`keyCode` явно (нужно для клавиш вне карты {@link SPECIAL_KEYS}).
 */
export function resolveKey(spec) {
  if (typeof spec === 'string') {
    if (spec === '') fail('key: пустое имя клавиши');
    // Только собственные ключи карты: `toString`/`constructor` из прототипа —
    // не клавиши и не должны давать «клавишу без кода» (задача b4bfb0b0).
    const special = Object.hasOwn(SPECIAL_KEYS, spec) ? SPECIAL_KEYS[spec] : undefined;
    if (special !== undefined) {
      return {
        key: special.key ?? spec,
        code: special.code,
        keyCode: special.keyCode,
        modifiers: 0,
      };
    }
    if (spec.length === 1) {
      return {
        key: spec,
        code: physicalCode(spec),
        keyCode: spec.toUpperCase().charCodeAt(0),
        modifiers: 0,
      };
    }
    fail(`key: неизвестная клавиша «${spec}» (для редких клавиш задайте {key, code, keyCode})`);
  }
  if (!isPlainObject(spec)) fail('key: ожидается строка или объект');
  for (const extra of Object.keys(spec)) {
    if (!['key', 'code', 'keyCode', 'modifiers'].includes(extra)) {
      fail(`key: неизвестное поле «${extra}»`);
    }
  }
  const key = asString(spec.key, 'key.key');
  const modifiers = normalizeModifiers(spec.modifiers);
  const hasSpecial = Object.hasOwn(SPECIAL_KEYS, key);
  const special = hasSpecial ? SPECIAL_KEYS[key] : undefined;
  // Клавиша вне карты допустима только с полной явной записью: без code и
  // keyCode CDP получил бы событие без кода, а шаг повёл бы себя непредсказуемо.
  if (!hasSpecial && key.length > 1 && (spec.code === undefined || spec.keyCode === undefined)) {
    fail(`key: неизвестная клавиша «${key}» (для редких клавиш задайте {key, code, keyCode})`);
  }
  const code =
    spec.code !== undefined
      ? asString(spec.code, 'key.code')
      : special !== undefined
        ? special.code
        : key.length === 1
          ? physicalCode(key)
          : key;
  let keyCode;
  if (spec.keyCode !== undefined) {
    if (!Number.isInteger(spec.keyCode) || spec.keyCode < 0) {
      fail('key.keyCode: ожидается целое неотрицательное число');
    }
    keyCode = spec.keyCode;
  } else if (special !== undefined) {
    keyCode = special.keyCode;
  } else {
    keyCode = key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
  }
  return { key, code, keyCode, modifiers };
}

function normalizeClick(value, where, field = 'click', withCount = true) {
  // `count` — только у клика (у наведения его нет): число последовательных
  // нажатий, 2 — настоящий двойной клик (браузер отдаёт `click` с `detail = 2`).
  // `allowMismatch` — тоже только у клика: явное разрешение нажать в точку,
  // которая не попадает в элемент-якорь (особая точка холста, смещение за
  // границы). По умолчанию промах валит шаг (ошибка af96d388).
  // У `hover` и точек `drag` флага НЕТ (withCount = false): наведение и захват
  // обязаны попадать в свой элемент — «наведение по пустой точке» не нужно
  // (холст наводится на сам элемент холста), а у `drag.from` промах означает
  // захват чужого элемента. Промах там всегда валит шаг без события.
  const countField = withCount ? { count: 1, allowMismatch: false } : {};
  if (typeof value === 'string') {
    return { selector: asString(value, `${where}.${field}`), at: null, x: null, y: null, ...countField };
  }
  if (Array.isArray(value)) {
    if (value.length !== 2) fail(`${where}.${field}: координаты задаются парой [x, y]`);
    return { selector: null, at: null, x: asNumber(value[0], `${where}.${field}[0]`), y: asNumber(value[1], `${where}.${field}[1]`), ...countField };
  }
  if (!isPlainObject(value)) fail(`${where}.${field}: ожидается селектор, [x,y] или объект`);
  const allowed = withCount
    ? ['selector', 'x', 'y', 'at', 'count', 'allowMismatch']
    : ['selector', 'x', 'y', 'at'];
  for (const extra of Object.keys(value)) {
    if (!allowed.includes(extra)) fail(`${where}.${field}: неизвестное поле «${extra}»`);
  }
  if (withCount && value.count !== undefined) {
    countField.count = asPositiveInt(value.count, `${where}.${field}.count`);
  }
  if (withCount && value.allowMismatch !== undefined) {
    // Флаг имеет смысл только вместе с селектором: без него попадание не
    // проверяется и разрешать нечего.
    if (value.selector === undefined) {
      fail(`${where}.${field}.allowMismatch: допустим только вместе с «selector»`);
    }
    if (typeof value.allowMismatch !== 'boolean') {
      fail(`${where}.${field}.allowMismatch: ожидается булево`);
    }
    countField.allowMismatch = value.allowMismatch;
  }
  const hasSelector = value.selector !== undefined;
  const hasCoords = value.x !== undefined || value.y !== undefined;
  if (hasSelector && hasCoords) fail(`${where}.${field}: селектор и координаты взаимоисключающи`);
  if (hasSelector) {
    let at = null;
    if (value.at !== undefined) {
      if (!Array.isArray(value.at) || value.at.length !== 2) {
        fail(`${where}.${field}.at: ожидается пара [dx, dy] — смещение внутри элемента`);
      }
      at = [asNumber(value.at[0], `${where}.${field}.at[0]`), asNumber(value.at[1], `${where}.${field}.at[1]`)];
    }
    return { selector: asString(value.selector, `${where}.${field}.selector`), at, x: null, y: null, ...countField };
  }
  if (!hasCoords) fail(`${where}.${field}: нужен «selector» либо «x» и «y»`);
  return {
    selector: null,
    at: null,
    x: asNumber(value.x, `${where}.${field}.x`),
    y: asNumber(value.y, `${where}.${field}.y`),
    ...countField,
  };
}

function asNumber(value, where) {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${where}: ожидается число`);
  return value;
}

/**
 * Нормализовать действие `drag` — составной жест перетаскивания:
 * pointerdown в `from`, `steps` промежуточных `mouseMoved`, pointerup в `to`.
 *
 * `expect` (обязателен) — селектор, которому ОБЯЗАН соответствовать
 * `document.elementFromPoint` в точке отпускания (сам элемент или его предок
 * через `closest`). Промах координат — провал шага, а не молчаливое «ok»
 * (грабли 7c521541).
 *
 * `modifiers` — массив имён или битовая маска (Shift — копирование),
 * `duration` — длительность серии перемещений, мс, `targetTimeout` — сколько
 * ждать попадания в цель до отпускания (ожидание по условию, грабли 03e33360).
 */
function normalizeDrag(value, where) {
  if (!isPlainObject(value)) fail(`${where}.drag: ожидается объект`);
  for (const extra of Object.keys(value)) {
    if (
      !['from', 'to', 'expect', 'steps', 'duration', 'modifiers', 'targetTimeout'].includes(extra)
    ) {
      fail(`${where}.drag: неизвестное поле «${extra}»`);
    }
  }
  if (value.from === undefined) fail(`${where}.drag: нужен «from» (источник жеста)`);
  if (value.to === undefined) fail(`${where}.drag: нужен «to» (точка отпускания)`);
  const from = normalizeClick(value.from, where, 'drag.from', false);
  const to = normalizeClick(value.to, where, 'drag.to', false);
  const expect = asString(value.expect, `${where}.drag.expect`);
  const steps = value.steps === undefined ? 8 : asPositiveInt(value.steps, `${where}.drag.steps`);
  const duration =
    value.duration === undefined ? 0 : asNonNegative(value.duration, `${where}.drag.duration`);
  const modifiers = normalizeModifiers(value.modifiers);
  const targetTimeout =
    value.targetTimeout === undefined
      ? 2000
      : asPositiveInt(value.targetTimeout, `${where}.drag.targetTimeout`);
  return { from, to, expect, steps, duration, modifiers, targetTimeout };
}

function normalizeClip(value, where, field = 'clip') {
  if (typeof value === 'string') return { selector: asString(value, `${where}.${field}`) };
  if (Array.isArray(value)) {
    if (value.length !== 4) fail(`${where}.${field}: ожидается [x, y, width, height]`);
    return {
      x: asNumber(value[0], `${where}.${field}[0]`),
      y: asNumber(value[1], `${where}.${field}[1]`),
      width: asPositive(value[2], `${where}.${field}[2]`),
      height: asPositive(value[3], `${where}.${field}[3]`),
    };
  }
  if (!isPlainObject(value)) fail(`${where}.${field}: селектор, [x,y,w,h] или {x,y,width,height}`);
  for (const extra of Object.keys(value)) {
    if (!['x', 'y', 'width', 'height'].includes(extra)) fail(`${where}.${field}: неизвестное поле «${extra}»`);
  }
  return {
    x: asNumber(value.x, `${where}.${field}.x`),
    y: asNumber(value.y, `${where}.${field}.y`),
    width: asPositive(value.width, `${where}.${field}.width`),
    height: asPositive(value.height, `${where}.${field}.height`),
  };
}

function asPositive(value, where) {
  const n = asNumber(value, where);
  if (n <= 0) fail(`${where}: ожидается положительное число`);
  return n;
}

/** Неотрицательное число (0 допустим). */
function asNonNegative(value, where) {
  const n = asNumber(value, where);
  if (n < 0) fail(`${where}: ожидается неотрицательное число`);
  return n;
}

/** Неотрицательное целое (0 допустим). */
function asNonNegativeInt(value, where) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    fail(`${where}: ожидается целое неотрицательное число`);
  }
  return value;
}

/** Нормализовать одну проверку региона шага `assert`. */
function normalizeCheck(raw, where, index) {
  const at = `${where}.checks[${index}]`;
  if (!isPlainObject(raw)) fail(`${at}: проверка должна быть объектом`);
  const kind = raw.kind;
  if (typeof kind !== 'string' || !REGION_CHECK_KINDS.includes(kind)) {
    fail(`${at}.kind: ожидается одно из: ${REGION_CHECK_KINDS.join(', ')}`);
  }
  const name = raw.name === undefined ? `${kind}${index + 1}` : asString(raw.name, `${at}.name`);
  const allowed = {
    notBlank: ['kind', 'name', 'minRatio', 'tolerance'],
    colorAt: ['kind', 'name', 'at', 'color', 'tolerance'],
    hasColor: ['kind', 'name', 'color', 'tolerance', 'minPixels'],
    distinct: ['kind', 'name', 'minColors'],
  }[kind];
  for (const extra of Object.keys(raw)) {
    if (!allowed.includes(extra)) fail(`${at}: поле «${extra}» недопустимо для проверки ${kind}`);
  }
  switch (kind) {
    case 'notBlank': {
      const minRatio = raw.minRatio === undefined ? 0.02 : asNumber(raw.minRatio, `${at}.minRatio`);
      if (minRatio < 0 || minRatio > 1) fail(`${at}.minRatio: ожидается доля 0..1`);
      return {
        kind,
        name,
        minRatio,
        tolerance: raw.tolerance === undefined ? 16 : asNonNegative(raw.tolerance, `${at}.tolerance`),
      };
    }
    case 'colorAt': {
      if (!Array.isArray(raw.at) || raw.at.length !== 2) fail(`${at}.at: ожидается пара [dx, dy]`);
      return {
        kind,
        name,
        at: [
          asNonNegativeInt(raw.at[0], `${at}.at[0]`),
          asNonNegativeInt(raw.at[1], `${at}.at[1]`),
        ],
        color: asString(raw.color, `${at}.color`),
        tolerance: raw.tolerance === undefined ? 8 : asNonNegative(raw.tolerance, `${at}.tolerance`),
      };
    }
    case 'hasColor':
      return {
        kind,
        name,
        color: asString(raw.color, `${at}.color`),
        tolerance: raw.tolerance === undefined ? 8 : asNonNegative(raw.tolerance, `${at}.tolerance`),
        minPixels: raw.minPixels === undefined ? 1 : asPositiveInt(raw.minPixels, `${at}.minPixels`),
      };
    default:
      return {
        kind: 'distinct',
        name,
        minColors: raw.minColors === undefined ? 2 : asPositiveInt(raw.minColors, `${at}.minColors`),
      };
  }
}

/** Нормализовать действие `assert` (растровый ассерт). */
function normalizeAssert(value, where, index) {
  if (!isPlainObject(value)) fail(`${where}.assert: ожидается объект`);
  for (const extra of Object.keys(value)) {
    if (!['name', 'region', 'checks', 'evidence'].includes(extra)) {
      fail(`${where}.assert: неизвестное поле «${extra}»`);
    }
  }
  const name = value.name === undefined ? `assert${index + 1}` : asString(value.name, `${where}.assert.name`);
  if (value.region === undefined) fail(`${where}.assert: нужен «region» (селектор или прямоугольник)`);
  const region = normalizeClip(value.region, where, 'assert.region');
  if (!Array.isArray(value.checks) || value.checks.length === 0) {
    fail(`${where}.assert.checks: непустой массив проверок`);
  }
  const checks = value.checks.map((c, i) => normalizeCheck(c, where, i));
  let evidence = false;
  if (value.evidence !== undefined) {
    if (typeof value.evidence !== 'boolean') fail(`${where}.assert.evidence: ожидается булево`);
    evidence = value.evidence;
  }
  return { name, region, checks, evidence };
}

/** Нормализовать действие `api` (HTTP-запрос раннера к серверу стенда). */
function normalizeApi(value, where, index) {
  if (!isPlainObject(value)) fail(`${where}.api: ожидается объект`);
  for (const extra of Object.keys(value)) {
    if (!['name', 'method', 'path', 'expression', 'body'].includes(extra)) {
      fail(`${where}.api: неизвестное поле «${extra}» (ожидание задаётся мета-полем «expect»)`);
    }
  }
  const name = value.name === undefined ? `api${index + 1}` : asString(value.name, `${where}.api.name`);
  const method = value.method === undefined ? 'GET' : asString(value.method, `${where}.api.method`).toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) {
    fail(`${where}.api.method: недопустимый метод «${method}»`);
  }
  const path = asString(value.path, `${where}.api.path`);
  if (!path.startsWith('/')) fail(`${where}.api.path: путь должен начинаться с «/»`);
  const expression =
    value.expression === undefined ? null : asString(value.expression, `${where}.api.expression`);
  // Необязательное JSON-тело запроса: позволяет и ПРОВЕРЯТЬ эффект, и засеивать
  // данные (например, дневниковую запись перед прогоном сценария). Поле
  // добавляется только при наличии — форма без тела остаётся прежней.
  if (value.body !== undefined && value.body !== null && !isPlainObject(value.body)) {
    fail(`${where}.api.body: ожидается объект`);
  }
  const api = { name, method, path, expression };
  if (value.body !== undefined && value.body !== null) api.body = value.body;
  return api;
}

function normalizeWaitFor(value, where) {
  if (typeof value === 'string') {
    return { expression: asString(value, `${where}.waitFor`), frames: 0 };
  }
  if (typeof value === 'number') {
    return { expression: null, frames: asPositiveInt(value, `${where}.waitFor`) };
  }
  if (!isPlainObject(value)) fail(`${where}.waitFor: ожидается выражение, число кадров или объект`);
  for (const extra of Object.keys(value)) {
    if (!['expression', 'frames'].includes(extra)) fail(`${where}.waitFor: неизвестное поле «${extra}»`);
  }
  const expression = value.expression === undefined ? null : asString(value.expression, `${where}.waitFor.expression`);
  const frames = value.frames === undefined ? 0 : asPositiveInt(value.frames, `${where}.waitFor.frames`);
  if (expression === null && frames === 0) {
    // Пустой объект — «дать движку отрисоваться»: минимум два кадра.
    return { expression: null, frames: 2 };
  }
  return { expression, frames };
}

function normalizeExpressionStep(kind, value, where, index) {
  if (typeof value === 'string') {
    return { name: `${kind}${index + 1}`, expression: asString(value, `${where}.${kind}`) };
  }
  if (!isPlainObject(value)) fail(`${where}.${kind}: ожидается строка или объект`);
  for (const extra of Object.keys(value)) {
    if (!['name', 'expression'].includes(extra)) fail(`${where}.${kind}: неизвестное поле «${extra}»`);
  }
  return {
    name: value.name === undefined ? `${kind}${index + 1}` : asString(value.name, `${where}.${kind}.name`),
    expression: asString(value.expression, `${where}.${kind}.expression`),
  };
}

function normalizeText(value, where) {
  if (typeof value === 'string') {
    if (value === '') fail(`${where}.text: пустая строка — нечего вводить`);
    return value;
  }
  if (isPlainObject(value) && typeof value.text === 'string' && Object.keys(value).length === 1) {
    if (value.text === '') fail(`${where}.text: пустая строка — нечего вводить`);
    return value.text;
  }
  fail(`${where}.text: ожидается непустая строка`);
}

function normalizeFile(file, where) {
  const name = asString(file, `${where}.shot`);
  if (/^([a-zA-Z]:[\\/]|[\\/])/.test(name) || name.split(/[\\/]/).includes('..')) {
    fail(`${where}.shot: путь должен быть относительным и не выходить за каталог отчёта`);
  }
  return name;
}

function normalizeShot(value, where) {
  if (typeof value === 'string') return { file: normalizeFile(value, where), clip: null };
  if (!isPlainObject(value)) fail(`${where}.shot: ожидается имя файла или объект`);
  for (const extra of Object.keys(value)) {
    if (!['file', 'clip'].includes(extra)) fail(`${where}.shot: неизвестное поле «${extra}»`);
  }
  return {
    file: normalizeFile(value.file, `${where}`),
    clip: value.clip === undefined ? null : normalizeClip(value.clip, where),
  };
}

/**
 * Нормализовать запись ожидания шага `fileLog`: непустой объект, значения
 * которого пришли из JSON. `filterNames` обязан быть массивом непустых строк.
 */
function normalizeLogRecord(record, where) {
  if (!isPlainObject(record)) fail(`${where}: ожидается объект записи журнала`);
  const keys = Object.keys(record);
  if (keys.length === 0) fail(`${where}: пустая запись — проверять нечего`);
  for (const key of keys) {
    const value = record[key];
    if (key === 'filterNames') {
      if (!Array.isArray(value) || value.some((name) => typeof name !== 'string' || name === '')) {
        fail(`${where}.filterNames: ожидается массив непустых строк (имена фильтров в порядке)`);
      }
    }
    if (value === undefined) fail(`${where}.${key}: значение не задано`);
  }
  return JSON.parse(JSON.stringify(record));
}

function normalizeFileLog(value, where) {
  if (!isPlainObject(value)) fail(`${where}.fileLog: ожидается объект { file, expect }`);
  for (const extra of Object.keys(value)) {
    if (!['file', 'expect'].includes(extra)) {
      fail(`${where}.fileLog: неизвестное поле «${extra}»`);
    }
  }
  const file = asString(value.file, `${where}.fileLog.file`);
  if (!Array.isArray(value.expect) || value.expect.length === 0) {
    fail(`${where}.fileLog.expect: ожидается непустой массив записей журнала`);
  }
  const expect = value.expect.map((record, recordIndex) =>
    normalizeLogRecord(record, `${where}.fileLog.expect[${recordIndex}]`),
  );
  return { file, expect };
}

function validateStep(raw, index, defaultTimeout) {
  const where = `шаг ${index + 1}`;
  if (!isPlainObject(raw)) fail(`${where}: шаг должен быть объектом`);
  let kind;
  try {
    kind = stepKind(raw);
  } catch (err) {
    fail(`${where}: ${err.message}`);
  }
  const allowed = new Set([kind, ...(STEP_EXTRA_KEYS[kind] ?? []), ...STEP_META_KEYS]);
  for (const extra of Object.keys(raw)) {
    if (!allowed.has(extra)) {
      fail(`${where}: неизвестное поле «${extra}»`);
    }
  }
  if (raw.expect !== undefined && kind !== 'probe' && kind !== 'api') {
    fail(`${where}: поле «expect» допустимо только у шагов probe и api`);
  }
  if (raw.expectFrom !== undefined) {
    // Ожидание-снимок: значение берётся у РАНЕЕ выполненного шага probe/api с
    // этим именем. Так сценарий самопроверяем: «заголовки после правки равны
    // снимку до правки», а не зашитому списку (критерий «идентичен прежнему»).
    if (kind !== 'probe' && kind !== 'api') {
      fail(`${where}: поле «expectFrom» допустимо только у шагов probe и api`);
    }
    if (raw.expect !== undefined) {
      fail(`${where}: «expect» и «expectFrom» взаимоисключающи — задайте одно`);
    }
  }
  const name = raw.name === undefined ? `${index + 1}:${kind}` : asString(raw.name, `${where}.name`);
  const timeout = raw.timeout === undefined ? defaultTimeout : asPositiveInt(raw.timeout, `${where}.timeout`);
  const step = { index, kind, name, timeout };
  if (raw.expect !== undefined) step.expect = raw.expect;
  if (raw.expectFrom !== undefined) {
    step.expectFrom = asString(raw.expectFrom, `${where}.expectFrom`);
    // Ссылка на самого себя дала бы тавтологию: раннер кладёт значение шага в
    // `context.values` под его именем ДО проверки ожидания, поэтому шаг
    // «сверялся» бы с собственным значением и всегда был зелёным.
    if (step.expectFrom === step.name) {
      fail(
        `${where}: «expectFrom» ссылается на сам шаг «${step.name}» — сравнение стало бы ` +
          'тавтологичным (шаг сверяется с собственным значением)',
      );
    }
  }
  switch (kind) {
    case 'key': {
      // Строковая клавиша может нести модификаторы/код на уровне шага
      // (`{ "key": "a", "modifiers": ["ctrl"] }`); объектную форму не смешиваем.
      const extras = STEP_EXTRA_KEYS.key.filter((field) => raw[field] !== undefined);
      let spec = raw.key;
      if (typeof raw.key === 'string' && extras.length > 0) {
        spec = { key: raw.key };
        for (const field of extras) spec[field] = raw[field];
      } else if (typeof raw.key === 'object' && raw.key !== null && extras.length > 0) {
        fail(`${where}: модификаторы задаются либо в «key», либо рядом — не одновременно`);
      }
      step.key = resolveKey(spec);
      break;
    }
    case 'click':
      step.click = normalizeClick(raw.click, where);
      break;
    case 'hover':
      step.hover = normalizeClick(raw.hover, where, 'hover', false);
      break;
    case 'drag':
      step.drag = normalizeDrag(raw.drag, where);
      break;
    case 'text':
      step.text = normalizeText(raw.text, where);
      break;
    case 'waitFor':
      step.waitFor = normalizeWaitFor(raw.waitFor, where);
      break;
    case 'probe':
      step.probe = normalizeExpressionStep('probe', raw.probe, where, index);
      break;
    case 'eval':
      step.eval = normalizeExpressionStep('eval', raw.eval, where, index);
      break;
    case 'shot':
      step.shot = normalizeShot(raw.shot, where);
      break;
    case 'assert':
      step.assert = normalizeAssert(raw.assert, where, index);
      break;
    case 'api':
      step.api = normalizeApi(raw.api, where, index);
      break;
    case 'fileLog':
      step.fileLog = normalizeFileLog(raw.fileLog, where);
      break;
    default:
      fail(`${where}: необработанное действие «${kind}»`);
  }
  return step;
}

/** Провалидировать объект сценария и вернуть нормализованный вид. */
export function validateScenario(value) {
  if (!isPlainObject(value)) fail('сценарий должен быть JSON-объектом');
  for (const extra of Object.keys(value)) {
    if (!['name', 'description', 'steps', 'timeout', 'serverLog', 'stand', 'texts'].includes(extra)) {
      fail(`неизвестное поле сценария «${extra}»`);
    }
  }
  const name = value.name === undefined ? 'scenario' : asString(value.name, 'name');
  const timeout = value.timeout === undefined ? DEFAULT_STEP_TIMEOUT : asPositiveInt(value.timeout, 'timeout');
  if (!Array.isArray(value.steps) || value.steps.length === 0) {
    fail('поле «steps» — непустой массив шагов');
  }
  const steps = value.steps.map((step, index) => validateStep(step, index, timeout));
  const scenario = { name, steps, timeout };
  const used = collectTextKeys(steps);
  if (value.texts === undefined) {
    if (used.size > 0) {
      fail(
        `сценарий использует {{text:…}} (${[...used].join(', ')}), ` +
          'но словаря ожиданий «texts» нет',
      );
    }
    return scenario;
  }
  scenario.texts = normalizeTexts(value.texts);
  // Словарь и подстановки сверяются на разборе: опечатка в ключе не должна
  // доходить до живого прогона, а «мёртвый» ключ — копиться как долг.
  for (const key of used) {
    if (!Object.prototype.hasOwnProperty.call(scenario.texts, key)) {
      fail(`подстановка {{text:${key}}}: ключа нет в словаре ожиданий «texts»`);
    }
  }
  for (const key of Object.keys(scenario.texts)) {
    if (!used.has(key)) {
      fail(
        `словарь ожиданий: ключ «${key}» нигде не используется — удалите его или исправьте подстановку`,
      );
    }
  }
  return scenario;
}

/** Языковой тег словаря ожиданий: `ru`, `en`, `zh`, `en-US`. */
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Ключ словаря ожиданий в подстановке `{{text:<ключ>}}`. */
const TEXT_KEY = /^[A-Za-z0-9_.-]+$/;

/** Подстановка словаря ожиданий `{{text:<ключ>}}`. */
const TEXT_PLACEHOLDER = /\{\{text:([^{}]+)\}\}/g;

/** Подстановка переменной сценария `{{имя}}` (кроме словаря `{{text:<ключ>}}`). */
const VAR_PLACEHOLDER = /\{\{([^{}]+)\}\}/g;

/**
 * Подставить значения переменных `{{имя}}` в строку сценария; `{{text:<ключ>}}`
 * не трогается — это словарь ожиданий, его разрешает раннер по фактическому
 * языку интерфейса. `resolveVar(имя)` возвращает значение или `undefined`:
 * неизвестное имя остаётся в строке как есть (ошибка это или допустимо —
 * решает вызывающий: раннер с `--var` бросает UsageError, стенд оставляет).
 * Единая реализация для `ui-probe.mjs` и `ui-probe-stand.mjs` (задача
 * 5eea6e62): копий regex подстановки в скриптах быть не должно.
 */
export function substituteVarsInString(text, resolveVar) {
  if (typeof text !== 'string' || !text.includes('{{')) return text;
  return text.replace(VAR_PLACEHOLDER, (match, raw) => {
    const key = raw.trim();
    if (key.startsWith('text:')) return match;
    const value = resolveVar(key);
    return value === undefined ? match : value;
  });
}

/**
 * Провалидировать словарь ожиданий `texts`: ключ → набор текстов по языкам.
 * Значения — готовые строки интерфейса (из каталога локализации клиента) для
 * каждого языка, на котором сценарий обязан быть зелёным.
 */
export function normalizeTexts(raw) {
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    fail('texts: ожидается непустой объект { <ключ>: { <язык>: <текст> } }');
  }
  const texts = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!TEXT_KEY.test(key)) {
      fail(`texts.${key}: ключ — латиница, цифры, «_», «.», «-» (он же идёт в {{text:<ключ>}})`);
    }
    if (!isPlainObject(value) || Object.keys(value).length === 0) {
      fail(`texts.${key}: ожидается объект с текстами по языкам`);
    }
    const entry = {};
    for (const [lang, text] of Object.entries(value)) {
      if (!LANGUAGE_TAG.test(lang)) {
        fail(`texts.${key}.${lang}: ожидается языковой тег (ru, en, en-US)`);
      }
      if (typeof text !== 'string' || text === '')
        fail(`texts.${key}.${lang}: ожидается непустая строка`);
      entry[lang] = text;
    }
    texts[key] = entry;
  }
  return texts;
}

/** Собрать ключи `{{text:<ключ>}}` из строк (шагов или любого их поля). */
export function collectTextKeys(steps) {
  const keys = new Set();
  const visit = (node) => {
    if (typeof node === 'string') {
      for (const match of node.matchAll(TEXT_PLACEHOLDER)) keys.add(match[1].trim());
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const item of Object.values(node)) visit(item);
    }
  };
  visit(steps);
  return keys;
}

/**
 * Текст из словаря для конкретного языка: точный тег, иначе его базовая часть
 * (`en-US` → `en`). Языка нет — ошибка: подставлять чужой текст молча нельзя,
 * иначе ожидание разойдётся с интерфейсом и прогон упадёт «не тем» шагом.
 */
export function pickText(texts, key, lang) {
  const entry = texts[key];
  if (entry === undefined) throw new ScenarioError(`словарь ожиданий: ключа «${key}» нет`);
  const tag = typeof lang === 'string' ? lang.trim() : '';
  if (tag === '') {
    throw new ScenarioError(`словарь ожиданий: язык интерфейса не определён (ключ «${key}»)`);
  }
  if (Object.prototype.hasOwnProperty.call(entry, tag)) return entry[tag];
  const base = tag.split('-')[0].toLowerCase();
  if (Object.prototype.hasOwnProperty.call(entry, base)) return entry[base];
  throw new ScenarioError(
    `словарь ожиданий: у ключа «${key}» нет текста для языка «${tag}» (есть: ${Object.keys(entry).join(', ')})`,
  );
}

/**
 * Подставить тексты словаря в шаг по языку интерфейса `lang`. Возвращает КОПИЮ
 * шага: нормализованный сценарий неизменен, а в отчёт попадает подставленное
 * ожидание (по нему видно, на каком языке шёл прогон).
 */
export function resolveStepTexts(step, texts, lang) {
  const visit = (node) => {
    if (typeof node === 'string') {
      return node.replace(TEXT_PLACEHOLDER, (_match, raw) => pickText(texts, raw.trim(), lang));
    }
    if (Array.isArray(node)) return node.map(visit);
    if (node !== null && typeof node === 'object') {
      const out = {};
      for (const [key, item] of Object.entries(node)) out[key] = visit(item);
      return out;
    }
    return node;
  };
  return visit(step);
}

/** Есть ли в шаге подстановки словаря ожиданий. */
export function stepHasTexts(step) {
  return collectTextKeys([step]).size > 0;
}

/**
 * Канонический вид значения для сверки JSON: ключи объектов сортируются,
 * `undefined` (отсутствующее поле фактической записи) отличим от `null`.
 */
function canonicalLogValue(value) {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalLogValue).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalLogValue(value[key])}`).join(',')}}`;
}

/** Глубокое равенство значений журнала (порядок ключей объектов не важен). */
export function sameLogValue(actual, expected) {
  return canonicalLogValue(actual) === canonicalLogValue(expected);
}

/**
 * Разобрать JSON-lines журнал (одна JSON-запись в строке; пустые строки
 * пропускаются). Битый JSON — {@link ScenarioError} с номером строки, а не
 * молчаливый пропуск.
 */
export function parseLogLines(text, label = 'журнал') {
  if (typeof text !== 'string') fail(`${label}: ожидается текст журнала`);
  const records = [];
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch (err) {
      fail(`${label}: строка ${i + 1} — не JSON (${err instanceof Error ? err.message : String(err)})`);
    }
    if (!isPlainObject(parsed)) fail(`${label}: строка ${i + 1} — ожидается JSON-объект`);
    records.push(parsed);
  }
  return records;
}

function describeLogValue(value) {
  return value === undefined ? 'отсутствует' : JSON.stringify(value);
}

/**
 * Нарушения сверки журнала с ожидаемыми записями шага `fileLog`: число
 * записей равно длине `expected`, записи сверяются ПО ПОРЯДКУ, у каждой
 * проверяются указанные поля. `filterNames` сверяет `filters[].name`
 * фактической записи; остальные поля — глубоким равенством.
 *
 * @returns {Array<{index:number|null, field:string|null, actual?:unknown, expected?:unknown, message:string}>}
 */
export function fileLogViolations(logText, expected) {
  if (!Array.isArray(expected)) fail('fileLog: ожидается массив ожидаемых записей');
  const actual = parseLogLines(logText);
  const violations = [];
  if (actual.length !== expected.length) {
    violations.push({
      index: null,
      field: 'records',
      actual: actual.length,
      expected: expected.length,
      message: `записей в журнале ${actual.length}, ожидалось ${expected.length}`,
    });
  }
  const limit = Math.min(actual.length, expected.length);
  for (let i = 0; i < limit; i += 1) {
    const record = actual[i];
    const wanted = expected[i];
    for (const [field, want] of Object.entries(wanted)) {
      if (field === 'filterNames') {
        const names = Array.isArray(record.filters)
          ? record.filters.map((item) => (isPlainObject(item) && Object.hasOwn(item, 'name') ? item.name : null))
          : undefined;
        if (!sameLogValue(names, want)) {
          violations.push({
            index: i,
            field,
            actual: names,
            expected: want,
            message: `запись ${i + 1}: filterNames — факт ${describeLogValue(names)}, ожидание ${describeLogValue(want)}`,
          });
        }
        continue;
      }
      const got = Object.hasOwn(record, field) ? record[field] : undefined;
      if (!sameLogValue(got, want)) {
        violations.push({
          index: i,
          field,
          actual: got,
          expected: want,
          message: `запись ${i + 1}: ${field} — факт ${describeLogValue(got)}, ожидание ${describeLogValue(want)}`,
        });
      }
    }
  }
  return violations;
}

/** Текстовое описание первых нарушений `fileLog` для отчёта/ошибки шага. */
export function formatFileLogViolations(violations) {
  if (!Array.isArray(violations) || violations.length === 0) return '';
  const limit = 5;
  const lines = violations.slice(0, limit).map((violation) => violation.message);
  if (violations.length > limit) lines.push(`…ещё ${violations.length - limit}`);
  return lines.join('; ');
}

/** Разобрать текст JSON-сценария; ошибка JSON заворачивается в {@link ScenarioError}. */
export function parseScenario(text) {
  if (typeof text !== 'string') fail('текст сценария должен быть строкой');
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    fail(`не удалось разобрать JSON сценария: ${err.message}`);
  }
  return validateScenario(data);
}
