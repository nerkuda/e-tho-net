#!/usr/bin/env node
/**
 * Фикстура GUI-стенда задачи 0a8eef07 (T2 «Мини-граф: детерминированная
 * веерная раскладка без наложений», ТП 32e63179): большая мысль — свойство с
 * 500 живыми связями и 200 структурных потомков.
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль. Этот скрипт
 * добавляет к засеянной мысли:
 *  • свойство-связь (POST /properties с именем «Смок-связи» одним вызовом
 *    создаёт парный тип связи; строка реестра получает имя стороны
 *    «смок-ссылается» — им и адресуется значение) и 500 его значений-мыслей —
 *    `PUT …/properties/:key` принимает массив id и создаёт все рёбра;
 *  • 200 структурных потомков: одного создаёт REST (`create_link`), остальных
 *    клонирует в ИЗОЛИРОВАННОЙ БД стенда (серверный API не даёт создать дубль
 *    тройки, а клонирование строк — тот же приём, что в
 *    `ui-probe.42a7c0a1-seed.mjs`).
 * Мысли-цели тоже создаются клонированием строки в изолированной БД — 700
 * последовательных REST-вызовов сделали бы фикстуру минутной.
 *
 * Скрипт ИДЕМПОТЕНТЕН на свежем каталоге стенда: повторный запуск видит
 * готовую фикстуру (свойство и точные числа рёбер) и ничего не меняет; стенд с
 * чужими/частичными данными громко отвергается.
 *
 * Скрипт отказывается работать вне каталога `.tmp/` — живые данные
 * пользователя и полигон он трогать не должен.
 *
 * Использование:
 *   node client/scripts/ui-probe.0a8eef07-seed.mjs \
 *     --data-dir .tmp/0a8eef07/stand/data --network-id <uuid> \
 *     --center-id <uuid> --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { propertyName, typed, structural, totalNeighbours }.
 */
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * `better-sqlite3` клиентского workspace собран под Electron (ABI 125) и в
 * обычном Node 22 не загружается. Серверный workspace держит свою копию,
 * собранную под Node, — берём её.
 */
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

const TYPED_TOTAL = 500;
const STRUCTURAL_TOTAL = 200;
/**
 * У свойства-связи имя реестра вычисляется из типа связи по направлению
 * (`linkPropertyDisplayName`): POST /properties игнорирует входной `name` и
 * сохраняет `name_forward`. Поэтому адресуем строку карточки этим именем —
 * именно оно попадает в ключ строки свойства и в подпись группы графа.
 */
const LINK_FORWARD = 'смок-ссылается';
const LINK_REVERSE = 'смок-используется';
const PROPERTY_PREFIX = 'Смок-связи';
const TITLE_PREFIX = 'Смок-цель 0a8eef07 ';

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

/** Таблица мыслей: клонирует шаблон `templateId` под новым id и заголовком. */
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
            marked_for_deletion_by, version, created_at, updated_at, created_by, updated_by
     FROM links WHERE id = ? LIMIT 1`,
  ).run(id, targetId, templateId);
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.0a8eef07-seed.mjs --data-dir <dir> --network-id <uuid> ' +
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
    // 1. Идемпотентность: свойство уже есть — проверяем точные числа и выходим.
    const registry = await rest(opts, 'GET', `/networks/${opts.networkId}/properties`);
    const items = Array.isArray(registry) ? registry : (registry.items ?? []);
    const property = items.find(
      (item) => item.name === LINK_FORWARD || item.name === PROPERTY_PREFIX,
    );
    const typedTargets = () => {
      const rows = db
        .prepare(
          `SELECT t.id AS id FROM links l JOIN thoughts t ON t.id = l.target_id
           WHERE l.source_id = ? AND l.deleted = 0 AND t.title LIKE ?`,
        )
        .all(opts.centerId, `${TITLE_PREFIX}%`);
      return rows.map((row) => row.id);
    };
    const structuralTargets = () => {
      const rows = db
        .prepare(
          `SELECT t.id AS id FROM links l JOIN thoughts t ON t.id = l.target_id
           WHERE l.source_id = ? AND l.type_id IS NULL AND l.deleted = 0 AND t.title LIKE ?`,
        )
        .all(opts.centerId, 'Смок-структурный 0a8eef07 %');
      return rows.map((row) => row.id);
    };
    const propertyKey = property === undefined ? LINK_FORWARD : property.name;
    if (property !== undefined) {
      const typed = typedTargets().length;
      const structural = structuralTargets().length;
      if (typed === TYPED_TOTAL && structural === STRUCTURAL_TOTAL) {
        process.stdout.write(
          `${JSON.stringify({
            propertyName: propertyKey,
            typed,
            structural,
            totalNeighbours: typed + structural + 1,
          })}\n`,
        );
        return 0;
      }
      throw new Error(
        `фикстура неполная: типизированных ${typed}/${TYPED_TOTAL}, структурных ${structural}/${STRUCTURAL_TOTAL} — поднимите свежий стенд`,
      );
    }

    // 2. Свойство-связь: POST создаёт и парный тип связи (единый жизненный цикл).
    await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
      name: PROPERTY_PREFIX,
      value_type: 'link',
      name_forward: LINK_FORWARD,
      name_reverse: LINK_REVERSE,
    });

    // 3. Мысли-цели: 500 типизированных + 199 структурных клонированием строки
    //    центра (быстро и без сотен REST). Двухсотый структурный потомок
    //    создаётся штатным REST на шаге 5 — он же даёт шаблон ребра.
    const typedIds = Array.from({ length: TYPED_TOTAL }, () => randomUUID());
    const structuralIds = Array.from({ length: STRUCTURAL_TOTAL - 1 }, () => randomUUID());
    const now = new Date().toISOString();
    const cloneThoughts = db.transaction(() => {
      typedIds.forEach((id, index) => {
        insertThoughtClone(db, opts.centerId, id, `${TITLE_PREFIX}${index}`, now);
      });
      structuralIds.forEach((id, index) => {
        insertThoughtClone(db, opts.centerId, id, `Смок-структурный 0a8eef07 ${index + 1}`, now);
      });
    });
    cloneThoughts();

    // 4. 500 типизированных значений — один PUT с массивом id.
    await rest(
      opts,
      'PUT',
      `/networks/${opts.networkId}/thoughts/${opts.centerId}/properties/${encodeURIComponent(propertyKey)}`,
      { value: typedIds },
    );

    // 5. Двухсотый структурный потомок штатным REST: direction `parent`
    //    значит «цель — родитель новой мысли», то есть ребро центр → потомок
    //    (это же создаёт шаблон ребра), остальные 199 рёбер клонируются.
    const structuralChild = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts`, {
      title: 'Смок-структурный 0a8eef07 0',
      create_link: { direction: 'parent', target_thought_id: opts.centerId },
    });
    const template = db
      .prepare(
        `SELECT id FROM links
         WHERE source_id = ? AND target_id = ? AND type_id IS NULL AND deleted = 0
         ORDER BY pk ASC LIMIT 1`,
      )
      .get(opts.centerId, structuralChild.id);
    if (template === undefined) {
      throw new Error('штатное структурное ребро не найдено — REST create_link не сработал');
    }
    const cloneStructural = db.transaction(() => {
      for (const targetId of structuralIds) {
        insertLinkClone(db, template.id, randomUUID(), targetId);
      }
    });
    cloneStructural();

    // 6. Проверка фактического состояния: 500 типизированных + 200 структурных.
    const typed = typedTargets().length;
    const structural = structuralTargets().length;
    if (typed !== TYPED_TOTAL) {
      throw new Error(`типизированных связей ${typed}, ожидалось ${TYPED_TOTAL}`);
    }
    if (structural !== STRUCTURAL_TOTAL) {
      throw new Error(`структурных связей ${structural}, ожидалось ${STRUCTURAL_TOTAL}`);
    }

    process.stdout.write(
      `${JSON.stringify({
        propertyName: propertyKey,
        typed,
        structural,
        totalNeighbours: typed + structural + 1,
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
    process.stderr.write(`ui-probe.0a8eef07-seed: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exitCode = 1;
  },
);
