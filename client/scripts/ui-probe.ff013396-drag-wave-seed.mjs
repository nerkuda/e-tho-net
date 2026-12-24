#!/usr/bin/env node
/**
 * Сид GUI-сценария задачи ff013396 (ревизия 5, 24.12.2026): граф вокруг
 * «Москвы» для проверки размера облачков по весу и волновой физики драга.
 *
 * Создаёт в изолированной сети стенда штатным REST-путём:
 *   * «Москва» — 10 соседей 1-й степени (дочерние мысли, без родителя у
 *     самой Москвы);
 *   * среди них «Аптека Ригла» — 3 связи (Москва + 2 своих дочерних);
 *   * второй уровень — 2 мысли (дети «Аптеки Ригла»);
 *   * остальные девять соседей «Москвы» — листья (вес 1).
 * Топология намеренно простая (13 мыслей): второй уровень — только дети
 * «Аптеки Ригла», поэтому волна от драга «Москвы» в сторону от «Аптеки»
 * затухает по уровням (1-й уровень идёт за «Москвой», 2-й отстаёт).
 * Даты мыслей и связей переписываются в изолированной БД стенда на
 * 2026-11-20, HOME получает дневниковую запись 2026-08-15 — диапазон
 * таймлапса охватывает граф, и на «сегодня» видны все 13 мыслей.
 *
 * Скрипт отказывается работать вне каталога `.tmp/` — живые данные
 * пользователя и полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.ff013396-drag-wave-seed.mjs \
 *     --data-dir .tmp/timelapse/stand/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { moscowId, aptekaId, firstIds, secondIds, thirdIds,
 *                  graphCreatedMs, homeDiaryMs }.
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
const GRAPH_CREATED = '2026-11-20T10:00:00.000Z';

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
      'node client/scripts/ui-probe.ff013396-drag-wave-seed.mjs --data-dir <dir> ' +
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

  // Москва без родителя — ровно 10 видимых связей (дочерние мысли).
  const moscow = await create('Москва', undefined);
  const first = [];
  const apteka = await create('Аптека Ригла', moscow.id);
  first.push(apteka);
  const second = [
    await create('Аптека Ригла — лекарства', apteka.id),
    await create('Аптека Ригла — часы работы', apteka.id),
  ];
  for (let i = 1; i <= 9; i += 1) {
    first.push(await create(`Сосед ${i}`, moscow.id));
  }
  const third = [];

  // Дневниковая запись HOME — начало диапазона таймлапса (штатный REST).
  await ensureDiaryRecord(opts, home.id, 'Home diary record drag-wave', HOME_DIARY);

  // Даты истории мыслей и связей — в изолированной БД стенда.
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
      moscowId: moscow.id,
      aptekaId: apteka.id,
      firstIds: first.map((item) => item.id).join('|'),
      secondIds: second.map((item) => item.id).join('|'),
      thirdIds: third.map((item) => item.id).join('|'),
      graphCreatedMs: Date.parse(GRAPH_CREATED),
      homeDiaryMs: Date.parse(HOME_DIARY),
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
      `ui-probe.ff013396-drag-wave-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
