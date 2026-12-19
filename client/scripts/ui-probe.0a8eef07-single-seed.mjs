#!/usr/bin/env node
/**
 * Малая фикстура сценария S3 задачи 0a8eef07 (T2 «Мини-граф: веерная
 * раскладка»): каждая типизированная связь встречается ровно один раз, плюс
 * 12 структурных потомков и структурный родитель HOME от стенда.
 *
 * Зачем отдельная фикстура: S3 проверяет одиночные типизированные связи
 * (линии с подписью стороны, без шариков) и структурных соседей — это другой
 * профиль данных, чем большая фикстура 500+200.
 *
 * Одиночные связи создаются штатным REST: POST /properties (создаёт парный тип
 * связи; имя строки реестра — name_forward), POST /thoughts для цели и
 * PUT …/properties/:key с массивом из одного id. Структурные потомки — один
 * штатным create_link, остальные клонированием строк в ИЗОЛИРОВАННОЙ БД стенда
 * (серверный API не создаёт дубль тройки; приём — как в большой фикстуре).
 *
 * Скрипт идемпотентен на свежем стенде и отказывается работать вне `.tmp/`.
 *
 * Использование:
 *   node client/scripts/ui-probe.0a8eef07-single-seed.mjs \
 *     --data-dir .tmp/0a8eef07/single/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { typed, structural, totalNeighbours, propertyNames }.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/** `better-sqlite3` серверного workspace собран под Node (клиентский — под Electron). */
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

const STRUCTURAL_TOTAL = 12;
const SINGLES = [
  { name: 'Смок-одиночное А', forward: 'смок-один-а', reverse: 'смок-обратно-а' },
  { name: 'Смок-одиночное Б', forward: 'смок-один-б', reverse: 'смок-обратно-б' },
];
const TYPED_TITLE_PREFIX = 'Смок-одиночная цель 0a8eef07 ';
const STRUCTURAL_TITLE_PREFIX = 'Смок-одиночный-структурный 0a8eef07 ';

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
    // не-JSON — оставляем строкой для диагностики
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

function insertThoughtClone(db, templateId, id, title, now) {
  db.prepare(
    `INSERT INTO thoughts (
       id, layer_id, deleted, base_version, title, title_norm, type_id, icon, icon_kind,
       icon_attachment_id, active, is_protected, is_root, marked_for_deletion,
       marked_for_deletion_at, marked_for_deletion_by, fg_color, bg_color, font_bold,
       font_italic, font_underline, font_strike, font_manual, version,
       created_at, created_by, updated_at, updated_by
     )
     SELECT ?, layer_id, 0, 0, ?, lower(?), type_id, icon, icon_kind,
            icon_attachment_id, 1, 0, 0, 0, NULL, NULL, fg_color, bg_color, font_bold,
            font_italic, font_underline, font_strike, font_manual, 1,
            ?, created_by, ?, updated_by
     FROM thoughts WHERE id = ? LIMIT 1`,
  ).run(id, title, title, now, now, templateId);
}

function insertLinkClone(db, templateId, id, targetId) {
  db.prepare(
    `INSERT INTO links (
       id, layer_id, deleted, base_version, source_id, target_id, type_id, position, color,
       style, width, active, marked_for_deletion, marked_for_deletion_at,
       marked_for_deletion_by, version, created_at, updated_at, created_by, updated_by
     )
     SELECT ?, layer_id, deleted, base_version, source_id, ?, type_id, position, color,
            style, width, active, marked_for_deletion, marked_for_deletion_at,
            marked_for_deletion_by, version, created_at, updated_at, created_by, updated_by
     FROM links WHERE id = ? LIMIT 1`,
  ).run(id, targetId, templateId);
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.0a8eef07-single-seed.mjs --data-dir <dir> --network-id <uuid> ' +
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

  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  try {
    const registry = await rest(opts, 'GET', `/networks/${opts.networkId}/properties`);
    const items = Array.isArray(registry) ? registry : (registry.items ?? []);
    const propertyNames = SINGLES.map((single) => {
      const found = items.find((item) => item.name === single.forward);
      return found === undefined ? single.forward : found.name;
    });
    const typedCount = () =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM links l JOIN thoughts t ON t.id = l.target_id
           WHERE l.source_id = ? AND l.type_id IS NOT NULL AND l.deleted = 0 AND t.title LIKE ?`,
        )
        .get(opts.centerId, `${TYPED_TITLE_PREFIX}%`)?.n ?? 0;
    const structuralCount = () =>
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM links l JOIN thoughts t ON t.id = l.target_id
           WHERE l.source_id = ? AND l.type_id IS NULL AND l.deleted = 0 AND t.title LIKE ?`,
        )
        .get(opts.centerId, `${STRUCTURAL_TITLE_PREFIX}%`)?.n ?? 0;

    const existingTyped = typedCount();
    const existingStructural = structuralCount();
    if (existingTyped === SINGLES.length && existingStructural === STRUCTURAL_TOTAL) {
      process.stdout.write(
        `${JSON.stringify({
          typed: existingTyped,
          structural: existingStructural,
          totalNeighbours: existingTyped + existingStructural + 1,
          propertyNames,
        })}\n`,
      );
      return 0;
    }
    if (existingTyped !== 0 || existingStructural !== 0) {
      throw new Error(
        `фикстура неполная: типизированных ${existingTyped}/${SINGLES.length}, ` +
          `структурных ${existingStructural}/${STRUCTURAL_TOTAL} — поднимите свежий стенд`,
      );
    }

    // 1. Одиночные типизированные связи: свойство + цель + одно значение.
    for (const [index, single] of SINGLES.entries()) {
      await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
        name: single.name,
        value_type: 'link',
        name_forward: single.forward,
        name_reverse: single.reverse,
      });
      const target = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
        title: `${TYPED_TITLE_PREFIX}${index + 1}`,
      });
      await rest(
        opts,
        'PUT',
        `/networks/${opts.networkId}/thoughts/${opts.centerId}/properties/${encodeURIComponent(single.forward)}`,
        { value: [target.id] },
      );
    }

    // 2. Структурные потомки: первый — штатным create_link, остальные — клон.
    const firstChild = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: `${STRUCTURAL_TITLE_PREFIX}0`,
      create_link: { direction: 'parent', target_thought_id: opts.centerId },
    });
    const template = db
      .prepare(
        `SELECT id FROM links
         WHERE source_id = ? AND target_id = ? AND type_id IS NULL AND deleted = 0
         ORDER BY pk ASC LIMIT 1`,
      )
      .get(opts.centerId, firstChild.id);
    if (template === undefined) {
      throw new Error('штатное структурное ребро не найдено — REST create_link не сработал');
    }
    const now = new Date().toISOString();
    const cloneStructural = db.transaction(() => {
      for (let index = 1; index < STRUCTURAL_TOTAL; index += 1) {
        const id = randomUUID();
        insertThoughtClone(db, opts.centerId, id, `${STRUCTURAL_TITLE_PREFIX}${index}`, now);
        insertLinkClone(db, template.id, randomUUID(), id);
      }
    });
    cloneStructural();

    const typed = typedCount();
    const structural = structuralCount();
    if (typed !== SINGLES.length || structural !== STRUCTURAL_TOTAL) {
      throw new Error(
        `после засева типизированных ${typed}/${SINGLES.length}, ` +
          `структурных ${structural}/${STRUCTURAL_TOTAL}`,
      );
    }

    process.stdout.write(
      `${JSON.stringify({
        typed,
        structural,
        totalNeighbours: typed + structural + 1,
        propertyNames,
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
    process.stderr.write(
      `ui-probe.0a8eef07-single-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
