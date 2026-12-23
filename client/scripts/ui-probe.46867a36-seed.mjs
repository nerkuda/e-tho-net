#!/usr/bin/env node
/**
 * Фикстура GUI-сценария ошибки 46867a36
 * (`ui-probe.46867a36-metadata-refresh.scenario.json`):
 *  • мысль-цель «Metadata target 46867a36» под HOME — открывается кликом по
 *    облачку и правится локально (заголовок) для проверки вкладки «Метаданные».
 *
 * Идемпотентна: находит сущность по исходному или сохранённому заголовку и
 * возвращает исходное название, иначе повторный прогон разъедется с ожиданиями.
 * Печатает JSON `{ targetId }`.
 */
import path from 'node:path';

const TITLE = 'Metadata target 46867a36';
const SAVED_TITLE = 'Metadata saved 46867a36';

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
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
    const err = new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
    err.status = res.status;
    err.text = text;
    throw err;
  }
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

function asList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function findThoughtByTitle(opts, title) {
  for (let offset = 0; ; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
      keywords: title,
    });
    const items = asList(page);
    const hit = items.find((t) => t.title === title);
    if (hit) return hit;
    if (items.length < 100) return null;
  }
}

async function main(argv) {
  const opts = parseArgs(argv);
  for (const required of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (opts[required] === undefined) throw new Error(`не задан --${required}`);
  }
  assertIsolatedDataDir(opts.dataDir);

  // HOME сети: целевую мысль вешаем на HOME, чтобы она была в зоне фокуса.
  const homePage = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 50,
  });
  const home = asList(homePage).find((t) => t.is_root === true || t.title === 'HOME');
  if (!home) throw new Error('в сети не найдена корневая мысль HOME');

  let target =
    (await findThoughtByTitle(opts, TITLE)) ?? (await findThoughtByTitle(opts, SAVED_TITLE));
  if (!target) {
    target = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: TITLE,
      create_link: { direction: 'parent', target_thought_id: home.id },
    });
  } else if (target.title !== TITLE) {
    target = await rest(
      opts,
      'PATCH',
      `/networks/${opts.networkId}/thoughts/${target.id}`,
      { title: TITLE },
    );
  }

  process.stdout.write(JSON.stringify({ targetId: target.id }) + '\n');
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code ?? 0),
  (err) => {
    process.stderr.write(String(err?.stack ?? err) + '\n');
    process.exit(1);
  },
);
