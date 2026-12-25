#!/usr/bin/env node
/**
 * Сид GUI-сценария задачи ff013396 (ревизия 7, 25.12.2026, вариант A):
 * большая связная сеть с ядром и одиночками для проверки изолированных мыслей.
 *
 * Создаёт в изолированной сети стенда штатным REST-путём:
 *   * ядро — «Ядро» (ребёнок HOME), 5 веток и по 8 листьев в каждой ветке
 *     (41 мысль; вместе с HOME и мыслью стенда «Проба стенда» — 48 связанных
 *     мыслей разного веса: листья 40×22, ветки и ядро 60×30);
 *   * одиночки — 5 мыслей «Изолят 1 iso5word» … «Изолят 5 iso5word» без
 *     связей (degree 0); общее слово `iso5word` — для отбора, который оставляет
 *     ровно 5 одиночек без связей.
 *
 * Даты мыслей и связей переписываются в изолированной БД стенда на
 * 2026-11-25, HOME получает дневниковую запись 2026-08-15 — на «сегодня»
 * видны все 53 мысли, диапазон таймлапса охватывает граф.
 *
 * Скрипт идемпотентен и отказывается работать вне каталога `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.ff013396-isolates-seed.mjs \
 *     --data-dir .tmp/timelapse/stand/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { coreId, branchIds, leafIds, isolateIds, graphCreatedMs,
 *                  homeDiaryMs, coreCreated, isolatesCreated }.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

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

const HOME_DIARY = '2026-08-15T10:00:00.000Z';
const GRAPH_CREATED = '2026-11-25T10:00:00.000Z';
const BRANCH_COUNT = 5;
const LEAVES_PER_BRANCH = 8;
const ISOLATE_COUNT = 5;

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

async function listThoughts(opts) {
  const rows = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, { limit: 100 });
  return Array.isArray(rows) ? rows : (rows?.items ?? []);
}

async function ensureThought(opts, title, parentId) {
  const existing = (await listThoughts(opts)).find(
    (item) => item.title === title && item.active === true,
  );
  if (existing !== undefined) return existing;
  const createInput = { title };
  if (parentId !== undefined) {
    createInput.create_link = { direction: 'parent', target_thought_id: parentId };
  }
  return rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, createInput);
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

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.ff013396-isolates-seed.mjs --data-dir <dir> ' +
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

  const home = (await listThoughts(opts)).find((item) => item.title === 'HOME');
  if (home === undefined) throw new Error('HOME-мысль не найдена в сети стенда');

  const created = [];
  const create = async (title, parentId) => {
    const thought = await ensureThought(opts, title, parentId);
    created.push(thought.id);
    return thought;
  };

  const core = await create('Ядро', home.id);
  const branches = [];
  const leaves = [];
  for (let b = 1; b <= BRANCH_COUNT; b += 1) {
    const branch = await create(`Ветка ${b}`, core.id);
    branches.push(branch);
    for (let l = 1; l <= LEAVES_PER_BRANCH; l += 1) {
      leaves.push(await create(`Лист ${b}-${l}`, branch.id));
    }
  }
  const isolates = [];
  for (let i = 1; i <= ISOLATE_COUNT; i += 1) {
    isolates.push(await create(`Изолят ${i} iso5word`, undefined));
  }

  await ensureDiaryRecord(opts, home.id, 'Home diary record isolates', HOME_DIARY);

  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  try {
    const setThoughtDates = db.prepare(
      `UPDATE thoughts
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE id = ? AND deleted = 0`,
    );
    const setLinkDates = db.prepare(
      `UPDATE links
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE deleted = 0`,
    );
    const tx = db.transaction(() => {
      for (const id of created) {
        setThoughtDates.run(GRAPH_CREATED, GRAPH_CREATED, GRAPH_CREATED, GRAPH_CREATED, id);
      }
      setLinkDates.run(GRAPH_CREATED, GRAPH_CREATED, GRAPH_CREATED, GRAPH_CREATED);
    });
    tx();
  } finally {
    db.close();
  }

  process.stdout.write(
    `${JSON.stringify({
      coreId: core.id,
      branchIds: branches.map((item) => item.id).join('|'),
      leafIds: leaves.map((item) => item.id).join('|'),
      isolateIds: isolates.map((item) => item.id).join('|'),
      graphCreatedMs: Date.parse(GRAPH_CREATED),
      homeDiaryMs: Date.parse(HOME_DIARY),
      coreCreated: 1 + branches.length + leaves.length,
      isolatesCreated: isolates.length,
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
      `ui-probe.ff013396-isolates-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
