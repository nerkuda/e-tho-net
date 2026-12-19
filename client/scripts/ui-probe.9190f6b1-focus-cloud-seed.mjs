#!/usr/bin/env node
/**
 * Сид GUI-сценария ошибки 9190f6b1 «Мысль в фокусе пропадает после изменения её
 * отбора».
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль — она становится
 * фокусом сценария. Скрипт готовит:
 *   - двух детей фокуса («Ребёнок 9190f6b1 1/2») — состав режима «Потомки» и
 *     типового отбора;
 *   - собственный тип фокуса «Type9190f6b1» (у засеянной мысли типа нет);
 *   - внетиповой отбор мысли «Parents9190f6b1» — AST-лист `children eq
 *     $thought` (родители фокуса: в стенде HOME, одна строка) — первый режим
 *     полосы, смена состава нижней зоны;
 *   - типовой отбор «Children9190f6b1» на типе фокуса — AST-лист `parents eq
 *     $thought` (дети фокуса; сценарий создаёт третьего ребёнка через api —
 *     realtime-обновление результата отбора).
 *
 * Имена — ЛАТИНИЦА без пробелов: сценарий ищет кнопки полосы по тексту.
 * Все запросы — REST напрямую (фикстура стенда идёт мимо прокси).
 * Скрипт ИДЕМПОТЕНТЕН: повторный запуск на том же стенде переиспользует детей и
 * отборы по точным названиям и правит определение, только если оно разошлось.
 *
 * Использование:
 *   node client/scripts/ui-probe.9190f6b1-focus-cloud-seed.mjs \
 *     --data-dir .tmp/stand/data --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { networkId, focusId, typeId, views: { parents, children } }.
 */
import path from 'node:path';

const CHILD_TITLES = ['Ребёнок 9190f6b1 1', 'Ребёнок 9190f6b1 2'];
const FOCUS_TYPE_NAME = 'Type9190f6b1';
const VIEW_PARENTS = 'Parents9190f6b1';
const VIEW_CHILDREN = 'Children9190f6b1';

/** AST-лист структурного условия — форма «Родитель = $thought» и обратная. */
function astLeaf(kind, value) {
  return JSON.stringify({
    version: 1,
    filter: {
      op: 'and',
      children: [{ entity: { kind }, operator: 'eq', value }],
    },
  });
}

// `parents eq $thought` — мысли, у которых фокус в родителях: ДЕТИ фокуса;
// `children eq $thought` — РОДИТЕЛИ фокуса (в стенде HOME, короткий ответ).
const VIEW_DEFINITIONS = {
  own: [{ name: VIEW_PARENTS, definition: astLeaf('children', '$thought') }],
  typed: [{ name: VIEW_CHILDREN, definition: astLeaf('parents', '$thought') }],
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

function assertIsolatedDataDir(dataDir) {
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Дети мысли (актуальные, без корзины). */
async function childrenOf(opts, thoughtId) {
  const page = await rest(
    opts,
    'GET',
    `/networks/${opts.networkId}/thoughts/${thoughtId}/neighbors?dir=children&limit=200&show_trash=false`,
  );
  return Array.isArray(page) ? page : (page.items ?? []);
}

/** Создать ребёнка фокуса (идемпотентно по точному заголовку). */
async function ensureChild(opts, parentId, title, knownChildren) {
  const found = knownChildren.find((item) => item.title === title);
  if (found !== undefined) return found;
  const created = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    parent_id: parentId,
  });
  knownChildren.push(created);
  return created;
}

/** Собственные внетиповые отборы мысли (без эффективного набора). */
async function ownViews(opts) {
  const page = await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${opts.centerId}/views`);
  return Array.isArray(page) ? page : (page.items ?? []);
}

/** Типовые отборы типа фокуса (без эффективного набора). */
async function typeViews(opts, typeId) {
  const page = await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types/${typeId}/views`);
  return Array.isArray(page) ? page : (page.items ?? []);
}

/**
 * Свой тип для мысли фокуса: у засеянной стендом мысли `type_id` пуст, а
 * типовой отбор создаётся только на типе. Тип заводится под корневым и
 * назначается фокусу — идемпотентно по имени и по текущему `type_id`.
 */
async function ensureFocusType(opts) {
  const types = await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types`);
  const list = Array.isArray(types) ? types : (types.items ?? []);
  let found = list.find((type) => type.name === FOCUS_TYPE_NAME);
  if (found === undefined) {
    const root = list.find((type) => type.is_root === true);
    found = await rest(opts, 'POST', `/networks/${opts.networkId}/thought-types`, {
      name: FOCUS_TYPE_NAME,
      parent_id: root === undefined ? null : root.id,
    });
  }
  const focus = await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${opts.centerId}`);
  if (focus.type_id !== found.id) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${opts.centerId}`, {
      type_id: found.id,
    });
  }
  return found.id;
}

/** Довести отбор до целевого определения: создать недостающий, поправить разошедшийся. */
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

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.9190f6b1-focus-cloud-seed.mjs ' +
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

  // 1. Дети фокуса: режим «Потомки» и типовой отбор дают хотя бы две строки.
  const children = await childrenOf(opts, opts.centerId);
  for (const title of CHILD_TITLES) await ensureChild(opts, opts.centerId, title, children);
  const childrenTotal = (await childrenOf(opts, opts.centerId)).length;
  if (childrenTotal < CHILD_TITLES.length) {
    throw new Error(`у фокуса ${childrenTotal} детей, ожидалось не меньше ${CHILD_TITLES.length}`);
  }

  // 2. Внетиповой отбор мысли — родители фокуса (HOME).
  const ownBase = `/networks/${opts.networkId}/thoughts/${opts.centerId}/views`;
  const own = await ownViews(opts);
  const ids = {};
  for (const spec of VIEW_DEFINITIONS.own) ids[spec.name] = await ensureView(opts, ownBase, own, spec);

  // 3. Типовой отбор на типе фокуса — дети фокуса (второй режим полосы).
  const typeId = await ensureFocusType(opts);
  const typeBase = `/networks/${opts.networkId}/thought-types/${typeId}/views`;
  const typed = await typeViews(opts, typeId);
  for (const spec of VIEW_DEFINITIONS.typed) {
    ids[spec.name] = await ensureView(opts, typeBase, typed, spec);
  }

  process.stdout.write(
    `${JSON.stringify({
      networkId: opts.networkId,
      focusId: opts.centerId,
      typeId,
      views: { parents: ids[VIEW_PARENTS], children: ids[VIEW_CHILDREN] },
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
      `ui-probe.9190f6b1-focus-cloud-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
