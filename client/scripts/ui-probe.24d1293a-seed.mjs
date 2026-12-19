#!/usr/bin/env node
/**
 * Фикстура GUI-стенда ошибки 24d1293a («Copy-пути гасят EtnError: значение
 * свойства cross_network_ref теряется молча»).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль. Скрипт
 * добавляет к этой сети:
 *  • свойство реестра `xref` вида `cross_network_ref` и обычное свойство `note`
 *    (`text`) — через REST `POST /networks/:id/properties`;
 *  • мысль-источник «24d1293a источник» (REST `POST /networks/:id/thoughts`);
 *  • значение `xref` = адрес `n:<networkId>#<centerId>` — адрес указывает на
 *    СВОЮ сеть (запись такого значения отвергается требованием 884d14e1),
 *    поэтому строка `property_values` пишется напрямую в изолированную БД
 *    стенда, в слой мысли-источника; без снапшота имени — чтение вернёт
 *    `unresolved: true` (адрес виден, запись в сеть-получатель невозможна);
 *  • значение `note` = `обычное-значение` (REST `PUT …/properties/note`).
 *
 * При копировании/вставке мысли через GUI значение `xref` перенести нельзя,
 * а `note` обязан перенестись; потеря `xref` не должна быть молчаливой — тост
 * «Не удалось перенести свойства: xref» (после фикса).
 *
 * Скрипт идемпотентен на свежем каталоге стенда: повторный запуск находит
 * готовое свойство/мысль/значение и ничего не меняет. Каталог данных обязан
 * лежать в `.tmp/` — живые данные пользователя и полигон не трогаются.
 *
 * Использование:
 *   node client/scripts/ui-probe.24d1293a-seed.mjs \
 *     --data-dir .tmp/24d1293a/stand/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { sourceId, sourceTitle, xrefKey, noteKey, noteValue }.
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

const SOURCE_TITLE = '24d1293a источник';
const TYPE_NAME = '24d1293a тип';
const XREF_KEY = 'xref';
const NOTE_KEY = 'note';
const NOTE_VALUE = 'обычное-значение';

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

/** Завести свойство реестра, если его ещё нет (idempotent через 409). */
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

/**
 * Завести тип мысли и привязать к нему свойства: клиентский снапшот
 * копирования берёт свойства мысли только через эффективные свойства её типа
 * (`resolvePropertyKeys`, мысль без типа — пустой набор ключей).
 */
async function ensureThoughtType(opts, name, propertyIds) {
  const list = await rest(opts, 'GET', `/networks/${opts.networkId}/thought-types`);
  const items = Array.isArray(list) ? list : (list?.items ?? []);
  let type = items.find((t) => t.name === name);
  if (type === undefined) {
    type = await rest(opts, 'POST', `/networks/${opts.networkId}/thought-types`, { name });
  }
  const listAttached = async () => {
    const attached = await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thought-types/${type.id}/properties`,
    );
    return Array.isArray(attached) ? attached : (attached?.items ?? []);
  };
  for (const propertyId of propertyIds) {
    const attached = await listAttached();
    if (attached.some((d) => d.property_id === propertyId)) continue;
    await rest(
      opts,
      'POST',
      `/networks/${opts.networkId}/thought-types/${type.id}/properties`,
      { property_id: propertyId },
      { allowConflict: true },
    );
  }
  return type;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.24d1293a-seed.mjs --data-dir <dir> --network-id <uuid> ' +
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

  const xrefProp = await ensureProperty(opts, XREF_KEY, 'cross_network_ref');
  const noteProp = await ensureProperty(opts, NOTE_KEY, 'text');
  const thoughtType = await ensureThoughtType(opts, TYPE_NAME, [xrefProp.id, noteProp.id]);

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

    // Мысль-источник — облако верхнего уровня (ребёнок HOME): карта рисует
    // облаками детей HOME, более глубокие потомки — зоной внутри облака.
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
    // Мысль уже была (повторный запуск), а структурного ребра от HOME нет —
    // доводим его сами, чтобы мысль снова была облаком на карте.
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

    // Значение cross_network_ref: адрес на собственную сеть (непереносимое).
    const address = `n:${opts.networkId}#${opts.centerId}`;
    const hasXref = db
      .prepare(
        `SELECT 1 AS ok FROM property_values
          WHERE owner_type = 'thought' AND owner_id = ? AND property_id = ? LIMIT 1`,
      )
      .get(sourceId, xrefProp.id);
    if (hasXref === undefined) {
      const now = new Date().toISOString();
      const nowMs = Date.now();
      db.prepare(
        `INSERT INTO property_values (
           id, layer_id, owner_type, owner_id, property_id,
           value_text, value_date, value_number, value_bool,
           updated_at, created_at, created_by, updated_by, created_at_ms, updated_at_ms
         ) VALUES (?, ?, 'thought', ?, ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?)`,
      ).run(
        randomUUID(),
        source.layer_id,
        sourceId,
        xrefProp.id,
        address,
        now,
        now,
        source.created_by,
        source.updated_by,
        nowMs,
        nowMs,
      );
    }

    // Обычное свойство — через REST (каноническая запись с правильным слоем).
    await rest(opts, 'PUT', `/networks/${opts.networkId}/thoughts/${sourceId}/properties/${NOTE_KEY}`, {
      value: NOTE_VALUE,
    });

    // Тип нужен, чтобы клиент собрал свойства в снапшот копирования.
    const sourceThought = await rest(
      opts,
      'GET',
      `/networks/${opts.networkId}/thoughts/${sourceId}`,
    );
    if (sourceThought?.type_id !== thoughtType.id) {
      await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${sourceId}`, {
        type_id: thoughtType.id,
      });
    }

    process.stdout.write(
      `${JSON.stringify({
        sourceId,
        sourceTitle: SOURCE_TITLE,
        xrefKey: XREF_KEY,
        noteKey: NOTE_KEY,
        noteValue: NOTE_VALUE,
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
