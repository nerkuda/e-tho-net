#!/usr/bin/env node
/**
 * Сид GUI-сценария волны 25 (ошибка 56637a57): масштабирование толщины
 * связей и наполнения облачков таймлапса.
 *
 * Стенд `ui-probe-stand.mjs` засевает сеть, HOME и одну мысль «Проба стенда»
 * (сегодня). Этот скрипт раскладывает на дне 2026-12-21 детальный кадр:
 *
 *   • «Москва» — степень 5 (облачко 60×30): толстая связь с крупной мыслью
 *     (тип связи width 40), тонкая (width 2), без ширины (1), пунктирная
 *     (dashed, width 1) и пятая обычная (1);
 *   • «Очень длинное название мысли для проверки переноса и многоточия» —
 *     степень 40 (облачко 200×100): связь с «Москва» + 39 структурных
 *     наполнителей «56637a57 наполнитель N»;
 *   • четыре цели связей — облачка 40×22 (степень 1).
 *
 * Типы связей заводятся штатными свойствами-связями (`POST /properties` с
 * `link_width`/`link_style`: сервер создаёт парный тип связи), затем связи
 * «Москва» типизируются штатным `PATCH /links/:id { type_id }`. Даты истории
 * мыслей и связей переписываются в изолированной БД стенда на 2026-12-21
 * (10:00Z); HOME получает дневниковую запись 2026-11-01 — от неё считается
 * диапазон таймлапса. В кадре 2026-12-21: HOME + 45 мыслей фикстуры = 46
 * мыслей и 44 связи.
 *
 * Скрипт идемпотентен: мысли ищутся по точным названиям, связи — по паре
 * концов, тип связи досстаивается повторным PATCH при расхождении. Отказывается
 * работать вне каталога `.tmp/` — живые данные пользователя и полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.56637a57-timelapse-wave25-seed.mjs \
 *     --data-dir .tmp/wave25/data --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { homeId, moscowId, longId, thinTargetId, plainTargetId,
 * dashedTargetId, fifthTargetId, thickLinkId, thinLinkId, plainLinkId,
 * dashedLinkId, fifthLinkId, fixtureDay, thoughtCount, linkCount }.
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
const HOME_DIARY_BODY = 'Home diary record wave25';
const FIXTURE_DAY = '2026-12-21T10:00:00.000Z';
const FIXTURE_DAY_INPUT = '2026-12-21';

const MOSCOW_TITLE = 'Москва';
const LONG_TITLE =
  'Очень длинное название мысли для проверки переноса и многоточия';
const THIN_TARGET_TITLE = '56637a57 тонкая цель';
const PLAIN_TARGET_TITLE = '56637a57 без ширины цель';
const DASHED_TARGET_TITLE = '56637a57 пунктирная цель';
const FIFTH_TARGET_TITLE = '56637a57 пятая цель';
const FILLER_COUNT = 39;
const fillerTitle = (index) => `56637a57 наполнитель ${index}`;

/**
 * Типы связей фикстуры (свойства-связи). `width`/`style` уходят в парный тип
 * связи при создании свойства (`link_width`/`link_style`).
 */
const LINK_TYPE_SPECS = {
  thick: {
    propertyName: '56637a57 толстая связь',
    forward: '56637a57 толстая',
    reverse: '56637a57 толстая обратно',
    width: 40,
  },
  thin: {
    propertyName: '56637a57 тонкая связь',
    forward: '56637a57 тонкая',
    reverse: '56637a57 тонкая обратно',
    width: 2,
  },
  plain: {
    propertyName: '56637a57 обычная связь',
    forward: '56637a57 обычная',
    reverse: '56637a57 обычная обратно',
  },
  dashed: {
    propertyName: '56637a57 пунктирная связь',
    forward: '56637a57 пунктирная',
    reverse: '56637a57 пунктирная обратно',
    style: 'dashed',
  },
};

const FIXTURE_TITLES = [
  MOSCOW_TITLE,
  LONG_TITLE,
  THIN_TARGET_TITLE,
  PLAIN_TARGET_TITLE,
  DASHED_TARGET_TITLE,
  FIFTH_TARGET_TITLE,
  ...Array.from({ length: FILLER_COUNT }, (_, i) => fillerTitle(i + 1)),
];
const FIXTURE_THOUGHT_COUNT = FIXTURE_TITLES.length; // 45
/** Мысли кадра 2026-12-21: HOME + 45 мыслей фикстуры. */
const FRAME_THOUGHT_COUNT = FIXTURE_THOUGHT_COUNT + 1; // 46
/** Связи фикстуры: 5 связей «Москва» + 39 связей наполнителей. */
const FRAME_LINK_COUNT = 5 + FILLER_COUNT; // 44

function asList(value) {
  if (Array.isArray(value)) return value;
  return Array.isArray(value?.items) ? value.items : [];
}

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

function openDb(opts) {
  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  return db;
}

function liveThoughtsByTitle(db) {
  const rows = db.prepare('SELECT id, title FROM thoughts WHERE deleted = 0').all();
  return new Map(rows.map((row) => [row.title, row.id]));
}

function findLink(db, aId, bId) {
  const row = db
    .prepare(
      `SELECT id, type_id FROM links
        WHERE deleted = 0
          AND ((source_id = ? AND target_id = ?) OR (source_id = ? AND target_id = ?))
        ORDER BY pk ASC LIMIT 1`,
    )
    .get(aId, bId, bId, aId);
  if (row === undefined) throw new Error(`связь между ${aId} и ${bId} не найдена`);
  return row;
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

/** Идемпотентно завести тип связи штатным свойством-связью; вернуть id типа. */
async function ensureLinkType(opts, spec) {
  const props = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/properties`));
  const existing = props.find((p) => p.name === spec.propertyName && p.value_type === 'link');
  if (existing === undefined) {
    const body = {
      name: spec.propertyName,
      value_type: 'link',
      name_forward: spec.forward,
      name_reverse: spec.reverse,
    };
    if (spec.width !== undefined) body.link_width = spec.width;
    if (spec.style !== undefined) body.link_style = spec.style;
    await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, body);
  }
  const linkTypes = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/link-types`));
  const hit = linkTypes.find(
    (type) => type.name_forward === spec.forward && type.name_reverse === spec.reverse,
  );
  if (hit === undefined) {
    throw new Error(`тип связи «${spec.forward}» не найден после создания свойства`);
  }
  if (spec.width !== undefined && hit.width !== spec.width) {
    if (existing !== undefined) {
      await rest(opts, 'PATCH', `/networks/${opts.networkId}/properties/${existing.id}`, {
        link_width: spec.width,
      });
      return ensureLinkType(opts, spec);
    }
    throw new Error(
      `тип связи «${spec.forward}» имеет ширину ${hit.width}, ожидалось ${spec.width}`,
    );
  }
  if (spec.style !== undefined && hit.style !== spec.style) {
    if (existing !== undefined) {
      await rest(opts, 'PATCH', `/networks/${opts.networkId}/properties/${existing.id}`, {
        link_style: spec.style,
      });
      return ensureLinkType(opts, spec);
    }
    throw new Error(
      `тип связи «${spec.forward}» имеет стиль ${hit.style}, ожидалось ${spec.style}`,
    );
  }
  return hit.id;
}

async function createThought(opts, title, parentId) {
  const input = { title };
  if (parentId !== undefined) {
    input.create_link = { direction: 'parent', target_thought_id: parentId };
  }
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, input);
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.56637a57-timelapse-wave25-seed.mjs --data-dir <dir> ' +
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

  let db = openDb(opts);
  let byTitle;
  try {
    byTitle = liveThoughtsByTitle(db);
  } finally {
    db.close();
  }

  const homeId = byTitle.get('HOME');
  if (homeId === undefined) throw new Error('HOME-мысль не найдена в сети стенда');
  const present = FIXTURE_TITLES.filter((title) => byTitle.has(title));
  if (present.length > 0 && present.length !== FIXTURE_TITLES.length) {
    throw new Error(
      `фикстура неполная: мыслей волны 25 ${present.length}/${FIXTURE_TITLES.length} — поднимите свежий стенд`,
    );
  }

  // 1. Мысли фикстуры штатным REST-путём.
  if (present.length === 0) {
    const moscow = await createThought(opts, MOSCOW_TITLE);
    const longThought = await createThought(opts, LONG_TITLE, moscow.id);
    await createThought(opts, THIN_TARGET_TITLE, moscow.id);
    await createThought(opts, PLAIN_TARGET_TITLE, moscow.id);
    await createThought(opts, DASHED_TARGET_TITLE, moscow.id);
    await createThought(opts, FIFTH_TARGET_TITLE, moscow.id);
    for (let index = 1; index <= FILLER_COUNT; index += 1) {
      await createThought(opts, fillerTitle(index), longThought.id);
    }
    db = openDb(opts);
    try {
      byTitle = liveThoughtsByTitle(db);
    } finally {
      db.close();
    }
  }

  const ids = Object.fromEntries(FIXTURE_TITLES.map((title) => [title, byTitle.get(title)]));
  for (const [title, id] of Object.entries(ids)) {
    if (!id) throw new Error(`не найден id мысли «${title}»`);
  }
  const moscowId = ids[MOSCOW_TITLE];
  const longId = ids[LONG_TITLE];
  const thinTargetId = ids[THIN_TARGET_TITLE];
  const plainTargetId = ids[PLAIN_TARGET_TITLE];
  const dashedTargetId = ids[DASHED_TARGET_TITLE];
  const fifthTargetId = ids[FIFTH_TARGET_TITLE];
  const allIds = FIXTURE_TITLES.map((title) => ids[title]);

  // 2. Типы связей волны 25 и типизация связей «Москва» штатным PATCH.
  const typeIds = {
    thick: await ensureLinkType(opts, LINK_TYPE_SPECS.thick),
    thin: await ensureLinkType(opts, LINK_TYPE_SPECS.thin),
    plain: await ensureLinkType(opts, LINK_TYPE_SPECS.plain),
    dashed: await ensureLinkType(opts, LINK_TYPE_SPECS.dashed),
  };
  const linkSpecs = [
    { key: 'thickLinkId', a: moscowId, b: longId, typeId: typeIds.thick },
    { key: 'thinLinkId', a: moscowId, b: thinTargetId, typeId: typeIds.thin },
    { key: 'plainLinkId', a: moscowId, b: plainTargetId, typeId: typeIds.plain },
    { key: 'dashedLinkId', a: moscowId, b: dashedTargetId, typeId: typeIds.dashed },
    { key: 'fifthLinkId', a: moscowId, b: fifthTargetId, typeId: typeIds.plain },
  ];
  for (const spec of linkSpecs) {
    db = openDb(opts);
    let row;
    try {
      row = findLink(db, spec.a, spec.b);
    } finally {
      db.close();
    }
    if (row.type_id !== spec.typeId) {
      const updated = await rest(
        opts,
        'PATCH',
        `/networks/${opts.networkId}/links/${row.id}`,
        { type_id: spec.typeId },
      );
      if (updated.type_id !== spec.typeId) {
        throw new Error(`связь ${row.id} не получила тип ${spec.typeId}`);
      }
    }
    spec.linkId = row.id;
  }

  // 3. Даты истории фикстуры и дневниковая запись HOME — в изолированной БД стенда.
  await ensureDiaryRecord(opts, homeId, HOME_DIARY_BODY, HOME_DIARY);
  db = openDb(opts);
  try {
    const placeholders = allIds.map(() => '?').join(', ');
    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE thoughts
            SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
          WHERE deleted = 0 AND id IN (${placeholders})`,
      ).run(FIXTURE_DAY, FIXTURE_DAY, FIXTURE_DAY, FIXTURE_DAY, ...allIds);
      db.prepare(
        `UPDATE links
            SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
          WHERE deleted = 0
            AND source_id IN (${placeholders})
            AND target_id IN (${placeholders})`,
      ).run(FIXTURE_DAY, FIXTURE_DAY, FIXTURE_DAY, FIXTURE_DAY, ...allIds, ...allIds);
    });
    tx();

    const linkCount = db
      .prepare(
        `SELECT COUNT(*) AS n FROM links
          WHERE deleted = 0 AND source_id IN (${placeholders}) AND target_id IN (${placeholders})`,
      )
      .get(...allIds, ...allIds).n;
    if (linkCount !== FRAME_LINK_COUNT) {
      throw new Error(`связей фикстуры ${linkCount}, ожидалось ${FRAME_LINK_COUNT}`);
    }
  } finally {
    db.close();
  }

  process.stdout.write(
    `${JSON.stringify({
      homeId,
      moscowId,
      longId,
      thinTargetId,
      plainTargetId,
      dashedTargetId,
      fifthTargetId,
      thickLinkId: linkSpecs[0].linkId,
      thinLinkId: linkSpecs[1].linkId,
      plainLinkId: linkSpecs[2].linkId,
      dashedLinkId: linkSpecs[3].linkId,
      fifthLinkId: linkSpecs[4].linkId,
      fixtureDay: FIXTURE_DAY_INPUT,
      thoughtCount: String(FRAME_THOUGHT_COUNT),
      linkCount: String(FRAME_LINK_COUNT),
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
      `ui-probe.56637a57-timelapse-wave25-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
