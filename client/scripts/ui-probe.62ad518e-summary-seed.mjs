#!/usr/bin/env node
/**
 * Фикстура GUI-сценария задачи 62ad518e (приклеенная строка итогов и кнопка
 * «Вниз» на экране «Структуры»).
 *
 * Стенд засеивает сеть (HOME + дочерняя мысль «Проба стенда»). Скрипт
 * достраивает 105 сирот с детерминированными заголовками `Orphan 62ad518e 001`
 * … `105`: пустой отбор «Структур» (HOME + сироты) даёт 106 корней, первая
 * страница — 100 строк (листание «Показать ещё» догружает шесть оставшихся).
 *
 * Скрипт идемпотентен: повторный запуск переиспользует сирот по заголовку.
 * Все запросы — REST напрямую (мимо прокси). Последняя строка stdout —
 * JSON-объект переменных сценария (`{{noMatchKeyword}}`, `{{orphanCount}}`,
 * `{{totalRoots}}`, `{{firstPageCount}}`, `{{lastOrphanTitle}}`).
 */
import path from 'node:path';

const ORPHAN_PREFIX = 'Orphan 62ad518e ';
const ORPHAN_COUNT = 105;
const PAGE_SIZE = 100;
/** Слово, которого нет ни в одной мысли стенда: отбор обязан дать ноль строк. */
const NO_MATCH_KEYWORD = 'zzzznomatch62ad518e';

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

/** Все корни (HOME + сироты) пустого отбора «Структур», постранично. */
async function listRoots(opts) {
  const out = [];
  let offset = 0;
  for (;;) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: PAGE_SIZE,
      offset,
    });
    const items = listOf(page);
    out.push(...items);
    if (items.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return out;
}

function orphanTitle(index) {
  return `${ORPHAN_PREFIX}${String(index).padStart(3, '0')}`;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.62ad518e-summary-seed.mjs ' +
        '--data-dir <dir> --network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  const roots = await listRoots(opts);
  const existing = new Set(roots.map((item) => item.title));
  let created = 0;
  for (let i = 1; i <= ORPHAN_COUNT; i += 1) {
    const title = orphanTitle(i);
    if (existing.has(title)) continue;
    await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title,
      comment: { body_md: `Сирота стенда «Структур» (62ad518e): ${title}` },
    });
    existing.add(title);
    created += 1;
  }

  const after = await listRoots(opts);
  const lastOrphanTitle = orphanTitle(ORPHAN_COUNT);
  process.stdout.write(
    `ui-probe-seed 62ad518e: корней ${after.length}, сирот создано ${created}, ` +
      `последняя сирота «${lastOrphanTitle}»\n`,
  );
  // Переменные сценария: стенд разбирает последнюю JSON-строку stdout.
  process.stdout.write(
    `${JSON.stringify({
      noMatchKeyword: NO_MATCH_KEYWORD,
      orphanCount: ORPHAN_COUNT,
      totalRoots: after.length,
      firstPageCount: PAGE_SIZE,
      lastOrphanTitle,
    })}\n`,
  );
  return 0;
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    process.stderr.write(
      `ui-probe-seed 62ad518e: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  });
