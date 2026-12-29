#!/usr/bin/env node
/**
 * Сид GUI-сценариев задачи 17938f0d «Клиент: полоса времени и настройки
 * таймлапса» (волна 3 ТП aa432b2b).
 *
 * Стенд `ui-probe-stand.mjs` засеивает сеть, HOME и одну мысль «сегодня».
 * Этот скрипт раскладывает историю сети для проверки полосы времени:
 *
 *   * HOME — дневниковая запись 2026-08-15 (самая ранняя дата появления;
 *     ad53b39c: для HOME появление считается по привязанным записям);
 *   * Alpha — создана 2026-10-10, дневниковая запись 2026-09-20 (появление
 *     раньше создания — ad53b39c), в названии есть слово `alphaword`;
 *   * Beta — создана 2026-11-15, дочерняя Alpha (связь Alpha → Beta создана
 *     2026-11-16), в названии есть `betaword`;
 *   * Closed — создана 2026-12-02, закрыта 2026-12-03 (закрытие внутри
 *     одного дня/недели, но на месячном масштабе наступает с 1 января —
 *     сценарий 74713726), в названии есть `gammaword`;
 *   * засеянная стендом мысль (`--center-id`) остаётся созданной «сегодня».
 *
 * Все три исторические мысли носят в названии общее слово `17938f0d` —
 * серверный id-набор отбора по ключевому слову `17938f0d` даёт 3 мысли и
 * одну связь между ними (Alpha → Beta), а по `alphaword` — одну мысль без
 * связей (пересечение на клиенте, требование 0a0e323e).
 *
 * Волна 15 (диалог настроек по схеме заказчика): сид идемпотентно заводит
 * пять пользовательских типов связей (свойства вида `link` через штатный
 * REST) — вместе с корневым типом и синтетической строкой «Структура» пикер
 * фильтра даёт 6 источников; это позволяет проверить индикатор «n типов из 6»
 * для 1/2/5 выбранных типов. id типов печатаются как `linkType1Id`…`linkType5Id`.
 *
 * Даты задаются в изолированной БД стенда после REST-создания сущностей:
 * REST-путь их «сейчас», а история читает `created_at`, `content_changed_at`,
 * `actuality_changed_at`, `active` и `valid_from/valid_to` записей.
 *
 * Скрипт идемпотентен: существующие мысли с теми же названиями
 * переиспользуются, даты переписываются повторно; записи-маркеры не
 * дублируются. Отказывается работать вне каталога `.tmp/` — живые данные
 * пользователя и полигон не трогает.
 *
 * Использование:
 *   node client/scripts/ui-probe.17938f0d-timelapse-seed.mjs \
 *     --data-dir .tmp/timelapse/stand/data \
 *     --network-id <uuid> --center-id <uuid> \
 *     --api http://127.0.0.1:4417/api/v1 --api-key etn_…
 *
 * Печатает JSON: { homeId, centerId, alphaId, betaId, closedId, linkId,
 * homeDiaryMs, alphaAppearanceMs, alphaCreatedMs, betaCreatedMs,
 * closedCreatedMs, closedChangedMs, alphaTitle, linkType1Id…linkType5Id }.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);

/**
 * `better-sqlite3` клиентского workspace собран под Electron и в обычном Node
 * 22 не загружается — берём серверную копию (как ui-probe.42a7c0a1-seed.mjs).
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

const HOME_DIARY = '2026-08-15T10:00:00.000Z';
const ALPHA_DIARY = '2026-09-20T10:00:00.000Z';
const ALPHA_CREATED = '2026-10-10T10:00:00.000Z';
const ALPHA_CHANGED = '2026-10-12T10:00:00.000Z';
const BETA_CREATED = '2026-11-15T10:00:00.000Z';
const BETA_CHANGED = '2026-11-15T10:00:00.000Z';
const LINK_CREATED = '2026-11-16T10:00:00.000Z';
const CLOSED_CREATED = '2026-12-02T10:00:00.000Z';
const CLOSED_CHANGED = '2026-12-03T10:00:00.000Z';

const ALPHA_TITLE = 'Alpha alphaword 17938f0d';
const BETA_TITLE = 'Beta betaword 17938f0d';
const CLOSED_TITLE = 'Closed gammaword 17938f0d';

/** Пять пользовательских типов связей волны 15 (индикатор «n типов из 6»). */
const LINK_TYPE_SPECS = [1, 2, 3, 4, 5].map((index) => ({
  propertyName: `17938f0d link property ${index}`,
  forward: `17938f0d forward ${index}`,
  reverse: `17938f0d reverse ${index}`,
}));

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
  const tmpMarker = `${path.sep}.tmp${path.sep}`;
  if (!`${dataDir}${path.sep}`.includes(tmpMarker)) {
    throw new Error(`отказ: каталог данных вне .tmp/: ${dataDir}`);
  }
}

async function listThoughts(opts) {
  const rows = await rest(opts, 'POST', `/networks/${opts.networkId}/thoughts/query`, { limit: 100 });
  return Array.isArray(rows) ? rows : (rows?.items ?? []);
}

async function ensureThought(opts, thoughts, title, createInput) {
  const existing = thoughts.find((item) => item.title === title && item.active === true);
  if (existing !== undefined) return existing;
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

/** Идемпотентно завести тип связи штатным свойством-связью; вернуть id типа. */
async function ensureLinkType(opts, spec) {
  const props = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/properties`));
  const exists = props.some((p) => p.name === spec.propertyName && p.value_type === 'link');
  if (!exists) {
    await rest(opts, 'POST', `/networks/${opts.networkId}/properties`, {
      name: spec.propertyName,
      value_type: 'link',
      name_forward: spec.forward,
      name_reverse: spec.reverse,
    });
  }
  const linkTypes = asList(await rest(opts, 'GET', `/networks/${opts.networkId}/link-types`));
  const hit = linkTypes.find(
    (type) => type.name_forward === spec.forward && type.name_reverse === spec.reverse,
  );
  if (hit === undefined) {
    throw new Error(`тип связи «${spec.forward}» не найден после создания свойства`);
  }
  return hit.id;
}

async function main(argv) {
  const opts = parseArgs(argv);
  if (opts.help) {
    process.stdout.write(
      'node client/scripts/ui-probe.17938f0d-timelapse-seed.mjs --data-dir <dir> ' +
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

  // 1. Мысли и связь штатным REST-путём (стенд/сервер узнают о них).
  const alpha = await ensureThought(opts, await listThoughts(opts), ALPHA_TITLE, {
    title: ALPHA_TITLE,
    create_link: { direction: 'parent', target_thought_id: home.id },
  });
  const beta = await ensureThought(opts, await listThoughts(opts), BETA_TITLE, {
    title: BETA_TITLE,
    create_link: { direction: 'parent', target_thought_id: alpha.id },
  });
  const closed = await ensureThought(opts, await listThoughts(opts), CLOSED_TITLE, {
    title: CLOSED_TITLE,
    create_link: { direction: 'parent', target_thought_id: home.id },
  });

  // «Closed» закрыта штатным PATCH (сервер сам выставит actuality_changed_at),
  // затем даты истории переписываются в изолированной БД стенда.
  if (closed.active !== false) {
    await rest(opts, 'PATCH', `/networks/${opts.networkId}/thoughts/${closed.id}`, {
      active: false,
    });
  }

  // 2. Дневниковые записи (появление раньше создания) — штатный REST.
  await ensureDiaryRecord(opts, home.id, 'Home diary record', HOME_DIARY);
  await ensureDiaryRecord(opts, alpha.id, 'Alpha diary record', ALPHA_DIARY);

  // 2а. Пять типов связей волны 15 (для индикатора фильтра «n типов из 6»).
  const linkTypeIds = [];
  for (const spec of LINK_TYPE_SPECS) {
    linkTypeIds.push(await ensureLinkType(opts, spec));
  }

  // 3. Даты истории мыслей и связи — в изолированной БД стенда.
  const dbPath = path.join(opts.dataDir, 'networks', opts.networkId, 'data.db');
  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma('busy_timeout = 5000');
  let linkId;
  try {
    const setThoughtDates = db.prepare(
      `UPDATE thoughts
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE id = ? AND deleted = 0`,
    );
    const setActive = db.prepare('UPDATE thoughts SET active = 0 WHERE id = ? AND deleted = 0');
    const tx = db.transaction(() => {
      setThoughtDates.run(ALPHA_CREATED, ALPHA_CHANGED, ALPHA_CREATED, ALPHA_CHANGED, alpha.id);
      setThoughtDates.run(BETA_CREATED, BETA_CHANGED, BETA_CREATED, BETA_CHANGED, beta.id);
      setActive.run(closed.id);
      setThoughtDates.run(CLOSED_CREATED, CLOSED_CREATED, CLOSED_CHANGED, CLOSED_CHANGED, closed.id);
    });
    tx();

    const link = db
      .prepare(
        `SELECT id FROM links
          WHERE source_id = ? AND target_id = ? AND deleted = 0
          ORDER BY pk ASC LIMIT 1`,
      )
      .get(alpha.id, beta.id);
    if (link === undefined) throw new Error('связь Alpha → Beta не создана REST-путём');
    linkId = link.id;
    db.prepare(
      `UPDATE links
          SET created_at = ?, content_changed_at = ?, actuality_changed_at = ?, updated_at = ?
        WHERE id = ? AND deleted = 0`,
    ).run(LINK_CREATED, LINK_CREATED, LINK_CREATED, LINK_CREATED, linkId);
  } finally {
    db.close();
  }

  process.stdout.write(
    `${JSON.stringify({
      homeId: home.id,
      centerId: opts.centerId,
      alphaId: alpha.id,
      betaId: beta.id,
      closedId: closed.id,
      linkId,
      alphaTitle: ALPHA_TITLE,
      betaTitle: BETA_TITLE,
      homeDiaryMs: Date.parse(HOME_DIARY),
      alphaAppearanceMs: Date.parse(ALPHA_DIARY),
      alphaCreatedMs: Date.parse(ALPHA_CREATED),
      betaCreatedMs: Date.parse(BETA_CREATED),
      closedCreatedMs: Date.parse(CLOSED_CREATED),
      closedChangedMs: Date.parse(CLOSED_CHANGED),
      linkType1Id: linkTypeIds[0],
      linkType2Id: linkTypeIds[1],
      linkType3Id: linkTypeIds[2],
      linkType4Id: linkTypeIds[3],
      linkType5Id: linkTypeIds[4],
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
      `ui-probe.17938f0d-timelapse-seed: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  },
);
