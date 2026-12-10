#!/usr/bin/env node
/**
 * Фикстура GUI-стенда задачи 107e53d1 (T3 «Мини-граф: отрисовка шариков,
 * взаимодействие и команда восстановления», ТП 32e63179).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну центральную мысль.
 * Этот скрипт строит вокруг центра граф сценариев S1/S2/S3/S4/S6:
 *  • пять свойств-связей A–E (POST /properties создаёт парный тип связи):
 *    A — одна живая связь; B — две (плюс отдельная мысль для внешнего
 *    добавления в S6); C и E — по две, причём X входит в оба шарика;
 *    D — две встречные связи к одной мысли (разные строки карточки);
 *  • десять структурных потомков (сценарий S3: 10+ потомков не собираются
 *    в шарик) — штатным REST `create_link`;
 *  • посторонняя мысль для S6 (её изменение не должно перерисовывать граф).
 *
 * Две связи на одну и ту же мысль в одной строке карточки сервер запрещает
 * (UNIQUE живых троек `source_id,target_id,type_id`), поэтому «две связи на X»
 * из текста S4 реализованы как X + вторая мысль в шариках C и E: проверяются
 * уникальность скрытой мысли и её видимость через второй развёрнутый шарик.
 *
 * Скрипт идемпотентен на свежем каталоге стенда: если свойства уже есть,
 * мысли ищутся по точным заголовкам, повторные PUT не создают дублей. Стенд с
 * чужими/частичными данными громко отвергается.
 *
 * Скрипт отказывается работать вне каталога `.tmp/` — живые данные
 * пользователя и полигон он не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.107e53d1-seed.mjs \
 *     --data-dir .tmp/107e53d1/stand/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON фикстуры: id мыслей, ключи шариков, id связи для корзины,
 * ожидаемые числа DOM.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** `better-sqlite3` клиентского workspace собран под Electron; берём серверный. */
function loadSqlite() {
  const serverCopy = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'server',
    'node_modules',
    'better-sqlite3',
  );
  try {
    return require(serverCopy);
  } catch {
    return require('better-sqlite3');
  }
}

const Database = loadSqlite();

const TITLE = 'T3 107e53d1';
const STRUCTURAL_TOTAL = 10;

/** Свойства A–E: имя строки карточки = name_forward / name_reverse. */
const PROPERTIES = {
  a: { forward: 'T3-A-исходит', reverse: 'T3-A-входит' },
  b: { forward: 'T3-B-исходит', reverse: 'T3-B-входит' },
  c: { forward: 'T3-C-исходит', reverse: 'T3-C-входит' },
  d: { forward: 'T3-D-исходит', reverse: 'T3-D-входит' },
  e: { forward: 'T3-E-исходит', reverse: 'T3-E-входит' },
};

/** Свойство F — два входящих ребра (сторона «входит», флаг --incoming-ball). */
const PROPERTY_F = { forward: 'T3-F-исходит', reverse: 'T3-F-входит' };

const TITLES = {
  a: `${TITLE} A`,
  b1: `${TITLE} B1`,
  b2: `${TITLE} B2`,
  bAdd: `${TITLE} B-добавка`,
  c: `${TITLE} C`,
  d: `${TITLE} D`,
  e: `${TITLE} E`,
  x: `${TITLE} X`,
  unrelated: `${TITLE} посторонняя`,
  f1: `${TITLE} F1`,
  f2: `${TITLE} F2`,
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
      case '--incoming-ball':
        // Круг 10.12.2026: добавить строку «входит» с двумя мыслями — шарик
        // со стороной `in` (стрелка смотрит в центр).
        opts.incomingBall = true;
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
  if (!`${dataDir}${path.sep}`.includes(`${path.sep}.tmp${path.sep}`)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

/** Реестр свойств стенда — карта «display-имя строки → id». */
async function propertyRegistry(opts) {
  const registry = await rest(opts, 'GET', `/networks/${opts.networkId}/properties`);
  const items = Array.isArray(registry) ? registry : (registry.items ?? []);
  return new Map(items.map((item) => [item.name, item]));
}

/** Все мысли стенда — карта «точный заголовок → id». */
async function thoughtTitles(opts) {
  const page = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, {
    limit: 100,
  });
  const items = Array.isArray(page) ? page : (page.items ?? []);
  return new Map(items.map((item) => [item.title, item.id]));
}

/** Создать отсутствующее свойство-связь; вернуть id реестровой записи. */
async function ensureProperty(opts, registry, def) {
  const existing = registry.get(def.forward);
  if (existing !== undefined) return existing.id;
  await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
    name: def.forward,
    value_type: 'link',
    name_forward: def.forward,
    name_reverse: def.reverse,
  });
  const next = await propertyRegistry(opts);
  const created = next.get(def.forward);
  if (created === undefined) {
    throw new Error(`свойство ${def.forward} не появилось в реестре после POST`);
  }
  return created.id;
}

/** Создать отсутствующую мысль по точному заголовку; вернуть id. */
async function ensureThought(opts, titles, title, extra = {}) {
  const existing = titles.get(title);
  if (existing !== undefined) return existing;
  const thought = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
    title,
    ...extra,
  });
  titles.set(title, thought.id);
  return thought.id;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.107e53d1-seed.mjs --data-dir <dir> --network-id <uuid> ' +
        '--center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  let registry = await propertyRegistry(opts);
  const titles = await thoughtTitles(opts);

  const propertyIds = {};
  for (const [key, def] of Object.entries(PROPERTIES)) {
    propertyIds[key] = await ensureProperty(opts, registry, def);
    registry = await propertyRegistry(opts);
  }
  if (opts.incomingBall === true) {
    propertyIds.f = await ensureProperty(opts, registry, PROPERTY_F);
    registry = await propertyRegistry(opts);
  }

  const ids = {
    a: await ensureThought(opts, titles, TITLES.a),
    b1: await ensureThought(opts, titles, TITLES.b1),
    b2: await ensureThought(opts, titles, TITLES.b2),
    bAdd: await ensureThought(opts, titles, TITLES.bAdd),
    c: await ensureThought(opts, titles, TITLES.c),
    d: await ensureThought(opts, titles, TITLES.d),
    e: await ensureThought(opts, titles, TITLES.e),
    x: await ensureThought(opts, titles, TITLES.x),
    unrelated: await ensureThought(opts, titles, TITLES.unrelated),
  };
  if (opts.incomingBall === true) {
    ids.f1 = await ensureThought(opts, titles, TITLES.f1);
    ids.f2 = await ensureThought(opts, titles, TITLES.f2);
  }

  // Десять структурных потомков: создаются штатным create_link (на первом
  // создаётся шаблон ребра), повторный прогон переиспользует мысли по заголовку.
  const structuralIds = [];
  for (let index = 1; index <= STRUCTURAL_TOTAL; index += 1) {
    const title = `${TITLE} структурный ${index}`;
    const id = await ensureThought(opts, titles, title, {
      create_link: { direction: 'parent', target_thought_id: opts.centerId },
    });
    structuralIds.push(id);
  }

  // Значения свойств. PUT — SET-семантика: повтор не плодит дубли.
  const put = (thoughtId, forward, value) =>
    rest(
      opts,
      'PUT',
      `/networks/${opts.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(forward)}`,
      { value },
    );

  await put(opts.centerId, PROPERTIES.a.forward, [ids.a]);
  await put(opts.centerId, PROPERTIES.b.forward, [ids.b1, ids.b2]);
  await put(opts.centerId, PROPERTIES.c.forward, [ids.x, ids.c]);
  await put(opts.centerId, PROPERTIES.d.forward, [ids.d]);
  await put(opts.centerId, PROPERTIES.e.forward, [ids.x, ids.e]);
  // Встречная связь D: у D-мысли своё исходящее ребро к центру — на карточке
  // центра оно отдельной строкой «(входящие)», шарика D нет.
  await put(ids.d, PROPERTIES.d.forward, [opts.centerId]);
  // Флаг круга 10.12.2026: две входящие связи одного свойства — шарик со
  // стороной `in`, у свёрнутого стрелка смотрит в центр.
  if (opts.incomingBall === true) {
    await put(ids.f1, PROPERTY_F.forward, [opts.centerId]);
    await put(ids.f2, PROPERTY_F.forward, [opts.centerId]);
  }

  // Фактическое состояние — из БД стенда: 18 исходящих + 2 входящих = 20
  // рёбер; с --incoming-ball входящих на две больше.
  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  let b1LinkId;
  try {
    const outgoing = db
      .prepare('SELECT COUNT(*) AS n FROM links WHERE source_id = ? AND deleted = 0')
      .get(opts.centerId).n;
    const incoming = db
      .prepare(
        `SELECT COUNT(*) AS n FROM links
         WHERE target_id = ? AND source_id <> ? AND deleted = 0`,
      )
      .get(opts.centerId, opts.centerId).n;
    b1LinkId = db
      .prepare(
        'SELECT id FROM links WHERE source_id = ? AND target_id = ? AND deleted = 0 LIMIT 1',
      )
      .get(opts.centerId, ids.b1)?.id;
    const expectedIncoming = opts.incomingBall === true ? 4 : 2;
    if (outgoing !== 18 || incoming !== expectedIncoming) {
      throw new Error(
        `фикстура неполная: исходящих ${outgoing}/18, входящих ${incoming}/${expectedIncoming} — поднимите свежий стенд`,
      );
    }
    if (b1LinkId === undefined) {
      throw new Error('связь B1 не найдена в БД стенда — нечем проверять корзину S6');
    }
  } finally {
    db.close();
  }

  process.stdout.write(
    `${JSON.stringify({
      ...ids,
      b1LinkId,
      ballKeyB: `${propertyIds.b}|out`,
      ballNodeB: `group:${propertyIds.b}|out`,
      ballKeyC: `${propertyIds.c}|out`,
      ballNodeC: `group:${propertyIds.c}|out`,
      ballKeyE: `${propertyIds.e}|out`,
      ballNodeE: `group:${propertyIds.e}|out`,
      ...(opts.incomingBall === true
        ? {
            ballKeyF: `${propertyIds.f}|in`,
            ballNodeF: `group:${propertyIds.f}|in`,
            keyF: PROPERTY_F.forward,
          }
        : {}),
      keyA: PROPERTIES.a.forward,
      keyB: PROPERTIES.b.forward,
      keyC: PROPERTIES.c.forward,
      keyD: PROPERTIES.d.forward,
      keyE: PROPERTIES.e.forward,
      expectedNodes: opts.incomingBall === true ? 24 : 21,
      expectedClouds: opts.incomingBall === true ? 22 : 20,
      expectedEdges: opts.incomingBall === true ? 22 : 20,
      expectedLabels: 3,
      expectedBalls: opts.incomingBall === true ? 4 : 3,
      expectedNeighbours: opts.incomingBall === true ? 20 : 18,
    })}\n`,
  );
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(`ui-probe.107e53d1-seed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
