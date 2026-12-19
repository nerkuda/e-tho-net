#!/usr/bin/env node
/**
 * Фикстура GUI-сценария A3 задачи 4c1d1fa6 («Прыжок в строку поиска карты и
 * длинная панель», сценарий 7087dec5).
 *
 * Стенд засеивает сеть (HOME + мысль «Проба стенда»). Скрипт добавляет 40
 * однотипных мыслей «Проба A3 NN» под мысль стенда: поиск по слову «Проба»
 * даёт длинную выдачу (десятки строк), у которой зона результатов обязана
 * прокручиваться, а панель — не выходить за границы холста.
 *
 * Все запросы — REST напрямую (мимо прокси задержки). Скрипт идемпотентен:
 * повторный запуск переиспользует мысли по заголовку. Печатает JSON-переменные
 * сценария (`{"longHits":"40"}`).
 */
import path from 'node:path';

const TITLE_PREFIX = 'Проба A3';
const COUNT = 40;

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

/** Список из ответа query (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.4c1d1fa6-search-row-seed.mjs ' +
        '--data-dir <dir> --network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const required of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (opts[required] === undefined) throw new Error(`не задан --${required}`);
  }
  assertIsolatedDataDir(opts.dataDir);

  const existing = new Set();
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
    });
    const items = listOf(page);
    for (const item of items) existing.add(item.title);
    if (items.length < 100) break;
  }

  let created = 0;
  for (let i = 1; i <= COUNT; i += 1) {
    const title = `${TITLE_PREFIX} ${String(i).padStart(2, '0')}`;
    if (existing.has(title)) continue;
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title,
      comment: { body_md: `Строка длинной выдачи сценария 7087dec5: ${title}.` },
      create_link: { direction: 'parent', target_thought_id: opts.centerId },
    });
    created += 1;
  }

  process.stdout.write(
    `{"longHits":"${COUNT}","created":"${created}"}\n`,
  );
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(
      `ui-probe-seed 4c1d1fa6: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
