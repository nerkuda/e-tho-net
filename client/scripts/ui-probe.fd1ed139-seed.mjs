#!/usr/bin/env node
/**
 * Фикстура GUI-сценария задачи fd1ed139 (глобальные переходы «Перейти в
 * комментарий» / «Перейти к дневнику текущей мысли»).
 *
 * Стенд засеивает сеть: HOME + мысль `{{thoughtId}}` с постоянным комментарием
 * `{{seedComment}}` (дочерняя HOME). Скрипт добавляет этой мысли одну
 * хронологическую запись за сегодня — без неё нельзя отличить непустой
 * дневник от пустого (у HOME записей нет: на нём сценарий проверяет пустую
 * таблицу).
 *
 * Все запросы — REST напрямую (мимо прокси задержки). Скрипт идемпотентен:
 * повторный запуск переиспользует запись по заголовку.
 */
import path from 'node:path';

const RECORD_TITLE = 'fd1ed139 diary record';
const RECORD_BODY = 'fd1ed139 diary record body';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      opts.help = true;
      continue;
    }
    const need = () => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`аргумент ${arg} требует значения`);
      i += 1;
      return value;
    };
    switch (arg) {
      case '--data-dir':
        opts.dataDir = path.resolve(need());
        break;
      case '--network-id':
        opts.networkId = need();
        break;
      case '--center-id':
        opts.centerId = need();
        break;
      case '--api':
        opts.api = need().replace(/\/$/, '');
        break;
      case '--api-key':
        opts.apiKey = need();
        break;
      default:
        throw new Error(`неизвестный аргумент «${arg}»`);
    }
  }
  return opts;
}

async function rest(opts, method, apiPath, body) {
  const headers = { authorization: `Bearer ${opts.apiKey}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${opts.api}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // не-JSON — оставим строкой для диагностики
  }
  if (!res.ok) {
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Список из ответа `sendList` (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

/** Полдень сегодняшнего дня — запись видна в дневнике текущей даты. */
function todayNoonIso() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0, 0).toISOString();
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.fd1ed139-seed.mjs ' +
        '--data-dir <dir> --network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  const comments = listOf(
    await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${opts.centerId}/comments`),
  );
  const existing = comments.find(
    (item) => item.kind === 'chronological' && item.title === RECORD_TITLE,
  );
  const iso = todayNoonIso();
  const record =
    existing ??
    (await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/${opts.centerId}/comments`, {
      kind: 'chronological',
      title: RECORD_TITLE,
      body_md: RECORD_BODY,
      valid_from: iso,
      valid_to: iso,
    }));

  process.stdout.write(
    JSON.stringify({
      diaryRecordId: record.id,
      diaryRecordTitle: RECORD_TITLE,
    }),
  );
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(`ui-probe-seed fd1ed139: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  });
