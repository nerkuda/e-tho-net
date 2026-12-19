/**
 * Типы для `ui-probe-delay-proxy.mjs` (прокси стенда, ошибки 58c55bb9 и
 * b213cf60). Нужны юнит-тесту `tests/ui-probe-stand.test.ts`: проверяются
 * чистые функции отбора задерживаемых запросов и режим «форвард + подмена
 * статуса».
 */

/** Правило задержки: миллисекунды и (необязательная) подстрока пути. */
export interface DelayProxyRule {
  delayMs: number;
  /** `''`/не задано — задерживать все запросы засеянной сети. */
  pathFilter?: string;
  /** HTTP-метод, к которому относится правило (''/не задано — любой). */
  method?: string;
}

/**
 * Задерживать ли запрос этой сети: сегмент `<networkId>` в пути ИЛИ
 * `network_id=<networkId>` в query (картинка фона), плюс pathFilter.
 */
export declare function needsDelay(
  url: string | undefined,
  networkId: string | undefined,
  pathFilter?: string,
): boolean;

/** Индекс первого подходящего правила или -1 (URL чужой сети — тоже -1). */
export declare function matchDelayRule(
  url: string | undefined,
  networkId: string | undefined,
  rules: DelayProxyRule[],
  method?: string,
): number;

/** Миллисекунды задержки по первому подходящему правилу; `null` — нет совпадения. */
export declare function delayForUrl(
  url: string | undefined,
  networkId: string | undefined,
  rules: DelayProxyRule[],
  method?: string,
): number | null;

/** Опции запуска прокси задержки. */
export interface DelayProxyOptions {
  /** Порт сервера стенда, на который проксируются запросы. */
  targetPort: number;
  /** Сеть, запросы которой задерживаются. */
  networkId: string;
  /** Задержка ответа, мс (по умолчанию 3000); действует без `rules`. */
  delayMs?: number;
  /** Задерживать только пути, содержащие подстроку ('' — все пути сети). */
  pathFilter?: string;
  /** Список правил «путь → задержка» (первое совпадение); сильнее delayMs/pathFilter. */
  rules?: DelayProxyRule[];
  /**
   * Задержка ОТВЕТА: запрос уходит сразу, ответ придерживается. Нужна, чтобы
   * ответ, вычисленный до правки, был доставлен после неё (дедупликация
   * in-flight GET, задача ddcb8e84).
   */
  responseRules?: DelayProxyRule[];
  /**
   * Сколько первых совпавших ОТВЕТОВ придержать (0 — все; ошибка da7bbb53,
   * круг 3): устаревшее чтение остаётся в пути, а свежее после мутации
   * проходит сразу — обратный порядок ответов.
   */
  responseLimit?: number;
  /**
   * Подстрока текста серверного WebSocket-сообщения, которое не доставляется
   * клиенту: подавление realtime-эха своей мутации для красного GUI-гейта
   * (ошибка da7bbb53, круг 4). `''` — realtime идёт без фильтра.
   */
  muteWsEvent?: string;
  /**
   * Режим «форвард + подмена статуса»: запросы засеянной сети (сегмент id в
   * пути или `network_id=<id>` в query), чей URL содержит подстроку, уходят на
   * сервер, а клиент получает `failStatus` (ошибка b213cf60; query-маршрут —
   * замечание 5b06611e). `''` — режим выключен.
   */
  failPath?: string;
  /** Подменяемый статус (по умолчанию 404). */
  failStatus?: number;
  /** Журнал запуска/остановки (по умолчанию тишина). */
  log?: (line: string) => void;
}

/** Поднятый прокси: адрес, счётчики задержек/подмен и остановка. */
export interface DelayProxyHandle {
  port: number;
  /** Сколько запросов реально задержано (0 — path-фильтр не совпал). */
  delayedCount: () => number;
  /** Сколько запросов задержало каждое правило (по индексам `rules`). */
  delayedByRule: () => number[];
  /** Сколько ОТВЕТОВ придержано (0 — фильтр `responseRules` не совпал). */
  delayedResponseCount: () => number;
  /** Сколько ответов придержало каждое правило (по индексам `responseRules`). */
  delayedResponseByRule: () => number[];
  /** Сколько запросов получило подменённый статус (0 — failPath не совпал). */
  failedCount: () => number;
  /** Подавлено сообщений по подстроке mute (0 — подавление не сработало). */
  mutedCount: (needle: string) => number;
  /** Сколько кадров было во всех подавленных сообщениях по подстроке. */
  mutedFrames: (needle: string) => number;
  close: () => Promise<void>;
}

export declare function startDelayProxy(opts: DelayProxyOptions): Promise<DelayProxyHandle>;

/**
 * Фильтр сервер→клиент WebSocket-кадров: текстовые сообщения, содержащие
 * `needle`, не доставляются; прочие кадры и HTTP-рукопожатие проходят
 * байт-в-байт. Фрагментированное сообщение решается целиком (da7bbb53, круг 4).
 * Реально подавленные сообщения и кадры в них считаются: ноль при объявленном
 * подавлении — вакуумный mute (задача 0e4d4f9e). `onMute` вызывается на каждое
 * подавленное сообщение с числом его кадров — по нему прокси суммирует счётчики
 * по всем соединениям.
 */
export declare function createWsMuteFilter(
  needle: string,
  write: (chunk: Buffer) => void,
  onMute?: (frames: number) => void,
): {
  push: (chunk: Buffer) => void;
  end: () => void;
  /** Подавлено текстовых сообщений. */
  mutedCount: () => number;
  /** Сколько кадров было во всех подавленных сообщениях. */
  mutedFrames: () => number;
};
