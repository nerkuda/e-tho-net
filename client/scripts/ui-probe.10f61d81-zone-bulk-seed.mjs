#!/usr/bin/env node
/**
 * Фикстура GUI-стендов задачи 10f61d81 «Команды „Добавить все к выделению“ и
 * „Удалить все из выделения“ в контекстном меню зоны карты» (версия 0.17.2).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и центральную мысль — она
 * становится фокусом карты. Скрипт готовит зоны вокруг фокуса:
 *
 *  • `--mode small` (сценарий `e0acdfe2` «Зона: добавить/удалить всё»):
 *      – родители фокуса: HOME + два созданных родителя (3);
 *      – родственники: пусто (HOME не имеет других детей);
 *      – потомки: 4 созданных ребёнка.
 *    Так в одном прогоне есть и наполненная зона, и ПУСТАЯ зона, и зона, где
 *    ничего не выделено.
 *
 *  • `--mode large` (сценарий `4e226f47` «Зона: большая зона и отбор»):
 *      – потомки фокуса: 120 (> VIEW_PAGE_SIZE = 100, две страницы прогона);
 *      – внетиповые отборы мысли фокуса:
 *          «ZoneBulkChildren» — AST `parents eq $thought`: 120 мыслей, две
 *          страницы прогона (100 + 20);
 *          «ZoneBulkParents» — AST `children eq $thought`: 1 мысль (HOME) —
 *          доказательство, что команда берёт результат ОТБОРА, а не сырых
 *          потомков.
 *
 * Имена отборов — ЛАТИНИЦА без пробелов: путь прогона содержит `name_key`, и
 * стенд адресует задержку правилом `--delay-seed-rule` по подстроке пути.
 *
 * Скрипт идемпотентен: мысли ищутся по точным заголовкам, отборы — по точным
 * именам; повторный запуск на том же каталоге дублей не создаёт. Работает
 * только в каталоге `.tmp/` — живые данные и полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.10f61d81-zone-bulk-seed.mjs \
 *     --data-dir <dir> --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_… --mode small|large
 *
 * Печатает JSON: { mode, parents, children, siblings, views: { … } }.
 */
import path from 'node:path';

/** Заголовки создаваемых мыслей: префикс задачи + зона + номер. */
const TITLE = 'ZB 10f61d81';
const PARENT_TITLES = [`${TITLE} родитель 1`, `${TITLE} родитель 2`];
const CHILD_TITLES = Array.from({ length: 4 }, (_, index) => `${TITLE} потомок ${index + 1}`);
/** Сколько потомков у фокуса в режиме «большая зона» (> VIEW_PAGE_SIZE = 100). */
const LARGE_CHILD_COUNT = 120;
const LARGE_CHILD_TITLE = (index) => `${TITLE} большой потомок ${index}`;

const VIEW_CHILDREN = 'ZoneBulkChildren';
const VIEW_PARENTS = 'ZoneBulkParents';

/** AST-лист структурного условия — ровно форма «Родитель = $thought». */
function astLeaf(kind) {
  return JSON.stringify({
    version: 1,
    filter: {
      op: 'and',
      children: [{ entity: { kind }, operator: 'eq', value: '$thought' }],
    },
  });
}

/**
 * `parents eq $thought` — мысли, у которых фокус в родителях: ДЕТИ фокуса;
 * `children eq $thought` — РОДИТЕЛИ фокуса (в стенде HOME — один родитель).
 */
const VIEW_DEFINITIONS = [
  { name: VIEW_CHILDREN, definition: astLeaf('parents') },
  { name: VIEW_PARENTS, definition: astLeaf('children') },
];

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
      case '--mode':
        opts.mode = need();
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

/** Все мысли стенда — карта «точный заголовок → мысль» (по страницам 100). */
async function thoughtTitles(opts) {
  const items = [];
  for (let offset = 0; offset < 2000; offset += 100) {
    const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
      limit: 100,
      offset,
    });
    const batch = Array.isArray(page) ? page : (page.items ?? []);
    items.push(...batch);
    if (batch.length < 100) break;
  }
  return new Map(items.map((item) => [item.title, item]));
}

/** Создать отсутствующую мысль; `link` — `create_link` при создании. */
async function ensureThought(opts, titles, title, link) {
  const existing = titles.get(title);
  if (existing !== undefined) return existing;
  const created = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    ...(link === undefined ? {} : { create_link: link }),
  });
  titles.set(title, created);
  return created;
}

/** Собственные внетиповые отборы мысли фокуса. */
async function ownViews(opts) {
  const page = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${opts.centerId}/views`,
  );
  return Array.isArray(page) ? page : (page.items ?? []);
}

/** Довести отбор до целевого определения; вернуть id. */
async function ensureView(opts, basePath, existing, spec) {
  const found = existing.find((view) => view.name === spec.name);
  if (found === undefined) {
    const created = await rest(opts, 'POST', basePath, {
      name: spec.name,
      definition: spec.definition,
    });
    existing.push(created);
    return created.id;
  }
  if (found.definition !== spec.definition) {
    await rest(opts, 'PATCH', `${basePath}/${found.id}`, { definition: spec.definition });
  }
  return found.id;
}

/** Число живых соседей фокуса в направлении — контроль полноты фикстуры. */
async function neighborCount(opts, dir) {
  const page = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${opts.centerId}/neighbors?dir=${dir}&limit=500&show_trash=false`,
  );
  if (Array.isArray(page)) return page.length;
  return page.total ?? (page.items ?? []).length;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.10f61d81-zone-bulk-seed.mjs --data-dir <dir> ' +
        '--network-id <uuid> --center-id <uuid> --api <url> --api-key <key> --mode small|large\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey', 'mode']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  if (opts.mode !== 'small' && opts.mode !== 'large') {
    throw new Error('--mode: ожидается small или large');
  }
  assertIsolatedDataDir(opts.dataDir);

  const titles = await thoughtTitles(opts);
  const children = [];
  const parents = [];

  if (opts.mode === 'small') {
    // Родители фокуса: создаём мысль, у которой центр — ребёнок.
    for (const title of PARENT_TITLES) {
      const parent = await ensureThought(opts, titles, title, {
        direction: 'child',
        target_thought_id: opts.centerId,
      });
      parents.push(parent.id);
    }
    for (const title of CHILD_TITLES) {
      const child = await ensureThought(opts, titles, title, {
        direction: 'parent',
        target_thought_id: opts.centerId,
      });
      children.push(child.id);
    }
  } else {
    for (let index = 1; index <= LARGE_CHILD_COUNT; index += 1) {
      const child = await ensureThought(opts, titles, LARGE_CHILD_TITLE(index), {
        direction: 'parent',
        target_thought_id: opts.centerId,
      });
      children.push(child.id);
    }
  }

  // Отборы нужны только большому сценарию (большая зона + режим отбора).
  const views = {};
  if (opts.mode === 'large') {
    const base = `/networks/${opts.networkId}/thoughts/${opts.centerId}/views`;
    const own = await ownViews(opts);
    for (const spec of VIEW_DEFINITIONS) {
      views[spec.name] = await ensureView(opts, base, own, spec);
    }
  }

  const counts = {
    parents: await neighborCount(opts, 'parents'),
    children: await neighborCount(opts, 'children'),
    siblings: await neighborCount(opts, 'siblings'),
  };
  if (opts.mode === 'small') {
    if (counts.parents !== 3 || counts.children !== 4 || counts.siblings !== 0) {
      throw new Error(
        `фикстура small разошлась: родители ${counts.parents}/3, потомки ${counts.children}/4, ` +
          `родственники ${counts.siblings}/0`,
      );
    }
  } else if (counts.children < LARGE_CHILD_COUNT) {
    throw new Error(`фикстура large неполная: потомков ${counts.children}/${LARGE_CHILD_COUNT}`);
  }

  process.stdout.write(
    `${JSON.stringify({
      mode: opts.mode,
      parents: counts.parents,
      children: counts.children,
      siblings: counts.siblings,
      createdParents: parents.length,
      createdChildren: children.length,
      views,
    })}\n`,
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.10f61d81-zone-bulk-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
