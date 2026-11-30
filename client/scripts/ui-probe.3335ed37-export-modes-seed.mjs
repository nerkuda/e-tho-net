#!/usr/bin/env node
/**
 * Фикстура GUI-сценария `ui-probe.3335ed37-markdown-export-modes`
 * (задача 3335ed37, ошибка 03705143).
 *
 * Готовит публикацию «ЭКСПОРТ-ПРОБА» с одной мыслью «Экспорт-проба» под HOME:
 * заголовок публикации — рецепт по ключевому слову, поэтому документ не пустой
 * и оба режима markdown-экспорта дают читаемый файл. Идемпотентна: сущности
 * находятся по названию, повторный прогон на том же стенде ничего не дублирует.
 *
 * Запуск стендом:
 *   node client/scripts/ui-probe-stand.mjs \
 *     --scenario client/scripts/ui-probe.3335ed37-markdown-export-modes.scenario.json \
 *     --scenario-seed client/scripts/ui-probe.3335ed37-export-modes-seed.mjs
 *
 * Печатает JSON: { pubId }.
 */
import path from 'node:path';

const PUB_TITLE = 'ЭКСПОРТ-ПРОБА';
const THOUGHT_TITLE = 'Экспорт-проба';
const RECIPE = {
  keywords: THOUGHT_TITLE,
  keyword_scope: ['title'],
  sort: 'alpha',
  order: 'asc',
};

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

/** Список из ответа `sendList` (массив или `{ items }`). */
function listOf(page) {
  if (Array.isArray(page)) return page;
  return Array.isArray(page?.items) ? page.items : [];
}

function assertIsolatedDataDir(dataDir) {
  if (!`${dataDir}${path.sep}`.includes(`${path.sep}.tmp${path.sep}`)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Найти мысль по заголовку среди первых 100 (стенд маленький). */
async function findThought(opts, title) {
  const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 100,
  });
  return listOf(page).find((item) => item.title === title) ?? null;
}

async function ensureThought(opts) {
  const existing = await findThought(opts, THOUGHT_TITLE);
  if (existing !== null) return existing;
  const home = await findThought(opts, 'HOME');
  if (home === null) throw new Error('в сети не найдена корневая мысль HOME');
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title: THOUGHT_TITLE,
    comment: { body_md: 'Текст публикации для пробы экспорта в Markdown.' },
    create_link: { direction: 'parent', target_thought_id: home.id },
  });
}

async function ensurePublication(opts) {
  const found = listOf(
    await rest(opts, 'GET', `/networks/${opts.networkId}/publications?limit=200`),
  ).filter((item) => item.title === PUB_TITLE);
  if (found.length > 1) {
    throw new Error(`в сети ${opts.networkId} ${found.length} публикаций «${PUB_TITLE}»`);
  }
  if (found.length === 1) return found[0];
  return rest(opts, 'POST', `/networks/${opts.networkId}/publications`, {
    title: PUB_TITLE,
    title_recipe: RECIPE,
  });
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.3335ed37-export-modes-seed.mjs ' +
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

  await ensureThought(opts);
  const publication = await ensurePublication(opts);
  process.stdout.write(`${JSON.stringify({ pubId: publication.id })}\n`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.3335ed37-export-modes-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
