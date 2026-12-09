#!/usr/bin/env node
/**
 * Фикстура GUI-стенда задачи 2028c5e8 «Мини-граф: показ неактуальных и
 * корзины по сетевым настройкам» (версия 0.17.2).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну центральную мысль.
 * Этот скрипт строит вокруг центра три строки свойств с разными состояниями:
 *  • P1 «неактивные» — два ребра: мысль-сосед неактуальна (`active = false`,
 *    связь активна) и живая мысль с неактивной связью (`active = false` у
 *    связи). При выключенной настройке неактуальных на графе нет ни пилюль,
 *    ни рёбер; при включённой — обе пилюли и оба ребра;
 *  • P2 «корзина-ребро» — шарик из трёх мыслей: две живые связи и одна
 *    помеченная на удаление. Метка корзины ребра и метка свёрнутого шарика
 *    обязаны появляться/исчезать вместе с настройкой корзины;
 *  • P3 «корзина-мысль» — живая связь с мыслью, помеченной на удаление:
 *    пилюля блёклая с меткой корзины при включённой настройке и скрыта при
 *    выключенной.
 *
 * Скрипт идемпотентен на свежем каталоге стенда: свойства ищутся по точным
 * именам, мысли по точным заголовкам, повторные PUT не создают дублей, а
 * состояния связей/мыслей переустанавливаются теми же PATCH.
 *
 * Скрипт отказывается работать вне каталога `.tmp/` — живые данные
 * пользователя и полигон он не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.2028c5e8-seed.mjs \
 *     --data-dir .tmp/2028c5e8/stand/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON фикстуры: id мыслей и связей, ключи шарика, ожидаемые числа
 * DOM для сценария.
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

const TITLE = 'V 2028c5e8';

/** Свойства P1–P3: имя строки карточки = name_forward / name_reverse. */
const PROPERTIES = {
  inactive: { forward: 'V-неактивные-исходит', reverse: 'V-неактивные-входит' },
  trashedLink: { forward: 'V-корзина-ребро-исходит', reverse: 'V-корзина-ребро-входит' },
  trashedThought: { forward: 'V-корзина-мысль-исходит', reverse: 'V-корзина-мысль-входит' },
};

const TITLES = {
  liveA: `${TITLE} живая A`,
  liveB: `${TITLE} живая B`,
  inactiveThought: `${TITLE} неактивная мысль`,
  inactiveLinkTarget: `${TITLE} живая-мысль-с-неактивной-связью`,
  trashedThought: `${TITLE} помеченная мысль`,
  trashedLinkTarget: `${TITLE} живая-мысль-с-помеченной-связью`,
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
      'node client/scripts/ui-probe.2028c5e8-seed.mjs --data-dir <dir> --network-id <uuid> ' +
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

  const ids = {
    liveA: await ensureThought(opts, titles, TITLES.liveA),
    liveB: await ensureThought(opts, titles, TITLES.liveB),
    inactiveThought: await ensureThought(opts, titles, TITLES.inactiveThought),
    inactiveLinkTarget: await ensureThought(opts, titles, TITLES.inactiveLinkTarget),
    trashedThought: await ensureThought(opts, titles, TITLES.trashedThought),
    trashedLinkTarget: await ensureThought(opts, titles, TITLES.trashedLinkTarget),
  };

  // Значения свойств. PUT — SET-семантика: повтор не плодит дубли.
  const put = (thoughtId, forward, value) =>
    rest(
      opts,
      'PUT',
      `/networks/${opts.networkId}/thoughts/${thoughtId}/properties/${encodeURIComponent(forward)}`,
      { value },
    );

  await put(opts.centerId, PROPERTIES.inactive.forward, [
    ids.inactiveThought,
    ids.inactiveLinkTarget,
  ]);
  await put(opts.centerId, PROPERTIES.trashedLink.forward, [
    ids.liveA,
    ids.liveB,
    ids.trashedLinkTarget,
  ]);
  await put(opts.centerId, PROPERTIES.trashedThought.forward, [ids.trashedThought]);

  // Id рёбер — из БД стенда (сразу после PUT).
  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  let linkIds;
  try {
    const byTarget = (targetId) => {
      const row = db
        .prepare(
          `SELECT id FROM links
           WHERE source_id = ? AND target_id = ? AND deleted = 0
           ORDER BY created_at, id LIMIT 1`,
        )
        .get(opts.centerId, targetId);
      if (row === undefined) {
        throw new Error(`связь центра с мыслью ${targetId} не найдена в БД стенда`);
      }
      return row.id;
    };
    linkIds = {
      inactive: byTarget(ids.inactiveLinkTarget),
      trashedLink: byTarget(ids.trashedLinkTarget),
    };
    const total = db
      .prepare('SELECT COUNT(*) AS n FROM links WHERE source_id = ? AND deleted = 0')
      .get(opts.centerId).n;
    if (total !== 6) {
      throw new Error(`фикстура неполная: рёбер центра ${total}/6 — поднимите свежий стенд`);
    }
  } finally {
    db.close();
  }

  // Состояния фикстуры: неактивная мысль, неактивная связь, помеченная мысль,
  // помеченная связь. Повторный прогон возвращает то же состояние.
  const patch = (apiPath, body) => rest(opts, 'PATCH', `/networks/${opts.networkId}${apiPath}`, body);
  await patch(`/thoughts/${ids.inactiveThought}`, { active: false });
  await patch(`/thoughts/${ids.trashedThought}`, { marked_for_deletion: true });
  await patch(`/links/${linkIds.inactive}`, { active: false });
  await patch(`/links/${linkIds.trashedLink}`, { marked_for_deletion: true });

  const ballKey = `${propertyIds.trashedLink}|out`;
  process.stdout.write(
    `${JSON.stringify({
      ...ids,
      ...linkIds,
      ballKey,
      ballNode: `group:${ballKey}`,
      keyInactive: PROPERTIES.inactive.forward,
      keyTrashedLink: PROPERTIES.trashedLink.forward,
      keyTrashedThought: PROPERTIES.trashedThought.forward,
      // Умолчания клиента: неактуальные скрыты, корзина показана. Центр —
      // дочерняя HOME, поэтому структурный родитель всегда на графе.
      expectedDefaultNodes: 6,
      expectedDefaultClouds: 6,
      expectedDefaultEdges: 5,
      expectedDefaultNeighbours: 5,
      expectedDefaultDim: 1,
      expectedDefaultEdgeTrashBadges: 1,
      expectedBallThoughts: 3,
      // Шарик свёрнут (все настройки по умолчанию): центр + HOME + P3.
      expectedCollapsedNodes: 3,
      expectedCollapsedEdges: 2,
      // Корзина выключена (шарик свёрнут): центр + HOME, одно ребро HOME.
      expectedNoTrashBallNodes: 2,
      expectedNoTrashBallEdges: 1,
      expectedNoTrashBallThoughts: 2,
      expectedNoTrashBallNeighbours: 3,
      // Неактуальные включены (шарик развёрнут, корзина включена).
      expectedInactiveNodes: 8,
      expectedInactiveEdges: 7,
      expectedInactiveNeighbours: 7,
      expectedInactiveDim: 2,
      // Обе настройки выключены, шарик развёрнут: две живые мысли шарика.
      expectedNoneNodes: 4,
      expectedNoneEdges: 3,
      expectedNoneNeighbours: 3,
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
      `ui-probe.2028c5e8-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
