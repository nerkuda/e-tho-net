#!/usr/bin/env node
/**
 * Фикстура GUI-стенда ошибки e1b5daa0 («свойства нетипизированной мысли не
 * попадают в снапшот копирования»).
 *
 * На свежем каталоге стенда заводит:
 *  • два свойства реестра `note` и `tag` вида `text`;
 *  • мысль-источник «e1b5daa0 немаркированная» БЕЗ ТИПА (`type_id = null`),
 *    ребёнка HOME (облако верхнего уровня на карте);
 *  • заполненные значения обоих свойств (через REST — каноническая запись).
 *
 * Скрипт идемпотентен: повторный запуск находит готовые сущности и значения.
 * Каталог данных обязан лежать в `.tmp/` — живые данные пользователя и
 * полигон не трогаются.
 *
 * Использование:
 *   node client/scripts/ui-probe.e1b5daa0-untitled-copy-seed.mjs \
 *     --data-dir .tmp/e1b5daa0/stand/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { sourceId, sourceTitle, noteKey, noteValue, tagKey, tagValue }.
 */
import { randomUUID } from 'node:crypto';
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

const SOURCE_TITLE = 'e1b5daa0 немаркированная';
const NOTE_KEY = 'note';
const NOTE_VALUE = 'значение-заметки';
const TAG_KEY = 'tag';
const TAG_VALUE = 'метка-выделения';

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

async function rest(opts, method, apiPath, body, { allowConflict = false } = {}) {
  const headers = { authorization: `Bearer ${opts.apiKey}` };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${opts.api}${apiPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    if (allowConflict && res.status === 409) return null;
    throw new Error(`REST ${method} ${apiPath}: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  if (text === '') return null;
  const parsed = JSON.parse(text);
  return parsed !== null && typeof parsed === 'object' && 'data' in parsed ? parsed.data : parsed;
}

function assertIsolatedDataDir(dataDir) {
  if (!`${dataDir}${path.sep}`.includes(`${path.sep}.tmp${path.sep}`)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function ensureProperty(opts, name, valueType) {
  const list = async () => {
    const existing = await rest(opts, 'GET', `/networks/${opts.networkId}/properties`);
    return Array.isArray(existing) ? existing : (existing?.items ?? []);
  };
  const found = (await list()).find((p) => p.name === name);
  if (found !== undefined) return found;
  await rest(
    opts,
    'POST',
    `/networks/${opts.networkId}/properties`,
    { name, value_type: valueType },
    { allowConflict: true },
  );
  const created = (await list()).find((p) => p.name === name);
  if (created === undefined) throw new Error(`свойство «${name}» не найдено в реестре после создания`);
  return created;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.e1b5daa0-untitled-copy-seed.mjs --data-dir <dir> ' +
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

  await ensureProperty(opts, NOTE_KEY, 'text');
  await ensureProperty(opts, TAG_KEY, 'text');

  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  try {
    const findThought = () =>
      db
        .prepare(
          `SELECT id, layer_id, created_by, updated_by FROM thoughts
            WHERE title = ? AND deleted = 0 ORDER BY is_root ASC LIMIT 1`,
        )
        .get(SOURCE_TITLE);
    const home = db
      .prepare(
        `SELECT id, layer_id, created_by, updated_by FROM thoughts
          WHERE is_root = 1 AND deleted = 0 LIMIT 1`,
      )
      .get();
    if (home === undefined) throw new Error('HOME-мысль не найдена в БД стенда');

    let source = findThought();
    if (source === undefined) {
      const created = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
        title: SOURCE_TITLE,
        create_link: { direction: 'parent', target_thought_id: home.id },
      });
      source = findThought();
      if (source === undefined) {
        throw new Error(`мысль-источник «${SOURCE_TITLE}» не найдена после REST-создания (id=${created?.id})`);
      }
    }
    const sourceId = source.id;

    // Если мысль уже есть, но структурного ребра от HOME нет — доводим его.
    const parentLink = db
      .prepare(
        `SELECT 1 AS ok FROM links
          WHERE source_id = ? AND target_id = ? AND type_id IS NULL AND deleted = 0 LIMIT 1`,
      )
      .get(home.id, sourceId);
    if (parentLink === undefined) {
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO links (
           id, layer_id, deleted, base_version, source_id, target_id, type_id, position,
           color, style, width, active, marked_for_deletion, marked_for_deletion_at,
           marked_for_deletion_by, version, created_at, updated_at, created_by, updated_by
         ) VALUES (?, ?, 0, 0, ?, ?, NULL, 0, NULL, NULL, NULL, 1, 0, NULL, NULL, 1, ?, ?, ?, ?)`,
      ).run(randomUUID(), home.layer_id, home.id, sourceId, now, now, home.created_by, home.updated_by);
    }

    // Мысль обязана остаться нетипизированной — иначе клиентский resolvePropertyKeys
    // пойдёт по эффективным свойствам типа, а не по реестру.
    const sourceThought = await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thoughts/${sourceId}`,
    );
    if (sourceThought?.type_id !== null) {
      await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${sourceId}`, {
        type_id: null,
      });
    }

    await rest(
      opts,
      'PUT',
      `/networks/${opts.networkId}/thoughts/${sourceId}/properties/${NOTE_KEY}`,
      { value: NOTE_VALUE },
    );
    await rest(
      opts,
      'PUT',
      `/networks/${opts.networkId}/thoughts/${sourceId}/properties/${TAG_KEY}`,
      { value: TAG_VALUE },
    );

    process.stdout.write(
      `${JSON.stringify({
        sourceId,
        sourceTitle: SOURCE_TITLE,
        noteKey: NOTE_KEY,
        noteValue: NOTE_VALUE,
        tagKey: TAG_KEY,
        tagValue: TAG_VALUE,
      })}\n`,
    );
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
    process.stderr.write(`${err?.stack ?? err}\n`);
    process.exitCode = 1;
  },
);
