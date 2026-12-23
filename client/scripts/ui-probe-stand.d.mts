/**
 * Типы для `ui-probe-stand.mjs` (подъём изолированного GUI-стенда, задача
 * 38ef87cc; фикстура сценария, прокси задержки и проверка правил серверного
 * лога — ошибка 58c55bb9). Нужны юнит-тестам `tests/ui-probe-stand.test.ts`:
 * проверяются чистые функции разбора аргументов, извлечения ключа, правил
 * лога и отбора задерживаемых запросов.
 */

export interface StandOptions {
  scenario: string | null;
  /** Фикстура сценария: модуль, готовящий данные до запуска клиента. */
  scenarioSeed: string | null;
  /** Дополнительные аргументы фикстуры (`--scenario-seed-arg a=b`). */
  scenarioSeedArgs: string[];
  dataFrom: string | null;
  apiKey: string | null;
  serverPort: number;
  cdpPort: number;
  out: string | null;
  work: string | null;
  /**
   * Стендовый стаб main: `true` — включён (`--stub-main`), `false` — запрещён
   * (`--no-stub-main`), `null` — решает объявление сценария `stand.stubMain`.
   */
  stubMain: boolean | null;
  /** Каталог собранного клиента для копии стаба (`null` — client/out). */
  clientOut: string | null;
  seed: boolean;
  seedName: string;
  seedTitle: string;
  seedComment: string;
  /**
   * Язык сервера стенда (`--server-language ru`): ставится через
   * `PUT /admin/settings/language` до запуска клиента. `null` — не трогать
   * (текущее поведение: дефолт сервера `en`, ADR daab6ac4).
   */
  serverLanguage: string | null;
  /** Задержка HTTP-ответов засеянной сети, мс (0 — прокси не поднимается). */
  delaySeedMs: number;
  /** Сузить задержку до путей, содержащих подстроку ('' — вся сеть). */
  delaySeedPath: string;
  /** Повторяемые правила `<ms>:<путь>`: разным путям — разная задержка. */
  delaySeedRules: { delayMs: number; path: string }[];
  /**
   * Правила задержки ОТВЕТА `<ms>:<путь>`: запрос уходит сразу, клиент получает
   * ответ позже (дедупликация in-flight GET, задача ddcb8e84).
   */
  responseSeedRules: { delayMs: number; path: string }[];
  /**
   * Сколько первых совпавших ответов `responseSeedRules` придержать (0 — все;
   * ошибка da7bbb53, круг 3): свежее чтение после мутации проходит сразу.
   */
  responseSeedLimit: number;
  /**
   * HTTP-метод для правил `responseSeedRules` ('' — любой): задержка ОТВЕТА
   * придерживает чтения, но не собственную мутацию сценария — иначе ответ
   * DELETE придержан и мутация завершается после снимка, гейт вакуумный
   * (ошибка da7bbb53, круг 4).
   */
  responseSeedMethod: string;
  /**
   * Подстрока текста серверного WebSocket-сообщения, которое НЕ доставляется
   * клиенту: подавление realtime-эха своей мутации для красного GUI-гейта
   * (ошибка da7bbb53, круг 4). `''` — realtime без фильтра.
   */
  muteWsEvent: string;
  /**
   * Режим «форвард + подмена статуса»: подстрока пути засеянной сети; такие
   * запросы получают статус `failSeedStatus` ('' — режим выключен; ошибка
   * b213cf60).
   */
  failSeedPath: string;
  /**
   * Статус подмены для `failSeedPath` (400..599, по умолчанию 404). 500 —
   * сетевой/серверный отказ, не являющийся stale-хитом (ошибка 53d21e82).
   */
  failSeedStatus: number;
  keep: boolean;
  help: boolean;
}

export declare function parseArgs(argv: string[]): StandOptions;
export declare function parseInitKey(log: string): string;

/**
 * Дождаться приёма API-ключа сервером стенда (`GET /me` → 200) ДО запуска
 * клиента: health отвечает раньше авторизации, и клиент холодного старта
 * получал 401 `malformed_token` (ошибка a08eea45, флейк 3 из 12). Прикладной
 * отказ — сразу ошибка с телом ответа, повторяются только транспортные.
 */
export declare function waitAuthReady(
  base: string,
  key: string,
  timeoutMs?: number,
): Promise<true>;

/**
 * Канонический вид языкового тега флага `--server-language`: `_` → `-`
 * (люди пишут `en_US`) и канонизация BCP-47 (`EN` = `en`, `en_US` =
 * `en-US`).
 * Сервер канонизирует тег сам (ADR daab6ac4 §2), поэтому сверка заказа с
 * ответом идёт в этом виде (замечание проверки к c73bcb60).
 */
export declare function normalizeLanguageTag(tag: string): string;

/**
 * Задать язык сервера стенда (`--server-language`): `PUT
 * /admin/settings/language` и сверка принятого тега с заказанным. Возвращает
 * принятый тег; ответ сервера с другим языком — ошибка (прогон не должен молча
 * идти не на том языке, ошибка c73bcb60).
 */
export declare function applyServerLanguage(
  base: string,
  key: string,
  tag: string,
): Promise<string>;

/** Разобрать `--delay-seed-rule <ms>:<путь>` (путь обязателен). */
export declare function parseDelaySeedRule(value: string): { delayMs: number; path: string };

/**
 * Подставить id засеянных сущностей (`{{networkId}}`, `{{thoughtId}}`,
 * `{{homeId}}`) в путь задержки: сценарий знает мысль только как seed-id
 * (гонка фокуса одной мысли, ошибка 1656ef58).
 */
export declare function resolveDelaySeedPath(
  filter: string,
  seed: StandSeed | null,
): string;

/** Порты/адреса стенда для сборки команды прогона. */
export interface StandPorts {
  cdp: number;
  serverRoot: string;
  apiBase: string;
}

/** Сеид пробной сети (id сущностей для подстановок сценария). */
export interface StandSeed {
  networkId: string;
  networkName: string;
  homeId: string;
  thoughtId: string;
}

/**
 * Собрать argv для `ui-probe.mjs`. В интерактивном режиме (`opts.scenario ===
 * null`) флаг `--scenario` не добавляется; `null` в аргументах не бывает.
 */
export declare function buildProbeArgs(
  opts: StandOptions,
  ports: StandPorts,
  seed: StandSeed | null,
  key: string,
  /** Переменные из stdout фикстуры (`--scenario-seed`): `{{имя}}` сценария. */
  fixtureVars?: Record<string, string>,
  /** Переменные стенда (журналы стаба: `dialogLog`, `shellLog`, счётчики). */
  standVars?: Record<string, string>,
): string[];

/**
 * Переменные прогона (`--var` раннера): адрес/ключ стенда, засев, id
 * засеянной сети, переменные стенда и переменные фикстуры (последние
 * перекрывают одноимённые).
 */
export declare function collectProbeVars(
  opts: StandOptions,
  ports: StandPorts,
  seed: StandSeed | null,
  key: string,
  fixtureVars?: Record<string, string>,
  standVars?: Record<string, string>,
): Record<string, string>;

/**
 * Подставить `{{имя}}` из переменных прогона в строку — семантика
 * `ui-probe.mjs`: `{{text:…}}` и неизвестные имена не трогаются.
 */
export declare function substituteProbeVars(text: string, vars: Record<string, string>): string;

/**
 * Правила `serverLog` с подставленными `{{переменные}}` (шаблоны и имена
 * шагов): раннер подставляет их во всю строку сценария (задача 5eea6e62).
 */
export declare function resolveLogRuleVars(
  rules: ServerLogRules | null,
  vars: Record<string, string>,
): ServerLogRules | null;

/**
 * Переменные сценария из stdout фикстуры: последняя строка, валидная как
 * JSON-объект; подставляются только скаляры (id сущностей).
 */
export declare function parseFixtureVars(stdout: string): Record<string, string>;

/** Верхняя граница числа совпадений шаблона в серверном логе. */
export interface ServerLogAtMostRule {
  pattern: string;
  max: number;
}

/**
 * At-фильтр времени: ровно `count` совпадений шаблона ТОЛЬКО внутри окна
 * времени шага `step` (метки шага в `report.json` прогона, задача 5eea6e62).
 */
export interface ServerLogAtOnlyRule {
  pattern: string;
  /** Имя шага сценария (одно или несколько — окна объединяются). */
  step: string;
  /** Ожидаемое число совпадений в окне (целое ≥ 0). */
  count: number;
}

/** Правила серверного лога из сценария (`serverLog`). */
export interface ServerLogRules {
  /** Шаблоны, которых в логе быть НЕ ДОЛЖНО. */
  absent?: string[];
  /** Шаблоны, которые в логе ОБЯЗАНЫ быть. */
  present?: string[];
  /** Шаблоны с верхней границей числа совпадений (например, «нет цикла»). */
  atMost?: ServerLogAtMostRule[];
  /** Шаблоны с ровно `count` совпадений в окне времени шага `step`. */
  atOnly?: ServerLogAtOnlyRule[];
}

/** Окно времени шага прогона (`report.json`): имя и метки начала/конца. */
export interface StepWindow {
  name: string;
  startedAtMs: number;
  endedAtMs: number;
}

/** Нарушение правил лога: вид, шаблон, число строк и первые совпадения. */
export interface ServerLogViolation {
  kind: 'absent' | 'present' | 'atMost' | 'atOnly';
  pattern: string;
  /** Предел `atMost` (только у нарушения этого вида). */
  max?: number;
  /** Ожидаемое число совпадений `atOnly` (только у нарушения этого вида). */
  expected?: number;
  /** Имя шага правила `atOnly` (только у нарушения этого вида). */
  step?: string;
  /** Причина нарушения `atOnly`: например, шага нет в отчёте прогона. */
  reason?: 'step-not-found';
  count: number;
  matches: string[];
}

export declare function readScenarioLogRules(file: string): ServerLogRules | null;
/** Окна времени шагов из `report.json` прогона (для правил `serverLog.atOnly`). */
export declare function readReportStepWindows(reportFile: string): StepWindow[];
export declare function serverLogViolations(
  log: string,
  rules: ServerLogRules,
  /** Окна шагов из `report.json`; обязательны, если в правилах есть `atOnly`. */
  steps?: StepWindow[] | null,
): ServerLogViolation[];

/** Флаги стенда, объявленные самим сценарием (верхний ключ `stand`). */
export interface ScenarioStandFlags {
  /** Подстрока серверных WS-кадров, которые стенд подавляет (mute-гейт). */
  muteWsEvent?: string;
  /** Включить стендовый стаб копии собранного main. */
  stubMain?: boolean;
  /** Язык сервера стенда (`--server-language`). */
  serverLanguage?: string;
  /** Фикстура сценария относительно каталога файла сценария. */
  scenarioSeed?: string;
  /** Переменные окружения клиента (без управляемых стабом). */
  clientEnv?: Record<string, string>;
  /** Переменные окружения сервера стенда. */
  serverEnv?: Record<string, string>;
  /** Очередь ответов стаба диалогов (`{ mode }` или объект/массив ответов). */
  dialogQueue?: unknown;
  /** Очередь ответов стаба shell (объект/массив ответов). */
  shellQueue?: unknown;
}

/** Прочитать объявленные флаги стенда; без ключа `stand` — `null`. */
export declare function readScenarioStandFlags(file: string): ScenarioStandFlags | null;

/** Имена стендовых переменных сценария `{{dialogLog}}`… в тексте сценария. */
export declare function scenarioStubVarNames(scenarioText: string): string[];

/**
 * Применить объявленные сценарием флаги стенда (CLI перекрывает объявление) и
 * решить, включён ли стаб main; сценарий, требующий стаба без него, — ошибка.
 */
export declare function applyDeclaredStandFlags(
  opts: StandOptions,
  declared: ScenarioStandFlags | null,
  options?: { scenarioText?: string; env?: Record<string, string | undefined> },
): { opts: StandOptions; stubMain: boolean; stubReasons: string[] };

/** Счётчик объявленного подавления WS: подстрока и реально подавленное. */
export interface MuteGateStat {
  /** Подстрока, объявленная в `--mute-ws-event`/`stand.muteWsEvent`. */
  needle: string;
  /** Подавлено текстовых сообщений (0 — подавление не сработало). */
  messages: number;
  /** Сколько кадров было во всех подавленных сообщениях. */
  frames: number;
}

/** Итог проверки подавления: вердикт и готовая строка отчёта. */
export interface MuteGateResult {
  /** false — вакуумный гейт: строка идёт в stderr, прогон получает код 1. */
  ok: boolean;
  /** Строка для stdout (сработало, с числами) или stderr (вакуумный гейт). */
  line: string;
}

/**
 * Проверка объявленного подавления WS (задача 0e4d4f9e): ноль подавленных
 * сообщений при объявленном подавлении — вакуумный гейт (код 1), иначе строка
 * счётчика «сообщений: N, кадров: M» для отчёта прогона.
 */
export declare function muteGateResult(stat: MuteGateStat): MuteGateResult;
