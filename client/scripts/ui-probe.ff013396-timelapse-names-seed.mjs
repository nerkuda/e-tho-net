#!/usr/bin/env node
/**
 * Сид GUI-сценария волны 16 (задача ff013396, решение 7a6e7cdd): имена над
 * мини-облачками по экранной ширине облачка против настроек схемы, раскладка
 * без перекрытий, «всегда с именем» (наведение, открытая мысль, отбор).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль «Проба стенда»
 * (сегодня). Этот скрипт раскладывает историю на три дня (дни A, B и C сценария):
 *
 *   * 2026-11-01 — дневниковая запись HOME (самая ранняя дата появления;
 *     диапазон таймлапса начинается здесь);
 *   * 2026-12-05 (день A) — 22 мысли под префиксом «Волна 16 »:
 *       - активный хаб «Волна 16 хаб 10» (10 дочерних связей → ширина 80 px);
 *       - активный хаб «Волна 16 хаб 5» (5 дочерних связей → ширина 60 px);
 *       - неактуальная мысль «Волна 16 неактивная» (неактуальна с 2026-11-01);
 *       - мысль с длинным названием «Волна 16 очень длинное название…»;
 *       - мысль для поиска «Волна 16 мысль поиска names16search»;
 *       - две обычные мысли и 15 детей хабов (ширина 40 px).
 *     Вместе с HOME в кадре дня A — 23 мысли (22 активных + 1 неактуальная).
 *   * 2026-12-06 (день B, средний зум) — 40 хабов «Х1…Х40» 4-соседней сеткой
 *     8×5 (степень 2–4, ширина облачка 40 px); вместе с днём A — 63 мысли.
 *   * 2026-12-07 (день C) — две обычные мысли «Волна 16 день C 1/2»; всего
 *     65 мыслей кадра.
 *
 * Все 64 исторические мысли создаются штатным REST (хабы дня A и мысли без
 * рёбер), дети хабов — с шаблонным структурным ребром (`create_link`), хабы
 * дня B — пакетной операцией REST `link_parents` (рёбра сетки). Даты истории
 * переписываются в изолированной БД стенда. Скрипт идемпотентен: видит точное
 * число мыслей «Волна 16 » и возвращает id; частичную фикстуру отвергает.
 * Отказывается работать вне каталога `.tmp/` — живые данные пользователя и
 * полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.ff013396-timelapse-names-seed.mjs \
 *     --data-dir .tmp/ff013396/names16/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { homeId, hub10Id, hub5Id, inactiveId, longId, searchId,
 * dayA, dayACount, dayB, dayBCount, dayC, dayCCount }.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** `better-sqlite3` клиентского workspace собран под Electron — берём серверную копию. */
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

const HOME_DIARY = '2026-11-01T10:00:00.000Z';
const ACTUALITY_OFF = '2026-11-01T10:00:00.000Z';
const DAY_A = '2026-12-05T10:00:00.000Z';
const DAY_B = '2026-12-06T10:00:00.000Z';
const DAY_C = '2026-12-07T10:00:00.000Z';

const PREFIX = 'Волна 16 ';
const HUB10_TITLE = 'Волна 16 хаб 10';
const HUB5_TITLE = 'Волна 16 хаб 5';
const INACTIVE_TITLE = 'Волна 16 неактивная';
const LONG_TITLE =
  'Волна 16 очень длинное название мысли для проверки обрезки подписи по настройке';
const SEARCH_TITLE = 'Волна 16 мысль поиска names16search';
const PLAIN_TITLES = ['Волна 16 обычная 1', 'Волна 16 обычная 2'];
const HUB10_CHILDREN = 10;
const HUB5_CHILDREN = 5;
/**
 * День B (средний зум, ревизия 12): сетка 8×5 из 40 хабов «Х1…Х40» (4-соседние
 * связи, степень 2–4, ширина 40 графовых px; короткие названия ≈12–18 px).
 * На среднем зуме 0.23 при minNameWidthPx 8 нарисовано 41 имя: 39 хабов в
 * кадре (36 показаны, 3 подавлены по collision, 1 — Х8 — чуть ниже кадра) и
 * видимые мысли дня A. Связи сетки создаются пакетной операцией REST
 * `link_parents`.
 */
const GRID_COLS = 8;
const GRID_ROWS = 5;
const MID_HUBS = GRID_COLS * GRID_ROWS;
const MID_HUB_TITLE_PREFIX = 'Х';
const DAY_C_TITLES = ['Волна 16 день C 1', 'Волна 16 день C 2'];

function childTitle(hubTitle, index) {
  return `${hubTitle} связь ${index}`;
}

function midHubTitle(index) {
  return `${MID_HUB_TITLE_PREFIX}${index}`;
}


const DAY_A_TITLES = [
  HUB10_TITLE,
  HUB5_TITLE,
  INACTIVE_TITLE,
  LONG_TITLE,
  SEARCH_TITLE,
  ...PLAIN_TITLES,
  ...Array.from({ length: HUB10_CHILDREN }, (_, i) => childTitle(HUB10_TITLE, i + 1)),
  ...Array.from({ length: HUB5_CHILDREN }, (_, i) => childTitle(HUB5_TITLE, i + 1)),
];
const DAY_B_TITLES = Array.from({ length: MID_HUBS }, (_, h) => midHubTitle(h + 1));

/**
 * Рёбра сетки дня B: 4-соседние (вправо/вниз), степени 2–4; облачко ширины 40
 * графовых px. Возвращает пары индексов [parent, child] (parent < child).
 */
function midGridPairs() {
  const pairs = [];
  const at = (row, col) => row * GRID_COLS + col;
  for (let row = 0; row < GRID_ROWS; row += 1) {
    for (let col = 0; col < GRID_COLS; col += 1) {
      const index = at(row, col);
      if (col + 1 < GRID_COLS) pairs.push([index, at(row, col + 1)]);
      if (row + 1 < GRID_ROWS) pairs.push([Math.min(index, at(row + 1, col)), Math.max(index, at(row + 1, col))]);
    }
  }
  return pairs;
}
const EXPECTED_TITLES = [...DAY_A_TITLES, ...DAY_B_TITLES, ...DAY_C_TITLES];
const TOTAL_CREATED = EXPECTED_TITLES.length;
const DAY_A_COUNT = DAY_A_TITLES.length + 1; // + HOME
const DAY_B_COUNT = DAY_A_COUNT + DAY_B_TITLES.length;
const DAY_C_COUNT = DAY_B_COUNT + DAY_C_TITLES.length;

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

async function ensureDiaryRecord(opts, ownerId, bodyMd, iso) {
  const comments = await rest(opts, 'GET', `/networks/${opts.networkId}/thoughts/${ownerId}/comments`);
  const list = Array.isArray(comments) ? comments : (comments?.items ?? []);
  const existing = list.find(
    (comment) =>
      comment.kind === 'chronological' &&
      comment.body_md === bodyMd &&
      comment.valid_from === iso &&
      comment.valid_to === iso,
  );
  if (existing !== undefined) return existing;
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/${ownerId}/comments`, {
    kind: 'chronological',
    body_md: bodyMd,
    valid_from: iso,
    valid_to: iso,
  });
}

function fixtureVars(ids) {
  return {
    homeId: ids.homeId,
    hub10Id: ids.hub10Id,
    hub5Id: ids.hub5Id,
    inactiveId: ids.inactiveId,
    longId: ids.longId,
    searchId: ids.searchId,
    dayA: '2026-12-05',
    dayACount: String(DAY_A_COUNT),
    dayB: '2026-12-06',
    dayBCount: String(DAY_B_COUNT),
    dayC: '2026-12-07',
    dayCCount: String(DAY_C_COUNT),
  };
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.ff013396-timelapse-names-seed.mjs --data-dir <dir> ' +
        '--network-id <uuid> --center-id <uuid> --api <url> --api-key <key>\n',
    );
    return 0;
  }
  for (const key of ['dataDir', 'networkId', 'centerId', 'api', 'apiKey']) {
    if (typeof opts[key] !== 'string' || opts[key] === '') {
      throw new Error(`не задан --${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`);
    }
  }
  assertIsolatedDataDir(opts.dataDir);

  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  try {
    const existing = db
      .prepare(`SELECT id, title FROM thoughts WHERE deleted = 0 AND (title LIKE '${PREFIX}%' OR title LIKE '${MID_HUB_TITLE_PREFIX}%')`)
      .all();
    if (existing.length > 0) {
      if (existing.length !== TOTAL_CREATED) {
        throw new Error(
          `фикстура неполная: мыслей «${PREFIX}» ${existing.length}/${TOTAL_CREATED} — поднимите свежий стенд`,
        );
      }
      const byTitle = new Map(existing.map((row) => [row.title, row.id]));
      const ids = {
        hub10Id: byTitle.get(HUB10_TITLE),
        hub5Id: byTitle.get(HUB5_TITLE),
        inactiveId: byTitle.get(INACTIVE_TITLE),
        longId: byTitle.get(LONG_TITLE),
        searchId: byTitle.get(SEARCH_TITLE),
        homeId: db
          .prepare("SELECT id FROM thoughts WHERE deleted = 0 AND title = 'HOME' AND is_root = 1 LIMIT 1")
          .get()?.id,
      };
      if (Object.values(ids).some((id) => !id)) {
        throw new Error('фикстура неполная: не найдены HOME или опорные мысли «Волна 16 »');
      }
      process.stdout.write(`${JSON.stringify(fixtureVars(ids))}\n`);
      return 0;
    }

    const home = db
      .prepare("SELECT id FROM thoughts WHERE deleted = 0 AND title = 'HOME' AND is_root = 1 LIMIT 1")
      .get();
    if (home === undefined) throw new Error('HOME-мысль не найдена в сети стенда');
    const templateThought = db
      .prepare('SELECT id FROM thoughts WHERE id = ? AND deleted = 0 LIMIT 1')
      .get(opts.centerId);
    if (templateThought === undefined) throw new Error('мысль-шаблон (--center-id) не найдена в сети стенда');

    await ensureDiaryRecord(opts, home.id, 'Home diary record wave16 names', HOME_DIARY);
    const createThought = async (title, parentId) => {
      const input = { title };
      if (parentId !== undefined) {
        input.create_link = { direction: 'parent', target_thought_id: parentId };
      }
      return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, input);
    };
    const hub10 = await createThought(HUB10_TITLE);
    const hub5 = await createThought(HUB5_TITLE);
    const inactive = await createThought(INACTIVE_TITLE);
    const longThought = await createThought(LONG_TITLE);
    const searchThought = await createThought(SEARCH_TITLE);
    for (const title of PLAIN_TITLES) await createThought(title);
    for (let k = 1; k <= HUB10_CHILDREN; k += 1) {
      await createThought(childTitle(HUB10_TITLE, k), hub10.id);
    }
    for (let k = 1; k <= HUB5_CHILDREN; k += 1) {
      await createThought(childTitle(HUB5_TITLE, k), hub5.id);
    }
    const midHubIds = [];
    for (let h = 1; h <= MID_HUBS; h += 1) {
      const hub = await createThought(midHubTitle(h));
      midHubIds.push(hub.id);
    }
    const gridParents = new Map();
    for (const [parent, child] of midGridPairs()) {
      const list = gridParents.get(child) ?? [];
      list.push(midHubIds[parent]);
      gridParents.set(child, list);
    }
    for (const [child, parents] of gridParents) {
      await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/batch`, {
        op: 'link_parents',
        ids: [midHubIds[child]],
        args: { parent_ids: parents },
      });
    }
    for (const title of DAY_C_TITLES) await createThought(title);
    const closed = await rest(
      opts,
      'PATCH',
      `/networks/${opts.networkId}/thoughts/${inactive.id}`,
      { active: false },
    );
    if (closed.active !== false) throw new Error('неактуальная мысль не закрылась штатным PATCH active=false');

    const setThoughtDates = db.prepare(
      `UPDATE thoughts
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE id = ? AND deleted = 0`,
    );
    const setLinkDates = db.prepare(
      `UPDATE links
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE source_id = ? AND deleted = 0`,
    );
    db.transaction(() => {
      const rows = db
        .prepare(`SELECT id, title FROM thoughts WHERE deleted = 0 AND (title LIKE '${PREFIX}%' OR title LIKE '${MID_HUB_TITLE_PREFIX}%')`)
        .all();
      for (const row of rows) {
        if (row.id === inactive.id) {
          setThoughtDates.run(DAY_A, DAY_A, ACTUALITY_OFF, DAY_A, row.id);
        } else if (row.title.startsWith(MID_HUB_TITLE_PREFIX)) {
          setThoughtDates.run(DAY_B, DAY_B, DAY_B, DAY_B, row.id);
        } else if (DAY_C_TITLES.includes(row.title)) {
          setThoughtDates.run(DAY_C, DAY_C, DAY_C, DAY_C, row.id);
        } else {
          setThoughtDates.run(DAY_A, DAY_A, DAY_A, DAY_A, row.id);
        }
      }
      for (const hubId of [hub10.id, hub5.id]) {
        setLinkDates.run(DAY_A, DAY_A, DAY_A, DAY_A, hubId);
      }
      for (const hubId of midHubIds) {
        setLinkDates.run(DAY_B, DAY_B, DAY_B, DAY_B, hubId);
      }
    })();

    const createdRows = db
      .prepare(`SELECT id, title FROM thoughts WHERE deleted = 0 AND (title LIKE '${PREFIX}%' OR title LIKE '${MID_HUB_TITLE_PREFIX}%')`)
      .all();
    if (createdRows.length !== TOTAL_CREATED) {
      throw new Error(`создано мыслей «${PREFIX}» ${createdRows.length}, ожидалось ${TOTAL_CREATED}`);
    }
    const byTitle = new Map(createdRows.map((row) => [row.title, row.id]));
    const ids = {
      homeId: home.id,
      hub10Id: hub10.id,
      hub5Id: hub5.id,
      inactiveId: inactive.id,
      longId: longThought.id,
      searchId: searchThought.id,
    };
    for (const [key, id] of Object.entries(ids)) {
      if (!id) throw new Error(`не найден id стенда ${key}`);
    }
    for (const title of [HUB10_TITLE, HUB5_TITLE, INACTIVE_TITLE, LONG_TITLE, SEARCH_TITLE]) {
      if (!byTitle.has(title)) throw new Error(`не найдена мысль стенда «${title}»`);
    }
    const gridEdges = midGridPairs().length;
    const expectedLinks = HUB10_CHILDREN + HUB5_CHILDREN + gridEdges;
    const linkCount = db
      .prepare(
        `SELECT COUNT(*) AS n FROM links
          WHERE deleted = 0
            AND source_id IN (
              SELECT id FROM thoughts
               WHERE deleted = 0 AND (title LIKE ? OR title LIKE '${MID_HUB_TITLE_PREFIX}%') AND title NOT LIKE '% связь %'
            )`,
      )
      .get(`${PREFIX}%`).n;
    if (linkCount !== expectedLinks) {
      throw new Error(`рёбер хабов ${linkCount}, ожидалось ${expectedLinks}`);
    }
    process.stdout.write(`${JSON.stringify(fixtureVars(ids))}\n`);
    return 0;
  } finally {
    db.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err) => {
    process.stderr.write(
      `ui-probe.ff013396-timelapse-names-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
