#!/usr/bin/env node
/**
 * ui-probe-stand — подъём изолированного GUI-стенда клиента ETN ОДНОЙ командой
 * (задача 38ef87cc).
 *
 * Одна команда делает всё, что раньше делалось многошаговым ручным рецептом
 * (он перенесён в `client/scripts/ui-probe.md`):
 *   1. готовит ИЗОЛИРОВАННЫЙ каталог данных (`--data-from` — копия данных
 *      полигона, иначе свежая инициализация во временном `.tmp/ui-stand/<id>`);
 *   2. поднимает сервер ETN на этом каталоге и ждёт готовности (health);
 *   3. засеивает детерминированную пробную сеть (можно отключить `--no-seed`);
 *      `--scenario-seed <file>` дополнительно готовит фикстуру сценария (скрипт
 *      получает `--data-dir`, `--network-id`, `--center-id`, `--api`, `--api-key`
 *      и может добавить свои `--trash` и т.п. через `--scenario-seed-arg`);
 *      JSON, напечатанный фикстурой в stdout, становится `--var` сценария;
 *   4. поднимает СКРЫТЫЙ клиент обёрткой `ui-probe-launch.mjs` (невидимое окно,
 *      изолированный профиль — клиент пользователя не затрагивается,
 *      грабли 91720eda);
 *   5. по `--scenario <file>` прогоняет сценарий через `ui-probe.mjs`, подставив
 *      id засеянных сущностей (`--var`) и адрес/ключ стенда (`--api`), после
 *      чего всё гасит и возвращает код прогона; без `--scenario` — оставляет
 *      стенд живым до Ctrl+C и печатает готовую команду прогона.
 *
 * Данные стенда — только во временном каталоге (`.tmp/` в .gitignore), живые
 * данные полигона не изменяются. Никаких видимых окон.
 *
 * Зависимостей нет: встроенные `fetch` (Node 22) и `node:child_process`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { startDelayProxy } from './ui-probe-delay-proxy.mjs';
import { substituteVarsInString } from './ui-probe-scenario.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(clientDir, '..');
const serverDir = path.join(repoRoot, 'server');

const HELP = `ui-probe-stand — изолированный GUI-стенд клиента ETN одной командой.

Использование:
  node client/scripts/ui-probe-stand.mjs [опции]

Опции:
      --scenario <file>  JSON-сценарий (шаблон с {{подстановками}}). Задан —
                         стенд поднимется, прогонит сценарий и погаснет.
      --scenario-seed <file>
                         Скрипт-фикстура сценария: запускается после засева сети
                         с --data-dir/--network-id/--center-id/--api/--api-key.
                         JSON-объект из её stdout становится переменной --var сценария.
                         Требует засеянную сеть (не с --no-seed).
      --scenario-seed-arg <a>
                         Дополнительный аргумент фикстуры (повторяемый), например
                         --scenario-seed-arg --trash --scenario-seed-arg 1.
      --data-from <dir>  Каталог данных для КОПИИ (полигон). Требует --api-key
                         (ключ того каталога); без него — свежая инициализация.
      --api-key <key>    API-key для копии данных (--data-from).
      --server-port <n>  Порт сервера (по умолчанию — свободный).
      --cdp-port <n>     Порт CDP клиента (по умолчанию — свободный).
      --out <dir>        Каталог отчёта прогона (по умолчанию <стенд>/out).
      --work <dir>       Каталог стенда (по умолчанию .tmp/ui-stand/<id>).
      --no-seed          Не засеивать пробную сеть.
      --seed-name <s>    Имя пробной сети (по умолчанию «GUI-стенд»).
      --seed-title <s>   Заголовок пробной мысли (по умолчанию «Проба стенда»).
      --seed-comment <s> Начальный текст постоянного комментария мысли.
      --server-language <tag>
                         Явно задать язык сервера для прогона (ru, en):
                         стенд ставит его через PUT /admin/settings/language ДО
                         запуска клиента и проверяет, что сервер его принял
                         (регистр и «_»/«-» не важны: EN = en, en_US = en-US).
                         Без флага язык не трогается (текущее поведение стенда:
                         дефолт сервера — en, ADR daab6ac4). Сценарии выбирают
                         тексты ожиданий по фактическому языку интерфейса, а
                         словарь ожиданий «texts» сегодня двуязычен — ru и en
                         (сторож guard-scenario-language-lookup). Другой язык
                         (zh, de…) требует добавить его тексты в «texts»
                         сценария; без них шаг со словарём падает «у ключа нет
                         текста для языка» (решение заказчика 2026-11-10).
      --delay-seed-ms <ms>
                         Поднять перед сервером замедляющий прокси: запросы к
                         засеянной сети идут с задержкой <ms> (проверка гонки
                         «поздний ответ openNetwork», ошибка 58c55bb9). Клиент
                         подключается через прокси, шаги api — напрямую.
      --delay-seed-path <s>
                         Сузить задержку до запросов, чей путь содержит <s>
                         (например, thoughts/resolve — без ведущего слеша,
                         иначе Git Bash подменит его путём к своей установке):
                         окно гонки создаётся в конкретном ожидании рендера
                         (ошибка ff5efa1a). Требует --delay-seed-ms.
                         Подставляются id засеянных сущностей: {{networkId}},
                         {{thoughtId}}, {{homeId}} — сценарий может задержать
                         фокус конкретной мысли, зная её только как seed-id. 
      --delay-seed-rule <ms>:<path>
                         Отдельное правило задержки (повторяемое; первое
                         совпадение выигрывает). Нужно гонкам, где ответ B
                         обязан прийти РАНЬШЕ ответа A: разным путям — разная
                         задержка (ошибка 6d78ccab, круг 2). Подстановки те же,
                         что у --delay-seed-path; путь непустой.
      --delay-seed-response-rule <ms>:<path>
                         Задержка ОТВЕТА (повторяемое; первое совпадение):
                         запрос уходит на сервер сразу (снимок данных — на
                         момент запроса), а клиент получает ответ позже.
                         Этим проверяется дедупликация in-flight GET: чтение,
                         вычисленное до правки, не должно переиспользоваться
                         после неё (задача ddcb8e84). Подстановки id — как у
                         --delay-seed-path; путь непустой.
      --delay-seed-response-limit <n>
                         Придержать ответы только у первых <n> совпавших
                         запросов (0 — все). Счёт идёт после фильтров пути и
                         метода, поэтому несовпавшие запросы слот не занимают.
                         Нужно гонке «свежий ответ обязан прийти РАНЬШЕ
                         устаревшего»: чтение до правки придержано, чтение
                         после неё идёт сразу (ошибка da7bbb53, круг 3).
                         Требует --delay-seed-response-rule.
      --delay-seed-response-method <M>
                         Ограничить правила --delay-seed-response-rule
                         запросами метода <M> (например, GET). Это страховка:
                         при limit 1 слот задержки уже занят первым совпавшим
                         чтением, и ответ DELETE «Очистить» не придерживается
                         (проверено: гейт красный без флага). Флаг не даёт
                         придержать собственную мутацию сценария при иных
                         лимитах или порядке запросов (ошибка da7bbb53,
                         круг 4).
      --mute-ws-event <s>
                         Не доставлять клиенту серверные WebSocket-сообщения,
                         текст которых содержит <s>: подавляет realtime-эхо
                         собственной мутации, чтобы GUI-сценарий был КРАСНЫМ
                         на дофиксовой сборке (ошибка da7bbb53, круг 4).
                         Разбираются серверные текстовые кадры (RFC 6455, без
                         маски; сжатие в ETN выключено); сообщение решается
                         ЦЕЛИКОМ, поэтому подстрока, разрезанная между
                         кадрами, тоже подавляется. Рукопожатие, ping/pong,
                         close, бинарные кадры и HTTP-трафик не трогаются.
                         После прогона печатается число реально подавленных
                         сообщений и кадров; ноль при объявленном подавлении —
                         stderr «гейт вакуумный» и код 1 (задача 0e4d4f9e).
                         Требует прокси — при одном этом флаге прокси тоже
                         поднимается.
      --fail-seed-path <s>
                         Режим «форвард + подмена статуса»: запросы засеянной
                         сети (сегмент /<networkId>/ в пути или network_id=<id>
                         в query — например, users/me/wallpaper), чей URL
                         содержит <s>, всё равно уходят на сервер как есть
                         (метод не ограничен, эффект мутации в БД сохраняется,
                         serverLog видит их), но клиент получает HTTP 404 (или
                         статус из --fail-seed-status). Проверка поведения
                         интерфейса на отказе сервера (ошибка b213cf60,
                         замечание 5b06611e). Путь без ведущего слеша;
                         подстановки id — как у --delay-seed-path.
      --fail-seed-status <n>
                         Статус подмены для --fail-seed-path (400..599, по
                         умолчанию 404). Без --fail-seed-path допустим только
                         404 (совпадает с дефолтом); прочие статусы без пути —
                         ошибка разбора. 500 — сетевой/серверный отказ, который
                         не является stale-хитом (ошибка 53d21e82).
      --keep             Не удалять каталог стенда после прогона сценария.
  -h, --help             Эта справка.

Требуется собранный сервер (npm -w @etn/server run build) и собранный клиент
(npm -w @etn/client run build). Сценарий запускается дочерним ui-probe.mjs.
Код возврата: код прогона сценария (0 — успех), либо 1/2 при ошибке стенда.
`;

/**
 * Подставить id засеянных сущностей в путь задержки (`--delay-seed-path`).
 *
 * Путь задаётся до прогона, а id мысли известен только после засева — сценарий
 * гонки фокуса конкретной мысли (ошибка 1656ef58) иначе требовал бы ручной
 * подстановки id, и прогон переставал бы быть одной командой. Подстановки те
 * же, что у сценария: `{{networkId}}`, `{{thoughtId}}`, `{{homeId}}`.
 */
export function resolveDelaySeedPath(filter, seed) {
  if (typeof filter !== 'string' || filter === '') return filter;
  if (seed === null || seed === undefined) return filter;
  return filter
    .replaceAll('{{networkId}}', seed.networkId)
    .replaceAll('{{thoughtId}}', seed.thoughtId)
    .replaceAll('{{homeId}}', seed.homeId);
}

/**
 * Разобрать повторяемый `--delay-seed-rule <ms>:<путь>`. Путь обязателен:
 * правило без пути задержало бы все запросы сети и перекрыло следующие
 * (первое совпадение выигрывает).
 */
export function parseDelaySeedRule(value) {
  const at = typeof value === 'string' ? value.indexOf(':') : -1;
  if (at <= 0) throw new Error('--delay-seed-rule требует <ms>:<путь>');
  const delayMs = Number(value.slice(0, at));
  if (!Number.isInteger(delayMs) || delayMs < 0 || delayMs > 600000) {
    throw new Error('--delay-seed-rule: задержка — целое 0..600000 мс');
  }
  const path = value.slice(at + 1);
  if (path === '') throw new Error('--delay-seed-rule: путь обязателен');
  return { delayMs, path };
}

/** Разбор аргументов стенда (ошибка → Error, код возврата 2). */
export function parseArgs(argv) {
  const opts = {
    scenario: null,
    scenarioSeed: null,
    scenarioSeedArgs: [],
    dataFrom: null,
    apiKey: null,
    serverPort: 0,
    cdpPort: 0,
    out: null,
    work: null,
    seed: true,
    seedName: 'GUI-стенд',
    seedTitle: 'Проба стенда',
    seedComment: 'стартовый текст',
    serverLanguage: null,
    delaySeedMs: 0,
    delaySeedPath: '',
    delaySeedRules: [],
    responseSeedRules: [],
    responseSeedLimit: 0,
    responseSeedMethod: '',
    muteWsEvent: '',
    failSeedPath: '',
    failSeedStatus: 404,
    keep: false,
    help: false,
  };
  const need = (value, flag) => {
    if (value === undefined) throw new Error(`аргумент ${flag} требует значения`);
    return value;
  };
  const int = (value, flag) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error(`${flag} требует целое 0..65535`);
    return n;
  };
  const ms = (value, flag) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 0 || n > 600000) {
      throw new Error(`${flag} требует целое 0..600000`);
    }
    return n;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    switch (arg) {
      case '-h':
      case '--help':
        opts.help = true;
        break;
      case '--scenario':
        opts.scenario = path.resolve(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--scenario-seed':
        opts.scenarioSeed = path.resolve(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--scenario-seed-arg':
        opts.scenarioSeedArgs.push(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--data-from':
        opts.dataFrom = path.resolve(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--api-key':
        opts.apiKey = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--server-port':
        opts.serverPort = int(need(argv[i + 1], arg), arg);
        i += 1;
        break;
      case '--cdp-port':
        opts.cdpPort = int(need(argv[i + 1], arg), arg);
        i += 1;
        break;
      case '--out':
        opts.out = path.resolve(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--work':
        opts.work = path.resolve(need(argv[i + 1], arg));
        i += 1;
        break;
      case '--no-seed':
        opts.seed = false;
        break;
      case '--seed-name':
        opts.seedName = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--seed-title':
        opts.seedTitle = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--seed-comment':
        opts.seedComment = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--server-language': {
        // `_` → `-` и нижний регистр: `EN`/`Ru`/`en_US` — тот же язык, что
        // `en`/`ru`/`en-US` (сервер канонизирует тег сам, ADR daab6ac4 §2).
        const tag = normalizeLanguageTag(need(argv[i + 1], arg));
        if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(tag)) {
          throw new Error('--server-language: ожидается языковой тег (ru, en, zh, en-US)');
        }
        opts.serverLanguage = tag;
        i += 1;
        break;
      }
      case '--delay-seed-ms':
        opts.delaySeedMs = ms(need(argv[i + 1], arg), arg);
        i += 1;
        break;
      case '--delay-seed-path':
        opts.delaySeedPath = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--delay-seed-rule':
        opts.delaySeedRules.push(parseDelaySeedRule(need(argv[i + 1], arg)));
        i += 1;
        break;
      case '--delay-seed-response-rule':
        opts.responseSeedRules.push(parseDelaySeedRule(need(argv[i + 1], arg)));
        i += 1;
        break;
      case '--delay-seed-response-limit':
        opts.responseSeedLimit = int(need(argv[i + 1], arg), arg);
        i += 1;
        break;
      case '--delay-seed-response-method': {
        const method = need(argv[i + 1], arg).toUpperCase();
        if (!/^[A-Z]+$/.test(method)) {
          throw new Error('--delay-seed-response-method: ожидается HTTP-метод (например, GET)');
        }
        opts.responseSeedMethod = method;
        i += 1;
        break;
      }
      case '--mute-ws-event':
        opts.muteWsEvent = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--fail-seed-path':
        opts.failSeedPath = need(argv[i + 1], arg);
        i += 1;
        break;
      case '--fail-seed-status': {
        const status = int(need(argv[i + 1], arg), arg);
        if (status < 400 || status > 599) {
          throw new Error('--fail-seed-status требует 400..599');
        }
        opts.failSeedStatus = status;
        i += 1;
        break;
      }
      case '--keep':
        opts.keep = true;
        break;
      default:
        throw new Error(`неизвестный аргумент «${arg}» (справка: --help)`);
    }
  }
  if (opts.failSeedPath === '' && opts.failSeedStatus !== 404) {
    throw new Error('--fail-seed-status требует --fail-seed-path');
  }
  if (opts.responseSeedLimit > 0 && opts.responseSeedRules.length === 0) {
    throw new Error('--delay-seed-response-limit требует --delay-seed-response-rule');
  }
  if (opts.responseSeedMethod !== '' && opts.responseSeedRules.length === 0) {
    throw new Error('--delay-seed-response-method требует --delay-seed-response-rule');
  }
  return opts;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Убрать каталог стенда не роняя прогон. Лок профиля Electron может держаться
 * ещё мгновение после `taskkill` (`EBUSY`/`EPERM` на leveldb) — повторяем с
 * паузой. Уборка НИКОГДА не бросает: её сбой не должен перекрывать код прогона
 * (успешный сценарий обязан вернуть 0). Недоступный каталог оставляем на диске.
 * @returns {Promise<boolean>} true — каталог удалён.
 */
async function removeDirWithRetry(dir, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return true;
    } catch (err) {
      const code = err instanceof Error ? err.code : undefined;
      // Занят/нет прав — дать локену отпустить; прочие ошибки тоже не фатальны.
      if (attempt === attempts - 1) return false;
      if (code !== 'EBUSY' && code !== 'EPERM' && code !== 'ENOTEMPTY' && code !== 'ENOENT') {
        return false;
      }
      await sleep(300);
    }
  }
  return false;
}

/** Свободный TCP-порт (0.0.0.0:0 → системный выбор). */
function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      const port = typeof address === 'object' && address !== null ? address.port : 0;
      server.close(() => resolve(port));
    });
  });
}

/** Погасить процесс и всё его дерево (важно: обёртка порождает Electron). */
function killTree(child) {
  if (child.pid === undefined || child.exitCode !== null || child.killed) return;
  if (process.platform === 'win32') {
    try {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        stdio: 'ignore',
        windowsHide: true,
      });
      return;
    } catch {
      // taskkill недоступен — падать до обычного kill
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // процесс уже умер
  }
}

/** Запустить дочерний процесс node, транслируя его вывод с префиксом. */
function spawnNode(entry, args, { env = {} } = {}) {
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: repoRoot,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  let log = '';
  // stdout отдельно от лога: фикстура печатает JSON с id созданных сущностей,
  // и он должен дойти до сценария как `--var`, не смешавшись с диагностикой.
  let stdout = '';
  const label = `[${path.basename(entry, '.mjs').replace(/\.js$/, '')}]`;
  const sink = (chunk) => {
    const text = chunk.toString();
    log += text;
    process.stdout.write(`${label} ${text}`);
  };
  child.stdout?.on('data', (chunk) => {
    stdout += chunk.toString();
    sink(chunk);
  });
  child.stderr?.on('data', sink);
  return { child, getLog: () => log, getStdout: () => stdout };
}

/**
 * Переменные сценария из stdout фикстуры `--scenario-seed`.
 *
 * Фикстура печатает JSON-объект с id созданных сущностей (прецедент —
 * ui-probe.5768f479-publications-network-switch-seed.mjs); стенд превращает
 * его в `--var имя=значение`, и сценарий подставляет `{{имя}}` без ручного
 * второго запуска. Разбирается ПОСЛЕДНЯЯ строка, валидная как JSON-объект:
 * служебные строки фикстуры разбор не ломают. Подставляются только скаляры —
 * сценарию нужны id, а не деревья; пустые строки пропускаются (в `{{}}`
 * пустое значение — ошибка прогона, а не «нет подстановки»).
 */
export function parseFixtureVars(stdout) {
  const lines = String(stdout ?? '')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let parsed;
    try {
      parsed = JSON.parse(lines[i]);
    } catch {
      continue;
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const vars = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === 'string') {
        if (value !== '') vars[key] = value;
      } else if (typeof value === 'number' || typeof value === 'boolean') {
        vars[key] = String(value);
      }
    }
    return vars;
  }
  return {};
}

/** Ждать готовности HTTP-эндпоинта (health/CDP-version). */
async function waitHttp(url, timeoutMs, isAlive) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) return false;
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // ещё не поднялся
    }
    await sleep(250);
  }
  return false;
}

/** Выполнить REST-запрос к серверу стенда; вернуть развёрнутое `data`. */
async function rest(base, key, method, apiPath, body) {
  const headers = { authorization: `Bearer ${key}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // не-JSON — вернём строкой
  }
  if (!res.ok) {
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  if (parsed !== null && typeof parsed === 'object' && 'data' in parsed) return parsed.data;
  return parsed;
}

/**
 * Канонический вид языкового тега для флага `--server-language`: `_` → `-`
 * (люди пишут `en_US`) и канонизация BCP-47 (`EN` → `en`, `en_us` →
 * `en-US`).
 *
 * Сервер канонизирует тег сам (`Intl.getCanonicalLocales`, ADR daab6ac4 §2),
 * поэтому `EN` и `en`, `Ru` и `ru` — один и тот же язык, `en_us` и `en-US` —
 * тоже. Строгое посимвольное сравнение заказа с ответом давало ложное
 * «сервер проигнорировал язык» на валидном флаге (замечание проверки к
 * c73bcb60: `--server-language EN` падал на ответе «en»).
 */
export function normalizeLanguageTag(tag) {
  if (typeof tag !== 'string') return '';
  const value = tag.trim().replaceAll('_', '-');
  if (value === '') return '';
  try {
    const canonical = Intl.getCanonicalLocales(value);
    if (canonical.length === 1 && typeof canonical[0] === 'string') return canonical[0];
  } catch {
    // Не BCP-47 по мнению ICU — остаётся форма с «-»: мусор отвергнет
    // проверка тега ниже, а спорный подтег — сам сервер (400).
  }
  return value;
}

/** Ключ сверки тегов: канонический вид без учёта регистра. */
function languageKey(tag) {
  return normalizeLanguageTag(tag).toLowerCase();
}

/**
 * Явно задать язык сервера стенда (`--server-language`): `PUT
 * /admin/settings/language` ключом стенда ДО запуска клиента. Ответ сервера
 * сверяется с заказанным тегом в каноническом виде (см.
 * {@link normalizeLanguageTag}) — «сервер проигнорировал язык» не должен
 * давать молчаливый прогон не на том языке (сценарии выбирают тексты
 * ожиданий по фактическому языку интерфейса, решение заказчика 2026-11-10).
 * @returns {Promise<string>} принятый сервером тег (в виде, который он вернул).
 */
export async function applyServerLanguage(base, key, tag) {
  const wanted = normalizeLanguageTag(tag);
  const applied = await rest(base, key, 'PUT', '/admin/settings/language', { language: wanted });
  const value = applied !== null && typeof applied === 'object' ? applied.language : applied;
  if (languageKey(value) !== languageKey(wanted)) {
    throw new Error(
      `--server-language ${tag}: сервер сообщил язык «${value === undefined ? '—' : String(value)}»`,
    );
  }
  return typeof value === 'string' && value !== '' ? value : wanted;
}

/**
 * Дождаться, пока сервер стенда начнёт принимать API-ключ (`GET /me` → 200).
 *
 * `GET /health` отвечает раньше, чем сервер готов к авторизованным запросам:
 * клиент, запущенный сразу после health, успевал отправить `/me` в окно, где
 * ключ ещё не принимался, и получал 401 `malformed_token` — прогон падал на
 * подключении онбординга (ошибка a08eea45, флейк 3 из 12). Стенд ждёт
 * авторизованный ответ ДО запуска клиента: к первому запросу клиента ключ
 * гарантированно действителен.
 *
 * Отказ прикладного уровня (401/403/500) — не «ещё не готов», а битый ключ
 * стенда или чужой сервер: повтор его не исправит, падаем сразу с телом
 * ответа. Повторяются только транспортные отказы (сервер ещё не принимает
 * соединения).
 *
 * @returns {Promise<true>} сервер ответил 200 на `GET /me`.
 */
export async function waitAuthReady(base, key, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  let last = 'нет ответа';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${base}/me`, { headers: { authorization: `Bearer ${key}` } });
      if (res.ok) return true;
      const text = await res.text().catch(() => '');
      throw new Error(
        `сервер отверг ключ стенда: HTTP ${res.status}${text === '' ? '' : ` ${text.slice(0, 300)}`}`,
      );
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('сервер отверг ключ стенда')) throw err;
      last = err instanceof Error ? err.message : String(err);
    }
    await sleep(250);
  }
  throw new Error(`сервер не принимает ключ за ${timeoutMs} мс (${last})`);
}

/** Извлечь API-key из вывода `etn init`. */
export function parseInitKey(log) {
  const match = /etn_[0-9a-fA-F]{16,}/.exec(log);
  if (match === null) throw new Error('не удалось извлечь API-key из вывода etn init');
  return match[0];
}

/**
 * Правила серверного лога из сценария (необязательный верхний ключ
 * `serverLog`: `{ "absent": [<regex>…], "present": [<regex>…],
 * "atMost": [{ "pattern": <regex>, "max": <n> }],
 * "atOnly": [{ "pattern": <regex>, "step": "<имя шага>", "count": <n> }] }`).
 *
 * Это единственный способ честно проверить «в лог не ушёл чужой запрос»:
 * рендерер не видит серверный лог, а шаги сценария работают в странице.
 * Стенд читает правила и проверяет накопленный лог сервера после прогона.
 * `atMost` — верхняя граница числа совпадений: этим проверяется «панель не
 * крутит» (ошибка b213cf60), когда одного «запрещено/обязательно» мало.
 * `atOnly` — at-фильтр времени: правило считает совпадения ТОЛЬКО внутри окна
 * времени указанного шага (метки шага в `report.json` прогона) и требует ровно
 * `count` совпадений (инструкция «Проверить работу субагентом-тестировщиком»:
 * серверные логи стенда читают только за окно шага, задача 5eea6e62).
 *
 * @returns {{absent:string[], present:string[], atMost:Array<{pattern:string, max:number}>, atOnly:Array<{pattern:string, step:string, count:number}>}|null}
 */
export function readScenarioLogRules(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`не удалось прочитать сценарий «${file}»: ${err instanceof Error ? err.message : String(err)}`);
  }
  const rules = parsed?.serverLog;
  if (rules === undefined || rules === null) return null;
  if (typeof rules !== 'object' || Array.isArray(rules)) {
    throw new Error(
      'serverLog: ожидается объект { absent?: string[], present?: string[], atMost?: [{pattern, max}], atOnly?: [{pattern, step, count}] }',
    );
  }
  const list = (value, key) => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item === '')) {
      throw new Error(`serverLog.${key}: ожидается непустой массив строк-регулярок`);
    }
    return value;
  };
  const atMost = rules.atMost === undefined ? [] : rules.atMost;
  if (!Array.isArray(atMost)) {
    throw new Error('serverLog.atMost: ожидается массив { pattern, max }');
  }
  for (const rule of atMost) {
    if (
      typeof rule !== 'object' ||
      rule === null ||
      typeof rule.pattern !== 'string' ||
      rule.pattern === '' ||
      !Number.isInteger(rule.max) ||
      rule.max < 0
    ) {
      throw new Error('serverLog.atMost[]: нужны непустой pattern и целый max ≥ 0');
    }
  }
  const atOnly = rules.atOnly === undefined ? [] : rules.atOnly;
  if (!Array.isArray(atOnly)) {
    throw new Error('serverLog.atOnly: ожидается массив { pattern, step, count }');
  }
  for (const rule of atOnly) {
    if (
      typeof rule !== 'object' ||
      rule === null ||
      typeof rule.pattern !== 'string' ||
      rule.pattern === '' ||
      typeof rule.step !== 'string' ||
      rule.step === '' ||
      !Number.isInteger(rule.count) ||
      rule.count < 0
    ) {
      throw new Error('serverLog.atOnly[]: нужны непустой pattern, непустое step и целый count ≥ 0');
    }
  }
  return {
    absent: list(rules.absent, 'absent'),
    present: list(rules.present, 'present'),
    atMost: atMost.map((rule) => ({ pattern: rule.pattern, max: rule.max })),
    atOnly: atOnly.map((rule) => ({ pattern: rule.pattern, step: rule.step, count: rule.count })),
  };
}

/**
 * Окна времени шагов из `report.json` прогона (`<out>/report.json`): имя шага
 * и метки начала/конца (epoch ms, пишет `ui-probe.mjs` в каждый шаг отчёта).
 * Нужны правилам `serverLog.atOnly`: совпадения считаются только внутри окна
 * указанного шага.
 *
 * @returns {Array<{name:string, startedAtMs:number, endedAtMs:number}>}
 */
export function readReportStepWindows(reportFile) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(reportFile, 'utf8'));
  } catch (err) {
    throw new Error(
      `не удалось прочитать отчёт прогона «${reportFile}»: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const steps = parsed?.steps;
  if (!Array.isArray(steps)) {
    throw new Error(`отчёт прогона «${reportFile}»: нет массива steps`);
  }
  const windows = [];
  for (const step of steps) {
    if (step === null || typeof step !== 'object') continue;
    const name = step.name;
    if (typeof name !== 'string' || name === '') continue;
    const startedAtMs = step.startedAtMs;
    const endedAtMs = step.endedAtMs;
    if (!Number.isFinite(startedAtMs) || !Number.isFinite(endedAtMs)) {
      throw new Error(
        `отчёт прогона «${reportFile}»: у шага «${name}» нет меток времени startedAtMs/endedAtMs`,
      );
    }
    windows.push({ name, startedAtMs, endedAtMs });
  }
  return windows;
}

/**
 * Флаги стенда, объявленные САМИМ сценарием (необязательный верхний ключ
 * `stand`: `{ "muteWsEvent": "<подстрока>" }`).
 *
 * Сценарий, чей гейт держится на подавлении realtime-кадра, не должен зависеть
 * от памяти прогоняющего: генеративный прогон «все сценарии» передаёт только
 * `--scenario` и `--server-language`, и без mute сценарий ложно краснеет
 * (ошибка 5de0d411, сценарий 27f0780a-lock-phantom-clear). Объявление в файле
 * делает запуск самодостаточным; явный флаг CLI применяется раньше и потому
 * перекрывает объявленный.
 *
 * @returns {{muteWsEvent:string}|null}
 */
export function readScenarioStandFlags(file) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch (err) {
    throw new Error(`не удалось прочитать сценарий «${file}»: ${err instanceof Error ? err.message : String(err)}`);
  }
  const stand = parsed?.stand;
  if (stand === undefined || stand === null) return null;
  if (typeof stand !== 'object' || Array.isArray(stand)) {
    throw new Error('stand: ожидается объект { muteWsEvent?: string }');
  }
  for (const key of Object.keys(stand)) {
    if (key !== 'muteWsEvent') throw new Error(`stand.${key}: неизвестный флаг стенда`);
  }
  if (stand.muteWsEvent === undefined) return null;
  if (typeof stand.muteWsEvent !== 'string' || stand.muteWsEvent === '') {
    throw new Error('stand.muteWsEvent: ожидается непустая строка');
  }
  return { muteWsEvent: stand.muteWsEvent };
}

/**
 * Итог проверки объявленного подавления WS (`--mute-ws-event` /
 * `stand.muteWsEvent`): сообщение для отчёта и вердикт вакуумности.
 *
 * Фильтр mute подавляет кадры молча, поэтому без счётчика подстрока с опечаткой
 * или событие, которое не пришло ни разу (клиент не подписан, имя события
 * изменилось), давали бы «зелёный» прогон без самого гейта (задача 0e4d4f9e;
 * общий урок ff5efa1a). Ноль подавленных сообщений при объявленном подавлении —
 * тот же красный обработчик, что у несовпавших правил задержки и подмены.
 *
 * @param {{needle:string, messages:number, frames:number}} stat подстрока и
 *        реально подавленные сообщения/кадры (счётчик прокси)
 * @returns {{ok:boolean, line:string}} ok=false — вакуумный гейт (строка идёт
 *          в stderr, прогон — код 1); ok=true — строка счётчика для stdout
 */
export function muteGateResult(stat) {
  if (stat.messages === 0) {
    return {
      ok: false,
      line: `ui-probe-stand: подавление WS «${stat.needle}» не сработало — гейт вакуумный`,
    };
  }
  return {
    ok: true,
    line:
      `ui-probe-stand: подавление WS «${stat.needle}» сработало` +
      ` (сообщений: ${stat.messages}, кадров: ${stat.frames})`,
  };
}

/**
 * Нарушения правил серверного лога: `absent` — шаблон найден (нельзя),
 * `present` — шаблон не найден (обязан быть), `atMost` — совпадений больше
 * предела ИЛИ не найдено ни одного (вакуумный гейт: опечатка в pattern не
 * должна давать молчаливо зелёный прогон), `atOnly` — в окне времени шага
 * совпадений не ровно `count` ИЛИ шага с таким именем нет в отчёте прогона.
 * Окна шагов (`steps` — `{ name, startedAtMs, endedAtMs }` из report.json)
 * обязательны, если в правилах есть `atOnly`; строка без числового `time` в
 * окно не попадает. Некорректная регулярка — ошибка сценария (код возврата 2),
 * а не «тихий пропуск». Счётчик и первые совпавшие строки — в нарушении: по
 * ним видно, СКОЛЬКО и КАКИЕ запросы нарушили гейт.
 */
export function serverLogViolations(log, rules, steps = null) {
  const violations = [];
  const compile = (pattern) => {
    try {
      return new RegExp(pattern);
    } catch (err) {
      throw new Error(
        `serverLog: некорректное регулярное выражение «${pattern}»: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };
  const lines = log.split('\n');
  for (const pattern of rules.absent ?? []) {
    const matches = lines.filter((line) => compile(pattern).test(line));
    if (matches.length > 0) {
      violations.push({
        kind: 'absent',
        pattern,
        count: matches.length,
        matches: matches.slice(0, 3).map((line) => line.slice(0, 400)),
      });
    }
  }
  for (const pattern of rules.present ?? []) {
    if (!compile(pattern).test(log)) violations.push({ kind: 'present', pattern, count: 0, matches: [] });
  }
  for (const rule of rules.atMost ?? []) {
    const matches = lines.filter((line) => compile(rule.pattern).test(line));
    if (matches.length === 0) {
      // Ноль совпадений — не «в пределах предела», а вакуумный гейт:
      // опечатка в pattern иначе дала бы молчаливо зелёный прогон
      // (замечание верификатора к b213cf60, общий урок ff5efa1a).
      violations.push({
        kind: 'atMost',
        pattern: rule.pattern,
        max: rule.max,
        count: 0,
        matches: [],
      });
    } else if (matches.length > rule.max) {
      violations.push({
        kind: 'atMost',
        pattern: rule.pattern,
        max: rule.max,
        count: matches.length,
        matches: matches.slice(0, 3).map((line) => line.slice(0, 400)),
      });
    }
  }
  const atOnly = rules.atOnly ?? [];
  if (atOnly.length > 0 && !Array.isArray(steps)) {
    throw new Error(
      'serverLog.atOnly: нужны метки времени шагов из отчёта прогона (третий аргумент serverLogViolations)',
    );
  }
  /** Время строки лога (epoch ms из pino `"time"`); не-JSON/без time — null. */
  const lineTime = (line) => {
    try {
      const parsed = JSON.parse(line);
      return typeof parsed?.time === 'number' && Number.isFinite(parsed.time) ? parsed.time : null;
    } catch {
      return null;
    }
  };
  for (const rule of atOnly) {
    const regex = compile(rule.pattern);
    // Окна всех шагов с этим именем: шаги одного прогона идут последовательно,
    // поэтому окна не пересекаются и совпадение считается один раз.
    const windows = (steps ?? []).filter((step) => step?.name === rule.step);
    if (windows.length === 0) {
      // Имени шага нет в отчёте — опечатка в step/шаг не выполнен: гейт
      // вакуумный, это нарушение, а не «ноль совпадений в порядке нормы».
      violations.push({
        kind: 'atOnly',
        pattern: rule.pattern,
        step: rule.step,
        expected: rule.count,
        count: 0,
        matches: [],
        reason: 'step-not-found',
      });
      continue;
    }
    for (const step of windows) {
      if (!Number.isFinite(step?.startedAtMs) || !Number.isFinite(step?.endedAtMs)) {
        throw new Error(`serverLog.atOnly: у шага «${rule.step}» нет меток времени startedAtMs/endedAtMs`);
      }
    }
    const matches = lines.filter((line) => {
      if (!regex.test(line)) return false;
      const time = lineTime(line);
      if (time === null) return false;
      return windows.some((step) => time >= step.startedAtMs && time <= step.endedAtMs);
    });
    if (matches.length !== rule.count) {
      violations.push({
        kind: 'atOnly',
        pattern: rule.pattern,
        step: rule.step,
        expected: rule.count,
        count: matches.length,
        matches: matches.slice(0, 3).map((line) => line.slice(0, 400)),
      });
    }
  }
  return violations;
}

/**
 * Засеять детерминированную пробную сеть: сеть → HOME → мысль с постоянным
 * комментарием (дочерняя HOME, чтобы попасть на холст фокуса).
 * @returns {{networkId:string, networkName:string, homeId:string, thoughtId:string}}
 */
async function seedStand(base, key, opts) {
  const network = await rest(base, key, 'POST', '/networks', { display_name: opts.seedName });
  const networkId = network.id;
  const items = await rest(base, key, 'POST', `/networks/${networkId}/thoughts/query`, { limit: 50 });
  const list = Array.isArray(items) ? items : items.items;
  const home = (list ?? []).find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('в новой сети не найдена корневая мысль HOME');
  const thought = await rest(base, key, 'POST', `/networks/${networkId}/thoughts`, {
    title: opts.seedTitle,
    comment: { body_md: opts.seedComment },
    create_link: { direction: 'parent', target_thought_id: home.id },
  });
  return { networkId, networkName: opts.seedName, homeId: home.id, thoughtId: thought.id };
}

/**
 * Переменные прогона сценария, известные стенду (`--var` раннера): адрес и
 * ключ стенда, засев (`seedTitle`/`seedComment`), id засеянной сети и
 * переменные фикстуры `--scenario-seed`. Переменные фикстуры идут последними:
 * её id — про созданные ею сущности, и для одноимённого ключа они точнее общих
 * id стенда.
 */
export function collectProbeVars(opts, ports, seed, key, fixtureVars = {}) {
  const vars = {
    serverUrl: ports.serverRoot,
    apiKey: key,
    seedTitle: opts.seedTitle,
    seedComment: opts.seedComment,
  };
  if (seed !== null) {
    vars.networkId = seed.networkId;
    vars.networkName = seed.networkName;
    vars.thoughtId = seed.thoughtId;
    vars.homeId = seed.homeId;
  }
  for (const [name, value] of Object.entries(fixtureVars)) vars[name] = value;
  return vars;
}

/**
 * Подставить `{{имя}}` из переменных прогона в строку — общая с раннером
 * реализация `substituteVarsInString` (`ui-probe-scenario.mjs`): `{{text:…}}`
 * не трогается, неизвестное имя остаётся как есть (раннер на нём падает
 * раньше).
 */
export function substituteProbeVars(text, vars) {
  return substituteVarsInString(text, (key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : undefined,
  );
}

/**
 * Правила `serverLog` с подставленными `{{переменные}}`: раннер подставляет
 * переменные во ВСЮ строку сценария — включая имена шагов и шаблоны правил.
 * Подстановка идёт во ВСЕ виды правил (`absent`, `present`, `atMost.pattern`,
 * `atOnly.pattern`, `atOnly.step`): без неё `atOnly.step: "probe-{{networkId}}"`
 * сравнивался бы с сырым именем шага отчёта `probe-<id>` и давал ложный
 * `step-not-found` (замечание верификатора, задача 5eea6e62).
 */
export function resolveLogRuleVars(rules, vars) {
  if (rules === null || rules === undefined) return rules;
  const s = (text) => substituteProbeVars(text, vars);
  return {
    absent: (rules.absent ?? []).map(s),
    present: (rules.present ?? []).map(s),
    atMost: (rules.atMost ?? []).map((rule) => ({ pattern: s(rule.pattern), max: rule.max })),
    atOnly: (rules.atOnly ?? []).map((rule) => ({
      pattern: s(rule.pattern),
      step: s(rule.step),
      count: rule.count,
    })),
  };
}

/** Подтянуть id/ключ/адрес сценарию; собрать команду ui-probe. */
export function buildProbeArgs(opts, ports, seed, key, fixtureVars = {}) {
  const args = [path.join(clientDir, 'scripts', 'ui-probe.mjs')];
  // В интерактивном режиме сценария нет — не подставляем «--scenario null».
  if (opts.scenario !== null) args.push('--scenario', opts.scenario);
  if (opts.out !== null) args.push('--out', opts.out);
  args.push(
    '--port',
    String(ports.cdp),
    '--api',
    ports.apiBase,
    '--api-key',
    key,
    // Стенд всегда поднимает клиент заново на изолированном профиле — это
    // холодный старт: в диагностике таймаутов он назван своим именем, а не
    // «шаг упал» (ошибка af96d388).
    '--cold-start',
  );
  // Подстановки для онбординга и шагов api/селекторов сценария.
  const vars = collectProbeVars(opts, ports, seed, key, fixtureVars);
  for (const [name, value] of Object.entries(vars)) {
    args.push('--var', `${name}=${value}`);
  }
  return args;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(HELP);
    return 0;
  }

  const cliEntry = path.join(serverDir, 'dist', 'cli.js');
  const serverEntry = path.join(serverDir, 'dist', 'index.js');
  if (!existsSync(cliEntry) || !existsSync(serverEntry)) {
    process.stderr.write('ui-probe-stand: нет собранного сервера; выполните npm -w @etn/server run build\n');
    return 1;
  }
  const launcherEntry = path.join(clientDir, 'scripts', 'ui-probe-launch.mjs');

  const stamp = `${Date.now()}-${process.pid}`;
  const work = opts.work ?? path.join(repoRoot, '.tmp', 'ui-stand', stamp);
  const dataDir = path.join(work, 'data');
  const profileDir = path.join(work, 'profile');
  const outDir = opts.out ?? path.join(work, 'out');
  mkdirSync(work, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  opts.out = outDir;

  // Флаги стенда, объявленные сценарием (верхний ключ `stand`, ошибка
  // 5de0d411): гейт не должен ложно краснеть, если прогоняющий не помнит
  // флаг из `description`. Явный флаг CLI уже лежит в opts и перекрывает
  // объявление.
  if (opts.scenario !== null) {
    const declared = readScenarioStandFlags(opts.scenario);
    if (declared !== null && opts.muteWsEvent === '') {
      opts.muteWsEvent = declared.muteWsEvent;
      process.stdout.write(
        `ui-probe-stand: флаги сценария: подавление WS «${declared.muteWsEvent}»\n`,
      );
    }
  }

  const serverPort = opts.serverPort > 0 ? opts.serverPort : await freePort();
  const cdpPort = opts.cdpPort > 0 ? opts.cdpPort : await freePort();
  const serverRoot = `http://127.0.0.1:${serverPort}`;
  const apiBase = `${serverRoot}/api/v1`;

  const children = [];
  /** Прокси задержки/подмены статуса (--delay-seed-ms / --fail-seed-path). */
  let probeProxy = null;
  const stopAll = () => {
    for (const entry of children) killTree(entry.child);
  };
  process.on('SIGINT', () => {
    stopAll();
    process.exitCode = 130;
  });

  try {
    // --- 1. Данные: копия полигона либо свежая инициализация --------------
    let apiKey = opts.apiKey;
    if (opts.dataFrom !== null) {
      if (!existsSync(opts.dataFrom)) throw new Error(`--data-from: каталог не найден: ${opts.dataFrom}`);
      cpSync(opts.dataFrom, dataDir, { recursive: true });
      if (apiKey === null) {
        throw new Error('--data-from требует --api-key (ключ того каталога данных)');
      }
      process.stdout.write(`ui-probe-stand: данные скопированы из ${opts.dataFrom}\n`);
    } else {
      mkdirSync(dataDir, { recursive: true });
      const init = spawnNode(cliEntry, ['init', '--username', 'stand'], {
        env: { ETN_DATA_DIR: dataDir },
      });
      children.push(init);
      const code = await new Promise((resolve) => init.child.on('exit', resolve));
      if (code !== 0) throw new Error(`etn init завершился с кодом ${code}\n${init.getLog()}`);
      apiKey = parseInitKey(init.getLog());
      children.pop();
    }

    // --- 2. Сервер ---------------------------------------------------------
    const server = spawnNode(serverEntry, [], {
      env: { ETN_DATA_DIR: dataDir, ETN_PORT: String(serverPort), ETN_HOST: '127.0.0.1' },
    });
    children.push(server);
    if (!(await waitHttp(`${apiBase}/health`, 30000, () => server.child.exitCode === null))) {
      throw new Error(`сервер не поднялся на порту ${serverPort}\n${server.getLog().slice(-1000)}`);
    }
    // Health не гарантирует приём ключа: клиент холодного старта, запущенный
    // сразу, успевал получить 401 malformed_token и падал на подключении
    // (ошибка a08eea45, флейк 3 из 12). Ждём авторизованный ответ до клиента.
    await waitAuthReady(apiBase, apiKey, 15000);
    process.stdout.write(`ui-probe-stand: сервер готов (${apiBase})\n`);

    // --- 2а. Язык сервера (--server-language) ------------------------------
    // Ставится ДО запуска клиента: клиент читает язык при подключении, поэтому
    // «язык после старта» дал бы прогон не на заказанном языке.
    if (opts.serverLanguage !== null) {
      const accepted = await applyServerLanguage(apiBase, apiKey, opts.serverLanguage);
      process.stdout.write(`ui-probe-stand: язык сервера — ${accepted}\n`);
    }

    // --- 3. Сид пробной сети ----------------------------------------------
    let seed = null;
    if (opts.seed) {
      seed = await seedStand(apiBase, apiKey, opts);
      process.stdout.write(
        `ui-probe-stand: сеть «${seed.networkName}» (${seed.networkId}), мысль ${seed.thoughtId}\n`,
      );
    }

    // --- 3а. Прокси задержки/отказов медленной сети -------------------------
    // Клиент подключается ЧЕРЕЗ прокси, поэтому открытие засеянной сети
    // отвечает медленно, а остальные — быстро: это и есть воспроизведение
    // гонки «поздний ответ openNetwork» (ошибка 58c55bb9). Несколько правил
    // (`--delay-seed-rule`) дают РАЗНУЮ задержку разным путям — так ответ B
    // приходит раньше ответа A (гонка отборов, ошибка 6d78ccab, круг 2).
    // `--fail-seed-path` — «форвард + подмена статуса» (по умолчанию 404,
    // `--fail-seed-status` — например 500): поведение клиента на отказе
    // сервера при живом соединении (ошибки b213cf60, 53d21e82).
    let clientRoot = serverRoot;
    /** Правила в порядке применения (первое совпадение выигрывает). */
    const delayRules = [];
    if (opts.delaySeedMs > 0) {
      // id мысли/сети/дома известны только после засева — подставляем их в
      // путь фильтра (сценарии гонки фокуса одной мысли, ошибка 1656ef58).
      delayRules.push({
        delayMs: opts.delaySeedMs,
        pathFilter: resolveDelaySeedPath(opts.delaySeedPath, seed),
      });
    } else if (opts.delaySeedPath !== '') {
      throw new Error('--delay-seed-path требует --delay-seed-ms');
    }
    for (const rule of opts.delaySeedRules) {
      delayRules.push({
        delayMs: rule.delayMs,
        pathFilter: resolveDelaySeedPath(rule.path, seed),
      });
    }
    /** Задержка ОТВЕТА: запрос уходит сразу, ответ придерживается. */
    const responseRules = opts.responseSeedRules.map((rule) => ({
      delayMs: rule.delayMs,
      pathFilter: resolveDelaySeedPath(rule.path, seed),
      ...(opts.responseSeedMethod === '' ? {} : { method: opts.responseSeedMethod }),
    }));
    const failPath = resolveDelaySeedPath(opts.failSeedPath, seed);
    if (delayRules.length > 0 || responseRules.length > 0 || failPath !== '' || opts.muteWsEvent !== '') {
      if (seed === null && (delayRules.length > 0 || responseRules.length > 0 || failPath !== '')) {
        throw new Error('задержка/подмена статуса требует засеянную сеть (не используйте с --no-seed)');
      }
      probeProxy = await startDelayProxy({
        targetPort: serverPort,
        networkId: seed === null ? '' : seed.networkId,
        rules: delayRules,
        responseRules,
        responseLimit: opts.responseSeedLimit,
        muteWsEvent: opts.muteWsEvent,
        // Без правил задержки (режим только --fail-seed-path) прокси не должен
        // задерживать: иначе дефолт 3000 мс замедлил бы всю сеть.
        delayMs: 0,
        failPath,
        failStatus: opts.failSeedStatus,
        log: (line) => process.stdout.write(`[probe-proxy] ${line}\n`),
      });
      clientRoot = `http://127.0.0.1:${probeProxy.port}`;
      const describe = (rule) =>
        `${rule.delayMs} мс${rule.pathFilter === '' ? ' (все пути)' : ` (путь ${rule.pathFilter})`}` +
        (typeof rule.method === 'string' && rule.method !== '' ? ` [${rule.method}]` : '');
      process.stdout.write(
        `ui-probe-stand: прокси для сети ${seed === null ? '—' : seed.networkId}: ` +
          (delayRules.length > 0
            ? `запрос ${delayRules.map(describe).join(', ')}`
            : 'запрос без задержки') +
          (responseRules.length > 0
            ? `; ответ ${responseRules.map(describe).join(', ')}`
            : '') +
          (failPath === '' ? '' : `; ${opts.failSeedStatus} на путь ${failPath}`) +
          (opts.muteWsEvent === '' ? '' : `; подавление WS «${opts.muteWsEvent}»`) +
          `: ${clientRoot}\n`,
      );
    }

    // --- 3б. Фикстура сценария (--scenario-seed) ---------------------------
    /** Переменные сценария из stdout фикстуры (`{{имя}}` → `--var`). */
    let fixtureVars = {};
    // Прогон должен быть воспроизводим одной командой: фикстура получает
    // каталог данных стенда и id засеянных сущностей, поэтому не нужно
    // вручную поднимать стенд, запускать seed и только потом ui-probe.
    if (opts.scenarioSeed !== null) {
      if (seed === null) {
        throw new Error('--scenario-seed требует засеянную сеть (не используйте с --no-seed)');
      }
      const fixture = spawnNode(opts.scenarioSeed, [
        '--data-dir',
        dataDir,
        '--network-id',
        seed.networkId,
        '--center-id',
        seed.thoughtId,
        '--api',
        apiBase,
        '--api-key',
        apiKey,
        ...opts.scenarioSeedArgs,
      ]);
      children.push(fixture);
      const code = await new Promise((resolve) => fixture.child.on('exit', resolve));
      children.pop();
      if (code !== 0) {
        throw new Error(
          `фикстура сценария завершилась с кодом ${code}\n${fixture.getLog().slice(-1500)}`,
        );
      }
      fixtureVars = parseFixtureVars(fixture.getStdout());
    }

    // --- 4. Скрытый клиент -------------------------------------------------
    const launcher = spawnNode(launcherEntry, ['--port', String(cdpPort), '--profile', profileDir]);
    children.push(launcher);
    if (
      !(await waitHttp(`http://127.0.0.1:${cdpPort}/json/version`, 60000, () => launcher.child.exitCode === null))
    ) {
      throw new Error(`скрытый клиент не поднял CDP на порту ${cdpPort}\n${launcher.getLog().slice(-1000)}`);
    }
    process.stdout.write(`ui-probe-stand: клиент готов (CDP http://127.0.0.1:${cdpPort})\n`);

    // Онбординг (переменная serverUrl) идёт через прокси задержки, шаги `api`
    // — напрямую: служебные проверки не должны ждать медленную сеть.
    const standPorts = { cdp: cdpPort, apiBase, serverRoot: clientRoot };
    const probeArgs = buildProbeArgs(opts, standPorts, seed, apiKey, fixtureVars);

    // --- 5а. Прогон сценария ----------------------------------------------
    if (opts.scenario !== null) {
      const probe = spawnNode(probeArgs[0], probeArgs.slice(1));
      children.push(probe);
      let code = await new Promise((resolve) => probe.child.on('exit', resolve));
      // Правила серверного лога из сценария (`serverLog`): «чужой запрос не
      // ушёл» проверяется по логу сервера — рендерер его не видит.
      if (code === 0) {
        const rawRules = readScenarioLogRules(opts.scenario);
        if (rawRules !== null) {
          // Раннер подставляет переменные прогона во всю строку сценария
          // (включая имена шагов и шаблоны), поэтому правила проверяются в том
          // же виде — иначе atOnly.step «probe-{{networkId}}» не находит шаг
          // «probe-<id>» в отчёте прогона (задача 5eea6e62).
          const rules = resolveLogRuleVars(
            rawRules,
            collectProbeVars(opts, standPorts, seed, apiKey, fixtureVars),
          );
          // Правилам atOnly нужны окна времени шагов прогона (`report.json`
          // пишет ui-probe.mjs в --out); без них правило не проверить.
          const stepWindows =
            (rules.atOnly?.length ?? 0) > 0
              ? readReportStepWindows(path.join(opts.out, 'report.json'))
              : null;
          const violations = serverLogViolations(server.getLog(), rules, stepWindows);
          for (const violation of violations) {
            const label =
              violation.kind === 'absent'
                ? 'найдено запрещённое'
                : violation.kind === 'atMost'
                  ? violation.count === 0
                    ? 'шаблон не совпал ни разу — гейт вакуумный'
                    : `превышен предел ${violation.max}`
                  : violation.kind === 'atOnly'
                    ? violation.reason === 'step-not-found'
                      ? `шаг «${violation.step}» не найден в отчёте прогона — гейт вакуумный`
                      : `в окне шага «${violation.step}» совпадений ${violation.count}, ожидалось ${violation.expected}`
                    : 'не найдено обязательное';
            process.stderr.write(
              `ui-probe-stand: серверный лог — ${label} «${violation.pattern}»` +
                (violation.count > 0 && violation.kind !== 'atOnly'
                  ? ` (строк: ${violation.count})`
                  : '') +
                '\n',
            );
            for (const line of violation.matches ?? []) {
              process.stderr.write(`  ${line}\n`);
            }
          }
          if (violations.length > 0) {
            process.stderr.write('ui-probe-stand: прогон провален по правилам serverLog\n');
            code = 1;
          } else {
            // Счётчик на успехе: видно, сколько совпадений реально дал каждый
            // atMost-шаблон (иначе «зелёный» не отличить от вакуумного), и что
            // atOnly-правило сработало ровно ожиданное число раз в окне шага.
            const atMostReport = (rules.atMost ?? [])
              .map((rule) => {
                const count = server
                  .getLog()
                  .split('\n')
                  .filter((line) => new RegExp(rule.pattern).test(line)).length;
                return `${count}/${rule.max}`;
              })
              .join(', ');
            const atOnlyReport = (rules.atOnly ?? [])
              .map((rule) => `${rule.count}/${rule.count} @ ${rule.step}`)
              .join(', ');
            const summary = [
              atMostReport === '' ? '' : `atMost: ${atMostReport}`,
              atOnlyReport === '' ? '' : `atOnly: ${atOnlyReport}`,
            ].filter((part) => part !== '');
            process.stdout.write(
              'ui-probe-stand: серверный лог соответствует правилам сценария' +
                (summary.length === 0 ? '' : ` (${summary.join('; ')})`) +
                '\n',
            );
          }
        }
      }
      // Правило с опечаткой в пути молча отключило бы задержку, и гейт стал бы
      // вакуумным: прогон «зелёный» без единого задержанного запроса
      // (замечание верификатора к ff5efa1a). Каждое правило обязано сработать
      // хотя бы раз — иначе это ошибка стенда, а не результат сценария.
      if (probeProxy !== null) {
        if (delayRules.length > 0) {
          const counts = probeProxy.delayedByRule();
          const vacuous = delayRules.filter((_rule, index) => (counts[index] ?? 0) === 0);
          for (const rule of vacuous) {
            process.stderr.write(
              `ui-probe-stand: правило задержки «${
                rule.pathFilter === '' ? 'все пути' : rule.pathFilter
              }» не совпало ни с одним запросом — задержка не сработала, гейт вакуумный\n`,
            );
          }
          if (vacuous.length > 0) code = 1;
          else {
            process.stdout.write(
              `ui-probe-stand: задержка сработала по всем правилам (${counts.join('/')})\n`,
            );
          }
        }
        // Задержка ОТВЕТА: правило, не совпавшее ни разу, — тоже вакуумный
        // гейт. Иначе сценарий дедупликации in-flight GET (ddcb8e84) стал бы
        // «зелёным» без единого придержанного ответа, т.е. без самой гонки.
        if (responseRules.length > 0) {
          const counts = probeProxy.delayedResponseByRule();
          const vacuous = responseRules.filter((_rule, index) => (counts[index] ?? 0) === 0);
          for (const rule of vacuous) {
            process.stderr.write(
              `ui-probe-stand: правило задержки ответа «${
                rule.pathFilter === '' ? 'все пути' : rule.pathFilter
              }» не совпало ни с одним запросом — задержка ответа не сработала, гейт вакуумный\n`,
            );
          }
          if (vacuous.length > 0) code = 1;
          else {
            process.stdout.write(
              `ui-probe-stand: задержка ответа сработала по всем правилам (${counts.join('/')})\n`,
            );
          }
        }
        // Та же защита для подмены статуса: опечатка в пути не должна давать
        // «зелёный» прогон, в котором ни один ответ не был подменён (ошибка
        // b213cf60; общий урок ff5efa1a).
        if (failPath !== '') {
          const injected = probeProxy.failedCount();
          if (injected === 0) {
            process.stderr.write(
              `ui-probe-stand: правило --fail-seed-path «${failPath}» не совпало ни с одним запросом — подмена не сработала, гейт вакуумный\n`,
            );
            code = 1;
          } else {
            process.stdout.write(
              `ui-probe-stand: подмена HTTP ${opts.failSeedStatus} сработала (запросов: ${injected})\n`,
            );
          }
        }
        // Объявленное подавление WS обязано сработать: подстрока с опечаткой
        // или событие, не пришедшее ни разу, делают гейт вакуумным — прогон
        // краснеет тем же обработчиком, что задержки и подмена (0e4d4f9e).
        if (opts.muteWsEvent !== '') {
          const mute = muteGateResult({
            needle: opts.muteWsEvent,
            messages: probeProxy.mutedCount(opts.muteWsEvent),
            frames: probeProxy.mutedFrames(opts.muteWsEvent),
          });
          if (mute.ok) {
            process.stdout.write(`${mute.line}\n`);
          } else {
            process.stderr.write(`${mute.line}\n`);
            code = 1;
          }
        }
      }
      process.stdout.write(
        `ui-probe-stand: сценарий завершён (код ${code}); стенд в ${work}\n`,
      );
      return code ?? 1;
    }

    // --- 5б. Интерактивный стенд ------------------------------------------
    const printable = probeArgs.filter((arg) => arg != null);
    process.stdout.write(
      'ui-probe-stand: стенд поднят. Прогон сценария:\n' +
        `  node ${printable.map((arg) => (arg.includes(' ') ? JSON.stringify(arg) : arg)).join(' ')}\n` +
        `ui-probe-stand: каталог стенда ${work}\n` +
        'ui-probe-stand: Ctrl+C — остановить стенд.\n',
    );
    await new Promise((resolve) => {
      process.on('SIGINT', resolve);
      launcher.child.on('exit', resolve);
    });
    return 0;
  } finally {
    stopAll();
    if (probeProxy !== null) {
      await probeProxy.close().catch(() => undefined);
    }
    if (opts.scenario !== null && !opts.keep) {
      // Уборка не должна перекрывать код прогона: лок профиля после taskkill
      // может держаться ещё мгновение (EBUSY) — повторяем, но не бросаем.
      const removed = await removeDirWithRetry(work);
      if (!removed) {
        process.stderr.write(
          `ui-probe-stand: временный каталог занят, оставлен: ${work}\n`,
        );
      }
    }
  }
}

// Запуск только при прямом вызове (импорт из тестов не должен поднимать стенд).
const invokedScript = process.argv[1];
if (invokedScript !== undefined && path.resolve(invokedScript) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`ui-probe-stand: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 2;
    });
}