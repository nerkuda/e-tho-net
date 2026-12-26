#!/usr/bin/env node
/**
 * Сид GUI-сценария волны 14 (задача ff013396, ошибка 24bd993c): правило
 * показа надписей сверху мини-облачков — пороги 1000 / 2000 видимых мыслей,
 * степень хаба 10, неактуальные мысли.
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль «Проба стенда»
 * (сегодня). Этот скрипт раскладывает историю по дням (масштаб «день»):
 *
 *   * 2026-11-01 — дневниковая запись HOME (самая ранняя дата появления;
 *     диапазон таймлапса начинается здесь);
 *   * 2026-12-05 (день A) — 998 мыслей + HOME = 999 видимых: активный хаб
 *     «Волна 14 хаб 10» (степень 10), активный хаб «Волна 14 хаб 9»
 *     (степень 9), неактуальный хаб «Волна 14 хаб 10 неактивный» (степень 10,
 *     неактуален с 2026-11-02) и их дети + обычные мысли;
 *   * 2026-12-06 (день B) — +1 мысль = 1000 видимых (граница 999/1000);
 *   * 2026-12-07 (день C) — +999 мыслей = 1999 видимых (граница 1999/2000);
 *   * 2026-12-08 (день D) — +1 мысль = 2000 видимых;
 *   * 2026-12-09 (день E) — +500 мыслей = 2500 видимых (≥ 2100).
 *
 * Всего создаётся 2499 мыслей: 6 штатным REST (хабы и первые дети с
 * шаблонными структурными рёбрами) и 2493 клонированием строк в
 * ИЗОЛИРОВАННОЙ БД стенда (как `ui-probe.0a8eef07-seed.mjs`); 29 рёбер детей
 * хабов — 3 штатных + 26 клонированных. Даты истории переписываются в БД.
 *
 * Скрипт идемпотентен на готовой фикстуре: видит точное число мыслей
 * «Волна 14 %» и возвращает id; частичную фикстуру отвергает. Отказывается
 * работать вне каталога `.tmp/` — живые данные пользователя и полигон не
 * трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.ff013396-timelapse-names-seed.mjs \
 *     --data-dir .tmp/ff013396/names/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { homeId, hub10Id, hub9Id, inactiveHubId, dayA…dayE,
 * dayA…dayE counts }.
 */
import { randomUUID } from 'node:crypto';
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
const DAY_D = '2026-12-08T10:00:00.000Z';
const DAY_E = '2026-12-09T10:00:00.000Z';

const HUB10_TITLE = 'Волна 14 хаб 10';
const HUB9_TITLE = 'Волна 14 хаб 9';
const INACTIVE_HUB_TITLE = 'Волна 14 хаб 10 неактивный';
const PREFIX = 'Волна 14 ';

// Состав дня A (без HOME): 3 хаба + 29 детей + 966 обычных = 998.
const HUB10_CHILDREN = 10;
const HUB9_CHILDREN = 9;
const INACTIVE_HUB_CHILDREN = 10;
const ORDINARY_A = 966;
const ORDINARY_B = 1;
const ORDINARY_C = 999;
const ORDINARY_D = 1;
const ORDINARY_E = 500;
const TOTAL_CREATED =
  3 +
  HUB10_CHILDREN +
  HUB9_CHILDREN +
  INACTIVE_HUB_CHILDREN +
  ORDINARY_A +
  ORDINARY_B +
  ORDINARY_C +
  ORDINARY_D +
  ORDINARY_E;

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

function childTitle(hubTitle, index) {
  return `${hubTitle} связь ${index}`;
}

function ordinaryTitle(index) {
  return `${PREFIX}обычная ${String(index).padStart(4, '0')}`;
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

/** Таблица мыслей: клонирует шаблон `templateId` под новым id и заголовком. */
function insertThoughtClone(db, templateId, id, title, createdAt) {
  db.prepare(
    `INSERT INTO thoughts (
       id, layer_id, deleted, base_version, title, title_norm, type_id, icon, icon_kind,
       icon_attachment_id, active, is_protected, is_root, marked_for_deletion,
       marked_for_deletion_at, marked_for_deletion_by, fg_color, bg_color, font_bold,
       font_italic, font_underline, font_strike, font_manual, version,
       created_at, created_by, updated_at, updated_by,
       content_changed_at, actuality_changed_at
     )
     SELECT ?, layer_id, 0, 0, ?, lower(?), type_id, icon, icon_kind,
            icon_attachment_id, 1, 0, 0, 0, NULL, NULL, fg_color, bg_color, font_bold,
            font_italic, font_underline, font_strike, font_manual, 1,
            ?, created_by, ?, updated_by,
            ?, ?
     FROM thoughts WHERE id = ? LIMIT 1`,
  ).run(id, title, title, createdAt, createdAt, createdAt, createdAt, templateId);
}

/** Таблица связей: клонирует шаблон, подменяя id и цель. */
function insertLinkClone(db, templateId, id, targetId) {
  db.prepare(
    `INSERT INTO links (
       id, layer_id, deleted, base_version, source_id, target_id, type_id, position, color,
       style, width, active, marked_for_deletion, marked_for_deletion_at,
       marked_for_deletion_by, version, created_at, updated_at, created_by, updated_by
     )
     SELECT ?, layer_id, deleted, base_version, source_id, ?, type_id, position, color,
            style, width, active, marked_for_deletion, marked_for_deletion_at,
            marked_for_deletion_by, version, created_at, created_at, created_by, updated_by
     FROM links WHERE id = ? LIMIT 1`,
  ).run(id, targetId, templateId);
}

function findTemplateLink(db, sourceId, targetId) {
  const row = db
    .prepare(
      `SELECT id FROM links
        WHERE source_id = ? AND target_id = ? AND type_id IS NULL AND deleted = 0
        ORDER BY pk ASC LIMIT 1`,
    )
    .get(sourceId, targetId);
  if (row === undefined) throw new Error('штатное структурное ребро не найдено — REST create_link не сработал');
  return row.id;
}

function fixtureVars(days, ids) {
  return {
    homeId: ids.homeId,
    hub10Id: ids.hub10Id,
    hub9Id: ids.hub9Id,
    inactiveHubId: ids.inactiveHubId,
    dayA: '2026-12-05',
    dayB: '2026-12-06',
    dayC: '2026-12-07',
    dayD: '2026-12-08',
    dayE: '2026-12-09',
    dayACount: '999',
    dayBCount: '1000',
    dayCCount: '1999',
    dayDCount: '2000',
    dayECount: '2500',
    ...days,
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
      .prepare(`SELECT id, title FROM thoughts WHERE deleted = 0 AND title LIKE '${PREFIX}%'`)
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
        hub9Id: byTitle.get(HUB9_TITLE),
        inactiveHubId: byTitle.get(INACTIVE_HUB_TITLE),
        homeId: db
          .prepare("SELECT id FROM thoughts WHERE deleted = 0 AND title = 'HOME' AND is_root = 1 LIMIT 1")
          .get()?.id,
      };
      if (!ids.hub10Id || !ids.hub9Id || !ids.inactiveHubId || !ids.homeId) {
        throw new Error('фикстура неполная: не найдены HOME или хабы «Волна 14 %»');
      }
      const dayCounts = db
        .prepare(
          `SELECT created_at AS day, COUNT(*) AS n FROM thoughts
            WHERE deleted = 0 AND title LIKE '${PREFIX}%' GROUP BY created_at ORDER BY created_at`,
        )
        .all()
        .map((row) => `${row.day}:${row.n}`)
        .join(',');
      process.stdout.write(`${JSON.stringify(fixtureVars({ dayCounts }, ids))}\n`);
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

    // 1. Штатные сущности: HOME-дневник, три хаба и первые дети (шаблоны рёбер).
    await ensureDiaryRecord(opts, home.id, 'Home diary record wave14 names', HOME_DIARY);
    const createThought = async (title, parentId) => {
      const input = { title };
      if (parentId !== undefined) {
        input.create_link = { direction: 'parent', target_thought_id: parentId };
      }
      return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, input);
    };
    const hub10 = await createThought(HUB10_TITLE);
    const hub9 = await createThought(HUB9_TITLE);
    const inactiveHub = await createThought(INACTIVE_HUB_TITLE);
    const hub10Child1 = await createThought(childTitle(HUB10_TITLE, 1), hub10.id);
    const hub9Child1 = await createThought(childTitle(HUB9_TITLE, 1), hub9.id);
    const inactiveChild1 = await createThought(childTitle(INACTIVE_HUB_TITLE, 1), inactiveHub.id);
    const closed = await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${inactiveHub.id}`, {
      active: false,
    });
    if (closed.active !== false) throw new Error('неактуальный хаб не закрылся штатным PATCH active=false');

    // 2. Клонирование 2493 мыслей и 26 рёбер + даты истории — одна транзакция.
    const templateLink10 = findTemplateLink(db, hub10.id, hub10Child1.id);
    const templateLink9 = findTemplateLink(db, hub9.id, hub9Child1.id);
    const templateLinkInactive = findTemplateLink(db, inactiveHub.id, inactiveChild1.id);

    const ids = {
      homeId: home.id,
      hub10Id: hub10.id,
      hub9Id: hub9.id,
      inactiveHubId: inactiveHub.id,
    };
    const titlesA = [];
    const titlesB = [];
    const titlesC = [];
    const titlesD = [];
    const titlesE = [];

    const hub10Child2 = [];
    for (let k = 2; k <= HUB10_CHILDREN; k += 1) hub10Child2.push(childTitle(HUB10_TITLE, k));
    const hub9Child2 = [];
    for (let k = 2; k <= HUB9_CHILDREN; k += 1) hub9Child2.push(childTitle(HUB9_TITLE, k));
    const inactiveChild2 = [];
    for (let k = 2; k <= INACTIVE_HUB_CHILDREN; k += 1) {
      inactiveChild2.push(childTitle(INACTIVE_HUB_TITLE, k));
    }
    let ordinaryIndex = 0;
    for (let i = 0; i < ORDINARY_A; i += 1) {
      ordinaryIndex += 1;
      titlesA.push(ordinaryTitle(ordinaryIndex));
    }
    for (let i = 0; i < ORDINARY_B; i += 1) {
      ordinaryIndex += 1;
      titlesB.push(ordinaryTitle(ordinaryIndex));
    }
    for (let i = 0; i < ORDINARY_C; i += 1) {
      ordinaryIndex += 1;
      titlesC.push(ordinaryTitle(ordinaryIndex));
    }
    for (let i = 0; i < ORDINARY_D; i += 1) {
      ordinaryIndex += 1;
      titlesD.push(ordinaryTitle(ordinaryIndex));
    }
    for (let i = 0; i < ORDINARY_E; i += 1) {
      ordinaryIndex += 1;
      titlesE.push(ordinaryTitle(ordinaryIndex));
    }

    const setLinkDates = db.prepare(
      `UPDATE links
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE source_id = ? AND deleted = 0`,
    );
    const setThoughtDates = db.prepare(
      `UPDATE thoughts
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE id = ? AND deleted = 0`,
    );

    const cloneAll = db.transaction(() => {
      // Шесть штатных мыслей дня A (хабы и первые дети) — те же даты истории,
      // что у клонов; неактуальность хаба снята с границы 2026-11-02.
      for (const id of [
        hub10.id,
        hub9.id,
        hub10Child1.id,
        hub9Child1.id,
        inactiveChild1.id,
      ]) {
        setThoughtDates.run(DAY_A, DAY_A, DAY_A, DAY_A, id);
      }
      setThoughtDates.run(DAY_A, DAY_A, ACTUALITY_OFF, DAY_A, inactiveHub.id);
      const cloneGroup = (dateIso, titles) => {
        for (const title of titles) {
          insertThoughtClone(db, templateThought.id, randomUUID(), title, dateIso);
        }
      };
      // День A: дети хабов (клоны) + обычные.
      const hubChildIds = new Map();
      for (const title of hub10Child2) {
        const id = randomUUID();
        hubChildIds.set(title, id);
        insertThoughtClone(db, templateThought.id, id, title, DAY_A);
      }
      for (const title of hub9Child2) {
        const id = randomUUID();
        hubChildIds.set(title, id);
        insertThoughtClone(db, templateThought.id, id, title, DAY_A);
      }
      for (const title of inactiveChild2) {
        const id = randomUUID();
        hubChildIds.set(title, id);
        insertThoughtClone(db, templateThought.id, id, title, DAY_A);
      }
      cloneGroup(DAY_A, titlesA);
      cloneGroup(DAY_B, titlesB);
      cloneGroup(DAY_C, titlesC);
      cloneGroup(DAY_D, titlesD);
      cloneGroup(DAY_E, titlesE);

      for (const title of hub10Child2) {
        insertLinkClone(db, templateLink10, randomUUID(), hubChildIds.get(title));
      }
      for (const title of hub9Child2) {
        insertLinkClone(db, templateLink9, randomUUID(), hubChildIds.get(title));
      }
      for (const title of inactiveChild2) {
        insertLinkClone(db, templateLinkInactive, randomUUID(), hubChildIds.get(title));
      }
      for (const hubId of [hub10.id, hub9.id, inactiveHub.id]) {
        setLinkDates.run(DAY_A, DAY_A, DAY_A, DAY_A, hubId);
      }
    });
    cloneAll();

    // 3. Сверка фактического состояния.
    const createdRows = db
      .prepare(`SELECT id, title, created_at FROM thoughts WHERE deleted = 0 AND title LIKE '${PREFIX}%'`)
      .all();
    if (createdRows.length !== TOTAL_CREATED) {
      throw new Error(`создано мыслей «${PREFIX}» ${createdRows.length}, ожидалось ${TOTAL_CREATED}`);
    }
    const byGroup = new Map();
    for (const row of createdRows) byGroup.set(row.created_at, (byGroup.get(row.created_at) ?? 0) + 1);
    const expectGroup = (date, n) => {
      const actual = byGroup.get(date) ?? 0;
      if (actual !== n) throw new Error(`мыслей на ${date}: ${actual}, ожидалось ${n}`);
    };
    expectGroup(DAY_A, 998);
    expectGroup(DAY_B, ORDINARY_B);
    expectGroup(DAY_C, ORDINARY_C);
    expectGroup(DAY_D, ORDINARY_D);
    expectGroup(DAY_E, ORDINARY_E);
    const linkCount = db
      .prepare(
        `SELECT COUNT(*) AS n FROM links
          WHERE deleted = 0 AND source_id IN (?, ?, ?)`,
      )
      .get(hub10.id, hub9.id, inactiveHub.id).n;
    if (linkCount !== HUB10_CHILDREN + HUB9_CHILDREN + INACTIVE_HUB_CHILDREN) {
      throw new Error(`рёбер хабов ${linkCount}, ожидалось ${HUB10_CHILDREN + HUB9_CHILDREN + INACTIVE_HUB_CHILDREN}`);
    }

    const dayCounts = [...byGroup.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([day, n]) => `${day}:${n}`)
      .join(',');
    process.stdout.write(`${JSON.stringify(fixtureVars({ dayCounts }, ids))}\n`);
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
